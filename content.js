// 在各产品的 usage 页面上运行：把页面上的数字抠下来，存起来。
// 只有真的认出数字才存，普通页面不动。
// 一个页面可能对应多个产品（Cursor 的 spending 页同时有 Cursor 和 Grok Bot），
// 所以 makeAgents 返回数组；waiting=true 表示页上还有区块没渲染完、先别关页。

function num(s) {
  if (s == null) return null;
  s = ('' + s).trim().replace(/,/g, '');
  let m;
  if ((m = s.match(/^([\d.]+)\s*万$/))) return Math.round(parseFloat(m[1]) * 1e4);
  if ((m = s.match(/^([\d.]+)\s*[Bb]$/))) return Math.round(parseFloat(m[1]) * 1e9);
  if ((m = s.match(/^([\d.]+)\s*[Mm]$/))) return Math.round(parseFloat(m[1]) * 1e6);
  if ((m = s.match(/^([\d.]+)\s*[Kk]$/))) return Math.round(parseFloat(m[1]) * 1e3);
  if ((m = s.match(/^([\d.]+)$/))) return parseFloat(m[1]);
  return null;
}

// 有些页面（比如 Grok）把内容放进 Shadow DOM，普通 innerText 读不到。
// 这个函数会连 Shadow DOM 里的文字一起收集。脚本/样式里的 "%" 不要算进去。
// Grok 的用量数字是 NumberFlow 动画组件：每一位数字都是 0-9 一整列，只有当前那位
// 没有 inert 属性。所以 inert 的不算；同一个数字组件里的字要连在一起（"4","4","%" → "44%"），
// 不然只读到最后一位。
function deepText(root) {
  let out = '';
  const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
  const inert = (node) => node.nodeType === 1 && node.hasAttribute && node.hasAttribute('inert');
  const flat = (node) => {
    if (!node || inert(node)) return '';
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType === 1 && SKIP[node.nodeName]) return '';
    let s = '';
    if (node.shadowRoot) node.shadowRoot.childNodes.forEach((c) => { s += flat(c); });
    if (node.childNodes) node.childNodes.forEach((c) => { s += flat(c); });
    return s;
  };
  const isNumberWidget = (node) => /number-flow/i.test(node.nodeName || '');
  const walk = (node) => {
    if (!node || inert(node)) return;
    if (node.nodeType === 3) { out += node.nodeValue + '\n'; return; }
    if (node.nodeType === 1 && SKIP[node.nodeName]) return;
    if (node.nodeType === 1 && isNumberWidget(node)) { out += flat(node).replace(/\s+/g, '') + '\n'; return; }
    if (node.shadowRoot) node.shadowRoot.childNodes.forEach(walk);
    if (node.childNodes) node.childNodes.forEach(walk);
  };
  walk(root || document.body);
  return out;
}

// Fallback for a labelled weekly bar with no visible percentage. Only accept
// explicit direction and a percentage scale, never infer either from width.
function weeklyBarUsed(provider) {
  if (!document.querySelectorAll || !inTopFrame()) return null;
  const values = new Set();
  const weekly = provider === 'claude'
    ? /^(?:this week|all models|weekly (?:usage|limit))(?:\s+(?:used|remaining|left))?$/i
    : /^(?:weekly supergrok limit|supergrok weekly limit)(?:\s+(?:used|remaining|left))?$/i;
  const bars = document.querySelectorAll('[role="progressbar"][aria-valuenow],progress[value]');
  for (const bar of bars) {
    if (bar.closest('[hidden],[inert],[aria-hidden="true"]') || !bar.getClientRects().length) continue;
    const attr = (name) => (bar.getAttribute(name) || '').trim();
    const label = attr('aria-label');
    if (!weekly.test(label)) continue;
    const native = bar.tagName === 'PROGRESS';
    const raw = native ? attr('value') : attr('aria-valuenow');
    const max = native ? attr('max') : attr('aria-valuemax') || '100';
    if (!raw || Number(max) !== 100 || Number(attr('aria-valuemin')) !== 0) continue;
    const pct = Number(raw);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    const words = label + ' ' + attr('aria-valuetext');
    const left = /\b(remaining|left)\b/i.test(words);
    if (left === /\bused\b/i.test(words)) continue;
    const used = left ? quotaPctLeft(pct) : parseQuotaPct(pct);
    if (used == null) continue;
    values.add(used);
  }
  return values.size === 1 ? [...values][0] : null;
}

// Addresses carry an account slot (Gemini /u/0/…) or a language (Cursor /cn/…)
// in front of the part that says which page this is. Every route test below
// looks at the page part only, with or without a trailing slash.
function sitePath() {
  const h = L().hostname || '';
  const p = L().pathname || '';
  if (h.includes('gemini.google.com')) return p.replace(/^\/u\/\d+(?=\/|$)/, '') || '/';
  if (h.includes('cursor.com')) return p.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/(?:agents|dashboard)(?:\/|$))/i, '');
  return p;
}

