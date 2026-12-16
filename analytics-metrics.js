// Usage Analytics — statistics and rule-based insights (pure functions).
//
// One place computes every number the dashboard shows, so the cards, charts
// and insights can never disagree. Nothing here touches storage or the DOM.
// Days and hours are bucketed in the viewer's local time zone.
//
// Vocabulary
//   run       a stretch of samples that all read the same remaining %
//             ({ t0, t1, n, pct, resetAt, prec, quality, seg, brk })
//   interval  the step between two neighbouring samples. Only a *comparable*
//             interval (kind 'ok') contributes to confirmed statistics.
//   cycle     one quota period, recognised by its reset time. A stretch with
//             no reset information is an *unidentified* cycle: it can show
//             that 0% was seen, but is never counted as "a cycle".
//   pp        percentage points of quota. 80% → 60% is a 20 pp decrease; it is
//             not 20 tokens, 20 requests or 20% more work.

function taLocalDayStart(t) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function taAddDays(dayStart, n) {
  const d = new Date(dayStart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}

function taLocalHourStart(t) {
  const d = new Date(t);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

// Samples arrive in time order, so consecutive lookups nearly always land in
// the same local day and hour. Remembering the last answer avoids building
// Date objects for every one of a few hundred thousand intervals.
function taMakeClock() {
  let ds = 0;
  let de = -1;
  let hs = 0;
  let he = -1;
  let hh = 0;
  return {
    day(t) {
      if (t >= ds && t < de) return ds;
      ds = taLocalDayStart(t);
      de = taAddDays(ds, 1);
      return ds;
    },
    hour(t) {
      if (t >= hs && t < he) return hs;
      hs = taLocalHourStart(t);
      he = hs + TA_HOUR;
      hh = new Date(hs).getHours();
      return hs;
    },
    hourOfDay(t) { this.hour(t); return hh; },
  };
}

// First index whose item[key] is >= value (items sorted by key).
function taLowerBound(items, key, value) {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid][key] < value) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// Monday = 0 … Sunday = 6.
function taWeekday(t) {
  return (new Date(t).getDay() + 6) % 7;
}

// The last `days` local calendar days, today included (today is partial).
function analyticsRange(days, now) {
  const todayStart = taLocalDayStart(now);
  const list = [];
  for (let i = days - 1; i >= 0; i--) list.push(taAddDays(todayStart, -i));
  return { days, from: list[0], to: now, todayStart, dayStarts: list };
}

// ---- Structural pass: cycles and intervals over the whole loaded history ----

// runs:  one window's runs in time order (as returned by the store)
// opts:  { def, fails, cfg }
//   def    window definition (analyticsWindowDef) or null for unknown windows
//   fails  sorted timestamps of failed captures for this agent
function analyticsAnalyze(runs, opts) {
  const cfg = (opts && opts.cfg) || ANALYTICS_CFG;
  const def = (opts && opts.def) || null;
  const fails = (opts && opts.fails) || [];
  const slack = cfg.resetSlackMs;
  const cycles = [];
  const cycleOf = new Array(runs.length);
  let cur = null;

  function startCycle(r, why) {
    cur = {
      idx: cycles.length,
      seg: r.seg,
      identified: r.resetAt != null,
      resetAt: r.resetAt,
      prec: r.prec,
      quality: r.resetAt != null ? r.quality : 'unknown',
      startedBy: why,
      firstT: r.t0,
      lastT: r.t1,
      firstPct: r.pct,
      lastPct: r.pct,
      minPct: r.pct,
      zeroAt: r.pct === 0 ? r.t0 : null,
      anomaly: false,
      samples: r.n,
    };
    cycles.push(cur);
  }

  function extendCycle(r) {
    if (r.resetAt != null) {
      if (cur.resetAt == null) {
        cur.identified = true;
        cur.resetAt = r.resetAt; cur.prec = r.prec; cur.quality = r.quality;
      } else if (r.prec < cur.prec || (r.prec === cur.prec && r.quality !== 'confirmed' && r.resetAt > cur.resetAt)) {
        // Countdown text narrows as the reset approaches; keep the sharpest.
        cur.resetAt = r.resetAt; cur.prec = r.prec; cur.quality = r.quality;
      }
    }
    cur.lastT = r.t1;
    cur.lastPct = r.pct;
    if (r.pct < cur.minPct) cur.minPct = r.pct;
    if (r.pct === 0 && cur.zeroAt == null) cur.zeroAt = r.t0;
    cur.samples += r.n;
  }

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    let same = false;
    let why = 'first';
    if (cur) {
      if (r.seg !== cur.seg) why = 'segment';
      else {
        const rise = r.pct > cur.lastPct + cfg.riseTolPp;
        if (r.resetAt != null && cur.resetAt != null) {
          same = analyticsSameReset(cur.resetAt, cur.prec, r.resetAt, r.prec, cfg);
          why = 'reset';
          // Same announced reset, yet the quota went up: something we cannot
          // explain (plan change, correction…). Keep the cycle, distrust it.
          if (same && rise) cur.anomaly = true;
        } else if (r.resetAt != null) {
          // Reset text appeared where there was none (e.g. an idle 5-hour
          // window that just started). If the earlier stretch fits inside the
          // window it is the same cycle. If it is older than the window can
          // be, the cycle is counted from here ('adopt') — but nothing says a
          // reset happened between the two readings, so they stay comparable.
          const periodOk = !def || !def.periodMs || cur.firstT >= r.resetAt - def.periodMs - (r.prec || 0) - slack;
          same = !rise && periodOk;
          why = rise ? 'rise' : 'adopt';
        } else if (cur.resetAt != null) {
          // Reset text disappeared. After the announced reset it is a new
          // period; before it, a rise is unexplained.
          const afterEarliest = r.t0 >= cur.resetAt - slack;
          const afterLatest = r.t0 >= cur.resetAt + (cur.prec || 0) + slack;
          if (afterLatest || (afterEarliest && rise)) why = 'reset';
          else if (rise) { why = 'rise'; cur.anomaly = true; } else same = true;
        } else {
          same = !rise;
          why = 'rise';
        }
      }
    }
    if (!cur || !same) startCycle(r, why); else extendCycle(r);
    cycleOf[i] = cur.idx;
  }

  // Intervals. chainMin is the lowest reading seen along the current
  // comparable chain: decreases are measured against it so a one-point
  // rounding wobble (80 → 81 → 80) is not counted as usage.
  const intervals = [];
  // links[i]: the step that arrives at run i (null for the first run).
  const links = new Array(runs.length).fill(null);
  let chainMin = null;
  let fp = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (i === 0) chainMin = r.pct;
    else {
      const p = runs[i - 1];
      let kind = 'ok';
      const sameCycle = cycleOf[i] === cycleOf[i - 1];
      if (r.seg !== p.seg) kind = 'segment';
      else if (r.brk) kind = 'pause';
      else if (!sameCycle && cycles[cycleOf[i]].startedBy !== 'adopt') kind = cycles[cycleOf[i]].startedBy === 'rise' ? 'rise' : 'reset';
      else if (r.pct > p.pct + cfg.riseTolPp) kind = 'rise';
      else if (r.t0 - p.t1 > cfg.maxGapMs) kind = 'gap';
      else {
        while (fp < fails.length && fails[fp] <= p.t1) fp++;
        if (fp < fails.length && fails[fp] < r.t0) kind = 'failure';
      }
      const iv = { a: p.t1, b: r.t0, from: p.pct, to: r.pct, kind, dec: 0, unconfirmed: 0, cycle: cycleOf[i] };
      if (kind === 'ok') {
        iv.dec = Math.max(0, chainMin - r.pct);
        chainMin = Math.min(chainMin, r.pct);
      } else if (kind === 'gap' || kind === 'failure') {
        // Same cycle, no rise: the net drop is real, but when it happened is
        // unknown. Reported separately, never as a confirmed figure.
        iv.unconfirmed = Math.max(0, chainMin - r.pct);
        chainMin = Math.min(chainMin, r.pct);
      } else chainMin = r.pct;
      intervals.push(iv);
      links[i] = iv;
    }
    if (r.t1 > r.t0) intervals.push({ a: r.t0, b: r.t1, from: r.pct, to: r.pct, kind: 'ok', dec: 0, unconfirmed: 0, cycle: cycleOf[i], flat: true });
  }
  return { runs, cycles, cycleOf, intervals, links, def };
}

