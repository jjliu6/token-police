// Round 2 of review-and-return: one check for every finding of the independent
// review of 2026-12-23, in a real Chromium with the packaged extension and the
// synthetic pages. Every check here fails on cdc1306 except the ones marked
// "guard", which protect behaviour the review asked to keep.
//
// Cancelling is always done with the card's own button, never by calling the
// worker. Results go to dist/roundtrip-round2-evidence.json.
//
//   RT_ZIP=/path/to/other-build.zip node scripts/roundtrip-round2-browser-test.mjs
// runs the same checks against another build.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { launch } from './roundtrip-harness.mjs';
import { BACK, ENDPOINTS, EXCHANGE, HISTORY, OUT } from './roundtrip-sites.mjs';

const only = process.argv[2];
const WORKERS = Number(process.env.RT_WORKERS || 3);
const tasks = [];
const checks = [];
const add = (finding, name, run, launchOptions) => tasks.push({ finding, name, run, launchOptions });
const squash = (s) => s.replace(/\n+/g, '\n').trim();
const SECRETS = ['DEMO-PRIVATE', 'DEMO-SECRET'];
const QUOTA_LINES = 'Weekly limit Resets DEMO-PRIVATE 9% used\nCurrent usage 44% used Resets DEMO-SECRET';

async function begin(h, a, b, { source = {}, reviewer = {} } = {}) {
  const A = await h.openSource(a, source);
  h.serveReviewer(b, reviewer);
  await h.openCard();
  await h.read(A);
  assert.equal(await h.phase(), 'preview', await h.note());
  await h.choose(b);
  return A;
}
async function toWaiting(h, a, b, opts) {
  const A = await begin(h, a, b, opts);
  const B = await h.fill(b);
  assert.deepEqual([await h.phase(), await h.reason()], ['waiting', null], await h.note());
  return { A, B };
}
const answered = (B) => B.waitForFunction(() => site.replied);
async function toDeciding(h, a, b, opts) {
  const { A, B } = await toWaiting(h, a, b, opts);
  await h.send(B); await answered(B); await h.collect();
  assert.equal(await h.phase(), 'deciding', await h.reason());
  return { A, B };
}
async function giveBack(h) {
  await h.panel.click('#rt-return');
  await h.panel.waitForSelector('#rt-back');
  const text = await h.panel.inputValue('#rt-back');
  await h.panel.click('#rt-return-fill');
  await h.settled();
  return text;
}
// Press the card's own Cancel / End button and wait until the card says so.
async function pressEnd(h) {
  await h.panel.bringToFront();
  await h.panel.click('#rt-end');
  await h.panel.waitForFunction(() => !rtUi.ending, null, { timeout: 15000 });
}
const title = (h) => h.panel.innerText('#rt-title');
// The task's own temporary record (other parts of the extension keep unrelated keys there).
const record = async (h) => (await h.session()).roundtripTask || null;
const modeShown = (page) => page.evaluate(() => document.querySelector('#mode').textContent);
// Slow the worker's answer to a write permit, the way a busy machine would.
const slowPermit = (h, ms, after) => h.worker.evaluate(([wait, late]) => {
  const real = rtRuntime.permit;
  rtRuntime.permit = async (x) => {
    rtRuntime.permit = real;
    if (!late) await new Promise((f) => setTimeout(f, wait));
    const r = await real(x);
    if (late) await new Promise((f) => setTimeout(f, wait));
    return r;
  };
}, [ms, !!after]);
// Everything the extension keeps or could export, plus every address requested.
async function kept(h) {
  const local = await h.local();
  const exported = await h.panel.evaluate(async () => {
    const { captureLogs, featureLogs } = await chrome.storage.local.get(['captureLogs', 'featureLogs']);
    return { json: captureLogsJson(captureLogs), csv: captureLogsCsv(captureLogs), feature: typeof featureLogsJson === 'function' ? featureLogsJson(featureLogs) : '' };
  });
  return { local, captureLogs: local.captureLogs || [], history: local.history || [], agents: local.agents || {}, exported, session: await h.session(), addresses: h.requests.slice(), console: h.logs.slice() };
}
function noSecrets(all, what) {
  for (const [where, value] of Object.entries(all)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const m of SECRETS) assert(!text.includes(m), `${what}: ${m} found in ${where}`);
  }
}

