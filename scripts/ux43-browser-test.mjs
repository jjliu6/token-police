// V4.3 end-to-end checks: whole-conversation tasks, changing the target,
// one-tap bring back, Playbooks and Insights.
//
// Real Chromium, the packaged extension, synthetic pages with invented text.
// What reached the other AI is read from that page's own prompt box (the
// synthetic site's editor model), never inferred from the builder or a picture.
// The badge lives in a closed shadow root and is driven with the pointer, at
// positions taken from the browser's accessibility tree.
//
//   npm run build && node scripts/ux43-browser-test.mjs [filter]
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from './roundtrip-harness.mjs';
import { BACK, ENDPOINTS, REVIEW } from './roundtrip-sites.mjs';

const only = process.argv[2] || '';
const shots = resolve(process.env.UX43_SHOTS || 'dist/ux43-shots');
mkdirSync(shots, { recursive: true });
const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));

const A73 = 'ALPHA-73', B94 = 'BETA-94', C3 = 'CORRECT-3', S4 = 'STOP-4', L51 = 'LATER-51';
const TALK = [
  { role: 'user', text: `We are naming a product. Hard rule ${A73}: the name is one word.\nIt must also be easy to say.` },
  { role: 'assistant', html: `<p>How about “Lumen Works”? ${B94}</p><pre><code class="language-js">const name = 'Lumen Works';\nconsole.log(name);</code></pre><p>See <a href="https://example.org/naming-guide">the guide</a>.</p>` },
  { role: 'user', text: `That is two words. Keep to the rule. ${C3}` },
  { role: 'assistant', html: `<p>Then “Lumen”. ${S4}</p><ul><li>one word</li><li>easy to say</li></ul>` },
  { role: 'user', text: `A later, unrelated note ${L51}` },
];
const FOUR = TALK.slice(0, 4);
const ZH = { second: '请就我们一直在讨论的问题，给我一份独立的第二意见', cont: '请从我们停下的地方接着做', code: '独立评审它的工作' };

const ui = (h, fn, arg) => h.panel.evaluate(fn, arg);
const model = async (h, page) => (await h.site(page)).model;
const answered = (B) => B.waitForFunction(() => site.replied, null, { timeout: 20000 });
const canon = (s) => String(s).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n+/g, '\n').trim();
const shot = (page, name) => page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });

async function source(h, id, messages, cfg = {}) { return h.openSource(id, Object.assign({ messages }, cfg)); }
// Start a task from the side panel on a given conversation, the way a playbook does.
async function task(h, A, id) {
  await h.openCard();
  await ui(h, (t) => { rtUi.want = t; }, id);
  await h.read(A);
  await h.panel.waitForFunction((t) => rtUi.run && !rtUi.busy && (rtIsTask(t) ? !!rtUi.run.thread && rtUi.task === t : rtUi.mode === t), id);
}
const frozen = (h) => h.panel.waitForFunction(() => rtFrozen() && !rtUi.busy);
const stopAt = async (h, n) => { await h.panel.selectOption('#rt-end', String(n)); await h.panel.waitForFunction((x) => rtUi.end === x, n); await frozen(h); };
async function withBadge(h) {
  await h.worker.evaluate(() => { chrome.storage.local.set({ floatBadge: true }); chrome.sidePanel.open = () => Promise.resolve(); });
}
// The badge's controls, by accessible name, with where they are on screen.
async function axFind(h, page, role, name) {
  const cdp = await h.context.newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const hit = nodes.find((n) => n.role && n.role.value === role && n.name && String(n.name.value || '').includes(name) && n.backendDOMNodeId);
    if (!hit) return null;
    const { model: box } = await cdp.send('DOM.getBoxModel', { backendNodeId: hit.backendDOMNodeId });
    const q = box.border;
    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2, name: hit.name.value };
  } catch (e) { return null; } finally { await cdp.detach(); }
}
async function axNames(h, page, role) {
  const cdp = await h.context.newCDPSession(page);
  try { return (await cdp.send('Accessibility.getFullAXTree')).nodes.filter((n) => n.role && n.role.value === role && n.name).map((n) => String(n.name.value)); } finally { await cdp.detach(); }
}
async function axClick(h, page, name, role = 'button') {
  let at = null;
  for (let i = 0; i < 40 && !at; i++) { at = await axFind(h, page, role, name); if (!at) await page.waitForTimeout(250); }
  assert(at, `the badge shows “${name}”`);
  await page.mouse.click(at.x, at.y);
  return at;
}
const openBadge = async (h, page) => { const { w, hgt } = await page.evaluate(() => ({ w: innerWidth, hgt: innerHeight })); await page.mouse.click(w - 24 - 26, hgt - 120 - 26); };

// A tab that is about to open; a test that stops first must not leave the wait unhandled.
const tabSoon = (h) => { const p = h.newTab(); p.catch(() => {}); return p; };

const tests = [];
const add = (id, name, fn, opts) => tests.push({ id, name, fn, opts: opts || {} });

// ---------------------------------------------------------------- A · the whole conversation
let secondText = '';
add('A1', 'Second opinion: messages 1 to 4 reach the other AI whole, with roles; message 5 does not; the first AI is asked nothing', async (h) => {
  const A = await source(h, 'chatgpt', TALK); h.serveReviewer('gemini');
  await task(h, A, 'second');
  assert.equal(await ui(h, () => [rtUi.ctx, rtUi.run.thread.messages.length].join()), 'all,5', 'entire conversation is the default');
  await stopAt(h, 4);
  await h.choose('gemini'); await frozen(h);
  await shot(h.panel, 'a1-second-opinion-card');
  const preview = await ui(h, () => rtUi.body);
  const B = await h.fill('gemini');
  const got = await model(h, B);
  secondText = got;
  for (const mark of [A73, B94, C3, S4, 'easy to say', "const name = 'Lumen Works';", 'https://example.org/naming-guide']) assert(got.includes(mark), `the other AI's box holds ${mark}`);
  assert(!got.includes(L51), 'message 5 stays behind');
  assert(/\[1\] 用户:\n[^]*ALPHA-73[^]*\[2\] 助手:\n[^]*BETA-94[^]*\[3\] 用户:\n[^]*CORRECT-3[^]*\[4\] 助手:\n[^]*STOP-4/.test(got), 'roles and order are kept');
  assert(!got.includes('[5]'), 'nothing is numbered past the stop');
  assert(got.includes('```js') && got.includes('```\n'), 'code stays marked as code');
  assert(canon(got).endsWith(canon(await ui(h, () => rtTaskInstruction('second', 'zh')))) && got.includes(ZH.second), 'the second-opinion request closes the text');
  assert.equal(canon(got), canon(preview), 'what was previewed is what was written');
  const a = await h.site(A);
  assert.deepEqual([a.sends, a.writes, a.enters, a.submits, a.clicks.length], [0, 0, 0, 0, 0], 'the first AI page was neither written to nor sent anything');
  assert.equal((await h.site(B)).sends, 0, 'prefill only');
  await shot(B, 'a1-second-opinion-target');
});
add('A1', 'Continue elsewhere: the same conversation text, then its own request', async (h) => {
  const A = await source(h, 'chatgpt', TALK); h.serveReviewer('gemini');
  await task(h, A, 'cont');
  await stopAt(h, 4); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  const got = await model(h, B);
  const cut = (s) => s.slice(0, s.indexOf('=== 对话结束 ==='));
  assert(secondText && cut(got).length > 200 && cut(got) === cut(secondText), 'the conversation part is identical, character for character');
  assert(got.includes(ZH.cont) && !got.includes(ZH.second), 'the closing request is the continue request');
  assert(!got.includes(L51));
  assert.deepEqual([(await h.site(A)).sends, (await h.site(A)).writes], [0, 0]);
});
add('A1', 'from the entry under one answer: the conversation stops at that answer', async (h) => {
  await withBadge(h);
  const A = await source(h, 'claude-chat', TALK.concat([{ role: 'assistant', html: '<p>Noted. SIXTH-6</p>' }])); h.serveReviewer('gemini');
  await A.waitForTimeout(2300);
  // Point at the second answer (message 4); its entry appears under it.
  const at = await A.evaluate(() => { const b = document.querySelectorAll('.standard-markdown')[1].getBoundingClientRect(); return { x: b.left + 30, y: b.top + 6 }; });
  await A.mouse.move(at.x, at.y); await A.mouse.move(at.x + 5, at.y + 3); await A.waitForTimeout(600);
  await axClick(h, A, '交给其他 AI');
  await axClick(h, A, '独立意见');
  assert((await axNames(h, A, 'StaticText')).some((n) => n.includes('到这条回答为止')), 'the confirm step says where it stops');
  await axClick(h, A, 'Gemini');
  await shot(A, 'a1-answer-entry-confirm');
  const opened = tabSoon(h);
  await axClick(h, A, '打开 Gemini');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.length > 50, null, { timeout: 30000 });
  await B.waitForTimeout(1800);
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(S4) && !got.includes(L51) && !got.includes('SIXTH-6'), got.slice(-300));
  assert.equal((await h.site(A)).sends, 0);
}, { fresh: true });

