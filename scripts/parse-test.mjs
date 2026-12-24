// Fixture tests for SuperGrok usage parsing (no browser required).

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {};
vm.runInNewContext(readFileSync(resolve(root, 'parse.js'), 'utf8'), ctx, { filename: 'parse.js' });
const { parseGrokUsage } = ctx;
if (typeof parseGrokUsage !== 'function') {
  console.error('parseGrokUsage was not loaded from parse.js');
  process.exit(1);
}

const USER_SUPERGROK = `
Settings
General
Account
Appearance
Behavior
Grok
Customize
Payments
Billing
Usage
Data & Information
Data Controls

Weekly SuperGrok Limit
Resets August 28, 2026 at 2:20 AM
Total Usage
33% used
Chat
16%
App Builder
10%
Automations
6%
Imagine
1%
Extra Usage Credits
$0.00
Buy Credits
Auto Top-Up
Automatically top-up when your credit balance runs low
Set up
`;

let failed = 0;
function check(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) {
    console.log(`ok  ${name}`);
    return;
  }
  failed++;
  console.error(`fail  ${name}\n  got  ${g}\n  want ${w}`);
}

function leftover(used) {
  return 100 - used;
}

{
  const p = parseGrokUsage(USER_SUPERGROK);
  check('user screenshot: used %', p && p.used, 33);
  check('user screenshot: remaining %', p && leftover(p.used), 67);
  check('user screenshot: reset', p && p.reset, 'August 28, 2026 at 2:20 AM');
  check('user screenshot: category sum', p && p.breakdown.reduce((s, x) => s + x.percent, 0), 33);
  check('user screenshot: App Builder slice', p && p.breakdown.find((x) => x.name === 'App Builder')?.percent, 10);
  check('user screenshot: category order', p && p.breakdown.map((x) => x.name), ['Chat', 'App Builder', 'Automations', 'Imagine']);
}

{
  const noisy = `Grok\nYour disk is 9% used\ncontinue the task\n${USER_SUPERGROK}`;
  const p = parseGrokUsage(noisy);
  check('ignores earlier "9% used" on grok.com (the 91%-left bug)', p && leftover(p.used), 67);
  check('noisy page still reports 33% used', p && p.used, 33);
}

{
  const oldFirstMatch = (T) => {
    const m = T.match(/(\d+)\s*%\s*used/i);
    return m ? parseInt(m[1], 10) : null;
  };
  const noisy = `chat history\n9% used\n${USER_SUPERGROK}`;
  check('old whole-page regex would have returned 9', oldFirstMatch(noisy), 9);
}

{
  const aria = `
Weekly SuperGrok Limit SuperGrok
Resets August 28, 2026 at 2:20 AM
App Builder 10% used
Automations 6% used
Chat 16% used
Imagine 1% used
Extra Usage Credits
`;
  const p = parseGrokUsage(aria);
  check('category aria-labels summing to total', p && p.used, 33);
  check('does not treat App Builder 10% as the weekly total', p && leftover(p.used), 67);
}

{
  const splitDigits = `
Weekly SuperGrok Limit SuperGrok
Resets August 28, 2026 at 2:20 AM
Total Usage
3
3
%
used
Chat 16%
App Builder 10%
Automations 6%
Imagine 1%
Extra Usage Credits
`;
  const p = parseGrokUsage(splitDigits);
  check('split "33% used" digits still resolve via category sum', p && p.used, 33);
}

{
  const noTotal = `
Weekly SuperGrok Limit SuperGrok
Resets August 28, 2026 at 2:20 AM
Chat 16%
App Builder 10%
Automations 6%
Imagine 1%
Extra Usage Credits
`;
  const p = parseGrokUsage(noTotal);
  check('fallback to category sum when Total Usage is not in the text', p && p.used, 33);
}

{
  const empty = `
Weekly SuperGrok Limit SuperGrok
Resets August 28, 2026 at 2:20 AM
Total Usage
0% used
Extra Usage Credits
$0.00
`;
  const p = parseGrokUsage(empty);
  check('0% used is valid (100% remaining)', p && leftover(p.used), 100);
}

{
  check('not the usage view', parseGrokUsage('just chatting with grok about code'), null);
}

