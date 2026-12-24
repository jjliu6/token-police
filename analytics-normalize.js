// Usage Analytics — normalisation (pure functions, no I/O).
//
// Shared by the service worker (importScripts), the Analytics page (<script>)
// and the Node tests. Turns one freshly scraped agent payload into a list of
// small, whitelisted "observations":
//
//   { agentId, limitKey, t, pct, resetAt, resetPrec, resetQuality, src,
//     trig, iv, tz, rev }
//
// Each observation is a fact with a time: what one quota window read at the
// moment it was read, how it was read (page or API, automatic or manual),
// what the auto-check interval was then, and the clock's UTC offset then.
// Product names, units and quota pools are definitions, kept apart from the
// facts (ANALYTICS_PRODUCTS / ANALYTICS_WINDOWS) so they can change later
// without rewriting history.
//
// Rules that matter for honest statistics:
// - Only the payload that was just scraped is read. background.js merges a
//   fresh Cursor payload with the cached one so the card keeps its fields; that
//   merged object must never be used here, or an old 45% would be recorded again
//   as if it had been observed a second time.
// - A quota window is identified by a stable key, never by its array index and
//   never by a label that may be translated or renamed.
// - Relative reset text ("in 2 hr 13 min") is resolved against the moment it
//   was scraped, and carries a precision so that rounding drift between two
//   scrapes is not mistaken for a new cycle.

const ANALYTICS_SCHEMA = 2;

const TA_MIN = 60000;
const TA_HOUR = 60 * TA_MIN;
const TA_DAY = 24 * TA_HOUR;

// Every statistical threshold lives here, not in the UI.
const ANALYTICS_CFG = {
  // Keep this many local calendar days of history (plus slack for time zones).
  // The user can choose another value from retentionChoices.
  retentionDays: 90,
  retentionChoices: [30, 90, 180, 365],
  retentionSlackDays: 2,
  // How far apart two readings may be and still be compared (analyticsGapLimit).
  // The limit follows the auto-check interval that was configured when the
  // later reading was taken: 1.25 × interval + 5 min, so a check that fires a
  // few seconds or minutes late still counts. Never below gapBaseMs (manual
  // refreshes, short intervals), never above gapCapMs.
  gapBaseMs: 75 * TA_MIN,
  gapFactor: 1.25,
  gapPadMs: 5 * TA_MIN,
  gapCapMs: 305 * TA_MIN,
  // A rise of up to this many points is rounding noise (API vs DOM); a larger
  // rise breaks the comparable chain (reset, plan change, account switch…).
  riseTolPp: 1,
  // Slack added when deciding whether two reset times name the same cycle.
  resetSlackMs: 2 * TA_MIN,
  // A finished cycle counts toward utilisation only if it was last seen within
  // one comparable step of its reset (analyticsGapLimit), or was seen at 0%.
  // The figure is then a lower bound ("at least")…
  // …and is called "about" only when it was seen this close to the reset.
  tightEndGapMs: 15 * TA_MIN,
  // Heat map. Blocks are 1, 2, 3 or 6 hours wide, chosen from how far apart
  // the readings around a decrease typically were (heatBucketFor): a block
  // must be wide enough that most steps fall inside one block. A step that
  // still crosses a block edge is only "possible" activity for each block it
  // overlaps by at least heatMinOverlapMs (or half its own length). A block
  // counts as observed on a day once readings cover heatMinCoverShare of it;
  // fewer observed days than lowSampleDays is "low sample".
  heatBuckets: [[20 * TA_MIN, 1], [40 * TA_MIN, 2], [80 * TA_MIN, 3]],
  heatBucketMax: 6,
  heatMinOverlapMs: 5 * TA_MIN,
  heatMinCoverShare: 0.25,
  lowSampleDays: 3,
  // Data older than this is flagged stale on the dashboard.
  staleMs: 24 * TA_HOUR,
  // Period comparison (last 7 complete days vs the 7 before).
  compareDays: 7,
  compareMinCoveredDays: 5,
  compareMinBasePp: 10,
  compareMinChangePct: 25,
  // Insights.
  underuseMaxPct: 30,
  underuseMinCycles: 2,
  spareMinPct: 50,
};

