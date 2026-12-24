// Local-only feature & activity usage log (featureLogs): records workflow stages
// (suggested, selected, prefilled, sent, reply, returned, draft_kept, fill_failed)
// using a strict field whitelist. Never stores prompt, conversation, URL, or account text.

const FEATURE_LOG_DEFAULT_DAYS = 30;
const FEATURE_LOG_RETENTION_CHOICES = [30, 90, 180, 365];
const FEATURE_LOG_MAX_ENTRIES = 10000;

const FEATURE_LOG_FIELDS = {
  eid: 'string',
  task: 'string',
  stage: 'string',
  action: 'string',
  intent: 'string',
  ok: 'boolean',
  agent: 'string',
  host: 'string',
  reviewer: 'string',
  source: 'string',
  sourceKind: 'string',
  pickMode: 'string',
  autoSend: 'boolean',
  send: 'boolean',
  messages: 'number',
  chars: 'number',
  promptChars: 'number',
  useFile: 'boolean',
  leftover: 'number',
  kind: 'string',
  targets: 'array',
  count: 'number',
  outcome: 'string',
  durationMs: 'number',
  reason: 'string',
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
  const ts = now == null ? Date.now() : now;
  const cleaned = cleanFeatureFields(fields);
  if (!cleaned.eid) {
    cleaned.eid = `${ts}-${Math.random().toString(36).slice(2, 9)}`;
  }
  return Object.assign({ timestamp: ts, event: String(event || '').slice(0, 40) }, cleaned);
}

function resolveFeatureRetentionDays(cfg) {
  const d = Number(cfg && cfg.retentionDays);
  return FEATURE_LOG_RETENTION_CHOICES.includes(d) ? d : FEATURE_LOG_DEFAULT_DAYS;
}

function pruneFeatureLogs(logs, now, retentionDays) {
  const tNow = now == null ? Date.now() : now;
  const days = FEATURE_LOG_RETENTION_CHOICES.includes(Number(retentionDays)) ? Number(retentionDays) : FEATURE_LOG_DEFAULT_DAYS;
  const cutoff = tNow - days * 24 * 60 * 60 * 1000;
  const seen = new Set();
  const kept = [];
  const sorted = (Array.isArray(logs) ? logs : [])
    .filter((e) => e && Number(e.timestamp) >= cutoff)
    .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  for (const e of sorted) {
    if (e.eid) {
      if (seen.has(e.eid)) continue;
      seen.add(e.eid);
    }
    kept.push(e);
  }
  return kept.slice(-FEATURE_LOG_MAX_ENTRIES);
}

function featureLogsJson(logs) {
  return JSON.stringify((Array.isArray(logs) ? logs : []).slice()
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp)), null, 2);
}

let featureLogQueue = Promise.resolve();

function logFeature(event, fields) {
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return Promise.resolve();
  const entry = makeFeatureEntry(event, fields);
  featureLogQueue = featureLogQueue.then(() => new Promise((resolve) => {
    chrome.storage.local.get(['featureLogs', 'tpActivityCfg'], (res) => {
      const cfg = (res && res.tpActivityCfg) || {};
      if (cfg.paused) { resolve(); return; }
      const nextCfg = cfg.startedAt ? cfg : Object.assign({}, cfg, {
        startedAt: entry.timestamp,
        retentionDays: resolveFeatureRetentionDays(cfg),
        paused: false,
        pauses: Array.isArray(cfg.pauses) ? cfg.pauses : [],
      });
      const logs = pruneFeatureLogs([...((res && res.featureLogs) || []), entry], entry.timestamp, nextCfg.retentionDays);
      chrome.storage.local.set({ featureLogs: logs, tpActivityCfg: nextCfg }, resolve);
    });
  })).catch(() => {});
  return featureLogQueue;
}

function clearFeatureLogs() {
  featureLogQueue = featureLogQueue.then(() => new Promise((resolve) => {
    chrome.storage.local.get(['tpActivityCfg'], (res) => {
      const prev = (res && res.tpActivityCfg) || {};
      const nextCfg = Object.assign({}, prev, {
        startedAt: Date.now(),
        pauses: [],
      });
      chrome.storage.local.set({ featureLogs: [], tpActivityCfg: nextCfg }, resolve);
    });
  })).catch(() => {});
  return featureLogQueue;
}
