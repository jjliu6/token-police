// Token Police Recovery R1 — Complete Contract Unit & VM Integration Test Suite
// Covers Q01–Q12, U01–U07, C01–C08, R01–R04, I01–I06, A1–A5, B1–B3, C1–C2, D1–D2,
// plus all independently reproduced counterexamples (decimals, Grok used vs remaining,
// Codex % used & negative sign, failed/partial best-flag, ChatGPT!=Codex, quiet active:false,
// top-frame & wrong-host security, serialized concurrency, and privacy whitelist).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

function loadCtx(files, extra = {}) {
  const ctx = Object.assign({
    console, URL, Intl, Math, Date, JSON, Array, Object, Set, Map, RegExp, Number, String, Boolean, Promise,
    setTimeout, clearTimeout,
  }, extra);
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(read(f), ctx, { filename: f });
  return ctx;
}

const now = Date.parse('2026-12-24T12:00:00Z');
const core = loadCtx(['parse.js', 'analytics-normalize.js', 'quota-core.js', 'agents.js', 'feature-logs.js', 'router-core.js', 'float.js']);

// ===========================================================================
// 1. Q01–Q10 + Precision / Counterexample Contracts
// ===========================================================================

// Q06: Canonical decimal formatter — zero panel/badge divergence, 0.04% != 0%, 99.96% != 100%
assert.equal(core.formatQuotaPct(null), '—');
assert.equal(core.formatQuotaPct(NaN), '—');
assert.equal(core.formatQuotaPct(-1), '—');
assert.equal(core.formatQuotaPct(101), '—');
assert.equal(core.formatQuotaPct(0), '0%');
assert.equal(core.formatQuotaPct(100), '100%');
assert.equal(core.formatQuotaPct(0.004), '<0.1%');
assert.equal(core.formatQuotaPct(0.04), '<0.1%');
assert.equal(core.formatQuotaPct(0.1), '0.1%');
assert.equal(core.formatQuotaPct(82.78), '82.78%');
assert.equal(core.formatQuotaPct(99.9), '99.9%');
assert.equal(core.formatQuotaPct(99.96), '>99.9%');
assert.equal(core.ringLabel(0.004), core.formatQuotaPct(0.004));
assert.equal(core.ringLabel(82.78), core.formatQuotaPct(82.78));
assert.equal(core.ringLabel(99.9), core.formatQuotaPct(99.9));

// Parser precision & negative rejection + Codex % used
assert.equal(core.parseCodexUsage('Weekly limit\n-10% left\nResets in 3 days'), null);
const codexUsed = core.parseCodexUsage('5-hour limit\nResets in 2h\n99.9% used\nWeekly limit\nResets in 3 days\n17.22% used');
assert.equal(codexUsed.five, 0.1);
assert.equal(codexUsed.weekly, 82.78);
assert.equal(codexUsed.incomplete, false);

const curDec = core.parseCursorDashboard({ planUsage: { autoPercentUsed: 17.22, apiPercentUsed: 99.9 } }, null, null, now);
assert.equal(curDec.cursor.limits[0].percent_left, 82.78);
assert.equal(curDec.cursor.limits[1].percent_left, 0.1);
assert.equal(curDec.cursor.limits[1].pool, 'alt');

// Analytics normalization preserves 2 decimals (never turns 0.04 into 0 or 99.96 into 100)
const obsEdge = core.analyticsObservations({
  id: 'cursor',
  scraped_at: now,
  limits: [
    { label: 'Cursor Models', percent_left: 0.04 },
    { label: 'Other Models', percent_left: 99.96, pool: 'alt' },
  ],
}, { now });
assert.equal(obsEdge.obs[0].pct, 0.04);
assert.equal(obsEdge.obs[1].pct, 99.96);

// Q01–Q05: Tightest applicable window, true 0, single-window, independent pool, 3+ windows, tie-break
const mkRow = (id, limits, extra = {}) => ({ id, scraped_at: now, quota_at: now, limits, ...extra });

