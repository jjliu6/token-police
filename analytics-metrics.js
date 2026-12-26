// Usage Analytics — statistics and rule-based insights (pure functions).
//
// One place computes every number the dashboard shows, so the cards, charts
// and insights can never disagree. Nothing here touches storage or the DOM.
// Days and hours are bucketed in the viewer's local time zone.
//
// Vocabulary
//   run       a stretch of readings that agree in every respect
//             ({ t0, t1, n, pct, resetAt, prec, quality, seg, brk, iv, ts… });
//             ts holds the time of every reading in it
//   interval  the step between two neighbouring readings. Only a *comparable*
//             interval (kind 'ok') contributes to confirmed statistics. How
//             far apart two readings may be depends on the auto-check interval
//             that was configured when the later one was taken
//             (analyticsGapLimit).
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
      rev: r.rev,
      lastIv: r.iv,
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
    cur.lastIv = r.iv;
    if (r.rev != null) cur.rev = r.rev;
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
      // The window kept its key but its meaning changed (unit, pool, rules).
      else if (r.rev != null && cur.rev != null && r.rev !== cur.rev) why = 'definition';
      else {
        const rise = r.pct > cur.lastPct + cfg.riseTolPp;
        // A reset the page announced lies between the last reading and this
        // one. An exact time is a hard boundary; a countdown estimate is only
        // certain once its whole precision has passed.
        const boundary = cur.resetAt == null ? null
          : (cur.quality === 'confirmed' ? cur.resetAt : cur.resetAt + (cur.prec || 0));
        if (boundary != null && cur.lastT < boundary && r.t0 >= boundary) why = 'reset';
        else if (r.resetAt != null && cur.resetAt != null) {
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
          // Reset text disappeared before the announced reset. A rise close to
          // an estimated reset is that reset; any other rise is unexplained.
          if (rise && r.t0 >= cur.resetAt - slack) why = 'reset';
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
  // Readings from before the interval was recorded: assume the hourly default.
  const limits = {};
  const limitOf = (r) => {
    const iv = r.iv == null ? 60 : r.iv;
    return limits[iv] || (limits[iv] = analyticsGapLimit(iv, cfg));
  };
  let chainMin = null;
  let fp = 0;
  // Was there a failed read strictly between two times? (Called in time order.)
  const failedBetween = (a, b) => {
    while (fp < fails.length && fails[fp] <= a) fp++;
    return fp < fails.length && fails[fp] < b;
  };
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (i === 0) chainMin = r.pct;
    else {
      const p = runs[i - 1];
      let kind = 'ok';
      const sameCycle = cycleOf[i] === cycleOf[i - 1];
      const startedBy = cycles[cycleOf[i]].startedBy;
      if (r.seg !== p.seg) kind = 'segment';
      else if (r.brk) kind = 'pause';
      else if (!sameCycle && startedBy !== 'adopt') kind = startedBy === 'rise' ? 'rise' : startedBy === 'definition' ? 'definition' : 'reset';
      else if (r.pct > p.pct + cfg.riseTolPp) kind = 'rise';
      else if (r.t0 - p.t1 > limitOf(r)) kind = 'gap';
      else if (failedBetween(p.t1, r.t0)) kind = 'failure';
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
    if (r.t1 <= r.t0) continue;
    // Inside a run the value never changed, but the readings may still be too
    // far apart, or have a failed read between them: that stretch was not
    // watched, and must not count as coverage.
    const flat = (a, b, kind) => intervals.push({ a, b, from: r.pct, to: r.pct, kind, dec: 0, unconfirmed: 0, cycle: cycleOf[i], flat: true });
    if (!r.ts || r.legacy) { flat(r.t0, r.t1, 'ok'); continue; }
    const lim = limitOf(r);
    let start = r.t0;
    let prev = r.t0;
    for (let k = 1; k < r.ts.length; k++) {
      const tk = r.base + r.ts[k];
      const far = tk - prev > lim;
      if (far || failedBetween(prev, tk)) {
        if (prev > start) flat(start, prev, 'ok');
        flat(prev, tk, far ? 'gap' : 'failure');
        start = tk;
      }
      prev = tk;
    }
    if (prev > start) flat(start, prev, 'ok');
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
  // "Near" is one comparable step at the check interval in force at the time.
  const limit = analyticsGapLimit(c.lastIv == null ? 60 : c.lastIv, cfg);
  if (c.lastPct !== 0 && gap > limit) return { eligible: false, why: 'not_seen_near_reset', gapMs: gap, limitMs: limit };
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
  // For the heat map: how long each clock hour was watched (keyed by the
  // hour's start time), and every comparable step that showed a decrease.
  // Which block a step belongs to is decided later, once the block width is
  // known (analyticsHeatGrid).
  const hourCover = new Map();
  const steps = [];
  let coverHour = -1;
  let coverMs = 0;
  const addCover = (h, ms) => {
    if (h === coverHour) { coverMs += ms; return; }
    if (coverHour >= 0) hourCover.set(coverHour, (hourCover.get(coverHour) || 0) + coverMs);
    coverHour = h;
    coverMs = ms;
  };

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
    if (iv.b <= iv.a) continue;
    if (iv.dec > 0 && iv.b > from && iv.a < to) steps.push(iv);
    const lastHour = clock.hour(iv.b - 1);
    for (let h = clock.hour(iv.a); h <= lastHour; h += TA_HOUR) {
      if (h < from || h > to) continue;
      addCover(h, Math.min(iv.b, h + TA_HOUR) - Math.max(iv.a, h));
    }
  }
  addCover(-1, 0);
  for (let i = taLowerBound(runs, 't0', from - 2 * TA_DAY); i < runs.length; i++) {
    const r = runs[i];
    if (r.t0 > to) break;
    if (r.t1 < from) continue;
    // Runs are compressed by UTC day and may span local midnight.
    if (clock.day(r.t0) === clock.day(r.t1)) {
      const d = dayOf(r.t0);
      if (d) d.samples += r.n;
    } else {
      for (const t of taRunTimes(r)) {
        const d = dayOf(t);
        if (d) d.samples++;
      }
    }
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
    heat: { cover: hourCover, steps },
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

// How wide a heat-map block has to be for the data to support it: the typical
// (median) distance between the two readings around a decrease decides.
// Readings 5 minutes apart can place use within an hour; readings an hour
// apart cannot, so the map switches to 3-hour blocks; and so on.
function analyticsHeatBucket(steps, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  if (!steps.length) return { hours: 1, typicalMs: null };
  // A sample of the steps is plenty to find the typical distance.
  const stride = Math.max(1, Math.floor(steps.length / 5000));
  const d = [];
  for (let i = 0; i < steps.length; i += stride) d.push(steps[i].b - steps[i].a);
  d.sort((x, y) => x - y);
  const typical = d[Math.floor(d.length / 2)];
  for (let i = 0; i < cfg.heatBuckets.length; i++) {
    if (typical <= cfg.heatBuckets[i][0]) return { hours: cfg.heatBuckets[i][1], typicalMs: typical };
  }
  return { hours: cfg.heatBucketMax, typicalMs: typical };
}

// Weekday × time-of-day grid. heats: one { cover, steps } per quota (several =
// "any of these quotas"). For every calendar day and block there is one
// verdict, so a day refreshed twenty times weighs as much as a day refreshed
// twice:
//   confirmed  a decrease was seen between two readings that both fall inside
//              the block
//   possible   a decrease was seen in a step that crosses into the block — it
//              happened in this block or a neighbouring one
//   none       the block was watched and nothing fell
//   (no data)  the block was not watched
// Only "confirmed" counts as activity; "possible" is reported beside it.
function analyticsHeatGrid(heats, cfgOverride, forceHours) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const multi = heats.length > 1;
  const allSteps = multi ? [].concat.apply([], heats.map((x) => x.steps)) : (heats.length ? heats[0].steps : []);
  const pick = analyticsHeatBucket(allSteps, cfg);
  const hours = forceHours || pick.hours;
  const blocks = 24 / hours;
  const clock = taMakeClock();
  const cells = [];
  const byDayBlock = new Map();
  const byHour = new Map();
  // The cell (one local day × one block) that a clock hour belongs to.
  const cellOfHour = (hourStart) => {
    let c = byHour.get(hourStart);
    if (c) return c;
    const day = clock.day(hourStart);
    const block = Math.floor(clock.hourOfDay(hourStart) / hours);
    const key = day + block; // days are ≥ 23 h apart in ms, blocks are < 24
    c = byDayBlock.get(key);
    if (!c) { c = { day, block, coverMs: 0, confirmed: false, possible: false, pp: 0, ppPossible: 0 }; byDayBlock.set(key, c); cells.push(c); }
    byHour.set(hourStart, c);
    return c;
  };
  // Watched time: per clock hour, the best-covered quota counts once.
  const cover = multi ? new Map() : (heats.length ? heats[0].cover : new Map());
  if (multi) heats.forEach((x) => x.cover.forEach((ms, h) => { if (!(cover.get(h) >= ms)) cover.set(h, ms); }));
  cover.forEach((ms, h) => { cellOfHour(h).coverMs += ms; });
  for (let i = 0; i < allSteps.length; i++) {
    const st = allSteps[i];
    const firstHour = clock.hour(st.a);
    const lastHour = clock.hour(st.b - 1);
    const first = cellOfHour(firstHour);
    if (firstHour === lastHour || first === cellOfHour(lastHour)) { first.confirmed = true; first.pp += st.dec; continue; }
    const minOverlap = Math.min(cfg.heatMinOverlapMs, (st.b - st.a) / 2);
    const overlap = new Map();
    for (let h = firstHour; h <= lastHour; h += TA_HOUR) {
      const c = cellOfHour(h);
      overlap.set(c, (overlap.get(c) || 0) + Math.min(st.b, h + TA_HOUR) - Math.max(st.a, h));
    }
    overlap.forEach((ms, c) => { if (ms >= minOverlap) { c.possible = true; c.ppPossible += st.dec; } });
  }
  const grid = [];
  for (let w = 0; w < 7; w++) {
    const row = [];
    for (let b = 0; b < blocks; b++) {
      row.push({ weekday: w, block: b, hourFrom: b * hours, hourTo: (b + 1) * hours, coveredDays: 0, activeDays: 0, possibleDays: 0, pp: 0, ppPossible: 0, ratio: null, possibleRatio: null, lowSample: false });
    }
    grid.push(row);
  }
  const minCover = cfg.heatMinCoverShare * hours * TA_HOUR;
  cells.forEach((c) => {
    if (!(c.coverMs >= minCover || c.confirmed || c.possible)) return;
    const g = grid[taWeekday(c.day)][c.block];
    g.coveredDays += 1;
    if (c.confirmed) g.activeDays += 1;
    else if (c.possible) g.possibleDays += 1;
    g.pp += c.pp;
    g.ppPossible += c.ppPossible;
  });
  let coveredCells = 0;
  grid.forEach((row) => row.forEach((g) => {
    if (!g.coveredDays) return;
    coveredCells += 1;
    g.ratio = g.activeDays / g.coveredDays;
    g.possibleRatio = g.possibleDays / g.coveredDays;
    g.lowSample = g.coveredDays < cfg.lowSampleDays;
    // Percentage points of different products are never added together.
    if (multi) { g.pp = null; g.ppPossible = null; }
  }));
  return { grid, hours, blocks, typicalStepMs: pick.typicalMs, coveredCells, multi };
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
  for (let i = taLowerBound(analysis.runs, 't0', wide.from - TA_DAY); i < analysis.runs.length; i++) {
    const r = analysis.runs[i];
    if (r.t0 >= wide.todayStart) break;
    if (r.t1 >= wide.from) segs[r.seg] = true;
  }
  if (Object.keys(segs).length > 1) out.why = 'tracking_period_changed';
  else if (out.recentCovered < cfg.compareMinCoveredDays || out.prevCovered < cfg.compareMinCoveredDays) out.why = 'not_enough_days';
  else if (out.prevPp < cfg.compareMinBasePp) out.why = 'baseline_too_small';
  else {
    out.ok = true;
    out.changePct = (out.recentPp - out.prevPp) / out.prevPp * 100;
  }
  return out;
}

// ---- Tracking periods ----------------------------------------------------
//
// A tracking period is a stretch of one product's readings (all of its quota
// windows together) that share one tracking-period number — the counter in
// analyticsCtl.seg, raised when the account or plan changed. Periods are told
// apart by where the number CHANGES between consecutive readings, never by the
// number alone: if the counter was lost and starts again from 0, the new 0 is
// still a different period from the old 0. Different periods are never
// compared, summed or averaged.

// agentId -> [{ seg, from }], oldest first. `from` is the time of the first
// reading of that period.
function analyticsPeriodStarts(data) {
  const byAgent = {};
  Object.keys((data && data.series) || {}).forEach((id) => {
    const sr = data.series[id];
    (byAgent[sr.agentId] || (byAgent[sr.agentId] = [])).push(sr.runs);
  });
  const out = {};
  Object.keys(byAgent).forEach((agentId) => {
    const lists = byAgent[agentId];
    let first = null;
    let mixed = false;
    let any = false;
    for (let i = 0; i < lists.length && !mixed; i++) {
      const runs = lists[i];
      for (let k = 0; k < runs.length; k++) {
        if (!any) { first = runs[k].seg; any = true; } else if (runs[k].seg !== first) { mixed = true; break; }
      }
    }
    if (!any) return;
    let from = Infinity;
    lists.forEach((runs) => { if (runs.length && runs[0].t0 < from) from = runs[0].t0; });
    if (!mixed) { out[agentId] = [{ seg: first, from }]; return; }
    const all = [].concat.apply([], lists);
    all.sort((a, b) => a.t0 - b.t0);
    const starts = [];
    all.forEach((r) => { if (!starts.length || starts[starts.length - 1].seg !== r.seg) starts.push({ seg: r.seg, from: r.t0 }); });
    out[agentId] = starts;
  });
  return out;
}

// The part of `data` that belongs to each product's CURRENT tracking period,
// and what was left out.
//   ctl (optional) — analyticsCtl. When its counter for a product is ahead of
//   every stored reading, a new period has begun and has no reading yet: that
//   product shows nothing until its first reading, instead of the old account's
//   last numbers.
// A window whose definition revision changed is cut the same way: readings
// under a different definition are not part of the current view.
// Returns { data, periods } with periods[agentId] =
//   { seg, since, pending, startedAt, earlierReadings, earlierUntil, earlierDefinition }
function analyticsScopeToCurrentPeriod(data, ctl) {
  const starts = analyticsPeriodStarts(data);
  const periods = {};
  const series = {};
  let runCount = 0;
  let sampleCount = 0;
  Object.keys(starts).forEach((agentId) => {
    const last = starts[agentId][starts[agentId].length - 1];
    const counter = analyticsCurrentSeg(ctl, agentId);
    const times = ctl && ctl.segTimes ? Number(ctl.segTimes[agentId]) : 0;
    // The counter is ahead of the newest stored period: the new period exists
    // but nothing has been read in it yet. (A counter that is behind means the
    // setting was lost; the stored readings alone decide then.)
    const pending = !!ctl && counter > last.seg;
    periods[agentId] = {
      seg: pending ? counter : last.seg, pending,
      since: pending ? (times > 0 ? times : null) : last.from,
      startedAt: pending ? (times > 0 ? times : null) : (times > 0 && counter === last.seg && times < last.from ? times : last.from),
      earlierReadings: 0, earlierUntil: null, earlierDefinition: 0,
    };
  });
  Object.keys((data && data.series) || {}).forEach((id) => {
    const sr = data.series[id];
    const p = periods[sr.agentId];
    let runs = sr.runs;
    let cut = 0;
    if (p.pending) cut = runs.length;
    else if (starts[sr.agentId].length > 1) cut = taLowerBound(runs, 't0', p.since);
    let earlierN = 0;
    for (let i = 0; i < cut; i++) earlierN += runs[i].n;
    if (cut) {
      const lastOld = runs[cut - 1].t1;
      if (p.earlierUntil == null || lastOld > p.earlierUntil) p.earlierUntil = lastOld;
      p.earlierReadings += earlierN;
      runs = runs.slice(cut);
    }
    // Definition revision: keep only the newest run of unchanged meaning.
    let revCut = 0;
    let curRev = null;
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i].rev;
      if (r == null) continue;
      if (curRev == null) curRev = r; else if (r !== curRev) { revCut = i + 1; break; }
    }
    if (revCut) {
      for (let i = 0; i < revCut; i++) p.earlierDefinition += runs[i].n;
      runs = runs.slice(revCut);
    }
    if (!runs.length) return;
    series[id] = { agentId: sr.agentId, limitKey: sr.limitKey, runs };
    runCount += runs.length;
    runs.forEach((r) => { sampleCount += r.n; });
  });
  const events = {};
  Object.keys((data && data.events) || {}).forEach((agentId) => {
    const list = data.events[agentId];
    const p = periods[agentId];
    if (agentId === '_' || !p) { events[agentId] = list; return; }
    // From the moment the period began; for a period with no reading yet, from
    // the moment it was started (or, failing that, after the last old reading).
    const from = p.startedAt != null ? p.startedAt : (p.earlierUntil != null ? p.earlierUntil + 1 : 0);
    const kept = list.filter((e) => e.t >= from);
    if (kept.length) events[agentId] = kept;
  });
  return { data: { series, events, info: (data && data.info) || null, skipped: (data && data.skipped) || 0, runCount, sampleCount }, periods };
}

