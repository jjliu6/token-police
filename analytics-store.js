// Usage Analytics — local history store (IndexedDB).
//
// Why not chrome.storage.local like the rest of the extension: that API reads
// and rewrites whole values, so a 90-day history would be loaded and saved in
// full on every scrape. Here one scrape touches one small record.
//
// Layout (database "token-police-analytics", version 1):
//
//   chunks  key [utcDay, agentId, limitKey]
//           { day, agentId, limitKey, v, runs: Float64Array }
//           One record per quota window per UTC day. `runs` is a flat array of
//           TA_RUN_W numbers per run (see TA_F). A "run" is a stretch of
//           samples that all read the same remaining %: first seen, last seen
//           and how many samples. Unchanged readings therefore cost nothing,
//           yet the run still proves the window was being watched, because a
//           run is only extended while samples arrive within maxGapMs of each
//           other.
//   heads   key "agentId|limitKey" — the newest observation of each window,
//           so a write can dedupe / order / extend without scanning history.
//   events  key [utcDay, agentId] — capture failures (so a failed scrape is a
//           known gap, never a zero).
//   meta    key 'info' — first observation time, last prune day.
//
// Keys start with the UTC day, so "everything older than N days" and "these
// 30 days" are both single key ranges. Nothing here ever leaves the browser.

const TA_DB_NAME = 'token-police-analytics';
const TA_DB_VERSION = 1;
const TA_CHUNK_V = 1;
const TA_RUN_W = 10;
// Field offsets inside one run.
const TA_F = { t0: 0, t1: 1, n: 2, pct: 3, resetAt: 4, prec: 5, quality: 6, seg: 7, src: 8, flags: 9 };
const TA_QUALITY = ['unknown', 'estimated', 'confirmed'];
const TA_SRC = ['dom', 'api'];
// flags bit 1: first observation after tracking was resumed — never join it
// to what came before the pause.
const TA_FLAG_BREAK = 1;
const TA_EVENT_MAX_PER_DAY = 300;

function taReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexeddb request failed'));
  });
}

function taTxDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('indexeddb transaction aborted'));
    tx.onerror = () => reject(tx.error || new Error('indexeddb transaction failed'));
  });
}

function taErrorCode(err) {
  const name = (err && err.name) || '';
  if (name === 'QuotaExceededError') return 'quota';
  if (name === 'VersionError') return 'newer_schema';
  if (name === 'TaTimeout') return 'timeout';
  if (name === 'TaUnavailable') return 'unavailable';
  return 'error';
}

function taNamedError(name, message) {
  const e = new Error(message || name);
  e.name = name;
  return e;
}

function taValidRuns(runs) {
  return !!runs && typeof runs.length === 'number' && runs.length % TA_RUN_W === 0
    && typeof runs.subarray === 'function';
}

function taNum(v) {
  return v == null || !Number.isFinite(v) ? NaN : v;
}

