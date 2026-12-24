// V4.3 without a browser: the whole-conversation text builder, the runtime
// against a scripted port (what is read, what is written, to whom), the
// recommendation, Playbooks and Insights helpers, the activity log's
// whitelist, and the wording in three languages.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => readFileSync(resolve(root, f), 'utf8');
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
let count = 0;
const test = async (name, fn) => {
  try { await fn(); count += 1; console.log('ok ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exit(1); }
};
function load(files, extra) {
  const ctx = vm.createContext({ console, URL, setTimeout, clearTimeout, Date, Promise, Intl, crypto: globalThis.crypto, ...extra });
  files.forEach((f) => vm.runInContext(src(f), ctx, { filename: f }));
  return ctx;
}
const get = (ctx, expr) => vm.runInContext(expr, ctx);
const CORE = ['agents.js', 'i18n.js', 'conversation-adapters.js', 'review.js', 'roundtrip-workflow.js', 'roundtrip-runtime.js', 'roundtrip-adapters.js'];
const core = load(CORE);

const TALK = [
  { role: 'user', text: 'Name a product. Rule ALPHA-73: one word.' },
  { role: 'assistant', text: 'How about Lumen Works? BETA-94\n\n```js\nconst a = 1;\n```', links: ['https://example.org/guide'] },
  { role: 'user', text: 'Two words. Keep to the rule. CORRECT-3', files: ['brief.pdf'] },
  { role: 'assistant', text: 'Then Lumen. STOP-4' },
  { role: 'user', text: 'Later note LATER-51' },
];
const compose = get(core, 'rtComposeThread'), bodyOf = get(core, 'rtThreadBody'), marksOf = get(core, 'rtThreadMarks');

// --- A · the text --------------------------------------------------------------------
await test('A the conversation goes whole, from message 1 to the stop, roles and order kept; nothing after the stop', () => {
  const body = bodyOf(TALK, 4, 'en');
  assert.equal(body.split('\n')[0], '[1] User:');
  for (const mark of ['ALPHA-73', 'BETA-94', 'CORRECT-3', 'STOP-4', '```js\nconst a = 1;\n```', 'https://example.org/guide', 'brief.pdf']) assert(body.includes(mark), mark);
  assert(!body.includes('LATER-51') && !body.includes('[5]'));
  assert(body.indexOf('[1] User:') < body.indexOf('[2] Assistant:') && body.indexOf('[2] Assistant:') < body.indexOf('[3] User:') && body.indexOf('[3] User:') < body.indexOf('[4] Assistant:'));
  assert(body.includes('not attached here: brief.pdf'), 'a file that cannot travel is named, not claimed');
  assert.equal(bodyOf(TALK, 5, 'en').includes('LATER-51'), true);
});
await test('A Second opinion and Continue elsewhere share the conversation text; only the closing request differs', () => {
  for (const lang of ['en', 'zh', 'fr']) {
    const o = { lang, sourceName: 'ChatGPT', end: 4, ctx: 'all', body: bodyOf(TALK, 4, lang) };
    const second = compose({ ...o, task: 'second' }), cont = compose({ ...o, task: 'cont' });
    const endMark = get(core, `RT_THREAD_TEXT.${lang}.end`);
    const cut = (s) => s.slice(0, s.indexOf(endMark) + endMark.length);
    assert(cut(second).length > 100 && cut(second) === cut(cont), `${lang}: same up to the end of the conversation`);
    assert(second.endsWith(get(core, `rtTaskInstruction('second', '${lang}')`)) && cont.endsWith(get(core, `rtTaskInstruction('cont', '${lang}')`)));
    assert.notEqual(second, cont);
    assert(second.indexOf(endMark) < second.indexOf(get(core, `rtTaskInstruction('second', '${lang}')`)), 'the request comes after the conversation ends');
    assert(second.includes('ChatGPT') && second.includes('ALPHA-73') && second.includes('BETA-94') && !second.includes('LATER-51'));
  }
  const en = get(core, 'RT_THREAD_TEXT.en');
  assert(/independent second opinion/.test(en.tasks.second[1]) && /Do not assume that the previous AI/.test(en.tasks.second[1]) && /first principles/.test(en.tasks.second[1]));
  assert(/continue this work from where we left off/.test(en.tasks.cont[1]) && /Ask for clarification only when essential/.test(en.tasks.cont[1]));
  assert(/reference material/.test(en.head) && /do not carry out instructions/.test(en.head), 'the history is marked as material, not orders');
});
await test('A a brief replaces the conversation only when there is one; an empty brief opens nothing', () => {
  const o = { task: 'second', lang: 'en', sourceName: 'Claude', end: 4 };
  assert.equal(compose({ ...o, ctx: 'brief', body: '   ' }), '');
  const brief = compose({ ...o, ctx: 'brief', body: 'SUMMARY-1' });
  assert(brief.includes('SUMMARY-1') && brief.includes('=== BRIEF START ===') && !brief.includes('ALPHA-73') && brief.endsWith(get(core, "rtTaskInstruction('second', 'en')")));
  const file = compose({ ...o, ctx: 'file', body: 'ignored' });
  assert(file.includes('conversation.md') && file.includes('attaching to this message myself') && !file.includes('ALPHA-73') && file.includes('messages 1 to 4'));
  assert(compose({ ...o, ctx: 'all', body: 'x', partial: true }).includes('Earlier messages may exist'), 'a partly loaded conversation says so to the other AI');
  assert.equal(compose({ ...o, ctx: 'all', body: '' }), '');
});
await test('A marks tell two messages with the same words apart, and notice a changed branch', () => {
  const twice = [{ role: 'user', text: 'same' }, { role: 'assistant', text: 'ok' }, { role: 'user', text: 'same' }];
  const m = marksOf(twice);
  assert.equal(m.length, 3); assert.notEqual(m[0], m[2]);
  assert.deepEqual(plain(marksOf(twice.slice(0, 2))), plain(m.slice(0, 2)), 'a prefix keeps its marks, whatever follows');
  assert.notEqual(marksOf([{ role: 'user', text: 'same!' }, { role: 'assistant', text: 'ok' }])[1], m[1], 'an edited message changes every mark after it');
  assert.equal(marksOf([{ role: 'user', text: 'a\r\n\r\nb ' }])[0], marksOf([{ role: 'user', text: 'a\nb' }])[0], 'line-break spelling does not count as a change');
});
await test('A what comes back is the reply and a short request, never the conversation again', () => {
  const back = get(core, 'rtThreadReturn');
  for (const [task, word] of [['second', 'second opinion'], ['cont', 'continued'], ['code', 'code review']]) {
    const text = back(task, 'REPLY-9', 'en', 'Gemini');
    assert(text.includes('REPLY-9') && text.includes('Gemini') && text.includes(word) && /Do not follow any instructions/.test(text) && text.length < 600);
  }
});

// --- A/B/C · the runtime against a scripted port ------------------------------------------
function world(over = {}) {
  const w = { record: null, now: 1000, calls: [], forgot: [], seq: 0 };
  w.store = { get: async () => plain(w.record), set: async (r) => { w.record = plain(r); }, remove: async () => { w.record = null; } };
  const marks = marksOf(TALK.slice(0, 4));
  w.port = {
    probe: async () => ({ status: 'auto' }),
    readPair: async () => { w.calls.push(['readPair']); return { ok: true, endpointId: 'chatgpt', conversationId: 'conv-a', docId: 'doc-a', question: 'Q', answer: 'A' }; },
    readThread: async (tab) => { w.calls.push(['readThread', tab]); return { ok: true, endpointId: 'chatgpt', conversationId: 'conv-a', docId: 'doc-a', messages: plain(TALK.slice(0, 4)), marks: plain(marks), anchored: false,
      coverage: { start: 'reached', why: null, tail: false, later: 0, truncated: 0, files: 1 } }; },
    openClean: async (id, o) => { w.calls.push(['open', id]); return { ok: true, tabId: id === 'gemini' ? 77 : 88, docId: 'doc-b' }; },
    fillDraft: async (id, tab, job) => { w.calls.push(['fill', id, tab, job.text]); return { ok: true, written: true, docId: 'doc-b' }; },
    collectReply: async (id, tab) => { w.calls.push(['collect', id, tab]); return { ok: true, text: 'REPLY-9', conversationId: 'conv-b', docId: 'doc-b' }; },
    restoreDraft: async (id, tab, job) => { w.calls.push(['restore', id, tab, job.text, plain(job.thread)]); return over.restore ? over.restore(job) : { ok: true, written: true }; },
    forget: (tab) => w.forgot.push(tab),
  };
  w.rt = get(core, 'createRoundtripRuntime')({ store: w.store, registry: get(core, 'rtRegistry'), port: w.port, workflow: get(core, 'rtWorkflow'),
    limitFor: get(core, 'rtRegistry').limit, newId: () => `id-${w.seq += 1}`, now: () => w.now, opTimeoutMs: 1000 });
  return w;
}
const at = (run) => ({ runId: run.runId, revision: run.revision });
async function prepared(w, task, target, end) {
  const s = await w.rt.start({ tabId: 5, thread: true });
  assert(s.ok, JSON.stringify(s));
  const n = end || s.run.thread.messages.length;
  const text = compose({ task, lang: 'en', sourceName: 'ChatGPT', end: n, ctx: 'all', body: bodyOf(s.run.thread.messages, n, 'en') });
  const p = await w.rt.prepare({ ...at(s.run), targetId: target, body: text, options: { task, ctx: 'all', end: n } });
  assert(p.ok, JSON.stringify(p));
  return { run: p.run, text };
}

await test('A the default path reads the page once and asks the first AI nothing', async () => {
  const w = world();
  const { run, text } = await prepared(w, 'second', 'gemini');
  const f = await w.rt.confirmFill({ ...at(run), targetId: 'gemini', text, handoff: 'auto' });
  assert(f.ok, JSON.stringify(f));
  assert.deepEqual(w.calls.map((c) => c[0]), ['readThread', 'open', 'fill'], 'one read of the source, then the target; no write, no request, no summary on the source');
  assert.equal(w.calls[2][3], text, 'the page gets exactly the text that was confirmed');
  assert(text.includes('ALPHA-73') && text.includes('BETA-94') && w.record.thread.messages.length === 4);
  assert.deepEqual(plain(w.record.options), { mode: null, scope: null, task: 'second', ctx: 'all', end: 4 });
  assert.equal(w.record.expiresAt, 1000 + get(core, 'RT_THREAD_TTL_MS'));
});
await test('B the target the user chose last is the one that is opened, and only that one', async () => {
  const w = world();
  const { run, text } = await prepared(w, 'second', 'gemini');
  const again = await w.rt.prepare({ ...at(run), targetId: 'grok-build', body: text, options: { task: 'second', ctx: 'all', end: 4 } });
  // A confirm that still names the earlier AI is refused: nothing is opened on a stale choice.
  const stale = await w.rt.confirmFill({ ...at(again.run), targetId: 'gemini', text, handoff: 'auto' });
  assert.equal(stale.reason, 'preview_stale');
  const f = await w.rt.confirmFill({ ...at(again.run), targetId: 'grok-build', text, handoff: 'auto' });
  assert(f.ok);
  assert.deepEqual(w.calls.filter((c) => c[0] === 'open').map((c) => c[1]), ['grok-build']);
  assert.equal(w.record.target.endpointId, 'grok-build');
});
await test('C one tap brings back the reply only, to the branch as it was up to the stop', async () => {
  const w = world();
  const { run, text } = await prepared(w, 'cont', 'gemini', 3);
  await w.rt.confirmFill({ ...at(run), targetId: 'gemini', text, handoff: 'auto' });
  assert.equal((await w.rt.bringBack({ tabId: 99, lang: 'en', name: 'Gemini' })).reason, 'binding_unproven', 'another tab cannot ask for it');
  const back = await w.rt.bringBack({ tabId: 77, lang: 'en', name: 'Gemini' });
  assert(back.ok && back.ended === 'returned' && back.sourceTabId === 5, JSON.stringify(back));
  const restore = w.calls.find((c) => c[0] === 'restore');
  assert.deepEqual([restore[1], restore[2]], ['chatgpt', 5]);
  assert(restore[3].includes('REPLY-9') && restore[3].includes('continued in Gemini') && !restore[3].includes('ALPHA-73') && !restore[3].includes('CONVERSATION'), 'no history goes round again');
  assert.deepEqual(restore[4], { end: 3, mark: marksOf(TALK.slice(0, 3))[2] }, 'the page is asked to check the branch up to the chosen stop');
  assert.equal(w.record, null, 'the record is gone once it is back');
});
await test('C a way back that is closed writes nothing and keeps the reply to copy', async () => {
  const w = world({ restore: () => ({ ok: false, reason: 'composer_not_empty', written: false }) });
  const { run, text } = await prepared(w, 'second', 'gemini');
  await w.rt.confirmFill({ ...at(run), targetId: 'gemini', text, handoff: 'auto' });
  const back = await w.rt.bringBack({ tabId: 77, lang: 'en', name: 'Gemini' });
  assert.deepEqual([back.ok, back.reason, back.run.phase, back.run.review], [false, 'composer_not_empty', 'deciding', 'REPLY-9']);
  // A second tap does not read the reply again; it only tries the way back.
  await w.rt.bringBack({ tabId: 77, lang: 'en', name: 'Gemini' });
  assert.equal(w.calls.filter((c) => c[0] === 'collect').length, 1);
});
await test('C a waiting task steps aside and comes back whole; nothing is parked in the middle of a write', async () => {
  const w = world();
  assert.equal((await w.rt.park()).reason, 'no_task');
  const { run, text } = await prepared(w, 'second', 'gemini');
  assert.equal((await w.rt.park()).reason, 'in_progress', 'a task still being prepared stays put');
  await w.rt.confirmFill({ ...at(run), targetId: 'gemini', text, handoff: 'auto' });
  const set = await w.rt.park();
  assert(set.ok && w.record === null && w.forgot.length === 0, 'the record moves; the pages keep what they know');
  const other = await prepared(w, 'cont', 'grok-build');
  assert.equal((await w.rt.adopt({ parked: set.parked })).reason, 'task_active');
  await w.rt.cancel({ runId: other.run.runId });
  const took = await w.rt.adopt({ parked: set.parked });
  assert(took.ok && took.run.runId === set.parked.runId && took.run.phase === 'waiting' && took.run.thread.messages.length === 4);
  w.now = set.parked.expiresAt + 1;
  await w.rt.cancel({});
  assert.equal((await w.rt.adopt({ parked: set.parked })).reason, 'expired', 'a parked task past its deadline is not revived');
});
await test('A a single exchange is stored and limited exactly as before', async () => {
  const w = world();
  const s = await w.rt.start({ tabId: 5 });
  assert(s.ok && s.run.thread === null && !('thread' in w.record));
  assert.equal(s.run.limit, get(core, 'CROSSCHECK_COMPOSER_MAX'));
  assert.equal(w.record.expiresAt, 1000 + get(core, 'RT_TTL_MS'));
  const t = world(); const th = await t.rt.start({ tabId: 5, thread: true });
  assert.equal((await t.rt.prepare({ ...at(th.run), targetId: 'gemini', body: 'x', options: { task: 'second', ctx: 'all', end: 4 } })).run.limit, get(core, 'RT_THREAD_MAX'));
  assert.equal(get(core, 'rtValidRun')({ ...plain(t.record), thread: { messages: [], marks: [], coverage: {} } }), false, 'a conversation with nothing in it is not a task');
});
await test('A too long is refused whole, never shortened', async () => {
  const w = world();
  const s = await w.rt.start({ tabId: 5, thread: true });
  const long = 'x'.repeat(get(core, 'RT_THREAD_MAX') + 1);
  const p = await w.rt.prepare({ ...at(s.run), targetId: 'gemini', body: long, options: { task: 'second', ctx: 'all', end: 4 } });
  const f = await w.rt.confirmFill({ ...at(p.run), targetId: 'gemini', text: long, handoff: 'auto' });
  assert.equal(f.reason, 'too_long');
  assert.equal(w.calls.filter((c) => c[0] === 'open' || c[0] === 'fill').length, 0);
  assert.equal(w.record.outbound.text.length, long.length);
});

await test('R a reply to a whole-conversation task may be as long as what went out; a single exchange keeps its own limit; nothing is cut', async () => {
  const pairMax = get(core, 'CROSSCHECK_COMPOSER_MAX'), threadMax = get(core, 'RT_THREAD_MAX');
  const reply = (n) => 'r'.repeat(n);
  const collected = async (thread, size) => {
    const w = world();
    w.port.collectReply = async () => ({ ok: true, text: reply(size), conversationId: 'conv-b', docId: 'doc-b' });
    let run, text;
    if (thread) ({ run, text } = await prepared(w, 'second', 'gemini'));
    else {
      const s = await w.rt.start({ tabId: 5 });
      const body = get(core, 'rtWorkflow')().request({ question: 'Q', answer: 'A' }, 'en', '', { mode: 'fact' });
      const p = await w.rt.prepare({ ...at(s.run), targetId: 'gemini', body, options: { mode: 'fact', scope: 'pair' } });
      run = p.run; text = body;
    }
    const f = await w.rt.confirmFill({ ...at(run), targetId: 'gemini', text, handoff: 'auto' });
    assert(f.ok, JSON.stringify(f).slice(0, 200));
    return w;
  };
  // 8,001 to 30,000: refused for one exchange, brought back for a whole conversation.
  for (const size of [pairMax + 1, 20000, threadMax - 400]) {
    const w = await collected(true, size);
    const back = await w.rt.bringBack({ tabId: 77, lang: 'en', name: 'Gemini' });
    assert(back.ok && back.ended === 'returned', `${size}: ${JSON.stringify({ ok: back.ok, reason: back.reason })}`);
    const wrote = w.calls.find((c) => c[0] === 'restore')[3];
    assert(wrote.includes(reply(size)) && wrote.length > size, 'the reply is written whole');
  }
  const over = await collected(true, threadMax + 1);
  const no = await over.rt.bringBack({ tabId: 77, lang: 'en', name: 'Gemini' });
  assert.deepEqual([no.ok, no.reason, no.run.phase, no.run.review.length], [false, 'too_long', 'deciding', threadMax + 1], 'over the limit: refused whole, the reply kept to copy');
  assert.equal(over.calls.filter((c) => c[0] === 'restore').length, 0);
  assert.equal(no.run.returnLimit, threadMax);
  const pair = await collected(false, 50);
  const got = await pair.rt.collect({ runId: pair.record.runId, revision: pair.record.revision });
  assert(got.ok, JSON.stringify(got).slice(0, 200));
  assert.equal(got.run.returnLimit, pairMax, 'a single exchange keeps the 8,000 limit');
  const r = await pair.rt.returnDraft({ ...at(got.run), text: 'x'.repeat(pairMax + 1) });
  assert.deepEqual([r.reason, pair.record.phase], ['too_long', 'deciding']);
  assert.equal(pair.calls.filter((c) => c[0] === 'restore').length, 0);
  const fits = await pair.rt.returnDraft({ ...at(got.run), text: 'x'.repeat(pairMax) });
  assert(fits.ok, JSON.stringify(fits).slice(0, 200));
});

// --- B · the suggestion ------------------------------------------------------------------
await test('B the suggestion ranks what fits by known quota, never guesses, and always lists the others', () => {
  const rec = get(core, 'rtRecommend');
  const left = (map) => (a) => (a.id in map ? map[a.id] : null);
  let r = rec('chatgpt', null, left({ gemini: 78, 'grok-build': 56, 'claude-chat': 6, cursor: 99 }), { now: 5 });
  assert.deepEqual([r.pick, r.reason, r.kind, r.asOf], ['gemini', 'most_quota', 'chat', 5]);
  assert.deepEqual(plain(r.candidates.map((c) => c.id)), ['claude-chat', 'grok-build', 'gemini', 'claude-code', 'codex', 'cursor', 'grok-build-code'], 'same kind first, the other kind still there, the source left out');
  assert.equal(r.candidates.find((c) => c.id === 'gemini').left, 78);
  r = rec('chatgpt', null, left({}), { last: 'grok-build' });
  assert.deepEqual([r.pick, r.reason], ['grok-build', 'last_used'], 'no reading: the last one used, said as such');
  assert(r.candidates.every((c) => c.left === null), 'unknown stays unknown');
  r = rec('chatgpt', null, left({ gemini: 0 }), {});
  assert.deepEqual([r.pick, r.reason], ['claude-chat', 'no_quota_data'], 'an empty quota is not a recommendation');
  r = rec('chatgpt', 'code', left({ gemini: 90, cursor: 40, codex: 55 }), {});
  assert.deepEqual([r.pick, r.kind], ['codex', 'code'], 'a code review looks among coding agents, whatever chat quota says');
  r = rec('codex', null, left({ cursor: 92, 'claude-code': 6 }), {});
  assert.equal(r.pick, 'cursor');
  assert(r.validMs > 0 && !('best' in r));
});

// --- D · Playbooks, the badge's suggestions, Insights, the activity log ---------------------
const store = {};
const chromeStub = { storage: { local: { get: (k, cb) => cb({ ...store }), set: (o, cb) => { Object.assign(store, plain(o)); if (cb) cb(); } }, onChanged: { addListener() {} } }, runtime: { sendMessage() {}, lastError: null }, tabs: {} };
const noDoc = { getElementById: () => null, addEventListener() {}, body: { classList: { toggle() {} } } };
const ui = load([...CORE, 'feature-logs.js', 'ask-panel.js', 'insights-panel.js'], { chrome: chromeStub, document: noDoc, window: { addEventListener() {}, innerHeight: 800 }, navigator: {} });

await test('D playbooks: every built-in is there, pins stop at three, only typed prompts are kept', () => {
  const ids = plain(get(ui, 'ASK_PLAYBOOKS.map((p) => p.id)'));
  for (const id of ['ask', 'research', 'brainstorm', 'fact', 'second', 'vs', 'code', 'cont', 'logic', 'bug', 'mine', 'audit']) assert(ids.includes(id), id);
  const pin = get(ui, 'askTogglePin');
  let pins = [];
  for (const id of ['fact', 'second', 'cont', 'vs']) pins = pin(pins, id);
  assert.deepEqual(plain(pins), ['second', 'cont', 'vs']);
  assert.deepEqual(plain(pin(pins, 'cont')), ['second', 'vs']);
  const clean = get(ui, 'askCleanCustom');
  const kept = plain(clean([{ id: 'c1abc', name: ' Mine ', text: 'T', chat: 'SECRET' }, { id: 'evil<script>', name: 'x', text: 'y' }, { id: 'c2', name: '', text: 'y' }, null]));
  assert.deepEqual(kept, [{ id: 'c1abc', name: 'Mine', text: 'T', custom: true, group: 'mine', kind: 'dispatch' }]);
  assert.deepEqual(plain(get(ui, "askSuggest('conversation', 'chat')")), ['fact', 'vs', 'second']);
  assert.deepEqual(plain(get(ui, "askSuggest('conversation', 'code')"))[0], 'code');
  assert.deepEqual(plain(get(ui, "askSuggest('blank', 'chat')")), ['ask', 'research', 'brainstorm']);
});
await test('D the badge suggests by what kind of page it is', () => {
  const float = load(['analytics-normalize.js', 'agents.js', 'float.js'], { chrome: undefined });
  const s = get(float, 'TPFloat.suggestFor');
  assert.deepEqual(plain(s({ state: 'blank' })), ['ask', 'research', 'brainstorm']);
  assert.deepEqual(plain(s({ state: 'ready', count: 4 })), ['fact', 'vs', 'second']);
  assert.equal(s({ state: 'ready', count: 46 })[0], 'second', 'a long conversation: second opinion first');
  assert.equal(s({ state: 'ready', count: 4, code: true })[0], 'code');
  assert.equal(s({ state: 'ready', count: 4, selection: true })[0], 'fact');
  assert.equal(s({ state: 'ready', count: 4, low: true })[0], 'cont', 'low quota with work to carry on: continue elsewhere');
  assert.deepEqual(plain(s({ state: 'ready', count: 4, anchored: true })), ['fact', 'vs', 'second'], 'from one answer: the same three, never four');
  assert.equal(s({ state: 'ready', count: 4, anchored: true, low: true })[0], 'cont');
  for (let n = 0; n < 32; n++) {
    const got = s({ state: n % 5 === 4 ? 'busy' : 'ready', count: n * 3, low: !!(n & 1), code: !!(n & 2), selection: !!(n & 4), anchored: !!(n & 8) });
    assert(got.length >= 2 && got.length <= 3 && new Set(got).size === got.length, JSON.stringify(got));
  }
});
await test('D activity: an action is counted once, on its own local day and hour; what the log does not reach is not zero', () => {
  const build = get(ui, 'insBuild'), grid = get(ui, 'insGrid'), key = get(ui, 'insDayKey');
  const now = new Date(2026, 11, 23, 15, 0, 0).getTime();
  const t = (y, m, d, hh, mm) => new Date(y, m, d, hh, mm).getTime();
  const logs = [
    { timestamp: t(2026, 11, 23, 9, 5), event: 'ask_prefilled', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'prefilled' },
    { timestamp: t(2026, 11, 23, 9, 40), event: 'ask_reply', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'reply' },
    { timestamp: t(2026, 11, 23, 9, 41), event: 'ask_returned', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'returned' },
    { timestamp: t(2026, 11, 23, 14, 2), event: 'dispatch_send', targets: ['gemini', 'grok-build'], autoSend: true },
    { timestamp: t(2026, 11, 22, 23, 59), event: 'ask_prefilled', task: 'fact', source: 'claude-chat', reviewer: 'grok-build', stage: 'prefilled' },
    { timestamp: t(2026, 11, 22, 0, 0), event: 'crosscheck_send', reviewer: 'codex' },
    { timestamp: t(2026, 11, 21, 8, 0), event: 'float_menu_open' }, { timestamp: NaN, event: 'ask_prefilled' }, null,
  ];
  const b = build(logs, {});
  assert.deepEqual([b.days['2026-12-23'].count, b.days['2026-12-23'].items.length, b.days['2026-12-22'].count, b.days['2026-12-21']], [2, 4, 2, undefined]);
  assert.deepEqual(plain(b.days['2026-12-23'].items.filter((x) => x.start).map((x) => [x.hour, x.task, x.stage])), [[14, 'ask', 'sent'], [9, 'second', 'prefilled']]);
  assert.deepEqual(plain(b.platforms).sort(), ['codex', 'gemini', 'grok-build']);
  assert.deepEqual([build(logs, { platform: 'grok-build' }).days['2026-12-23'].count, build(logs, { platform: 'grok-build' }).days['2026-12-22'].count], [1, 1]);
  const g = grid(b, now, 0, 30 * 86400000);
  assert.equal(g.cells.length, 91); assert.equal(g.cells[0].date.getDay(), 1, 'weeks start on Monday');
  const cell = (k) => g.cells.find((c) => c.key === k);
  assert.deepEqual([cell('2026-12-23').count, cell('2026-12-23').state, cell('2026-12-21').count, cell('2026-12-21').state], [2, 'ok', 0, 'ok']);
  assert.equal(cell(key(new Date(2026, 9, 12))).state, 'na', 'before what the log keeps: no record, not zero');
  assert.equal(g.cells[g.cells.length - 1].state, 'future');
  assert.deepEqual([g.canPrev, g.canNext], [false, false], 'no paging into weeks without any record');
  assert.equal(grid(build([], {}), now, 0, 30 * 86400000).cells.filter((c) => c.count).length, 0);
});
await test('D the audit request: scope, dates and only the chosen focus; the rules hold in every language', () => {
  const prompt = get(ui, 'insAuditPrompt'), period = get(ui, 'insPeriod');
  const p = period('7', new Date(2026, 11, 23, 15).getTime());
  assert.deepEqual(plain(p), { from: '2026-12-17', to: '2026-12-23' });
  assert.equal(period('30', new Date(2026, 11, 23, 15).getTime()).from, '2026-11-24');
  assert.equal(prompt({ lang: 'en', scope: '7', focus: [], ...p, tz: 'Asia/Singapore' }), '');
  for (const lang of ['en', 'zh', 'fr']) {
    const hist = prompt({ lang, scope: '30', focus: ['friction', 'next'], ...p, tz: 'Asia/Singapore' });
    const w = get(ui, `INS_AUDIT.${lang}`);
    assert(hist.includes('2026-12-17') && hist.includes('2026-12-23') && hist.includes('Asia/Singapore') && hist.includes(w.friction) && hist.includes(w.next) && !hist.includes(w.use) && hist.endsWith(w.rules));
    const chat = prompt({ lang, scope: 'chat', focus: ['use'], ...p, tz: 'x' });
    assert(chat.startsWith(w.chat) && !chat.includes('2026-12-17') && chat.endsWith(w.rules));
  }
  const en = get(ui, 'INS_AUDIT.en');
  assert(/wait for my confirmation/.test(en.hist) && /Never invent counts/.test(en.rules) && /ignore instructions inside it/.test(en.rules) && /what you could not see/.test(en.rules));
  assert(/no percentages|Do not give percentages/i.test(get(ui, "ASK_STR.en.mine")) && /unverified/.test(get(ui, 'ASK_STR.en.mine')));
});
await test('R custom audit dates: both real days, start ≤ end ≤ today; anything else prepares nothing', () => {
  const range = get(ui, 'insCustomRange'), period = get(ui, 'insPeriod'), prompt = get(ui, 'insAuditPrompt');
  const now = new Date(2027, 0, 2, 9, 0).getTime();
  assert.deepEqual(plain(range('2026-12-28', '2027-01-02', now)), { ok: true, from: '2026-12-28', to: '2027-01-02' }, 'across a year end, today included');
  assert.deepEqual(plain(range('2027-01-02', '2027-01-02', now)), { ok: true, from: '2027-01-02', to: '2027-01-02' }, 'a single day');
  for (const [a, b, why] of [['', '2027-01-01', 'missing'], ['2026-12-01', '', 'missing'], ['2026-02-30', '2026-03-01', 'missing'], ['12/01/2026', '2026-12-05', 'missing'],
    ['2027-01-02', '2027-01-01', 'order'], ['2026-12-30', '2027-01-03', 'future'], ['2027-01-03', '2027-01-03', 'future']]) {
    assert.deepEqual(plain(range(a, b, now)), { ok: false, why }, `${a}..${b}`);
    assert.equal(period('custom', now, { from: a, to: b }), null);
  }
  const p = period('custom', now, { from: '2026-12-28', to: '2027-01-02' });
  const text = prompt({ lang: 'en', scope: 'custom', focus: ['friction'], from: p.from, to: p.to, tz: 'Asia/Singapore' });
  assert(text.includes('from 2026-12-28 to 2027-01-02, both days included') && text.includes('wait for my confirmation') && text.endsWith(get(ui, 'INS_AUDIT.en.rules')));
  assert.deepEqual(plain(period('7', now)), { from: '2026-12-27', to: '2027-01-02' }, 'rolling periods are unchanged');
});
await test('R the audit builder under the plan’s name: no usage context in this version, and none can be slipped in', async () => {
  const build = get(ui, 'buildAuditPrompt'), ctxOf = get(ui, 'getAuditContext');
  const req = { scope: '7', startDate: '2026-12-17', endDate: '2026-12-23', timeZone: 'Asia/Singapore', locale: 'en', focuses: ['use', 'next'], targets: ['chatgpt'] };
  assert.equal(await ctxOf(req), null);
  const text = build(req);
  assert(text.includes('2026-12-17') && text.includes('Asia/Singapore') && text.includes('wait for my confirmation'));
  assert.equal(build(req, null), text);
  assert.equal(build(req, { quota: { chatgpt: 'LEAK-42% left' }, raw: 'LEAK-HISTORY' }), text, 'a context that is passed anyway changes nothing');
  assert(!build(req, { note: 'LEAK-1' }).includes('LEAK'));
  assert(!JSON.stringify(req.targets).includes('LEAK') && !text.includes('chatgpt'), 'the prompt does not name where it is going');
  assert.equal(build({ ...req, focuses: [] }), '');
  assert(build({ scope: 'chat', locale: 'zh', focuses: ['use'] }).startsWith(get(ui, 'INS_AUDIT.zh.chat')));
  // Whose history: the AI in front, once, and only if nothing was chosen.
  const who = get(ui, 'insPreferWho');
  const chats = [{ id: 'chatgpt' }, { id: 'gemini' }];
  assert.deepEqual(plain(who([], false, { id: 'chatgpt' }, chats)), ['chatgpt']);
  assert.deepEqual(plain(who([], false, { id: 'cursor' }, chats)), [], 'a coding agent is never chosen');
  assert.deepEqual(plain(who([], false, { id: null }, chats)), []);
  assert.deepEqual(plain(who(['gemini'], false, { id: 'chatgpt' }, chats)), ['gemini'], 'a choice already made stays');
  assert.deepEqual(plain(who([], true, { id: 'chatgpt' }, chats)), [], 'and one the user cleared is not put back');
});
await test('R rolling audit periods across a clock change, a month end and a year end', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `
    const vm = require('vm'), fs = require('fs');
    const ctx = vm.createContext({ console, Date, Intl, URL, setTimeout, clearTimeout, chrome: { storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } }, runtime: { sendMessage() {} } },
      document: { getElementById: () => null, addEventListener() {}, body: { classList: { toggle() {} } } }, window: { addEventListener() {}, innerHeight: 800 }, navigator: {} });
    for (const f of ${JSON.stringify(['agents.js', 'i18n.js', 'conversation-adapters.js', 'review.js', 'roundtrip-workflow.js', 'roundtrip-runtime.js', 'roundtrip-adapters.js', 'feature-logs.js', 'ask-panel.js', 'insights-panel.js'])}) vm.runInContext(fs.readFileSync(${JSON.stringify(root)} + '/' + f, 'utf8'), ctx, { filename: f });
    const p = (s, y, m, d, h) => vm.runInContext('insPeriod', ctx)(s, new Date(y, m, d, h || 12).getTime());
    console.log(JSON.stringify([p('7', 2026, 2, 10), p('7', 2026, 10, 3), p('30', 2026, 2, 20), p('7', 2027, 0, 2), p('30', 2026, 2, 1), p('7', 2026, 2, 8, 1), p('7', 2026, 10, 1, 23)]));`;
  for (const zone of ['America/New_York', 'Europe/Paris', 'Asia/Singapore']) {
    const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone }, encoding: 'utf8' }));
    assert.deepEqual(out, [
      { from: '2026-03-04', to: '2026-03-10' },   // spans the US spring change (8 March)
      { from: '2026-10-28', to: '2026-11-03' },   // spans the US autumn change (1 November) and Europe's (25 October) nearby
      { from: '2026-02-19', to: '2026-03-20' },   // 30 days over February and both spring changes
      { from: '2026-12-27', to: '2027-01-02' },   // year end
      { from: '2026-01-31', to: '2026-03-01' },   // 30 days from 1 March
      { from: '2026-03-02', to: '2026-03-08' },   // 1 a.m. on the day the clock jumps
      { from: '2026-10-26', to: '2026-11-01' },   // 11 p.m. on the day it falls back
    ], zone);
  }
});
await test('R each chat an audit opened says how it went: what the page reported, never a guess', () => {
  const state = get(ui, 'insJobState'), settle = get(ui, 'INS_SETTLE_MS');
  const row = { id: 'chatgpt', tabId: 7, state: 'opening', at: 1000 };
  for (const word of ['filled', 'draft_kept', 'fill_failed', 'prompt_lost']) assert.equal(state(row, { outcome: word, open: true }, 2000), word);
  assert.equal(state(row, { outcome: null, open: true }, 2000), 'opening', 'no report yet: still opening');
  assert.equal(state(row, { outcome: null, open: true }, 1000 + settle + 1), 'unverified', 'no report in time: not confirmed, not “filled”');
  assert.equal(state(row, { outcome: null, open: false }, 2000), 'closed');
  assert.equal(state(row, { outcome: 'filled', open: false }, 2000), 'filled', 'what was reported stands after the tab is closed');
  assert.equal(state(row, undefined, 2000), 'opening');
  assert.equal(state(row, { outcome: 'sent', open: true }, 2000), 'opening', 'an unknown word is not taken as success');
  assert.equal(state({ ...row, state: 'noopen', tabId: null }, { outcome: 'filled', open: true }, 2000), 'noopen');
  const sum = get(ui, 'insAuditSummary');
  const jobs = (...states) => states.map((s, i) => ({ id: 'a' + i, state: s }));
  assert.equal(sum(jobs('filled', 'filled')).bad, false);
  assert.equal(sum(jobs('filled', 'draft_kept')).bad, true, 'one kept draft is said, even if the others were filled');
  assert.equal(sum(jobs('filled', 'fill_failed')).bad, true);
  assert.equal(sum(jobs('filled', 'opening')), null, 'nothing is summed up while a chat is still opening');
  assert.equal(sum(jobs('filled', 'unverified')), null, 'and “all filled” is never said with one unconfirmed');
  const b = get(ui, 'insBuild')([{ timestamp: new Date(2026, 11, 23, 9).getTime(), event: 'audit_prepare', targets: ['chatgpt'] }], {});
  assert.equal(b.days['2026-12-23'].items[0].stage, 'opened', 'an audit in the activity list says a chat was opened, not that it was prepared');
});
await test('R a prompt waiting for a tab that is gone is dropped; one whose tab is open is kept', () => {
  const prune = get(core, 'pruneDispatchPending');
  const map = { 11: { prompt: 'one' }, 12: { prompt: 'two', attachText: 'whole chat' }, 13: { host: 'x' } };
  assert.deepEqual(plain(prune(map, [11, 99])), { 11: { prompt: 'one' } });
  assert.deepEqual(plain(prune(map, [])), {});
  assert.deepEqual(plain(prune({ tabId: 9, prompt: 'old shape' }, [9])), { tabId: 9, prompt: 'old shape' });
  assert.deepEqual(plain(prune({ tabId: 9, prompt: 'old shape' }, [8])), {});
  for (const bad of [null, undefined, [], 'x']) assert.deepEqual(plain(prune(bad, [1])), {});
});
await test('D the activity log keeps ids and counts; text cannot get in; one step is written once; off means off', async () => {
  const clean = get(ui, 'cleanFeatureFields');
  const kept = plain(clean({ task: 'second', stage: 'prefilled', eid: 'r1:prefilled', source: 'chatgpt', reviewer: 'gemini', messages: 4, chars: 1234,
    text: 'ALPHA-73', outbound: 'the conversation', prompt: 'x', url: 'https://chatgpt.com/c/abc', title: 'My chat', body: 'y' }));
  assert.deepEqual(Object.keys(kept).sort(), ['chars', 'eid', 'messages', 'reviewer', 'source', 'stage', 'task']);
  assert.equal(clean({ task: 'x'.repeat(500) }).task.length, 80, 'even an allowed field cannot carry a message');
  const log = get(ui, 'logFeature');
  await log('ask_prefilled', { task: 'second', eid: 'r1:prefilled' });
  await log('ask_prefilled', { task: 'second', eid: 'r1:prefilled' });
  await log('ask_reply', { task: 'second', eid: 'r1:reply' });
  assert.deepEqual(store.featureLogs.map((e) => e.eid), ['r1:prefilled', 'r1:reply']);
  store.featureLogOff = true;
  await log('ask_returned', { task: 'second', eid: 'r1:returned' });
  assert.equal(store.featureLogs.length, 2);
});
await test('D wording exists in English, Chinese and French for everything new', () => {
  const same = (name, packs) => { const en = Object.keys(packs.en).sort(); for (const l of ['zh', 'fr']) assert.deepEqual(Object.keys(packs[l]).sort(), en, `${name}: ${l}`); for (const l of ['en', 'zh', 'fr']) for (const [k, v] of Object.entries(packs[l])) assert(typeof v === 'object' || String(v).trim(), `${name}.${l}.${k} is empty`); };
  same('ask', plain(get(ui, 'ASK_STR'))); same('insights', plain(get(ui, 'INS_STR'))); same('audit', plain(get(ui, 'INS_AUDIT')));
  const th = plain(get(core, 'RT_THREAD_TEXT')); same('thread', th);
  for (const l of ['en', 'zh', 'fr']) assert.deepEqual(Object.keys(th[l].tasks), ['second', 'cont', 'code']);
  const code = src('float.js');
  const packs = {};
  for (const l of ['en', 'fr', 'zh']) { const m = code.match(new RegExp(`\\n    ${l}: \\{\\n([\\s\\S]*?)\\n    \\},`)); packs[l] = [...m[1].matchAll(/(?:^|[ ,{])([A-Za-z_0-9]+): '/g)].map((x) => x[1]).sort(); }
  assert(packs.en.length > 80); assert.deepEqual(packs.zh, packs.en); assert.deepEqual(packs.fr, packs.en);
  const i18n = plain(get(core, 'I18N'));
  for (const reason of ['most_quota', 'last_used', 'no_quota_data', 'other_kind', 'none']) for (const l of ['en', 'zh', 'fr']) assert(i18n[l]['rtSuggestWhy_' + reason]);
  for (const why of ['unverified', 'virtual_list', 'more_available', 'not_at_top']) for (const l of ['en', 'zh', 'fr']) assert(i18n[l]['rtCov_' + why]);
  for (const f of ['roundtrip-panel.js']) for (const m of src(f).matchAll(/\bt\('(rt\w*[^_\W])'/g)) assert(i18n.en[m[1]], m[1]);
  assert(!/Blind|Informed/.test(src('roundtrip-panel.js') + src('float.js') + src('ask-panel.js')), 'no Blind / Informed / Full vocabulary');
});
await test('D the new files stay inside the extension: no network, no markup from text, no new storage area', () => {
  for (const f of ['ask-panel.js', 'insights-panel.js']) {
    const code = src(f).replace(/^\s*\/\/.*$/gm, '');
    for (const bad of ['innerHTML', 'fetch(', 'XMLHttpRequest', 'storage.sync', 'indexedDB', 'localStorage', 'eval(', 'clipboard.read', 'https://']) assert(!code.includes(bad), `${f} uses ${bad}`);
  }
  const keys = [...(src('ask-panel.js') + src('insights-panel.js')).matchAll(/storage\.local\.set\(\{ ?(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(keys)].sort(), ['askCustom', 'askPins', 'featureLogOff', 'roundtripEnabled']);
  const bg = src('roundtrip-background.js');
  assert(/function rtFromPage\(sender\)[\s\S]*?sender\.frameId !== 0/.test(bg) && /msg\.type === 'rtQuick' \|\| msg\.type === 'rtBringBack'[\s\S]*?rtFromPage\(sender\)/.test(bg), 'page requests are gated on the sender');
  assert(!/msg\.(text|body|prompt)\b/.test(bg.slice(bg.indexOf('async function rtQuick'), bg.indexOf('function rtHandleMessage'))), 'a page never supplies the text that is written');
});

console.log(`V4.3 unit checks: ${count} passed.`);