// A conversation can quote quota wording ("Weekly limit … 41% used"). That is
// somebody's text, not a meter: it must not become a reading or be stored.
function conversationPage() {
  const h = L().hostname || '';
  const p = sitePath();
  return (h.includes('claude.ai') && /^\/chat\//.test(p))
    || (h.includes('gemini.google.com') && /^\/(?:app|gem)(\/|$)/.test(p))
    || (h.includes('cursor.com') && /^\/agents(\/|$)/i.test(p));
}

// The only places a quota meter is read from: the product's own usage page, or
// Claude's usage view (its address says so). Everything else — a new chat, a
// conversation, a prompt box holding a draft, an ordinary pop-up — is never
// read, whatever words it shows.
function quotaSurface() {
  const h = L().hostname || '';
  const p = sitePath();
  const q = L().search || '';
  if (h.includes('claude.ai')) return claudeUsageRoute();
  // A tab the extension opened for a refresh is its own usage page.
  if (scrapeTab()) return true;
  if (h.includes('chatgpt.com')) return /\/settings(\/|$)/.test(p);
  if (h.includes('grok.com')) return /[?&]_s=usage/.test(q);
  if (h.includes('cursor.com')) return /^\/dashboard(\/|$)/.test(p);
  if (h.includes('gemini.google.com')) return /^\/usage(\/|$)/.test(p);
  return false;
}

// Refresh tabs are marked with cawrefresh. Claude and Grok often rewrite the
// address after document_idle, so remember the scrape identity for this load.
let scrapeTabKnown = /(?:\?|&)cawrefresh(?:=|&|$)/.test(
  (typeof location !== 'undefined' && location.search) || '',
);
function scrapeTab() {
  if (scrapeTabKnown) return true;
  return /(?:\?|&)cawrefresh(?:=|&|$)/.test(L().search || '')
    || /(?:\?|&)cawrefresh(?:=|&|$)/.test((typeof location !== 'undefined' && location.search) || '');
}
// Claude sometimes drops the #settings/usage part while a refresh tab loads.
function claudeUsageRoute() {
  return /settings\/usage/i.test(L().hash || '')
    || /settings\/usage/i.test((typeof location !== 'undefined' && location.hash) || '')
    || /^\/settings\/usage(\/|$)/.test(L().pathname || '')
    || scrapeTab();
}

// Text a person typed, or is typing, is theirs. Take it out of what is parsed.
const QUOTA_EDITABLE = 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';
function withoutEditable(text) {
  let out = text || '';
  let boxes = [];
  try { boxes = Array.from(document.querySelectorAll(QUOTA_EDITABLE)); } catch (e) { boxes = []; }
  boxes.forEach((el) => {
    [el.innerText, el.textContent, el.value].forEach((raw) => {
      const own = (raw || '').trim();
      if (own.length < 3) return;
      own.split(/\n+/).map((line) => line.trim()).filter((line) => line.length >= 3)
        .forEach((line) => { out = out.split(line).join(' '); });
    });
  });
  return out;
}

function makeAgents() {
  if (!document.body) return { agents: [], waiting: true };
  const talk = conversationPage();
  if (!quotaSurface()) return { agents: [], waiting: false };
  if (talk && !location.hostname.includes('claude.ai')) return { agents: [], waiting: false };
  const T = withoutEditable((document.body.innerText || '') + '\n' + deepText(document.body));
  const h = location.hostname;
  const g = (re) => { const m = T.match(re); return m ? m[1].trim() : null; };
  const pct = (re) => { const m = T.match(re); return m ? cursorClampPct(m[1]) : null; };
  const one = (a) => ({ agents: a ? [a] : [], waiting: false });

  if (h.includes('claude.ai')) {
    // Over a conversation only the usage view itself counts: a pop-up, or the
    // block around its own headings. Elsewhere the page is the usage view, read
    // without anything a person typed.
    const usageText = claudeUsageText() || (talk ? '' : T);
    let parsed = parseClaudeUsage(usageText);
    if (parsed?.weekly == null && /settings\/usage/i.test(L().hash || '')) {
      const weekly = weeklyBarUsed('claude');
      if (weekly != null) parsed = { ...parsed, weekly,
        incomplete: parsed?.session == null && /Current session/i.test(claudeUsageSlice(usageText)) };
    }
    if (parsed) {
      const limits = [];
      if (parsed.weekly != null) limits.push({
        label: 'Weekly (All models)',
        percent_left: quotaPctLeft(parsed.weekly),
        resets_text: parsed.weeklyReset,
      });
      if (parsed.session != null) {
        limits.push({
          label: 'Session (5h)',
          percent_left: quotaPctLeft(parsed.session),
          resets_text: parsed.sessionReset,
        });
      }
      return one({ id: 'claude-code', name: 'Claude Code', color: '#D97757', limits,
        ...(parsed.incomplete ? { incomplete: true } : {}) });
    }
    // Hash/scrape tab on /new is the chat shell until the settings overlay
    // hydrates. Keep waiting instead of parsing recents as leftover.
    const wantUsage = /settings\/usage/i.test((L().hash || ''))
      || /(?:\?|&)cawrefresh(?:=|&|$)/.test(L().search || '');
    const looksUsage = typeof claudeLooksLikeUsage === 'function'
      ? claudeLooksLikeUsage(usageText)
      : /Your usage|Fresh week|Current session|This week|All models/i.test(usageText);
    if (wantUsage && !looksUsage) return { agents: [], waiting: true };
    return one(null);
  }

  if (h.includes('chatgpt.com')) {
    const parsed = parseCodexUsage(T);
    if (!parsed) return one(null);
    const limits = [];
    if (parsed.weekly != null) limits.push({ label: 'Weekly', percent_left: parsed.weekly, resets_text: parsed.weeklyReset });
    if (parsed.five != null) {
      limits.push({ label: '5-hour limit', percent_left: parsed.five, resets_text: parsed.fiveReset });
    }
    return one({ id: 'codex', name: 'Codex', color: '#5CD6B3', limits, credits: parsed.credits,
      ...(parsed.incomplete ? { incomplete: true } : {}) });
  }

  if (h.includes('grok.com')) {
    let parsed = parseGrokUsage(T);
    if (!parsed && isGrokUsagePage()) {
      const used = weeklyBarUsed('grok');
      if (used != null) parsed = { used, reset: null, breakdown: [] };
    }
    if (!parsed) return one(null);
    grokLastParsed = parsed;
    return one({ id: 'grok-build', name: 'Grok', color: '#B78CF0', source: 'dom',
      limits: [{ label: 'Weekly (SuperGrok)', percent_left: quotaPctLeft(parsed.used), resets_text: parsed.reset }],
      breakdown: parsed.breakdown });
  }

  // gemini.google.com/usage："Weekly limit / Resets Sep 6 at 8:29 AM / 0% used"
  // 和 "Current usage / 0% used / Resets at 2:29 PM"。Weekly 是主额度。
  if (h.includes('gemini.google.com')) {
    const wk = pct(/Weekly limit(?:(?!Current usage)[\s\S]){0,80}?(?<![-.\d])(\d+(?:\.\d+)?)%\s*used/i);
    const limits = [];
    if (wk != null) limits.push({ label: 'Weekly', percent_left: quotaPctLeft(wk), resets_text: g(/Weekly limit(?:(?!Current usage)[\s\S]){0,40}?Resets\s+(?:at\s+)?([^\n]+)/i) });
    // "Current usage" 后面的 Resets 只能取本区块的，别越界抓到 Weekly 的那行
    const cu = pct(/Current usage(?:(?!Weekly)[\s\S]){0,40}?(?<![-.\d])(\d+(?:\.\d+)?)%\s*used/i);
    if (cu != null) limits.push({ label: 'Current usage', percent_left: quotaPctLeft(cu), resets_text: g(/Current usage(?:(?!Weekly)[\s\S]){0,80}?Resets\s+(?:at\s+)?([^\n]+)/i) });
    if (!limits.length) return one(null);
    const plan = g(/Usage limits\s+([A-Z][A-Za-z]{1,10})\s*\n/);
    return one({ id: 'gemini', name: 'Gemini', color: '#3B78E7', limits, plan,
      ...(wk == null && /Weekly limit/i.test(T) ? { incomplete: true } : {}) });
  }

  if (h.includes('cursor.com')) {
    const out = [];
    const a = { id: 'cursor', name: 'Cursor', color: '#6E9BF5' };
    const cm = pct(/Cursor Models(?:(?!Other Models|Grok Bot)[\s\S]){0,90}?(?<![-.\d])(\d+(?:\.\d+)?)%\s*used/i);
    const om = pct(/Other Models(?:(?!Cursor Models|Grok Bot)[\s\S]){0,60}?(?<![-.\d])(\d+(?:\.\d+)?)%\s*used/i);
    if (cm != null || om != null) {
      const resets = g(/Usage limits reset on\s+([^\n(]+)/i), dl = g(/Usage limits reset on[^\n]*?(\d+)\s*days? left/i);
      const rt = resets ? resets + (dl ? ` (${dl} days)` : '') : null;
      a.limits = [];
      if (cm != null) a.limits.push({ label: 'Cursor Models', percent_left: quotaPctLeft(cm), resets_text: rt });
      if (om != null) a.limits.push({ label: 'Other Models', percent_left: quotaPctLeft(om), resets_text: rt, pool: 'alt' });
      a.plan = g(/CURRENT PLAN[\s\S]{0,30}?([A-Za-z+]+\s+\$\d+\/mo)/i);
    }
    const tt = num(g(/Total tokens[\s\S]{0,25}?([\d.]+\s*[KMB万]?)/i));
    if (tt != null) {
      a.tokens = {
        total: tt,
        included: num(g(/Included[\s\S]{0,25}?([\d.]+\s*[KMB万]?)/i)),
        on_demand: num(g(/On-demand[\s\S]{0,25}?([\d.]+\s*[KMB万]?|0)/i)),
      };
    }
    if (a.limits || a.tokens) out.push(a);

    // 同一页下面的 "Grok Bot › Weekly usage · 13% used · Resets 9月3日 (23 hours and 4 minutes left)"
    // 区块标题已经出现但百分比还没渲染 → waiting，等它出来再关页
    const gbHead = /Grok Bot[\s\S]{0,120}?Weekly usage/i.test(T);
    const gb = pct(/Grok Bot[\s\S]{0,120}?Weekly usage[\s\S]{0,60}?(?<![-.\d])(\d+(?:\.\d+)?)%\s*used/i);
    if (gb != null) {
      out.push({ id: 'grok-bot', name: 'Grok Bot', color: '#F49AC1',
        limits: [{ label: 'Weekly', percent_left: quotaPctLeft(gb), resets_text: g(/Grok Bot[\s\S]{0,300}?Resets\s+([^\n]+)/i) }] });
    }
    return { agents: out, waiting: gbHead && gb == null, cursorDefaultUnread: cm == null && /Cursor Models/i.test(T) };
  }
  return one(null);
}

// 抓到的数据发给 background 统一写入。多个抓取标签页可能同时完成，
// 各自 get→改→set 会互相覆盖，所以由 background 排队串行写。
let captureStartedAt = Date.now();

// 刷新时 background 打开的 URL 带有 ?_s=usage&cawrefresh=1&cawtrigger=…。有的 SPA 会在
// 我们（document_idle）运行之前把地址栏改写掉，那样这里就认不出"这是个抓取页"。
// 所以 background 记着它开过哪些标签页；URL 认不出时问一句，拿原始 URL 当作判断依据。
let scrapeOverride = null;
function L() { return scrapeOverride || location; }

function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      if (!chrome.storage || !chrome.storage.local) return resolve({});
      chrome.storage.local.get(keys, (res) => { void chrome.runtime.lastError; resolve(res || {}); });
    } catch (e) { resolve({}); }
  });
}
function storageSet(obj) {
  try {
    if (!chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.set(obj, () => void chrome.runtime.lastError);
  } catch (e) {}
}

function captureTrigger() {
  const search = `${L().search || ''}&${(typeof location !== 'undefined' && location.search) || ''}`;
  const m = search.match(/[?&]cawtrigger=([^&]+)/);
  if (m && decodeURIComponent(m[1]) === 'automatic') return 'automatic';
  if (m && decodeURIComponent(m[1]) === 'manual') return 'manual';
  if (scrapeTab() || /(?:\?|&)cawrefresh(?:=|&|$)/.test(search)) return 'manual';
  return 'page';
}

function captureSourceUrl() {
  if (location.href) return location.href;
  return `https://${L().hostname}${L().pathname || '/'}${L().search || ''}${L().hash || ''}`;
}

function pageAgentIds() {
  const h = L().hostname;
  const p = L().pathname || '';
  const q = L().search || '';
  if (h.includes('claude.ai') && (p.startsWith('/new') || /settings\/usage/i.test(L().hash || '') || scrapeTab())) return ['claude-code'];
  if (h.includes('chatgpt.com') && (p.includes('/settings/usage') || p.includes('/codex/cloud/settings/analytics') || scrapeTab())) return ['codex'];
  if (h.includes('grok.com') && (/[?&]_s=usage/.test(q) || scrapeTab())) return ['grok-build'];
  if (h.includes('cursor.com') && p.includes('/dashboard/spending')) return ['cursor', 'grok-bot'];
  if (h.includes('cursor.com') && scrapeTab() && !p.includes('/dashboard/usage')) return ['cursor', 'grok-bot'];
  if (h.includes('cursor.com') && p.includes('/dashboard/usage')) return ['cursor'];
  if (h.includes('gemini.google.com') && (p.includes('/usage') || scrapeTab())) return ['gemini'];
  return [];
}

// 页面上该有的产品没抓到 → 告诉 background。以前只在用户自己开的页上报、并且一律写
// "read_failed"；现在手动/自动刷新也上报，而且分清是哪一层坏了（页面没渲染 / 要登录 /
// 弹窗没打开 / 文字变了没认出），再附一段页面文字样本到本地日志。下次再坏，看日志就能修。
function failureDetail(id, text) {
  const bits = [];
  if (id === 'grok-build') {
    bits.push(grokRest.detail || 'api=idle');
    const seen = [];
    grokRest.seen.forEach((u) => { if (seen.indexOf(u) < 0 && seen.length < 30) seen.push(u); });
    bits.push('rest=[' + seen.join(', ') + ']');
  }
  // Log markers, never arbitrary Claude/Grok sidebar text or chat titles.
  if (id === 'claude-code' || id === 'grok-build') {
    const markers = text.match(/Your usage|Current session|This week|All models|Fresh week|SuperGrok|Total Usage|Resets|\d{1,3}\s*%/gi) || [];
    bits.push('markers=' + JSON.stringify(markers.slice(0, 12)));
  } else bits.push('shape=' + JSON.stringify(captureShape(text)));
  return bits.join('; ').slice(0, 1500);
}

function pageText() {
  if (!document.body) return '';
  try {
    const usage = claudeUsageText();
    if (usage) return usage;
    return withoutEditable((document.body.innerText || '') + '\n' + deepText(document.body));
  } catch (e) { return document.body.innerText || ''; }
}

// Claude's usage view, as text, or ''. Two shapes are accepted, and only while
// the address says the usage view is open:
//   1. a pop-up (dialog) whose text reads like the usage view;
//   2. the smallest block around the view's own headings ("Your usage",
//      "Current session", …) that holds no message, no prompt box and no
//      navigation. Layouts without a dialog role are read this way.
// Quota wording inside a conversation or a draft never qualifies.
const CLAUDE_PANEL_HEAD = /^(Your usage|Current session|This week|All models|Fresh week)\b/i;
function claudeUsageText() {
  const h = (L().hostname || '');
  if (!h.includes('claude.ai') || !claudeUsageRoute()) return '';
  const fromNode = (node) => {
    if (!node) return '';
    try {
      return withoutEditable(((node.innerText || '') + '\n' + deepText(node)).trim());
    } catch (e) {
      return ((node && node.innerText) || '').trim();
    }
  };
  const looks = (t) => typeof claudeLooksLikeUsage === 'function'
    ? claudeLooksLikeUsage(t)
    : /Your usage|Fresh week|Current session|This week|All models/i.test(t);
  const roots = [];
  const collect = (root) => {
    if (!root || !root.querySelectorAll) return;
    let found = [];
    try { found = root.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"]'); } catch (e) { found = []; }
    for (let i = 0; i < found.length; i++) roots.push(found[i]);
    try {
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) collect(all[i].shadowRoot);
      }
    } catch (e) {}
  };
  try { collect(document); } catch (e) {}
  for (let i = 0; i < roots.length; i++) {
    const t = fromNode(roots[i]);
    if (looks(t) && /\d\s*%/.test(t)) return t;
  }
  return fromNode(claudeUsageBlock(looks));
}

