// Usage Analytics — normalisation (pure functions, no I/O).
//
// Shared by the service worker (importScripts), the Analytics page (<script>)
// and the Node tests. Turns one freshly scraped agent payload into a list of
// small, whitelisted "observations":
//
//   { agentId, limitKey, t, pct, resetAt, resetPrec, resetQuality, src }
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

const ANALYTICS_SCHEMA = 1;

const TA_MIN = 60000;
const TA_HOUR = 60 * TA_MIN;
const TA_DAY = 24 * TA_HOUR;

// Every statistical threshold lives here, not in the UI.
const ANALYTICS_CFG = {
  // Keep this many local calendar days of history (plus slack for time zones).
  retentionDays: 90,
  retentionSlackDays: 2,
  // Two observations further apart than this are not compared: too much can
  // happen unseen. Matches the default hourly auto-check.
  maxGapMs: 60 * TA_MIN,
  // A rise of up to this many points is rounding noise (API vs DOM); a larger
  // rise breaks the comparable chain (reset, plan change, account switch…).
  riseTolPp: 1,
  // Slack added when deciding whether two reset times name the same cycle.
  resetSlackMs: 2 * TA_MIN,
  // A finished cycle counts toward utilisation only if it was last seen this
  // close to its reset (or was seen at 0%). The figure is then a lower bound.
  endGapMs: 60 * TA_MIN,
  // …and is called "about" instead of "at least" when it was seen this close.
  tightEndGapMs: 15 * TA_MIN,
  // Heat map: a step that crosses clock hours counts toward each hour it
  // overlaps by at least this much (or half its own length, if shorter); a
  // cell with fewer observed days than lowSampleDays is "low sample".
  heatMinOverlapMs: 5 * TA_MIN,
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

// Quota windows per agent. `key` is the permanent id stored in history.
// `labels` are every label the scrapers have ever emitted for that window
// (including older localised ones). `periodMs` is the nominal length when it
// is known; `fullReset` says the window is believed to return to 100% at a
// fixed moment, which is what cycle utilisation needs. Windows we cannot
// vouch for (Gemini "Current usage", anything unknown) are snapshot-only.
const ANALYTICS_WINDOWS = {
  'claude-code': [
    { key: 'weekly', labels: ['Weekly (All models)', 'Weekly 额度 (All models)'], i18n: 'weeklyAll', periodMs: 7 * TA_DAY, fullReset: true, primary: true },
    { key: 'session_5h', labels: ['Session (5h)', '当前会话 (5h)'], i18n: 'session5h', periodMs: 5 * TA_HOUR, fullReset: true },
  ],
  codex: [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true },
    { key: 'five_hour', labels: ['5-hour limit', '5 小时额度'], i18n: 'fiveHour', periodMs: 5 * TA_HOUR, fullReset: true },
  ],
  'grok-build': [
    { key: 'weekly', labels: ['Weekly (SuperGrok)', 'Weekly 额度 (SuperGrok)'], i18n: 'weeklyGrok', periodMs: 7 * TA_DAY, fullReset: true, primary: true },
  ],
  cursor: [
    { key: 'cursor_models', labels: ['Cursor Models'], i18n: 'cursorModels', periodMs: null, fullReset: true, primary: true },
    { key: 'other_models', labels: ['Other Models'], i18n: 'otherModels', periodMs: null, fullReset: true },
  ],
  'grok-bot': [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true },
  ],
  gemini: [
    { key: 'weekly', labels: ['Weekly', 'Weekly 额度'], i18n: 'weekly', periodMs: 7 * TA_DAY, fullReset: true, primary: true },
    // The page does not say how long this window is. Do not guess.
    { key: 'current', labels: ['Current usage', '当前用量'], i18n: 'currentUsage', periodMs: null, fullReset: false },
  ],
};

function analyticsWindowDefs(agentId) {
  return Object.prototype.hasOwnProperty.call(ANALYTICS_WINDOWS, agentId) ? ANALYTICS_WINDOWS[agentId] : null;
}

function analyticsWindowDef(agentId, limitKey) {
  const defs = analyticsWindowDefs(agentId) || [];
  for (let i = 0; i < defs.length; i++) { if (defs[i].key === limitKey) return defs[i]; }
  return null;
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

// One freshly scraped agent payload → observations.
//   agent — exactly what content.js sent (NOT the merged card object)
//   opts.now — current time, to refuse timestamps from the future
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
      pct: Math.round(lim.percent_left * 10) / 10,
      resetAt: reset ? reset.at : null,
      resetPrec: reset ? reset.prec : null,
      resetQuality: reset ? reset.quality : 'unknown',
      src,
    });
  }
  return out;
}
