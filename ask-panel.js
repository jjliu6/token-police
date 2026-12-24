// Ask AIs: the one entry to everything that sends work to an AI, and the
// Playbooks list behind it. It starts nothing by itself: choosing a playbook
// opens the card that already does that job (Dispatch for a new question, the
// Cross-check card for a check or a whole-conversation task) with the choice
// made, and the user confirms there.
//
// Kept on this device: which playbooks are pinned (three at most) and the
// reusable prompts the user saved by name. Only what they typed into the
// "save a prompt" form; never a conversation, a draft or anything read from a
// page.
//
// Classic script, loaded after popup.js. Text from the user goes in through
// textContent or a field's value, never as markup.

const ASK_PIN_MAX = 3;
const ASK_CUSTOM_MAX = 40;

// kind: dispatch — a new question, sent through Dispatch (several AIs, Chat or
// Code, side by side); check — one exchange, through the Cross-check card;
// task — the whole conversation, same card; copy — a prompt for this chat,
// copied; insights — a section of Insights.
const ASK_PLAYBOOKS = [
  { id: 'ask', group: 'new', kind: 'dispatch' },
  { id: 'research', group: 'new', kind: 'dispatch', starter: true },
  { id: 'brainstorm', group: 'new', kind: 'dispatch', starter: true },
  { id: 'fact', group: 'chat', kind: 'check' },
  { id: 'second', group: 'chat', kind: 'task' },
  { id: 'vs', group: 'chat', kind: 'check' },
  { id: 'code', group: 'chat', kind: 'task' },
  { id: 'cont', group: 'chat', kind: 'task' },
  { id: 'logic', group: 'chat', kind: 'check' },
  { id: 'bug', group: 'chat', kind: 'check' },
  { id: 'mine', group: 'here', kind: 'copy' },
  { id: 'audit', group: 'history', kind: 'insights' },
];

