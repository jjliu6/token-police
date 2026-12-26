// Chief Token Officer Floating Badge (Recovery R1 Rebuild)
// Runs in closed Shadow DOM on supported AI hosts (all_frames: false).
// Uses the exact same quota-core.js & router-core.js contracts as the side panel.

const FLOAT_HOST_ID = 'token-police-float';
const FLOAT_DEFAULT_POS = { right: 20, bottom: 88 };

// Map current page URL -> which quota card (if any) belongs to THIS page.
// Q08: ChatGPT chat MUST NOT borrow Codex quota (returns null -> shows "—").
function floatHostAgent(loc) {
  const h = String((loc && loc.hostname) || '').toLowerCase();
  const p = String((loc && loc.pathname) || '');
  if (h.includes('claude.ai')) return 'claude-code';
  if (h.includes('chatgpt.com')) return /^\/codex(\/|$)/.test(p) ? 'codex' : null;
  if (h.includes('grok.com')) return 'grok-build';
  if (h.includes('cursor.com')) return 'cursor';
  if (h.includes('gemini.google.com')) return 'gemini';
  return null;
}

function floatHostEndpoint(loc) {
  const h = String((loc && loc.hostname) || '').toLowerCase();
  const p = String((loc && loc.pathname) || '');
  if (h.includes('claude.ai')) return /^\/code(\/|$)/.test(p) ? 'claude-code' : 'claude-chat';
  if (h.includes('chatgpt.com')) return /^\/codex(\/|$)/.test(p) ? 'codex' : 'chatgpt';
  if (h.includes('grok.com')) return 'grok-build';
  if (h.includes('cursor.com')) return 'cursor';
  if (h.includes('gemini.google.com')) return 'gemini';
  return null;
}

function ringColor(pct, state) {
  if (typeof quotaToneColor === 'function') return quotaToneColor(pct, state);
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '#8e98a8';
  if (state && state !== 'live' && state !== 'partial') return '#8e98a8';
  if (pct < 15) return '#f07a7a';
  if (pct < 40) return '#e7b85a';
  return '#6ee0b8';
}

function ringLabel(pct) {
  if (typeof formatQuotaPct === 'function') return formatQuotaPct(pct);
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '—';
  return `${pct}%`;
}

// Compute the 6 compact quota rows for the expanded badge menu using the unified contract.
// Q05/Q06/Q07: failed/cached/partial rows still show honestly, but ONLY live eligible rows compete for `best`.
function quotaRows(agentsMap, latestAttempts, analyticsCtl, now) {
  const res = {
    agents: agentsMap || {},
    latestAttempts: latestAttempts || {},
    analyticsCtl: analyticsCtl || null,
  };
  const cards = typeof evaluateAllQuotas === 'function' ? evaluateAllQuotas(res, now) : [];
  return cards.map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    pct: c.rawPct,
    displayPct: c.displayPct,
    state: c.state,
    live: c.live,
    cached: c.lastKnown,
    failed: c.failed,
    partial: c.partial,
    incomplete: c.incomplete,
    stale: c.stale,
    eligibleForAuto: c.eligibleForAuto,
    best: c.best,
    toneColor: c.toneColor,
  }));
}

function clampPos(pos, vw, vh) {
  const w = Math.max(240, Number(vw) || 1024);
  const h = Math.max(240, Number(vh) || 768);
  const right = Math.max(8, Math.min(w - 64, Number(pos && pos.right != null ? pos.right : FLOAT_DEFAULT_POS.right)));
  const bottom = Math.max(8, Math.min(h - 64, Number(pos && pos.bottom != null ? pos.bottom : FLOAT_DEFAULT_POS.bottom)));
  return { right: Math.round(right), bottom: Math.round(bottom) };
}

