// Coverage/freshness/cost metrics and stop rules for the collection lab.
// Inputs are the collector's event log, stored observations and fake
// resource counters. CPU, RAM, battery and real network cost cannot be
// measured offline; they are reported as null, never estimated.

export const THRESHOLDS = Object.freeze({
  minSuccessRate: 0.95,
  minAttemptsForVerdict: 20,
  maxOwnedTabs: 2,
});

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

export function computeMetrics({ events, tabStats, sourceStats, storeBytes, until }) {
  const providers = [...new Set(events.filter((e) => e.provider).map((e) => e.provider))].sort();
  const out = { providers: {}, resources: null };
  for (const id of providers) {
    const evs = events.filter((e) => e.provider === id);
    const count = (type, reason) => evs.filter((e) => e.type === type && (reason === undefined || e.reason === reason)).length;
    const successes = evs.filter((e) => e.type === 'success');
    const failures = evs.filter((e) => e.type === 'failure');
    const failuresByReason = {};
    failures.forEach((e) => { failuresByReason[e.reason] = (failuresByReason[e.reason] || 0) + 1; });
    const attempts = count('attempt');
    const settled = successes.length + failures.length;
    const gaps = evs.filter((e) => e.type === 'gap');
    const successTimes = successes.map((e) => e.t);
    const intervals = successTimes.slice(1).map((t, i) => t - successTimes[i]).sort((a, b) => a - b);
    const stopEvents = evs.filter((e) => ['paused', 'blocked', 'user_closed'].includes(e.type));
    const stopAt = stopEvents.length ? stopEvents[stopEvents.length - 1].t : null;
    const resumedAfterStop = stopAt != null && evs.some((e) => e.type === 'resumed' && e.t >= stopAt);
    const readsAfterStop = stopAt != null && !resumedAfterStop
      ? evs.filter((e) => e.type === 'attempt' && e.t > stopAt).length
      : 0;
    out.providers[id] = {
      attempts,
      successes: successes.length,
      failures: failures.length,
      failuresByReason,
      // Denominator is settled reads during awake+online eligible windows:
      // sleep gaps and offline skips are excluded rather than counted as failures.
      successRate: settled ? successes.length / settled : null,
      skippedOffline: count('skip', 'offline'),
      skippedInFlight: count('skip', 'in_flight'),
      sleepGaps: gaps.length,
      missedIntervals: gaps.reduce((s, e) => s + (e.missed || 0), 0),
      changedSamples: successes.reduce((s, e) => s + (e.changed || 0), 0),
      equalSamples: successes.reduce((s, e) => s + (e.equal || 0), 0),
      rejectedReadings: successes.reduce((s, e) => s + (e.rejected || 0), 0),
      successIntervalMedianMs: quantile(intervals, 0.5),
      successIntervalP95Ms: quantile(intervals, 0.95),
      tabOpens: count('tab_open'),
      tabReloads: count('tab_reload'),
      blocked: evs.filter((e) => e.type === 'blocked').map((e) => e.reason),
      fellBackToStandard: count('fallback_standard') + count('tab_cap_fallback') > 0,
      readsAfterStop,
      discardedAfterStop: count('discarded_after_stop'),
      lastSuccessAgeMs: successTimes.length && until != null ? until - successTimes[successTimes.length - 1] : null,
    };
  }
  out.resources = {
    tabsCreated: tabStats?.created ?? null,
    tabReloads: tabStats?.reloads ?? null,
    peakOpenTabs: tabStats?.peakOpen ?? null,
    foregroundSteals: tabStats?.foregroundSteals ?? null,
    requests: sourceStats?.requests ?? null,
    storeBytes: storeBytes ?? null,
    cpu: null,
    ramMb: null,
    battery: null,
    note: 'cpu/ram/battery are not measurable in the offline lab; P1-03 must measure them in real Chrome.',
  };
  return out;
}

// Freshness against synthetic ground truth: for each true change, how long
// until a stored observation first reflected it. Only meaningful in the lab,
// where truth is known; a pilot can only measure observed changes.
export function freshnessFromTruth(trueChanges, observations) {
  const lags = [];
  let missed = 0;
  for (const c of trueChanges) {
    const hit = observations.find((o) => o.agentId === c.agentId && o.windowKey === c.windowKey
      && o.observedAt >= c.t && o.pctLeft === c.value);
    if (hit) lags.push(hit.observedAt - c.t); else missed++;
  }
  lags.sort((a, b) => a - b);
  return { changes: trueChanges.length, detected: lags.length, missed, medianLagMs: quantile(lags, 0.5), p95LagMs: quantile(lags, 0.95) };
}

export function evaluateStopRules(metrics, thresholds = THRESHOLDS) {
  const verdicts = [];
  for (const [id, m] of Object.entries(metrics.providers)) {
    if (m.blocked.some((r) => r === 'rate_limited' || r.startsWith('auth_') || r === 'logged_out')) {
      verdicts.push({ provider: id, rule: 'auth_or_rate_limit', verdict: 'stop', detail: m.blocked.join(',') });
    }
    const settled = m.successes + m.failures;
    if (settled < thresholds.minAttemptsForVerdict) {
      verdicts.push({ provider: id, rule: 'success_rate', verdict: 'insufficient_sample', detail: `${settled} settled reads` });
    } else {
      verdicts.push({ provider: id, rule: 'success_rate', verdict: m.successRate >= thresholds.minSuccessRate ? 'pass' : 'fail', detail: m.successRate.toFixed(3) });
    }
    verdicts.push({ provider: id, rule: 'no_reads_after_stop', verdict: m.readsAfterStop === 0 ? 'pass' : 'fail', detail: String(m.readsAfterStop) });
  }
  const r = metrics.resources;
  verdicts.push({ provider: null, rule: 'no_focus_steal', verdict: r.foregroundSteals === 0 ? 'pass' : 'fail', detail: String(r.foregroundSteals) });
  verdicts.push({ provider: null, rule: 'owned_tab_cap', verdict: r.peakOpenTabs <= thresholds.maxOwnedTabs ? 'pass' : 'fail', detail: String(r.peakOpenTabs) });
  return verdicts;
}

// Resident mode is only worth it if it is demonstrably fresher or cheaper
// than transient polling at the same interval; otherwise keep bounded polling.
export function compareModes(transient, resident) {
  const reasons = [];
  const tLag = transient.freshness.medianLagMs;
  const rLag = resident.freshness.medianLagMs;
  const fresher = rLag != null && tLag != null && rLag < tLag * 0.8;
  const moreDetected = resident.freshness.detected > transient.freshness.detected;
  const tLoads = transient.metrics.resources.tabsCreated + transient.metrics.resources.tabReloads;
  const rLoads = resident.metrics.resources.tabsCreated + resident.metrics.resources.tabReloads;
  const cheaperLoads = rLoads < tLoads * 0.5;
  if (fresher) reasons.push('resident median detection lag at least 20% lower');
  if (moreDetected) reasons.push('resident detected more true changes');
  if (cheaperLoads) reasons.push('resident needs under half the page loads');
  if (!fresher && !moreDetected) reasons.push('no freshness gain over transient at the same interval');
  const recommend = (fresher || moreDetected) ? 'resident-candidate'
    : cheaperLoads ? 'resident-candidate-cost-only (needs real CPU/RAM evidence)'
    : 'transient';
  return { recommend, reasons, pageLoads: { transient: tLoads, resident: rLoads } };
}