const ASK_STR = {
  en: {
    title: 'Ask AIs', playbooks: 'Playbooks', search: 'Search playbooks', close: 'Close', none: 'Nothing matches.',
    ctxTalk: 'This tab: a conversation in {name}', ctxBlank: 'This tab: a new chat in {name}', ctxNone: 'This tab is not an AI conversation',
    forTab: 'For this tab', pinned: 'Pinned', gNew: 'A new question', gChat: 'This chat → another AI', gHere: 'In this chat', gHistory: 'My history', gMine: 'My prompts',
    pin: 'Pin {name} to the badge', unpin: 'Unpin {name}', pinNote: 'Pin up to three. Pinned playbooks also appear on the floating badge.',
    needTalk: 'Open the conversation in this window first, then choose this again.',
    save: 'Save a reusable prompt', name: 'Name', text: 'Prompt', nameHint: 'e.g. Product critique', textHint: 'Evaluate my proposal from the point of view of a first-time user…',
    saveGo: 'Save playbook', cancel: 'Cancel', edit: 'Edit', del: 'Delete', saved: 'Saved on this device.', needBoth: 'Enter a name and a prompt.',
    local: 'Saved prompts stay on this device. Only what you type here is saved, never a chat.', full: 'That is the most prompts this list keeps. Delete one first.',
    copied: 'Copied. Paste it into the chat and send it yourself.', copyFail: 'Could not copy. Select the text below and copy it by hand.',
    n_ask: 'Ask multiple AIs', d_ask: 'One question, opened side by side. Chat or coding agents.',
    n_research: 'Research', d_research: 'Find evidence and compare sources.',
    n_brainstorm: 'Brainstorm', d_brainstorm: 'Explore different approaches and their trade-offs.',
    d_fact: 'Another AI checks the numbers, claims and sources of one answer.',
    d_second: 'Another AI reads the whole conversation and gives its own view.',
    d_vs: 'Another AI argues the strongest case against one answer.',
    d_code: 'Another coding agent reviews the session and the pull request it names.',
    d_cont: 'Carry this work on in another AI, with the whole conversation. Works when this AI is out of quota.',
    d_logic: 'Another AI checks whether the conclusion of one answer holds.',
    d_bug: 'Another AI looks for errors and edge cases in code or an algorithm.',
    n_mine: 'My contribution', d_mine: 'A prompt for this chat: what you changed, in your own words. Copied, nothing leaves.',
    n_audit: 'Usage audit', d_audit: 'Review how you worked with AI. Opens Insights.',
    s_research: 'Research the following question using primary sources. Separate evidence from inference and link to each source.\n\nQuestion: ',
    s_brainstorm: 'Propose three genuinely different approaches. For each, give the main trade-off and the smallest useful experiment.\n\nProblem: ',
    mine: 'Look back over this conversation and describe my contribution, with evidence.\n\nFor each turning point: what you first proposed, what I said (quote my exact words), my reason if I gave one, and what visibly changed afterwards. Keep what I decided apart from what you proposed. List results that nobody has verified yet as unverified.\n\nDo not give percentages or scores, and do not flatter. If a contribution is unclear, say so.',
  },
  zh: {
    title: '问 AI', playbooks: '任务库', search: '搜索任务', close: '关闭', none: '没有匹配的任务。',
    ctxTalk: '当前标签页：{name} 里的一段对话', ctxBlank: '当前标签页：{name} 的新对话', ctxNone: '当前标签页不是 AI 对话',
    forTab: '适合当前页面', pinned: '已固定', gNew: '提一个新问题', gChat: '把这段对话交给另一个 AI', gHere: '在当前对话里', gHistory: '我的历史', gMine: '我的提示词',
    pin: '把“{name}”固定到浮标', unpin: '取消固定“{name}”', pinNote: '最多固定三个。固定的任务也会出现在页面浮标里。',
    needTalk: '请先在这个窗口打开那段对话，再选这一项。',
    save: '保存一个可复用的提示词', name: '名称', text: '提示词', nameHint: '例如：产品评审', textHint: '请从第一次使用的用户角度评估我的方案…',
    saveGo: '保存到任务库', cancel: '取消', edit: '编辑', del: '删除', saved: '已保存在本机。', needBoth: '请填写名称和提示词。',
    local: '保存的提示词只留在这台设备上。只保存你在这里填写的内容，不会保存任何聊天记录。', full: '这里最多保存这么多提示词，请先删除一个。',
    copied: '已复制。请粘贴到对话里，由你自己发送。', copyFail: '复制失败。请选中下面的文字手动复制。',
    n_ask: '同时问多个 AI', d_ask: '同一个问题并排打开。可选对话或编程 Agent。',
    n_research: '研究', d_research: '查找证据并比较来源。',
    n_brainstorm: '头脑风暴', d_brainstorm: '探索不同的方案和取舍。',
    d_fact: '请另一个 AI 核对某条回答里的数字、说法和出处。',
    d_second: '请另一个 AI 读完整段对话，给出它自己的看法。',
    d_vs: '请另一个 AI 针对某条回答提出最有力的反对意见。',
    d_code: '请另一个编程 Agent 评审这次会话及其中提到的 Pull Request。',
    d_cont: '带上完整对话，换一个 AI 接着做。当前 AI 额度用完时也能用。',
    d_logic: '请另一个 AI 检查某条回答的结论是否成立。',
    d_bug: '请另一个 AI 找出代码或算法里的错误和边界情况。',
    n_mine: '我的贡献', d_mine: '给当前对话的一段提示词：用你的原话梳理你改变了什么。只复制，不外发。',
    n_audit: '使用复盘', d_audit: '回顾你是怎么和 AI 协作的。会打开“洞察”。',
    s_research: '请基于一手资料研究下面的问题。区分证据和推断，并给出每个来源的链接。\n\n问题：',
    s_brainstorm: '请提出三个真正不同的方案。每个方案说明主要的取舍，以及最小的可行验证方式。\n\n问题：',
    mine: '请回顾这段对话，用证据说明我的贡献。\n\n逐个列出转折点：你最初的建议是什么、我说了什么（引用我的原话）、我给出的理由（如果有）、之后可以观察到的变化。把我做的决定和你提出的方案分开。把还没有人验证过的结果单独列为“未验证”。\n\n不要给出百分比或评分，也不要恭维。如果某项贡献不清楚，请直接说明。',
  },
  fr: {
    title: 'Demander aux IA', playbooks: 'Playbooks', search: 'Chercher un playbook', close: 'Fermer', none: 'Aucun résultat.',
    ctxTalk: 'Cet onglet : une conversation dans {name}', ctxBlank: 'Cet onglet : une nouvelle discussion dans {name}', ctxNone: 'Cet onglet n’est pas une conversation IA',
    forTab: 'Pour cet onglet', pinned: 'Épinglés', gNew: 'Une nouvelle question', gChat: 'Cette discussion → une autre IA', gHere: 'Dans cette discussion', gHistory: 'Mon historique', gMine: 'Mes prompts',
    pin: 'Épingler {name} au badge', unpin: 'Désépingler {name}', pinNote: 'Trois au maximum. Les playbooks épinglés apparaissent aussi sur le badge flottant.',
    needTalk: 'Ouvrez d’abord la conversation dans cette fenêtre, puis choisissez à nouveau.',
    save: 'Enregistrer un prompt réutilisable', name: 'Nom', text: 'Prompt', nameHint: 'ex. Critique produit', textHint: 'Évalue ma proposition du point de vue d’un nouvel utilisateur…',
    saveGo: 'Enregistrer le playbook', cancel: 'Annuler', edit: 'Modifier', del: 'Supprimer', saved: 'Enregistré sur cet appareil.', needBoth: 'Saisissez un nom et un prompt.',
    local: 'Les prompts enregistrés restent sur cet appareil. Seul ce que vous saisissez ici est enregistré, jamais une discussion.', full: 'La liste est pleine. Supprimez d’abord un prompt.',
    copied: 'Copié. Collez-le dans la discussion et envoyez-le vous-même.', copyFail: 'Copie impossible. Sélectionnez le texte ci-dessous et copiez-le à la main.',
    n_ask: 'Demander à plusieurs IA', d_ask: 'Une question, ouverte côte à côte. Discussion ou agents de code.',
    n_research: 'Recherche', d_research: 'Trouver des preuves et comparer les sources.',
    n_brainstorm: 'Brainstorm', d_brainstorm: 'Explorer des approches différentes et leurs compromis.',
    d_fact: 'Une autre IA vérifie les chiffres, affirmations et sources d’une réponse.',
    d_second: 'Une autre IA lit toute la conversation et donne son propre avis.',
    d_vs: 'Une autre IA défend la meilleure objection à une réponse.',
    d_code: 'Un autre agent de code relit la session et la pull request citée.',
    d_cont: 'Poursuivre ce travail dans une autre IA, avec toute la conversation. Fonctionne quand cette IA n’a plus de quota.',
    d_logic: 'Une autre IA vérifie si la conclusion d’une réponse tient.',
    d_bug: 'Une autre IA cherche les erreurs et cas limites du code ou de l’algorithme.',
    n_mine: 'Ma contribution', d_mine: 'Un prompt pour cette discussion : ce que vous avez changé, avec vos mots. Copié, rien ne sort.',
    n_audit: 'Bilan d’usage', d_audit: 'Revoir votre façon de travailler avec l’IA. Ouvre Insights.',
    s_research: 'Fais une recherche sur la question suivante à partir de sources primaires. Sépare les preuves des déductions et donne le lien de chaque source.\n\nQuestion : ',
    s_brainstorm: 'Propose trois approches vraiment différentes. Pour chacune, donne le principal compromis et la plus petite expérience utile.\n\nProblème : ',
    mine: 'Reviens sur cette conversation et décris ma contribution, preuves à l’appui.\n\nPour chaque tournant : ce que tu avais proposé, ce que j’ai dit (cite mes mots exacts), ma raison si je l’ai donnée, et ce qui a visiblement changé ensuite. Sépare ce que j’ai décidé de ce que tu as proposé. Liste à part, comme non vérifiés, les résultats que personne n’a encore vérifiés.\n\nNe donne ni pourcentage ni note, et ne me flatte pas. Si une contribution n’est pas claire, dis-le.',
  },
};

