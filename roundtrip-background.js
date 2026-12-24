// Service-worker side of review-and-return: connects the generic runtime to
// chrome.storage.session, alarms and tabs, and decides who may talk to it.
//
// The task record lives under one temporary key in chrome.storage.session and
// nowhere else. There is no fallback to storage.local, no log entry and no
// notification. Panels learn that something changed, not what.

const RT_KEY = 'roundtripTask';
const RT_ALARM = 'roundtripExpire';
// Tasks set aside while they wait for a reply, so another can start. Same
// temporary area, same deadline, a handful at most.
const RT_PARKED_KEY = 'roundtripParked';
const RT_PARKED_ALARM = 'roundtripParkedExpire';
const RT_PARKED_MAX = 4;

function rtTabs(method, ...args) {
  return new Promise((resolve) => {
    try {
      chrome.tabs[method](...args, (res) => resolve(chrome.runtime.lastError ? null : (res === undefined ? true : res)));
    } catch (e) { resolve(null); }
  });
}

const rtStore = {
  area() {
    const area = chrome.storage && chrome.storage.session;
    if (!area) throw new Error('storage_unavailable');
    return area;
  },
  call(method, arg) {
    return new Promise((resolve, reject) => {
      rtStore.area()[method](arg, (res) => {
        if (chrome.runtime.lastError) reject(new Error('storage_failed')); else resolve(res);
      });
    });
  },
  async get() {
    const res = await rtStore.call('get', [RT_KEY]);
    return res && res[RT_KEY] !== undefined ? res[RT_KEY] : null;
  },
  async set(run) {
    await rtStore.call('set', { [RT_KEY]: run });
    if (chrome.alarms) chrome.alarms.create(RT_ALARM, { when: run.expiresAt });
  },
  // Removed means looked up again and gone.
  async remove() {
    await rtStore.call('remove', RT_KEY);
    if (await rtStore.get() != null) throw new Error('cleanup_failed');
    if (chrome.alarms) chrome.alarms.clear(RT_ALARM, () => void chrome.runtime.lastError);
  },
};

// Has the user, or an administrator, taken this site away from the extension?
function rtSiteAllowed(origin) {
  return new Promise((resolve) => {
    if (!chrome.permissions || !chrome.permissions.contains) return resolve(true);
    try {
      chrome.permissions.contains({ origins: [origin + '/*'] }, (yes) => resolve(chrome.runtime.lastError ? false : !!yes));
    } catch (e) { resolve(false); }
  });
}

const rtPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rtAsk(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (res) => resolve(chrome.runtime.lastError ? null : res || null));
    } catch (e) { resolve(null); }
  });
}

const rtRouteOf = (id, url) => {
  const adapter = rtRegistry.adapter(id);
  try {
    const u = new URL(url || '');
    return adapter && u.origin === adapter.origin ? adapter.route(u) : { surface: 'other', conversationId: null };
  } catch (e) { return { surface: 'other', conversationId: null }; }
};