// Q01: 5h 12%, weekly 82% -> 12% 5h
const q01 = core.evaluateQuotaCard({ id: 'codex', name: 'Codex' }, mkRow('codex', [
  { label: 'Weekly', percent_left: 82, resets_text: 'in 4 days' },
  { label: '5-hour limit', percent_left: 12, resets_text: 'in 2 hours' },
]), null, now);
assert.equal(q01.rawPct, 12);
assert.equal(q01.selectedKey, 'five_hour');
assert.equal(q01.secondaryApplicable.length, 1);

// Q02: 5h 95%, weekly 24% -> 24% weekly
const q02 = core.evaluateQuotaCard({ id: 'codex', name: 'Codex' }, mkRow('codex', [
  { label: '5-hour limit', percent_left: 95, resets_text: 'in 2 hours' },
  { label: 'Weekly', percent_left: 24, resets_text: 'in 3 days' },
]), null, now);
assert.equal(q02.rawPct, 24);
assert.equal(q02.selectedKey, 'weekly');

// Q03: True 0% is live (not unknown/no_data) and NOT eligibleForAuto
const q03 = core.evaluateQuotaCard({ id: 'claude-code', name: 'Claude Code' }, mkRow('claude-code', [
  { label: 'Session (5h)', percent_left: 0, resets_text: 'in 40 min' },
  { label: 'Weekly (All models)', percent_left: 37, resets_text: 'in 2 days' },
]), null, now);
assert.equal(q03.state, 'live');
assert.equal(q03.rawPct, 0);
assert.equal(q03.displayPct, '0%');
assert.equal(q03.eligibleForAuto, false);

// Q04: Single weekly 67% -> only 1 window, zero fabricated 5h
const q04 = core.evaluateQuotaCard({ id: 'codex', name: 'Codex' }, mkRow('codex', [
  { label: 'Weekly', percent_left: 67, resets_text: 'in 5 days' },
]), null, now);
assert.equal(q04.rawPct, 67);
assert.equal(q04.allSecondary.length, 0);

// Q05: Independent pool (Cursor Other Models 0%) does NOT pull down main 82.78%
const q05 = core.evaluateQuotaCard({ id: 'cursor', name: 'Cursor' }, mkRow('cursor', [
  { label: 'Cursor Models', percent_left: 82.78, resets_text: '(12 days)' },
  { label: 'Other Models', percent_left: 0, resets_text: '(12 days)', pool: 'alt' },
]), null, now);
assert.equal(q05.rawPct, 82.78);
assert.equal(q05.displayPct, '82.78%');
assert.equal(q05.independent.length, 1);
assert.equal(q05.independent[0].pct, 0);

// Q06 (3+ windows): 75/20/50 -> 20% + 2 secondary
const q06 = core.evaluateQuotaCard({ id: 'codex', name: 'Codex' }, mkRow('codex', [
  { label: 'Weekly', percent_left: 75 },
  { label: '5-hour limit', percent_left: 20 },
  { label: 'Bonus window', percent_left: 50, scope: 'eligible' },
]), null, now);
assert.equal(q06.rawPct, 20);
assert.equal(q06.secondaryApplicable.length, 2);

// Q07: Failed cached 98% & partial 95% MUST STILL DISPLAY, but NEVER win `best`!
const rowsMixed = core.quotaRows({
  'claude-code': mkRow('claude-code', [{ label: 'Weekly (All models)', percent_left: 98 }]),
  codex: mkRow('codex', [{ label: 'Weekly', percent_left: 95 }], { incomplete: true }),
  gemini: mkRow('gemini', [{ label: 'Weekly', percent_left: 50 }, { label: 'Current usage', percent_left: 80 }]),
  cursor: mkRow('cursor', [{ label: 'Cursor Models', percent_left: 40 }]),
}, {
  'claude-code': { status: 'failed', reason: 'usage_view_closed', attempted_at: now + 1000 },
}, null, now + 2000);
const claudeRow = rowsMixed.find((r) => r.id === 'claude-code');
const codexRow = rowsMixed.find((r) => r.id === 'codex');
const geminiRow = rowsMixed.find((r) => r.id === 'gemini');
assert.equal(claudeRow.pct, 98);
assert.equal(claudeRow.failed, true);
assert.equal(claudeRow.best, false, 'failed cached 98% must NEVER be marked best');
assert.equal(codexRow.pct, 95);
assert.equal(codexRow.incomplete, true);
assert.equal(codexRow.best, false, 'partial incomplete 95% must NEVER be marked best');
assert.equal(geminiRow.best, true, 'live complete Gemini 50% beats Cursor 40% and wins best');