// --- P0-01 The right box, and a look after focusing ------------------------------------
const NOTES = '<textarea id="notes" aria-label="Notes" style="display:block;width:700px;height:600px"></textarea>';
add('P0-01', 'a larger notes box on the page is not the prompt box', async (h) => {
  await begin(h, 'claude-chat', 'chatgpt', { reviewer: { after: NOTES } });
  const outbound = await h.panel.evaluate(() => rtUi.body);
  const B = await h.fill('chatgpt');
  const s = await h.site(B);
  assert.equal(await B.inputValue('#notes'), '', 'the notes box is untouched');
  assert.equal(squash(s.model), squash(outbound), 'the chat box holds the draft');
  assert.deepEqual([await h.phase(), await h.reason(), s.sends], ['waiting', null, 0]);
});
add('P0-01', 'two boxes that both look like a prompt box: nothing is written, the user takes over', async (h) => {
  const twin = `<form>${NOTES}<button type="submit" aria-label="Send note">Save</button></form>`;
  await begin(h, 'claude-chat', 'chatgpt', { reviewer: { after: twin } });
  const B = await h.fill('chatgpt');
  const s = await h.site(B);
  assert.deepEqual([await h.phase(), await h.reason()], ['preview', 'composer_ambiguous']);
  assert.deepEqual([await B.inputValue('#notes'), s.model, s.writes, s.submits], ['', '', 0, 0]);
  assert(await h.panel.isVisible('#rt-byhand'), 'handing over by hand is offered');
});
add('P0-01', 'a page that puts a draft back on focus keeps its draft', async (h) => {
  await begin(h, 'chatgpt', 'grok-build', { reviewer: { restoreOnFocus: 'OWN-DRAFT' } });
  const B = await h.fill('grok-build');
  const s = await h.site(B);
  assert.equal(s.model, 'OWN-DRAFT', 'the user\'s text is unchanged');
  assert.deepEqual([await h.phase(), await h.reason(), s.writes, s.sends], ['preview', 'composer_not_empty', 0, 0]);
});

