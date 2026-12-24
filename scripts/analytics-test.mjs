// Usage Analytics: normalisation, storage and statistics.
//
// The 23 numbered cases are the acceptance cases from the V1 hand-off. They run
// against the real modules: observations go through analyticsObservations and
// the IndexedDB store (scripts/fake-idb.mjs stands in for the browser's), and
// where the case is about the service worker, through background.js itself.
// Time is fixed and the zone is pinned so every figure can be re-derived by hand.

process.env.TZ = 'Asia/Singapore';

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createFakeIndexedDB, FakeKeyRange } from './fake-idb.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(resolve(root, f), 'utf8');
const problems = [];
let section = '';
function eq(name, got, want) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) problems.push(`[${section}] ${name}: got ${g}, want ${w}`);
}
function ok(name, cond, extra) {
  if (!cond) problems.push(`[${section}] ${name}${extra ? ': ' + extra : ''}`);
}
function near(name, got, want, tol = 1e-6) {
  if (!(Math.abs(got - want) <= tol)) problems.push(`[${section}] ${name}: got ${got}, want ${want}`);
}
function done(label) {
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('ok  ' + label);
}

// ---- Load the pure modules ------------------------------------------------
const ctx = vm.createContext({ console, setTimeout, clearTimeout, Intl, structuredClone });
['agents.js', 'analytics-normalize.js', 'analytics-store.js', 'analytics-metrics.js'].forEach((f) => {
  vm.runInContext(read(f), ctx, { filename: f });
});
const g = (name) => vm.runInContext(name, ctx);
const CFG = g('ANALYTICS_CFG');
const AGENTS = g('AGENTS');
const analyticsObservations = g('analyticsObservations');
const analyticsParseReset = g('analyticsParseReset');
const analyticsCreateStore = g('analyticsCreateStore');
const analyticsAnalyze = g('analyticsAnalyze');
const analyticsSummarize = g('analyticsSummarize');
const analyticsRange = g('analyticsRange');
const analyticsHeatGrid = g('analyticsHeatGrid');
const analyticsBuildModel = g('analyticsBuildModel');
const analyticsWindowDef = g('analyticsWindowDef');
const analyticsLimitKey = g('analyticsLimitKey');
const analyticsValidPct = g('analyticsValidPct');
const analyticsExportCsv = g('analyticsExportCsv');
const analyticsExportJson = g('analyticsExportJson');
const analyticsCompare = g('analyticsCompare');
const analyticsGapLimit = g('analyticsGapLimit');
const analyticsClipData = g('analyticsClipData');
const analyticsDefinitions = g('analyticsDefinitions');
const ANALYTICS_AI_PROMPT = g('ANALYTICS_AI_PROMPT');
const analyticsExportParts = g('analyticsExportParts');
const analyticsAdvanceSeg = g('analyticsAdvanceSeg');
const analyticsCurrentSeg = g('analyticsCurrentSeg');
const analyticsWindowScope = g('analyticsWindowScope');
const analyticsIsDefaultScope = g('analyticsIsDefaultScope');
const analyticsPeriodStarts = g('analyticsPeriodStarts');
const analyticsScopeToCurrentPeriod = g('analyticsScopeToCurrentPeriod');

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// 'YYYY-MM-DD HH:MM' in the process time zone.
const T = (s) => {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
};

const LABELS = {
  'claude-code': { weekly: 'Weekly (All models)', session_5h: 'Session (5h)' },
  codex: { weekly: 'Weekly', five_hour: '5-hour limit' },
  'grok-build': { weekly: 'Weekly (SuperGrok)' },
  cursor: { cursor_models: 'Cursor Models', other_models: 'Other Models' },
  'grok-bot': { weekly: 'Weekly' },
  gemini: { weekly: 'Weekly', current: 'Current usage' },
};

function newStore() {
  const idb = createFakeIndexedDB();
  return { idb, store: analyticsCreateStore(idb, { IDBKeyRange: FakeKeyRange }) };
}

// rows: [time, percentLeft, resetsText?]. Each row is scraped and stored the
// way the extension does it.
// opts: { iv } the auto-check interval in force (minutes), { trig } how it was read.
async function feed(store, agentId, limitKey, rows, ctl, opts) {
  for (const [time, pct, reset, exact] of rows) {
    const t = typeof time === 'number' ? time : T(time);
    const agent = { id: agentId, scraped_at: t, capture_trigger: (opts && opts.trig) || 'automatic', limits: [{ label: LABELS[agentId][limitKey] || limitKey, percent_left: pct, resets_text: reset == null ? null : reset, resets_at: exact }] };
    const got = analyticsObservations(agent, { now: t, intervalMin: opts && opts.iv != null ? opts.iv : 60 });
    await store.write(got.obs, ctl);
  }
}
const heatOf = (a, hours) => analyticsHeatGrid([a.summary.heat], undefined, hours);

async function analyse(store, agentId, limitKey, nowStr, rangeDays = 7) {
  const now = typeof nowStr === 'number' ? nowStr : T(nowStr);
  const data = await store.query(0, now);
  const s = data.series[agentId + '|' + limitKey];
  const def = analyticsWindowDef(agentId, limitKey);
  const fails = ((data.events[agentId]) || []).map((e) => e.t);
  const analysis = analyticsAnalyze(s ? s.runs : [], { def, fails });
  const summary = analyticsSummarize(analysis, analyticsRange(rangeDays, now), now);
  return { data, runs: s ? s.runs : [], analysis, summary, now };
}
const dayOf = (summary, s) => summary.daily.find((d) => d.t === T(s + ' 00:00'));
const kinds = (analysis) => analysis.intervals.filter((iv) => !iv.flat).map((iv) => iv.kind);
const flats = (analysis) => analysis.intervals.filter((iv) => iv.flat).map((iv) => iv.kind);

// ===========================================================================
// 13.1 Accuracy
// ===========================================================================
section = '01';
{
  const { store } = newStore();
  const empty = await store.query(0, T('2026-12-10 12:00'));
  eq('empty database has no series', Object.keys(empty.series), []);
  const model0 = analyticsBuildModel(empty, { now: T('2026-12-10 12:00'), rangeDays: 7, agents: AGENTS });
  eq('empty model: no first observation', model0.overview.firstT, null);
  eq('empty model: no insights invented', model0.insights, []);
  await feed(store, 'claude-code', 'weekly', [['2026-12-10 09:00', 62]]);
  const a = await analyse(store, 'claude-code', 'weekly', '2026-12-10 12:00');
  eq('one observation: shows 62%', a.summary.latest.pct, 62);
  eq('one observation: no consumption claimed', a.summary.totals, { confirmedPp: 0, unconfirmedPp: 0 });
  eq('one observation: no comparable day yet', a.summary.coverage.coveredDays, 0);
  eq('one observation: quality is insufficient', a.summary.quality, 'insufficient');
}

section = '02';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'weekly', [['2026-12-10 09:00', 80], ['2026-12-10 09:15', 60], ['2026-12-10 09:30', 60]]);
  const a = await analyse(store, 'claude-code', 'weekly', '2026-12-10 12:00');
  eq('80 → 60 → 60 is a 20 pp decrease', dayOf(a.summary, '2026-12-10').confirmed, 20);
  eq('unchanged reading extends the run instead of adding a row', a.runs.map((r) => [r.pct, r.n]), [[80, 1], [60, 2]]);
  eq('the flat stretch still counts as coverage', dayOf(a.summary, '2026-12-10').coverMs, 30 * MIN);
}

section = '03';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'session_5h', [
    ['2026-12-10 13:00', 20, '6:00 PM'], ['2026-12-10 13:20', 0, '6:00 PM'],
    ['2026-12-10 13:40', 0, '6:00 PM'], ['2026-12-10 14:00', 0, '6:00 PM'],
  ]);
  const a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 15:00');
  eq('20 → 0 → 0 → 0 is a 20 pp decrease', dayOf(a.summary, '2026-12-10').confirmed, 20);
  eq('three zero readings are one zero cycle', [a.summary.zero.cycles, a.summary.zero.identified], [1, 1]);
}

section = '04';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'session_5h', [
    ['2026-12-10 09:55', 5, '10:00 AM'], ['2026-12-10 10:05', 95, '3:00 PM'], ['2026-12-10 10:20', 85, '3:00 PM'],
  ]);
  const a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 10:30');
  eq('interval across the reset is not compared', kinds(a.analysis), ['reset', 'ok']);
  eq('only the new cycle\'s 10 pp counts', dayOf(a.summary, '2026-12-10').confirmed, 10);
  const first = a.summary.cycles[0];
  eq('old cycle ended with about 95% used', [first.util.eligible, first.util.usedPct, first.util.tight], [true, 95, true]);
  eq('last sighting was 5 minutes before the reset', first.util.gapMs, 5 * MIN + MIN /* the "10:00 AM" text is minute-precise */);
}

section = '05';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'session_5h', [['2026-12-10 09:55', 80, '10:00 AM'], ['2026-12-10 10:05', 40, '3:00 PM']]);
  const a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 10:30');
  eq('80 → (reset) → 40 is not a 40 pp decrease', dayOf(a.summary, '2026-12-10').confirmed, 0);
  eq('and is not reported as unconfirmed either', dayOf(a.summary, '2026-12-10').unconfirmed, 0);
  eq('the break is attributed to the reset', kinds(a.analysis), ['reset']);
}

section = '06';
{
  const { store } = newStore();
  await feed(store, 'gemini', 'current', [['2026-12-10 14:00', 30], ['2026-12-10 14:30', 55]]);
  const a = await analyse(store, 'gemini', 'current', '2026-12-10 15:00');
  eq('a rise never becomes negative consumption', a.summary.totals.confirmedPp, 0);
  eq('the comparable chain is broken', kinds(a.analysis), ['rise']);
  eq('no cycle is invented from the rise', a.summary.zero.identified, 0);
  ok('no decrease is negative', a.analysis.intervals.every((iv) => iv.dec >= 0 && iv.unconfirmed >= 0));
}

section = '07';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 10:00', 80]]);
  await store.event('codex', T('2026-12-10 10:10'), 'fail', 'tab_timeout');
  await feed(store, 'codex', 'weekly', [['2026-12-10 10:25', 50]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 11:00');
  eq('a failed capture stores no reading at all', a.runs.map((r) => r.pct), [80, 50]);
  eq('the interval over the failure is not confirmed', kinds(a.analysis), ['failure']);
  eq('nothing enters the confirmed total', dayOf(a.summary, '2026-12-10').confirmed, 0);
  eq('the 30 pp is kept apart as unconfirmed', dayOf(a.summary, '2026-12-10').unconfirmed, 30);
  eq('no zero was recorded', a.summary.zero.lastAt, null);
}

section = '08';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80], ['2026-12-10 18:00', 20]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 19:00');
  eq('two valid observations', a.runs.length, 2);
  eq('a nine-hour hole is a gap, not a comparison', kinds(a.analysis), ['gap']);
  eq('no confirmed daily consumption', dayOf(a.summary, '2026-12-10').confirmed, 0);
  eq('no time of day is credited', [a.summary.heat.steps.length, a.summary.heat.cover.size], [0, 0]);
  eq('the net drop is only reported as unconfirmed', dayOf(a.summary, '2026-12-10').unconfirmed, 60);
}

section = '09';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:55', 80], ['2026-12-10 10:05', 60]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 11:00');
  eq('20 pp counted for the day', dayOf(a.summary, '2026-12-10').confirmed, 20);
  const row = heatOf(a, 1).grid[3]; // Thursday, hourly blocks
  eq('neither 09h nor 10h counts as active; both are only "possible"', [9, 10].map((h) => [h, row[h].activeDays, row[h].possibleDays, row[h].pp, row[h].ppPossible]), [[9, 0, 1, 0, 20], [10, 0, 1, 0, 20]]);
}