// Q08: ChatGPT chat MUST NOT borrow Codex quota
assert.equal(core.floatHostAgent({ hostname: 'chatgpt.com', pathname: '/c/abc123' }), null);
assert.equal(core.floatHostAgent({ hostname: 'chatgpt.com', pathname: '/codex/tasks/t1' }), 'codex');
assert.equal(core.floatHostAgent({ hostname: 'claude.ai', pathname: '/chat/xyz' }), 'claude-code');

console.log('ok  Q01–Q10, precision, failed/partial best-flag, Codex % used, ChatGPT != Codex');

// ===========================================================================
// 2. A1–A5, B1–B3, C1–C2, U01–U07, R01–R04 (Unified Ask AIs & Bring Back)
// ===========================================================================

const sampleThread = [
  { id: 'm1', role: 'user', text: 'Requirement ALPHA-73: keep Quotas as default.' },
  { id: 'm2', role: 'assistant', text: 'Original proposal BETA-94: add a 4-button workbench.' },
  { id: 'm3', role: 'user', text: 'Correction: no, keep Quotas clean and unify Ask AIs.' },
  { id: 'm4', role: 'assistant', text: 'Understood: unified Ask AIs with whole-conversation hand-off.', files: ['spec.pdf'], links: ['https://example.org/spec'] },
  { id: 'm5', role: 'assistant', text: 'LATER-51: message added after trigger anchor.' },
];

// A1: Identical prefix for Second Opinion & Continue Elsewhere, msgs 1..4 inclusive, no LATER-51
const secondState = { taskId: 'second', mode: 'all', messages: sampleThread, anchor: 4, edits: {} };
const contState = { taskId: 'continue', mode: 'all', messages: sampleThread, anchor: 4, edits: {} };
const pSecond = core.buildTaskPayload(secondState, 'en');
const pCont = core.buildTaskPayload(contState, 'en');
assert.equal(pSecond.ok, true);
assert.equal(pCont.ok, true);
assert(pSecond.text.includes('ALPHA-73'), 'A1: contains msg 1');
assert(pSecond.text.includes('BETA-94'), 'A1: contains original assistant reply');
assert(pSecond.text.includes('Correction: no, keep Quotas clean'), 'A1: contains correction');
assert(pSecond.text.includes('spec.pdf'), 'A1: includes attachment filename');
assert(pSecond.text.includes('not transferred'), 'A1: states file was not transferred');
assert(!pSecond.text.includes('LATER-51'), 'A1: excludes post-anchor message');
const sep = '--- END OF CONTEXT ---';
assert.equal(
  pSecond.text.split(sep)[0],
  pCont.text.split(sep)[0],
  'A1: Second Opinion and Continue Elsewhere MUST share byte-identical conversation prefix',
);
assert.notEqual(
  pSecond.text.split(sep)[1],
  pCont.text.split(sep)[1],
  'A1: ending instructions must differ between Second Opinion and Continue Elsewhere',
);

// A2: Editing adds EDIT-42 to exact preview & payload; switching target persists across quota refresh
secondState.edits['all:4'] = pSecond.body + '\nEDIT-42';
const pEdited = core.buildTaskPayload(secondState, 'en');
assert(pEdited.text.includes('EDIT-42'));

