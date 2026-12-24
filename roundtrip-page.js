// Page side of review-and-return. Runs in the top frame of the supported sites
// and answers the service worker only. It never clicks a send control, never
// presses Enter, never submits a form, attaches no file and stores nothing:
// what it remembers (the text it wrote, whether the user pressed send) lives in
// this document's memory and goes when the document or the task goes.

(() => {
  const topFrame = (() => { try { return window === window.top; } catch (e) { return false; } })();
  if (!topFrame || location.protocol !== 'https:' || !chrome.runtime || !chrome.runtime.onMessage) return;

  const docId = crypto.randomUUID();
  const TICK = 400;
  const seen = new Set();      // operation ids already handled: a replayed message does nothing
  const dropped = new Set();   // tasks that ended while a message was in flight
  const anchors = new Map();   // runId → what this page knows about that task
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const adapterOf = (id) => rtRegistry.adapter(id);
  const holds = (el, text) => !!el && canonicalText(rtReadText(el)) === canonicalText(text);

  function anchor(runId) {
    if (!anchors.has(runId)) anchors.set(runId, { account: rtAccountMark() });
    return anchors.get(runId);
  }
  const accountChanged = (a) => {
    const mark = rtAccountMark();
    return !!(a && a.account && mark && a.account !== mark);
  };

  // The account label never leaves this page. What does is a digest of it mixed
  // with a random value made for this task, kept with the task and deleted with
  // it: enough to tell "same account" after a reload, useless anywhere else.
  async function accountKey(salt) {
    const mark = rtAccountMark();
    if (!mark || !salt || !crypto.subtle) return '';
    try {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}\n${mark}`));
      return Array.from(new Uint8Array(bytes)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
  }

  // Is this still the document, and the account, the task was bound to? A new
  // document has to prove the account; one that cannot is not written to.
  async function bound(msg, strict) {
    const key = await accountKey(msg.salt);
    const known = !!(key && msg.accountKey);
    if (known && key !== msg.accountKey) return 'account_changed';
    if (msg.docId && msg.docId !== docId) return known || !strict ? null : 'source_reloaded';
    return accountChanged(anchors.get(msg.runId)) ? 'account_changed' : null;
  }

  // --- The user's own send --------------------------------------------------------
  // Listening starts before the text is written, so a send made the instant the
  // draft appears is seen. Only a real key press or click counts, and only
  // while the box holds exactly this task's text.
  function sendWatch(adapter, text, onSend) {
    const inBox = (target) => { const el = adapter.composer(); return !!(el && target && el.contains(target)); };
    const act = (e) => {
      if (!e.isTrusted) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      const link = path.find((n) => n && n.tagName === 'A' && n.href);
      if (link && rtRegistry.forUrl(link.href).some((r) => r.surface === 'conversation')) { onSend(false); return; }
      if (!holds(adapter.composer(), text)) return;
      if (e.type === 'keydown') {
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && inBox(e.target)) onSend(true);
        return;
      }
      const button = path.find((n) => n && (n.tagName === 'BUTTON' || (n.getAttribute && n.getAttribute('role') === 'button')));
      const send = button && (isNamedSendControl(button) || isSendLabel(sendLabelOf(button)) || button === findSendButton(adapter.composer()));
      onSend(!!send);
    };
    ['keydown', 'pointerdown', 'click'].forEach((t) => window.addEventListener(t, act, true));
    return () => ['keydown', 'pointerdown', 'click'].forEach((t) => window.removeEventListener(t, act, true));
  }

  // --- First address of the new conversation --------------------------------
  // The reviewer page starts without an address and gets one after the user
  // sends. That first address is accepted only when the user's own send action,
  // made while the box still held exactly our text, came right before it.
  function watch(a, adapter, text) {
    if (a.stop) a.stop();
    a.adapter = adapter;
    a.text = text;
    a.sentBy = false;
    a.conversationId = null;
    a.arrived = null;
    const unlisten = sendWatch(adapter, text, (sent) => { if (!a.conversationId) a.sentBy = sent; });
    const step = () => {
      if (rtBusy()) a.sawBusy = true;
      if (a.conversationId) return;
      const r = adapter.route(new URL(location.href));
      if (!r.conversationId) { a.arrived = null; return; }
      if (a.arrived !== r.conversationId) { a.arrived = r.conversationId; a.proven = a.sentBy; }
      // Some sites change the address a moment before they empty the box.
      if (a.proven && !holds(adapter.composer(), text)) a.conversationId = r.conversationId;
    };
    if (window.navigation && window.navigation.addEventListener) window.navigation.addEventListener('currententrychange', step);
    window.addEventListener('popstate', step);
    const timer = setInterval(() => { if (Date.now() > a.until) drop(a.runId); else step(); }, 700);
    a.step = step;
    a.stop = () => {
      clearInterval(timer);
      unlisten();
      if (window.navigation && window.navigation.removeEventListener) window.navigation.removeEventListener('currententrychange', step);
      window.removeEventListener('popstate', step);
      a.stop = null;
      a.step = null;
    };
  }

  function drop(runId) {
    dropped.add(runId);
    const a = anchors.get(runId);
    if (a && a.stop) a.stop();
    anchors.delete(runId);
  }

  // --- Writing a draft ----------------------------------------------------------

  // Rich editors take text through insertText; a paste is the second try, and
  // only while the box is still empty. No raw DOM write: an editor that ignores
  // both has rejected the draft. The caller focuses the box and looks at it
  // again before either of these runs.
  function write(el, text) {
    if (!el.isContentEditable) {
      const proto = Object.getPrototypeOf(el);
      const value = Object.getOwnPropertyDescriptor(proto, 'value');
      if (value && value.set) value.set.call(el, text); else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    try { document.execCommand('insertText', false, text); } catch (e) {}
  }

  // The clipboard data has to be part of the event itself: a property added
  // afterwards from a content script is invisible to the page's own editor.
  function paste(el, text) {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }

  const focused = (el) => {
    const root = el.getRootNode && el.getRootNode();
    const active = (root && root.activeElement) || document.activeElement;
    return !!active && (active === el || el.contains(active));
  };

  const permit = (msg, attempt) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'rtPermit', runId: msg.runId, operationId: msg.operationId, attempt }, (res) => {
        resolve(!chrome.runtime.lastError && !!(res && res.ok));
      });
    } catch (e) { resolve(false); }
  });

  // How many ticks a problem may last before it is the answer. Pages settle
  // while they load; a text already in the box does not.
  const GRACE = { composer_missing: 45, mode_mismatch: 25, mode_unknown: 20, environment_unverified: 15, dialog_open: 8, login_required: 8, not_blank: 8, streaming: 3 };

  // hooks.arm() runs in the instant before the first write; hooks.sent() says
  // whether the user has already sent what was written.
  async function fill(msg, check, hooks) {
    if (seen.has(msg.operationId)) return { ok: false, reason: 'duplicate', written: 'unknown' };
    seen.add(msg.operationId);
    const no = (reason, written) => ({ ok: false, reason, written: written || false });
    // The task's own end: cancelled here, or past its deadline on this clock.
    const over = () => (dropped.has(msg.runId) ? 'cancelled' : (Number.isFinite(msg.expiresAt) && Date.now() < msg.expiresAt ? null : 'expired'));
    const sent = () => !!(hooks && hooks.sent && hooks.sent());
    const counts = {};
    let last = null;
    let steady = 0;
    for (;;) {
      if (over()) return no(over());
      const look = check();
      if (look.ok) {
        steady = look.el === last ? steady + 1 : 0;
        last = look.el;
        if (steady >= 1) break;
      } else {
        counts[look.reason] = (counts[look.reason] || 0) + 1;
        steady = 0;
        if (counts[look.reason] > (msg.grace ? (GRACE[look.reason] || 2) : 0)) return no(look.reason);
      }
      await sleep(TICK);
    }
    const el = last;
    const max = el.maxLength;
    if (max > 0 && msg.text.length > max) return no('too_long');

    // One write: a permit of its own, then, with no pause in between, the
    // clock, the page, the box, the focus, the page and the box once more.
    // Focusing can make a page put an old draft back; that is why it is looked
    // at again afterwards, and why a changed box is never written to.
    const attempt = async (n, how) => {
      if (!(await permit(msg, n))) return 'cancelled';
      if (over()) return over();
      const before = check();
      if (!before.ok) return before.reason;
      if (before.el !== el) return 'composer_changed';
      el.focus();
      const after = check();
      if (!after.ok) return after.reason;
      if (after.el !== el || !focused(el)) return 'composer_changed';
      if (n === 1 && hooks && hooks.arm) hooks.arm();
      how(el, msg.text);
      return null;
    };

    let why = await attempt(1, write);
    if (why) return no(why);
    await sleep(120);
    // A second try only for an editor that ignored the first, is still the
    // same empty box, and whose user has not already sent. It needs its own
    // permit; without one the box is left as it is.
    if (!sent() && el.isConnected && el.isContentEditable && !canonicalText(rtReadText(el)) && !rtComposerFiles(el)) {
      why = await attempt(2, paste);
      if (why) return no(['cancelled', 'expired'].includes(why) ? why : 'editor_rejected', el.isConnected && !canonicalText(rtReadText(el)) ? false : 'unknown');
    }
    // An editor may accept the text and take it back a moment later.
    for (const ms of [200, 500, 700]) {
      await sleep(ms);
      if (sent()) return { ok: true, written: true, sent: true, docId, site: location.origin };
      const live = el.isConnected ? el : (hooks && hooks.find ? hooks.find() : null);
      if (!holds(live, msg.text)) return no('editor_rejected', 'unknown');
    }
    return { ok: true, written: true, docId, site: location.origin };
  }

  // --- For the badge on this page ---------------------------------------------------
  // The badge and the entry under an answer live in float.js, in this same
  // script world. They ask what the page shows and say what the user pointed
  // at; the task itself still starts from the side panel.
  const PICK_TTL_MS = 60000;
  let picked = null;
  let task = null;

  function look() {
    const out = { state: 'none', answers: [], last: null, id: null };
    for (const { id } of rtRegistry.forUrl(location.href)) {
      const adapter = adapterOf(id);
      if (!adapter || adapter.origin !== location.origin) continue;
      const p = adapter.probe();
      if (p.status !== 'auto') { if (out.state === 'none') { out.state = 'unclear'; out.reason = p.reason; } continue; }
      out.id = id;
      if (p.surface !== 'conversation') { out.state = 'blank'; return out; }
      const list = adapter.messages();
      out.answers = list.filter((m) => m.role === 'assistant' && String(m.text || '').trim()).map((m) => m.el);
      out.last = out.answers[out.answers.length - 1] || null;
      const pair = latestExchange(list);
      out.state = rtBusy() ? 'busy' : pair.ok ? 'ready' : out.answers.length ? 'unclear' : 'blank';
      if (!pair.ok) out.reason = pair.reason;
      return out;
    }
    return out;
  }

  // Text selected inside exactly one answer, or null.
  function selectionIn(answers) {
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = String(sel).trim();
    if (text.length < 2) return null;
    const el = answers.find((a) => a.contains(sel.anchorNode) && a.contains(sel.focusNode));
    return el ? { el, text } : null;
  }

  // On the reviewer's page: has the reply to this task's request arrived?
  function replyReady() {
    if (!task || task.role !== 'target' || !['waiting', 'deciding'].includes(task.phase)) return false;
    const a = anchors.get(task.runId);
    if (!a || !a.adapter || !a.text || rtBusy()) return false;
    try { return !!a.adapter.collectReply(a.text).ok; } catch (e) { return false; }
  }

  // The reply itself, for the badge to place its button under and to copy
  // when the way back is closed. Read from this page, for this page.
  function replyNode() {
    const a = task && anchors.get(task.runId);
    if (!a || !a.adapter || !a.text) return null;
    try {
      const found = replyToRequest(a.adapter.messages(), a.text);
      return found.ok ? { el: found.message.el, text: found.message.text } : null;
    } catch (e) { return null; }
  }

  // How much of a conversation this page shows, without reading its text.
  function threadInfo() {
    for (const { id } of rtRegistry.forUrl(location.href)) {
      const adapter = adapterOf(id);
      if (!adapter || adapter.origin !== location.origin || adapter.probe().status !== 'auto') continue;
      try { return Object.assign({ id, virtual: adapter.virtual }, adapter.threadInfo()); } catch (e) { return null; }
    }
    return null;
  }

  // A reply to a whole-conversation task goes back only if the conversation is
  // still what was read, from its first message. A page that keeps its
  // beginning loaded only while it is scrolled there would fail that check for
  // no reason, so when the check fails the page is taken to its top, the check
  // and the write happen there, and the caller puts the page back.
  async function topFor(adapter, msg) {
    if (!msg || !msg.thread) return null;
    const gone = () => { try { const look = adapter.restoreDraft(msg); return !!look && !look.ok && look.reason === 'source_changed'; } catch (e) { return false; } };
    // Looked at twice, a moment apart: a page lets go of what it had loaded a
    // little after it is scrolled, not at once.
    let missing = gone();
    if (!missing) { await sleep(350); missing = gone(); }
    if (!missing) return null;
    try { return await loadEarlier(adapter); } catch (e) { return null; }
  }

  // Older messages some pages only load when scrolled to. Go to the top of
  // every box the conversation sits in, as often as that brings more, and
  // hand back a way to put the page where the user had it. The caller reads
  // while the page is still at the top: some pages drop what they loaded as
  // soon as it is scrolled away again.
  async function loadEarlier(adapter) {
    if (adapter.virtual) return null;
    const head = () => { const list = adapter.messages(); return { n: list.length, el: list[0] && list[0].el }; };
    const start = head();
    if (!start.el) return null;
    // Where each box was, counted from its end: what loads above does not move that.
    const moved = [];
    for (let p = start.el.parentElement; p; p = p.parentElement) if (p.scrollTop > 0) moved.push([p, p.scrollHeight - p.scrollTop]);
    const page = document.scrollingElement;
    const y = window.scrollY > 0 && page ? page.scrollHeight - window.scrollY : 0;
    if (!moved.length && !y) return null;
    // Settled means three looks in a row with the same messages, the same
    // heights and nothing saying "loading" above the first one. Each look
    // puts every box back at its top and lets the page know it was scrolled,
    // since what loads above can push the view down again.
    let seen = '';
    let same = 0;
    for (let i = 0; i < 14 && same < 3; i++) {
      const now = head();
      const boxes = [];
      for (let p = now.el && now.el.parentElement; p; p = p.parentElement) {
        if (p.scrollTop > 0) p.scrollTop = 0;
        if (p.scrollHeight > p.clientHeight + 8) boxes.push(p);
      }
      if (window.scrollY > 0) window.scrollTo(0, 0);
      boxes.forEach((p) => { try { p.dispatchEvent(new Event('scroll', { bubbles: false })); } catch (e) {} });
      await sleep(300);
      const after = head();
      const busy = typeof rtLoadingAbove === 'function' && rtLoadingAbove(after.el);
      const mark = after.n + ':' + boxes.map((p) => p.scrollHeight).join(',');
      same = !busy && mark === seen ? same + 1 : 0;
      seen = mark;
    }
    return () => {
      moved.forEach(([p, fromEnd]) => { if (p.isConnected) p.scrollTop = Math.max(0, p.scrollHeight - fromEnd); });
      if (y && page) window.scrollTo(0, Math.max(0, page.scrollHeight - y));
    };
  }

  try {
    globalThis.rtPageApi = {
      look, selectionIn, replyReady, replyNode, threadInfo,
      task: () => task,
      pick(el, selection) { picked = el ? { el, selection: selection || '', at: Date.now() } : null; },
    };
  } catch (e) {}

  // --- Requests from the service worker --------------------------------------------

  // A message names its endpoint. This page must be that endpoint's site.
  const here = (msg) => {
    const adapter = adapterOf(msg.endpointId);
    return adapter && adapter.origin === location.origin ? adapter : null;
  };
  const elsewhere = { ok: false, reason: 'wrong_site', written: false };

  const handlers = {
    rtPing: async () => ({ ok: true, docId, origin: location.origin }),

    async rtRead(msg) {
      // What the user pointed at on this page a moment ago, used once.
      const pick = picked && Date.now() - picked.at < PICK_TTL_MS ? picked : null;
      picked = null;
      let answer = { ok: false, reason: 'not_conversation' };
      for (const { id } of rtRegistry.forUrl(location.href)) {
        if (msg.endpointId && msg.endpointId !== id) continue;
        answer = adapterOf(id).readPair(pick);
        if (answer.ok || !['mode_mismatch'].includes(answer.reason)) break;
      }
      if (!answer.ok) return answer;
      // The same reading twice, so a reply that is still growing is not frozen.
      await sleep(700);
      const again = adapterOf(answer.endpointId).readPair(pick);
      if (!again.ok) return again;
      if (again.answer !== answer.answer || again.question !== answer.question || again.conversationId !== answer.conversationId) return { ok: false, reason: 'streaming' };
      return Object.assign({ docId, salt: msg.salt || null, accountKey: await accountKey(msg.salt) }, again);
    },

    // The whole conversation of this branch, up to where the user stopped.
    async rtReadThread(msg) {
      const pick = picked && Date.now() - picked.at < PICK_TTL_MS ? picked : null;
      picked = null;
      let adapter = null;
      let answer = { ok: false, reason: 'not_conversation' };
      for (const { id } of rtRegistry.forUrl(location.href)) {
        if (msg.endpointId && msg.endpointId !== id) continue;
        adapter = adapterOf(id);
        answer = adapter.readThread(pick);
        if (answer.ok || !['mode_mismatch'].includes(answer.reason)) break;
      }
      if (!answer.ok) return answer;
      // Bring in what the page had not loaded yet, then read twice: a reply
      // that is still growing must not be frozen. Both readings happen before
      // the page goes back to where the user had it, and the conversation
      // counts as read from its start only if both say so.
      let restore = null;
      try { restore = await loadEarlier(adapter); } catch (e) { restore = null; }
      try {
        const one = adapter.readThread(pick);
        if (!one.ok) return one;
        await sleep(700);
        const two = adapter.readThread(pick);
        if (!two.ok) return two;
        if (two.marks.join() !== one.marks.join() || two.conversationId !== one.conversationId) return { ok: false, reason: 'streaming' };
        if (one.coverage.start !== 'reached' && two.coverage.start === 'reached') two.coverage = Object.assign({}, two.coverage, { start: one.coverage.start, why: one.coverage.why });
        return Object.assign({ docId, salt: msg.salt || null, accountKey: await accountKey(msg.salt) }, two);
      } finally {
        if (restore) { try { restore(); } catch (e) {} }
      }
    },

    async rtFill(msg) {
      const adapter = here(msg);
      if (!adapter) return elsewhere;
      // The worker met this document a moment ago. Another one is not it.
      if (!msg.docId || msg.docId !== docId) return { ok: false, reason: 'document_changed', written: false };
      const a = anchor(msg.runId);
      a.runId = msg.runId;
      a.until = msg.expiresAt;
      const res = await fill(Object.assign({ grace: true }, msg), () => adapter.fillDraft(true), {
        arm: () => { a.account = rtAccountMark(); watch(a, adapter, msg.text); },
        sent: () => !!a.sentBy,
        find: () => adapter.composer(),
      });
      if (dropped.has(msg.runId)) { drop(msg.runId); return res; }
      // Nothing of ours is in the box: stop listening, so a later try starts clean.
      if (res.written === false && a.stop) a.stop();
      if (res.written) Object.assign(res, { salt: msg.salt || null, accountKey: await accountKey(msg.salt) });
      return res;
    },

    async rtCollect(msg) {
      const adapter = here(msg);
      if (!adapter) return elsewhere;
      const a = anchors.get(msg.runId);
      const mine = () => {
        if (a && a.step) a.step();
        const who = adapter.identify();
        if (msg.conversationId) return who.ok && who.conversationId === msg.conversationId ? who : { ok: false, reason: 'conversation_changed' };
        if (!a || !a.step) return { ok: false, reason: 'document_changed' };
        if (!who.ok) return { ok: false, reason: holds(adapter.composer(), msg.request) ? 'not_sent' : (a.sentBy ? 'no_reply' : 'no_identity') };
        return a.conversationId === who.conversationId ? who : { ok: false, reason: 'binding_unproven' };
      };
      const first = mine();
      if (!first.ok) return first;
      const bound1 = { conversationId: first.conversationId, docId };
      const say = (r) => Object.assign({}, r.ok ? { ok: true, text: r.text } : { ok: false, reason: r.reason }, bound1);
      const other = await bound(msg, false);
      if (other) return { ok: false, reason: other };
      const one = adapter.collectReply(msg.request);
      if (!one.ok) return say(one);
      await sleep(900);
      if (dropped.has(msg.runId)) return { ok: false, reason: 'cancelled' };
      const still = mine();
      if (!still.ok) return still;
      const two = adapter.collectReply(msg.request);
      if (!two.ok) return say(two);
      if (two.text !== one.text) return say({ ok: false, reason: 'streaming' });
      // Two equal readings are not proof. Ask for a sign that it finished.
      if (!two.done && !(a && a.sawBusy)) return say({ ok: false, reason: 'completion_unverified' });
      return say(two);
    },

    async rtCheckSource(msg) {
      const adapter = here(msg);
      if (!adapter) return elsewhere;
      const other = await bound(msg, true);
      if (other) return { ok: false, reason: other };
      const back = await topFor(adapter, msg);
      try {
        const look = adapter.restoreDraft(msg);
        return look.ok ? { ok: true } : { ok: false, reason: look.reason };
      } finally { if (back) { try { back(); } catch (e) {} } }
    },

    async rtRestore(msg) {
      const adapter = here(msg);
      if (!adapter) return elsewhere;
      const other = await bound(msg, true);
      if (other) return { ok: false, reason: other, written: false };
      const a = anchors.get(msg.runId);
      let sentIt = false;
      let unlisten = null;
      const back = await topFor(adapter, msg);
      try {
        const res = await fill(msg, () => (accountChanged(a) ? { ok: false, reason: 'account_changed' } : adapter.restoreDraft(msg)), {
          arm: () => { unlisten = sendWatch(adapter, msg.text, (sent) => { sentIt = sentIt || sent; }); },
          sent: () => sentIt,
          find: () => adapter.composer(),
        });
        if (unlisten) unlisten();
        return res;
      } finally { if (back) { try { back(); } catch (e) {} } }
    },

    // Keep an account mark for the source page once the task exists.
    async rtHold(msg) { anchor(msg.runId); return { ok: true }; },
    async rtForget(msg) { drop(msg.runId); if (task && task.runId === msg.runId) task = null; return { ok: true }; },
    // Pushed by the worker when the task changes; nothing here asks for it.
    async rtState(msg) { task = msg.task && msg.task.runId ? msg.task : null; return { ok: true }; },
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const run = msg && Object.prototype.hasOwnProperty.call(handlers, msg.type) ? handlers[msg.type] : null;
    // Only this extension's own worker or pages; a tab id means a content script.
    if (!run || !sender || sender.id !== chrome.runtime.id || sender.tab) return undefined;
    Promise.resolve().then(() => run(msg)).catch(() => ({ ok: false, reason: 'page_error', written: 'unknown' }))
      .then((res) => { try { sendResponse(res); } catch (e) {} });
    return true;
  });
})();
