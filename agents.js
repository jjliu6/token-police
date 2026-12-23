// 所有产品的统一注册表，background（importScripts）和 popup（<script>）共用。
// - page:   给用户手动打开的额度页
// - scrape: Refresh 时后台打开的抓取页（带 cawrefresh 标记，抓完自动关）
// - foreground: 重页面（后台标签页会被浏览器冻结），刷新时需要短暂切到前台
// - kind:   chat 直接开对话页；code 走云端 coding agent，可能要带仓库
const AGENTS = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    color: '#D97757',
    kind: 'code',
    page: 'https://claude.ai/new#settings/usage',
    scrape: ['https://claude.ai/new?cawrefresh=1#settings/usage'],
    // Usage lives in a settings overlay on /new. Background tabs often never
    // open that hash modal (chat recents scrape instead), so a manual refresh
    // briefly brings the tab forward — same pattern as Grok / Cursor.
    foreground: true,
  },
  {
    id: 'codex',
    name: 'Codex',
    color: '#5CD6B3',
    kind: 'code',
    // 2026-10 起用量搬到了 ChatGPT 通用设置页（旧 /codex/cloud/settings/analytics 不再有额度数字）
    page: 'https://chatgpt.com/settings/usage?tab=overview',
    scrape: ['https://chatgpt.com/settings/usage?tab=overview&cawrefresh=1'],
    foreground: false,
  },
  {
    id: 'grok-build',
    name: 'Grok',
    color: '#B78CF0',
    kind: 'chat',
    // 用量弹窗来自页面自己发的 /rest/ JSON。content.js 第一次 DOM 抓成功时"对答案"学会这个
    // 接口（grokApiMap），之后刷新直接重放请求出数，不再等弹窗；DOM 只做兜底和重新学习。
    page: 'https://grok.com/?_s=usage',
    scrape: ['https://grok.com/?_s=usage&cawrefresh=1'],
    foreground: true,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    color: '#6E9BF5',
    kind: 'code',
    // 额度百分比（Cursor Models / Other Models）、套餐、重置时间全在 spending 页上，
    // 和 Grok Bot 共用同一页。usage 页只多给一个"累计 token 总数"，对"看还剩多少额度"
    // 这个主业可有可无，所以不抓它 —— 少开一个重页，自动刷新的失败面直接减半。
    page: 'https://cursor.com/dashboard/spending',
    scrape: ['https://cursor.com/dashboard/spending?cawrefresh=1'],
    foreground: true,
  },
  {
    // Grok Bot 的额度和 Cursor 在同一个 spending 页上（"Grok Bot › Weekly usage"），
    // 抓取 URL 与 Cursor 重复，background 会去重、只开一次页
    id: 'grok-bot',
    name: 'Grok Bot',
    color: '#F49AC1',
    kind: 'code',
    dispatch: false,
    page: 'https://cursor.com/dashboard/spending',
    scrape: ['https://cursor.com/dashboard/spending?cawrefresh=1'],
    foreground: true,
  },
  {
    id: 'gemini',
    name: 'Gemini',
    color: '#3B78E7',
    kind: 'chat',
    page: 'https://gemini.google.com/usage',
    scrape: ['https://gemini.google.com/usage?cawrefresh=1'],
    foreground: false,
  },
];

