// Cross-check / Dispatch / Theme regressions (no browser).
// Loads the real popup scripts against a minimal fake DOM and drives
// privacy confirmation, missing answer / streaming, reread, long manual,
// close / Escape / scrim, Grok -> Gemini end-to-end review, and theme.js.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const els = {};
const docHandlers = {};
const sentMessages = [];
let nextRuntimeError = null;
let fakeActiveTab = { id: 42, windowId: 7, url: 'https://grok.com/c/demo-thread' };
const pendingCaptures = [];
const downloaded = [];

function mk(id) {
  const h = {};
  const attrs = {};
  const classes = new Set();
  return {
    id, handlers: h, attrs,
    addEventListener(t, f) { (h[t] ||= []).push(f); },
    textContent: '', innerHTML: '', disabled: false, open: false,
    checked: false, hidden: false, value: '', title: '', style: {}, dataset: {}, children: [],
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, on) { if (on === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    querySelector: () => null, querySelectorAll: () => [],
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    appendChild: noop, removeChild: noop, append: noop, replaceChildren: noop, insertBefore: noop, remove: noop,
    click() {
      if (this.download) downloaded.push({ name: this.download, href: this.href });
      (h.click || []).forEach((f) => f({ target: this, currentTarget: this, preventDefault: noop }));
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }),
    focus: noop,
  };
}

const document = {
  getElementById: (id) => (els[id] ||= mk(id)),
  querySelector: () => null, querySelectorAll: () => [],
  createElement: (tag) => mk(tag), createTextNode: () => mk('t'),
  addEventListener(t, f) { (docHandlers[t] ||= []).push(f); },
  documentElement: mk('html'), body: mk('body'),
};

const chrome = {
  runtime: {
    get lastError() { return nextRuntimeError; },
    sendMessage(msg, cb) {
      sentMessages.push(msg);
      if (msg && msg.type === 'captureConversation') {
        pendingCaptures.push({ msg, cb });
        return;
      }
      if (msg && msg.type === 'reviewOpen') {
        if (cb) {
          if (nextRuntimeError) cb(undefined);
          else cb([Object.assign({}, msg.job, { tabId: 99 })]);
        }
        return;
      }
      if (cb) cb(null);
    },
    onMessage: { addListener: noop },
  },
  tabs: {
    query(_q, cb) { cb(fakeActiveTab ? [fakeActiveTab] : []); },
  },
  windows: {
    getCurrent(cb) { cb({ id: 7 }); },
    getLastFocused(_o, cb) { cb({ id: 7, tabs: fakeActiveTab ? [Object.assign({ active: true }, fakeActiveTab)] : [] }); },
  },
  storage: {
    local: { get: (_k, cb) => { if (cb) cb({}); }, set: noop, remove: noop },
    onChanged: { addListener: noop },
  },
};

const FakeURL = class extends URL {};
FakeURL.createObjectURL = () => 'blob:conversation';
FakeURL.revokeObjectURL = noop;

const ctx = vm.createContext({
  document,
  window: { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), screen: { availLeft: 0, availTop: 0, availWidth: 1440, availHeight: 900 } },
  navigator: { language: 'en-US', clipboard: { writeText: async () => {} } },
  chrome, console, Date, Math, JSON, Promise, Blob,
  setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
  URL: FakeURL, Intl, requestAnimationFrame: noop,
  matchMedia: () => ({ matches: false, addEventListener: noop }),
  localStorage: { getItem: () => null, setItem: noop },
});
for (const f of ['i18n.js', 'update.js', 'parse.js', 'agents.js', 'conversation-adapters.js', 'review.js', 'activities.js', 'capture-logs.js', 'feature-logs.js', 'popup.js']) {
  vm.runInContext(readFileSync(`${root}/${f}`, 'utf8'), ctx, { filename: f });
}

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
}