const rtPort = {
  async probe(id) {
    const adapter = rtRegistry.adapter(id);
    if (!adapter) return { status: 'manual', reason: 'no_adapter' };
    return (await rtSiteAllowed(adapter.origin)) ? { status: 'auto', reason: null } : { status: 'blocked', reason: 'site_access_denied' };
  },

  async readPair(tabId, endpointId) {
    const tab = await rtTabs('get', Number(tabId));
    if (!tab) return { ok: false, reason: 'source_closed' };
    const options = rtRegistry.forUrl(tab.url || '');
    if (!options.length) return { ok: false, reason: 'not_supported' };
    if (options.every((o) => o.surface === 'restricted')) return { ok: false, reason: 'restricted_page', status: 'blocked' };
    const gate = await rtPort.probe(options[0].id);
    if (gate.status === 'blocked') return { ok: false, reason: gate.reason, status: 'blocked' };
    return (await rtAsk(tab.id, { type: 'rtRead', endpointId, salt: crypto.randomUUID() })) || { ok: false, reason: 'page_not_ready' };
  },

  async readThread(tabId, endpointId) {
    const tab = await rtTabs('get', Number(tabId));
    if (!tab) return { ok: false, reason: 'source_closed' };
    const options = rtRegistry.forUrl(tab.url || '');
    if (!options.length) return { ok: false, reason: 'not_supported' };
    if (options.every((o) => o.surface === 'restricted')) return { ok: false, reason: 'restricted_page', status: 'blocked' };
    const gate = await rtPort.probe(options[0].id);
    if (gate.status === 'blocked') return { ok: false, reason: gate.reason, status: 'blocked' };
    return (await rtAsk(tab.id, { type: 'rtReadThread', endpointId, salt: crypto.randomUUID() })) || { ok: false, reason: 'page_not_ready' };
  },

  // Open the reviewer's clean entry page, or go back to the one opened for this
  // task if an earlier attempt stopped before writing anything.
  async openClean(id, opts) {
    const gate = await rtPort.probe(id);
    if (gate.status !== 'auto') return { ok: false, reason: gate.reason, status: gate.status };
    const { url } = rtRegistry.adapter(id).openClean();
    let tab = opts.tabId != null ? await rtTabs('get', opts.tabId) : null;
    if (tab && rtRouteOf(id, tab.url).surface === 'blank') await rtTabs('update', tab.id, { active: true });
    else {
      const make = { url, active: true };
      if (Number.isFinite(opts.windowId)) make.windowId = opts.windowId;
      tab = await rtTabs('create', make);
    }
    if (!tab || tab.id == null) return { ok: false, reason: 'target_closed' };
    for (let i = 0; i < 36; i++) {
      const hello = await rtAsk(tab.id, { type: 'rtPing' });
      if (hello && hello.origin === rtRegistry.adapter(id).origin) return { ok: true, tabId: tab.id, docId: hello.docId || null };
      await rtPause(400);
      const now = await rtTabs('get', tab.id);
      if (!now) return { ok: false, reason: 'target_closed' };
      // Sent to another site, normally its sign-in page.
      if (now.status === 'complete' && now.url && new URL(now.url).origin !== rtRegistry.adapter(id).origin) return { ok: false, reason: 'login_required', tabId: tab.id };
    }
    return { ok: false, reason: 'page_not_ready' };
  },

  async fillDraft(id, tabId, job) {
    // The tab may have gone somewhere else since it answered. Look again; the
    // page itself refuses a document or a site other than the one greeted.
    const tab = await rtTabs('get', tabId);
    if (!tab) return { ok: false, reason: 'target_closed', written: false };
    if (rtRouteOf(id, tab.url).surface !== 'blank') return { ok: false, reason: 'not_blank', written: false };
    const res = await rtAsk(tabId, Object.assign({ type: 'rtFill', endpointId: id, salt: crypto.randomUUID() }, job));
    return res || { ok: false, reason: 'receipt_lost', written: 'unknown' };
  },

  async collectReply(id, tabId, job) {
    const tab = await rtTabs('get', tabId);
    if (!tab) return { ok: false, reason: 'target_closed' };
    if (rtRouteOf(id, tab.url).surface === 'other') return { ok: false, reason: 'conversation_changed' };
    return (await rtAsk(tabId, Object.assign({ type: 'rtCollect', endpointId: id }, job))) || { ok: false, reason: 'page_not_ready' };
  },

  // Look first, bring the original conversation to the front, look again and
  // write. No other tab is ever considered.
  async restoreDraft(id, tabId, job) {
    const no = (reason) => ({ ok: false, reason, written: false });
    const tab = tabId == null ? null : await rtTabs('get', tabId);
    if (!tab) return no('source_closed');
    const r = rtRouteOf(id, tab.url);
    if (r.surface !== 'conversation' || r.conversationId !== job.conversationId) return no('source_moved');
    const ask = Object.assign({ endpointId: id }, job);
    const look = await rtAsk(tabId, Object.assign({}, ask, { type: 'rtCheckSource', text: undefined }));
    if (!look) return no('page_not_ready');
    if (!look.ok) return no(look.reason);
    await focusDispatchTab(tabId, null);
    return (await rtAsk(tabId, Object.assign({}, ask, { type: 'rtRestore' }))) || { ok: false, reason: 'receipt_lost', written: 'unknown' };
  },

  forget(tabId, runId) { rtAsk(tabId, { type: 'rtForget', runId }); },

  // Asked for every write permit. `sender` is what the browser itself reports
  // about the page that is asking; the page's own claims are not used. Returns
  // a reason to refuse, or null.
  attest(id, want, sender) {
    const adapter = rtRegistry.adapter(id);
    if (!adapter || !sender || !sender.url) return 'wrong_site';
    let u = null;
    try { u = new URL(sender.url); } catch (e) { return 'wrong_site'; }
    if (u.origin !== adapter.origin || (sender.origin && sender.origin !== adapter.origin)) return 'wrong_site';
    const r = adapter.route(u);
    if (want.leg === 'fill') return r.surface === 'blank' ? null : 'not_blank';
    return r.surface === 'conversation' && r.conversationId === want.conversationId ? null : 'source_moved';
  },
};

