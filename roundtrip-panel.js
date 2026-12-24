// The review-and-return card inside Cross-check. One card, one task.
//
// The service worker owns the task. This file shows it, sends the user's
// choices, and keeps only what is being typed. All text from pages goes in
// through textContent or a textarea's value, never as markup.

const rtUi = {
  on: true, run: null, sources: null, pick: '', target: '', instruction: '', body: '', bodyEdited: false,
  mode: '', custom: '', wholeAnswer: false, keep: null, backEdited: false, arrived: false, doneTab: null,
  manual: { endpointId: '', question: '', answer: '' }, paste: '', back: null,
  busy: '', ending: false, note: '', noteBad: false, done: null, windowId: null, drawn: '', phase: '', titles: {},
  // Whole-conversation tasks: which one, what it sends (all | brief | file), the
  // message it stops at, the user's edits per range, and their word that a
  // partly loaded conversation may go as it is.
  task: '', ctx: 'all', end: 0, edits: {}, ack: false, want: '', aside: [], picked: false,
};

function rtPanelOn() { return rtUi.on || !!rtUi.run; }

function rtCall(call, args) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'roundtrip', call, args: args || {} }, (res) => {
        resolve(chrome.runtime.lastError || !res ? { ok: false, reason: 'error' } : res);
      });
    } catch (e) { resolve({ ok: false, reason: 'error' }); }
  });
}

const rtName = (id) => { const a = dispatchById(id); return a ? a.name : ''; };
const rtReason = (code) => (code ? t('rtR_' + code) : '');
const rtLang = () => currentLang();
const rtAt = () => ({ runId: rtUi.run && rtUi.run.runId, revision: rtUi.run && rtUi.run.revision });

// "ChatGPT · Weekly plan · #4f2a1c": name, tab title, end of the address id.
function rtRefLabel(ref) {
  if (!ref) return '';
  if (ref.basis === 'user' && !ref.conversationId) return rtName(ref.endpointId) + ' · ' + t('rtPasted');
  const bits = [rtName(ref.endpointId)];
  if (ref.tabId != null && rtUi.titles[ref.tabId]) bits.push(rtUi.titles[ref.tabId]);
  if (ref.conversationId) bits.push('#' + ref.conversationId.slice(-6));
  return bits.join(' · ');
}

