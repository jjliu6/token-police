// Endpoint adapters for review-and-return. The only place that knows hosts,
// routes, page structure, editors and "the reply is finished" signals.
//
// One adapter per dispatch target id. Each exposes the same seven abilities:
//   probe, identify, readPair, openClean, fillDraft, collectReply, restoreDraft
// and every one of them can answer "automatic", "by hand" or "blocked" with a
// reason. A ninth endpoint needs an entry in DISPATCH_TARGETS and one
// rtRegisterAdapter() call; the runtime does not change.
//
// Classic script. The service worker and the panel use the registry and the
// route rules; the page functions only run inside a content script, next to
// conversation-adapters.js, review.js and content.js, whose extractors,
// composer lookup and mode helpers they reuse.
//
// Selectors come from the code already in this repository plus synthetic
// pages. When a page does not match, the step reports a reason and the user
// takes over; nothing is guessed.

const RT_ADAPTERS = Object.create(null);
const RT_ABILITIES = ['probe', 'identify', 'readPair', 'openClean', 'fillDraft', 'collectReply', 'restoreDraft'];

function rtRegisterAdapter(adapter) {
  RT_ADAPTERS[adapter.id] = adapter;
  return adapter;
}

const rtRegistry = {
  ids: () => DISPATCH_TARGETS.filter(canDispatch).map((a) => a.id),
  has: (id) => rtRegistry.ids().includes(id),
  adapter: (id) => RT_ADAPTERS[id] || null,
  ability(id, name) {
    const adapter = RT_ADAPTERS[id];
    const raw = adapter && adapter.abilities && adapter.abilities[name];
    if (!raw) return { status: 'manual', reason: adapter ? 'ability_missing' : 'no_adapter' };
    return typeof raw === 'string' ? { status: raw, reason: null } : raw;
  },
  // A whole conversation has its own, larger limit than a single exchange.
  limit: (id, kind) => (kind === 'thread' ? rtThreadLimit : rtDraftLimit)(RT_ADAPTERS[id] && RT_ADAPTERS[id].maxChars),
  // Which endpoints could a page at this address belong to? Grok's two modes
  // share one address, so there can be more than one answer.
  forUrl(url) {
    let u = null;
    try { u = new URL(url); } catch (e) { return []; }
    return rtRegistry.ids().map((id) => ({ id, adapter: RT_ADAPTERS[id] }))
      .filter((x) => x.adapter && x.adapter.origin === u.origin)
      .map((x) => Object.assign({ id: x.id }, x.adapter.route(u)))
      .filter((r) => r.surface !== 'other');
  },
};

// Reviewer choices for a source: same kind first, the other kind visible too.
// Quota plays no part here, and an endpoint without a quota card is listed.
function rtReviewerGroups(sourceId) {
  const kind = agentKind(dispatchById(sourceId));
  const rest = rtRegistry.ids().filter((id) => id !== sourceId).map(dispatchById);
  const same = rest.filter((a) => agentKind(a) === kind);
  const cross = rest.filter((a) => agentKind(a) !== kind);
  return [{ kind, agents: same }, { kind: kind === 'chat' ? 'code' : 'chat', agents: cross }];
}

// Which AI to offer first, and the others to show next to it. A pure
// function: it reads what it is given and decides nothing for the user.
//   want: 'chat' | 'code' | null (same kind as the source)
//   left(agent): remaining percent, or null when unknown, stale or untracked
// A known quota only ranks candidates that fit; unknown is never treated as
// zero or as plenty, and the highest number is not called the best fit.
function rtRecommend(sourceId, want, left, opts) {
  const groups = rtReviewerGroups(sourceId);
  const kind = want || groups[0].kind;
  const all = groups.flatMap((g) => g.agents).map((a) => {
    const pct = typeof left === 'function' ? left(a) : null;
    return { id: a.id, name: a.name, kind: agentKind(a), left: Number.isFinite(pct) ? Math.round(pct) : null };
  });
  const fits = all.filter((c) => c.kind === kind);
  const known = fits.filter((c) => c.left != null && c.left > 0);
  const last = opts && opts.last;
  let pick = null, reason = 'none';
  if (known.length) { pick = known.reduce((best, c) => (c.left > best.left ? c : best)); reason = 'most_quota'; }
  else if (fits.some((c) => c.id === last)) { pick = fits.find((c) => c.id === last); reason = 'last_used'; }
  else if (fits.length) { pick = fits[0]; reason = 'no_quota_data'; }
  else if (all.length) { pick = all[0]; reason = 'other_kind'; }
  return { candidates: fits.concat(all.filter((c) => c.kind !== kind)), pick: pick ? pick.id : '', reason, kind, asOf: (opts && opts.now) || Date.now(), validMs: 5 * 60000 };
}