// --- P0-02 Site, document and account ---------------------------------------------------
add('P0-02', 'a fill meant for one site, delivered to another with the same path, writes nothing', async (h) => {
  h.serve('grok-build', '/', { title: 'grok new' });
  const G = await h.openPage('grok-build', '/');
  const res = await h.worker.evaluate(async (tab) => {
    // The worst case: a worker that says yes to everything.
    const real = rtRuntime.permit; rtRuntime.permit = async () => ({ ok: true });
    const hello = await rtAsk(tab, { type: 'rtPing' });
    const out = await rtAsk(tab, { type: 'rtFill', endpointId: 'chatgpt', runId: 'r-x', operationId: 'o-x', expiresAt: Date.now() + 600000, docId: hello && hello.docId, text: 'SYNTH-OUT-7Q2X cross-site' });
    rtRuntime.permit = real;
    return out;
  }, await h.tabOf(G));
  const s = await h.site(G);
  assert.deepEqual([s.model, s.writes], ['', 0], 'nothing was typed on the other site');
  assert.deepEqual([res && res.ok, res && res.reason], [false, 'wrong_site']);
});
add('P0-02', 'the tab navigates to another site between the greeting and the write', async (h) => {
  await begin(h, 'claude-chat', 'chatgpt');
  h.serve('grok-build', '/', { title: 'grok after redirect' });
  await h.worker.evaluate(() => {
    const real = rtPort.fillDraft;
    rtPort.fillDraft = async (id, tabId, job) => {
      rtPort.fillDraft = real;
      await new Promise((r) => chrome.tabs.update(tabId, { url: 'https://grok.com/' }, r));
      for (let i = 0; i < 40; i++) { const hi = await rtAsk(tabId, { type: 'rtPing' }); if (hi && hi.origin === 'https://grok.com') break; await rtPause(250); }
      return real(id, tabId, job);
    };
  });
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await h.settled();
  assert(B.url().startsWith('https://grok.com/'), B.url());
  const s = await h.site(B);
  assert.deepEqual([s.model, s.writes, s.sends], ['', 0, 0], 'the other site received no text');
  assert.equal(await h.phase(), 'preview');
});
add('P0-02', 'the same document is required: a reply to an old greeting writes nothing', async (h) => {
  h.serveReviewer('chatgpt');
  const B = await h.openPage('chatgpt', '/');
  const res = await h.worker.evaluate(async (tab) => {
    const real = rtRuntime.permit; rtRuntime.permit = async () => ({ ok: true });
    const out = await rtAsk(tab, { type: 'rtFill', endpointId: 'chatgpt', runId: 'r-y', operationId: 'o-y', expiresAt: Date.now() + 600000, docId: 'a-document-that-is-gone', text: 'SYNTH-OUT-7Q2X stale document' });
    rtRuntime.permit = real;
    return out;
  }, await h.tabOf(B));
  assert.deepEqual([(await h.site(B)).writes, res && res.reason], [0, 'document_changed']);
});
add('P0-02 guard', 'the reviewer page switches to another thread while the permit is on its way', async (h) => {
  await begin(h, 'gemini', 'chatgpt');
  await slowPermit(h, 2500, true);
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForFunction(() => window.site);
  await B.waitForTimeout(1300);
  await B.evaluate(() => { site.addUser('另一条对话'); site.addReply('<p>另一条回答</p>'); history.pushState({}, '', '/c/another-thread-01'); });
  await h.settled();
  const s = await h.site(B);
  assert.deepEqual([s.model, s.writes], ['', 0], 'the other thread received nothing');
  assert.equal(await h.phase(), 'preview');
});
add('P0-02', 'the original page reloaded under another account: the review is not written back', async (h) => {
  const { A } = await toDeciding(h, 'chatgpt', 'claude-chat');
  h.serve('chatgpt', new URL(A.url()).pathname, { title: 'chatgpt source', messages: [...HISTORY, ...EXCHANGE], account: 'Someone Else' });
  await A.reload();
  await giveBack(h);
  const s = await h.site(A);
  assert.deepEqual([s.model, s.writes], ['', 0], 'nothing was written under the other account');
  assert.deepEqual([await h.phase(), await h.reason()], ['deciding', 'account_changed']);
  assert(await h.panel.isVisible('#rt-copy-back'), 'copying by hand is still offered');
});
add('P0-02', 'the original page reloaded where no account can be seen: copy only', async (h) => {
  const { A } = await toDeciding(h, 'gemini', 'chatgpt', { source: { account: '' } });
  await A.reload();
  await giveBack(h);
  assert.deepEqual([(await h.site(A)).model, await h.phase(), await h.reason()], ['', 'deciding', 'source_reloaded']);
});
add('P0-02 guard', 'the original page reloaded under the same account is bound again', async (h) => {
  const { A } = await toDeciding(h, 'claude-chat', 'chatgpt');
  await A.reload();
  const draft = await giveBack(h);
  assert.equal(await h.phase(), null, await h.reason());
  assert.equal(squash((await h.site(A)).model), squash(draft));
});
add('P0-02 guard', 'the account digest is the only trace of the account, and it goes with the task', async (h) => {
  await toWaiting(h, 'chatgpt', 'gemini');
  const during = JSON.stringify(await h.session());
  assert(!during.includes('Test User A'), 'the account label itself is never stored');
  assert(!JSON.stringify(await h.local()).includes('accountKey'));
  await pressEnd(h);
  assert.equal(await record(h), null);
});

