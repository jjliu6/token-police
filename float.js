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
  const QUOTAS = AGENTS.map(({ id, name }) => ({ id, name: id === 'claude-code' ? 'Claude' : name }));

  const STR = {
    en: {
      analytics: 'Usage analytics', quota: 'Remaining quota', basis: 'Lowest active limit', check: 'Cross-check', ask: 'Dispatch', noAnalytics: 'Could not open analytics. Try the side panel.', drag: 'Drag to move',
      title: 'Token Police', close: 'Close', open: 'Open Token Police',
      most: 'most', none: 'No quota data yet. Open the full panel once to refresh.',
      stale: 'Quota data is out of date. Open the full panel to refresh.',
      cc: 'Cross-check this conversation', ccSub: 'Pick a reviewer in the side panel{key}',
      dp: 'Ask several AIs the same thing', dpSub: 'Dispatch',
      panel: 'Open full panel', hide: 'Hide badge', hideTip: 'Turn it back on in the panel’s settings',
      noPanel: 'Chrome didn’t open the side panel. Click the Token Police icon in the toolbar.',
      moveHead: 'Time to move', moveBody: '{name} used {n}% of its quota in 2 hours.',
      done: 'Done', later: 'In 15 min', left: '{n}% left',
      checkSel: 'Check selection', progress: 'See progress', view: 'See the reply', low: 'Quota is low', thisOne: 'Cross-check this answer',
      whyBlank: 'Waiting for the first answer', whyBusy: 'Waiting for the answer to finish', whyUnclear: 'The last answer can’t be read here. Pick or paste it in the side panel.',
      chip: 'Shortcut', chip0: 'Smart', chip1: 'Shield only', chip2: 'Always shown', unknown: 'unknown',
    },
    fr: {
      analytics: 'Analyses', quota: 'Quota disponible', basis: 'Limite la plus basse', check: 'Contre-expertise', ask: 'Dispatch', noAnalytics: 'Ouvrez les analyses depuis le panneau.', drag: 'Glisser pour déplacer',
      title: 'Token Police', close: 'Fermer', open: 'Ouvrir Token Police',
      most: 'max', none: 'Pas encore de quota. Ouvre le panneau complet une fois pour actualiser.',
      stale: 'Quota trop ancien. Ouvre le panneau complet pour actualiser.',
      cc: 'Contre-expertiser cette conversation', ccSub: 'Choisis un relecteur dans le panneau{key}',
      dp: 'Poser la même question à plusieurs IA', dpSub: 'Dispatch',
      panel: 'Ouvrir le panneau', hide: 'Masquer le badge', hideTip: 'Réactive-le dans les réglages du panneau',
      noPanel: 'Chrome n’a pas ouvert le panneau. Clique sur l’icône Token Police de la barre d’outils.',
      moveHead: 'Bouge un peu', moveBody: '{name} a utilisé {n} % de son quota en 2 heures.',
      done: 'Fait', later: 'Dans 15 min', left: '{n} % restant',
      checkSel: 'Vérifier la sélection', progress: 'Voir l’avancement', view: 'Voir la réponse', low: 'Quota faible', thisOne: 'Contre-expertiser cette réponse',
      whyBlank: 'En attente de la première réponse', whyBusy: 'En attente de la fin de la réponse', whyUnclear: 'La dernière réponse est illisible ici. Choisis-la ou colle-la dans le panneau.',
      chip: 'Raccourci', chip0: 'Intelligent', chip1: 'Bouclier seul', chip2: 'Toujours affiché', unknown: 'inconnu',
    },
    zh: {
      analytics: '用量分析', quota: '可用额度', basis: '取各时段最低剩余比例', check: '交叉检查', ask: '指派', noAnalytics: '未能打开用量分析，请从侧栏重试。', drag: '拖动可调整位置',
      title: 'Token Police', close: '关闭', open: '打开 Token Police',
      most: '最多', none: '还没有额度数据，打开完整面板刷新一次。',
      stale: '额度数据已过期，请打开完整面板刷新。',
      cc: '交叉评审这段对话', ccSub: '在侧边栏里选评审 AI{key}',
      dp: '同一个问题，同时问几个 AI', dpSub: 'Dispatch',
      panel: '打开侧栏', hide: '隐藏浮标', hideTip: '可以在面板设置里重新打开',
      noPanel: 'Chrome 没有打开侧边栏，请点浏览器工具栏上的 Token Police 图标。',
      moveHead: '起来动一动', moveBody: '{name} 2 小时内用掉了 {n}% 额度。',
      done: '做完了', later: '15 分钟后', left: '剩 {n}%',
      checkSel: '检查选段', progress: '查看进度', view: '查看意见', low: '额度偏低', thisOne: 'Cross-check 这条回答',
      whyBlank: '等待第一条回答', whyBusy: '等待回答完成', whyUnclear: '这里读不出最后一条回答，可在侧栏里手动选择或粘贴。',
      chip: '快捷按钮', chip0: '智能显示', chip1: '仅点盾牌', chip2: '始终显示', unknown: '未知',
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
    const pct = quotaRemaining(row);
    return pct == null ? null : Math.round(pct);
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
      best.best = best.pct > 0;
    }
    return rows;
  }

  function quotaMenuEmpty(agents, enabled) {
    if (quotaRows(agents, enabled).length) return null;
    const cached = QUOTAS.some((q) => (!enabled || enabled[q.id] !== false) && agents && agents[q.id] &&
      Array.isArray(agents[q.id].limits) && agents[q.id].limits.length);
    return cached ? 'stale' : 'none';
  }

  function ringColor(pct) {
    if (pct == null) return '#8e98a8';
    if (pct < 20) return '#f07a7a';
    if (pct <= 50) return '#e7b85a';
    return '#45d6a4';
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

  // What the shortcut next to the shield offers, from what the page shows and
  // where a running task stands. `look` is the page's own reading; nothing is
  // guessed: a blank or unfinished page gets a reason, not an old answer.
  //   kind: selection | ready | working | done | blank | busy | unclear | none
  function quickFor(look, selection, task, replyReady) {
    if (task && task.role === 'source') return task.phase === 'deciding' ? { kind: 'done', label: 'view' } : { kind: 'working', label: 'progress' };
    if (task && task.role === 'target') return replyReady ? { kind: 'done', label: 'view' } : { kind: 'working', label: 'progress' };
    const state = (look && look.state) || 'none';
    if (selection) return { kind: 'selection', label: 'checkSel' };
    if (state === 'ready') return { kind: 'ready', label: 'check' };
    if (state === 'blank') return { kind: 'blank', why: 'whyBlank' };
    if (state === 'busy') return { kind: 'busy', why: 'whyBusy' };
    if (state === 'unclear') return { kind: 'unclear', why: 'whyUnclear', label: 'check' };
    return { kind: 'none', label: 'check' };
  }

  // Is the shortcut drawn right now? 0 smart: for a few seconds after
  // something new, then only on hover or focus. 1: never. 2: always.
  function chipShown(style, kind, fresh) {
    if (!['selection', 'ready', 'done', 'working'].includes(kind)) return 'no';
    if (style === 1) return 'no';
    if (style === 2) return 'yes';
    return fresh && kind !== 'working' ? 'yes' : 'peek';
  }

  const api = { siteQuotaId, quotaRows, quotaMenuEmpty, clampPos, cardPlacement, nudgeVisible, pctOf, ringColor, langOf, shortcutText, quickFor, chipShown };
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
    .ring{position:absolute;inset:0;filter:drop-shadow(0 8px 16px rgba(8,12,18,.28))}
    .core{position:absolute;inset:7px;border-radius:13px;background:#121820;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;box-shadow:inset 0 0 0 1px rgba(111,224,188,.28);color:#e8fff5;transition:transform .15s}
    .core svg{width:17px;height:17px;color:#6fe0bc}
    .badge:hover .core{transform:scale(1.05)}
    .badge:focus-visible{outline:2px solid #6fe0bc;outline-offset:3px;border-radius:16px}
    .core-pct{font-size:10px;font-weight:750;letter-spacing:.01em;color:#e8fff5;line-height:1;font-variant-numeric:tabular-nums}
    .dot{position:absolute;right:0;top:0;width:11px;height:11px;border-radius:50%;background:#f07a7a;border:2px solid #0c1016;pointer-events:none}
    .wrap{color-scheme:dark;--bg:#191f29;--ink:#f4f7fa;--muted:#acb8c9;--line:#303a49;--button:#232d3a;--accent:#7fe3c3;--strong:#113c31;--low:#ff9696}
    .wrap.light{color-scheme:light;--bg:#fff;--ink:#15212b;--muted:#596777;--line:#e1e7ec;--button:#f4f7f9;--accent:#16745e;--strong:#e1f9ef;--low:#bd3d43}
    .card{position:absolute;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:18px;box-shadow:0 14px 48px #131b2c26,0 2px 8px #131b2c12;padding:15px;display:flex;flex-direction:column;gap:13px;font-size:13px;line-height:1.4;overflow:auto;overscroll-behavior:contain}
    .card>*{flex-shrink:0}
    .hd,.ft,.cap{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .hd b{font-size:15px;letter-spacing:-.3px;display:flex;align-items:center;gap:7px}
    .hd b svg{color:var(--accent);width:19px;height:19px}
    button{cursor:pointer;appearance:none;font:inherit;color:inherit;background:none;border:0;padding:0}
    button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .x{width:25px;height:25px;border-radius:50%;background:var(--button);color:var(--muted);font-size:18px;line-height:1}
    .rows{display:flex;flex-direction:column;gap:10px}
    .row{display:grid;align-items:center;gap:10px;grid-template-columns:69px 1fr 42px;font-size:12px}
    .row .n{white-space:nowrap;font-weight:550}
    .row .bar{height:6px;border-radius:4px;background:var(--line);position:relative;overflow:hidden}
    .row .bar i{position:absolute;inset:0 auto 0 0;border-radius:4px;background:#899aae}
    .row.best .bar i{background:#31b58b}
    .row.best .v{color:var(--accent)}
    .row.low .bar i{background:#ea7779}
    .row.low .v{color:var(--low)}
    .row .v{text-align:right;font-variant-numeric:tabular-nums;font-weight:650}
    .muted,.cap,.ft{color:var(--muted);font-size:11px}
    .cap{border-top:1px solid var(--line);padding-top:11px}
    .cap b{font-weight:600;font-size:12px}
    .act{display:flex;align-items:center;justify-content:center;gap:7px;text-align:center;border-radius:11px;padding:11px 6px;font-size:12px;font-weight:600;background:var(--button);color:var(--ink);min-width:0;overflow-wrap:anywhere}
    .act.primary{background:var(--accent);color:var(--strong);font-size:13px;padding:12px}
    .act.primary span{margin-right:auto}
    .actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    .actions .primary{grid-column:1/-1}
    .act svg{flex:none}
    .ln{padding:2px;font-size:12px}
    .ln:hover{color:var(--accent);text-decoration:underline}
    .act:hover,.x:hover{filter:brightness(.94)}
    @media(max-width:330px){.actions{grid-template-columns:1fr}.row{gap:5px}.cap span{display:none}}
    @media(prefers-reduced-motion:reduce){.core{transition:none}}
    @media(forced-colors:active){.badge,.card,.act,.x,.ln{forced-color-adjust:auto}.core{border:2px solid ButtonText}}
    .chip{position:absolute;top:50%;transform:translateY(-50%);display:inline-flex;align-items:center;gap:6px;padding:10px 13px;border-radius:24px;border:1px solid #23453f;background:#173731;color:#fff;font-size:13px;font-weight:550;line-height:1;white-space:nowrap;box-shadow:0 5px 16px #153a3033}
    .chip svg{width:16px;height:16px;color:#8ce2c6}
    .chip:hover{background:#00594d}
    .chip.new{background:#00665b}
    .chip.low{background:#924a1c;border-color:#a65a28}
    .chip.peek{display:none}
    .wrap:is(:hover,:focus-within) .chip.peek{display:inline-flex}
    .mark{position:absolute;right:0;top:0;width:13px;height:13px;border-radius:50%;background:#00846b;border:2px solid #fff;pointer-events:none}
    .why{font-size:12px;color:var(--muted);line-height:1.45}
    .set{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--muted)}
    .set select{font:inherit;font-size:12px;color:var(--ink);background:var(--button);border:1px solid var(--line);border-radius:8px;padding:5px 8px;cursor:pointer}
    .act:disabled{opacity:.5;cursor:default;filter:none}
    .entry{position:fixed;z-index:2147482999;display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:9px;border:1px solid #cfe3da;background:#e4f3ec;color:#00665b;font-size:13px;font-weight:560;line-height:1.2;white-space:nowrap;box-shadow:0 2px 6px #16393414}
    .entry[hidden]{display:none}
    .entry:hover{background:#d5ecdf}
    .entry svg{width:15px;height:15px}
    .entry.dark{background:#173731;border-color:#23453f;color:#d6f5ea}
    @media print{.entry{display:none!important}}
    .msg{font-size:12px;color:var(--low)}
    .big{font-size:15px;font-weight:600}
    .btns{display:flex;gap:8px}
    .go{flex:1;height:38px;border:none;border-radius:10px;background:#C2410C;color:#fff;font:inherit;font-weight:700;cursor:pointer}
    .lt{height:38px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--ink);font:inherit;cursor:pointer}
  `;

  const state = {
    lang: 'en', agents: {}, enabled: {}, pos: null, nudge: null,
    menu: false, panelMsg: '', hidden: false, built: false, shortcut: '',
    chipStyle: 0, quick: { kind: 'none' }, look: null, selection: null, fresh: false, lowSeen: false, entryEl: null,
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

  let host, root, wrap, entry;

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

  function glyph(path) {
    return h('svg:svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [h('svg:path', { d: path })]);
  }

  function shield() {
    return h('svg:svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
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
    entry = h('button', { class: 'entry', 'data-a': 'entry', hidden: true });
    root.appendChild(entry);
    entry.addEventListener('click', onClick);
    // Pressing our own buttons must not drop a text selection on the page.
    const keepSelection = (e) => { if (e.target && e.target.closest && e.target.closest('.chip, .entry')) e.preventDefault(); };
    wrap.addEventListener('mousedown', keepSelection);
    entry.addEventListener('mousedown', keepSelection);
    wrap.addEventListener('click', onClick);
    wrap.addEventListener('change', onChange);
    wrap.addEventListener('pointerdown', onPointerDown);
    if (!resizeBound) { window.addEventListener('resize', () => { if (state.built) place(); }); resizeBound = true; }
    state.built = true;
  }

  function teardown() {
    clearTimeout(freshTimer);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    state.built = false;
    state.menu = false;
  }

  function place() {
    if (!wrap) return null;
    const p = clampPos(state.pos, window.innerWidth, window.innerHeight);
    wrap.style.right = p.right + 'px';
    wrap.style.bottom = p.bottom + 'px';
    const card = wrap.querySelector('.card');
    if (card) card.style.cssText = cardStyle(p);
    return p;
  }

  function cardStyle(p) {
    const at = cardPlacement(p, window.innerWidth, window.innerHeight);
    const width = Math.min(320, window.innerWidth - 16);
    const left = window.innerWidth - p.right - SIZE;
    const x = Math.max(8, Math.min(at.alignRight ? left + SIZE - width : left, window.innerWidth - width - 8));
    const space = at.above ? window.innerHeight - p.bottom - SIZE : p.bottom;
    const edge = at.above ? 'bottom' : 'top';
    return `left:${x - left}px;${edge}:${SIZE + 12}px;width:${width}px;max-height:${Math.max(60, space - 20)}px`;
  }

  const light = window.matchMedia('(prefers-color-scheme: light)');
  light.addEventListener('change', () => { if (state.built && alive()) render(); });

  function render() {
    if (state.hidden) { teardown(); return; }
    build();
    wrap.classList.toggle('light', state.theme === 'light' || (state.theme !== 'dark' && light.matches));
    const focused = root.activeElement && root.activeElement.getAttribute('data-a');
    const p = place();
    const now = Date.now();
    const siteId = siteQuotaId(location.hostname, location.pathname);
    const sitePct = siteId && state.enabled[siteId] !== false ? pctOf(state.agents[siteId]) : null;
    const pending = nudgeVisible(state.nudge, now);
    const q = state.quick;
    const inset = 3;
    const side = SIZE - inset * 2;
    const radius = 16;
    const ring = h('svg:svg', { class: 'ring', width: SIZE, height: SIZE, viewBox: `0 0 ${SIZE} ${SIZE}`, 'aria-hidden': 'true' }, [
      h('svg:rect', { x: inset, y: inset, width: side, height: side, rx: radius, ry: radius, fill: 'none', stroke: '#3a4556', 'stroke-width': 4 }),
      sitePct == null ? null : h('svg:rect', {
        x: inset, y: inset, width: side, height: side, rx: radius, ry: radius, fill: 'none', stroke: ringColor(sitePct), 'stroke-width': 4, 'stroke-linecap': 'round',
        pathLength: 100, 'stroke-dasharray': `${sitePct} ${100 - sitePct}`, transform: `rotate(-90 ${SIZE / 2} ${SIZE / 2})`,
      }),
    ]);
    const badgeLabel = t('open') + (sitePct == null ? '' : ' · ' + t('left', { n: sitePct }));
    const badge = h('button', { class: 'badge', 'data-a': 'toggle', 'aria-label': badgeLabel, 'aria-haspopup': 'dialog', 'aria-expanded': state.menu ? 'true' : 'false', title: t('title') + ' · ' + t('drag') }, [
      ring,
      h('span', { class: 'core' }, [shield(), sitePct == null ? (siteId ? h('span', { class: 'core-pct', text: '\u2014' }) : null) : h('span', { class: 'core-pct', text: sitePct + '%' })]),
      pending && state.menu ? h('span', { class: 'dot' }) : null,
      q.kind === 'done' ? h('span', { class: 'mark' }) : null,
    ]);
    const kids = [badge];
    // The shortcut: one tap to the next step, without opening the menu.
    const low = q.kind === 'ready' && sitePct != null && sitePct <= 10 && !state.lowSeen;
    const shown = state.menu || pending ? 'no' : chipShown(state.chipStyle, q.kind, state.fresh);
    if (shown !== 'no') {
      const side = cardPlacement(p, window.innerWidth, window.innerHeight).alignRight ? 'right' : 'left';
      kids.push(h('button', { class: 'chip' + (shown === 'peek' ? ' peek' : '') + (q.kind === 'done' ? ' new' : '') + (low ? ' low' : ''), 'data-a': low ? 'toggle' : 'quick',
        style: `${side}:${SIZE + 7}px`, title: low ? t('low') : (t(q.label) + (q.kind === 'ready' ? keyHint() : '')) }, [
        glyph(q.kind === 'working' || low ? 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2' : 'm4 6 3 3 5-5 M4 15l3 3 5-5 M14 8h6 M14 17h6'),
        low ? t('low') : t(q.label),
      ]));
    }
    if (state.menu) kids.push(menuCard(p));
    else if (pending) kids.push(nudgeCard(p));
    wrap.replaceChildren(...kids);
    if (focused) {
      const next = wrap.querySelector('[data-a="' + focused + '"]') || badge;
      next.focus({ preventScroll: true });
    }
  }

  function menuCard(p) {
    const rows = quotaRows(state.agents, state.enabled);
    const list = rows.length
      ? h('div', { class: 'rows' }, rows.map((r) => h('div', { class: 'row' + (r.best ? ' best' : '') + (r.pct < 20 ? ' low' : '') }, [
        h('span', { class: 'n', text: r.name }),
        h('span', { class: 'bar' }, [h('i', { style: `width:${r.pct}%` })]),
        h('span', { class: 'v', title: r.best ? t('most') : null, text: r.pct + '%' }),
      ])))
      : h('div', { class: 'muted', text: t(quotaMenuEmpty(state.agents, state.enabled) || 'none') });
    return h('div', { class: 'card', role: 'dialog', 'aria-label': t('title'), style: cardStyle(p) }, [
      h('div', { class: 'hd' }, [h('b', {}, [shield(), t('title')]), h('button', { class: 'x', 'data-a': 'close', 'aria-label': t('close'), text: '\u00d7' })]),
      h('div', { class: 'cap' }, [h('b', { text: t('quota') }), h('span', { text: t('basis') })]),
      list,
      h('div', { class: 'actions' }, [
        h('button', { class: 'act primary', 'data-a': 'analytics' }, [
          glyph('M4 19V12 M11 19V5 M18 19V9'), h('span', { text: t('analytics') }), glyph('M6 18 18 6 M6 6h12v12'),
        ]),
        h('button', { class: 'act', 'data-a': 'quick', title: t('cc') + keyHint(), disabled: state.quick.kind === 'blank' || state.quick.kind === 'busy' }, [
          glyph('M4 8h15l-4-4 M20 16H5l4 4'), t(state.quick.label || 'check'),
        ]),
        h('button', { class: 'act', 'data-a': 'dispatch', title: t('dp') }, [
          glyph('M21 3 3 11l8 2 2 8 8-18 M11 13 21 3'), t('ask'),
        ]),
      ]),
      state.quick.why ? h('div', { class: 'why', 'data-why': state.quick.kind, text: t(state.quick.why) }) : null,
      state.panelMsg ? h('div', { class: 'msg', role: 'status', text: state.panelMsg }) : null,
      h('label', { class: 'set' }, [h('span', { text: t('chip') }), h('select', { 'data-a': 'chipstyle', 'aria-label': t('chip') },
        [0, 1, 2].map((i) => h('option', { value: i, selected: i === state.chipStyle, text: t('chip' + i) })))]),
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
      window.removeEventListener('pointercancel', up, true);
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
    window.addEventListener('pointercancel', up, true);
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
    if (a === 'quick' || a === 'entry') {
      // Say which answer, and which part of it, before the panel reads the page.
      const api = pageApi();
      const sel = a === 'entry' ? (state.entryEl && api ? api.selectionIn([state.entryEl]) : null) : state.selection;
      const el = a === 'entry' ? state.entryEl : (sel ? sel.el : null);
      if (api) api.pick(el && el.isConnected ? el : null, sel ? sel.text : '');
      state.fresh = false;
      log('float_action', { action: a === 'entry' ? 'answer_entry' : 'quick_' + state.quick.kind });
      openPanel('crosscheck');
      return;
    }
    if (a === 'dispatch' || a === 'panel') { openPanel(a === 'panel' ? null : a); return; }
    if (a === 'analytics') {
      log('float_action', { action: 'analytics' });
      chrome.runtime.sendMessage({ type: 'openAnalytics' }, (reply) => {
        const ok = !chrome.runtime.lastError && reply && reply.ok;
        state.panelMsg = ok ? '' : t('noAnalytics');
        state.menu = !ok;
        render();
      });
      return;
    }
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

  function onChange(e) {
    const el = e.target && e.target.closest ? e.target.closest('[data-a="chipstyle"]') : null;
    if (!el) return;
    state.chipStyle = Number(el.value) || 0;
    try { chrome.storage.local.set({ floatChip: state.chipStyle }); } catch (err) {}
    render();
  }

  // ---- what the page shows ---------------------------------------------------
  // Read from the page that is already here: no request leaves it and nothing
  // is asked of the worker. Looked at again after the things that change it.

  const pageApi = () => { try { return globalThis.rtPageApi || null; } catch (e) { return null; } };
  let freshTimer = null;
  let hovered = null;

  function scan() {
    if (!alive() || state.hidden || !state.built) return;
    const api = pageApi();
    let look = null, selection = null, task = null, ready = false;
    if (api) {
      try {
        task = api.task();
        look = api.look();
        // A selection counts inside any finished answer, the last one only once it is done.
        const done = look.state === 'busy' ? look.answers.slice(0, -1) : look.answers;
        selection = task ? null : api.selectionIn(done);
        ready = api.replyReady();
      } catch (e) { look = null; }
    }
    const quick = quickFor(look, selection, task, ready);
    const sig = quick.kind + '|' + (selection ? selection.text.length + ':' + selection.text.slice(0, 24) : '') + '|' + (look && look.last ? look.answers.length : 0);
    state.look = look;
    state.selection = selection;
    const changed = sig !== state.sig;
    state.sig = sig;
    if (changed) {
      state.quick = quick;
      // Something new to act on: show the shortcut for a moment.
      if (['ready', 'selection', 'done'].includes(quick.kind)) {
        state.fresh = true;
        clearTimeout(freshTimer);
        freshTimer = setTimeout(() => { state.fresh = false; if (quick.kind === 'ready') state.lowSeen = true; render(); }, 4800);
      }
      render();
    }
    placeEntry();
  }

  // The small entry under an answer. It belongs to the answer the pointer is
  // on, or to the last finished one, and starts a check of exactly that one.
  function placeEntry() {
    if (!entry) return;
    const look = state.look;
    const task = pageApi() && pageApi().task();
    let el = null;
    if (look && !task && look.answers.length && state.chipStyle !== 1) {
      const done = look.state === 'busy' ? look.answers.slice(0, -1) : look.answers;
      el = hovered && done.includes(hovered) ? hovered : (look.state === 'ready' ? look.last : null);
    }
    const rect = el && el.isConnected ? el.getBoundingClientRect() : null;
    const fits = rect && rect.width > 80 && rect.bottom > 40 && rect.bottom < window.innerHeight - 34;
    if (!fits) { entry.hidden = true; state.entryEl = null; return; }
    if (state.entryEl !== el || entry.hidden) {
      entry.replaceChildren(glyph('m4 6 3 3 5-5 M4 15l3 3 5-5 M14 8h6 M14 17h6'), document.createTextNode(el === look.last ? t('check') : t('thisOne')));
      entry.setAttribute('aria-label', t('thisOne'));
      entry.classList.toggle('dark', !(state.theme === 'light' || (state.theme !== 'dark' && light.matches)));
    }
    state.entryEl = el;
    entry.hidden = false;
    const width = entry.offsetWidth || 120;
    entry.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) + 'px';
    entry.style.top = (rect.bottom + 4) + 'px';
  }

  let scanSoon = null;
  const later = (ms) => { clearTimeout(scanSoon); scanSoon = setTimeout(scan, ms); };
  document.addEventListener('selectionchange', () => later(250));
  document.addEventListener('pointerup', () => later(120), true);
  document.addEventListener('keyup', () => later(300), true);
  window.addEventListener('scroll', () => { if (state.built && !entry.hidden) placeEntry(); }, { capture: true, passive: true });
  let moveAt = 0;
  document.addEventListener('pointermove', (e) => {
    const now = Date.now();
    if (now - moveAt < 160 || !state.look || !state.look.answers.length) return;
    moveAt = now;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.indexOf(host) >= 0) return;
    const on = state.look.answers.find((a) => a.contains(e.target)) || null;
    if (on && on !== hovered) { hovered = on; placeEntry(); }
  }, { capture: true, passive: true });
  // The worker tells the page when its task moved on; look again then.
  chrome.runtime.onMessage.addListener((message) => { if (message && (message.type === 'rtState' || message.type === 'rtForget')) later(60); });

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

  // The panel can tell a live but hidden badge from an orphaned tab
  // after an extension reload. Never reload a page without a user click.
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message && message.type === 'badgeProbe') {
      if (!state.hidden && (!host || !host.isConnected)) { state.built = false; render(); }
      reply({ alive: true });
    }
  });

  const quotaKeys = ['agents', 'analyticsCtl', 'latestAttempts'];
  const readings = {};
  const KEYS = ['uiTheme', 'floatBadge', 'floatPos', 'floatChip', ...quotaKeys, 'enabledAgents', 'uiLang', 'moveNudge', 'crosscheckShortcut'];
  chrome.storage.local.get(KEYS, (res) => {
    res = res || {};
    state.theme = res.uiTheme;
    state.hidden = res.floatBadge === false;
    state.pos = res.floatPos || null;
    state.chipStyle = [0, 1, 2].includes(res.floatChip) ? res.floatChip : 0;
    for (const k of quotaKeys) readings[k] = res[k];
    state.agents = quotaMapForView(readings);
    state.enabled = res.enabledAgents || {};
    state.lang = langOf(res.uiLang);
    state.nudge = res.moveNudge || null;
    state.shortcut = typeof res.crosscheckShortcut === 'string' ? res.crosscheckShortcut : '';
    render();
    scan();
    maybeLogNudge();
  });

  if (chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area && area !== 'local') return;
      let dirty = false;
      if (changes.uiTheme) { state.theme = changes.uiTheme.newValue; dirty = true; }
      if (changes.floatBadge) { state.hidden = changes.floatBadge.newValue === false; dirty = true; }
      if (changes.floatChip) { state.chipStyle = [0, 1, 2].includes(changes.floatChip.newValue) ? changes.floatChip.newValue : 0; dirty = true; }
      if (quotaKeys.some(k => changes[k])) {
        for (const k of quotaKeys) if (changes[k]) readings[k] = changes[k].newValue;
        state.agents = quotaMapForView(readings);
        dirty = true;
      }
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
    if (moved || lost || (ticks % 20 === 0 && !drag)) render();
  }, 3000);
  // The page's own state (a new answer, one that finished) has no event to
  // listen for; a light look while the tab is visible is enough.
  setInterval(() => { if (alive() && document.visibilityState === 'visible' && !drag) scan(); }, 1500);
})();