const CLAUDE_NOT_PANEL = '[data-testid="user-message"], .font-user-message, .font-claude-response, [data-is-streaming],'
  + ' [data-test-render-count], nav, aside, form, fieldset, ' + QUOTA_EDITABLE;
function claudeUsageBlock(looks) {
  if (!document.body || !document.createTreeWalker || !document.body.closest) return null;
  let messages = [];
  try {
    if (typeof extractMessagesFor === 'function') messages = extractMessagesFor({ sourceAgent: 'claude-chat' }, document).map((m) => m.el).filter(Boolean);
  } catch (e) { messages = []; }
  const foreign = (el) => {
    try { if (el.closest(CLAUDE_NOT_PANEL)) return true; } catch (e) { return true; }
    return messages.some((m) => m.contains(el));
  };
  const holdsForeign = (el) => {
    try { if (el.querySelector(CLAUDE_NOT_PANEL)) return true; } catch (e) { return true; }
    return messages.some((m) => el.contains(m));
  };
  const walker = document.createTreeWalker(document.body, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const own = (node.nodeValue || '').trim();
    if (own.length > 40 || !CLAUDE_PANEL_HEAD.test(own)) continue;
    const head = node.parentElement;
    if (!head || foreign(head)) continue;
    for (let box = head; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
      if (holdsForeign(box)) break;
      const t = (box.innerText || box.textContent || '');
      if (looks(t) && /\d\s*%/.test(t)) return box;
    }
  }
  return null;
}

// Quiet refresh opens /new?cawrefresh=1#settings/usage. Claude's SPA often
// drops the hash and leaves the chat shell, so the parser would read recents
// instead of the usage overlay. Put the hash back on scrape tabs.
function ensureClaudeUsageView() {
  if (!inTopFrame()) return;
  const host = (L().hostname || '');
  if (!host.includes('claude.ai')) return;
  const scrape = scrapeTab();
  const want = scrape || /settings\/usage/i.test(L().hash || '');
  if (!want) return;
  try {
    if (!/settings\/usage/i.test(location.hash || '')) location.hash = 'settings/usage';
  } catch (e) {}
}

function reportPageOutcomes() {
  const ids = pageAgentIds();
  if (!ids.length) return;
  const text = ids.some((id) => !saved[id]) ? pageText() : '';
  ids.forEach((id) => {
    if (saved[id]) return;
    const missing = id === 'grok-bot' && !!saved.cursor;
    const reason = missing ? 'section_missing' : classifyCaptureFailure(L().hostname, text);
    try {
      chrome.runtime.sendMessage({
        type: 'pageCaptureFailed',
        agent_id: id,
        status: missing ? 'missing' : 'failed',
        reason,
        detail: missing ? '' : failureDetail(id, text),
        trigger: captureTrigger(),
        started: captureStartedAt,
        source_url: captureSourceUrl(),
      });
    } catch (e) {}
  });
}

function save(a, done) {
  a.scraped_at = Date.now();
  a.status = 'ok';
  a.capture_trigger = captureTrigger();
  a.capture_source_url = captureSourceUrl();
  a.capture_duration_ms = a.scraped_at - captureStartedAt;
  try {
    chrome.runtime.sendMessage({ type: 'agentData', agent: a }, () => {
      void chrome.runtime.lastError;
      if (done) done();
    });
  } catch (e) {
    if (done) done();
  }
}

function closeIfAuto() {
  if (scrapeTab() || (L().search || '').includes('cawrefresh')) {
    try { chrome.runtime.sendMessage({ type: 'closeMe' }); } catch (e) {}
  }
}

// 页面/弹窗可能加载很慢（Grok、Cursor 尤其）。改成"盯着页面，数字一出现就抓"，
// 最多等 60 秒，兼顾慢加载和后台标签页被浏览器降速的情况。
// Grok 的大数字会从 0 往上滚，第一次匹配到的 "N% used" 往往是动画中间值，
// 所以同一读数要稳住一小会儿才存。
let done = false, closing = false, inflight = 0, iv = null, obs = null;
const saved = {};
let grokLastParsed = null;
let grokHold = { sig: '', t: 0 };
function grokStable(a) {
  const pct = a.limits && a.limits[0] ? a.limits[0].percent_left : '';
  const sig = pct + '|' + (a.breakdown || []).map((x) => x.percent).join(',');
  const now = Date.now();
  if (grokHold.sig !== sig) {
    grokHold = { sig, t: now };
    return false;
  }
  return now - grokHold.t >= 1200;
}
function finish() { if (obs) obs.disconnect(); if (iv) clearInterval(iv); }
// 所有该存的都存完、并且 background 都收到了，才关掉自动打开的页
function maybeClose() {
  if (!done || inflight > 0 || closing) return;
  // Grok DOM 抓成功、但接口响应还没转交过来：多等一小会儿把接口学会再关页
  if (grokRest.learnPending && !grokRest.learned && grokRest.holdUntil && Date.now() < grokRest.holdUntil) {
    const attempt = grokRest;
    setTimeout(() => { if (attempt === grokRest) maybeClose(); }, 250);
    return;
  }
  closing = true;
  if (grokRest.learnPending || grokRest.learnedMap) sendGrokLearnReport();
  reportPageOutcomes();
  closeIfAuto();
}
function cursorDashboardPath() {
  const h = L().hostname || '';
  const p = L().pathname || '';
  return h.includes('cursor.com') && p.includes('/dashboard/');
}

