// Pure text parsers for usage pages (no DOM). Loaded before content.js.

// A written percentage. Reject a sign or a partial tail: "-10% left" is not 10,
// and "99.9% left" is not 9. Keep two decimal places so 99.9% used stays 0.1% left.
function parseQuotaPct(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 100) return null;
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const v = Number(s);
  if (!Number.isFinite(v) || v < 0 || v > 100) return null;
  return Math.round(v * 100) / 100;
}

function quotaPctLeft(used) {
  const n = parseQuotaPct(used);
  if (n == null) return null;
  return Math.round((100 - n) * 100) / 100;
}

// The usage dialog can show up twice in T: once in innerText (where Grok's
// animated NumberFlow digits are invisible, so the big "0%" is missing) and
// once in the Shadow-DOM walk (where they are present). Try every copy.
function grokUsageSections(T) {
  const out = [];
  const re = /Weekly\s+SuperGrok\s+Limit|SuperGrok\s+Weekly\s+Limit|Total Usage/gi;
  let m;
  while ((m = re.exec(T))) {
    const rest = T.slice(m.index);
    // Stop before Grok Bot's own bar so its "2% used" is never read as SuperGrok's.
    const endRel = rest.slice(1).search(/Weekly\s+Grok Bot Limit|Grok Bot\s+Weekly Limit|Extra Usage Credits|Auto Top-Up/i);
    const end = endRel < 0 ? Math.min(rest.length, 3000) : endRel + 1;
    out.push(rest.slice(0, end));
    re.lastIndex = m.index + end;
  }
  return out.length ? out : [T];
}