section = '10';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-09 23:55', 80], ['2026-12-10 00:05', 50]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('the 30 pp is assigned to neither day', [dayOf(a.summary, '2026-12-09').confirmed, dayOf(a.summary, '2026-12-10').confirmed], [0, 0]);
  eq('and is reported as crossing midnight', [a.summary.straddle.confirmed, a.summary.straddle.count], [30, 1]);
  eq('coverage is still split between the two days', [dayOf(a.summary, '2026-12-09').coverMs, dayOf(a.summary, '2026-12-10').coverMs], [5 * MIN, 5 * MIN]);
}
done('Accuracy cases 01–10: single reading, decreases, zero cycles, resets, rises, failures, gaps, hour and day boundaries');

// ===========================================================================
// Service worker harness (cases that are about background.js)
// ===========================================================================
function bootWorker(env) {
  const store = env.store;
  const listeners = [];
  let onMessage = null;
  const chrome = {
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
        get: (keys, cb) => setImmediate(() => cb({})),
        set: (obj, cb) => setImmediate(() => { if (cb) cb(); }),
        remove: (keys, cb) => setImmediate(() => { if (cb) cb(); }),
      },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
    runtime: { onMessage: { addListener: (fn) => { onMessage = fn; } }, getManifest: () => ({ version: '1.9.0' }), lastError: null },
    tabs: {
      create: (o, cb) => { if (cb) cb({ id: 1 }); }, remove: (id, cb) => { if (cb) cb(); },
      query: (q, cb) => setImmediate(() => cb([])), get: (id, cb) => cb(undefined), update: (id, p, cb) => { if (cb) cb({}); },
      reload: (id, cb) => { if (cb) cb(); }, sendMessage: () => {},
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, clear: (n, cb) => { if (cb) cb(true); }, get: (n, cb) => cb(undefined), onAlarm: { addListener: () => {} } },
    notifications: { create: (id, opts, cb) => { env.notifications.push({ id, ...opts }); if (cb) cb(); } },
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
  };
  class FixedDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(env.now); }
    static now() { return env.now; }
  }
  const sandbox = {
    console, URL, Intl, structuredClone, Date: FixedDate,
    // Deadlines run 50× faster so the hung-database case does not take 4 s.
    setTimeout: (fn, ms) => setTimeout(fn, (ms || 0) / 50), clearTimeout,
    fetch: () => Promise.reject(new Error('offline')),
    chrome,
  };
  if (env.idb) { sandbox.indexedDB = env.idb; sandbox.IDBKeyRange = FakeKeyRange; }
  const context = vm.createContext(sandbox);
  sandbox.importScripts = (...files) => files.forEach((f) => vm.runInContext(read(f), context, { filename: f }));
  vm.runInContext(read('background.js'), context, { filename: 'background.js' });
  const SITE = { 'claude-code': 'https://claude.ai/', codex: 'https://chatgpt.com/', 'grok-build': 'https://grok.com/', cursor: 'https://cursor.com/', 'grok-bot': 'https://cursor.com/', gemini: 'https://gemini.google.com/' };
  const send = (msg) => new Promise((res) => {
    const aid = (msg && msg.agent && msg.agent.id) || (msg && msg.agent_id);
    const kept = onMessage(msg, { tab: { id: 7, url: (aid && SITE[aid]) || 'https://example.invalid/' }, frameId: 0 }, res);
    if (!kept) res(undefined);
  });
  return { send, context };
}
function newEnv(extra) {
  return Object.assign({ store: {}, idb: createFakeIndexedDB(), notifications: [], now: T('2026-12-10 09:00') }, extra);
}
const reader = (env) => analyticsCreateStore(env.idb, { IDBKeyRange: FakeKeyRange });
async function scrape(w, env, timeStr, agent) {
  env.now = T(timeStr);
  return w.send({ type: 'agentData', agent: Object.assign({ scraped_at: env.now, status: 'ok' }, agent) });
}

// ===========================================================================
// 13.2 Platforms and data structure
// ===========================================================================
section = '11';
{
  const env = newEnv();
  const w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', { id: 'claude-code', limits: [
    { label: 'Weekly (All models)', percent_left: 70, resets_text: 'Saturday 5:00 PM' },
    { label: 'Session (5h)', percent_left: 0, resets_text: 'in 1 hr 58 min' },
  ] });
  await scrape(w, env, '2026-12-10 09:20', { id: 'claude-code', limits: [{ label: 'Weekly (All models)', percent_left: 68, resets_text: 'Saturday 5:00 PM' }] });
  const weekly = await analyse(reader(env), 'claude-code', 'weekly', '2026-12-10 10:00');
  const session = await analyse(reader(env), 'claude-code', 'session_5h', '2026-12-10 10:00');
  eq('weekly dropped 2 pp', dayOf(weekly.summary, '2026-12-10').confirmed, 2);
  eq('the session window is not back-filled', session.runs.map((r) => [r.pct, r.n, r.t1]), [[0, 1, T('2026-12-10 09:00')]]);
  eq('windows are keyed by name, not by position', [analyticsLimitKey('claude-code', 'Session (5h)'), analyticsLimitKey('claude-code', '当前会话 (5h)')], ['session_5h', 'session_5h']);
}

section = '12';
{
  const env = newEnv();
  const w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', { id: 'cursor', limits: [{ label: 'Cursor Models', percent_left: 45, resets_text: '(12 days)' }] });
  await scrape(w, env, '2026-12-10 09:20', { id: 'cursor', tokens: { total: 1200000 } });
  eq('the card keeps the cached 45% (unchanged behaviour)', env.store.agents.cursor.limits[0].percent_left, 45);
  eq('…together with the fresh token count', env.store.agents.cursor.tokens.total, 1200000);
  const a = await analyse(reader(env), 'cursor', 'cursor_models', '2026-12-10 10:00');
  eq('analytics did not record a second 45%', a.runs.map((r) => [r.pct, r.n, r.t1]), [[45, 1, T('2026-12-10 09:00')]]);
}

section = '13';
{
  const env = newEnv();
  const w = bootWorker(env);
  const grok = (pct) => ({ id: 'grok-build', source: 'api', limits: [{ label: 'Weekly (SuperGrok)', percent_left: pct, resets_text: 'December 14, 2026 at 3:00 PM' }] });
  await scrape(w, env, '2026-12-10 10:00', grok(70));
  await scrape(w, env, '2026-12-10 10:10', grok(65));
  await scrape(w, env, '2026-12-10 10:10', grok(65)); // replayed
  env.now = T('2026-12-10 10:12');
  await w.send({ type: 'agentData', agent: Object.assign(grok(90), { scraped_at: T('2026-12-10 10:05'), status: 'ok' }) }); // straggler
  const a = await analyse(reader(env), 'grok-build', 'weekly', '2026-12-10 11:00');
  eq('a replay is not counted twice', a.runs.map((r) => [r.pct, r.n]), [[70, 1], [65, 1]]);
  eq('consumption stays 5 pp', dayOf(a.summary, '2026-12-10').confirmed, 5);
  eq('a late older reading does not become the latest', a.summary.latest.pct, 65);
  eq('API readings are tagged as such', a.runs[0].src, 'api');
}

section = '14';
{
  const { store } = newStore();
  // Monday 7 Dec, 14:00–14:57: twenty refreshes, quota falling. Monday 14 Dec:
  // two refreshes in the same hour, nothing changed.
  const busy = [];
  for (let i = 0; i < 20; i++) busy.push([T('2026-12-07 14:00') + i * 3 * MIN, 90 - i]);
  await feed(store, 'codex', 'weekly', busy);
  await feed(store, 'codex', 'weekly', [['2026-12-14 14:10', 40], ['2026-12-14 14:40', 40]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-14 18:00', 30);
  const heat = heatOf(a);
  eq('readings 3 minutes apart support hourly blocks', heat.hours, 1);
  const cell = heat.grid[0][14];
  eq('Monday 14h: active on 1 of 2 observed days', [cell.activeDays, cell.coveredDays, cell.ratio], [1, 2, 0.5]);
  ok('the busy day is not weighted by its 20 refreshes', cell.activeDays === 1);
  eq('two observed days is flagged as a low sample', cell.lowSample, true);
}

section = '15';
{
  const base = { id: 'codex', scraped_at: T('2026-12-10 09:00') };
  const tryPct = (v) => analyticsObservations(Object.assign({}, base, { limits: [{ label: 'Weekly', percent_left: v }] }), { now: base.scraped_at });
  [null, '', NaN, -1, 101].forEach((v) => {
    const got = tryPct(v);
    eq(`percent ${String(v)} is refused`, [got.obs.length, got.rejected.map((r) => r.why)], [0, ['bad_percent']]);
  });
  eq('a legitimate 0 is kept', tryPct(0).obs.map((o) => o.pct), [0]);
  eq('validator agrees', [null, '', NaN, -1, 101, 0, 100].map(analyticsValidPct), [false, false, false, false, false, true, true]);
  eq('a timestamp from the future is refused', analyticsObservations({ id: 'codex', scraped_at: base.scraped_at + HOUR, limits: [{ label: 'Weekly', percent_left: 5 }] }, { now: base.scraped_at }).rejected, [{ why: 'bad_time' }]);
  eq('an unknown agent is refused', analyticsObservations({ id: 'evil', scraped_at: base.scraped_at, limits: [{ label: 'Weekly', percent_left: 5 }] }, { now: base.scraped_at }).obs, []);
  const stored = analyticsObservations({ id: 'codex', scraped_at: base.scraped_at, name: 'Codex', plan: 'Pro', credits: '12', capture_source_url: 'https://chatgpt.com/private', limits: [{ label: 'Weekly', percent_left: 5, resets_text: 'in 2 days' }] }, { now: base.scraped_at }).obs[0];
  eq('only whitelisted fields are kept', Object.keys(stored).sort(), ['agentId', 'iv', 'limitKey', 'pct', 'resetAt', 'resetPrec', 'resetQuality', 'rev', 'src', 't', 'trig', 'tz', 'v']);
}

section = '16';
{
  const { store } = newStore();
  await feed(store, 'gemini', 'current', [['2026-12-10 09:00', 0]]);
  const a = await analyse(store, 'gemini', 'current', '2026-12-10 10:00');
  eq('0% was seen', [a.summary.zero.unidentifiedSeen, a.summary.zero.lastAt], [true, T('2026-12-10 09:00')]);
  eq('but no number of exhausted cycles is claimed', [a.summary.zero.cycles, a.summary.zero.identified], [0, 0]);
  const unknown = analyticsObservations({ id: 'gemini', scraped_at: T('2026-12-10 09:00'), limits: [{ label: 'Brand new bar', percent_left: 0 }] }, { now: T('2026-12-10 09:00') }).obs[0];
  eq('a window we have never seen gets its own snapshot key', unknown.limitKey, 'x_brand_new_bar');
  eq('…with no definition, so it never enters cycle maths', analyticsWindowDef('gemini', unknown.limitKey), null);
}

section = '17';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'session_5h', [
    ['2026-12-10 08:00', 100, '12:00 PM'], ['2026-12-10 08:40', 65, '12:00 PM'], ['2026-12-10 09:20', 30, '12:00 PM'],
    ['2026-12-10 10:10', 30, '12:00 PM'], ['2026-12-10 11:00', 30, '12:00 PM'], ['2026-12-10 11:50', 30, '12:00 PM'],
    ['2026-12-10 12:30', 100, '5:30 PM'], ['2026-12-10 13:10', 70, '5:30 PM'], ['2026-12-10 13:50', 40, '5:30 PM'],
  ]);
  const a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 14:00');
  eq('70 + 60 = 130 pp observed that day', dayOf(a.summary, '2026-12-10').confirmed, 130);
  eq('but the finished cycle used 70%, not 130%', a.summary.cycles.map((c) => c.util.eligible ? c.util.usedPct : c.util.why), [70, 'in_progress']);
  ok('no cycle exceeds 100%', a.summary.cycles.every((c) => !c.util.eligible || c.util.usedPct <= 100));
}
done('Structure cases 11–17: per-window writes, no stale re-recording, replays, heat-map weighting, validation, unknown windows, multi-cycle days');

