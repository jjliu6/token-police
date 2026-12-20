// Cross-check: ticking the privacy box must enable Send right away (it used to
// stay grey until some other repaint). Loads the real popup scripts against a
// minimal fake DOM and fires the checkbox's change handler.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const els = {};
function mk(id) {
  const h = {};
  return { id, handlers: h, addEventListener(t, f) { (h[t] ||= []).push(f); }, textContent: '', innerHTML: '', disabled: false,
    checked: false, hidden: false, value: '', title: '', style: {}, dataset: {}, children: [],
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    querySelector: () => null, querySelectorAll: () => [], setAttribute: noop, getAttribute: () => null,
    appendChild: noop, removeChild: noop, append: noop, replaceChildren: noop, insertBefore: noop, remove: noop,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }), focus: noop };
}
const document = { getElementById: (id) => (els[id] ||= mk(id)), querySelector: () => null, querySelectorAll: () => [],
  createElement: () => mk('x'), createTextNode: () => mk('t'), addEventListener: noop, documentElement: mk('html'), body: mk('body') };
const anyFn = new Proxy(function () {}, { get: (t, k) => (k === 'lastError' ? null : anyFn), apply: () => undefined });
const ctx = vm.createContext({ document, window: { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }) },
  navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } }, chrome: anyFn, console, Date, Math, JSON, Promise,
  setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop, URL, Intl, requestAnimationFrame: noop,
  matchMedia: () => ({ matches: false, addEventListener: noop }), localStorage: { getItem: () => null, setItem: noop } });
for (const f of ['i18n.js', 'parse.js', 'agents.js', 'conversation-adapters.js', 'review.js', 'activities.js', 'capture-logs.js', 'feature-logs.js', 'popup.js']) {
  vm.runInContext(readFileSync(`${root}/${f}`, 'utf8'), ctx, { filename: f });
}
vm.runInContext(`
  crosscheckSession = { ok: true, conversation: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'Hello' }], sourceAgent: 'chatgpt', sourceKind: 'chat' };
  activeCrosscheckAgent = () => ({ id: 'gemini', name: 'Gemini', kind: 'chat' });
  canDispatch = () => true;
  crosscheckConfirm = false;
  renderCrosscheck();`, ctx);
const go = els['crosscheck-go'], box = els['crosscheck-confirm'];
const before = go.disabled;
box.checked = true; (box.handlers.change || []).forEach((f) => f());
const after = go.disabled;
if (before !== true || after !== false) {
  console.error(`crosscheck-confirm-test failed: Send disabled before=${before} after=${after} (want true then false)`);
  process.exit(1);
}
console.log('ok  Cross-check Send enables as soon as the privacy box is ticked');

for (const turns of [
  [{ role: 'user', text: 'first' }],
  [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: 'second' }, { role: 'assistant', text: '  ' }],
]) {
  ctx.turns = turns;
  vm.runInContext('crosscheckSession.conversation = turns; crosscheckConfirm = true; renderCrosscheck()', ctx);
  if (!go.disabled || !box.disabled) throw Error('A missing latest reply must block review');
}
console.log('ok  Cross-check requires a reply to the latest question');
