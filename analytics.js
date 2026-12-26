// Usage Analytics — the dashboard page (analytics.html).
//
// Read-only over the local history: opening this page, changing the period or
// picking another quota never triggers a scrape. All numbers come from
// analytics-metrics.js; this file only draws them. Every piece of text that
// originates outside the extension (window labels learnt from a page) is set
// with textContent, never as HTML.
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const META = {};
  AGENTS.forEach((a) => { META[a.id] = a; });
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const demoParam = params.get('demo');
  const store = analyticsCreateStore(typeof indexedDB !== 'undefined' ? indexedDB : null);
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const memory = {};

  const state = {
    rangeDays: 7,
    sel: null, // 'all' | { agentId, limitKey }
    demo: demoParam ? (demoParam === 'sparse' ? 'sparse' : 'full') : null,
    ctl: {},
    health: null,
    enabled: {},
    data: null,
    model: null,
    error: null,
    selAuto: true,
    moreInsights: false,
    allCycles: false,
    disk: null,
    overview: null, // whole-store facts: first reading ever, oldest kept, count
    expanded: {}, // products whose secondary windows are shown in the table
    exportRange: 'period',
  };

  // In sample mode a fixed "now" keeps the page reproducible (?now=<ms>).
  function nowMs() {
    const fixed = Number(params.get('now'));
    return state.demo && Number.isFinite(fixed) && fixed > 0 ? fixed : Date.now();
  }

  // ---- small helpers ------------------------------------------------------
  function h(tag, attrs) {
    const el = document.createElement(tag);
    fill(el, attrs, arguments, 2);
    return el;
  }
  function s(tag, attrs) {
    const el = document.createElementNS(NS, tag);
    fill(el, attrs, arguments, 2);
    return el;
  }
  function fill(el, attrs, args, from) {
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        const v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.setAttribute('class', v);
        else if (k === 'text') el.textContent = v;
        else if (k === 'style') el.setAttribute('style', v);
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    for (let i = from; i < args.length; i++) {
      const kid = args[i];
      if (kid == null || kid === false) continue;
      if (Array.isArray(kid)) kid.forEach((x) => { if (x != null && x !== false) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
      else el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    }
  }
  function getLocal(keys) {
    return new Promise((resolve) => {
      if (!hasChrome) { const out = {}; keys.forEach((k) => { if (memory[k] !== undefined) out[k] = memory[k]; }); resolve(out); return; }
      chrome.storage.local.get(keys, (res) => { void chrome.runtime.lastError; resolve(res || {}); });
    });
  }
  function setLocal(obj) {
    return new Promise((resolve) => {
      if (!hasChrome) { Object.assign(memory, obj); resolve(); return; }
      chrome.storage.local.set(obj, () => { void chrome.runtime.lastError; resolve(); });
    });
  }

  const LOCALES = { en: 'en', fr: 'fr', zh: 'zh-CN' };
  const loc = () => LOCALES[currentLang()] || 'en';
  const fmtCache = {};
  function dtf(name, opts) {
    const key = loc() + name;
    return fmtCache[key] || (fmtCache[key] = new Intl.DateTimeFormat(loc(), opts));
  }
  const fDate = (t0) => dtf('d', { month: 'short', day: 'numeric' }).format(t0);
  const fDateY = (t0) => dtf('dy', { year: 'numeric', month: 'short', day: 'numeric' }).format(t0);
  const fDay = (t0) => dtf('wd', { weekday: 'short', day: 'numeric' }).format(t0);
  const fDateLong = (t0) => dtf('dl', { weekday: 'short', month: 'short', day: 'numeric' }).format(t0);
  const fTime = (t0) => dtf('t', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t0);
  const fDateTime = (t0) => dtf('dt', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t0);
  const fNum = (n, digits) => new Intl.NumberFormat(loc(), { maximumFractionDigits: digits || 0 }).format(n);
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const fPp = (n) => fNum(n, n > 0 && n < 10 ? 1 : 0);
  function fAgo(t0, now) {
    const m = Math.round((now - t0) / TA_MIN);
    if (m < 1) return t('justNow');
    if (m < 60) return t('minsAgo', { n: m });
    const hrs = Math.round(m / 60);
    if (hrs < 24) return t('hoursAgo', { n: hrs });
    return t('daysAgo', { n: Math.round(hrs / 24) });
  }
  function fBytes(n) {
    if (n < 1024 * 1024) return fNum(Math.max(1, n / 1024)) + ' KB';
    return fNum(n / 1024 / 1024, 1) + ' MB';
  }
  // English and French need a singular when the total is one.
  const ofN = (key, a, b) => t(b === 1 ? key + '1' : key, { a, b });
  const health = (p) => (p > 50 ? 'var(--good)' : p >= 20 ? 'var(--warn)' : 'var(--bad)');

  function windowLabel(sr) {
    if (sr.def) return t(sr.def.i18n);
    const raw = sr.limitKey.replace(/^x_/, '').replace(/_/g, ' ');
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  const colorOf = (agentId) => (META[agentId] && META[agentId].color) || '#9aa3b3';
  function agentName(agentId) { return (META[agentId] && META[agentId].name) || agentId; }
  function seriesName(sr) {
    const a = agentName(sr.agentId);
    const w = windowLabel(sr);
    return w.toLowerCase().indexOf(a.toLowerCase()) === 0 ? w : a + ' ' + w;
  }
  function seriesById(id) {
    return state.model ? state.model.series.find((x) => x.id === id) || null : null;
  }
  function selectedSeries() {
    if (!state.sel || state.sel === 'all') return null;
    return seriesById(state.sel.agentId + '|' + state.sel.limitKey);
  }
  const REASON_KEYS = {
    usage_view_closed: 'reasonViewClosed', login_required: 'reasonLogin', parse_failed: 'reasonParse',
    blank_page: 'reasonBlank', tab_timeout: 'reasonTimeout', section_missing: 'sectionMissing',
  };
  const reasonText = (code) => t(REASON_KEYS[code] || 'fetchFailed');

  // ---- tooltip / toast ----------------------------------------------------
  function showTip(nodes, cx, cy) {
    const tip = $('tip');
    tip.textContent = '';
    nodes.forEach((n) => { if (n) tip.appendChild(n); });
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = cx + 14;
    let y = cy + 14;
    if (x + r.width > window.innerWidth - 8) x = cx - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = cy - r.height - 14;
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  }
  function hideTip() { $('tip').hidden = true; }
  let toastTimer = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  // Shared pointer + keyboard behaviour for a chart with N discrete marks.
  // show(i, clientX, clientY) draws the highlight and tooltip for mark i.
  function wireMarks(svg, count, indexAt, show, clear, move2d) {
    let active = -1;
    const set = (i, cx, cy) => {
      if (i < 0 || i >= count) return;
      active = i;
      show(i, cx, cy);
    };
    svg.addEventListener('pointermove', (e) => {
      const i = indexAt(e);
      if (i == null || i < 0) { active = -1; clear(); hideTip(); return; }
      set(i, e.clientX, e.clientY);
    });
    svg.addEventListener('pointerleave', () => { active = -1; clear(); hideTip(); });
    svg.setAttribute('tabindex', '0');
    svg.addEventListener('focus', () => { if (active < 0 && count) set(move2d ? move2d(-1, 'End') : count - 1); });
    svg.addEventListener('blur', () => { active = -1; clear(); hideTip(); });
    svg.addEventListener('keydown', (e) => {
      if (!count) return;
      if (e.key === 'Escape') { active = -1; clear(); hideTip(); return; }
      let next = active;
      if (move2d) next = move2d(active, e.key);
      else if (e.key === 'ArrowRight') next = Math.min(count - 1, active + 1);
      else if (e.key === 'ArrowLeft') next = Math.max(0, active - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = count - 1;
      if (next == null || next === active) return;
      e.preventDefault();
      set(next);
    });
  }
  // Tooltip position for keyboard focus: beside the mark itself.
  function markPoint(svg, x, y) {
    const r = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    return [r.left + x / vb.width * r.width, r.top + y / vb.height * r.height];
  }
  const tipLine = (cls, text) => h(cls === 'b' ? 'b' : 'div', { class: cls === 'b' ? null : cls, text });

  // ---- data ---------------------------------------------------------------
  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    const now = nowMs();
    const t0 = performance.now();
    const range = analyticsRange(state.rangeDays, now);
    let data;
    let overview = null;
    if (state.demo) {
      data = analyticsDemoData(now, state.demo);
      overview = overviewOf(data);
    } else {
      try {
        // Only the chosen period is read, plus eight days so a weekly cycle
        // that began before it and the previous-week comparison have what
        // they need. The whole-store facts come from a few small records.
        [data, overview] = await analyticsWithTimeout(Promise.all([store.query(range.from - 8 * TA_DAY, now), store.overview()]), 8000);
        state.error = null;
      } catch (e) {
        state.error = taErrorCode(e);
        data = { series: {}, events: {}, info: null, skipped: 0, sampleCount: 0 };
      }
    }
    if (seq !== loadSeq) return;
    state.overview = overview;
    const t1 = performance.now();
    state.data = data;
    state.model = analyticsBuildModel(data, { now, rangeDays: state.rangeDays, agents: AGENTS, ctl: state.demo ? null : state.ctl });
    // Keep an explicit choice. Re-pick only when nothing valid is selected, or
    // when "All quotas" was merely the fallback of an empty first run.
    if ((state.sel !== 'all' && !selectedSeries()) || (state.sel === 'all' && state.selAuto)) {
      state.sel = defaultSelection();
      state.selAuto = state.sel === 'all';
    }
    const t2 = performance.now();
    render();
    // Timings for the performance check in the PR (read by tests, shown nowhere).
    document.documentElement.dataset.perf = JSON.stringify({
      queryMs: Math.round(t1 - t0), modelMs: Math.round(t2 - t1), renderMs: Math.round(performance.now() - t2),
      runs: data.runCount || 0, readings: data.sampleCount || 0,
    });
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then((est) => {
        state.disk = est && est.usage ? est.usage : null;
        const el = $('disk');
        if (el && state.disk) el.textContent = fBytes(state.disk);
      }, () => {});
    }
  }

  // The same facts store.overview() gives, for sample data held in memory.
  function overviewOf(data) {
    let earliestT = null;
    let latestT = null;
    let readings = 0;
    const days = {};
    Object.keys(data.series || {}).forEach((id) => data.series[id].runs.forEach((r) => {
      if (earliestT == null || r.t0 < earliestT) earliestT = r.t0;
      if (latestT == null || r.t1 > latestT) latestT = r.t1;
      readings += r.n;
      days[Math.floor(r.t0 / TA_DAY)] = true;
    }));
    return { firstEverT: data.info && data.info.firstT != null ? data.info.firstT : earliestT, earliestT, latestT, readings, daysWithData: Object.keys(days).length };
  }

  function defaultSelection() {
    const m = state.model;
    if (!m || !m.series.length) return 'all';
    const lead = m.insights.find((i) => i.series && seriesById(i.series));
    const sr = lead ? seriesById(lead.series) : (m.series.find((x) => x.primary) || m.series[0]);
    return { agentId: sr.agentId, limitKey: sr.limitKey };
  }

  function select(sel, scroll) {
    state.sel = sel;
    state.selAuto = false;
    state.allCycles = false;
    if (!state.demo) setLocal({ analyticsUi: { rangeDays: state.rangeDays, sel } });
    renderTable();
    renderDetail();
    if (scroll) {
      const el = $('detail');
      if (el) el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
  }

  // ---- page ---------------------------------------------------------------
  function render() {
    applyStatic();
    const app = $('app');
    const m = state.model;
    app.textContent = '';
    hideTip();
    if (!m) { app.appendChild(h('p', { class: 'loading', text: t('anLoading') })); return; }
    banners().forEach((b) => app.appendChild(b));
    const hasData = m.series.length > 0;
    if (!hasData) {
      if (!state.error) app.appendChild(emptyState());
    } else {
      app.appendChild(lede());
      if (m.series.every((x) => x.summary.quality === 'insufficient' || x.summary.quality === 'none')) {
        const readings = m.series.reduce((n, x) => n + x.analysis.runs.reduce((k, r) => k + r.n, 0), 0);
        app.appendChild(h('div', { class: 'banner' }, h('span', { class: 'ic', text: 'i' }),
          h('p', null, h('strong', { text: t('anFewTitle', { n: fNum(readings) }) + '. ' }), t('anFewBody'))));
      }
      app.appendChild(insightsSection());
      app.appendChild(h('section', { id: 'quotas' }, h('h2', { text: t('anQuotas') }), h('div', { id: 'quota-table' }),
        h('p', { class: 'note', text: t('anTableNote') })));
      app.appendChild(h('section', { id: 'detail' }));
    }
    app.appendChild(dataSection());
    if (hasData) { renderTable(); renderDetail(); }
  }

  function applyStatic() {
    document.title = t('anTabTitle');
    $('page-name').textContent = t('anTitle');
    const range = $('range');
    range.setAttribute('aria-label', t('anPeriod'));
    range.querySelectorAll('button').forEach((b) => {
      b.textContent = t('anRange' + b.dataset.range);
      b.setAttribute('aria-pressed', String(Number(b.dataset.range) === state.rangeDays));
    });
    $('langs').setAttribute('aria-label', t('anLanguage'));
  }

  function lede() {
    const m = state.model;
    const paused = !state.demo && state.ctl && state.ctl.paused;
    const bits = [
      h('span', { class: 'state' + (paused ? ' paused' : '') }, h('i'), paused ? t('anPaused') : t('anRecording')),
      h('span', null, h('strong', { text: t('anRangeLine', { from: fDate(m.range.from), to: fDate(m.range.to) }) })),
    ];
    // Since the first reading ever, not the first one inside the chosen period.
    const first = state.overview && state.overview.firstEverT != null ? state.overview.firstEverT : m.overview.firstT;
    if (first != null) bits.push(h('span', { text: t('anSince', { date: fDateY(first) }) }));
    if (m.overview.lastT != null) bits.push(h('span', { text: t('anLastReading', { ago: fAgo(m.overview.lastT, m.now) }) }));
    return h('div', { class: 'lede' }, bits);
  }

  function banners() {
    const out = [];
    if (state.demo) {
      out.push(h('div', { class: 'banner demo' }, h('span', { class: 'ic', text: '◇' }), h('p', { text: t('anBannerDemo') }),
        h('div', { class: 'acts' }, h('button', { class: 'btn', type: 'button', text: t('anBannerDemoExit'), onclick: () => { location.search = ''; } }))));
      return out;
    }
    if (state.error) {
      const key = state.error === 'newer_schema' ? 'anErrNewer' : 'anErrOpen';
      const acts = [h('button', { class: 'btn', type: 'button', text: t('anRetry'), onclick: () => load() })];
      if (state.error !== 'newer_schema' && state.error !== 'unavailable') {
        acts.push(h('button', { class: 'btn danger', type: 'button', text: t('anResetDb'), onclick: askResetDb }));
      }
      out.push(h('div', { class: 'banner bad', role: 'alert' }, h('span', { class: 'ic', text: '!' }), h('p', { text: t(key) }), h('div', { class: 'acts' }, acts)));
    } else if (state.health && state.health.status === 'error') {
      const key = state.health.code === 'quota' ? 'anErrQuota' : state.health.code === 'newer_schema' ? 'anErrNewer' : 'anErrWrite';
      out.push(h('div', { class: 'banner bad', role: 'alert' }, h('span', { class: 'ic', text: '!' }), h('p', { text: t(key, { code: state.health.code }) })));
    }
    if (state.data && state.data.skipped) {
      out.push(h('div', { class: 'banner warn' }, h('span', { class: 'ic', text: '△' }), h('p', { text: t('anErrSkipped', { n: state.data.skipped }) })));
    }
    if (state.ctl && state.ctl.paused) {
      out.push(h('div', { class: 'banner warn' }, h('span', { class: 'ic', text: '△' }), h('p', { text: t('anBannerPaused') }),
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', type: 'button', text: t('anResume'), onclick: togglePause }))));
    }
    return out;
  }

  function emptyState() {
    const box = h('div', { class: 'empty' },
      h('h1', { text: t('anEmptyTitle') }),
      h('p', { text: t('anEmptyBody') }));
    if (!state.demo) {
      box.appendChild(h('button', { class: 'btn primary', type: 'button', text: t('anEmptyDemo'), onclick: () => { location.search = '?demo=1'; } }));
    }
    return box;
  }

  // ---- insights -----------------------------------------------------------
  function insightText(i) {
    const sr = i.series ? seriesById(i.series) : null;
    const name = sr ? seriesName(sr) : '';
    const v = i.vars;
    switch (i.kind) {
      case 'exhausted': return [t(v.total === 1 ? 'anInExhausted1' : 'anInExhausted', { name, hit: v.hit, total: v.total }), v.lastAt ? t('anInExhaustedEv', { when: fDateTime(v.lastAt) }) : ''];
      case 'spare': {
        const other = seriesById(i.other);
        return [t('anInSpare', { name, other: other ? seriesName(other) : '', pct: v.minPct, times: v.times }), t('anInSpareEv')];
      }
      case 'trend_up': return [t('anInTrendUp', { name, pct: v.pct }), t('anInTrendEv', { recent: fNum(v.recent), prev: fNum(v.prev), days: v.days })];
      case 'trend_down': return [t('anInTrendDown', { name, pct: v.pct }), t('anInTrendEv', { recent: fNum(v.recent), prev: fNum(v.prev), days: v.days })];
      case 'underused': return [t('anInUnderused', { name, used: v.avgUsed, cycles: v.cycles }), t('anInUnderusedEv', { unused: v.avgUnused })];
      case 'peak': return [t('anInPeak', { hour: pad2(v.hourFrom) + ':00–' + pad2(v.hourTo) + ':00' }), t('anInPeakEv', { active: v.active, covered: v.covered })];
      case 'stale': return [t('anInStale', { when: fDateTime(v.lastAt) }), t('anInStaleEv')];
      case 'coverage': return [t('anInCoverage', { covered: v.covered, days: v.days }), t('anInCoverageEv')];
      default: return ['', ''];
    }
  }
  const GLYPH = { bad: '▼', warn: '△', info: '◆' };

  function insightsSection() {
    const m = state.model;
    const sec = h('section', { id: 'insights' }, h('h2', { text: t('anInsights') }));
    if (!m.insights.length) { sec.appendChild(h('p', { class: 'none', text: t('anInsightsNone') })); return sec; }
    const list = h('ul', { class: 'insights' });
    const shown = state.moreInsights ? m.insights : m.insights.slice(0, 3);
    shown.forEach((i) => {
      const parts = insightText(i);
      const target = i.series ? seriesById(i.series) : null;
      const go = (i.kind === 'stale' || i.kind === 'coverage') ? null : h('button', {
        class: 'btn link go', type: 'button', text: t('anShowChart'),
        onclick: () => select(target ? { agentId: target.agentId, limitKey: target.limitKey } : 'all', true),
      });
      list.appendChild(h('li', { class: i.tone },
        h('span', { class: 'glyph', 'aria-hidden': 'true', text: GLYPH[i.tone] || '◆' }),
        h('p', { class: 'say', text: parts[0] }), go,
        parts[1] ? h('p', { class: 'ev', text: parts[1] }) : null));
    });
    sec.appendChild(list);
    if (m.insights.length > 3) {
      sec.appendChild(h('button', {
        class: 'btn link insights-more', type: 'button',
        text: state.moreInsights ? t('anFewerInsights') : t('anMoreInsights', { n: m.insights.length - 3 }),
        onclick: () => { state.moreInsights = !state.moreInsights; const old = $('insights'); old.parentNode.replaceChild(insightsSection(), old); },
      }));
    }
    return sec;
  }

  // ---- shared line geometry ----------------------------------------------
  // SVG paths for one quota within the period. A new path starts wherever two
  // neighbouring readings are not comparable. Ninety days can hold tens of
  // thousands of readings per quota, so points are thinned as they stream by:
  // per horizontal pixel only the first, highest, lowest and last survive,
  // which leaves the drawn shape unchanged.
  function lineGeometry(sr, range, x, y) {
    const a = sr.analysis;
    const paths = [];
    const singles = [];
    let d = '';
    let emitted = 0;
    let col = null;
    let fx = 0, fy = 0, lx = 0, ly = 0, hi = 0, lo = 0;
    const emit = (px, py) => { d += (emitted ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1); emitted += 1; };
    const flush = () => {
      if (col == null) return;
      emit(fx, fy);
      if (hi !== fy && hi !== ly) emit(fx, hi);
      if (lo !== fy && lo !== ly && lo !== hi) emit(fx, lo);
      if (lx !== fx || ly !== fy) emit(lx, ly);
      col = null;
    };
    const endChain = () => {
      flush();
      if (emitted === 1) singles.push([fx, fy]); else if (emitted > 1) paths.push(d);
      d = '';
      emitted = 0;
    };
    const add = (px, py) => {
      const c = Math.round(px);
      if (c === col) { lx = px; ly = py; if (py < hi) hi = py; if (py > lo) lo = py; return; }
      flush();
      col = c; fx = lx = px; fy = ly = hi = lo = py;
    };
    let i0 = -1;
    let i1 = -1;
    for (let i = taLowerBound(a.runs, 't0', range.from - TA_DAY); i < a.runs.length; i++) {
      const r = a.runs[i];
      if (r.t1 < range.from) continue;
      if (r.t0 > range.to) break;
      const link = a.links[i];
      if (i0 < 0 || !link || link.kind !== 'ok' || r.t0 < range.from) endChain();
      if (i0 < 0) i0 = i;
      i1 = i;
      const py = y(r.pct);
      const t0 = Math.max(r.t0, range.from);
      add(x(t0), py);
      if (r.t1 > t0) add(x(r.t1), py);
    }
    endChain();
    return { paths, singles, i0, i1 };
  }

  function sparkline(sr) {
    const m = state.model;
    const W = 150;
    const H = 30;
    const x = (t0) => 1 + (t0 - m.range.from) / (m.range.to - m.range.from) * (W - 2);
    const y = (p) => 3 + (100 - p) / 100 * (H - 6);
    const svg = s('svg', { class: 'spark series', viewBox: '0 0 ' + W + ' ' + H, style: '--c:' + colorOf(sr.agentId), 'aria-hidden': 'true' });
    svg.appendChild(s('line', { x1: 0, x2: W, y1: y(0), y2: y(0), stroke: 'var(--line)', 'stroke-width': 1 }));
    const g = lineGeometry(sr, m.range, x, y);
    g.singles.forEach((c) => svg.appendChild(s('circle', { cx: c[0], cy: c[1], r: 1.6, fill: 'var(--series)' })));
    if (g.paths.length) svg.appendChild(s('path', { d: g.paths.join(''), fill: 'none', stroke: 'var(--series)', 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    return svg;
  }

  // ---- quota table --------------------------------------------------------
  function qualityCell(sm) {
    const map = { good: [3, 'anQGood'], limited: [2, 'anQLimited'], insufficient: [1, 'anQInsufficient'], none: [0, 'anQNone'] };
    const q = map[sm.quality] || map.none;
    const pips = h('span', { class: 'pips', 'aria-hidden': 'true' });
    for (let i = 0; i < 3; i++) pips.appendChild(h('i', { class: i < q[0] ? 'f' : null }));
    return h('td', null, h('span', { class: 'qual' }, pips, t(q[1])),
      h('span', { class: 'small num', text: ofN('anOfDays', sm.coverage.coveredDays, sm.coverage.rangeDays) }));
  }

  function renderTable() {
    const host = $('quota-table');
    if (!host) return;
    const m = state.model;
    const sel = selectedSeries();
    const table = h('table', { class: 'q' });
    table.appendChild(h('thead', null, h('tr', null,
      ['anColQuota', 'anColNow', 'anColTrend', 'anColActive', 'anColZero', 'anColUtil', 'anColCoverage'].map((k) => h('th', { scope: 'col', text: t(k) })))));
    const body = h('tbody');
    const order = AGENTS.map((a) => a.id).filter((id) => state.demo || state.enabled[id] !== false || m.series.some((x) => x.agentId === id));
    order.forEach((agentId) => {
      const rows = m.series.filter((x) => x.agentId === agentId);
      const fail = m.failures[agentId];
      const latest = rows.reduce((mx, x) => Math.max(mx, x.summary.latest ? x.summary.latest.t : 0), 0);
      const who = h('div', { class: 'who' }, h('span', { class: 'dot', style: '--c:' + colorOf(agentId) }), agentName(agentId));
      if (fail && fail.last.t > latest) who.appendChild(h('span', { class: 'fail', text: t('anFailedRead', { ago: fAgo(fail.last.t, m.now), reason: reasonText(fail.last.code) }) }));
      else if (fail && fail.count >= 3) who.appendChild(h('span', { class: 'fail', style: 'color:var(--muted)', text: t('anFailedCount', { n: fail.count }) }));
      // One row per product by default: its main window, plus any window that
      // needs attention (selected, ran out, or low right now). The rest fold.
      const needs = (x) => x.primary || (sel && sel.id === x.id) || x.summary.zero.cycles > 0 || x.summary.zero.unidentifiedSeen
        || (x.summary.latest && !x.summary.latest.stale && x.summary.latest.pct < 20);
      const open = !!state.expanded[agentId];
      const folded = rows.filter((x) => !needs(x));
      if (folded.length) {
        who.appendChild(h('button', {
          class: 'btn link fold', type: 'button', 'aria-expanded': String(open),
          text: open ? t('anFoldHide') : t(folded.length === 1 ? 'anFoldShow1' : 'anFoldShow', { n: folded.length }),
          onclick: (e) => { e.stopPropagation(); state.expanded[agentId] = !open; renderTable(); },
        }));
      }
      const per = m.periods && m.periods[agentId];
      if (per && per.pending) who.appendChild(h('span', { class: 'fail', style: 'color:var(--muted)', text: per.since ? t('anPeriodPendingSince', { when: fDateTime(per.since) }) : t('anPeriodPending') }));
      else if (per && (per.earlierReadings || per.earlierDefinition)) who.appendChild(h('span', { class: 'fail', style: 'color:var(--muted)', title: t('anPeriodEarlierTip'), text: t('anPeriodEarlier', { n: fNum(per.earlierReadings + per.earlierDefinition) }) }));
      body.appendChild(h('tr', { class: 'agent' }, h('td', { colspan: 7 }, who)));
      if (!rows.length) {
        body.appendChild(h('tr', null, h('td', { colspan: 7, class: 'muted', style: 'padding-left:29px', text: per && per.pending ? t('anPeriodWaiting') : t('anNoReadings') })));
        return;
      }
      rows.filter((x) => open || needs(x)).forEach((sr) => {
        const sm = sr.summary;
        const on = sel && sel.id === sr.id;
        const pick = () => select({ agentId: sr.agentId, limitKey: sr.limitKey }, false);
        const tr = h('tr', { class: 'row' + (on ? ' on' : ''), onclick: pick });
        tr.appendChild(h('td', null, h('button', { class: 'wname', type: 'button', 'aria-pressed': String(!!on), title: t('anRowHint'), text: windowLabel(sr) })));
        const now = h('td');
        if (sm.latest) {
          const bar = h('span', { class: 'meter' }, h('i', { style: 'width:' + sm.latest.pct + '%;background:' + health(sm.latest.pct) }));
          now.appendChild(h('span', { class: 'now num' }, h('b', { text: fNum(sm.latest.pct) + '%' }), bar));
          if (sm.latest.stale) now.appendChild(h('span', { class: 'small', text: t('anReadingFrom', { ago: fAgo(sm.latest.t, m.now) }) }));
        }
        tr.appendChild(now);
        tr.appendChild(h('td', null, sparkline(sr)));
        tr.appendChild(h('td', { class: 'num' }, sm.coverage.coveredDays ? ofN('anOfDays', sm.coverage.activeDays, sm.coverage.coveredDays) : h('span', { class: 'muted', text: '—' })));
        const zero = h('td', { class: 'num' });
        if (sm.zero.identified) zero.textContent = ofN('anOfCycles', sm.zero.cycles, sm.zero.identified);
        else if (sm.zero.unidentifiedSeen) zero.appendChild(h('span', { title: t('anZeroSeenTip'), text: t('anZeroSeen') }));
        else zero.appendChild(h('span', { class: 'muted', text: '—' }));
        tr.appendChild(zero);
        const util = h('td', { class: 'num' });
        if (sm.util.cycles) {
          const allTight = sm.util.tight === sm.util.cycles;
          util.appendChild(document.createTextNode(t(allTight ? 'anUtilAbout' : 'anUtilAtLeast', { n: fNum(sm.util.avgUsed) })));
          util.appendChild(h('span', { class: 'small', text: sm.util.cycles === 1 ? t('anUtilCycle') : t('anUtilCycles', { n: sm.util.cycles }) }));
        } else if (sm.cycles.some((c) => c.util.why === 'not_seen_near_reset')) {
          util.appendChild(h('span', { class: 'muted', title: t('anUtilNoneTip'), text: t('anUtilNone') }));
        } else util.appendChild(h('span', { class: 'muted', text: '—' }));
        tr.appendChild(util);
        tr.appendChild(qualityCell(sm));
        body.appendChild(tr);
      });
    });
    table.appendChild(body);
    host.textContent = '';
    host.appendChild(h('div', { class: 'tablewrap' }, table));
  }

  // ---- detail -------------------------------------------------------------
  function renderDetail() {
    const sec = $('detail');
    if (!sec) return;
    const m = state.model;
    const sr = selectedSeries();
    sec.textContent = '';
    hideTip();
    sec.appendChild(h('h2', { text: t('anDetail') }));

    const agentsWithData = AGENTS.map((a) => a.id).filter((id) => m.series.some((x) => x.agentId === id));
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': t('anPickQuota') });
    chips.appendChild(h('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.sel === 'all'), text: t('anAllQuotas'), onclick: () => select('all', false) }));
    agentsWithData.forEach((id) => {
      const firstOf = m.series.find((x) => x.agentId === id);
      chips.appendChild(h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(!!sr && sr.agentId === id),
        onclick: () => select({ agentId: id, limitKey: (sr && sr.agentId === id ? sr : firstOf).limitKey }, false),
      }, h('span', { class: 'dot', style: '--c:' + colorOf(id) }), agentName(id)));
    });
    const pick = h('div', { class: 'pick' }, chips);
    if (sr) {
      const windows = m.series.filter((x) => x.agentId === sr.agentId);
      if (windows.length > 1) {
        const seg = h('div', { class: 'seg', role: 'group', 'aria-label': t('anPickWindow') });
        windows.forEach((w) => seg.appendChild(h('button', {
          type: 'button', 'aria-pressed': String(w.id === sr.id), text: windowLabel(w),
          onclick: () => select({ agentId: w.agentId, limitKey: w.limitKey }, false),
        })));
        pick.appendChild(seg);
      }
    }
    sec.appendChild(pick);

    const grid = h('div', { class: 'grid series', style: sr ? '--c:' + colorOf(sr.agentId) : null });
    sec.appendChild(grid);
    if (!sr) {
      const heat = panel('anHeatTitle', 'anHeatSubAll', 'heat');
      grid.appendChild(heat.el);
      drawHeat(heat.chart, heat.el, m.series.filter((x) => x.known).map((x) => x.summary.heat), true);
      grid.appendChild(h('p', { class: 'note', style: 'grid-column:span 12', text: t('anAllHint') }));
      return;
    }
    const trend = panel('anTrendTitle', 'anTrendSub');
    const daily = panel('anDailyTitle', 'anDailySub', null, true);
    const heat = panel('anHeatTitle', 'anHeatSub', 'heat', true);
    const cycles = panel('anCyclesTitle', 'anCyclesSub');
    [trend, daily, heat, cycles].forEach((p) => grid.appendChild(p.el));
    drawTrend(trend.chart, trend.el, sr);
    drawDaily(daily.chart, daily.el, sr);
    drawHeat(heat.chart, heat.el, [sr.summary.heat], false);
    drawCycles(cycles.el, sr);
  }

  function panel(titleKey, subKey, extraClass, half) {
    const chart = h('div', { class: 'chart' + (extraClass ? ' ' + extraClass : '') });
    const el = h('div', { class: 'panel' + (half ? ' half' : '') },
      h('h3', { text: t(titleKey) }), h('p', { class: 'sub', text: t(subKey) }), chart);
    return { el, chart };
  }
  function legend(items) {
    return h('div', { class: 'legend' }, items.map((it) => h('span', null, h('i', { class: 'k ' + it[0] }), it[1])));
  }
  function tableView(head, rows, caption) {
    const table = h('table', { class: 'd' }, h('thead', null, h('tr', null, head.map((c) => h('th', { scope: 'col', text: c })))));
    const body = h('tbody');
    rows.forEach((r) => body.appendChild(h('tr', null, r.map((c) => h('td', { text: c })))));
    table.appendChild(body);
    return h('details', { class: 'tbl' }, h('summary', { text: t('anAsTable') }),
      caption ? h('p', { class: 'foot', text: caption }) : null, h('div', { class: 'scroll' }, table));
  }
  // Which period days get a label: about eight, always including today.
  // (fewer when the plot is narrow, so labels never run into each other).
  function tickDays(range, plotWidth) {
    const n = range.dayStarts.length;
    const fit = Math.max(2, Math.min(8, Math.floor((plotWidth || 600) / 66)));
    const step = Math.max(1, Math.ceil(n / fit));
    return range.dayStarts.filter((d, i) => (n - 1 - i) % step === 0);
  }

  // Remaining quota over real time.
  function drawTrend(host, panelEl, sr) {
    const m = state.model;
    const a = sr.analysis;
    const W = Math.max(320, host.clientWidth || 900);
    const H = 262;
    const mg = { l: 40, r: 14, t: 14, b: 40 };
    const pw = W - mg.l - mg.r;
    const ph = H - mg.t - mg.b;
    const x = (t0) => mg.l + (t0 - m.range.from) / (m.range.to - m.range.from) * pw;
    const y = (p) => mg.t + (100 - p) / 100 * ph;
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': t('anTrendTitle') + ' — ' + seriesName(sr) + '. ' + t('anChartKeys') });
    [0, 25, 50, 75, 100].forEach((p) => {
      svg.appendChild(s('line', { class: p === 0 ? 'axis' : 'gl', x1: mg.l, x2: W - mg.r, y1: y(p), y2: y(p) }));
      svg.appendChild(s('text', { x: mg.l - 8, y: y(p) + 4, 'text-anchor': 'end', text: p + '%' }));
    });
    tickDays(m.range, pw).forEach((d) => {
      svg.appendChild(s('line', { class: 'gl', x1: x(d), x2: x(d), y1: y(0), y2: y(0) + 4 }));
      const edge = x(d) > W - mg.r - 44;
      svg.appendChild(s('text', { x: edge ? W - mg.r : x(d) + 2, y: H - 6, 'text-anchor': edge ? 'end' : 'start', text: m.range.days <= 7 ? fDay(d) : fDate(d) }));
    });

    // Reset markers (reference lines), only while there are few enough to read.
    const resets = [];
    a.cycles.forEach((c) => { if (c.identified && c.resetAt > m.range.from && c.resetAt <= m.range.to) resets.push(c.resetAt); });
    const showResets = resets.length > 0 && resets.length <= 30;
    if (showResets) resets.forEach((r) => svg.appendChild(s('line', { class: 'reset', x1: x(r), x2: x(r), y1: mg.t, y2: y(0) })));

    const g = lineGeometry(sr, m.range, x, y);
    if (g.paths.length) svg.appendChild(s('path', { class: 'line', d: g.paths.join('') }));
    g.singles.forEach((c) => svg.appendChild(s('circle', { class: 'pt', cx: c[0], cy: c[1], r: 4 })));
    // Every reading gets a dot while there are few enough to tell apart.
    const has = g.i0 >= 0;
    if (has && g.i1 - g.i0 < 60) {
      for (let i = g.i0; i <= g.i1; i++) {
        const r = a.runs[i];
        if (r.t0 >= m.range.from) svg.appendChild(s('circle', { class: 'pt', cx: x(r.t0), cy: y(r.pct), r: 3.5 }));
        if (r.t1 > r.t0) svg.appendChild(s('circle', { class: 'pt', cx: x(r.t1), cy: y(r.pct), r: 3.5 }));
      }
    }

    // 0% reached, once per cycle.
    const zeros = [];
    a.cycles.forEach((c) => { if (c.zeroAt != null && c.zeroAt >= m.range.from && c.zeroAt <= m.range.to) zeros.push(c.zeroAt); });
    if (zeros.length <= 80) zeros.forEach((z) => svg.appendChild(s('circle', { class: 'zero', cx: x(z), cy: y(0), r: 4.5 })));

    // Coverage ribbon: where comparable readings exist. Blank = not watched.
    const ry = y(0) + 9;
    let span = null;
    const flush = () => { if (span) svg.appendChild(s('rect', { class: 'cov', x: x(span[0]), y: ry, width: Math.max(1.5, x(span[1]) - x(span[0])), height: 4, rx: 2 })); span = null; };
    for (let i = taLowerBound(a.intervals, 'a', m.range.from - TA_DAY); i < a.intervals.length; i++) {
      const iv = a.intervals[i];
      if (iv.a > m.range.to) break;
      if (iv.kind !== 'ok' || iv.b <= m.range.from) continue;
      const from = Math.max(iv.a, m.range.from);
      if (span && from <= span[1]) span[1] = Math.max(span[1], iv.b);
      else { flush(); span = [from, iv.b]; }
    }
    flush();
    const fails = ((m.events && m.events[sr.agentId]) || []).filter((e) => e.t >= m.range.from && e.t <= m.range.to);
    const showFails = fails.length > 0 && fails.length <= 160;
    if (showFails) fails.forEach((e) => {
      const fx = x(e.t);
      svg.appendChild(s('line', { class: 'failx', x1: fx - 3, x2: fx + 3, y1: ry - 1, y2: ry + 5 }));
      svg.appendChild(s('line', { class: 'failx', x1: fx - 3, x2: fx + 3, y1: ry + 5, y2: ry - 1 }));
    });

    const cross = s('line', { class: 'cross', y1: mg.t, y2: y(0), visibility: 'hidden' });
    const dot = s('circle', { class: 'pt', r: 5, visibility: 'hidden' });
    svg.appendChild(cross);
    svg.appendChild(dot);
    // A mark is one end of a run: index = 2 × (run − first run) + (0 start | 1 end).
    // Runs with a single reading have no separate end.
    const count = has ? 2 * (g.i1 - g.i0 + 1) : 0;
    const runAt = (k) => a.runs[g.i0 + (k >> 1)];
    const valid = (k) => k >= 0 && k < count && ((k & 1) === 0 ? runAt(k).t0 >= m.range.from : runAt(k).t1 > runAt(k).t0);
    const timeOf = (k) => ((k & 1) ? runAt(k).t1 : runAt(k).t0);
    const step = (k, dir) => { let n = k + dir; while (n >= 0 && n < count && !valid(n)) n += dir; return n >= 0 && n < count ? n : k; };
    const show = (k, cx, cy) => {
      const ri = g.i0 + (k >> 1);
      const r = a.runs[ri];
      const end = (k & 1) === 1;
      const tt = end ? r.t1 : r.t0;
      const px = x(tt);
      const py = y(r.pct);
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
      const link = a.links[ri];
      const at = (u) => (taLocalDayStart(u) === taLocalDayStart(tt) ? fTime(u) : fDateTime(u));
      let change;
      if (end) change = t('anTipFlat', { time: at(r.t0), n: r.n });
      else if (!link) change = t('anTipFirst');
      else if (link.kind === 'ok') change = link.dec > 0 ? t('anTipDec', { n: fPp(link.dec), time: at(link.a) }) : t('anTipSame', { time: at(link.a) });
      else change = t('anTipNotCompared', { why: t('anWhy' + link.kind.charAt(0).toUpperCase() + link.kind.slice(1)) });
      const reset = r.resetAt != null
        ? t('anTipResets', { when: fDateTime(r.resetAt) }) + ' (' + t(r.quality === 'confirmed' ? 'anQualConfirmed' : 'anQualEstimated') + ')'
        : t('anTipResetUnknown');
      const where = cx == null ? markPoint(svg, px, py) : [cx, cy];
      showTip([tipLine('when', fDateTime(tt)), tipLine('b', t('anTipLeft', { n: fNum(r.pct) })), tipLine('', change), tipLine('q', reset),
        tipLine('q', t(r.src === 'api' ? 'anSrcApi' : 'anSrcDom'))], where[0], where[1]);
    };
    const clear = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
    wireMarks(svg, count, (e) => {
      if (!count) return null;
      const box = svg.getBoundingClientRect();
      const vx = (e.clientX - box.left) / box.width * W;
      if (vx < mg.l - 6 || vx > W - mg.r + 6) return null;
      const tt = m.range.from + (vx - mg.l) / pw * (m.range.to - m.range.from);
      // Nearest mark among the run that starts after the pointer and the one before it.
      const j = Math.min(g.i1, Math.max(g.i0, taLowerBound(a.runs, 't0', tt)));
      let best = null;
      [2 * (j - g.i0), 2 * (j - g.i0) - 1, 2 * (j - g.i0) - 2].forEach((k) => {
        if (valid(k) && (best == null || Math.abs(timeOf(k) - tt) < Math.abs(timeOf(best) - tt))) best = k;
      });
      return best;
    }, show, clear, (active, key) => {
      if (active < 0) return step(count, -1);
      if (key === 'ArrowRight') return step(active, 1);
      if (key === 'ArrowLeft') return step(active, -1);
      if (key === 'Home') return step(-1, 1);
      if (key === 'End') return step(count, -1);
      return active;
    });
    host.appendChild(svg);

    const items = [['line', seriesName(sr)], ['covk', t('anLegendCovered')]];
    if (showResets) items.push(['dash', t('anLegendReset')]);
    if (zeros.length && zeros.length <= 80) items.push(['ring', t('anLegendZero')]);
    if (showFails) items.push(['x', t('anLegendFail')]);
    panelEl.appendChild(legend(items));
    const last = [];
    for (let i = g.i1; has && i >= g.i0 && last.length < 60; i--) last.push(a.runs[i]);
    panelEl.appendChild(tableView([t('anThDate'), t('anThTime'), t('anThLeft'), t('anThReadings')],
      last.map((r) => [fDateLong(r.t0), fTime(r.t0), fNum(r.pct) + '%', fNum(r.n)]),
      t('anTableLatest', { n: last.length })));
  }

  // Bar with a rounded data end and a square foot on the baseline.
  function barPath(x0, yTop, w, yBase) {
    const r = Math.min(4, w / 2, Math.max(0, yBase - yTop));
    return 'M' + x0 + ' ' + yBase + 'V' + (yTop + r) + 'Q' + x0 + ' ' + yTop + ' ' + (x0 + r) + ' ' + yTop
      + 'H' + (x0 + w - r) + 'Q' + (x0 + w) + ' ' + yTop + ' ' + (x0 + w) + ' ' + (yTop + r) + 'V' + yBase + 'Z';
  }
  function niceMax(v) {
    if (v <= 10) return 10;
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    const f = v / pow;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
  }

  // Observed decrease per local day.
  function drawDaily(host, panelEl, sr) {
    const m = state.model;
    const days = sr.summary.daily;
    const W = Math.max(280, host.clientWidth || 440);
    const H = 216;
    const mg = { l: 40, r: 10, t: 18, b: 26 };
    const pw = W - mg.l - mg.r;
    const ph = H - mg.t - mg.b;
    const slot = pw / days.length;
    const bw = Math.max(1.5, Math.min(24, slot - (slot >= 5 ? 2 : 0.5)));
    const top = niceMax(days.reduce((mx, d) => Math.max(mx, d.confirmed + d.unconfirmed), 0));
    const y = (v) => mg.t + (1 - v / top) * ph;
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': t('anDailyTitle') + ' — ' + seriesName(sr) + '. ' + t('anChartKeys') });
    [0, top / 2, top].forEach((v) => {
      svg.appendChild(s('line', { class: v === 0 ? 'axis' : 'gl', x1: mg.l, x2: W - mg.r, y1: y(v), y2: y(v) }));
      svg.appendChild(s('text', { x: mg.l - 8, y: y(v) + 4, 'text-anchor': 'end', text: fNum(v) }));
    });
    const labelled = {};
    tickDays(m.range, pw).forEach((d) => { labelled[d] = true; });
    const hl = s('rect', { class: 'hl', y: mg.t, height: ph, width: slot, visibility: 'hidden' });
    svg.appendChild(hl);
    let peak = -1;
    days.forEach((d, i) => { if (d.confirmed + d.unconfirmed > 0 && (peak < 0 || d.confirmed + d.unconfirmed > days[peak].confirmed + days[peak].unconfirmed)) peak = i; });
    days.forEach((d, i) => {
      const x0 = mg.l + i * slot + (slot - bw) / 2;
      const empty = d.coverMs === 0 && d.confirmed === 0 && d.unconfirmed === 0;
      if (empty) {
        const w = Math.min(8, bw);
        svg.appendChild(s('line', { class: 'nodata', x1: x0 + (bw - w) / 2 + 1, x2: x0 + (bw + w) / 2 - 1, y1: y(0) - 5, y2: y(0) - 5 }));
      }
      if (d.confirmed > 0) svg.appendChild(s('path', { class: 'bar' + (d.partial ? ' today' : ''), d: barPath(x0, Math.min(y(d.confirmed), y(0) - 1.5), bw, y(0)) }));
      if (d.unconfirmed > 0) {
        const base = d.confirmed > 0 ? y(d.confirmed) - 2 : y(0);
        const yTop = Math.min(y(d.confirmed + d.unconfirmed), base - 1.5);
        svg.appendChild(s('path', { class: 'bar un', d: barPath(x0, yTop, bw, base) }));
      }
      if (i === peak) svg.appendChild(s('text', { class: 'val', x: x0 + bw / 2, y: y(d.confirmed + d.unconfirmed) - 6, 'text-anchor': 'middle', text: fPp(d.confirmed + d.unconfirmed) }));
      if (d.partial) svg.appendChild(s('text', { x: Math.min(W - mg.r, mg.l + i * slot + slot / 2 + 16), y: H - 6, 'text-anchor': 'end', text: t('anToday') }));
      else if (labelled[d.t] && (days.length - 1 - i) * slot > 46) svg.appendChild(s('text', { x: mg.l + i * slot + slot / 2, y: H - 6, 'text-anchor': 'middle', text: m.range.days <= 7 ? fDay(d.t) : fDate(d.t) }));
    });
    const show = (i, cx, cy) => {
      const d = days[i];
      hl.setAttribute('x', mg.l + i * slot); hl.setAttribute('visibility', 'visible');
      const empty = d.coverMs === 0 && d.confirmed === 0 && d.unconfirmed === 0;
      const nodes = [tipLine('when', fDateLong(d.t) + (d.partial ? ' — ' + t('anTodaySoFar') : ''))];
      if (empty) nodes.push(tipLine('', t('anTipNoData')));
      else {
        nodes.push(tipLine('b', t('anTipConfirmed', { n: fPp(d.confirmed) })));
        if (d.unconfirmed > 0) nodes.push(tipLine('', t('anTipUnconfirmed', { n: fPp(d.unconfirmed) })));
        nodes.push(tipLine('q', t('anTipCovered', { h: fNum(d.coverMs / TA_HOUR, 1), n: fNum(d.samples) })));
      }
      const where = cx == null ? markPoint(svg, mg.l + i * slot + slot / 2, y(d.confirmed + d.unconfirmed)) : [cx, cy];
      showTip(nodes, where[0], where[1]);
    };
    wireMarks(svg, days.length, (e) => {
      const r = svg.getBoundingClientRect();
      const vx = (e.clientX - r.left) / r.width * W;
      if (vx < mg.l || vx > W - mg.r) return null;
      return Math.min(days.length - 1, Math.floor((vx - mg.l) / slot));
    }, show, () => hl.setAttribute('visibility', 'hidden'));
    host.appendChild(svg);

    const items = [['sw', t('anLegendConfirmed')]];
    if (days.some((d) => d.unconfirmed > 0)) items.push(['sw un', t('anLegendUnconfirmed')]);
    if (days.some((d) => d.coverMs === 0 && d.confirmed === 0 && d.unconfirmed === 0)) items.push(['nd', t('anLegendNoData')]);
    panelEl.appendChild(legend(items));
    if (sr.summary.straddle.confirmed > 0) panelEl.appendChild(h('p', { class: 'foot', text: t('anStraddle', { n: fPp(sr.summary.straddle.confirmed) }) }));
    panelEl.appendChild(tableView([t('anThDate'), t('anThConfirmed'), t('anThUnconfirmed'), t('anThHours'), t('anThReadings')],
      days.slice().reverse().map((d) => [fDateLong(d.t), fPp(d.confirmed), fPp(d.unconfirmed), fNum(d.coverMs / TA_HOUR, 1), fNum(d.samples)])));
  }

  // Weekday × time of day: on what share of observed days did the quota fall?
  // Blocks are as narrow as the readings allow (1, 2, 3 or 6 hours): a fall
  // seen between two readings is only placed in a block when both readings
  // lie inside it. A fall that crosses a block edge is drawn as "possible".
  function drawHeat(host, panelEl, heats, multi) {
    const m = state.model;
    const heat = analyticsHeatGrid(heats);
    const B = heat.blocks;
    const names = t('anWeekdays').split(',');
    const W = Math.max(280, host.clientWidth || 440);
    const lw = 40;
    const gap = 2;
    const cw = Math.max(6, (W - lw) / B - gap);
    const ch = Math.max(14, Math.min(30, heat.hours === 1 ? cw : 26));
    const top = 18;
    const H = top + 7 * (ch + gap) + 4;
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': t('anHeatTitle') + '. ' + t('anChartKeys') });
    const labelEvery = heat.hours === 1 ? 3 : heat.hours === 2 ? 2 : 1;
    for (let b = 0; b < B; b += labelEvery) svg.appendChild(s('text', { x: lw + b * (cw + gap), y: 11, text: pad2(b * heat.hours) }));
    const level = (g) => (g.ratio == null ? 'cn' : g.ratio > 0.67 ? 'c3' : g.ratio > 0.34 ? 'c2' : g.ratio > 0 ? 'c1' : g.possibleDays > 0 ? 'cp' : 'c0');
    const pos = (w, b) => [lw + b * (cw + gap), top + w * (ch + gap)];
    for (let w = 0; w < 7; w++) {
      svg.appendChild(s('text', { x: 0, y: top + w * (ch + gap) + ch / 2 + 4, text: names[w] }));
      for (let b = 0; b < B; b++) {
        const g = heat.grid[w][b];
        const p = pos(w, b);
        const lv = level(g);
        // A cell seen on fewer than three days is drawn small: same colour
        // scale, visibly less to stand on.
        const inset = lv === 'cn' || lv === 'cp' ? 0.75 : (g.lowSample ? Math.min(cw, ch) * 0.24 : 0);
        svg.appendChild(s('rect', { class: 'cell ' + lv, x: p[0] + inset, y: p[1] + inset, width: cw - 2 * inset, height: ch - 2 * inset, rx: 3 }));
      }
    }
    const ring = s('rect', { class: 'focus', width: cw + 2, height: ch + 2, rx: 4, visibility: 'hidden' });
    svg.appendChild(ring);
    const span = (g) => pad2(g.hourFrom) + ':00–' + pad2(g.hourTo) + ':00';
    const show = (i, cx, cy) => {
      const w = Math.floor(i / B);
      const b = i % B;
      const g = heat.grid[w][b];
      const p = pos(w, b);
      ring.setAttribute('x', p[0] - 1); ring.setAttribute('y', p[1] - 1); ring.setAttribute('visibility', 'visible');
      const nodes = [tipLine('when', names[w] + ' ' + span(g))];
      if (g.ratio == null) nodes.push(tipLine('', t('anHeatTipNoData')));
      else {
        nodes.push(tipLine('b', g.activeDays ? fNum(g.ratio * 100) + '%' : t(g.possibleDays ? 'anHeatPossible' : 'anHeatNone')));
        nodes.push(tipLine('', t('anHeatTipRatio', { a: g.activeDays, b: g.coveredDays })));
        if (g.possibleDays) nodes.push(tipLine('q', t('anHeatTipPossible', { n: g.possibleDays })));
        if (!multi && g.pp > 0) nodes.push(tipLine('q', t('anHeatTipPp', { n: fPp(g.pp) })));
        if (g.lowSample) nodes.push(tipLine('q', t('anHeatLowSample')));
      }
      const where = cx == null ? markPoint(svg, p[0] + cw, p[1] + ch) : [cx, cy];
      showTip(nodes, where[0], where[1]);
    };
    const last = 7 * B - 1;
    wireMarks(svg, 7 * B, (e) => {
      const r = svg.getBoundingClientRect();
      const vx = (e.clientX - r.left) / r.width * W;
      const vy = (e.clientY - r.top) / r.height * H;
      const b = Math.floor((vx - lw) / (cw + gap));
      const w = Math.floor((vy - top) / (ch + gap));
      if (b < 0 || b >= B || w < 0 || w > 6) return null;
      return w * B + b;
    }, show, () => ring.setAttribute('visibility', 'hidden'), (active, key) => {
      if (active < 0) return Math.floor(9 / heat.hours); // first focus: Monday morning
      if (key === 'Home') return active - (active % B);
      if (key === 'End') return active - (active % B) + B - 1;
      if (key === 'ArrowRight') return Math.min(last, active + 1);
      if (key === 'ArrowLeft') return Math.max(0, active - 1);
      if (key === 'ArrowDown') return active + B <= last ? active + B : active;
      if (key === 'ArrowUp') return active - B >= 0 ? active - B : active;
      return active;
    });
    host.appendChild(svg);
    const cells = [].concat.apply([], heat.grid);
    const items = [['h hn', t('anHeatNoData')], ['h h0', t('anHeatNone')]];
    if (cells.some((g) => level(g) === 'cp')) items.push(['h hp', t('anHeatPossible')]);
    items.push(['h h1', t('anHeatLow')], ['h h2', t('anHeatMid')], ['h h3', t('anHeatHigh')]);
    if (cells.some((g) => g.lowSample)) items.push(['hs', t('anHeatLowSample')]);
    panelEl.appendChild(legend(items));
    const notes = [];
    if (heat.typicalStepMs != null) {
      notes.push(t(heat.hours === 1 ? 'anHeatRes1' : 'anHeatResN', { h: heat.hours, m: fNum(Math.max(1, Math.round(heat.typicalStepMs / TA_MIN))) }));
    }
    if (m.overview.coveredDays < 14) notes.push(t('anHeatShort', { n: m.overview.coveredDays }));
    if (notes.length) panelEl.appendChild(h('p', { class: 'foot', text: notes.join(' ') }));
    const head = [''];
    for (let b = 0; b < B; b++) head.push(heat.hours === 1 ? pad2(b) : pad2(b * heat.hours) + '–' + pad2((b + 1) * heat.hours));
    const cellText = (g) => (g.ratio == null ? '–' : g.activeDays + '/' + g.coveredDays + (g.possibleDays ? ' (+' + g.possibleDays + '?)' : ''));
    panelEl.appendChild(tableView(head, heat.grid.map((row, w) => [names[w]].concat(row.map(cellText))), t('anHeatTableNote')));
  }

  // Quota periods recognised by their reset time.
  function drawCycles(panelEl, sr) {
    const m = state.model;
    const list = sr.summary.cycles.filter((c) => c.cycle.identified).slice().reverse();
    if (!list.length) { panelEl.appendChild(h('p', { class: 'none', text: t('anCycNone') })); return; }
    const table = h('table', { class: 'cyc' }, h('thead', null, h('tr', null,
      ['anCycReset', 'anCycUsed', 'anCycLow', 'anCycNote'].map((k) => h('th', { scope: 'col', text: t(k) })))));
    const body = h('tbody');
    const WHY = { in_progress: 'anCycInProgress', no_reset_info: 'anCycNoReset', not_seen_near_reset: 'anCycNotSeen', unexplained_rise: 'anCycRise', window_unknown: 'anCycWindow' };
    (state.allCycles ? list : list.slice(0, 8)).forEach((row) => {
      const c = row.cycle;
      const u = row.util;
      const used = h('td', { class: 'num' });
      if (u.eligible) {
        const label = u.exact ? '100%' : t(u.tight ? 'anUtilAbout' : 'anUtilAtLeast', { n: fNum(u.usedPct) });
        used.appendChild(h('span', { class: 'used' }, h('span', { class: 'meter' }, h('i', { style: 'width:' + u.usedPct + '%' })), label));
      } else used.appendChild(h('span', { class: 'muted', text: '—' }));
      let note;
      if (!u.eligible) note = t(WHY[u.why] || 'anCycNoReset', { m: fNum(Math.round((u.limitMs || ANALYTICS_CFG.gapBaseMs) / TA_MIN)) }) + (u.why === 'in_progress' ? ' (' + t('anTipLeft', { n: fNum(c.lastPct) }) + ')' : '');
      else note = u.exact ? t('anCycExact') : t('anCycLastSeen', { m: fNum(Math.round(u.gapMs / TA_MIN)) });
      body.appendChild(h('tr', null,
        h('td', { class: 'num' }, fDateTime(c.resetAt), h('span', { class: 'small', text: t(c.quality === 'confirmed' ? 'anQualConfirmed' : 'anQualEstimated') })),
        used,
        h('td', { class: 'num' }, fNum(c.minPct) + '%', c.zeroAt != null ? h('span', { class: 'tag', style: 'color:var(--bad)', text: t('anCycZero') }) : null),
        h('td', { class: 'muted', text: note })));
    });
    table.appendChild(body);
    panelEl.appendChild(h('div', { style: 'overflow-x:auto' }, table));
    if (!state.allCycles && list.length > 8) {
      panelEl.appendChild(h('button', { class: 'btn link', type: 'button', style: 'margin-top:8px', text: t('anCycMore', { n: list.length }), onclick: () => { state.allCycles = true; renderDetail(); } }));
    }
    void m;
  }

  // ---- my data ------------------------------------------------------------
  const retentionDays = () => (ANALYTICS_CFG.retentionChoices.indexOf(Number(state.ctl && state.ctl.retentionDays)) >= 0
    ? Number(state.ctl.retentionDays) : ANALYTICS_CFG.retentionDays);
  // A note in the history itself (shown in exports): when recording was
  // paused or resumed, a new period began, or the retention setting changed.
  function note(scope, type, detail) {
    if (state.demo) return Promise.resolve();
    return store.event(scope, Date.now(), type, detail || '').catch(() => {});
  }

  function dataSection() {
    const m = state.model;
    const o = state.overview;
    const paused = state.ctl && state.ctl.paused;
    const off = !!state.demo;
    const keep = retentionDays();

    const facts = h('dl', { class: 'facts' });
    const fact = (label, value, help) => {
      facts.appendChild(h('dt', { text: label }));
      facts.appendChild(h('dd', null, value, help ? h('small', { text: help }) : null));
    };
    if (o && o.readings) {
      fact(t('anFactReadings'), fNum(o.readings), t(o.daysWithData === 1 ? 'anFactDays1' : 'anFactDays', { n: fNum(o.daysWithData) }));
      if (o.firstEverT != null) fact(t('anFactFirst'), fDateY(o.firstEverT));
      // Only worth a line once older days have been removed.
      if (o.earliestT != null && o.firstEverT != null && o.earliestT - o.firstEverT > TA_DAY) fact(t('anFactOldest'), fDateY(o.earliestT));
      if (o.latestT != null) fact(t('anFactLatest'), fAgo(o.latestT, m ? m.now : nowMs()));
    } else fact(t('anFactReadings'), '0');
    const pick = h('select', { id: 'retention', 'aria-label': t('anKeep'), disabled: off || null, onchange: (e) => changeRetention(Number(e.target.value)) },
      ANALYTICS_CFG.retentionChoices.map((d) => h('option', { value: String(d), selected: d === keep || null, text: t('anKeepDays', { n: d }) + (d === ANALYTICS_CFG.retentionDays ? ' ' + t('anKeepDefault') : '') })));
    fact(t('anKeep'), pick, t('anKeepHelp'));
    fact(t('anFactDisk'), h('span', { id: 'disk', text: state.disk ? fBytes(state.disk) : '—' }), t('anFactDiskHelp'));

    const left = h('div', null, h('p', { text: t('anPrivacy') }), facts, h('p', { class: 'meta', text: t('anLegacy') }));

    const ranges = [['period', t('anExpPeriod', { n: state.rangeDays })], ['7', t('anExpDays', { n: 7 })], ['30', t('anExpDays', { n: 30 })], ['90', t('anExpDays', { n: 90 })], ['all', t('anExpAll')]]
      .filter((r) => r[0] === 'period' || r[0] === 'all' || Number(r[0]) !== state.rangeDays);
    const range = h('select', { id: 'export-range', 'aria-label': t('anExpRange'), onchange: (e) => { state.exportRange = e.target.value; } },
      ranges.map((r) => h('option', { value: r[0], selected: r[0] === state.exportRange || null, text: r[1] })));
    const group = (title, body) => h('div', { class: 'group' }, h('h3', { text: title }), body);
    const row = function () { return h('div', { class: 'btnrow' }, Array.prototype.slice.call(arguments)); };
    const btn = (label, onclick, cls, disabled) => h('button', { class: 'btn' + (cls ? ' ' + cls : ''), type: 'button', text: label, onclick, disabled: disabled || null });

    const right = h('div', { class: 'controls' },
      group(t('anExport'), [
        row(h('label', { class: 'field', for: 'export-range', text: t('anExpRange') }), range, btn(t('anExportJson'), () => exportData('json')), btn(t('anExportCsv'), () => exportData('csv'))),
        h('small', { text: t('anExportHelp') }),
      ]),
      group(t('anAi'), [
        h('small', { text: t('anAiIntro') }),
        row(btn(t('anAiData'), () => exportData('json')), btn(t('anAiPrompt'), copyPrompt)),
        h('small', { class: 'care', text: t('anAiCare') }),
      ]),
      group(t('anRecordingGroup'), [
        row(btn(paused ? t('anResume') : t('anPause'), togglePause, paused ? 'primary' : '', off), btn(t('anNewPeriod'), askNewPeriod, '', off), btn(t('anClear'), askClear, 'danger', off)),
        h('small', { text: t('anPauseHelp') + ' ' + t('anNewPeriodHelp') }),
      ]));
    const method = h('details', { class: 'method' }, h('summary', { text: t('anMethod') }),
      h('ul', null, [1, 2, 3, 4, 5, 6, 7].map((i) => h('li', { text: t('anMethod' + i) }))));
    return h('section', { id: 'data' }, h('h2', { text: t('anData') }), h('div', { class: 'data' }, left, right),
      h('p', { class: 'meta diag', text: t('anDiag') }), method);
  }
  function refreshData() {
    const old = $('data');
    if (old) old.parentNode.replaceChild(dataSection(), old);
  }

  // Longer: takes effect at once, nothing to confirm. Shorter: show exactly
  // what would be deleted, offer an export, and change nothing on Cancel.
  async function changeRetention(days) {
    const cur = retentionDays();
    if (days === cur || ANALYTICS_CFG.retentionChoices.indexOf(days) < 0) return;
    const now = Date.now();
    const apply = async (prune) => {
      const ctl = Object.assign({}, state.ctl, { retentionDays: days });
      state.ctl = ctl;
      await setLocal({ analyticsCtl: ctl });
      try {
        if (prune) await store.prune(now, days);
        await note('_', 'retention', cur + '>' + days);
      } catch (e) { state.error = taErrorCode(e); }
      toast(t(days > cur ? 'anKeepLonger' : 'anKeepShorter', { n: days }));
      load();
    };
    if (days > cur) { await apply(false); return; }
    let cut;
    try { cut = await analyticsWithTimeout(store.wouldPrune(now, days), 8000); } catch (e) { state.error = taErrorCode(e); render(); return; }
    if (!cut.readings) { await apply(false); return; }
    let applied = false;
    openDialog((dlg, close) => {
      dlg.appendChild(h('h2', { text: t('anDlgKeepTitle', { n: days }) }));
      dlg.appendChild(h('ul', null,
        h('li', { text: t('anDlgKeep1', { readings: fNum(cut.readings), days: fNum(cut.days), from: fDateY(cut.fromT), to: fDateY(cut.toT) }) }),
        h('li', { text: t('anDlgKeep2') })));
      dlg.appendChild(h('div', { class: 'acts' },
        h('button', { class: 'btn', type: 'button', text: t('anCancel'), onclick: close, autofocus: true }),
        h('button', { class: 'btn', type: 'button', text: t('anDlgKeepExport'), onclick: () => exportData('json', 'all') }),
        h('button', { class: 'btn danger solid', type: 'button', text: t('anDlgKeepGo', { n: days }), onclick: async () => { applied = true; close(); await apply(true); } })));
      // Cancel, Escape or a click outside: the setting goes back to what it was.
      dlg.addEventListener('close', () => { if (!applied) refreshData(); }, { once: true });
    });
  }

  async function copyPrompt() {
    let ok = false;
    try { await navigator.clipboard.writeText(ANALYTICS_AI_PROMPT); ok = true; } catch (e) {
      const ta = h('textarea', { style: 'position:fixed;opacity:0' });
      ta.value = ANALYTICS_AI_PROMPT;
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
    }
    toast(t(ok ? 'anAiCopied' : 'anAiCopyFailed'));
  }

  async function togglePause() {
    const now = Date.now();
    const ctl = Object.assign({}, state.ctl);
    if (ctl.paused) { ctl.paused = false; ctl.resumedAt = now; } else { ctl.paused = true; ctl.pausedAt = now; }
    state.ctl = ctl;
    await setLocal({ analyticsCtl: ctl });
    note('_', ctl.paused ? 'pause' : 'resume');
    render();
  }

  function openDialog(build) {
    const dlg = $('dlg');
    dlg.textContent = '';
    const close = () => { if (dlg.open) dlg.close(); };
    build(dlg, close);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }

  function askClear() {
    openDialog((dlg, close) => {
      dlg.appendChild(h('h2', { text: t('anDlgClearTitle') }));
      dlg.appendChild(h('ul', null, ['anDlgClear1', 'anDlgClear2', 'anDlgClear3'].map((k) => h('li', { text: t(k) }))));
      dlg.appendChild(h('div', { class: 'acts' },
        h('button', { class: 'btn', type: 'button', text: t('anCancel'), onclick: close, autofocus: true }),
        h('button', { class: 'btn danger solid', type: 'button', text: t('anDlgClearGo'), onclick: async () => {
          close();
          try { await store.clear(); toast(t('anCleared')); } catch (e) { state.error = taErrorCode(e); }
          load();
        } })));
    });
  }

  function askResetDb() {
    openDialog((dlg, close) => {
      dlg.appendChild(h('h2', { text: t('anResetDb') }));
      dlg.appendChild(h('ul', null, h('li', { text: t('anResetDbConfirm') }), h('li', { text: t('anDlgClear3') })));
      dlg.appendChild(h('div', { class: 'acts' },
        h('button', { class: 'btn', type: 'button', text: t('anCancel'), onclick: close, autofocus: true }),
        h('button', { class: 'btn danger solid', type: 'button', text: t('anResetDb'), onclick: async () => {
          close();
          try { await store.destroy(); } catch (e) { /* load() reports whatever is still wrong */ }
          load();
        } })));
    });
  }

  function askNewPeriod() {
    const sr = selectedSeries();
    openDialog((dlg, close) => {
      dlg.appendChild(h('h2', { text: t('anDlgPeriodTitle') }));
      dlg.appendChild(h('ul', null, h('li', { text: t('anDlgPeriod1') })));
      const all = h('input', { type: 'radio', name: 'scope', value: 'all', checked: true });
      dlg.appendChild(h('label', null, all, t('anDlgPeriodAll')));
      let one = null;
      if (sr) {
        one = h('input', { type: 'radio', name: 'scope', value: 'one' });
        dlg.appendChild(h('label', null, one, t('anDlgPeriodOne', { name: agentName(sr.agentId) })));
      }
      dlg.appendChild(h('div', { class: 'acts' },
        h('button', { class: 'btn', type: 'button', text: t('anCancel'), onclick: close }),
        h('button', { class: 'btn primary', type: 'button', text: t('anDlgPeriodGo'), onclick: async () => {
          const ids = one && one.checked ? [sr.agentId] : AGENTS.map((a) => a.id);
          const ctl = analyticsAdvanceSeg(state.ctl, ids, Date.now());
          state.ctl = ctl;
          await setLocal({ analyticsCtl: ctl });
          if (one && one.checked) note(sr.agentId, 'period'); else note('_', 'period');
          close();
          toast(t('anPeriodStarted'));
          load();
        } })));
    });
  }

  // Export: the chosen range only, built in pieces so a long history never
  // has to exist as one string. Nothing leaves the device: the browser saves
  // a file, and what happens to it afterwards is up to the person.
  async function exportData(kind, rangeKey) {
    const now = nowMs();
    const key = rangeKey || state.exportRange;
    let from = 0;
    let label = 'all retained history';
    if (key === 'period' && state.model) { from = state.model.range.from; label = 'last ' + state.rangeDays + ' days (today included)'; }
    else if (key !== 'all' && key !== 'period') { from = analyticsRange(Number(key), now).from; label = 'last ' + Number(key) + ' days (today included)'; }
    let data;
    try {
      data = state.demo ? analyticsDemoData(now, state.demo) : await analyticsWithTimeout(store.query(from, now), 30000);
    } catch (e) { state.error = taErrorCode(e); render(); return; }
    if (from) data = analyticsClipData(data, from, now);
    const version = hasChrome && chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '';
    const parts = kind === 'csv' ? analyticsExportCsvParts(data)
      : analyticsExportParts(data, { now, version, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, demo: !!state.demo, from: from || undefined, to: now, rangeLabel: label });
    const blob = new Blob(parts, { type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const d = new Date(now);
    const span = key === 'all' ? 'all' : (key === 'period' ? state.rangeDays : Number(key)) + 'd';
    const a = h('a', { href: url, download: 'chief-token-officer-analytics-' + d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + '-' + span + (state.demo ? '-sample' : '') + '.' + kind });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    document.documentElement.dataset.exported = JSON.stringify({ kind, range: key, bytes: blob.size });
    toast(t('anExported'));
  }

  // ---- wiring -------------------------------------------------------------
  $('range').addEventListener('click', (e) => {
    const days = Number(e.target && e.target.dataset && e.target.dataset.range);
    if (!days || days === state.rangeDays) return;
    state.rangeDays = days;
    if (!state.demo) setLocal({ analyticsUi: { rangeDays: days, sel: state.sel } });
    applyStatic();
    load();
  });
  $('langs').addEventListener('click', (e) => {
    const lang = e.target && e.target.dataset && e.target.dataset.lang;
    if (!lang) return;
    setLang(lang, () => { Object.keys(fmtCache).forEach((k) => delete fmtCache[k]); render(); });
  });
  let resizeTimer = null;
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.model && state.model.series.length) renderDetail(); }, 150);
  });
  if (hasChrome && chrome.storage.onChanged) {
    let reloadTimer = null;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes) return;
      if (changes.uiLang && changes.uiLang.newValue && changes.uiLang.newValue !== currentLang()) {
        applyStoredLang(changes.uiLang.newValue);
        Object.keys(fmtCache).forEach((k) => delete fmtCache[k]);
        render();
      }
      if (changes.analyticsHealth) { state.health = changes.analyticsHealth.newValue || null; if (!state.demo) render(); }
      if (changes.analyticsCtl) {
        const before = JSON.stringify([(state.ctl || {}).seg, (state.ctl || {}).segTimes]);
        state.ctl = changes.analyticsCtl.newValue || {};
        // A new tracking period (from here or from the background) changes
        // what the current view may show.
        if (!state.demo) { if (JSON.stringify([state.ctl.seg, state.ctl.segTimes]) !== before) load(); else render(); }
      }
      // A new reading (or a failed one) landed: pick it up, without scraping.
      if (!state.demo && (changes.agents || changes.latestAttempts)) {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(load, 1200);
      }
    });
  }

  getLocal(['uiLang', 'analyticsCtl', 'analyticsHealth', 'analyticsUi', 'enabledAgents']).then((res) => {
    applyStoredLang(params.get('lang') || res.uiLang);
    state.ctl = res.analyticsCtl || {};
    state.health = res.analyticsHealth || null;
    state.enabled = res.enabledAgents || {};
    const ui = res.analyticsUi || {};
    const wanted = Number(params.get('range')) || ui.rangeDays;
    if ([7, 30, 90].indexOf(wanted) >= 0) state.rangeDays = wanted;
    if (!state.demo && ui.sel) { state.sel = ui.sel; state.selAuto = false; }
    if (params.get('sel')) {
      const bits = params.get('sel').split('|');
      state.sel = bits.length === 2 ? { agentId: bits[0], limitKey: bits[1] } : 'all';
      state.selAuto = false;
    }
    applyStatic();
    load();
  });
}());