// ===========================================================================
// 13.3 Compatibility and edges
// ===========================================================================
section = '18';
{
  const legacy = [];
  for (let i = 0; i < 6; i++) legacy.push({ id: 'codex', t: T('2026-12-09 09:00') + i * HOUR, pct: 60 - i * 4 });
  const env = newEnv({ store: { history: structuredClone(legacy), agents: { codex: { id: 'codex', limits: [{ label: 'Weekly', percent_left: 40 }], scraped_at: legacy[5].t } } } });
  let w = bootWorker(env);
  eq('upgrade does not back-fill analytics from old history', Object.keys((await reader(env).query(0, env.now)).series), []);
  await scrape(w, env, '2026-12-10 09:00', { id: 'codex', limits: [{ label: 'Weekly', percent_left: 14, resets_text: 'in 2 days' }] });
  eq('legacy history keeps growing for burn rate', env.store.history.length, 7);
  ok('legacy entries are untouched', JSON.stringify(env.store.history.slice(0, 6)) === JSON.stringify(legacy));
  eq('the low-quota alert still fires (40% → 14%)', env.notifications.map((n) => n.id), ['low-codex-15']);
  w = bootWorker(env); // extension restart
  await scrape(w, env, '2026-12-10 09:30', { id: 'codex', limits: [{ label: 'Weekly', percent_left: 13, resets_text: 'in 2 days' }] });
  const a = await analyse(reader(env), 'codex', 'weekly', '2026-12-10 10:00');
  eq('analytics starts at the first capture after the update', a.runs.map((r) => r.pct), [14, 13]);
  eq('and survives a restart', a.summary.firstT, T('2026-12-10 09:00'));
}

section = '19';
{
  const env = newEnv();
  let w = bootWorker(env);
  const codex = (pct) => ({ id: 'codex', limits: [{ label: 'Weekly', percent_left: pct, resets_text: 'December 14, 2026 at 3:00 PM' }] });
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  env.store.analyticsCtl = { paused: true, pausedAt: T('2026-12-10 09:05') };
  await scrape(w, env, '2026-12-10 09:10', codex(70));
  eq('live monitoring continues while paused', env.store.agents.codex.limits[0].percent_left, 70);
  eq('nothing is recorded while paused', (await analyse(reader(env), 'codex', 'weekly', '2026-12-10 09:15')).runs.map((r) => r.pct), [80]);
  env.store.analyticsCtl = { paused: false, resumedAt: T('2026-12-10 09:15') };
  await scrape(w, env, '2026-12-10 09:20', codex(60));
  await scrape(w, env, '2026-12-10 09:40', codex(55));
  let a = await analyse(reader(env), 'codex', 'weekly', '2026-12-10 10:00');
  eq('paused readings are not back-filled after resuming', a.runs.map((r) => r.pct), [80, 60, 55]);
  eq('the pause is never bridged', kinds(a.analysis), ['pause', 'ok']);
  eq('only what was seen after resuming counts', [dayOf(a.summary, '2026-12-10').confirmed, dayOf(a.summary, '2026-12-10').unconfirmed], [5, 0]);
  await reader(env).clear();
  eq('clear removes everything', Object.keys((await reader(env).query(0, env.now)).series), []);
  eq('clear leaves the live card and legacy history alone', [env.store.agents.codex.limits[0].percent_left, env.store.history.length > 0], [55, true]);
  w = bootWorker(env);
  eq('nothing comes back after a restart', Object.keys((await reader(env).query(0, env.now)).series), []);
  await scrape(w, env, '2026-12-10 10:10', codex(50));
  a = await analyse(reader(env), 'codex', 'weekly', '2026-12-10 10:30');
  eq('history restarts from the next capture only', a.runs.map((r) => [r.pct, r.n]), [[50, 1]]);
}

section = '20';
{
  const codex = (pct) => ({ id: 'codex', limits: [{ label: 'Weekly', percent_left: pct, resets_text: 'in 2 days' }] });
  // Out of space.
  let env = newEnv();
  let w = bootWorker(env);
  env.idb.failNext = { op: 'put', name: 'QuotaExceededError' };
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  eq('quota error: the card is still saved', env.store.agents.codex.limits[0].percent_left, 80);
  eq('quota error: reported, with a reason', [env.store.analyticsHealth.status, env.store.analyticsHealth.code], ['error', 'quota']);
  eq('quota error: the failed write left nothing half-written', Object.keys((await reader(env).query(0, env.now)).series), []);
  await scrape(w, env, '2026-12-10 09:10', codex(79));
  eq('recovers on the next write', env.store.analyticsHealth.status, 'ok');
  // Database cannot be opened.
  env = newEnv();
  env.idb.openError = 'UnknownError';
  w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  eq('open failure: the card is still saved', env.store.agents.codex.limits[0].percent_left, 80);
  eq('open failure: reported', [env.store.analyticsHealth.status, env.store.analyticsHealth.code], ['error', 'error']);
  // Database hangs: the write queue must not stall behind it.
  env = newEnv();
  w = bootWorker(env);
  env.idb.hang = true;
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  await scrape(w, env, '2026-12-10 09:05', codex(78));
  eq('hung database: later scrapes still land on the card', env.store.agents.codex.limits[0].percent_left, 78);
  eq('hung database: reported as a timeout', env.store.analyticsHealth.code, 'timeout');
  // A newer build's database (after a rollback).
  env = newEnv();
  w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  env.idb.setVersion('token-police-analytics', 99);
  w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:10', codex(79));
  eq('newer schema: not touched, reported', [env.store.agents.codex.limits[0].percent_left, env.store.analyticsHealth.code], [79, 'newer_schema']);
  // No IndexedDB at all.
  env = newEnv({ idb: null });
  w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  eq('no IndexedDB: the extension behaves as before', [env.store.agents.codex.limits[0].percent_left, env.store.analyticsHealth], [80, undefined]);
  // A damaged record is skipped on read and replaced on the next write.
  env = newEnv();
  w = bootWorker(env);
  await scrape(w, env, '2026-12-10 09:00', codex(80));
  env.idb.rawStore('token-police-analytics', 'chunks').forEach((row) => { row.value.runs = 'garbage'; });
  const damaged = await reader(env).query(0, env.now);
  eq('damaged record: skipped, not fatal', [Object.keys(damaged.series), damaged.skipped], [[], 1]);
  await scrape(w, env, '2026-12-10 09:30', codex(77));
  eq('damaged record: replaced by the next write', (await analyse(reader(env), 'codex', 'weekly', '2026-12-10 10:00')).runs.map((r) => r.pct), [77]);
  // A failed capture is logged for the dashboard and never as a reading.
  env.now = T('2026-12-10 09:40');
  await w.send({ type: 'pageCaptureFailed', agent_id: 'codex', reason: 'login_required', trigger: 'automatic', started: env.now - 5000 });
  const withFail = await reader(env).query(0, env.now);
  eq('capture failure is stored as an event with its reason', withFail.events.codex.map((e) => [e.type, e.code]), [['fail', 'login_required']]);
  eq('capture failure adds no reading', withFail.series['codex|weekly'].runs.length, 1);
}

section = '21';
{
  // Countdown text drifts as it is re-read; it is still one cycle.
  let { store } = newStore();
  await feed(store, 'claude-code', 'session_5h', [
    ['2026-12-10 09:00', 90, 'in 4 hr 59 min'], ['2026-12-10 09:15', 80, 'in 4 hr 43 min'],
    ['2026-12-10 09:31', 70, 'in 4 hr 28 min'], ['2026-12-10 10:01', 60, 'in 3 hr 57 min'],
  ]);
  let a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 10:30');
  eq('minute-level drift: one cycle', a.analysis.cycles.length, 1);
  eq('minute-level drift: all steps comparable', kinds(a.analysis), ['ok', 'ok', 'ok']);
  ({ store } = newStore());
  await feed(store, 'codex', 'weekly', [
    ['2026-12-10 09:00', 90, 'in 6d 4h'], ['2026-12-10 09:50', 88, 'in 6d 3h'], ['2026-12-10 10:40', 85, 'in 6d 2h'], ['2026-12-10 11:30', 85, 'in 6d 1h'],
  ]);
  a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('hour-level drift: one cycle', [a.analysis.cycles.length, a.analysis.cycles[0].quality], [1, 'estimated']);
  ({ store } = newStore());
  await feed(store, 'cursor', 'cursor_models', [['2026-12-10 09:00', 60, '(12 days)'], ['2026-12-10 23:30', 58, '(11 days)'], ['2026-12-11 09:00', 55, '(11 days)']]);
  a = await analyse(store, 'cursor', 'cursor_models', '2026-12-11 12:00');
  eq('day-level drift: one cycle', a.analysis.cycles.length, 1);

  // Reset wording the pages really use.
  const at = T('2026-12-10 09:00');
  const p = (s) => { const r = analyticsParseReset(s, at); return r ? [r.at, r.prec, r.quality] : null; };
  eq('"in 6d 4h"', p('in 6d 4h'), [at + 6 * DAY + 4 * HOUR, HOUR, 'estimated']);
  eq('"in 5h 0m"', p('in 5h 0m'), [at + 5 * HOUR, MIN, 'estimated']);
  eq('"in 1 hr 58 min"', p('in 1 hr 58 min'), [at + 118 * MIN, MIN, 'estimated']);
  eq('"in 2 days"', p('in 2 days'), [at + 2 * DAY, DAY, 'estimated']);
  eq('"(16 days)"', p('(16 days)'), [at + 16 * DAY, DAY, 'estimated']);
  eq('"9月12日 (23 hours and 4 minutes left)"', p('9月12日 (23 hours and 4 minutes left)'), [at + 23 * HOUR + 4 * MIN, MIN, 'estimated']);
  eq('"Saturday 5:00 PM"', p('Saturday 5:00 PM'), [T('2026-12-12 17:00'), MIN, 'confirmed']);
  eq('"8:12 PM" later today', p('8:12 PM'), [T('2026-12-10 20:12'), MIN, 'confirmed']);
  eq('"at 6:30 AM" has passed → tomorrow', p('at 6:30 AM'), [T('2026-12-11 06:30'), MIN, 'confirmed']);
  eq('"Dec 19, 5:00 PM"', p('Dec 19, 5:00 PM'), [T('2026-12-19 17:00'), MIN, 'confirmed']);
  eq('"Jan 3 at 8:29 AM" seen in December is next year', p('Jan 3 at 8:29 AM'), [T('2027-01-03 08:29'), MIN, 'confirmed']);
  eq('"August 28, 2026 at 2:20 AM" is long past → unusable', p('August 28, 2026 at 2:20 AM'), null);
  eq('"December 14, 2026 at 3:00 PM"', p('December 14, 2026 at 3:00 PM'), [T('2026-12-14 15:00'), MIN, 'confirmed']);
  // 3:00 AM Pacific on 26 Dec is 19:00 in Singapore the same day.
  eq('a named zone is honoured ("… 3:00 AM PT")', p('Dec 26, 2026 at 3:00 AM PT'), [T('2026-12-26 19:00'), MIN, 'confirmed']);
  eq('"tomorrow" / empty / null say nothing', [p('tomorrow'), p(''), p(null)], [null, null, null]);
  const exact = analyticsObservations({ id: 'grok-bot', scraped_at: at, limits: [{ label: 'Weekly', percent_left: 40, resets_text: '5 hours left', resets_at: at + 5 * HOUR + 17 * MIN }] }, { now: at }).obs[0];
  eq('an exact API timestamp beats the rounded text', [exact.resetAt, exact.resetQuality], [at + 5 * HOUR + 17 * MIN, 'confirmed']);

  // Daylight saving and zone changes. Stored data is UTC; only bucketing moves.
  ({ store } = newStore());
  const utc = (s) => Date.parse(s);
  const rows = [];
  // 31 Oct – 2 Nov 2026 (US clocks go back on 1 Nov), one reading every 30 min.
  for (let t = utc('2026-10-31T12:00:00Z'), pct = 100; t <= utc('2026-11-02T12:00:00Z'); t += 30 * MIN) {
    rows.push([t, Math.max(0, Math.round(pct))]);
    pct -= 0.5;
  }
  await feed(store, 'gemini', 'weekly', rows);
  const now = utc('2026-11-02T13:00:00Z');
  const totals = {};
  for (const zone of ['America/New_York', 'Asia/Singapore', 'Europe/Paris']) {
    process.env.TZ = zone;
    const z = await analyse(store, 'gemini', 'weekly', now, 7);
    const days = z.summary.daily;
    const stepDec = z.analysis.intervals.filter((iv) => iv.kind === 'ok').reduce((s, iv) => s + iv.dec, 0);
    const stepTotal = z.summary.heat.steps.reduce((s, st) => s + st.dec, 0);
    const grid = analyticsHeatGrid([z.summary.heat], undefined, 1).grid;
    const pinned = grid.reduce((s, row) => s + row.reduce((k, c) => k + c.pp, 0), 0);
    const crossing = z.summary.heat.steps.filter((st) => new Date(st.a).getHours() !== new Date(st.b - 1).getHours()).reduce((s, st) => s + st.dec, 0);
    totals[zone] = z.summary.totals.confirmedPp + z.summary.straddle.confirmed;
    eq(`${zone}: seven distinct local days`, new Set(days.map((d) => d.t)).size, 7);
    near(`${zone}: days + midnight-crossing = every step`, totals[zone], stepDec);
    near(`${zone}: heat-map steps = every step`, stepTotal, stepDec);
    near(`${zone}: pinned to an hour + crossing an hour = every step`, pinned + crossing, stepDec);
    if (zone === 'America/New_York') {
      const nov1 = days.find((d) => new Date(d.t).getDate() === 1);
      eq('New York: the 25-hour day is fully covered', nov1.coverMs, 25 * HOUR);
    }
  }
  near('same data, same total in every zone', totals['America/New_York'], totals['Asia/Singapore']);
  near('same data, same total in every zone (2)', totals['Europe/Paris'], totals['Asia/Singapore']);
  process.env.TZ = 'Asia/Singapore';
}

