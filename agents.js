// 所有产品的统一注册表，background（importScripts）、popup（<script>）与 float 共用。
// - page:   给用户手动打开的额度页
// - scrape: Refresh 时后台打开的抓取页（带 cawrefresh 标记，抓完自动关）
// - foreground: 手动 Refresh 时重页面短暂前台标志（静默自动检查严格禁止切前台）
// - kind:   chat 直接开对话页；code 走云端 coding agent，可能要带仓库
const AGENTS = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    color: '#D97757',
    kind: 'code',
    page: 'https://claude.ai/new#settings/usage',
    scrape: ['https://claude.ai/new?cawrefresh=1#settings/usage'],
    foreground: true,
  },
  {
    id: 'codex',
    name: 'Codex',
    color: '#5CD6B3',
    kind: 'code',
    page: 'https://chatgpt.com/settings/usage?tab=overview',
    scrape: ['https://chatgpt.com/settings/usage?tab=overview&cawrefresh=1'],
    foreground: false,
  },
  {
    id: 'grok-build',
    name: 'Grok',
    color: '#B78CF0',
    kind: 'chat',
    page: 'https://grok.com/?_s=usage',
    scrape: ['https://grok.com/?_s=usage&cawrefresh=1'],
    foreground: true,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    color: '#6E9BF5',
    kind: 'code',
    page: 'https://cursor.com/dashboard/spending',
    scrape: ['https://cursor.com/dashboard/spending?cawrefresh=1'],
    foreground: true,
  },
  {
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

// 指派/协作入口和额度卡分离：同一家产品 Chat / Code 不是同一个端点。
// ChatGPT 对话（chatgpt）不借用 Codex 额度（quotaId: null）；Grok Bot 仅展示额度不可派发。
const DISPATCH_TARGETS = [
  { id: 'claude-chat', name: 'Claude', color: '#D97757', kind: 'chat', quotaId: 'claude-code' },
  { id: 'chatgpt', name: 'ChatGPT', color: '#10A37F', kind: 'chat', quotaId: null },
  { id: 'grok-build', name: 'Grok', color: '#B78CF0', kind: 'chat', quotaId: 'grok-build' },
  { id: 'gemini', name: 'Gemini', color: '#3B78E7', kind: 'chat', quotaId: 'gemini' },
  { id: 'claude-code', name: 'Claude Code', color: '#D97757', kind: 'code', quotaId: 'claude-code' },
  { id: 'codex', name: 'Codex', color: '#5CD6B3', kind: 'code', quotaId: 'codex' },
  { id: 'cursor', name: 'Cursor', color: '#6E9BF5', kind: 'code', quotaId: 'cursor' },
  { id: 'grok-build-code', name: 'Grok Build', color: '#B78CF0', kind: 'code', quotaId: 'grok-build' },
];

const AUTO_MIN_LEFT = 15;

function dispatchById(id) {
  return DISPATCH_TARGETS.find((a) => a.id === id) || null;
}

function agentById(id) {
  return AGENTS.find((a) => a.id === id) || null;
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

function canAutoSend(agent) {
  return !!agent && agentKind(agent) === 'chat';
}

function leftoverOf(agent, map) {
  const id = agent && (agent.quotaId === null ? null : (agent.quotaId || agent.id));
  if (!id) return null;
  const row = map && map[id];
  return quotaRemaining(row);
}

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

function quotaAttempt(res, id) {
  const attempt = res && res.latestAttempts && res.latestAttempts[id];
  const curSeg = typeof analyticsCurrentSeg === 'function' ? analyticsCurrentSeg(res && res.analyticsCtl, id) : 0;
  return attempt && (attempt.seg || 0) === curSeg ? attempt : null;
}

function quotaMapForView(res) {
  const map = {};
  const src = res || {};
  for (const { id } of AGENTS) {
    const row = src.agents && src.agents[id];
    const curSeg = typeof analyticsCurrentSeg === 'function' ? analyticsCurrentSeg(src.analyticsCtl, id) : 0;
    if (!row || (row.seg || 0) !== curSeg) continue;
    const attempt = quotaAttempt(src, id);
    const failed = attempt && attempt.status !== 'success' && attempt.attempted_at >= (row.quota_at ?? row.scraped_at);
    map[id] = { ...row, id, failed: !!failed };
  }
  return map;
}

function quotaScope(id, limit) {
  if (typeof quotaClassifyScope === 'function') return quotaClassifyScope(id, limit);
  const key = analyticsLimitKey(id, limit.label);
  const def = analyticsWindowDef(id, key);
  if (limit.pool === 'alt' || def?.scope === 'independent' || limit.scope === 'independent') return 'independent';
  if ((limit.scope && limit.scope !== 'eligible') || (limit.pool && limit.pool !== 'main') ||
      (def && limit.rev != null && limit.rev !== def.rev)) return 'unknown';
  return analyticsIsDefaultScope(id, limit) || (!def && key && limit.scope === 'eligible') ? 'eligible' : 'unknown';
}

function quotaReset(limit, at) {
  if (typeof quotaResolveResetAt === 'function') return quotaResolveResetAt(limit, at);
  if (Number.isFinite(limit.resets_at)) return limit.resets_at;
  return analyticsParseReset(limit.resets_text, at)?.at ?? null;
}

function quotaView(row, now = Date.now()) {
  if (!row || typeof row !== 'object') {
    return { at: null, limits: [], selected: null, partial: false, stale: true, live: false };
  }
  if (typeof evaluateQuotaCard === 'function') {
    const card = evaluateQuotaCard(agentById(row.id) || { id: row.id }, row, null, now);
    return {
      at: card.at,
      limits: Array.isArray(row.limits) ? row.limits.filter((l) => l && typeof l === 'object') : [],
      selected: card.selected,
      partial: card.partial,
      stale: card.stale,
      live: card.live,
      state: card.state,
      eligibleForAuto: card.eligibleForAuto,
      displayPct: card.displayPct,
      card,
    };
  }
  const at = row.quota_at ?? row.scraped_at;
  const limits = Array.isArray(row.limits) ? row.limits.filter((l) => l && typeof l === 'object') : [];
  const valid = (l) => quotaScope(row.id, l) === 'eligible' && analyticsValidPct(l.percent_left);
  const expired = (l) => {
    const reset = quotaReset(l, at);
    return reset != null && reset <= now;
  };
  const blocked = !!row.incomplete || limits.some((l) => quotaScope(row.id, l) === 'eligible' && (!valid(l) || expired(l)));
  const partial = blocked || limits.some((l) => quotaScope(row.id, l) === 'unknown');
  const key = (l) => analyticsLimitKey(row.id, l.label);
  const ordered = limits.filter(valid).sort((a, b) => key(a).localeCompare(key(b)));
  const current = limitingQuotaWindow({ limits: ordered }, (l) => !expired(l));
  const selected = current || limitingQuotaWindow({ limits: ordered });
  const maxAge = Math.max(2 * 3600000, analyticsGapLimit(row.quota_interval));
  const stale = !Number.isFinite(at) || at > now + 300000 || now - at > maxAge || (!current && !!selected);
  const live = !stale && !blocked && !row.failed && !!current;
  return { at, limits, selected, partial, stale, live };
}

function evaluateAllQuotas(res, now = Date.now()) {
  const src = res || {};
  const enabled = src.enabledAgents || {};
  const cards = AGENTS.map((meta) => {
    const curSeg = typeof analyticsCurrentSeg === 'function' ? analyticsCurrentSeg(src.analyticsCtl, meta.id) : 0;
    const rawRow = src.agents && src.agents[meta.id];
    const row = rawRow && (rawRow.seg || 0) === curSeg ? { ...rawRow, id: meta.id } : null;
    const attempt = quotaAttempt(src, meta.id);
    const card = typeof evaluateQuotaCard === 'function'
      ? evaluateQuotaCard(meta, row, attempt, now)
      : null;
    if (card) card.enabled = enabled[meta.id] !== false;
    return card;
  }).filter(Boolean);
  return typeof rankQuotaCards === 'function' ? rankQuotaCards(cards) : cards;
}

function quotaHistory(hist, row, limit) {
  if (!limit || !row) return [];
  const key = analyticsLimitKey(row.id, limit.label);
  const def = analyticsWindowDef(row.id, key);
  if (!def || (limit.rev != null && def.rev !== limit.rev)) return [];
  return (hist || []).filter((h) => h.id === row.id && analyticsValidPct(h.pct) &&
    (h.seg || 0) === (row.seg || 0) && (h.key == null
      ? def.primary && def.rev === 1 : h.key === key && h.rev === def.rev));
}

function quotaCycle(hist, at) {
  const start = hist.findLastIndex((h) => h.resetAt != null && h.resetAt <= at);
  return hist.slice(start + 1);
}

function quotaRemaining(row) {
  if (row && row.id) {
    const view = quotaView(row);
    return view.live && view.selected ? view.selected.percent_left : null;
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
      return { url: 'https://claude.ai/new', fill: 'script' };
    case 'chatgpt':
      return { url: 'https://chatgpt.com/', fill: 'script' };
    case 'claude-code': {
      const u = new URL('https://claude.ai/code');
      if (text.length <= 1500) {
        u.searchParams.set('prompt', text);
        if (repo) u.searchParams.set('repositories', repo);
        return { url: u.toString(), fill: 'query' };
      }
      if (repo) u.searchParams.set('repositories', repo);
      return { url: u.toString(), fill: 'script' };
    }
    case 'codex':
      return { url: 'https://chatgpt.com/codex', fill: 'script' };
    case 'grok-build':
      return { url: 'https://grok.com/', fill: 'script' };
    case 'grok-build-code':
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
    send: (built.fill === 'script' && canAutoSend(agent)) ? !!send : false,
    mode: built.mode || null,
    auto: !!auto,
    at: Date.now(),
  };
}

function putDispatchPending(map, tabId, job) {
  const next = Object.assign({}, map && typeof map === 'object' && !Array.isArray(map) ? map : {});
  if (tabId == null || !job || !job.prompt) return next;
  const row = {
    prompt: job.prompt,
    host: job.host || '',
    send: !!job.send,
    mode: job.mode || null,
    taskId: job.taskId || null,
    targetId: job.targetId || null,
    prefillOnly: job.prefillOnly !== false,
    at: job.at || Date.now(),
  };
  if (job.attachName && job.attachText) {
    row.attachName = job.attachName;
    row.attachText = job.attachText;
  }
  next[String(tabId)] = row;
  return next;
}

function pruneDispatchPending(map, liveTabIds) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const live = new Set((liveTabIds || []).map(String));
  if (map.prompt && map.tabId != null) return live.has(String(map.tabId)) ? map : {};
  const next = {};
  Object.keys(map).forEach((key) => {
    if (live.has(String(key)) && map[key] && map[key].prompt) next[key] = map[key];
  });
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

function mergeDispatchJobs(existing, fresh) {
  const list = Array.isArray(fresh) ? fresh : [];
  const seen = new Set(list.map((j) => j && j.tabId));
  const prior = (Array.isArray(existing) ? existing : []).filter((j) => j && !seen.has(j.tabId));
  return list.concat(prior);
}

function openAnalytics(done) {
  const finish = (ok) => { if (typeof done === 'function') done(ok); };
  const url = chrome.runtime && chrome.runtime.getURL ? chrome.runtime.getURL('analytics.html') : 'analytics.html';
  const create = () => chrome.tabs.create({ url }, () => finish(!chrome.runtime.lastError));
  if (!chrome.tabs || !chrome.tabs.query) { create(); return; }
  chrome.tabs.query({ url: url + '*' }, (tabs) => {
    if (chrome.runtime.lastError) { finish(false); return; }
    const tab = (tabs || []).find((item) => !item.url || item.url.split('#')[0] === url);
    if (!tab || tab.id == null) { create(); return; }
    chrome.tabs.update(tab.id, { active: true }, () => {
      if (chrome.runtime.lastError) { finish(false); return; }
      if (tab.windowId != null && chrome.windows && chrome.windows.update) {
        chrome.windows.update(tab.windowId, { focused: true }, () => finish(!chrome.runtime.lastError));
      } else finish(true);
    });
  });
}