const askT = (key, vars) => {
  const lang = typeof currentLang === 'function' ? currentLang() : 'en';
  const s = (ASK_STR[lang] || ASK_STR.en)[key] || ASK_STR.en[key] || '';
  return String(s).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
};

function askName(p) {
  if (p.custom) return p.name;
  const lang = typeof currentLang === 'function' ? currentLang() : 'en';
  if (p.kind === 'task') return rtTaskName(p.id, lang);
  if (p.kind === 'check') return rtWorkflow().modeName(p.id, lang);
  return askT('n_' + p.id);
}
const askDesc = (p) => (p.custom ? p.text.replace(/\s+/g, ' ').slice(0, 90) : askT('d_' + p.id));

// What the page in front of the user is, from its address alone: nothing on
// it is read. Decides which two or three playbooks are offered first.
//   surface: conversation | blank | none
function askSuggest(surface, kind) {
  if (surface === 'conversation') return kind === 'code' ? ['code', 'second', 'cont'] : ['fact', 'vs', 'second'];
  return ['ask', 'research', 'brainstorm'];
}

function askSearch(list, query) {
  const q = String(query || '').trim().toLowerCase();
  return q ? list.filter((p) => (askName(p) + ' ' + askDesc(p)).toLowerCase().includes(q)) : list;
}

