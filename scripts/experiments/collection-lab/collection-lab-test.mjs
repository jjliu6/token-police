// Offline tests for the P1-01/P1-02 collection lab. No browser, network,
// account or credential is used.
//
//   node --test scripts/experiments/collection-lab/collection-lab-test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { PROVIDERS, validateMatrix, FORBIDDEN_DATA } from './capability-matrix.mjs';
import { createCollector, DEFAULTS, LAB_MARK } from './collector.mjs';
import { createClock, createKv, createSource, createStore, createTabs } from './fake-env.mjs';
import { compareModes, computeMetrics, evaluateStopRules, freshnessFromTruth } from './metrics.mjs';
import { exportDataset, sanitizeObservation } from './whitelist.mjs';
import { runAll, runScenario, DEFAULT_SCENARIO } from './simulate.mjs';

const MIN = 60000;
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const WINDOWS = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.windows]));

function rig(config = {}, opts = {}) {
  const clock = createClock();
  const tabs = createTabs();
  const values = {};
  const truth = (a, w) => values[`${a}/${w}`] ?? 50;
  const source = createSource({ clock, tabs, windows: WINDOWS, truth });
  const store = createStore();
  const session = opts.session || createKv();
  const local = opts.local || createKv();
  let isOnline = true;
  const make = (extra = {}) => createCollector({
    clock, tabs, source, store, session, local,
    random: () => 0,
    online: () => isOnline,
    config: { optIn: true, ...config, ...extra },
  });
  const c = make();
  return {
    clock, tabs, source, store, session, local, values, c, make,
    setOnline(v) { isOnline = v; },
    async step(min = 1) { clock.advance(min * MIN); await this.c.tick(); },
    async run(minutes) { for (let i = 0; i < minutes; i++) await this.step(1); },
    types: (type) => store.events().filter((e) => e.type === type),
  };
}

// ---------------------------------------------------------------- lifecycle

test('disabled by default: no opt-in means no tabs, no reads', async () => {
  const r = rig({ optIn: false });
  assert.equal(DEFAULTS.optIn, false);
  assert.deepEqual(r.c.start(), { started: false, reason: 'not_opted_in' });
  await r.run(120);
  assert.equal(r.tabs.stats.created, 0);
  assert.equal(r.source.stats.requests, 0);
});

test('transient mode opens an inactive tab per read and closes it', async () => {
  const r = rig({ mode: 'transient', intervalMin: 15 });
  r.c.start();
  await r.c.tick();
  assert.equal(r.source.stats.requests, 2);
  assert.equal(r.tabs.query().length, 0, 'transient tabs closed after read');
  await r.run(45);
  assert.equal(r.source.stats.requests, 8);
  assert.equal(r.tabs.stats.created, 8);
  assert.equal(r.tabs.stats.foregroundSteals, 0);
  assert.ok(r.tabs.stats.peakOpen <= 2);
});

test('resident mode reuses one marked tab per provider', async () => {
  const r = rig({ mode: 'resident', intervalMin: 15 });
  r.c.start();
  await r.c.tick();
  await r.run(45);
  assert.equal(r.tabs.stats.created, 2);
  assert.equal(r.source.stats.requests, 8);
  const open = r.tabs.query();
  assert.equal(open.length, 2);
  assert.ok(open.every((t) => new URL(t.url).searchParams.get(LAB_MARK)));
  assert.ok(open.every((t) => !t.active));
});

test('one Cursor read serves both Cursor and Grok Bot windows', async () => {
  const r = rig({ providers: ['cursor'] });
  r.c.start();
  await r.c.tick();
  const agents = new Set(r.store.observations().map((o) => o.agentId));
  assert.deepEqual([...agents].sort(), ['cursor', 'grok-bot']);
  assert.equal(r.source.stats.requests, 1);
});

test('single flight: a slow read is never duplicated', async () => {
  const r = rig({ providers: ['cursor'], intervalMin: 15, deadlineMs: 60 * MIN });
  r.source.queue('cursor', { status: 'deferred' });
  r.c.start();
  const first = r.c.tick();
  for (let i = 0; i < 40; i++) { r.clock.advance(MIN); r.c.tick(); }
  assert.equal(r.source.stats.requests, 1);
  assert.ok(r.types('skip').some((e) => e.reason === 'in_flight'));
  r.source.releaseDeferred('cursor');
  await first;
  assert.equal(r.types('success').length, 1);
});