// ---------------------------------------------------------------------------
// Grok：先走"学会的接口"，DOM 只做兜底 + 老师。
// grok-rest-tap.js（MAIN world）把页面收到的 /rest/ JSON 转交过来；DOM 抓到数字时用
// parse.js 的 learnGrokApiMap 对答案，把"哪个请求、哪个字段"存成 grokApiMap。
// 以后每次刷新：页一加载就自己重放这个请求（同源、带 cookie），2 秒内出数，
// 不等弹窗、不怕后台标签页被冻结。接口形状变了 → 读不出来 → 回到 DOM，再学一次。
// ---------------------------------------------------------------------------
function newGrokState() {
  return {
    state: 'idle', // idle | pending | done | failed
    agent: null,
    detail: '',
    candidates: [],
    seen: [],
    learnPending: null,
    learned: false,
    holdUntil: 0,
  };
}
let grokRest = newGrokState();
let grokListening = false;
let allowLateRetry = true;

function isGrokUsagePage() {
  return (L().hostname || '').includes('grok.com') && /[?&]_s=usage/.test(L().search || '') && inTopFrame();
}

// Only accept same-origin usage reads. Never persist arbitrary request bodies.
function grokUsageRequest(req) {
  try {
    const u = new URL(req.url);
    if (u.origin !== 'https://grok.com' || u.username || u.password || u.search || u.hash) return false;
    if (!/^\/rest\/(?:[\w-]+\/)*(?:usage|limits|quota|weekly-usage)\/?$/i.test(u.pathname)) return false;
    if (req.method === 'GET') return !req.body;
    if (req.method !== 'POST') return false;
    const body = JSON.parse(req.body || '{}');
    return body && typeof body === 'object' && !Array.isArray(body) &&
      Object.keys(body).every((key) => key === 'window' && body[key] === 'WEEKLY');
  } catch (e) { return false; }
}

function grokRestListen() {
  if (!isGrokUsagePage() || typeof window === 'undefined' || !window.addEventListener) return;
  if (grokListening) return;
  grokListening = true;
  window.addEventListener('message', (ev) => {
    if (!isGrokUsagePage() || closing) return;
    if (ev.source !== window || !ev.data || ev.data.__tokenPolice !== 'grok-rest') return;
    if (ev.origin && ev.origin !== location.origin) return;
    const c = ev.data;
    // Anything on the page can post a message that looks like the tap's. Only
    // plain, bounded fields get further; the request itself is checked below.
    if (typeof c.url !== 'string' || c.url.length > 400) return;
    if (c.text != null && (typeof c.text !== 'string' || c.text.length > 300000)) return;
    if (c.method != null && typeof c.method !== 'string') return;
    if (c.body != null && c.body !== false && (typeof c.body !== 'string' || c.body.length > 128)) return;
    if (c.status != null && typeof c.status !== 'number') return;
    let label = '';
    try { const u = new URL(c.url); label = (u.hostname === L().hostname ? '' : u.hostname) + u.pathname; } catch (e) { label = String(c.url || ''); }
    if (grokRest.seen.length >= 150 || !/usage|quota|limit|consumption|billing/i.test(label)) return;
    if (c.text == null) { grokRest.seen.push(label + ' [' + String(c.contentType || '?').split(';')[0] + ']'); return; }
    if (!grokUsageRequest(c)) return;
    let json = null;
    try { json = JSON.parse(c.text); } catch (e) { grokRest.seen.push(label + ' [bad-json]'); return; }
    grokRest.seen.push(label);
    grokRest.candidates.push({ url: c.url, method: c.method, body: c.body, headers: c.headers, status: c.status, json });
    if (grokRest.candidates.length > 60) grokRest.candidates.shift();
    if (grokRest.learnPending) grokLearn();
  });
  try { window.postMessage({ __tokenPolice: 'grok-rest-ready' }, '*'); } catch (e) {}
}

function grokLearn() {
  const parsed = grokRest.learnPending;
  if (!parsed) return false;
  const map = learnGrokApiMap(grokRest.candidates, parsed, Date.now());
  if (!map) return false;
  map.request.headers = map.request.method === 'POST' ? { 'content-type': 'application/json' } : {};
  grokRest.learned = true;
  grokRest.learnPending = null;
  grokRest.learnedMap = map;
  storageSet({ grokApiMap: map });
  return true;
}