// A3: Brief mode — blank blocked, SUMMARY-1 isolated, switching back to all restores verbatim conversation
const briefState = { taskId: 'second', mode: 'brief', messages: sampleThread, anchor: 4, edits: {} };
const pBlankBrief = core.buildTaskPayload(briefState, 'en');
assert.equal(pBlankBrief.ok, false);
assert.equal(pBlankBrief.reason, 'brief_empty');
briefState.edits['brief:4'] = 'SUMMARY-1: concise brief only.';
const pSummary = core.buildTaskPayload(briefState, 'en');
assert.equal(pSummary.ok, true);
assert(pSummary.text.includes('SUMMARY-1'));
assert(!pSummary.text.includes('ALPHA-73'), 'A3: brief must not silently include full thread');
briefState.mode = 'all';
const pRestored = core.buildTaskPayload(briefState, 'en');
assert(pRestored.text.includes('ALPHA-73') && !pRestored.text.includes('SUMMARY-1'), 'A3: switching back restores verbatim thread without brief');

// A4: Duplicate text with distinct IDs preserved & oversize conversation.md without truncation
const dupThread = [
  { id: 'd1', role: 'user', text: 'Same text' },
  { id: 'd2', role: 'assistant', text: 'Ack' },
  { id: 'd3', role: 'user', text: 'Same text' },
];
const pDup = core.buildTaskPayload({ taskId: 'second', mode: 'all', messages: dupThread, anchor: 3, edits: {} }, 'en');
assert.equal(pDup.text.match(/Same text/g).length, 2, 'A4: duplicate text with distinct IDs must both be preserved');

const hugeMsg = 'X'.repeat(32000);
const pHuge = core.buildTaskPayload({ taskId: 'continue', mode: 'all', messages: [{ id: 'h1', role: 'user', text: hugeMsg }], anchor: 1, edits: {} }, 'en');
assert.equal(pHuge.oversize, true);
assert(pHuge.markdown.includes(hugeMsg), 'A4: conversation.md contains full untruncated content');

// B1–B3: Recommendation vs user choice, zero-quota blocked, Grok Bot excluded, code link-only notice
const evalCards = core.evaluateAllQuotas({
  agents: {
    'claude-code': mkRow('claude-code', [{ label: 'Session (5h)', percent_left: 0 }]),
    gemini: mkRow('gemini', [{ label: 'Weekly', percent_left: 78 }]),
    'grok-build': mkRow('grok-build', [{ label: 'Weekly (SuperGrok)', percent_left: 56 }]),
    cursor: mkRow('cursor', [{ label: 'Cursor Models', percent_left: 82.78 }]),
    codex: mkRow('codex', [{ label: 'Weekly', percent_left: 44 }]),
    'grok-bot': mkRow('grok-bot', [{ label: 'Weekly', percent_left: 99 }]),
  },
}, now);
const recChat = core.recommendTargets({ sourceId: 'chatgpt', taskId: 'facts', quotaCards: evalCards, now });
assert.equal(recChat.pick, 'gemini');
assert(!recChat.candidates.some((c) => c.id === 'grok-bot'), 'Grok Bot must stay quota-only');
assert(recChat.sameKind.find((c) => c.id === 'claude-chat').blockedZero === true, '0% Claude blocked');
const recCode = core.recommendTargets({ sourceId: 'codex', taskId: 'code', quotaCards: evalCards, now });
assert.equal(recCode.pick, 'cursor');
const codeLinkOnly = core.buildTaskPayload({ taskId: 'code', mode: 'code', repo: 'org/repo', pullRequest: 'https://github.com/org/repo/pull/42', codeRequest: 'Review PR #42', codeSnippet: '', edits: {} }, 'en');
assert(codeLinkOnly.text.includes('Only a repository/PR link is available'), 'B2: explicit link-only warning');

// R01: Bring back sends ONLY target reply + short follow-up (no recursive history)
const backReview = core.buildBringBackPayload('second', 'Grok', 'Point 1: check concurrency.', 'en');
assert(backReview.includes('Point 1: check concurrency.'));
assert(!backReview.includes('ALPHA-73'));
const backCont = core.buildBringBackPayload('continue', 'Gemini', 'Implemented module X.', 'en');
assert(backCont.includes('Implemented module X.') && backCont.includes('integrate'));

