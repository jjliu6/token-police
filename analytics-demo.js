// Usage Analytics — sample data for the "see an example" preview.
//
// Everything here is invented by a seeded generator: six products, ninety
// days, a made-up working rhythm. It exists so a first-time user (or a
// reviewer) can see what the dashboard looks like before weeks of real
// history exist. It is only ever shown under a "Sample data" banner and is
// never written to storage.

function taDemoRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Samples → runs, by the same rule the store applies when it writes: a run
// continues while nothing about the reading changes, within one UTC day, and
// keeps the time of every reading.
function taRunsFromSamples(samples, cfg) {
  const runs = [];
  let last = null;
  let times = null;
  const close = () => {
    if (!last) return;
    last.ts = times.length > 1 ? Uint32Array.from(times) : null;
  };
  samples.forEach((o) => {
    const day = Math.floor(o.t / TA_DAY);
    const bothNull = last && last.resetAt == null && o.resetAt == null;
    const sameCycle = last && last.resetAt != null && o.resetAt != null
      && analyticsSameReset(last.resetAt, last.prec, o.resetAt, o.prec, cfg);
    if (last && last.base === day * TA_DAY && last.pct === o.pct && last.src === (o.src || 'dom') && (bothNull || sameCycle)) {
      last.t1 = o.t;
      last.n += 1;
      times.push(o.t - last.base);
      if (sameCycle && (o.prec < last.prec || (o.prec === last.prec && o.resetAt > last.resetAt))) { last.resetAt = o.resetAt; last.prec = o.prec; last.quality = o.quality; }
      return;
    }
    close();
    last = {
      t0: o.t, t1: o.t, n: 1, pct: o.pct, resetAt: o.resetAt, prec: o.prec, quality: o.quality, seg: 0, src: o.src || 'dom', brk: false,
      trig: 'automatic', iv: 30, tz: -new Date(o.t).getTimezoneOffset(), rev: 1, ts: null, base: day * TA_DAY, legacy: false,
    };
    times = [o.t - last.base];
    runs.push(last);
  });
  close();
  return runs;
}

// The next moment the local clock reads weekday `dow` (0 = Sunday) at h:mi.
function taDemoNextWeekly(t, dow, h, mi) {
  const d = new Date(t);
  for (let add = 0; add <= 7; add++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + add, h, mi, 0, 0);
    if (c.getDay() === dow && c.getTime() > t) return c.getTime();
  }
  return t + 7 * TA_DAY;
}

function taDemoNextMonthly(t, dayOfMonth) {
  const d = new Date(t);
  let c = new Date(d.getFullYear(), d.getMonth(), dayOfMonth, 0, 0, 0, 0);
  if (c.getTime() <= t) c = new Date(d.getFullYear(), d.getMonth() + 1, dayOfMonth, 0, 0, 0, 0);
  return c.getTime();
}

function taDemoNextDaily(t, h, mi) {
  const d = new Date(t);
  let c = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi, 0, 0);
  if (c.getTime() <= t) c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, mi, 0, 0);
  return c.getTime();
}