test('pause stops within the cycle: in-flight result discarded, tab closed, no new reads', async () => {
  const r = rig({ providers: ['cursor'], mode: 'resident' });
  r.source.queue('cursor', { status: 'deferred' });
  r.c.start();
  const pending = r.c.tick();
  r.c.pause('cursor');
  assert.equal(r.tabs.query().length, 0);
  r.source.releaseDeferred('cursor');
  await pending;
  assert.equal(r.store.observations().length, 0, 'result after pause must not be stored');
  assert.equal(r.types('discarded_after_stop').length, 1);
  await r.run(240);
  assert.equal(r.source.stats.requests, 1);
  r.c.resume('cursor');
  await r.step(1);
  assert.equal(r.source.stats.requests, 2);
});

test('user-closed resident tab is not reopened until explicit resume', async () => {
  const r = rig({ mode: 'resident', providers: ['grok'] });
  r.c.start();
  await r.c.tick();
  const [tab] = r.tabs.query();
  r.tabs.userClose(tab.id);
  assert.equal(r.c.state().grok.status, 'user_closed');
  await r.run(180);
  assert.equal(r.tabs.stats.created, 1);
  assert.equal(r.source.stats.requests, 1);
  r.c.resume('grok');
  await r.step(1);
  assert.equal(r.tabs.stats.created, 2);
  assert.equal(r.tabs.query().length, 1);
});

test('stop closes every owned tab and later ticks do nothing', async () => {
  const r = rig({ mode: 'resident' });
  r.c.start();
  await r.c.tick();
  r.c.stop();
  assert.equal(r.tabs.query().length, 0);
  await r.run(120);
  assert.equal(r.source.stats.requests, 2);
});

function restart(r) {
  r.tabs.clearListeners();
  r.c = r.make();
  return r.c.recover();
}

test('worker restart adopts exactly-owned tabs only; unowned exact-URL tab left open and provider paused', async () => {
  const r = rig({ mode: 'resident' });
  r.c.start();
  await r.c.tick();
  const owned = r.c.ledger();
  const stray = r.tabs.openUnowned(r.c.approvedUrl('grok'));
  const userTab = r.tabs.openUnowned('https://cursor.com/dashboard/spending');
  const sum = restart(r);
  assert.deepEqual(sum.adopted.sort(), owned.sort());
  assert.deepEqual(sum.closed, []);
  assert.deepEqual(sum.leftUnowned, [stray]);
  assert.ok(r.tabs.get(stray), 'unowned marked tab is never closed');
  assert.ok(r.tabs.get(userTab), 'user tab must survive');
  assert.equal(r.c.state().grok.status, 'paused');
  assert.equal(r.c.state().grok.blockReason, 'unowned_lab_tab');
  await r.run(60);
  assert.equal(r.tabs.stats.created, 2, 'recovery never opened new tabs');
  assert.ok(r.source.stats.byProvider.cursor > 1, 'cursor continues on its adopted tab');
});

test('browser restart (session lost): nothing closed or adopted, providers paused, no auto-run', async () => {
  const r = rig({ mode: 'resident' });
  r.c.start();
  await r.c.tick();
  r.session.clear();
  const sum = restart(r);
  assert.deepEqual(sum.closed, []);
  assert.deepEqual(sum.adopted, []);
  assert.equal(sum.leftUnowned.length, 2);
  assert.equal(r.c.isRunning(), false);
  r.c.start();
  await r.run(60);
  assert.equal(r.tabs.query().length, 2, 'restored tabs untouched, no duplicates opened');
  assert.equal(r.tabs.stats.created, 2);
  assert.equal(r.source.stats.requests, 2);
});

test('pause intent survives restart', async () => {
  const r = rig({ mode: 'resident' });
  r.c.start();
  await r.c.tick();
  r.c.pause('grok');
  r.tabs.clearListeners();
  r.c = r.make();
  r.c.recover();
  const before = r.source.stats.byProvider.grok;
  await r.run(120);
  assert.equal(r.source.stats.byProvider.grok, before);
  assert.ok(r.source.stats.byProvider.cursor > 1);
});

test('owned-tab cap is never exceeded; over-cap provider falls back', async () => {
  const r = rig({ mode: 'resident', maxOwnedTabs: 1 });
  r.c.start();
  await r.run(60);
  assert.ok(r.tabs.stats.peakOpen <= 1);
  assert.ok(r.types('tab_cap_fallback').length >= 1);
  assert.equal(r.c.state().grok.mode, 'standard');
});