add('A2', 'no anchor: the stop is the last finished message at that moment; edits, a new target and a quota refresh change nothing else', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini'); h.serveReviewer('claude-chat'); h.serveReviewer('grok-build');
  await task(h, A, 'second');
  assert.equal(await ui(h, () => rtStop(rtUi.run)), 4);
  // The conversation goes on after the snapshot.
  await A.evaluate(() => { site.addUser('One more round NEWER-77'); site.addReply('<p>Sure. NEWER-78</p>'); });
  await h.panel.fill('#rt-context', (await h.panel.inputValue('#rt-context')) + '\n\n(My note for the reviewer: EDIT-42)');
  await frozen(h);
  await h.choose('grok-build'); await frozen(h);
  assert.match(await h.panel.innerText('#rt-fill'), /Grok/);
  await h.choose('claude-chat'); await frozen(h);
  // A quota reading arrives: Gemini suddenly has the most. The pick stays.
  await h.worker.evaluate(() => chrome.storage.local.set({ agents: { gemini: { id: 'gemini', scraped_at: Date.now(), limits: [{ label: 'Weekly', percent_left: 97 }] } } }));
  await h.panel.waitForTimeout(900);
  assert.equal(await ui(h, () => rtUi.target), 'claude-chat', 'a refresh does not move the choice back');
  assert.match(await h.panel.innerText('#rt-fill'), /Claude/);
  assert(await h.panel.locator('#rt-to-claude-chat[aria-pressed="true"]').count(), 'the chip shows the pick');
  const preview = await ui(h, () => rtUi.body);
  const B = await h.fill('claude-chat');
  assert(B.url().startsWith('https://claude.ai/'), B.url());
  const got = await model(h, B);
  assert(got.includes('EDIT-42') && got.includes(A73) && got.includes(S4), 'the edit travelled with the conversation');
  assert(!got.includes('NEWER-77') && !got.includes('NEWER-78'), 'what was said after the snapshot is not in it');
  assert.equal(canon(got), canon(preview));
  assert.equal(h.context.pages().filter((p) => /gemini|grok/.test(p.url())).length, 0, 'only the chosen AI was opened');
});

add('A3', 'Brief is optional: empty cannot open; a pasted brief replaces the conversation; switching back restores it; a new task starts whole again', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  await h.panel.click('#rt-ctx-brief');
  await h.panel.waitForSelector('#rt-brief');
  assert(await h.panel.isDisabled('#rt-fill') && await h.panel.isVisible('#rt-brief-empty'), 'an empty brief cannot be opened');
  assert.equal(await ui(h, () => rtUi.body), '');
  await shot(h.panel, 'a3-brief-empty');
  await h.panel.fill('#rt-brief', 'SUMMARY-1: one-word product name, easy to say.');
  await frozen(h);
  let text = await ui(h, () => rtUi.body);
  assert(text.includes('SUMMARY-1') && text.includes(ZH.second) && !text.includes(A73) && !text.includes(B94), 'only the brief and the request');
  await h.panel.click('#rt-ctx-all'); await frozen(h);
  text = await ui(h, () => rtUi.body);
  assert(text.includes(A73) && text.includes(B94) && !text.includes('SUMMARY-1'), 'the conversation is back, without the brief');
  await h.panel.click('#rt-ctx-brief'); await frozen(h);
  assert.equal(await h.panel.inputValue('#rt-brief'), 'SUMMARY-1: one-word product name, easy to say.', 'the brief is kept while the task lives');
  const B = await h.fill('gemini');
  const got = await model(h, B);
  assert(got.includes('SUMMARY-1') && !got.includes(A73) && !got.includes(B94) && got.includes('=== 简报开始 ==='), 'the brief alone reached the other AI');
  assert.equal((await h.site(A)).writes, 0, 'no brief was asked of the first AI');
  // A new task: whole conversation again.
  await ui(h, () => rtCall('cancel', {}).then(() => rtRefresh()));
  await task(h, A, 'cont');
  assert.equal(await ui(h, () => rtUi.ctx), 'all');
  assert((await ui(h, () => rtUi.body)).includes(A73));
});

add('A4', 'earlier messages not loaded: said on the card, and nothing opens until the user accepts the loaded part', async (h) => {
  const A = await source(h, 'chatgpt', FOUR, { after: '<button type="button" id="older">Load earlier messages</button>' }); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  assert.equal(await ui(h, () => rtUi.run.thread.coverage.start), 'unverified');
  assert(await h.panel.isVisible('#rt-coverage') && await h.panel.isDisabled('#rt-fill'), 'not opened as if it were complete');
  await shot(h.panel, 'a4-partial-history');
  await h.panel.check('#rt-ack');
  await h.panel.waitForFunction(() => !document.querySelector('#rt-fill').disabled);
  const B = await h.fill('gemini');
  assert((await model(h, B)).includes('更早的消息可能没有包含'), 'the other AI is told the start may be missing');
});
add('A4', 'two messages with the same words are both kept; an answer still being written is left out and said so', async (h) => {
  const twice = [{ role: 'user', text: 'Same words SAME-9' }, { role: 'assistant', html: '<p>ok ONE-1</p>' }, { role: 'user', text: 'Same words SAME-9' }, { role: 'assistant', html: '<p>ok TWO-2</p>' },
    { role: 'user', text: 'and now?' }, { role: 'assistant', html: '<p>half an ans HALF-5</p>', streaming: true }];
  const A = await source(h, 'claude-chat', twice, { busy: true }); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const text = await ui(h, () => rtUi.body);
  assert.equal(text.split('SAME-9').length - 1, 2, 'both copies are there');
  assert(text.includes('ONE-1') && text.includes('TWO-2') && !text.includes('HALF-5'), 'the unfinished answer is not sent');
  assert.equal(await ui(h, () => rtUi.run.thread.coverage.tail), true);
  assert((await h.panel.innerText('#rt-coverage')).includes(await h.text('rtCovTail')));
});
add('A4', 'too long for the prompt box: nothing is cut; a file to attach by hand, with the note saying so', async (h) => {
  const big = FOUR.concat([{ role: 'user', text: 'Long appendix LONG-8 ' + 'lorem ipsum dolor sit amet '.repeat(1400) }, { role: 'assistant', html: '<p>Read it. END-9</p>' }]);
  const A = await source(h, 'chatgpt', big); h.serveReviewer('gemini');
  await task(h, A, 'cont'); await h.choose('gemini'); await frozen(h);
  const n = await ui(h, () => rtUi.body.length);
  assert(n > 30000 && await h.panel.isVisible('#rt-long-box') && await h.panel.isDisabled('#rt-fill'), 'over the limit, and not opened');
  assert((await ui(h, () => rtUi.body)).includes('END-9'), 'the text itself is whole');
  await shot(h.panel, 'a4-too-long');
  const saved = h.panel.waitForEvent('download');
  await h.panel.click('#rt-use-file');
  const file = await saved;
  assert.equal(file.suggestedFilename(), 'conversation.md');
  const disk = readFileSync(await file.path(), 'utf8');
  assert(disk.includes(A73) && disk.includes('LONG-8') && disk.includes('END-9'), 'the file holds the whole range');
  h.errors.splice(0, h.errors.length, ...h.errors.filter((e) => !e.startsWith('download:')));
  await frozen(h);
  assert(await h.panel.isVisible('#rt-file-note') && (await h.panel.innerText('#rt-file-note')).includes('没有上传'), 'it says the file is not uploaded');
  const B = await h.fill('gemini');
  const got = await model(h, B);
  assert(got.includes('conversation.md') && got.includes(ZH.cont) && !got.includes('LONG-8') && got.length < 2000, 'a short note and the request; no part of the conversation pretending to be all of it');
  // A smaller range is the other way on.
  await ui(h, () => rtCall('cancel', {}).then(() => rtRefresh()));
  await task(h, A, 'cont'); await stopAt(h, 4);
  assert(await h.panel.isHidden('#rt-long-box') && !(await h.panel.isDisabled('#rt-fill')));
});