section = '22';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'weekly', [['2026-12-10 09:00', 90], ['2026-12-10 09:30', 40]]);
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 70], ['2026-12-10 09:30', 20]]);
  const now = T('2026-12-10 12:00');
  const model = analyticsBuildModel(await store.query(0, now), { now, rangeDays: 7, agents: AGENTS });
  eq('each product keeps its own 50 pp', model.series.map((s) => [s.id, s.summary.totals.confirmedPp]), [['claude-code|weekly', 50], ['codex|weekly', 50]]);
  const flat = JSON.stringify(model.overview);
  ok('the overview holds no cross-product sum', !/Pp|total/i.test(flat) && !flat.includes('100'), flat);
  eq('series follow the side-panel order', model.series.map((s) => s.agentId), ['claude-code', 'codex']);
}

section = '23';
{
  const { idb, store } = newStore();
  const day0 = T('2026-09-01 10:00');
  // Day 1 … day 100 for two products, then a burst from all six at once.
  for (let d = 0; d < 100; d++) {
    await feed(store, 'claude-code', 'weekly', [[day0 + d * DAY, 80 - (d % 7) * 10]]);
    await feed(store, 'codex', 'weekly', [[day0 + d * DAY, 90 - (d % 7) * 5]]);
  }
  const burstAt = day0 + 100 * DAY;
  const burst = [
    ['claude-code', 'weekly', 11], ['claude-code', 'session_5h', 12], ['codex', 'weekly', 21], ['codex', 'five_hour', 22],
    ['grok-build', 'weekly', 31], ['cursor', 'cursor_models', 41], ['cursor', 'other_models', 42], ['grok-bot', 'weekly', 51],
    ['gemini', 'weekly', 61], ['gemini', 'current', 62],
  ];
  await Promise.all(burst.map(([agentId, limitKey, pct]) => feed(store, agentId, limitKey, [[burstAt, pct]])));
  const all = await store.query(0, burstAt);
  const latest = {};
  Object.keys(all.series).forEach((id) => { const runs = all.series[id].runs; latest[id] = runs[runs.length - 1].pct; });
  eq('ten concurrent writes: none lost, none crossed', Object.keys(latest).sort().map((id) => [id, latest[id]]),
    burst.map(([agentId, limitKey, pct]) => [agentId + '|' + limitKey, pct]).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  const oldest = Math.min(...Object.values(all.series).map((s) => s.runs[0].t0));
  const keepDays = CFG.retentionDays + CFG.retentionSlackDays;
  const todayUtc = Math.floor(burstAt / DAY);
  eq('history older than the retention window is gone', Math.floor(oldest / DAY), todayUtc - keepDays);
  eq('everything inside the window is kept', all.series['claude-code|weekly'].runs.length, keepDays + 1);
  ok('a 90-day range is fully available', oldest <= analyticsRange(90, burstAt).from);
  // Appending to a long history touches one small record, not the history.
  const before = { ...idb.stats };
  await feed(store, 'codex', 'weekly', [[burstAt + 10 * MIN, 20]]);
  eq('one write reads/writes a handful of records, not 90 days', [idb.stats.getAlls - before.getAlls, idb.stats.gets - before.gets <= 3, idb.stats.puts - before.puts <= 3], [0, true, true]);
}
done('Compatibility cases 18–23: legacy history, pause/resume/clear, storage failures, reset drift, DST and zones, per-product totals, retention under concurrency');

// ===========================================================================
// Beyond the numbered cases
// ===========================================================================
section = 'cycles';
{
  const { store } = newStore();
  // Three weekly cycles, hourly samples for the last day of each.
  const rows = [];
  const resets = [T('2026-11-23 15:00'), T('2026-11-30 15:00'), T('2026-12-07 15:00')];
  const ends = [88, 80, 0];
  resets.forEach((reset, i) => {
    const label = new Date(reset).toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) + ' at 3:00 PM';
    for (let h = 10; h >= 0; h--) rows.push([reset - h * HOUR - 20 * MIN, Math.min(100, ends[i] + h * 2), label]);
  });
  await feed(store, 'gemini', 'weekly', rows);
  const a = await analyse(store, 'gemini', 'weekly', '2026-12-08 12:00', 30);
  eq('three finished cycles are recognised', a.summary.cycles.map((c) => [c.cycle.identified, c.util.eligible, c.util.usedPct]), [[true, true, 12], [true, true, 20], [true, true, 100]]);
  near('average use at reset', a.summary.util.avgUsed, 44);
  eq('seen 20–21 min before reset: a lower bound, not "about"', a.summary.util.list.map((u) => [u.tight, u.exact]), [[false, false], [false, false], [true, true]]);
  eq('one of three cycles hit zero', [a.summary.zero.cycles, a.summary.zero.identified], [1, 3]);
  // A cycle last seen long before its reset says nothing about its end.
  const { store: s2 } = newStore();
  await feed(s2, 'gemini', 'weekly', [['2026-12-01 09:00', 90, 'December 7, 2026 at 3:00 PM'], ['2026-12-01 09:30', 85, 'December 7, 2026 at 3:00 PM']]);
  const b = await analyse(s2, 'gemini', 'weekly', '2026-12-08 12:00', 30);
  eq('not seen near reset → no utilisation figure', [b.summary.cycles[0].util.eligible, b.summary.cycles[0].util.why, b.summary.util.avgUsed], [false, 'not_seen_near_reset', null]);
  // Gemini "Current usage" has no known length: never a utilisation figure.
  const { store: s3 } = newStore();
  await feed(s3, 'gemini', 'current', [['2026-12-08 09:00', 60, '9:30 AM'], ['2026-12-08 09:25', 50, '9:30 AM']]);
  const c = await analyse(s3, 'gemini', 'current', '2026-12-08 12:00');
  eq('unknown window semantics → excluded', c.summary.cycles[0].util.why, 'window_unknown');
  // A 5-hour window that sat idle at 100% (no reset shown) and then starts:
  // the first drop is real use, and the cycle is counted from where it began.
  const { store: s5 } = newStore();
  await feed(s5, 'claude-code', 'session_5h', [
    ['2026-12-08 06:00', 100], ['2026-12-08 07:00', 100], ['2026-12-08 08:00', 100], ['2026-12-08 09:00', 100],
    ['2026-12-08 09:30', 94, 'in 4 hr 40 min'], ['2026-12-08 10:00', 80, 'in 4 hr 10 min'],
    ['2026-12-08 14:30', 100], ['2026-12-08 15:00', 97, 'in 4 hr 45 min'],
  ]);
  const e = await analyse(s5, 'claude-code', 'session_5h', '2026-12-08 16:00');
  // (the idle run is stored as two runs because it crosses midnight UTC, hence the extra 'ok')
  eq('idle → active is comparable; the next window is a reset', kinds(e.analysis), ['ok', 'ok', 'ok', 'reset', 'ok']);
  eq('6 + 14 + 3 pp', e.summary.totals.confirmedPp, 23);
  eq('idle stretches are not cycles; the two windows are', e.analysis.cycles.map((c) => c.identified), [false, true, false, true]);
  eq('each window is counted from its own first reading', e.analysis.cycles.filter((c) => c.identified).map((c) => c.firstT), [T('2026-12-08 09:30'), T('2026-12-08 15:00')]);
  // Rounding wobble is not usage.
  const { store: s4 } = newStore();
  await feed(s4, 'codex', 'weekly', [['2026-12-08 09:00', 80], ['2026-12-08 09:10', 81], ['2026-12-08 09:20', 80], ['2026-12-08 09:30', 79]]);
  const d = await analyse(s4, 'codex', 'weekly', '2026-12-08 12:00');
  eq('80 → 81 → 80 → 79 is 1 pp', d.summary.totals.confirmedPp, 1);
}