// DOM 读到了但接口没学会（或学会了）：把"页面到底发了哪些请求、哪个 JSON 里有对得上的数"
// 写进这条成功日志。以前成功时什么都不记，学不会也不知道为什么。
function grokLearnReport(parsed) {
  if (grokRest.learnedMap) {
    const m = grokRest.learnedMap;
    let path = '';
    try { path = new URL(m.request.url).pathname; } catch (e) { path = m.request.url; }
    return 'learn=ok; ' + m.request.method + ' ' + path + ' used=' + m.used.path.join('.') + '(' + m.used.kind + ')';
  }
  const bits = ['learn=fail', 'dom_used=' + (parsed ? parsed.used : '?')];
  if (parsed && grokLearnSkipped(parsed)) bits.push('skipped=ambiguous_value');
  const json = [];
  grokRest.candidates.forEach((c) => {
    let path = '';
    try { path = new URL(c.url).pathname; } catch (e) { path = String(c.url); }
    const hit = parsed ? grokJsonLeaves(c.json, 4000).find((l) => grokUsedKind(l.value, parsed.used)) : null;
    json.push(path + (hit ? ' {' + hit.path.join('.') + '=' + hit.value + '}' : ''));
  });
  const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
  // Put quota RPCs first so long lists of unrelated requests cannot truncate them.
  const rpc = uniq(grokRest.seen.filter((x) => /grpc/i.test(x) && /usage|quota|limit|consumption/i.test(x)));
  if (rpc.length) bits.push('quota_rpc=[' + rpc.slice(0, 5).join(', ') + ']');
  bits.push('json=[' + uniq(json).join(', ') + ']');
  bits.push('other=[' + uniq(grokRest.seen.filter((x) => / \[/.test(x))).join(', ') + ']');
  return bits.join('; ').slice(0, 1500);
}

function sendGrokLearnReport() {
  if (grokRest.reported || !grokLastParsed || !saved['grok-build']) return;
  grokRest.reported = true;
  try {
    chrome.runtime.sendMessage({ type: 'captureDetail', agent_id: 'grok-build', detail: grokLearnReport(grokLastParsed) }, () => { void chrome.runtime.lastError; });
  } catch (e) {}
}

function grokAgentFromApi(read) {
  const a = {
    id: 'grok-build',
    name: 'Grok',
    color: '#B78CF0',
    source: 'api',
    limits: [{
      label: 'Weekly (SuperGrok)',
      percent_left: quotaPctLeft(read.used),
      resets_text: read.resetAt != null ? grokFormatReset(read.resetAt) : null,
      resets_at: read.resetAt != null ? read.resetAt : null,
    }],
  };
  if (read.breakdown && read.breakdown.length) a.breakdown = read.breakdown;
  return a;
}

function startGrokApi() {
  if (grokRest.state !== 'idle') return;
  if (!isGrokUsagePage() || typeof fetch !== 'function') return;
  const attempt = grokRest;
  grokRest.state = 'pending';
  const fail = (why) => { if (attempt !== grokRest || done) return; grokRest.state = 'failed'; grokRest.detail = 'api=' + why; tryOnce(); };
  storageGet(['grokApiMap']).then((res) => {
    if (attempt !== grokRest || done) return;
    const map = res && res.grokApiMap;
    if (!map || !map.request || !map.request.url) return fail('no_map');
    const req = map.request;
    if (!grokUsageRequest(req)) return fail('unverified_map');
    const init = { method: req.method || 'GET', credentials: 'include', redirect: 'manual', headers: req.method === 'POST' ? { 'content-type': 'application/json' } : {} };
    if (req.body != null && init.method !== 'GET' && init.method !== 'HEAD') init.body = req.body;
    return fetch(req.url, init).then((r) => {
      if (!r || r.type === 'opaqueredirect' || r.status === 0) return fail('redirect');
      if (!r.ok) return fail('http_' + r.status);
      return r.json().then((json) => {
        if (attempt !== grokRest || done) return;
        const read = readGrokApiMap(map, json);
        if (!read) return fail('shape_mismatch');
        grokRest.agent = grokAgentFromApi(read);
        grokRest.detail = 'api=ok';
        grokRest.state = 'done';
        tryOnce();
      }, () => fail('not_json'));
    }, () => fail('fetch_error'));
  }).catch(() => fail('error'));
}

function cursorJsonOk(r) {
  if (!r || r.type === 'opaqueredirect') return null;
  if (r.status === 0 || r.status === 301 || r.status === 302 || r.status === 303 || r.status === 307 || r.status === 308) return null;
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

function cursorDashboardPost(path) {
  return fetch('https://cursor.com/api/dashboard/' + path, {
    method: 'POST',
    credentials: 'include',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }).then(cursorJsonOk, () => null);
}

function cursorAgentsFromDashboard(parsed) {
  if (!parsed) return [];
  const out = [];
  if (parsed.cursor && parsed.cursor.limits) {
    out.push({
      id: 'cursor',
      name: 'Cursor',
      color: '#6E9BF5',
      limits: parsed.cursor.limits,
      plan: parsed.cursor.plan || undefined,
    });
  }
  if (parsed.grokBot && parsed.grokBot.limits) {
    out.push({
      id: 'grok-bot',
      name: 'Grok Bot',
      color: '#F49AC1',
      limits: parsed.grokBot.limits,
    });
  }
  return out;
}

// Heavy Cursor dashboard tabs often never paint in the background. Read the
// same JSON the spending page uses so quiet refresh does not depend on React.
let cursorApi = { state: 'idle', agents: [], grokMissing: false, grokUnknown: false };

function startCursorApi() {
  if (cursorApi.state !== 'idle') return;
  if (typeof fetch !== 'function') return;
  if (!cursorDashboardPath()) return;
  if (!inTopFrame()) return;
  cursorApi.state = 'pending';
  Promise.all([
    cursorDashboardPost('get-current-period-usage'),
    cursorDashboardPost('get-plan-info'),
    cursorDashboardPost('get-sand-usage-status'),
  ]).then(([usage, plan, sand]) => {
    const apply = (parsed) => {
      cursorApi.agents = cursorAgentsFromDashboard(parsed);
      cursorApi.grokMissing = !!(parsed && parsed.grokMissing);
      cursorApi.state = (cursorApi.agents.length || cursorApi.grokMissing) ? 'done' : 'failed';
      cursorApi.grokUnknown = cursorApi.state === 'done'
        && !cursorApi.grokMissing
        && !cursorApi.agents.some((a) => a.id === 'grok-bot');
      tryOnce();
    };
    const parsed = typeof parseCursorDashboard === 'function'
      ? parseCursorDashboard(usage, plan, sand, Date.now())
      : null;
    if (parsed && (parsed.cursor || parsed.grokBot || parsed.grokMissing)) {
      apply(parsed);
      return;
    }
    // GET fallback: no CSRF Origin check, still cookie-auth'd.
    return fetch('https://cursor.com/api/usage-summary', {
      credentials: 'include',
      redirect: 'manual',
    }).then(cursorJsonOk, () => null).then((summary) => {
      const again = typeof parseCursorDashboard === 'function'
        ? parseCursorDashboard(summary, plan, sand, Date.now())
        : null;
      apply(again);
    });
  }).catch(() => {
    cursorApi.state = 'failed';
    tryOnce();
  });
}

// API data wins for a window it actually supplied. Fill gaps from the current
// DOM, without saving a partial API payload and then a second observation.
function reconcileCursor(api, dom, defaultUnread) {
  if (!api && !dom) return null;
  const row = { ...dom, ...api, plan: api?.plan ?? dom?.plan };
  const limits = ['Cursor Models', 'Other Models'].map(label =>
    api?.limits?.find(l => l.label === label) || dom?.limits?.find(l => l.label === label)).filter(Boolean);
  if (limits.length || defaultUnread) row.limits = limits;
  if (defaultUnread && !limits.some(l => l.label === 'Cursor Models')) row.incomplete = true;
  return row;
}

// Give a single meter three existing 2-second ticks to pick up its siblings.
// An observed but unread applicable meter gets two extra ticks. Never retain
// an earlier DOM candidate: only the current read is committed after waiting.
let usageWatchTicks = 0;
const hydrationStarted = new Map();
function waitForQuotaSiblings(id, incomplete = false) {
  if (!hydrationStarted.has(id)) hydrationStarted.set(id, usageWatchTicks);
  return usageWatchTicks <= USAGE_WATCH_TICKS &&
    usageWatchTicks - hydrationStarted.get(id) < (incomplete ? 5 : 3);
}

function tryOnce() {
  if (done) return;
  startCursorApi();
  startGrokApi();
  const r = makeAgents();
  let extra = cursorApi.state === 'done' ? cursorApi.agents : [];
  const cursor = reconcileCursor(extra.find(a => a.id === 'cursor'),
    r.agents.find(a => a.id === 'cursor'), r.cursorDefaultUnread);
  extra = extra.filter(a => a.id !== 'cursor');
  // 接口读到的 Grok 数字优先于 DOM（更快、更稳）；DOM 的那份用来教接口
  if (grokRest.state === 'done' && grokRest.agent) extra = [grokRest.agent].concat(extra);
  let settling = false;
  let pending = false;
  const candidates = extra.concat(r.agents.filter(a => a.id !== 'cursor'));
  if (cursor) candidates.unshift(cursor);
  candidates.forEach((a) => {
    if (saved[a.id]) return; // 每个产品只存一次
    const multiWindow = ['claude-code', 'codex', 'gemini'].includes(a.id);
    const cursorSpending = a.id === 'cursor' && /\/dashboard\/spending\b/.test(L().pathname);
    if ((a.incomplete || ((multiWindow || cursorSpending || (a.id === 'cursor' && a.limits)) &&
        (a.limits?.length || 0) < 2)) && waitForQuotaSiblings(a.id, a.incomplete)) {
      settling = true;
      return;
    }
    if (a.id === 'grok-build' && a.source !== 'api' && !grokStable(a)) { pending = true; return; }
    saved[a.id] = true;
    if (a.id === 'grok-build' && a.source !== 'api' && grokLastParsed) {
      grokRest.learnPending = grokLastParsed;
      if (!grokLearn()) grokRest.holdUntil = Date.now() + 2500;
    }
    inflight++;
    const attempt = grokRest;
    save(a, () => { if (attempt === grokRest) { inflight--; maybeClose(); } });
  });
  if (!cursor && !saved.cursor && /\/dashboard\/spending\b/.test(L().pathname) &&
      cursorApi.state === 'pending' && waitForQuotaSiblings('cursor', r.cursorDefaultUnread)) settling = true;
  if (isGrokUsagePage() && grokRest.state === 'pending' && !saved['grok-build']) pending = true;
  const grokResolved = !!saved['grok-bot'] || cursorApi.grokMissing;
  if (grokResolved) pending = false;
  else if (r.waiting || cursorApi.grokUnknown) pending = true;
  else if (cursorApi.state === 'pending' && !saved.cursor) pending = true;
  if (settling || pending || !Object.keys(saved).length) return;
  done = true;
  finish();
  maybeClose();
}

function isDispatchSurface() {
  const h = L().hostname || '';
  const p = sitePath();
  const q = L().search || '';
  const hash = L().hash || '';
  if (h.includes('cursor.com') && /^\/agents(\/|$)/.test(p)) return true;
  if (h.includes('gemini.google.com') && /^\/app(\/|$)/.test(p)) return true;
  if (h.includes('claude.ai') && /^\/code(\/|$)/.test(p)) return true;
  if (h.includes('claude.ai') && /^\/new(\/|$)/.test(p) && !/settings\/usage/.test(hash) && !scrapeTab()) return true;
  if (h.includes('chatgpt.com') && /\/codex(\/|$)/.test(p) && !p.includes('/settings')) return true;
  if (h.includes('chatgpt.com') && !p.includes('/codex') && !p.includes('/auth') && !p.includes('/settings')) return true;
  if (h.includes('grok.com') && !/[?&]_s=usage/.test(q) && !scrapeTab()) return true;
  return false;
}

function inTopFrame() {
  try { return typeof window === 'undefined' || !window.top || window === window.top; }
  catch (e) { return true; }
}

// Injected at document_idle (see manifest). v1.6.1 used document_start so
// Cursor JSON could start earlier; inactive refresh tabs then froze before
// this watcher ran, and every agent failed together at the 25s tab-kill.
// 最多盯 36 秒：比 background 杀页的时限短，这样失败原因和文字样本能先报回去。
const USAGE_WATCH_TICKS = 18;
// After a timeout on a manually opened panel, allow one late render.
// Stop polling and examine only added nodes until a real quota heading appears.
function waitForLatePanel() {
  if (!allowLateRetry || !inTopFrame() || captureTrigger() !== 'page' || !usageRoute()) return;
  allowLateRetry = false;
  const late = new MutationObserver((records) => {
    if (!done || obs !== late || !usageRoute()) return;
    const marker = /Your usage|Current session|This week|All models|Weekly\s+SuperGrok|SuperGrok\s+Weekly|Total Usage/i;
    const matches = (node) => node && marker.test((node.textContent || '').slice(0, 4000));
    if (!records.some((r) => r.type === 'characterData' ? matches(r.target) : Array.from(r.addedNodes).some(matches))) return;
    late.disconnect();
    resetOverlayWatch();
    beginUsageWatch();
  });
  obs = late;
  late.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
}

function beginUsageWatch() {
  usageWatchTicks = 0;
  hydrationStarted.clear();
  ensureClaudeUsageView();
  grokRestListen();
  tryOnce();
  if (!done) {
    obs = new MutationObserver(tryOnce);
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    iv = setInterval(() => {
      usageWatchTicks++;
      // Claude's SPA can drop #settings/usage more than once while a refresh
      // tab loads. Keep putting it back on scrape tabs only, never on a chat
      // the user opened.
      if (captureTrigger() !== 'page' || scrapeTab()) ensureClaudeUsageView();
      tryOnce();
      if (!done && usageWatchTicks > USAGE_WATCH_TICKS) {
        done = true;
        finish();
        maybeClose();
        if (!Object.keys(saved).length) waitForLatePanel();
      }
    }, 2000);
  }
}

// URL 看不出是抓取页（SPA 可能已经改写了地址）→ 问 background 这个标签页是不是它开的
function askScrapeInfo() {
  if (!inTopFrame() || typeof URL !== 'function') return;
  try {
    chrome.runtime.sendMessage({ type: 'scrapeInfo' }, (info) => {
      void chrome.runtime.lastError;
      if (!info || !info.url) return;
      let u = null;
      try { u = new URL(info.url); } catch (e) { return; }
      scrapeOverride = u;
      if (/(?:\?|&)cawrefresh(?:=|&|$)/.test(u.search || '')) scrapeTabKnown = true;
      if (isDispatchSurface()) { scrapeOverride = null; return; }
      beginUsageWatch();
    });
  } catch (e) {}
}

// SPA transitions do not reinject this script. Track only the usage route,
// leaving the background-owned refresh tabs and the prompt composer alone.
function usageRoute() {
  if (location.hostname === 'claude.ai') return /^#settings\/usage(?:[/?&]|$)/i.test(location.hash || '');
  return isGrokUsagePage();
}

function resetOverlayWatch() {
  grokRest = newGrokState();
  grokLastParsed = null;
  grokHold = { sig: '', t: 0 };
  for (const key of Object.keys(saved)) delete saved[key];
  inflight = 0;
  closing = false;
  captureStartedAt = Date.now();
  done = false;
  usageWatchTicks = 0;
  hydrationStarted.clear();
}

function watchUsageNavigation() {
  let active = usageRoute();
  function sync() {
    if (scrapeOverride || scrapeTab() || captureTrigger() !== 'page') return;
    const next = usageRoute();
    if (next === active) return;
    active = next;
    finish();
    done = true;
    if (!active) { closing = true; return; }
    allowLateRetry = true;
    resetOverlayWatch();
    beginUsageWatch();
  }
  window.addEventListener('hashchange', sync);
  window.addEventListener('popstate', sync);
  // Includes pushState/replaceState which do not fire popstate.
  if (window.navigation && window.navigation.addEventListener) window.navigation.addEventListener('currententrychange', sync);
}

if (inTopFrame() && /^(claude\.ai|grok\.com)$/.test(location.hostname) &&
    captureTrigger() === 'page' && typeof window !== 'undefined' && window.addEventListener) {
  watchUsageNavigation();
}
function learnScrapeTab() {
  if (!inTopFrame() || scrapeTabKnown || typeof URL !== 'function') return;
  try {
    chrome.runtime.sendMessage({ type: 'scrapeInfo' }, (info) => {
      void chrome.runtime.lastError;
      if (!info || !info.url) return;
      let u = null;
      try { u = new URL(info.url); } catch (e) { return; }
      if (!/(?:\?|&)cawrefresh(?:=|&|$)/.test(u.search || '')) return;
      scrapeTabKnown = true;
      scrapeOverride = u;
      ensureClaudeUsageView();
      if (!done) tryOnce();
    });
  } catch (e) {}
}

if (!isDispatchSurface()) {
  beginUsageWatch();
  if ((location.hostname || '').includes('claude.ai')) learnScrapeTab();
} else askScrapeInfo();

function isFillableComposer(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT') return false;
  const role = ((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
  if (role === 'searchbox') return false;
  const label = (
    ((el.getAttribute && (el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('name'))) || '')
    + ' ' + (el.id || '') + ' ' + (el.className || '')
  ).toLowerCase();
  if (/search|filter|查询|搜索|筛选/.test(label)) return false;
  try {
    if (el.closest && el.closest('nav, header, [role="search"], [role="navigation"]')) return false;
  } catch (e) {}
  const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 240, height: 48 };
  if (!r || r.width < 120 || r.height < 20) return false;
  return true;
}

function pastePlain(el, prompt) {
  try {
    if (!el || typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') return false;
    const dt = new DataTransfer();
    dt.setData('text/plain', prompt);
    // The data goes in when the event is made. A property added afterwards
    // lives only in this script's world: the page's own listener would get an
    // event with nothing in it.
    let ev = null;
    try { ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }); } catch (e) { ev = null; }
    if (!ev || !ev.clipboardData) {
      ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      try { Object.defineProperty(ev, 'clipboardData', { value: dt }); } catch (e) {}
    }
    el.focus();
    return !!el.dispatchEvent(ev);
  } catch (e) {
    return false;
  }
}

function composerVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 1, height: 1 };
  return r.width > 0 && r.height > 0;
}

