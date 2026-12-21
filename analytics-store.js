// Usage Analytics — local history store (IndexedDB).
//
// Why not chrome.storage.local like the rest of the extension: that API reads
// and rewrites whole values, so a long history would be loaded and saved in
// full on every scrape. Here one scrape touches one small record.
//
// Layout (database "token-police-analytics", version 1):
//
//   chunks  key [utcDay, agentId, limitKey]
//           { day, agentId, limitKey, v: 2, runs: Float64Array, times: Uint32Array }
//           One record per quota window per UTC day.
//           A "run" is a stretch of consecutive readings that agree in every
//           respect: same remaining %, same cycle, same source, same trigger,
//           same auto-check interval, same UTC offset, same tracking period.
//           `runs` holds TA_RUN_W numbers per run (see TA_F). `times` holds the
//           moment of EVERY reading, in order, as milliseconds since the start
//           of that UTC day — so unchanged readings cost four bytes each and
//           nothing about when the quota was looked at is lost.
//   heads   key "agentId|limitKey" — the newest reading of each window, so a
//           write can dedupe / order / extend without scanning history.
//   events  key [utcDay, agentId] — things that happened at a known time and
//           bear on how the readings may be used: a failed scrape (a known
//           gap, never a zero), recording paused / resumed, a new tracking
//           period, a retention change. agentId "_" is "all products".
//   meta    key 'info' — first-ever reading, readings held, last prune day.
//
// Keys start with the UTC day, so "everything older than N days" and "these
// 30 days" are both single key ranges. Nothing here ever leaves the browser.
//
// Records written by the first test builds (v: 1, no `times`) are still read:
// their runs keep first/last time and a count, flagged as not having the
// times in between.

const TA_DB_NAME = 'token-police-analytics';
const TA_DB_VERSION = 1;
const TA_CHUNK_V = 2;
const TA_RUN_W = 14;
const TA_RUN_W_V1 = 10;
// Field offsets inside one run (the first ten are the v1 layout).
const TA_F = { t0: 0, t1: 1, n: 2, pct: 3, resetAt: 4, prec: 5, quality: 6, seg: 7, src: 8, flags: 9, trig: 10, iv: 11, tz: 12, rev: 13 };
const TA_QUALITY = ['unknown', 'estimated', 'confirmed'];
const TA_SRC = ['dom', 'api'];
const TA_TRIG = ['page', 'manual', 'automatic', 'unknown'];
// flags bit 1: first reading after recording was resumed — never joined to
// what came before the pause. bit 2: a v1 run whose in-between times were
// not recorded.
const TA_FLAG_BREAK = 1;
const TA_FLAG_LEGACY = 2;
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

function taValidChunk(chunk) {
  if (!chunk || !chunk.runs || typeof chunk.runs.subarray !== 'function') return false;
  if (chunk.v === 1) return chunk.runs.length % TA_RUN_W_V1 === 0;
  return chunk.v === TA_CHUNK_V && chunk.runs.length % TA_RUN_W === 0
    && !!chunk.times && typeof chunk.times.subarray === 'function';
}

function taNum(v) {
  return v == null || !Number.isFinite(v) ? NaN : v;
}

// A v1 chunk in today's shape. The readings between a run's first and last
// were never timed, so only those two times exist; the run is flagged.
function taUpgradeChunk(chunk) {
  if (chunk.v !== 1) return chunk;
  const old = chunk.runs;
  const count = old.length / TA_RUN_W_V1;
  const runs = new Float64Array(count * TA_RUN_W);
  const times = [];
  const base = chunk.day * TA_DAY;
  for (let i = 0; i < count; i++) {
    const o = i * TA_RUN_W_V1;
    const b = i * TA_RUN_W;
    for (let k = 0; k < TA_RUN_W_V1; k++) runs[b + k] = old[o + k];
    times.push(old[o] - base);
    if (old[o + 1] > old[o]) times.push(old[o + 1] - base);
    if (old[o + 2] > 2) runs[b + TA_F.flags] = (old[o + 9] | TA_FLAG_LEGACY);
    runs[b + TA_F.trig] = TA_TRIG.indexOf('unknown');
    runs[b + TA_F.iv] = NaN;
    runs[b + TA_F.tz] = NaN;
    runs[b + TA_F.rev] = NaN;
  }
  return { day: chunk.day, agentId: chunk.agentId, limitKey: chunk.limitKey, v: TA_CHUNK_V, runs, times: Uint32Array.from(times) };
}

