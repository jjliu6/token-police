// Service-worker side of review-and-return: connects the generic runtime to
// chrome.storage.session, alarms and tabs, and decides who may talk to it.
//
// The task record lives under one temporary key in chrome.storage.session and
// nowhere else. There is no fallback to storage.local, no log entry and no
// notification. Panels learn that something changed, not what.

const RT_KEY = 'roundtripTask';
const RT_ALARM = 'roundtripExpire';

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
async function rtTellPages() {
  let run = null;
  try { run = await rtStore.get(); } catch (e) { return; }
  if (!run || run.ended || !run.runId) return;
  [['source', run.source], ['target', run.target]].forEach(([role, ref]) => {
    if (ref && ref.tabId != null) rtAsk(ref.tabId, { type: 'rtState', task: { runId: run.runId, role, phase: run.phase } });
  });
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

// Returns true when the reply comes later, false when the message is not ours.
function rtHandleMessage(msg, sender, sendResponse) {
  if (msg.type === 'rtPermit') {
    const tabId = sender && sender.tab && sender.frameId === 0 ? sender.tab.id : null;
    const from = sender ? { url: sender.url || '', origin: sender.origin || '', documentId: sender.documentId || null } : null;
    rtRuntime.permit({ runId: msg.runId, operationId: msg.operationId, attempt: msg.attempt, tabId, sender: from }).then(sendResponse);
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
  if (!RT_CALLS.includes(msg.call)) { sendResponse({ ok: false, reason: 'error' }); return false; }
  rtRuntime[msg.call](args).then((res) => {
    if (res.ok && msg.call === 'start' && res.run && res.run.source.tabId != null) rtAsk(res.run.source.tabId, { type: 'rtHold', runId: res.run.runId });
    sendResponse(res);
  });
  return true;
}

function rtHandleAlarm(alarm) {
  if (!alarm || alarm.name !== RT_ALARM) return null;
  return rtRuntime.sweep();
}
