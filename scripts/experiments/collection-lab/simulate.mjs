// Synthetic 48 h comparison of Standard 60 m, transient 15 m and resident
// 15 m collection, mirroring the P1-03 pilot design. All data is generated
// from a seeded PRNG; the output is a model of scheduling behaviour, NOT a
// pilot result and not evidence about any real provider or account.
//
//   node scripts/experiments/collection-lab/simulate.mjs [--json] [--seed N]

import { pathToFileURL } from 'node:url';
import { PROVIDERS } from './capability-matrix.mjs';
import { createCollector } from './collector.mjs';
import { createClock, createKv, createSource, createStore, createTabs } from './fake-env.mjs';
import { compareModes, computeMetrics, evaluateStopRules, freshnessFromTruth } from './metrics.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hidden usage: step decreases at random moments inside "active" hours.
export function makeTruth({ start, hours, seed, windows }) {
  const rnd = mulberry32(seed);
  const changes = [];
  const series = {};
  for (const w of windows) {
    const key = `${w.agentId}/${w.windowKey}`;
    let v = 60 + Math.floor(rnd() * 40);
    const pts = [{ t: start - HOUR, value: v }];
    let t = start;
    while (t < start + hours * HOUR) {
      t += Math.floor((20 + rnd() * 70) * MIN);
      const hourOfDay = Math.floor(((t - start) / HOUR + 8) % 24); // UTC+8 local hour
      if (hourOfDay < 9 || hourOfDay >= 24) continue;
      if (v <= 2) break;
      v = Math.max(0, v - (1 + Math.floor(rnd() * 3)));
      pts.push({ t, value: v });
      changes.push({ agentId: w.agentId, windowKey: w.windowKey, t, value: v });
    }
    series[key] = pts;
  }
  const truth = (agentId, windowKey, t) => {
    const pts = series[`${agentId}/${windowKey}`];
    let v = pts[0].value;
    for (const p of pts) { if (p.t <= t) v = p.value; else break; }
    return v;
  };
  return { truth, changes };
}

export const DEFAULT_SCENARIO = Object.freeze({
  hours: 48,
  seed: 20261221,
  // Local 01:00–08:00 on night one (UTC+8) — machine asleep, no alarms.
  sleep: [[17, 24]],
  offline: [[10, 10.5]],
  hooks: [
    { atHour: 33, provider: 'cursor', queue: [{ status: 'http', code: 429, retryAfterMs: 20 * MIN }] },
    { atHour: 30, discardOwned: 'grok' },
    { atHour: 40, provider: 'grok', queue: [{ status: 'failed', reason: 'network' }, { status: 'http', code: 503 }] },
  ],
});

export async function runScenario(config, scenario = DEFAULT_SCENARIO) {
  const clock = createClock();
  const start = clock.now();
  const tabs = createTabs();
  const windows = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.windows]));
  const allWindows = PROVIDERS.flatMap((p) => p.windows);
  const { truth, changes } = makeTruth({ start, hours: scenario.hours, seed: scenario.seed, windows: allWindows });
  const source = createSource({ clock, tabs, windows, truth });
  const store = createStore();
  const session = createKv();
  const local = createKv();
  let isOnline = true;
  const c = createCollector({
    clock, tabs, source, store, session, local,
    random: mulberry32(scenario.seed + 1),
    online: () => isOnline,
    config: { optIn: true, ...config },
  });
  c.start();
  const inRange = (h, ranges) => ranges.some(([a, b]) => h >= a && h < b);
  const fired = new Set();
  for (let m = 0; m < scenario.hours * 60; m++) {
    clock.set(start + m * MIN);
    const h = m / 60;
    scenario.hooks.forEach((hk, i) => {
      if (fired.has(i) || h < hk.atHour) return;
      fired.add(i);
      if (hk.queue) source.queue(hk.provider, ...hk.queue);
      if (hk.discardOwned) {
        const id = c.state()[hk.discardOwned]?.tabId;
        if (id != null) tabs.discard(id);
      }
    });
    if (inRange(h, scenario.sleep)) continue;
    isOnline = !inRange(h, scenario.offline);
    await c.tick();
  }
  const end = start + scenario.hours * HOUR;
  clock.set(end);
  c.stop();
  const observations = store.observations();
  const metrics = computeMetrics({
    events: store.events(), tabStats: tabs.stats, sourceStats: source.stats, storeBytes: store.bytes(), until: end,
  });
  return {
    config,
    metrics,
    freshness: freshnessFromTruth(changes, observations),
    verdicts: evaluateStopRules(metrics),
    openTabsAfterStop: tabs.query().length,
  };
}

export const PILOT_ARMS = Object.freeze({
  standard60: { mode: 'transient', intervalMin: 60 },
  transient15: { mode: 'transient', intervalMin: 15 },
  resident15: { mode: 'resident', intervalMin: 15 },
});

export async function runAll(scenario = DEFAULT_SCENARIO) {
  const out = {};
  for (const [name, cfg] of Object.entries(PILOT_ARMS)) out[name] = await runScenario(cfg, scenario);
  out.comparison = compareModes(out.transient15, out.resident15);
  return out;
}

function fmtMin(ms) { return ms == null ? '—' : `${(ms / MIN).toFixed(1)}m`; }

function report(all) {
  const lines = ['SYNTHETIC MODEL — not a pilot result; no real provider, account or network was used.', ''];
  lines.push('arm          | reads | ok-rate | changes det/total | lag med/p95 | page loads | requests | peak tabs | focus steals | blocked');
  for (const name of Object.keys(PILOT_ARMS)) {
    const r = all[name];
    const ps = Object.values(r.metrics.providers);
    const att = ps.reduce((s, p) => s + p.successes + p.failures, 0);
    const ok = ps.reduce((s, p) => s + p.successes, 0);
    const res = r.metrics.resources;
    const blocked = Object.entries(r.metrics.providers).flatMap(([id, p]) => p.blocked.map((b) => `${id}:${b}`)).join(' ') || '-';
    lines.push([
      name.padEnd(12), String(att).padStart(5), (att ? (ok / att).toFixed(3) : '—').padStart(7),
      `${r.freshness.detected}/${r.freshness.changes}`.padStart(17),
      `${fmtMin(r.freshness.medianLagMs)}/${fmtMin(r.freshness.p95LagMs)}`.padStart(11),
      String(res.tabsCreated + res.tabReloads).padStart(10), String(res.requests).padStart(8),
      String(res.peakOpenTabs).padStart(9), String(res.foregroundSteals).padStart(12), blocked,
    ].join(' | '));
  }
  lines.push('', `resident vs transient (15m): ${all.comparison.recommend} — ${all.comparison.reasons.join('; ')}`);
  lines.push('CPU / RAM / battery: not measurable offline (null). Real costs require the owner-approved P1-03 pilot.');
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const seedIdx = args.indexOf('--seed');
  const scenario = seedIdx >= 0 ? { ...DEFAULT_SCENARIO, seed: Number(args[seedIdx + 1]) } : DEFAULT_SCENARIO;
  const all = await runAll(scenario);
  console.log(args.includes('--json') ? JSON.stringify(all, null, 2) : report(all));
}