// ---- Range summary -------------------------------------------------------

function taCycleUtil(c, def, now, cfg) {
  if (!c.identified) return { eligible: false, why: 'no_reset_info' };
  const resetEnd = c.resetAt + (c.prec || 0);
  if (resetEnd > now) return { eligible: false, why: 'in_progress' };
  if (!def || !def.fullReset) return { eligible: false, why: 'window_unknown' };
  if (c.anomaly) return { eligible: false, why: 'unexplained_rise' };
  const gap = resetEnd - c.lastT;
  if (c.lastPct !== 0 && gap > cfg.endGapMs) return { eligible: false, why: 'not_seen_near_reset', gapMs: gap };
  return {
    eligible: true,
    usedPct: 100 - c.lastPct,
    unusedPct: c.lastPct,
    // 0% seen means fully used, whatever the timing. Otherwise the figure is
    // what had been used when last seen — a lower bound.
    exact: c.lastPct === 0,
    tight: c.lastPct === 0 || gap <= cfg.tightEndGapMs,
    gapMs: Math.max(0, gap),
    lastSeenAt: c.lastT,
  };
}

// analysis: result of analyticsAnalyze. range: result of analyticsRange.
function analyticsSummarize(analysis, range, now, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const { runs, cycles, intervals, def } = analysis;
  const from = range.from;
  const to = range.to;
  const dayIndex = {};
  const daily = range.dayStarts.map((t, i) => {
    dayIndex[t] = i;
    return { t, confirmed: 0, unconfirmed: 0, coverMs: 0, samples: 0, partial: t === range.todayStart };
  });
  const clock = taMakeClock();
  const dayOf = (t) => {
    const i = dayIndex[clock.day(t)];
    return i == null ? null : daily[i];
  };
  const straddle = { confirmed: 0, unconfirmed: 0, count: 0 };
  // Keyed by the hour's start time; every cell knows its local day and hour.
  const hourCells = {};
  const cell = (hourStart) => hourCells[hourStart] || (hourCells[hourStart] = {
    day: clock.day(hourStart), hour: clock.hourOfDay(hourStart), coverMs: 0, active: false, amb: false, pp: 0, ppAmb: 0,
  });

  // Intervals are in time order and at most one day long (a run never spans a
  // UTC day), so everything relevant starts within a day and a bit of `from`.
  for (let i = taLowerBound(intervals, 'a', from - 2 * TA_DAY); i < intervals.length; i++) {
    const iv = intervals[i];
    if (iv.a > to) break;
    if (iv.b < from) continue;
    const dayA = clock.day(iv.a);
    const dayB = clock.day(iv.b);
    if (iv.kind === 'gap' || iv.kind === 'failure') {
      if (iv.unconfirmed > 0 && iv.a >= from) {
        if (dayA === dayB) { const d = dayOf(iv.a); if (d) d.unconfirmed += iv.unconfirmed; } else { straddle.unconfirmed += iv.unconfirmed; straddle.count += 1; }
      }
      continue;
    }
    if (iv.kind !== 'ok') continue;
    // Daily totals. A step that crosses midnight is not pinned on either day.
    if (dayA === dayB) {
      const d = dayOf(iv.a);
      if (d) { d.confirmed += iv.dec; d.coverMs += iv.b - iv.a; }
    } else {
      for (let ds = dayA; ds <= dayB; ds = taAddDays(ds, 1)) {
        const d = dayIndex[ds] == null ? null : daily[dayIndex[ds]];
        if (d) d.coverMs += Math.max(0, Math.min(iv.b, taAddDays(ds, 1)) - Math.max(iv.a, ds));
      }
      if (iv.dec > 0 && iv.a >= from) { straddle.confirmed += iv.dec; straddle.count += 1; }
    }
    // Hour cells. A step inside one clock hour belongs to it. A step across
    // hours touches each hour it meaningfully overlaps; a decrease there is
    // "ambiguous" — seen, but not pinned to one hour.
    if (iv.b <= iv.a) continue;
    const lastHour = clock.hour(iv.b - 1);
    const firstHour = clock.hour(iv.a);
    if (firstHour === lastHour) {
      if (firstHour >= from && firstHour <= to) {
        const c = cell(firstHour);
        c.coverMs += iv.b - iv.a;
        if (iv.dec > 0) { c.active = true; c.pp += iv.dec; }
      }
    } else {
      const minOverlap = Math.min(cfg.heatMinOverlapMs, (iv.b - iv.a) / 2);
      for (let h = firstHour; h <= lastHour; h += TA_HOUR) {
        const overlap = Math.min(iv.b, h + TA_HOUR) - Math.max(iv.a, h);
        if (overlap < minOverlap || h < from || h > to) continue;
        const c = cell(h);
        c.coverMs += overlap;
        if (iv.dec > 0) { c.amb = true; c.ppAmb += iv.dec; }
      }
    }
  }
  for (let i = taLowerBound(runs, 't0', from - 2 * TA_DAY); i < runs.length; i++) {
    const r = runs[i];
    if (r.t0 > to) break;
    if (r.t1 < from) continue;
    const d = dayOf(r.t0);
    if (d) d.samples += r.n;
  }

  // Cycles touching the range.
  const cyclesInRange = [];
  let zeroCycles = 0;
  let identifiedCycles = 0;
  let zeroUnidentified = false;
  let lastZeroAt = null;
  const util = { cycles: 0, sumUsed: 0, tight: 0, exact: 0, list: [] };
  for (let i = 0; i < cycles.length; i++) {
    const c = cycles[i];
    if (c.lastT < from || c.firstT > to) continue;
    const u = taCycleUtil(c, def, now, cfg);
    cyclesInRange.push({ cycle: c, util: u });
    const zeroInRange = c.zeroAt != null && c.zeroAt <= to;
    if (c.identified) {
      identifiedCycles += 1;
      if (zeroInRange) zeroCycles += 1;
    } else if (zeroInRange && c.zeroAt >= from) zeroUnidentified = true;
    if (zeroInRange && (lastZeroAt == null || c.zeroAt > lastZeroAt)) lastZeroAt = c.zeroAt;
    if (u.eligible) {
      util.cycles += 1;
      util.sumUsed += u.usedPct;
      if (u.tight) util.tight += 1;
      if (u.exact) util.exact += 1;
      util.list.push({ resetAt: c.resetAt, usedPct: u.usedPct, tight: u.tight, exact: u.exact, lastSeenAt: u.lastSeenAt, gapMs: u.gapMs });
    }
  }
  util.avgUsed = util.cycles ? util.sumUsed / util.cycles : null;
  util.avgUnused = util.cycles ? 100 - util.avgUsed : null;

  let coveredDays = 0;
  let activeDays = 0;
  let sampleDays = 0;
  let confirmed = 0;
  let unconfirmed = 0;
  daily.forEach((d) => {
    if (d.coverMs > 0) coveredDays += 1;
    if (d.confirmed > 0) activeDays += 1;
    if (d.samples > 0) sampleDays += 1;
    confirmed += d.confirmed;
    unconfirmed += d.unconfirmed;
  });

  const lastRun = runs.length ? runs[runs.length - 1] : null;
  const latest = lastRun ? {
    pct: lastRun.pct, t: lastRun.t1, resetAt: lastRun.resetAt, quality: lastRun.quality,
    stale: now - lastRun.t1 > cfg.staleMs,
  } : null;
  const firstT = runs.length ? runs[0].t0 : null;

  // Coverage tiers describe how much was watched, not how accurate it is.
  let quality = 'none';
  if (runs.length) {
    const share = coveredDays / range.days;
    if (coveredDays >= 2 && share >= 0.7) quality = 'good';
    else if (coveredDays >= 2) quality = 'limited';
    else quality = 'insufficient';
  }

  return {
    range,
    daily,
    straddle,
    hourCells,
    cycles: cyclesInRange,
    zero: { cycles: zeroCycles, identified: identifiedCycles, unidentifiedSeen: zeroUnidentified, lastAt: lastZeroAt },
    util,
    totals: { confirmedPp: confirmed, unconfirmedPp: unconfirmed },
    coverage: { coveredDays, activeDays, sampleDays, rangeDays: range.days },
    latest,
    firstT,
    quality,
  };
}