// 1) Privacy box enables Send immediately
vm.runInContext(`
  crosscheckSession = { ok: true, conversation: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'Hello' }], sourceAgent: 'chatgpt', sourceKind: 'chat' };
  crosscheckStatusKind = 'ready';
  crosscheckPickMode = 'manual';
  crosscheckReviewer = 'gemini';
  crosscheckConfirm = false;
  renderCrosscheck();`, ctx);
const go = els['crosscheck-go'], box = els['crosscheck-confirm'];
const before = go.disabled;
box.checked = true; (box.handlers.change || []).forEach((f) => f());
const after = go.disabled;
assert(before === true && after === false, `Send disabled before=${before} after=${after} (want true then false)`);
console.log('ok  Cross-check Send enables as soon as the privacy box is ticked');

// 2) Missing latest reply blocks confirm & Send, and runCrosscheck surfaces specific status
for (const turns of [
  [{ role: 'user', text: 'first' }],
  [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: 'second' }, { role: 'assistant', text: '  ' }],
]) {
  ctx.turns = turns;
  vm.runInContext('crosscheckSession.conversation = turns; crosscheckStatusKind = "incomplete"; crosscheckConfirm = true; renderCrosscheck()', ctx);
  assert(go.disabled && box.disabled, 'A missing latest reply must block review');
  vm.runInContext('runCrosscheck()', ctx);
  assert(els['crosscheck-note'].textContent === vm.runInContext('t("reviewIncomplete")', ctx),
    `runCrosscheck note should report incomplete, got ${els['crosscheck-note'].textContent}`);
}
console.log('ok  Cross-check requires a reply to the latest question');

// 3) Streaming state blocks confirm & Send
vm.runInContext('crosscheckSession = null; crosscheckStatusKind = "streaming"; crosscheckConfirm = false; renderCrosscheck();', ctx);
assert(go.disabled && box.disabled, 'Streaming conversation must disable confirm and Send');
assert(els['crosscheck-status'].textContent === vm.runInContext('t("reviewStreaming")', ctx), 'Streaming status text mismatch');
console.log('ok  Cross-check blocks review while streaming');

// 4) Reread clears consent, collapses preview, and drops stale async captures
vm.runInContext(`
  crosscheckSession = { ok: true, conversation: [{ role: 'user', text: 'old' }, { role: 'assistant', text: 'old ans' }], sourceAgent: 'grok-build', sourceKind: 'chat' };
  crosscheckStatusKind = 'ready';
  crosscheckConfirm = true;
  document.getElementById('review-preview').open = true;
  renderCrosscheck();`, ctx);
pendingCaptures.length = 0;
els['crosscheck-reread'].click();
assert(vm.runInContext('crosscheckConfirm', ctx) === false, 'Reread must clear privacy consent');
assert(els['review-preview'].open === false, 'Reread must collapse preview');
assert(go.disabled === true, 'Reread must disable Send while capturing');
assert(pendingCaptures.length === 1, 'Reread must request captureConversation');
const firstCap = pendingCaptures[0];
// Trigger a second reread before the first finishes: first response must be ignored.
els['crosscheck-reread'].click();
assert(pendingCaptures.length === 2, 'Second reread should queue newer capture');
const secondCap = pendingCaptures[1];
secondCap.cb({ ok: true, sourceAgent: 'grok-build', sourceKind: 'chat', conversation: [{ role: 'user', text: 'fresh q' }, { role: 'assistant', text: 'fresh a' }] });
firstCap.cb({ ok: true, sourceAgent: 'chatgpt', sourceKind: 'chat', conversation: [{ role: 'user', text: 'stale' }, { role: 'assistant', text: 'stale' }] });
assert(vm.runInContext('crosscheckSession.conversation[0].text', ctx) === 'fresh q', 'Stale capture response must not overwrite newer reread');
console.log('ok  Cross-check reread clears consent, collapses preview, and ignores stale captures');