// Tell the two pages of a task where it stands, so the badge on each can
// offer the next step. Sent when the task changes; pages never ask. Carries the
// task id, the page's role and the phase, and no text.
// Which task, which role, which step, and the two endpoint ids: enough for a
// button that says where the reply goes. Still no text.
function rtTellRun(run) {
  if (!run || run.ended || !run.runId) return;
  const kind = (run.options && (run.options.task || run.options.mode)) || 'check';
  [['source', run.source], ['target', run.target]].forEach(([role, ref]) => {
    if (ref && ref.tabId != null) rtAsk(ref.tabId, { type: 'rtState', task: { runId: run.runId, role, phase: run.phase, kind,
      sourceId: run.source.endpointId, targetId: run.target ? run.target.endpointId : null } });
  });
}
async function rtTellPages() {
  let run = null;
  try { run = await rtStore.get(); } catch (e) { return; }
  rtTellRun(run);
  (await rtParked()).forEach(rtTellRun);
}

// --- Tasks set aside ---------------------------------------------------------------
async function rtParked() {
  let list = [];
  try { const res = await rtStore.call('get', [RT_PARKED_KEY]); list = (res && res[RT_PARKED_KEY]) || []; } catch (e) { return []; }
  const live = list.filter((r) => rtValidRun(r) && Date.now() < r.expiresAt);
  if (live.length !== list.length) {
    list.filter((r) => !live.includes(r)).forEach((r) => [r && r.source, r && r.target].forEach((ref) => { if (ref && ref.tabId != null) rtPort.forget(ref.tabId, r.runId); }));
    await rtParkedSave(live);
  }
  return live;
}
async function rtParkedSave(list) {
  try {
    if (list.length) await rtStore.call('set', { [RT_PARKED_KEY]: list }); else await rtStore.call('remove', RT_PARKED_KEY);
    if (chrome.alarms) {
      if (list.length) chrome.alarms.create(RT_PARKED_ALARM, { when: Math.min(...list.map((r) => r.expiresAt)) });
      else chrome.alarms.clear(RT_PARKED_ALARM, () => void chrome.runtime.lastError);
    }
    return true;
  } catch (e) { return false; }
}
// Full means full: no task that is already waiting is pushed out to make
// room. `spare` allows one more for the moment two tasks change places.
async function rtParkAdd(run, spare) {
  const list = (await rtParked()).filter((r) => r.runId !== run.runId);
  if (list.length >= RT_PARKED_MAX + (spare ? 1 : 0)) return false;
  list.push(run);
  return rtParkedSave(list);
}
// A waiting task is looked up first and only taken off the list once it is
// safely in front again: a step that fails in between must not lose it.
async function rtParkFind(pick) {
  return (await rtParked()).find(pick) || null;
}
async function rtParkDrop(runId) {
  const list = await rtParked();
  if (!list.some((r) => r.runId === runId)) return true;
  return rtParkedSave(list.filter((r) => r.runId !== runId));
}

const rtRuntime = createRoundtripRuntime({
  store: rtStore, registry: rtRegistry, port: rtPort,
  workflow: rtWorkflow, limitFor: rtRegistry.limit,
  newId: () => crypto.randomUUID(),
  onChange() {
    try { chrome.runtime.sendMessage({ type: 'rtChanged' }, () => void chrome.runtime.lastError); } catch (e) {}
    rtTellPages();
  },
});