// The longest gap across which two readings are still compared, given the
// auto-check interval (minutes) configured when the later one was taken.
// 15 or 30 min → 75 min · 60 → 80 · 120 → 155 · 240 → 305 · off/manual → 75.
function analyticsGapLimit(intervalMin, cfg) {
  const c = cfg || ANALYTICS_CFG;
  const iv = Number(intervalMin);
  if (!(iv > 0)) return c.gapBaseMs;
  return Math.max(c.gapBaseMs, Math.min(c.gapCapMs, iv * TA_MIN * c.gapFactor + c.gapPadMs));
}

// Who makes each tracked product, as far as the extension can tell from where
// it reads the numbers. `kind` in agents.js (chat / code) describes where a
// prompt is sent, not what the quota was spent on — nothing here says what a
// person used a product for.
const ANALYTICS_PRODUCTS = {
  'claude-code': { provider: 'anthropic', product: 'claude', surface: 'claude.ai usage settings' },
  codex: { provider: 'openai', product: 'codex', surface: 'chatgpt.com usage settings' },
  'grok-build': { provider: 'xai', product: 'supergrok', surface: 'grok.com usage dialog' },
  cursor: { provider: 'cursor', product: 'cursor', surface: 'cursor.com spending dashboard' },
  'grok-bot': { provider: 'cursor', product: 'grok-bot', surface: 'cursor.com spending dashboard' },
  gemini: { provider: 'google', product: 'gemini', surface: 'gemini.google.com usage page' },
};

// Quota windows per agent. `key` is the permanent id stored in history.
// `unit` is what the number means; `rev` is bumped when a window keeps its key
// but its meaning changes (different unit, different pool, different rules) —
// readings with different revs are never compared. `pool` names the quota the
// window draws on: two windows share a pool only when that is known for
// certain, and then they are never counted twice.
// `labels` are every label the scrapers have ever emitted for that window
// (including older localised ones). `periodMs` is the nominal length when it
// is known; `fullReset` says the window is believed to return to 100% at a
// fixed moment, which is what cycle utilisation needs. Windows we cannot
// vouch for (Gemini "Current usage", anything unknown) are snapshot-only.
// `scope` says whether the window limits the product's default activity at the
// same time as that product's other 'default' windows ('default'), draws on a
// pool of its own that does not block them ('independent'), or is not known
// ('unknown'). Only 'default' may ever feed a "what is left" headline; unknown
// is never guessed. Capabilities shared by a whole product (does the provider
// share the allowance across devices, is a raw amount exposed) live in
// ANALYTICS_CAPABILITIES.
const ANALYTICS_WINDOWS = {
  'claude-code': [
    { key: 'weekly', labels: ['Weekly (All models)', 'Weekly 额度 (All models)'], i18n: 'weeklyAll', periodMs: 7 * TA_DAY, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'anthropic:claude:weekly' },
    { key: 'session_5h', labels: ['Session (5h)', '当前会话 (5h)'], i18n: 'session5h', periodMs: 5 * TA_HOUR, fullReset: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'anthropic:claude:session_5h' },
  ],
  codex: [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'openai:codex:weekly' },
    { key: 'five_hour', labels: ['5-hour limit', '5 小时额度'], i18n: 'fiveHour', periodMs: 5 * TA_HOUR, fullReset: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'openai:codex:five_hour' },
  ],
  'grok-build': [
    { key: 'weekly', labels: ['Weekly (SuperGrok)', 'Weekly 额度 (SuperGrok)'], i18n: 'weeklyGrok', periodMs: 7 * TA_DAY, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'xai:supergrok:weekly' },
  ],
  cursor: [
    { key: 'cursor_models', labels: ['Cursor Models'], i18n: 'cursorModels', periodMs: null, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'cursor:plan:cursor_models' },
    { key: 'other_models', labels: ['Other Models'], i18n: 'otherModels', periodMs: null, fullReset: true, scope: 'independent', unit: 'percent_remaining', rev: 1, pool: 'cursor:plan:other_models' },
  ],
  'grok-bot': [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'cursor:grok-bot:weekly' },
  ],
  gemini: [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true, scope: 'default', unit: 'percent_remaining', rev: 1, pool: 'google:gemini:weekly' },
    // The page does not say how long this window is. Do not guess.
    { key: 'current', labels: ['Current usage', '当前用量'], i18n: 'currentUsage', periodMs: null, fullReset: false, scope: 'unknown', unit: 'percent_remaining', rev: 1, pool: 'google:gemini:current' },
  ],
};