// 指派入口和额度卡分开：同一家产品 Chat / Code 不是同一个页面。
// quotaId 指向 AGENTS 里的额度卡；没有额度卡的（ChatGPT 对话）不参与 Auto。
const DISPATCH_TARGETS = [
  { id: 'claude-chat', name: 'Claude', color: '#D97757', kind: 'chat', quotaId: 'claude-code' },
  { id: 'chatgpt', name: 'ChatGPT', color: '#10A37F', kind: 'chat', quotaId: null },
  { id: 'grok-build', name: 'Grok', color: '#B78CF0', kind: 'chat', quotaId: 'grok-build' },
  { id: 'gemini', name: 'Gemini', color: '#3B78E7', kind: 'chat', quotaId: 'gemini' },
  { id: 'claude-code', name: 'Claude Code', color: '#D97757', kind: 'code', quotaId: 'claude-code' },
  { id: 'codex', name: 'Codex', color: '#5CD6B3', kind: 'code', quotaId: 'codex' },
  { id: 'cursor', name: 'Cursor', color: '#6E9BF5', kind: 'code', quotaId: 'cursor' },
  // Grok's coding surface is Build Mode inside grok.com's normal composer, so it
  // shares the SuperGrok (grok-build) quota. Separate from the chat Grok above
  // because the content script must flip the composer into Build Mode first.
  // Grok Bot (on Cursor's spending page) has no public composer, so it stays on
  // the quota cards only and is not a dispatch target.
  { id: 'grok-build-code', name: 'Grok Build', color: '#B78CF0', kind: 'code', quotaId: 'grok-build' },
];

const AUTO_MIN_LEFT = 15;

function dispatchById(id) {
  return DISPATCH_TARGETS.find((a) => a.id === id) || null;
}

function agentKind(agent) {
  return agent && agent.kind === 'chat' ? 'chat' : 'code';
}

function agentsForKind(kind) {
  return DISPATCH_TARGETS.filter((a) => agentKind(a) === kind);
}

function canDispatch(agent) {
  return !!(agent && agent.dispatch !== false);
}

// Conservative gate on auto-send. For now only chat surfaces may auto-submit:
// the coding composers (Codex, Cursor, Grok Build) have flaky submit paths —
// rich-text editors that reconcile the prompt away, a Grok mode switch that
// rehangs the composer — and a wrong or empty send there burns real quota. So
// coding dispatches prefill only until that path is hardened. Chat targets that
// script-fill (Claude, ChatGPT, Grok, Gemini) keep the opt-in toggle.
function canAutoSend(agent) {
  return !!agent && agentKind(agent) === 'chat';
}

// What an agent really has left for the next prompt: the tightest of its
// quota windows. A weekly quota at 90% is no use while the 5-hour window is
// at 0%. A window marked `pool: 'alt'` is a separate pool that does not block
// the main one (Cursor's "Other Models"), so it is left out.
function leftoverOf(agent, map) {
  const id = agent && (agent.quotaId || agent.id);
  const row = map && id && map[id];
  return quotaRemaining(row);
}

// Return the observation (including its window label and reset metadata), not
// merely the percentage. The default preserves legacy dispatch/badge/review
// behavior. Future scope-aware callers must supply a classifier that returns
// exactly true for an applicable window; unknown scope must not be inferred.
function limitingQuotaWindow(row, isApplicable = (limit) => limit.pool !== 'alt') {
  const limits = row && Array.isArray(row.limits) ? row.limits : [];
  let selected = null;
  for (const limit of limits) {
    if (!limit || !Number.isFinite(limit.percent_left) || limit.percent_left < 0 || limit.percent_left > 100) continue;
    if (isApplicable(limit) !== true) continue;
    if (selected === null || limit.percent_left < selected.percent_left) selected = limit;
  }
  return selected;
}

// Account changes are explicit Analytics tracking periods. Never try to infer
// an identity from a plan, URL, email or a sudden change in the meter.
function quotaAttempt(res, id) {
  const attempt = res.latestAttempts?.[id];
  return attempt && (attempt.seg || 0) === analyticsCurrentSeg(res.analyticsCtl, id) ? attempt : null;
}

function quotaMapForView(res) {
  const map = {};
  for (const { id } of AGENTS) {
    const row = res.agents && res.agents[id];
    if (!row || (row.seg || 0) !== analyticsCurrentSeg(res.analyticsCtl, id)) continue;
    const attempt = quotaAttempt(res, id);
    const failed = attempt && attempt.status !== 'success' && attempt.attempted_at >= (row.quota_at ?? row.scraped_at);
    map[id] = { ...row, id, failed: !!failed };
  }
  return map;
}