// ------------------------------------------------------- failures / backoff

test('429 honours Retry-After, second 429 blocks the provider', async () => {
  const r = rig({ providers: ['cursor'], mode: 'resident' });
  r.source.queue('cursor', { status: 'http', code: 429, retryAfterMs: 30 * MIN }, { status: 'http', code: 429 });
  r.c.start();
  await r.c.tick();
  await r.run(29);
  assert.equal(r.source.stats.requests, 1, 'no read inside Retry-After');
  await r.run(2);
  assert.equal(r.source.stats.requests, 2);
  assert.equal(r.c.state().cursor.status, 'blocked');
  assert.equal(r.c.state().cursor.blockReason, 'rate_limited');
  assert.equal(r.tabs.query().length, 0);
  await r.run(300);
  assert.equal(r.source.stats.requests, 2);
});

for (const [res, reason] of [
  [{ status: 'http', code: 403 }, 'auth_403'],
  [{ status: 'http', code: 401 }, 'auth_401'],
  [{ status: 'login' }, 'logged_out'],
]) {
  test(`auth failure ${reason} blocks immediately without retry or login attempt`, async () => {
    const r = rig({ providers: ['grok'] });
    r.source.queue('grok', res);
    r.c.start();
    await r.c.tick();
    await r.run(240);
    assert.equal(r.source.stats.requests, 1);
    assert.equal(r.c.state().grok.blockReason, reason);
  });
}

test('temporary failures back off exponentially then fall back to Standard 60m', async () => {
  const r = rig({ providers: ['grok'], mode: 'resident' });
  r.source.queue('grok', ...Array(4).fill({ status: 'failed', reason: 'network' }));
  r.c.start();
  await r.c.tick();
  await r.run(2 + 4 + 8);
  const waits = r.types('failure').map((e) => e.waitMs / MIN);
  assert.deepEqual(waits, [2, 4, 8, 16]);
  assert.equal(r.types('fallback_standard').length, 1);
  const st = r.c.state().grok;
  assert.equal(st.mode, 'standard');
  assert.equal(st.intervalMin, 60);
  assert.equal(r.tabs.query().length, 0, 'resident tab released on fallback');
});

test('discarded resident tab is reloaded once and read succeeds', async () => {
  const r = rig({ providers: ['grok'], mode: 'resident' });
  r.c.start();
  await r.c.tick();
  r.tabs.discard(r.c.state().grok.tabId);
  await r.run(15);
  assert.equal(r.tabs.stats.reloads, 1);
  assert.equal(r.types('success').length, 2);
});

test('frozen tab times out as a failure, not as data', async () => {
  const r = rig({ providers: ['grok'], mode: 'resident' });
  r.c.start();
  await r.c.tick();
  r.tabs.freeze(r.c.state().grok.tabId);
  await r.run(15);
  const f = r.types('failure');
  assert.equal(f.length, 1);
  assert.equal(f[0].reason, 'frozen');
  assert.equal(r.store.observations().length, 1);
});

test('a read that throws is a failure and the collector keeps going', async () => {
  const r = rig({ providers: ['grok'] });
  const orig = r.source.read.bind(r.source);
  let n = 0;
  r.source.read = (...a) => (n++ === 0 ? Promise.reject(new Error('boom')) : orig(...a));
  r.c.start();
  await r.c.tick();
  await r.run(3);
  assert.equal(r.types('failure')[0].reason, 'read_threw');
  assert.equal(r.types('success').length, 1);
});

test('sleep is a gap with one deferred catch-up, not a burst or failures', async () => {
  const r = rig({ intervalMin: 15 });
  r.c.start();
  await r.c.tick();
  r.clock.advance(7 * 60 * MIN);
  await r.c.tick();
  const gaps = r.types('gap');
  assert.equal(gaps.length, 2);
  assert.ok(gaps.every((g) => g.missed >= 27));
  const before = r.source.stats.requests;
  await r.step(1);
  assert.equal(r.source.stats.requests - before, 2, 'exactly one catch-up read per provider');
  assert.equal(r.types('failure').length, 0);
});