const FLOAT_STRINGS = {
  en: {
    quotas: 'Remaining quotas',
    suggested: 'Suggested right now',
    pinned: 'Pinned',
    playbooks: 'Playbooks',
    insights: 'Insights',
    analytics: 'Analytics',
    panel: 'Full panel',
    hide: 'Hide',
    close: 'Close',
    cached: 'cached',
    partial: 'partial',
    most: 'most',
    lowTitle: '{name} is low ({pct})',
    lowBody: 'Continue this work in another AI without calling the current one.',
    continueBtn: 'Continue elsewhere',
    notNow: 'Not now',
    askTarget: 'Target AI',
    preview: 'Preview prompt',
    openTarget: 'Open {name} →',
    editPanel: 'Edit in side panel',
    prefillNote: 'Prefill only — you press Send. Target site can read the draft once filled.',
    reloadHint: 'Extension updated. Save your draft and reload this tab.',
    reloadBtn: 'Reload tab',
    moveDone: 'Done',
    moveLater: 'In 15 min',
    badgeLabel: 'Chief Token Officer floating badge',
  },
  zh: {
    quotas: '剩余额度',
    suggested: '此刻建议',
    pinned: '已固定',
    playbooks: 'Playbooks',
    insights: 'Insights',
    analytics: '用量分析',
    panel: '完整面板',
    hide: '隐藏',
    close: '关闭',
    cached: '旧读',
    partial: '部分',
    most: '较多',
    lowTitle: '{name} 额度紧张（{pct}）',
    lowBody: '可直接带着当前完整对话换个 AI 续做，不调用原 AI。',
    continueBtn: '换个 AI 续做',
    notNow: '暂不需要',
    askTarget: '目标 AI',
    preview: '预览将填入的内容',
    openTarget: '打开 {name} →',
    editPanel: '在侧栏完整编辑',
    prefillNote: '仅预填，不自动发送。目标站点在填入后可能读取草稿。',
    reloadHint: '扩展已更新。请先保存草稿，再刷新此标签页。',
    reloadBtn: '刷新标签页',
    moveDone: '已完成',
    moveLater: '15 分钟后',
    badgeLabel: 'Chief Token Officer 悬浮徽标',
  },
  fr: {
    quotas: 'Quotas restants',
    suggested: 'Suggéré maintenant',
    pinned: 'Épinglés',
    playbooks: 'Playbooks',
    insights: 'Insights',
    analytics: 'Analytique',
    panel: 'Panneau complet',
    hide: 'Masquer',
    close: 'Fermer',
    cached: 'cache',
    partial: 'partiel',
    most: 'max',
    lowTitle: '{name} presque épuisé ({pct})',
    lowBody: 'Poursuivez ce travail dans une autre IA sans solliciter celle-ci.',
    continueBtn: 'Continuer ailleurs',
    notNow: 'Pas maintenant',
    askTarget: 'IA cible',
    preview: 'Aperçu du message',
    openTarget: 'Ouvrir {name} →',
    editPanel: 'Modifier dans le panneau',
    prefillNote: 'Pré-remplissage seul — vous cliquez Envoyer. Le site cible peut lire le brouillon.',
    reloadHint: 'Extension mise à jour. Enregistrez votre brouillon puis rechargez cet onglet.',
    reloadBtn: 'Recharger',
    moveDone: 'Fait',
    moveLater: 'Dans 15 min',
    badgeLabel: 'Badge flottant Chief Token Officer',
  },
};

function ft(lang, key, vars) {
  const pack = FLOAT_STRINGS[lang] || FLOAT_STRINGS.en;
  let s = pack[key] || FLOAT_STRINGS.en[key] || key;
  if (vars) Object.keys(vars).forEach((k) => { s = s.replace(`{${k}}`, String(vars[k])); });
  return s;
}