// --- P0-03 Grok Build: nothing is clicked ------------------------------------------------
add('P0-03', 'an unreadable mode and a submit button named "Auto format": no click, no submit', async (h) => {
  await begin(h, 'claude-code', 'grok-build-code', { reviewer: { startMode: 'Grok 9 preview', formExtra: '<button id="autoformat">Auto format</button>' } });
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForTimeout(3500);
  let s = await h.site(B);
  assert.deepEqual([s.clicks, s.submits, s.writes, s.sends], [[], 0, 0, 0], 'while the page is being looked at');
  await pressEnd(h);
  await B.waitForTimeout(1500);
  s = await h.site(B);
  assert.deepEqual([s.clicks, s.submits, s.writes, s.sends, await h.phase()], [[], 0, 0, 0, null], 'and after cancelling');
});
add('P0-03', 'a page with a draft is not switched to Build before it is refused', async (h) => {
  await begin(h, 'chatgpt', 'grok-build-code', { reviewer: { draft: '我自己的草稿' } });
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await h.settled();
  const s = await h.site(B);
  assert.deepEqual([await modeShown(B), s.clicks, s.model, s.writes], ['Auto', [], '我自己的草稿', 0]);
  assert.deepEqual([await h.phase(), await h.reason()], ['preview', 'mode_mismatch']);
});
add('P0-03', 'the user picks Build on the page, and the draft then goes in', async (h) => {
  await begin(h, 'claude-chat', 'grok-build-code');
  const B = await h.fill('grok-build-code');
  const s = await h.site(B);
  assert.deepEqual([await h.phase(), await modeShown(B), s.clicks, s.submits, s.sends], ['waiting', 'Build', [], 0, 0]);
  assert.deepEqual(s.userClicks, ['mode', 'Build'], 'the only clicks were the user\'s');
});