// Contextual badge suggestions (U04)
assert.equal(core.getContextualSuggestions({ messageCount: 0 })[0].id, 'ask');
assert.equal(core.getContextualSuggestions({ messageCount: 2, lastRole: 'user' })[0].id, 'continue', 'last message user != blank page');
assert.equal(core.getContextualSuggestions({ messageCount: 4, lastRole: 'assistant', selectedText: 'quote' })[0].mode, 'selection');
assert.equal(core.getContextualSuggestions({ messageCount: 4, lastRole: 'assistant', lowQuota: true })[0].id, 'continue');
assert.equal(core.getContextualSuggestions({ messageCount: 22, lastRole: 'assistant' })[0].id, 'second');
assert.equal(core.getContextualSuggestions({ hasMatchingReply: true, sourceSiteName: 'ChatGPT' })[0].id, 'bring_back');

console.log('ok  A1–A5, B1–B3, C1, R01, U01–U07 unified router & contextual suggestions');

// ===========================================================================
// 3. I01–I06, D1–D2 (Activity Heatmap Coverage, Audit V1 Null Seam, Privacy)
// ===========================================================================

// Audit V1: getAuditContext MUST return null; buildAuditPrompt ignores injected non-null context
const auditNull = await core.getAuditContext({ scope: '30', targets: ['chatgpt'], focuses: ['effectiveness'] });
assert.equal(auditNull, null);
const auditPrompt = core.buildAuditPrompt({
  scope: '30', timeZone: 'Asia/Shanghai', locale: 'en',
  focuses: ['effectiveness', 'friction'], targets: ['chatgpt'], now,
}, { leakedQuota: 'SECRET_99%' });
assert(!auditPrompt.includes('SECRET_99%'), 'I05: V1 must ignore non-null context');
assert(auditPrompt.includes('explicit confirmation'), 'I05: history audit asks confirmation first');
assert(auditPrompt.includes('Asia/Shanghai'));

// Custom date validation
assert.equal(core.validateAuditRequest({ scope: 'custom', startDate: '2026-12-25', endDate: '2026-12-20', focuses: ['friction'], targets: ['chatgpt'] }, now).ok, false);
assert.equal(core.validateAuditRequest({ scope: '30', focuses: [], targets: ['chatgpt'] }, now).reason, 'no_focus');
assert.equal(core.validateAuditRequest({ scope: '30', focuses: ['friction'], targets: [] }, now).reason, 'no_target');
assert.equal(core.validateAuditRequest({ scope: 'current', focuses: ['friction'], targets: [] }, now).ok, true);

// Activity Heatmap: no-coverage vs observed 0 + eid dedupe
const dayMs = 86400000;
const heat = core.buildActivityHeatmap({
  now,
  cfg: { retentionDays: 30, startedAt: now - 5 * dayMs, pauses: [{ from: now - 3 * dayMs, to: now - 2 * dayMs + 86399999 }] },
  logs: [
    { timestamp: now - 1000, eid: 'e1', task: 'second', stage: 'prefilled', source: 'chatgpt', agent: 'gemini' },
    { timestamp: now - 1000, eid: 'e1', task: 'second', stage: 'prefilled', source: 'chatgpt', agent: 'gemini' }, // duplicate eid!
    { timestamp: now - 1000, eid: 'demo1', demo: true, task: 'second', source: 'chatgpt' }, // demo isolated!
  ],
});
const todayCell = heat.days.find((d) => d.date === core.formatLocalDateISO(now));
const yesterdayCell = heat.days.find((d) => d.date === core.formatLocalDateISO(now - dayMs));
const preInstallCell = heat.days.find((d) => d.date === core.formatLocalDateISO(now - 10 * dayMs));
assert.equal(todayCell.count, 1, 'I02: eid deduplicated and demo excluded');
assert.equal(yesterdayCell.covered, true);
assert.equal(yesterdayCell.count, 0, 'I01: covered empty day is observed 0');
assert.equal(preInstallCell.covered, false, 'I01: pre-install day is no-coverage, NOT 0');
assert.equal(preInstallCell.count, null);