section = 'compare+insights';
{
  const { store } = newStore();
  const now = T('2026-12-15 12:00');
  // Claude weekly: 6 pp/day for a week, then 12 pp/day; resets every 7 days at 08:00.
  const rows = [];
  for (let d = 14; d >= 0; d--) {
    const dayStart = T('2026-12-15 00:00') - d * DAY;
    const perHour = d > 7 ? 1 : 2;
    const daysIntoCycle = (14 - d) % 7;
    const reset = new Date(dayStart + (7 - daysIntoCycle) * DAY + 8 * HOUR);
    const label = reset.toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) + ' at 8:00 AM';
    for (let h = 0; h <= 6; h++) rows.push([dayStart + (9 + h) * HOUR, 100 - daysIntoCycle * 6 * perHour - h * perHour, label]);
  }
  await feed(store, 'claude-code', 'weekly', rows);
  // Cursor idles at 90% the whole time.
  const idle = [];
  for (let t = T('2026-12-01 09:00'); t <= now; t += HOUR) idle.push([t, 90, '(20 days)']);
  await feed(store, 'cursor', 'cursor_models', idle);
  // Codex's 5-hour window runs dry on two afternoons.
  for (const day of ['2026-12-11', '2026-12-13']) {
    await feed(store, 'codex', 'five_hour', [[day + ' 13:00', 40, '4:30 PM'], [day + ' 13:40', 15, '4:30 PM'], [day + ' 14:20', 0, '4:30 PM'], [day + ' 15:00', 0, '4:30 PM']]);
  }
  const data = await store.query(0, now);
  const model = analyticsBuildModel(data, { now, rangeDays: 7, agents: AGENTS });
  const claude = model.series.find((s) => s.id === 'claude-code|weekly');
  eq('comparison uses complete days only', [claude.compare.ok, claude.compare.days, claude.compare.recentCovered, claude.compare.prevCovered], [true, 7, 7, 7]);
  eq('12 vs 6 pp/day is +100%', [claude.compare.recentPp, claude.compare.prevPp, Math.round(claude.compare.changePct)], [84, 42, 100]);
  const kindsSeen = model.insights.map((i) => i.kind);
  ok('trend insight is produced', kindsSeen.includes('trend_up'), kindsSeen.join(','));
  const dry = model.insights.find((i) => i.kind === 'exhausted');
  ok('zero-quota insight is produced with its counts', dry && dry.series === 'codex|five_hour' && dry.vars.hit === 2 && dry.vars.total === 2, JSON.stringify(dry));
  const spare = model.insights.find((i) => i.kind === 'spare');
  ok('"another quota had room" insight names the idle product', spare && spare.series === 'codex|five_hour' && spare.vars.times === 2 && [spare.other, spare.vars.minPct].join() === 'cursor|cursor_models,90', JSON.stringify(spare));
  ok('every insight points at evidence', model.insights.every((i) => i.vars && typeof i.weight === 'number'));
  // Too little data: no trend is claimed.
  const { store: s2 } = newStore();
  await feed(s2, 'codex', 'weekly', [['2026-12-14 09:00', 80], ['2026-12-14 09:30', 70], ['2026-12-15 09:00', 60]]);
  const m2 = analyticsBuildModel(await s2.query(0, now), { now, rangeDays: 7, agents: AGENTS });
  eq('two days of data: comparison withheld with a reason', [m2.series[0].compare.ok, m2.series[0].compare.why], [false, 'not_enough_days']);
  ok('two days of data: no trend / peak / under-use insight', !m2.insights.some((i) => ['trend_up', 'trend_down', 'peak', 'underused'].includes(i.kind)), m2.insights.map((i) => i.kind).join(','));
  // A manual "new tracking period" is never compared across.
  const { store: s3 } = newStore();
  await feed(s3, 'codex', 'weekly', [['2026-12-14 09:00', 80], ['2026-12-14 09:20', 70]], { seg: { codex: 0 } });
  await feed(s3, 'codex', 'weekly', [['2026-12-14 09:40', 30], ['2026-12-14 10:00', 25]], { seg: { codex: 1 } });
  const seg = await analyse(s3, 'codex', 'weekly', '2026-12-14 12:00');
  eq('tracking periods are separate chains', [kinds(seg.analysis), seg.summary.totals.confirmedPp], [['ok', 'segment', 'ok'], 15]);
}

section = 'export';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80, 'in 2 days'], ['2026-12-10 09:30', 70, 'in 2 days'], ['2026-12-10 10:00', 70, 'in 2 days']]);
  // A hostile page label must not become a spreadsheet formula.
  const t = T('2026-12-10 10:10');
  await store.write(analyticsObservations({ id: 'codex', scraped_at: t, limits: [{ label: '=HYPERLINK("http://evil","x")', percent_left: 5 }] }, { now: t }).obs);
  await store.event('codex', T('2026-12-10 10:15'), 'fail', '=cmd|calc');
  const data = await store.query(0, T('2026-12-10 12:00'));
  const lines = analyticsExportCsv(data).split('\r\n');
  eq('csv header', lines[0], '"observed_at","agent_id","limit_key","remaining_pct","reset_at","reset_quality","reset_precision_ms","source","trigger","expected_interval_min","utc_offset_min","tracking_period","definition_rev","resumed_here"');
  eq('csv has one row per reading', lines.length, 1 + 4);
  ok('no cell starts with a formula character', lines.slice(1).every((l) => l.split(',').every((c) => !/^"[=+\-@]/.test(c))), lines.join('|'));
  ok('the hostile label was reduced to a slug', lines.join('').includes('"x_hyperlink_http_evil_x"'));
}

section = 'scale';
{
  // The hand-off's stress shape: 6 products × 2 windows × 288 readings/day × 90
  // days, every reading different from the last (worst case: nothing compresses).
  const series = {};
  const now = T('2026-12-15 12:00');
  const start = now - 90 * DAY;
  let total = 0;
  const ids = ['claude-code|weekly', 'claude-code|session_5h', 'codex|weekly', 'codex|five_hour', 'grok-build|weekly', 'grok-build|x_two',
    'cursor|cursor_models', 'cursor|other_models', 'grok-bot|weekly', 'grok-bot|x_two', 'gemini|weekly', 'gemini|current'];
  ids.forEach((id, k) => {
    const [agentId, limitKey] = id.split('|');
    const runs = [];
    for (let i = 0; i < 288 * 90; i++) {
      const t = start + i * 5 * MIN;
      const cyc = Math.floor(i / 2016);
      runs.push({ t0: t, t1: t, n: 1, pct: (1000 - ((i * (k + 3)) % 1000)) / 10, resetAt: start + (cyc + 1) * 7 * DAY, prec: MIN, quality: 'confirmed', seg: 0, src: 'dom', brk: false });
    }
    total += runs.length;
    series[id] = { agentId, limitKey, runs };
  });
  eq('stress set is 311,040 observations', total, 311040);
  const t0 = performance.now();
  const model = analyticsBuildModel({ series, events: {}, sampleCount: total }, { now, rangeDays: 90, agents: AGENTS });
  const ms = performance.now() - t0;
  ok('all twelve windows analysed', model.series.length === 12);
  ok(`90-day model over 311k observations builds in well under a second (took ${ms.toFixed(0)} ms)`, ms < 3000);
  console.log(`    311,040 observations → full 90-day model in ${ms.toFixed(0)} ms (Node ${process.version})`);
  // Storage: unchanged readings compress to one run.
  const { idb, store } = newStore();
  const flat = [];
  for (let i = 0; i < 288; i++) flat.push([T('2026-12-10 00:00') + i * 5 * MIN, 73]);
  await feed(store, 'gemini', 'weekly', flat);
  const day = await store.query(0, T('2026-12-11 00:00'));
  const runs = day.series['gemini|weekly'].runs;
  eq('288 identical readings are stored as a couple of runs with full coverage', [runs.length <= 2, runs.reduce((s, r) => s + r.n, 0), runs[runs.length - 1].t1 - runs[0].t0], [true, 288, 287 * 5 * MIN]);
  ok('…in one or two records', idb.rawStore('token-police-analytics', 'chunks').size <= 2);
}
done('Cycles and utilisation, period comparison, insights, export safety, scale');

// ===========================================================================
// Second-round cases 24–43 (review of PR #89). 44–45 are UI cases: they run in
// the side-panel test and in the real-browser checks described in the PR.
// ===========================================================================
const taRunTimes = g('taRunTimes');
const sec = (s) => { const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/); return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); };

section = '24';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80], [sec('2026-12-10 10:00:06'), 60]], null, { iv: 60 });
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('hourly check that fires 6 s late is still compared', [kinds(a.analysis), a.summary.totals], [['ok'], { confirmedPp: 20, unconfirmedPp: 0 }]);
}

section = '25';
{
  eq('how far apart two readings may be, by auto-check interval (minutes)',
    [15, 30, 60, 120, 240, 0, null].map((iv) => analyticsGapLimit(iv) / MIN), [75, 75, 80, 155, 305, 75, 75]);
  for (const [late, kind, totals] of [[15, 'ok', { confirmedPp: 20, unconfirmedPp: 0 }], [25, 'gap', { confirmedPp: 0, unconfirmedPp: 20 }]]) {
    const { store } = newStore();
    await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80], [T('2026-12-10 10:00') + late * MIN, 60]], null, { iv: 60 });
    const a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
    eq(`hourly check ${late} min late → ${kind}`, [kinds(a.analysis), a.summary.totals], [[kind], totals]);
  }
  // Manual refreshes have no schedule: the base limit applies.
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80], ['2026-12-10 10:10', 70], ['2026-12-10 11:30', 60]], null, { iv: 0, trig: 'manual' });
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('manual refreshes 70 and 80 minutes apart', [kinds(a.analysis), a.runs.map((r) => r.trig)], [['ok', 'gap'], ['manual', 'manual', 'manual']]);
}

section = '26';
{
  const { store } = newStore();
  // Two-hour auto-check: 09:00 → 11:02 falls inside 06–12, 11:02 → 13:03 crosses noon.
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:00', 80], ['2026-12-10 11:02', 60], ['2026-12-10 13:03', 50]], null, { iv: 120 });
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 14:00');
  eq('day level: both steps are confirmed', [kinds(a.analysis), dayOf(a.summary, '2026-12-10').confirmed], [['ok', 'ok'], 30]);
  const heat = heatOf(a);
  eq('time-of-day level: two-hour steps only support 6-hour blocks', [heat.hours, heat.blocks], [6, 4]);
  eq('06–12 is confirmed (20 pp); 12–18 is only possible', heat.grid[3].map((c) => [c.hourFrom, c.activeDays, c.possibleDays, c.pp]), [[0, 0, 0, 0], [6, 1, 0, 20], [12, 0, 1, 0], [18, 0, 0, 0]]);
  const hourly = heatOf(a, 1).grid[3];
  eq('forced to single hours, nothing would be confirmed', hourly.reduce((n, c) => n + c.activeDays, 0), 0);
}

section = '27';
{
  const { store } = newStore();
  // The same ten-minute step across 10:00 on six days.
  for (let d = 4; d <= 9; d++) await feed(store, 'codex', 'weekly', [[`2026-12-0${d} 09:55`, 80 - d], [`2026-12-0${d} 10:05`, 60 - d]], null, { iv: 15 });
  const now = T('2026-12-10 12:00');
  const model = analyticsBuildModel(await store.query(0, now), { now, rangeDays: 7, agents: AGENTS });
  const heat = analyticsHeatGrid([model.series[0].summary.heat]);
  const cells = heat.grid.flat().filter((c) => c.coveredDays);
  eq('no hour is counted as active on the strength of a crossing step', [heat.hours, cells.reduce((n, c) => n + c.activeDays, 0), cells.reduce((n, c) => n + c.possibleDays, 0)], [1, 0, 12]);
  ok('and no "busiest time" finding is built on it', !model.insights.some((i) => i.kind === 'peak'), model.insights.map((i) => i.kind).join());
}