function rtNode(tag, props, ...kids) {
  const el = document.createElement(tag);
  Object.entries(props || {}).forEach(([k, v]) => {
    if (v == null || v === false) return;
    if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (k === 'on') Object.entries(v).forEach(([type, fn]) => el.addEventListener(type, fn));
    else if (k === 'disabled' || k === 'open' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  });
  kids.flat().forEach((kid) => { if (kid) el.appendChild(kid); });
  return el;
}

const rtButton = (id, text, fn, opts) => rtNode('button', Object.assign({ id, type: 'button', class: 'btn' + (opts && opts.main ? ' rt-main' : ''), text, on: { click: fn } }, opts && opts.props));
const rtText = (label, text, id) => rtNode('div', { class: 'rt-block' }, rtNode('p', { class: 'rt-label', id: id + '-label', text: label }), rtNode('pre', { id, tabindex: '0', role: 'region', 'aria-labelledby': id + '-label', text }));

function rtSay(text, bad) { rtUi.note = text || ''; rtUi.noteBad = !!bad; }

function rtForgetText() {
  Object.assign(rtUi, { body: '', bodyEdited: false, instruction: '', paste: '', back: null, target: '', custom: '', mode: '', wholeAnswer: false, keep: null, backEdited: false,
    task: '', ctx: 'all', end: 0, edits: {}, ack: false, picked: false });
  rtUi.manual = { endpointId: rtUi.manual.endpointId, question: '', answer: '' };
}

// Take over the worker's view of the task. Text being typed stays as typed.
function rtAdopt(run) {
  const before = rtUi.run;
  if (run && before && before.runId === run.runId && before.revision > run.revision) return;
  rtUi.run = run || null;
  if (!run) { if (before) { rtForgetText(); rtUi.titles = {}; } return; }
  if (!before || before.runId !== run.runId) {
    rtForgetText();
    rtUi.done = null;
    rtUi.task = run.thread ? ((run.options && run.options.task) || (rtIsTask(rtUi.want) ? rtUi.want : 'second')) : '';
    rtUi.ctx = (run.thread && run.options && run.options.ctx) || 'all';
    rtUi.end = run.thread ? ((run.options && run.options.end) || run.thread.messages.length) : 0;
    rtUi.target = run.target ? run.target.endpointId : rtDefaultTarget(run);
    rtUi.mode = (run.options && run.options.mode) || (rtWorkflow(run.workflowId).modes.includes(rtUi.want) ? rtUi.want : rtWorkflow(run.workflowId).defaultMode);
    rtUi.want = '';
    rtUi.wholeAnswer = !!(run.selection && run.options && run.options.scope === 'pair');
    rtUi.body = run.outbound || '';
    rtUi.bodyEdited = !run.thread && !!run.outbound && run.outbound !== rtBuilt(run);
    if (!run.outbound) rtBuildBody();
  }
  if (run.phase !== 'deciding') { rtUi.back = null; rtUi.keep = null; rtUi.backEdited = false; }
}

// What the chosen check would send: the template for this mode over the part
// of the exchange its scope allows.
function rtPairFor(run) {
  return { question: run.question, answer: run.answer, selection: rtUi.wholeAnswer ? null : run.selection };
}
function rtScope(run) { return rtWorkflow(run.workflowId).scope(rtUi.mode, rtPairFor(run)); }
// A whole-conversation task: the message it stops at, the part the user can
// edit (the conversation text, or their brief), and the full text made from it.
function rtStop(run) { const n = run.thread.messages.length; return rtUi.end > 0 && rtUi.end <= n ? rtUi.end : n; }
const rtCtxKey = (run) => (rtUi.ctx === 'brief' ? 'brief' : 'all') + ':' + rtStop(run);
function rtContext(run) {
  const mine = rtUi.edits[rtCtxKey(run)];
  if (mine != null) return mine;
  return rtUi.ctx === 'brief' ? '' : rtThreadBody(run.thread.messages, rtStop(run), rtLang());
}
const rtPartial = (run) => run.thread.coverage.start !== 'reached';
const rtNeedsAck = (run) => !!run.thread && rtUi.ctx !== 'brief' && (rtPartial(run) || run.thread.coverage.truncated > 0);
function rtBuilt(run) {
  if (run.thread) {
    return rtComposeThread({ task: rtUi.task, lang: rtLang(), sourceName: rtName(run.source.endpointId), end: rtStop(run), ctx: rtUi.ctx,
      body: rtContext(run), partial: rtPartial(run) });
  }
  return rtWorkflow(run.workflowId).request(rtPairFor(run), rtLang(), rtUi.mode === 'custom' ? rtUi.custom : '', { mode: rtUi.mode });
}
const rtOptionsNow = (run) => (run.thread ? { task: rtUi.task, ctx: rtUi.ctx, end: rtStop(run) } : { mode: rtUi.mode, scope: rtScope(run) });
const rtReturnText = (run, text) => (run.thread && rtUi.task ? rtThreadReturn(rtUi.task, text, rtLang(), rtName(run.target.endpointId))
  : rtWorkflow(run.workflowId).returnDraft(text, rtLang()));

// Which quota card speaks for an endpoint. ChatGPT chat has none.
const RT_QUOTA_OF = { 'claude-chat': 'claude-code', 'claude-code': 'claude-code', 'grok-build': 'grok-build', 'grok-build-code': 'grok-build',
  gemini: 'gemini', cursor: 'cursor', codex: 'codex' };
function rtQuota(id) {
  const row = typeof quotaViewNow === 'object' && quotaViewNow ? quotaViewNow[RT_QUOTA_OF[id]] : null;
  const pct = row ? quotaRemaining(row) : null;
  return pct == null ? null : Math.round(pct);
}

// The reviewer offered first: the one used last in Cross-check when it fits,
// otherwise the first of the same kind as the source.
// The AI offered first. A suggestion only: the others sit next to it, one
// tap away, and what the user picks stays picked for this task.
function rtSuggest(run) {
  const last = typeof crosscheckReviewer === 'string' ? crosscheckReviewer : '';
  return rtRecommend(run.source.endpointId, rtUi.task === 'code' ? 'code' : null, (a) => rtQuota(a.id), { last });
}
function rtDefaultTarget(run) { return rtSuggest(run).pick; }

function rtRefresh() {
  return rtCall('status').then((res) => {
    if (!res.ok) { rtSay(rtReason(res.reason), true); renderRoundtrip(); return; }
    rtAdopt(res.run);
    if (res.ended) rtUi.done = res.ended;
    renderRoundtrip();
    return rtCall('aside').then((a) => { rtUi.aside = a.ok ? a.tasks : []; renderRoundtrip(); });
  });
}

// Every action: one at a time, then show whatever the worker says is true now.
async function rtDo(name, args, after) {
  if (rtUi.busy || rtUi.ending) return null;
  rtUi.busy = name;
  rtSay('');
  renderRoundtrip();
  let res = await rtCall(name, args);
  // The worker may have been stopped mid-step. Ask it where things stand.
  if (!res.ok && res.reason === 'error' && res.run === undefined) {
    const now = await rtCall('status');
    if (now.ok) res = { ok: false, reason: (now.run && now.run.reasonCode) || 'error', run: now.run };
  }
  rtUi.busy = '';
  // Ended while this step was on its way: its answer belongs to no task.
  if (rtUi.ending || (rtUi.done === 'cancelled' && !rtUi.run)) { renderRoundtrip(); return res; }
  if (res.run !== undefined) rtAdopt(res.run);
  // A reason stored with the task is shown next to the buttons it concerns.
  if (!res.ok && res.reason !== 'cancelled' && !(res.run && res.run.reasonCode === res.reason)) rtSay(rtReason(res.reason), true);
  if (after) after(res);
  renderRoundtrip();
  return res;
}

async function rtLoadSources() {
  if (chrome.windows && chrome.windows.getCurrent) {
    rtUi.windowId = await new Promise((r) => chrome.windows.getCurrent((w) => r(chrome.runtime.lastError || !w ? null : w.id)));
  }
  const res = await rtCall('sources', { windowId: rtUi.windowId });
  rtUi.sources = res.ok ? res.sources : [];
  rtUi.titles = {};
  rtUi.sources.forEach((s) => { rtUi.titles[s.tabId] = s.title; });
}

async function rtReadSource() {
  const task = rtIsTask(rtUi.want) ? rtUi.want : (rtUi.want ? '' : rtUi.task);
  const args = { tabId: Number(rtUi.pick), lang: rtLang(), thread: !!task };
  if (rtUi.run) args.replaceRunId = rtUi.run.runId;
  const keep = { target: rtUi.picked ? rtUi.target : '', mode: rtUi.want && !task ? rtUi.want : rtUi.mode, custom: rtUi.custom, task };
  if (task) rtUi.want = task;
  await rtDo('start', args, (res) => { if (!res.ok && rtUi.run && rtUi.run.phase === 'preview') rtUi.stalePair = true; else rtUi.stalePair = false; });
  if (!rtUi.run || rtUi.run.phase !== 'preview') return;
  // The check and reviewer already chosen carry over to the new reading.
  if (keep.mode && rtWorkflow(rtUi.run.workflowId).modes.includes(keep.mode)) { rtUi.mode = keep.mode; rtUi.custom = keep.custom; }
  if (rtUi.run.thread && keep.task) rtUi.task = keep.task;
  if (keep.target && keep.target !== rtUi.run.source.endpointId) { rtUi.target = keep.target; rtUi.picked = true; }
  rtUi.bodyEdited = false;
  await rtChooseTarget(rtUi.target);
}

// The badge, an answer's entry or the shortcut sent the user here. A task
// that is already under way is shown as it is; otherwise read again, because
// what they pointed at may not be what was read before.
function rtArrive(want) { rtUi.arrived = true; rtUi.want = typeof want === 'string' ? want : ''; }

// Open the experiment: resume the running task, or read the current conversation.
async function rtEnter() {
  await rtRefresh();
  await rtLoadSources();
  const arrived = rtUi.arrived;
  rtUi.arrived = false;
  const here = rtUi.sources.find((s) => s.here && s.ready);
  if (rtUi.run && !(arrived && here && rtUi.run.phase === 'preview')) {
    rtUi.want = '';
    const from = rtUi.run.source;
    rtUi.pick = from.basis === 'user' ? 'manual' : String(from.tabId);
    renderRoundtrip();
    if (rtUi.run.phase === 'preview' && rtUi.target && !rtFrozen()) rtFreeze();
    return;
  }
  rtUi.pick = here ? String(here.tabId) : '';
  renderRoundtrip();
  if (here) await rtReadSource();
}

function rtSetOn(on) {
  rtUi.on = !!on;
  if (chrome.storage && chrome.storage.local) chrome.storage.local.set({ roundtripEnabled: rtUi.on });
  if (rtUi.on) { rtUi.done = null; rtEnter(); return; }
  const leave = () => { renderRoundtrip(); if (typeof captureCrosscheckSource === 'function') captureCrosscheckSource(); };
  if (rtUi.run) rtEnd().then(leave); else leave();
}

// --- Freezing the outgoing text --------------------------------------------------

// The worker holds the reviewer and text that will be used. Confirming is only
// possible while both equal what the card shows; changes made during a call are
// picked up by the next turn of the same loop, never by a second call.
let rtFreezeTimer = null;
let rtFreezing = null;
function rtFrozen() {
  const run = rtUi.run;
  return !!(run && run.phase === 'preview' && run.target && run.target.endpointId === rtUi.target && run.outbound === rtUi.body);
}
function rtFreeze() {
  clearTimeout(rtFreezeTimer);
  rtFreezeTimer = null;
  const due = () => !!(rtUi.run && rtUi.run.phase === 'preview' && rtUi.target && rtUi.body.trim() && !rtFrozen());
  // Nothing to freeze: answer now. (Starting the loop below with nothing to do
  // would finish before it is stored, and leave it looking busy for ever.)
  if (!rtFreezing && !due()) { renderRoundtrip(); return Promise.resolve(rtFrozen()); }
  if (!rtFreezing) {
    rtFreezing = (async () => {
      try {
        while (due()) {
          const res = await rtCall('prepare', Object.assign(rtAt(), { targetId: rtUi.target, body: rtUi.body, options: rtOptionsNow(rtUi.run) }));
          if (res.run !== undefined) rtAdopt(res.run);
          if (!res.ok && res.reason !== 'stale') { rtSay(rtReason(res.reason), true); break; }
        }
      } finally {
        // Whatever happened, the next change must be able to try again.
        rtFreezing = null;
      }
      renderRoundtrip();
      return rtFrozen();
    })();
  }
  return rtFreezing;
}
function rtFreezeSoon() {
  clearTimeout(rtFreezeTimer);
  rtFreezeTimer = setTimeout(rtFreeze, 250);
}

function rtBuildBody() {
  if (rtUi.run && (!rtUi.bodyEdited || rtUi.run.thread)) rtUi.body = rtBuilt(rtUi.run);
}

async function rtChooseTarget(id) {
  rtUi.target = id;
  rtBuildBody();
  rtSay('');
  if (id) await rtFreeze(); else renderRoundtrip();
}

async function rtConfirm(handoff) {
  if (rtUi.busy || !rtUi.body.trim()) return;
  if (rtUi.run && rtNeedsAck(rtUi.run) && !rtUi.ack) return;
  if (!rtFrozen() && !(await rtFreeze())) return;
  await rtDo('confirmFill', Object.assign(rtAt(), { targetId: rtUi.target, text: rtUi.body, handoff, windowId: rtUi.windowId }));
}

function rtCopy(text) {
  const ok = () => { rtSay(t('rtCopied')); renderRoundtrip(); };
  const bad = () => { rtSay(t('rtCopyFailed'), true); renderRoundtrip(); };
  try { navigator.clipboard.writeText(text).then(ok, bad); } catch (e) { bad(); }
}

// Ending a task never waits for the step that is running. It goes straight to
// the worker, and nothing else can be started until the answer is back.
async function rtEnd() {
  if (rtUi.ending) return;
  rtUi.ending = true;
  rtSay('');
  renderRoundtrip();
  const res = await rtCall('cancel', { runId: rtUi.run && rtUi.run.runId });
  rtUi.ending = false;
  if (res.ok) { rtAdopt(null); rtForgetText(); rtUi.done = 'cancelled'; rtUi.doneTab = null; } else {
    if (res.run !== undefined) rtAdopt(res.run);
    rtSay(rtReason(res.reason === 'error' ? 'cleanup_failed' : res.reason), true);
  }
  renderRoundtrip();
}

// --- Card ------------------------------------------------------------------------

function rtCounter(id, key, text, max) {
  return rtNode('p', { id, class: 'rt-label' + (text.length > max ? ' bad' : ''), text: t(key, { n: text.length, max }) });
}
function rtRecount(id, key, text, max) {
  const el = document.getElementById(id);
  if (el) { el.textContent = t(key, { n: text.length, max }); el.className = 'rt-label' + (text.length > max ? ' bad' : ''); }
}

function rtSteps(run) {
  const names = { readPair: 'rtStepRead', fill: 'rtStepFill', collectReply: 'rtStepCollect', restoreDraft: 'rtStepRestore' };
  const word = { auto: 'rtAuto', manual: 'rtManual', blocked: 'rtBlocked' };
  return rtNode('div', { class: 'rt-block' },
    rtNode('p', { class: 'rt-label', text: t('rtStepsTitle') }),
    rtNode('ol', { class: 'rt-steps' }, run.steps.map((s) => rtNode('li', {},
      rtNode('span', { text: t(names[s.step], { name: rtName(s.endpointId) || t('rtReviewer') }) }),
      rtNode('b', { class: s.status + (s.checked === false ? ' pending' : ''), text: t(s.checked === false ? 'rtToCheck' : word[s.status]) }),
      s.reason ? rtNode('i', { text: rtReason(s.reason) }) : null))),
    run.steps.some((s) => s.checked === false) ? rtNode('p', { class: 'rt-hint', id: 'rt-steps-hint', text: t('rtStepsHint') }) : null,
    rtNode('p', { class: 'rt-hint', text: t('rtYouSend') }));
}

function rtSourcePicker() {
  const run = rtUi.run;
  const options = [];
  if (!rtUi.pick) options.push(rtNode('option', { value: '', text: rtUi.sources && rtUi.sources.length ? t('rtPickSource') : t('rtNoSources') }));
  (rtUi.sources || []).forEach((s) => {
    const names = s.endpointIds.map(rtName).join(' / ');
    options.push(rtNode('option', { value: String(s.tabId), text: `${s.here ? t('rtHere') + ' · ' : ''}${names} · ${s.title || '—'}` }));
  });
  options.push(rtNode('option', { value: 'manual', text: t('rtSourceManual') }));
  const select = rtNode('select', { id: 'rt-source', on: { change: (e) => {
    rtUi.pick = e.target.value;
    rtSay('');
    if (rtUi.pick && rtUi.pick !== 'manual') rtReadSource(); else renderRoundtrip();
  } } }, options);
  select.value = rtUi.pick || '';
  return rtNode('div', { class: 'rt-block' },
    rtNode('label', { class: 'rt-label', for: 'rt-source', text: t('rtSource') }),
    rtNode('div', { class: 'rt-line' }, select,
      rtUi.pick && rtUi.pick !== 'manual' ? rtButton('rt-reread', t('rtReread'), rtReadSource, { props: { disabled: !!rtUi.busy } }) : null),
    run && run.source.basis === 'page' ? rtNode('p', { class: 'rt-hint', id: 'rt-source-id', text: rtRefLabel(run.source) }) : null);
}

function rtManualSource() {
  const m = rtUi.manual;
  const pick = rtNode('select', { id: 'rt-manual-from', on: { change: (e) => { m.endpointId = e.target.value; } } },
    rtNode('option', { value: '', text: t('rtManualFrom') }),
    rtRegistry.ids().map((id) => rtNode('option', { value: id, text: rtName(id) })));
  pick.value = m.endpointId;
  const area = (id, key, field) => [rtNode('label', { class: 'rt-label', for: id, text: t(key) }),
    rtNode('textarea', { id, rows: '3', value: m[field], on: { input: (e) => { m[field] = e.target.value; } } })];
  return rtNode('div', { class: 'rt-block' }, pick, area('rt-manual-q', 'rtQuestion', 'question'), area('rt-manual-a', 'rtAnswer', 'answer'),
    rtNode('p', { class: 'rt-hint', text: t('rtManualHint') }),
    rtButton('rt-manual-use', t('rtUsePasted'), () => {
      if (!m.endpointId) { rtSay(t('rtManualFrom'), true); renderRoundtrip(); return; }
      rtDo('start', { manual: Object.assign({}, m), replaceRunId: rtUi.run && rtUi.run.runId });
    }, { props: { disabled: !!rtUi.busy } }));
}

let rtPickTimer = null;

// Line icons, drawn as nodes (no markup strings anywhere in the card).
const RT_ICONS = {
  logic: 'M4 19h16 M6 15l4-5 4 2 6-8 M15 4h5v5', fact: 'M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M16 15l5 6 M8 10l2 2 4-4',
  bug: 'm7 6-6 6 6 6 M17 6l6 6-6 6 M14 4l-4 16', other: 'M4 4h16v12H10l-6 4z M8 9h8 M8 12h4', vs: 'M4 6h15l-4-4 M20 18H5l4 4 M4 6v5 M20 18v-5',
  custom: 'M12 20h9 M15 5l4 4 M4 16 18 2l4 4L8 20l-5 1z', go: 'M4 12h16 M14 6l6 6-6 6',
  second: 'M4 4h16v12H10l-6 4z M8 9h8 M8 12h4', cont: 'M4 12h12 M12 6l6 6-6 6 M20 5v14', code: 'm8 7-5 5 5 5 M16 7l5 5-5 5 M13 5l-2 14',
};
function rtIcon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.9'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]
    .forEach(([k, v]) => svg.setAttribute(k, v));
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', RT_ICONS[name]);
  svg.appendChild(path);
  return svg;
}