// --- 2026-10 layout: "Grok Build" slice, total before reset, no "Total Usage" label ---
{
  const T = `Usage
Weekly SuperGrok Limit
10% used
Resets October 22, 2026 at 11:20 AM
Grok Build 7%
Automations 3%
Extra Usage Credits
$0.00
Additional Credits
Buy Credits
Auto Top-Up
Automatically top-up when your credit balance runs low.
Set up`;
  const p = parseGrokUsage(T);
  check('2026-10 layout: used %', p && p.used, 10);
  check('2026-10 layout: reset', p && p.reset, 'October 22, 2026 at 11:20 AM');
  check('2026-10 layout: Grok Build slice is known', p && p.breakdown.map((x) => x.name + ':' + x.percent), ['Grok Build:7', 'Automations:3']);
  const renamed = T.replace('Grok Build 7%', 'Companion Mode 7%');
  const q = parseGrokUsage(renamed);
  check('unknown slice name is still picked up generically', q && q.breakdown.map((x) => x.name + ':' + x.percent), ['Automations:3', 'Companion Mode:7']);
}

// --- Learn the REST shape from a DOM read, then read fresh JSON with the map ---
const { learnGrokApiMap, readGrokApiMap, grokFormatReset, grokParseResetMs, classifyCaptureFailure, captureTextSample } = ctx;
{
  const resetMs = Date.parse('October 22, 2026 11:20 AM');
  const parsed = { used: 10, reset: 'October 22, 2026 at 11:20 AM', breakdown: [{ name: 'Grok Build', percent: 7 }, { name: 'Automations', percent: 3 }] };
  const candidates = [
    { url: 'https://grok.com/rest/auth/get-user', method: 'GET', status: 200, json: { userId: 'u1', createTime: '2024-01-01T00:00:00Z' } },
    { url: 'https://grok.com/rest/app-chat/conversations', method: 'GET', status: 200, json: { conversations: [{ id: 'c1', title: 'ten things' }] } },
    {
      url: 'https://grok.com/rest/subscriptions/usage',
      method: 'POST',
      body: '{"window":"WEEKLY"}',
      headers: { 'content-type': 'application/json', cookie: 'sso=secret', authorization: 'Bearer nope', 'x-xai-request-id': 'abc' },
      status: 200,
      json: {
        weekly: {
          percentUsed: 10,
          resetsAt: new Date(resetMs).toISOString(),
          categories: [
            { name: 'Grok Build', percentUsed: 7 },
            { name: 'Automations', percentUsed: 3 },
          ],
        },
      },
    },
  ];
  const map = learnGrokApiMap(candidates, parsed, 1000);
  check('learn: picks the usage request', map && map.request.url, 'https://grok.com/rest/subscriptions/usage');
  check('learn: keeps method + body for replay', map && [map.request.method, map.request.body], ['POST', '{"window":"WEEKLY"}']);
  check('learn: drops cookie/authorization headers', map && Object.keys(map.request.headers).sort(), ['content-type', 'x-xai-request-id']);
  check('learn: used path + kind', map && [map.used.path.join('.'), map.used.kind], ['weekly.percentUsed', 'used']);
  check('learn: reset path + kind', map && [map.reset.path.join('.'), map.reset.kind], ['weekly.resetsAt', 'iso']);
  check('learn: array breakdown rule', map && map.breakdown.map((r) => r.type + ':' + (r.arrayPath || r.path).join('.') + ':' + (r.nameKey || '') + ':' + (r.valueKey || '')), ['array:weekly.categories:name:percentUsed']);

  // next week: different numbers, a brand-new slice → read straight from JSON
  const later = {
    weekly: {
      percentUsed: 42,
      resetsAt: '2026-10-29T18:20:00.000Z',
      categories: [
        { name: 'Grok Build', percentUsed: 30 },
        { name: 'Automations', percentUsed: 2 },
        { name: 'Imagine', percentUsed: 10 },
      ],
    },
  };
  const read = readGrokApiMap(map, later);
  check('read: used from map', read && read.used, 42);
  check('read: reset ms from map', read && read.resetAt, Date.parse('2026-10-29T18:20:00.000Z'));
  check('read: every category, including a new one', read && read.breakdown, [{ name: 'Grok Build', percent: 30 }, { name: 'Automations', percent: 2 }, { name: 'Imagine', percent: 10 }]);
  check('read: shape changed → null (falls back to DOM)', readGrokApiMap(map, { weekly: { usage: { pct: 42 } } }), null);
  check('read: out-of-range → null', readGrokApiMap(map, { weekly: { percentUsed: 180 } }), null);
  check('format reset round-trips through the DOM parser', grokParseResetMs(grokFormatReset(resetMs)), resetMs);
}

