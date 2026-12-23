// Cross-check redesign: check modes, what is sent, the badge shortcut, the
// entry under an answer, and choosing what comes back. Real Chromium, the
// packaged extension, synthetic pages. Results: dist/roundtrip-ui-evidence.json.
//
// The badge lives in a closed shadow root, so it is driven the way a person
// drives it: the pointer finds it on the page and clicks.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { launch } from './roundtrip-harness.mjs';
import { BACK, EXCHANGE, HISTORY, OLD, OUT, QUESTION } from './roundtrip-sites.mjs';

const only = process.argv[2];
const WORKERS = Number(process.env.RT_WORKERS || 3);
const tasks = [];
const checks = [];
const add = (area, name, run, launchOptions) => tasks.push({ area, name, run, launchOptions });
const squash = (s) => s.replace(/\n+/g, '\n').trim();
const ANSWER_MARK = '正好等于两人合计';   // only in the original answer
const QUESTION_MARK = '能在今天做完吗';   // only in the original question
const PASSAGE = '整理数据 3 小时';

async function begin(h, a, b, { source = {}, reviewer = {} } = {}) {
  const A = await h.openSource(a, source);
  h.serveReviewer(b, reviewer);
  await h.openCard();
  await h.read(A);
  await h.choose(b);
  return A;
}
const answered = (B) => B.waitForFunction(() => site.replied);
const ui = (h, fn, arg) => h.panel.evaluate(fn, arg);
const body = (h) => ui(h, () => rtUi.body);
const frozen = (h) => h.panel.waitForFunction(() => rtFrozen());
const pickMode = async (h, mode) => { await h.panel.click('#rt-mode-' + mode); await h.panel.waitForFunction((m) => rtUi.mode === m, mode); };
const logged = async (h) => ((await h.local()).featureLogs || []).filter((e) => e.event === 'float_action').map((e) => e.action);

// The badge on a page: on, and with the side panel "opening" (there is no real
// side panel here; the card is the tab the harness drives).
async function withBadge(h) {
  await h.worker.evaluate(() => { chrome.storage.local.set({ floatBadge: true }); chrome.sidePanel.open = () => Promise.resolve(); });
}
// Where on the page the pointer meets the extension's own controls.
const meets = (page, x, y) => page.evaluate(([px, py]) => { const el = document.elementFromPoint(px, py); return !!el && el.id === 'token-police-float'; }, [x, y]);
// The shortcut sits just left of the shield (shield: 52 px, 24 from the right, 120 from the bottom).
async function chipPoint(page) {
  const { w, hgt } = await page.evaluate(() => ({ w: innerWidth, hgt: innerHeight }));
  const y = hgt - 120 - 26;
  for (let x = w - 24 - 52 - 12; x > w - 260; x -= 6) if (await meets(page, x, y)) return { x: x - 14, y };
  return null;
}
// The entry under an answer: just below its lower right corner.
async function entryPoint(page, index) {
  const r = await page.evaluate((i) => { const all = [...document.querySelectorAll('.markdown, .standard-markdown')]; const el = all[i < 0 ? all.length + i : i].closest('.turn, article, model-response') || all[i]; const b = el.getBoundingClientRect(); return { right: b.right, bottom: b.bottom, left: b.left }; }, index);
  for (let y = r.bottom - 30; y < r.bottom + 40; y += 4) for (let x = r.right - 8; x > r.left; x -= 8) if (await meets(page, x, y)) return { x: x - 6, y: y + 4 };
  return null;
}
async function select(page, text) {
  await page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.querySelector('#log'), NodeFilter.SHOW_TEXT);
    let hit = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes(needle)) hit = n;
    const at = hit.nodeValue.indexOf(needle);
    const range = document.createRange();
    range.setStart(hit, at); range.setEnd(hit, at + needle.length);
    getSelection().removeAllRanges(); getSelection().addRange(range);
  }, text);
}
// The badge's own controls, found by accessible name (it lives in a closed shadow root).
async function axClick(h, page, name) {
  let at = null;
  for (let i = 0; i < 40 && !at; i++) {
    const cdp = await h.context.newCDPSession(page);
    try {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      const hit = nodes.find((n) => n.role && n.role.value === 'button' && n.name && String(n.name.value || '').includes(name) && n.backendDOMNodeId);
      if (hit) { const q = (await cdp.send('DOM.getBoxModel', { backendNodeId: hit.backendDOMNodeId })).model.border; at = { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 }; }
    } catch (e) {} finally { await cdp.detach(); }
    if (!at) await page.waitForTimeout(250);
  }
  assert(at, `the badge shows “${name}”`);
  await page.mouse.click(at.x, at.y);
}
// V4.3: the shortcut and the entry under an answer open a confirm step on the page itself.
// "More options" hands the same pick over to the side panel, which is what these checks read.
async function viaBadge(h, page, point, play) {
  assert(point, 'the control is on the page');
  await page.bringToFront();
  await page.mouse.click(point.x, point.y);
  if (play) await axClick(h, page, play);
  await axClick(h, page, '在侧栏里查看更多选项');
  await h.panel.waitForFunction(() => rtUi.run && rtUi.run.phase === 'preview' && !rtUi.busy, null, { timeout: 15000 });
  await h.panel.bringToFront();
  await h.panel.waitForFunction(() => rtUi.target && (rtFrozen() || !!rtUi.note));
}