const rtFold = (id, summary, open, onToggle, ...kids) => rtNode('details', { id, class: 'rt-fold', open, on: { toggle: (e) => onToggle(e.target.open) } },
  typeof summary === 'string' ? rtNode('summary', { text: summary }) : rtNode('summary', {}, summary), ...kids);

function rtSetMode(mode) {
  const run = rtUi.run;
  const task = rtIsTask(mode) ? mode : '';
  if (task ? rtUi.task === task : (!rtUi.task && rtUi.mode === mode)) return;
  if (run && !!run.thread !== !!task) {
    // The other kind of material: read the page again, as that kind.
    rtUi.want = mode;
    rtUi.task = task;
    rtUi.drawn = '';
    if (run.source.basis === 'page') { rtUi.pick = String(run.source.tabId); rtReadSource(); }
    return;
  }
  if (task) {
    rtUi.task = task;
    if (!rtUi.picked) rtUi.target = rtDefaultTarget(run);
    rtSay(''); rtBuildBody(); rtUi.drawn = '';
    if (rtUi.target && rtUi.body.trim()) rtFreeze(); else renderRoundtrip();
    return;
  }
  rtUi.mode = mode;
  rtSay('');
  // Text the user rewrote by hand is theirs; it is replaced only when asked.
  if (!rtUi.bodyEdited) rtBuildBody();
  rtUi.drawn = '';
  rtUi.focusCustom = mode === 'custom';
  if (rtUi.target && rtUi.body.trim()) rtFreeze(); else renderRoundtrip();
}