{
  // remaining-fraction shape with fixed-path slices and an epoch-seconds reset
  const resetMs = Date.parse('October 22, 2026 11:20 AM');
  const parsed = { used: 25, reset: 'October 22, 2026 at 11:20 AM', breakdown: [{ name: 'Chat', percent: 20 }, { name: 'Automations', percent: 5 }] };
  const cand = [{
    url: 'https://grok.com/rest/billing/limits', method: 'GET', status: 200,
    json: { superGrok: { remainingFraction: 0.75, resetUnix: Math.round(resetMs / 1000), chatPct: 20, automationsPct: 5, imaginePct: 0 } },
  }];
  const map = learnGrokApiMap(cand, parsed, 1);
  check('learn: remaining fraction kind', map && [map.used.path.join('.'), map.used.kind], ['superGrok.remainingFraction', 'remainingFraction']);
  check('learn: epoch seconds reset', map && map.reset.kind, 's');
  check('learn: fixed-path slices', map && map.breakdown.map((r) => r.type + ':' + r.name + ':' + r.path.join('.')), ['path:Chat:superGrok.chatPct', 'path:Automations:superGrok.automationsPct']);
  const read = readGrokApiMap(map, { superGrok: { remainingFraction: 0.4, resetUnix: 1800000000, chatPct: 50, automationsPct: 10 } });
  check('read: remaining fraction → used %', read && read.used, 60);
  check('read: epoch seconds → ms', read && read.resetAt, 1800000000000);
}

{
  // a number that merely equals the total, with no usage hint anywhere, is not a map
  const parsed = { used: 10, reset: null, breakdown: [] };
  const cand = [{ url: 'https://grok.com/rest/app-chat/conversations', method: 'GET', status: 200, json: { page: 10, items: [] } }];
  check('learn: coincidental number without hints is rejected', learnGrokApiMap(cand, parsed, 1), null);
  check('learn: nothing to learn from', learnGrokApiMap([], parsed, 1), null);
  const hinted = [{ url: 'https://grok.com/rest/foo', method: 'GET', status: 200, json: { quota: { percentUsed: 10 } } }];
  check('learn: usage-named key alone is enough', (learnGrokApiMap(hinted, parsed, 1) || {}).used, { path: ['quota', 'percentUsed'], kind: 'used' });
  const err = [{ url: 'https://grok.com/rest/subscriptions/usage', method: 'GET', status: 401, json: { error: 'unauthorized', percentUsed: 10 } }];
  check('learn: non-2xx responses are ignored', learnGrokApiMap(err, parsed, 1), null);
}

// --- Failure triage: which layer broke ---
{
  check('triage: empty page', classifyCaptureFailure('grok.com', '  Loading… '), 'blank_page');
  check('triage: login wall', classifyCaptureFailure('grok.com', 'Welcome back. Sign in to continue with Grok. Terms of service and privacy policy apply to everyone here.'), 'login_required');
  check('triage: grok page without the usage dialog', classifyCaptureFailure('grok.com', 'Ask Grok anything. Build Imagine Voice. New chat. History: ten things about my project and more text to pass the size gate.'), 'usage_view_closed');
  check('triage: grok dialog present but unparsed', classifyCaptureFailure('grok.com', 'Weekly SuperGrok Limit. Resets soon. Nothing numeric here but the dialog is open and long enough.'), 'parse_failed');
  check('triage: other site, no percent', classifyCaptureFailure('gemini.google.com', 'Gemini is ready. Start a conversation about anything you like, there is plenty of text.'), 'usage_view_closed');
  check('triage: other site, percent present', classifyCaptureFailure('gemini.google.com', 'Usage limits PRO. Something new 20% consumed. Resets on a date we do not recognise yet.'), 'parse_failed');
  const sample = captureTextSample('Account\njane.doe@example.com\n\n\nWeekly SuperGrok Limit\n10% used\n');
  check('sample: email removed', /\[email\]/.test(sample) && !/example\.com/.test(sample), true);
  check('sample: blank lines squeezed', /\n\n/.test(sample), false);
  check('sample: capped', captureTextSample('x'.repeat(5000)).length <= 702, true);
  // What the log keeps of a failed read: usage words, numbers and dates. No other word.
  const shape = ctx.captureShape('Account\njane.doe@example.com\nProject Falcon notes for Maria\n\nWeekly limit\nResets Sep 6 at 8:29 AM\n9% used\nCurrent usage 44% used, $23.50 of $40 included');
  check('shape: usage wording kept', /Weekly limit\nResets Sep 6 at 8:29 AM\n9% used\nCurrent usage 44% used \$23\.50 of \$40 included/.test(shape), true);
  check('shape: no name, title or address survives', /jane|example|Falcon|Maria|Account|notes/i.test(shape), false);
  check('shape: other words collapse to one dot a run', /· ·/.test(shape), false);
  check('shape: capped', ctx.captureShape('Weekly limit 9% used '.repeat(900)).length <= 702, true);
  check('shape: empty in, empty out', ctx.captureShape(''), '');
  check('shape: Chinese and French prose is not kept either', /我们|项目|bonjour|réunion/i.test(ctx.captureShape('我们的项目计划 bonjour réunion\nWeekly limit 9% used')), false);
}

