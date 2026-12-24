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
      partial: 'incomplete', cached: 'last reading',
      codexOnly: 'ChatGPT chat has no separate quota. The OpenAI row is Codex.',
      cc: 'Cross-check this conversation', ccSub: 'Pick a reviewer in the side panel{key}',
      dp: 'Ask several AIs the same thing', dpSub: 'Dispatch',
      panel: 'Open full panel', hide: 'Hide badge', hideTip: 'Turn it back on in the panel’s settings',
      noPanel: 'Chrome didn’t open the side panel. Click the Token Police icon in the toolbar.',
      moveHead: 'Time to move', moveBody: '{name} used {n}% of its quota in 2 hours.',
      done: 'Done', later: 'In 15 min', left: '{n}% left',
      checkSel: 'Check selection', progress: 'See progress', view: 'See the reply', low: 'Quota is low', thisOne: 'Cross-check this answer',
      whyBlank: 'Waiting for the first answer', whyBusy: 'Waiting for the answer to finish', whyUnclear: 'The last answer can’t be read here. Pick or paste it in the side panel.',
      chip: 'Shortcut', chip0: 'Smart', chip1: 'Shield only', chip2: 'Always shown', unknown: 'unknown',
      entry: 'Ask another AI', forChat: 'For this chat', forAnswer: 'For this answer', forNew: 'New chat', forSel: 'For the selection', pinned: 'Pinned', playbooks: 'Playbooks', insights: 'Insights', back: 'Back',
      p_ask: 'Ask multiple AIs', p_research: 'Research', p_brainstorm: 'Brainstorm', p_fact: 'Check facts', p_logic: 'Check the conclusion', p_bug: 'Bug check', p_vs: 'Challenge', p_second: 'Second opinion', p_cont: 'Continue elsewhere', p_code: 'Code review', p_mine: 'My contribution', p_audit: 'Usage audit',
      w_panel: 'Opens in the side panel', w_pair: 'The question and this answer → {name}', w_sel: 'The selected passage → {name}', w_all: 'Entire conversation → {name}', w_low: 'This AI is at {n}% · carry on in {name}', w_none: 'No other AI available',
      openIn: 'Open in', pick: 'Tap another AI to change it. Nothing opens until you press the button.', sugg: 'suggested', open: 'Open {name}', more: 'More options in the side panel',
      sendPair: 'Sends the question and this answer.', sendSel: 'Sends the passage you selected.', sendAll: 'Sends the entire conversation: messages 1 to {n}, the AI’s answers included.', sendThis: 'Sends the conversation from message 1 through this answer. Later messages stay here.',
      partial: 'Earlier messages may not be loaded on this page. Only what is loaded is sent.', openPartial: 'Send what is loaded · open {name}',
      prefill: 'Prefill only. {name} may read the draft once it is filled in. You press send.', working: 'Opening…',
      toPanel: 'This one needs a choice the badge has no room for. Tap “More options in the side panel”.', failed: 'Could not do that from here. Open the side panel to see why.',
      bring: 'Bring back to {name}', bringing: 'Bringing back…', brought: 'Filled into {name} as a draft. You send it.', copyReply: 'Copy the reply',  copied: 'Copied.',
      b_composer_not_empty: 'The original chat has an unsent draft. It was left as it is.', b_composer_has_attachment: 'The original chat has a file waiting in its box. It was left as it is.', b_source: 'The original chat was closed, moved on or changed, so nothing was written.', b_streaming: 'Still answering. Try again when it has finished.', b_other: 'Not brought back automatically. The side panel says why.',
    },
    fr: {
      analytics: 'Analyses', quota: 'Quota disponible', basis: 'Limite la plus basse', check: 'Contre-expertise', ask: 'Dispatch', noAnalytics: 'Ouvrez les analyses depuis le panneau.', drag: 'Glisser pour déplacer',
      title: 'Token Police', close: 'Fermer', open: 'Ouvrir Token Police',
      most: 'max', none: 'Pas encore de quota. Ouvre le panneau complet une fois pour actualiser.',
      stale: 'Quota trop ancien. Ouvre le panneau complet pour actualiser.',
      partial: 'incomplet', cached: 'dernière mesure',
      codexOnly: 'Le chat ChatGPT n’a pas de quota séparé. La ligne OpenAI est Codex.',
      cc: 'Contre-expertiser cette conversation', ccSub: 'Choisis un relecteur dans le panneau{key}',
      dp: 'Poser la même question à plusieurs IA', dpSub: 'Dispatch',
      panel: 'Ouvrir le panneau', hide: 'Masquer le badge', hideTip: 'Réactive-le dans les réglages du panneau',
      noPanel: 'Chrome n’a pas ouvert le panneau. Clique sur l’icône Token Police de la barre d’outils.',
      moveHead: 'Bouge un peu', moveBody: '{name} a utilisé {n} % de son quota en 2 heures.',
      done: 'Fait', later: 'Dans 15 min', left: '{n} % restant',
      checkSel: 'Vérifier la sélection', progress: 'Voir l’avancement', view: 'Voir la réponse', low: 'Quota faible', thisOne: 'Contre-expertiser cette réponse',
      whyBlank: 'En attente de la première réponse', whyBusy: 'En attente de la fin de la réponse', whyUnclear: 'La dernière réponse est illisible ici. Choisis-la ou colle-la dans le panneau.',
      chip: 'Raccourci', chip0: 'Intelligent', chip1: 'Bouclier seul', chip2: 'Toujours affiché', unknown: 'inconnu',
      entry: 'Demander à une autre IA', forChat: 'Pour cette discussion', forAnswer: 'Pour cette réponse', forNew: 'Nouvelle discussion', forSel: 'Pour la sélection', pinned: 'Épinglés', playbooks: 'Playbooks', insights: 'Insights', back: 'Retour',
      p_ask: 'Demander à plusieurs IA', p_research: 'Recherche', p_brainstorm: 'Brainstorm', p_fact: 'Vérifier les faits', p_logic: 'Vérifier la conclusion', p_bug: 'Chercher les bugs', p_vs: 'Contredire', p_second: 'Second avis', p_cont: 'Continuer ailleurs', p_code: 'Revue de code', p_mine: 'Ma contribution', p_audit: 'Bilan d’usage',
      w_panel: 'S’ouvre dans le panneau', w_pair: 'La question et cette réponse → {name}', w_sel: 'Le passage sélectionné → {name}', w_all: 'Conversation entière → {name}', w_low: 'Cette IA est à {n} % · poursuivre dans {name}', w_none: 'Aucune autre IA disponible',
      openIn: 'Ouvrir dans', pick: 'Touchez une autre IA pour changer. Rien ne s’ouvre avant le bouton.', sugg: 'suggéré', open: 'Ouvrir {name}', more: 'Plus d’options dans le panneau',
      sendPair: 'Envoie la question et cette réponse.', sendSel: 'Envoie le passage sélectionné.', sendAll: 'Envoie toute la conversation : messages 1 à {n}, réponses de l’IA comprises.', sendThis: 'Envoie la conversation du message 1 jusqu’à cette réponse. La suite reste ici.',
      partial: 'Des messages plus anciens ne sont peut-être pas chargés. Seul ce qui est chargé est envoyé.', openPartial: 'Envoyer ce qui est chargé · ouvrir {name}',
      prefill: 'Préremplissage seulement. {name} peut lire le brouillon une fois rempli. Vous envoyez.', working: 'Ouverture…',
      toPanel: 'Un choix est nécessaire, et le badge n’a pas la place. Touchez « Plus d’options dans le panneau ».', failed: 'Impossible d’ici. Ouvrez le panneau pour voir pourquoi.',
      bring: 'Rapporter dans {name}', bringing: 'Retour en cours…', brought: 'Rempli dans {name} comme brouillon. Vous l’envoyez.', copyReply: 'Copier la réponse', copied: 'Copié.',
      b_composer_not_empty: 'La discussion d’origine contient un brouillon non envoyé. Il n’a pas été touché.', b_composer_has_attachment: 'La discussion d’origine a un fichier en attente. Rien n’a été touché.', b_source: 'La discussion d’origine a été fermée, déplacée ou modifiée : rien n’a été écrit.', b_streaming: 'Réponse en cours. Réessayez quand elle sera terminée.', b_other: 'Non rapporté automatiquement. Le panneau indique pourquoi.',
    },
    zh: {
      analytics: '用量分析', quota: '可用额度', basis: '取各时段最低剩余比例', check: '交叉检查', ask: '指派', noAnalytics: '未能打开用量分析，请从侧栏重试。', drag: '拖动可调整位置',
      title: 'Token Police', close: '关闭', open: '打开 Token Police',
      most: '最多', none: '还没有额度数据，打开完整面板刷新一次。',
      stale: '额度数据已过期，请打开完整面板刷新。',
      partial: '不完整', cached: '上次读数',
      codexOnly: 'ChatGPT 聊天没有单独额度。OpenAI 这一行是 Codex。',
      cc: '交叉评审这段对话', ccSub: '在侧边栏里选评审 AI{key}',
      dp: '同一个问题，同时问几个 AI', dpSub: 'Dispatch',
      panel: '打开侧栏', hide: '隐藏浮标', hideTip: '可以在面板设置里重新打开',
      noPanel: 'Chrome 没有打开侧边栏，请点浏览器工具栏上的 Token Police 图标。',
      moveHead: '起来动一动', moveBody: '{name} 2 小时内用掉了 {n}% 额度。',
      done: '做完了', later: '15 分钟后', left: '剩 {n}%',
      checkSel: '检查选段', progress: '查看进度', view: '查看意见', low: '额度偏低', thisOne: 'Cross-check 这条回答',
      whyBlank: '等待第一条回答', whyBusy: '等待回答完成', whyUnclear: '这里读不出最后一条回答，可在侧栏里手动选择或粘贴。',
      chip: '快捷按钮', chip0: '智能显示', chip1: '仅点盾牌', chip2: '始终显示', unknown: '未知',
      entry: '交给其他 AI', forChat: '针对这段对话', forAnswer: '针对这条回答', forNew: '新对话', forSel: '针对选中的内容', pinned: '已固定', playbooks: '任务库', insights: '洞察', back: '返回',
      p_ask: '同时问多个 AI', p_research: '研究', p_brainstorm: '头脑风暴', p_fact: '核查事实', p_logic: '结论检查', p_bug: 'Bug 检查', p_vs: '反方挑战', p_second: '独立意见', p_cont: '换个 AI 继续', p_code: '代码评审', p_mine: '我的贡献', p_audit: '使用复盘',
      w_panel: '在侧栏里打开', w_pair: '原问题和这条回答 → {name}', w_sel: '选中的内容 → {name}', w_all: '完整对话 → {name}', w_low: '当前 AI 只剩 {n}% · 换到 {name} 继续', w_none: '没有其他可用的 AI',
      openIn: '发给', pick: '点其他 AI 即可改选。按下按钮之前不会打开任何页面。', sugg: '推荐', open: '打开 {name}', more: '在侧栏里查看更多选项',
      sendPair: '发送原问题和这条回答。', sendSel: '发送你选中的那段内容。', sendAll: '发送完整对话：第 1 至 {n} 条，包含原 AI 的回答。', sendThis: '发送从第 1 条到这条回答为止的对话。之后的消息留在这里。',
      partial: '这个页面上更早的消息可能没有加载。只会发送已加载的部分。', openPartial: '发送已加载的部分 · 打开 {name}',
      prefill: '只预填。填入后 {name} 可能读到这段草稿，由你点发送。', working: '正在打开…',
      toPanel: '这一步需要你先做个选择，浮标里放不下。请点“在侧栏里查看更多选项”。', failed: '在这里没能完成。请打开侧栏查看原因。',
      bring: '带回 {name}', bringing: '正在带回…', brought: '已填入 {name} 的输入框，尚未发送，由你点发送。', copyReply: '复制这条回复', copied: '已复制。',
      b_composer_not_empty: '原对话的输入框里有未发送的草稿，没有改动它。', b_composer_has_attachment: '原对话的输入框里有待发送的文件，没有改动它。', b_source: '原对话已关闭、已跳转或内容已变化，所以没有写入。', b_streaming: '还在生成回答，完成后再试。', b_other: '没有自动带回，侧栏里有原因说明。',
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
    // Menu and ring show the same remaining number as the side panel. Auto /
    // dispatch still use quotaRemaining(), which stays null unless the read is live.
    if (!row) return null;
    if (!row.id) {
      const legacy = quotaRemaining(row);
      return legacy == null ? null : (legacy > 0 && legacy < 1 ? legacy : Math.round(legacy));
    }
    const view = quotaView(row);
    if (!view || view.stale || !view.selected || !analyticsValidPct(view.selected.percent_left)) return null;
    const pct = view.selected.percent_left;
    return pct > 0 && pct < 1 ? pct : Math.round(pct);
  }

  // Rows for the menu: tracked agents that have a number, in registry order,
  // with the highest remaining one flagged.
  function quotaRows(agents, enabled) {
    const rows = [];
    for (let i = 0; i < QUOTAS.length; i++) {
      const q = QUOTAS[i];
      if (enabled && enabled[q.id] === false) continue;
      const row = agents && agents[q.id];
      const pct = pctOf(row);
      if (pct == null) continue;
      rows.push({
        id: q.id,
        name: q.id === 'codex' ? 'Codex' : q.name,
        pct,
        best: false,
        incomplete: !!(row && row.incomplete),
        cached: !!(row && row.failed),
      });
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

  // Two or three things worth offering, from what kind of page this is, and
  // why. Structure only: how many messages, whether text is selected, which
  // kind of AI, how much quota is left. The words on the page are not used.
  //   c: { state, count, selection, code, low, anchored }
  function suggestFor(c) {
    const state = (c && c.state) || 'none';
    if (state !== 'ready' && state !== 'busy') return ['ask', 'research', 'brainstorm'];
    const out = [];
    const add = (id) => { if (!out.includes(id)) out.push(id); };
    if (c.low) add('cont');
    if (c.selection) add('fact');
    if (c.code) add('code');
    (c.count >= 20 ? ['second', 'vs', 'fact'] : ['fact', 'vs', 'second']).forEach(add);
    return out.slice(0, 3);
  }
  const PLAY_KIND = { ask: 'panel', research: 'panel', brainstorm: 'panel', mine: 'panel', audit: 'panel', fact: 'mode', logic: 'mode', bug: 'mode', vs: 'mode', second: 'task', cont: 'task', code: 'task' };

  const api = { siteQuotaId, quotaRows, quotaMenuEmpty, clampPos, cardPlacement, nudgeVisible, pctOf, ringColor, langOf, shortcutText, quickFor, chipShown, suggestFor };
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
    .sug{display:flex;flex-direction:column;gap:6px}
    .srow{display:flex;flex-direction:column;gap:2px;text-align:left;width:100%;min-height:46px;padding:8px 11px;border-radius:11px;background:var(--button);color:var(--ink)}
    .srow b{font-size:13px;font-weight:650}
    .srow span{font-size:11.5px;color:var(--muted);overflow-wrap:anywhere}
    .srow:hover{filter:brightness(.94)}
    .srow.first{background:var(--accent);color:var(--strong)}
    .srow.first span{color:var(--strong);opacity:.82}
    .srow.warn.first{background:#f2c56b;color:#3a2a05}
    .srow.warn.first span{color:#3a2a05}
    .pins{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
    .pins small{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
    .pins button{font-size:11.5px;border:1px solid var(--line);border-radius:8px;padding:5px 8px;color:var(--accent);max-width:100%;overflow-wrap:anywhere}
    .tg{display:flex;flex-wrap:wrap;gap:6px}
    .tg button{display:inline-flex;align-items:center;gap:5px;min-height:34px;padding:4px 9px;border:1px solid var(--line);border-radius:9px;font-size:12.5px;font-weight:550}
    .tg button em{font-style:normal;color:var(--muted);font-size:11px}
    .tg button i{font-style:normal;font-size:10px;color:var(--accent)}
    .tg button.on{border-color:var(--accent);background:var(--button);color:var(--accent)}
    .lab{font-size:12px;font-weight:650}
    .fine{font-size:11.5px;color:var(--muted);line-height:1.45}
    .fine.warn{color:var(--low)}
    .gobtn{width:100%;min-height:42px;border-radius:11px;background:var(--accent);color:var(--strong);font-weight:700;font-size:13px;padding:9px 12px;text-align:center}
    .gobtn:disabled{opacity:.55;cursor:default}
    .bk{width:25px;height:25px;border-radius:50%;background:var(--button);color:var(--muted);font-size:16px;line-height:1}
    .entry.back{background:#0c6b54;border-color:#0c6b54;color:#fff;padding:9px 13px;font-size:13.5px;font-weight:650;border-radius:11px}
    .entry.back:hover{background:#084939}
    .entry.note{background:#fff;border-color:#d7dde3;color:#2a3440;white-space:normal;max-width:300px;line-height:1.4;font-weight:500;cursor:default}
    .entry.note.bad{border-color:#e7b85a}
    .entry.note button{color:#0c6b54;text-decoration:underline;font-weight:650;margin-left:6px}
    .big{font-size:15px;font-weight:600}
    .btns{display:flex;gap:8px}
    .go{flex:1;height:38px;border:none;border-radius:10px;background:#C2410C;color:#fff;font:inherit;font-weight:700;cursor:pointer}
    .lt{height:38px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--ink);font:inherit;cursor:pointer}
  `;

  const state = {
    lang: 'en', agents: {}, enabled: {}, pos: null, nudge: null,
    menu: false, panelMsg: '', hidden: false, built: false, shortcut: '',
    chipStyle: 0, quick: { kind: 'none' }, look: null, selection: null, fresh: false, lowSeen: false, entryEl: null,
    // The confirm step inside the menu: which playbook, for which answer, to
    // which AI. `target` is the user's pick once they tap one; until then the
    // suggestion is shown, and a new quota reading never replaces a pick.
    view: 'menu', confirm: null, anchor: null, info: null, pins: [], custom: [], busy: '', note: '', reply: null, backMsg: '', backBad: false,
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

  let host, root, wrap, entry, back;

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
    // Under a reply that came back for a task: one button to take it home.
    back = h('div', { class: 'entry', hidden: true });
    root.appendChild(back);
    back.addEventListener('click', onClick);
    // Pressing our own buttons must not drop a text selection on the page.
    const keepSelection = (e) => { if (e.target && e.target.closest && e.target.closest('.chip, .entry, .srow, .pins, .tg, .gobtn')) e.preventDefault(); };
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
    const low = q.kind === 'ready' && sitePct != null && sitePct < 15 && !state.lowSeen;
    const task = pageApi() && pageApi().task();
    const bring = q.kind === 'done' && task && task.role === 'target';
    const top = low ? 'cont' : suggestFor(pageContext())[0];
    const chipText = bring ? t('bring', { name: nameOf(task.sourceId) }) : q.kind === 'ready' || q.kind === 'selection' ? playName(top) : t(q.label || 'check');
    const shown = state.menu || pending ? 'no' : chipShown(state.chipStyle, q.kind, state.fresh);
    if (shown !== 'no') {
      const side = cardPlacement(p, window.innerWidth, window.innerHeight).alignRight ? 'right' : 'left';
      // One tap to the next step: bring a reply back, or open the confirm step for the first suggestion.
      kids.push(h('button', { class: 'chip' + (shown === 'peek' ? ' peek' : '') + (q.kind === 'done' ? ' new' : '') + (low ? ' low' : ''), 'data-a': bring ? 'bring' : 'quick', 'data-id': top,
        style: `${side}:${SIZE + 7}px`, title: low ? t('low') : chipText }, [
        glyph(bring ? 'M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3' : q.kind === 'working' || low ? 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2' : 'm4 6 3 3 5-5 M4 15l3 3 5-5 M14 8h6 M14 17h6'),
        state.busy === 'bring' && bring ? t('bringing') : chipText,
      ]));
    }
    if (state.menu) kids.push(state.view === 'confirm' && state.confirm ? confirmCard(p) : menuCard(p));
    else if (pending) kids.push(nudgeCard(p));
    wrap.replaceChildren(...kids);
    if (focused) {
      const next = wrap.querySelector('[data-a="' + focused + '"]') || badge;
      next.focus({ preventScroll: true });
    }
  }

  // ---- what the menu offers ----------------------------------------------------

  const nameOf = (id) => { const x = dispatchById(id); return x ? x.name : ''; };
  const playName = (id) => { const c = state.custom.find((x) => x.id === id); return c ? c.name : t('p_' + id); };
  const playKind = (id) => PLAY_KIND[id] || 'panel';

  // The AIs this could go to and the one suggested, from the quota readings the
  // badge already has. Asked again on every draw; the user's own pick is kept
  // apart from it and never replaced by it.
  function recFor(id) {
    const src = state.look && state.look.id;
    if (!src || typeof rtRecommend !== 'function') return null;
    try { return rtRecommend(src, id === 'code' ? 'code' : null, (x) => leftoverOf(x, state.agents)); } catch (e) { return null; }
  }

  // Is the start of this conversation in doubt in a way reading it will not
  // settle? A page that is only scrolled away from its top is read from the
  // top, so that alone is no warning here: the reading decides, and what it
  // cannot confirm goes to the side panel instead of being opened.
  const unsure = (info) => !!info && info.start !== 'reached' && info.why !== 'not_at_top';

  function pageContext() {
    const look = state.look || {};
    const siteId = siteQuotaId(location.hostname, location.pathname);
    const pct = siteId && state.enabled[siteId] !== false ? pctOf(state.agents[siteId]) : null;
    const src = look.id ? dispatchById(look.id) : null;
    return { state: look.state || 'none', count: state.info ? state.info.count : 0, selection: !!state.selection, code: !!src && agentKind(src) === 'code',
      low: pct != null && pct < 15, lowPct: pct, anchored: !!(state.anchor && state.anchor.isConnected) };
  }

  function whyOf(id, c) {
    if (playKind(id) === 'panel') return t('w_panel');
    const rec = recFor(id);
    const name = rec && rec.pick ? nameOf(rec.pick) : '';
    if (!name) return t('w_none');
    if (id === 'cont' && c.low) return t('w_low', { n: c.lowPct, name });
    if (playKind(id) === 'task') return t('w_all', { name });
    return t(c.selection && id === 'fact' ? 'w_sel' : 'w_pair', { name });
  }

  function menuCard(p) {
    const rows = quotaRows(state.agents, state.enabled);
    const list = rows.length
      ? h('div', { class: 'rows' }, rows.map((r) => h('div', { class: 'row' + (r.best ? ' best' : '') + (r.pct < 20 ? ' low' : '') }, [
        h('span', { class: 'n', text: r.name }),
        h('span', { class: 'bar' }, [h('i', { style: `width:${r.pct}%` })]),
        h('span', { class: 'v', title: r.best ? t('most') : null, text: r.pct + '%' + (r.incomplete ? ' · ' + t('partial') : r.cached ? ' · ' + t('cached') : '') }),
      ])))
      : h('div', { class: 'muted', text: t(quotaMenuEmpty(state.agents, state.enabled) || 'none') });
    const c = pageContext();
    const task = pageApi() && pageApi().task();
    const talk = c.state === 'ready' || c.state === 'busy';
    const head = c.anchored ? 'forAnswer' : c.selection ? 'forSel' : talk ? 'forChat' : 'forNew';
    const sugs = [];
    if (task && task.role === 'target' && state.reply) sugs.push(h('button', { class: 'srow first', 'data-a': 'bring' }, [h('b', { text: t('bring', { name: nameOf(task.sourceId) }) }), h('span', { text: t('prefill', { name: nameOf(task.sourceId) }) })]));
    else if (task) sugs.push(h('button', { class: 'srow first', 'data-a': 'progress' }, [h('b', { text: t(task.role === 'source' && task.phase === 'deciding' ? 'view' : 'progress') }), h('span', { text: t('w_panel') })]));
    suggestFor(c).forEach((id) => {
      // A check needs a finished answer; a whole-conversation task can leave the unfinished one out.
      const wait = c.state === 'busy' && playKind(id) === 'mode' && !c.anchored;
      sugs.push(h('button', { class: 'srow' + (sugs.length ? '' : ' first') + (id === 'cont' && c.low ? ' warn' : ''), 'data-a': 'sug', 'data-id': id, disabled: wait }, [
        h('b', { text: playName(id) }), h('span', { text: wait ? t('whyBusy') : whyOf(id, c) })]));
    });
    const pins = state.pins.filter((id) => PLAY_KIND[id] || state.custom.some((x) => x.id === id));
    return h('div', { class: 'card', role: 'dialog', 'aria-label': t('title'), style: cardStyle(p) }, [
      h('div', { class: 'hd' }, [h('b', {}, [shield(), t('title')]), h('button', { class: 'x', 'data-a': 'close', 'aria-label': t('close'), text: '\u00d7' })]),
      h('div', { class: 'cap' }, [h('b', { text: t('quota') }), h('span', { text: t('basis') })]),
      (location.hostname === 'chatgpt.com' || String(location.hostname || '').endsWith('.chatgpt.com'))
        ? h('div', { class: 'muted', text: t('codexOnly') }) : null,
      list,
      h('div', { class: 'cap' }, [h('b', { text: t(head) }), h('span', { text: talk && state.info ? String(state.info.count) : '' })]),
      h('div', { class: 'sug' }, sugs),
      pins.length ? h('div', { class: 'pins' }, [h('small', { text: t('pinned') })].concat(pins.map((id) => h('button', { 'data-a': 'sug', 'data-id': id, text: playName(id) })))) : null,
      h('div', { class: 'actions' }, [
        h('button', { class: 'act', 'data-a': 'playbooks' }, [glyph('M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01'), t('playbooks')]),
        h('button', { class: 'act', 'data-a': 'analytics' }, [glyph('M4 19V12 M11 19V5 M18 19V9'), t('analytics')]),
      ]),
      state.note ? h('div', { class: 'why', role: 'status', text: state.note }) : null,
      state.panelMsg ? h('div', { class: 'msg', role: 'status', text: state.panelMsg }) : null,
      h('label', { class: 'set' }, [h('span', { text: t('chip') }), h('select', { 'data-a': 'chipstyle', 'aria-label': t('chip') },
        [0, 1, 2].map((i) => h('option', { value: i, selected: i === state.chipStyle, text: t('chip' + i) })))]),
      h('div', { class: 'ft' }, [
        h('button', { class: 'ln', 'data-a': 'insights', text: t('insights') }),
        h('button', { class: 'ln', 'data-a': 'panel', text: t('panel') }),
        h('button', { class: 'ln', 'data-a': 'hide', title: t('hideTip'), text: t('hide') }),
      ]),
    ]);
  }

  // The confirm step, in place: who gets it, what goes, one button that names
  // the choice. Tapping an AI only changes the choice; nothing is opened or
  // written until the button is pressed.
  function confirmCard(p) {
    const cf = state.confirm;
    const rec = recFor(cf.id);
    const all = rec ? rec.candidates : [];
    const to = cf.target && all.some((x) => x.id === cf.target) ? cf.target : (rec && rec.pick) || '';
    const task = playKind(cf.id) === 'task';
    const anchored = !!(state.anchor && state.anchor.isConnected);
    const partial = task && unsure(state.info);
    const sends = task ? (anchored ? t('sendThis') : t('sendAll', { n: state.info ? state.info.count : '' })) : t(state.selection ? 'sendSel' : 'sendPair');
    return h('div', { class: 'card', role: 'dialog', 'aria-label': playName(cf.id), style: cardStyle(p) }, [
      h('div', { class: 'hd' }, [h('button', { class: 'bk', 'data-a': 'menuback', 'aria-label': t('back'), text: '\u2039' }), h('b', { text: playName(cf.id) }), h('button', { class: 'x', 'data-a': 'close', 'aria-label': t('close'), text: '\u00d7' })]),
      h('div', { class: 'lab', text: t('openIn') }),
      all.length ? h('div', { class: 'tg', role: 'group', 'aria-label': t('openIn') }, all.map((x) => h('button', { class: x.id === to ? 'on' : '', 'data-a': 'tgt', 'data-id': x.id, 'aria-pressed': x.id === to ? 'true' : 'false' }, [
        x.name, h('em', { text: x.left == null ? '\u2014' : x.left + '%' }), rec && x.id === rec.pick ? h('i', { text: t('sugg') }) : null]))) : h('div', { class: 'fine warn', text: t('w_none') }),
      all.length > 1 ? h('div', { class: 'fine', text: t('pick') }) : null,
      h('div', { class: 'fine', 'data-sends': cf.id, text: sends }),
      partial ? h('div', { class: 'fine warn', text: t('partial') }) : null,
      state.note ? h('div', { class: 'msg', role: 'status', text: state.note }) : null,
      h('button', { class: 'gobtn', 'data-a': 'go', 'data-to': to, disabled: !to || !!state.busy }, [state.busy === 'go' ? t('working') : t(partial ? 'openPartial' : 'open', { name: nameOf(to) })]),
      h('button', { class: 'ln', 'data-a': 'more', text: t('more') }),
      to ? h('div', { class: 'fine', text: t('prefill', { name: nameOf(to) }) }) : null,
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

  function openPanel(intent, detail) {
    log('float_action', { action: intent || 'panel' });
    try {
      chrome.runtime.sendMessage({ type: 'floatOpenPanel', intent: intent || null, detail: detail || null }, (res) => {
        const failed = chrome.runtime.lastError || !res || !res.ok;
        if (failed) {
          state.panelMsg = t('noPanel');
          state.menu = true;
        } else {
          state.panelMsg = '';
          state.menu = false;
          state.view = 'menu'; state.confirm = null; state.anchor = null; state.note = '';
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
    if (a === 'close') { closeMenu(); render(); return; }
    if (a === 'menuback') { state.view = 'menu'; state.confirm = null; state.note = ''; render(); return; }
    // What starts or writes something takes a real tap, not a scripted one.
    if (['go', 'bring', 'tgt', 'sug', 'quick', 'entry', 'more', 'copyreply'].includes(a) && !e.isTrusted) return;
    if (a === 'entry') {
      // Under one answer: the menu opens for that answer, and what is chosen there stops at it.
      state.anchor = state.entryEl && state.entryEl.isConnected ? state.entryEl : null;
      state.menu = true; state.view = 'menu'; state.confirm = null; state.note = ''; state.fresh = false;
      log('float_action', { action: 'answer_entry' });
      render();
      return;
    }
    if (a === 'quick') {
      const task = pageApi() && pageApi().task();
      state.fresh = false;
      log('float_action', { action: 'quick_' + state.quick.kind });
      if (task) { openPanel('crosscheck'); return; }
      state.anchor = null;
      startPlay(el.getAttribute('data-id') || 'fact');
      return;
    }
    if (a === 'sug') { startPlay(el.getAttribute('data-id')); return; }
    if (a === 'tgt') { if (state.confirm && !state.busy) { state.confirm.target = el.getAttribute('data-id'); state.note = ''; render(); } return; }
    if (a === 'more') { if (state.confirm) { tellPick(); openPanel('crosscheck', state.confirm.id); } return; }
    if (a === 'go') { goQuick(el.getAttribute('data-to')); return; }
    if (a === 'bring') { bringBack(); return; }
    if (a === 'copyreply') {
      const text = state.reply && state.reply.text;
      if (text) { try { navigator.clipboard.writeText(text).then(() => { state.backMsg = t('copied'); state.backBad = false; placeBack(); }, () => {}); } catch (err) {} }
      return;
    }
    if (a === 'progress') { openPanel('crosscheck'); return; }
    if (a === 'playbooks' || a === 'insights') { openPanel(a); return; }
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

  function closeMenu() { state.menu = false; state.view = 'menu'; state.confirm = null; state.anchor = null; state.note = ''; state.panelMsg = ''; }

  // Say which answer, and which part of it, before the worker reads the page.
  function tellPick() {
    const api = pageApi();
    if (!api) return;
    const el = state.anchor && state.anchor.isConnected ? state.anchor : null;
    const sel = el ? api.selectionIn([el]) : state.selection;
    api.pick(el || (sel ? sel.el : null), sel ? sel.text : '');
  }

  // A playbook was chosen: a new question opens in the side panel; a check or
  // a whole-conversation task shows its confirm step here.
  function startPlay(id) {
    if (!id) return;
    log('float_action', { action: 'play_' + (PLAY_KIND[id] ? id : 'custom') });
    if (playKind(id) === 'panel') { openPanel(id === 'audit' ? 'insights' : 'ask', id); return; }
    state.menu = true; state.view = 'confirm'; state.confirm = { id, target: '' }; state.note = '';
    render();
  }

  function goQuick(to) {
    const cf = state.confirm;
    if (!cf || !to || state.busy) return;
    const task = playKind(cf.id) === 'task';
    tellPick();
    state.busy = 'go'; state.note = '';
    render();
    const msg = { type: 'rtQuick', targetId: to, lang: state.lang, ack: task && unsure(state.info) };
    if (task) msg.task = cf.id; else msg.mode = cf.id;
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        state.busy = '';
        if (!chrome.runtime.lastError && res && res.ok) closeMenu();
        else state.note = res && res.panel ? t('toPanel') : res && res.reason === 'streaming' ? t('whyBusy') : t('failed');
        render();
      });
    } catch (err) { state.busy = ''; state.note = t('failed'); render(); }
  }

  // One tap: the worker reads this reply and puts it in the original chat as
  // a draft. If that chat cannot take it, nothing is written and the reply can be copied.
  function bringBack() {
    if (state.busy) return;
    state.busy = 'bring'; state.backMsg = ''; state.menu = false;
    render(); placeBack();
    const why = (r) => (['composer_not_empty', 'composer_has_attachment'].includes(r) ? 'b_' + r
      : ['source_closed', 'source_moved', 'source_changed', 'source_reloaded', 'account_changed'].includes(r) ? 'b_source'
        : ['streaming', 'completion_unverified'].includes(r) ? 'b_streaming' : 'b_other');
    try {
      chrome.runtime.sendMessage({ type: 'rtBringBack', lang: state.lang }, (res) => {
        state.busy = '';
        const ok = !chrome.runtime.lastError && res && res.ok;
        state.backMsg = ok ? t('brought', { name: nameOf(res.sourceId) }) : t(why(res && res.reason));
        state.backBad = !ok;
        log('float_action', { action: 'bring_back', ok: !!ok, reason: ok ? '' : String((res && res.reason) || '') });
        render(); placeBack();
        if (ok) setTimeout(() => { state.backMsg = ''; placeBack(); }, 8000);
      });
    } catch (err) { state.busy = ''; state.backMsg = t('b_other'); state.backBad = true; render(); placeBack(); }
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
        state.info = look.state === 'ready' || look.state === 'busy' ? api.threadInfo() : null;
        state.reply = ready && task && task.role === 'target' ? api.replyNode() : null;
      } catch (e) { look = null; }
    }
    if (state.anchor && !state.anchor.isConnected) state.anchor = null;
    const quick = quickFor(look, selection, task, ready);
    const sig = quick.kind + '|' + (selection ? selection.text.length + ':' + selection.text.slice(0, 24) : '') + '|' + (look && look.last ? look.answers.length : 0)
      + '|' + (state.info ? state.info.count + state.info.start : '') + '|' + (task ? task.runId + task.phase : '');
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
      if (!state.busy) render();
    }
    placeEntry();
    placeBack();
  }

  // The bring-back button sits under the reply it belongs to. After a try it
  // says what happened there, with the reply to copy if the way back is closed.
  function placeBack() {
    if (!back) return;
    const task = pageApi() && pageApi().task();
    const mine = task && task.role === 'target' && state.reply;
    if (!mine && !state.backMsg) { back.hidden = true; return; }
    const rect = state.reply && state.reply.el && state.reply.el.isConnected ? state.reply.el.getBoundingClientRect() : null;
    if (state.backMsg) {
      back.className = 'entry note' + (state.backBad ? ' bad' : '');
      back.replaceChildren(...[document.createTextNode(state.backMsg), state.backBad && state.reply ? h('button', { 'data-a': 'copyreply', text: t('copyReply') }) : null,
        state.backBad && mine ? h('button', { 'data-a': 'bring', text: t('bring', { name: nameOf(task.sourceId) }) }) : null].filter(Boolean));
      back.removeAttribute('data-a');
      back.removeAttribute('role');
      back.removeAttribute('tabindex');
    } else {
      // Under the reply while its end is on screen; when it is not, the chip by the
      // badge carries the same action, so nothing floats over the text.
      if (!rect || rect.bottom <= 40 || rect.bottom >= window.innerHeight - 34) { back.hidden = true; return; }
      back.className = 'entry back';
      back.setAttribute('data-a', 'bring');
      back.setAttribute('role', 'button');
      back.setAttribute('tabindex', '0');
      back.replaceChildren(glyph('M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3'), document.createTextNode(state.busy === 'bring' ? t('bringing') : t('bring', { name: nameOf(task.sourceId) })));
    }
    back.hidden = false;
    const top = rect ? Math.max(8, Math.min(window.innerHeight - 120, rect.bottom + 6)) : window.innerHeight - 170;
    back.style.left = Math.max(8, rect ? Math.min(rect.left, window.innerWidth - 320) : 16) + 'px';
    back.style.top = top + 'px';
  }

  // The small entry under an answer. It belongs to the answer the pointer is
  // on, or to the last finished one, and starts a check of exactly that one.
  function placeEntry() {
    if (!entry) return;
    const look = state.look;
    const task = pageApi() && pageApi().task();
    let el = null;
    if (look && !task && !state.menu && look.answers.length && state.chipStyle !== 1) {
      const done = look.state === 'busy' ? look.answers.slice(0, -1) : look.answers;
      el = hovered && done.includes(hovered) ? hovered : (look.state === 'ready' ? look.last : null);
    }
    const rect = el && el.isConnected ? el.getBoundingClientRect() : null;
    const fits = rect && rect.width > 80 && rect.bottom > 40 && rect.bottom < window.innerHeight - 34;
    if (!fits) { entry.hidden = true; state.entryEl = null; return; }
    if (state.entryEl !== el || entry.hidden) {
      entry.replaceChildren(glyph('m4 6 3 3 5-5 M4 15l3 3 5-5 M14 8h6 M14 17h6'), document.createTextNode(t('entry')));
      entry.setAttribute('aria-label', t('entry'));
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
  window.addEventListener('scroll', () => { if (state.built && !entry.hidden) placeEntry(); if (state.built && back && !back.hidden) placeBack(); }, { capture: true, passive: true });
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
    closeMenu();
    render();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.menu) return;
    closeMenu();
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
  const KEYS = ['uiTheme', 'floatBadge', 'floatPos', 'floatChip', ...quotaKeys, 'enabledAgents', 'uiLang', 'moveNudge', 'crosscheckShortcut', 'askPins', 'askCustom'];
  // Pinned playbooks and the names of the user's own prompts, as saved in the panel. Names only; the prompt text stays there.
  const pinsOf = (raw) => (Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').slice(-3) : []);
  const customOf = (raw) => (Array.isArray(raw) ? raw.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string').map((x) => ({ id: x.id, name: x.name.slice(0, 40) })) : []);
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
    state.pins = pinsOf(res.askPins);
    state.custom = customOf(res.askCustom);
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
      if (changes.askPins) { state.pins = pinsOf(changes.askPins.newValue); dirty = true; }
      if (changes.askCustom) { state.custom = customOf(changes.askCustom.newValue); dirty = true; }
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