// Weekday × hour grid from per-day hour cells. Each calendar day contributes
// at most one yes/no per hour, so a day that was refreshed twenty times weighs
// exactly as much as a day that was refreshed twice.
function analyticsHeatGrid(hourCellsList, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const merged = {};
  hourCellsList.forEach((cells) => {
    Object.keys(cells).forEach((k) => {
      const c = cells[k];
      const m = merged[k] || (merged[k] = { day: c.day, hour: c.hour, covered: false, active: false, amb: false, pp: 0, ppAmb: 0 });
      if (c.coverMs > 0 || c.active || c.amb) m.covered = true;
      if (c.active) m.active = true;
      if (c.amb) m.amb = true;
      m.pp += c.pp;
      m.ppAmb += c.ppAmb;
    });
  });
  const grid = [];
  for (let w = 0; w < 7; w++) {
    const row = [];
    for (let h = 0; h < 24; h++) row.push({ weekday: w, hour: h, coveredDays: 0, activeDays: 0, ambOnlyDays: 0, pp: 0, ppAmb: 0, ratio: null, lowSample: false });
    grid.push(row);
  }
  let maxRatio = 0;
  Object.keys(merged).forEach((k) => {
    const m = merged[k];
    if (!m.covered) return;
    const g = grid[taWeekday(m.day)][m.hour];
    g.coveredDays += 1;
    if (m.active || m.amb) g.activeDays += 1;
    if (m.amb && !m.active) g.ambOnlyDays += 1;
    g.pp += m.pp;
    g.ppAmb += m.ppAmb;
  });
  let coveredCells = 0;
  for (let w = 0; w < 7; w++) {
    for (let h = 0; h < 24; h++) {
      const g = grid[w][h];
      if (!g.coveredDays) continue;
      coveredCells += 1;
      g.ratio = g.activeDays / g.coveredDays;
      g.lowSample = g.coveredDays < cfg.lowSampleDays;
      if (g.ratio > maxRatio) maxRatio = g.ratio;
    }
  }
  return { grid, coveredCells, maxRatio, multi: hourCellsList.length > 1 };
}