const { parseCursorDashboard } = ctx;
if (typeof parseCursorDashboard !== 'function') {
  console.error('parseCursorDashboard was not loaded from parse.js');
  process.exit(1);
}

{
  const now = Date.parse('2026-09-17T12:00:00Z');
  const usage = {
    billingCycleEnd: String(now + 16 * 86400000),
    planUsage: { autoPercentUsed: 35.2, apiPercentUsed: 100 },
  };
  const plan = { planInfo: { planName: 'Pro+', price: '$60/mo', billingCycleEnd: String(now + 16 * 86400000) } };
  const sand = { usagePercent: 1.2, hasNonZeroIncludedLimit: true, nextResetTimestampUtc: now + 7 * 86400000 };
  const p = parseCursorDashboard(usage, plan, sand, now);
  check('cursor dashboard: models remaining', p && p.cursor && p.cursor.limits[0].percent_left, 64.8);
  check('cursor dashboard: other models remaining', p && p.cursor && p.cursor.limits[1].percent_left, 0);
  check('cursor dashboard: plan label', p && p.cursor && p.cursor.plan, 'Pro+ $60/mo');
  check('cursor dashboard: reset days', p && p.cursor && p.cursor.limits[0].resets_text, '(16 days)');
  check('cursor dashboard: grok bot remaining', p && p.grokBot && p.grokBot.limits[0].percent_left, 98.8);
  check('cursor dashboard: grok bot reset', p && p.grokBot && p.grokBot.limits[0].resets_text, '7 days left');
  check('cursor dashboard: grok not missing', p && p.grokMissing, false);
  // Exact cycle ends ride along for analytics; the rounded text is unchanged.
  check('cursor dashboard: exact reset timestamp', p && p.cursor && p.cursor.limits[0].resets_at, now + 16 * 86400000);
  check('cursor dashboard: other models share it', p && p.cursor && p.cursor.limits[1].resets_at, now + 16 * 86400000);
  check('cursor dashboard: grok bot exact reset', p && p.grokBot && p.grokBot.limits[0].resets_at, now + 7 * 86400000);
}

{
  const now = Date.parse('2026-09-17T12:00:00Z');
  const summary = {
    billingCycleEnd: '2026-10-03T12:00:00.000Z',
    individualUsage: { plan: { autoPercentUsed: 35, apiPercentUsed: 100 } },
  };
  const p = parseCursorDashboard(summary, { planInfo: { planName: 'Pro+', price: '$60/mo' } }, {
    hasNonZeroIncludedLimit: false,
    usagePercent: 0,
  }, now);
  check('usage-summary shape still parses cursor', p && p.cursor && p.cursor.limits[0].percent_left, 65);
  check('no grok bot allowance is section_missing', p && p.grokMissing, true);
  check('excluded grok bot is not a 100% ring', p && p.grokBot, null);
}

{
  check('empty dashboard json is null', parseCursorDashboard({}, {}, {}, Date.now()), null);
}

const { parseClaudeUsage } = ctx;
if (typeof parseClaudeUsage !== 'function') {
  console.error('parseClaudeUsage was not loaded from parse.js');
  process.exit(1);
}

const CLAUDE_USAGE_2026_09 = `
Your usage Max (5x)
On track. You should reach today's reset with room to spare.
Current session
Resets at 6:30 AM
8% used
This week
Resets at 5:00 PM
84% used
Fable this week
Separate weekly limit for Fable
Resets at 5:00 PM
72% used
Resets
Get extra wiggle room to explore Opus 5.5. Expires Oct 23.
Usage credits
$0
This week's usage by product
Claude Code
98%
`;

{
  const p = parseClaudeUsage(CLAUDE_USAGE_2026_09);
  check('claude 2026-09 weekly used is This week, not Fable or product', p && p.weekly, 84);
  check('claude 2026-09 weekly reset', p && p.weeklyReset, 'at 5:00 PM');
  check('claude 2026-09 session used', p && p.session, 8);
  check('claude 2026-09 session reset', p && p.sessionReset, 'at 6:30 AM');
}

