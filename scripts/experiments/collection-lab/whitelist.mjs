// Allowlist for anything that leaves a provider read. Unknown fields are
// dropped, never passed through; values that look like secrets or personal
// identifiers reject the whole observation rather than being stored masked.

import { OBSERVATION_FIELDS, PROVIDERS } from './capability-matrix.mjs';

const KNOWN_AGENTS = new Set(PROVIDERS.flatMap((p) => p.agents));
const KNOWN_WINDOWS = new Set(PROVIDERS.flatMap((p) => p.windows.map((w) => `${w.agentId}/${w.windowKey}`)));
const SOURCES = new Set(['api', 'dom', 'synthetic']);
const TRIGGERS = new Set(['scheduled', 'manual', 'recovery']);
const MODES = new Set(['transient', 'resident', 'standard']);
const PRECISIONS = new Set(['exact', 'minute', 'hour', 'day', 'unknown']);

const SECRETISH = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,     // email
  /\bbearer\s+[a-z0-9._~+/-]+/i,                 // auth header value
  /\b(session|token|cookie|csrf|auth|sid|jwt)\b\s*[:=]/i,
  /\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}/,   // JWT
  /https?:\/\//i,                                // URLs never belong in an observation
];

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function looksSecret(v) {
  return typeof v === 'string' && SECRETISH.some((re) => re.test(v));
}

// Returns { ok: true, obs } or { ok: false, reason }.
export function sanitizeObservation(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'not_object' };
  for (const v of Object.values(raw)) {
    if (looksSecret(v)) return { ok: false, reason: 'secret_like_value' };
  }
  if (!KNOWN_AGENTS.has(raw.agentId)) return { ok: false, reason: 'unknown_agent' };
  if (!KNOWN_WINDOWS.has(`${raw.agentId}/${raw.windowKey}`)) return { ok: false, reason: 'unknown_window' };
  const observedAt = finiteOrNull(raw.observedAt);
  if (observedAt == null) return { ok: false, reason: 'no_observed_at' };

  const pct = finiteOrNull(raw.pctLeft);
  // A percentage outside 0..100 is not a percentage; never clamp it into one.
  const pctLeft = pct != null && pct >= 0 && pct <= 100 ? pct : null;
  if (pct != null && pctLeft == null) return { ok: false, reason: 'pct_out_of_range' };

  const obs = {};
  for (const k of OBSERVATION_FIELDS) {
    if (raw[k] !== undefined) obs[k] = raw[k];
  }
  obs.pctLeft = pctLeft;
  obs.unit = pctLeft != null ? 'percent' : (raw.unit === 'unknown' ? 'unknown' : 'unavailable');
  obs.resetAt = finiteOrNull(raw.resetAt);
  obs.resetPrecision = PRECISIONS.has(raw.resetPrecision) ? raw.resetPrecision : 'unknown';
  obs.providerUpdatedAt = finiteOrNull(raw.providerUpdatedAt);
  obs.source = SOURCES.has(raw.source) ? raw.source : 'synthetic';
  if (raw.trigger !== undefined && !TRIGGERS.has(raw.trigger)) return { ok: false, reason: 'bad_trigger' };
  if (raw.mode !== undefined && !MODES.has(raw.mode)) return { ok: false, reason: 'bad_mode' };
  obs.intervalMin = finiteOrNull(raw.intervalMin);
  obs.definitionRev = Number.isInteger(raw.definitionRev) ? raw.definitionRev : 1;
  obs.tzOffsetMin = finiteOrNull(raw.tzOffsetMin);
  for (const k of Object.keys(obs)) if (obs[k] === undefined) delete obs[k];
  return { ok: true, obs };
}

// Export only aggregate, allowlisted facts. Observations are re-sanitized so a
// store that was tampered with still cannot leak fields on export.
export function exportDataset(store, meta = {}) {
  const rows = [];
  for (const o of store.observations()) {
    const r = sanitizeObservation(o);
    if (r.ok) rows.push(r.obs);
  }
  return {
    schema: 'collection-lab/2',
    synthetic: meta.synthetic !== false,
    fields: OBSERVATION_FIELDS.slice(),
    rows,
    events: store.events().map(sanitizeEvent).filter(Boolean),
  };
}

// Collector events are closed vocabularies. Provider-supplied strings never
// become a type or reason: anything outside these sets is 'unknown' (reason)
// or dropped (event).
export const EVENT_TYPES = Object.freeze([
  'start_refused', 'started', 'stopped', 'recovered',
  'attempt', 'success', 'failure', 'skip', 'gap', 'blocked',
  'paused', 'resumed', 'resume_noop', 'user_closed',
  'tab_open', 'tab_reload', 'tab_left_open', 'unowned_lab_tab',
  'tab_cap_fallback', 'fallback_standard', 'deadline', 'discarded_after_stop',
]);

export const REASONS = Object.freeze([
  'not_opted_in', 'in_flight', 'offline', 'sleeping', 'discarded',
  'network', 'timeout', 'frozen', 'disconnected', 'http_4xx', 'http_5xx',
  'rate_limited', 'logged_out', 'auth_401', 'auth_403', 'unsupported',
  'empty_or_rejected', 'read_threw', 'user', 'tab_lost', 'tab_navigated',
  'unowned_lab_tab', 'unknown',
]);

// Reasons a provider read may report about itself; everything else is 'unknown'.
export const PROVIDER_REASONS = Object.freeze(['network', 'timeout', 'frozen', 'disconnected']);

const EVENT_TYPE_SET = new Set(EVENT_TYPES);
const REASON_SET = new Set(REASONS);
const PROVIDER_IDS = new Set(PROVIDERS.map((p) => p.id));
const EVENT_NUMBERS = ['waitMs', 'missed', 'overdueMs', 'latencyMs', 'stored', 'changed', 'equal', 'rejected', 'adopted', 'closed', 'leftUnowned'];

export function enumReason(r) {
  return REASON_SET.has(r) ? r : 'unknown';
}

export function finiteNonNeg(v, max = Number.MAX_SAFE_INTEGER) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : null;
}

export function sanitizeEvent(e) {
  if (!e || !EVENT_TYPE_SET.has(e.type) || finiteNonNeg(e.t) == null) return null;
  const out = {
    t: e.t,
    provider: PROVIDER_IDS.has(e.provider) ? e.provider : null,
    type: e.type,
    reason: e.reason == null ? null : enumReason(e.reason),
    mode: MODES.has(e.mode) ? e.mode : null,
  };
  for (const k of EVENT_NUMBERS) {
    const n = finiteNonNeg(e[k]);
    if (n != null) out[k] = n;
  }
  return out;
}