// Category slices under the weekly bar. Grok renames these every few months
// ("App Builder" became "Grok Build" in 2026-10), so known names come first and
// anything else shaped like "Some Name 7%" on its own line is picked up too.
const GROK_CATEGORY_NAMES = ['Chat', 'Grok Build', 'App Builder', 'Automations', 'Imagine', 'Voice', 'API', 'Companions'];
function grokCategories(section) {
  const bd = [];
  const taken = [];
  for (const nm of GROK_CATEGORY_NAMES) {
    const re = new RegExp('(^|[\\n•·\\s])' + nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\n?\\s*(?<![-.\\d])(\\d+(?:\\.\\d+)?)\\s*%', 'i');
    const m = section.match(re);
    const pct = m ? parseQuotaPct(m[2]) : null;
    if (pct != null) { bd.push({ name: nm, percent: pct }); taken.push(m.index); }
  }
  // Generic "Name N%" lines the list above does not know yet (new slices).
  const generic = /(^|\n)\s*[•·]?\s*([A-Z][A-Za-z][A-Za-z &]{1,24}?)\s*\n?\s*(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*(?=\n|$)/g;
  let g;
  while ((g = generic.exec(section))) {
    const name = g[2].trim();
    if (/used|usage|limit|total|reset|credit|supergrok/i.test(name)) continue;
    if (bd.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
    if (taken.some((i) => Math.abs(i - g.index) < 3)) continue;
    const pct = parseQuotaPct(g[3]);
    if (pct == null) continue;
    bd.push({ name, percent: pct });
  }
  return bd;
}

function grokReset(T) {
  const m = T.match(/Resets\s+([A-Z][a-z]+\s+\d{1,2},?\s*\d{4}[^\n]*?[AP]M)/i);
  return m ? m[1].trim() : null;
}

// NumberFlow can split a 2-3 digit weekly percentage across lines ("3\n3\n%\nused").
// Stitch single-digit lines before "%" without gluing preceding multi-digit numbers.
function grokJoinUsedDigits(section) {
  return String(section).replace(
    /(^|[^\d])(\d)(?:[\t ]*\n[\t ]*(\d)){1,2}[\t ]*(?:\n[\t ]*)*%(?:[\t ]*(?:\n[\t ]*)*(used|remaining|left)\b)?/gi,
    (full, pre, _d1, _d2, word) => {
      const digits = full.slice(pre.length).replace(/\D+/g, '');
      if (Number(digits) > 100) return full;
      return pre + digits + '%' + (word ? ' ' + word : '');
    }
  );
}

// Slice aria labels ("App Builder 10% used") are category slices, not the weekly headline.
function grokIsSlicePrefix(s, index) {
  const tail = (s.slice(Math.max(0, index - 80), index).split(/\n/).pop() || '')
    .trim()
    .replace(/^[•·\-*]\s*/, '');
  return /^[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z][A-Za-z0-9]*){0,4}$/.test(tail)
    && !/^(?:total\s+usage|weekly\s+supergrok\s+limit(?:\s+supergrok)?|supergrok\s+weekly\s+limit|supergrok|weekly\s+limit)$/i.test(tail);
}

function grokHeadlineUsed(section) {
  const s = grokJoinUsedDigits(section);
  const total = s.match(/Total Usage\s+(?<![-.\d])(\d+(?:\.\d+)?)\s*%/i);
  if (total && !/^\s*(?:remaining|left)\b/i.test(s.slice(total.index + total[0].length))) {
    const n = parseQuotaPct(total[1]);
    if (n != null) return n;
  }
  const usedRe = /(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*used\b/gi;
  let m;
  while ((m = usedRe.exec(s))) {
    const n = parseQuotaPct(m[1]);
    if (n == null) continue;
    if (grokIsSlicePrefix(s, m.index)) continue;
    return n;
  }
  const leftRe = /(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*(?:remaining|left)\b/gi;
  while ((m = leftRe.exec(s))) {
    const n = parseQuotaPct(m[1]);
    if (n == null) continue;
    if (grokIsSlicePrefix(s, m.index)) continue;
    return quotaPctLeft(n);
  }
  return null;
}

function grokTotalUsed(section, catSum, catCount) {
  let used = grokHeadlineUsed(section);
  // Never override an explicit weekly headline with the category slice sum.
  // Fall back to slices only when the big NumberFlow headline is absent.
  if (used == null && catCount >= 1 && catSum >= 0 && catSum <= 100) {
    used = catSum;
  }
  if (used == null || used < 0 || used > 100) return null;
  return used;
}

function parseGrokUsage(T) {
  if (!T || !/SuperGrok/i.test(T)) return null;
  const sections = grokUsageSections(T);
  const parsed = sections.map((section) => {
    const breakdown = grokCategories(section);
    const catSum = breakdown.reduce((s, x) => s + x.percent, 0);
    return {
      section,
      breakdown,
      headline: grokHeadlineUsed(section),
      catSum,
    };
  });
  const anyBreakdown = (parsed.find((p) => p.breakdown.length) || {}).breakdown || [];
  for (const item of parsed) {
    if (item.headline != null) {
      return {
        used: item.headline,
        reset: grokReset(item.section) || grokReset(T),
        breakdown: item.breakdown.length ? item.breakdown : anyBreakdown,
      };
    }
  }
  for (const item of parsed) {
    const used = grokTotalUsed(item.section, item.catSum, item.breakdown.length);
    if (used == null) continue;
    return {
      used,
      reset: grokReset(item.section) || grokReset(T),
      breakdown: item.breakdown,
    };
  }
  return null;
}

// Cursor's spending page is a heavy SPA. In a background tab Chrome often
// never paints the React tree, so innerText stays empty and the scrape times
// out. The same numbers live on the dashboard JSON the page itself fetches —
// same-origin, cookie session, no extra permissions. Parse that payload into
// the same shape the DOM scraper emits.
function cursorClampPct(n) {
  return parseQuotaPct(typeof n === 'string' ? n.trim() : n);
}

function cursorTimestampMs(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return n < 1e12 ? n * 1000 : n;
  }
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : null;
}

function cursorDaysLeftText(endMs, now) {
  if (endMs == null) return null;
  const days = Math.max(0, Math.round((endMs - now) / 86400000));
  return `(${days} days)`;
}

function cursorLeftText(endMs, now) {
  if (endMs == null) return null;
  const ms = endMs - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return '0 minutes left';
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const mins = Math.floor((ms % 3600000) / 60000);
  const bits = [];
  if (days) bits.push(days === 1 ? '1 day' : days + ' days');
  if (hours) bits.push(hours === 1 ? '1 hour' : hours + ' hours');
  if (!days && mins) bits.push(mins === 1 ? '1 minute' : mins + ' minutes');
  if (!bits.length) bits.push('1 minute');
  return bits.join(' and ') + ' left';
}

function cursorPlanUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  if (usage.planUsage && typeof usage.planUsage === 'object') return usage.planUsage;
  const plan = usage.individualUsage && usage.individualUsage.plan;
  return plan && typeof plan === 'object' ? plan : null;
}

function cursorPlanLabel(plan) {
  const info = plan && plan.planInfo;
  if (!info || typeof info !== 'object') return null;
  const name = (info.planName || '').trim();
  const price = (info.price || '').trim();
  if (name && price) return (name + ' ' + price).replace(/\s+/g, ' ');
  return name || price || null;
}

function cursorGrokMissing(sand) {
  if (!sand || typeof sand !== 'object') return false;
  if (sand.usesPooledEnterpriseAllowance === true) return true;
  if (sand.includedLimitZero === true) return true;
  if (sand.hasNonZeroIncludedLimit === false) return true;
  return false;
}

function parseCursorDashboard(usage, plan, sand, now) {
  const t0 = now == null ? Date.now() : now;
  const pu = cursorPlanUsage(usage);
  const auto = pu ? cursorClampPct(pu.autoPercentUsed) : null;
  const api = pu ? cursorClampPct(pu.apiPercentUsed) : null;
  let cursor = null;
  if (auto != null || api != null) {
    const endMs = cursorTimestampMs(
      (plan && plan.planInfo && plan.planInfo.billingCycleEnd)
      || (usage && usage.billingCycleEnd)
    );
    const rt = cursorDaysLeftText(endMs, t0);
    // resets_at: the exact cycle end, for analytics (the text is rounded to days).
    const limits = [];
    if (auto != null) limits.push({ label: 'Cursor Models', percent_left: quotaPctLeft(auto), resets_text: rt, resets_at: endMs });
    if (api != null) limits.push({ label: 'Other Models', percent_left: quotaPctLeft(api), resets_text: rt, resets_at: endMs, pool: 'alt' });
    cursor = { limits, plan: cursorPlanLabel(plan) };
  }

  let grokBot = null;
  const grokMissing = cursorGrokMissing(sand);
  if (!grokMissing && sand && typeof sand === 'object' && sand.usagePercent != null) {
    const used = cursorClampPct(sand.usagePercent);
    if (used != null && sand.hasNonZeroIncludedLimit !== false) {
      grokBot = {
        limits: [{
          label: 'Weekly',
          percent_left: quotaPctLeft(used),
          resets_text: cursorLeftText(cursorTimestampMs(sand.nextResetTimestampUtc), t0),
          resets_at: cursorTimestampMs(sand.nextResetTimestampUtc),
        }],
      };
    }
  }

  if (!cursor && !grokBot && !grokMissing) return null;
  return { cursor, grokBot, grokMissing };
}

function codexPctRemaining(block) {
  if (!block) return null;
  // 旧版 "44% remaining"，2026-10 新版 "97% left"。页面改成 used% 时换成剩余。
  const left = block.match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*(?:remaining|left)/i);
  if (left) return parseQuotaPct(left[1]);
  const used = block.match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*used/i);
  if (used) return quotaPctLeft(used[1]);
  return null;
}