// kind: 'full' (90 days of history) or 'sparse' (a first morning of use).
function analyticsDemoData(now, kind) {
  const cfg = ANALYTICS_CFG;
  const rnd = taDemoRng(20261216);
  const days = kind === 'sparse' ? 0 : 90;
  const start = kind === 'sparse' ? now - 50 * TA_MIN : taLocalDayStart(now) - days * TA_DAY + 8 * TA_HOUR;

  // How hard the person is leaning on AI in a half-hour slot, 0–1.
  const dayMood = {};
  const intensity = (t) => {
    const d = new Date(t);
    const key = taLocalDayStart(t);
    if (dayMood[key] == null) dayMood[key] = 0.45 + rnd() * 0.9;
    const h = d.getHours() + d.getMinutes() / 60;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    let base = 0;
    if (h >= 9 && h < 12) base = 0.75;
    else if (h >= 14 && h < 18) base = 0.9;
    else if (h >= 20 && h < 23) base = 0.6;
    else if (h >= 12 && h < 14) base = 0.2;
    else if (h >= 18 && h < 20) base = 0.15;
    if (weekend) base *= h >= 14 && h < 18 ? 0.45 : 0.15;
    return Math.min(1, base * dayMood[key] * (0.5 + rnd()));
  };

  const defs = [
    { agentId: 'claude-code', limitKey: 'weekly', burn: 1.3, shift: [0.45, 1.1], next: (t) => taDemoNextWeekly(t, 6, 17, 0), quality: 'confirmed' },
    { agentId: 'claude-code', limitKey: 'session_5h', burn: 13, shift: [0.45, 1.1], rolling: 5 * TA_HOUR, quality: 'estimated' },
    { agentId: 'codex', limitKey: 'weekly', burn: 1.15, shift: [1.5, 0.7], next: (t) => taDemoNextWeekly(t, 3, 9, 0), quality: 'estimated', dayShare: 0.85 },
    { agentId: 'codex', limitKey: 'five_hour', burn: 9, shift: [1.5, 0.7], rolling: 5 * TA_HOUR, quality: 'estimated', dayShare: 0.85 },
    { agentId: 'grok-build', limitKey: 'weekly', burn: 0.75, next: (t) => taDemoNextWeekly(t, 1, 15, 0), quality: 'confirmed', dayShare: 0.55, src: 'api', failRate: 0.04 },
    { agentId: 'cursor', limitKey: 'cursor_models', burn: 0.13, next: (t) => taDemoNextMonthly(t, 5), quality: 'confirmed', dayShare: 0.7, failRate: 0.05 },
    { agentId: 'cursor', limitKey: 'other_models', burn: 0.05, next: (t) => taDemoNextMonthly(t, 5), quality: 'confirmed', dayShare: 0.7, failRate: 0.05 },
    { agentId: 'grok-bot', limitKey: 'weekly', burn: 0.3, next: (t) => taDemoNextWeekly(t, 5, 8, 0), quality: 'confirmed', dayShare: 0.35, failRate: 0.05 },
    { agentId: 'gemini', limitKey: 'weekly', burn: 0.4, next: (t) => taDemoNextWeekly(t, 0, 8, 29), quality: 'confirmed', dayShare: 0.25 },
    { agentId: 'gemini', limitKey: 'current', burn: 0.6, next: (t) => taDemoNextDaily(t, 14, 29), quality: 'confirmed', dayShare: 0.25 },
  ];
  const state = defs.map((d) => ({ def: d, left: 100, resetAt: d.next ? d.next(start) : null, samples: [], dayOn: {} }));
  const events = {};
  let sampleCount = 0;

  // A slow change of habit across the three months, so the 90-day view has
  // something to show: Codex carries most of the work at first, Claude Code
  // takes over. `shift` is the multiplier at the start and at the end.
  const span = Math.max(1, now - start);
  const lean = (def, t) => (def.shift ? def.shift[0] + (def.shift[1] - def.shift[0]) * (t - start) / span : 1);

  // A long weekend away: no browser, so no readings at all.
  const awayFrom = taLocalDayStart(now) - 12 * TA_DAY;
  const awayTo = awayFrom + 2 * TA_DAY;

  for (let t = start; t <= now; t += 30 * TA_MIN) {
    const d = new Date(t);
    const hour = d.getHours();
    const use = intensity(t);
    const asleep = hour < 8;
    const away = kind !== 'sparse' && t >= awayFrom && t < awayTo;
    // One scrape per product per slot; a failed scrape hits every window on that page.
    const failed = {};
    state.forEach((s) => {
      const def = s.def;
      const day = taLocalDayStart(t);
      if (s.dayOn[day] == null) s.dayOn[day] = rnd() < (def.dayShare == null ? 1 : def.dayShare);
      // Time passes whether or not anyone is watching.
      if (def.next && t >= s.resetAt) { s.left = 100; s.resetAt = def.next(t); }
      if (def.rolling && s.resetAt != null && t >= s.resetAt) { s.left = 100; s.resetAt = null; }
      const active = s.dayOn[day] && !away ? use : 0;
      if (active > 0.05 && s.left > 0) {
        if (def.rolling && s.resetAt == null) s.resetAt = t + def.rolling;
        s.left = Math.max(0, s.left - def.burn * lean(def, t) * active * (0.6 + rnd() * 0.8));
      }
      if (asleep || away) return;
      if (failed[def.agentId] == null) failed[def.agentId] = rnd() < (def.failRate || 0);
      const at = t + Math.round((rnd() - 0.5) * 4) * TA_MIN + 7 * TA_MIN;
      if (at > now) return;
      if (failed[def.agentId]) {
        const list = events[def.agentId] || (events[def.agentId] = []);
        if (!list.length || list[list.length - 1].t !== at) list.push({ t: at, type: 'fail', code: rnd() < 0.7 ? 'tab_timeout' : 'blank_page' });
        return;
      }
      let resetAt = s.resetAt;
      let prec = TA_MIN;
      if (resetAt != null && def.quality === 'estimated') {
        // A countdown: hours-and-days far out, minutes on the last day.
        const left = resetAt - at;
        prec = left > TA_DAY ? TA_HOUR : TA_MIN;
        resetAt = at + Math.floor(left / prec) * prec;
      }
      s.samples.push({ t: at, pct: Math.round(s.left), resetAt, prec: resetAt == null ? null : prec, quality: resetAt == null ? 'unknown' : def.quality, src: def.src });
      sampleCount += 1;
    });
  }

  const series = {};
  let runCount = 0;
  let firstT = null;
  state.forEach((s) => {
    if (!s.samples.length) return;
    const runs = taRunsFromSamples(s.samples, cfg);
    runCount += runs.length;
    if (firstT == null || runs[0].t0 < firstT) firstT = runs[0].t0;
    series[s.def.agentId + '|' + s.def.limitKey] = { agentId: s.def.agentId, limitKey: s.def.limitKey, runs };
  });
  return { series, events, info: { k: 'info', firstT }, skipped: 0, runCount, sampleCount };
}