// Last N complete local days versus the N before. Today is excluded because a
// partial day cannot be compared with complete ones.
function analyticsCompare(analysis, now, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const n = cfg.compareDays;
  const wide = analyticsRange(2 * n + 1, now);
  const s = analyticsSummarize(analysis, wide, now, cfg);
  const prev = s.daily.slice(0, n);
  const recent = s.daily.slice(n, 2 * n);
  const sum = (list, key) => list.reduce((acc, d) => acc + d[key], 0);
  const covered = (list) => list.filter((d) => d.coverMs > 0).length;
  const out = {
    days: n,
    recentPp: sum(recent, 'confirmed'),
    prevPp: sum(prev, 'confirmed'),
    recentCovered: covered(recent),
    prevCovered: covered(prev),
    ok: false,
    why: null,
    changePct: null,
  };
  const segs = {};
  analysis.runs.forEach((r) => { if (r.t1 >= wide.from && r.t0 < wide.todayStart) segs[r.seg] = true; });
  if (Object.keys(segs).length > 1) out.why = 'tracking_period_changed';
  else if (out.recentCovered < cfg.compareMinCoveredDays || out.prevCovered < cfg.compareMinCoveredDays) out.why = 'not_enough_days';
  else if (out.prevPp < cfg.compareMinBasePp) out.why = 'baseline_too_small';
  else {
    out.ok = true;
    out.changePct = (out.recentPp - out.prevPp) / out.prevPp * 100;
  }
  return out;
}