function taSameNum(a, b) {
  return a === b || (a !== a && b !== b);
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

  function retentionOf(ctl) {
    const want = ctl && Number(ctl.retentionDays);
    return cfg.retentionChoices.indexOf(want) >= 0 ? want : cfg.retentionDays;
  }

  // Readings held in a set of chunk rows (v1 rows count what they claimed).
  function readingsIn(rows) {
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!taValidChunk(row)) continue;
      if (row.v === 1) { for (let o = 0; o < row.runs.length; o += TA_RUN_W_V1) n += row.runs[o + 2]; } else n += row.times.length;
    }
    return n;
  }

  // Delete everything older than the retention window. `info` (the meta row)
  // is updated in place so the caller can save it.
  async function pruneInTx(tx, today, keepDays, info) {
    const cutoff = today - keepDays - cfg.retentionSlackDays;
    const range = KeyRange.upperBound([cutoff], true);
    const doomed = await taReq(tx.objectStore('chunks').getAll(range));
    if (doomed.length) {
      const gone = readingsIn(doomed);
      await taReq(tx.objectStore('chunks').delete(range));
      if (info && info.readings != null) info.readings = Math.max(0, info.readings - gone);
    }
    await taReq(tx.objectStore('events').delete(range));
    return doomed.length;
  }

  // Store readings from one scrape.
  //   ctl = { seg: {agentId: n}, resumedAt, retentionDays, ext }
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
      const info = (await taReq(meta.get('info'))) || { k: 'info', firstT: null, lastPruneDay: 0, readings: 0 };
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
        let seg = analyticsCurrentSeg(ctl, o.agentId);
        // A reading taken before the moment the current period began (it
        // reached the queue after the boundary was set) belongs to the
        // previous period.
        const began = ctl && ctl.segTimes ? Number(ctl.segTimes[o.agentId]) : 0;
        if (seg > 0 && began > 0 && o.t < began) seg -= 1;
        const resumedAt = (ctl && Number(ctl.resumedAt)) || 0;
        const brk = !!(head && resumedAt && head.t < resumedAt && o.t >= resumedAt);
        const day = utcDay(o.t);
        const key = [day, o.agentId, o.limitKey];
        let chunk = await taReq(chunks.get(key));
        if (chunk && !taValidChunk(chunk)) {
          // A damaged or foreign record: replace it instead of failing every
          // later write for this window today.
          chunk = null;
          result.repaired += 1;
        }
        if (chunk) chunk = taUpgradeChunk(chunk);
        else chunk = { day, agentId: o.agentId, limitKey: o.limitKey, v: TA_CHUNK_V, runs: new Float64Array(0), times: new Uint32Array(0) };
        const runs = chunk.runs;
        const last = runs.length ? runs.length - TA_RUN_W : -1;
        const src = Math.max(0, TA_SRC.indexOf(o.src));
        const trig = Math.max(0, TA_TRIG.indexOf(o.trig == null ? 'unknown' : o.trig));
        const iv = taNum(o.iv);
        const tz = taNum(o.tz);
        const rev = taNum(o.rev);
        let extended = false;
        if (last >= 0 && !brk && !(runs[last + TA_F.flags] & TA_FLAG_LEGACY)) {
          const lastReset = runs[last + TA_F.resetAt];
          const lastPrec = runs[last + TA_F.prec];
          const bothNull = !Number.isFinite(lastReset) && o.resetAt == null;
          const sameCycle = Number.isFinite(lastReset) && o.resetAt != null
            && analyticsSameReset(lastReset, lastPrec, o.resetAt, o.resetPrec, cfg);
          // A run continues only while nothing about the reading changed.
          // How far apart the readings are does not matter here: every time
          // is kept, and the statistics judge the gaps.
          if (runs[last + TA_F.pct] === o.pct
            && runs[last + TA_F.seg] === seg
            && runs[last + TA_F.src] === src
            && runs[last + TA_F.trig] === trig
            && taSameNum(runs[last + TA_F.iv], iv)
            && taSameNum(runs[last + TA_F.tz], tz)
            && taSameNum(runs[last + TA_F.rev], rev)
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
          next[b + TA_F.src] = src;
          next[b + TA_F.flags] = brk ? TA_FLAG_BREAK : 0;
          next[b + TA_F.trig] = trig;
          next[b + TA_F.iv] = iv;
          next[b + TA_F.tz] = tz;
          next[b + TA_F.rev] = rev;
          chunk.runs = next;
        }
        const times = new Uint32Array(chunk.times.length + 1);
        times.set(chunk.times);
        times[chunk.times.length] = o.t - day * TA_DAY;
        chunk.times = times;
        await taReq(chunks.put(chunk));
        await taReq(heads.put({
          id: headId, agentId: o.agentId, limitKey: o.limitKey, t: o.t, pct: o.pct,
          resetAt: o.resetAt, prec: o.resetPrec, seg, day,
        }));
        if (extended) result.extended += 1; else result.written += 1;
        if (info.readings != null) info.readings += 1;
        infoDirty = true;
        if (info.firstT == null || o.t < info.firstT) info.firstT = o.t;
        if (day > (info.lastPruneDay || 0)) {
          await pruneInTx(tx, day, retentionOf(ctl), info);
          info.lastPruneDay = day;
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

  // Record something that happened at a known time: a failed or missing
  // scrape for one product, or (agentId "_") a change to recording itself.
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
      let row = rows[i];
      if (!taValidChunk(row) || typeof row.agentId !== 'string' || typeof row.limitKey !== 'string') { skipped += 1; continue; }
      if (row.v === 1) row = taUpgradeChunk(row);
      const id = row.agentId + '|' + row.limitKey;
      const s = series[id] || (series[id] = { agentId: row.agentId, limitKey: row.limitKey, runs: [] });
      // Hot loop (hundreds of thousands of runs on a long view): decode in
      // place. `v === v` is false only for NaN.
      const a = row.runs;
      const times = row.times;
      const base = row.day * TA_DAY;
      const list = s.runs;
      let at = 0;
      for (let o = 0; o < a.length; o += TA_RUN_W) {
        const t0 = a[o];
        const t1 = a[o + 1];
        const pct = a[o + 3];
        const flags = a[o + 9];
        const legacy = (flags & TA_FLAG_LEGACY) !== 0;
        const n = a[o + 2];
        // How many entries of `times` belong to this run.
        const held = legacy ? (t1 > t0 ? 2 : 1) : n;
        const from = at;
        at += held;
        if (!(t0 > 0) || !(t1 >= t0) || !(pct >= 0 && pct <= 100) || at > times.length) { skipped += 1; continue; }
        const resetAt = a[o + 4];
        const prec = a[o + 5];
        const iv = a[o + 11];
        const tz = a[o + 12];
        const rev = a[o + 13];
        list.push({
          t0, t1, n, pct,
          resetAt: resetAt === resetAt ? resetAt : null,
          prec: prec === prec ? prec : null,
          quality: TA_QUALITY[a[o + 6]] || 'unknown',
          seg: a[o + 7] || 0,
          src: TA_SRC[a[o + 8]] || 'dom',
          brk: (flags & TA_FLAG_BREAK) !== 0,
          trig: TA_TRIG[a[o + 10]] || 'unknown',
          iv: iv === iv ? iv : null,
          tz: tz === tz ? tz : null,
          rev: rev === rev ? rev : null,
          // Every reading's time: base + ts[k]. Absent for a single reading.
          ts: held > 1 ? times.subarray(from, at) : null,
          base,
          legacy,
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

  // Apply a retention window now (the user just chose a shorter one).
  async function prune(now, keepDays) {
    const db = await open();
    const tx = db.transaction(['chunks', 'events', 'meta'], 'readwrite');
    const done = taTxDone(tx);
    const meta = tx.objectStore('meta');
    const info = (await taReq(meta.get('info'))) || { k: 'info', firstT: null, lastPruneDay: 0, readings: null };
    const today = utcDay(now == null ? Date.now() : now);
    await pruneInTx(tx, today, cfg.retentionChoices.indexOf(keepDays) >= 0 ? keepDays : cfg.retentionDays, info);
    info.lastPruneDay = today;
    await taReq(meta.put(info));
    await done;
    return true;
  }

  // What is held, without loading it: for the "Your data" panel.
  //   firstEverT — the first reading ever recorded (survives pruning)
  //   earliestT / latestT — the oldest and newest reading still held
  async function overview() {
    const db = await open();
    const tx = db.transaction(['chunks', 'heads', 'meta'], 'readonly');
    const chunks = tx.objectStore('chunks');
    const [keys, headRows, info] = await Promise.all([
      taReq(chunks.getAllKeys()), taReq(tx.objectStore('heads').getAll()), taReq(tx.objectStore('meta').get('info')),
    ]);
    const days = {};
    keys.forEach((k) => { days[k[0]] = true; });
    const dayList = Object.keys(days).map(Number).sort((x, y) => x - y);
    let earliestT = null;
    if (dayList.length) {
      const first = await taReq(chunks.getAll(KeyRange.bound([dayList[0]], [dayList[0] + 1], false, true)));
      first.forEach((row) => { if (taValidChunk(row) && row.runs.length && (earliestT == null || row.runs[0] < earliestT)) earliestT = row.runs[0]; });
    }
    let latestT = null;
    headRows.forEach((h) => { if (h && Number.isFinite(h.t) && (latestT == null || h.t > latestT)) latestT = h.t; });
    let readings = info && info.readings != null ? info.readings : null;
    // Databases from the first test builds kept no count: count once, here.
    if (readings == null && keys.length) readings = readingsIn(await taReq(chunks.getAll()));
    return {
      firstEverT: info && info.firstT != null ? info.firstT : earliestT,
      earliestT, latestT,
      readings: readings || 0,
      daysWithData: dayList.length,
    };
  }

  // What a retention of keepDays would delete right now: for the confirmation.
  async function wouldPrune(now, keepDays) {
    const db = await open();
    const tx = db.transaction(['chunks'], 'readonly');
    const cutoff = utcDay(now == null ? Date.now() : now) - keepDays - cfg.retentionSlackDays;
    const rows = await taReq(tx.objectStore('chunks').getAll(KeyRange.upperBound([cutoff], true)));
    let fromT = null;
    let toT = null;
    const days = {};
    rows.forEach((row) => {
      if (!taValidChunk(row) || !row.runs.length) return;
      const w = row.v === 1 ? TA_RUN_W_V1 : TA_RUN_W;
      const first = row.runs[0];
      const last = row.runs[row.runs.length - w + 1];
      if (fromT == null || first < fromT) fromT = first;
      if (toT == null || last > toT) toT = last;
      days[row.day] = true;
    });
    return { readings: readingsIn(rows), days: Object.keys(days).length, fromT, toT };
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

  return { write, event, query, clear, prune, overview, wouldPrune, destroy, available: !!idb };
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