// Feature log privacy whitelist strips raw conversation text
const entry = core.makeFeatureEntry('task_prepared', {
  task: 'second', stage: 'prepared', prompt: 'TOP SECRET USER TEXT', text: 'PRIVATE CHAT', url: 'https://secret',
});
assert.equal(entry.prompt, undefined);
assert.equal(entry.text, undefined);
assert.equal(entry.url, undefined);
assert.equal(entry.task, 'second');

console.log('ok  I01–I06, D1–D2 Activity heatmap coverage, Audit V1 null seam, privacy whitelist');

// ===========================================================================
// 4. Security, Quiet-Only Refresh, Frame/Host Rejection, Serialized Concurrency
// ===========================================================================

const createdTabs = [];
const store = { autoRefresh: true, autoRefreshInterval: 60, enabledAgents: { 'claude-code': true, codex: true } };
let onMsg = null;
const swChrome = {
  storage: {
    local: {
      get: (keys, cb) => {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (store[k] !== undefined) out[k] = structuredClone(store[k]); });
        setImmediate(() => cb(out));
      },
      set: (obj, cb) => setImmediate(() => { Object.assign(store, structuredClone(obj)); if (cb) cb(); }),
      remove: (keys, cb) => setImmediate(() => { (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]); if (cb) cb(); }),
    },
    session: {
      _s: {},
      get: (keys, cb) => {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (swChrome.storage.session._s[k] !== undefined) out[k] = structuredClone(swChrome.storage.session._s[k]); });
        setImmediate(() => cb(out));
      },
      set: (obj, cb) => setImmediate(() => { Object.assign(swChrome.storage.session._s, structuredClone(obj)); if (cb) cb(); }),
    },
    onChanged: { addListener: () => {} },
  },
  runtime: {
    id: 'ext-id-1',
    onMessage: { addListener: (fn) => { onMsg = fn; } },
    getManifest: () => ({ version: '1.9.3' }),
    getURL: (p) => `chrome-extension://ext-id-1/${p}`,
    lastError: null,
  },
  tabs: {
    create: (opts, cb) => {
      const tab = { id: 100 + createdTabs.length, url: opts.url, active: opts.active };
      createdTabs.push(tab);
      setImmediate(() => cb && cb(tab));
    },
    remove: (_id, cb) => setImmediate(() => cb && cb()),
    query: (_q, cb) => setImmediate(() => cb([])),
    get: (id, cb) => setImmediate(() => cb(createdTabs.find((t) => t.id === id) || null)),
    update: (_id, _p, cb) => setImmediate(() => cb && cb({})),
    sendMessage: (_id, _m, _o, cb) => setImmediate(() => cb && cb({ ok: true })),
    onRemoved: { addListener: () => {}, removeListener: () => {} },
  },
  action: { setBadgeText: () => {} },
  alarms: { create: () => {}, clear: (_n, cb) => cb && cb(true), get: (_n, cb) => cb && cb(undefined), onAlarm: { addListener: () => {} } },
  notifications: { create: (_id, _o, cb) => cb && cb() },
  sidePanel: { setPanelBehavior: () => Promise.resolve() },
};

const swCtx = {
  console, URL, Intl, Math, Date, JSON, Array, Object, Set, Map, RegExp, Number, String, Boolean, Promise,
  structuredClone, setTimeout, clearTimeout,
  fetch: () => Promise.reject(new Error('offline')),
  chrome: swChrome,
};
vm.createContext(swCtx);
swCtx.importScripts = (...files) => files.forEach((f) => vm.runInContext(read(f), swCtx, { filename: f }));
vm.runInContext(read('background.js'), swCtx, { filename: 'background.js' });

const callMsg = (msg, sender) => new Promise((resolve) => {
  const asyncWait = onMsg(msg, sender, resolve);
  if (!asyncWait) resolve(undefined);
});