// ---- Whole-dashboard model ----------------------------------------------

// data:  what the store's query() returned
// opts:  { now, rangeDays, agents: [{id}], cfg }
function analyticsBuildModel(data, opts) {
  const cfg = (opts && opts.cfg) || ANALYTICS_CFG;
  const now = opts.now;
  const range = analyticsRange(opts.rangeDays, now);
  const order = (opts.agents || []).map((a) => a.id);
  const series = [];
  Object.keys(data.series || {}).forEach((id) => {
    const s = data.series[id];
    const def = analyticsWindowDef(s.agentId, s.limitKey);
    const fails = ((data.events && data.events[s.agentId]) || [])
      .filter((e) => e.type === 'fail' || e.type === 'missing').map((e) => e.t);
    const analysis = analyticsAnalyze(s.runs, { def, fails, cfg });
    const summary = analyticsSummarize(analysis, range, now, cfg);
    series.push({
      id, agentId: s.agentId, limitKey: s.limitKey, def, known: !!def, primary: !!(def && def.primary),
      analysis, summary, compare: analyticsCompare(analysis, now, cfg),
    });
  });
  const rank = (s) => {
    const a = order.indexOf(s.agentId);
    const defs = analyticsWindowDefs(s.agentId) || [];
    const w = defs.findIndex((d) => d.key === s.limitKey);
    return (a < 0 ? 999 : a) * 100 + (w < 0 ? 50 : w);
  };
  series.sort((x, y) => rank(x) - rank(y) || (x.id < y.id ? -1 : 1));

  // Failures in range, per agent, for the "could not read" state.
  const failures = {};
  Object.keys(data.events || {}).forEach((agentId) => {
    const list = data.events[agentId].filter((e) => e.t >= range.from && e.t <= now && (e.type === 'fail' || e.type === 'missing'));
    if (list.length) failures[agentId] = { count: list.length, last: list[list.length - 1] };
  });

  let firstT = null;
  let lastT = null;
  let coveredAny = 0;
  const dayCovered = range.dayStarts.map(() => false);
  series.forEach((s) => {
    if (s.summary.firstT != null && (firstT == null || s.summary.firstT < firstT)) firstT = s.summary.firstT;
    if (s.summary.latest && (lastT == null || s.summary.latest.t > lastT)) lastT = s.summary.latest.t;
    s.summary.daily.forEach((d, i) => { if (d.coverMs > 0) dayCovered[i] = true; });
  });
  dayCovered.forEach((v) => { if (v) coveredAny += 1; });

  const model = {
    now, range, series, failures,
    overview: {
      firstT, lastT, coveredDays: coveredAny, rangeDays: range.days,
      stale: lastT != null && now - lastT > cfg.staleMs,
      samples: data.sampleCount || 0,
    },
  };
  model.insights = analyticsInsights(model, cfg);
  return model;
}