// 5) Long session forces manual send, disables auto-send toggle, shows fileManual, downloads conversation.md
downloaded.length = 0;
sentMessages.length = 0;
vm.runInContext(`
  const big = 'x'.repeat(CROSSCHECK_COMPOSER_MAX + 500);
  crosscheckSession = { ok: true, sourceAgent: 'grok-build', sourceKind: 'chat', conversation: [{ role: 'user', text: 'review this' }, { role: 'assistant', text: big }] };
  crosscheckStatusKind = 'ready';
  crosscheckPickMode = 'manual';
  crosscheckReviewer = 'gemini';
  crosscheckAutoSend = true;
  crosscheckConfirm = true;
  renderCrosscheck();`, ctx);
assert(els['crosscheck-send'].disabled === true && els['crosscheck-send'].checked === false, 'Long session must disable and uncheck auto-send');
assert(els['crosscheck-send-label'].textContent === vm.runInContext('t("fileManual")', ctx), 'Long session must label toggle as fileManual');
assert(els['crosscheck-note'].textContent === vm.runInContext('t("crosscheckLong")', ctx), 'Long session must show crosscheckLong note');
els['crosscheck-go'].click();
const longOpen = sentMessages.find((m) => m && m.type === 'reviewOpen');
assert(longOpen && longOpen.job && longOpen.job.send === false, 'Long session reviewOpen job must force send:false');
assert(downloaded.length === 1 && downloaded[0].name === 'conversation.md', 'Long session must download conversation.md');
console.log('ok  Cross-check long session enforces manual send and downloads conversation.md');

// 6) reviewOpen runtime.lastError formats named error cleanly (no raw {name} placeholder)
nextRuntimeError = { message: 'worker asleep' };
vm.runInContext(`
  crosscheckSession = { ok: true, sourceAgent: 'grok-build', sourceKind: 'chat', conversation: [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'a' }] };
  crosscheckStatusKind = 'ready';
  crosscheckConfirm = true;
  renderCrosscheck();`, ctx);
els['crosscheck-go'].click();
nextRuntimeError = null;
assert(!els['crosscheck-note'].textContent.includes('{name}'), `Error note leaked raw placeholder: ${els['crosscheck-note'].textContent}`);
assert(els['crosscheck-note'].textContent.includes('Grok'), `Error note should name Grok, got: ${els['crosscheck-note'].textContent}`);
console.log('ok  Cross-check reviewOpen error formats source name without raw {name}');

// 7) Close buttons, scrim (#tool-shade), mutual exclusion, and Escape key
els['crosscheck-float'].hidden = true;
els['dispatch-float'].hidden = true;
els['tool-shade'].hidden = true;
vm.runInContext('setCrosscheckOpen(true)', ctx);
assert(els['crosscheck-float'].hidden === false && els['dispatch-float'].hidden === true && els['tool-shade'].hidden === false, 'Opening Cross-check shows float + scrim');
els['crosscheck-close'].click();
assert(els['crosscheck-float'].hidden === true && els['tool-shade'].hidden === true, 'crosscheck-close hides float and scrim');

vm.runInContext('setDispatchOpen(true)', ctx);
assert(els['dispatch-float'].hidden === false && els['crosscheck-float'].hidden === true && els['tool-shade'].hidden === false, 'Opening Dispatch shows float + scrim');
vm.runInContext('setCrosscheckOpen(true)', ctx);
assert(els['dispatch-float'].hidden === true && els['crosscheck-float'].hidden === false, 'Opening Cross-check closes Dispatch');
els['tool-shade'].click();
assert(els['crosscheck-float'].hidden === true && els['dispatch-float'].hidden === true && els['tool-shade'].hidden === true, 'Clicking tool-shade closes floats');

vm.runInContext('setDispatchOpen(true)', ctx);
els['dispatch-close'].click();
assert(els['dispatch-float'].hidden === true && els['tool-shade'].hidden === true, 'dispatch-close hides float and scrim');

vm.runInContext('setCrosscheckOpen(true)', ctx);
els['logs-view'].hidden = true;
els['fail-shot-overlay'].hidden = true;
els['share-overlay'].hidden = true;
els['dispatch-board'].hidden = true;
(docHandlers.keydown || []).forEach((f) => f({ key: 'Escape' }));
assert(els['crosscheck-float'].hidden === true && els['tool-shade'].hidden === true, 'Escape closes Cross-check float');