add('A4', 'a page that keeps only part of what was put in its box: noticed on reading back, said on the card, never counted as arrived', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini', { clip: 400 });
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const sent = await ui(h, () => rtBuilt(rtUi.run));
  assert(sent.length > 600);
  const prepared = async () => ((await h.local()).featureLogs || []).filter((e) => e.event === 'ask_prefilled').length;
  const before = await prepared();
  const B = await h.fill('gemini');
  const got = await model(h, B);
  assert(got.length <= 400 && got.length < sent.length, 'the page kept only a part');
  assert.equal(await h.reason(), 'editor_rejected', 'the cut is noticed by reading the box back');
  const card = await h.panel.innerText('#rt-card');
  assert(card.includes(await h.text('rtR_editor_rejected')), 'the card says the page did not keep the whole text: ' + card.slice(0, 120));
  assert(await h.panel.isVisible('#rt-manual') || /手动/.test(card), 'copying by hand is offered instead');
  assert.deepEqual([(await h.site(B)).sends, (await h.site(A)).writes], [0, 0]);
  await B.waitForTimeout(600);
  assert.equal(await prepared(), before, 'a draft that did not arrive whole is not recorded as prepared');
});
add('A5', 'the same rule from Playbooks and from the badge on the page', async (h) => {
  await withBadge(h);
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini'); h.serveReviewer('grok-build');
  // Playbooks: Ask AIs → Second opinion opens the card with the entire conversation.
  await h.panel.bringToFront();
  await h.panel.click('#ask-open');
  await h.panel.waitForSelector('#ask-body [data-play="second"]');
  await shot(h.panel, 'a5-ask-ais-playbooks');
  await ui(h, () => { askUi.ctx = { surface: 'conversation', id: 'chatgpt', kind: 'chat' }; });
  await h.panel.click('#ask-body [data-play="second"]');
  await h.panel.waitForFunction(() => !document.querySelector('#crosscheck-float').hidden && rtUi.want === 'second' || rtUi.task === 'second');
  await h.read(A);
  await h.panel.waitForFunction(() => rtUi.run && rtUi.run.thread && rtUi.task === 'second');
  assert.equal(await ui(h, () => rtUi.ctx), 'all');
  await ui(h, () => rtCall('cancel', {}).then(() => rtRefresh()));
  // The badge: open it, take the suggestion, change the AI, open.
  await A.bringToFront(); await A.waitForTimeout(2300);
  await openBadge(h, A);
  await axClick(h, A, '独立意见');
  assert((await axNames(h, A, 'StaticText')).some((n) => n.includes('第 1 至 4 条')), 'the confirm step names the range');
  await axClick(h, A, 'Grok');
  assert((await axNames(h, A, 'button')).some((n) => n.includes('打开 Grok')), 'the button follows the choice');
  await shot(A, 'a5-badge-confirm-grok');
  assert.equal(h.context.pages().filter((p) => p.url().startsWith('https://grok.com')).length, 0, 'choosing an AI opens nothing');
  const opened = tabSoon(h);
  await axClick(h, A, '打开 Grok');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.length > 50, null, { timeout: 30000 });
  assert(B.url().startsWith('https://grok.com/'), B.url());
  await B.waitForTimeout(1800);
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(S4) && got.includes(ZH.second), got.slice(0, 200));
  assert.deepEqual([(await h.site(A)).sends, (await h.site(B)).sends], [0, 0]);
}, { fresh: true });

// ---------------------------------------------------------------- B · the suggestion can be changed
add('B1', 'fact check: the suggested AI is marked, another is one tap away, and only the chosen one opens', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini'); h.serveReviewer('grok-build');
  await h.worker.evaluate(() => chrome.storage.local.set({ agents: { gemini: { id: 'gemini', scraped_at: Date.now(), limits: [{ label: 'Weekly', percent_left: 88 }] },
    'grok-build': { id: 'grok-build', scraped_at: Date.now(), limits: [{ label: 'Weekly (SuperGrok)', percent_left: 41 }] } } }));
  await task(h, A, 'fact');
  await h.panel.waitForFunction(() => rtUi.target === 'gemini' && rtFrozen(), null, { timeout: 15000 });
  assert(await h.panel.locator('#rt-to-gemini .rt-tag').count() === 1, 'Gemini is the suggestion, and says so');
  assert.equal(await h.panel.locator('#rt-target .rt-chip').count(), 7, 'every other AI is on the card, not behind a menu');
  await shot(h.panel, 'b1-fact-check-suggested');
  await h.choose('grok-build'); await frozen(h);
  assert.match(await h.panel.innerText('#rt-fill'), /Grok/);
  await shot(h.panel, 'b1-fact-check-changed-to-grok');
  const B = await h.fill('grok-build');
  assert(B.url().startsWith('https://grok.com/'), B.url());
  const got = await model(h, B);
  assert(got.includes(C3) && got.includes(S4) && got.includes('【原问题】') && got.includes('【原答】'), 'the question and the answer it belongs to');
  assert.equal(h.context.pages().filter((p) => p.url().startsWith('https://gemini.google.com')).length, 0, 'the suggestion was not opened behind the user');
});
add('B1', 'the other way round: from Grok, choose Gemini', async (h) => {
  const A = await source(h, 'grok-build', FOUR); h.serveReviewer('gemini'); h.serveReviewer('claude-chat');
  await task(h, A, 'fact'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  assert(B.url().startsWith('https://gemini.google.com/'), B.url());
  assert((await model(h, B)).includes(S4));
});
add('B2', 'code review from Codex: coding agents first, Claude Code instead of the suggestion, the session and its links', async (h) => {
  const work = [{ role: 'user', text: 'Fix the token expiry check and open a PR. TASK-7' }, { role: 'assistant', html: '<p>Done. Tests pass. https://github.com/demo/example/pull/214 CLAIM-8</p>' }];
  const A = await source(h, 'codex', work); h.serveReviewer('claude-code'); h.serveReviewer('cursor');
  await task(h, A, 'code');
  const order = await ui(h, () => [...document.querySelectorAll('#rt-target .rt-chip')].map((b) => b.dataset.id));
  assert.deepEqual(order.slice(0, 3).sort(), ['claude-code', 'cursor', 'grok-build-code'], 'coding agents come first');
  await h.choose('claude-code'); await frozen(h);
  const B = await h.fill('claude-code');
  assert(B.url().startsWith('https://claude.ai/code'), B.url());
  const got = await model(h, B);
  assert(got.includes('TASK-7') && got.includes('CLAIM-8') && got.includes('github.com/demo/example/pull/214') && got.includes(ZH.code), got.slice(-200));
  assert(got.includes('我会把 diff 贴给你'), 'no assumption that the reviewer can open the link');
  assert.equal((await h.site(B)).sends, 0, 'a coding agent is never sent to');
});
add('B3', 'quota unknown everywhere, and a target the browser has taken away: no silent replacement', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini');
  await task(h, A, 'second');
  assert((await h.panel.innerText('#rt-to-gemini')).includes('—'), 'unknown quota is shown as unknown');
  await h.choose('gemini'); await frozen(h);
  await h.worker.evaluate(() => { self.realAllowed = rtSiteAllowed; rtSiteAllowed = async (origin) => !origin.includes('gemini'); });
  await h.panel.click('#rt-fill');
  await h.panel.waitForFunction(() => !rtUi.busy && rtUi.run && rtUi.run.reasonCode === 'site_access_denied', null, { timeout: 15000 });
  assert.equal(await ui(h, () => rtUi.target), 'gemini', 'the choice is not swapped for another AI');
  assert.equal(h.context.pages().filter((p) => p !== A && /^https:/.test(p.url())).length, 0, 'nothing was opened');
  await h.worker.evaluate(() => { rtSiteAllowed = self.realAllowed; delete self.realAllowed; });
}, { fresh: true });