// Every visible editor on the page that could take a prompt.
function composerCandidates() {
  const sels = 'textarea, [contenteditable="true"], [role="textbox"]';
  const nodes = [];
  const walk = (root) => {
    if (!root) return;
    if (root.querySelectorAll) {
      const found = root.querySelectorAll(sels);
      for (let i = 0; i < found.length; i++) if (nodes.indexOf(found[i]) < 0) nodes.push(found[i]);
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) walk(all[i].shadowRoot);
      }
    }
    if (root.shadowRoot) walk(root.shadowRoot);
  };
  walk(document);
  if (document.body) walk(document.body);
  return nodes.filter((el) => isFillableComposer(el) && composerVisible(el));
}

// The page's prompt box: the largest visible editor that is not a search field.
// Dispatch's rule. Review-and-return does not trust size; see rtComposer().
function findComposer() {
  const nodes = composerCandidates();
  let best = null;
  let bestArea = 0;
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 240, height: 48 };
    const area = (r.width || 0) * (r.height || 0);
    if (area >= bestArea) { best = el; bestArea = area; }
  }
  return best;
}

// `guard` protects a draft that is not ours: { on: true, draft: false }. On the
// first write into a box, text that is already there — or that the site puts
// back when the box is focused — stays, and guard.draft says so. A delayed
// in-place retry must re-arm this check because the user may have edited the text.
function fillComposer(prompt, guard) {
  // Always return the filled element or null (never false) — callers submit
  // what comes back, so a mixed boolean/element return is a foot-gun.
  if (!prompt || !inTopFrame() || !isDispatchSurface()) return null;
  const trySet = (el) => {
    if (!el || !composerVisible(el) || !isFillableComposer(el)) return false;
    try {
      el.focus();
      if (guard && guard.on) {
        if (String(composerText(el) || '').replace(/\s+/g, '')) { guard.draft = true; return false; }
        guard.on = false;
      }
      // A second write means the first did not hold: the editor took the typed
      // text and then put its own state back. Such editors do take a paste.
      const again = !!guard && guard.tries > 0;
      if (guard) guard.tries = (guard.tries || 0) + 1;
      if (el.isContentEditable) {
        // The coding surfaces (Codex, Claude Code, Cursor) and the 2026 ChatGPT
        // composer run rich-text editors (ProseMirror / Lexical / Quill). A raw
        // textContent write bypasses their input pipeline, so the model stays
        // empty, the Send button stays disabled, and nothing is submitted.
        // insertText goes through the editor; a paste is the fallback when a
        // newline would otherwise be treated as Enter, or insertText no-ops.
        let ok = false;
        const selectAll = () => {
          const sel = window.getSelection && window.getSelection();
          if (sel && document.createRange) {
            const range = document.createRange();
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        };
        if (again) {
          try { selectAll(); } catch (e) {}
          pastePlain(el, prompt);
          if (composerHasPrompt(el, prompt)) return true;
        }
        try {
          selectAll();
          ok = !!(document.execCommand && document.execCommand('insertText', false, prompt));
        } catch (e) { ok = false; }
        if (!ok || !composerHasPrompt(el, prompt)) pastePlain(el, prompt);
        if (!composerHasPrompt(el, prompt)) {
          el.textContent = prompt;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
        }
        return composerHasPrompt(el, prompt);
      }
      if ('value' in el) {
        const proto = Object.getOwnPropertyDescriptor(el.__proto__ || {}, 'value')
          || Object.getOwnPropertyDescriptor(HTMLTextAreaElement && HTMLTextAreaElement.prototype || {}, 'value')
          || Object.getOwnPropertyDescriptor(HTMLInputElement && HTMLInputElement.prototype || {}, 'value');
        if (proto && proto.set) proto.set.call(el, prompt);
        else el.value = prompt;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    } catch (e) {}
    return false;
  };
  const best = findComposer();
  // Return the element we filled (not just a boolean) so the caller can submit it.
  return best && trySet(best) ? best : null;
}

// Best-effort "press send" after a prefill. Composers differ a lot between
// sites, so only click a recognised control once.
// A button counts only if it's actually clickable right now — a disabled or
// aria-disabled button is the site telling us "input not registered yet", which
// is exactly the case we must wait through rather than fall back to Enter.
function clickableButton(b) {
  if (!b || b.disabled) return false;
  if (b.getAttribute && b.getAttribute('aria-disabled') === 'true') return false;
  const r = b.getBoundingClientRect ? b.getBoundingClientRect() : { width: 1, height: 1 };
  return r.width > 0 && r.height > 0;
}

// Buttons whose aria-label / testid / title mentions "send" or "submit" — Grok
// labels its send key "Submit" / "提交", not "Send". The substring match is
// deliberately loose in CSS; isSendLabel below tightens it so we don't click
// "Resend", "Send feedback", "Submit report", "Send to phone", "Sender", etc.
const SEND_LABELLED = 'button[data-testid*="send" i],button[data-testid*="submit" i],'
  + 'button[aria-label*="send" i],button[aria-label*="submit" i],'
  + 'button[aria-label*="发送"],button[aria-label*="提交"],'
  + 'button[title*="send" i],button[title*="submit" i],'
  + 'button[title*="发送"],button[title*="提交"],'
  + '[role="button"][aria-label*="send" i],[role="button"][aria-label*="submit" i],'
  + '[role="button"][aria-label*="发送"],[role="button"][aria-label*="提交"]';

// ChatGPT's 2026 composer send control is data-testid="send-button" and often
// has no aria-label. Gemini's is button.send-button (aria-label varies by
// locale: "Send message" / "发送消息"). Label matching alone misses both.
const SEND_HOOK = 'button[data-testid="send-button"],button[data-testid*="composer-send" i],button.send-button';

function isNamedSendControl(b) {
  if (!clickableButton(b)) return false;
  const testid = (b.getAttribute && b.getAttribute('data-testid')) || '';
  if (/stop|feedback|resend|dictat|voice/i.test(testid)) return false;
  if (/send-button|composer-send/i.test(testid)) return true;
  const cls = typeof b.className === 'string' ? b.className : '';
  if (/(^|\s)send-button(\s|$)/.test(cls)) return true;
  return false;
}

function isSendIcon(el) {
  const tag = (el && el.tagName || '').toUpperCase();
  if (tag !== 'MAT-ICON' && tag !== 'SVG') return false;
  const name = ((el.getAttribute && (el.getAttribute('data-mat-icon-name') || el.getAttribute('fonticon') || el.getAttribute('data-icon'))) || '').toLowerCase();
  return name === 'send' || name === 'send_message';
}

function buttonAround(el) {
  let n = el;
  for (let i = 0; i < 6 && n; i++) {
    const tag = (n.tagName || '').toUpperCase();
    const role = ((n.getAttribute && n.getAttribute('role')) || '').toLowerCase();
    if (tag === 'BUTTON' || role === 'button') return n;
    n = n.parentElement;
  }
  return null;
}

// A CSS "*=send*" match also catches Resend / Send feedback / Send to phone /
// Sender — clicking any of those would fire the wrong action (and on a quota
// product, maybe burn a request). Keep only labels that are actually the
// composer's send control.
function isSendLabel(raw) {
  const t = (raw || '').trim().toLowerCase();
  if (!t) return false;
  if (/resend|resubmit|feedback|report|invite|share|phone|email|sms|slack|whatsapp|schedul|later/.test(t)) return false;
  // Accept the real send control: "send", "send message", "submit", "提交",
  // "发送", "发送消息" — but not "sender", "send to …", "submit feedback"
  // (already excluded above). Grok's key is "Submit" / "提交".
  return (/(^|[^a-z])(send|submit)([^a-z]|$)/.test(t) || /发送|提交/.test(t)) && !/send\s+to\b/.test(t);
}

function sendLabelOf(b) {
  if (!b) return '';
  const g = (n) => (b.getAttribute && b.getAttribute(n)) || '';
  return `${g('data-testid')} ${g('aria-label')} ${g('title')} ${b.textContent || ''}`;
}

function findSendButton(el) {
  const scopes = [];
  const form = el.closest ? el.closest('form') : null;
  if (form) scopes.push(form);
  let p = el.parentElement;
  for (let i = 0; i < 8 && p; i++) { scopes.push(p); p = p.parentElement; }
  // Tier 1: a clickable, genuinely send-labelled button in the composer's own
  // form / nearby ancestors. This is the safest match.
  for (let i = 0; i < scopes.length; i++) {
    const found = scopes[i].querySelectorAll ? scopes[i].querySelectorAll(SEND_LABELLED) : [];
    for (let j = 0; j < found.length; j++) {
      if (clickableButton(found[j]) && isSendLabel(sendLabelOf(found[j]))) return found[j];
    }
  }
  // Tier 1b: a real send control that isn't labelled (ChatGPT send-button,
  // Gemini .send-button). Still scoped to the composer so a page-level
  // "send" decoy can't win.
  for (let i = 0; i < scopes.length; i++) {
    const found = scopes[i].querySelectorAll ? scopes[i].querySelectorAll(SEND_HOOK) : [];
    for (let j = 0; j < found.length; j++) {
      if (isNamedSendControl(found[j])) return found[j];
    }
  }
  // Tier 2: still nothing labelled nearby, so trust the composer form's own
  // submit button (scoped, so it's the composer's — not a random page form).
  for (let i = 0; i < scopes.length; i++) {
    const subs = scopes[i].querySelectorAll ? scopes[i].querySelectorAll('button[type="submit"]') : [];
    for (let j = 0; j < subs.length; j++) {
      if (clickableButton(subs[j]) && !/feedback|report|resend/i.test(sendLabelOf(subs[j]))) return subs[j];
    }
  }
  // Tier 3: Gemini and Grok keep the send button outside the composer's
  // ancestors (sometimes inside a shadow root). Search the whole document and
  // shadow DOM, but only for genuinely send-labelled buttons.
  const hits = [];
  const iconHosts = new Set();
  const collect = (root) => {
    if (!root || !root.querySelectorAll) return;
    const found = root.querySelectorAll(SEND_LABELLED);
    for (let i = 0; i < found.length; i++) hits.push(found[i]);
    const hooks = root.querySelectorAll(SEND_HOOK);
    for (let i = 0; i < hooks.length; i++) hits.push(hooks[i]);
    const icons = root.querySelectorAll('mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="send"], svg[data-icon="send"]');
    for (let i = 0; i < icons.length; i++) {
      if (!isSendIcon(icons[i])) continue;
      const host = buttonAround(icons[i]);
      if (host) { hits.push(host); iconHosts.add(host); }
    }
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) { if (all[i].shadowRoot) collect(all[i].shadowRoot); }
  };
  collect(document);
  for (let i = 0; i < hits.length; i++) {
    if (isNamedSendControl(hits[i])) return hits[i];
    if (clickableButton(hits[i]) && isSendLabel(sendLabelOf(hits[i]))) return hits[i];
    // Icon-only send hosts have no label. Accept the host of a send icon when
    // the label is empty; a present decoy label still has to pass isSendLabel.
    if (iconHosts.has(hits[i]) && clickableButton(hits[i])) {
      const label = sendLabelOf(hits[i]).trim();
      const testid = (hits[i].getAttribute && hits[i].getAttribute('data-testid')) || '';
      if (/stop|feedback|resend|dictat|voice/i.test(testid)) continue;
      if (!label || isSendLabel(label)) return hits[i];
    }
  }
  return null;
}

// Read what's currently in the composer, so we can (a) refuse to submit a
// composer that no longer holds our prompt and (b) tell whether a send landed.
function composerText(el) {
  if (!el) return '';
  if (el.isContentEditable) return el.textContent || '';
  if ('value' in el) return el.value || '';
  return el.textContent || '';
}
function composerHasPrompt(el, prompt) {
  const want = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!want) return false;
  const have = String(composerText(el) || '').replace(/\s+/g, ' ').trim();
  if (!have) return false;
  if (have === want) return true;
  // Rich editors put each line in its own <p>, and textContent joins those
  // paragraphs with no separator at all. Compare with whitespace removed.
  const wantTight = want.replace(/\s+/g, '');
  if (wantTight && have.replace(/\s+/g, '') === wantTight) return true;
  return false;
}