// What is known about a product as a whole. `account`: does the provider's own
// documentation say the allowance is shared across the surfaces and devices of
// one account ('shared_documented'; 'shared_plan_dependent' when that depends
// on the plan or workspace), or has it not been checked ('unverified'). None of
// this has been confirmed on a real signed-in account yet (`verified`), and a
// shared meter is never device attribution: a fall can come from any surface.
// `raw`: no page the extension reads exposes a raw amount for a quota window
// (tokens, requests, credits) next to the percentage, so none is stored and
// none is ever derived from a percentage.
const ANALYTICS_CAPABILITIES = {
  'claude-code': { account: 'shared_documented', verified: 'not_live_tested', raw: null },
  codex: { account: 'shared_plan_dependent', verified: 'not_live_tested', raw: null },
  'grok-build': { account: 'unverified', verified: 'not_live_tested', raw: null },
  cursor: { account: 'unverified', verified: 'not_live_tested', raw: null },
  'grok-bot': { account: 'unverified', verified: 'not_live_tested', raw: null },
  gemini: { account: 'unverified', verified: 'not_live_tested', raw: null },
};
const ANALYTICS_UNKNOWN_CAPABILITY = { account: 'unverified', verified: 'not_live_tested', raw: null };

function analyticsWindowDefs(agentId) {
  return Object.prototype.hasOwnProperty.call(ANALYTICS_WINDOWS, agentId) ? ANALYTICS_WINDOWS[agentId] : null;
}

function analyticsWindowDef(agentId, limitKey) {
  const defs = analyticsWindowDefs(agentId) || [];
  for (let i = 0; i < defs.length; i++) { if (defs[i].key === limitKey) return defs[i]; }
  return null;
}

// How a window may be used: 'default' (limits the product's normal activity
// along with its other default windows), 'independent' (its own pool) or
// 'unknown'. A window with no definition (an "x_" key, an unknown product) is
// 'unknown' — never guessed.
function analyticsWindowScope(agentId, limitKey) {
  const def = analyticsWindowDef(agentId, limitKey);
  return def && def.scope ? def.scope : 'unknown';
}

// Predicate for a scope-aware "what is left" choice (see limitingQuotaWindow in
// agents.js): true only for a window known to limit default activity. A limit
// the scraper itself marked as a separate pool (pool: 'alt') never qualifies.
function analyticsIsDefaultScope(agentId, limit) {
  if (!limit || typeof limit !== 'object' || limit.pool === 'alt') return false;
  const key = analyticsLimitKey(agentId, limit.label);
  return !!key && analyticsWindowScope(agentId, key) === 'default';
}