// Open conversations the user could pick as the source. Address and title only;
// no page is read until the user chooses it.
async function rtSources(windowId) {
  const tabs = (await rtTabs('query', {})) || [];
  return tabs.map((tab) => {
    const options = rtRegistry.forUrl(tab.url || '');
    const here = !!tab.active && tab.windowId === windowId;
    if (!options.length || (!here && !options.some((o) => o.surface === 'conversation'))) return null;
    return { tabId: tab.id, endpointIds: options.map((o) => o.id), title: String(tab.title || '').slice(0, 80), here,
      ready: options.some((o) => o.surface === 'conversation') };
  }).filter(Boolean).sort((a, b) => Number(b.here) - Number(a.here));
}

// Only the side panel may drive a task. Web pages and content scripts report a
// different sender address and are ignored.
function rtFromPanel(sender) {
  return !!sender && sender.id === chrome.runtime.id && !!sender.url
    && sender.url.split(/[?#]/)[0] === chrome.runtime.getURL('popup.html');
}

const RT_CALLS = ['status', 'start', 'prepare', 'confirmFill', 'collect', 'provideReview', 'decide', 'returnDraft', 'cancel'];

// What happened, for the local activity view: which task, between which two
// endpoints, and how far it got. Ids and counts only, written by whoever
// loaded this file; nothing is noted when no one is listening.
let rtSeen = null;
function rtNote(stage, run) {
  const r = run || rtSeen;
  if (!r || !r.runId || typeof tpActivity !== 'function') return;
  try {
    tpActivity('ask_' + stage, { task: (r.options && (r.options.task || r.options.mode)) || 'check', source: r.source.endpointId,
      reviewer: r.target ? r.target.endpointId : '', stage, eid: r.runId + ':' + stage,
      messages: r.thread ? ((r.options && r.options.end) || r.thread.messages.length) : 2, chars: r.outbound ? r.outbound.length : 0 });
  } catch (e) {}
}
function rtAfter(call, res) {
  if (res && res.run) rtSeen = res.run;
  if (!res || !res.ok) return;
  if (call === 'confirmFill') rtNote(res.manual ? 'byhand' : 'prefilled', res.run);
  else if (call === 'collect' || call === 'provideReview') rtNote('reply', res.run);
  else if (call === 'returnDraft' && res.ended === 'returned') rtNote('returned', null);
}

// Start a task; one that is only waiting for its reply steps aside for it.
async function rtStart(args) {
  let res = await rtRuntime.start(args);
  if (!res.ok && res.reason === 'task_active' && res.run && args.takeOver) {
    if (res.run.phase === 'preview') res = await rtRuntime.start(Object.assign({}, args, { replaceRunId: res.run.runId }));
    else {
      const set = await rtRuntime.park();
      if (set.ok && await rtParkAdd(set.parked)) {
        res = await rtRuntime.start(args);
        // The new task did not start: the one that stepped aside comes back in front.
        if (!res.ok && !(await rtRuntime.active())) {
          const back = await rtRuntime.adopt({ parked: set.parked });
          if (back.ok) await rtParkDrop(set.parked.runId);
        }
      } else if (set.ok) {
        // No room to wait aside: the task in front stays there, and says why.
        const back = await rtRuntime.adopt({ parked: set.parked });
        res = { ok: false, reason: 'aside_full', run: back.ok ? back.run : res.run };
      }
    }
  }
  if (res.ok && res.run && res.run.source.tabId != null) rtAsk(res.run.source.tabId, { type: 'rtHold', runId: res.run.runId });
  return res;
}

// --- Asked from the badge on a page ------------------------------------------------
// The page's own script may ask for two things, and supplies no text for
// either: start a task about the tab it sits in, and bring the reply in its
// tab back. The worker reads the pages itself, through the same steps and
// checks as the panel. A web page cannot send these; only this extension's
// script in the top frame of a supported site can.
function rtFromPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.tab || sender.tab.id == null || sender.frameId !== 0) return false;
  return rtRegistry.forUrl(sender.url || '').length > 0;
}
const rtLangOf = (raw) => (['en', 'zh', 'fr'].includes(raw) ? raw : 'en');
const rtNameOf = (id) => { const a = dispatchById(id); return a ? a.name : ''; };