// --- P0-04 Quota capture and conversation text -------------------------------------------
add('P0-04', 'a draft on gemini.google.com/u/0/app is not read as a meter', async (h) => {
  await h.worker.evaluate(() => chrome.storage.local.remove(['agents', 'history', 'latestAttempts', 'captureLogs']));
  h.serve('gemini', '/u/0/app', { title: 'gemini new', draft: `请评审下面的内容\n${QUOTA_LINES}` });
  const G = await h.openPage('gemini', '/u/0/app');
  await G.waitForTimeout(9000);
  const all = await kept(h);
  assert.deepEqual(Object.keys(all.agents), [], 'no reading was made from the draft');
  noSecrets(all, 'unsent draft');
}, { fresh: true });
add('P0-04', 'the whole way: fill, leave the draft unsent, cancel, wait — nothing is kept anywhere', async (h) => {
  await h.worker.evaluate(() => chrome.storage.local.remove(['agents', 'history', 'latestAttempts', 'captureLogs']));
  const question = `${EXCHANGE[0].text}\n${QUOTA_LINES}`;
  const A = await begin(h, 'chatgpt', 'gemini', { source: { messages: [...HISTORY, { role: 'user', text: question }, EXCHANGE[1]] } });
  const B = await h.fill('gemini');
  assert((await h.site(B)).model.includes('DEMO-PRIVATE'), 'control: the draft with the wording is on the page');
  noSecrets({ ...(await kept(h)), session: '' }, 'while waiting');
  await pressEnd(h);
  // The page still shows the draft after the task is gone. Give capture time.
  await B.waitForTimeout(9000);
  let all = await kept(h);
  assert.deepEqual([Object.keys(all.agents), all.session.roundtripTask], [[], undefined]);
  noSecrets(all, 'after cancelling');
  // And once more after the address gains an account slot and the page reloads.
  h.serve('gemini', '/u/0/app', { title: 'gemini new', draft: (await h.site(B)).model });
  await B.goto('https://gemini.google.com/u/0/app');
  await B.waitForTimeout(9000);
  all = await kept(h);
  assert.deepEqual(Object.keys(all.agents), []);
  noSecrets(all, 'after a reload with the draft still there');
  assert.equal((await h.site(A)).writes, 0);
}, { fresh: true });
add('P0-04 guard', 'an expired task leaves nothing either', async (h) => {
  const question = `${EXCHANGE[0].text}\n${QUOTA_LINES}`;
  await begin(h, 'claude-chat', 'gemini', { source: { messages: [{ role: 'user', text: question }, EXCHANGE[1]] } });
  const B = await h.fill('gemini');
  await h.worker.evaluate(async () => { const { roundtripTask } = await chrome.storage.session.get('roundtripTask'); await chrome.storage.session.set({ roundtripTask: { ...roundtripTask, expiresAt: 1 } }); await rtHandleAlarm({ name: 'roundtripExpire' }); });
  await B.waitForTimeout(9000);
  const all = await kept(h);
  assert.deepEqual([Object.keys(all.agents), all.session.roundtripTask], [[], undefined]);
  noSecrets(all, 'after expiry');
}, { fresh: true });
add('P0-04', 'an ordinary pop-up over a Claude conversation is not the usage view', async (h) => {
  await h.worker.evaluate(() => chrome.storage.local.remove(['agents', 'history', 'latestAttempts', 'captureLogs']));
  const A = await h.openSource('claude-chat');
  await A.evaluate(() => { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.innerText = 'Your usage\nCurrent session\n12% used\nResets DEMO-SECRET\nThis week\nAll models\n41% used\nResets DEMO-PRIVATE'; document.body.append(d); });
  await A.waitForTimeout(9000);
  const all = await kept(h);
  assert.deepEqual(Object.keys(all.agents), []);
  noSecrets(all, 'pop-up');
}, { fresh: true });
add('P0-04 guard', 'quota wording in a Claude chat is not read even while the usage address is open', async (h) => {
  await h.worker.evaluate(() => chrome.storage.local.remove(['agents', 'history', 'latestAttempts', 'captureLogs']));
  const html = '<p>Your usage</p><p>This week</p><p>41% used</p><p>Resets DEMO-PRIVATE</p><p>Current session</p><p>12% used</p><p>Resets DEMO-SECRET</p>';
  const A = await h.openSource('claude-chat', { messages: [EXCHANGE[0], { role: 'assistant', html }], draft: 'Your usage\nThis week\n77% used\nResets DEMO-SECRET' });
  await A.evaluate(() => { location.hash = 'settings/usage'; });
  await A.waitForTimeout(9000);
  const all = await kept(h);
  assert.deepEqual(Object.keys(all.agents), []);
  noSecrets(all, 'chat text with the usage address');
}, { fresh: true });
add('P0-04', 'a draft on Claude\'s new-chat page is not read when the usage address opens over it', async (h) => {
  await h.worker.evaluate(() => chrome.storage.local.remove(['agents', 'history', 'latestAttempts', 'captureLogs']));
  h.serve('claude-chat', '/new', { title: 'claude new', draft: 'Your usage\nThis week\n77% used\nResets DEMO-SECRET\nCurrent session\n5% used\nResets DEMO-PRIVATE' });
  const C = await h.openPage('claude-chat', '/new');
  await C.evaluate(() => { location.hash = 'settings/usage'; });
  await C.waitForTimeout(9000);
  const all = await kept(h);
  assert.deepEqual(Object.keys(all.agents), [], 'no reading was made from the draft');
  noSecrets(all, 'draft under the usage address');
}, { fresh: true });
add('P0-04 guard', 'a real reading still arrives, with its reset time, from the usage view', async (h) => {
  const A = await h.openSource('claude-chat');
  await A.evaluate(() => { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.innerText = 'Your usage\nCurrent session\n12% used\nResets in 2 hours\nThis week\nAll models\n41% used\nResets in 3 days'; document.body.append(d); location.hash = 'settings/usage'; });
  await h.until('a Claude reading of 59% left that resets "in 3 days"', async () => { const c = await h.reading('claude-code'); return !!c && c.limits.some((l) => l.percent_left === 59 && l.resets_text === 'in 3 days'); });
}, { fresh: true });