function rtModes(run) {
  const wf = rtWorkflow(run.workflowId);
  // One list of things to ask for. An independent view is now the whole
  // conversation (Second opinion); the question-only variant is no longer offered.
  const page = run.source.basis === 'page';
  const items = ['fact', 'logic', 'bug', 'vs'].concat(page ? RT_TASKS : [], ['custom']);
  const now = run.thread ? rtUi.task : rtUi.mode;
  const grid = rtNode('div', { class: 'rt-modes', role: 'group', 'aria-label': t('rtAsk') }, items.map((m) => {
    const b = rtNode('button', { type: 'button', id: 'rt-mode-' + m, class: 'rt-mode' + (m === now ? ' on' : ''), 'aria-pressed': String(m === now),
      disabled: !!rtUi.busy, on: { click: () => rtSetMode(m) } });
    b.append(rtIcon(m), rtNode('span', { text: rtIsTask(m) ? rtTaskName(m, rtLang()) : wf.modeName(m, rtLang()) }));
    return b;
  }));
  if (run.thread) return rtNode('div', { class: 'rt-block' }, grid);
  const detail = rtUi.mode === 'custom'
    ? rtNode('textarea', { id: 'rt-custom', rows: '3', value: rtUi.custom, 'aria-label': t('rtCustomLabel'), placeholder: t('rtCustomHint'),
      on: { input: (e) => { rtUi.custom = e.target.value; if (!rtUi.bodyEdited) { rtBuildBody(); rtTypedBody(); } } } })
    : rtNode('p', { class: 'rt-modehint', id: 'rt-mode-hint', text: wf.modeInstruction(rtUi.mode, rtLang()) });
  return rtNode('div', { class: 'rt-block' }, grid, detail);
}

// Keep the count, the button and the frozen copy in step with what is typed.
function rtTypedBody() {
  const run = rtUi.run;
  if (!run) return;
  const area = document.getElementById('rt-body');
  if (area && area.value !== rtUi.body) area.value = rtUi.body;
  rtRecount('rt-body-count', 'rtBody', rtUi.body, run.limit);
  const over = rtUi.body.length > run.limit;
  const go = document.getElementById('rt-fill');
  if (go) go.disabled = over || !rtUi.body.trim() || !rtUi.target;
  const hand = document.getElementById('rt-byhand');
  if (hand) hand.disabled = !rtUi.body.trim() || !rtUi.target;
  const warn = document.getElementById('rt-long');
  if (warn) warn.hidden = !over;
  if (rtUi.body.trim()) rtFreezeSoon();
}

function rtReviewerRow(run) {
  // Every AI this could go to, in the open: the suggestion first and marked,
  // the others next to it. One tap changes the choice; nothing is opened or
  // written until the main button is pressed, and that button names the choice.
  const rec = rtSuggest(run);
  const chip = (c) => {
    const on = c.id === rtUi.target;
    const b = rtNode('button', { type: 'button', id: 'rt-to-' + c.id, class: 'rt-chip' + (on ? ' on' : '') + (c.left != null && c.left <= 10 ? ' low' : ''), 'data-id': c.id,
      'aria-pressed': String(on), title: c.id === rec.pick ? t('rtSuggestWhy_' + rec.reason) : null,
      on: { click: () => {
        if (rtUi.target === c.id) return;
        rtUi.picked = true;
        rtUi.target = c.id;
        rtUi.drawn = '';
        rtChooseTarget(c.id);
      } } },
    rtNode('span', { text: c.name }), rtNode('em', { text: c.left == null ? '—' : c.left + '%' }),
    c.id === rec.pick ? rtNode('i', { class: 'rt-tag', text: t('rtSuggested') }) : null);
    return b;
  };
  const same = rec.candidates.filter((c) => c.kind === rec.kind);
  const other = rec.candidates.filter((c) => c.kind !== rec.kind);
  const low = rtUi.target && rtQuota(rtUi.target) != null && rtQuota(rtUi.target) <= 10;
  const cross = rtUi.target && other.some((c) => c.id === rtUi.target);
  return rtNode('div', { class: 'rt-block rt-rule' },
    rtNode('b', { class: 'rt-label', id: 'rt-target-label', text: t('rtGiveTo') }),
    rtNode('div', { class: 'rt-chips', id: 'rt-target', role: 'group', 'aria-labelledby': 'rt-target-label' }, same.map(chip),
      other.length ? rtNode('span', { class: 'rt-chipsep', text: t(rec.kind === 'chat' ? 'dispatchCode' : 'dispatchChat') }) : null, other.map(chip)),
    rtNode('p', { class: 'rt-hint', id: 'rt-target-hint', text: same.length + other.length > 1 ? t('rtTargetHint') : t('rtTargetOnly') }),
    cross ? rtNode('p', { class: 'rt-hint warn', id: 'rt-cross', text: t('rtCrossKind') }) : null,
    low ? rtNode('p', { class: 'rt-hint warn', id: 'rt-low', text: t('rtQuotaLow', { name: rtName(rtUi.target) }) }) : null);
}

// --- Whole-conversation card -----------------------------------------------------

// What was seen of the conversation, said plainly: how many messages, whether
// its beginning was reached, and what could not travel.
function rtCoverage(run) {
  const cov = run.thread.coverage;
  const n = run.thread.messages.length;
  const lines = [];
  if (cov.start !== 'reached') lines.push(t('rtCov_' + (cov.why || 'unverified')));
  if (cov.truncated) lines.push(t('rtCovTruncated', { n: cov.truncated }));
  if (cov.tail) lines.push(t('rtCovTail'));
  if (cov.files) lines.push(t('rtCovFiles', { n: cov.files }));
  if (cov.later) lines.push(t('rtCovLater', { n: cov.later }));
  const out = [rtNode('p', { class: 'rt-hint', id: 'rt-range', text: t(rtUi.ctx === 'brief' ? 'rtRangeBrief' : 'rtRange', { n: rtStop(run), all: n }) })];
  if (lines.length) out.push(rtNode('ul', { class: 'rt-cov', id: 'rt-coverage' }, lines.map((text) => rtNode('li', { text }))));
  if (rtNeedsAck(run)) {
    out.push(rtNode('label', { class: 'rt-opt', id: 'rt-ack-box' },
      rtNode('input', { type: 'checkbox', id: 'rt-ack', checked: rtUi.ack ? '' : null, on: { change: (e) => { rtUi.ack = e.target.checked; rtUi.drawn = ''; renderRoundtrip(); } } }),
      rtNode('span', { text: t('rtAck', { n: rtStop(run) }) })),
    rtButton('rt-reload', t('rtReloadEarlier'), rtReadSource, { props: { disabled: !!rtUi.busy } }));
  }
  return out;
}