async function rtQuick(msg, sender) {
  const lang = rtLangOf(msg.lang);
  const wf = rtWorkflow();
  const task = rtIsTask(msg.task) ? msg.task : null;
  const mode = !task && wf.modes.includes(msg.mode) && msg.mode !== 'custom' ? msg.mode : null;
  if (!task && !mode) return { ok: false, reason: 'error' };
  if (!rtRegistry.has(msg.targetId)) return { ok: false, reason: 'unknown_endpoint' };
  let res = await rtStart({ tabId: sender.tab.id, thread: !!task, takeOver: true });
  if (!res.ok) return { ok: false, reason: res.reason };
  let run = res.run;
  const drop = async (reason) => { await rtRuntime.cancel({ runId: run.runId }); return { ok: false, reason }; };
  // The side panel takes over a task that needs a decision the badge has no room for.
  const hand = (reason) => ({ ok: false, reason, panel: true });
  if (msg.targetId === run.source.endpointId) return drop('same_endpoint');
  let body, options;
  if (task) {
    const cov = run.thread.coverage;
    const end = run.thread.messages.length;
    options = { task, ctx: 'all', end };
    // What was loaded is not known to be everything: the user says so first.
    if ((cov.start !== 'reached' || cov.truncated) && !msg.ack) return hand('coverage_unverified');
    body = rtComposeThread({ task, lang, sourceName: rtNameOf(run.source.endpointId), end, ctx: 'all',
      body: rtThreadBody(run.thread.messages, end, lang), partial: cov.start !== 'reached' });
    if (body.length > rtRegistry.limit(msg.targetId, 'thread')) return hand('too_long');
  } else {
    const pair = { question: run.question, answer: run.answer, selection: run.selection };
    body = wf.request(pair, lang, '', { mode });
    options = { mode, scope: wf.scope(mode, pair) };
  }
  res = await rtRuntime.prepare({ runId: run.runId, revision: run.revision, targetId: msg.targetId, body, options });
  if (!res.ok) return hand(res.reason);
  run = res.run;
  res = await rtRuntime.confirmFill({ runId: run.runId, revision: run.revision, targetId: msg.targetId, text: body, handoff: 'auto', windowId: sender.tab.windowId });
  rtAfter('confirmFill', res);
  return res.ok ? { ok: true } : hand(res.reason);
}

async function rtBringBack(msg, sender) {
  const tabId = sender.tab.id;
  const now = await rtRuntime.status();
  let active = now.ok ? now.run : null;
  let aside = null;
  if (!active || !active.target || active.target.tabId !== tabId) {
    const mine = await rtParkFind((r) => r.target && r.target.tabId === tabId);
    if (!mine) return { ok: false, reason: 'no_task' };
    if (active) {
      const set = await rtRuntime.park();
      if (!set.ok) return { ok: false, reason: 'in_progress' };
      aside = set.parked;
    }
    const took = await rtRuntime.adopt({ parked: mine });
    if (!took.ok) {
      // Nothing was taken off the list, so the waiting task is still there. The
      // one that stepped aside goes back in front, or waits on the list too.
      if (aside) { const back = await rtRuntime.adopt({ parked: aside }); if (!back.ok) await rtParkAdd(aside, true); }
      return { ok: false, reason: took.reason };
    }
    await rtParkDrop(mine.runId);
    active = took.run;
  }
  rtSeen = active;
  const had = !!active.review;
  const res = await rtRuntime.bringBack({ tabId, lang: rtLangOf(msg.lang), name: rtNameOf(active.target.endpointId) });
  if (res && res.run) rtSeen = res.run;
  if (!had && (res.ok || (res.run && res.run.review))) rtNote('reply', rtSeen);
  if (res.ok) rtNote('returned', null);
  // The task that stepped aside comes back once this one is done; if this one
  // stopped, it stays in front so its reply can be copied by hand.
  if (aside) {
    const back = res.ok ? await rtRuntime.adopt({ parked: aside }) : null;
    if (!back || !back.ok) await rtParkAdd(aside, true);
  }
  if (res.ok && res.sourceTabId != null) await focusDispatchTab(res.sourceTabId, null);
  return { ok: !!res.ok, reason: res.ok ? null : res.reason, sourceId: active.source.endpointId };
}