// Share Analytics' versioned dictionary, not a second table of spellings.
// Distinct pools can both constrain one request. Gemini's current usage is
// observable, but its relationship to the weekly allowance is not established.
function quotaScope(id, limit) {
  const key = analyticsLimitKey(id, limit.label);
  const def = analyticsWindowDef(id, key);
  if (limit.pool === 'alt' || def?.scope === 'independent' || limit.scope === 'independent') return 'independent';
  if ((limit.scope && limit.scope !== 'eligible') || (limit.pool && limit.pool !== 'main') ||
      (def && limit.rev != null && limit.rev !== def.rev)) return 'unknown';
  return analyticsIsDefaultScope(id, limit) || (!def && key && limit.scope === 'eligible') ? 'eligible' : 'unknown';
}

function quotaReset(limit, at) {
  if (Number.isFinite(limit.resets_at)) return limit.resets_at;
  return analyticsParseReset(limit.resets_text, at)?.at ?? null;
}

function quotaView(row, now = Date.now()) {
  const at = row.quota_at ?? row.scraped_at;
  const limits = Array.isArray(row.limits) ? row.limits.filter(l => l && typeof l === 'object') : [];
  const valid = l => quotaScope(row.id, l) === 'eligible' && analyticsValidPct(l.percent_left);
  const expired = l => {
    const reset = quotaReset(l, at);
    return reset != null && reset <= now;
  };
  // A known constraint that just expired might still be exhausted. We can
  // show a different observed meter but must wait for a read before Auto.
  const blocked = !!row.incomplete || limits.some(l => quotaScope(row.id, l) === 'eligible' && (!valid(l) || expired(l)));
  const partial = blocked || limits.some(l => quotaScope(row.id, l) === 'unknown');
  // Tie-break by permanent key, not DOM order. Never sort the stored payload.
  const key = l => analyticsLimitKey(row.id, l.label);
  const ordered = limits.filter(valid).sort((a, b) => key(a).localeCompare(key(b)));
  const current = limitingQuotaWindow({ limits: ordered }, l => !expired(l));
  const selected = current || limitingQuotaWindow({ limits: ordered });
  const maxAge = Math.max(2 * 3600000, analyticsGapLimit(row.quota_interval));
  const stale = !Number.isFinite(at) || at > now + 300000 || now - at > maxAge || (!current && !!selected);
  const live = !stale && !blocked && !row.failed && !!current;
  return { at, limits, selected, partial, stale, live };
}

// v1.8 stored only the first (dictionary primary) window. Untagged entries
// cannot be reused by a different window, revision or tracking period.
function quotaHistory(hist, row, limit) {
  if (!limit) return [];
  const key = analyticsLimitKey(row.id, limit.label);
  const def = analyticsWindowDef(row.id, key);
  if (!def || (limit.rev != null && def.rev !== limit.rev)) return [];
  return (hist || []).filter(h => h.id === row.id && analyticsValidPct(h.pct) &&
    (h.seg || 0) === (row.seg || 0) && (h.key == null
      ? def.primary && def.rev === 1 : h.key === key && h.rev === def.rev));
}

// A reset may have happened even when the next percentage is lower. Do not
// interpret two different allowance cycles as one burst of activity.
function quotaCycle(hist, at) {
  const start = hist.findLastIndex(h => h.resetAt != null && h.resetAt <= at);
  return hist.slice(start + 1);
}

// The numeric helper also serves legacy callers passing only a limits array.
// Stored product rows always pass through quotaMapForView with their id.
function quotaRemaining(row) {
  if (row && row.id) {
    const view = quotaView(row);
    return view.live ? view.selected.percent_left : null;
  }
  const selected = limitingQuotaWindow(row);
  return selected === null ? null : selected.percent_left;
}

function isDispatchReady(agent, map) {
  if (!canDispatch(agent)) return false;
  const left = leftoverOf(agent, map);
  return left != null && left >= AUTO_MIN_LEFT;
}

