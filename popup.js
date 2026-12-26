// Chief Token Officer Side Panel Controller (Recovery R1 Rebuild)
// Single unified controller for Quotas, Ask AIs, Playbooks, Insights, Audit V1, Settings, Logs, and Share.

const SHARE_URLS = {
  en: 'https://chief-token-officer.philosophie.ai/en/',
  zh: 'https://chief-token-officer.philosophie.ai/zh/',
  fr: 'https://chief-token-officer.philosophie.ai/fr/',
};

const ui = {
  view: 'quotas', // quotas | ask | books | bookform | insights | audit | settings | logs
  store: {
    agents: {},
    history: [],
    latestAttempts: {},
    analyticsCtl: null,
    enabledAgents: {},
    autoRefresh: true,
    autoRefreshInterval: 60,
    notifyLow: true,
    moveReminder: true,
    showHair: true,
    floatBadge: true,
    checkUpdates: true,
    updateCheck: null,
    refresh: { running: false },
    captureLogs: [],
    featureLogs: [],
    tpPlaybooks: { pins: [], customs: [] },
    tpActivityCfg: { paused: false, retentionDays: 30, startedAt: null, pauses: [] },
    tpTasks: [],
    uiLang: 'en',
    uiTheme: 'dark',
    sitAt: null,
  },
  // Unified Ask AIs task state
  task: null,
  // Playbooks state
  bookFilter: '',
  editBookId: null,
  // Insights Activity heatmap state
  heatPage: 0,
  heatProvider: 'all',
  heatDayIndex: null,
  heatMode: 'day', // day | hour
  heatHour: -1,
  // Audit V1 state
  audit: {
    scope: '30',
    startDate: '',
    endDate: '',
    targets: [],
    focuses: ['effectiveness', 'friction', 'waste', 'quality', 'recommendations'],
    busy: false,
  },
  // Logs filter
  logFilter: 'all',
  toastTimer: null,
  activeSourceTab: null,
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('copiedDraft'));
    return true;
  } catch (e) {
    return false;
  }
}