{
  const p = parseClaudeUsage('All models\n30% used\nResets in 2 days\nCurrent session\n10% used\nResets in 1 hr 58 min');
  check('claude legacy All models weekly', p && p.weekly, 30);
  check('claude legacy weekly reset', p && p.weeklyReset, 'in 2 days');
  check('claude legacy session', p && p.session, 10);
  check('claude legacy session reset', p && p.sessionReset, 'in 1 hr 58 min');
}

{
  check('claude chat page is not usage', parseClaudeUsage('How can I help you today?'), null);
}

const CLAUDE_RECENTS = `
析方案
32GB 内存下草稿模型取舍
View all
前沿AI产品分析
AI Portfolio 产品点子
LingoClaw 开源与商业化策略
GitHub 多 agent 评审路由
Coding agent usage widget
Hermes Agent 与 oLlama 集成
1 session: Estha for Mac agentic apps (Unread)
Recents
`;

const CLAUDE_USAGE_2026_12_EXPANDED = `
Your usage Max
Fresh week. 6% of your weekly limit used.
Current session
Resets at 4:20 PM
38%
This week
Resets Saturday 5:00 PM
6%
Claude Code
2%
Chats
4%
Fable
Up to 50% of your weekly limit
8% of Fable limit
Resets Saturday 5:00 PM
Limit resets
3 available
Full reset
`;

const CLAUDE_USAGE_2026_12_COLLAPSED = `
Your usage Max
Fresh week. 6% of your weekly limit used.
Current session
Resets at 4:20 PM
38%
This week
Resets Saturday 5:00 PM
6%
Limit resets
3 available
Full reset
`;

{
  const p = parseClaudeUsage(CLAUDE_RECENTS + CLAUDE_USAGE_2026_12_EXPANDED);
  check('claude 2026-12 weekly from Fresh week, not Fable or Claude Code', p && p.weekly, 6);
  check('claude 2026-12 weekly reset Saturday', p && p.weeklyReset, 'Saturday 5:00 PM');
  check('claude 2026-12 session bare 38%', p && p.session, 38);
  check('claude 2026-12 session reset', p && p.sessionReset, 'at 4:20 PM');
}

{
  const p = parseClaudeUsage(CLAUDE_USAGE_2026_12_COLLAPSED);
  check('claude 2026-12 collapsed This week still 6%', p && p.weekly, 6);
  check('claude 2026-12 collapsed session 38%', p && p.session, 38);
}

{
  check('claude recents / usage widget is not leftover', parseClaudeUsage(CLAUDE_RECENTS), null);
}

{
  const p = parseClaudeUsage(`
Your usage Max
Fable
Up to 50% of your weekly limit
8% of Fable limit
Resets Saturday 5:00 PM
Claude Code
2%
Chats
4%
`);
  check('claude Fable / product rows fail closed', p, null);
}

{
  const { classifyCaptureFailure, captureTextSample } = ctx;
  check(
    'claude recents classify as closed overlay, not parse_failed',
    classifyCaptureFailure('claude.ai', CLAUDE_RECENTS + '\nSome doc is 32% done'),
    'usage_view_closed',
  );
  check(
    'claude usage panel with unreadable numbers is parse_failed',
    classifyCaptureFailure('claude.ai', 'Your usage Max plan\nThis week leftover unknown\nCurrent session still loading'),
    'parse_failed',
  );
  const sample = captureTextSample(CLAUDE_RECENTS + CLAUDE_USAGE_2026_12_EXPANDED);
  check(
    'claude text sample starts at Your usage, not usage widget',
    !!(sample && /^Your usage/.test(sample.replace(/^…/, '')) && !/usage widget/.test(sample)),
    true,
  );
}

const { parseCodexUsage } = ctx;
if (typeof parseCodexUsage !== 'function') {
  console.error('parseCodexUsage was not loaded from parse.js');
  process.exit(1);
}

const CODEX_ANALYTICS = `
Codex and Work Analytics
Usage
Weekly usage limit
Codex and ChatGPT share this limit
44% remaining
Resets Sep 26, 2026 at 3:00 AM PT
5-hour usage limit
100% remaining
Resets 8:12 PM
Usage limit resets
Full reset · Use reset
Credits remaining
0
`;