// ---- Insights -------------------------------------------------------------
//
// Plain rules over the numbers above — no model, no network. Each insight
// names the series it came from and the evidence behind it, and is only
// produced when the evidence clears a stated bar. Ordered most useful first.

function analyticsInsights(model, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const out = [];
  const series = model.series;
  const known = series.filter((s) => s.known);

  // 1. Running out: 0% seen in identified cycles.
  known.filter((s) => s.summary.zero.cycles > 0)
    .sort((a, b) => b.summary.zero.cycles / b.summary.zero.identified - a.summary.zero.cycles / a.summary.zero.identified
      || b.summary.zero.cycles - a.summary.zero.cycles)
    .slice(0, 2)
    .forEach((s) => {
      out.push({
        kind: 'exhausted', tone: 'bad', series: s.id, weight: 90 + Math.min(9, s.summary.zero.cycles),
        vars: { hit: s.summary.zero.cycles, total: s.summary.zero.identified, lastAt: s.summary.zero.lastAt },
      });
    });

  // 2. One quota empty while another still had plenty (primary windows).
  const zeroTimes = [];
  known.forEach((s) => {
    s.analysis.cycles.forEach((c) => {
      if (c.identified && c.zeroAt != null && c.zeroAt >= model.range.from && c.zeroAt <= model.now) zeroTimes.push({ s, t: c.zeroAt });
    });
  });
  const spare = {};
  zeroTimes.forEach((z) => {
    known.forEach((o) => {
      if (!o.primary || o.agentId === z.s.agentId) return;
      const near = taNearestRun(o.analysis.runs, z.t, cfg.maxGapMs);
      if (!near || near.pct < cfg.spareMinPct) return;
      const k = z.s.id + '>' + o.id;
      const e = spare[k] || (spare[k] = { a: z.s, b: o, times: 0, minPct: 100 });
      e.times += 1;
      if (near.pct < e.minPct) e.minPct = near.pct;
    });
  });
  Object.keys(spare).map((k) => spare[k]).sort((x, y) => y.times - x.times || y.minPct - x.minPct).slice(0, 1).forEach((e) => {
    out.push({
      kind: 'spare', tone: 'info', series: e.a.id, other: e.b.id, weight: 80 + Math.min(9, e.times),
      vars: { times: e.times, minPct: Math.round(e.minPct) },
    });
  });

  // 3. Week-over-week change (complete days only).
  known.filter((s) => s.compare.ok && Math.abs(s.compare.changePct) >= cfg.compareMinChangePct)
    .sort((a, b) => Math.abs(b.compare.changePct) - Math.abs(a.compare.changePct))
    .slice(0, 1)
    .forEach((s) => {
      out.push({
        kind: s.compare.changePct > 0 ? 'trend_up' : 'trend_down', tone: 'info', series: s.id, weight: 70,
        vars: { pct: Math.round(Math.abs(s.compare.changePct)), recent: Math.round(s.compare.recentPp), prev: Math.round(s.compare.prevPp), days: s.compare.days },
      });
    });

  // 4. Left unused: several finished cycles that all ended with most of the
  //    quota still there. Needs cycles seen close to their reset, or long
  //    windows where the last hour cannot change the picture much.
  known.forEach((s) => {
    const u = s.summary.util;
    const longWindow = s.def && s.def.periodMs && s.def.periodMs >= TA_DAY;
    const trusted = longWindow ? u.cycles : u.tight;
    if (trusted < cfg.underuseMinCycles || u.avgUsed == null || u.avgUsed > cfg.underuseMaxPct) return;
    if (!longWindow && u.tight < u.cycles) return;
    out.push({
      kind: 'underused', tone: 'info', series: s.id, weight: 60 + Math.round((cfg.underuseMaxPct - u.avgUsed) / 5),
      vars: { cycles: u.cycles, avgUsed: Math.round(u.avgUsed), avgUnused: Math.round(u.avgUnused) },
    });
  });

  // 5. When usage tends to show up (needs enough observed days per slot).
  const grid = analyticsHeatGrid(known.filter((s) => s.primary).map((s) => s.summary.hourCells), cfg);
  let best = null;
  for (let h = 0; h < 24; h++) {
    let covered = 0;
    let active = 0;
    for (let w = 0; w < 7; w++) { covered += grid.grid[w][h].coveredDays; active += grid.grid[w][h].activeDays; }
    if (covered < Math.max(cfg.lowSampleDays, 4)) continue;
    const ratio = active / covered;
    if (ratio >= 0.5 && (!best || ratio > best.ratio || (ratio === best.ratio && covered > best.covered))) best = { hour: h, ratio, covered, active };
  }
  if (best) {
    out.push({
      kind: 'peak', tone: 'info', series: null, weight: 40,
      vars: { hour: best.hour, active: best.active, covered: best.covered },
    });
  }

  // 6. Honest about gaps: these always surface, because every other number
  //    on the page depends on them.
  const o = model.overview;
  if (o.firstT != null && o.stale) {
    out.push({ kind: 'stale', tone: 'warn', series: null, weight: 100, vars: { lastAt: o.lastT } });
  } else if (o.firstT != null && o.coveredDays < Math.min(o.rangeDays, taDaysSince(o.firstT, model.now)) - 1) {
    out.push({
      kind: 'coverage', tone: 'warn', series: null, weight: 55,
      vars: { covered: o.coveredDays, days: Math.min(o.rangeDays, taDaysSince(o.firstT, model.now)) },
    });
  }
  out.sort((a, b) => b.weight - a.weight);
  return out;
}