// Keep at most three; the oldest pin gives way to a new one.
function askTogglePin(pins, id) {
  const list = (Array.isArray(pins) ? pins : []).filter((x) => typeof x === 'string');
  if (list.includes(id)) return list.filter((x) => x !== id);
  return list.concat(id).slice(-ASK_PIN_MAX);
}

function askCleanCustom(raw) {
  return (Array.isArray(raw) ? raw : []).filter((p) => p && typeof p.id === 'string' && /^c[0-9a-z]{1,16}$/.test(p.id)
    && typeof p.name === 'string' && p.name.trim() && typeof p.text === 'string' && p.text.trim())
    .slice(0, ASK_CUSTOM_MAX).map((p) => ({ id: p.id, name: p.name.trim().slice(0, 40), text: p.text.slice(0, 4000), custom: true, group: 'mine', kind: 'dispatch' }));
}

const askUi = { open: false, q: '', pins: [], custom: [], form: null, note: '', noteBad: false, ctx: { surface: 'none', id: null, kind: 'chat' }, shown: '' };

function askAll() { return ASK_PLAYBOOKS.concat(askUi.custom); }
const askById = (id) => askAll().find((p) => p.id === id) || null;

function askNode(tag, props, ...kids) {
  const el = document.createElement(tag);
  Object.entries(props || {}).forEach(([k, v]) => {
    if (v == null || v === false) return;
    if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (k === 'on') Object.entries(v).forEach(([type, fn]) => el.addEventListener(type, fn));
    else el.setAttribute(k, v === true ? '' : v);
  });
  kids.flat().forEach((kid) => { if (kid) el.appendChild(kid); });
  return el;
}

function askSay(text, bad) { askUi.note = text || ''; askUi.noteBad = !!bad; renderAsk(); }

function askCopy(text, shown) {
  const ok = () => askSay(askT('copied'));
  const bad = () => { askUi.shown = shown || text; askSay(askT('copyFail'), true); };
  try { navigator.clipboard.writeText(text).then(ok, bad); } catch (e) { bad(); }
}

// Choosing a playbook. Nothing leaves here: the card that opens shows the
// target, the material and the text, and waits for the user.
function askPick(id) {
  const p = askById(id);
  if (!p) return;
  if (typeof tpAskLog === 'function') tpAskLog('ask_pick', { task: p.custom ? 'custom' : p.id, kind: p.kind });
  if (p.kind === 'insights') { setAskOpen(false); if (typeof setInsightsOpen === 'function') setInsightsOpen(true, 'audit'); return; }
  if (p.kind === 'copy') { askCopy(askT('mine'), askT('mine')); return; }
  if (p.kind === 'dispatch') {
    const starter = p.custom ? p.text : (p.starter ? askT('s_' + p.id) : '');
    setAskOpen(false);
    if (typeof askStartDispatch === 'function') askStartDispatch(starter);
    return;
  }
  // A check or a whole-conversation task needs a conversation to read.
  if (askUi.ctx.surface !== 'conversation' && !(typeof rtUi === 'object' && rtUi.run)) { askSay(askT('needTalk'), true); return; }
  setAskOpen(false);
  if (typeof askStartCard === 'function') askStartCard(p.id);
}