function codexResetsText(block) {
  if (!block) return null;
  const m = block.match(/\bResets\s+(?:on\s+|at\s+)?([^\n]+)/i);
  if (!m) return null;
  // 新版有时 innerText 把 "Resets in 6d 4h" 和 "97% left" 拼在同一行，砍掉百分比尾巴
  const s = m[1].replace(/\s*\d+(?:\.\d+)?\s*%\s*(?:remaining|left)\b.*$/i, '').trim().replace(/\s+/g, ' ');
  if (!s || /^use\b/i.test(s)) return null;
  return s;
}

function codexBlock(T, startRe, endRe) {
  const start = T.search(startRe);
  if (start < 0) return null;
  const rest = T.slice(start);
  const endRel = rest.search(endRe);
  const end = endRel < 0 ? Math.min(rest.length, 420) : Math.min(rest.length, endRel);
  return rest.slice(0, end);
}

function claudePctUsed(block) {
  if (!block) return null;
  // "8% used" or "6% of your weekly limit used" (Fresh week headline).
  const m = String(block).match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*(?:of\s+your\s+weekly\s+limit\s+)?used/i);
  if (!m) return null;
  return parseQuotaPct(m[1]);
}

function claudeBarePct(block) {
  if (!block) return null;
  // 2026-12 rows dropped "used" next to the bar ("This week 6%", "Current session 38%").
  // Never take Fable's "8% of Fable limit" or the "Up to 50% of your weekly limit" cap.
  const cleaned = String(block).replace(/up to\s+\d+\s*%[^\n]*/ig, '');
  const m = cleaned.match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%(?!\s*of\s+Fable)/i);
  if (!m) return null;
  return parseQuotaPct(m[1]);
}

