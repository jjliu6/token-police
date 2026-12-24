// URL builders + auto-pick for multi-dispatch. No browser.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = vm.createContext({ URL });
vm.runInContext(readFileSync(resolve(root, 'agents.js'), 'utf8'), ctx, { filename: 'agents.js' });

const problems = [];
const AGENTS = vm.runInContext('AGENTS', ctx);
const buildDispatch = vm.runInContext('buildDispatch', ctx);
const pickAutoDispatch = vm.runInContext('pickAutoDispatch', ctx);
const pickReadyDispatch = vm.runInContext('pickReadyDispatch', ctx);
const makeDispatchJob = vm.runInContext('makeDispatchJob', ctx);
const leftoverOf = vm.runInContext('leftoverOf', ctx);
const DISPATCH_TARGETS = vm.runInContext('DISPATCH_TARGETS', ctx);
const dispatchById = vm.runInContext('dispatchById', ctx);
const agentsForKind = vm.runInContext('agentsForKind', ctx);
const selectedForKind = vm.runInContext('selectedForKind', ctx);
const canDispatch = vm.runInContext('canDispatch', ctx);
const putDispatchPending = vm.runInContext('putDispatchPending', ctx);
const takeDispatchPending = vm.runInContext('takeDispatchPending', ctx);
const mergeDispatchJobs = vm.runInContext('mergeDispatchJobs', ctx);
const tileRects = vm.runInContext('tileRects', ctx);

const claude = AGENTS.find((a) => a.id === 'claude-code');
const grok = AGENTS.find((a) => a.id === 'grok-build');
const cursor = AGENTS.find((a) => a.id === 'cursor');
const bot = AGENTS.find((a) => a.id === 'grok-bot');

const c = buildDispatch(claude, 'fix login', 'jjliu6/token-police');
if (!c.url.includes('claude.ai/code')) problems.push('claude dispatch should open /code');
if (!c.url.includes('prompt=fix+login')) problems.push(`claude prompt param missing: ${c.url}`);
if (!c.url.includes('repositories=jjliu6')) problems.push(`claude repo param missing: ${c.url}`);
if (c.fill !== 'query') problems.push('claude should use query fill');

const g = buildDispatch(grok, 'hello world');
if (g.url !== 'https://grok.com/') problems.push(`grok should open bare grok.com, got ${g.url}`);
if (/[?&]q=/.test(g.url)) problems.push('grok must not use ?q= (that auto-sends)');
if (g.fill !== 'script') problems.push('grok should script-fill so the prompt is not sent');

const cur = buildDispatch(cursor, 'ship it');
if (cur.url !== 'https://cursor.com/agents') problems.push(`cursor url ${cur.url}`);
if (cur.fill !== 'script') problems.push('cursor should script-fill');

const cx = buildDispatch(AGENTS.find((a) => a.id === 'codex'), 'fix tests');
if (cx.url !== 'https://chatgpt.com/codex') problems.push(`codex should open Cloud UI, got ${cx.url}`);
if (/[?&]prompt=/.test(cx.url)) problems.push('codex must not use ?prompt= (that is chat / desktop, not Cloud)');
if (cx.fill !== 'script') problems.push('codex should script-fill');
if (buildDispatch(bot, 'nope').url.includes('cursor.com/agents')) {
  problems.push('Grok Bot must not open Cursor Agents');
}

const chatClaude = dispatchById('claude-chat');
const gpt = dispatchById('chatgpt');
const claudeChat = buildDispatch(chatClaude, 'hello');
if (claudeChat.url !== 'https://claude.ai/new') problems.push(`Claude chat should open /new, got ${claudeChat.url}`);
if (/[?&]q=/.test(claudeChat.url)) problems.push('Claude chat must not use ?q= (can auto-send)');
if (claudeChat.fill !== 'script') problems.push('Claude chat should script-fill');
const gptUrl = buildDispatch(gpt, 'hello');
if (gptUrl.url !== 'https://chatgpt.com/') problems.push(`ChatGPT should open chatgpt.com/, got ${gptUrl.url}`);
if (/[?&]q=/.test(gptUrl.url) || /[?&]prompt=/.test(gptUrl.url)) problems.push('ChatGPT must not auto-send via query');
if (agentsForKind('chat').some((a) => a.id === 'claude-code')) problems.push('Claude Code must not appear in Chat');
if (agentsForKind('code').some((a) => a.id === 'chatgpt' || a.id === 'claude-chat')) {
  problems.push('ChatGPT / Claude chat must not appear in Code');
}
if (!agentsForKind('chat').some((a) => a.id === 'claude-chat') || !agentsForKind('chat').some((a) => a.id === 'chatgpt')) {
  problems.push('Chat tab needs Claude + ChatGPT');
}
if (!agentsForKind('code').some((a) => a.id === 'claude-code') || !agentsForKind('code').some((a) => a.id === 'codex')) {
  problems.push('Code tab needs Claude Code + Codex');
}
if (leftoverOf(chatClaude, { 'claude-code': { limits: [{ percent_left: 62 }] } }) !== 62) {
  problems.push('Claude chat leftover should reuse Claude Code quota');
}