// --- 1 Less on screen ---------------------------------------------------------------------------
add('1 density', 'first screen at 390×800: the check, the reviewer, the scope and the main button; the rest folded', async (h) => {
  await h.panel.setViewportSize({ width: 390, height: 800 });
  const A = await h.openSource('chatgpt'); h.serveReviewer('gemini');
  await h.panel.bringToFront();
  await h.panel.evaluate(() => setCrosscheckOpen(true));
  await h.panel.waitForFunction(() => rtUi.sources);
  await ui(h, (id) => { rtUi.pick = String(id); return rtReadSource(); }, await h.tabOf(A));
  await h.choose('gemini');
  const seen = await ui(h, () => {
    const box = (id) => { const el = document.querySelector(id); const r = el && el.getBoundingClientRect(); return !!r && r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
    return { button: box('#rt-fill'), modes: box('.rt-modes'), reviewer: box('#rt-target'), scope: box('#rt-scope'), note: box('.rt-note'),
      open: [...document.querySelectorAll('#rt-card details')].filter((d) => d.open).map((d) => d.id),
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      text: document.querySelector('#rt-card').innerText };
  });
  assert.deepEqual([seen.button, seen.modes, seen.reviewer, seen.scope, seen.note, seen.open, seen.sideways], [true, true, true, true, true, [], false], JSON.stringify({ ...seen, text: undefined }));
  assert(!seen.text.includes(QUESTION_MARK) && !seen.text.includes(ANSWER_MARK), 'the question and the answer are not on the first screen');
  for (const width of [360, 420]) {
    await h.panel.setViewportSize({ width, height: 800 });
    assert.equal(await ui(h, () => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, `no sideways scroll at ${width}`);
  }
  // Everything is one tap away, and the final text can be read before it is written.
  await h.unfold('#rt-full'); await h.unfold('#rt-pair');
  assert((await h.panel.inputValue('#rt-body')).includes(QUESTION_MARK) && (await h.panel.innerText('#rt-answer')).includes(ANSWER_MARK));
});
add('1 density', 'a page with no finished answer: the reason is shown in place and nothing can be written', async (h) => {
  const A = await h.openSource('chatgpt', { messages: [EXCHANGE[0], { role: 'assistant', html: '<p>正在写…</p>', streaming: true }], busy: true });
  await h.openCard(); await h.read(A);
  assert.equal(await h.panel.locator('#rt-fill').count(), 0);
  assert((await h.note()) || await h.panel.isVisible('#rt-nosource'));
  assert.equal(await h.phase(), null);
});

// --- 2 One check at a time ------------------------------------------------------------------------
add('2 modes', 'each check has its own instruction; switching rewrites the preview and the frozen text', async (h) => {
  await begin(h, 'chatgpt', 'gemini');
  const seen = {};
  for (const mode of ['logic', 'fact', 'bug', 'vs']) {
    await pickMode(h, mode); await frozen(h);
    const text = await body(h);
    seen[mode] = text.split('\n')[0];
    assert.equal(text.split('\n')[0], await ui(h, (m) => rtWorkflow(rtUi.run.workflowId).modeInstruction(m, 'zh'), mode));
    assert(text.includes(QUESTION_MARK) && text.includes(ANSWER_MARK), `${mode} sends the question and the answer`);
    assert.deepEqual(await ui(h, () => [rtUi.run.outbound === rtUi.body, rtUi.run.options]), [true, { mode, scope: 'pair' }]);
    assert.equal(await h.panel.getAttribute('#rt-mode-' + mode, 'aria-pressed'), 'true');
  }
  assert.equal(new Set(Object.values(seen)).size, 4, 'four different instructions');
  assert(/复现/.test(seen.bug) && /预期/.test(seen.bug) && /实际/.test(seen.bug) && /修复/.test(seen.bug));
  assert(/无法核实/.test(seen.fact) && /反例/.test(seen.vs));
});
// V4.3: an independent view is no longer the bare question. "Second opinion" takes the
// whole conversation, the earlier answer included, and the question-only variant is not offered.
add('2 modes', 'an independent view is the whole conversation now: the earlier answer travels, and the question-only variant is gone', async (h) => {
  await begin(h, 'chatgpt', 'gemini');
  assert.equal(await h.panel.locator('#rt-mode-other').count(), 0, 'the question-only view is not offered');
  await h.panel.click('#rt-mode-second');
  await h.panel.waitForFunction(() => rtUi.run && rtUi.run.thread && rtUi.task === 'second' && !rtUi.busy);
  await h.choose('gemini'); await frozen(h);
  const text = await body(h);
  assert(text.includes(QUESTION_MARK) && text.includes(ANSWER_MARK) && text.includes(OLD), 'question, answer and the earlier round are all there');
  const B = await h.fill('gemini');
  const sent = (await h.site(B)).model;
  assert(sent.includes(QUESTION_MARK) && sent.includes(ANSWER_MARK) && sent.includes('3 + 4 + 2'), 'the other AI receives the earlier answer too');
  const record = (await h.session()).roundtripTask;
  assert(record.options.task === 'second' && record.options.ctx === 'all' && record.thread.messages.length === 4);
  assert(!h.requests.some((u) => u.includes(encodeURIComponent('正好')) || u.includes('正好')), 'and no address carries it');
});
add('2 modes', 'a custom check needs its instruction; empty cannot go on', async (h) => {
  await begin(h, 'claude-chat', 'chatgpt');
  await pickMode(h, 'custom');
  assert(await h.panel.isDisabled('#rt-fill') && await h.panel.isDisabled('#rt-byhand') && await h.panel.isVisible('#rt-custom-empty'));
  assert.equal(await ui(h, () => document.activeElement.id), 'rt-custom');
  await h.panel.fill('#rt-custom', '只找出会改变决策的假设，按影响排序。');
  await h.panel.waitForFunction(() => rtFrozen() && !document.querySelector('#rt-fill').disabled);
  const B = await h.fill('chatgpt');
  assert((await h.site(B)).model.startsWith('只找出会改变决策的假设'));
  assert.equal(await h.phase(), 'waiting');
});
add('2 modes', 'text the user rewrote is kept when the check changes, until they ask for a rewrite', async (h) => {
  await begin(h, 'chatgpt', 'gemini');
  await h.unfold('#rt-full');
  await h.panel.fill('#rt-body', '我自己写的全文，不要改动。');
  await pickMode(h, 'fact');
  assert.equal(await body(h), '我自己写的全文，不要改动。');
  assert(await h.panel.isVisible('#rt-edited') && await h.panel.isVisible('#rt-body-reset'));
  await h.panel.click('#rt-body-reset'); await frozen(h);
  assert((await body(h)).startsWith(await ui(h, () => rtWorkflow(rtUi.run.workflowId).modeInstruction('fact', 'zh'))));
});

// --- 3 The badge ---------------------------------------------------------------------------------------
add('3 badge', 'one tap on the shortcut next to the shield starts a check of this page', async (h) => {
  await withBadge(h);
  const A = await h.openSource('chatgpt'); h.serveReviewer('gemini');
  await A.waitForTimeout(2200);
  await viaBadge(h, A, await chipPoint(A));
  assert.deepEqual(await ui(h, () => [rtUi.run.source.endpointId, rtUi.run.selection, rtUi.run.picked, document.querySelector('#crosscheck-float').hidden]), ['chatgpt', null, false, false]);
  assert((await logged(h)).includes('quick_ready'));
}, { fresh: true });
add('3 badge', 'text selected inside one answer: only the selection and the instruction are sent', async (h) => {
  await withBadge(h);
  const A = await h.openSource('chatgpt'); h.serveReviewer('gemini');
  await A.waitForTimeout(2200);
  await select(A, PASSAGE); await A.waitForTimeout(700);
  await viaBadge(h, A, await chipPoint(A));
  assert((await logged(h)).includes('quick_selection'));
  assert.equal(await ui(h, () => rtUi.run.selection), PASSAGE);
  await h.choose('gemini');
  let text = await body(h);
  assert(text.includes(PASSAGE) && !text.includes(QUESTION_MARK) && !text.includes(ANSWER_MARK), text);
  assert.equal(await h.panel.innerText('#rt-scope'), await h.text('rtScopeSelection'));
  await pickMode(h, 'logic'); await frozen(h);
  const B = await h.fill('gemini');
  const sent = (await h.site(B)).model;
  assert(sent.includes(PASSAGE) && !sent.includes(QUESTION_MARK) && !sent.includes(ANSWER_MARK), 'the reviewer gets the passage only');
}, { fresh: true });
add('3 badge', 'a selection that spans two answers is not offered as a passage', async (h) => {
  await withBadge(h);
  const A = await h.openSource('chatgpt'); h.serveReviewer('gemini');
  await A.waitForTimeout(2200);
  await A.evaluate(() => { const all = [...document.querySelectorAll('.markdown')]; const r = document.createRange(); r.setStart(all[0], 0); r.setEnd(all[all.length - 1], 1); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await A.waitForTimeout(700);
  await viaBadge(h, A, await chipPoint(A));
  assert.equal(await ui(h, () => rtUi.run.selection), null);
  assert(!(await logged(h)).includes('quick_selection'));
}, { fresh: true });
add('3 badge', 'while a check is under way the shortcut leads back to it, and says when the reply is in', async (h) => {
  await withBadge(h);
  const A = await begin(h, 'chatgpt', 'gemini');
  const B = await h.fill('gemini');
  await A.bringToFront(); await A.waitForTimeout(2200);
  // Under way: the shortcut is there on hover only, and opens the same task.
  const { w, hgt } = await A.evaluate(() => ({ w: innerWidth, hgt: innerHeight }));
  await A.mouse.move(w - 50, hgt - 146); await A.waitForTimeout(300);
  await A.mouse.click((await chipPoint(A)).x, hgt - 146);
  await h.panel.waitForFunction(async () => true);
  await A.waitForTimeout(600);
  assert((await logged(h)).includes('quick_working'));
  assert.equal(await h.phase(), 'waiting', 'the task is the same one');
  await h.send(B); await answered(B); await h.collect();
  await A.bringToFront(); await A.waitForTimeout(2200);
  await A.mouse.click((await chipPoint(A)).x, hgt - 146);
  await A.waitForTimeout(600);
  assert((await logged(h)).includes('quick_done'));
  assert.equal(await h.phase(), 'deciding', 'nothing was opened or decided for the user');
}, { fresh: true });

// --- 4 Under an answer, and what comes back --------------------------------------------------------------
add('4 answer', 'the entry under an earlier answer checks that answer, not the latest one', async (h) => {
  await withBadge(h);
  const A = await h.openSource('claude-chat'); h.serveReviewer('chatgpt');
  await A.waitForTimeout(2200);
  // Point at the first answer; its entry appears under it.
  const first = await A.evaluate(() => { const b = document.querySelector('.standard-markdown').getBoundingClientRect(); return { x: b.left + 30, y: b.top + 8 }; });
  await A.mouse.move(first.x, first.y); await A.mouse.move(first.x + 4, first.y + 2); await A.waitForTimeout(500);
  await viaBadge(h, A, await entryPoint(A, 0), '核查事实');
  assert((await logged(h)).includes('answer_entry'));
  const run = await ui(h, () => ({ q: rtUi.run.question, a: rtUi.run.answer, picked: rtUi.run.picked }));
  assert(run.q.includes(OLD) && run.a.includes('晨光小组') && !run.a.includes(ANSWER_MARK) && run.picked, JSON.stringify(run));
  assert.equal(await h.panel.innerText('#rt-scope'), await h.text('rtScopePicked'));
  await h.choose('chatgpt');
  const B = await h.fill('chatgpt');
  assert(!(await h.site(B)).model.includes(OUT), 'the latest exchange is not sent');
  // It comes back to the same conversation although that answer is not the last.
  await h.send(B); await answered(B); await h.collect();
  await h.panel.click('#rt-return-fill'); await h.settled();
  assert.equal(await h.phase(), null, await h.reason());
  assert((await h.site(A)).model.includes(BACK));
}, { fresh: true });
add('4 return', 'tick the points worth taking back; only those are filled in, and nothing is sent', async (h) => {
  const A = await begin(h, 'claude-chat', 'chatgpt');
  const B = await h.fill('chatgpt'); await h.send(B); await answered(B); await h.collect();
  const parts = await ui(h, () => [...document.querySelectorAll('.rt-opt span')].map((s) => s.textContent));
  assert(parts.length >= 3, `the review is offered as points: ${parts.length}`);
  const drop = parts.findIndex((p) => p.includes('减少 1 小时'));
  await h.panel.uncheck('#rt-keep-' + drop);
  const draft = await h.panel.inputValue('#rt-back');
  assert(draft.includes('9 大于 8') && !draft.includes('减少 1 小时'), draft);
  await h.panel.click('#rt-return-fill'); await h.settled();
  const s = await h.site(A);
  assert.equal(squash(s.model), squash(draft));
  assert.deepEqual([s.sends, await h.phase()], [0, null]);
  // The card says where the draft is and offers the way there.
  assert(await h.panel.isVisible('#rt-done-next') && await h.panel.isVisible('#rt-go-source'));
  await h.panel.click('#rt-go-source');
  await h.panel.waitForTimeout(400);
  assert.equal(await h.worker.evaluate(async (id) => (await chrome.tabs.get(id)).active, await h.tabOf(A)), true);
});
add('4 return', 'nothing ticked: nothing can be filled in; reading only ends the task and leaves the chat alone', async (h) => {
  const A = await begin(h, 'chatgpt', 'gemini');
  const B = await h.fill('gemini'); await h.send(B); await answered(B); await h.collect();
  const n = await h.panel.locator('.rt-opt input').count();
  for (let i = 0; i < n; i++) await h.panel.uncheck('#rt-keep-' + i);
  assert(await h.panel.isDisabled('#rt-return-fill') && await h.panel.isDisabled('#rt-copy-back'));
  await h.panel.click('#rt-keep'); await h.settled();
  assert.deepEqual([await h.phase(), (await h.site(A)).model, (await h.site(A)).writes, (await h.session()).roundtripTask], [null, '', 0, undefined]);
});
add('4 return', 'a reply in one piece: take back the part selected by hand', async (h) => {
  const A = await begin(h, 'chatgpt', 'gemini', { reviewer: { reply: [`<p>结论不成立，三项工作合计 9 小时，超过 8 小时。（${BACK}）</p>`] } });
  const B = await h.fill('gemini'); await h.send(B); await answered(B); await h.collect();
  assert.equal(await h.panel.locator('.rt-opt').count(), 0, 'no ticks for a single paragraph');
  await h.panel.evaluate(() => { const n = document.querySelector('#rt-review').firstChild; const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 6); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await h.panel.click('#rt-use-selection');
  const draft = await h.panel.inputValue('#rt-back');
  assert(draft.includes('结论不成立') && !draft.includes('9 小时'), draft);
  await h.panel.click('#rt-return-fill'); await h.settled();
  assert.equal(squash((await h.site(A)).model), squash(draft));
});

// --- Runner ------------------------------------------------------------------------------------------------
const queue = tasks.filter((t) => !only || `${t.area} ${t.name}`.includes(only));
const started = Date.now();
let failed = 0;
async function one(h, task) {
  const t0 = Date.now();
  let error = null;
  try { await task.run(h); if (!h.closed) assert.deepEqual(h.errors, []); } catch (e) { error = e; failed += 1; }
  checks.push({ area: task.area, name: task.name, ok: !error, ms: Date.now() - t0, error: error ? String(error.message).slice(0, 600) : null });
  console.log(`${error ? 'FAIL' : 'ok  '} ${task.area} · ${task.name} (${((Date.now() - t0) / 1000).toFixed(1)}s)${error ? '\n     ' + String(error.message).split('\n').slice(0, 6).join(' ').slice(0, 500) : ''}`);
}
await Promise.all(Array.from({ length: Math.min(WORKERS, queue.length) }, async () => {
  let h = null;
  for (let task = queue.shift(); task; task = queue.shift()) {
    if (task.launchOptions) {
      const own = await launch(task.launchOptions);
      await one(own, task);
      if (!own.closed) await own.close().catch(() => {});
      continue;
    }
    if (!h) h = await launch();
    await one(h, task);
    await h.reset().catch(async () => { await h.close().catch(() => {}); h = null; });
  }
  if (h) await h.close();
}));
mkdirSync('dist', { recursive: true });
const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
if (!only) writeFileSync(process.env.RT_EVIDENCE || 'dist/roundtrip-ui-evidence.json', JSON.stringify({ version, at: new Date().toISOString(), evidence: 'real Chromium, packaged extension, synthetic pages; the badge is driven with the pointer', checks }, null, 1));
console.log(`${checks.length - failed}/${checks.length} redesign checks passed; ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