vm.runInContext('setDispatchOpen(true)', ctx);
(docHandlers.keydown || []).forEach((f) => f({ key: 'Escape' }));
assert(els['dispatch-float'].hidden === true && els['tool-shade'].hidden === true, 'Escape closes Dispatch float');
console.log('ok  Close buttons, tool-shade scrim, mutual exclusion, and Escape key');

// 8) Grok -> Gemini end-to-end: extract Grok DOM -> recommend Gemini -> submit reviewOpen + dispatchFocus
function fakeNode(tag, attrs = {}, text = '', kids = []) {
  const n = {
    tagName: tag.toUpperCase(),
    attrs,
    textContent: text,
    innerText: text,
    children: kids,
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    matches(sel) {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (s === '[data-response-markdown]') return 'data-response-markdown' in attrs;
        if (s === '[data-message-author-role]') return 'data-message-author-role' in attrs;
        if (s === '[data-testid="stop-button"]') return attrs['data-testid'] === 'stop-button';
        if (s === 'button') return tag.toLowerCase() === 'button';
        if (s === '[data-testid="thinking-container"]') return attrs['data-testid'] === 'thinking-container';
        return false;
      });
    },
    closest(sel) { let cur = this; while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; } return null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (x) => { for (const c of x.children || []) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    cloneNode() {
      const c = fakeNode(tag, { ...attrs }, text, kids.map((k) => k.cloneNode(true)));
      c.children.forEach((k) => { k.parentElement = c; });
      return c;
    },
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
      this.parentElement.textContent = this.parentElement.children.map((x) => x.textContent).join('\n');
      this.parentElement.innerText = this.parentElement.textContent;
    },
  };
  kids.forEach((k) => { k.parentElement = n; });
  return n;
}
const grokUser = fakeNode('div', { 'data-message-author-role': 'user' }, 'Does this cache invalidation race?');
const grokThink = fakeNode('div', { 'data-testid': 'thinking-container' }, 'Thought for 4s');
const grokCopy = fakeNode('button', {}, 'Copy');
const grokP1 = fakeNode('div', { 'data-response-markdown': '' }, 'Yes, two concurrent writes can interleave.');
const grokP2 = fakeNode('div', { 'data-response-markdown': '' }, 'Use a compare-and-swap token.');
const grokAsst = fakeNode('div', { 'data-message-author-role': 'assistant' },
  'Thought for 4s\nYes, two concurrent writes can interleave.\nUse a compare-and-swap token.\nCopy',
  [grokThink, grokP1, grokP2, grokCopy]);
const grokMain = fakeNode('main', {}, '', [grokUser, grokAsst]);
const grokDoc = {
  title: 'Cache race - Grok',
  body: grokMain,
  querySelector: (s) => (s === 'main' ? grokMain : grokMain.querySelector(s)),
  querySelectorAll: (s) => grokMain.querySelectorAll(s),
};
const grokLoc = { hostname: 'grok.com', pathname: '/c/cache-race', href: 'https://grok.com/c/cache-race' };
const grokCaptured = await ctx.extractConversation({ document: grokDoc, location: grokLoc });
assert(grokCaptured.ok && grokCaptured.sourceAgent === 'grok-build' && grokCaptured.conversation.length === 2,
  `Grok extraction failed: ${JSON.stringify(grokCaptured)}`);
assert(!grokCaptured.conversation[1].text.includes('Thought for 4s') && !grokCaptured.conversation[1].text.includes('Copy'),
  `Grok extraction leaked chrome/thinking: ${grokCaptured.conversation[1].text}`);