// Returns true when the reply comes later, false when the message is not ours.
function rtHandleMessage(msg, sender, sendResponse) {
  if (msg.type === 'rtPermit') {
    const tabId = sender && sender.tab && sender.frameId === 0 ? sender.tab.id : null;
    const from = sender ? { url: sender.url || '', origin: sender.origin || '', documentId: sender.documentId || null } : null;
    rtRuntime.permit({ runId: msg.runId, operationId: msg.operationId, attempt: msg.attempt, tabId, sender: from }).then(sendResponse);
    return true;
  }
  if (msg.type === 'rtQuick' || msg.type === 'rtBringBack') {
    if (!rtFromPage(sender)) { sendResponse({ ok: false, reason: 'forbidden' }); return false; }
    (msg.type === 'rtQuick' ? rtQuick(msg, sender) : rtBringBack(msg, sender))
      .catch(() => ({ ok: false, reason: 'error' })).then(sendResponse);
    return true;
  }
  if (msg.type !== 'roundtrip') return false;
  if (!rtFromPanel(sender)) { sendResponse({ ok: false, reason: 'forbidden' }); return false; }
  const args = msg.args || {};
  if (msg.call === 'sources') { rtSources(args.windowId).then((list) => sendResponse({ ok: true, sources: list })); return true; }
  if (msg.call === 'focus') {
    rtRuntime.status().then(({ run }) => {
      const ref = run && (args.which === 'source' ? run.source : run.target);
      return ref && ref.tabId != null ? focusDispatchTab(ref.tabId, null) : false;
    }).then((ok) => sendResponse({ ok: !!ok, reason: ok ? null : 'target_closed' }));
    return true;
  }
  // By hand: open the empty entry page. The text stays with the user.
  if (msg.call === 'openEntry') {
    rtPort.probe(args.endpointId).then(async (gate) => {
      const adapter = rtRegistry.adapter(args.endpointId);
      if (!adapter || gate.status !== 'auto') return { ok: false, reason: gate.reason || 'no_adapter' };
      return { ok: !!(await rtTabs('create', { url: adapter.openClean().url, active: true })) };
    }).then(sendResponse);
    return true;
  }
  // Tasks waiting aside: which ones (ids and names only), set this one aside, bring that one forward.
  if (msg.call === 'aside') {
    rtParked().then((list) => sendResponse({ ok: true, tasks: list.map((r) => ({ runId: r.runId, sourceId: r.source.endpointId,
      targetId: r.target ? r.target.endpointId : null, task: (r.options && (r.options.task || r.options.mode)) || 'check', expiresAt: r.expiresAt })) }));
    return true;
  }
  if (msg.call === 'park') {
    rtRuntime.park().then(async (set) => {
      if (!set.ok) return set;
      if (await rtParkAdd(set.parked)) { rtTellPages(); return { ok: true, run: null }; }
      const back = await rtRuntime.adopt({ parked: set.parked });
      return { ok: false, reason: 'aside_full', run: back.ok ? back.run : undefined };
    }).then(sendResponse);
    return true;
  }
  if (msg.call === 'swap') {
    (async () => {
      const mine = await rtParkFind((r) => r.runId === args.runId);
      if (!mine) return { ok: false, reason: 'no_task' };
      const set = await rtRuntime.park();
      if (!set.ok && set.reason !== 'no_task') return set;
      // The one in front waits on the list before the other comes forward, and
      // the other leaves the list only once it is in front.
      if (set.ok && !(await rtParkAdd(set.parked, true))) return rtRuntime.adopt({ parked: set.parked });
      const took = await rtRuntime.adopt({ parked: mine });
      if (took.ok) { await rtParkDrop(mine.runId); return took; }
      if (set.ok) { const back = await rtRuntime.adopt({ parked: set.parked }); if (back.ok) { await rtParkDrop(set.parked.runId); return { ok: false, reason: took.reason, run: back.run }; } }
      return took;
    })().then(sendResponse);
    return true;
  }
  if (!RT_CALLS.includes(msg.call)) { sendResponse({ ok: false, reason: 'error' }); return false; }
  (msg.call === 'start' ? rtStart(args) : rtRuntime[msg.call](args)).then((res) => {
    rtAfter(msg.call, res);
    sendResponse(res);
  });
  return true;
}

function rtHandleAlarm(alarm) {
  if (alarm && alarm.name === RT_PARKED_ALARM) return rtParked();
  if (!alarm || alarm.name !== RT_ALARM) return null;
  return rtRuntime.sweep();
}