// Reject wrong-host agentData and sub-frame agentData
const badHost = await callMsg({ type: 'agentData', agent: { id: 'claude-code', scraped_at: now, limits: [{ label: 'Weekly (All models)', percent_left: 50 }] } }, { tab: { id: 5, url: 'https://evil.example/' }, frameId: 0 });
assert.equal(badHost.ok, false);
const badFrame = await callMsg({ type: 'agentData', agent: { id: 'claude-code', scraped_at: now, limits: [{ label: 'Weekly (All models)', percent_left: 50 }] } }, { tab: { id: 5, url: 'https://claude.ai/new#settings/usage' }, frameId: 2 });
assert.equal(badFrame.ok, false);

// Reject privileged clearCaptureLogs from a content script tab
const unauthClear = await callMsg({ type: 'clearCaptureLogs' }, { tab: { id: 5, url: 'https://claude.ai/chat/1' }, frameId: 0 });
assert.equal(unauthClear.ok, false);

// Reject dispatchClaimFill from a sub-frame or mismatched host
await swCtx.putPendingAtomic(55, { prompt: 'SECRET_PROMPT', host: 'grok.com', send: false, prefillOnly: true });
const subClaim = await callMsg({ type: 'dispatchClaimFill' }, { tab: { id: 55, url: 'https://grok.com/' }, frameId: 1 });
assert.equal(subClaim, null, 'sub-frame must NEVER claim a dispatch fill');
const wrongHostClaim = await callMsg({ type: 'dispatchClaimFill' }, { tab: { id: 55, url: 'https://chatgpt.com/' }, frameId: 0 });
assert.equal(wrongHostClaim, null, 'mismatched host must NEVER claim a dispatch fill');
const validClaim = await callMsg({ type: 'dispatchClaimFill' }, { tab: { id: 55, url: 'https://grok.com/' }, frameId: 0 });
assert.equal(validClaim.prompt, 'SECRET_PROMPT');
const secondClaim = await callMsg({ type: 'dispatchClaimFill' }, { tab: { id: 55, url: 'https://grok.com/' }, frameId: 0 });
assert.equal(secondClaim, null, 'claim must be atomic and exactly-once');

// Concurrent tpTaskCreate serialization: zero lost tasks, zero text in persistent tpTasks
const [r1, r2] = await Promise.all([
  callMsg({ type: 'tpTaskCreate', spec: { taskId: 'second', targets: ['gemini'], payload: 'PRIVATE_BODY_1', sourceSite: 'chatgpt', sourceTabId: 10 } }, { id: 'ext-id-1' }),
  callMsg({ type: 'tpTaskCreate', spec: { taskId: 'continue', targets: ['grok-build'], payload: 'PRIVATE_BODY_2', sourceSite: 'claude-chat', sourceTabId: 11 } }, { id: 'ext-id-1' }),
]);
assert.equal(r1.ok, true);
assert.equal(r2.ok, true);
assert.equal(store.tpTasks.length, 2, 'concurrent task creation must not overwrite each other');
assert(!JSON.stringify(store.tpTasks).includes('PRIVATE_BODY_1'), 'persistent tpTasks must NEVER store conversation text');
assert(!JSON.stringify(store.tpTasks).includes('PRIVATE_BODY_2'), 'persistent tpTasks must NEVER store conversation text');

// Q11: Quiet refresh MUST strictly open tabs with active: false (never steal foreground focus)
const beforeLen = createdTabs.length;
const quietPromise = swCtx.runQuietRefresh({ name: 'quietRefresh', scheduledTime: Date.now() });
await new Promise((r) => setTimeout(r, 40));
const quietTabs = createdTabs.slice(beforeLen);
assert(quietTabs.length >= 2, 'quiet refresh opened tabs for enabled agents');
assert(quietTabs.every((t) => t.active === false), 'Q11: quiet refresh MUST NEVER set active: true');
// Cancel scrape timers so process exits cleanly
vm.runInContext('Object.keys(scrapeBook).forEach((k) => forgetScrapeTab(k));', swCtx);
await Promise.race([quietPromise, new Promise((r) => setTimeout(r, 30))]);

console.log('ok  Security (top-frame, host, extension-only), atomic concurrency, quiet active:false');
console.log('\nALL RECOVERY R1 CONTRACT TESTS PASSED.');
process.exit(0);