test('offline windows are skipped and excluded from success rate', async () => {
  const r = rig({ providers: ['cursor'], intervalMin: 15 });
  r.c.start();
  r.setOnline(false);
  await r.run(60);
  r.setOnline(true);
  await r.run(60);
  const m = computeMetrics({ events: r.store.events(), tabStats: r.tabs.stats, sourceStats: r.source.stats });
  assert.ok(m.providers.cursor.skippedOffline >= 3);
  assert.equal(m.providers.cursor.failures, 0);
  assert.equal(m.providers.cursor.successRate, 1);
});

// ------------------------------------------------------------------ metrics

test('metrics separate changed and equal samples and compute intervals', async () => {
  const r = rig({ providers: ['grok'], intervalMin: 15 });
  r.c.start();
  await r.c.tick();
  await r.run(15);
  r.values['grok-build/supergrok-weekly'] = 40;
  await r.run(15);
  await r.run(15);
  const m = computeMetrics({ events: r.store.events(), tabStats: r.tabs.stats, sourceStats: r.source.stats, until: r.clock.now() });
  const g = m.providers.grok;
  assert.equal(g.successes, 4);
  assert.equal(g.changedSamples, 1);
  assert.equal(g.equalSamples, 2);
  assert.equal(g.successIntervalMedianMs, 15 * MIN);
  assert.equal(g.readsAfterStop, 0);
  assert.equal(m.resources.cpu, null, 'cpu must not be estimated offline');
});

test('stop rules: insufficient sample, stop on rate limit, fail on focus steal', () => {
  const metrics = {
    providers: {
      cursor: { successes: 3, failures: 1, successRate: 0.75, blocked: ['rate_limited'], readsAfterStop: 0 },
      grok: { successes: 40, failures: 1, successRate: 40 / 41, blocked: [], readsAfterStop: 1 },
    },
    resources: { foregroundSteals: 1, peakOpenTabs: 3 },
  };
  const v = evaluateStopRules(metrics);
  const find = (p, rule) => v.find((x) => x.provider === p && x.rule === rule)?.verdict;
  assert.equal(find('cursor', 'auth_or_rate_limit'), 'stop');
  assert.equal(find('cursor', 'success_rate'), 'insufficient_sample');
  assert.equal(find('grok', 'success_rate'), 'pass');
  assert.equal(find('grok', 'no_reads_after_stop'), 'fail');
  assert.equal(find(null, 'no_focus_steal'), 'fail');
  assert.equal(find(null, 'owned_tab_cap'), 'fail');
});

test('freshness against truth counts detected, missed and lag', () => {
  const changes = [
    { agentId: 'cursor', windowKey: 'cursor-models', t: 0, value: 90 },
    { agentId: 'cursor', windowKey: 'cursor-models', t: 10 * MIN, value: 80 },
    { agentId: 'cursor', windowKey: 'cursor-models', t: 12 * MIN, value: 70 },
  ];
  const obs = [
    { agentId: 'cursor', windowKey: 'cursor-models', observedAt: 5 * MIN, pctLeft: 90 },
    { agentId: 'cursor', windowKey: 'cursor-models', observedAt: 20 * MIN, pctLeft: 70 },
  ];
  const f = freshnessFromTruth(changes, obs);
  assert.equal(f.detected, 2);
  assert.equal(f.missed, 1, 'intermediate 80% was never observed');
  assert.equal(f.medianLagMs, 5 * MIN);
});

test('compareModes only recommends resident on freshness, flags cost-only gains', () => {
  const arm = (lag, det, created, reloads) => ({
    freshness: { medianLagMs: lag, detected: det },
    metrics: { resources: { tabsCreated: created, tabReloads: reloads } },
  });
  assert.equal(compareModes(arm(10, 10, 100, 0), arm(10, 10, 100, 0)).recommend, 'transient');
  assert.match(compareModes(arm(10, 10, 100, 0), arm(10, 10, 2, 1)).recommend, /cost-only/);
  assert.equal(compareModes(arm(10, 10, 100, 0), arm(5, 10, 2, 0)).recommend, 'resident-candidate');
});