function rtThreadTyped(run) {
  rtBuildBody();
  const max = run.limit;
  const full = document.getElementById('rt-full-text');
  if (full) full.textContent = rtUi.body;
  rtRecount('rt-body-count', 'rtBody', rtUi.body, max);
  const over = rtUi.body.length > max;
  const blocked = over || !rtUi.body.trim() || !rtUi.target || (rtNeedsAck(run) && !rtUi.ack);
  const go = document.getElementById('rt-fill');
  if (go) go.disabled = blocked;
  const hand = document.getElementById('rt-byhand');
  if (hand) hand.disabled = !rtUi.body.trim() || !rtUi.target;
  const long = document.getElementById('rt-long-box');
  if (long) long.hidden = !over;
  if (rtUi.body.trim()) rtFreezeSoon();
}

function rtSetCtx(ctx) {
  if (rtUi.ctx === ctx) return;
  rtUi.ctx = ctx;
  rtSay('');
  rtBuildBody();
  rtUi.drawn = '';
  if (rtUi.target && rtUi.body.trim()) rtFreeze(); else renderRoundtrip();
}

function rtThreadPreview(run) {
  const out = [];
  const lang = rtLang();
  const all = run.thread.messages.length;
  const end = rtStop(run);
  const b = dispatchById(rtUi.target);
  const max = run.limit;
  const brief = rtUi.ctx === 'brief';
  const file = rtUi.ctx === 'file';
  const over = rtUi.body.length > max;
  const ready = !!(rtUi.target && run.target && run.target.endpointId === rtUi.target);
  const manual = ready && run.steps[1].status !== 'auto';
  const stopped = ready && (run.steps[1].status === 'blocked' || run.reasonCode === 'site_access_denied');
  const seg = rtNode('div', { class: 'rt-seg', role: 'group', 'aria-label': t('rtCtxLabel') },
    [['all', 'rtCtxAll'], ['brief', 'rtCtxBrief']].map(([id, key]) => rtNode('button', { type: 'button', id: 'rt-ctx-' + id, class: (brief ? 'brief' : 'all') === id ? 'on' : '',
      'aria-pressed': String((brief ? 'brief' : 'all') === id), text: t(key), on: { click: () => rtSetCtx(id) } })));
  // The message to stop at: this one or any earlier one, never a later one.
  const short = (m) => String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 44);
  const stop = rtNode('select', { id: 'rt-end', 'aria-label': t('rtThrough'), on: { change: (e) => {
    rtUi.end = Number(e.target.value) || all;
    rtSay(''); rtBuildBody(); rtUi.drawn = '';
    if (rtUi.target && rtUi.body.trim()) rtFreeze(); else renderRoundtrip();
  } } }, run.thread.messages.map((m, i) => rtNode('option', { value: String(i + 1),
    text: `#${i + 1}${i === all - 1 ? ' · ' + t('rtLatest') : ''} · ${m.role === 'user' ? rtThreadWords(lang).user : rtThreadWords(lang).assistant} · ${short(m)}` })).reverse());
  stop.value = String(end);
  const key = rtCtxKey(run);
  const edited = rtUi.edits[key] != null;
  const area = rtNode('textarea', { id: brief ? 'rt-brief' : 'rt-context', rows: brief ? '7' : '8', value: rtContext(run), 'aria-label': t(brief ? 'rtCtxBrief' : 'rtCtxAll'),
    placeholder: brief ? t('rtBriefHint') : null,
    on: { input: (e) => { const was = rtUi.edits[key] != null; rtUi.edits[key] = e.target.value; if (!was) { rtUi.drawn = ''; } rtThreadTyped(run); } } });
  out.push(rtModes(run), rtReviewerRow(run),
    rtNode('div', { class: 'rt-block rt-rule' }, seg,
      rtNode('label', { class: 'rt-field', for: 'rt-end' }, rtNode('b', { text: t('rtThrough') }), stop),
      rtCoverage(run)));
  if (file) {
    out.push(rtNode('p', { class: 'rt-callout', id: 'rt-file-note', text: t('rtFileNote', { name: b ? b.name : '' }) }),
      rtNode('div', { class: 'rt-actions' },
        rtButton('rt-file-again', t('rtFileAgain'), () => rtSaveFile(run)),
        rtButton('rt-file-off', t('rtFileOff'), () => rtSetCtx('all'))));
  } else {
    out.push(rtNode('div', { class: 'rt-block' }, area,
      brief ? rtNode('p', { class: 'rt-hint', id: 'rt-brief-note', text: t('rtBriefNote') }) : null,
      // A brief written by the earlier AI could bring later messages back in.
      // It is offered only when nothing later exists, and only as text to copy:
      // the user asks, reads the answer and pastes it here themselves.
      brief && end === all && !run.thread.coverage.later && !run.thread.coverage.tail ? rtButton('rt-brief-ask', t('rtBriefAsk', { name: rtName(run.source.endpointId) }), () => rtCopy(t('rtBriefRequest'))) : null,
      brief && !(end === all && !run.thread.coverage.later && !run.thread.coverage.tail) ? rtNode('p', { class: 'rt-hint', id: 'rt-brief-manual', text: t('rtBriefManual') }) : null,
      edited ? rtNode('p', { class: 'rt-hint', id: 'rt-edited', text: t('rtCtxEdited') }) : null,
      edited ? rtButton('rt-body-reset', t('rtBodyReset'), () => { delete rtUi.edits[key]; rtUi.drawn = ''; rtBuildBody(); if (rtUi.body.trim()) rtFreeze(); else renderRoundtrip(); }) : null));
  }
  out.push(rtFold('rt-full', rtCounter('rt-body-count', 'rtBody', rtUi.body, max), rtUi.fullOpen, (o) => { rtUi.fullOpen = o; },
    rtNode('pre', { id: 'rt-full-text', tabindex: '0', text: rtUi.body })));
  // Too long for the prompt box: said here, with the ways on. Never cut short.
  out.push(rtNode('div', { class: 'rt-warn', id: 'rt-long-box', hidden: !over || file },
    rtNode('p', { id: 'rt-long', text: t('rtThreadLong', { n: rtUi.body.length, max }) }),
    rtNode('div', { class: 'rt-actions' },
      rtButton('rt-use-file', t('rtUseFile'), () => { rtSaveFile(run); rtSetCtx('file'); }),
      rtButton('rt-copy-all', t('rtCopyAll'), () => rtCopy(rtUi.body)))));
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  out.push(rtFold('rt-source-box', t('rtSourceAndSteps'), rtUi.sourceOpen, (o) => { rtUi.sourceOpen = o; }, rtSourcePicker(),
    ready ? rtSteps(run) : null));
  const empty = !rtUi.body.trim();
  const end2 = rtNode('div', { class: 'rt-end' });
  if (b) end2.append(rtNode('p', { class: 'rt-note', text: t('rtSiteNotice', { name: b.name }) + (agentKind(b) === 'code' ? ' ' + t('rtCodeNotice') : '') }));
  if (brief && empty) end2.append(rtNode('p', { class: 'rt-hint warn', id: 'rt-brief-empty', text: t('rtBriefEmpty') }));
  if (!stopped && b) {
    if (!manual) {
      const go = rtButton('rt-fill', t(run.reasonCode ? 'rtFillAgain' : 'rtOpen', { name: b.name }), () => rtConfirm('auto'),
        { main: true, props: { disabled: over || empty || (rtNeedsAck(run) && !rtUi.ack) || !!rtUi.busy } });
      go.append(rtIcon('go'));
      end2.append(go);
    }
    end2.append(rtButton('rt-byhand', t('rtByHand'), () => rtConfirm('manual'), { main: manual, props: { disabled: empty || (rtNeedsAck(run) && !rtUi.ack) || !!rtUi.busy } }));
  }
  out.push(end2);
  return out;
}