// The tightest window decides: weekly 90% with an empty 5-hour window is 0.
const tight = { 'claude-code': { limits: [{ percent_left: 90 }, { percent_left: 0 }] }, 'codex': { limits: [{ percent_left: 40 }, { percent_left: 55 }] } };
if (leftoverOf(claude, tight) !== 0) problems.push('leftover should be the tightest window, not the first one');
const tightPick = pickAutoDispatch('code', tight);
if (!tightPick || tightPick.id !== 'codex') problems.push(`an agent with an exhausted window must not be recommended, got ${tightPick && tightPick.id}`);
if (pickReadyDispatch('code', tight).some((a) => a.id === 'claude-code')) problems.push('an agent with an exhausted window is not ready');
// A separate pool (Cursor's "Other Models") does not block the main one.
if (leftoverOf({ id: 'cursor' }, { cursor: { limits: [{ percent_left: 70 }, { percent_left: 0, pool: 'alt' }] } }) !== 70) problems.push('a separate pool must not count as the tightest window');
if (leftoverOf(claude, { 'claude-code': { limits: [{ label: 'x' }, { percent_left: 33 }] } }) !== 33) problems.push('windows without a number are skipped');

const map = {
  'claude-code': { limits: [{ percent_left: 62 }] },
  'codex': { limits: [{ percent_left: 78 }] },
  'cursor': { limits: [{ percent_left: 88 }] },
  'grok-bot': { limits: [{ percent_left: 12 }] },
  'grok-build': { limits: [{ percent_left: 34 }] },
  'gemini': { limits: [{ percent_left: 91 }] },
};

const autoCode = pickAutoDispatch('code', map);
if (!autoCode || autoCode.id !== 'cursor') problems.push(`auto code should pick Cursor, got ${autoCode && autoCode.id}`);

const ready = pickReadyDispatch('code', map).map((a) => a.id);
if (ready.includes('grok-bot')) problems.push('Grok Bot at 12% must not be in ready pool');
if (!ready.includes('claude-code') || !ready.includes('codex') || !ready.includes('cursor')) {
  problems.push(`ready pool incomplete: ${ready.join(',')}`);
}

const job = makeDispatchJob(claude, '  fix login  ', 'jjliu6/token-police', false);
if (job.prompt !== 'fix login') problems.push('job prompt should be trimmed');
if (job.repo !== 'jjliu6/token-police') problems.push('code job should keep repo');
if (makeDispatchJob(grok, 'hi', 'jjliu6/token-police', true).repo) {
  problems.push('chat job should not keep repo');
}
if (bot.kind !== 'code') problems.push('Grok Bot is a coding agent');
if (grok.kind !== 'chat') problems.push('Grok is a chat agent');