test('synthetic 48h comparison is deterministic and satisfies safety invariants', async () => {
  const a = await runAll();
  const b = await runAll();
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  for (const arm of ['standard60', 'transient15', 'resident15']) {
    const r = a[arm];
    assert.equal(r.metrics.resources.foregroundSteals, 0, arm);
    assert.ok(r.metrics.resources.peakOpenTabs <= 2, arm);
    assert.equal(r.openTabsAfterStop, 0, arm);
    for (const p of Object.values(r.metrics.providers)) {
      assert.ok(p.sleepGaps >= 1, `${arm} records the sleep gap`);
      assert.equal(p.readsAfterStop, 0);
    }
  }
  assert.ok(a.transient15.freshness.detected >= a.standard60.freshness.detected);
  assert.ok(a.transient15.freshness.medianLagMs < a.standard60.freshness.medianLagMs);
  const loads = (r) => r.metrics.resources.tabsCreated + r.metrics.resources.tabReloads;
  assert.ok(loads(a.resident15) < loads(a.transient15));
  assert.ok(a.resident15.metrics.resources.tabReloads >= 1, 'discard hook forced a reload');
});

test('scenario with repeated 429s ends in a stop verdict', async () => {
  const scenario = { ...DEFAULT_SCENARIO, hooks: [{ atHour: 12, provider: 'cursor', queue: [{ status: 'http', code: 429 }, { status: 'http', code: 429 }] }] };
  const r = await runScenario({ mode: 'resident', intervalMin: 15 }, scenario);
  assert.ok(r.verdicts.some((v) => v.provider === 'cursor' && v.verdict === 'stop'));
  assert.equal(r.metrics.providers.cursor.readsAfterStop, 0);
});

// ------------------------------------------------------------------ privacy

test('sanitizer keeps only allowlisted fields and never invents numbers', () => {
  const base = { agentId: 'cursor', windowKey: 'cursor-models', observedAt: 1, pctLeft: 42 };
  const r = sanitizeObservation({ ...base, cookie: 'x', headers: { a: 1 }, rawJson: '{}', plan: 'Pro', extra: 5 });
  assert.ok(r.ok);
  for (const k of ['cookie', 'headers', 'rawJson', 'plan', 'extra']) assert.ok(!(k in r.obs), k);
  assert.equal(sanitizeObservation({ ...base, pctLeft: 120 }).reason, 'pct_out_of_range');
  assert.equal(sanitizeObservation({ ...base, pctLeft: -1 }).reason, 'pct_out_of_range');
  const nan = sanitizeObservation({ ...base, pctLeft: NaN });
  assert.ok(nan.ok);
  assert.equal(nan.obs.pctLeft, null);
  assert.equal(nan.obs.unit, 'unavailable', 'missing is not 0%');
  const zero = sanitizeObservation({ ...base, pctLeft: 0 });
  assert.equal(zero.obs.pctLeft, 0);
  assert.equal(zero.obs.unit, 'percent', 'real 0% stays a percentage');
  assert.equal(sanitizeObservation({ ...base, agentId: 'chatgpt' }).reason, 'unknown_agent');
  assert.equal(sanitizeObservation({ ...base, windowKey: 'five-hour' }).reason, 'unknown_window');
});

test('sanitizer rejects secret-like or identifying values', () => {
  const base = { agentId: 'grok-build', windowKey: 'supergrok-weekly', observedAt: 1, pctLeft: 10 };
  for (const bad of [
    { note: 'user@example.com' },
    { note: 'Bearer abc.def-123' },
    { note: 'session=abcdef' },
    { note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig' },
    { note: 'https://cursor.com/api/dashboard/get-plan-info' },
  ]) {
    assert.equal(sanitizeObservation({ ...base, ...bad }).reason, 'secret_like_value', JSON.stringify(bad));
  }
});

test('collector + export never carry injected personal or raw fields', async () => {
  const r = rig({ providers: ['cursor'] });
  const leaky = r.source.okResult('cursor', { email: 'pm@example.com', cookie: 'sid=1', rawJson: '{"teamId":7}' });
  const clean = r.source.okResult('cursor', { headers: { authorization: 'x' }, teamId: 7, plan: 'Pro' });
  r.source.queue('cursor', leaky, clean);
  r.c.start();
  await r.c.tick();
  await r.run(20);
  const success = r.types('success');
  assert.equal(r.types('failure')[0].reason, 'empty_or_rejected', 'secret-bearing readings rejected wholesale');
  assert.ok(success.length >= 1);
  const dump = JSON.stringify(exportDataset(r.store));
  for (const needle of ['example.com', 'sid=', 'teamId', 'authorization', 'headers', 'Pro', 'https://']) {
    assert.ok(!dump.includes(needle), `export leaked ${needle}`);
  }
  const ex = exportDataset(r.store);
  assert.equal(ex.synthetic, true);
  const eventKeys = new Set(['mode', 'provider', 'reason', 't', 'type', 'waitMs', 'missed', 'overdueMs', 'latencyMs', 'stored', 'changed', 'equal', 'rejected', 'adopted', 'closed', 'leftUnowned']);
  for (const e of ex.events) {
    for (const k of Object.keys(e)) assert.ok(eventKeys.has(k), `unexpected export field ${k}`);
    assert.ok(['mode', 'provider', 'reason', 't', 'type'].every((k) => k in e));
  }
  for (const row of ex.rows) assert.ok(!('sample' in row));
});

test('delete removes all stored observations and events', async () => {
  const r = rig({ providers: ['grok'] });
  r.c.start();
  await r.c.tick();
  r.store.deleteAll();
  assert.equal(exportDataset(r.store).rows.length, 0);
  assert.equal(exportDataset(r.store).events.length, 0);
});

test('lab sources contain no network, browser or process APIs', () => {
  const banned = [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /\bchrome\./, /node:(http|https|net|tls|dgram|child_process)/, /\bimportScripts\b/, /process\.env/];
  for (const f of readdirSync(here).filter((n) => n.endsWith('.mjs') && !n.endsWith('-test.mjs'))) {
    const src = readFileSync(join(here, f), 'utf8');
    for (const re of banned) assert.ok(!re.test(src), `${f} matches ${re}`);
  }
});

test('full simulation runs with network primitives disabled', async () => {
  const saved = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; throw new Error('network disabled in lab'); };
  try {
    await runScenario({ mode: 'resident', intervalMin: 15 }, { ...DEFAULT_SCENARIO, hours: 6 });
  } finally {
    globalThis.fetch = saved;
  }
  assert.equal(calls, 0);
});

