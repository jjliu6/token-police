// Floating badge on the AI sites themselves (top frame only).
//
// The toolbar popup / side panel is out of sight while you are working in a
// chat, so features living there get forgotten. This puts a small draggable
// shield on the page: a ring for this site's remaining quota, a menu with
// every tracked quota plus Cross-check / Dispatch, and the 2-hour move nudge.
//
// It renders inside a closed shadow root so the host site's CSS can't restyle
// it and ours can't leak into the site. Cross-check and Dispatch still run in
// the side panel (same flow as before); the badge only opens it there.
//
// Everything is wrapped in an IIFE: content scripts share one global scope,
// and content.js already owns many top-level names.

(function () {
  const QUOTAS = [
    { id: 'claude-code', name: 'Claude' },
    { id: 'codex', name: 'Codex' },
    { id: 'grok-build', name: 'Grok' },
    { id: 'gemini', name: 'Gemini' },
    { id: 'cursor', name: 'Cursor' },
    { id: 'grok-bot', name: 'Grok Bot' },
  ];

  const STR = {
    en: {
      title: 'Token Police', close: 'Close', open: 'Open Token Police',
      most: 'most', none: 'No quota data yet. Open the full panel once to refresh.',
      cc: 'Cross-check this conversation', ccSub: 'Pick a reviewer in the side panel{key}',
      dp: 'Ask several AIs the same thing', dpSub: 'Dispatch',
      panel: 'Open full panel', hide: 'Hide badge', hideTip: 'Turn it back on in the panel’s settings',
      noPanel: 'Chrome didn’t open the side panel. Click the Token Police icon in the toolbar.',
      moveHead: 'Time to move', moveBody: '{name} used {n}% of its quota in 2 hours.',
      done: 'Done', later: 'In 15 min', left: '{n}% left',
    },
    fr: {
      title: 'Token Police', close: 'Fermer', open: 'Ouvrir Token Police',
      most: 'max', none: 'Pas encore de quota. Ouvre le panneau complet une fois pour actualiser.',
      cc: 'Contre-expertiser cette conversation', ccSub: 'Choisis un relecteur dans le panneau{key}',
      dp: 'Poser la même question à plusieurs IA', dpSub: 'Dispatch',
      panel: 'Ouvrir le panneau', hide: 'Masquer le badge', hideTip: 'Réactive-le dans les réglages du panneau',
      noPanel: 'Chrome n’a pas ouvert le panneau. Clique sur l’icône Token Police de la barre d’outils.',
      moveHead: 'Bouge un peu', moveBody: '{name} a utilisé {n} % de son quota en 2 heures.',
      done: 'Fait', later: 'Dans 15 min', left: '{n} % restant',
    },
    zh: {
      title: 'Token Police', close: '关闭', open: '打开 Token Police',
      most: '最多', none: '还没有额度数据，打开完整面板刷新一次。',
      cc: '交叉评审这段对话', ccSub: '在侧边栏里选评审 AI{key}',
      dp: '同一个问题，同时问几个 AI', dpSub: 'Dispatch',
      panel: '打开完整面板', hide: '隐藏徽标', hideTip: '可以在面板设置里重新打开',
      noPanel: 'Chrome 没有打开侧边栏，请点浏览器工具栏上的 Token Police 图标。',
      moveHead: '起来动一动', moveBody: '{name} 2 小时内用掉了 {n}% 额度。',
      done: '做完了', later: '15 分钟后', left: '剩 {n}%',
    },
  };

  const NUDGE_TTL_MS = 45 * 60000;
  const SNOOZE_MS = 15 * 60000;
  const SIZE = 52;

  function langOf(stored) {
    return stored === 'zh' || stored === 'fr' ? stored : 'en';
  }

  function fmt(s, vars) {
    return String(s).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
  }

  // Which quota card belongs to the site this tab is on. ChatGPT chat has no
  // quota card; only its Codex surface does.
  function siteQuotaId(host, path) {
    const h = String(host || '').toLowerCase();
    if (h === 'claude.ai' || h.endsWith('.claude.ai')) return 'claude-code';
    if (h === 'grok.com' || h.endsWith('.grok.com')) return 'grok-build';
    if (h === 'gemini.google.com') return 'gemini';
    if (h === 'cursor.com' || h.endsWith('.cursor.com')) return 'cursor';
    if ((h === 'chatgpt.com' || h.endsWith('.chatgpt.com')) && /^\/codex(\/|$)/.test(String(path || ''))) return 'codex';
    return null;
  }

  function pctOf(row) {
    const p = row && row.limits && row.limits[0] && row.limits[0].percent_left;
    return typeof p === 'number' && isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null;
  }

  // Rows for the menu: tracked agents that have a number, in registry order,
  // with the highest remaining one flagged.
  function quotaRows(agents, enabled) {
    const rows = [];
    for (let i = 0; i < QUOTAS.length; i++) {
      const q = QUOTAS[i];
      if (enabled && enabled[q.id] === false) continue;
      const pct = pctOf(agents && agents[q.id]);
      if (pct == null) continue;
      rows.push({ id: q.id, name: q.name, pct, best: false });
    }
    if (rows.length > 1) {
      let best = rows[0];
      for (let i = 1; i < rows.length; i++) if (rows[i].pct > best.pct) best = rows[i];
      best.best = true;
    }
    return rows;
  }

  function ringColor(pct) {
    if (pct == null) return '#5B6270';
    if (pct < 20) return '#EF4444';
    if (pct < 40) return '#F59E0B';
    return '#F97316';
  }

  // Stored position is the gap to the right / bottom edge, so the badge stays
  // in its corner when the window is resized.
  function clampPos(pos, vw, vh) {
    const def = { right: 24, bottom: 120 };
    const p = pos && typeof pos === 'object' ? pos : def;
    const r = Number.isFinite(p.right) ? p.right : def.right;
    const b = Number.isFinite(p.bottom) ? p.bottom : def.bottom;
    const maxR = Math.max(8, (vw || 1280) - SIZE - 8);
    const maxB = Math.max(8, (vh || 800) - SIZE - 8);
    return { right: Math.min(Math.max(8, r), maxR), bottom: Math.min(Math.max(8, b), maxB) };
  }

  // Where the menu / nudge card opens relative to the badge: toward the middle
  // of the screen, so it never runs off an edge.
  function cardPlacement(pos, vw, vh) {
    const left = (vw || 1280) - pos.right - SIZE;
    const top = (vh || 800) - pos.bottom - SIZE;
    return {
      alignRight: left + SIZE / 2 > (vw || 1280) / 2,
      above: top + SIZE / 2 > (vh || 800) / 2,
    };
  }

  // Chrome reports shortcuts as "Alt+Shift+K"; show Mac users the symbols.
  function shortcutText(raw, mac) {
    const k = String(raw || '').trim();
    if (!k) return '';
    if (!mac) return k;
    return k.replace(/Alt\+/g, '\u2325').replace(/Shift\+/g, '\u21e7').replace(/(Command|MacCtrl)\+/g, '\u2318').replace(/Ctrl\+/g, '\u2303');
  }

  function nudgeVisible(n, now) {
    if (!n || !n.at || n.done) return false;
    if (now - n.at > NUDGE_TTL_MS) return false;
    if (n.snoozeUntil && now < n.snoozeUntil) return false;
    return true;
  }

  const api = { siteQuotaId, quotaRows, clampPos, cardPlacement, nudgeVisible, pctOf, ringColor, langOf, shortcutText };
  try { globalThis.TPFloat = api; } catch (e) {}

  // ---- page side -----------------------------------------------------------

  function shouldRun() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    try { if (window.top !== window) return false; } catch (e) { return false; }
    const href = String(location.href || '');
    if (/cawrefresh/.test(href)) return false; // background scrape tabs
    return !!(typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local);
  }

  if (!shouldRun()) return;

  const CSS = `
    :host{all:initial}
    @media print{.wrap{display:none!important}}
    *{box-sizing:border-box;font-family:Inter,"PingFang SC","Noto Sans SC",system-ui,-apple-system,sans-serif}
    .wrap{position:fixed;z-index:2147483000;width:${SIZE}px;height:${SIZE}px}
    .badge{position:absolute;inset:0;border:none;padding:0;background:none;cursor:grab;touch-action:none}
    .badge:active{cursor:grabbing}
    .ring{position:absolute;inset:0}
    .core{position:absolute;inset:5px;border-radius:50%;background:#16181D;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 22px rgba(20,24,32,.35);transition:transform .15s}
    .badge:hover .core{transform:scale(1.06)}
    .badge:focus-visible{outline:2px solid #F97316;outline-offset:3px;border-radius:50%}
    .pct{position:absolute;right:-8px;top:-8px;height:20px;min-width:20px;padding:0 6px;border-radius:10px;background:#C2410C;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;pointer-events:none}
    .dot{position:absolute;left:-2px;top:-2px;width:12px;height:12px;border-radius:50%;background:#EF4444;border:2px solid #fff;pointer-events:none}
    .card{position:absolute;width:320px;background:#fff;color:#16181D;border:1px solid #E1E4E9;border-radius:16px;box-shadow:0 18px 50px rgba(20,24,32,.22);padding:14px;display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.45}
    .card.dark{background:#16181D;color:#fff;border-color:#16181D}
    .hd{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .hd b{font-size:14px}
    .x{width:28px;height:28px;border:none;border-radius:8px;background:#F1F2F5;color:#3D4350;font-size:18px;line-height:1;cursor:pointer;flex:none}
    .dark .x{background:rgba(255,255,255,.1);color:#fff}
    .rows{display:flex;flex-direction:column;gap:7px}
    .row{display:flex;align-items:center;gap:10px}
    .row .n{width:64px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .row .bar{flex:1;height:6px;border-radius:3px;background:#EDEFF2;position:relative;overflow:hidden}
    .row .bar i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:#9AA1AC}
    .row.best .bar i{background:#F97316}
    .row .v{width:74px;text-align:right;font-variant-numeric:tabular-nums}
    .row .v em{font-style:normal;font-size:11px;font-weight:700;color:#C2410C;margin-left:4px}
    .muted{color:#5B6270}
    .dark .muted{color:#C9CDD4}
    .sep{height:1px;background:#EDEFF2}
    .act{display:flex;flex-direction:column;gap:2px;text-align:left;border-radius:12px;padding:11px 13px;cursor:pointer;font:inherit;border:1px solid #E1E4E9;background:#fff;color:#16181D}
    .act b{font-size:14px}
    .act span{font-size:12px;color:#5B6270}
    .act.primary{background:#16181D;border-color:#16181D;color:#fff}
    .act.primary span{color:#C9CDD4}
    .act:hover{filter:brightness(.97)}
    .ft{display:flex;justify-content:space-between;gap:8px}
    .ln{border:none;background:none;padding:4px 0;font:inherit;font-size:12px;color:#5B6270;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
    .msg{font-size:12px;color:#B42318}
    .big{font-size:15px;font-weight:600}
    .btns{display:flex;gap:8px}
    .go{flex:1;height:38px;border:none;border-radius:10px;background:#C2410C;color:#fff;font:inherit;font-weight:700;cursor:pointer}
    .lt{height:38px;padding:0 12px;border:1px solid rgba(255,255,255,.25);border-radius:10px;background:transparent;color:#fff;font:inherit;cursor:pointer}
  `;

  const state = {
    lang: 'en', agents: {}, enabled: {}, pos: null, nudge: null,
    menu: false, panelMsg: '', hidden: false, built: false, shortcut: '',
  };
  const isMac = /Mac|iPhone|iPad/.test((navigator && (navigator.platform || navigator.userAgent)) || '');
  const t = (k, v) => fmt((STR[state.lang] || STR.en)[k] || STR.en[k] || k, v);
  const keyHint = () => (state.shortcut ? ' \u00b7 ' + shortcutText(state.shortcut, isMac) : '');

  // After the extension is reloaded or updated, this copy of the script is
  // orphaned: chrome.runtime.id goes away and every call throws. Remove the
  // badge instead of leaving a dead one on the page.
  function alive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }

  let host, root, wrap;

  function log(event, extra) {
    try { chrome.runtime.sendMessage(Object.assign({ type: 'featureLog', event }, extra || {}), () => void chrome.runtime.lastError); } catch (e) {}
  }

  // DOM builder. Google sites (Gemini) enforce Trusted Types, which rejects
  // innerHTML strings, so every node is created explicitly.
  const SVGNS = 'http://www.w3.org/2000/svg';
  function h(tag, attrs, kids) {
    const svg = tag.indexOf('svg:') === 0;
    const el = svg ? document.createElementNS(SVGNS, tag.slice(4)) : document.createElement(tag);
    const a = attrs || {};
    Object.keys(a).forEach((k) => {
      const v = a[k];
      if (v == null || v === false) return;
      if (k === 'text') el.textContent = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (kids || []).forEach((c) => {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  function shield() {
    return h('svg:svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
      h('svg:path', { d: 'M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z' }),
      h('svg:path', { d: 'M9 12.5l2 2 4-4' }),
    ]);
  }

  let resizeBound = false;
  function build() {
    if (state.built) return;
    const stale = document.getElementById('token-police-float');
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
    host = document.createElement('div');
    host.id = 'token-police-float';
    root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
    wrap = document.createElement('div');
    wrap.className = 'wrap';
    root.appendChild(wrap);
    (document.body || document.documentElement).appendChild(host);
    wrap.addEventListener('click', onClick);
    wrap.addEventListener('pointerdown', onPointerDown);
    if (!resizeBound) { window.addEventListener('resize', () => place()); resizeBound = true; }
    state.built = true;
  }

  function teardown() {
    if (host && host.parentNode) host.parentNode.removeChild(host);
    state.built = false;
    state.menu = false;
  }

  function place() {
    if (!wrap) return null;
    const p = clampPos(state.pos, window.innerWidth, window.innerHeight);
    wrap.style.right = p.right + 'px';
    wrap.style.bottom = p.bottom + 'px';
    return p;
  }

  function cardStyle(p) {
    const at = cardPlacement(p, window.innerWidth, window.innerHeight);
    const hz = at.alignRight ? 'right:0' : 'left:0';
    const v = at.above ? `bottom:${SIZE + 12}px` : `top:${SIZE + 12}px`;
    return `${hz};${v}`;
  }

  function render() {
    if (state.hidden) { teardown(); return; }
    build();
    const p = place();
    const now = Date.now();
    const siteId = siteQuotaId(location.hostname, location.pathname);
    const sitePct = siteId ? pctOf(state.agents[siteId]) : null;
    const pending = nudgeVisible(state.nudge, now);
    const C = 2 * Math.PI * 23;
    const ring = h('svg:svg', { class: 'ring', width: SIZE, height: SIZE, viewBox: '0 0 52 52', 'aria-hidden': 'true' }, [
      h('svg:circle', { cx: 26, cy: 26, r: 23, fill: 'none', stroke: '#2A2F38', 'stroke-width': 4 }),
      sitePct == null ? null : h('svg:circle', {
        cx: 26, cy: 26, r: 23, fill: 'none', stroke: ringColor(sitePct), 'stroke-width': 4, 'stroke-linecap': 'round',
        'stroke-dasharray': `${((C * sitePct) / 100).toFixed(1)} ${C.toFixed(1)}`, transform: 'rotate(-90 26 26)',
      }),
    ]);
    const badge = h('button', { class: 'badge', 'data-a': 'toggle', 'aria-label': t('open'), 'aria-expanded': state.menu ? 'true' : 'false', title: t('title') }, [
      ring,
      h('span', { class: 'core' }, [shield()]),
      sitePct == null ? null : h('span', { class: 'pct', text: sitePct + '%' }),
      pending && state.menu ? h('span', { class: 'dot' }) : null,
    ]);
    const kids = [badge];
    if (state.menu) kids.push(menuCard(p));
    else if (pending) kids.push(nudgeCard(p));
    wrap.replaceChildren(...kids);
  }

  function menuCard(p) {
    const rows = quotaRows(state.agents, state.enabled);
    const list = rows.length
      ? h('div', { class: 'rows' }, rows.map((r) => h('div', { class: 'row' + (r.best ? ' best' : '') }, [
        h('span', { class: 'n', text: r.name }),
        h('span', { class: 'bar' }, [h('i', { style: `width:${r.pct}%` })]),
        h('span', { class: 'v' }, [r.pct + '%', r.best ? h('em', { text: t('most') }) : null]),
      ])))
      : h('div', { class: 'muted', text: t('none') });
    return h('div', { class: 'card', role: 'dialog', 'aria-label': t('title'), style: cardStyle(p) }, [
      h('div', { class: 'hd' }, [h('b', { text: t('title') }), h('button', { class: 'x', 'data-a': 'close', 'aria-label': t('close'), text: '\u00d7' })]),
      list,
      h('div', { class: 'sep' }),
      h('button', { class: 'act primary', 'data-a': 'crosscheck' }, [h('b', { text: t('cc') }), h('span', { text: t('ccSub', { key: keyHint() }) })]),
      h('button', { class: 'act', 'data-a': 'dispatch' }, [h('b', { text: t('dp') }), h('span', { text: t('dpSub') })]),
      state.panelMsg ? h('div', { class: 'msg', role: 'status', text: state.panelMsg }) : null,
      h('div', { class: 'ft' }, [
        h('button', { class: 'ln', 'data-a': 'panel', text: t('panel') }),
        h('button', { class: 'ln', 'data-a': 'hide', title: t('hideTip'), text: t('hide') }),
      ]),
    ]);
  }

  function nudgeCard(p) {
    const n = state.nudge;
    const act = n.act ? (n.act[state.lang] || n.act.en || '') : '';
    return h('div', { class: 'card dark', role: 'status', style: cardStyle(p) }, [
      h('div', { class: 'hd' }, [h('b', { text: t('moveHead') }), h('button', { class: 'x', 'data-a': 'later', 'aria-label': t('later'), text: '\u00d7' })]),
      h('div', { class: 'muted', text: t('moveBody', { name: n.name || '', n: Math.round(n.burn || 0) }) }),
      act ? h('div', { class: 'big', text: act }) : null,
      h('div', { class: 'btns' }, [h('button', { class: 'go', 'data-a': 'done', text: t('done') }), h('button', { class: 'lt', 'data-a': 'later', text: t('later') })]),
    ]);
  }

  // ---- interaction -----------------------------------------------------------

  let drag = null;
  let suppressClick = false;

  function onPointerDown(e) {
    const b = e.target && e.target.closest ? e.target.closest('.badge') : null;
    if (!b || e.button !== 0) return;
    const p = clampPos(state.pos, window.innerWidth, window.innerHeight);
    drag = { x: e.clientX, y: e.clientY, right: p.right, bottom: p.bottom, moved: false };
    const move = (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      drag.moved = true;
      state.pos = clampPos({ right: drag.right - dx, bottom: drag.bottom - dy }, window.innerWidth, window.innerHeight);
      place();
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      if (drag && drag.moved) {
        // Swallow only the click this same release may produce; browsers don't
        // always fire one after a drag, so clear the flag right after.
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        try { chrome.storage.local.set({ floatPos: state.pos }); } catch (err) {}
        render();
      }
      drag = null;
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  function openPanel(intent) {
    log('float_action', { action: intent || 'panel' });
    try {
      chrome.runtime.sendMessage({ type: 'floatOpenPanel', intent: intent || null }, (res) => {
        const failed = chrome.runtime.lastError || !res || !res.ok;
        if (failed) {
          state.panelMsg = t('noPanel');
          state.menu = true;
        } else {
          state.panelMsg = '';
          state.menu = false;
        }
        render();
      });
    } catch (e) {
      state.panelMsg = t('noPanel');
      render();
    }
  }

  function onClick(e) {
    const el = e.target && e.target.closest ? e.target.closest('[data-a]') : null;
    if (!el) return;
    if (!alive()) { teardown(); return; }
    const a = el.getAttribute('data-a');
    if (a === 'toggle') {
      if (suppressClick) { suppressClick = false; return; }
      state.menu = !state.menu;
      state.panelMsg = '';
      if (state.menu) log('float_menu_open');
      render();
      return;
    }
    if (a === 'close') { state.menu = false; render(); return; }
    if (a === 'crosscheck' || a === 'dispatch' || a === 'panel') { openPanel(a === 'panel' ? null : a); return; }
    if (a === 'hide') {
      log('float_hide');
      state.hidden = true;
      try { chrome.storage.local.set({ floatBadge: false }); } catch (err) {}
      render();
      return;
    }
    if (a === 'done' || a === 'later') {
      const now = Date.now();
      const n = Object.assign({}, state.nudge);
      if (a === 'done') n.done = true;
      else n.snoozeUntil = now + SNOOZE_MS;
      state.nudge = n;
      const patch = { moveNudge: n };
      if (a === 'done') patch.lastMovedAt = now; // same clock the panel's "done" resets
      try { chrome.storage.local.set(patch); } catch (err) {}
      log(a === 'done' ? 'move_nudge_done' : 'move_nudge_snooze', { agent: n.id || '' });
      if (a === 'later') setTimeout(render, SNOOZE_MS + 1000);
      render();
    }
  }

  // Close the menu on a click anywhere else on the page, or on Escape.
  document.addEventListener('pointerdown', (e) => {
    if (!state.menu || !host) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.indexOf(host) >= 0) return;
    state.menu = false;
    state.panelMsg = '';
    render();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.menu) return;
    state.menu = false;
    state.panelMsg = '';
    render();
  }, true);

  // ---- data ------------------------------------------------------------------

  let shownNudgeAt = 0;
  function maybeLogNudge() {
    const n = state.nudge;
    if (nudgeVisible(n, Date.now()) && n.at !== shownNudgeAt) {
      shownNudgeAt = n.at;
      log('move_nudge_shown', { agent: n.id || '' });
    }
  }

  const KEYS = ['floatBadge', 'floatPos', 'agents', 'enabledAgents', 'uiLang', 'moveNudge', 'crosscheckShortcut'];
  chrome.storage.local.get(KEYS, (res) => {
    res = res || {};
    state.hidden = res.floatBadge === false;
    state.pos = res.floatPos || null;
    state.agents = res.agents || {};
    state.enabled = res.enabledAgents || {};
    state.lang = langOf(res.uiLang);
    state.nudge = res.moveNudge || null;
    state.shortcut = typeof res.crosscheckShortcut === 'string' ? res.crosscheckShortcut : '';
    render();
    maybeLogNudge();
  });

  if (chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area && area !== 'local') return;
      let dirty = false;
      if (changes.floatBadge) { state.hidden = changes.floatBadge.newValue === false; dirty = true; }
      if (changes.agents) { state.agents = changes.agents.newValue || {}; dirty = true; }
      if (changes.enabledAgents) { state.enabled = changes.enabledAgents.newValue || {}; dirty = true; }
      if (changes.uiLang) { state.lang = langOf(changes.uiLang.newValue); dirty = true; }
      if (changes.moveNudge) { state.nudge = changes.moveNudge.newValue || null; dirty = true; }
      if (changes.floatPos && !drag) { state.pos = changes.floatPos.newValue || null; dirty = true; }
      if (changes.crosscheckShortcut) { state.shortcut = changes.crosscheckShortcut.newValue || ''; dirty = true; }
      if (dirty) { render(); maybeLogNudge(); }
    });
  }

  // Housekeeping every few seconds:
  // - orphaned after an extension reload → take the badge off the page;
  // - the site rebuilt <body> and dropped our host → put it back;
  // - SPA navigation (chatgpt.com/c → /codex) changes which quota the ring shows;
  // - nudges expire on their own, so repaint about once a minute.
  let lastHref = location.href;
  let ticks = 0;
  const timer = setInterval(() => {
    if (!alive()) {
      clearInterval(timer);
      teardown();
      return;
    }
    if (state.hidden) return;
    ticks++;
    const moved = location.href !== lastHref;
    lastHref = location.href;
    const lost = state.built && host && !host.isConnected;
    if (lost) state.built = false;
    if (moved || lost || (ticks % 20 === 0 && !state.menu)) render();
  }, 3000);
})();