{
  const p = parseCodexUsage(CODEX_ANALYTICS);
  check('codex weekly remaining', p && p.weekly, 44);
  check('codex weekly reset is the dated line, not the 5-hour clock', p && p.weeklyReset, 'Sep 26, 2026 at 3:00 AM PT');
  check('codex 5-hour remaining', p && p.five, 100);
  check('codex 5-hour reset stays time-only', p && p.fiveReset, '8:12 PM');
  check('codex credits', p && p.credits, '0');
}

{
  const weeklyOnly = `
Weekly usage limit
82% remaining
Resets in 5 days
`;
  const p = parseCodexUsage(weeklyOnly);
  check('codex weekly-only remaining', p && p.weekly, 82);
  check('codex weekly-only reset', p && p.weeklyReset, 'in 5 days');
  check('codex weekly-only has no 5-hour row', p && p.five, null);
  check('codex weekly-only is complete when no 5-hour row exists', p && p.incomplete, false);
}
{
  const used = `
5-hour limit
Resets in 2h
95% used
Weekly limit
Resets in 3 days
95% used
`;
  const p = parseCodexUsage(used);
  check('codex used% weekly becomes remaining', p && p.weekly, 5);
  check('codex used% 5-hour becomes remaining', p && p.five, 5);
  check('codex used% page is complete', p && p.incomplete, false);
}

// 2026-10 新版 chatgpt.com/settings/usage?tab=overview（5 小时在前，周在后，"% left"）
const CODEX_OVERVIEW = `
Plan limits
Shared across Codex, Work, Workspace Agents, and ChatGPT for Excel.
5-hour limit
Resets in 5h 0m
100% left
Weekly limit
Resets in 6d 4h
97% left
Credits
Buy credits or turn on automatic reload to continue using Work and Codex when you reach usage limits.
0 credits remaining
Current balance
Automatic reload
Usage limit resets
Available 3
`;

{
  const p = parseCodexUsage(CODEX_OVERVIEW);
  check('codex overview weekly left', p && p.weekly, 97);
  check('codex overview weekly reset', p && p.weeklyReset, 'in 6d 4h');
  check('codex overview 5-hour left', p && p.five, 100);
  check('codex overview 5-hour reset', p && p.fiveReset, 'in 5h 0m');
  check('codex overview credits', p && p.credits, '0');
}

{
  // innerText 可能把重置时间和百分比拼成一行
  const joined = CODEX_OVERVIEW.replace('Resets in 6d 4h\n97% left', 'Resets in 6d 4h 97% left');
  const p = parseCodexUsage(joined);
  check('codex overview joined line weekly', p && p.weekly, 97);
  check('codex overview joined line reset has no percent tail', p && p.weeklyReset, 'in 6d 4h');
}

{
  // Analytics 标签页的 "Weekly limits" 表头不是额度行
  check('codex analytics tab is not usage', parseCodexUsage('Plan usage history\n5-hour limits\nWeekly limits\nPeriod\n% of limit used'), null);
}

{
  check('codex chat page is not usage', parseCodexUsage('What can I help with?'), null);
}

// --- 2026-10-22 after the weekly reset: the big "0%" is a NumberFlow widget in
// Shadow DOM, so innerText has a bare "used" and no category slices. The deep
// (Shadow DOM) copy appended after it does carry the number. ---
{
  const inner = `Settings\nUsage\nWeekly SuperGrok Limit\nused\nResets October 29, 2026 at 11:20 AM\nWeekly Grok Bot Limit\nused\nResets October 28, 2026 at 12:41 AM\nExtra Usage Credits\nAdditional Credits\nBuy Credits\nAuto Top-Up\nSet up`;
  check('reset week, innerText only: no guess', parseGrokUsage(inner), null);
  const deep = `Usage\nWeekly SuperGrok Limit\n0%\nused\nResets October 29, 2026 at 11:20 AM\nWeekly Grok Bot Limit\n2%\nused\nResets October 28, 2026 at 12:41 AM\nExtra Usage Credits\n$0.00\n`;
  const p = parseGrokUsage(inner + '\n' + deep);
  check('reset week, deep copy: used %', p && p.used, 0);
  check('reset week, deep copy: reset', p && p.reset, 'October 29, 2026 at 11:20 AM');
  const noSuper = deep.replace('0%\nused', 'used');
  check('Grok Bot "2% used" is never read as SuperGrok', parseGrokUsage(inner + '\n' + noSuper), null);
}

// --- Learning is skipped at 0% / 100% used: every stray 0 would match ---
{
  const cands = [{ url: 'https://grok.com/rest/subscriptions/usage', method: 'GET', status: 200, json: { weekly: { percentUsed: 0, credits: 0 } } }];
  check('learn: skipped at 0% used', learnGrokApiMap(cands, { used: 0, reset: null, breakdown: [] }, 0), null);
  check('learn: skipped at 100% used', learnGrokApiMap(cands, { used: 100, reset: null, breakdown: [] }, 0), null);
}

