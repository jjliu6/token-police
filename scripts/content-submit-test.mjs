// Unit-tests the auto-send picking/guarding logic in content.js without a
// browser: load content.js on a fake dispatch surface, then drive
// isSendLabel / findSendButton / composerHasPrompt with hand-rolled DOM mocks.
// These cover the two auto-send P0s a review flagged: clicking the wrong button
// (Resend / Send feedback / type=submit noise) and refusing to submit a
// composer that no longer holds the prompt.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const parseSrc = readFileSync(resolve(root, 'parse.js'), 'utf8');
const contentSrc = readFileSync(resolve(root, 'content.js'), 'utf8');

const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };

// A dispatch surface (chatgpt.com/codex) so content.js defines the fill/submit
// helpers and skips the usage-scraping observer path. document is a stub — the
// tests pass their own mock elements into the functions under test.
const ctxObj = {
  Date,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  document: { querySelectorAll: () => [], body: { querySelectorAll: () => [] } },
  location: { hostname: 'chatgpt.com', pathname: '/codex', search: '', hash: '', href: 'https://chatgpt.com/codex' },
  chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {}, lastError: null } },
};
const ctx = vm.createContext(ctxObj);
vm.runInContext(parseSrc, ctx, { filename: 'parse.js' });
vm.runInContext(contentSrc, ctx, { filename: 'content.js' });

const isSendLabel = vm.runInContext('isSendLabel', ctx);
const findSendButton = vm.runInContext('findSendButton', ctx);
const composerHasPrompt = vm.runInContext('composerHasPrompt', ctx);

// --- isSendLabel: the wrong-button filter ---
// Grok's send key is "Submit" / "提交", so those must be accepted too.
['Send', 'Send message', 'Send prompt', '发送', '发送消息', 'SEND', 'Submit', '提交'].forEach((s) => {
  check(isSendLabel(s), `isSendLabel should accept "${s}"`);
});
['Resend', 'Resubmit', 'Send feedback', 'Submit feedback', 'Send to phone', 'Sender', 'Report a problem', 'Share', 'Schedule for later', '', 'Regenerate'].forEach((s) => {
  check(!isSendLabel(s), `isSendLabel should reject "${s}"`);
});

// --- findSendButton: tiering, aria-disabled, and false-positive skipping ---
function btn({ testid = '', aria = '', title = '', text = '', type = '', disabled = false, ariaDisabled = false, w = 100, h = 40 } = {}) {
  const attrs = { 'data-testid': testid, 'aria-label': aria, title, type };
  if (ariaDisabled) attrs['aria-disabled'] = 'true';
  return {
    tagName: 'BUTTON',
    disabled,
    textContent: text,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    getBoundingClientRect: () => ({ width: w, height: h }),
  };
}
// A composer whose only ancestor is a form holding the given labelled/submit sets.
function composerWith(labelled, submits) {
  const form = {
    querySelectorAll: (sel) => (sel === 'button[type="submit"]' ? submits : labelled),
  };
  return { closest: () => form, parentElement: null, isContentEditable: true, textContent: '' };
}

// Real send button wins over a decoy "Send feedback" in the same form.
const sendBtn = btn({ aria: 'Send message' });
const feedback = btn({ aria: 'Send feedback' });
check(findSendButton(composerWith([feedback, sendBtn], [])) === sendBtn, 'must pick the real Send button, not "Send feedback"');

// aria-disabled send button is not clickable → return null so the caller waits
// (instead of a synthetic Enter most composers ignore, or a false success).
const disabledSend = btn({ aria: 'Send', ariaDisabled: true });
check(findSendButton(composerWith([disabledSend], [])) === null, 'aria-disabled Send must not be returned');

// Invisible send button (0×0) is skipped too.
const hiddenSend = btn({ aria: 'Send', w: 0, h: 0 });
check(findSendButton(composerWith([hiddenSend], [])) === null, 'invisible Send must not be returned');

// No labelled button, but the composer form has a submit → tier 2 trusts it.
const submit = btn({ type: 'submit', text: '' });
check(findSendButton(composerWith([], [submit])) === submit, 'form submit should be used when nothing is labelled');

// A bare "Resend" labelled button is never picked, even with nothing else.
const resend = btn({ aria: 'Resend' });
check(findSendButton(composerWith([resend], [])) === null, 'Resend must never be treated as the send button');