// ------------------------------------------------------- research matrix

test('research matrix is consistent with the extension registry and makes no live claims', () => {
  assert.deepEqual(validateMatrix(), []);
  const ctx = vm.createContext({ URL });
  vm.runInContext(readFileSync(resolve(root, 'agents.js'), 'utf8'), ctx);
  const AGENTS = vm.runInContext('AGENTS', ctx);
  for (const p of PROVIDERS) {
    for (const id of p.agents) {
      const a = AGENTS.find((x) => x.id === id);
      assert.ok(a, `matrix agent ${id} exists in agents.js`);
      assert.equal(new URL(a.page).origin, new URL(p.page).origin, `${id} page origin`);
    }
    assert.ok(p.sources.every((s) => s.verified !== 'live-pilot'));
  }
  assert.ok(FORBIDDEN_DATA.length >= 6);
  assert.deepEqual(validateMatrix([{ ...PROVIDERS[0], sources: [{ kind: 'official-api', verified: 'live-pilot', evidence: 'x' }] }]).length, 1);
});

// ---------------------------------------------------------------- packaging

test('lab is excluded from the extension package and unreachable from shipping code', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const ignore = pkg.scripts.build.split('--ignore-files')[1].trim().split(/\s+/);
  assert.ok(ignore.includes('scripts'), 'web-ext build ignores scripts/');
  assert.ok(ignore.includes('docs'), 'web-ext build ignores docs/');
  assert.ok(!pkg.scripts.test.includes('experiments'), 'release `npm test` does not depend on the lab');
  const manifest = readFileSync(resolve(root, 'manifest.json'), 'utf8');
  assert.ok(!/experiments|collection-lab|cawlab/.test(manifest));
  for (const f of readdirSync(root).filter((n) => /\.(js|html|json)$/.test(n))) {
    const src = readFileSync(resolve(root, f), 'utf8');
    assert.ok(!/experiments\/|collection-lab|cawlab/.test(src), `${f} must not reference the lab`);
  }
});

test('built zip (if present) contains no lab or scripts files', (t) => {
  const dist = resolve(root, 'dist');
  const candidates = existsSync(dist) ? readdirSync(dist).filter((n) => n.endsWith('.zip')) : [];
  if (!candidates.length) return t.skip('no dist zip; run `npm run build` first');
  for (const name of candidates) {
    const list = execFileSync('unzip', ['-Z1', resolve(root, 'dist', name)], { encoding: 'utf8' });
    assert.ok(!/^scripts\//m.test(list), `${name} contains scripts/`);
    assert.ok(!/collection-lab|experiments/.test(list), `${name} contains lab files`);
    assert.ok(/^manifest\.json$/m.test(list), `${name} looks like an extension package`);
  }
});
