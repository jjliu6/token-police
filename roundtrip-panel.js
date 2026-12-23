// The review-and-return card inside Cross-check. One card, one task.
//
// The service worker owns the task. This file shows it, sends the user's
// choices, and keeps only what is being typed. All text from pages goes in
// through textContent or a textarea's value, never as markup.

const rtUi = {
  on: false, run: null, sources: null, pick: '', target: '', instruction: '', body: '', bodyEdited: false,
  manual: { endpointId: '', question: '', answer: '' }, paste: '', back: null,
  busy: '', ending: false, note: '', noteBad: false, done: null, windowId: null, drawn: '', phase: '', titles: {},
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
  Object.assign(rtUi, { body: '', bodyEdited: false, instruction: '', paste: '', back: null, target: '' });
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
    rtUi.target = run.target ? run.target.endpointId : '';
    rtUi.body = run.outbound || '';
    rtUi.bodyEdited = !!run.outbound && run.outbound !== rtWorkflow(run.workflowId).request(run, rtLang());
  }
  if (run.phase !== 'deciding') rtUi.back = null;
}

function rtRefresh() {
  return rtCall('status').then((res) => {
    if (!res.ok) { rtSay(rtReason(res.reason), true); renderRoundtrip(); return; }
    rtAdopt(res.run);
    if (res.ended) rtUi.done = res.ended;
    renderRoundtrip();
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
  const args = { tabId: Number(rtUi.pick), lang: rtLang() };
  if (rtUi.run) args.replaceRunId = rtUi.run.runId;
  const keep = rtUi.target;
  await rtDo('start', args, (res) => { if (!res.ok && rtUi.run && rtUi.run.phase === 'preview') rtUi.stalePair = true; else rtUi.stalePair = false; });
  if (rtUi.run && keep && keep !== rtUi.run.source.endpointId) await rtChooseTarget(keep);
}

// Open the experiment: resume the running task, or read the current conversation.
async function rtEnter() {
  await rtRefresh();
  await rtLoadSources();
  if (rtUi.run) {
    const from = rtUi.run.source;
    rtUi.pick = from.basis === 'user' ? 'manual' : String(from.tabId);
    renderRoundtrip();
    return;
  }
  const here = rtUi.sources.find((s) => s.here && s.ready);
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
  if (!rtFreezing) {
    rtFreezing = (async () => {
      while (rtUi.run && rtUi.run.phase === 'preview' && rtUi.target && !rtFrozen()) {
        const res = await rtCall('prepare', Object.assign(rtAt(), { targetId: rtUi.target, body: rtUi.body }));
        if (res.run !== undefined) rtAdopt(res.run);
        if (!res.ok && res.reason !== 'stale') { rtSay(rtReason(res.reason), true); break; }
      }
      rtFreezing = null;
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
  if (rtUi.run && !rtUi.bodyEdited) rtUi.body = rtWorkflow(rtUi.run.workflowId).request(rtUi.run, rtLang(), rtUi.instruction);
}

async function rtChooseTarget(id) {
  rtUi.target = id;
  rtBuildBody();
  rtSay('');
  if (id) await rtFreeze(); else renderRoundtrip();
}

async function rtConfirm(handoff) {
  if (rtUi.busy) return;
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
  if (res.ok) { rtAdopt(null); rtForgetText(); rtUi.done = 'cancelled'; } else {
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
function rtReviewerPicker(run) {
  let keyAt = 0;
  const select = rtNode('select', { id: 'rt-target', on: {
    keydown: () => { keyAt = Date.now(); },
    change: () => {
      rtUi.target = select.value;
      // The steps and the button below belong to the previous choice. They go at
      // once; the list itself stays, so typing a name keeps finding its entry.
      for (let n = block.nextElementSibling; n && !n.classList.contains('rt-foot');) { const next = n.nextElementSibling; n.remove(); n = next; }
      rtUi.drawn = 'choosing';
      clearTimeout(rtPickTimer);
      rtPickTimer = setTimeout(() => { rtPickTimer = null; rtChooseTarget(rtUi.target); }, Date.now() - keyAt < 1000 ? 700 : 0);
    },
  } },
    rtNode('option', { value: '', text: t('rtPickReviewer') }),
    rtReviewerGroups(run.source.endpointId).map((g) => rtNode('optgroup', { label: t(g.kind === 'chat' ? 'dispatchChat' : 'dispatchCode') },
      g.agents.map((a) => rtNode('option', { value: a.id, text: a.name })))));
  select.value = rtUi.target;
  const block = rtNode('div', { class: 'rt-block' }, rtNode('label', { class: 'rt-label', for: 'rt-target', text: t('rtReviewer') }), select);
  return block;
}

function rtPreview(run) {
  const out = [rtSourcePicker()];
  if (rtUi.pick === 'manual' && (!run || run.source.basis !== 'user')) { out.push(rtManualSource()); return out; }
  if (!run) return out;
  if (rtUi.stalePair) return out;
  if (run.source.basis === 'user') out.push(rtNode('p', { class: 'rt-hint', text: rtRefLabel(run.source) }));
  out.push(rtText(t('rtQuestion'), run.question, 'rt-question'), rtText(t('rtAnswer'), run.answer, 'rt-answer'), rtReviewerPicker(run));
  // Until the worker confirms the choice, show no steps and no button for it.
  if (!rtUi.target || !run.target || run.target.endpointId !== rtUi.target) return out;
  const b = dispatchById(rtUi.target);
  const max = run.limit;
  const long = rtUi.body.length > max;
  const manual = run.steps[1].status !== 'auto';
  const stopped = run.steps[1].status === 'blocked' || run.reasonCode === 'site_access_denied';
  const instruction = rtNode('textarea', { id: 'rt-instruction', rows: '3', value: rtUi.instruction || rtWorkflow(run.workflowId).instruction(rtLang()),
    disabled: rtUi.bodyEdited, on: { input: (e) => { rtUi.instruction = e.target.value; rtBuildBody(); rtTyped(); } } });
  const body = rtNode('textarea', { id: 'rt-body', rows: '8', value: rtUi.body, 'aria-labelledby': 'rt-body-count',
    on: { input: (e) => { rtUi.body = e.target.value; rtUi.bodyEdited = true; instruction.disabled = true; rtTyped(); } } });
  function rtTyped() {
    if (body.value !== rtUi.body) body.value = rtUi.body;
    rtRecount('rt-body-count', 'rtBody', rtUi.body, max);
    const over = rtUi.body.length > max;
    const go = document.getElementById('rt-fill');
    if (go) go.disabled = over;
    const warn = document.getElementById('rt-long');
    if (warn) warn.hidden = !over;
    rtFreezeSoon();
  }
  out.push(rtSteps(run),
    rtNode('div', { class: 'rt-block' }, rtNode('label', { class: 'rt-label', for: 'rt-instruction', text: t('rtInstruction') }), instruction),
    rtNode('details', { id: 'rt-full', class: 'rt-block', open: rtUi.fullOpen || long, on: { toggle: (e) => { rtUi.fullOpen = e.target.open; } } },
      rtNode('summary', {}, rtCounter('rt-body-count', 'rtBody', rtUi.body, max)), body,
      rtUi.bodyEdited ? rtButton('rt-body-reset', t('rtBodyReset'), () => { rtUi.bodyEdited = false; rtUi.drawn = ''; rtBuildBody(); rtFreeze(); }) : null),
    rtNode('p', { id: 'rt-long', class: 'rt-warn', hidden: !long, text: t('rtTooLong', { max }) }),
    rtNode('p', { class: 'rt-hint', text: t('rtSiteNotice', { name: b.name }) }),
    agentKind(b) === 'code' ? rtNode('p', { class: 'rt-warn', text: t('rtCodeNotice') }) : null);
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  if (stopped) return out;
  out.push(rtNode('div', { class: 'rt-actions' },
    manual ? null : rtButton('rt-fill', t(run.reasonCode ? 'rtFillAgain' : 'rtFill', { name: b.name }), () => rtConfirm('auto'), { main: true, props: { disabled: long || !!rtUi.busy } }),
    rtButton('rt-byhand', t('rtByHand'), () => rtConfirm('manual'), { main: manual, props: { disabled: !!rtUi.busy } })));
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
  return out;
}

function rtDeciding(run) {
  const a = rtName(run.source.endpointId), b = rtName(run.target.endpointId);
  const out = [rtNode('div', { class: 'rt-compare' }, rtText(`${t('rtAnswer')} · ${a}`, run.answer, 'rt-answer'), rtText(`${t('rtReviewOf')} · ${b}`, run.review, 'rt-review')),
    rtNode('p', { class: 'rt-hint' + (run.provenance === 'matched' ? '' : ' warn'), id: 'rt-provenance',
      text: (run.provenance === 'matched' ? t('rtFromMatched', { name: rtRefLabel(run.target) }) : t('rtFromUser')) + ' ' + t('rtNotVerified') })];
  if (run.reasonCode) out.push(rtNode('p', { class: 'rt-warn', id: 'rt-reason', text: rtReason(run.reasonCode) }));
  if (rtUi.back == null) {
    out.push(rtNode('div', { class: 'rt-actions' },
      rtButton('rt-return', t('rtReturn', { name: a }), () => rtDo('decide', Object.assign(rtAt(), { choice: 'return', lang: rtLang() }), (res) => { if (res.ok) rtUi.back = res.draft; }), { main: true, props: { disabled: !!rtUi.busy } }),
      rtButton('rt-keep', t('rtKeep'), () => rtDo('decide', Object.assign(rtAt(), { choice: 'keep' }), (res) => { if (res.ok) { rtForgetText(); rtUi.done = 'kept'; } }), { props: { disabled: !!rtUi.busy } })));
    return out;
  }
  const max = run.returnLimit;
  const step = run.steps[3];
  const area = rtNode('textarea', { id: 'rt-back', rows: '8', value: rtUi.back, 'aria-labelledby': 'rt-back-count', on: { input: (e) => {
    rtUi.back = e.target.value;
    rtRecount('rt-back-count', 'rtBackEdit', rtUi.back, max);
    const over = rtUi.back.length > max;
    const go = document.getElementById('rt-return-fill');
    if (go) go.disabled = over;
    document.getElementById('rt-long').hidden = !over;
  } } });
  out.push(rtNode('p', { class: 'rt-label', id: 'rt-return-to', text: t('rtReturnTo', { name: rtRefLabel(run.source) }) }),
    rtCounter('rt-back-count', 'rtBackEdit', rtUi.back, max), area,
    rtNode('p', { id: 'rt-long', class: 'rt-warn', hidden: rtUi.back.length <= max, text: t('rtTooLong', { max }) }),
    step.status === 'auto' ? null : rtNode('p', { class: 'rt-warn', text: rtReason(step.reason) }),
    rtNode('p', { class: 'rt-hint', text: t('rtSiteNotice', { name: a }) }),
    rtNode('div', { class: 'rt-actions' },
      step.status === 'auto' ? rtButton('rt-return-fill', t('rtConfirmReturn', { name: a }), () => rtDo('returnDraft', Object.assign(rtAt(), { text: rtUi.back }), (res) => {
        if (res.ok) { rtUi.doneName = a; rtForgetText(); rtUi.done = 'returned'; }
      }), { main: true, props: { disabled: rtUi.back.length > max || !!rtUi.busy } }) : null,
      rtButton('rt-copy-back', t('rtCopyReturn'), () => rtCopy(rtUi.back), { main: step.status !== 'auto' }),
      rtButton('rt-back-off', t('rtBack'), () => { rtUi.back = null; renderRoundtrip(); })));
  return out;
}

function rtTitle(run) {
  if (rtUi.busy === 'start') return t('rtReading');
  if (!run) return t('rtPhasePreview');
  const a = rtName(run.source.endpointId), b = run.target ? rtName(run.target.endpointId) : '';
  if (run.phase === 'preview') return rtUi.busy === 'confirmFill' ? t('rtPhaseFilling', { name: b }) : t('rtPhasePreview');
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
    out.push(rtNode('div', { class: 'rt-actions' }, rtButton('rt-again', t('rtAgain'), () => { rtUi.done = null; rtEnter(); }, { main: true })));
    return out;
  }
  if (run && run.phase !== 'preview') out.push(rtNode('p', { class: 'rt-hint', id: 'rt-route', text: `${rtRefLabel(run.source)} → ${rtRefLabel(run.target)}` }));
  if (rtUi.note) out.push(rtNode('p', { class: rtUi.noteBad ? 'rt-warn' : 'rt-hint', id: 'rt-note', text: rtUi.note }));
  const busy = run && (run.phase === 'filling' || run.phase === 'returning');
  if (!run || run.phase === 'preview') out.push(...rtPreview(run));
  else if (run.phase === 'waiting') out.push(...rtWaiting(run));
  else if (run.phase === 'deciding') out.push(...rtDeciding(run));
  if (busy) out.push(rtNode('p', { class: 'rt-hint', text: t('rtBusyHint') }));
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
    rtUi.target, rtUi.bodyEdited, rtUi.back != null, rtUi.done, rtUi.stalePair, (rtUi.sources || []).map((s) => [s.tabId, s.title])]);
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
}

(() => {
  const toggle = document.getElementById('rt-enable');
  if (!toggle) return;
  toggle.addEventListener('change', () => rtSetOn(toggle.checked));
  document.getElementById('rt-resume').addEventListener('click', () => setCrosscheckOpen(true));
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === 'rtChanged' && !rtUi.busy && !rtUi.ending && !rtFreezeTimer && !rtFreezing) rtRefresh(); });
  chrome.storage.local.get(['roundtripEnabled'], (res) => {
    rtUi.on = !!(res && res.roundtripEnabled);
    rtRefresh();
  });
})();