// --- P1-04 Claude's usage view without a dialog role --------------------------------------
add('P1-04', 'the usage view as a plain section over a Claude conversation is read', async (h) => {
  const A = await h.openSource('claude-chat');
  await A.evaluate(() => {
    const s = document.createElement('section');
    s.innerHTML = '<h2>Your usage</h2><div><p>Current session</p><p>12% used</p><p>Resets in 2 hours</p></div><div><p>This week</p><p>All models</p><p>41% used</p><p>Resets in 3 days</p></div>';
    document.body.append(s);
    location.hash = 'settings/usage';
  });
  await h.until('weekly 59% left and session 88% left', async () => {
    const c = await h.reading('claude-code');
    return !!c && c.limits.some((l) => l.percent_left === 59) && c.limits.some((l) => l.percent_left === 88);
  });
}, { fresh: true });

// --- P0-05 Cancelling with the button, and late writes ------------------------------------
add('P0-05', 'Cancel pressed while the page is being filled: the worker hears it, nothing is written', async (h) => {
  await begin(h, 'gemini', 'chatgpt');
  await slowPermit(h, 2500);
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForTimeout(1200);
  assert.equal(await h.panel.evaluate(() => rtUi.busy), 'confirmFill', 'control: the fill is still running');
  await pressEnd(h);
  assert.equal(await title(h), await h.text('rtDoneCancelled'));
  await B.waitForTimeout(3500);
  assert.deepEqual([(await h.site(B)).writes, (await h.site(B)).model, await h.phase(), await record(h)], [0, '', null, null]);
});
add('P0-05', 'Cancel pressed while the reviewer tab is still opening: the text never leaves', async (h) => {
  await begin(h, 'claude-chat', 'gemini');
  await h.worker.evaluate(() => {
    self.fills = 0;
    const open = rtPort.openClean, fill = rtPort.fillDraft;
    rtPort.openClean = async (...a) => { rtPort.openClean = open; const r = await open(...a); await rtPause(2500); return r; };
    rtPort.fillDraft = async (...a) => { self.fills += 1; rtPort.fillDraft = fill; return fill(...a); };
  });
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  // The page is up; the worker is still inside "open the reviewer page".
  await B.waitForFunction(() => window.site);
  await pressEnd(h);
  assert.equal(await title(h), await h.text('rtDoneCancelled'));
  await B.waitForTimeout(4000);
  assert.deepEqual([await h.worker.evaluate(() => self.fills), (await h.site(B)).writes, await h.phase()], [0, 0, null]);
  await h.worker.evaluate(() => { delete self.fills; });
});
add('P0-05', 'Cancel pressed while the review is being written back', async (h) => {
  const { A } = await toDeciding(h, 'claude-chat', 'chatgpt');
  await slowPermit(h, 2500);
  await h.panel.click('#rt-return'); await h.panel.waitForSelector('#rt-back'); await h.panel.click('#rt-return-fill');
  await A.waitForTimeout(1200);
  await pressEnd(h);
  assert.equal(await title(h), await h.text('rtDoneCancelled'));
  await A.waitForTimeout(3500);
  const s = await h.site(A);
  assert.deepEqual([s.writes, s.model, await h.phase()], [0, '', null]);
});
add('P0-05 guard', 'Cancel after a first attempt failed, and End while waiting', async (h) => {
  await begin(h, 'claude-code', 'chatgpt', { reviewer: { draft: '上次没发的草稿' } });
  const B = await h.fill('chatgpt');
  assert.equal(await h.reason(), 'composer_not_empty');
  await pressEnd(h);
  assert.deepEqual([await h.phase(), (await h.site(B)).model], [null, '上次没发的草稿'], 'the user\'s own draft is left alone');
  await h.reset();
  const { B: C } = await toWaiting(h, 'chatgpt', 'gemini');
  const draft = (await h.site(C)).model;
  await pressEnd(h);
  assert.deepEqual([await h.phase(), (await h.site(C)).model], [null, draft], 'a draft the user now owns is not removed');
});
add('P0-05', 'the page moves to another conversation after the first try: no second try', async (h) => {
  await begin(h, 'chatgpt', 'cursor', { reviewer: { moveOnInput: '/agents/bc-NEW888' } });
  const B = await h.fill('cursor');
  const s = await h.site(B);
  assert.deepEqual([s.path, s.model, s.writes], ['/agents/bc-NEW888', '', 0], 'the other conversation received nothing');
  assert.notEqual(await h.phase(), 'waiting');
});
add('P0-05', 'a permit that arrives after the deadline is not used', async (h) => {
  await begin(h, 'gemini', 'chatgpt');
  await h.worker.evaluate(async () => { const { roundtripTask } = await chrome.storage.session.get('roundtripTask'); await chrome.storage.session.set({ roundtripTask: { ...roundtripTask, expiresAt: Date.now() + 7000 } }); });
  await slowPermit(h, 7000, true);
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForTimeout(10000);
  await h.settled();
  assert.deepEqual([(await h.site(B)).writes, (await h.site(B)).model], [0, ''], 'nothing was typed after the task ended');
  assert.equal(await h.phase(), null);
});
add('P0-05 guard', 'the worker is stopped in the middle of a fill: the old permit is void', async (h) => {
  await begin(h, 'claude-chat', 'chatgpt');
  await slowPermit(h, 4000);
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForTimeout(1500);
  const cdp = await h.context.newCDPSession(h.panel);
  await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
  await h.settled();
  await B.waitForTimeout(3000);
  assert.equal((await h.site(B)).writes, 0);
  assert.deepEqual([await h.phase(), await h.reason()], ['waiting', 'fill_receipt_lost']);
  h.worker = h.context.serviceWorkers()[0] || h.worker;
}, { fresh: true });