// The conversation as a file, for the user to attach where the prompt box is
// too small. Saved by the panel's own download helper; this card uploads nothing.
function rtSaveFile(run) {
  const text = rtThreadFile({ lang: rtLang(), end: rtStop(run), sourceName: rtName(run.source.endpointId),
    body: rtUi.edits['all:' + rtStop(run)] != null ? rtUi.edits['all:' + rtStop(run)] : rtThreadBody(run.thread.messages, rtStop(run), rtLang()) });
  if (typeof downloadConversationMd === 'function') downloadConversationMd('conversation.md', text);
}

function rtScopeRow(run) {
  const scope = rtScope(run);
  const what = scope === 'question' ? t('rtScopeQuestion') : scope === 'selection' ? t('rtScopeSelection') : run.picked ? t('rtScopePicked') : t('rtScopePair');
  const from = run.source.basis === 'user' ? rtRefLabel(run.source) : t('rtFrom', { name: rtName(run.source.endpointId) });
  return rtNode('div', { class: 'rt-block' },
    rtNode('div', { class: 'rt-field' }, rtNode('span', { class: 'rt-hint', id: 'rt-source-id', text: from, title: rtRefLabel(run.source) }), rtNode('b', { id: 'rt-scope', text: what })),
    run.selection && scope === 'question' ? rtNode('p', { class: 'rt-hint warn', id: 'rt-scope-note', text: t('rtScopeIgnoresSelection') }) : null,
    run.selection && scope !== 'question' ? rtNode('button', { type: 'button', id: 'rt-scope-switch', class: 'rt-plain', text: t(rtUi.wholeAnswer ? 'rtUseSelection' : 'rtUseWhole'),
      on: { click: () => { rtUi.wholeAnswer = !rtUi.wholeAnswer; if (!rtUi.bodyEdited) rtBuildBody(); rtUi.drawn = ''; if (rtUi.target && rtUi.body.trim()) rtFreeze(); else renderRoundtrip(); } } }) : null);
}

function rtPreview(run) {
  const out = [];
  const needSource = !run || rtUi.stalePair || (rtUi.pick === 'manual' && run.source.basis !== 'user');
  const sourceBox = () => rtFold('rt-source-box', t(needSource ? 'rtSource' : 'rtSourceAndSteps'), needSource || rtUi.sourceOpen, (o) => { if (!needSource) rtUi.sourceOpen = o; },
    rtSourcePicker(), rtUi.pick === 'manual' && (!run || run.source.basis !== 'user') ? rtManualSource() : null,
    run && !needSource && rtUi.target && run.target && run.target.endpointId === rtUi.target ? rtSteps(run) : null);
  if (needSource) {
    // Nothing usable was read: say why, here, and offer the ways out.
    if (!rtUi.busy && !rtUi.note) out.push(rtNode('p', { class: 'rt-callout', id: 'rt-nosource', text: t(rtUi.sources && rtUi.sources.length ? 'rtNoSourceYet' : 'rtNoSources') }));
    out.push(sourceBox());
    return out;
  }
  if (run.thread) return rtThreadPreview(run);
  const b = dispatchById(rtUi.target);
  const max = run.limit;
  const long = rtUi.body.length > max;
  const ready = !!(rtUi.target && run.target && run.target.endpointId === rtUi.target);
  const manual = ready && run.steps[1].status !== 'auto';
  const stopped = ready && (run.steps[1].status === 'blocked' || run.reasonCode === 'site_access_denied');
  const body = rtNode('textarea', { id: 'rt-body', rows: '9', value: rtUi.body, 'aria-labelledby': 'rt-body-count',
    on: { input: (e) => { rtUi.body = e.target.value; if (!rtUi.bodyEdited) { rtUi.bodyEdited = true; rtUi.drawn = ''; } rtTypedBody(); } } });
  out.push(rtModes(run), rtReviewerRow(run), rtScopeRow(run),
    rtFold('rt-full', rtCounter('rt-body-count', 'rtBody', rtUi.body, max), rtUi.fullOpen || long, (o) => { rtUi.fullOpen = o; }, body,
      rtUi.bodyEdited ? rtNode('p', { class: 'rt-hint', id: 'rt-edited', text: t('rtEdited') }) : null,
      rtUi.bodyEdited ? rtButton('rt-body-reset', t('rtBodyReset'), () => { rtUi.bodyEdited = false; rtUi.drawn = ''; rtBuildBody(); if (rtUi.body.trim()) rtFreeze(); else renderRoundtrip(); }) : null),
    rtFold('rt-pair', t('rtShowPair'), rtUi.pairOpen, (o) => { rtUi.pairOpen = o; },
      rtText(t('rtQuestion'), run.question, 'rt-question'), rtText(t('rtAnswer'), run.answer, 'rt-answer'),
      run.selection ? rtText(t('rtSelection'), run.selection, 'rt-selection') : null),
    sourceBox(),
    rtNode('p', { id: 'rt-long', class: 'rt-warn', hidden: !long, text: t('rtTooLong', { max }) }));
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  const empty = !rtUi.body.trim();
  const end = rtNode('div', { class: 'rt-end' });
  if (b) end.append(rtNode('p', { class: 'rt-note', text: t('rtSiteNotice', { name: b.name }) + (agentKind(b) === 'code' ? ' ' + t('rtCodeNotice') : '') }));
  if (rtUi.mode === 'custom' && empty) end.append(rtNode('p', { class: 'rt-hint warn', id: 'rt-custom-empty', text: t('rtCustomEmpty') }));
  if (!stopped && b) {
    if (!manual) {
      const go = rtButton('rt-fill', t(run.reasonCode ? 'rtFillAgain' : 'rtOpen', { name: b.name }), () => rtConfirm('auto'), { main: true, props: { disabled: long || empty || !ready && !rtUi.body.trim() || !!rtUi.busy } });
      go.append(rtIcon('go'));
      end.append(go);
    }
    end.append(rtButton('rt-byhand', t('rtByHand'), () => rtConfirm('manual'), { main: manual, props: { disabled: empty || !!rtUi.busy } }));
  }
  out.push(end);
  return out;
}

function rtPasteBox(copy) {
  return rtNode('details', { id: 'rt-paste-box', class: 'rt-block', open: rtUi.pasteOpen, on: { toggle: (e) => { rtUi.pasteOpen = e.target.open; } } },
    rtNode('summary', { class: 'rt-label', text: t(copy ? 'rtDoByHand' : 'rtPasteReview') }),
    copy,
    rtNode('textarea', { id: 'rt-paste', rows: '5', value: rtUi.paste, 'aria-label': t('rtPasteReview'), on: { input: (e) => { rtUi.paste = e.target.value; } } }),
    rtNode('p', { class: 'rt-hint', text: t('rtPasteHint') }),
    rtButton('rt-paste-use', t('rtUseReview'), () => rtDo('provideReview', Object.assign(rtAt(), { text: rtUi.paste })), { props: { disabled: !!rtUi.busy } }));
}