function formatUpdatedClock(ts) {
  if (!Number.isFinite(ts)) return '';
  const lang = currentLang();
  const d = new Date(ts);
  if (lang === 'zh') {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm} 更新`;
  }
  const locale = lang === 'fr' ? 'fr-FR' : 'en-US';
  const timeStr = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: lang === 'en' });
  return t('updated', { time: timeStr });
}

function formatResetShort(resetAt, resetText, now) {
  if (Number.isFinite(resetAt)) {
    const ms = resetAt - now;
    if (ms <= 0) return t('resettingSoon');
    const mins = Math.floor(ms / 60000);
    const hrs = Math.floor(ms / 3600000);
    const days = Math.floor(ms / 86400000);
    if (days >= 1) return t('resetInDays', { n: days });
    if (hrs >= 1) return t('resetInHours', { n: hrs });
    return t('resetInMins', { n: Math.max(1, mins) });
  }
  return resetText ? String(resetText) : t('resetUnknown');
}

function localizeLimitLabel(label) {
  const map = {
    'Weekly (All models)': 'weeklyAll',
    'Session (5h)': 'session5h',
    Weekly: 'weekly',
    '5-hour limit': 'fiveHour',
    'Weekly (SuperGrok)': 'weeklyGrok',
    'Cursor Models': 'cursorModels',
    'Other Models': 'otherModels',
    'Current usage': 'currentUsage',
  };
  return map[label] ? t(map[label]) : String(label || '');
}

function localizeGrokSlice(name) {
  const key = { Chat: 'chat', 'Grok Build': 'build', 'App Builder': 'build', Automations: 'auto', Imagine: 'imagine', Voice: 'voice', API: 'api' }[name];
  return key ? t(key) : name;
}

function localizeReason(reason) {
  const map = {
    login_required: 'reasonLogin',
    usage_view_closed: 'reasonViewClosed',
    parse_failed: 'reasonParse',
    blank_page: 'reasonBlank',
    tab_timeout: 'reasonTimeout',
    section_missing: 'sectionMissing',
    incomplete_limits: 'partialLimits',
    stale_reading: 'stale2h',
  };
  return map[reason] ? t(map[reason]) : t('fetchFailed');
}

function formatTokensCompact(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

// ---------------------------------------------------------------------------
// 1. Quotas Cockpit View (Classic Chief Token Officer Visual Craft + quota-core.js)
// ---------------------------------------------------------------------------

const BD_COLOR = {
  Chat: '#5ccf9e',
  'App Builder': '#6E9BF5',
  'Grok Build': '#6E9BF5',
  Automations: '#e6b45c',
  Imagine: '#e57373',
  Voice: '#B78CF0',
  API: '#aab2c0',
};

function brandLogo(id, color, size) {
  const s = size || 20;
  const c = color || '#6fe0bc';
  const base = id === 'claude-chat' ? 'claude-code' : id === 'chatgpt' ? 'codex' : id;
  if (base === 'claude-code') {
    let ls = '';
    for (let i = 0; i < 12; i++) {
      const a = i * 30 * Math.PI / 180;
      ls += `<line x1="${(10 + 3.6 * Math.cos(a)).toFixed(1)}" y1="${(10 + 3.6 * Math.sin(a)).toFixed(1)}" x2="${(10 + 8.4 * Math.cos(a)).toFixed(1)}" y2="${(10 + 8.4 * Math.sin(a)).toFixed(1)}"/>`;
    }
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" aria-hidden="true"><g stroke="${c}" stroke-width="1.5" stroke-linecap="round">${ls}</g></svg>`;
  }
  if (base === 'codex') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="none" stroke="${c}" stroke-width="1.6" aria-hidden="true"><polygon points="10,3 16,6.5 16,13.5 10,17 4,13.5 4,6.5"/><circle cx="10" cy="10" r="2.2"/></svg>`;
  }
  if (base === 'grok-build') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="3.5" width="13" height="13" rx="4"/><line x1="7.5" y1="12.5" x2="12.5" y2="7.5"/></svg>`;
  }
  if (base === 'cursor') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="${c}" aria-hidden="true"><path d="M6 4 L15 10 L10.6 11 L13 15.6 L11 16.6 L8.6 12 L6 15 Z"/></svg>`;
  }
  if (base === 'grok-bot') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="6" width="13" height="10" rx="3"/><line x1="10" y1="3" x2="10" y2="6"/><circle cx="7.5" cy="11" r="1.1" fill="${c}" stroke="none"/><circle cx="12.5" cy="11" r="1.1" fill="${c}" stroke="none"/></svg>`;
  }
  if (base === 'gemini') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="${c}" aria-hidden="true"><path d="M10 2 C10 6.4 13.6 10 18 10 C13.6 10 10 13.6 10 18 C10 13.6 6.4 10 2 10 C6.4 10 10 6.4 10 2 Z"/></svg>`;
  }
  return `<span style="width:10px;height:10px;border-radius:3px;background:${c};display:inline-block"></span>`;
}

function ringSvg(pct, color, active) {
  const R = 28;
  const C = 2 * Math.PI * R;
  const clamped = active && typeof pct === 'number' && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const off = C * (1 - clamped / 100);
  const strokeColor = active ? color : 'var(--muted)';
  const trackDash = active ? '' : ' stroke-dasharray="4 3"';
  return `<svg width="66" height="66" viewBox="0 0 66 66" aria-hidden="true">
    <circle cx="33" cy="33" r="${R}" fill="none" stroke="var(--track)" stroke-width="6"${trackDash}/>
    ${active ? `<circle cx="33" cy="33" r="${R}" fill="none" stroke="${strokeColor}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}" transform="rotate(-90 33 33)"/>` : ''}
  </svg>`;
}

function ago(ts, now) {
  if (!Number.isFinite(ts)) return '';
  const m = Math.max(0, Math.round(((now || Date.now()) - ts) / 60000));
  if (m < 1) return t('justNow');
  if (m < 60) return t('minsAgo', { n: m });
  const h = Math.round(m / 60);
  if (h < 48) return t('hoursAgo', { n: h });
  return t('daysAgo', { n: Math.round(h / 24) });
}

function burnVerdict(series, resetAt, now) {
  const pts = (series || []).filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.pct)).sort((a, b) => a.t - b.t);
  if (pts.length < 2) return null;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const hours = (b.t - a.t) / 3600000;
  if (hours < 0.25) return null;
  const drop = a.pct - b.pct;
  if (drop <= 0.4) return { text: t('burnBarely'), color: 'var(--ink2)' };
  const perH = drop / hours;
  const perDay = perH * 24;
  const h2z = b.pct / perH;
  const h2r = Number.isFinite(resetAt) ? (resetAt - (now || Date.now())) / 3600000 : null;
  if (h2r != null && h2z > h2r) {
    return { text: t('burnTillReset', { n: Math.max(1, Math.round(perDay)) }), color: 'var(--good)' };
  }
  const eta = h2z < 48
    ? t('burnEmptyHours', { n: Math.max(1, Math.round(h2z)) })
    : t('burnEmptyDays', { n: Math.max(1, Math.round(h2z / 24)) });
  const color = h2r != null ? 'var(--bad)' : (h2z < 24 ? 'var(--bad)' : h2z < 72 ? 'var(--warn)' : 'var(--ink2)');
  return { text: t('burnLine', { n: Math.max(1, Math.round(perDay)), eta }) + (h2r != null ? t('burnBefore') : ''), color };
}

function breakdownBar(bd) {
  if (!bd || !bd.length) return '';
  const segs = bd.map((x) => {
    const c = BD_COLOR[x.name] || '#8a92a0';
    const p = Math.max(0, Math.min(100, +x.percent || 0));
    return `<i title="${esc(x.name)} ${formatQuotaPct(p)}" style="width:${p}%;background:${c}"></i>`;
  }).join('');
  const legend = bd.map((x) => {
    const lbl = localizeGrokSlice(x.name);
    const pctStr = formatQuotaPct(Math.max(0, Math.min(100, +x.percent || 0)));
    return currentLang() === 'zh' ? `${lbl} ${t('usedSuffix')} ${pctStr}` : `${lbl} ${pctStr} ${t('usedSuffix')}`;
  }).join(' · ');
  return `<div class="barwrap"><div class="t"><span>${esc(legend)}</span></div><div class="bar stacked">${segs}</div></div>`;
}

function buildSparkline(card, series) {
  if (!card.live || !series || series.length < 2) return '';
  const now = Date.now();
  const from = now - 7 * 86400000;
  const pts = series.filter((e) => e && e.t >= from && e.pct != null).slice().sort((a, b) => a.t - b.t);
  if (pts.length < 2) return '';
  const W = 100;
  const H = 26;
  const P = 2;
  const t0 = pts[0].t;
  const span = Math.max(pts[pts.length - 1].t - t0, 1);
  const xy = pts.map((e) => [
    ((e.t - t0) / span * W).toFixed(1),
    (P + (100 - e.pct) / 100 * (H - 2 * P)).toFixed(1),
  ]);
  const line = xy.map((p) => p.join(',')).join(' ');
  const area = `0,${H} ${line} ${W},${H}`;
  const color = card.color || card.toneColor || '#6fe0bc';
  return `<div class="spark" title="${esc(t('spark7d'))}">
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="${esc(t('spark7d'))}">
      <polygon points="${area}" fill="${color}" fill-opacity="0.12"/>
      <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>
    </svg>
  </div>`;
}

// Authentic 24-lock balding/regrowing Hair Mascot SVG (from classic Chief Token Officer)
const HAIR_LOCKS = [
  [29, 41, 27, 49, 27, 55, 4.0], [33, 39, 32, 49, 31, 56, 4.2], [37, 38, 37, 49, 36, 57, 4.4],
  [43, 38, 43, 49, 44, 57, 4.4], [47, 39, 48, 49, 49, 56, 4.2], [51, 41, 53, 49, 53, 55, 4.0],
  [35, 40, 34, 48, 33, 54, 3.6], [45, 40, 46, 48, 47, 54, 3.6], [22, 44, 18, 48, 17, 56, 3.8],
  [20, 40, 15, 42, 14, 50, 3.8], [21, 35, 16, 34, 14, 40, 4.0], [25, 32, 20, 30, 17, 34, 4.0],
  [58, 44, 62, 48, 63, 56, 3.8], [60, 40, 65, 42, 66, 50, 3.8], [59, 35, 64, 34, 66, 40, 4.0],
  [55, 32, 60, 30, 63, 34, 4.0], [30, 30, 28, 22, 26, 18, 5.2], [35, 28, 34, 20, 33, 16, 5.4],
  [40, 27, 40, 19, 40, 15, 5.6], [45, 28, 46, 20, 47, 16, 5.4], [50, 30, 52, 22, 54, 18, 5.2],
  [33, 31, 31, 24, 29, 20, 4.8], [40, 30, 40, 22, 40, 18, 5.0], [47, 31, 49, 24, 51, 20, 4.8],
];

function hairHead(pct) {
  const n = Math.max(0, Math.min(HAIR_LOCKS.length, Math.round((Math.max(0, Math.min(100, pct == null ? 100 : pct)) / 100) * HAIR_LOCKS.length)));
  const lockEl = (i, on) => {
    const [x0, y0, cx, cy, x1, y1, w] = HAIR_LOCKS[i];
    const d = `M${x0} ${y0} Q${cx} ${cy} ${x1} ${y1}`;
    return `<g class="h${on ? '' : ' off'}" style="--i:${i}"><path d="${d}" fill="none" stroke="#7a4a14" stroke-width="${(w + 1.6).toFixed(1)}" stroke-linecap="round"/><path d="${d}" fill="none" stroke="#c9842c" stroke-width="${w.toFixed(1)}" stroke-linecap="round"/></g>`;
  };
  let locks = '';
  for (let i = 16; i < HAIR_LOCKS.length; i++) locks += lockEl(i, i < n);
  for (let i = 8; i < 16; i++) locks += lockEl(i, i < n);
  for (let i = 0; i < 8; i++) locks += lockEl(i, i < n);
  const mouth = pct >= 60 ? 'M33 61.5 Q40 67.2 47 61.5' : pct >= 20 ? 'M34 63 H46' : 'M33 64.2 Q40 60.2 47 64.2';
  return `<svg viewBox="0 0 80 96" aria-hidden="true">
    <path d="M26 76 C26 70 31 68 40 72 C49 68 54 70 54 76 L52 96 H28 Z" fill="#3a4c68" stroke="#2a3548" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M28.5 77.5 C31 72.5 34.5 70.5 40 74 C45.5 70.5 49 72.5 51.5 77.5" fill="none" stroke="#5CD6B3" stroke-width="2.3" stroke-linecap="round"/>
    <circle cx="40" cy="86" r="5.2" fill="#101218"/><circle cx="40" cy="86" r="4.15" fill="#5CD6B3"/>
    <path fill="#101218" d="M40 82.4l1.5 3.3 3.3 1.5-3.3 1.5-1.5 3.3-1.5-3.3-3.3-1.5 3.3-1.5z"/>
    <path d="M35 71 h10 v9 H35 Z" fill="#f3c29a"/>
    <ellipse cx="20" cy="52" rx="5.2" ry="7.2" fill="#f3c29a" stroke="#c47a4a" stroke-width="1.8"/>
    <ellipse cx="60" cy="52" rx="5.2" ry="7.2" fill="#f3c29a" stroke="#c47a4a" stroke-width="1.8"/>
    <ellipse cx="40" cy="52" rx="22" ry="23" fill="#f3c29a" stroke="#c47a4a" stroke-width="2.15"/>
    <ellipse cx="40" cy="40" rx="9" ry="4.2" fill="#fff" opacity=".22"/>
    <g class="locks">${locks}</g>
    <g class="face">
      <path d="M27 48 Q31 46.4 35 48.2" fill="none" stroke="#3a2a20" stroke-width="1.55" stroke-linecap="round"/>
      <path d="M53 48 Q49 46.4 45 48.2" fill="none" stroke="#3a2a20" stroke-width="1.55" stroke-linecap="round"/>
      <ellipse cx="31" cy="53.2" rx="4.1" ry="4.8" fill="#fff"/><ellipse cx="49" cy="53.2" rx="4.1" ry="4.8" fill="#fff"/>
      <ellipse cx="31.4" cy="53.6" rx="2.3" ry="2.7" fill="#3a2416"/><ellipse cx="49.4" cy="53.6" rx="2.3" ry="2.7" fill="#3a2416"/>
      <circle cx="30.4" cy="52.2" r="1" fill="#fff"/><circle cx="48.4" cy="52.2" r="1" fill="#fff"/>
      <ellipse cx="24.5" cy="58.5" rx="4.2" ry="2.1" fill="#f0a090" opacity=".45"/>
      <ellipse cx="55.5" cy="58.5" rx="4.2" ry="2.1" fill="#f0a090" opacity=".45"/>
      <path d="${mouth}" fill="none" stroke="#3a2a20" stroke-width="2.1" stroke-linecap="round"/>
    </g>
  </svg>`;
}

function renderQuotaCard(card) {
  const now = Date.now();
  const isEmpty = card.state === 'no_data';
  const isFailed = card.state === 'failed';
  const isMissing = card.state === 'missing';
  const isStale = card.state === 'stale';
  const isPartial = card.state === 'partial';
  const isUnknown = card.state === 'unknown';
  const live = card.live && !isFailed && !isStale;

  const cls = ['card', isEmpty ? 'empty' : '', isFailed ? 'failed' : '', isStale ? 'stale' : ''].filter(Boolean).join(' ');
  const brandColor = card.color || '#6fe0bc';

  const headRight = card.plan
    ? `<span class="plan" title="${esc(card.plan)}">${esc(card.plan)}</span>`
    : (card.best ? `<span class="best-pill">${currentLang() === 'zh' ? '充裕' : 'Best'}</span>` : '');

  const series = (card.row && card.selected && typeof quotaHistory === 'function')
    ? quotaHistory(ui.store.history, card.row, card.selected)
    : [];
  const cycleSeries = (series.length && typeof quotaCycle === 'function') ? quotaCycle(series, now) : series;
  const est = live ? burnVerdict(cycleSeries, card.selectedResetAt, now) : null;

  // Secondary progress bars (show first secondary directly with colored fill bar, fold 3rd+ into <details>)
  const allSec = card.allSecondary || [];
  const renderSecBar = (s) => {
    const isIndepZero = s.scope === 'independent' && s.pct === 0;
    const extraTag = s.scope === 'independent' ? (currentLang() === 'zh' ? ' · 独立' : ' · indep.')
      : s.isSnapshot ? (currentLang() === 'zh' ? ' · 快照' : ' · snapshot')
      : s.scope === 'unknown' ? ' · ?' : '';
    const fillPct = typeof s.pct === 'number' && Number.isFinite(s.pct) ? Math.max(0, Math.min(100, s.pct)) : 0;
    const barColor = isIndepZero ? 'var(--bad)' : (live ? brandColor : 'var(--muted)');
    const valStyle = isIndepZero ? 'color:var(--bad);font-weight:700' : 'font-weight:600';
    return `<div class="barwrap">
      <div class="t"><span>${esc(localizeLimitLabel(s.label))}${esc(extraTag)}</span><span style="${valStyle}">${esc(s.displayPct)}</span></div>
      <div class="bar"><i style="width:${fillPct}%;background:${barColor}"></i></div>
    </div>`;
  };
  let secInStats = '';
  if (allSec.length >= 1) secInStats += renderSecBar(allSec[0]);
  if (card.id === 'grok-build' && card.breakdown && card.breakdown.length) {
    secInStats += breakdownBar(card.breakdown);
  }

  let bodyHtml = '';
  if (isEmpty) {
    bodyHtml = `<p class="qsub" style="margin-top:4px;font-size:12px;color:var(--ink2)">${esc(t('empty'))}</p>`;
  } else if (isUnknown && card.tokens && card.tokens.total != null) {
    const tokStr = formatTokensCompact(card.tokens.total);
    bodyHtml = `<div class="mid">
      <div class="ring">${ringSvg(0, brandColor, false)}<div class="c"><b class="sm">${esc(tokStr)}</b><span>TOKENS</span></div></div>
      <div class="stats"><div class="l0"><span>${esc(t('thisPeriod'))}</span><span class="r">${esc(t('resetUnknown'))}</span></div></div>
    </div>`;
  } else {
    const pctStr = card.displayPct || '—';
    const smallNum = pctStr.length >= 5 ? ' sm' : '';
    const numColor = live ? card.toneColor : 'var(--muted)';
    const labelText = card.selected ? localizeLimitLabel(card.selected.label) : '';
    // Q10: Failed card MUST NOT show a stale live reset countdown as if freshly read
    const subMeta = isFailed
      ? t('lastKnownOnly')
      : isStale
        ? (card.cached24h ? t('stale24h') : t('stale2h'))
        : formatResetShort(card.selectedResetAt, card.selectedResetText, now);
    bodyHtml = `<div class="mid">
      <div class="ring">${ringSvg(card.rawPct, brandColor, live && card.rawPct != null)}
        <div class="c"><b class="${smallNum.trim()}" style="color:${numColor}">${esc(pctStr)}</b>${card.rawPct != null ? `<span>${esc(t('left'))}</span>` : ''}</div>
      </div>
      <div class="stats">
        <div class="l0"><span>${esc(labelText || card.name)}</span><span class="r">${esc(subMeta)}</span></div>
        ${secInStats}
      </div>
    </div>`;
  }

  let extraWindows = '';
  if (allSec.length > 1) {
    extraWindows = `<details><summary>${esc(t('moreWindows', { n: allSec.length - 1 }))}</summary>${allSec.slice(1).map(renderSecBar).join('')}</details>`;
  }

  const burnHtml = est ? `<div class="burn" style="color:${est.color}">🔥 ${esc(est.text)}</div>` : '';
  const sparkHtml = buildSparkline(card, series);

  let notesHtml = '';
  if (isFailed) {
    notesHtml += `<div class="fail">⚠ ${esc(localizeReason(card.reason))}</div>`;
  } else if (isMissing) {
    notesHtml += `<div class="quota-note warn">⚠ ${esc(t('sectionMissing'))}</div>`;
  } else if (isStale) {
    notesHtml += `<div class="quota-note warn">⚠ ${esc(card.cached24h ? t('stale24h') : t('stale2h'))}</div>`;
  } else if (isPartial) {
    notesHtml += `<div class="quota-note warn">${esc(t('partialLimits'))}</div>`;
  }
  if (card.id === 'cursor' && card.independent && card.independent.length) {
    notesHtml += `<div class="qsub">${esc(t('independentPoolNote'))}</div>`;
  }
  if (card.id === 'gemini' && card.hasSnapshot) {
    notesHtml += `<div class="qsub">${esc(t('snapshotNote'))}</div>`;
  }
  if (card.id === 'codex' && card.credits) {
    notesHtml += `<details><summary>Credits</summary><small>${esc(t('credits', { n: card.credits }))}</small></details>`;
  }

  let actionsHtml = '';
  if (isFailed || isEmpty || isStale) {
    actionsHtml = `<div class="card-actions">
      <button type="button" class="smallbtn" data-act="retryOne" data-id="${esc(card.id)}">${esc(t('retryCard'))}</button>
      <button type="button" class="quiet smallbtn" data-open="${esc(card.id)}">${esc(t('openPage'))} ↗</button>
    </div>`;
  }

  const footLeft = [];
  if (card.id === 'grok-bot') footLeft.push(currentLang() === 'zh' ? '仅观测' : 'Quota-only');
  else if (card.credits) footLeft.push(t('credits', { n: card.credits }));
  else if (card.tokens && card.tokens.total != null && card.rawPct != null) footLeft.push(t('tokens', { n: formatTokensCompact(card.tokens.total) }));
  else if (card.plan) footLeft.push(card.plan);
  const footRight = card.at ? t('lastSuccess', { time: ago(card.at, now) }) : '';

  return `<article class="${cls}" data-agent="${esc(card.id)}">
    <div class="chead">
      <div class="name">${brandLogo(card.id, brandColor, 20)}<span class="name-text">${esc(card.name)}</span></div>
      ${headRight}
    </div>
    ${bodyHtml}
    ${extraWindows}
    ${burnHtml}
    ${sparkHtml}
    ${notesHtml}
    ${actionsHtml}
    ${(footLeft.length || footRight) ? `<div class="foot"><span>${esc(footLeft.join(' · '))}</span><span>${esc(footRight)}</span></div>` : ''}
  </article>`;
}

function computeHairPct(cards) {
  const livePcts = (cards || []).filter((c) => c.live && c.rawPct != null).map((c) => c.rawPct);
  const avg = livePcts.length ? Math.round(livePcts.reduce((s, n) => s + n, 0) / livePcts.length) : 100;
  const sitMins = ui.store.sitAt ? Math.floor((Date.now() - ui.store.sitAt) / 60000) : 0;
  return Math.max(0, Math.min(avg, Math.round(100 - (sitMins / 120) * 100)));
}

// Older installs can retain the previous site URL through a failed update check.
// Match only its HTTPS authority and keep the path, query and fragment intact.
function updateNoticeUrl(url) {
  if (!url) return SHARE_URLS.en;
  return String(url).replace(/^https:\/\/token-police\.philosophie\.ai(?::443)?(?:\/|(?=[?#]|$))/i, UPDATE_PAGE);
}

function renderQuotasView() {
  const cards = evaluateAllQuotas(ui.store).filter((c) => c.enabled !== false);
  const paused = !!(ui.store.analyticsCtl && ui.store.analyticsCtl.paused);
  const ver = chrome.runtime.getManifest().version;
  const upd = ui.store.updateCheck;
  const hasNewer = ui.store.checkUpdates !== false && updateAvailable(upd, ver);
  const updateLabel = ui.store.checkUpdates === false ? 'updatesOff'
    : upd?.failedAt ? 'updateFailed' : upd?.latest ? 'upToDate' : 'updatePending';

  let mascotHtml = '';
  if (ui.store.showHair !== false) {
    const hairPct = computeHairPct(cards);
    const hairColor = hairPct >= 50 ? 'var(--good)' : hairPct >= 20 ? 'var(--warn)' : 'var(--bad)';
    mascotHtml = `<div class="mascot-strip">
      <div class="mascot-left">
        <div class="mascot-mini mascot">${hairHead(hairPct)}</div>
        <div>
          <div style="font-size:12px;font-weight:650">${esc(t('hairLabel'))} <span style="color:${hairColor}">${hairPct}%</span></div>
          <small>${esc(t('actHint'))}</small>
        </div>
      </div>
      <button type="button" class="smallbtn" data-act="openRest">${esc(t('moveReminder'))}</button>
    </div>`;
  }

  return `<div class="quotas-shell">
    <div class="heading">
      <div>
        <h2 style="display:inline-block;margin-right:8px">${esc(t('navQuotas'))}</h2>
        <small>${esc(t('tightestHint'))}</small>
      </div>
      <button type="button" id="analytics-open" class="quiet smallbtn" data-act="openAnalytics">${esc(t('analyticsLink'))}</button>
    </div>
    <div id="grid" class="quota-grid">${cards.map(renderQuotaCard).join('')}</div>
    ${mascotHtml}
    <div class="ver-foot">
      <span>v${esc(ver)} · ${hasNewer ? `<a href="${esc(updateNoticeUrl(upd.url))}" target="_blank" rel="noopener">${esc(t('updateAvail', { v: upd.latest }))}</a>` : esc(t(updateLabel))} · ${esc(paused ? t('recordingOff') : t('recordingOn'))}</span>
      <a href="${esc(SHARE_URLS[currentLang()] || SHARE_URLS.en)}" target="_blank" rel="noopener">chief-token-officer.philosophie.ai ↗</a>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// 2. Unified Ask AIs View (Single Surface — Zero Jump to Legacy Forms)
