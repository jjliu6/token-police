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

  // --- First address of the new conversation --------------------------------
  // The reviewer page starts without an address and gets one after the user
  // sends. That first address is accepted only when the user's own send action,
  // made while the box still held exactly our text, came right before it.
  function watch(a, adapter, text) {
    a.adapter = adapter;
    a.text = text;
    a.sentBy = false;
    a.conversationId = null;
    const inBox = (target) => { const el = adapter.composer(); return !!(el && target && el.contains(target)); };
    const act = (e) => {
      if (!e.isTrusted || a.conversationId) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      const link = path.find((n) => n && n.tagName === 'A' && n.href);
      if (link && rtRegistry.forUrl(link.href).some((r) => r.surface === 'conversation')) { a.sentBy = false; return; }
      if (!holds(adapter.composer(), text)) return;
      if (e.type === 'keydown') {
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && inBox(e.target)) a.sentBy = true;
        return;
      }
      const button = path.find((n) => n && (n.tagName === 'BUTTON' || (n.getAttribute && n.getAttribute('role') === 'button')));
      const send = button && (isNamedSendControl(button) || isSendLabel(sendLabelOf(button)) || button === findSendButton(adapter.composer()));
      a.sentBy = !!send;
    };
    const step = () => {
      if (rtBusy()) a.sawBusy = true;
      if (a.conversationId) return;
      const r = adapter.route(new URL(location.href));
      if (!r.conversationId) { a.arrived = null; return; }
      if (a.arrived !== r.conversationId) { a.arrived = r.conversationId; a.proven = a.sentBy; }
      // Some sites change the address a moment before they empty the box.
      if (a.proven && !holds(adapter.composer(), text)) a.conversationId = r.conversationId;
    };
    ['keydown', 'pointerdown', 'click'].forEach((t) => window.addEventListener(t, act, true));
    if (window.navigation && window.navigation.addEventListener) window.navigation.addEventListener('currententrychange', step);
    window.addEventListener('popstate', step);
    const timer = setInterval(() => { if (Date.now() > a.until) drop(a.runId); else step(); }, 700);
    a.step = step;
    a.stop = () => {
      clearInterval(timer);
      ['keydown', 'pointerdown', 'click'].forEach((t) => window.removeEventListener(t, act, true));
      if (window.navigation && window.navigation.removeEventListener) window.navigation.removeEventListener('currententrychange', step);
      window.removeEventListener('popstate', step);
    };
  }

  function drop(runId) {
    dropped.add(runId);
    const a = anchors.get(runId);
    if (a && a.stop) a.stop();
    anchors.delete(runId);
  }

  // --- Writing a draft ----------------------------------------------------------

  // The caller has just checked, in this same task, that the box is empty.
  // Rich editors take text through insertText; a paste is the second try, and
  // only while the box is still empty. No raw DOM write: an editor that ignores
  // both has rejected the draft.
  function write(el, text) {
    el.focus();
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
    el.focus();
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }

  const permit = (msg) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'rtPermit', runId: msg.runId, operationId: msg.operationId }, (res) => {
        resolve(!chrome.runtime.lastError && !!(res && res.ok));
      });
    } catch (e) { resolve(false); }
  });

  // How many ticks a problem may last before it is the answer. Pages settle
  // while they load; a text already in the box does not.
  const GRACE = { composer_missing: 45, mode_mismatch: 25, mode_unknown: 20, environment_unverified: 15, dialog_open: 8, login_required: 8, not_blank: 8, streaming: 3 };

  async function fill(msg, check) {
    if (seen.has(msg.operationId)) return { ok: false, reason: 'duplicate', written: 'unknown' };
    seen.add(msg.operationId);
    const no = (reason, written) => ({ ok: false, reason, written: written || false });
    const counts = {};
    let last = null;
    let steady = 0;
    for (;;) {
      if (dropped.has(msg.runId)) return no('cancelled');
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
    const max = last.maxLength;
    if (max > 0 && msg.text.length > max) return no('too_long');
    if (!(await permit(msg)) || dropped.has(msg.runId)) return no('cancelled');
    // Nothing may happen between this look and the write.
    const now = check();
    if (!now.ok) return no(now.reason);
    const el = now.el;
    write(el, msg.text);
    await sleep(120);
    let live = el.isConnected ? el : findComposer();
    if (live && live.isContentEditable && !canonicalText(rtReadText(live)) && !rtComposerFiles(live)) {
      if (dropped.has(msg.runId)) return no('cancelled', 'unknown');
      paste(live, msg.text);
    }
    // An editor may accept the text and take it back a moment later.
    for (const ms of [200, 500, 700]) {
      await sleep(ms);
      live = el.isConnected ? el : findComposer();
      if (!holds(live, msg.text)) return no('editor_rejected', 'unknown');
    }
    live.focus();
    return { ok: true, written: true, docId, site: location.origin };
  }

  // --- Requests from the service worker --------------------------------------------

  const handlers = {
    rtPing: async () => ({ ok: true, docId, origin: location.origin }),

    async rtRead(msg) {
      let answer = { ok: false, reason: 'not_conversation' };
      for (const { id } of rtRegistry.forUrl(location.href)) {
        if (msg.endpointId && msg.endpointId !== id) continue;
        answer = adapterOf(id).readPair();
        if (answer.ok || !['mode_mismatch'].includes(answer.reason)) break;
      }
      if (!answer.ok) return answer;
      // The same reading twice, so a reply that is still growing is not frozen.
      await sleep(700);
      const again = adapterOf(answer.endpointId).readPair();
      if (!again.ok) return again;
      if (again.answer !== answer.answer || again.question !== answer.question || again.conversationId !== answer.conversationId) return { ok: false, reason: 'streaming' };
      return Object.assign({ docId }, again);
    },

    async rtFill(msg) {
      const adapter = adapterOf(msg.endpointId);
      const a = anchor(msg.runId);
      const res = await fill(Object.assign({ grace: true }, msg), () => adapter.fillDraft(true));
      if (dropped.has(msg.runId)) { drop(msg.runId); return res; }
      if (res.written) { a.runId = msg.runId; a.until = msg.expiresAt; a.account = rtAccountMark(); watch(a, adapter, msg.text); }
      return res;
    },

    async rtCollect(msg) {
      const adapter = adapterOf(msg.endpointId);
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
      const bound = { conversationId: first.conversationId, docId };
      const say = (r) => Object.assign({}, r.ok ? { ok: true, text: r.text } : { ok: false, reason: r.reason }, bound);
      if (accountChanged(a)) return { ok: false, reason: 'account_changed' };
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
      const look = adapterOf(msg.endpointId).restoreDraft(msg);
      return look.ok ? { ok: true } : { ok: false, reason: look.reason };
    },

    async rtRestore(msg) {
      const adapter = adapterOf(msg.endpointId);
      const a = anchors.get(msg.runId);
      return fill(msg, () => (accountChanged(a) ? { ok: false, reason: 'account_changed' } : adapter.restoreDraft(msg)));
    },

    // Keep an account mark for the source page once the task exists.
    async rtHold(msg) { anchor(msg.runId); return { ok: true }; },
    async rtForget(msg) { drop(msg.runId); return { ok: true }; },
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