const mixed = {
  'claude-code': {},
  'codex': { limits: [{ percent_left: 78 }] },
  'cursor': { limits: [{ percent_left: 88 }] },
  'grok-bot': { limits: [{ percent_left: 12 }] },
};
const autoKnown = pickAutoDispatch('code', mixed);
if (!autoKnown || autoKnown.id !== 'cursor') {
  problems.push(`unknown leftover must not beat 88% Cursor, got ${autoKnown && autoKnown.id}`);
}
if (leftoverOf(claude, {}) != null) problems.push('no data should be leftover null, not 100');
const emptyAuto = pickAutoDispatch('code', {});
if (emptyAuto) problems.push(`empty map auto must not pick anyone, got ${emptyAuto && emptyAuto.id}`);
if (pickReadyDispatch('code', {}).length) problems.push('empty map ready pool must be empty');
const crossed = selectedForKind(['cursor', 'grok-build', 'gemini'], 'chat');
if (crossed.join() !== 'grok-build,gemini') problems.push(`kind filter should drop Cursor, got ${crossed.join()}`);
if (selectedForKind(['cursor'], 'chat').length) problems.push('Cursor must not dispatch after switching to Chat');
if (canDispatch(bot)) problems.push('Grok Bot has no public composer and must not dispatch');
const fatBot = { 'grok-bot': { limits: [{ percent_left: 90 }] }, 'cursor': { limits: [{ percent_left: 40 }] } };
if (pickReadyDispatch('code', fatBot).some((a) => a.id === 'grok-bot')) {
  problems.push('Grok Bot must stay out of Auto / Select ready even at 90%');
}
if (selectedForKind(['cursor', 'grok-bot'], 'code').join() !== 'cursor') {
  problems.push('stored Grok Bot selection must be dropped');
}

let pending = putDispatchPending({}, 11, { prompt: 'one', host: 'cursor.com' });
pending = putDispatchPending(pending, 12, { prompt: 'two', host: 'gemini.google.com' });
if (pending['11'].prompt !== 'one' || pending['12'].prompt !== 'two') {
  problems.push('pending must keep both tab ids');
}
const taken = takeDispatchPending(pending, 11);
if (!taken.job || taken.job.prompt !== 'one') problems.push('claim should return tab 11 prompt');
if (taken.map['11']) problems.push('claimed tab must be removed');
if (!taken.map['12'] || taken.map['12'].prompt !== 'two') problems.push('other tab pending must stay');
const again = takeDispatchPending(taken.map, 11);
if (again.job) problems.push('second claim of same tab must be empty');
const closed = takeDispatchPending(taken.map, 12);
if (!closed.job || closed.job.prompt !== 'two') problems.push('tab close should take remaining job');
if (Object.keys(closed.map).length) problems.push('map should be empty after last take');
const legacy = takeDispatchPending({ tabId: 9, prompt: 'old', host: 'cursor.com' }, 9);
if (!legacy.job || legacy.job.prompt !== 'old') problems.push('legacy single-blob pending should still claim');
if (Object.keys(legacy.map).length) problems.push('legacy claim should clear the blob');
const legacyMiss = takeDispatchPending({ tabId: 9, prompt: 'old', host: 'cursor.com' }, 99);
if (legacyMiss.job) problems.push('legacy blob must not fill a different tab');

// Auto-send flag: only chat script-fill surfaces carry it (coding composers are
// gated off for now), and it must survive the pending round-trip so the content
// script knows whether to submit.
const sendJob = makeDispatchJob(grok, 'go', '', false, true);
if (sendJob.send !== true) problems.push('chat script-fill job must keep send=true');
const noSendJob = makeDispatchJob(claude, 'go', 'a/b', false, true);
if (noSendJob.send !== false) problems.push('query-fill job must never auto-send');
const offJob = makeDispatchJob(grok, 'go', '', false, false);
if (offJob.send !== false) problems.push('send must default off when not requested');
// Conservative gate: coding targets never auto-send yet, even with send=true.
if (makeDispatchJob(dispatchById('codex'), 'go', '', false, true).send !== false) {
  problems.push('Codex (coding) must not auto-send even when requested');
}
if (makeDispatchJob(dispatchById('cursor'), 'go', '', false, true).send !== false) {
  problems.push('Cursor (coding) must not auto-send even when requested');
}
let sp = putDispatchPending({}, 21, { prompt: 'go', host: 'grok.com', send: true });
if (sp['21'].send !== true) problems.push('pending must carry send flag');
const st = takeDispatchPending(sp, 21);
if (!st.job || st.job.send !== true) problems.push('claim must return the send flag');
const spOff = putDispatchPending({}, 22, { prompt: 'go', host: 'grok.com' });
if (spOff['22'].send !== false) problems.push('pending send must default false');

