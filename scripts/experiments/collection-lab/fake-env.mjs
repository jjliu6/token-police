// Fakes for the collection lab: clock, tabs, storage, provider source and
// observation store. No browser, network, account or credential is involved;
// the provider source only returns scripted synthetic readings.

export function createClock(start = Date.UTC(2026, 11, 21, 0, 0, 0)) {
  let t = start;
  return {
    now: () => t,
    advance(ms) { t += ms; return t; },
    set(ms) { t = ms; return t; },
  };
}

// Mirrors the subset of the extension tabs API the collector needs. `stats` lets tests
// assert focus steals, peak concurrency and page loads.
export function createTabs() {
  let nextId = 100;
  const tabs = new Map();
  const listeners = [];
  const stats = { created: 0, reloads: 0, removed: 0, foregroundSteals: 0, peakOpen: 0 };
  function emitRemoved(id) { listeners.slice().forEach((fn) => fn(id)); }
  return {
    stats,
    create({ url, active }) {
      const id = nextId++;
      if (active) stats.foregroundSteals++;
      tabs.set(id, { id, url, active: !!active, discarded: false, frozen: false });
      stats.created++;
      stats.peakOpen = Math.max(stats.peakOpen, tabs.size);
      return id;
    },
    get(id) { const t = tabs.get(id); return t ? { ...t } : null; },
    query() { return [...tabs.values()].map((t) => ({ ...t })); },
    reload(id) {
      const t = tabs.get(id);
      if (!t) return false;
      stats.reloads++;
      t.discarded = false;
      return true;
    },
    remove(id) {
      if (!tabs.delete(id)) return false;
      stats.removed++;
      emitRemoved(id);
      return true;
    },
    // Test helpers: simulate browser / user behaviour.
    userClose(id) { return this.remove(id); },
    discard(id) { const t = tabs.get(id); if (t) t.discarded = true; },
    freeze(id, on = true) { const t = tabs.get(id); if (t) t.frozen = on; },
    navigate(id, url) { const t = tabs.get(id); if (t) t.url = url; },
    // Remove without notifying listeners: the worker was asleep when it happened.
    removeSilently(id) { return tabs.delete(id); },
    openUnowned(url) { const id = nextId++; tabs.set(id, { id, url, active: false, discarded: false, frozen: false }); return id; },
    onRemoved(fn) { listeners.push(fn); },
    clearListeners() { listeners.length = 0; },
  };
}

export function createKv(initial = {}) {
  let data = structuredClone(initial);
  return {
    get: (k) => (data[k] === undefined ? undefined : structuredClone(data[k])),
    set: (k, v) => { data[k] = structuredClone(v); },
    clear: () => { data = {}; },
    dump: () => structuredClone(data),
  };
}

// Scripted provider source. `truth(agentId, windowKey, t)` gives the hidden
// synthetic pctLeft; `script` entries override results for the next reads of
// a provider (e.g. { status: 'http', code: 429, retryAfterMs: 600000 }).
// A script entry of { status: 'deferred' } returns a promise the test
// resolves via `releaseDeferred(providerId, result)`; { status: 'hang' }
// never settles, so only the collector's deadline can release it.
export function createSource({ clock, tabs, windows, truth }) {
  const script = {};
  const deferred = {};
  const stats = { requests: 0, byProvider: {} };
  return {
    stats,
    queue(providerId, ...results) { (script[providerId] ||= []).push(...results); },
    releaseDeferred(providerId, result) {
      const d = deferred[providerId];
      if (!d) throw new Error(`no deferred read for ${providerId}`);
      delete deferred[providerId];
      d(result ?? this.okResult(providerId));
    },
    okResult(providerId, extra = {}) {
      const now = clock.now();
      return {
        status: 'ok',
        latencyMs: 800,
        readings: windows[providerId].map((w) => ({
          agentId: w.agentId,
          windowKey: w.windowKey,
          pctLeft: truth(w.agentId, w.windowKey, now),
          observedAt: now,
          source: 'synthetic',
          ...extra,
        })),
      };
    },
    read(providerId, { tabId }) {
      stats.requests++;
      stats.byProvider[providerId] = (stats.byProvider[providerId] || 0) + 1;
      const tab = tabs.get(tabId);
      if (!tab) return Promise.resolve({ status: 'disconnected' });
      if (tab.discarded || tab.frozen) return Promise.resolve({ status: 'timeout', reason: 'frozen' });
      const next = script[providerId]?.shift();
      if (next?.status === 'deferred') return new Promise((resolve) => { deferred[providerId] = resolve; });
      if (next?.status === 'hang') {
        stats.hung = (stats.hung || 0) + 1;
        return new Promise(() => {});
      }
      if (next) return Promise.resolve(next);
      return Promise.resolve(this.okResult(providerId));
    },
  };
}

export function createStore() {
  const obs = [];
  const evs = [];
  const last = new Map();
  return {
    addObservation(o) {
      const key = `${o.agentId}/${o.windowKey}/${o.definitionRev ?? 1}`;
      const prev = last.get(key);
      const kind = prev == null ? 'first' : (prev === o.pctLeft ? 'equal' : 'changed');
      last.set(key, o.pctLeft);
      obs.push({ ...o, sample: kind });
      return kind;
    },
    log(e) { evs.push(e); },
    observations: () => obs.slice(),
    events: () => evs.slice(),
    prune(beforeT) {
      const keep = obs.filter((o) => o.observedAt >= beforeT);
      obs.length = 0;
      obs.push(...keep);
    },
    deleteAll() { obs.length = 0; evs.length = 0; last.clear(); },
    bytes: () => Buffer.byteLength(JSON.stringify({ obs, evs })),
  };
}