// Report how a dispatch / Cross-check fill ended (featureLogs). Outcome only:
// never the prompt text.
let fillStartedAt = 0;
function reportFill(outcome, extra) {
  try {
    chrome.runtime.sendMessage(Object.assign({
      type: 'featureLog',
      event: 'fill_result',
      outcome,
      durationMs: fillStartedAt ? Date.now() - fillStartedAt : undefined,
    }, extra || {}), () => void chrome.runtime.lastError);
  } catch (e) {}
}
// Never retry a click with Enter. The first click may already have used quota.
function scheduleSubmit(el, prompt) {
  let attempts = 0;
  const tick = () => {
    if (el.isConnected === false || !composerHasPrompt(el, prompt)) {
      reportFill('prompt_lost', { send: true });
      return;
    }
    const btn = findSendButton(el);
    if (!btn && ++attempts < 45) { setTimeout(tick, 400); return; }
    if (!btn) { reportFill('no_send_button', { send: true }); return; }
    try { btn.click(); } catch (e) { reportFill('send_no_effect', { send: true }); return; }
    setTimeout(() => {
      const changed = el.isConnected === false || !composerHasPrompt(el, prompt) || !clickableButton(btn);
      reportFill(changed ? 'sent_click' : 'send_no_effect', { send: true });
    }, 1600);
  };
  setTimeout(tick, 400);
}