// Tracking periods. ctl.seg[agentId] is a counter that goes up by one each time
// a new period begins (account or plan changed); missing means 0. It covers
// every window of that product. ctl.segTimes[agentId] (optional) is when the
// latest period began.
function analyticsCurrentSeg(ctl, agentId) {
  const n = ctl && ctl.seg ? Number(ctl.seg[agentId]) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// A copy of ctl with a new tracking period begun for the given products at
// `at`. Pure: the caller saves it.
function analyticsAdvanceSeg(ctl, agentIds, at) {
  const next = Object.assign({}, ctl);
  const seg = Object.assign({}, next.seg);
  const times = Object.assign({}, next.segTimes);
  const when = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  (agentIds || []).forEach((id) => {
    seg[id] = analyticsCurrentSeg(next, id) + 1;
    times[id] = Math.max(when, Number(times[id]) || 0);
  });
  next.seg = seg;
  next.segTimes = times;
  next.segAt = when;
  return next;
}

// Everything a later reader needs to interpret the stored keys: one entry per
// known window, in side-panel order. Exported with the data.
function analyticsDefinitions() {
  const out = [];
  Object.keys(ANALYTICS_WINDOWS).forEach((agentId) => {
    const prod = ANALYTICS_PRODUCTS[agentId] || {};
    ANALYTICS_WINDOWS[agentId].forEach((w) => {
      out.push({
        agent_id: agentId,
        limit_key: w.key,
        provider_id: prod.provider || null,
        product_id: prod.product || null,
        surface: prod.surface || null,
        quota_pool_id: w.pool,
        observed_labels: w.labels.slice(),
        measurement_unit: w.unit,
        definition_rev: w.rev,
        nominal_period_ms: w.periodMs,
        resets_to_full: !!w.fullReset,
        scope: w.scope || 'unknown',
        account_coverage: (ANALYTICS_CAPABILITIES[agentId] || ANALYTICS_UNKNOWN_CAPABILITY).account,
        coverage_verified: (ANALYTICS_CAPABILITIES[agentId] || ANALYTICS_UNKNOWN_CAPABILITY).verified,
        raw_amount: (ANALYTICS_CAPABILITIES[agentId] || ANALYTICS_UNKNOWN_CAPABILITY).raw ? 'exposed' : 'not_exposed',
        valid_from: null,
        valid_to: null,
      });
    });
  });
  return out;
}

// Unknown windows still get a stable, harmless key derived from their label
// ("x_fable_weekly") so a new bar on a page shows up as a snapshot instead of
// being dropped or merged into another window.
function analyticsSlug(label) {
  const s = String(label == null ? '' : label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return s || 'unnamed';
}

function analyticsLimitKey(agentId, label) {
  const defs = analyticsWindowDefs(agentId);
  if (!defs) return null;
  const want = String(label == null ? '' : label).trim();
  for (let i = 0; i < defs.length; i++) {
    if (defs[i].labels.indexOf(want) >= 0) return defs[i].key;
  }
  return 'x_' + analyticsSlug(want);
}

// 0–100, a real number. null, '', NaN, negatives and >100 are all refused;
// a legitimate 0 is kept (that is the reading we care most about).
function analyticsValidPct(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
}

const TA_ZONES = {
  PT: 'America/Los_Angeles', PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles',
  MT: 'America/Denver', MST: 'America/Denver', MDT: 'America/Denver',
  CT: 'America/Chicago', CST: 'America/Chicago', CDT: 'America/Chicago',
  ET: 'America/New_York', EST: 'America/New_York', EDT: 'America/New_York',
  UTC: 'UTC', GMT: 'UTC',
};
const TA_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TA_WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// Wall-clock fields in a named zone for a given instant.
function taZoneParts(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  const out = {};
  f.formatToParts(new Date(ms)).forEach((p) => { if (p.type !== 'literal') out[p.type] = Number(p.value); });
  return out;
}

// The instant at which a zone's wall clock reads y-m-d h:mi. Local time when
// no zone is given (the usage pages render in the browser's own zone).
function taWallToMs(y, mo, d, h, mi, zone) {
  if (!zone) {
    const local = new Date(y, mo, d, h, mi, 0, 0).getTime();
    return Number.isFinite(local) ? local : null;
  }
  const want = Date.UTC(y, mo, d, h, mi, 0, 0);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    let p;
    try { p = taZoneParts(guess, zone); } catch (e) { return null; }
    const got = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = want - got;
    if (!diff) break;
    guess += diff;
  }
  return guess;
}

function taHour12(h, ap) {
  let hour = Number(h);
  const tag = String(ap || '').toUpperCase();
  if (tag === 'PM' && hour < 12) hour += 12;
  if (tag === 'AM' && hour === 12) hour = 0;
  return hour;
}

function taMonthIndex(name) {
  return TA_MONTHS.indexOf(String(name || '').toLowerCase().slice(0, 3));
}

// Resolve a scraped "Resets …" string against the moment it was scraped.
// Returns { at, prec, quality } or null when the text says nothing usable.
//   at      — UTC ms of the next reset (best estimate)
//   prec    — how far off `at` may be, in ms (the smallest unit the text shows)
//   quality — 'confirmed' for an absolute date/time, 'estimated' for a countdown
function analyticsParseReset(text, nowMs) {
  if (text == null) return null;
  const now = Number(nowMs);
  if (!Number.isFinite(now)) return null;
  let s = String(text).trim().replace(/\s+/g, ' ');
  if (!s) return null;

  let zone = null;
  const zm = s.match(/\s*\(?\b(PT|PST|PDT|MT|MST|MDT|CT|CST|CDT|ET|EST|EDT|UTC|GMT)\)?\s*$/);
  if (zm) { zone = TA_ZONES[zm[1]]; s = s.slice(0, zm.index).trim(); }
  s = s.replace(/^(?:on|at)\s+/i, '');

  const ok = (at, prec, quality) => {
    if (at == null || !Number.isFinite(at)) return null;
    // A reset more than a day behind us or more than ~13 months ahead is a
    // misread, not a schedule.
    if (at < now - TA_DAY || at > now + 400 * TA_DAY) return null;
    return { at, prec, quality };
  };
  const base = new Date(now);
  let m;

  // Countdowns: "in 6d 4h", "in 1 hr 58 min", "in 2 days", "(16 days)",
  // "23 hours and 4 minutes left". The date part of "9月3日 (23 hours … left)"
  // is less precise than its countdown, so the countdown wins.
  const countdown = /^in\s/i.test(s) || /\bleft\b/i.test(s) || /\(\s*\d+\s*days?\s*\)/i.test(s);
  if (countdown) {
    const body = s.replace(/^in\s+/i, '');
    const dm = body.match(/(\d+)\s*(?:days?|d)\b/i);
    const hm = body.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i);
    const mm = body.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i);
    if (dm || hm || mm) {
      const at = now + (dm ? Number(dm[1]) * TA_DAY : 0) + (hm ? Number(hm[1]) * TA_HOUR : 0) + (mm ? Number(mm[1]) * TA_MIN : 0);
      const prec = mm ? TA_MIN : hm ? TA_HOUR : TA_DAY;
      return ok(at, prec, 'estimated');
    }
  }

  // "9月26日" — a date with no time of day.
  if ((m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/))) {
    let at = taWallToMs(base.getFullYear(), Number(m[1]) - 1, Number(m[2]), 0, 0, zone);
    if (at != null && at < now - TA_DAY) at = taWallToMs(base.getFullYear() + 1, Number(m[1]) - 1, Number(m[2]), 0, 0, zone);
    return ok(at, TA_DAY, 'estimated');
  }

  // "August 28, 2026 at 2:20 AM", "Sep 26, 2026 at 3:00 AM", "Sep 6 at 8:29 AM", "Dec 19, 5:00 PM"
  if ((m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{4}))?,?(?:\s+at)?\s+(\d{1,2}):(\d{2})\s*([AP]M)?$/i))) {
    const mo = taMonthIndex(m[1]);
    if (mo < 0) return null;
    const hour = taHour12(m[4], m[6]);
    let at;
    if (m[3]) at = taWallToMs(Number(m[3]), mo, Number(m[2]), hour, Number(m[5]), zone);
    else {
      at = taWallToMs(base.getFullYear(), mo, Number(m[2]), hour, Number(m[5]), zone);
      // December showing "Jan 3": the reset is next year.
      if (at != null && at < now - TA_DAY) at = taWallToMs(base.getFullYear() + 1, mo, Number(m[2]), hour, Number(m[5]), zone);
    }
    return ok(at, TA_MIN, 'confirmed');
  }

  // "Saturday 5:00 PM" — the next time that weekday and hour come round.
  if ((m = s.match(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*\.?,?\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AP]M)?$/i))) {
    const target = TA_WEEKDAYS.indexOf(m[1].toLowerCase().slice(0, 3));
    const hour = taHour12(m[2], m[4]);
    for (let add = 0; add <= 7; add++) {
      const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + add);
      if (day.getDay() !== target) continue;
      const at = taWallToMs(day.getFullYear(), day.getMonth(), day.getDate(), hour, Number(m[3]), zone);
      if (at != null && at > now) return ok(at, TA_MIN, 'confirmed');
    }
    return null;
  }

  // "8:12 PM" — today, or tomorrow if that time has passed.
  if ((m = s.match(/^(\d{1,2}):(\d{2})\s*([AP]M)?$/i))) {
    const hour = taHour12(m[1], m[3]);
    let at = taWallToMs(base.getFullYear(), base.getMonth(), base.getDate(), hour, Number(m[2]), zone);
    if (at != null && at <= now) at = taWallToMs(base.getFullYear(), base.getMonth(), base.getDate() + 1, hour, Number(m[2]), zone);
    return ok(at, TA_MIN, 'confirmed');
  }

  return null;
}