// ---------------------------------------------------------------- C · continue, and bring back
add('C1', 'the first AI is out of quota: Continue elsewhere still works, without asking it anything', async (h) => {
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await h.worker.evaluate(() => chrome.storage.local.set({ agents: { 'claude-code': { id: 'claude-code', scraped_at: Date.now(), limits: [{ label: 'Weekly (All models)', percent_left: 0 }] },
    gemini: { id: 'gemini', scraped_at: Date.now(), limits: [{ label: 'Weekly', percent_left: 64 }] } } }));
  await task(h, A, 'cont');
  await h.panel.waitForFunction(() => rtUi.target === 'gemini' && rtFrozen(), null, { timeout: 15000 });
  const B = await h.fill('gemini');
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(C3) && got.includes(S4) && got.includes(ZH.cont), 'the work done, the decisions and the next step travel');
  const a = await h.site(A);
  assert.deepEqual([a.sends, a.writes], [0, 0], 'nothing was asked of the AI that has no quota left');
});
add('C1', 'low quota on the page: the badge puts Continue elsewhere first, names the reason, and moves the whole conversation', async (h) => {
  await withBadge(h);
  await h.worker.evaluate(() => chrome.storage.local.set({ agents: { 'claude-code': { id: 'claude-code', scraped_at: Date.now(), limits: [{ label: 'Weekly (All models)', percent_left: 6 }] },
    gemini: { id: 'gemini', scraped_at: Date.now(), limits: [{ label: 'Weekly', percent_left: 64 }] } } }));
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await A.bringToFront(); await A.waitForTimeout(2300);
  await openBadge(h, A);
  await A.waitForTimeout(400);
  const rows = (await axNames(h, A, 'button')).filter((n) => /换个 AI 继续|核查事实|反方挑战|独立意见/.test(n));
  assert(rows[0] && rows[0].includes('换个 AI 继续'), 'first of the suggestions: ' + JSON.stringify(rows));
  assert(rows[0].includes('6%') && rows[0].includes('Gemini'), 'the reason is on the row: ' + rows[0]);
  await shot(A, 'c1-low-quota-badge');
  await axClick(h, A, '换个 AI 继续');
  assert((await axNames(h, A, 'button')).some((n) => n.includes('打开 Gemini')), 'the AI with quota left is offered, and can be changed');
  const opened = tabSoon(h);
  await axClick(h, A, '打开 Gemini');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.length > 50, null, { timeout: 30000 });
  assert(B.url().startsWith('https://gemini.google.com/'), B.url());
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(C3) && got.includes(S4) && got.includes(ZH.cont) && !got.includes(L51), got.slice(0, 200));
  assert.deepEqual([(await h.site(A)).sends, (await h.site(A)).writes, (await h.site(B)).sends], [0, 0, 0], 'nothing asked of the AI that is nearly out; nothing sent for the user');
}, { fresh: true });
add('C2', 'two tasks cross: one tap under a reply brings that reply, and only it, to its own conversation', async (h) => {
  await withBadge(h);
  const A1 = await source(h, 'chatgpt', FOUR, { key: 'a1a1a1a1a1a1', title: 'first chat' });
  const A2 = await source(h, 'claude-chat', [{ role: 'user', text: 'Other topic OTHER-1' }, { role: 'assistant', html: '<p>Other answer OTHER-2</p>' }], { key: 'a2a2a2a2a2a2', title: 'second chat' });
  h.serveReviewer('gemini', { reply: ['<p>Gemini view. GEM-BACK</p>'] }); h.serveReviewer('grok-build', { reply: ['<p>Grok view. GROK-BACK</p>'] });
  await task(h, A1, 'second'); await h.choose('gemini'); await frozen(h);
  const B1 = await h.fill('gemini');
  // The first task only waits; the second starts next to it.
  await h.panel.bringToFront();
  await h.panel.click('#rt-park');
  await h.panel.waitForFunction(() => !rtUi.run && !rtUi.busy);
  await task(h, A2, 'cont'); await h.choose('grok-build'); await frozen(h);
  const B2 = await h.fill('grok-build');
  assert.equal((await ui(h, () => rtCall('aside'))).tasks.length, 1, 'one task waits aside');
  // Replies arrive in the other order.
  await h.send(B2); await answered(B2);
  await h.send(B1); await answered(B1);
  await B1.bringToFront();
  // Bring the end of the reply on screen: the button sits under it there.
  await B1.evaluate(() => { const all = [...document.querySelectorAll('p')].filter((p) => p.textContent.includes('GEM-BACK')); const el = all[all.length - 1]; if (el) el.scrollIntoView({ block: 'center' }); });
  await B1.waitForTimeout(2600);
  await shot(B1, 'c2-bring-back-button');
  await axClick(h, B1, '带回 ChatGPT');
  await A1.waitForFunction(() => window.site && site.model.includes('GEM-BACK'), null, { timeout: 20000 }).catch(async () => { throw new Error('not brought back: ' + JSON.stringify({ phase: await h.phase(), reason: await h.reason(), aside: (await ui(h, () => rtCall('aside'))).tasks.length, says: (await axNames(h, B1, 'StaticText')).slice(-6) })); });
  const back = await model(h, A1);
  assert(back.includes('GEM-BACK') && !back.includes('GROK-BACK') && !back.includes(A73) && !back.includes('=== 对话开始'), 'the reply and a short request; the conversation is not sent round again');
  assert(back.includes('独立第二意见'), 'the request suits a second opinion');
  assert.deepEqual([(await h.site(A1)).sends, (await model(h, A2))], [0, ''], 'not sent, and the other conversation is untouched');
  await shot(A1, 'c2-brought-back-draft');
  // The other one, into a chat that already holds a draft: left as it is.
  await A2.evaluate(() => site.type('my own unsent draft KEEP-ME'));
  await B2.bringToFront(); await B2.waitForTimeout(2600);
  await axClick(h, B2, '带回 Claude');
  await B2.waitForTimeout(2500);
  assert.equal(await model(h, A2), 'my own unsent draft KEEP-ME', 'an existing draft is never overwritten');
  assert((await axNames(h, B2, 'StaticText')).some((n) => n.includes('未发送的草稿')), 'the page says why, where the tap was');
  assert((await axNames(h, B2, 'button')).some((n) => n.includes('复制这条回复')), 'and offers the reply to copy');
  await shot(B2, 'c2-bring-back-blocked-by-draft');
  // With the draft out of the way the same tap works.
  await A2.evaluate(() => site.type(''));
  await axClick(h, B2, '带回 Claude');
  await A2.waitForFunction(() => window.site && site.model.includes('GROK-BACK'), null, { timeout: 30000 });
  assert((await model(h, A2)).includes('接着完成的工作') && !(await model(h, A2)).includes('GEM-BACK'));
  await h.until('both temporary records are gone', async () => !Object.keys(await h.session()).some((k) => /roundtrip/.test(k)), 15000);
}, { fresh: true });
add('C2', 'the reply is still being written: bring back writes nothing, says so, and works once it has finished', async (h) => {
  await withBadge(h);
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini', { reply: ['<p>Half a view. STREAM-7</p>'] });
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B);
  await B.evaluate(() => site.stop(true));
  await B.bringToFront(); await B.waitForTimeout(2600);
  assert(!(await axNames(h, B, 'button')).some((n) => n.includes('带回 ChatGPT')), 'bring back is not offered for half a reply');
  assert.deepEqual([(await h.site(A)).writes, (await model(h, A)), await h.phase()], [0, '', 'waiting'], 'nothing reaches the first conversation while the reply is unfinished');
  await B.evaluate(() => site.stop(false));
  await B.waitForTimeout(2600);
  await axClick(h, B, '带回 ChatGPT');
  await A.waitForFunction(() => window.site && site.model.includes('STREAM-7'), null, { timeout: 20000 });
  assert.equal((await h.site(A)).sends, 0);
}, { fresh: true });
add('C2', 'the original chat moved on to another conversation: nothing is written there', async (h) => {
  await withBadge(h);
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B);
  await A.evaluate(() => history.pushState({}, '', '/c/7c1f0a52-33de-4b7e-9a10-ffffffffffff'));
  await B.bringToFront(); await B.waitForTimeout(2600);
  await axClick(h, B, '带回 ChatGPT');
  await B.waitForTimeout(2500);
  assert.equal(await model(h, A), '', 'the page that is no longer that conversation gets nothing');
  assert((await axNames(h, B, 'StaticText')).some((n) => n.includes('没有写入')));
  assert.equal(await h.phase(), 'deciding', 'the reply is kept with the task, to copy by hand');
}, { fresh: true });
add('C2', 'the branch changed (an edited message): the way back closes instead of writing to the wrong thread', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B); await h.collect();
  await A.evaluate(() => { document.querySelector('#log .whitespace-pre-wrap').textContent = 'A different first message EDITED-0'; });
  await h.panel.click('#rt-return-fill'); await h.settled();
  assert.equal(await h.reason(), 'source_changed');
  assert.equal(await model(h, A), '');
});

// ---------------------------------------------------------------- R · found in review
// A page whose beginning is only there while it is scrolled to the top.
//   load:   earlier messages appear at the top and stay
//   unload: they are dropped again as soon as the page is scrolled away
//   nested: the list is at its own top; the box around it is scrolled, and loads at its top
//   resist: as nested, but the box around it cannot be brought to its top
//   slow:   a "loading" bar shows at the top for two seconds before they appear
//   stuck:  the "loading" bar never goes away and nothing arrives
async function lazy(A, kind) {
  await A.evaluate((kind) => {
    const log = document.querySelector('#log'), main = document.querySelector('main');
    const early = [...log.children].slice(0, 2);
    early.forEach((el) => el.remove());
    const fill = document.createElement('div'); fill.style.height = '1600px';
    window.lazy = { loads: 0 };
    const show = () => { if (!early[0].isConnected) { log.prepend(...early); window.lazy.loads += 1; } };
    main.style.cssText = 'display:block;height:320px;overflow:auto;flex:none;overflow-anchor:none';
    if (kind === 'slow' || kind === 'stuck') {
      log.append(fill);
      const bar = document.createElement('div'); bar.setAttribute('role', 'progressbar'); bar.style.cssText = 'height:6px;background:#888'; bar.hidden = true;
      log.prepend(bar);
      let asked = false;
      main.addEventListener('scroll', () => {
        if (main.scrollTop >= 20 || asked) return;
        asked = true; bar.hidden = false;
        if (kind === 'slow') setTimeout(() => { bar.remove(); show(); }, 2000);
      });
      main.scrollTop = main.scrollHeight;
    } else if (kind === 'load' || kind === 'unload') {
      log.append(fill);
      main.addEventListener('scroll', () => { if (main.scrollTop < 20) show(); else if (kind === 'unload') early.forEach((el) => el.remove()); });
      main.scrollTop = main.scrollHeight;
    } else {
      log.style.cssText = 'display:block;height:220px;overflow:auto';
      log.append(fill);
      const pad = document.createElement('div'); pad.style.height = '1500px'; main.append(pad);
      main.addEventListener('scroll', () => { if (kind === 'resist') { if (main.scrollTop < 200) main.scrollTop = 400; } else if (main.scrollTop < 20) show(); });
      main.scrollTop = 600;
    }
  }, kind);
  await A.waitForTimeout(150);
}
const cover = (h) => ui(h, () => ({ n: rtUi.run.thread.messages.length, start: rtUi.run.thread.coverage.start, why: rtUi.run.thread.coverage.why, first: rtUi.run.thread.messages[0].text.slice(0, 40) }));