// ---------------------------------------------------------------------------

function queryActiveAiTab() {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.query) return resolve(null);
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || tab.id == null) return resolve(null);
      chrome.tabs.sendMessage(tab.id, { type: 'tpReadThread', opts: { scrollToTop: true } }, { frameId: 0 }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok) return resolve({ tab, thread: null });
        resolve({ tab, thread: res });
      });
    });
  });
}

async function initTask(taskId, opts) {
  const o = opts || {};
  const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
  if (taskId === 'audit') {
    await prepareAuditDefaults();
    ui.view = 'audit';
    renderActiveView();
    return;
  }
  const pb = tpPlaybookById(taskId, customs);
  if (pb && pb.inPlace) {
    const pack = tpLangPack(currentLang());
    const text = (pack[taskId] && pack[taskId].prompt) || '';
    const active = await queryActiveAiTab();
    if (active && active.tab && active.tab.id != null && text) {
      chrome.tabs.sendMessage(active.tab.id, { type: 'tpInPlaceFill', text }, { frameId: 0 }, async (res) => {
        if (!chrome.runtime.lastError && res && res.ok) {
          toast(t('statusPrefilled'));
        } else {
          await copyText(text);
          toast(res && res.reason === 'draft_kept' ? t('statusDraftKept') : t('copiedDraft'));
        }
      });
    } else if (text) {
      await copyText(text);
    }
    return;
  }

  const active = o.thread ? { tab: o.tab || null, thread: o.thread } : await queryActiveAiTab();
  const thread = active && active.thread;
  const sourceSite = (thread && thread.sourceSite) || null;
  const cards = evaluateAllQuotas(ui.store);
  const rec = recommendTargets({
    sourceId: sourceSite,
    taskId,
    kind: o.kind || null,
    quotaCards: cards,
    customs,
  });

  const isWhole = tpIsWholeThreadTask(taskId);
  const isNew = tpIsNewTask(taskId, customs);
  const defaultMode = o.mode
    || (isWhole ? 'all'
      : isNew ? 'new'
      : taskId === 'code' ? 'code'
      : (thread && thread.selection) ? 'selection'
      : 'pair');

  const chosenTargets = o.targetId ? [o.targetId] : (rec.pick ? [rec.pick] : []);
  const messages = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  const anchor = o.anchor != null ? Math.min(messages.length, Math.max(1, Number(o.anchor))) : ((thread && thread.anchor) || messages.length);

  ui.task = {
    taskId,
    sourceTabId: active && active.tab ? active.tab.id : null,
    sourceWindowId: active && active.tab ? active.tab.windowId : null,
    sourceSite,
    sourceName: (thread && thread.sourceName) || '',
    sourceConversationId: (thread && thread.conversationId) || '',
    sourceBranchSig: (thread && thread.branchSig) || '',
    messages,
    anchor,
    streaming: !!(thread && thread.streaming),
    coverage: (thread && thread.coverage) || { start: 'reached', why: null },
    ackPartial: false,
    branchChanged: false,
    selection: (thread && thread.selection) || '',
    repo: (thread && thread.repository) || '',
    pullRequest: (thread && thread.pullRequest) || '',
    codeRequest: '',
    codeSnippet: '',
    acceptance: '',
    kind: rec.kind,
    recommend: rec.pick,
    recommendReason: rec.reason,
    targets: chosenTargets,
    userChangedTarget: !!o.targetId,
    mode: defaultMode,
    edits: {},
    tile: false,
    autoSend: false,
  };
  ui.view = 'ask';
  renderActiveView();
}

function getTaskCandidates() {
  if (!ui.task) return { sameKind: [], otherKind: [], candidates: [] };
  const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
  const cards = evaluateAllQuotas(ui.store);
  // Recommendation refreshes live without ever reverting ui.task.targets!
  return recommendTargets({
    sourceId: ui.task.sourceSite,
    taskId: ui.task.taskId,
    kind: ui.task.kind,
    quotaCards: cards,
    customs,
  });
}

function canExecuteTask(built, rec) {
  if (!ui.task || !built || !built.ok) return false;
  if (!ui.task.targets.length) return false;
  if (ui.task.branchChanged) return false;
  if (built.oversize) return false;
  if (ui.task.mode === 'all' && ui.task.coverage && ui.task.coverage.start === 'unverified' && !ui.task.ackPartial) return false;
  const byId = Object.fromEntries((rec.candidates || []).map((c) => [c.id, c]));
  return ui.task.targets.every((tid) => byId[tid] && !byId[tid].blockedZero);
}

function renderTaskStatusRow(run) {
  const statusMap = {
    prepared: 'statusPrepared',
    prefilled: 'statusPrefilled',
    draft_kept: 'statusDraftKept',
    fill_failed: 'statusFillFailed',
    prompt_lost: 'statusFillFailed',
    reply_ready: 'statusReplyReady',
    returned: 'statusReturned',
    closed: 'statusClosed',
    cancelled: 'statusCancelled',
  };
  const label = t(statusMap[run.state] || 'statusPrepared');
  return `<div class="listline">
    <div style="min-width:0"><strong>${esc(run.targetName || run.targetSite)}</strong><small style="display:block">${esc(label)}</small></div>
    <div class="row">
      ${run.targetTabId != null && run.state !== 'closed' ? `<button type="button" class="smallbtn" data-act="focusTab" data-id="${run.targetTabId}">${esc(t('showTab'))}</button>` : ''}
      ${!['returned', 'cancelled', 'closed'].includes(run.state) ? `<button type="button" class="quiet smallbtn" data-act="cancelTask" data-id="${esc(run.taskId)}">${esc(t('cancelRun'))}</button>` : ''}
    </div>
  </div>`;
}