function rtWaiting(run) {
  const name = rtName(run.target.endpointId);
  const byHand = run.target.basis === 'user';
  if (byHand && rtUi.pasteOpen === undefined) rtUi.pasteOpen = true;
  const out = [];
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  out.push(rtNode('p', { class: 'rt-hint', text: t(byHand ? 'rtWaitHand' : 'rtWaitHint', { name }) }));
  if (byHand) {
    out.push(rtNode('div', { class: 'rt-actions' },
      rtButton('rt-copy-request', t('rtCopyRequest'), () => rtCopy(run.outbound), { main: true }),
      rtButton('rt-open-entry', t('rtOpenEntry', { name }), () => rtCall('openEntry', { endpointId: run.target.endpointId }).then((r) => { if (!r.ok) { rtSay(rtReason(r.reason), true); renderRoundtrip(); } }))));
  } else {
    out.push(rtNode('div', { class: 'rt-actions' },
      rtButton('rt-go', t('rtGo', { name }), () => rtCall('focus', { which: 'target' }).then((r) => { if (!r.ok) { rtSay(rtReason('target_closed'), true); renderRoundtrip(); } })),
      rtButton('rt-collect', t(run.reasonCode ? 'rtReread' : 'rtCollect'), () => rtDo('collect', rtAt()), { main: true, props: { disabled: !!rtUi.busy } })));
  }
  out.push(rtPasteBox(byHand ? null : rtButton('rt-copy-request', t('rtCopyRequest'), () => rtCopy(run.outbound))));
  // This task only waits now. It can step aside, and comes back with its reply.
  out.push(rtNode('button', { type: 'button', id: 'rt-park', class: 'rt-plain', text: t('rtPark'), disabled: !!rtUi.busy, on: { click: () => {
    rtCall('park').then((res) => { if (res.ok) { rtAdopt(null); rtForgetText(); rtUi.done = null; rtEnter(); } else { rtSay(rtReason(res.reason), true); renderRoundtrip(); } });
  } } }));
  return out;
}

// The return draft: the points the user kept, under the template's opening
// line. Rewritten by hand, it stays as written.
function rtBackBuild(run) {
  const wf = rtWorkflow(run.workflowId);
  const parts = wf.segments(run.review);
  if (!rtUi.keep || rtUi.keep.length !== parts.length) rtUi.keep = parts.map(() => true);
  const chosen = parts.filter((_, i) => rtUi.keep[i]);
  if (!rtUi.backEdited) rtUi.back = chosen.length ? rtReturnText(run, chosen.join('\n\n')) : '';
  return parts;
}

function rtBackTyped(run) {
  const max = run.returnLimit;
  const area = document.getElementById('rt-back');
  if (area && area.value !== rtUi.back) area.value = rtUi.back;
  rtRecount('rt-back-count', 'rtBackEdit', rtUi.back, max);
  const over = rtUi.back.length > max;
  const none = !rtUi.back.trim();
  const go = document.getElementById('rt-return-fill');
  if (go) go.disabled = over || none;
  const copy = document.getElementById('rt-copy-back');
  if (copy) copy.disabled = none;
  const warn = document.getElementById('rt-long');
  if (warn) warn.hidden = !over;
}

function rtDeciding(run) {
  const a = rtName(run.source.endpointId), b = rtName(run.target.endpointId);
  const parts = rtBackBuild(run);
  const max = run.returnLimit;
  const step = run.steps[3];
  const out = [rtNode('p', { class: 'rt-hint' + (run.provenance === 'matched' ? '' : ' warn'), id: 'rt-provenance',
    text: (run.provenance === 'matched' ? t('rtFromMatched', { name: rtRefLabel(run.target) }) : t('rtFromUser')) + ' ' + t('rtNotVerified') })];
  if (parts.length > 1) {
    // The review plainly has separate points: tick the ones worth taking back.
    out.push(rtNode('div', { class: 'rt-opts', id: 'rt-review', role: 'group', 'aria-label': t('rtReviewOf') }, parts.map((text, i) => rtNode('label', { class: 'rt-opt' },
      rtNode('input', { type: 'checkbox', id: 'rt-keep-' + i, checked: rtUi.keep[i] ? '' : null, on: { change: (e) => {
        rtUi.keep[i] = e.target.checked;
        if (rtUi.backEdited) return;
        rtBackBuild(run);
        rtBackTyped(run);
      } } }),
      rtNode('span', { text })))));
    if (rtUi.backEdited) out.push(rtNode('p', { class: 'rt-hint', text: t('rtBackEditedHint') }));
  } else {
    // One piece: select the part to take back, or trim the draft below.
    out.push(rtText(`${t('rtReviewOf')} · ${b}`, run.review, 'rt-review'),
      rtNode('button', { type: 'button', id: 'rt-use-selection', class: 'rt-plain', text: t('rtBackSelection'), on: { click: () => {
        const sel = window.getSelection();
        const box = document.getElementById('rt-review');
        const text = sel && box && box.contains(sel.anchorNode) && box.contains(sel.focusNode) ? String(sel).trim() : '';
        if (!text) { rtSay(t('rtBackSelectFirst'), true); renderRoundtrip(); return; }
        rtUi.back = rtReturnText(run, text);
        rtUi.backEdited = true;
        rtUi.backOpen = true;
        rtSay('');
        rtUi.drawn = '';
        renderRoundtrip();
      } } }));
  }
  const area = rtNode('textarea', { id: 'rt-back', rows: '8', value: rtUi.back, 'aria-labelledby': 'rt-back-count', on: { input: (e) => {
    rtUi.back = e.target.value;
    rtUi.backEdited = true;
    rtBackTyped(run);
  } } });
  out.push(
    rtFold('rt-back-box', rtCounter('rt-back-count', 'rtBackEdit', rtUi.back, max), rtUi.backOpen || rtUi.back.length > max, (o) => { rtUi.backOpen = o; }, area,
      rtUi.backEdited ? rtButton('rt-back-reset', t('rtBodyReset'), () => { rtUi.backEdited = false; rtUi.drawn = ''; renderRoundtrip(); }) : null),
    rtFold('rt-pair', t('rtShowPair'), rtUi.pairOpen, (o) => { rtUi.pairOpen = o; },
      rtText(t('rtQuestion'), run.question, 'rt-question'), rtText(`${t('rtAnswer')} · ${a}`, run.answer, 'rt-answer')),
    rtNode('p', { id: 'rt-long', class: 'rt-warn', hidden: rtUi.back.length <= max, text: t('rtTooLong', { max }) }));
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  if (step.status !== 'auto') out.push(rtNode('p', { class: 'rt-warn', text: rtReason(step.reason) }));
  const none = !rtUi.back.trim();
  const end = rtNode('div', { class: 'rt-end' },
    rtNode('p', { class: 'rt-note', id: 'rt-return-to', text: t('rtReturnNote', { name: rtRefLabel(run.source) }) }),
    step.status === 'auto' ? rtButton('rt-return-fill', t('rtConfirmReturn', { name: a }), () => rtDo('returnDraft', Object.assign(rtAt(), { text: rtUi.back }), (res) => {
      if (res.ok) { rtUi.doneName = a; rtUi.doneTab = run.source.tabId; rtForgetText(); rtUi.done = 'returned'; }
    }), { main: true, props: { disabled: rtUi.back.length > max || none || !!rtUi.busy } }) : null,
    rtNode('div', { class: 'rt-actions' },
      rtButton('rt-copy-back', t('rtCopyReturn'), () => rtCopy(rtUi.back), { main: step.status !== 'auto', props: { disabled: none } }),
      rtButton('rt-keep', t('rtKeep'), () => rtDo('decide', Object.assign(rtAt(), { choice: 'keep' }), (res) => { if (res.ok) { rtForgetText(); rtUi.done = 'kept'; rtUi.doneTab = null; } }), { props: { disabled: !!rtUi.busy } })));
  out.push(end);
  return out;
}

function rtTitle(run) {
  if (rtUi.busy === 'start') return t('rtReading');
  if (!run) return t('rtAsk');
  const a = rtName(run.source.endpointId), b = run.target ? rtName(run.target.endpointId) : '';
  if (run.phase === 'preview') return rtUi.busy === 'confirmFill' ? t('rtPhaseFilling', { name: b }) : (run.thread && rtUi.task ? rtTaskName(rtUi.task, rtLang()) : t('rtAsk'));
  if (run.phase === 'filling') return t('rtPhaseFilling', { name: b });
  if (run.phase === 'returning' || rtUi.busy === 'returnDraft') return t('rtPhaseFilling', { name: a });
  if (run.phase === 'deciding') return t('rtPhaseDeciding');
  if (rtUi.busy === 'collect') return t('rtPhaseCollecting', { name: b });
  if (run.target.basis === 'user') return t('rtPhaseHand', { name: b });
  return ['fill_receipt_lost', 'editor_rejected'].includes(run.reasonCode) ? t('rtPhaseCheck', { name: b }) : t('rtPhaseWaiting', { name: b });
}