section = '28';
{
  let { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:55', 80, null, T('2026-12-10 10:00')], ['2026-12-10 10:01', 40]]);
  let a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('a reading after an exact reset is never compared with one before it', [kinds(a.analysis), a.summary.totals], [['reset'], { confirmedPp: 0, unconfirmedPp: 0 }]);
  eq('…and belongs to a new, unidentified cycle', a.analysis.cycles.map((c) => c.identified), [true, false]);
  // A countdown is only certain once its precision has passed.
  ({ store } = newStore());
  await feed(store, 'claude-code', 'session_5h', [['2026-12-10 09:55', 80, 'in 5 min'], [sec('2026-12-10 10:00:30'), 78], ['2026-12-10 10:02', 40]]);
  a = await analyse(store, 'claude-code', 'session_5h', '2026-12-10 12:00');
  eq('estimated reset: within its precision still the same cycle, after it a new one', [kinds(a.analysis), a.summary.totals.confirmedPp], [['ok', 'reset'], 2]);
}

section = '29';
{
  for (const [minsBefore, expectInsight] of [[55, false], [10, true]]) {
    const { store } = newStore();
    const rows = [];
    for (const d of ['2026-11-23', '2026-11-30', '2026-12-07']) {
      const reset = T(d + ' 15:00');
      for (let k = 2; k >= 0; k--) rows.push([reset - minsBefore * MIN - k * 50 * MIN, 90, null, reset]);
    }
    await feed(store, 'gemini', 'weekly', rows);
    const now = T('2026-12-08 12:00');
    const model = analyticsBuildModel(await store.query(0, now), { now, rangeDays: 30, agents: AGENTS });
    const u = model.series[0].summary.util;
    eq(`last seen ${minsBefore} min before reset: 10% is ${expectInsight ? 'about' : 'a lower bound'}`, [u.cycles, u.avgUsed, u.tight], [3, 10, expectInsight ? 3 : 0]);
    eq(`…so the "left unused" finding is ${expectInsight ? 'made' : 'withheld'}`, model.insights.some((i) => i.kind === 'underused'), expectInsight);
  }
}

section = '30';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-10 10:00', 80]]);
  await store.event('codex', T('2026-12-10 10:10'), 'fail', 'tab_timeout');
  await feed(store, 'codex', 'weekly', [['2026-12-10 10:20', 80], ['2026-12-10 10:40', 80]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-10 12:00');
  eq('three equal readings are one run', a.runs.map((r) => [r.pct, r.n]), [[80, 3]]);
  eq('the failed read inside it is still a gap', flats(a.analysis), ['failure', 'ok']);
  eq('coverage counts only the watched 20 minutes', dayOf(a.summary, '2026-12-10').coverMs, 20 * MIN);
}

section = '31';
{
  const { store } = newStore();
  const first = T('2026-09-20 10:00');
  for (let d = 0; d < 85; d++) await feed(store, 'codex', 'weekly', [[first + d * DAY, 90 - (d % 7) * 5], [first + d * DAY + 30 * MIN, 88 - (d % 7) * 5]]);
  const now = first + 84 * DAY + 2 * HOUR;
  const seen = [];
  for (const days of [7, 30, 90]) {
    const range = analyticsRange(days, now);
    const model = analyticsBuildModel(await store.query(range.from - 8 * DAY, now), { now, rangeDays: days, agents: AGENTS });
    seen.push(model.overview.firstT);
  }
  eq('"Recording since" is the first reading ever, whatever period is shown', seen, [first, first, first]);
  const o = await store.overview();
  eq('overview: first ever, oldest held, newest, count, days', [o.firstEverT, o.earliestT, o.latestT, o.readings, o.daysWithData], [first, first, first + 84 * DAY + 30 * MIN, 170, 85]);
}

section = '32';
{
  const { store } = newStore();
  const times = ['2026-12-10 09:00', '2026-12-10 09:07', '2026-12-10 09:31', '2026-12-10 10:44', '2026-12-10 13:02'].map(T);
  await feed(store, 'codex', 'weekly', times.map((t) => [t, 80, 'December 14, 2026 at 3:00 PM']).concat([[T('2026-12-10 13:30'), 65, 'December 14, 2026 at 3:00 PM']]));
  const data = await store.query(0, T('2026-12-10 14:00'));
  const runs = data.series['codex|weekly'].runs;
  eq('five equal readings: one run', runs.map((r) => [r.pct, r.n]), [[80, 5], [65, 1]]);
  eq('…from which every reading time is recovered exactly', taRunTimes(runs[0]), times);
  const json = JSON.parse(analyticsExportJson(data, { now: T('2026-12-10 14:00'), timeZone: 'Asia/Singapore' }));
  eq('…and exported, one timestamp per reading', json.observations[0].observed_at, times.map((t) => new Date(t).toISOString()));
  eq('CSV has one row per reading', analyticsExportCsv(data).split('\r\n').length - 1, 6);
  eq('how each reading was taken is kept with it', [runs[0].trig, runs[0].iv, runs[0].tz, runs[0].rev], ['automatic', 60, 480, 1]);
  // A change in how it was read is not hidden by an unchanged value.
  await feed(store, 'codex', 'weekly', [['2026-12-10 13:40', 65, 'December 14, 2026 at 3:00 PM']], null, { trig: 'manual', iv: 60 });
  await feed(store, 'codex', 'weekly', [['2026-12-10 13:50', 65, 'December 14, 2026 at 3:00 PM']], null, { trig: 'manual', iv: 15 });
  const after = (await store.query(0, T('2026-12-10 14:00'))).series['codex|weekly'].runs;
  eq('same value, different trigger / interval → separate runs', after.map((r) => [r.pct, r.n, r.trig, r.iv]), [[80, 5, 'automatic', 60], [65, 1, 'automatic', 60], [65, 1, 'manual', 60], [65, 1, 'manual', 15]]);
}

section = '33–35';
{
  const { store } = newStore();
  const day0 = T('2026-01-10 10:00');
  let ctl = { retentionDays: 90 };
  for (let d = 0; d < 100; d++) await feed(store, 'codex', 'weekly', [[day0 + d * DAY, 80 - (d % 7)]], ctl);
  const before = await store.overview();
  eq('at 90 days, 93 daily readings are held', [before.readings, before.daysWithData, Math.round((before.latestT - before.earliestT) / DAY)], [93, 93, 92]);
  // 33: lengthen to 365 days — nothing lost, nothing invented.
  ctl = { retentionDays: 365 };
  for (let d = 100; d < 130; d++) await feed(store, 'codex', 'weekly', [[day0 + d * DAY, 80 - (d % 7)]], ctl);
  const longer = await store.overview();
  eq('90 → 365: everything held stays, new days are added, deleted days do not return', [longer.earliestT, longer.readings, longer.firstEverT], [before.earliestT, 123, day0]);
  // 34 / 35: shortening to 30 days is previewed first; cancelling changes nothing.
  const now = day0 + 129 * DAY + HOUR;
  const preview = await store.wouldPrune(now, 30);
  eq('365 → 30 preview: what would go', [preview.readings, preview.days, preview.fromT, preview.toT], [90, 90, before.earliestT, before.earliestT + 89 * DAY]);
  eq('cancel: nothing changed', (await store.overview()).readings, 123);
  await store.prune(now, 30);
  const shorter = await store.overview();
  eq('confirm: exactly the previewed readings are gone', [shorter.readings, shorter.daysWithData, shorter.firstEverT], [33, 33, day0]);
  await feed(store, 'codex', 'weekly', [[day0 + 130 * DAY, 70]], { retentionDays: 30 });
  eq('and the shorter window keeps applying', (await store.overview()).readings, 33);
}

section = '36';
{
  // A year at the fastest auto-check (15 min), twelve windows, every reading
  // different: the most the extension can record. 420,480 readings.
  const now = T('2026-12-15 12:00');
  const start = now - 365 * DAY;
  const series = {};
  let total = 0;
  [['claude-code', 'weekly'], ['claude-code', 'session_5h'], ['codex', 'weekly'], ['codex', 'five_hour'], ['grok-build', 'weekly'], ['grok-build', 'x_two'],
    ['cursor', 'cursor_models'], ['cursor', 'other_models'], ['grok-bot', 'weekly'], ['grok-bot', 'x_two'], ['gemini', 'weekly'], ['gemini', 'current']].forEach(([agentId, limitKey], k) => {
    const runs = [];
    for (let i = 0; i < 96 * 365; i++) {
      const t = start + i * 15 * MIN;
      runs.push({ t0: t, t1: t, n: 1, pct: (1000 - ((i * (k + 3)) % 1000)) / 10, resetAt: start + (Math.floor(i / 672) + 1) * 7 * DAY, prec: MIN, quality: 'confirmed', seg: 0, src: 'dom', brk: false, trig: 'automatic', iv: 15, tz: 480, rev: 1, ts: null, base: 0, legacy: false });
    }
    total += runs.length;
    series[agentId + '|' + limitKey] = { agentId, limitKey, runs };
  });
  const data = { series, events: {}, info: { firstT: start }, sampleCount: total };
  let t0 = performance.now();
  const model = analyticsBuildModel(data, { now, rangeDays: 90, agents: AGENTS });
  const modelMs = performance.now() - t0;
  t0 = performance.now();
  const parts = analyticsExportParts(data, { now, timeZone: 'Asia/Singapore' });
  const exportMs = performance.now() - t0;
  const bytes = parts.reduce((n, p) => n + p.length, 0);
  ok('a year of history: dashboard model builds', model.series.length === 12 && modelMs < 6000, `${modelMs.toFixed(0)} ms`);
  ok('a year of history: export is produced in pieces, never as one string', parts.length > 100 && parts.every((p) => p.length < 2000000) && exportMs < 20000, `${parts.length} parts, ${exportMs.toFixed(0)} ms`);
  console.log(`    ${total.toLocaleString('en-US')} readings (365 days) → model ${modelMs.toFixed(0)} ms, JSON export ${exportMs.toFixed(0)} ms in ${parts.length} parts, ${(bytes / 1048576).toFixed(0)} MB`);
}

section = '37–39';
{
  // 37: the name on the page may change; the stored identity does not.
  const { store } = newStore();
  const at = T('2026-12-10 09:00');
  await store.write(analyticsObservations({ id: 'codex', scraped_at: at, limits: [{ label: 'Weekly', percent_left: 80 }] }, { now: at }).obs);
  await store.write(analyticsObservations({ id: 'codex', scraped_at: at + 20 * MIN, limits: [{ label: 'Weekly 额度', percent_left: 75 }] }, { now: at + 20 * MIN }).obs);
  eq('two spellings of one window are one history', Object.keys((await store.query(0, at + HOUR)).series), ['codex|weekly']);
  const defs = analyticsDefinitions();
  ok('every window has provider, product, pool, unit and revision', defs.length === 10 && defs.every((d) => d.provider_id && d.product_id && d.quota_pool_id && d.measurement_unit === 'percent_remaining' && d.definition_rev === 1));
  // 38: a window whose meaning changed (new unit, new rules) gets a new
  // revision, and readings are never compared across revisions.
  const before = analyticsObservations({ id: 'codex', scraped_at: at + 40 * MIN, limits: [{ label: 'Weekly', percent_left: 70 }] }, { now: at + 40 * MIN }).obs[0];
  const changed = Object.assign({}, analyticsObservations({ id: 'codex', scraped_at: at + 60 * MIN, limits: [{ label: 'Weekly', percent_left: 30 }] }, { now: at + 60 * MIN }).obs[0], { rev: 2 });
  await store.write([before]);
  await store.write([changed]);
  const a = await analyse(store, 'codex', 'weekly', at + 2 * HOUR);
  eq('a definition change breaks the chain: 80 → 75 → 70 counts, 70 → 30 does not', [kinds(a.analysis), a.summary.totals.confirmedPp], [['ok', 'ok', 'definition'], 10]);
  // 39: no two tracked windows share a quota pool today, and nothing in the
  // model adds one product's percentage to another's (case 22). Shared pools
  // are a definition-table entry away, not a feature that exists yet.
  eq('quota pools are all distinct today', new Set(defs.map((d) => d.quota_pool_id)).size, defs.length);
}

section = '40–42';
{
  const { store } = newStore();
  await feed(store, 'claude-code', 'weekly', [['2026-12-08 09:00', 60, 'Saturday 5:00 PM'], ['2026-12-08 10:00', 52, 'Saturday 5:00 PM'], ['2026-12-09 09:00', 40, 'Saturday 5:00 PM'], ['2026-12-10 09:00', 31, 'Saturday 5:00 PM'], ['2026-12-10 09:40', 25, 'Saturday 5:00 PM']]);
  await store.event('claude-code', T('2026-12-09 11:00'), 'fail', 'login_required');
  await store.event('_', T('2026-12-09 12:00'), 'pause', '');
  await store.event('_', T('2026-12-10 08:00'), 'resume', '');
  const now = T('2026-12-10 12:00');
  const data = await store.query(0, now);
  // 40: the full export explains itself.
  const json = JSON.parse(analyticsExportJson(data, { now, version: '1.9.0', timeZone: 'Asia/Singapore' }));
  eq('envelope', [json.format, json.schema_version, json.time_zone, json.extension_version, json.period.selection], ['token-police-analytics', 2, 'Asia/Singapore', '1.9.0', 'all retained history']);
  ok('carries limitations, dictionary, rules, definitions and what is absent', json.read_this_first.length >= 6 && json.data_dictionary.time_semantics.inferred_interval && json.rules.max_gap_min_by_interval['60'] === 80
    && json.product_definitions.length === 10 && json.available_data.conversation_content === false);
  ok('every field of an observation is explained', Object.keys(json.observations[0]).every((k) => k in json.data_dictionary.observations), Object.keys(json.observations[0]).join());
  eq('daily summary can be recomputed from the readings', json.summary[0].daily, [
    { date: '2026-12-08', confirmed_pp: 8, unconfirmed_pp: 0, hours_observed: 1, readings: 2 },
    { date: '2026-12-09', confirmed_pp: 0, unconfirmed_pp: 0, hours_observed: 0, readings: 1 },
    { date: '2026-12-10', confirmed_pp: 6, unconfirmed_pp: 0, hours_observed: 0.7, readings: 2 },
  ]);
  eq('events keep their own time and scope', json.capture_events.map((e) => [e.scope, e.type, e.detail]), [['claude-code', 'fail', 'login_required'], ['all', 'pause', ''], ['all', 'resume', '']]);
  // 41: a chosen period contains nothing from outside it.
  const from = T('2026-12-09 00:00');
  const to = T('2026-12-09 23:59');
  const clipped = JSON.parse(analyticsExportJson(analyticsClipData(data, from, to), { now, from, to, rangeLabel: 'custom' }));
  const stamps = clipped.observations.flatMap((o) => o.observed_at).concat(clipped.capture_events.map((e) => e.at)).map((x) => Date.parse(x));
  eq('one day selected: one reading, two events, all inside the day', [clipped.observations.length, clipped.capture_events.length, stamps.every((t) => t >= from && t <= to)], [1, 2, true]);
  ok('the period is stated', clipped.period.from === new Date(from).toISOString() && clipped.period.selection === 'custom');
  // 42: only whitelisted fields; nothing that identifies an account or a page.
  const allowed = ['agent_id', 'limit_key', 'remaining_pct', 'observed_at', 'reset_at', 'reset_quality', 'reset_precision_ms', 'source', 'trigger', 'expected_interval_min', 'utc_offset_min', 'tracking_period', 'definition_rev', 'resumed_here', 'untimed_readings_between'];
  ok('observation fields are a fixed whitelist', json.observations.every((o) => Object.keys(o).every((k) => allowed.includes(k))));
  const facts = JSON.stringify([json.observations, json.capture_events, json.summary]);
  ok('no URL, e-mail, cookie, key, plan or page text in the recorded facts', !/https?:|@|cookie|api[_-]?key|session|plan|credit/i.test(facts), facts.slice(0, 300));
  ok('the analysis prompt sends the reader to the dictionary and forbids adding percentages', /data_dictionary/.test(ANALYTICS_AI_PROMPT) && /Never add quota percentages/.test(ANALYTICS_AI_PROMPT));
}

section = 'migration';
{
  // A database from the first test build: runs without per-reading times.
  const { idb, store } = newStore();
  await store.query(0, 1); // creates the database
  const day = Math.floor(T('2026-12-09 10:00') / DAY);
  const v1 = new Float64Array([T('2026-12-09 10:00'), T('2026-12-09 12:00'), 5, 80, NaN, NaN, 0, 0, 0, 0, T('2026-12-09 12:30'), T('2026-12-09 12:30'), 1, 70, NaN, NaN, 0, 0, 0, 0]);
  idb.rawStore('token-police-analytics', 'chunks').set(JSON.stringify([day, 'codex', 'weekly']), { key: [day, 'codex', 'weekly'], value: { day, agentId: 'codex', limitKey: 'weekly', v: 1, runs: v1 } });
  idb.rawStore('token-police-analytics', 'heads').set('"codex|weekly"', { key: 'codex|weekly', value: { id: 'codex|weekly', agentId: 'codex', limitKey: 'weekly', t: T('2026-12-09 12:30'), pct: 70, resetAt: null, prec: null, seg: 0, day } });
  let runs = (await store.query(0, T('2026-12-09 13:00'))).series['codex|weekly'].runs;
  eq('old records are still read: values, first/last time and count', runs.map((r) => [r.pct, r.n, r.legacy, taRunTimes(r).length, r.trig, r.iv]), [[80, 5, true, 2, 'unknown', null], [70, 1, false, 1, 'unknown', null]]);
  eq('…and counted', (await store.overview()).readings, 6);
  await feed(store, 'codex', 'weekly', [['2026-12-09 12:50', 70], ['2026-12-09 13:10', 64]]);
  runs = (await store.query(0, T('2026-12-09 14:00'))).series['codex|weekly'].runs;
  eq('new readings continue the same history in the new shape', runs.map((r) => [r.pct, r.n, r.trig]), [[80, 5, 'unknown'], [70, 1, 'unknown'], [70, 1, 'automatic'], [64, 1, 'automatic']]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-09 14:00');
  eq('statistics run across old and new records', a.summary.totals.confirmedPp, 16);
  const exported = JSON.parse(analyticsExportJson(await store.query(0, T('2026-12-09 14:00')), {}));
  eq('the export says which readings have no time', exported.observations[0].untimed_readings_between, 3);
}
done('Second-round cases 24–42 (43 is case 19 plus the pause/resume notes checked in 40–42): check-interval tolerance, heat-map certainty, reset boundaries, lower bounds, hidden gaps, recording start, lossless times, retention, a year of data, definitions, self-describing export, old records');

section = 'local midnight';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-19 23:50', 80], ['2026-12-20 00:10', 80], ['2026-12-20 00:30', 70]]);
  const a = await analyse(store, 'codex', 'weekly', '2026-12-20 00:45');
  eq('equal readings keep their own day', a.summary.daily.slice(-2).map((d) => d.samples), [1, 2]);
  eq('the decrease belongs to today', a.summary.daily.slice(-2).map((d) => d.confirmed), [0, 10]);
}
done('Local samples across midnight in one compressed UTC run');


// ===========================================================================
// Tracking periods: switching account or plan
// ===========================================================================
const modelAt = async (store, nowStr, ctl, extra) => {
  const now = typeof nowStr === 'number' ? nowStr : T(nowStr);
  const data = await store.query(0, now);
  return analyticsBuildModel(data, Object.assign({ now, rangeDays: 30, agents: AGENTS, ctl }, extra));
};
const rowOf = (model, agentId, key) => model.series.find((x) => x.agentId === agentId && x.limitKey === key);

section = 'seg helper';
{
  const base = { paused: false, seg: { codex: 2 }, segTimes: { codex: 500 }, retentionDays: 90 };
  const frozen = JSON.stringify(base);
  const next = analyticsAdvanceSeg(base, ['codex', 'cursor'], 1000);
  eq('the input is not changed', JSON.stringify(base), frozen);
  eq('named products move by one, others stay', [next.seg.codex, next.seg.cursor, next.seg['claude-code']], [3, 1, undefined]);
  eq('the time is kept for each', [next.segTimes.codex, next.segTimes.cursor, next.segAt], [1000, 1000, 1000]);
  eq('other settings are carried over', [next.paused, next.retentionDays], [false, 90]);
  eq('a clock that went backwards never moves the boundary back', analyticsAdvanceSeg(base, ['codex'], 100).segTimes.codex, 500);
  eq('works from nothing', analyticsAdvanceSeg(undefined, ['codex'], 7).seg, { codex: 1 });
  eq('a junk counter counts as 0', [analyticsCurrentSeg({ seg: { codex: -3 } }, 'codex'), analyticsCurrentSeg({ seg: { codex: 'x' } }, 'codex'), analyticsCurrentSeg(null, 'codex'), analyticsCurrentSeg({ seg: { codex: 2.9 } }, 'codex')], [0, 0, 0, 2]);
}

section = 'seg time';
{
  const { store } = newStore();
  // The new period began at 10:00; a reading taken at 09:58 reaches the queue
  // at 10:02 and is written with the new counter. It still belongs to the old period.
  const ctl = analyticsAdvanceSeg({}, ['codex'], T('2026-12-10 10:00'));
  await feed(store, 'codex', 'weekly', [['2026-12-10 09:58', 70]], ctl);
  await feed(store, 'codex', 'weekly', [['2026-12-10 10:05', 30]], ctl);
  const runs = (await store.query(0, T('2026-12-10 12:00'))).series['codex|weekly'].runs;
  eq('a reading from before the boundary stays in the earlier period', runs.map((r) => [r.pct, r.seg]), [[70, 0], [30, 1]]);
  // …but only for the period that began at that moment: nothing is rewritten
  // when no boundary time is known (older settings).
  const { store: s2 } = newStore();
  await feed(s2, 'codex', 'weekly', [['2026-12-10 09:58', 70]], { seg: { codex: 1 } });
  eq('no recorded boundary time: the counter alone decides, as before', (await s2.query(0, T('2026-12-10 12:00'))).series['codex|weekly'].runs.map((r) => r.seg), [1]);
}

section = 'switch account';
{
  const { store } = newStore();
  // Account A: five-hour and weekly. Account B has only a weekly bar.
  await feed(store, 'codex', 'weekly', [['2026-12-08 09:00', 90], ['2026-12-08 09:40', 80], ['2026-12-09 09:00', 60]]);
  await feed(store, 'codex', 'five_hour', [['2026-12-09 08:00', 40], ['2026-12-09 08:30', 20]]);
  await feed(store, 'claude-code', 'weekly', [['2026-12-08 09:00', 90], ['2026-12-09 09:00', 70]]);
  const before = await modelAt(store, '2026-12-09 10:00', {});
  eq('before any change both windows show', before.series.filter((x) => x.agentId === 'codex').map((x) => x.limitKey).sort(), ['five_hour', 'weekly']);

  const ctl = analyticsAdvanceSeg({}, ['codex'], T('2026-12-09 12:00'));
  const pending = await modelAt(store, '2026-12-09 12:05', ctl);
  eq('after the switch, before any new reading: nothing of the old account is current', pending.series.filter((x) => x.agentId === 'codex').length, 0);
  eq('…it says why', [pending.periods.codex.pending, pending.periods.codex.since, pending.periods.codex.earlierReadings], [true, T('2026-12-09 12:00'), 5]);
  eq('another product is untouched', rowOf(pending, 'claude-code', 'weekly').summary.latest.pct, 70);
  eq('…and is not pending', pending.periods['claude-code'].pending, false);
  eq('"recording since" still means the first reading ever', pending.overview.firstT, T('2026-12-08 09:00'));

  await feed(store, 'codex', 'weekly', [['2026-12-09 12:10', 30], ['2026-12-09 12:50', 20]], ctl);
  const now = await modelAt(store, '2026-12-09 19:00', ctl);
  const wk = rowOf(now, 'codex', 'weekly');
  eq('only the new account is current', [wk.summary.latest.pct, wk.analysis.runs.map((r) => r.pct)], [20, [30, 20]]);
  eq('the old account\'s five-hour window is not shown for the new one', rowOf(now, 'codex', 'five_hour'), undefined);
  eq('the fall from the old account\'s 60% to the new 30% is not consumption', wk.summary.totals.confirmedPp, 10);
  eq('what was left out is counted', [now.periods.codex.pending, now.periods.codex.earlierReadings, now.periods.codex.earlierUntil], [false, 5, T('2026-12-09 09:00')]);
  eq('the period started with the first reading of the new account', now.periods.codex.since, T('2026-12-09 12:10'));

  // The old account's failed reads and notes do not follow into the new period.
  const { store: s2 } = newStore();
  await feed(s2, 'codex', 'weekly', [['2026-12-09 09:00', 60]]);
  await s2.event('codex', T('2026-12-09 09:30'), 'fail', 'tab_timeout');
  const c2 = analyticsAdvanceSeg({}, ['codex'], T('2026-12-09 12:00'));
  await s2.event('codex', T('2026-12-09 12:30'), 'fail', 'not_signed_in');
  const m2 = await modelAt(s2, '2026-12-09 13:00', c2);
  eq('a failure from the old account is not the new period\'s', [m2.failures.codex.count, m2.failures.codex.last.code], [1, 'not_signed_in']);
  eq('the events the dashboard draws are scoped the same way', m2.events.codex.map((e) => e.code), ['not_signed_in']);
  const c3 = analyticsAdvanceSeg({}, ['codex'], T('2026-12-09 12:40'));
  const m3 = await modelAt(s2, '2026-12-09 13:00', c3);
  eq('a new period with no reading and no failure shows no old failure, event or reading', [m3.failures.codex, m3.events.codex, m3.series.filter((x) => x.agentId === 'codex').length], [undefined, undefined, 0]);
}

section = 'counter lost';
{
  const { store } = newStore();
  // 0 → 1 → back to 0 (settings were cleared): the second 0 is a new period.
  await feed(store, 'codex', 'weekly', [['2026-12-01 09:00', 90], ['2026-12-01 09:40', 80]], { seg: { codex: 0 } });
  await feed(store, 'codex', 'weekly', [['2026-12-03 09:00', 50], ['2026-12-03 09:40', 40]], { seg: { codex: 1 } });
  await feed(store, 'codex', 'weekly', [['2026-12-05 09:00', 95], ['2026-12-05 09:40', 85]], { seg: { codex: 0 } });
  const data = await store.query(0, T('2026-12-06 00:00'));
  eq('three periods, told apart where the number changes', analyticsPeriodStarts(data).codex.map((p) => [p.seg, p.from]), [[0, T('2026-12-01 09:00')], [1, T('2026-12-03 09:00')], [0, T('2026-12-05 09:00')]]);
  const m = await modelAt(store, '2026-12-06 00:00', {});
  const wk = rowOf(m, 'codex', 'weekly');
  eq('only the last stretch is current, although its number equals the first', wk.analysis.runs.map((r) => r.pct), [95, 85]);
  eq('its one fall is the only consumption', wk.summary.totals.confirmedPp, 10);
  eq('four earlier readings are left out', m.periods.codex.earlierReadings, 4);
  // And when the counter is lost AND no ctl is given at all, the data still decides.
  const { store: s2 } = newStore();
  await feed(s2, 'codex', 'weekly', [['2026-12-01 09:00', 90]], { seg: { codex: 3 } });
  const m2 = await modelAt(s2, '2026-12-02 00:00', {});
  eq('a counter that is behind the stored data changes nothing', [rowOf(m2, 'codex', 'weekly').summary.latest.pct, m2.periods.codex.pending], [90, false]);
}

section = 'definition change';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-01 09:00', 90], ['2026-12-02 09:00', 80], ['2026-12-03 09:00', 70], ['2026-12-04 09:00', 60]]);
  const data = await store.query(0, T('2026-12-05 00:00'));
  const runs = data.series['codex|weekly'].runs;
  runs[0].rev = 1; runs[1].rev = 1; runs[2].rev = 2; runs[3].rev = 2;
  const r = analyticsScopeToCurrentPeriod(data, {});
  eq('readings under an older definition are not part of the current view', [r.data.series['codex|weekly'].runs.length, r.periods.codex.earlierDefinition, r.periods.codex.earlierReadings], [2, 2, 0]);
  eq('the stored data was not changed by looking', runs.length, 4);
}

section = 'scope and coverage';
{
  eq('default windows', [analyticsWindowScope('codex', 'weekly'), analyticsWindowScope('claude-code', 'session_5h'), analyticsWindowScope('cursor', 'cursor_models')], ['default', 'default', 'default']);
  eq('a separate pool is independent', analyticsWindowScope('cursor', 'other_models'), 'independent');
  eq('an unknown window is never guessed', [analyticsWindowScope('gemini', 'current'), analyticsWindowScope('codex', 'x_new_bar'), analyticsWindowScope('nobody', 'weekly')], ['unknown', 'unknown', 'unknown']);
  const isDefault = (agentId, label, pool) => analyticsIsDefaultScope(agentId, { label, pool });
  eq('only a known default window limits normal activity', [isDefault('cursor', 'Cursor Models'), isDefault('cursor', 'Other Models'), isDefault('codex', 'Weekly'), isDefault('codex', 'Weekly', 'alt'), isDefault('codex', 'Brand new bar'), isDefault('gemini', 'Current usage')], [true, false, true, false, false, false]);
  eq('…and always returns a real boolean', [analyticsIsDefaultScope('codex', null), analyticsIsDefaultScope('codex', {}), analyticsIsDefaultScope('codex', { label: 'Weekly' })], [false, false, true]);
  const defs = analyticsDefinitions();
  ok('every definition says scope, coverage and whether raw amounts exist', defs.every((d) => ['default', 'independent', 'unknown'].includes(d.scope) && d.account_coverage && d.coverage_verified === 'not_live_tested' && d.raw_amount === 'not_exposed'));
  eq('documented shared allowances are labelled as such, the rest are not claimed', Object.fromEntries(['claude-code', 'codex', 'grok-build', 'cursor', 'grok-bot', 'gemini'].map((id) => [id, defs.find((d) => d.agent_id === id).account_coverage])),
    { 'claude-code': 'shared_documented', codex: 'shared_plan_dependent', 'grok-build': 'unverified', cursor: 'unverified', 'grok-bot': 'unverified', gemini: 'unverified' });
  ok('nothing is marked as verified on a live account', defs.every((d) => d.coverage_verified !== 'verified'));
}

section = 'raw amounts and unknown windows';
{
  const at = T('2026-12-10 09:00');
  const tokensOnly = analyticsObservations({ id: 'codex', scraped_at: at, limits: [{ label: 'Weekly', tokens_used: 1200, percent_left: null }] }, { now: at }).obs;
  eq('a window with only a raw amount and no percentage is not turned into a percentage', tokensOnly, []);
  const bad = analyticsObservations({ id: 'codex', scraped_at: at, limits: [{ label: 'Weekly', percent_left: 140 }, { label: 'Five hour', percent_left: -3 }] }, { now: at }).obs;
  eq('out-of-range percentages are refused, not clamped to 0 or 100', bad, []);
  const snap = analyticsObservations({ id: 'codex', scraped_at: at, limits: [{ label: 'Mystery bar', percent_left: 33, used: 5, limit: 15 }] }, { now: at }).obs[0];
  eq('an unknown window is a snapshot with no definition revision', [snap.limitKey, snap.pct, analyticsWindowDef('codex', snap.limitKey)], ['x_mystery_bar', 33, null]);
  ok('raw numbers the page gave are not copied into the record', !JSON.stringify(snap).includes('"used"') && !JSON.stringify(snap).includes('"limit"'));
  const { store } = newStore();
  await store.write([snap], {});
  await store.write([snap], {});
  const a = await analyse(store, 'codex', snap.limitKey, '2026-12-10 12:00');
  eq('a snapshot window never produces consumption or cycles', [a.summary.totals.confirmedPp, a.summary.zero.identified], [0, 0]);
}

section = 'export per revision';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-08 09:00', 90], ['2026-12-08 09:40', 80], ['2026-12-08 10:20', 70], ['2026-12-08 11:00', 60]]);
  const data = await store.query(0, T('2026-12-10 00:00'));
  const runs = data.series['codex|weekly'].runs;
  runs.forEach((r, i) => { r.rev = i < 2 ? 1 : 2; });
  const json = JSON.parse(analyticsExportJson(data, { now: T('2026-12-10 00:00') }));
  const rows = json.summary.filter((x) => x.limit_key === 'weekly');
  eq('a definition change inside one period is a separate summary', rows.map((x) => [x.tracking_period, x.definition_rev, x.definition_index, x.definitions_in_period, x.readings]), [[0, 1, 1, 2, 2], [0, 2, 2, 2, 2]]);
  eq('each revision counts only its own decrease', rows.map((x) => x.daily.reduce((n, d) => n + d.confirmed_pp, 0)), [10, 10]);
  runs.forEach((r, i) => { r.rev = i === 1 ? null : 1; });
  const json2 = JSON.parse(analyticsExportJson(data, { now: T('2026-12-10 00:00') }));
  eq('readings with no recorded revision stay with their neighbours', json2.summary.filter((x) => x.limit_key === 'weekly').map((x) => [x.definition_rev, x.readings]), [[1, 4]]);
}