// --- P1-01 Cleanup that fails -----------------------------------------------------------------
add('P1-01', 'the record cannot be deleted: it is emptied, the card says cancelled, a restart finds no task', async (h) => {
  await toWaiting(h, 'chatgpt', 'gemini');
  await h.worker.evaluate(() => { rtStore.remove = async () => { throw new Error('storage_failed'); }; });
  await pressEnd(h);
  assert.equal(await title(h), await h.text('rtDoneCancelled'));
  const left = JSON.stringify(await h.session());
  assert(!left.includes(OUT) && !left.includes('frozenPair'), `no text is left: ${left.slice(0, 200)}`);
  const cdp = await h.context.newCDPSession(h.panel);
  await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
  assert.equal(await h.panel.evaluate(() => rtCall('status').then((r) => r.run)), null, 'the restarted worker has no task');
  await h.panel.reload();
  await h.panel.waitForFunction(() => rtUi.drawn !== undefined && document.documentElement.lang);
  assert(await h.panel.isHidden('#rt-resume'));
  h.worker = h.context.serviceWorkers()[0] || h.worker;
}, { fresh: true });
add('P1-01 guard', 'storage that can neither delete nor overwrite: the card says so plainly', async (h) => {
  await toWaiting(h, 'claude-chat', 'chatgpt');
  await h.worker.evaluate(() => { const fail = async () => { throw new Error('storage_failed'); }; rtStore.remove = fail; rtStore.set = fail; });
  await pressEnd(h);
  assert.equal(await h.note(), await h.text('rtR_cleanup_failed'));
  assert(await h.panel.isVisible('#rt-end'), 'ending can be tried again');
}, { fresh: true });