function askRow(p) {
  const name = askName(p);
  const on = askUi.pins.includes(p.id);
  const pin = askNode('button', { type: 'button', class: 'ask-pin' + (on ? ' on' : ''), 'data-pin': p.id, 'aria-pressed': String(on), 'aria-label': askT(on ? 'unpin' : 'pin', { name }), title: askT(on ? 'unpin' : 'pin', { name }),
    on: { click: () => { askUi.pins = askTogglePin(askUi.pins, p.id); chrome.storage.local.set({ askPins: askUi.pins }); renderAsk(); } } });
  pin.appendChild(askIcon('M12 17v5 M9 3h6l-1 6 3 3v2H7v-2l3-3z'));
  const main = askNode('button', { type: 'button', class: 'ask-main', 'data-play': p.id, on: { click: () => askPick(p.id) } },
    askNode('b', { text: name }), askNode('span', { text: askDesc(p) }));
  const row = askNode('div', { class: 'ask-row' }, main, pin);
  if (p.custom) {
    row.append(
      askNode('button', { type: 'button', class: 'ask-mini', 'data-edit': p.id, text: askT('edit'), on: { click: () => { askUi.form = { id: p.id, name: p.name, text: p.text }; renderAsk(); } } }),
      askNode('button', { type: 'button', class: 'ask-mini', 'data-del': p.id, text: askT('del'), on: { click: () => {
        askUi.custom = askUi.custom.filter((x) => x.id !== p.id);
        askUi.pins = askUi.pins.filter((x) => x !== p.id);
        chrome.storage.local.set({ askCustom: askUi.custom.map(({ id, name: n, text }) => ({ id, name: n, text })), askPins: askUi.pins });
        renderAsk();
      } } }));
  }
  return row;
}