for (const kind of ['load', 'unload', 'nested', 'slow']) add('R2', `earlier messages that load at the top (${kind}): read whole while the page is there, then the page is put back`, async (h) => {
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await lazy(A, kind);
  const before = await A.evaluate(() => document.querySelector('main').scrollTop);
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const c = await cover(h);
  assert.deepEqual([c.n, c.start], [4, 'reached'], JSON.stringify(c));
  assert(c.first.includes('We are naming'), 'the first message is the first of the conversation');
  assert(await A.evaluate(() => window.lazy.loads) >= 1);
  const after = await A.evaluate(() => document.querySelector('main').scrollTop);
  assert(after > 100 && Math.abs(after - before) < 400, `the page is back where it was: ${before} → ${after}`);
  const B = await h.fill('gemini');
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(S4) && !got.includes('更早的消息可能没有包含'), got.slice(0, 160));
}, { fresh: true });
add('R3', 'earlier messages are still said to be loading when the wait runs out: not called complete', async (h) => {
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await lazy(A, 'stuck');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const c = await cover(h);
  assert.deepEqual([c.n, c.start, c.why], [2, 'unverified', 'more_available'], JSON.stringify(c));
  assert(await h.panel.isVisible('#rt-coverage') && await h.panel.isDisabled('#rt-fill'));
  assert((await h.panel.innerText('#rt-coverage')).includes(await h.text('rtCov_more_available')));
}, { fresh: true });
add('R3', 'the list is at its top but the page around it cannot be brought to its top: not called complete, from the card or from the badge', async (h) => {
  await withBadge(h);
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await lazy(A, 'resist');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const c = await cover(h);
  assert.deepEqual([c.n, c.start, c.why], [2, 'unverified', 'not_at_top'], JSON.stringify(c));
  assert(await h.panel.isVisible('#rt-coverage') && await h.panel.isDisabled('#rt-fill'), 'nothing opens until the user accepts the part that was read');
  await ui(h, () => rtCall('cancel', {}).then(() => rtRefresh()));
  // The badge has no room for that decision: it hands over to the panel instead of opening.
  await A.bringToFront(); await A.waitForTimeout(2300);
  await openBadge(h, A);
  await axClick(h, A, '独立意见');
  await axClick(h, A, 'Gemini');
  const go = (await axNames(h, A, 'button')).find((n) => n.includes('Gemini') && /打开|发送/.test(n));
  await axClick(h, A, go);
  await A.waitForTimeout(3500);
  assert.equal(h.context.pages().filter((p) => p.url().startsWith('https://gemini.google.com')).length, 0, 'no page was opened on an unconfirmed range');
  assert.equal((await h.site(A)).writes, 0);
}, { fresh: true });
add('R4', 'bring back fails to take the waiting task in front once: the task is still there, and the next tap works', async (h) => {
  await withBadge(h);
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini', { reply: ['<p>Gemini view. KEEP-ME</p>'] });
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.panel.bringToFront();
  await h.panel.click('#rt-park');
  await h.panel.waitForFunction(() => !rtUi.run && !rtUi.busy);
  await h.send(B); await answered(B);
  // Taking the task back fails once, as when the browser's storage refuses a write.
  await h.worker.evaluate(() => { const real = rtRuntime.adopt; rtRuntime.adopt = async () => { rtRuntime.adopt = real; return { ok: false, reason: 'storage_failed' }; }; });
  await B.bringToFront(); await B.waitForTimeout(2600);
  await axClick(h, B, '带回 ChatGPT');
  await B.waitForTimeout(1500);
  assert.equal((await ui(h, () => rtCall('aside'))).tasks.length, 1, 'the waiting task was not lost');
  assert.equal(await model(h, A), '');
  await axClick(h, B, '带回 ChatGPT');
  await A.waitForFunction(() => window.site && site.model.includes('KEEP-ME'), null, { timeout: 20000 });
}, { fresh: true });
add('R7', 'a long reply to a whole-conversation task comes back in one tap; nothing is cut', async (h) => {
  await withBadge(h);
  const long = 'Long view. ' + 'detail '.repeat(1400) + 'LONG-END-9';
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini', { reply: [`<p>${long}</p>`] });
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B);
  await B.bringToFront();
  await B.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await B.waitForTimeout(2600);
  await axClick(h, B, '带回 ChatGPT');
  await A.waitForFunction(() => window.site && site.model.includes('LONG-END-9'), null, { timeout: 20000 }).catch(async () => { throw new Error('not brought back: ' + JSON.stringify({ phase: await h.phase(), reason: await h.reason() })); });
  const back = await model(h, A);
  assert(back.length > 9000 && back.includes('Long view.') && !back.includes(A73), 'the whole reply, and only the reply');
  assert.equal((await h.site(A)).sends, 0);
}, { fresh: true });
for (const [name, cfg, keep] of [['a draft already in the box', { draft: 'MY-DRAFT-77' }, 'MY-DRAFT-77'], ['a draft the site puts back when its box is focused', { restoreOnFocus: 'RESTORED-88' }, 'RESTORED-88']]) {
  add('R6', `the usage audit opens a chat that has ${name}: nothing is written over it`, async (h) => {
    h.serveReviewer('chatgpt', cfg);
    await h.panel.bringToFront();
    await h.panel.click('#insights-open');
    await h.panel.waitForSelector('#ins-audit');
    await h.panel.click('#ins-scope-7');
    await h.panel.click('#ins-who-chatgpt');
    const opened = tabSoon(h);
    await h.panel.click('#ins-prepare');
    const B = await opened;
    await B.waitForFunction(() => window.site, null, { timeout: 20000 });
    await B.waitForTimeout(5000);
    const got = await model(h, B);
    assert.equal(got, keep, 'the draft is as it was: ' + got.slice(0, 80));
    assert.equal((await h.site(B)).sends, 0);
    assert(((await h.local()).featureLogs || []).some((e) => e.event === 'fill_result' && e.outcome === 'draft_kept'), 'and the outcome is recorded as such');
    // The card says so for that chat, with the activity record switched off too, and offers to try again.
    await h.panel.bringToFront();
    await h.panel.waitForSelector('#ins-job-chatgpt[data-state="draft_kept"]', { timeout: 15000 });
    assert.equal(await h.panel.innerText('#ins-job-chatgpt span'), await ui(h, () => insT('st_draft_kept')));
    assert.equal(await h.panel.innerText('#ins-note'), await ui(h, () => insT('kept')));
    await h.worker.evaluate(() => chrome.storage.local.set({ featureLogOff: true }));
    h.serveReviewer('chatgpt', {});
    const again = tabSoon(h);
    await h.panel.click('#ins-retry-chatgpt');
    const C = await again;
    await C.waitForFunction(() => window.site && site.model.includes('等我确认'), null, { timeout: 20000 });
    await h.panel.bringToFront();
    await h.panel.waitForSelector('#ins-job-chatgpt[data-state="filled"]', { timeout: 15000 });
    assert.equal(await h.panel.locator('#ins-status .ins-job').count(), 1, 'the same row, now filled');
    assert.equal(await model(h, B), keep, 'and the first chat still has its draft');
    assert.deepEqual([(await h.site(C)).sends, (await h.site(B)).sends], [0, 0]);
  }, { fresh: true });
}
add('R10', 'an editor that only takes a paste gets a Dispatch prompt whole', async (h) => {
  h.serveReviewer('cursor');
  await h.panel.bringToFront();
  const text = 'PASTE-ME first line\nsecond line 第二行';
  const opened = tabSoon(h);
  await ui(h, (t) => new Promise((done) => chrome.runtime.sendMessage({ type: 'reviewOpen', job: makeDispatchJob(dispatchById('cursor'), t, '', false, false) }, () => done())), text);
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.includes('PASTE-ME'), null, { timeout: 20000 }).catch(async () => { throw new Error('not filled: ' + JSON.stringify(await B.evaluate(() => (window.site ? { model: site.model, writes: site.writes } : null)))); });
  assert.equal(canon(await model(h, B)), canon(text));
  assert.equal((await h.site(B)).sends, 0);
}, { fresh: true });