// Grok stop-button present -> extractConversation fails closed with reason:'streaming'
const grokStopMain = fakeNode('main', {}, '', [grokUser, grokAsst, fakeNode('button', { 'data-testid': 'stop-button' }, 'Stop')]);
const grokStopDoc = {
  title: 'Cache race - Grok',
  body: grokStopMain,
  querySelector: (s) => (s === 'main' ? grokStopMain : grokStopMain.querySelector(s)),
  querySelectorAll: (s) => grokStopMain.querySelectorAll(s),
};
const grokStreaming = await ctx.extractConversation({ document: grokStopDoc, location: grokLoc });
assert(!grokStreaming.ok && grokStreaming.reason === 'streaming',
  `Grok streaming thread must fail closed, got: ${JSON.stringify(grokStreaming)}`);

sentMessages.length = 0;
ctx.grokCaptured = grokCaptured;
vm.runInContext(`
  quotaMap = {
    'grok-build': { limits: [{ percent_left: 95 }] },
    'gemini': { limits: [{ percent_left: 88 }] },
    'chatgpt': { limits: [{ percent_left: 40 }] },
    'claude-chat': { limits: [{ percent_left: 20 }] },
  };
  crosscheckSession = grokCaptured;
  crosscheckStatusKind = 'ready';
  crosscheckPickMode = 'recommend';
  crosscheckAutoSend = true;
  crosscheckConfirm = true;
  renderCrosscheck();`, ctx);
assert(vm.runInContext('activeCrosscheckAgent().id', ctx) === 'gemini', 'Recommend mode must skip source grok-build and pick Gemini');
els['crosscheck-go'].click();
const revOpen = sentMessages.find((m) => m && m.type === 'reviewOpen');
const revFocus = sentMessages.find((m) => m && m.type === 'dispatchFocus');
assert(revOpen && revOpen.job && revOpen.job.agentId === 'gemini' && revOpen.job.url === 'https://gemini.google.com/app' && revOpen.job.send === true, `Grok->Gemini reviewOpen job wrong: ${JSON.stringify(revOpen)}`);
assert(revOpen.job.prompt.includes('Does this cache invalidation race?') && revOpen.job.prompt.includes('compare-and-swap token'),
  'Grok->Gemini prompt must contain both turns');
assert(revFocus && revFocus.tabId === 99, 'Cross-check must focus the opened reviewer tab');
console.log('ok  Grok -> Gemini end-to-end extraction, recommendation, and submit');

// 9) Theme (#66 dedup): theme.js supports system (with live OS change), light, dark, and storage sync
{
  let osLight = false;
  const mediaListeners = [];
  const storageListeners = [];
  let getCb = null;
  const themeDoc = { documentElement: { dataset: {} } };
  const themeCtx = vm.createContext({
    document: themeDoc,
    window: {
      matchMedia: () => ({
        get matches() { return osLight; },
        addEventListener(_ev, fn) { mediaListeners.push(fn); },
      }),
    },
    chrome: {
      storage: {
        local: { get(_k, cb) { getCb = cb; } },
        onChanged: { addListener(fn) { storageListeners.push(fn); } },
      },
    },
  });
  vm.runInContext(readFileSync(`${root}/theme.js`, 'utf8'), themeCtx, { filename: 'theme.js' });
  assert(themeDoc.documentElement.dataset.theme === 'dark', 'System default with dark OS must set data-theme=dark');
  osLight = true;
  mediaListeners.forEach((fn) => fn());
  assert(themeDoc.documentElement.dataset.theme === 'light', 'System mode must follow live OS light change');
  getCb({ uiTheme: 'dark' });
  assert(themeDoc.documentElement.dataset.theme === 'dark', 'Stored uiTheme=dark overrides OS light');
  storageListeners.forEach((fn) => fn({ uiTheme: { newValue: 'light' } }, 'local'));
  assert(themeDoc.documentElement.dataset.theme === 'light', 'chrome.storage.onChanged updates theme to light');
  osLight = false;
  storageListeners.forEach((fn) => fn({ uiTheme: { newValue: 'system' } }, 'local'));
  assert(themeDoc.documentElement.dataset.theme === 'dark', 'Switching back to system follows current OS dark');
  console.log('ok  theme.js system/light/dark, OS change, and storage sync');
}