// --- Page reading ------------------------------------------------------------

const RT_CONTROLS = 'button, [role="button"], [role="toolbar"], [role="menu"], script, style, noscript, template, svg,'
  + ' [hidden], [inert], .sr-only, .visually-hidden, .cdk-visually-hidden, .thinking-container, .katex-html, [data-slate-placeholder]';
const RT_BODIES = '[data-user-message-bubble], [data-markdown-text-style="assistant-message"], [data-response-markdown],'
  + ' [data-bubble-text], .response-content-markdown, .markdown, .standard-markdown, .progressive-markdown, .query-text,'
  + ' message-content, .whitespace-pre-wrap';

function rtMatches(el, sel) {
  try { return !!(el && el.matches && el.matches(sel)); } catch (e) { return false; }
}

function rtShown(el) {
  return !!(el && el.getClientRects && el.getClientRects().length && composerVisible(el));
}

// Text as a person reads it: paragraphs and line breaks kept, list numbers and
// bullets kept, buttons and screen-reader labels left out.
function rtReadText(root, fence) {
  let out = '';
  const gap = (n) => {
    if (!out) return;
    const have = out.length - out.replace(/\n+$/, '').length;
    if (have < n) out = out.replace(/[ \t]+$/, '') + '\n'.repeat(n - have);
  };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      if (pre) { out += node.nodeValue; return; }
      const s = node.nodeValue.replace(/\s+/g, ' ');
      out += /(^|\s)$/.test(out) ? s.replace(/^ /, '') : s;
      return;
    }
    if (node.nodeType !== 1 || rtMatches(node, RT_CONTROLS)) return;
    const css = getComputedStyle(node);
    if (css.display === 'none' || css.visibility === 'hidden') return;
    const tag = node.tagName.toUpperCase();
    if (tag === 'BR') { out += '\n'; return; }
    // Formulas are drawn twice; their source is kept once.
    if (tag === 'MATH') { const tex = node.querySelector('annotation'); if (tex) { out += '$' + tex.textContent.trim() + '$'; return; } }
    if (tag === 'TEXTAREA') { out += node.value; return; }
    // A whole conversation keeps its code blocks marked as code.
    if (fence && tag === 'PRE') {
      const code = node.querySelector('code') || node;
      const lang = ((code.className || '').match(/language-([\w+#-]+)/) || [])[1] || '';
      gap(2); out += '```' + lang + '\n' + code.textContent.replace(/\n+$/, '') + '\n```'; gap(2);
      return;
    }
    const keep = /^(pre|break-spaces)/.test(css.whiteSpace);
    const block = !/^(inline|contents|none|ruby|table-cell)/.test(css.display);
    const wide = /^(P|H[1-6]|PRE|UL|OL|BLOCKQUOTE|TABLE|HR)$/.test(tag);
    if (block) gap(wide ? 2 : 1);
    if (tag === 'LI') {
      const list = node.parentElement;
      const ordered = list && list.tagName === 'OL';
      const items = list ? Array.from(list.children).filter((c) => c.tagName === 'LI') : [node];
      out += ordered ? ((Number(list.getAttribute('start')) || 1) + items.indexOf(node)) + '. ' : '- ';
    }
    if ((tag === 'TD' || tag === 'TH') && node.previousElementSibling) out += ' | ';
    const from = out.length;
    (node.shadowRoot || node).childNodes.forEach((c) => {
      // A paragraph directly inside a list item stays on the item's line.
      if (tag === 'LI' && c.nodeType === 1 && c.tagName === 'P' && out.length === from) { c.childNodes.forEach((x) => walk(x, keep)); return; }
      walk(c, keep);
    });
    if (block) gap(wide ? 2 : 1);
  };
  walk(root, /^(pre|break-spaces)/.test(getComputedStyle(root).whiteSpace));
  return out.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function rtMessageText(el, fence) {
  if (rtMatches(el, RT_BODIES)) return rtReadText(el, fence);
  const bodies = outermost(qsa(el, RT_BODIES).filter((b) => !b.closest(RT_CONTROLS)));
  return bodies.length ? bodies.map((b) => rtReadText(b, fence)).filter(Boolean).join('\n\n') : rtReadText(el, fence);
}

// The box around one message: everything above it that belongs to no other
// message and does not hold the prompt box. Files and "Copy" sit here.
function rtTurnBox(el, others, composer) {
  let box = el;
  for (let p = el.parentElement; p && p !== document.body && p.tagName !== 'MAIN'; p = p.parentElement) {
    if (composer && p.contains(composer)) break;
    if (others.some((o) => o !== el && p.contains(o))) break;
    box = p;
  }
  return box;
}

// Files, images and embeds that the text does not contain. "profile-…" is not a
// file, so test ids are compared by word.
const RT_FILE_SEL = '[data-testid], [class*="file-preview"], [class*="attachment"], uploader-file-preview, a[download]';
const RT_FILE_NAME = /^[^\n]{1,120}\.(pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|rtf|png|jpe?g|webp|gif|svg|heic|zip|py|js|ts|json|html|ipynb|mp3|wav|mp4|mov)\b/i;
function rtFileNode(n) {
  if (!rtShown(n) || /^(INPUT|LABEL)$/.test(n.tagName)) return false;
  const id = n.getAttribute('data-testid') || '';
  return rtMatches(n, RT_FILE_SEL.replace('[data-testid], ', '')) || /(^|[-_\s])(file|attachment)([-_\s]|$)/i.test(id);
}
function rtUnread(box) {
  if (qsa(box, 'canvas, video, audio, iframe, object, embed').some(rtShown)) return true;
  if (qsa(box, RT_FILE_SEL).some((n) => rtFileNode(n) && !n.closest('pre, code'))) return true;
  if (qsa(box, 'button, figure, [role="group"], [role="button"]').some((n) => rtShown(n) && !n.closest(RT_BODIES)
    && RT_FILE_NAME.test((n.getAttribute('aria-label') || n.textContent || '').trim()))) return true;
  return qsa(box, 'img').some((img) => {
    const r = img.getBoundingClientRect();
    return (r.width >= 56 && r.height >= 56) || RT_FILE_NAME.test(img.getAttribute('alt') || '');
  });
}

const RT_MORE = /^(show more|see more|read more|view more|continue(?: generating| response)?|展开|展开全文|显示更多|查看更多|继续生成|继续|afficher plus|voir plus|continuer(?: la génération)?)$/i;
function rtTruncated(box) {
  return qsa(box, 'button, [role="button"], summary').some((b) =>
    rtShown(b) && !b.closest('pre, .thinking-container') && RT_MORE.test((b.innerText || b.textContent || '').trim()));
}

function rtMessages(spec, composer) {
  const raw = extractMessagesFor({ sourceAgent: spec.id }, document).filter((m) => m.el && m.el.getClientRects().length);
  const els = raw.map((m) => m.el);
  return raw.map((m) => {
    const box = rtTurnBox(m.el, els, composer);
    return { role: m.role, text: rtMessageText(m.el), unread: rtUnread(box), truncated: rtTruncated(box), el: m.el, box };
  });
}

// The same messages as a whole conversation needs them: code blocks fenced,
// the names of files that are shown but cannot travel, and links whose
// address the visible text does not already contain.
function rtThreadMessages(spec, composer) {
  return rtMessages(spec, composer).map((m) => {
    const text = rtMessageText(m.el, true);
    const files = m.unread ? collectAttachments(m.box) : [];
    const links = collectHrefs(m.el).filter((href) => /^https?:/i.test(href) && !text.includes(href));
    return { role: m.role, text, files, links, unread: m.unread, truncated: m.truncated, el: m.el, box: m.box };
  });
}

// Is the first message here really the first of the conversation? Only signs
// that it is not can be seen: a control that loads earlier messages, a list
// scrolled away from its top, or a page known to drop messages as it scrolls.
// 'reached' means no such sign was found; it is not proof.
const RT_EARLIER = /^(load|show|view|see) (earlier|older|previous|more) (messages|history)|^(load|show) (earlier|older|more)$|加载更早|显示更早|查看更早|更早的消息|加载更多|messages précédents|messages plus anciens|charger plus/i;
// Something that says "loading" sitting above the first message: a progress
// bar, a busy region, a spinner. Earlier messages may be on their way.
const RT_LOADING = '[role="progressbar"], [aria-busy="true"], mat-progress-spinner, mat-spinner, [class*="spinner" i], [class*="skeleton" i]';
function rtLoadingAbove(first) {
  if (!first) return false;
  const top = first.getBoundingClientRect().top;
  let box = first.parentElement;
  for (let p = first.parentElement; p && p !== document.body; p = p.parentElement) { box = p; if (p.scrollHeight > p.clientHeight + 8 && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) break; }
  return qsa(box || document, RT_LOADING).some((el) => {
    if (!rtShown(el) || el.contains(first) || first.contains(el) || el.closest(RT_BODIES)) return false;
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.height < 240 && r.bottom <= top + 4;
  });
}

function rtThreadStart(spec, list) {
  if (spec.virtual) return { start: 'unverified', why: 'virtual_list' };
  if (qsa(document, 'button, [role="button"], a').some((b) => rtShown(b) && !b.closest(RT_BODIES) && RT_EARLIER.test((b.innerText || b.textContent || '').trim()))) return { start: 'unverified', why: 'more_available' };
  const first = list[0] && list[0].el;
  if (!first) return { start: 'reached', why: null };
  if (rtLoadingAbove(first)) return { start: 'unverified', why: 'more_available' };
  const away = { start: 'unverified', why: 'not_at_top' };
  // Every box the first message sits in has to be at its own top, the page
  // included: one of them scrolled is enough for something to be above it.
  for (let p = first.parentElement; p; p = p.parentElement) if (p.scrollTop > 8) return away;
  const page = document.scrollingElement;
  if ((page && page.scrollTop > 8) || window.scrollY > 8) return away;
  // And with everything at its top, the first message is on screen.
  const r = first.getBoundingClientRect();
  if (r.bottom <= 0 || r.top >= window.innerHeight) return away;
  return { start: 'reached', why: null };
}

// Generation still running somewhere on the page.
const RT_STOP = /^(stop|停止|arrêter|interrompre)/i;
const RT_NOT_STOP = /dictat|record|listen|voice|audio|shar|录音|听写|语音|朗读|分享|enregistr/i;
function rtBusy() {
  if (qsa(document, '[data-is-streaming="true"], .result-streaming, [data-testid="stop-button"], [data-testid*="stop-generat" i],'
    + ' [data-testid="assistant-message"][aria-busy="true"], message-content[aria-busy="true"], button.stop').some(rtShown)) return true;
  return qsa(document, 'button, [role="button"]').some((b) => {
    const label = `${b.getAttribute('aria-label') || ''}`.trim() || (b.textContent || '').trim();
    return label.length < 40 && RT_STOP.test(label) && !RT_NOT_STOP.test(label) && !b.closest('nav, aside') && rtShown(b);
  });
}

// A positive "this reply is complete" mark: the reply's own action row (copy,
// rate, regenerate), outside its text so a code block's Copy does not count,
// or an explicit not-streaming flag. Absence of a stop button is not enough.
const RT_DONE = /copy|复制|copier|good response|bad response|thumb|regenerat|retry|重新生成|重试|有用|réessayer|régénérer|share|分享/i;
function rtReplyDone(message) {
  const flag = message.el.closest('[data-is-streaming]') || qs(message.el, '[data-is-streaming]');
  if (flag && flag.getAttribute('data-is-streaming') === 'false') return true;
  return qsa(message.box, 'button, [role="button"]').some((b) => {
    if (!rtShown(b) || b.closest('pre, code') || b.closest(RT_BODIES)) return false;
    const label = ['aria-label', 'data-testid', 'title', 'mattooltip'].map((k) => b.getAttribute(k) || '').join(' ') + ' ' + (b.textContent || '');
    return RT_DONE.test(label);
  });
}

function rtModalOpen() {
  return qsa(document, 'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"], [role="dialog"][data-state="open"]').some(rtShown);
}

function rtLoginWall() {
  return qsa(document, 'input[type="password"], [data-testid="login-button"], [data-testid="login-with-google"], input[type="email"][autocomplete*="username"]').some(rtShown);
}

// Files already sitting in the prompt box.
function rtComposerFiles(composer) {
  let scope = composer.closest('form');
  if (!scope) { scope = composer; for (let i = 0; i < 4 && scope.parentElement && scope.parentElement !== document.body && scope.parentElement.tagName !== 'MAIN'; i++) scope = scope.parentElement; }
  if (qsa(scope, 'img[src^="blob:"], button[aria-label*="remove file" i], button[aria-label*="移除文件"]').some(rtShown)) return true;
  // "Attach a file" is a button in every prompt box; a file is not.
  return qsa(scope, RT_FILE_SEL).some((n) => n.tagName !== 'BUTTON' && !n.closest('button') && rtFileNode(n));
}

// A hint that the page now belongs to somebody else. The label stays inside
// this page's memory; only "changed" is ever reported.
function rtAccountMark() {
  const el = qsa(document, '[data-testid="user-menu-button"], [data-testid="accounts-profile-button"], [data-testid="profile-button"],'
    + ' a[aria-label*="Google Account" i], a[aria-label*="Google 账号"], a[aria-label*="Compte Google" i], [data-testid*="account-menu" i]')[0];
  return el ? canonicalText(el.getAttribute('aria-label') || el.textContent).slice(0, 200) : '';
}

// --- The prompt box ---------------------------------------------------------------
// Size proves nothing: a notes field or a code editor can be larger than the
// chat box. The prompt box is the only editor on the page, or the only one
// that shares its own form (or nearest enclosing block) with a send control.
// Anything less clear is left to the user.

// (The selectors live in content.js, which only pages load: look them up late.)
const rtSendSel = () => SEND_LABELLED + ',' + SEND_HOOK + ',button[type="submit"]';
function rtIsSendControl(b) {
  const id = b.getAttribute('data-testid') || '';
  if (/stop|feedback|resend|dictat|voice/i.test(id)) return false;
  if (/send-button|composer-send/i.test(id) || /(^|\s)send-button(\s|$)/.test(typeof b.className === 'string' ? b.className : '')) return true;
  if (isSendLabel(sendLabelOf(b))) return true;
  return b.getAttribute('type') === 'submit' && !/feedback|report|resend/i.test(sendLabelOf(b));
}

// The part of the page that belongs to one editor and to no other.
function rtComposerScope(el, all) {
  const form = el.closest('form');
  if (form) return all.some((o) => o !== el && form.contains(o)) ? null : form;
  let scope = el;
  for (let i = 0; i < 6; i++) {
    const up = scope.parentElement;
    if (!up || up === document.body || up.tagName === 'MAIN' || all.some((o) => o !== el && up.contains(o))) break;
    scope = up;
  }
  return scope;
}

function rtComposerPick(spec) {
  const messages = rtMessages(spec, null).map((m) => m.el);
  let all = composerCandidates().filter((el) => !messages.some((m) => m.contains(el)));
  // A wrapper and the editor inside it are one box.
  all = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
  if (!all.length) return { el: null, reason: 'composer_missing' };
  if (all.length === 1) return { el: all[0], reason: null };
  const own = all.filter((el) => {
    const scope = rtComposerScope(el, all);
    return !!scope && qsa(scope, rtSendSel()).some((b) => rtShown(b) && rtIsSendControl(b));
  });
  return own.length === 1 ? { el: own[0], reason: null } : { el: null, reason: 'composer_ambiguous' };
}

// --- Adapter factory -----------------------------------------------------------

function rtSiteAdapter(spec) {
  const adapter = {
    id: spec.id,
    origin: spec.origin,
    virtual: !!spec.virtual,
    maxChars: spec.maxChars,
    route: spec.route,
    abilities: Object.assign(Object.fromEntries(RT_ABILITIES.map((a) => [a, 'auto'])), spec.abilities),

    // Is this page usable at all, and is it really this endpoint?
    probe() {
      // A message meant for another site must find nothing to do here.
      if (location.origin !== spec.origin) return { status: 'blocked', reason: 'wrong_site' };
      const r = spec.route(new URL(location.href));
      if (r.surface === 'restricted') return { status: 'blocked', reason: 'restricted_page' };
      if (r.surface === 'other') return { status: 'manual', reason: 'not_conversation' };
      if (rtLoginWall()) return { status: 'manual', reason: 'login_required' };
      if (spec.mode) {
        const m = spec.mode();
        if (m === 'unknown') return { status: 'manual', reason: 'mode_unknown' };
        if (m !== spec.wants) return { status: 'manual', reason: 'mode_mismatch' };
      }
      if (rtModalOpen()) return { status: 'manual', reason: 'dialog_open' };
      return { status: 'auto', reason: null, surface: r.surface };
    },

    // Stable reference for a saved conversation. No id, no automatic return.
    identify() {
      if (location.origin !== spec.origin) return { ok: false, reason: 'wrong_site' };
      const r = spec.route(new URL(location.href));
      if (r.surface !== 'conversation' || !r.conversationId) return { ok: false, reason: r.surface === 'restricted' ? 'restricted_page' : 'no_identity' };
      return { ok: true, endpointId: spec.id, site: spec.origin, conversationId: r.conversationId };
    },

    pick: () => rtComposerPick(spec),
    composer: () => rtComposerPick(spec).el,

    messages: () => rtMessages(spec, rtComposerPick(spec).el),
    busy: rtBusy,

    // `pick` is the answer the user pointed at ({ el }), with the part of it
    // they selected ({ selection }) if any. Without it: the last exchange.
    readPair(pick) {
      const p = adapter.probe();
      if (p.status !== 'auto') return { ok: false, reason: p.reason, status: p.status };
      const who = adapter.identify();
      if (!who.ok) return who;
      const list = adapter.messages();
      const el = pick && pick.el;
      if (el && !el.isConnected) return { ok: false, reason: 'source_changed' };
      const pair = el ? exchangeOf(list, (m) => m.el === el || m.el.contains(el) || el.contains(m.el)) : latestExchange(list);
      // An older answer is finished even while a newer one is being written.
      if (rtBusy() && (!el || !pair.ok || pair.last)) return { ok: false, reason: 'streaming' };
      if (!pair.ok) return pair;
      const out = Object.assign({ question: pair.question, answer: pair.answer }, who);
      if (el) out.picked = true;
      const selection = pick && typeof pick.selection === 'string' ? pick.selection.trim() : '';
      if (selection) {
        // Only text that really is inside that one answer.
        if (!canonicalText(pair.answer).includes(canonicalText(selection))) return { ok: false, reason: 'selection_unclear' };
        out.selection = selection;
      }
      return out;
    },

    // The conversation of this branch from its first loaded message to the
    // one the user stopped at, that one included. `pick` is the answer they
    // pointed at; without it the last message that is complete. Messages
    // after the stop are not read at all, so they cannot leave the page.
    readThread(pick) {
      const p = adapter.probe();
      if (p.status !== 'auto') return { ok: false, reason: p.reason, status: p.status };
      const who = adapter.identify();
      if (!who.ok) return who;
      const list = rtThreadMessages(spec, rtComposerPick(spec).el);
      if (!list.length) return { ok: false, reason: 'empty' };
      const busy = rtBusy();
      const el = pick && pick.el;
      let last = list.length - 1;
      let tail = false;
      if (el) {
        if (!el.isConnected) return { ok: false, reason: 'source_changed' };
        const at = list.findIndex((m) => m.el === el || m.el.contains(el) || el.contains(m.el));
        if (at < 0) return { ok: false, reason: 'source_changed' };
        // An answer that is still being written is not a place to stop.
        if (busy && at === last && list[at].role === 'assistant') return { ok: false, reason: 'streaming' };
        last = at;
      } else if (busy && list[last].role === 'assistant') { last -= 1; tail = true; }
      if (last < 0) return { ok: false, reason: 'streaming' };
      const upto = list.slice(0, last + 1);
      const messages = upto.map((m) => {
        const out = { role: m.role, text: m.text };
        if (m.files.length) out.files = m.files;
        if (m.links.length) out.links = m.links;
        return out;
      });
      if (!messages.some((m) => String(m.text || '').trim())) return { ok: false, reason: 'empty' };
      const start = rtThreadStart(spec, list);
      return Object.assign({ messages, marks: rtThreadMarks(messages), anchored: !!el,
        coverage: { start: start.start, why: start.why, tail, later: list.length - 1 - last - (tail ? 1 : 0),
          truncated: upto.filter((m) => m.truncated).length, files: upto.filter((m) => m.unread).length } }, who);
    },

    // For the badge: how many finished messages this page shows right now.
    threadInfo() {
      const list = rtMessages(spec, null);
      const busy = rtBusy();
      const n = busy && list.length && list[list.length - 1].role === 'assistant' ? list.length - 1 : list.length;
      const at = list.length ? rtThreadStart(spec, list) : { start: 'reached', why: null };
      return { count: Math.max(0, n), start: at.start, why: at.why };
    },

    // The clean entry address. It never carries the text.
    openClean: () => ({ url: spec.entry }),

    // May a draft go in here? `blank` is a new conversation, otherwise an
    // existing one. Looking only: nothing on the page is clicked, focused or
    // changed, however often this is asked. Writing is the page script's job.
    fillDraft(blank) {
      const p = adapter.probe();
      if (p.status !== 'auto') return { ok: false, reason: p.reason, status: p.status };
      if (blank && (p.surface !== 'blank' || adapter.messages().length)) return { ok: false, reason: 'not_blank' };
      const picked = adapter.pick();
      const el = picked.el;
      if (!el) return { ok: false, reason: picked.reason };
      if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') return { ok: false, reason: 'composer_missing' };
      if (canonicalText(rtReadText(el))) return { ok: false, reason: 'composer_not_empty' };
      if (rtComposerFiles(el)) return { ok: false, reason: 'composer_has_attachment' };
      if (blank && spec.ready) { const reason = spec.ready(el); if (reason) return { ok: false, reason }; }
      return { ok: true, el };
    },

    // The complete reply to one request on this page, or why not.
    collectReply(request) {
      const p = adapter.probe();
      if (p.status !== 'auto') return { ok: false, reason: p.reason, status: p.status };
      const found = replyToRequest(adapter.messages(), request);
      if (rtBusy() && (found.ok || found.reason === 'no_reply')) return { ok: false, reason: 'streaming' };
      if (!found.ok) return found;
      return { ok: true, text: found.message.text, done: rtReplyDone(found.message) };
    },

    // Is this still the conversation, and is its last exchange still the one
    // that was reviewed?
    restoreDraft(expected) {
      const p = adapter.probe();
      if (p.status !== 'auto') return { ok: false, reason: p.reason, status: p.status };
      const who = adapter.identify();
      if (!who.ok || who.conversationId !== expected.conversationId) return { ok: false, reason: 'source_moved' };
      if (rtBusy()) return { ok: false, reason: 'streaming' };
      // A whole-conversation task: every message up to the stop must still be
      // there, in order, unchanged. Later messages do not matter.
      if (expected.thread) {
        const marks = rtThreadMarks(rtThreadMessages(spec, null).slice(0, expected.thread.end).map((m) => ({ role: m.role, text: m.text })));
        if (marks.length !== expected.thread.end || marks[marks.length - 1] !== expected.thread.mark) return { ok: false, reason: 'source_changed' };
        return adapter.fillDraft(false);
      }
      const list = adapter.messages();
      const same = (pair) => pair.ok && sameText(pair.question, expected.pair.question) && sameText(pair.answer, expected.pair.answer);
      let found = same(latestExchange(list));
      // An answer the user pointed at may no longer be the last one. It must
      // still be there, once, with the same question in front of it.
      if (!found && expected.pair.picked) {
        const hits = list.filter((m) => m.role === 'assistant' && sameText(m.text, expected.pair.answer));
        found = hits.length === 1 && same(exchangeOf(list, (m) => m === hits[0]));
      }
      if (!found) return { ok: false, reason: 'source_changed' };
      return adapter.fillDraft(false);
    },
  };
  return rtRegisterAdapter(adapter);
}

// --- Routes ----------------------------------------------------------------------

const RT_OTHER = { surface: 'other', conversationId: null };
const RT_BLANK = { surface: 'blank', conversationId: null };
const RT_RESTRICTED = { surface: 'restricted', conversationId: null };
const rtTalk = (id) => ({ surface: 'conversation', conversationId: id });

function rtChatGptRoute(u) {
  const p = u.pathname;
  if (/^\/(auth|login|signup|api|backend-api|settings|admin|account|pricing|payments)(\/|$)/.test(p) || /^#settings/i.test(u.hash)) return RT_RESTRICTED;
  if (/^\/codex(\/|$)/.test(p)) return RT_OTHER;
  const m = p.match(/^(?:\/g\/[\w-]+)?\/c\/([\w-]{6,})\/?$/);
  if (m) return rtTalk(m[1]);
  // Temporary chats never get a saved address, so there is nothing to return to.
  return p === '/' && !u.searchParams.has('temporary-chat') ? RT_BLANK : RT_OTHER;
}

function rtCodexRoute(u) {
  const p = u.pathname;
  if (!/^\/codex(\/|$)/.test(p)) return RT_OTHER;
  if (/\/(settings|analytics|usage)(\/|$)/.test(p) || /^#settings/i.test(u.hash)) return RT_RESTRICTED;
  const m = p.match(/^\/codex\/(?:cloud\/)?tasks\/([\w-]{6,})\/?$/);
  if (m) return rtTalk(m[1]);
  return /^\/codex(\/cloud)?\/?$/.test(p) ? RT_BLANK : RT_OTHER;
}

function rtClaudeRoute(u) {
  const p = u.pathname;
  if (/^\/(login|logout|settings|upgrade|onboarding|admin-settings)(\/|$)/.test(p) || /^#settings/i.test(u.hash)) return RT_RESTRICTED;
  const m = p.match(/^\/chat\/([\w-]{6,})\/?$/);
  if (m) return rtTalk(m[1]);
  return /^\/new\/?$/.test(p) ? RT_BLANK : RT_OTHER;
}

function rtClaudeCodeRoute(u) {
  const p = u.pathname;
  if (!/^\/code(\/|$)/.test(p)) return RT_OTHER;
  if (/^\/code\/(settings|usage|onboarding|login)(\/|$)/.test(p) || /^#settings/i.test(u.hash)) return RT_RESTRICTED;
  // An address that already carries a prompt is Dispatch's path, not ours.
  if (/^\/code(\/new)?\/?$/.test(p)) return u.searchParams.has('prompt') ? RT_OTHER : RT_BLANK;
  const m = p.match(/^\/code\/([\w-]{6,})\/?$/);
  return m ? rtTalk(m[1]) : RT_OTHER;
}

function rtGrokRoute(u) {
  const p = u.pathname;
  if (u.searchParams.has('_s') || /^\/(sign-in|sign-up|login|account|settings|usage)(\/|$)/.test(p)) return RT_RESTRICTED;
  const m = p.match(/^\/(?:c|chat)\/([\w-]{6,})\/?$/);
  if (m) return rtTalk(m[1]);
  return p === '/' ? RT_BLANK : RT_OTHER;
}

function rtGeminiRoute(u) {
  const slot = u.pathname.match(/^\/u\/(\d+)(?=\/)/);
  const p = slot ? u.pathname.slice(slot[0].length) : u.pathname;
  if (/^\/(usage|settings|signin|login)(\/|$)/.test(p)) return RT_RESTRICTED;
  const m = p.match(/^\/(?:app|gem\/[\w-]+)\/([\w-]{6,})\/?$/);
  // The account slot is part of the address, so it is part of the identity.
  if (m) return rtTalk((slot ? `u${slot[1]}-` : '') + m[1]);
  return /^\/app\/?$/.test(p) ? RT_BLANK : RT_OTHER;
}

function rtCursorRoute(u) {
  const p = u.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/agents)/i, '');
  if (/^\/(dashboard|settings|login|api|billing|pricing)(\/|$)/.test(p)) return RT_RESTRICTED;
  if (!/^\/agents(\/|$)/.test(p)) return RT_OTHER;
  const m = p.match(/^\/agents\/([\w-]{6,})\/?$/);
  const id = m ? m[1] : (u.searchParams.get('id') || u.searchParams.get('selectedBcId'));
  if (id) return /^[\w-]{6,}$/.test(id) ? rtTalk(id) : RT_OTHER;
  return /^\/agents\/?$/.test(p) ? RT_BLANK : RT_OTHER;
}

// --- Site specifics -----------------------------------------------------------------

// Grok's composer shows its mode as one of a few words. Two different answers,
// or none, means "unknown": the page is then never treated as either endpoint.
function rtGrokMode() {
  const read = (root) => {
    const seen = new Set();
    qsa(root, 'button, [role="combobox"]').forEach((b) => {
      if (!rtShown(b) || b.closest('nav, aside, [role="menu"], [role="listbox"]')) return;
      const word = (b.innerText || b.textContent || '').trim().split('\n')[0].trim().toLowerCase();
      if (GROK_MODE_WORDS.includes(word)) seen.add(isGrokBuildWord(word) ? 'build' : 'chat');
    });
    return seen;
  };
  const boxes = composerCandidates();
  let scope = boxes.length === 1 ? boxes[0] : (boxes.find((el) => el.closest('form')) || null);
  let seen = new Set();
  for (let i = 0; scope && i < 6 && !seen.size; i++) { scope = scope.parentElement; if (scope) seen = read(scope); }
  if (!seen.size) seen = read(document);
  return seen.size === 1 ? [...seen][0] : 'unknown';
}

// Codex runs against whichever environment the page has selected. If that
// control cannot be found, the user has to look at the page first.
function rtCodexReady(composer) {
  let scope = composer;
  for (let i = 0; i < 8 && scope.parentElement && scope !== document.body; i++) {
    scope = scope.parentElement;
    const found = qsa(scope, 'button, [role="combobox"], select').some((b) => {
      const text = (b.innerText || b.textContent || '').trim();
      const label = `${b.getAttribute('data-testid') || ''} ${b.getAttribute('aria-label') || ''} ${text}`;
      return rtShown(b) && (/environment|环境|environnement|repositor|仓库|dépôt/i.test(label) || /^[\w.-]+\/[\w.-]+$/.test(text));
    });
    if (found) return null;
  }
  return 'environment_unverified';
}

rtSiteAdapter({ id: 'chatgpt', origin: 'https://chatgpt.com', entry: 'https://chatgpt.com/', route: rtChatGptRoute });
rtSiteAdapter({ id: 'codex', origin: 'https://chatgpt.com', entry: 'https://chatgpt.com/codex', route: rtCodexRoute, ready: rtCodexReady });
rtSiteAdapter({ id: 'claude-chat', origin: 'https://claude.ai', entry: 'https://claude.ai/new', route: rtClaudeRoute });
rtSiteAdapter({ id: 'claude-code', origin: 'https://claude.ai', entry: 'https://claude.ai/code', route: rtClaudeCodeRoute });
rtSiteAdapter({ id: 'grok-build', origin: 'https://grok.com', entry: 'https://grok.com/', route: rtGrokRoute, mode: rtGrokMode, wants: 'chat', virtual: true });
// Build is chosen by the user on the page. The extension only checks that the
// page says Build before it writes; it never opens the mode menu itself.
rtSiteAdapter({ id: 'grok-build-code', origin: 'https://grok.com', entry: 'https://grok.com/', route: rtGrokRoute, mode: rtGrokMode, wants: 'build', virtual: true });
rtSiteAdapter({ id: 'gemini', origin: 'https://gemini.google.com', entry: 'https://gemini.google.com/app', route: rtGeminiRoute });
rtSiteAdapter({ id: 'cursor', origin: 'https://cursor.com', entry: 'https://cursor.com/agents', route: rtCursorRoute });