add('R2', 'from the badge at the bottom of a long page: no warning for being scrolled, the whole conversation goes', async (h) => {
  await withBadge(h);
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini');
  await lazy(A, 'load');
  await A.bringToFront(); await A.waitForTimeout(2300);
  await openBadge(h, A);
  await axClick(h, A, '独立意见');
  await axClick(h, A, 'Gemini');
  const names = await axNames(h, A, 'button');
  assert(names.some((n) => n === '打开 Gemini' || n.includes('打开 Gemini')) && !names.some((n) => n.includes('发送已加载的部分')), 'being scrolled down is not a reason to warn: ' + JSON.stringify(names.filter((n) => n.includes('Gemini'))));
  assert(!(await axNames(h, A, 'StaticText')).some((n) => n.includes('更早的消息可能没有加载')));
  const opened = tabSoon(h);
  await axClick(h, A, '打开 Gemini');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.length > 50, null, { timeout: 30000 });
  const got = await model(h, B);
  assert(got.includes(A73) && got.includes(B94) && got.includes(S4) && got.includes('第 1 至 4 条') && !got.includes('更早的消息可能没有包含'), got.slice(0, 200));
  assert.deepEqual([(await h.site(A)).sends, (await h.site(A)).writes], [0, 0]);
}, { fresh: true });
add('R9', 'bring back to a conversation whose beginning is only on the page while it is scrolled to the top', async (h) => {
  await withBadge(h);
  const A = await source(h, 'claude-chat', FOUR); h.serveReviewer('gemini', { reply: ['<p>Gemini view. TOP-BACK-5</p>'] });
  await lazy(A, 'unload');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  assert.deepEqual([(await cover(h)).n, (await cover(h)).start], [4, 'reached']);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B);
  assert.equal(await A.evaluate(() => document.querySelectorAll('#log .turn').length), 2, 'the page has dropped its beginning again');
  const where = await A.evaluate(() => document.querySelector('main').scrollTop);
  await B.bringToFront(); await B.waitForTimeout(2600);
  await axClick(h, B, '带回 Claude');
  await A.waitForFunction(() => window.site && site.model.includes('TOP-BACK-5'), null, { timeout: 25000 }).catch(async () => { throw new Error('not brought back: ' + JSON.stringify({ phase: await h.phase(), reason: await h.reason() })); });
  assert.equal((await h.site(A)).sends, 0);
  // The page goes back once the write has been read back and confirmed.
  await A.waitForFunction(() => document.querySelector('main').scrollTop > 100, null, { timeout: 8000 }).catch(() => {});
  const after = await A.evaluate(() => document.querySelector('main').scrollTop);
  assert(Math.abs(after - where) < 400, `the page is back where it was: ${where} → ${after}`);
  // A beginning that really changed is still refused: the first message is edited, then the same again.
  h.serveReviewer('gemini', { reply: ['<p>Second view. NOT-BACK-6</p>'] });
  await h.panel.bringToFront();
  if (await h.panel.isVisible('#rt-again')) await h.panel.click('#rt-again');
  await A.evaluate(() => { site.type(''); });
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B2 = await h.fill('gemini');
  await h.send(B2); await answered(B2);
  await A.evaluate(() => { const main = document.querySelector('main'); main.scrollTop = 0; });
  await A.waitForTimeout(200);
  await A.evaluate(() => { document.querySelector('#log .turn p').textContent = 'A different first message now.'; const main = document.querySelector('main'); main.scrollTop = main.scrollHeight; });
  await A.waitForTimeout(200);
  await B2.bringToFront(); await B2.waitForTimeout(2600);
  await axClick(h, B2, '带回 Claude');
  await B2.waitForTimeout(4000);
  assert.equal(await model(h, A), '', 'nothing is written into a conversation whose beginning is no longer what was read');
}, { fresh: true });
add('R4', 'four tasks are already waiting: a fifth is refused with the reason, and none of the four is pushed out', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini'); h.serveReviewer('grok-build');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  await h.fill('gemini');
  await h.panel.bringToFront();
  await h.panel.click('#rt-park');
  await h.panel.waitForFunction(() => !rtUi.run && !rtUi.busy);
  // Three more of the same shape, so the list is full.
  const ids = await h.worker.evaluate(async () => {
    const [first] = await rtParked();
    for (let i = 0; i < 3; i++) await rtParkAdd(Object.assign({}, first, { runId: crypto.randomUUID() }));
    return (await rtParked()).map((r) => r.runId);
  });
  assert.equal(ids.length, 4);
  assert.equal(await h.worker.evaluate(async () => { const [first] = await rtParked(); return rtParkAdd(Object.assign({}, first, { runId: crypto.randomUUID() })); }), false, 'the list does not take a fifth');
  // A real fifth: it reaches "waiting", and cannot be set aside.
  await task(h, A, 'cont'); await h.choose('grok-build'); await frozen(h);
  assert.equal(await h.phase(), 'preview');
  await h.fill('grok-build');
  await h.panel.bringToFront();
  await h.panel.click('#rt-park');
  await h.panel.waitForFunction(() => !rtUi.busy && !!rtUi.note);
  assert.equal(await h.note(), await h.text('rtR_aside_full'));
  assert.equal(await h.phase(), 'waiting', 'it stays in front');
  assert.deepEqual(await h.worker.evaluate(async () => (await rtParked()).map((r) => r.runId)), ids, 'the four that were waiting are all still there, in order');
}, { fresh: true });
add('R8', 'this extension’s own script inside a web page cannot have tabs opened, read or closed, or a refresh started', async (h) => {
  const A = await source(h, 'chatgpt', FOUR);
  await A.bringToFront(); await A.waitForTimeout(1200);
  const cdp = await h.context.newCDPSession(A);
  const worlds = [];
  cdp.on('Runtime.executionContextCreated', (e) => worlds.push(e.context));
  await cdp.send('Runtime.enable');
  await A.waitForTimeout(300);
  const mine = worlds.filter((c) => c.auxData && c.auxData.type === 'isolated' && String(c.origin || '').startsWith('chrome-extension://'));
  assert(mine.length >= 1, 'the content script’s world was found: ' + JSON.stringify(worlds.map((c) => [c.name, c.origin, c.auxData && c.auxData.type])));
  const ask = async (msg) => {
    const res = await cdp.send('Runtime.evaluate', { contextId: mine[0].id, awaitPromise: true, returnByValue: true,
      expression: `new Promise((done) => { try { chrome.runtime.sendMessage(${JSON.stringify(msg)}, (r) => { void chrome.runtime.lastError; done(r === undefined ? null : r); }); } catch (e) { done({ threw: String(e) }); } setTimeout(() => done({ silent: true }), 3000); })` });
    return res.result.value;
  };
  const tabId = await h.tabOf(A);
  const before = h.context.pages().length;
  const job = { url: 'https://gemini.google.com/app', fill: 'script', prompt: 'FROM-A-PAGE', send: true, agentId: 'gemini' };
  for (const msg of [{ type: 'dispatchOpen', jobs: [job] }, { type: 'reviewOpen', job }, { type: 'captureConversation', tabId }, { type: 'dispatchCloseTabs', tabIds: [tabId] },
    { type: 'dispatchFocus', tabId }, { type: 'refreshAll' }, { type: 'clearFeatureLogs' }]) {
    assert.deepEqual(await ask(msg), { ok: false, reason: 'not_allowed' }, msg.type);
  }
  await A.waitForTimeout(800);
  assert.equal(h.context.pages().length, before, 'no tab was opened or closed');
  assert(!A.isClosed());
  // What the badge does ask for still works from there.
  const fine = await ask({ type: 'featureLog', event: 'float_menu_open' });
  assert(fine === null || fine.silent || fine.ok !== false, JSON.stringify(fine));
  // And the side panel still can.
  await h.panel.bringToFront();
  const read = await ui(h, (id) => new Promise((done) => chrome.runtime.sendMessage({ type: 'captureConversation', tabId: id }, done)), tabId);
  assert(read && read.reason !== 'not_allowed', JSON.stringify(read).slice(0, 120));
  await cdp.detach();
}, { fresh: true });
add('R11', 'usage audit with custom dates: a bad range prepares nothing; a good one is in the prompt, both days included', async (h) => {
  await h.panel.bringToFront();
  await h.panel.click('#insights-open');
  await h.panel.waitForSelector('#ins-audit');
  await h.panel.click('#ins-scope-custom');
  await h.panel.waitForSelector('#ins-from');
  await h.panel.click('#ins-who-chatgpt');
  const day = (back) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  assert.equal(await h.panel.inputValue('#ins-to'), day(0), 'starts from the past seven days');
  assert.equal(await h.panel.getAttribute('#ins-to', 'max'), day(0));
  const set = async (id, v) => { await h.panel.fill(id, v); await h.panel.dispatchEvent(id, 'change'); await h.panel.waitForTimeout(80); };
  await set('#ins-from', day(2)); await set('#ins-to', day(5));
  assert(await h.panel.isVisible('#ins-need-dates') && await h.panel.isDisabled('#ins-prepare') && await h.panel.isDisabled('#ins-copy'), 'start after end: nothing can be prepared or copied');
  assert.equal(await ui(h, () => insAuditText()), '');
  await set('#ins-to', '');
  assert(await h.panel.isVisible('#ins-need-dates') && await h.panel.isDisabled('#ins-prepare'));
  await set('#ins-from', day(9)); await set('#ins-to', day(3));
  assert(await h.panel.isHidden('#ins-need-dates').catch(() => true) && !(await h.panel.isDisabled('#ins-prepare')));
  const text = await ui(h, () => insAuditText());
  assert(text.includes(`从 ${day(9)} 到 ${day(3)}`) && text.includes('含首尾两天') && text.includes('等我确认'), text.slice(0, 120));
  await shot(h.panel, 'r11-audit-custom-dates');
  for (const [lang, width] of [['en', 320], ['fr', 320], ['zh', 320]]) {
    await h.worker.evaluate((l) => chrome.storage.local.set({ uiLang: l }), lang);
    await h.panel.waitForFunction((l) => document.documentElement.lang.startsWith(l), lang);
    await h.panel.setViewportSize({ width, height: 760 });
    const bad = await h.panel.evaluate(() => [...document.querySelectorAll('#ins-audit *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1); }).map((el) => el.id || el.className || el.tagName));
    assert.deepEqual(bad, [], `${lang} ${width}`);
  }
}, { fresh: true });

// ---------------------------------------------------------------- D · the shell, Playbooks, Insights, what is kept
add('D1', 'the panel opens on Quotas; Ask AIs and Insights are one tap; Share and logs still work', async (h) => {
  await h.panel.bringToFront();
  assert(await h.panel.isVisible('#grid') && await h.panel.isHidden('#ask-sheet') && await h.panel.isHidden('#insights-view') && await h.panel.isHidden('#dispatch-float'), 'quota cards first, no task form open');
  assert.deepEqual(await ui(h, () => [...document.querySelectorAll('#footer-actions button')].map((b) => b.id)), ['nav-quotas', 'ask-open', 'insights-open']);
  await shot(h.panel, 'd1-quotas-home');
  await h.panel.click('#share'); await h.panel.waitForSelector('#share-card'); await h.panel.keyboard.press('Escape');
  await h.panel.click('#logs'); await h.panel.click('#logs-close');
  await h.panel.click('#ask-open'); assert(await h.panel.isVisible('#ask-sheet'));
  await h.panel.click('#insights-open'); assert(await h.panel.isVisible('#insights-view') && await h.panel.isHidden('#ask-sheet'), 'one sheet at a time');
  await h.panel.keyboard.press('Escape'); assert(await h.panel.isHidden('#insights-view'));
});
add('D1', 'the new surfaces fit: three languages, light and dark, 320 to 600 wide, labels in the saved language from the first paint', async (h) => {
  const A = await source(h, 'chatgpt', TALK); h.serveReviewer('gemini');
  const fits = (root) => h.panel.evaluate((sel) => [...document.querySelectorAll(sel + ' *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width && (r.left < -1 || r.right > innerWidth + 1 || (el.matches('button,p,h2,h3,b,span,label') && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline'));
  }).map((el) => el.id || el.className || el.tagName), root);
  const stray = async (root) => (await h.panel.innerText(root)).match(/\brt[A-Z]\w+|\{\w+\}|\bnull\b|undefined|NaN/);
  const NAV = { zh: ['额度', '问 AI', '洞察'], en: ['Quotas', 'Ask AIs', 'Insights'], fr: ['Quotas', 'Demander aux IA', 'Insights'] };
  const each = async (name, root, open) => {
    for (const lang of ['zh', 'en', 'fr']) for (const theme of ['light', 'dark']) {
      await h.worker.evaluate((p) => chrome.storage.local.set(p), { uiLang: lang, uiTheme: theme });
      await h.panel.waitForFunction(([l, x]) => document.documentElement.lang.startsWith(l) && document.documentElement.dataset.theme === x, [lang, theme]);
      await open();
      for (const width of [320, 360, 420, 600]) {
        await h.panel.setViewportSize({ width, height: 760 });
        assert.deepEqual(await fits(root), [], `${name} ${lang} ${theme} ${width}`);
        assert.deepEqual(await fits('#footer-actions'), [], `nav ${lang} ${width}`);
      }
      assert(!(await stray(root)), `${name} ${lang}: stray text ${await stray(root)}`);
      assert.deepEqual(await ui(h, () => [...document.querySelectorAll('#footer-actions button')].map((b) => b.textContent.trim())), NAV[lang]);
    }
  };
  await h.panel.bringToFront();
  await each('ask', '#ask-sheet', async () => { if (await h.panel.isHidden('#ask-sheet')) await h.panel.click('#ask-open'); await h.panel.waitForSelector('#ask-body [data-play="second"]'); });
  await ui(h, () => { askUi.form = { id: '', name: '', text: '' }; renderAsk(); });
  await each('ask form', '#ask-sheet', async () => {});
  await ui(h, () => { askUi.form = null; renderAsk(); });
  await each('insights', '#insights-view', async () => { if (await h.panel.isHidden('#insights-view')) await h.panel.click('#insights-open'); await h.panel.waitForSelector('#ins-grid'); });
  await h.panel.click('#nav-quotas');
  await task(h, A, 'second'); await frozen(h);
  await each('whole-conversation card', '#rt-card', async () => { await h.panel.waitForSelector('#rt-end'); });
  await h.panel.setViewportSize({ width: 320, height: 760 });
  await h.worker.evaluate(() => chrome.storage.local.set({ uiLang: 'en', uiTheme: 'dark' }));
  await h.panel.waitForFunction(() => document.documentElement.lang.startsWith('en') && document.documentElement.dataset.theme === 'dark');
  await shot(h.panel, 'd1-card-en-dark-320');
  // A panel opened later starts in the saved language, nav included.
  await h.worker.evaluate(() => chrome.storage.local.set({ uiLang: 'fr', uiTheme: 'light' }));
  const again = await h.context.newPage();
  await again.goto(h.panel.url());
  await again.waitForFunction(() => document.documentElement.lang.startsWith('fr'));
  await again.waitForTimeout(300);
  assert.deepEqual(await again.evaluate(() => [...document.querySelectorAll('#footer-actions button')].map((b) => b.textContent.trim())), NAV.fr);
  await again.close();
}, { fresh: true });
add('D1', 'Playbooks: search, pin three at most, save, edit and delete a prompt of my own; a saved prompt opens Dispatch with it', async (h) => {
  await h.panel.bringToFront();
  await h.panel.click('#ask-open');
  await h.panel.fill('#ask-q', '反方');
  assert.deepEqual(await ui(h, () => [...document.querySelectorAll('#ask-body [data-play]')].map((b) => b.dataset.play)), ['vs']);
  await h.panel.fill('#ask-q', '');
  for (const id of ['fact', 'second', 'cont', 'vs']) await h.panel.click(`#ask-body [data-pin="${id}"]`);
  assert.deepEqual((await h.local()).askPins, ['second', 'cont', 'vs'], 'the fourth pin takes the place of the oldest');
  await h.panel.click('#ask-new');
  await h.panel.click('#ask-save');
  assert(await h.panel.isVisible('#ask-form'), 'an empty form is not saved');
  await h.panel.fill('#ask-name', '产品评审'); await h.panel.fill('#ask-text', '请从首次使用者的角度评估：TEMPLATE-5 ');
  await h.panel.click('#ask-save');
  const mine = (await h.local()).askCustom;
  assert.equal(mine.length, 1); assert.deepEqual(Object.keys(mine[0]).sort(), ['id', 'name', 'text'], 'only what was typed into the form is kept');
  await h.panel.click(`#ask-body [data-edit="${mine[0].id}"]`);
  await h.panel.fill('#ask-name', '产品评审 v2'); await h.panel.click('#ask-save');
  assert.equal((await h.local()).askCustom[0].name, '产品评审 v2');
  await shot(h.panel, 'd1-playbooks-custom-and-pins');
  await h.panel.click(`#ask-body [data-play="${mine[0].id}"]`);
  await h.panel.waitForSelector('#dispatch-float:not([hidden])');
  assert((await h.panel.inputValue('#dispatch-prompt')).startsWith('请从首次使用者的角度评估：TEMPLATE-5'));
  assert(await h.panel.isVisible('#dispatch-kind') && await h.panel.isVisible('#dispatch-chips') && await h.panel.isVisible('#dispatch-send') && await h.panel.isVisible('#dispatch-tile'), 'Dispatch keeps Chat / Code, several targets, tiling and its own auto-send');
  await h.panel.click('#dispatch-close');
  await h.panel.click('#ask-open');
  await h.panel.click(`#ask-body [data-del="${mine[0].id}"]`);
  assert.deepEqual((await h.local()).askCustom, []);
}, { fresh: true });
add('D1', 'Insights: actions by day and by hour, by platform; a task is counted once; days without a record are not zero', async (h) => {
  const now = Date.now(), day = 86400000;
  const at = (d, hh, mm) => { const x = new Date(now - d * day); x.setHours(hh, mm, 0, 0); return x.getTime(); };
  const logs = [
    { timestamp: at(0, 9, 5), event: 'ask_prefilled', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'prefilled', eid: 'r1:prefilled' },
    { timestamp: at(0, 9, 40), event: 'ask_reply', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'reply', eid: 'r1:reply' },
    { timestamp: at(0, 9, 41), event: 'ask_returned', task: 'second', source: 'chatgpt', reviewer: 'gemini', stage: 'returned', eid: 'r1:returned' },
    { timestamp: at(0, 14, 2), event: 'dispatch_send', kind: 'chat', targets: ['gemini', 'grok-build'], count: 2, autoSend: false },
    { timestamp: at(3, 23, 50), event: 'ask_prefilled', task: 'fact', source: 'claude-chat', reviewer: 'grok-build', stage: 'prefilled', eid: 'r2:prefilled' },
    { timestamp: at(2, 0, 10), event: 'ask_prefilled', task: 'cont', source: 'claude-chat', reviewer: 'gemini', stage: 'prefilled', eid: 'r3:prefilled' },
    { timestamp: at(1, 8, 0), event: 'float_menu_open' },
  ];
  await h.worker.evaluate((l) => chrome.storage.local.set({ featureLogs: l }), logs);
  await h.panel.bringToFront();
  await h.panel.click('#insights-open');
  await h.panel.waitForSelector('#ins-grid');
  const key = (d) => { const x = new Date(now - d * day); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const n = (d) => ui(h, (k) => document.querySelector(`#ins-grid [data-day="${k}"]`).dataset.n, key(d));
  assert.deepEqual([await n(0), await n(1), await n(2), await n(3)], ['2', '0', '1', '1'], 'two actions today (reply and return are steps of the first), midnight edges land on their own day, other events are not actions');
  assert.equal(await ui(h, () => document.querySelectorAll('#ins-grid .ins-sq.na').length > 0), true, 'days the log does not reach are marked, not zero');
  assert.equal(await ui(h, () => document.querySelector('#ins-grid .ins-sq.na').dataset.n), '');
  assert.equal(await ui(h, () => document.querySelectorAll('#ins-list > div').length), 4, 'today lists its two actions and the two later steps');
  await shot(h.panel, 'd1-insights-days');
  await h.panel.click('#ins-hours');
  assert.equal(await ui(h, () => document.querySelector('#ins-hour-grid [data-hour="9"]').dataset.n), '1');
  assert.equal(await ui(h, () => document.querySelector('#ins-hour-grid [data-hour="14"]').dataset.n), '1');
  await h.panel.click('#ins-hour-grid [data-hour="14"]');
  assert.equal(await ui(h, () => document.querySelectorAll('#ins-list > div').length), 1);
  assert((await h.panel.innerText('#ins-list')).includes('Gemini') && (await h.panel.innerText('#ins-list')).includes('Grok'));
  await shot(h.panel, 'd1-insights-hours');
  await h.panel.click('#ins-days');
  await h.panel.selectOption('#ins-platform', 'grok-build');
  assert.deepEqual([await n(0), await n(2), await n(3)], ['1', '0', '1'], 'filtered by platform');
  await h.panel.selectOption('#ins-platform', '');
  assert(await h.panel.isVisible('#analytics-open'), 'the quota analytics page is still one button away');
  // No events at all: an empty state, not a grid of zeros pretending to be history.
  await h.panel.click('#ins-clear');
  await h.panel.waitForFunction(() => document.querySelector('#ins-list').innerText.length > 0 && !document.querySelector('#ins-list > div'));
  assert((await h.panel.innerText('#ins-list')).includes('还没有记录'));
}, { fresh: true });
add('D1', 'Usage audit and My contribution: a prompt to copy for this chat; a new chat, prefilled and not sent, for history', async (h) => {
  h.serveReviewer('chatgpt');
  await h.panel.bringToFront();
  await h.worker.evaluate(() => chrome.storage.local.set({ dispatchAutoSend: true }));
  await h.panel.click('#insights-open');
  await h.panel.waitForSelector('#ins-audit');
  await h.panel.click('#ins-scope-chat');
  assert(await h.panel.isHidden('#ins-prepare').catch(() => true), 'this chat: copy only, nothing is opened');
  let text = await ui(h, () => insAuditText());
  assert(text.includes('只依据这段对话里的内容') && text.includes('不要编造数量'));
  await h.panel.click('#ins-scope-7');
  await h.panel.click('#ins-focus-use'); await h.panel.click('#ins-focus-friction'); await h.panel.click('#ins-focus-repeat'); await h.panel.click('#ins-focus-output'); await h.panel.click('#ins-focus-next');
  assert(await h.panel.isVisible('#ins-need-focus') && await h.panel.isDisabled('#ins-copy'), 'at least one focus');
  await h.panel.click('#ins-focus-friction');
  text = await ui(h, () => insAuditText());
  assert(/从 \d{4}-\d{2}-\d{2} 到 \d{4}-\d{2}-\d{2}/.test(text) && text.includes('等我确认') && text.includes('卡住') && !text.includes('产出了可用的成果'), 'dates, confirmation first, only the chosen focus');
  await h.panel.click('#ins-who-chatgpt');
  await shot(h.panel, 'd1-usage-audit');
  const opened = tabSoon(h);
  await h.panel.click('#ins-prepare');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.includes('等我确认'), null, { timeout: 20000 }).catch(async () => { throw new Error('audit not filled: ' + B.url() + ' ' + JSON.stringify(h.requests.slice(-6)) + JSON.stringify(h.errors.slice(-4)) + ' ' + JSON.stringify(await B.evaluate(() => (window.site ? site.model.slice(0, 200) : document.title)))); });
  await B.waitForTimeout(2500);
  assert.equal((await h.site(B)).sends, 0, 'prefill only, even with Dispatch auto-send switched on');
  // The card says how that chat went, from what the page itself reported.
  await h.panel.bringToFront();
  await h.panel.waitForSelector('#ins-status [data-state="filled"]', { timeout: 15000 });
  assert.equal(await h.panel.locator('#ins-status .ins-job').count(), 1);
  assert(await h.panel.isHidden('[id^="ins-retry-"]').catch(() => true), 'a chat that was filled has nothing to retry');
  assert(await h.panel.isVisible('[id^="ins-view-"]'));
  const mine = await ui(h, () => askT('mine'));
  assert(mine.includes('引用我的原话') && mine.includes('未验证') && mine.includes('不要给出百分比'), 'my contribution: interventions, reasons, changes, unverified; no percentage');
}, { fresh: true });
add('D2', 'what is kept: ids and counts in the activity record, no text anywhere that outlives the task; recording can be switched off', async (h) => {
  const A = await source(h, 'chatgpt', FOUR); h.serveReviewer('gemini');
  await task(h, A, 'second'); await h.choose('gemini'); await frozen(h);
  const B = await h.fill('gemini');
  await h.send(B); await answered(B); await h.collect();
  await h.panel.click('#rt-return-fill'); await h.settled();
  assert.equal(await h.phase(), null, await h.reason());
  assert((await model(h, A)).includes(BACK));
  const local = JSON.stringify(await h.local());
  for (const mark of [A73, B94, C3, S4, BACK, 'Lumen']) assert(!local.includes(mark), `persistent storage holds no ${mark}`);
  assert.deepEqual(Object.keys(await h.session()).filter((k) => /roundtrip/.test(k)), [], 'the temporary record is gone once the task ends');
  const acts = ((await h.local()).featureLogs || []).filter((e) => /^ask_/.test(e.event));
  assert.deepEqual(acts.map((e) => e.event), ['ask_prefilled', 'ask_reply', 'ask_returned'], 'prepared, reply, brought back; each once');
  assert.deepEqual(Object.keys(acts[0]).sort(), ['chars', 'eid', 'event', 'messages', 'reviewer', 'source', 'stage', 'task', 'timestamp']);
  for (const u of h.requests) assert(!/ALPHA|BETA|%E5%AF%B9%E8%AF%9D/.test(u), 'no conversation text in any address: ' + u);
  // Switched off: nothing new is recorded.
  await h.worker.evaluate(() => chrome.storage.local.set({ featureLogOff: true }));
  await h.panel.click('#rt-again');
  await task(h, A, 'cont'); await h.choose('gemini'); await frozen(h);
  await h.panel.click('#rt-byhand'); await h.settled();
  assert.equal(((await h.local()).featureLogs || []).filter((e) => /^ask_/.test(e.event)).length, 3);
}, { fresh: true });
add('D2', 'the package: no handoff material, no sample data, the same permissions', async () => {
  const m = JSON.parse(readFileSync('manifest.json', 'utf8'));
  assert.deepEqual(m.permissions, ['storage', 'tabs', 'sidePanel', 'alarms', 'notifications']);
  for (const f of ['ask-panel.js', 'insights-panel.js', 'float.js', 'roundtrip-panel.js', 'roundtrip-workflow.js', 'popup.html']) {
    const code = readFileSync(f, 'utf8');
    for (const bad of ['Lumen', 'ALPHA-73', 'Option E', 'demo/example', 'invented data', 'TP-UX43', 'V4.3 preview']) assert(!code.includes(bad), `${f} carries ${bad}`);
  }
});

// ---------------------------------------------------------------- run
const picked = tests.filter((t) => !only || t.id.startsWith(only) || t.name.includes(only));
let h = null;
const results = [];
const started = Date.now();
for (const t of picked) {
  const t0 = Date.now();
  try {
    if (!h || t.opts.fresh) { if (h) await h.close(); h = await launch({ lang: 'zh', local: t.opts.local || {} }); } else await h.reset();
    await t.fn(h);
    const stray = h.errors.filter((e) => !/favicon|ERR_FAILED|net::/.test(e));
    assert.deepEqual(stray, [], 'no page errors, no unexpected requests');
    results.push({ id: t.id, name: t.name, ok: true });
    console.log(`ok   ${t.id} · ${t.name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    results.push({ id: t.id, name: t.name, ok: false, error: String(e && e.message).slice(0, 600) });
    console.log(`FAIL ${t.id} · ${t.name}\n     ${String(e && e.stack).split('\n').slice(0, 6).join('\n     ')}`);
    if (h) { try { await shot(h.panel, 'fail-' + t.id + '-' + results.length); } catch (x) {} try { await h.close(); } catch (x) {} h = null; }
  }
}
if (h) await h.close();
const bad = results.filter((r) => !r.ok);
if (!only) writeFileSync(process.env.UX43_EVIDENCE || 'dist/ux43-evidence.json', JSON.stringify({ version, at: new Date().toISOString(),
  evidence: 'real Chromium, packaged extension, synthetic pages; the other AI\'s prompt box is read back', checks: results }, null, 1));
console.log(`\n${results.length - bad.length}/${results.length} V4.3 checks passed; ${Math.round((Date.now() - started) / 1000)}s`);
if (bad.length) process.exit(1);