function renderAskView() {
  const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
  const lang = currentLang();
  const activeRuns = (ui.store.tpTasks || []).filter((r) => r && r.type !== 'audit' && r.state !== 'cancelled').slice(-6).reverse();

  if (!ui.task) {
    const quickIds = ['ask', 'facts', 'second', 'continue', 'code', 'research', 'brainstorm'];
    const itemsHtml = quickIds.map((id) => {
      const pb = tpPlaybookById(id, customs);
      const lbl = tpPlaybookLabel(pb, lang);
      return `<button type="button" class="action-item" data-act="startTask" data-id="${esc(id)}">
        <div><strong>${esc(lbl.name)}</strong><small>${esc(lbl.desc)}</small></div><span style="color:var(--mint);font-size:16px">›</span>
      </button>`;
    }).join('');
    return `<div class="stack">
      <div class="heading">
        <h2>${esc(t('navAsk'))}</h2>
        <button type="button" class="quiet smallbtn" data-act="openBooks">${esc(t('playbooksTitle'))} ›</button>
      </div>
      <p class="muted">${esc(t('askSubtitle'))}</p>
      <div class="action-list">${itemsHtml}</div>
      ${activeRuns.length ? `<div class="box stack"><h3>${esc(t('activeRuns'))}</h3>${activeRuns.map(renderTaskStatusRow).join('')}</div>` : ''}
    </div>`;
  }

  const tk = ui.task;
  const rec = getTaskCandidates();
  const isWhole = tpIsWholeThreadTask(tk.taskId);
  const isNew = tpIsNewTask(tk.taskId, customs);
  const pb = tpPlaybookById(tk.taskId, customs);
  const built = buildTaskPayload(tk, lang, customs);
  const body = resolveTaskBody(tk, lang, customs);
  const canGo = canExecuteTask(built, rec);

  const kindSwitch = isNew ? `<div class="row">
    <button type="button" class="chip ${tk.kind === 'chat' ? 'on' : ''}" data-act="taskKind" data-id="chat">${esc(t('dispatchChat'))}</button>
    <button type="button" class="chip ${tk.kind === 'code' ? 'on' : ''}" data-act="taskKind" data-id="code">${esc(t('dispatchCode'))}</button>
  </div>` : '';

  const opts = rec.sameKind.length ? rec.sameKind : rec.candidates;
  const targetChips = opts.map((c) => {
    const selected = tk.targets.includes(c.id);
    const tag = c.failed ? ' · cached' : c.partial ? ' · partial' : '';
    const ep = dispatchById(c.id) || {};
    const ag = ep.quotaId ? agentById(ep.quotaId) : null;
    const chipColor = (ag && ag.color) || ep.color || '#6fe0bc';
    return `<button type="button" class="chip ${selected ? 'on' : ''}" data-act="pickTaskTarget" data-id="${esc(c.id)}" ${c.blockedZero ? 'disabled' : ''}>
      ${brandLogo(c.id, chipColor, 16)}
      <div><span>${esc(c.name)}</span><small>${esc(c.displayPct + tag)}</small></div>
    </button>`;
  }).join('');

  const recMeta = rec.pick ? dispatchById(rec.pick) : null;
  const recNote = recMeta ? t('askRecHint', { name: recMeta.name }) : t('askNoRecHint');

  const allTaskOpts = [...TP_BUILTIN_PLAYBOOKS, ...customs]
    .filter((x) => !['mine', 'audit', 'where'].includes(x.id))
    .map((x) => {
      const l = tpPlaybookLabel(x, lang);
      return `<option value="${esc(x.id)}" ${x.id === tk.taskId ? 'selected' : ''}>${esc(l.name)}</option>`;
    }).join('');

  const modeList = isWhole
    ? [['all', t('modeEntire')], ['brief', t('modeBrief')]]
    : isNew
      ? [['new', t('modeNew')]]
      : tk.taskId === 'code'
        ? [['code', t('modeCode')], ['all', t('modeEntire')]]
        : [['pair', t('modePair')], ['selection', t('modeSelection')], ['all', t('modeEntire')]];

  const modesHtml = `<div class="row">${modeList.map(([k, lbl]) =>
    `<button type="button" class="chip ${tk.mode === k ? 'on' : ''}" data-act="taskMode" data-id="${esc(k)}">${esc(lbl)}</button>`
  ).join('')}</div>`;

  let anchorHtml = '';
  if ((isWhole || tk.mode === 'all') && tk.messages.length) {
    anchorHtml = `<label class="stack" style="gap:4px">
      <small>${esc(t('anchorLabel'))}</small>
      <select id="task-anchor">${tk.messages.map((m, i) =>
        `<option value="${i + 1}" ${tk.anchor === i + 1 ? 'selected' : ''}>#${i + 1} (${m.role === 'user' ? 'User' : 'AI'}) · ${esc((m.text || '').slice(0, 36))}</option>`
      ).join('')}</select>
    </label>
    <small>${esc(tk.mode === 'brief' ? t('briefNote') : t('entireNote', { n: tk.anchor }))}</small>`;
  }

  let warningsHtml = '';
  if (!isNew && !tk.messages.length && tk.mode !== 'brief' && tk.mode !== 'code') {
    warningsHtml += `<div class="notice">${esc(t('noActiveAiTab'))} <button type="button" class="smallbtn" data-act="rereadTab">${esc(t('readCurrentTab'))}</button></div>`;
  }
  if (tk.mode === 'all' && tk.coverage && tk.coverage.start === 'unverified') {
    warningsHtml += `<div class="notice stack">
      <div>${esc(t('partialWarn', { why: tk.coverage.why || 'unverified' }))}</div>
      <div class="row"><button type="button" class="smallbtn" data-act="rereadTab">${esc(t('partialRetry'))}</button></div>
      <label class="check"><input type="checkbox" id="task-ack-partial" ${tk.ackPartial ? 'checked' : ''}><span>${esc(t('partialAck'))}</span></label>
    </div>`;
  }
  if (tk.branchChanged) {
    warningsHtml += `<div class="error-box stack">
      <div>${esc(t('branchChangedWarn'))}</div>
      <button type="button" class="smallbtn" data-act="rereadTab">${esc(t('reconfirmBtn'))}</button>
    </div>`;
  }
  if (tk.mode === 'brief' && !body.trim()) {
    warningsHtml += `<div class="error-box">${esc(t('briefEmptyErr'))}</div>`;
  }
  if (built.oversize) {
    warningsHtml += `<div class="notice stack">
      <div>${esc(t('oversizeWarn', { chars: built.chars }))}</div>
      <button type="button" class="smallbtn" data-act="downloadMd">${esc(t('downloadMd'))}</button>
    </div>`;
  }

  let editorHtml = '';
  if (tk.mode === 'code') {
    editorHtml = `<div class="stack">
      <input id="code-repo" placeholder="owner/repo" value="${esc(tk.repo)}">
      <input id="code-pr" placeholder="PR / Ref URL" value="${esc(tk.pullRequest)}">
      <textarea id="code-req" rows="2" placeholder="Task / acceptance criteria">${esc(tk.codeRequest)}</textarea>
      <textarea id="code-diff" rows="4" placeholder="Paste code or diff (optional)">${esc(tk.codeSnippet)}</textarea>
    </div>`;
  } else if (isWhole || isNew || tk.mode === 'brief') {
    editorHtml = `<textarea id="task-draft" rows="6" placeholder="${esc(t('dispatchPlaceholder'))}">${esc(body)}</textarea>`;
  } else {
    editorHtml = `<details><summary>${esc(t('viewContext'))}</summary><div class="contentbox" style="margin-top:6px">${esc(body)}</div></details>
      <details><summary>${esc(t('editContext'))}</summary><textarea id="task-draft" rows="5" style="margin-top:6px">${esc(body)}</textarea></details>`;
  }

  // Legacy Dispatch options isolated strictly to multi-target new tasks
  let dispatchExtras = '';
  if (isNew && tk.targets.length > 1) {
    dispatchExtras += `<label class="check"><input type="checkbox" id="task-tile" ${tk.tile ? 'checked' : ''}><span>${esc(t('dispatchTile'))}</span></label>`;
  }
  if (isNew && tk.kind === 'chat') {
    dispatchExtras += `<label class="check"><input type="checkbox" id="task-autosend" ${tk.autoSend ? 'checked' : ''}><span>${esc(t('dispatchSend'))}</span></label>`;
  }

  const chosenNames = tk.targets.map((id) => (dispatchById(id) || {}).name || id);
  const openBtnLabel = !tk.targets.length
    ? t('chooseTarget')
    : tk.targets.length > 1
      ? t('openMulti', { n: tk.targets.length })
      : t('openSingle', { name: chosenNames[0] });

  return `<div class="stack">
    <div class="heading">
      <h2>${esc(t('navAsk'))}</h2>
      <div class="row">
        <button type="button" class="quiet smallbtn" data-act="clearTask">${esc(t('backBtn'))}</button>
        <button type="button" class="quiet smallbtn" data-act="openBooks">${esc(t('playbooksTitle'))}</button>
      </div>
    </div>

    <div class="section-label">${esc(t('askTargetLabel'))}</div>
    ${kindSwitch}
    <div class="targets">${targetChips}</div>
    <small>${esc(recNote)}</small>

    <div class="section-label">${esc(t('askTaskLabel'))}</div>
    <select id="task-type-select">${allTaskOpts}</select>

    <div class="section-label">${esc(t('askContextLabel'))}</div>
    ${modesHtml}
    ${anchorHtml}
    ${warningsHtml}
    ${editorHtml}

    <details>
      <summary id="task-count">${esc(t('previewExact', { n: built.chars || 0 }))}</summary>
      <div id="task-preview" class="contentbox" style="margin-top:6px">${esc(built.text || '')}</div>
    </details>

    <div class="row">
      <button type="button" class="smallbtn" data-act="copyTask" ${built.ok ? '' : 'disabled'}>${esc(t('copyDraft'))}</button>
      ${!isNew ? `<button type="button" class="smallbtn" data-act="rereadTab">${esc(t('readCurrentTab'))}</button>` : ''}
    </div>

    ${dispatchExtras}

    <div class="form-footer">
      <button type="button" id="task-open-btn" class="primary" data-act="executeTask" ${canGo ? '' : 'disabled'}>${esc(openBtnLabel)}</button>
      <small>${esc(t('prefillNotice'))}</small>
    </div>

    ${activeRuns.length ? `<div class="box stack"><h3>${esc(t('activeRuns'))}</h3>${activeRuns.map(renderTaskStatusRow).join('')}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// 3. Playbooks & Custom Templates View
// ---------------------------------------------------------------------------

function renderBooksView() {
  const lang = currentLang();
  const pbStore = ui.store.tpPlaybooks || { pins: [], customs: [] };
  const pins = Array.isArray(pbStore.pins) ? pbStore.pins : [];
  const customs = Array.isArray(pbStore.customs) ? pbStore.customs : [];
  const q = ui.bookFilter.trim().toLowerCase();
  const all = [...TP_BUILTIN_PLAYBOOKS, ...customs.map((c) => tpPlaybookById(c.id, customs))];
  const filtered = all.filter((item) => {
    const lbl = tpPlaybookLabel(item, lang);
    return !q || (lbl.name + ' ' + lbl.desc).toLowerCase().includes(q);
  });

  const groups = [
    ['new', t('playbooksGroupNew')],
    ['review', t('playbooksGroupReview')],
    ['reflect', t('playbooksGroupReflect')],
  ];

  const groupHtml = groups.map(([gid, title]) => {
    const items = filtered.filter((x) => x.group === gid);
    if (!items.length) return '';
    return `<div class="stack" style="gap:5px">
      <h3>${esc(title)}</h3>
      ${items.map((item) => {
        const lbl = tpPlaybookLabel(item, lang);
        const isPinned = pins.includes(item.id);
        return `<div class="row" style="flex-wrap:nowrap">
          <button type="button" class="action-item" style="flex:1" data-act="startTask" data-id="${esc(item.id)}">
            <div><strong>${esc(lbl.name)}</strong><small>${esc(lbl.desc)}</small></div>
          </button>
          <button type="button" class="smallbtn" data-act="togglePin" data-id="${esc(item.id)}" aria-label="Pin">${isPinned ? '★' : '☆'}</button>
          ${item.custom ? `<button type="button" class="smallbtn" data-act="editBook" data-id="${esc(item.id)}">✎</button>` : ''}
        </div>`;
      }).join('')}
    </div>`;
  }).join('');

  return `<div class="stack">
    <div class="heading">
      <h2>${esc(t('playbooksTitle'))}</h2>
      <div class="row">
        <button type="button" class="quiet smallbtn" data-act="newBook">${esc(t('playbooksNew'))}</button>
        <button type="button" class="quiet smallbtn" data-act="openAsk">${esc(t('backBtn'))}</button>
      </div>
    </div>
    <input id="book-search" placeholder="${esc(t('playbooksSearch'))}" value="${esc(ui.bookFilter)}">
    <small>${esc(t('playbooksPinned', { n: pins.length }))}</small>
    ${groupHtml || `<p class="muted">—</p>`}
    <small>${esc(t('playbooksLocalNote'))}</small>
  </div>`;
}

function renderBookFormView() {
  const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
  const existing = ui.editBookId ? customs.find((c) => c.id === ui.editBookId) : null;
  return `<div class="stack">
    <div class="heading">
      <h2>${esc(existing ? t('customSave') : t('playbooksNew'))}</h2>
      <button type="button" class="quiet smallbtn" data-act="openBooks">${esc(t('backBtn'))}</button>
    </div>
    <label class="stack" style="gap:4px">
      <small>${esc(t('customName'))}</small>
      <input id="custom-name" value="${esc(existing ? existing.name : '')}">
    </label>
    <label class="stack" style="gap:4px">
      <small>${esc(t('customPrompt'))}</small>
      <textarea id="custom-prompt" rows="7">${esc(existing ? existing.prompt : '')}</textarea>
    </label>
    <div class="row">
      <button type="button" class="primary" data-act="saveBook" data-id="${esc(existing ? existing.id : '')}">${esc(t('customSave'))}</button>
      ${existing ? `<button type="button" data-act="deleteBook" data-id="${esc(existing.id)}">${esc(t('customDelete'))}</button>` : ''}
    </div>
    <small>${esc(t('playbooksLocalNote'))}</small>
  </div>`;
}

// ---------------------------------------------------------------------------
// 4. Insights & AI Usage Audit V1 View
// ---------------------------------------------------------------------------

function renderInsightsView() {
  const cfg = ui.store.tpActivityCfg || { paused: false, retentionDays: 30 };
  const map = buildActivityHeatmap({
    logs: ui.store.featureLogs || [],
    cfg,
    page: ui.heatPage,
    provider: ui.heatProvider,
  });

  if (ui.heatDayIndex == null || ui.heatDayIndex >= map.days.length || map.days[ui.heatDayIndex].future) {
    const lastNonFuture = map.days.slice().reverse().find((d) => !d.future);
    ui.heatDayIndex = lastNonFuture ? lastNonFuture.index : 0;
  }

  const dowTicks = currentLang() === 'zh' ? ['一', '', '三', '', '五', '', '日'] : ['M', '', 'W', '', 'F', '', 'S'];
  let cells = '';
  for (let d = 0; d < 7; d++) {
    cells += `<small class="tick">${dowTicks[d]}</small>`;
    for (let w = 0; w < 13; w++) {
      const idx = w * 7 + d;
      const cell = map.days[idx];
      const cls = cell.future ? 'heat-future' : !cell.covered ? 'heat-na' : `heat-${cell.level}`;
      const sel = idx === ui.heatDayIndex ? ' sel' : '';
      const tip = cell.future ? '' : !cell.covered ? `${cell.date} · ${t('legendNoCov')}` : `${cell.date} · ${cell.count}`;
      cells += `<button type="button" class="${cls}${sel}" data-act="heatDay" data-id="${idx}" ${cell.future ? 'disabled' : ''} title="${esc(tip)}" aria-label="${esc(cell.date)}"></button>`;
    }
  }

  const selDay = map.days[ui.heatDayIndex] || map.days[0];
  let detailHtml = '';
  if (!selDay.covered) {
    detailHtml = `<p class="muted">${esc(t('dayNoCov'))}</p>`;
  } else if (!selDay.events.length) {
    detailHtml = `<p class="muted">${esc(t('dayZero'))}</p>`;
  } else {
    const filtered = ui.heatHour < 0 ? selDay.events : selDay.events.filter((e) => e.hour === ui.heatHour);
    detailHtml = filtered.length
      ? filtered.map((e) => {
        const dt = new Date(e.timestamp);
        const hm = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
        return `<div class="listline"><small>${hm}</small><span>${esc(e.task || e.event)}${e.stage ? ` · ${esc(e.stage)}` : ''}</span><b>${esc(e.providers.join(', '))}</b></div>`;
      }).join('')
      : `<p class="muted">${esc(t('dayZero'))}</p>`;
  }

  const hoursHtml = ui.heatMode === 'hour'
    ? `<div class="hours">${Array.from({ length: 24 }, (_, h) => {
      const n = selDay.covered ? selDay.events.filter((e) => e.hour === h).length : 0;
      const cls = !selDay.covered ? 'heat-na' : `heat-${Math.min(4, n ? Math.ceil(n / 1) : 0)}`;
      return `<button type="button" class="${cls}${ui.heatHour === h ? ' sel' : ''}" data-act="heatHour" data-id="${h}">${String(h).padStart(2, '0')}</button>`;
    }).join('')}</div>`
    : '';

  const provOptions = ['all', ...map.providers].map((p) =>
    `<option value="${esc(p)}" ${ui.heatProvider === p ? 'selected' : ''}>${esc(p === 'all' ? t('allProviders') : p)}</option>`
  ).join('');

  const retentionOpts = FEATURE_LOG_RETENTION_CHOICES.map((d) =>
    `<option value="${d}" ${(cfg.retentionDays || 30) === d ? 'selected' : ''}>${d}d</option>`
  ).join('');

  return `<div class="stack">
    <div class="heading">
      <h2>${esc(t('navInsights'))}</h2>
      <button type="button" class="quiet smallbtn" data-act="openAnalytics">${esc(t('analyticsLink'))}</button>
    </div>

    <div class="box stack">
      <div class="row between">
        <h3>${esc(t('insightsActivity'))}</h3>
        <select id="heat-provider">${provOptions}</select>
      </div>
      <div class="row between">
        <button type="button" class="smallbtn" data-act="heatPrev">‹</button>
        <small>${esc(map.startDate)} — ${esc(map.endDate)}</small>
        <button type="button" class="smallbtn" data-act="heatNext" ${ui.heatPage === 0 ? 'disabled' : ''}>›</button>
      </div>
      <div id="ins-grid" class="heatgrid">${cells}</div>
      <div class="legend">
        <i class="heat-na"></i>${esc(t('legendNoCov'))}
        <i class="heat-0"></i>${esc(t('legendZero'))}
        <i class="heat-1"></i><i class="heat-2"></i><i class="heat-3"></i><i class="heat-4"></i>${esc(t('legendMore'))}
      </div>
      <div class="row between">
        <b>${esc(selDay.date)} · ${selDay.covered ? selDay.count : t('legendNoCov')}</b>
        <button type="button" class="quiet smallbtn" data-act="heatMode">${esc(ui.heatMode === 'day' ? t('hourToggle') : t('dayToggle'))}</button>
      </div>
      ${hoursHtml}
      <div>${detailHtml}</div>
      <small>${esc(t('activityMeta'))}</small>
      <div class="row" style="border-top:1px solid var(--line);padding-top:6px">
        <button type="button" class="smallbtn" data-act="toggleActivityPause">${esc(cfg.paused ? t('activityResume') : t('activityPause'))}</button>
        <select id="activity-retention" aria-label="${esc(t('activityRetention'))}">${retentionOpts}</select>
        <button type="button" class="smallbtn" data-act="exportActivity">${esc(t('activityExport'))}</button>
        <button type="button" class="quiet smallbtn" data-act="clearActivity">${esc(t('activityClear'))}</button>
      </div>
    </div>

    <div class="box stack">
      <h3>${esc(t('auditTitle'))}</h3>
      <p class="muted">${esc(t('auditDesc'))}</p>
      <button type="button" class="primary" data-act="openAudit">${esc(t('auditOpen'))}</button>
    </div>

    <div class="box stack">
      <h3>${esc(t('contribTitle'))}</h3>
      <p class="muted">${esc(t('contribDesc'))}</p>
      <button type="button" data-act="startTask" data-id="mine">${esc(t('contribGo'))}</button>
    </div>

    <div class="box stack">
      <h3>${esc(t('quotaAnalyticsTitle'))}</h3>
      <p class="muted">${esc(t('quotaAnalyticsDesc'))}</p>
      <button type="button" id="analytics-open" data-act="openAnalytics">${esc(t('quotaAnalyticsOpen'))}</button>
    </div>
  </div>`;
}

async function prepareAuditDefaults() {
  const today = formatLocalDateISO(new Date());
  const d30 = new Date();
  d30.setDate(d30.getDate() - 29);
  if (!ui.audit.startDate) ui.audit.startDate = formatLocalDateISO(d30);
  if (!ui.audit.endDate) ui.audit.endDate = today;
  if (!ui.audit.targets.length) {
    const active = await queryActiveAiTab();
    const site = active && active.thread && active.thread.sourceSite;
    const chatIds = agentsForKind('chat').map((a) => a.id);
    if (site && chatIds.includes(site)) ui.audit.targets = [site];
    else ui.audit.targets = [chatIds[0] || 'chatgpt'];
  }
}

function renderAuditView() {
  const lang = currentLang();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
  const req = {
    scope: ui.audit.scope,
    startDate: ui.audit.startDate,
    endDate: ui.audit.endDate,
    timeZone: tz,
    locale: lang,
    focuses: ui.audit.focuses,
    targets: ui.audit.targets,
  };
  const valid = validateAuditRequest(req);
  const promptText = buildAuditPrompt(req, null);
  const chatTargets = agentsForKind('chat');
  const auditRuns = (ui.store.tpTasks || []).filter((r) => r && r.type === 'audit').slice(-8).reverse();

  let inlineErr = '';
  if (!valid.ok) {
    const errKey = valid.reason === 'no_focus' ? 'auditNeedFocus'
      : valid.reason === 'no_target' ? 'auditNeedTarget' : 'auditInvalidDates';
    inlineErr = `<div class="error-box">${esc(t(errKey))}</div>`;
  }

  return `<div class="stack">
    <div class="heading">
      <h2>${esc(t('auditTitle'))}</h2>
      <button type="button" class="quiet smallbtn" data-act="openInsights">${esc(t('backBtn'))}</button>
    </div>

    <label class="stack" style="gap:4px">
      <small>${esc(t('auditScope'))}</small>
      <select id="audit-scope">
        <option value="current" ${ui.audit.scope === 'current' ? 'selected' : ''}>${esc(t('auditScopeCurrent'))}</option>
        <option value="7" ${ui.audit.scope === '7' ? 'selected' : ''}>${esc(t('auditScope7'))}</option>
        <option value="30" ${ui.audit.scope === '30' ? 'selected' : ''}>${esc(t('auditScope30'))}</option>
        <option value="custom" ${ui.audit.scope === 'custom' ? 'selected' : ''}>${esc(t('auditScopeCustom'))}</option>
      </select>
    </label>

    ${ui.audit.scope === 'custom' ? `<div class="row">
      <label class="stack" style="flex:1;gap:3px"><small>${esc(t('auditStart'))}</small><input type="date" id="audit-start" value="${esc(ui.audit.startDate)}"></label>
      <label class="stack" style="flex:1;gap:3px"><small>${esc(t('auditEnd'))}</small><input type="date" id="audit-end" value="${esc(ui.audit.endDate)}"></label>
    </div>` : ''}

    ${ui.audit.scope === 'current'
      ? `<p class="muted">${esc(t('auditCurrentNote'))}</p>`
      : `<div class="stack" style="gap:5px">
          <div class="section-label">${esc(t('auditTargets'))}</div>
          <div class="targets">${chatTargets.map((a) =>
            `<button type="button" class="chip ${ui.audit.targets.includes(a.id) ? 'on' : ''}" data-act="auditTarget" data-id="${esc(a.id)}">${esc(a.name)}</button>`
          ).join('')}</div>
        </div>`}

    <div class="stack" style="gap:5px">
      <div class="section-label">${esc(t('auditFocuses'))}</div>
      ${TP_AUDIT_FOCUSES.map((f) =>
        `<label class="check"><input type="checkbox" data-audit-focus="${esc(f.id)}" ${ui.audit.focuses.includes(f.id) ? 'checked' : ''}><span>${esc(f[lang] || f.en)}</span></label>`
      ).join('')}
    </div>

    ${inlineErr}

    <details>
      <summary>${esc(t('previewExact', { n: promptText.length }))}</summary>
      <div class="contentbox" style="margin-top:6px">${esc(promptText)}</div>
    </details>

    <div class="notice">${esc(t('auditV1Note'))}</div>

    <div class="row">
      <button type="button" id="audit-go" class="primary" style="flex:1" data-act="runAudit" ${valid.ok && !ui.audit.busy ? '' : 'disabled'}>
        ${esc(ui.audit.scope === 'current' ? t('auditPrepareCurrent') : t('auditPrepareMulti', { n: ui.audit.targets.length }))}
      </button>
      <button type="button" data-act="copyAudit">${esc(t('auditCopy'))}</button>
    </div>

    ${auditRuns.length ? `<div class="box stack"><h3>${esc(t('auditStatusTitle'))}</h3>${auditRuns.map((r) => `
      <div class="listline">
        <div><strong>${esc(r.targetName || r.targetSite)}</strong><small style="display:block">${esc(t({
          prepared: 'statusPrepared', prefilled: 'statusPrefilled', draft_kept: 'statusDraftKept',
          fill_failed: 'statusFillFailed', prompt_lost: 'statusFillFailed', closed: 'statusClosed',
        }[r.state] || 'statusPrepared'))}</small></div>
        <div class="row">
          ${r.targetTabId != null && r.state !== 'closed' ? `<button type="button" class="smallbtn" data-act="focusTab" data-id="${r.targetTabId}">${esc(t('showTab'))}</button>` : ''}
          <button type="button" class="smallbtn" data-act="retryAuditTarget" data-id="${esc(r.targetSite)}">${esc(t('retryTarget'))}</button>
        </div>
      </div>`).join('')}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// 5. Settings & Logs Views
// ---------------------------------------------------------------------------

function renderSettingsView() {
  const en = ui.store.enabledAgents || {};
  const interval = resolveAutoRefreshMinutes(ui.store);
  const theme = ui.store.uiTheme || 'dark';

  return `<div id="settings" class="stack">
    <div class="heading">
      <h2>${esc(t('gearTitle'))}</h2>
      <button type="button" class="quiet smallbtn" data-act="openQuotas">${esc(t('backBtn'))}</button>
    </div>

    <div class="box stack">
      <h3>${esc(t('tracked'))}</h3>
      <div class="row">
        ${AGENTS.map((a) => `<label class="check"><input type="checkbox" data-enable-agent="${esc(a.id)}" ${en[a.id] !== false ? 'checked' : ''}><span>${esc(a.name)}</span></label>`).join('')}
      </div>
    </div>

    <div class="box stack">
      <label class="row between">
        <span>${esc(t('autoCheck'))}</span>
        <select id="set-interval">
          ${AUTO_REFRESH_PRESETS.map((m) => `<option value="${m}" ${interval === m ? 'selected' : ''}>${esc(t(AUTO_REFRESH_LABEL[m]))}</option>`).join('')}
        </select>
      </label>
      <small>${esc(t('autoCheckTip'))}</small>
      <label class="row between">
        <span>${esc(t('themeLabel'))}</span>
        <select id="set-theme">
          <option value="system" ${theme === 'system' ? 'selected' : ''}>${esc(t('themeSystem'))}</option>
          <option value="light" ${theme === 'light' ? 'selected' : ''}>${esc(t('themeLight'))}</option>
          <option value="dark" ${theme === 'dark' ? 'selected' : ''}>${esc(t('themeDark'))}</option>
        </select>
      </label>
    </div>

    <div class="box stack">
      <label class="check"><input type="checkbox" id="set-notify-low" ${ui.store.notifyLow !== false ? 'checked' : ''}><span>${esc(t('notifyLow'))}</span></label>
      <label class="check"><input type="checkbox" id="set-move" ${ui.store.moveReminder !== false ? 'checked' : ''}><span>${esc(t('moveReminder'))}</span></label>
      <label class="check"><input type="checkbox" id="set-hair" ${ui.store.showHair !== false ? 'checked' : ''}><span>${esc(t('showHair'))}</span></label>
      <label class="check"><input type="checkbox" id="badge-toggle" ${ui.store.floatBadge !== false ? 'checked' : ''}><span>${esc(t('floatBadge'))}</span></label>
      <label class="check"><input type="checkbox" id="set-updates" ${ui.store.checkUpdates !== false ? 'checked' : ''}><span>${esc(t('checkUpdates'))}</span></label>
      <div class="row">
        <button type="button" id="badge-reset" class="smallbtn" data-act="restoreBadge">${esc(t('restoreBadge'))}</button>
        <button type="button" class="smallbtn" data-act="openAnalytics">${esc(t('analyticsLink'))}</button>
      </div>
    </div>
  </div>`;
}

function renderLogsView() {
  const all = (ui.store.captureLogs || []).slice().sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
  const filtered = ui.logFilter === 'all' ? all : all.filter((x) => (ui.logFilter === 'success' ? x.status === 'success' : x.status !== 'success'));

  return `<div class="stack">
    <div class="heading">
      <h2>${esc(t('logs'))}</h2>
      <button type="button" id="logs-close" class="quiet smallbtn" data-act="openQuotas">${esc(t('logsClose'))}</button>
    </div>
    <div class="row">
      ${['all', 'success', 'failed'].map((f) =>
        `<button type="button" class="chip smallbtn ${ui.logFilter === f ? 'on' : ''}" data-act="logFilter" data-id="${f}">${esc(t(f === 'all' ? 'logsAll' : f === 'success' ? 'logsSuccess' : 'logsFailure'))}</button>`
      ).join('')}
    </div>
    <div class="row">
      <button type="button" class="smallbtn" data-act="exportCaptureJson">${esc(t('logsJson'))}</button>
      <button type="button" class="smallbtn" data-act="exportCaptureCsv">${esc(t('logsCsv'))}</button>
      <button type="button" class="smallbtn" data-act="exportActivity">${esc(t('logsFeature'))}</button>
      <button type="button" class="quiet smallbtn" data-act="clearCaptureLogs">${esc(t('logsClear'))}</button>
    </div>
    ${filtered.length ? filtered.slice(0, 60).map((item) => `
      <div class="box stack" style="gap:4px">
        <div class="row between">
          <strong>${esc(item.agent_name || item.agent_id)}</strong>
          <small>${esc(item.status)} · ${esc(new Date(item.timestamp).toLocaleTimeString())}</small>
        </div>
        ${item.reason ? `<small style="color:var(--bad)">${esc(item.reason)}</small>` : ''}
        ${item.detail ? `<details><summary>${esc(t('logDiag'))}</summary><div class="contentbox">${esc(item.detail)}</div></details>` : ''}
      </div>`).join('') : `<p class="muted">${esc(t('logsEmpty'))}</p>`}
  </div>`;
}

// ---------------------------------------------------------------------------
// 6. Share & Rest Overlays
// ---------------------------------------------------------------------------

function fillShareCard() {
  const lang = currentLang();
  const url = SHARE_URLS[lang] || SHARE_URLS.en;
  const imgFile = lang === 'zh' ? 'icons/share-preview-zh.webp' : 'icons/share-preview-en.webp';
  const imgSrc = (chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL(imgFile) : imgFile;
  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('share-title', t('shareTitle'));
  set('share-close', t('shareClose'));
  set('share-pitch', t('sharePitch'));
  set('share-privacy', t('sharePrivacy'));
  set('share-url', url);
  set('share-copy', t('shareCopy'));
  set('share-x', t('shareX'));
  const shot = document.getElementById('share-shot');
  if (shot) { shot.src = imgSrc; shot.alt = t('shareShotAlt'); }
}

function openShareModal() {
  fillShareCard();
  const ov = document.getElementById('share-overlay');
  if (ov) {
    ov.hidden = false;
    const close = document.getElementById('share-close');
    if (close) close.focus();
  }
}

function closeShareModal() {
  const ov = document.getElementById('share-overlay');
  if (ov && !ov.hidden) {
    ov.hidden = true;
    const trigger = document.getElementById('share');
    if (trigger) trigger.focus();
  }
}

function openRestOverlay() {
  const ov = document.getElementById('rest-overlay');
  if (!ov) return;
  const lang = currentLang();
  const cards = evaluateAllQuotas(ui.store).filter((c) => c.enabled !== false);
  const hairPct = computeHairPct(cards);
  const masc = document.getElementById('rest-mascot');
  if (masc) masc.innerHTML = `${hairHead(hairPct)}<small style="margin-top:2px;font-weight:700">${esc(t('hairLabel'))} ${hairPct}%</small>`;
  document.getElementById('rest-title').textContent = t('moveReminder');
  document.getElementById('rest-sub').textContent = t('actHint');
  document.getElementById('rest-done').textContent = t('actDone');
  const pool = (typeof ACTS === 'object' && ACTS && ACTS.high) || [];
  const picks = pool.slice().sort(() => Math.random() - 0.5).slice(0, 3);
  const box = document.getElementById('rest-choices');
  box.innerHTML = picks.map((id) => {
    const row = typeof ACT_BY_ID === 'object' ? ACT_BY_ID[id] : null;
    const text = row ? (row[lang] || row.en) : id;
    return `<div class="box">${esc(text)}</div>`;
  }).join('');
  ov.hidden = false;
}

// ---------------------------------------------------------------------------
// 7. Render & Event Wiring
// ---------------------------------------------------------------------------

function updateHeaderStatus() {
  const upd = document.getElementById('upd');
  const refBtn = document.getElementById('refresh');
  const r = ui.store.refresh || {};
  const running = !!(r.running && (!r.started || Date.now() - r.started < 150000));
  if (refBtn) refBtn.disabled = running;
  if (!upd) return;
  if (running) {
    upd.textContent = t('fetching');
    return;
  }
  const times = Object.values(ui.store.agents || {}).map((a) => a && (a.quota_at || a.scraped_at)).filter(Number.isFinite);
  const latest = times.length ? Math.max(...times) : null;
  upd.textContent = latest ? formatUpdatedClock(latest) : t('firstTime');
}

function renderActiveView() {
  updateHeaderStatus();
  const navMap = {
    quotas: 'nav-quotas',
    settings: 'nav-quotas',
    logs: 'nav-quotas',
    ask: 'nav-ask',
    books: 'nav-ask',
    bookform: 'nav-ask',
    insights: 'nav-insights',
    audit: 'nav-insights',
  };
  document.querySelectorAll('.bottom button').forEach((b) => {
    b.classList.toggle('on', b.id === navMap[ui.view]);
  });

  const stage = document.getElementById('stage');
  if (!stage) return;
  const scrollBefore = stage.scrollTop;
  const html = ({
    quotas: renderQuotasView,
    ask: renderAskView,
    books: renderBooksView,
    bookform: renderBookFormView,
    insights: renderInsightsView,
    audit: renderAuditView,
    settings: renderSettingsView,
    logs: renderLogsView,
  }[ui.view] || renderQuotasView)();
  stage.innerHTML = html;
  stage.scrollTop = scrollBefore;
}

async function executeActiveTask() {
  if (!ui.task) return;
  const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
  const rec = getTaskCandidates();
  const built = buildTaskPayload(ui.task, currentLang(), customs);
  if (!canExecuteTask(built, rec)) return;

  const isNew = tpIsNewTask(ui.task.taskId, customs);
  const allowAuto = isNew && ui.task.kind === 'chat' && ui.task.autoSend === true;
  chrome.runtime.sendMessage({
    type: 'tpTaskCreate',
    spec: {
      taskId: ui.task.taskId,
      targets: ui.task.targets.slice(),
      payload: built.text,
      repo: ui.task.repo || '',
      sourceTabId: ui.task.sourceTabId,
      sourceWindowId: ui.task.sourceWindowId,
      sourceSite: ui.task.sourceSite,
      sourceConversationId: ui.task.sourceConversationId,
      sourceBranchSig: ui.task.sourceBranchSig,
      anchorIndex: ui.task.anchor,
      contentHash: built.hash,
      tile: !!ui.task.tile,
      prefillOnly: !allowAuto,
      autoSend: allowAuto,
    },
  }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      toast((res && res.reason) || 'Could not open target');
      return;
    }
    toast(t('statusPrefilled'));
  });
}

async function runAuditAction(singleTargetOverride) {
  if (ui.audit.busy) return;
  ui.audit.busy = true;
  renderActiveView();
  try {
    const lang = currentLang();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
    const targets = singleTargetOverride ? [singleTargetOverride] : ui.audit.targets.slice();
    const req = {
      scope: ui.audit.scope,
      startDate: ui.audit.startDate,
      endDate: ui.audit.endDate,
      timeZone: tz,
      locale: lang,
      focuses: ui.audit.focuses.slice(),
      targets,
    };
    const valid = validateAuditRequest(req);
    if (!valid.ok) return;
    // V2 optional context seam — always null in V1
    const ctx = await getAuditContext(req);
    const promptText = buildAuditPrompt(req, ctx);

    if (ui.audit.scope === 'current' && !singleTargetOverride) {
      const active = await queryActiveAiTab();
      if (active && active.tab && active.tab.id != null) {
        await new Promise((resolve) => {
          chrome.tabs.sendMessage(active.tab.id, { type: 'tpInPlaceFill', text: promptText }, { frameId: 0 }, async (res) => {
            if (!chrome.runtime.lastError && res && res.ok) {
              toast(t('statusPrefilled'));
            } else {
              await copyText(promptText);
              toast(res && res.reason === 'draft_kept' ? t('statusDraftKept') : t('copiedDraft'));
            }
            resolve();
          });
        });
      } else {
        await copyText(promptText);
      }
      return;
    }

    await new Promise((resolve) => {
      chrome.runtime.sendMessage({
        type: 'tpTaskCreate',
        spec: {
          taskId: 'audit',
          targets,
          payload: promptText,
          prefillOnly: true,
          autoSend: false,
        },
      }, (res) => {
        if (!chrome.runtime.lastError && res && res.ok) toast(t('statusPrefilled'));
        resolve();
      });
    });
  } finally {
    ui.audit.busy = false;
    renderActiveView();
  }
}

function wireStaticListeners() {
  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => setLang(btn.dataset.lang));
  });
  document.getElementById('share')?.addEventListener('click', openShareModal);
  document.getElementById('share-close')?.addEventListener('click', closeShareModal);
  document.getElementById('share-overlay')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeShareModal();
  });
  document.getElementById('share-copy')?.addEventListener('click', async () => {
    const url = SHARE_URLS[currentLang()] || SHARE_URLS.en;
    await copyText(url);
    const b = document.getElementById('share-copy');
    if (b) b.textContent = t('shareCopied');
  });
  document.getElementById('share-x')?.addEventListener('click', () => {
    const url = SHARE_URLS[currentLang()] || SHARE_URLS.en;
    const text = encodeURIComponent(t('shareTweet', { url }));
    chrome.tabs?.create({ url: `https://x.com/intent/tweet?text=${text}` });
  });
  document.getElementById('rest-done')?.addEventListener('click', () => {
    document.getElementById('rest-overlay').hidden = true;
    chrome.storage.local.set({ sitAt: Date.now() });
  });
  document.getElementById('rest-close')?.addEventListener('click', () => {
    document.getElementById('rest-overlay').hidden = true;
  });
  document.getElementById('rest-overlay')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.hidden = true;
  });
  document.getElementById('gear')?.addEventListener('click', () => {
    ui.view = ui.view === 'settings' ? 'quotas' : 'settings';
    renderActiveView();
  });
  document.getElementById('logs')?.addEventListener('click', () => {
    ui.view = ui.view === 'logs' ? 'quotas' : 'logs';
    renderActiveView();
  });
  document.getElementById('refresh')?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'refreshAll' }, () => void chrome.runtime.lastError);
  });
  document.getElementById('nav-quotas')?.addEventListener('click', () => { ui.view = 'quotas'; renderActiveView(); });
  document.getElementById('nav-ask')?.addEventListener('click', () => { ui.view = 'ask'; renderActiveView(); });
  document.getElementById('nav-insights')?.addEventListener('click', () => { ui.view = 'insights'; renderActiveView(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeShareModal();
      const rest = document.getElementById('rest-overlay');
      if (rest && !rest.hidden) rest.hidden = true;
    }
  });

  // Delegated stage clicks
  document.getElementById('stage')?.addEventListener('click', async (e) => {
    const openEl = e.target.closest('[data-open]');
    if (openEl) {
      const a = agentById(openEl.dataset.open);
      if (a && chrome.tabs?.create) chrome.tabs.create({ url: a.page });
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;

    if (act === 'openAnalytics') { openAnalytics(); return; }
    if (act === 'openQuotas') { ui.view = 'quotas'; renderActiveView(); return; }
    if (act === 'openAsk') { ui.view = 'ask'; renderActiveView(); return; }
    if (act === 'openBooks') { ui.view = 'books'; renderActiveView(); return; }
    if (act === 'openInsights') { ui.view = 'insights'; renderActiveView(); return; }
    if (act === 'openAudit') { await prepareAuditDefaults(); ui.view = 'audit'; renderActiveView(); return; }
    if (act === 'openRest') { openRestOverlay(); return; }
    if (act === 'retryOne') { chrome.runtime.sendMessage({ type: 'refreshAll', agentIds: [id] }); return; }
    if (act === 'startTask') { await initTask(id); return; }
    if (act === 'clearTask') { ui.task = null; renderActiveView(); return; }
    if (act === 'taskKind' && ui.task) {
      ui.task.kind = id;
      const rec = getTaskCandidates();
      ui.task.targets = rec.pick ? [rec.pick] : [];
      ui.task.recommend = rec.pick;
      renderActiveView();
      return;
    }
    if (act === 'pickTaskTarget' && ui.task) {
      const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
      if (tpIsNewTask(ui.task.taskId, customs)) {
        ui.task.targets = ui.task.targets.includes(id)
          ? ui.task.targets.filter((x) => x !== id)
          : [...ui.task.targets, id];
      } else {
        ui.task.targets = [id];
      }
      ui.task.userChangedTarget = true;
      renderActiveView();
      return;
    }
    if (act === 'taskMode' && ui.task) {
      ui.task.mode = id;
      renderActiveView();
      return;
    }
    if (act === 'rereadTab' && ui.task) {
      await initTask(ui.task.taskId, { targetId: ui.task.targets[0] || null, kind: ui.task.kind });
      return;
    }
    if (act === 'copyTask' && ui.task) {
      const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
      const built = buildTaskPayload(ui.task, currentLang(), customs);
      if (built.ok) await copyText(built.text);
      return;
    }
    if (act === 'downloadMd' && ui.task) {
      const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
      const built = buildTaskPayload(ui.task, currentLang(), customs);
      if (built.markdown) downloadFile('conversation.md', built.markdown, 'text/markdown;charset=utf-8');
      return;
    }
    if (act === 'executeTask') { await executeActiveTask(); return; }
    if (act === 'focusTab') { chrome.runtime.sendMessage({ type: 'dispatchFocus', tabId: Number(id) }); return; }
    if (act === 'cancelTask') { chrome.runtime.sendMessage({ type: 'tpTaskCancel', taskId: id }); return; }
    if (act === 'togglePin') {
      const cur = ui.store.tpPlaybooks || { pins: [], customs: [] };
      let pins = Array.isArray(cur.pins) ? cur.pins.slice() : [];
      if (pins.includes(id)) pins = pins.filter((x) => x !== id);
      else if (pins.length < TP_MAX_PINS) pins.push(id);
      else { toast(t('playbooksPinned', { n: TP_MAX_PINS })); return; }
      chrome.storage.local.set({ tpPlaybooks: Object.assign({}, cur, { pins }) });
      return;
    }
    if (act === 'newBook') { ui.editBookId = null; ui.view = 'bookform'; renderActiveView(); return; }
    if (act === 'editBook') { ui.editBookId = id; ui.view = 'bookform'; renderActiveView(); return; }
    if (act === 'saveBook') {
      const name = (document.getElementById('custom-name')?.value || '').trim();
      const prompt = (document.getElementById('custom-prompt')?.value || '').trim();
      if (!name || !prompt) return;
      const cur = ui.store.tpPlaybooks || { pins: [], customs: [] };
      const customs = Array.isArray(cur.customs) ? cur.customs.slice() : [];
      if (id) {
        const idx = customs.findIndex((c) => c.id === id);
        if (idx >= 0) customs[idx] = Object.assign({}, customs[idx], { name, prompt, desc: prompt.slice(0, 60), updatedAt: Date.now() });
      } else {
        customs.push({ id: `custom-${Date.now()}`, name, prompt, desc: prompt.slice(0, 60), group: 'new', kind: 'chat', updatedAt: Date.now() });
      }
      chrome.storage.local.set({ tpPlaybooks: Object.assign({}, cur, { customs }) }, () => {
        ui.view = 'books';
        renderActiveView();
      });
      return;
    }
    if (act === 'deleteBook') {
      const cur = ui.store.tpPlaybooks || { pins: [], customs: [] };
      const customs = (cur.customs || []).filter((c) => c.id !== id);
      const pins = (cur.pins || []).filter((p) => p !== id);
      chrome.storage.local.set({ tpPlaybooks: { pins, customs } }, () => {
        ui.view = 'books';
        renderActiveView();
      });
      return;
    }
    if (act === 'heatPrev') { ui.heatPage = Math.min(4, ui.heatPage + 1); ui.heatDayIndex = null; ui.heatHour = -1; renderActiveView(); return; }
    if (act === 'heatNext') { ui.heatPage = Math.max(0, ui.heatPage - 1); ui.heatDayIndex = null; ui.heatHour = -1; renderActiveView(); return; }
    if (act === 'heatDay') { ui.heatDayIndex = Number(id); ui.heatHour = -1; renderActiveView(); return; }
    if (act === 'heatMode') { ui.heatMode = ui.heatMode === 'day' ? 'hour' : 'day'; ui.heatHour = -1; renderActiveView(); return; }
    if (act === 'heatHour') { ui.heatHour = ui.heatHour === Number(id) ? -1 : Number(id); renderActiveView(); return; }
    if (act === 'toggleActivityPause') {
      const prev = ui.store.tpActivityCfg || { paused: false, retentionDays: 30, startedAt: Date.now(), pauses: [] };
      const pauses = Array.isArray(prev.pauses) ? prev.pauses.slice() : [];
      const now = Date.now();
      if (!prev.paused) pauses.push({ from: now, to: null });
      else if (pauses.length && pauses[pauses.length - 1].to == null) pauses[pauses.length - 1] = Object.assign({}, pauses[pauses.length - 1], { to: now });
      chrome.storage.local.set({ tpActivityCfg: Object.assign({}, prev, { paused: !prev.paused, pauses, startedAt: prev.startedAt || now }) });
      return;
    }
    if (act === 'clearActivity') { chrome.runtime.sendMessage({ type: 'clearFeatureLogs' }); return; }
    if (act === 'exportActivity') { downloadFile('chief-token-officer-activity.json', featureLogsJson(ui.store.featureLogs), 'application/json'); return; }
    if (act === 'auditTarget') {
      ui.audit.targets = ui.audit.targets.includes(id)
        ? ui.audit.targets.filter((x) => x !== id)
        : [...ui.audit.targets, id];
      renderActiveView();
      return;
    }
    if (act === 'copyAudit') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
      await copyText(buildAuditPrompt({ ...ui.audit, timeZone: tz, locale: currentLang() }, null));
      return;
    }
    if (act === 'runAudit') { await runAuditAction(null); return; }
    if (act === 'retryAuditTarget') { await runAuditAction(id); return; }
    if (act === 'restoreBadge') { chrome.storage.local.set({ floatBadge: true, floatPos: { right: 20, bottom: 88 } }); toast(t('restoreBadge')); return; }
    if (act === 'logFilter') { ui.logFilter = id; renderActiveView(); return; }
    if (act === 'exportCaptureJson') { downloadFile('chief-token-officer-logs.json', captureLogsJson(ui.store.captureLogs), 'application/json'); return; }
    if (act === 'exportCaptureCsv') { downloadFile('chief-token-officer-logs.csv', captureLogsCsv(ui.store.captureLogs), 'text/csv;charset=utf-8'); return; }
    if (act === 'clearCaptureLogs') { chrome.runtime.sendMessage({ type: 'clearCaptureLogs' }); return; }
  });

  // Delegated stage inputs & changes
  document.getElementById('stage')?.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'task-draft' && ui.task) {
      ui.task.edits[`${ui.task.mode}:${ui.task.anchor}`] = el.value;
      const customs = (ui.store.tpPlaybooks && ui.store.tpPlaybooks.customs) || [];
      const built = buildTaskPayload(ui.task, currentLang(), customs);
      const prev = document.getElementById('task-preview');
      if (prev) prev.textContent = built.text || '';
      const count = document.getElementById('task-count');
      if (count) count.textContent = t('previewExact', { n: built.chars || 0 });
      const copy = document.querySelector('[data-act="copyTask"]');
      if (copy) copy.disabled = !built.ok;
      const go = document.getElementById('task-open-btn');
      if (go) go.disabled = !canExecuteTask(built, getTaskCandidates());
    } else if (el.id === 'code-repo' && ui.task) { ui.task.repo = el.value; }
    else if (el.id === 'code-pr' && ui.task) { ui.task.pullRequest = el.value; }
    else if (el.id === 'code-req' && ui.task) { ui.task.codeRequest = el.value; }
    else if (el.id === 'code-diff' && ui.task) { ui.task.codeSnippet = el.value; }
    else if (el.id === 'book-search') {
      ui.bookFilter = el.value;
      const pos = el.selectionStart;
      renderActiveView();
      const s = document.getElementById('book-search');
      if (s) { s.focus(); s.setSelectionRange(pos, pos); }
    }
  });

  document.getElementById('stage')?.addEventListener('change', async (e) => {
    const el = e.target;
    if (el.id === 'task-type-select' && ui.task) {
      await initTask(el.value, { targetId: ui.task.userChangedTarget ? ui.task.targets[0] : null });
    } else if (el.id === 'task-anchor' && ui.task) {
      ui.task.anchor = Number(el.value);
      renderActiveView();
    } else if (el.id === 'task-ack-partial' && ui.task) {
      ui.task.ackPartial = el.checked;
      renderActiveView();
    } else if (el.id === 'task-tile' && ui.task) {
      ui.task.tile = el.checked;
    } else if (el.id === 'task-autosend' && ui.task) {
      ui.task.autoSend = el.checked;
    } else if (el.id === 'heat-provider') {
      ui.heatProvider = el.value;
      renderActiveView();
    } else if (el.id === 'activity-retention') {
      const prev = ui.store.tpActivityCfg || { paused: false, startedAt: Date.now(), pauses: [] };
      chrome.storage.local.set({ tpActivityCfg: Object.assign({}, prev, { retentionDays: Number(el.value) }) });
    } else if (el.id === 'audit-scope') {
      ui.audit.scope = el.value;
      renderActiveView();
    } else if (el.id === 'audit-start') {
      ui.audit.startDate = el.value;
      renderActiveView();
    } else if (el.id === 'audit-end') {
      ui.audit.endDate = el.value;
      renderActiveView();
    } else if (el.dataset.auditFocus) {
      const fid = el.dataset.auditFocus;
      ui.audit.focuses = el.checked
        ? [...new Set([...ui.audit.focuses, fid])]
        : ui.audit.focuses.filter((x) => x !== fid);
      renderActiveView();
    } else if (el.dataset.enableAgent) {
      const next = Object.assign({}, ui.store.enabledAgents, { [el.dataset.enableAgent]: el.checked });
      chrome.storage.local.set({ enabledAgents: next });
    } else if (el.id === 'set-interval') {
      const v = Number(el.value);
      chrome.storage.local.set({ autoRefreshInterval: v, autoRefresh: v > 0 });
    } else if (el.id === 'set-theme') {
      chrome.storage.local.set({ uiTheme: el.value });
      if (typeof applyTheme === 'function') applyTheme(el.value);
    } else if (el.id === 'set-notify-low') { chrome.storage.local.set({ notifyLow: el.checked }); }
    else if (el.id === 'set-move') { chrome.storage.local.set({ moveReminder: el.checked }); }
    else if (el.id === 'set-hair') { chrome.storage.local.set({ showHair: el.checked }); }
    else if (el.id === 'badge-toggle') { chrome.storage.local.set({ floatBadge: el.checked }); }
    else if (el.id === 'set-updates') { chrome.storage.local.set({ checkUpdates: el.checked }); }
  });
}