// Grok Build: a coding target that opens grok.com and carries mode:'build' so
// the content script flips the composer's mode selector before it sends.
const gbc = dispatchById('grok-build-code');
if (!gbc) problems.push('Grok Build must be a dispatch target');
if (gbc && gbc.kind !== 'code') problems.push('Grok Build must be a coding target');
if (gbc && gbc.name !== 'Grok Build') problems.push('Grok Build target must be labelled "Grok Build"');
if (!agentsForKind('code').some((a) => a.id === 'grok-build-code')) problems.push('Code tab must list Grok Build');
if (dispatchById('grok-bot')) problems.push('Grok Bot must not be a dispatch target');
if (agentsForKind('code').some((a) => a.id === 'grok-bot')) problems.push('Grok Bot must be gone from the Code tab');
const gbcBuilt = buildDispatch(gbc, 'make a snake game');
if (gbcBuilt.url !== 'https://grok.com/') problems.push(`Grok Build should open grok.com, got ${gbcBuilt.url}`);
if (gbcBuilt.mode !== 'build') problems.push('Grok Build must carry mode:build');
if (gbcBuilt.fill !== 'script') problems.push('Grok Build should script-fill');
if (leftoverOf(gbc, { 'grok-build': { limits: [{ percent_left: 44 }] } }) !== 44) {
  problems.push('Grok Build leftover should reuse the SuperGrok (grok-build) quota');
}
const gbcJob = makeDispatchJob(gbc, 'go', '', false, true);
if (gbcJob.mode !== 'build') problems.push('Grok Build job must keep mode:build');
// Grok Build is a coding target, so auto-send is gated off for now (prefill
// only) even though the user asked for send — its Build-mode submit isn't
// reliable enough to burn quota on yet.
if (gbcJob.send !== false) problems.push('Grok Build (coding) must not auto-send yet');
let mp = putDispatchPending({}, 31, { prompt: 'go', host: 'grok.com', send: true, mode: 'build' });
if (mp['31'].mode !== 'build') problems.push('pending must carry the mode flag');
const mt = takeDispatchPending(mp, 31);
if (!mt.job || mt.job.mode !== 'build') problems.push('claim must return the mode flag');
if (makeDispatchJob(grok, 'go', '', false, true).mode !== null) problems.push('chat Grok must not carry a mode');

let ap = putDispatchPending({}, 40, {
  prompt: 'review this',
  host: 'claude.ai',
  send: false,
  attachName: 'conversation.md',
  attachText: '# session',
});
if (!ap['40'] || ap['40'].attachName !== 'conversation.md' || ap['40'].attachText !== '# session') {
  problems.push('pending must carry a conversation.md attachment');
}
if (ap['40'].send !== false) problems.push('attachment pending must stay prefill-only');
const at = takeDispatchPending(ap, 40);
if (!at.job || at.job.attachName !== 'conversation.md') problems.push('claim must return the markdown attachment');

// Accumulating the board across dispatches: newest batch first, earlier
// still-open tabs kept, and a re-dispatched tab deduped (moved to the front).
const prior = [{ tabId: 1, name: 'A' }, { tabId: 2, name: 'B' }];
const merged = mergeDispatchJobs(prior, [{ tabId: 3, name: 'C' }]);
if (merged.map((j) => j.tabId).join() !== '3,1,2') problems.push(`merge order wrong: ${merged.map((j) => j.tabId).join()}`);
const readd = mergeDispatchJobs(prior, [{ tabId: 2, name: 'B2' }]);
if (readd.map((j) => j.tabId).join() !== '2,1') problems.push(`re-dispatched tab must dedupe to front: ${readd.map((j) => j.tabId).join()}`);
if (readd[0].name !== 'B2') problems.push('re-dispatched tab must take the fresh job');
if (mergeDispatchJobs(undefined, undefined).length) problems.push('merge of nothing must be empty');
if (mergeDispatchJobs([{ tabId: 5 }], []).map((j) => j.tabId).join() !== '5') problems.push('empty batch must keep prior tabs');