// Local calendar days from the day of `t` to today, inclusive.
function taDaysSince(t, now) {
  return Math.round((taLocalDayStart(now) - taLocalDayStart(t)) / TA_DAY) + 1;
}

// The run observed closest to time t, within maxGap; null if none.
function taNearestRun(runs, t, maxGap) {
  let lo = 0;
  let hi = runs.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (runs[mid].t0 <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  let best = null;
  let bestGap = Infinity;
  [at, at + 1].forEach((i) => {
    if (i < 0 || i >= runs.length) return;
    const r = runs[i];
    const gap = t >= r.t0 && t <= r.t1 ? 0 : Math.min(Math.abs(t - r.t0), Math.abs(t - r.t1));
    if (gap <= maxGap && gap < bestGap) { best = r; bestGap = gap; }
  });
  return best;
}

// ---- Export ---------------------------------------------------------------

// Whitelisted fields only: ids, timestamps, percentages, reset info. No page
// text, URLs, account details or diagnostics ever enter this file.
function analyticsExportRows(data) {
  const rows = [];
  Object.keys(data.series || {}).sort().forEach((id) => {
    const s = data.series[id];
    s.runs.forEach((r) => {
      rows.push({
        agent_id: s.agentId,
        limit_key: s.limitKey,
        first_observed_at: new Date(r.t0).toISOString(),
        last_observed_at: new Date(r.t1).toISOString(),
        samples: r.n,
        remaining_pct: r.pct,
        reset_at: r.resetAt == null ? '' : new Date(r.resetAt).toISOString(),
        reset_quality: r.quality,
        reset_precision_ms: r.prec == null ? '' : r.prec,
        tracking_period: r.seg,
        resumed_here: r.brk ? 1 : 0,
        source: r.src,
      });
    });
  });
  return rows;
}

const ANALYTICS_EXPORT_COLUMNS = [
  'agent_id', 'limit_key', 'first_observed_at', 'last_observed_at', 'samples', 'remaining_pct',
  'reset_at', 'reset_quality', 'reset_precision_ms', 'tracking_period', 'resumed_here', 'source',
];

function analyticsExportJson(data, meta) {
  const m = meta || {};
  const failures = [];
  Object.keys(data.events || {}).sort().forEach((agentId) => {
    data.events[agentId].forEach((e) => failures.push({ agent_id: agentId, at: new Date(e.t).toISOString(), type: e.type, reason: e.code }));
  });
  return JSON.stringify({
    format: 'token-police-analytics',
    schema_version: ANALYTICS_SCHEMA,
    exported_at: new Date(m.now == null ? Date.now() : m.now).toISOString(),
    extension_version: m.version || '',
    time_zone: m.timeZone || '',
    demo_data: !!m.demo,
    units: {
      remaining_pct: 'percent of the quota window still available (0-100)',
      timestamps: 'ISO 8601, UTC',
      reset_precision_ms: 'how far off reset_at may be, in milliseconds',
    },
    notes: [
      'Each row is a run: consecutive samples that read the same remaining_pct, from first_observed_at to last_observed_at.',
      'A run is only extended while samples arrive within ' + Math.round(ANALYTICS_CFG.maxGapMs / TA_MIN) + ' minutes of each other.',
      'Quota percentages of different products are not comparable and must not be added together.',
    ],
    observations: analyticsExportRows(data),
    capture_failures: failures,
  }, null, 2);
}

// Spreadsheets run cells that start with = + - @ as formulas. Every value is
// quoted, and anything that could be read as a formula gets a leading quote.
function taCsvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function analyticsExportCsv(data) {
  const rows = analyticsExportRows(data);
  const lines = [ANALYTICS_EXPORT_COLUMNS.map(taCsvCell).join(',')];
  rows.forEach((r) => lines.push(ANALYTICS_EXPORT_COLUMNS.map((c) => taCsvCell(r[c])).join(',')));
  return lines.join('\r\n');
}