// --- P1-02 Permission and what the card promises -----------------------------------------------
add('P1-02', 'site access taken away after the decision: the review is not written back', async (h) => {
  const { A } = await toDeciding(h, 'gemini', 'chatgpt');
  await h.panel.click('#rt-return'); await h.panel.waitForSelector('#rt-back');
  await h.worker.evaluate(() => { self.realAllowed = rtSiteAllowed; rtSiteAllowed = async () => false; });
  await h.panel.click('#rt-return-fill'); await h.settled();
  const s = await h.site(A);
  await h.worker.evaluate(() => { rtSiteAllowed = self.realAllowed; delete self.realAllowed; });
  assert.deepEqual([s.writes, s.model], [0, '']);
  assert.deepEqual([await h.phase(), await h.reason()], ['deciding', 'site_access_denied']);
});
add('P1-02', 'before a page has been through a step, the card says "to be checked", not "automatic"', async (h) => {
  await begin(h, 'chatgpt', 'gemini');
  const [auto, pending] = [await h.text('rtAuto'), await h.text('rtToCheck')];
  const labels = () => h.panel.evaluate(() => [...document.querySelectorAll('.rt-steps b')].map((b) => b.textContent));
  assert.deepEqual(await labels(), [auto, pending, pending, pending]);
  assert(await h.panel.isVisible('#rt-steps-hint'));
});

// --- P1-03 A user who sends at once -------------------------------------------------------------
for (const b of ['chatgpt', 'gemini', 'cursor', 'grok-build']) add('P1-03', `sent the instant the draft appeared: the review is still collected (${b})`, async (h) => {
  await begin(h, b === 'chatgpt' ? 'claude-chat' : 'chatgpt', b);
  const opened = h.newTab();
  await h.panel.click('#rt-fill');
  const B = await opened;
  await B.waitForFunction(() => window.site && site.model.trim());
  await B.click('#send');
  await h.settled();
  assert.deepEqual([await h.phase(), await h.reason()], ['waiting', null], await h.note());
  await answered(B); await h.collect();
  assert.equal(await h.phase(), 'deciding', await h.reason());
  assert((await h.panel.innerText('#rt-review')).includes(BACK));
  const s = await h.site(B);
  assert.deepEqual([s.sends, s.trusted, s.model], [1, true, ''], 'one send, the user\'s, and nothing pasted again afterwards');
});

// --- Runner ---------------------------------------------------------------------------------------
const queue = tasks.filter((t) => !only || `${t.finding} ${t.name}`.includes(only));
const started = Date.now();
let failed = 0;
async function one(h, task) {
  const t0 = Date.now();
  let error = null;
  try {
    await task.run(h);
    if (!h.closed) assert.deepEqual(h.errors, []);
  } catch (e) { error = e; failed += 1; }
  checks.push({ finding: task.finding, name: task.name, ok: !error, ms: Date.now() - t0, error: error ? String(error.message).slice(0, 600) : null });
  console.log(`${error ? 'FAIL' : 'ok  '} ${task.finding} · ${task.name} (${((Date.now() - t0) / 1000).toFixed(1)}s)${error ? '\n     ' + String(error.message).split('\n').slice(0, 6).join(' ').slice(0, 500) : ''}`);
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
if (!only) writeFileSync(process.env.RT_EVIDENCE || 'dist/roundtrip-round2-evidence.json', JSON.stringify({ version, build: process.env.RT_ZIP || 'dist', at: new Date().toISOString(), evidence: 'real Chromium, packaged extension, synthetic pages, card buttons', checks }, null, 1));
console.log(`${checks.length - failed}/${checks.length} round-2 checks passed; ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