async function consumePanelIntent(intentObj) {
  if (!intentObj || !intentObj.intent) return;
  const { intent, extra } = intentObj;
  if (intent === 'books') { ui.view = 'books'; renderActiveView(); return; }
  if (intent === 'insights') { ui.view = 'insights'; renderActiveView(); return; }
  if (intent === 'audit') { await prepareAuditDefaults(); ui.view = 'audit'; renderActiveView(); return; }
  if (intent === 'ask' || intent === 'crosscheck' || intent === 'dispatch') {
    const taskId = (extra && extra.taskId) || (intent === 'dispatch' ? 'ask' : 'second');
    await initTask(taskId, extra || {});
    return;
  }
  ui.view = 'quotas';
  renderActiveView();
}

function bootPanel() {
  wireStaticListeners();
  const keys = Object.keys(ui.store);
  chrome.storage.local.get(keys, (res) => {
    Object.assign(ui.store, res || {});
    if (!ui.store.sitAt) {
      ui.store.sitAt = Date.now();
      chrome.storage.local.set({ sitAt: ui.store.sitAt });
    }
    if (typeof applyTheme === 'function') applyTheme(ui.store.uiTheme || 'dark');
    applyStoredLang(ui.store.uiLang || 'en');
    renderActiveView();

    if (chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'takePanelIntent' }, (it) => {
        if (!chrome.runtime.lastError && it) consumePanelIntent(it);
      });
    }
  });

  if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch) return;
      Object.keys(ch).forEach((k) => { ui.store[k] = ch[k].newValue; });
      if (ch.uiTheme && typeof applyTheme === 'function') applyTheme(ch.uiTheme.newValue || 'dark');
      if (ch.uiLang) applyStoredLang(ch.uiLang.newValue || 'en');
      // Refreshing quota NEVER overwrites ui.task.targets!
      renderActiveView();
    });
  }

  if (chrome.runtime && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'panelIntent') consumePanelIntent(msg);
    });
  }
}

if (typeof document !== 'undefined' && document.readyState !== 'loading') bootPanel();
else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', bootPanel);