(function mountFloatBadge() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window !== window.top) return;
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;

  let host = null;
  let shadow = null;
  let menuOpen = false;
  let quickTask = null; // { taskId, targetId, mode, snapshot, payload, candidates }
  let lowNudgeDismissed = false;
  let state = {
    enabled: true,
    lang: 'en',
    theme: 'dark',
    pos: Object.assign({}, FLOAT_DEFAULT_POS),
    agents: {},
    latestAttempts: {},
    analyticsCtl: null,
    playbooks: { pins: [], customs: [] },
    moveNudge: null,
    moveSnoozeUntil: 0,
  };

  function contextDead() {
    try { return !chrome.runtime || !chrome.runtime.id; } catch (e) { return true; }
  }

  function effectiveDark() {
    if (state.theme === 'dark') return true;
    if (state.theme === 'light') return false;
    if (state.theme === 'system') return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    return true;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function readLocalPageSignals() {
    const endpoint = floatHostEndpoint(location);
    const msgs = typeof extractMessagesFor === 'function' && endpoint
      ? (extractMessagesFor({ sourceAgent: endpoint }, document) || [])
      : [];
    let selectedText = '';
    try { selectedText = String((window.getSelection && window.getSelection().toString()) || '').trim(); } catch (e) {}
    const lastRole = msgs.length ? msgs[msgs.length - 1].role : null;
    const isCodeSurface = endpoint === 'claude-code' || endpoint === 'codex' || endpoint === 'cursor';
    return { endpoint, messages: msgs, messageCount: msgs.length, lastRole, selectedText, isCodeSurface };
  }

  function ensureHost() {
    if (!state.enabled) {
      if (host) { host.remove(); host = null; shadow = null; }
      return false;
    }
    if (!host) {
      host = document.createElement('div');
      host.id = FLOAT_HOST_ID;
      host.setAttribute('data-tp-ui', '1');
      shadow = host.attachShadow({ mode: 'closed' });
      (document.body || document.documentElement).appendChild(host);
    }
    return true;
  }

  function openPanel(intent, extra) {
    if (contextDead()) { render(); return; }
    chrome.runtime.sendMessage({ type: 'floatOpenPanel', intent, extra }, () => void chrome.runtime.lastError);
    menuOpen = false;
    quickTask = null;
    render();
  }

  function openAnalyticsTab() {
    if (contextDead()) { render(); return; }
    chrome.runtime.sendMessage({ type: 'tpOpenAnalytics' }, () => void chrome.runtime.lastError);
    menuOpen = false;
    quickTask = null;
    render();
  }

  function startQuickOrPanel(taskId, modeOverride) {
    if (taskId === 'audit') return openPanel('audit');
    if (taskId === 'mine' || taskId === 'where') {
      const pack = typeof tpLangPack === 'function' ? tpLangPack(state.lang) : null;
      const text = pack && pack[taskId] && pack[taskId].prompt;
      if (text && typeof handleInPlaceFill === 'function') {
        handleInPlaceFill(text).then((res) => {
          if (!res || !res.ok) openPanel('ask', { taskId });
        });
        menuOpen = false;
        quickTask = null;
        render();
        return;
      }
      return openPanel('ask', { taskId });
    }

    const lightIds = ['facts', 'challenge', 'logic', 'conclusion', 'bug', 'code'];
    const signals = readLocalPageSignals();
    if (!lightIds.includes(taskId) || !signals.messages.length) {
      return openPanel('ask', { taskId, mode: modeOverride || null });
    }

    const cards = typeof evaluateAllQuotas === 'function'
      ? evaluateAllQuotas({ agents: state.agents, latestAttempts: state.latestAttempts, analyticsCtl: state.analyticsCtl })
      : [];
    const rec = typeof recommendTargets === 'function'
      ? recommendTargets({ sourceId: signals.endpoint, taskId, quotaCards: cards, customs: state.playbooks.customs })
      : { candidates: [], sameKind: [], pick: '' };
    const mode = modeOverride || (signals.selectedText ? 'selection' : (taskId === 'code' ? 'code' : 'pair'));
    const taskState = {
      taskId,
      sourceSite: signals.endpoint,
      messages: signals.messages.map((m, i) => ({ id: `m${i + 1}`, role: m.role, text: m.text || '', files: m.attachments || [], links: m.links || [] })),
      anchor: signals.messages.length,
      mode,
      selection: signals.selectedText,
      edits: {},
    };
    const built = typeof buildTaskPayload === 'function' ? buildTaskPayload(taskState, state.lang, state.playbooks.customs) : { ok: false, text: '' };
    quickTask = {
      taskId,
      mode,
      targetId: rec.pick || (rec.sameKind[0] && rec.sameKind[0].id) || '',
      recommend: rec.pick,
      candidates: rec.sameKind.length ? rec.sameKind : rec.candidates,
      taskState,
      payload: built,
    };
    menuOpen = true;
    render();
  }

  function executeQuickTask() {
    if (!quickTask || !quickTask.targetId || !quickTask.payload || !quickTask.payload.ok) return;
    if (contextDead()) { render(); return; }
    chrome.runtime.sendMessage({
      type: 'tpPageStartTask',
      spec: {
        taskId: quickTask.taskId,
        targets: [quickTask.targetId],
        payload: quickTask.payload.text,
        sourceSite: quickTask.taskState.sourceSite,
        anchorIndex: quickTask.taskState.anchor,
        contentHash: quickTask.payload.hash,
        prefillOnly: true,
        autoSend: false,
      },
    }, () => void chrome.runtime.lastError);
    menuOpen = false;
    quickTask = null;
    render();
  }

  function render() {
    if (!ensureHost()) return;
    const dark = effectiveDark();
    const pos = clampPos(state.pos, window.innerWidth, window.innerHeight);
    const dead = contextDead();
    const lang = state.lang || 'en';
    const rows = quotaRows(state.agents, state.latestAttempts, state.analyticsCtl);
    const hostAgentId = floatHostAgent(location);
    const myRow = hostAgentId ? rows.find((r) => r.id === hostAgentId) : null;
    const myPct = myRow ? myRow.pct : null;
    const myState = myRow ? myRow.state : 'unknown';
    const myColor = ringColor(myPct, myState);
    const myLabel = myRow ? myRow.displayPct : '—';
    const ringFill = myPct != null && (myState === 'live' || myState === 'partial') ? myPct : 0;

    const signals = readLocalPageSignals();
    const lowQuota = !!(myRow && (myRow.state === 'live' || myRow.state === 'partial') && myRow.pct != null && myRow.pct < 15);
    const showLowNudge = lowQuota && signals.messageCount > 0 && !menuOpen && !lowNudgeDismissed && !dead;
    const showMoveNudge = !!(state.moveNudge && !menuOpen && Date.now() > state.moveSnoozeUntil && !showLowNudge && !dead);

    const suggestions = typeof getContextualSuggestions === 'function'
      ? getContextualSuggestions({
        hasMatchingReply: false,
        selectedText: signals.selectedText,
        lowQuota,
        isCodeSurface: signals.isCodeSurface,
        messageCount: signals.messageCount,
        lastRole: signals.lastRole,
      })
      : [];

    const pins = Array.isArray(state.playbooks && state.playbooks.pins) ? state.playbooks.pins.slice(0, 3) : [];
    const customs = Array.isArray(state.playbooks && state.playbooks.customs) ? state.playbooks.customs : [];

    let menuHtml = '';
    if (menuOpen) {
      if (dead) {
        menuHtml = `<div class="menu" role="dialog" aria-label="${escapeHtml(ft(lang, 'badgeLabel'))}">
          <p class="note">${escapeHtml(ft(lang, 'reloadHint'))}</p>
          <button type="button" class="primary" data-act="reload">${escapeHtml(ft(lang, 'reloadBtn'))}</button>
        </div>`;
      } else if (quickTask) {
        const pb = typeof tpPlaybookById === 'function' ? tpPlaybookById(quickTask.taskId, customs) : null;
        const lbl = typeof tpPlaybookLabel === 'function' ? tpPlaybookLabel(pb, lang) : { name: quickTask.taskId };
        const chosenMeta = typeof dispatchById === 'function' ? dispatchById(quickTask.targetId) : null;
        const chipsHtml = quickTask.candidates.map((c) => {
          const active = c.id === quickTask.targetId;
          const flag = c.failed ? ` · ${ft(lang, 'cached')}` : c.partial ? ` · ${ft(lang, 'partial')}` : '';
          return `<button type="button" class="chip ${active ? 'on' : ''}" data-act="pickTarget" data-id="${escapeHtml(c.id)}" ${c.blockedZero ? 'disabled' : ''}>
            <span>${escapeHtml(c.name)}</span>
            <small>${escapeHtml(c.displayPct + flag)}</small>
          </button>`;
        }).join('');
        menuHtml = `<div class="menu" role="dialog" aria-label="${escapeHtml(lbl.name)}">
          <div class="mhead"><strong>${escapeHtml(lbl.name)}</strong><button type="button" class="iconbtn" data-act="close" aria-label="${escapeHtml(ft(lang, 'close'))}">×</button></div>
          <div class="sec">${escapeHtml(ft(lang, 'askTarget'))}</div>
          <div class="chips">${chipsHtml}</div>
          <details class="prev">
            <summary>${escapeHtml(ft(lang, 'preview'))} (${quickTask.payload.chars || 0})</summary>
            <pre>${escapeHtml(quickTask.payload.text || '')}</pre>
          </details>
          <button type="button" class="primary full" data-act="runQuick" ${quickTask.targetId && quickTask.payload.ok ? '' : 'disabled'}>${escapeHtml(ft(lang, 'openTarget', { name: (chosenMeta && chosenMeta.name) || quickTask.targetId }))}</button>
          <div class="row between">
            <button type="button" class="quiet" data-act="editPanel">${escapeHtml(ft(lang, 'editPanel'))}</button>
            <button type="button" class="quiet" data-act="backMenu">←</button>
          </div>
          <small class="muted">${escapeHtml(ft(lang, 'prefillNote'))}</small>
        </div>`;
      } else {
        const miniHtml = rows.map((r) => {
          const tag = r.best ? ` ★` : r.failed ? ` ${ft(lang, 'cached')}` : r.partial ? ` ?` : '';
          return `<div class="mini"><span class="mname"><i class="mdot" style="background:${escapeHtml(r.color || '#6fe0bc')}"></i>${escapeHtml(r.name)}</span><b style="color:${r.toneColor}">${escapeHtml(r.displayPct)}${escapeHtml(tag)}</b></div>`;
        }).join('');
        const sugHtml = suggestions.slice(0, 3).map((s) => {
          const pb = typeof tpPlaybookById === 'function' ? tpPlaybookById(s.id, customs) : null;
          const lbl = typeof tpPlaybookLabel === 'function' ? tpPlaybookLabel(pb, lang) : { name: s.id, desc: '' };
          return `<button type="button" class="act" data-act="task" data-id="${escapeHtml(s.id)}" data-mode="${escapeHtml(s.mode || '')}">
            <div><strong>${escapeHtml(lbl.name)}</strong><small>${escapeHtml(lbl.desc)}</small></div><span>›</span>
          </button>`;
        }).join('');
        const pinsHtml = pins.length
          ? `<div class="sec">${escapeHtml(ft(lang, 'pinned'))}</div><div class="chips">${pins.map((pid) => {
            const pb = typeof tpPlaybookById === 'function' ? tpPlaybookById(pid, customs) : null;
            const lbl = typeof tpPlaybookLabel === 'function' ? tpPlaybookLabel(pb, lang) : { name: pid };
            return `<button type="button" class="chip" data-act="task" data-id="${escapeHtml(pid)}">${escapeHtml(lbl.name)}</button>`;
          }).join('')}</div>`
          : '';
        menuHtml = `<div class="menu" role="dialog" aria-label="${escapeHtml(ft(lang, 'badgeLabel'))}">
          <div class="mhead"><strong><span style="color:${dark ? '#6fe0bc' : '#10725c'}">✦</span> ${escapeHtml(ft(lang, 'quotas'))}</strong><button type="button" class="iconbtn" data-act="close" aria-label="${escapeHtml(ft(lang, 'close'))}">×</button></div>
          <div class="mgrid">${miniHtml}</div>
          <div class="sec">${escapeHtml(ft(lang, 'suggested'))}</div>
          <div class="alist">${sugHtml}</div>
          ${pinsHtml}
          <div class="foot">
            <button type="button" class="sbtn" data-act="analytics">${escapeHtml(ft(lang, 'analytics'))}</button>
            <button type="button" class="sbtn" data-act="books">${escapeHtml(ft(lang, 'playbooks'))}</button>
            <button type="button" class="sbtn" data-act="insights">${escapeHtml(ft(lang, 'insights'))}</button>
            <button type="button" class="sbtn" data-act="panel">${escapeHtml(ft(lang, 'panel'))}</button>
            <button type="button" class="quiet" data-act="hide">${escapeHtml(ft(lang, 'hide'))}</button>
          </div>
        </div>`;
      }
    }

    const lowHtml = showLowNudge
      ? `<div class="nudge"><strong>${escapeHtml(ft(lang, 'lowTitle', { name: myRow.name, pct: myRow.displayPct }))}</strong><p>${escapeHtml(ft(lang, 'lowBody'))}</p><div class="row"><button type="button" class="primary" data-act="task" data-id="continue">${escapeHtml(ft(lang, 'continueBtn'))}</button><button type="button" class="sbtn" data-act="dismissLow">${escapeHtml(ft(lang, 'notNow'))}</button></div></div>`
      : '';

    const moveActText = state.moveNudge && state.moveNudge.act ? (state.moveNudge.act[lang] || state.moveNudge.act.en || '') : '';
    const moveHtml = showMoveNudge
      ? `<div class="nudge move"><strong>${escapeHtml(state.moveNudge.name || 'Break')} · -${escapeHtml(String(state.moveNudge.burn || 10))}%</strong><p>${escapeHtml(moveActText)}</p><div class="row"><button type="button" class="primary" data-act="moveDone">${escapeHtml(ft(lang, 'moveDone'))}</button><button type="button" class="sbtn" data-act="moveLater">${escapeHtml(ft(lang, 'moveLater'))}</button></div></div>`
      : '';

    shadow.innerHTML = `
      <style>
        :host{all:initial;position:fixed;right:${pos.right}px;bottom:${pos.bottom}px;z-index:2147483645;font:12.5px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang SC",sans-serif;pointer-events:none}
        *{box-sizing:border-box}
        .dock{display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-width:calc(100vw - 24px)}
        .dock>*{pointer-events:auto}
        .fab{width:54px;height:54px;border-radius:16px;border:2px solid ${myColor};background:${dark ? '#171e28' : '#ffffff'};box-shadow:0 10px 28px rgba(0,0,0,${dark ? '.48' : '.16'});display:grid;place-items:center;cursor:pointer;padding:0;touch-action:none}
        .fab:focus-visible,button:focus-visible{outline:2px solid ${dark ? '#6fe0bc' : '#10725c'};outline-offset:2px}
        .ring{width:40px;height:40px;border-radius:50%;background:conic-gradient(${myColor} ${ringFill}%, ${dark ? '#2a3342' : '#e6ebf0'} 0);display:grid;place-items:center;position:relative}
        .ring:before{content:"";position:absolute;inset:4px;border-radius:50%;background:${dark ? '#171e28' : '#ffffff'}}
        .ring b{position:relative;font-size:9.5px;color:${myColor};letter-spacing:-.4px;white-space:nowrap;font-variant-numeric:tabular-nums}
        .menu{width:316px;max-width:calc(100vw - 24px);max-height:min(520px,74vh);overflow:auto;background:${dark ? '#141a22' : '#ffffff'};color:${dark ? '#f6f8fb' : '#17202b'};border:1px solid ${dark ? '#2c3646' : '#dee4eb'};border-radius:18px;padding:12px;box-shadow:0 18px 42px rgba(0,0,0,${dark ? '.55' : '.18'});display:grid;gap:9px}
        .mhead{display:flex;justify-content:space-between;align-items:center;font-size:13px}
        .mgrid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
        .mini{border:1px solid ${dark ? '#2c3646' : '#dee4eb'};border-radius:10px;padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:4px;font-size:11px;background:${dark ? '#171e28' : '#f7f9fb'}}
        .mname{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .mdot{width:7px;height:7px;border-radius:50%;flex:none}
        .sec{font-size:10.5px;font-weight:700;color:${dark ? '#8e98a8' : '#5c6979'};letter-spacing:.05em;text-transform:uppercase;margin-top:2px}
        .alist{display:grid;gap:6px}
        .act{display:flex;justify-content:space-between;align-items:center;gap:6px;text-align:left;padding:8px 10px;border-radius:12px;border:1px solid ${dark ? '#2c3646' : '#dee4eb'};background:${dark ? '#171e28' : '#ffffff'};color:inherit;cursor:pointer;font:inherit}
        .act:hover{border-color:${dark ? 'rgba(111,224,188,.48)' : '#60b49c'};background:${dark ? '#1c2632' : '#f4fbf8'}}
        .act strong{display:block;font-size:12px}
        .act small{display:block;font-size:11px;color:${dark ? '#b0b8c6' : '#5c6979'}}
        .chips{display:flex;flex-wrap:wrap;gap:5px}
        .chip{border:1px solid ${dark ? '#2c3646' : '#dee4eb'};background:${dark ? '#171e28' : '#fff'};color:inherit;border-radius:10px;padding:6px 9px;cursor:pointer;font:inherit;text-align:left}
        .chip.on{border-color:${dark ? 'rgba(111,224,188,.48)' : '#60b49c'};background:${dark ? 'rgba(69,214,164,.16)' : '#e0f5ed'};color:${dark ? '#6fe0bc' : '#10725c'};font-weight:650}
        .chip small{display:block;font-size:10px;opacity:.85}
        .chip:disabled{opacity:.42;cursor:not-allowed}
        .foot{display:flex;flex-wrap:wrap;gap:5px;align-items:center;border-top:1px solid ${dark ? '#2c3646' : '#dee4eb'};padding-top:8px}
        .sbtn{border:1px solid ${dark ? '#2c3646' : '#dee4eb'};background:${dark ? '#222a36' : '#f7f9fb'};color:inherit;border-radius:8px;padding:4px 8px;cursor:pointer;font-size:11px}
        .primary{background:${dark ? '#245544' : '#12745d'};color:${dark ? '#e8fff5' : '#ffffff'};border:1px solid transparent;border-radius:10px;padding:7px 11px;font-weight:650;cursor:pointer;font:inherit}
        .primary:disabled{opacity:.45;cursor:not-allowed}
        .full{width:100%}
        .quiet{border:0;background:none;color:${dark ? '#6fe0bc' : '#10725c'};cursor:pointer;font-size:11px;padding:4px}
        .iconbtn{border:0;background:none;color:inherit;font-size:16px;cursor:pointer;padding:2px 6px}
        .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
        .between{justify-content:space-between}
        .muted{color:${dark ? '#8e98a8' : '#5c6979'};font-size:11px}
        .prev summary{cursor:pointer;color:${dark ? '#6fe0bc' : '#10725c'};font-size:11.5px}
        .prev pre{margin:6px 0 0;max-height:110px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:${dark ? '#0c1016' : '#eef3f7'};padding:8px;border-radius:9px;font:11px/1.4 ui-monospace,monospace}
        .nudge{width:284px;padding:11px;border-radius:14px;background:${dark ? '#272219' : '#fff6e1'};color:${dark ? '#e7b85a' : '#8f5a0c'};border:1px solid ${dark ? 'rgba(231,184,90,.42)' : '#efd79b'};box-shadow:0 12px 28px rgba(0,0,0,${dark ? '.42' : '.16'});display:grid;gap:7px}
        .nudge p{margin:0;font-size:11.5px;color:${dark ? '#d5dce8' : '#5c4416'}}
      </style>
      <div class="dock">
        ${lowHtml}${moveHtml}${menuHtml}
        <button type="button" class="fab" id="fab" aria-label="${escapeHtml(ft(lang, 'badgeLabel'))}" aria-expanded="${menuOpen ? 'true' : 'false'}">
          <span class="ring"><b>${escapeHtml(myLabel)}</b></span>
        </button>
      </div>`;

    wireEvents();
  }

  function wireEvents() {
    if (!shadow) return;
    const fab = shadow.getElementById('fab');
    if (fab) {
      let start = null;
      let moved = false;
      fab.addEventListener('mousedown', (e) => {
        // Prevent stealing focus from the AI site's text composer
        e.preventDefault();
      });
      fab.addEventListener('pointerdown', (e) => {
        start = { x: e.clientX, y: e.clientY, orig: Object.assign({}, state.pos) };
        moved = false;
        try { fab.setPointerCapture(e.pointerId); } catch (_) {}
      });
      fab.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (Math.abs(dx) + Math.abs(dy) > 5) moved = true;
        if (moved && host) {
          const next = clampPos({ right: start.orig.right - dx, bottom: start.orig.bottom - dy }, window.innerWidth, window.innerHeight);
          state.pos = next;
          host.style.right = `${next.right}px`;
          host.style.bottom = `${next.bottom}px`;
        }
      });
      fab.addEventListener('pointerup', (e) => {
        if (!start) return;
        const wasMoved = moved;
        start = null;
        moved = false;
        try { fab.releasePointerCapture(e.pointerId); } catch (_) {}
        if (wasMoved) {
          if (!contextDead()) chrome.storage.local.set({ floatPos: state.pos });
        } else {
          menuOpen = !menuOpen;
          if (!menuOpen) quickTask = null;
          render();
        }
      });
      fab.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          menuOpen = !menuOpen;
          if (!menuOpen) quickTask = null;
          render();
        }
      });
    }

    shadow.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = btn.getAttribute('data-act');
        const id = btn.getAttribute('data-id');
        if (act === 'close') { menuOpen = false; quickTask = null; render(); }
        else if (act === 'backMenu') { quickTask = null; render(); }
        else if (act === 'reload') { location.reload(); }
        else if (act === 'analytics') { openAnalyticsTab(); }
        else if (act === 'books') { openPanel('books'); }
        else if (act === 'insights') { openPanel('insights'); }
        else if (act === 'panel') { openPanel('quota'); }
        else if (act === 'hide') {
          state.enabled = false;
          menuOpen = false;
          if (!contextDead()) chrome.storage.local.set({ floatBadge: false });
          render();
        } else if (act === 'dismissLow') {
          lowNudgeDismissed = true;
          render();
        } else if (act === 'moveDone') {
          state.moveNudge = null;
          if (!contextDead()) chrome.storage.local.remove('moveNudge');
          render();
        } else if (act === 'moveLater') {
          state.moveSnoozeUntil = Date.now() + 15 * 60000;
          render();
        } else if (act === 'task') {
          startQuickOrPanel(id, btn.getAttribute('data-mode') || null);
        } else if (act === 'pickTarget' && quickTask) {
          quickTask.targetId = id;
          render();
        } else if (act === 'runQuick') {
          executeQuickTask();
        } else if (act === 'editPanel' && quickTask) {
          openPanel('ask', { taskId: quickTask.taskId, targetId: quickTask.targetId, mode: quickTask.mode });
        }
      });
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menuOpen) {
      menuOpen = false;
      quickTask = null;
      render();
    }
  });

  window.addEventListener('resize', () => {
    if (!host) return;
    const clamped = clampPos(state.pos, window.innerWidth, window.innerHeight);
    state.pos = clamped;
    host.style.right = `${clamped.right}px`;
    host.style.bottom = `${clamped.bottom}px`;
  });

  function loadStorage() {
    if (contextDead()) return;
    chrome.storage.local.get([
      'floatBadge', 'floatPos', 'uiLang', 'uiTheme', 'agents',
      'latestAttempts', 'analyticsCtl', 'tpPlaybooks', 'moveNudge',
    ], (res) => {
      if (chrome.runtime.lastError || !res) return;
      state.enabled = res.floatBadge !== false;
      if (res.floatPos) state.pos = res.floatPos;
      if (res.uiLang) state.lang = res.uiLang;
      if (res.uiTheme) state.theme = res.uiTheme;
      state.agents = res.agents || {};
      state.latestAttempts = res.latestAttempts || {};
      state.analyticsCtl = res.analyticsCtl || null;
      state.playbooks = res.tpPlaybooks || { pins: [], customs: [] };
      state.moveNudge = res.moveNudge || null;
      render();
    });
  }

  if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch) return;
      if (ch.floatBadge) state.enabled = ch.floatBadge.newValue !== false;
      if (ch.floatPos && ch.floatPos.newValue) state.pos = ch.floatPos.newValue;
      if (ch.uiLang) state.lang = ch.uiLang.newValue || 'en';
      if (ch.uiTheme) state.theme = ch.uiTheme.newValue || 'system';
      if (ch.agents) state.agents = ch.agents.newValue || {};
      if (ch.latestAttempts) state.latestAttempts = ch.latestAttempts.newValue || {};
      if (ch.analyticsCtl) state.analyticsCtl = ch.analyticsCtl.newValue || null;
      if (ch.tpPlaybooks) state.playbooks = ch.tpPlaybooks.newValue || { pins: [], customs: [] };
      if (ch.moveNudge) state.moveNudge = ch.moveNudge.newValue || null;
      render();
    });
  }

  loadStorage();
})();