function pickAutoDispatch(kind, map) {
  const pool = pickReadyDispatch(kind, map);
  if (!pool.length) return null;
  return pool.reduce((best, a) => (leftoverOf(a, map) > leftoverOf(best, map) ? a : best));
}

function pickReadyDispatch(kind, map) {
  return agentsForKind(kind).filter((a) => isDispatchReady(a, map));
}

function selectedForKind(ids, kind) {
  const allow = {};
  agentsForKind(kind).forEach((a) => { if (canDispatch(a)) allow[a.id] = true; });
  return (ids || []).filter((id) => allow[id]);
}

function buildDispatch(agent, prompt, repo) {
  const text = (prompt || '').trim();
  switch (agent && agent.id) {
    case 'claude-chat':
      // claude.ai/new?q= often auto-sends. Prefill only → script fill.
      return { url: 'https://claude.ai/new', fill: 'script' };
    case 'chatgpt':
      // chatgpt.com/?q= often auto-sends. Prefill only → script fill.
      return { url: 'https://chatgpt.com/', fill: 'script' };
    case 'claude-code': {
      const u = new URL('https://claude.ai/code');
      u.searchParams.set('prompt', text);
      if (repo) u.searchParams.set('repositories', repo);
      return { url: u.toString(), fill: 'query' };
    }
    case 'codex':
      return { url: 'https://chatgpt.com/codex', fill: 'script' };
    case 'grok-build':
      return { url: 'https://grok.com/', fill: 'script' };
    case 'grok-build-code':
      // Same page as chat Grok, but the content script flips the composer's
      // mode selector to Build before it fills and sends.
      return { url: 'https://grok.com/', fill: 'script', mode: 'build' };
    case 'cursor':
      return { url: 'https://cursor.com/agents', fill: 'script' };
    case 'gemini':
      return { url: 'https://gemini.google.com/app', fill: 'script' };
    default:
      return { url: 'about:blank', fill: 'script' };
  }
}

function makeDispatchJob(agent, prompt, repo, auto, send) {
  const built = buildDispatch(agent, prompt, repo);
  return {
    agentId: agent.id,
    name: agent.name,
    color: agent.color,
    kind: agentKind(agent),
    prompt: (prompt || '').trim(),
    repo: agentKind(agent) === 'code' ? (repo || '') : '',
    url: built.url,
    fill: built.fill,
    // Auto-send only makes sense for surfaces we type into ourselves ('query'
    // fill hands the prompt to the site via the URL, so it decides), AND only
    // where the submit path is reliable — see canAutoSend.
    send: (built.fill === 'script' && canAutoSend(agent)) ? !!send : false,
    // Composer mode the content script must select before filling (Grok Build).
    mode: built.mode || null,
    auto: !!auto,
    at: Date.now(),
  };
}

function putDispatchPending(map, tabId, job) {
  const next = Object.assign({}, map && typeof map === 'object' && !Array.isArray(map) ? map : {});
  if (tabId == null || !job || !job.prompt) return next;
  const row = { prompt: job.prompt, host: job.host || '', send: !!job.send, mode: job.mode || null };
  if (job.attachName && job.attachText) {
    row.attachName = job.attachName;
    row.attachText = job.attachText;
  }
  next[String(tabId)] = row;
  return next;
}

// Rows whose tab is gone. A browser that was closed with a prompt still
// waiting never tells the worker; without this the text would stay on disk.
function pruneDispatchPending(map, liveTabIds) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const live = new Set((liveTabIds || []).map(String));
  if (map.prompt && map.tabId != null) return live.has(String(map.tabId)) ? map : {};
  const next = {};
  Object.keys(map).forEach((key) => { if (live.has(String(key)) && map[key] && map[key].prompt) next[key] = map[key]; });
  return next;
}