// --- 2026-10-23 user screenshot: 1% used, a single "Chat 1%" slice, big number invisible to innerText ---
{
  const T = `Usage\nWeekly SuperGrok Limit\nused\nResets October 29, 2026 at 11:20 AM\n•\nChat\n1%\nWeekly Grok Bot Limit\nused\nResets October 28, 2026 at 12:41 AM\nExtra Usage Credits\n$0.00\nAdditional Credits\nBuy Credits`;
  const p = parseGrokUsage(T);
  check('single slice: used %', p && p.used, 1);
  check('single slice: breakdown', p && p.breakdown.map((x) => x.name + ':' + x.percent), ['Chat:1']);
  check('single slice: reset', p && p.reset, 'October 29, 2026 at 11:20 AM');
}

// --- PR #76 regressions: explicit weekly headline must never be overridden by slice sum ---
{
  const GROK_OCT_2026 = `
Usage
Weekly limit reached
You hit your weekly limit. Switch to SuperGrok Plus for more usage.
Weekly SuperGrok Limit
100% used
Resets October 8, 2026 at 11:20 AM
Chat 41%
Grok Build 38%
Automations 12%
App Builder 9%
Extra Usage Credits
$0.00
Additional Credits
Auto Top-Up
`;
  const p = parseGrokUsage(GROK_OCT_2026);
  check('2026-10 modal: weekly headline is 100% used', p && p.used, 100);
  check('2026-10 modal: leftover is 0, not Grok Build 38', p && leftover(p.used), 0);
  check('2026-10 modal: slices keep Chat / Grok Build / Automations / App Builder', p && p.breakdown.map((x) => x.name + ' ' + x.percent), [
    'Chat 41', 'Grok Build 38', 'App Builder 9', 'Automations 12',
  ]);

  const noisyUsed = `chat history\nGrok Build 38%\nYour disk is 9% used\n${GROK_OCT_2026}`;
  const n = parseGrokUsage(noisyUsed);
  check('chat-history percents cannot override weekly headline', n && leftover(n.used), 0);

  // Explicit headline smaller than slice sum (e.g. slices sum to 100% share of usage):
  // headline MUST win instead of being overridden by catSum.
  const headlineBelowSlices = `
Weekly SuperGrok Limit
20% used
Resets October 8, 2026 at 11:20 AM
Chat 41%
Grok Build 38%
Automations 12%
App Builder 9%
Extra Usage Credits
`;
  const h = parseGrokUsage(headlineBelowSlices);
  check('explicit 20% headline is not overridden by 100% slice sum', h && h.used, 20);
  check('explicit 20% headline keeps 80% leftover', h && leftover(h.used), 80);

  // Explicit 0% used with non-zero slices must stay 0% used (100% left).
  const zeroWithSlices = `
Weekly SuperGrok Limit
0% used
Resets October 8, 2026 at 11:20 AM
Chat 16%
App Builder 10%
Extra Usage Credits
`;
  const z = parseGrokUsage(zeroWithSlices);
  check('explicit 0% headline is not overridden by stale slices', z && z.used, 0);

  // Explicit "remaining" headline must not be overridden by slices summing higher.
  const remainingWithSlices = `
SuperGrok Weekly Limit
93% remaining
Resets October 8, 2026 at 11:20 AM
Chat 41%
Grok Build 38%
Extra Usage Credits
`;
  const r = parseGrokUsage(remainingWithSlices);
  check('explicit 93% remaining headline is not overridden by slices', r && r.used, 7);

  // Split NumberFlow digits must resolve from the headline even when slices disagree.
  const splitDisagree = `
Weekly SuperGrok Limit SuperGrok
Resets October 8, 2026 at 11:20 AM
Total Usage
3
3
%
used
Chat 16%
Imagine 1%
Extra Usage Credits
`;
  const sd = parseGrokUsage(splitDisagree);
  check('split headline digits (33%) beat incomplete slice sum (17%)', sd && sd.used, 33);

  const split100 = `
Weekly SuperGrok Limit
1
0
0
%
used
Resets October 8, 2026 at 11:20 AM
Chat 41%
Extra Usage Credits
`;
  const s100 = parseGrokUsage(split100);
  check('split 3-digit headline (100% used) resolves directly', s100 && s100.used, 100);

  // Preceding multi-digit number (e.g. year) must not glue onto a following headline.
  const yearBefore = `
Weekly SuperGrok Limit
2026
33% used
Extra Usage Credits
`;
  const yb = parseGrokUsage(yearBefore);
  check('preceding year does not glue onto 33% used headline', yb && yb.used, 33);

  // Slice aria-labels before an explicit headline must not hijack the headline.
  const ariaThenHeadline = `
Weekly SuperGrok Limit
App Builder 10% used
Automations 6% used
Chat 16% used
40% used
Extra Usage Credits
`;
  const ah = parseGrokUsage(ariaThenHeadline);
  check('slice aria-labels before headline do not hijack 40% used', ah && ah.used, 40);

  // Unknown slice does not distort leftover and stays in breakdown.
  const unknownSlice = `
Weekly SuperGrok Limit SuperGrok
Resets October 8, 2026 at 11:20 AM
40% used
Chat 21%
Widgets 11%
Automations 8%
Extra Usage Credits
`;
  const u = parseGrokUsage(unknownSlice);
  check('unknown slice does not distort explicit 40% headline', u && leftover(u.used), 60);
  check('unknown slice stays in breakdown', u && u.breakdown.find((x) => x.name === 'Widgets')?.percent, 11);

  // Multi-section innerText + Shadow DOM deep copy: explicit headline in deep copy
  // must beat slice fallback in innerText while keeping breakdown.
  const innerSlicesOnly = `Usage\nWeekly SuperGrok Limit\nused\nResets October 29, 2026 at 11:20 AM\n•\nChat\n1%\nExtra Usage Credits`;
  const deepHeadlineOnly = `Usage\nWeekly SuperGrok Limit\n44%\nused\nResets October 29, 2026 at 11:20 AM\nExtra Usage Credits`;
  const ms = parseGrokUsage(innerSlicesOnly + '\n' + deepHeadlineOnly);
  check('deep copy explicit headline beats innerText slice fallback', ms && ms.used, 44);
  check('deep copy headline still preserves innerText breakdown', ms && ms.breakdown.map((x) => x.name + ':' + x.percent), ['Chat:1']);
}

