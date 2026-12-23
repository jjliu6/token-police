// Local-only feature usage log (featureLogs): which in-product features get
// used, and whether a send actually landed. Shared by the service worker
// (writes) and the panel (export). No network I/O.
//
// Privacy rule: never store prompt or conversation text. Only counts, lengths,
// agent ids and outcomes pass the field whitelist below.

const FEATURE_LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FEATURE_LOG_MAX_ENTRIES = 5000;

const FEATURE_LOG_FIELDS = {
  action: 'string', intent: 'string', ok: 'boolean', agent: 'string', host: 'string',
  reviewer: 'string', source: 'string', sourceKind: 'string', pickMode: 'string',
  autoSend: 'boolean', send: 'boolean', messages: 'number', chars: 'number',
  promptChars: 'number', useFile: 'boolean', leftover: 'number', kind: 'string',
  targets: 'array', count: 'number', outcome: 'string', durationMs: 'number',
  reason: 'string',
  // Ask AIs: which task, how far it got, and an id so one step is counted once.
  task: 'string', stage: 'string', eid: 'string',
};

function cleanFeatureFields(fields) {
  const out = {};
  const src = fields && typeof fields === 'object' ? fields : {};
  Object.keys(FEATURE_LOG_FIELDS).forEach((k) => {
    const want = FEATURE_LOG_FIELDS[k];
    const v = src[k];
    if (v == null) return;
    if (want === 'string' && typeof v === 'string') out[k] = v.slice(0, 80);
    else if (want === 'boolean' && typeof v === 'boolean') out[k] = v;
    else if (want === 'number' && typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v);
    else if (want === 'array' && Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 40));
  });
  return out;
}

function makeFeatureEntry(event, fields, now) {
  return Object.assign({ timestamp: now == null ? Date.now() : now, event: String(event || '').slice(0, 40) }, cleanFeatureFields(fields));
}

function pruneFeatureLogs(logs, now) {
  now = now == null ? Date.now() : now;
  const cutoff = now - FEATURE_LOG_MAX_AGE_MS;
  return (Array.isArray(logs) ? logs : [])
    .filter((e) => e && Number(e.timestamp) >= cutoff)
    .sort((a, b) => Number(a.timestamp) - Number(b.timestamp))
    .slice(-FEATURE_LOG_MAX_ENTRIES);
}

function featureLogsJson(logs) {
  return JSON.stringify((Array.isArray(logs) ? logs : []).slice()
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp)), null, 2);
}

// Writes are serialized: several tabs can log at once, and get→set pairs
// would otherwise drop entries.
let featureLogQueue = Promise.resolve();

function logFeature(event, fields) {
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return Promise.resolve();
  const entry = makeFeatureEntry(event, fields);
  featureLogQueue = featureLogQueue.then(() => new Promise((resolve) => {
    chrome.storage.local.get(['featureLogs', 'featureLogOff'], (res) => {
      // Switched off in Insights: nothing new is written. What is there stays until cleared.
      if (res && res.featureLogOff === true) { resolve(); return; }
      const have = (res && res.featureLogs) || [];
      if (entry.eid && have.some((e) => e && e.eid === entry.eid)) { resolve(); return; }
      const logs = pruneFeatureLogs([...have, entry], entry.timestamp);
      chrome.storage.local.set({ featureLogs: logs }, resolve);
    });
  })).catch(() => {});
  return featureLogQueue;
}

function clearFeatureLogs() {
  featureLogQueue = featureLogQueue.then(() => new Promise((resolve) => {
    chrome.storage.local.set({ featureLogs: [] }, resolve);
  })).catch(() => {});
  return featureLogQueue;
}