// Do two reset estimates name the same cycle? Countdown text drifts by up to
// its own precision between scrapes, so compare within both precisions.
function analyticsSameReset(atA, precA, atB, precB, cfg) {
  if (atA == null || atB == null) return false;
  const slack = (cfg || ANALYTICS_CFG).resetSlackMs;
  return Math.abs(atA - atB) <= (precA || 0) + (precB || 0) + slack;
}

const TA_TRIGGERS = ['page', 'manual', 'automatic'];

// One freshly scraped agent payload → observations.
//   agent — exactly what content.js sent (NOT the merged card object)
//   opts.now — current time, to refuse timestamps from the future
//   opts.intervalMin — the auto-check interval configured right now (0 = off)
// Returns { obs, rejected } where rejected lists why a limit was refused.
function analyticsObservations(agent, opts) {
  const out = { obs: [], rejected: [] };
  if (!agent || typeof agent.id !== 'string') return out;
  const defs = analyticsWindowDefs(agent.id);
  if (!defs) { out.rejected.push({ why: 'unknown_agent' }); return out; }
  const now = opts && opts.now != null ? Number(opts.now) : Date.now();
  const t = Number(agent.scraped_at);
  // Before 2024 or more than five minutes ahead of the clock: a broken stamp.
  if (!Number.isFinite(t) || t < 1704067200000 || t > now + 5 * TA_MIN) {
    out.rejected.push({ why: 'bad_time' });
    return out;
  }
  const limits = Array.isArray(agent.limits) ? agent.limits : [];
  const seen = {};
  const src = agent.source === 'api' ? 'api' : 'dom';
  const trig = TA_TRIGGERS.indexOf(agent.capture_trigger) >= 0 ? agent.capture_trigger : 'page';
  const ivRaw = opts && opts.intervalMin != null ? Number(opts.intervalMin) : null;
  const iv = ivRaw != null && Number.isFinite(ivRaw) && ivRaw >= 0 ? ivRaw : null;
  // Minutes east of UTC on this machine at the moment of the reading.
  const tz = -new Date(t).getTimezoneOffset();
  for (let i = 0; i < limits.length; i++) {
    const lim = limits[i];
    if (!lim || typeof lim !== 'object') continue;
    const limitKey = analyticsLimitKey(agent.id, lim.label);
    if (!limitKey) continue;
    // The same window offered twice in one payload is one observation.
    if (seen[limitKey]) { out.rejected.push({ limitKey, why: 'duplicate_window' }); continue; }
    if (!analyticsValidPct(lim.percent_left)) { out.rejected.push({ limitKey, why: 'bad_percent' }); continue; }
    seen[limitKey] = true;
    let reset = null;
    // An exact timestamp from the page's own API beats any text.
    const exact = Number(lim.resets_at);
    if (lim.resets_at != null && Number.isFinite(exact) && exact > t - TA_DAY && exact < t + 400 * TA_DAY) {
      reset = { at: exact, prec: TA_MIN, quality: 'confirmed' };
    } else {
      reset = analyticsParseReset(lim.resets_text, t);
    }
    out.obs.push({
      v: ANALYTICS_SCHEMA,
      agentId: agent.id,
      limitKey,
      t,
      pct: lim.percent_left > 0 && lim.percent_left < 0.01 ? lim.percent_left
        : lim.percent_left > 99.99 && lim.percent_left < 100 ? lim.percent_left
        : Math.round(lim.percent_left * 100) / 100,
      resetAt: reset ? reset.at : null,
      resetPrec: reset ? reset.prec : null,
      resetQuality: reset ? reset.quality : 'unknown',
      src,
      trig,
      iv,
      tz,
      rev: (analyticsWindowDef(agent.id, limitKey) || {}).rev || 0,
    });
  }
  return out;
}