function takeDispatchPending(map, tabId) {
  if (!map || typeof map !== 'object') return { map: {}, job: null };
  if (map.prompt && map.tabId != null) {
    if (tabId != null && Number(map.tabId) === Number(tabId)) {
      return { map: {}, job: { prompt: map.prompt, host: map.host || '', send: !!map.send, mode: map.mode || null } };
    }
    return { map, job: null };
  }
  if (tabId == null) return { map, job: null };
  const key = String(tabId);
  const job = map[key] || map[tabId] || null;
  if (!job || !job.prompt) return { map, job: null };
  const next = Object.assign({}, map);
  delete next[key];
  if (tabId in next) delete next[tabId];
  return { map: next, job };
}

// Tiled-window layout: given how many destinations are opening and the screen's
// work area {left, top, width, height}, return one {left, top, width, height}
// rect per window, in job order. Job 0 is the "main" slot. Layouts are tuned per
// count so nobody gets a sliver too narrow to render a desktop site:
//   1 → full screen
//   2 → two columns
//   3 → one big left (half width, full height) + two stacked on the right
//   4 → 2×2 grid
//   5+ → even grid fallback (shouldn't happen — dispatch tops out at 4)
function tileRects(n, screen) {
  const s = screen && screen.width && screen.height
    ? screen : { left: 0, top: 0, width: 1440, height: 900 };
  const L = Math.round(s.left || 0);
  const T = Math.round(s.top || 0);
  const W = Math.round(s.width);
  const H = Math.round(s.height);
  const halfW = Math.floor(W / 2);
  const halfH = Math.floor(H / 2);
  if (n <= 1) return [{ left: L, top: T, width: W, height: H }];
  if (n === 2) {
    return [
      { left: L, top: T, width: halfW, height: H },
      { left: L + halfW, top: T, width: W - halfW, height: H },
    ];
  }
  if (n === 3) {
    return [
      { left: L, top: T, width: halfW, height: H },
      { left: L + halfW, top: T, width: W - halfW, height: halfH },
      { left: L + halfW, top: T + halfH, width: W - halfW, height: H - halfH },
    ];
  }
  if (n === 4) {
    return [
      { left: L, top: T, width: halfW, height: halfH },
      { left: L + halfW, top: T, width: W - halfW, height: halfH },
      { left: L, top: T + halfH, width: halfW, height: H - halfH },
      { left: L + halfW, top: T + halfH, width: W - halfW, height: H - halfH },
    ];
  }
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const cw = Math.floor(W / cols);
  const ch = Math.floor(H / rows);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    out.push({ left: L + c * cw, top: T + r * ch, width: cw, height: ch });
  }
  return out;
}

// Merge a fresh dispatch batch into the accumulated board: newest batch first,
// earlier tabs kept, deduped by tabId (a re-dispatched tab moves to the front).
// Closed tabs are pruned separately once the browser can be asked.
function mergeDispatchJobs(existing, fresh) {
  const list = Array.isArray(fresh) ? fresh : [];
  const seen = new Set(list.map((j) => j && j.tabId));
  const prior = (Array.isArray(existing) ? existing : []).filter((j) => j && !seen.has(j.tabId));
  return list.concat(prior);
}

// The side panel and the badge's worker message open the same local dashboard.
// Demo tabs are deliberately left alone.
function openAnalytics(done) {
  const finish = (ok) => { if (typeof done === 'function') done(ok); };
  const url = chrome.runtime && chrome.runtime.getURL ? chrome.runtime.getURL('analytics.html') : 'analytics.html';
  const create = () => chrome.tabs.create({ url }, () => finish(!chrome.runtime.lastError));
  if (!chrome.tabs.query) { create(); return; }
  chrome.tabs.query({ url: url + '*' }, (tabs) => {
    if (chrome.runtime.lastError) { finish(false); return; }
    const tab = (tabs || []).find((item) => !item.url || item.url.split('#')[0] === url);
    if (!tab || tab.id == null) { create(); return; }
    chrome.tabs.update(tab.id, { active: true }, () => {
      if (chrome.runtime.lastError) { create(); return; }
      if (tab.windowId != null && chrome.windows && chrome.windows.update) {
        chrome.windows.update(tab.windowId, { focused: true }, () => finish(!chrome.runtime.lastError));
      } else finish(true);
    });
  });
}