function rtDoneText() {
  return { returned: t('rtDoneReturned', { name: rtUi.doneName || '' }), kept: t('rtDoneKept'), cancelled: t('rtDoneCancelled'),
    expired: t('rtDoneExpired'), corrupt: t('rtDoneCorrupt') }[rtUi.done] || '';
}

function rtCard(run) {
  const out = [rtNode('h2', { id: 'rt-title', tabindex: '-1', text: rtUi.done && !run ? rtDoneText() : rtTitle(run) })];
  if (rtUi.done && !run) {
    // The draft is in the original chat, unsent. Offer the way back to it.
    const back = rtUi.done === 'returned' && rtUi.doneTab != null;
    if (back) out.push(rtNode('p', { class: 'rt-callout', id: 'rt-done-next', text: t('rtDoneNext', { name: rtUi.doneName || '' }) }));
    out.push(rtNode('div', { class: 'rt-actions' },
      back ? rtButton('rt-go-source', t('rtGo', { name: rtUi.doneName || '' }), () => { try { chrome.tabs.update(rtUi.doneTab, { active: true }); } catch (e) {} }, { main: true }) : null,
      rtButton('rt-again', t('rtAgain'), () => { rtUi.done = null; rtUi.doneTab = null; rtEnter(); }, { main: !back })));
    return out;
  }
  if (run && run.phase !== 'preview') out.push(rtNode('p', { class: 'rt-hint', id: 'rt-route', text: `${rtRefLabel(run.source)} → ${rtRefLabel(run.target)}` }));
  if (rtUi.note) out.push(rtNode('p', { class: rtUi.noteBad ? 'rt-warn' : 'rt-hint', id: 'rt-note', text: rtUi.note }));
  const busy = run && (run.phase === 'filling' || run.phase === 'returning');
  if (!run || run.phase === 'preview') out.push(...rtPreview(run));
  else if (run.phase === 'waiting') out.push(...rtWaiting(run));
  else if (run.phase === 'deciding') out.push(...rtDeciding(run));
  if (busy) out.push(rtNode('p', { class: 'rt-hint', text: t('rtBusyHint') }));
  if (rtUi.aside.length) {
    out.push(rtNode('div', { class: 'rt-block rt-rule', id: 'rt-aside' }, rtNode('p', { class: 'rt-label', text: t('rtAside') }),
      rtUi.aside.map((a) => rtNode('div', { class: 'rt-field' },
        rtNode('span', { class: 'rt-hint', text: `${rtName(a.sourceId)} → ${rtName(a.targetId)} · ${rtIsTask(a.task) ? rtTaskName(a.task, rtLang()) : rtWorkflow().modeName(a.task, rtLang()) || t('rtAsk')}` }),
        rtButton('rt-swap-' + a.runId.slice(0, 8), t('rtShow'), () => rtCall('swap', { runId: a.runId }).then((res) => { if (res.ok) { rtAdopt(null); rtForgetText(); rtUi.done = null; rtAdopt(res.run); } else rtSay(rtReason(res.reason), true); rtRefresh(); }),
          { props: { disabled: !!rtUi.busy || !!(run && !['waiting', 'deciding'].includes(run.phase)) } })))));
  }
  if (run) {
    const mins = Math.max(1, Math.ceil((run.expiresAt - Date.now()) / 60000));
    out.push(rtNode('div', { class: 'rt-foot' }, rtNode('span', { class: 'rt-hint', text: t('rtExpires', { n: mins }) }),
      rtButton('rt-end', t(run.phase === 'preview' || busy || rtUi.busy ? 'rtCancel' : 'rtEnd'), rtEnd, { props: { disabled: rtUi.ending } })));
  }
  return out;
}

// Called from every panel repaint, so it only touches the page when something
// the card shows has changed. Typing never triggers a redraw.
function renderRoundtrip() {
  const box = document.getElementById('crosscheck-float');
  const card = document.getElementById('rt-card');
  if (!box || !card) return;
  const run = rtUi.run;
  const on = rtPanelOn();
  box.classList.toggle('rt-on', on);
  card.hidden = !on;
  const toggle = document.getElementById('rt-enable');
  toggle.checked = on;
  toggle.disabled = !!(run && run.phase !== 'preview') || !!rtUi.busy || rtUi.ending;
  document.getElementById('rt-enable-label').textContent = t('rtToggle');
  document.getElementById('rt-enable-hint').textContent = t('rtToggleHint');
  // Past the preview the card is the task; ending it is the way out.
  document.getElementById('rt-switch').hidden = !!run && run.phase !== 'preview';
  const resume = document.getElementById('rt-resume');
  resume.hidden = !run;
  resume.textContent = run ? t('rtResume', { a: rtName(run.source.endpointId), b: run.target ? rtName(run.target.endpointId) : '…', what: rtTitle(run) }) : '';
  if (!on) { card.replaceChildren(); rtUi.drawn = ''; rtUi.phase = ''; return; }
  if (rtPickTimer) return;
  const sig = JSON.stringify([rtLang(), run && [run.runId, run.phase, run.reasonCode, run.steps, run.source, run.target], rtUi.busy, rtUi.ending, rtUi.note, rtUi.pick,
    rtUi.target, rtUi.bodyEdited, rtUi.back != null, rtUi.done, rtUi.stalePair, (rtUi.sources || []).map((s) => [s.tabId, s.title]),
    rtUi.mode, rtUi.wholeAnswer, rtUi.backEdited, !rtUi.body.trim(), run && [run.selection, run.picked, run.review],
    rtUi.task, rtUi.ctx, rtUi.end, rtUi.ack, rtUi.aside.map((a) => a.runId), run && run.thread && [run.thread.messages.length, run.thread.coverage, Object.keys(rtUi.edits), rtUi.body.length > run.limit],
    rtRegistry.ids().map(rtQuota)]);
  if (sig === rtUi.drawn) return;
  rtUi.drawn = sig;
  const active = document.activeElement;
  const held = active && card.contains(active) ? { id: active.id, from: active.selectionStart, to: active.selectionEnd } : null;
  const phase = (run ? run.runId + run.phase : '') + (rtUi.done || '') + (rtUi.back != null);
  card.replaceChildren(...rtCard(run).filter(Boolean));
  const again = held && held.id && document.getElementById(held.id);
  if (again && !again.disabled) {
    again.focus();
    if (held.from != null && again.setSelectionRange) { try { again.setSelectionRange(held.from, held.to); } catch (e) {} }
  } else if (phase !== rtUi.phase && !box.hidden && (held || rtUi.phase)) document.getElementById('rt-title').focus();
  rtUi.phase = phase;
  // Choosing "custom" is a request to type: put the caret where the typing goes.
  if (rtUi.focusCustom) { rtUi.focusCustom = false; const box = document.getElementById('rt-custom'); if (box) box.focus(); }
}

(() => {
  const toggle = document.getElementById('rt-enable');
  if (!toggle) return;
  toggle.addEventListener('change', () => rtSetOn(toggle.checked));
  document.getElementById('rt-resume').addEventListener('click', () => setCrosscheckOpen(true));
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === 'rtChanged' && !rtUi.busy && !rtUi.ending && !rtFreezeTimer && !rtFreezing) rtRefresh(); });
  chrome.storage.local.get(['roundtripEnabled'], (res) => {
    // On unless switched off: the older whole-conversation review stays one tick away.
    rtUi.on = !(res && res.roundtripEnabled === false);
    rtRefresh();
  });
})();