section = 'export per period';
{
  const { store } = newStore();
  await feed(store, 'codex', 'weekly', [['2026-12-08 09:00', 90], ['2026-12-08 09:40', 80]], { seg: { codex: 0 } });
  await feed(store, 'codex', 'weekly', [['2026-12-09 09:00', 30], ['2026-12-09 09:40', 20]], { seg: { codex: 1 }, segTimes: { codex: T('2026-12-09 08:00') } });
  const data = await store.query(0, T('2026-12-10 00:00'));
  const json = JSON.parse(analyticsExportJson(data, { now: T('2026-12-10 00:00') }));
  const rows = json.summary.filter((x) => x.agent_id === 'codex' && x.limit_key === 'weekly');
  eq('one summary entry per tracking period', rows.map((x) => [x.tracking_period, x.period_index, x.periods_for_product, x.readings]), [[0, 1, 2, 2], [1, 2, 2, 2]]);
  eq('each period counts only its own decrease', rows.map((x) => x.daily.reduce((n, d) => n + d.confirmed_pp, 0)), [10, 10]);
  ok('the observations carry the counter', json.observations.map((o) => o.tracking_period).join() === '0,0,1,1');
  ok('the dictionary explains periods and the definitions say coverage', !!json.data_dictionary.summary && JSON.stringify(json.data_dictionary).includes('period_index') && json.product_definitions.every((d) => 'account_coverage' in d));
  ok('the limitations warn that the meter is the account\'s, not the device\'s', json.read_this_first.some((l) => /account/.test(l) && /device/.test(l)));
  const text = analyticsExportParts(data, { now: T('2026-12-10 00:00') }).join('');
  ok('no address, token or secret shape in the export', !/https?:\/\//i.test(text.replace(/"\$schema"[^\n]*/, '')) && !/@[a-z0-9-]+\.[a-z]{2,}/i.test(text) && !/bearer|cookie|authorization/i.test(text));
}

section = 'retention across a boundary';
{
  const { store } = newStore();
  const now = T('2026-12-20 12:00');
  await feed(store, 'codex', 'weekly', [['2026-09-01 09:00', 90], ['2026-09-01 21:00', 80]], { seg: { codex: 0 } });
  await feed(store, 'codex', 'weekly', [['2026-12-19 09:00', 40], ['2026-12-19 21:00', 30]], { seg: { codex: 1 } });
  await store.prune(now, 30);
  const m = await modelAt(store, now, { seg: { codex: 1 } });
  eq('after the old period ages out only the current one remains', [rowOf(m, "codex", "weekly").analysis.runs.map((r) => r.pct), m.periods.codex.earlierReadings, m.periods.codex.pending], [[40, 30], 0, false]);
  const m2 = await modelAt(store, now, { seg: { codex: 2 } });
  eq('a later boundary with nothing yet read is still pending after pruning', [m2.series.filter((x) => x.agentId === 'codex').length, m2.periods.codex.pending], [0, true]);
}
done('Tracking periods: account switch, pending, lost counter, definition change, scope, raw amounts, per-period export, retention');

console.log('\nAnalytics test passed.');