// idb: an IDBFactory (globalThis.indexedDB, or a fake in tests; opts.IDBKeyRange
// goes with a fake). Pass null and
// every call rejects with code "unavailable" — callers treat that as "analytics
// is off", never as a reason to stop scraping.
function analyticsCreateStore(idb, opts) {
  const cfg = (opts && opts.cfg) || ANALYTICS_CFG;
  const KeyRange = (opts && opts.IDBKeyRange) || (typeof IDBKeyRange !== 'undefined' ? IDBKeyRange : null);
  let dbPromise = null;

  function open() {
    if (!idb) return Promise.reject(taNamedError('TaUnavailable', 'IndexedDB is not available'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let request;
      try { request = idb.open(TA_DB_NAME, TA_DB_VERSION); } catch (e) { reject(e); return; }
      request.onupgradeneeded = () => {
        const db = request.result;
        // Version 1. Later versions add `if (oldVersion < 2) …` steps here;
        // existing records are never rewritten wholesale.
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['day', 'agentId', 'limitKey'] });
        if (!db.objectStoreNames.contains('heads')) db.createObjectStore('heads', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('events')) db.createObjectStore('events', { keyPath: ['day', 'agentId'] });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another context (the dashboard deleting the database, a newer build
        // upgrading it) needs this connection out of the way.
        db.onversionchange = () => { try { db.close(); } catch (e) {} dbPromise = null; };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('indexeddb open failed'));
      request.onblocked = () => reject(taNamedError('TaBlocked', 'indexeddb open blocked'));
    }).catch((err) => { dbPromise = null; throw err; });
    return dbPromise;
  }

  function utcDay(t) { return Math.floor(t / TA_DAY); }

  async function pruneInTx(tx, today) {
    const cutoff = today - cfg.retentionDays - cfg.retentionSlackDays;
    const range = KeyRange.upperBound([cutoff], true);
    await taReq(tx.objectStore('chunks').delete(range));
    await taReq(tx.objectStore('events').delete(range));
  }

  // Store observations from one scrape. ctl = { seg: {agentId: n}, resumedAt }.
  // Resolves { written, extended, dup, late, repaired }.
  async function write(observations, ctl) {
    const list = Array.isArray(observations) ? observations : [];
    const result = { written: 0, extended: 0, dup: 0, late: 0, repaired: 0 };
    if (!list.length) return result;
    const db = await open();
    const tx = db.transaction(['chunks', 'heads', 'events', 'meta'], 'readwrite');
    const done = taTxDone(tx);
    const chunks = tx.objectStore('chunks');
    const heads = tx.objectStore('heads');
    const meta = tx.objectStore('meta');
    try {
      const info = (await taReq(meta.get('info'))) || { k: 'info', firstT: null, lastPruneDay: 0 };
      let infoDirty = false;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const headId = o.agentId + '|' + o.limitKey;
        const head = await taReq(heads.get(headId));
        // Replays and stragglers: the same reading sent twice must not count
        // twice, and an older reading arriving late must not become "latest".
        if (head && o.t <= head.t) {
          if (o.t === head.t && o.pct === head.pct) result.dup += 1; else result.late += 1;
          continue;
        }
        const seg = (ctl && ctl.seg && Number(ctl.seg[o.agentId])) || 0;
        const resumedAt = (ctl && Number(ctl.resumedAt)) || 0;
        const brk = !!(head && resumedAt && head.t < resumedAt && o.t >= resumedAt);
        const day = utcDay(o.t);
        const key = [day, o.agentId, o.limitKey];
        let chunk = await taReq(chunks.get(key));
        if (chunk && (chunk.v !== TA_CHUNK_V || !taValidRuns(chunk.runs))) {
          // A damaged or foreign record: replace it instead of failing every
          // later write for this window today.
          chunk = null;
          result.repaired += 1;
        }
        if (!chunk) chunk = { day, agentId: o.agentId, limitKey: o.limitKey, v: TA_CHUNK_V, runs: new Float64Array(0) };
        const runs = chunk.runs;
        const count = runs.length / TA_RUN_W;
        const last = count ? (count - 1) * TA_RUN_W : -1;
        let extended = false;
        if (last >= 0 && !brk) {
          const lastReset = runs[last + TA_F.resetAt];
          const lastPrec = runs[last + TA_F.prec];
          const bothNull = !Number.isFinite(lastReset) && o.resetAt == null;
          const sameCycle = Number.isFinite(lastReset) && o.resetAt != null
            && analyticsSameReset(lastReset, lastPrec, o.resetAt, o.resetPrec, cfg);
          if (runs[last + TA_F.pct] === o.pct
            && runs[last + TA_F.seg] === seg
            && o.t - runs[last + TA_F.t1] <= cfg.maxGapMs
            && (bothNull || sameCycle)) {
            runs[last + TA_F.t1] = o.t;
            runs[last + TA_F.n] += 1;
            if (sameCycle) {
              // Keep the sharper estimate; among equals the later countdown
              // reading is the tighter lower bound.
              if (o.resetPrec < lastPrec || (o.resetPrec === lastPrec && o.resetAt > lastReset)) {
                runs[last + TA_F.resetAt] = o.resetAt;
                runs[last + TA_F.prec] = o.resetPrec;
                runs[last + TA_F.quality] = Math.max(0, TA_QUALITY.indexOf(o.resetQuality));
              }
            }
            extended = true;
          }
        }
        if (!extended) {
          const next = new Float64Array(runs.length + TA_RUN_W);
          next.set(runs);
          const b = runs.length;
          next[b + TA_F.t0] = o.t;
          next[b + TA_F.t1] = o.t;
          next[b + TA_F.n] = 1;
          next[b + TA_F.pct] = o.pct;
          next[b + TA_F.resetAt] = taNum(o.resetAt);
          next[b + TA_F.prec] = taNum(o.resetPrec);
          next[b + TA_F.quality] = Math.max(0, TA_QUALITY.indexOf(o.resetQuality));
          next[b + TA_F.seg] = seg;
          next[b + TA_F.src] = Math.max(0, TA_SRC.indexOf(o.src));
          next[b + TA_F.flags] = brk ? TA_FLAG_BREAK : 0;
          chunk.runs = next;
        }
        await taReq(chunks.put(chunk));
        await taReq(heads.put({
          id: headId, agentId: o.agentId, limitKey: o.limitKey, t: o.t, pct: o.pct,
          resetAt: o.resetAt, prec: o.resetPrec, seg, day,
        }));
        if (extended) result.extended += 1; else result.written += 1;
        if (info.firstT == null || o.t < info.firstT) { info.firstT = o.t; infoDirty = true; }
        if (day > (info.lastPruneDay || 0)) {
          await pruneInTx(tx, day);
          info.lastPruneDay = day;
          infoDirty = true;
        }
      }
      if (infoDirty) await taReq(meta.put(info));
    } catch (err) {
      try { tx.abort(); } catch (e) {}
      await done.catch(() => {});
      throw err;
    }
    await done;
    return result;
  }

  // Record a capture event (currently: a failed or missing scrape).
  async function event(agentId, t, type, code) {
    if (typeof agentId !== 'string' || !Number.isFinite(t)) return false;
    const db = await open();
    const tx = db.transaction(['events'], 'readwrite');
    const done = taTxDone(tx);
    const store = tx.objectStore('events');
    try {
      const day = utcDay(t);
      const row = (await taReq(store.get([day, agentId]))) || { day, agentId, items: [] };
      if (!Array.isArray(row.items)) row.items = [];
      if (row.items.length < TA_EVENT_MAX_PER_DAY) {
        row.items.push([t, String(type || 'fail').slice(0, 16), String(code || '').slice(0, 40)]);
        await taReq(store.put(row));
      }
    } catch (err) {
      try { tx.abort(); } catch (e) {}
      await done.catch(() => {});
      throw err;
    }
    await done;
    return true;
  }

  // Everything observed on UTC days overlapping [fromT, toT].
  // Resolves { series: { 'agent|limit': { agentId, limitKey, runs: [...] } },
  //            events: { agentId: [{t, type, code}] }, info, skipped }.
  async function query(fromT, toT) {
    const db = await open();
    const tx = db.transaction(['chunks', 'events', 'meta'], 'readonly');
    const d0 = utcDay(Math.max(0, Number(fromT) || 0));
    const d1 = utcDay(Number.isFinite(toT) ? toT : 8.64e15);
    const range = KeyRange.bound([d0], [d1 + 1], false, true);
    const [rows, evRows, info] = await Promise.all([
      taReq(tx.objectStore('chunks').getAll(range)),
      taReq(tx.objectStore('events').getAll(range)),
      taReq(tx.objectStore('meta').get('info')),
    ]);
    const series = {};
    let skipped = 0;
    let runCount = 0;
    let sampleCount = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.v !== TA_CHUNK_V || !taValidRuns(row.runs)
        || typeof row.agentId !== 'string' || typeof row.limitKey !== 'string') { skipped += 1; continue; }
      const id = row.agentId + '|' + row.limitKey;
      const s = series[id] || (series[id] = { agentId: row.agentId, limitKey: row.limitKey, runs: [] });
      // Hot loop (hundreds of thousands of runs on a 90-day view): decode in
      // place rather than through taDecodeRun. `v === v` is false only for NaN.
      const a = row.runs;
      const list = s.runs;
      for (let o = 0; o < a.length; o += TA_RUN_W) {
        const t0 = a[o];
        const t1 = a[o + 1];
        const pct = a[o + 3];
        if (!(t0 > 0) || !(t1 >= t0) || !(pct >= 0 && pct <= 100)) { skipped += 1; continue; }
        const resetAt = a[o + 4];
        const prec = a[o + 5];
        const n = a[o + 2];
        list.push({
          t0, t1, n, pct,
          resetAt: resetAt === resetAt ? resetAt : null,
          prec: prec === prec ? prec : null,
          quality: TA_QUALITY[a[o + 6]] || 'unknown',
          seg: a[o + 7] || 0,
          src: TA_SRC[a[o + 8]] || 'dom',
          brk: (a[o + 9] & TA_FLAG_BREAK) !== 0,
        });
        runCount += 1;
        sampleCount += n;
      }
    }
    // Chunks arrive ordered by day, then agent, then window, so each series is
    // normally already in time order; sort only if a clock change broke that.
    Object.keys(series).forEach((id) => {
      const runs = series[id].runs;
      for (let i = 1; i < runs.length; i++) {
        if (runs[i].t0 < runs[i - 1].t0) { runs.sort((a, b) => a.t0 - b.t0); break; }
      }
    });
    const events = {};
    for (let i = 0; i < evRows.length; i++) {
      const row = evRows[i];
      if (!row || typeof row.agentId !== 'string' || !Array.isArray(row.items)) continue;
      const list = events[row.agentId] || (events[row.agentId] = []);
      row.items.forEach((it) => {
        if (Array.isArray(it) && Number.isFinite(it[0])) list.push({ t: it[0], type: String(it[1] || ''), code: String(it[2] || '') });
      });
    }
    Object.keys(events).forEach((id) => events[id].sort((a, b) => a.t - b.t));
    return { series, events, info: info || null, skipped, runCount, sampleCount };
  }

  // Remove every stored observation. Control state (paused, tracking period)
  // lives in chrome.storage.local and is untouched.
  async function clear() {
    const db = await open();
    const tx = db.transaction(['chunks', 'heads', 'events', 'meta'], 'readwrite');
    const done = taTxDone(tx);
    tx.objectStore('chunks').clear();
    tx.objectStore('heads').clear();
    tx.objectStore('events').clear();
    tx.objectStore('meta').clear();
    await done;
    return true;
  }

  async function prune(now) {
    const db = await open();
    const tx = db.transaction(['chunks', 'events'], 'readwrite');
    const done = taTxDone(tx);
    await pruneInTx(tx, utcDay(now == null ? Date.now() : now));
    await done;
    return true;
  }

  // Last resort for a database that will not open: delete it and start over.
  function destroy() {
    if (!idb) return Promise.reject(taNamedError('TaUnavailable', 'IndexedDB is not available'));
    const prior = dbPromise;
    dbPromise = null;
    const closed = prior ? prior.then((db) => { try { db.close(); } catch (e) {} }, () => {}) : Promise.resolve();
    return closed.then(() => new Promise((resolve, reject) => {
      const request = idb.deleteDatabase(TA_DB_NAME);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error || new Error('indexeddb delete failed'));
      request.onblocked = () => resolve(false);
    }));
  }

  return { write, event, query, clear, prune, destroy, available: !!idb };
}

// Race a store call against a deadline so a hung database can never hold up
// the service worker's write queue (and with it, the live quota cards).
function analyticsWithTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(taNamedError('TaTimeout', 'analytics store timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer != null) clearTimeout(timer); });
}