// ---- Whole-dashboard model ----------------------------------------------

// data:  what the store's query() returned
// opts:  { now, rangeDays, agents: [{id}], cfg, ctl, period }
//   Only each product's current tracking period (and definition revision) is
//   used, so figures from before an account or plan change are never mixed in;
//   model.periods says what was left out. Older readings stay in the store and
//   the export.
//   ctl: analyticsCtl, so a period that has just begun is not mistaken for the
//   old one.
function analyticsBuildModel(data, opts) {
  const cfg = (opts && opts.cfg) || ANALYTICS_CFG;
  const now = opts.now;
  const scoped = analyticsScopeToCurrentPeriod(data, opts.ctl);
  data = scoped.data;
  const periods = scoped.periods;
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
    now, range, series, failures, periods, events: data.events || {},
    overview: {
      // firstT: the first reading ever recorded, when the store knows it;
      // otherwise the oldest reading in what was loaded for this view.
      firstT: data.info && data.info.firstT != null ? data.info.firstT : firstT,
      lastT, coveredDays: coveredAny, rangeDays: range.days,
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
      const near = taNearestRun(o.analysis.runs, z.t, cfg.gapBaseMs);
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
  //    quota still there. "Used by reset" is a lower bound unless the cycle
  //    was seen right before its reset (or at 0%), so only cycles seen that
  //    closely may support this claim — and all of them must be.
  known.forEach((s) => {
    const u = s.summary.util;
    if (u.cycles < cfg.underuseMinCycles || u.tight < u.cycles) return;
    if (u.avgUsed == null || u.avgUsed > cfg.underuseMaxPct) return;
    out.push({
      kind: 'underused', tone: 'info', series: s.id, weight: 60 + Math.round((cfg.underuseMaxPct - u.avgUsed) / 5),
      vars: { cycles: u.cycles, avgUsed: Math.round(u.avgUsed), avgUnused: Math.round(u.avgUnused) },
    });
  });

  // 5. When use tends to show up. Only confirmed activity counts, at the
  //    block width the readings support, with enough observed days behind it.
  const heat = analyticsHeatGrid(known.filter((s) => s.primary).map((s) => s.summary.heat), cfg);
  let best = null;
  for (let b = 0; b < heat.blocks; b++) {
    let covered = 0;
    let active = 0;
    for (let w = 0; w < 7; w++) { covered += heat.grid[w][b].coveredDays; active += heat.grid[w][b].activeDays; }
    if (covered < Math.max(cfg.lowSampleDays, 4)) continue;
    const ratio = active / covered;
    if (ratio >= 0.5 && (!best || ratio > best.ratio || (ratio === best.ratio && covered > best.covered))) {
      best = { hourFrom: b * heat.hours, hourTo: (b + 1) * heat.hours, ratio, covered, active };
    }
  }
  if (best) {
    out.push({
      kind: 'peak', tone: 'info', series: null, weight: 40,
      vars: { hourFrom: best.hourFrom, hourTo: best.hourTo, active: best.active, covered: best.covered },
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
//
// The export is meant to be read by someone (or some AI) who has never seen
// this code: it carries its own data dictionary, the rules the statistics
// follow, the product definitions, and what is not in it. Only whitelisted
// fields are written — ids, timestamps, percentages, reset info, how a reading
// was taken. No page text, URLs, account details or diagnostics.

// The time of every reading in a run.
function taRunTimes(r) {
  if (r.ts) { const out = new Array(r.ts.length); for (let k = 0; k < r.ts.length; k++) out[k] = r.base + r.ts[k]; return out; }
  return r.t1 > r.t0 ? [r.t0, r.t1] : [r.t0];
}

// The same data, limited to readings and events inside [from, to].
function analyticsClipData(data, from, to) {
  const series = {};
  let sampleCount = 0;
  let runCount = 0;
  Object.keys(data.series || {}).forEach((id) => {
    const src = data.series[id];
    const runs = [];
    src.runs.forEach((r) => {
      if (r.t1 < from || r.t0 > to) return;
      if (r.t0 >= from && r.t1 <= to) { runs.push(r); sampleCount += r.n; return; }
      const times = taRunTimes(r).filter((t) => t >= from && t <= to);
      if (!times.length) return;
      const base = Math.floor(times[0] / TA_DAY) * TA_DAY;
      runs.push(Object.assign({}, r, {
        t0: times[0], t1: times[times.length - 1], n: times.length, base,
        ts: times.length > 1 ? times.map((t) => t - base) : null, legacy: false,
      }));
      sampleCount += times.length;
    });
    if (runs.length) { series[id] = { agentId: src.agentId, limitKey: src.limitKey, runs }; runCount += runs.length; }
  });
  const events = {};
  Object.keys(data.events || {}).forEach((agentId) => {
    const list = data.events[agentId].filter((e) => e.t >= from && e.t <= to);
    if (list.length) events[agentId] = list;
  });
  return { series, events, info: data.info || null, skipped: 0, runCount, sampleCount };
}

const taIso = (t) => new Date(t).toISOString();
function taLocalDate(t) {
  const d = new Date(t);
  const p = (n) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

const ANALYTICS_DICTIONARY = {
  time_semantics: {
    observation_time: 'observed_at: the moment the extension read a number off a product\'s usage page. Exact.',
    event_time: 'capture_events[].at: the moment something happened inside the extension (a read failed, recording was paused…). Exact.',
    inferred_interval: 'Anything derived from two readings (a decrease, a day total, a heat-map block) happened somewhere BETWEEN those two readings. The exact moment is not known.',
    all_timestamps: 'ISO 8601 in UTC. utc_offset_min gives the local clock at the time of the reading; dates in summary.*.daily are local calendar days in time_zone.',
  },
  observations: {
    agent_id: 'Stable id of the tracked product card (see product_definitions).',
    limit_key: 'Stable id of the quota window within that product. Keys starting with x_ are windows the extension saw but has no definition for.',
    remaining_pct: 'Percent of that quota window still available when read (0-100). The only measured quantity.',
    observed_at: 'One timestamp per reading. Several timestamps in one row mean the same value was read again at each of those times.',
    reset_at: 'When the page said this window resets next, or null if it did not say.',
    reset_quality: 'confirmed = the page gave an exact time; estimated = computed from a countdown such as "in 6d 4h"; unknown.',
    reset_precision_ms: 'How far off reset_at may be.',
    source: 'dom = read from the page text; api = read from the data the page itself loads.',
    trigger: 'automatic = background auto-check; manual = the Refresh button; page = the user had the usage page open; unknown = not recorded.',
    expected_interval_min: 'The auto-check interval configured at that moment (0 = off, null = not recorded). It decides how far apart two readings may be and still be compared.',
    utc_offset_min: 'Minutes east of UTC on the device at that moment.',
    tracking_period: 'Counter that goes up when the user starts a new tracking period (new account or plan). Never compare across different values. A period is a stretch of consecutive readings with the same value: if the counter was reset, the same number can come back for a different period, so use summary[].period_index to tell them apart.',
    definition_rev: 'Revision of the window definition in force. Never compare across different values.',
    resumed_here: 'true on the first reading after recording was paused. Never bridge it to the reading before.',
    untimed_readings_between: 'Only on rows from early test builds: readings known to exist between the first and last observed_at whose times were not kept.',
  },
  summary: {
    'daily.confirmed_pp': 'Percentage points of this quota seen to fall between pairs of comparable readings on that local day. Comparable = same cycle, no failed read between, no further apart than rules.max_gap_min_by_interval allows.',
    'daily.unconfirmed_pp': 'A fall seen across a longer gap or a failed read: the net change is real, when it happened is not known.',
    'daily.hours_observed': 'Hours of that day covered by comparable readings. 0 means "not watched", not "not used".',
    'cycles.used_by_reset_pct': '100 minus the last reading before the reset. A LOWER BOUND unless used_is_lower_bound is false.',
    'cycles.note': 'Why a cycle has no used_by_reset_pct, when it has none.',
    'period_index': 'Each summary entry covers ONE tracking period of one quota (1 = oldest in this file) under ONE definition revision (definition_index within the period). Entries of different periods or revisions are separate on purpose and must not be added, averaged or compared as if they were one account or one definition.',
  },
  product_definitions: {
    scope: 'default = limits the product\'s normal activity together with its other default windows; independent = a pool of its own that does not block the default ones; unknown = not confirmed (never guessed).',
    account_coverage: 'shared_documented / shared_plan_dependent = the provider\'s own documentation says one allowance is shared across the surfaces and devices of an account (plan or workspace may matter); unverified = not checked. A shared meter shows aggregate use, never which device or app caused it.',
    coverage_verified: 'not_live_tested = taken from documentation or page structure only, not confirmed on a real signed-in account.',
    raw_amount: 'not_exposed = the pages read here show only a percentage for this window. No token, request or credit amount is stored or derived from it.',
    definition_rev: 'Readings under different revisions are never compared.',
  },
  capture_events: {
    fail: 'A read of that product failed (detail = reason). A gap, never a zero.',
    missing: 'The product section does not exist on the page for this account.',
    pause: 'The user paused recording. Nothing is recorded until resume.',
    resume: 'Recording resumed.',
    period: 'The user started a new tracking period (detail = which products).',
    retention: 'The user changed how long history is kept (detail = days).',
  },
};

const ANALYTICS_LIMITATIONS = [
  'A percentage belongs to one product\'s own quota. Percentages of different products are not comparable and must never be added together.',
  'Percentage points are not tokens, requests, hours worked, productivity or value.',
  'A fall in quota can come from agents running in the background. It is not evidence of when the person was at the keyboard.',
  'No readings does not mean no use. Days and hours without readings are unknown.',
  'Products, models, plans and quota rules change over time. A change in the numbers is not necessarily a change in behaviour.',
  'History starts at the first reading in this file and only exists while the browser was running.',
  'The meter is the account\'s, not this device\'s: a fall can come from another device or app on the same account where the provider shares the allowance. Check product_definitions[].account_coverage.',
  'Readings from before and after an account or plan change belong to different tracking periods; summary entries are split by period and must not be combined.',
  'This file contains no conversation content, prompts, token counts, model names, account details or URLs.',
];

function analyticsExportSummary(data, from, to, now, cfgOverride) {
  const cfg = cfgOverride || ANALYTICS_CFG;
  const days = Math.max(1, Math.round((taLocalDayStart(to) - taLocalDayStart(from)) / TA_DAY) + 1);
  const range = analyticsRange(days, to);
  const starts = analyticsPeriodStarts(data);
  const out = [];
  Object.keys(data.series || {}).sort().forEach((id) => {
    const sr = data.series[id];
    const def = analyticsWindowDef(sr.agentId, sr.limitKey);
    const fails = ((data.events && data.events[sr.agentId]) || []).filter((e) => e.type === 'fail' || e.type === 'missing').map((e) => e.t);
    const st = starts[sr.agentId] || [{ seg: 0, from: 0 }];
    // One entry per tracking period AND per definition revision: figures from
    // before and after an account, plan or definition change are never combined.
    for (let pi = 0; pi < st.length; pi++) {
      const lo = pi === 0 ? 0 : taLowerBound(sr.runs, 't0', st[pi].from);
      const hi = pi + 1 < st.length ? taLowerBound(sr.runs, 't0', st[pi + 1].from) : sr.runs.length;
      if (hi <= lo) continue;
      const inPeriod = lo === 0 && hi === sr.runs.length ? sr.runs : sr.runs.slice(lo, hi);
      // A run with no recorded revision (old history) stays with its neighbours.
      const cuts = [0];
      let rev = null;
      inPeriod.forEach((r, i) => {
        if (r.rev == null) return;
        if (rev != null && r.rev !== rev) cuts.push(i);
        rev = r.rev;
      });
      cuts.push(inPeriod.length);
      for (let di = 0; di + 1 < cuts.length; di++) {
        const runs = cuts.length === 2 ? inPeriod : inPeriod.slice(cuts[di], cuts[di + 1]);
        const revs = runs.filter((r) => r.rev != null);
        const analysis = analyticsAnalyze(runs, { def, fails, cfg });
        const sm = analyticsSummarize(analysis, range, now, cfg);
        out.push({
          agent_id: sr.agentId,
          limit_key: sr.limitKey,
          tracking_period: st[pi].seg,
          period_index: pi + 1,
          periods_for_product: st.length,
          definition_rev: revs.length ? revs[revs.length - 1].rev : null,
          definition_index: di + 1,
          definitions_in_period: cuts.length - 1,
          readings: runs.reduce((n, r) => n + r.n, 0),
          first_observed_at: taIso(runs[0].t0),
          last_observed_at: taIso(runs[runs.length - 1].t1),
          days_with_comparable_readings: sm.coverage.coveredDays,
          days_with_a_confirmed_decrease: sm.coverage.activeDays,
          cycles_identified: sm.zero.identified,
          cycles_that_reached_zero: sm.zero.cycles,
          daily: sm.daily.filter((d) => d.samples > 0 || d.coverMs > 0 || d.unconfirmed > 0).map((d) => ({
            date: taLocalDate(d.t),
            confirmed_pp: Math.round(d.confirmed * 10) / 10,
            unconfirmed_pp: Math.round(d.unconfirmed * 10) / 10,
            hours_observed: Math.round(d.coverMs / TA_HOUR * 10) / 10,
            readings: d.samples,
          })),
          decrease_across_midnight_pp: Math.round(sm.straddle.confirmed * 10) / 10,
          cycles: sm.cycles.filter((c) => c.cycle.identified).map((c) => ({
            reset_at: taIso(c.cycle.resetAt),
            reset_quality: c.cycle.quality,
            first_observed_at: taIso(c.cycle.firstT),
            last_observed_at: taIso(c.cycle.lastT),
            lowest_remaining_pct: c.cycle.minPct,
            reached_zero: c.cycle.zeroAt != null,
            used_by_reset_pct: c.util.eligible ? c.util.usedPct : null,
            used_is_lower_bound: c.util.eligible ? !(c.util.exact || c.util.tight) : null,
            note: c.util.eligible ? '' : c.util.why,
          })),
        });
      }
    }
  });
  return out;
}

function taExportRun(sr, r) {
  const row = {
    agent_id: sr.agentId,
    limit_key: sr.limitKey,
    remaining_pct: r.pct,
    observed_at: taRunTimes(r).map(taIso),
    reset_at: r.resetAt == null ? null : taIso(r.resetAt),
    reset_quality: r.quality,
    reset_precision_ms: r.prec,
    source: r.src,
    trigger: r.trig || 'unknown',
    expected_interval_min: r.iv == null ? null : r.iv,
    utc_offset_min: r.tz == null ? null : r.tz,
    tracking_period: r.seg,
    definition_rev: r.rev == null ? null : r.rev,
    resumed_here: !!r.brk,
  };
  if (r.legacy && r.n > 2) row.untimed_readings_between = r.n - 2;
  return row;
}

// The JSON export as a list of string parts (so a year of history never has
// to exist as one giant string; a Blob takes the parts as they are).
//   meta = { now, from, to, version, timeZone, demo, rangeLabel }
function analyticsExportParts(data, meta) {
  const m = meta || {};
  const now = m.now == null ? Date.now() : m.now;
  let first = null;
  let last = null;
  Object.keys(data.series || {}).forEach((id) => {
    const runs = data.series[id].runs;
    if (!runs.length) return;
    if (first == null || runs[0].t0 < first) first = runs[0].t0;
    if (last == null || runs[runs.length - 1].t1 > last) last = runs[runs.length - 1].t1;
  });
  const from = m.from != null ? m.from : first;
  const to = m.to != null ? m.to : (last == null ? now : Math.max(last, now));
  const events = [];
  Object.keys(data.events || {}).sort().forEach((agentId) => {
    data.events[agentId].forEach((e) => events.push({ at: taIso(e.t), scope: agentId === '_' ? 'all' : agentId, type: e.type, detail: e.code }));
  });
  events.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  const limits = {};
  [0, 15, 30, 60, 120, 240].forEach((iv) => { limits[iv === 0 ? 'off_or_manual' : String(iv)] = Math.round(analyticsGapLimit(iv) / TA_MIN); });
  const head = {
    format: 'token-police-analytics',
    schema_version: ANALYTICS_SCHEMA,
    exported_at: taIso(now),
    extension_version: m.version || '',
    time_zone: m.timeZone || '',
    demo_data: !!m.demo,
    period: { from: from == null ? null : taIso(from), to: taIso(to), selection: m.rangeLabel || 'all retained history' },
    read_this_first: ANALYTICS_LIMITATIONS,
    available_data: {
      quota_readings: true, capture_failures: true, recording_events: true,
      token_counts: false, model_names: false, conversation_content: false, subscription_cost: false, extension_usage_events: false,
    },
    rules: {
      max_gap_min_by_interval: limits,
      rise_tolerance_pp: ANALYTICS_CFG.riseTolPp,
      about_vs_at_least_min: Math.round(ANALYTICS_CFG.tightEndGapMs / TA_MIN),
    },
    data_dictionary: ANALYTICS_DICTIONARY,
    product_definitions: analyticsDefinitions(),
    summary: from == null ? [] : analyticsExportSummary(data, from, to, now),
    capture_events: events,
  };
  const text = JSON.stringify(head, null, 1);
  const parts = [text.slice(0, text.lastIndexOf('}')).replace(/\s+$/, '') + ',\n "observations": ['];
  let any = false;
  Object.keys(data.series || {}).sort().forEach((id) => {
    const sr = data.series[id];
    let buf = '';
    sr.runs.forEach((r) => {
      buf += (any ? ',\n  ' : '\n  ') + JSON.stringify(taExportRun(sr, r));
      any = true;
      if (buf.length > 262144) { parts.push(buf); buf = ''; }
    });
    if (buf) parts.push(buf);
  });
  parts.push('\n ]\n}\n');
  return parts;
}

function analyticsExportJson(data, meta) {
  return analyticsExportParts(data, meta).join('');
}

// Spreadsheets run cells that start with = + - @ as formulas. Every value is
// quoted, and anything that could be read as a formula gets a leading quote.
function taCsvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

const ANALYTICS_EXPORT_COLUMNS = [
  'observed_at', 'agent_id', 'limit_key', 'remaining_pct', 'reset_at', 'reset_quality', 'reset_precision_ms',
  'source', 'trigger', 'expected_interval_min', 'utc_offset_min', 'tracking_period', 'definition_rev', 'resumed_here',
];

// CSV: one row per reading, oldest first within each quota. Returned as parts.
function analyticsExportCsvParts(data) {
  const parts = [ANALYTICS_EXPORT_COLUMNS.map(taCsvCell).join(',')];
  Object.keys(data.series || {}).sort().forEach((id) => {
    const sr = data.series[id];
    let buf = '';
    sr.runs.forEach((r) => {
      const row = taExportRun(sr, r);
      const rest = ANALYTICS_EXPORT_COLUMNS.slice(1).map((c) => taCsvCell(typeof row[c] === 'boolean' ? (row[c] ? 1 : 0) : row[c])).join(',');
      row.observed_at.forEach((at, k) => {
        // resumed_here belongs to the first reading of the run only.
        const line = '\r\n' + taCsvCell(at) + ',' + (k === 0 || !row.resumed_here ? rest : rest.replace(/"1"$/, '"0"'));
        buf += line;
      });
      if (buf.length > 262144) { parts.push(buf); buf = ''; }
    });
    if (buf) parts.push(buf);
  });
  return parts;
}

function analyticsExportCsv(data) {
  return analyticsExportCsvParts(data).join('');
}

// A prompt to paste into any assistant together with the JSON export.
const ANALYTICS_AI_PROMPT = [
  'Please analyze my attached Chief Token Officer data export and help me understand how I use AI.',
  '',
  'Before anything else, read "read_this_first", "data_dictionary", "rules" and "product_definitions" in the file, and tell me in two or three sentences what this data can and cannot show.',
  '',
  'Then cover:',
  '1. Overview: which quotas I use, over what period, and how well that period is covered by readings.',
  '2. Rhythm: daily and weekly patterns, from summary[].daily and the observation timestamps.',
  '3. Pressure: which quotas reach 0% and how often; which finish their cycle mostly unused.',
  '4. Change over time: how the mix between products shifts across the period.',
  '5. Five non-obvious findings, each with the observations that support it.',
  '6. Three small experiments I could try next month, and what in this data would tell me whether they worked.',
  '',
  'Rules:',
  '- Never add quota percentages of different products together.',
  '- Do not equate quota use with hours worked, productivity or value.',
  '- Missing readings are unknown, not zero.',
  '- "used_by_reset_pct" is a lower bound whenever "used_is_lower_bound" is true.',
  '- Treat "unconfirmed_pp" separately from "confirmed_pp".',
  '- A change in the numbers may come from a product, model, plan or measurement change rather than from me.',
  '- Label every statement as observed, estimated or hypothesis. Do not invent what the file does not contain.',
  '',
  'Reply in the language I write to you in.',
].join('\n');