{
  const { parseCodexUsage: codex, parseClaudeUsage: claude, parseCursorDashboard: cursorDash } = ctx;
  const neg = codex('Weekly limit\n-10% left\n5-hour limit\n40% left');
  check('Codex signed remaining is unread, not 10', neg && neg.weekly, null);
  check('Codex signed remaining marks the weekly row incomplete', neg && neg.incomplete, true);
  const dec = codex('Weekly limit\n99.9% left\n5-hour limit\n12.5% left');
  check('Codex decimal remaining keeps 99.9', dec && dec.weekly, 99.9);
  check('Codex decimal remaining keeps 12.5', dec && dec.five, 12.5);

  const claudeNeg = claude('Your usage\nThis week\n-10% used\nCurrent session\n10% used');
  check('Claude signed used is unread, not 10', claudeNeg && claudeNeg.weekly, null);
  const claudeDec = claude('Your usage\nThis week\n12.5% used\nCurrent session\n10% used');
  check('Claude decimal used keeps 12.5', claudeDec && claudeDec.weekly, 12.5);
  const claudeHead = claude('Your usage\n12.5% of your weekly limit used\nCurrent session\n10% used');
  check('Claude decimal headline keeps 12.5', claudeHead && claudeHead.weekly, 12.5);
  const claudeAvail = claude('Your usage\n12.5% of your weekly limit is available\nCurrent session\n10% used');
  check('Claude decimal available converts to 87.5 used', claudeAvail && claudeAvail.weekly, 87.5);

  const grokDec = parseGrokUsage('SuperGrok\nWeekly SuperGrok Limit\nTotal Usage 99.9%\n33% used');
  check('Grok decimal headline beats a later integer slice', grokDec && grokDec.used, 99.9);
  const grokNeg = parseGrokUsage('SuperGrok\nWeekly SuperGrok Limit\n-10% used');
  check('Grok signed used is unread, not 10', grokNeg && grokNeg.used, null);

  const cursor = cursorDash({ planUsage: { autoPercentUsed: 99.9, apiPercentUsed: 12.5 } }, null, null, 0);
  check('Cursor API 99.9% used stays 0.1% left', cursor && cursor.cursor.limits[0].percent_left, 0.1);
  check('Cursor API decimal used keeps the other window', cursor && cursor.cursor.limits[1].percent_left, 87.5);
}

if (failed) {
  console.error(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nAll parse tests passed.');