function askIcon(d) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  [['viewBox', '0 0 24 24'], ['width', '15'], ['height', '15'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]
    .forEach(([k, v]) => svg.setAttribute(k, v));
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

function askSaveForm() {
  const f = askUi.form;
  const name = String(f.name || '').trim();
  const text = String(f.text || '').trim();
  if (!name || !text) { askSay(askT('needBoth'), true); return; }
  if (!f.id && askUi.custom.length >= ASK_CUSTOM_MAX) { askSay(askT('full'), true); return; }
  const id = f.id || 'c' + Date.now().toString(36);
  const rest = askUi.custom.filter((p) => p.id !== id);
  askUi.custom = askCleanCustom(rest.concat({ id, name, text }));
  chrome.storage.local.set({ askCustom: askUi.custom.map((p) => ({ id: p.id, name: p.name, text: p.text })) });
  askUi.form = null;
  askSay(askT('saved'));
}

function askForm() {
  const f = askUi.form;
  return askNode('div', { class: 'ask-form', id: 'ask-form' },
    askNode('label', { for: 'ask-name', text: askT('name') }),
    askNode('input', { id: 'ask-name', type: 'text', maxlength: '40', value: f.name || '', placeholder: askT('nameHint'), on: { input: (e) => { f.name = e.target.value; } } }),
    askNode('label', { for: 'ask-text', text: askT('text') }),
    askNode('textarea', { id: 'ask-text', rows: '6', maxlength: '4000', value: f.text || '', placeholder: askT('textHint'), on: { input: (e) => { f.text = e.target.value; } } }),
    askNode('div', { class: 'ask-actions' },
      askNode('button', { type: 'button', class: 'btn ask-go', id: 'ask-save', text: askT('saveGo'), on: { click: askSaveForm } }),
      askNode('button', { type: 'button', class: 'btn', id: 'ask-cancel', text: askT('cancel'), on: { click: () => { askUi.form = null; renderAsk(); } } })),
    askNode('p', { class: 'ask-fine', text: askT('local') }));
}

function renderAsk() {
  const sheet = document.getElementById('ask-sheet');
  const body = document.getElementById('ask-body');
  if (!sheet || !body) return;
  document.getElementById('ask-title').textContent = askT('title');
  const close = document.getElementById('ask-close');
  close.setAttribute('aria-label', askT('close'));
  close.title = askT('close');
  const nav = document.getElementById('ask-open');
  if (nav) { nav.textContent = askT('title'); nav.setAttribute('aria-expanded', String(askUi.open)); }
  if (!askUi.open) return;
  const c = askUi.ctx;
  const name = c.id && dispatchById(c.id) ? dispatchById(c.id).name : '';
  const out = [askNode('p', { class: 'ask-ctx', id: 'ask-ctx', text: c.surface === 'conversation' ? askT('ctxTalk', { name }) : c.surface === 'blank' ? askT('ctxBlank', { name }) : askT('ctxNone') })];
  if (askUi.note) out.push(askNode('p', { class: 'ask-note' + (askUi.noteBad ? ' bad' : ''), id: 'ask-note', role: 'status', text: askUi.note }));
  if (askUi.shown) out.push(askNode('textarea', { id: 'ask-shown', rows: '6', readonly: true, value: askUi.shown }));
  if (askUi.form) { out.push(askForm()); body.replaceChildren(...out); return; }
  const held = document.activeElement && document.activeElement.id === 'ask-q';
  out.push(askNode('input', { id: 'ask-q', type: 'search', value: askUi.q, placeholder: askT('search'), 'aria-label': askT('search'), on: { input: (e) => { askUi.q = e.target.value; renderAsk(); } } }));
  const list = askSearch(askAll(), askUi.q);
  const group = (label, items, id) => (items.length ? [askNode('p', { class: 'ask-grp', text: label }), askNode('div', { class: 'ask-list', id }, items.map(askRow))] : []);
  if (!askUi.q.trim()) {
    out.push(...group(askT('pinned'), askUi.pins.map(askById).filter(Boolean), 'ask-pinned'));
    out.push(...group(askT('forTab'), askSuggest(c.surface, c.kind).map(askById).filter((p) => p && !askUi.pins.includes(p.id)), 'ask-suggested'));
  }
  out.push(askNode('p', { class: 'ask-grp ask-all', text: askT('playbooks') }));
  [['chat', 'gChat'], ['new', 'gNew'], ['here', 'gHere'], ['history', 'gHistory'], ['mine', 'gMine']].forEach(([g, key]) => {
    out.push(...group(askT(key), list.filter((p) => p.group === g), 'ask-g-' + g));
  });
  if (!list.length) out.push(askNode('p', { class: 'ask-fine', id: 'ask-none', text: askT('none') }));
  out.push(askNode('button', { type: 'button', class: 'btn ask-go', id: 'ask-new', text: '+ ' + askT('save'), on: { click: () => { askUi.form = { id: '', name: '', text: '' }; askUi.note = ''; renderAsk(); } } }),
    askNode('p', { class: 'ask-fine', text: askT('pinNote') }));
  body.replaceChildren(...out);
  if (held) { const q = document.getElementById('ask-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

// The tab the panel sits next to: its address says whether there is a
// conversation to work on. The page itself is not read here.
function askReadContext(done) {
  const finish = (ctx) => { askUi.ctx = ctx; if (done) done(); };
  if (!chrome.tabs || !chrome.tabs.query) return finish({ surface: 'none', id: null, kind: 'chat' });
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = !chrome.runtime.lastError && tabs && tabs[0];
    const routes = tab && tab.url ? rtRegistry.forUrl(tab.url) : [];
    const hit = routes.find((r) => r.surface === 'conversation') || routes.find((r) => r.surface === 'blank');
    finish(hit ? { surface: hit.surface, id: hit.id, kind: agentKind(dispatchById(hit.id)) } : { surface: 'none', id: null, kind: 'chat' });
  });
}

function setAskOpen(on, view) {
  const sheet = document.getElementById('ask-sheet');
  if (!sheet) return;
  askUi.open = !!on;
  if (on) {
    if (typeof setInsightsOpen === 'function') setInsightsOpen(false);
    if (typeof setCrosscheckOpen === 'function') setCrosscheckOpen(false);
    if (typeof setDispatchOpen === 'function') setDispatchOpen(false);
    askUi.note = ''; askUi.shown = ''; askUi.form = null; askUi.q = view === 'playbooks' ? askUi.q : '';
  }
  sheet.hidden = !on;
  document.body.classList.toggle('tp-sheet-open', !!on || !!(document.getElementById('insights-view') && !document.getElementById('insights-view').hidden));
  if (typeof tpNavSync === 'function') tpNavSync();
  if (on) askReadContext(() => { renderAsk(); const q = document.getElementById('ask-q'); if (q && view === 'playbooks') q.focus(); });
  else renderAsk();
}

(() => {
  const sheet = document.getElementById('ask-sheet');
  if (!sheet) return;
  document.getElementById('ask-open').addEventListener('click', () => setAskOpen(!askUi.open));
  document.getElementById('ask-close').addEventListener('click', () => setAskOpen(false));
  chrome.storage.local.get(['askPins', 'askCustom'], (res) => {
    askUi.custom = askCleanCustom(res && res.askCustom);
    askUi.pins = (Array.isArray(res && res.askPins) ? res.askPins : []).filter((id) => askById(id)).slice(-ASK_PIN_MAX);
    renderAsk();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.uiLang) setTimeout(renderAsk, 0);
    if (changes.askPins && JSON.stringify(changes.askPins.newValue || []) !== JSON.stringify(askUi.pins)) { askUi.pins = (changes.askPins.newValue || []).filter((id) => askById(id)); renderAsk(); }
  });
})();

// --- The panel's three places --------------------------------------------------
// Quotas is the panel itself; Ask AIs and Insights are sheets over it. Only one
// thing is open at a time, and opening one never clears a draft in another.

function tpCloseSheets() {
  if (askUi.open) setAskOpen(false);
  if (typeof insUi === 'object' && insUi.open) setInsightsOpen(false);
}

function tpNavSync() {
  const nav = document.getElementById('footer-actions');
  const quotas = document.getElementById('nav-quotas');
  if (!nav || !quotas) return;
  const sheet = askUi.open || (typeof insUi === 'object' && insUi.open);
  quotas.textContent = ({ en: 'Quotas', zh: '额度', fr: 'Quotas' })[typeof currentLang === 'function' ? currentLang() : 'en'] || 'Quotas';
  quotas.setAttribute('aria-pressed', String(!sheet));
  // The sheets end just above the navigation, whatever the footer holds today.
  const gap = Math.max(60, window.innerHeight - nav.getBoundingClientRect().top + 6);
  ['ask-sheet', 'insights-view'].forEach((id) => { const el = document.getElementById(id); if (el) el.style.bottom = gap + 'px'; });
}

// A new question goes through Dispatch, which keeps its Chat / Code switch,
// several targets, side-by-side windows and its own opt-in auto-send. A
// starter is put in front of whatever is already typed there, never over it.
function askStartDispatch(starter) {
  if (starter && typeof dispatchPrompt === 'string' && !dispatchPrompt.startsWith(starter)) {
    dispatchPrompt = starter + dispatchPrompt;
    if (typeof persistDispatch === 'function') persistDispatch();
  }
  setDispatchOpen(true);
  const area = document.getElementById('dispatch-prompt');
  if (area && area.focus) { area.focus(); try { area.setSelectionRange(area.value.length, area.value.length); } catch (e) {} }
}

// A check or a whole-conversation task goes through the Cross-check card,
// which reads the page, shows the target and the text, and only fills a draft.
function askStartCard(id) {
  if (typeof rtUi !== 'object') return;
  if (!rtUi.on) { rtUi.on = true; chrome.storage.local.set({ roundtripEnabled: true }); }
  rtUi.done = null;
  rtArrive(id);
  setCrosscheckOpen(true);
}

// Which playbook or audit was chosen, for the local activity view. Ids only.
function tpAskLog(event, fields) { if (typeof logFeature === 'function') logFeature(event, fields); }

// The badge on a page asked for something here.
function tpApplyIntent(it) {
  if (it.intent === 'insights') { setInsightsOpen(true, it.detail || ''); return true; }
  if (it.intent === 'playbooks') { setAskOpen(true, 'playbooks'); return true; }
  if (it.intent === 'ask') {
    if (it.detail && askById(it.detail)) askReadContext(() => askPick(it.detail)); else setAskOpen(true);
    return true;
  }
  return false;
}

(() => {
  const quotas = document.getElementById('nav-quotas');
  if (!quotas) return;
  quotas.addEventListener('click', () => {
    tpCloseSheets();
    if (typeof setCrosscheckOpen === 'function') setCrosscheckOpen(false);
    if (typeof setDispatchOpen === 'function') setDispatchOpen(false);
    tpNavSync();
  });
  window.addEventListener('resize', tpNavSync);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (askUi.open || (typeof insUi === 'object' && insUi.open))) { tpCloseSheets(); const b = document.getElementById('ask-open'); if (b) b.focus(); } });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.uiLang) setTimeout(tpNavSync, 0); });
  setTimeout(tpNavSync, 0);
})();