// Tiled-window layouts: rects must stay inside the work area, never overlap,
// and cover it. Screen offset (multi-monitor) must be respected.
const SCREEN = { left: 100, top: 50, width: 1600, height: 1000 };
function within(r) {
  return r.left >= SCREEN.left && r.top >= SCREEN.top
    && r.left + r.width <= SCREEN.left + SCREEN.width + 1
    && r.top + r.height <= SCREEN.top + SCREEN.height + 1
    && r.width > 0 && r.height > 0;
}
function overlaps(a, b) {
  return a.left < b.left + b.width && b.left < a.left + a.width
    && a.top < b.top + b.height && b.top < a.top + a.height;
}
for (const n of [1, 2, 3, 4]) {
  const rects = tileRects(n, SCREEN);
  if (rects.length !== n) problems.push(`tileRects(${n}) should give ${n} rects, got ${rects.length}`);
  rects.forEach((r, i) => { if (!within(r)) problems.push(`tile ${n}/${i} out of bounds: ${JSON.stringify(r)}`); });
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      if (overlaps(rects[i], rects[j])) problems.push(`tile ${n}: rects ${i} and ${j} overlap`);
    }
  }
}
// 3-window layout is "1 big left + 2 stacked right": job 0 is full height and
// wider than each of the two right-hand windows.
const three = tileRects(3, SCREEN);
if (three[0].height !== SCREEN.height) problems.push('3-tile main should be full height');
if (!(three[0].width >= three[1].width)) problems.push('3-tile main should be at least as wide as the stacked pair');
if (three[1].left !== three[2].left) problems.push('3-tile right column must share a left edge');
if (three[1].top === three[2].top) problems.push('3-tile right pair must be stacked, not overlapping');
// A missing/garbage screen must not crash — fall back to a sane full rect.
if (tileRects(2, null).length !== 2) problems.push('tileRects must tolerate a missing screen');

// Quota-window foundation: retain exact observation metadata, distinguish
// zero from unavailable, and let future callers classify eligibility explicitly.
const limitingQuotaWindow = vm.runInContext('limitingQuotaWindow', ctx);
const quotaRemaining = vm.runInContext('quotaRemaining', ctx);
const shortWindow = Object.freeze({ label: '5 hours', percent_left: 75, resets_at: 1234, scope: 'shared' });
const weekWindow = Object.freeze({ label: 'Weekly', percent_left: 30, resets_at: 5678, scope: 'shared' });
const extraWindow = Object.freeze({ label: 'Other models', percent_left: 1, resets_at: 9999, pool: 'alt', scope: 'other' });
const unknownWindow = Object.freeze({ label: 'Unknown', percent_left: 2 });
const known = (limit) => limit.scope === 'shared';
const windows = Object.freeze({ limits: Object.freeze([shortWindow, weekWindow, extraWindow]) });
if (limitingQuotaWindow(windows) !== weekWindow || quotaRemaining(windows) !== 30) problems.push('select actual limiting standard window and preserve reset metadata');
if (limitingQuotaWindow({ limits: [weekWindow, shortWindow] }) !== weekWindow) problems.push('limiting window must not depend on array order for unequal percentages');
if (limitingQuotaWindow({ limits: [shortWindow] }, known) !== shortWindow) problems.push('single-window accounts retain their real window');
if (limitingQuotaWindow({ limits: [weekWindow] }, known) !== weekWindow) problems.push('weekly-only account needs no invented 5h limit');
if (limitingQuotaWindow(windows, (limit) => limit.scope === 'other') !== extraWindow) problems.push('explicit other-pool activity can use its own window');
if (limitingQuotaWindow({ limits: [unknownWindow, weekWindow] }, known) !== weekWindow) problems.push('unknown scope must not become primary in scope-aware selection');
if (limitingQuotaWindow({ limits: [weekWindow] }, () => 'unknown') !== null) problems.push('classification must return exactly true');
const zeroWindow = { label: 'Weekly', percent_left: 0 };
if (limitingQuotaWindow({ limits: [shortWindow, zeroWindow] }) !== zeroWindow || quotaRemaining({ limits: [zeroWindow] }) !== 0) problems.push('zero is a real observed exhaustion');
const invalid = { limits: [null, {}, { percent_left: NaN }, { percent_left: Infinity }, { percent_left: -1 }, { percent_left: 101 }, { percent_left: '5' }] };
for (const row of [null, {}, { limits: [] }, invalid, { limits: [extraWindow] }]) {
  if (limitingQuotaWindow(row) !== null || quotaRemaining(row) !== null) problems.push('invalid, absent or alternate-only default windows must remain unavailable');
}
const tied = { label: 'Another period', percent_left: 30 };
if (limitingQuotaWindow({ limits: [weekWindow, tied] }) !== weekWindow) problems.push('tie retains first observation deterministically');

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('ok  dispatch URL builders, auto-pick, and jobs');