// 2026 composers: ChatGPT's send control is data-testid="send-button" with no
// aria-label; Gemini's is class send-button. Label matching alone misses both,
// which is why Cross-check / Dispatch "Send" prefilled and never submitted.
const bareSend = btn({ testid: 'send-button' });
check(findSendButton(composerWith([bareSend], [])) === bareSend, 'data-testid=send-button must count without an aria-label');
const geminiSend = btn({});
geminiSend.className = 'send-button mat-icon-button';
check(findSendButton(composerWith([geminiSend], [])) === geminiSend, 'Gemini .send-button must count without an aria-label');
const stop = btn({ testid: 'stop-button', aria: 'Stop streaming' });
check(findSendButton(composerWith([stop], [])) === null, 'stop button must not be treated as send');

// Gemini/Grok can keep an unlabeled send icon outside the composer. Tier 3
// must return that host; a decoy label on the same icon still loses.
{
  const iconBtn = btn({});
  const icon = {
    tagName: 'MAT-ICON',
    getAttribute: (n) => (n === 'fonticon' ? 'send' : null),
    parentElement: iconBtn,
  };
  const outside = { closest: () => null, parentElement: null, isContentEditable: true, textContent: '' };
  const prev = ctxObj.document.querySelectorAll;
  ctxObj.document.querySelectorAll = (sel) => (String(sel).includes('mat-icon') ? [icon] : []);
  check(findSendButton(outside) === iconBtn, 'unlabeled send-icon host outside the composer must be usable');
  iconBtn.getAttribute = (n) => (n === 'aria-label' ? 'Send feedback' : null);
  check(findSendButton(outside) === null, 'send icon on a feedback button must not be clicked');
  ctxObj.document.querySelectorAll = prev;
}

check(!composerHasPrompt({ isContentEditable: true, textContent: 'x'.repeat(200) }, 'x'.repeat(200) + ' final answer'), 'matching prefix cannot certify a full answer');
check(composerHasPrompt({ isContentEditable: true, textContent: 'line one\n\nline two' }, 'line one\nline two'), 'whitespace-normalized multiline prompt still matches');

// --- composerHasPrompt: the stale-draft / cleared-box guard ---
check(composerHasPrompt({ isContentEditable: true, textContent: 'hello world' }, 'hello world'), 'contenteditable holding the prompt is a match');
check(!composerHasPrompt({ isContentEditable: true, textContent: '' }, 'hello world'), 'emptied contenteditable is not a match');
check(!composerHasPrompt({ value: 'do the thing now' }, 'do the thing'), 'a user-edited draft must not auto-send');
check(!composerHasPrompt({ value: 'something else' }, 'hello world'), 'unrelated value is not a match');
check(!composerHasPrompt({ isContentEditable: true, textContent: 'anything' }, ''), 'empty prompt is never a match');


// Drive the real retry loop. A fast editor clears itself on click, a slow
// editor leaves the draft visible. Neither permits a second fill or Enter.
for (const kind of ['clear', 'slow', 'file', 'edit']) {
  const calls = [];
  const timers = new Map();
  let now = 0, seq = 0;
  const schedule = (fn, ms, repeat) => {
    timers.set(++seq, { fn, at: now + ms, repeat });
    return seq;
  };
  const sim = vm.createContext({ ...ctxObj,
    setInterval: (f, ms) => schedule(f, ms, ms), clearInterval: (id) => timers.delete(id),
    setTimeout: (f, ms) => schedule(f, ms, 0), clearTimeout: (id) => timers.delete(id),
    KeyboardEvent: class { constructor(type) { this.type = type; } },
  });
  vm.runInContext(parseSrc, sim);
  vm.runInContext(contentSrc, sim);
  const box = { value: '', focus() {}, dispatchEvent(e) { calls.push(e.type); } };
  sim.fillComposer = (prompt) => { calls.push('fill'); box.value = prompt; return box; };
  sim.findSendButton = () => ({ click() { calls.push('click'); if (kind === 'clear') box.value = ''; } });
  sim.attachMarkdownFile = () => false;
  const request = { type: 'dispatchFill', prompt: 'Review', send: true };
  if (kind === 'file') Object.assign(request, { attachName: 'conversation.md', attachText: 'Example' });
  sim.onDispatchFill(request);
  sim.onDispatchFill(request);
  if (kind === 'edit') schedule(() => { box.value += ' new draft'; }, 600, 0);
  for (let i = 0; timers.size && i < 100; i++) {
    const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    now = timer.at;
    if (timer.repeat) timer.at += timer.repeat; else timers.delete(id);
    timer.fn();
  }
  const expected = kind === 'file' || kind === 'edit' ? 'fill' : 'fill,click';
  check(calls.join() === expected, kind + ' unexpected sequence ' + calls.join());
  if (kind === 'clear') check(box.value === '', 'sent prompt must stay cleared');
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('ok  Auto-send picks the real Send button, skips decoys/disabled, and guards stale composers');