function claudeRowUsed(block) {
  const named = claudePctUsed(block);
  if (named != null) return named;
  return claudeBarePct(block);
}

function claudeResetsText(block) {
  if (!block) return null;
  const m = block.match(/\bResets\s+([^\n]+)/i);
  if (!m) return null;
  const s = m[1].trim().replace(/\s+/g, ' ');
  return s || null;
}

const CLAUDE_USAGE_START = /Your usage\b|Fresh week\b|\bAll models\b|\bCurrent session\b|(?<!Fable\s)This week(?!['’]s)/i;
const CLAUDE_WEEKLY_START = /All models|(?<!Fable\s)This week(?!['’]s)/i;
const CLAUDE_WEEKLY_END = /Usage we.re covering|Claude Duet credit|Current session|Fable(?:\s+this week)?\b|Usage credits|This week['’]s usage|Limit resets/i;
const CLAUDE_SESSION_END = /This week(?!['’]s)|All models|Fable(?:\s+this week)?\b|Usage credits|Limit resets/i;
const CLAUDE_PRODUCT_ROW = /\n\s*(?:Claude Code|Chats|Cowork)\b/i;

function claudeUsageSlice(T) {
  if (!T) return T;
  const panel = T.search(/\bYour usage\b/i);
  const start = panel >= 0 ? panel : T.search(CLAUDE_USAGE_START);
  if (start < 0) return T;
  return T.slice(start, start + 5000);
}

function claudeLooksLikeUsage(T) {
  if (!T) return false;
  CLAUDE_USAGE_START.lastIndex = 0;
  return CLAUDE_USAGE_START.test(T);
}

function claudeParentRow(block) {
  if (!block) return block;
  const cut = block.search(CLAUDE_PRODUCT_ROW);
  return cut < 0 ? block : block.slice(0, cut);
}

// Claude usage: legacy "All models" / "Current session", 2026-09
// "This week" / "Current session", or 2026-12 "Fresh week" + bare "6%"
// rows with an expandable This week (Claude Code / Chats shares). Ignore
// Fable and product rows — those are not weekly leftover.
function parseClaudeUsage(T) {
  if (!T) return null;
  T = claudeUsageSlice(T);
  if (!claudeLooksLikeUsage(T)) return null;

  const headline = T.match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*of\s+your\s+weekly\s+limit\s+used/i);
  const headlineWeekly = headline ? parseQuotaPct(headline[1]) : null;

  const weeklyBlock = codexBlock(T, CLAUDE_WEEKLY_START, CLAUDE_WEEKLY_END);
  const weeklyRow = claudeParentRow(weeklyBlock);
  let weekly = headlineWeekly;
  if (weekly == null) weekly = claudeRowUsed(weeklyRow);
  // A product may render before the total. Never substitute its percentage.
  if (weekly == null) {
    const available = T.match(/(?<![-.\d])(\d+(?:\.\d+)?)\s*%\s*of\s+your\s+weekly\s+limit\s+is\s+available/i);
    if (available) weekly = quotaPctLeft(available[1]);
  }
  const sessionBlock = codexBlock(T, /Current session/i, CLAUDE_SESSION_END);
  const session = claudeRowUsed(claudeParentRow(sessionBlock));
  // A partial panel can supply a real session reading, but a chat sidebar
  // alone cannot establish that the account has a session-only plan.
  if (weekly == null && (session == null || !/\bYour usage\b/i.test(T))) return null;
  return {
    weekly,
    weeklyReset: claudeResetsText(weeklyRow) || claudeResetsText(weeklyBlock),
    session,
    sessionReset: session == null ? null : claudeResetsText(sessionBlock),
    incomplete: (weekly == null && !!weeklyBlock) || (session == null && !!sessionBlock),
  };
}

// Codex usage. 两种页面文案：
// - 旧（/codex/cloud/settings/analytics）："Weekly usage limit / 44% remaining / Resets Sep 26…"
// - 新（/settings/usage?tab=overview）："Weekly limit / Resets in 6d 4h / 97% left"，
//   页面下方 Analytics 区有复数 "Weekly limits" 表头，要排除。
function parseCodexUsage(T) {
  if (!T) return null;
  const WEEKLY = /Weekly (?:usage )?limit(?!s)/i;
  const FIVE = /5[\s-]?hour (?:usage )?limit(?!s)/i;
  const END = /Usage limit resets|Credits remaining|\d[\d,]*\s+credits remaining|^\s*Credits\s*$/im;
  if (!WEEKLY.test(T) && !FIVE.test(T)) return null;
  const weeklyBlock = codexBlock(T, WEEKLY, new RegExp(`${FIVE.source}|${END.source}`, 'im'));
  const weekly = codexPctRemaining(weeklyBlock);
  const fiveBlock = codexBlock(T, FIVE, new RegExp(`${WEEKLY.source}|${END.source}`, 'im'));
  const five = codexPctRemaining(fiveBlock);
  if (weekly == null && five == null) return null;
  const creditsM = T.match(/Credits remaining[\s\S]{0,20}?(\d[\d,]*)/i)
    || T.match(/(\d[\d,]*)\s+credits remaining/i);
  return {
    weekly,
    weeklyReset: codexResetsText(weeklyBlock),
    five,
    fiveReset: five == null ? null : codexResetsText(fiveBlock),
    credits: creditsM ? creditsM[1] : null,
    incomplete: (weekly == null && !!weeklyBlock) || (five == null && !!fiveBlock),
  };
}

// ---------------------------------------------------------------------------
// Grok REST self-learning.
//
// The usage dialog on grok.com is drawn from a JSON request the page makes.
// grok-rest-tap.js (MAIN world) hands every grok.com /rest/ JSON response to
// content.js. Once the DOM scrape has succeeded a single time we *correlate*
// those responses with the numbers we just read: which leaf equals "10% used",
// which leaf is the reset timestamp, where the category slices live. The result
// is a small "map" (request to replay + JSON paths). From then on a refresh
// replays that request itself — no dialog, no animation, no background-tab
// throttling — and the DOM is only a fallback that re-teaches the map when the
// API shape changes. These functions are pure so they can be unit-tested.
// ---------------------------------------------------------------------------

function grokParseResetMs(text) {
  if (!text) return null;
  const t = String(text).trim().replace(/\s+at\s+/i, ' ').replace(/\s+(PT|PST|PDT|ET|EST|EDT|UTC|GMT)$/i, '');
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}

function grokFormatReset(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return null;
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${h}:${mm} ${ap}`;
}

// Flatten JSON into [{ path: ['a','0','b'], key: 'b', value, parent }] leaves.
function grokJsonLeaves(json, maxLeaves) {
  const out = [];
  const limit = maxLeaves || 4000;
  const walk = (node, path, depth) => {
    if (out.length >= limit || depth > 12) return;
    if (node === null || typeof node !== 'object') {
      out.push({ path, key: path.length ? path[path.length - 1] : '', value: node });
      return;
    }
    const keys = Array.isArray(node) ? node.map((_, i) => String(i)) : Object.keys(node);
    for (const k of keys) {
      if (out.length >= limit) return;
      const child = node[k];
      if (child !== null && typeof child === 'object') walk(child, path.concat(k), depth + 1);
      else out.push({ path: path.concat(k), key: k, value: child, parent: node, parentPath: path });
    }
  };
  walk(json, [], 0);
  return out;
}

function grokGetPath(json, path) {
  let cur = json;
  for (const k of path || []) {
    if (cur === null || typeof cur !== 'object' || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

// How a numeric leaf relates to "N% used": percent used, fraction used,
// percent remaining, fraction remaining. Returns the kind or null.
function grokUsedKind(value, used) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (Math.abs(value - used) < 0.5) return 'used';
  if (Math.abs((100 - value) - used) < 0.5 && value >= 0 && value <= 100) return 'remaining';
  if (value >= 0 && value <= 1 && Math.abs(value * 100 - used) < 0.5) return 'usedFraction';
  if (value >= 0 && value <= 1 && Math.abs((1 - value) * 100 - used) < 0.5) return 'remainingFraction';
  return null;
}

function grokUsedFromKind(value, kind) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  let used;
  if (kind === 'used') used = value;
  else if (kind === 'remaining') used = 100 - value;
  else if (kind === 'usedFraction') used = value * 100;
  else if (kind === 'remainingFraction') used = (1 - value) * 100;
  else return null;
  used = parseQuotaPct(used);
  if (used == null) return null;
  return used;
}

function grokResetKind(value, resetMs) {
  if (resetMs == null) return null;
  const TOL = 120000;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Math.abs(value - resetMs) <= TOL) return 'ms';
    if (Math.abs(value * 1000 - resetMs) <= TOL) return 's';
    return null;
  }
  if (typeof value === 'string' && value.length >= 8 && value.length <= 40) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && Math.abs(ms - resetMs) <= TOL) return 'iso';
  }
  return null;
}

function grokResetFromKind(value, kind) {
  if (kind === 'ms' && typeof value === 'number') return value;
  if (kind === 's' && typeof value === 'number') return value * 1000;
  if (kind === 'iso' && typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

const GROK_USED_HINT = /used|usage|consum|spent|percent|pct|utiliz/i;
const GROK_REMAIN_HINT = /remain|left|avail/i;
const GROK_URL_HINT = /usage|limit|quota|billing|subscription|rate/i;
const GROK_DROP_HEADERS = /^(cookie|authorization|content-length|host|origin|referer|user-agent|sec-|accept-encoding|connection)/i;

function grokNorm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function grokCleanHeaders(headers) {
  const out = {};
  Object.keys(headers || {}).forEach((k) => {
    if (GROK_DROP_HEADERS.test(k)) return;
    const v = headers[k];
    if (typeof v === 'string' && v.length < 2000) out[k] = v;
  });
  return out;
}

function grokPathHasKind(leaf, hintRe) {
  return (leaf.path || []).some((k) => hintRe.test(String(k)));
}

// Learn where the category slices live. Two shapes are recognised:
//  - fixed path:  { chatPercent: 16, automationsPercent: 6 }  → one entry per slice
//  - array:       { breakdown: [{ name: 'Chat', percent: 16 }, ...] }
//                 → one rule that reads *every* element, so new slices show up by themselves.
function grokLearnBreakdown(leaves, breakdown) {
  const rules = [];
  for (const cat of breakdown || []) {
    const want = grokNorm(cat.name);
    if (!want) continue;
    let hit = null;
    for (const leaf of leaves) {
      const kind = grokUsedKind(leaf.value, cat.percent);
      if (!kind || kind === 'remaining' || kind === 'remainingFraction') continue;
      // array element whose sibling string names the category
      const parent = leaf.parent;
      if (parent && !Array.isArray(parent) && leaf.parentPath && leaf.parentPath.length && /^\d+$/.test(leaf.parentPath[leaf.parentPath.length - 1])) {
        const nameKey = Object.keys(parent).find((k) => typeof parent[k] === 'string' && grokNorm(parent[k]) === want);
        if (nameKey) {
          hit = { type: 'array', arrayPath: leaf.parentPath.slice(0, -1), nameKey, valueKey: leaf.key, kind };
          break;
        }
      }
      if (leaf.path.some((k) => grokNorm(k).includes(want))) {
        hit = { type: 'path', name: cat.name, path: leaf.path, kind };
        break;
      }
    }
    if (!hit) continue;
    if (hit.type === 'array') {
      if (!rules.some((r) => r.type === 'array' && r.arrayPath.join('/') === hit.arrayPath.join('/'))) rules.push(hit);
    } else rules.push(hit);
  }
  return rules;
}

function grokReadBreakdown(rules, json) {
  const out = [];
  for (const r of rules || []) {
    if (r.type === 'array') {
      const arr = grokGetPath(json, r.arrayPath);
      if (!Array.isArray(arr)) continue;
      arr.forEach((el) => {
        if (!el || typeof el !== 'object') return;
        const name = el[r.nameKey];
        const pct = grokUsedFromKind(el[r.valueKey], r.kind);
        if (typeof name === 'string' && name && pct != null) out.push({ name, percent: pct });
      });
    } else if (r.type === 'path') {
      const pct = grokUsedFromKind(grokGetPath(json, r.path), r.kind);
      if (pct != null) out.push({ name: r.name, percent: pct });
    }
  }
  return out;
}

// candidates: [{ url, method, body, headers, status, json }] seen by the tap.
// parsed: the DOM result { used, reset, breakdown }. Returns a map or null.
// At 0% or 100% used every stray 0 / 100 / 1.0 in a response "matches", so a
// map learned then could lock onto the wrong field and read 0% forever. Wait
// for a reading in between.
function grokLearnSkipped(parsed) {
  return !parsed || parsed.used == null || parsed.used <= 0 || parsed.used >= 100;
}

function learnGrokApiMap(candidates, parsed, now) {
  if (grokLearnSkipped(parsed) || !Array.isArray(candidates) || !candidates.length) return null;
  const resetMs = grokParseResetMs(parsed.reset);
  let best = null;
  for (const c of candidates) {
    if (!c || !c.url || c.json == null || typeof c.json !== 'object') continue;
    if (c.status != null && (c.status < 200 || c.status >= 300)) continue;
    const leaves = grokJsonLeaves(c.json);
    let usedLeaf = null, usedKind = null, usedScore = -Infinity, usedHinted = false;
    for (const leaf of leaves) {
      const kind = grokUsedKind(leaf.value, parsed.used);
      if (!kind) continue;
      const remainingKind = kind === 'remaining' || kind === 'remainingFraction';
      let score = 0;
      const hinted = grokPathHasKind(leaf, remainingKind ? GROK_REMAIN_HINT : GROK_USED_HINT);
      if (hinted) score += 2;
      else if (grokPathHasKind(leaf, remainingKind ? GROK_USED_HINT : GROK_REMAIN_HINT)) score -= 2;
      if (kind === 'used') score += 1; // prefer the plain percent reading on ties
      if (leaf.path.length <= 3) score += 0.5;
      if (score > usedScore) { usedScore = score; usedLeaf = leaf; usedKind = kind; usedHinted = hinted; }
    }
    if (!usedLeaf) continue;
    let resetLeaf = null, resetKind = null;
    if (resetMs != null) {
      for (const leaf of leaves) {
        const kind = grokResetKind(leaf.value, resetMs);
        if (kind) { resetLeaf = leaf; resetKind = kind; break; }
      }
    }
    const urlHinted = GROK_URL_HINT.test(c.url);
    // A bare number equal to the total with no hint anywhere (key name, reset
    // timestamp alongside, usage-ish URL) is a coincidence, not a map.
    if (!usedHinted && !resetLeaf && !urlHinted) continue;
    let score = 2 + Math.max(0, usedScore) + (resetLeaf ? 2 : 0) + (urlHinted ? 1 : 0);
    if (usedScore < 0) score -= 2;
    if (score < 3) continue;
    if (best && score <= best.score) continue;
    best = {
      score,
      map: {
        version: 1,
        learnedAt: now == null ? Date.now() : now,
        request: {
          url: c.url,
          method: (c.method || 'GET').toUpperCase(),
          headers: grokCleanHeaders(c.headers),
          body: typeof c.body === 'string' ? c.body : null,
        },
        used: { path: usedLeaf.path, kind: usedKind },
        reset: resetLeaf ? { path: resetLeaf.path, kind: resetKind } : null,
        breakdown: grokLearnBreakdown(leaves, parsed.breakdown),
      },
    };
  }
  return best ? best.map : null;
}

// Apply a learned map to a fresh JSON response. Null when the shape no longer fits.
function readGrokApiMap(map, json) {
  if (!map || !map.used || !json || typeof json !== 'object') return null;
  const used = grokUsedFromKind(grokGetPath(json, map.used.path), map.used.kind);
  if (used == null) return null;
  let resetAt = null;
  if (map.reset) resetAt = grokResetFromKind(grokGetPath(json, map.reset.path), map.reset.kind);
  return { used, resetAt, breakdown: grokReadBreakdown(map.breakdown, json) };
}

// ---------------------------------------------------------------------------
// Failure triage. "read_failed" told nobody anything; these say *which layer*
// broke so the card can give a real hint and the log carries a text sample.
// ---------------------------------------------------------------------------
function classifyCaptureFailure(host, text) {
  const T = (text || '').replace(/\s+/g, ' ').trim();
  if (T.length < 40 || (host === 'grok.com' && !T.replace(/Skip to main content/gi, '').trim())) return 'blank_page';
  if (/\b(sign in|log in|login|se connecter|登录|登入)\b/i.test(T) && !/\d\s*%/.test(T)) return 'login_required';
  if ((host || '').includes('grok.com')) {
    if (!/SuperGrok|Weekly[^.]{0,20}Limit|Total Usage|Extra Usage Credits/i.test(T)) return 'usage_view_closed';
    return 'parse_failed';
  }
  if ((host || '').includes('claude.ai')) {
    // Chat recents on /new often contain "usage widget" and stray percents.
    // Without the usage panel itself, this is a closed overlay, not a parse miss.
    if (!claudeLooksLikeUsage(T)) return 'usage_view_closed';
    return 'parse_failed';
  }
  if (!/\d\s*%/.test(T)) return 'usage_view_closed';
  return 'parse_failed';
}

// A short, email-free sample of the page text around the usage block for the
// local log. Everything stays on the machine; this exists so a layout change
// can be fixed from the log instead of from guesswork.
// What a failed read keeps for the local log: the shape of the page, not its
// words. Usage vocabulary, numbers, dates and times stay, so a changed layout
// can still be diagnosed; every other word — a name, a title, anything typed
// by someone — becomes a dot.
const CAPTURE_SHAPE_WORDS = new RegExp('^(?:' + [
  'usage', 'used?', 'limits?', 'weekly', 'weeks?', 'daily', 'days?', 'monthly', 'months?', 'sessions?', 'current', 'resets?', 'resetting', 'remaining', 'left',
  'plans?', 'models?', 'all', 'total', 'spending', 'spen[dt]', 'requests?', 'tokens?', 'credits?', 'included', 'on-demand', 'premium', 'fast', 'slow', 'extra',
  'pro', 'max', 'plus', 'free', 'team', 'ultra', 'business', 'enterprise', 'hours?', 'hrs?', 'mins?', 'minutes?', 'in', 'at', 'on', 'of', 'per', 'your', 'this', 'next',
  'the', 'and', 'or', 'to', 'am', 'pm', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
  'today', 'tomorrow', 'codex', 'cursor', 'gemini', 'claude', 'grok', 'supergrok', 'chatgpt', 'gpt', 'opus', 'sonnet', 'haiku', 'flash', 'composer', 'auto', 'api',
  'billing', 'cycle', 'period', 'consumed', 'quota', 'rate', 'cap', 'unlimited', 'upgrade', 'sign', 'log', 'login', 'continue', 'welcome', 'fresh', 'hour', '5-hour', 'limit',
].join('|') + ')$', 'i');
function captureShape(text, max) {
  const limit = max || 700;
  const lines = String(text || '').split(/\n+/).map((line) => {
    const out = [];
    line.trim().split(/\s+/).forEach((raw) => {
      if (!raw) return;
      const word = raw.replace(/^[^\p{L}\p{N}$€£%]+|[^\p{L}\p{N}%]+$/gu, '');
      const keep = /^[$€£]?\d[\d.,:/-]*(?:%|[a-z]{1,3})?$/i.test(word) || CAPTURE_SHAPE_WORDS.test(word);
      if (keep) out.push(word); else if (out[out.length - 1] !== '·') out.push('·');
    });
    return out.join(' ');
  }).filter(Boolean);
  let s = lines.join('\n');
  // Start where the usage words start, when there are any.
  const anchor = s.search(/usage|limit|quota|spending/i);
  const start = anchor > 120 ? anchor - 120 : 0;
  const cut = s.slice(start, start + limit);
  return (start > 0 ? '…' : '') + cut + (start + limit < s.length ? '…' : '');
}

function captureTextSample(text, max) {
  const limit = max || 700;
  let T = (text || '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  T = T.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
  CLAUDE_USAGE_START.lastIndex = 0;
  const usage = T.search(CLAUDE_USAGE_START);
  const anchor = usage >= 0
    ? usage
    : T.search(/SuperGrok|Weekly limit|Total Usage|usage limit|Current usage|Cursor Models/i);
  // Start at the usage panel when we found it — 200 chars of chat recents
  // before "Your usage" is how the log ended up sampling the wrong page.
  const pad = usage >= 0 ? 0 : 200;
  const start = anchor > pad ? anchor - pad : 0;
  let s = T.slice(start, start + limit);
  if (start > 0) s = '…' + s;
  if (start + limit < T.length) s += '…';
  return s;
}