// Grok's coding surface is "Build" mode, chosen from the composer's mode
// dropdown (Auto / Fast / Expert / Build / Heavy). Until Build is active the
// composer only says "Switch to Build Mode to create apps", so a coding
// dispatch must flip that selector before filling. Best-effort and idempotent:
// returns true once Build is active (or we just picked it), false while we're
// still opening the menu / waiting for it to render, so the caller keeps
// retrying. Selectors are matched by the visible mode labels, so a Grok layout
// change may need a tweak here.
// Mode words the trigger button / menu items start with, English + Chinese.
const GROK_MODE_WORDS = ['auto', 'fast', 'expert', 'build', 'heavy', '自动', '快速', '专家', '构建', '重型'];
function grokLeadMode(t) {
  for (let i = 0; i < GROK_MODE_WORDS.length; i++) { if (t.indexOf(GROK_MODE_WORDS[i]) === 0) return GROK_MODE_WORDS[i]; }
  return null;
}
function isGrokBuildWord(m) { return m === 'build' || m === '构建'; }
function seenVisible(el) {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
// Returns true ONLY once the trigger actually reads "Build" — never right after
// clicking the menu entry. Switching modes rehangs the composer, so if we
// reported success on the click, the caller would fill the outgoing Chat box
// that's about to be torn down. Menu items are "Build\nCreate apps…", so match
// by prefix, not exact text (the old `=== 'build'` never matched).
function selectGrokBuildMode() {
  if (!location.hostname.includes('grok.com')) return true;
  const label = (el) => ((el && el.textContent) || '').trim().toLowerCase();
  // 1. Trigger already on Build? Done. Otherwise remember it to open the menu.
  const btns = document.querySelectorAll('button');
  let trigger = null;
  for (let i = 0; i < btns.length; i++) {
    const b = btns[i];
    if (!seenVisible(b)) continue;
    const t = label(b);
    if (t.length > 24) continue;
    const m = grokLeadMode(t);
    if (m) { if (isGrokBuildWord(m)) return true; if (!trigger) trigger = b; }
  }
  // 2. Menu open with a Build entry? Click it, but report NOT-done — a later
  //    pass confirms via the trigger that Build actually took before we fill.
  const menuItems = document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"]');
  for (let i = 0; i < menuItems.length; i++) {
    const it = menuItems[i];
    if (!seenVisible(it)) continue;
    const t = label(it);
    if (t.indexOf('build') === 0 || t.indexOf('构建') === 0) { try { it.click(); } catch (e) {} return false; }
  }
  // 3. Otherwise open the mode menu so the next pass can pick Build.
  if (trigger) { try { trigger.click(); } catch (e) {} }
  return false;
}

function claimDispatchFill() {
  if (!chrome.runtime || !chrome.runtime.sendMessage) return;
  try { chrome.runtime.sendMessage({ type: 'dispatchClaimFill' }); } catch (e) {}
}

// A single dispatch reaches us through two racing paths — the on-load claim
// and the background's dispatchFill ping (which itself retries) — and each can
// re-enter while the fill retry loop is still spinning. Without a guard every
// path schedules its own submit, so the site sees the prompt sent twice or
// three times. This latch makes fill+submit happen exactly once per page; a
// fresh dispatch always opens a new tab, so a new content script starts unlatched.
// One driver per page. The on-load claim and the background's dispatchFill ping
// (which retries) both call onDispatchFill; fillStarted makes sure only the
// first one runs a retry loop, so we never end up with two loops racing to fill
// or, worse, two loops both poking Grok's mode dropdown open/closed.
let fillStarted = false;

function attachMarkdownFile(name, text) {
  if (!name || text == null) return false;
  if (typeof File === 'undefined' || typeof DataTransfer === 'undefined') return false;
  const inputs = [];
  const collect = (root) => {
    if (!root || !root.querySelectorAll) return;
    const found = root.querySelectorAll('input[type="file"]');
    for (let i = 0; i < found.length; i++) inputs.push(found[i]);
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) { if (all[i].shadowRoot) collect(all[i].shadowRoot); }
  };
  collect(document);
  if (!inputs.length) return false;
  try {
    const file = new File([text], name, { type: 'text/markdown' });
    const dt = new DataTransfer();
    dt.items.add(file);
    let ok = false;
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      try {
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        ok = true;
      } catch (e) {}
    }
    return ok;
  } catch (e) {
    return false;
  }
}

function notifyTaskStatus(taskId, outcome) {
  if (!taskId || !chrome.runtime || !chrome.runtime.sendMessage) return;
  try {
    chrome.runtime.sendMessage({ type: 'tpTaskStatus', taskId, outcome }, () => void chrome.runtime.lastError);
  } catch (e) {}
}

function onDispatchFill(msg) {
  if (fillStarted) return;
  if (!inTopFrame() || !isDispatchSurface()) return;
  if (!msg || msg.type !== 'dispatchFill' || !msg.prompt) return;
  fillStarted = true;
  fillStartedAt = Date.now();
  const taskId = msg.taskId || null;
  const allowAutoSend = msg.prefillOnly !== true && !!msg.send;
  const needBuild = msg.mode === 'build';
  const attachName = msg.attachName || null;
  const attachText = msg.attachText || null;
  let attached = false;
  let el = null;
  let committedAt = 0; // the tick we first confirmed the prompt was in the box
  let n = 0;
  const guard = { on: true, draft: false, tries: 0 };
  let wroteAt = 0; // the tick of the last write
  const iv = setInterval(() => {
    n++;
    if (needBuild && !selectGrokBuildMode()) { if (n > 90) done(); return; }
    let hold = false;
    if (!committedAt && !composerHasPrompt(el, msg.prompt) && el && el.isConnected !== false && wroteAt > 0) {
      const tight = (v) => String(v || '').replace(/\s+/g, '');
      const have = tight(composerText(el));
      if (have && tight(msg.prompt).startsWith(have)) hold = true;
      else if (have) {
        clearInterval(iv);
        claimDispatchFill();
        reportFill('prompt_lost', { send: allowAutoSend });
        notifyTaskStatus(taskId, 'prompt_lost');
        return;
      }
    }
    if (!hold && !committedAt && !composerHasPrompt(el, msg.prompt)) {
      const filled = fillComposer(msg.prompt, guard);
      if (guard.draft) {
        clearInterval(iv);
        claimDispatchFill();
        reportFill('draft_kept', { send: allowAutoSend });
        notifyTaskStatus(taskId, 'draft_kept');
        return;
      }
      if (filled) { el = filled; wroteAt = n; }
    }
    if (el && attachName && attachText && !attached) {
      attached = !!attachMarkdownFile(attachName, attachText);
    }
    if (el && composerHasPrompt(el, msg.prompt) && !committedAt && n > wroteAt) {
      committedAt = n;
      claimDispatchFill();
      notifyTaskStatus(taskId, 'prefilled');
      if (allowAutoSend && !attachName && !attachText) {
        clearInterval(iv);
        scheduleSubmit(el, msg.prompt);
        return;
      }
    }
    if (committedAt && n > committedAt + 5) return done(); // fill settled
    if (n > 90) return done();                             // gave up (~36s)
  }, 400);
  function done() {
    clearInterval(iv);
    if (!committedAt) {
      claimDispatchFill();
      reportFill('fill_failed', { send: allowAutoSend });
      notifyTaskStatus(taskId, 'fill_failed');
    } else {
      const ok = el && el.isConnected !== false && String(composerText(el) || '').trim();
      reportFill(ok ? 'filled' : 'prompt_lost', { send: false });
      notifyTaskStatus(taskId, ok ? 'prefilled' : 'prompt_lost');
    }
  }
}

function handleInPlaceFill(text) {
  return new Promise((resolve) => {
    if (!text || !inTopFrame()) return resolve({ ok: false, reason: 'not_top_frame' });
    const guard = { on: true, draft: false, tries: 0 };
    const el = fillComposer(text, guard);
    if (guard.draft) return resolve({ ok: false, reason: 'draft_kept' });
    if (!el) return resolve({ ok: false, reason: 'composer_missing' });
    setTimeout(() => {
      if (el.isConnected !== false && composerHasPrompt(el, text)) {
        resolve({ ok: true, reason: null });
      } else {
        // A draft may appear during the 120ms confirmation window, even on a new node.
        guard.on = true;
        const retryEl = fillComposer(text, guard);
        if (guard.draft) return resolve({ ok: false, reason: 'draft_kept' });
        setTimeout(() => {
          if (retryEl && retryEl.isConnected !== false && composerHasPrompt(retryEl, text)) {
            resolve({ ok: true, reason: null });
          } else {
            resolve({ ok: false, reason: 'fill_failed' });
          }
        }, 120);
      }
    }, 120);
  });
}

if (inTopFrame()) {
  if (chrome.runtime && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'captureConversation') {
        const run = (typeof extractConversation === 'function')
          ? extractConversation()
          : Promise.resolve({ ok: false, reason: 'unsupported' });
        Promise.resolve(run)
          .then((res) => { try { sendResponse(res); } catch (e) {} })
          .catch(() => { try { sendResponse({ ok: false, reason: 'error' }); } catch (e) {} });
        return true;
      }
      if (msg && msg.type === 'tpInPlaceFill' && typeof msg.text === 'string') {
        handleInPlaceFill(msg.text).then((res) => { try { sendResponse(res); } catch (e) {} });
        return true;
      }
      onDispatchFill(msg);
    });
  }
  if (isDispatchSurface() && chrome.runtime && chrome.runtime.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: 'dispatchClaimFill' }, (job) => {
        if (chrome.runtime.lastError || !job || !job.prompt) return;
        onDispatchFill({
          type: 'dispatchFill',
          prompt: job.prompt,
          send: job.send,
          prefillOnly: job.prefillOnly,
          taskId: job.taskId,
          mode: job.mode,
          attachName: job.attachName,
          attachText: job.attachText,
        });
      });
    } catch (e) {}
  }
}

