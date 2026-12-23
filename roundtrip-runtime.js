// Review-and-return runtime. It knows tasks, endpoint references, messages,
// receipts, user confirmation, timeouts and cleanup. It has no idea which
// products exist: everything site-specific sits behind `registry` and `port`,
// and all wording sits behind the workflow template.
//
//   start → prepare → confirmFill → collect | provideReview → decide → returnDraft
//   cancel ends the task from any step.
//
// One temporary record, one task at a time. Every change is checked against the
// run id, the revision the caller saw and the phase it needs, and runs in one
// serialized lane. Page work happens outside the lane so Cancel never waits;
// its receipt only counts if the same operation is still the current one.

const RT_SCHEMA = 1;
const RT_TTL_MS = 30 * 60 * 1000;
const RT_PHASES = ['preview', 'filling', 'waiting', 'deciding', 'returning'];
const RT_FIELDS = ['schemaVersion', 'workflowId', 'runId', 'revision', 'phase', 'expiresAt', 'source', 'target',
  'frozenPair', 'outbound', 'review', 'provenance', 'operationId', 'reasonCode', 'options', 'thread'];
const RT_REF_FIELDS = ['endpointId', 'tabId', 'site', 'conversationId', 'docId', 'basis', 'salt', 'accountKey'];
// A write is refused this close to the deadline: the answer still has to reach
// the page, and the page checks the clock again before it types.
const RT_WRITE_MARGIN_MS = 2000;
// One write, and one second try through a paste. Never a third.
const RT_WRITE_TRIES = 2;
const RT_STEP_NAMES = ['readPair', 'fill', 'collectReply', 'restoreDraft'];

// The user's choices for this task: which check, and what it was given. Short
// identifiers only; the text itself is in `outbound`.
function rtOptions(raw) {
  const id = (v) => (typeof v === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(v) ? v : null);
  const out = { mode: id(raw && raw.mode), scope: id(raw && raw.scope) };
  // A whole-conversation task also keeps which task it is, what it sends
  // (conversation, brief or file note) and the message it stops at.
  if (raw && id(raw.task)) out.task = raw.task;
  if (raw && id(raw.ctx)) out.ctx = raw.ctx;
  if (raw && Number.isInteger(raw.end) && raw.end > 0) out.end = raw.end;
  return out.mode || out.scope || out.task ? out : null;
}

function rtRef(raw) {
  const out = {};
  RT_REF_FIELDS.forEach((k) => { if (raw && raw[k] != null) out[k] = raw[k]; });
  return out;
}

function rtValidRun(run) {
  const text = (v) => typeof v === 'string' && v.trim().length > 0;
  if (!run || typeof run !== 'object' || run.schemaVersion !== RT_SCHEMA) return false;
  if (Object.keys(run).some((k) => !RT_FIELDS.includes(k))) return false;
  if (!text(run.runId) || !text(run.workflowId) || !RT_PHASES.includes(run.phase)) return false;
  if (!Number.isInteger(run.revision) || !Number.isFinite(run.expiresAt)) return false;
  if (!run.source || !text(run.source.endpointId)) return false;
  // A task holds one exchange, or a conversation: at least one message with
  // text, a mark for every message, and what was seen of its beginning.
  const thread = run.thread;
  const whole = !!thread && Array.isArray(thread.messages) && thread.messages.some((m) => m && text(m.text))
    && Array.isArray(thread.marks) && thread.marks.length === thread.messages.length && !!thread.coverage;
  if (thread != null && !whole) return false;
  if (!run.frozenPair || (!whole && (!text(run.frozenPair.question) || !text(run.frozenPair.answer)))) return false;
  if (run.phase !== 'preview' && (!run.target || !text(run.target.endpointId) || !run.outbound || !text(run.outbound.text))) return false;
  if ((run.phase === 'deciding' || run.phase === 'returning') && (!run.review || !text(run.review.text))) return false;
  return true;
}

// Every ordered pair of different endpoints. Nothing here lists combinations.
function rtRoutes(registry) {
  const ids = registry.ids();
  return ids.flatMap((a) => ids.filter((b) => b !== a).map((b) => ({ source: a, target: b })));
}

// Four independent decisions. `facts` narrows them for the task at hand; a
// missing ability downgrades its own step and no other.
function rtPlan(registry, sourceId, targetId, facts) {
  const f = facts || {};
  const step = (name, endpointId, parts, override) => {
    let verdict = { status: 'auto', reason: null };
    parts.forEach((cap) => {
      const c = endpointId ? registry.ability(endpointId, cap) : { status: 'manual', reason: null };
      const rank = { auto: 0, manual: 1, blocked: 2 };
      if (rank[c.status] > rank[verdict.status]) verdict = { status: c.status, reason: c.reason || null };
    });
    if (override && verdict.status === 'auto') verdict = { status: 'manual', reason: override };
    return { step: name, endpointId, status: verdict.status, reason: verdict.reason };
  };
  return [
    step('readPair', sourceId, ['readPair'], f.sourceManual ? 'source_unverified' : null),
    step('fill', targetId, ['openClean', 'fillDraft'], f.targetManual ? 'target_unbound' : null),
    step('collectReply', targetId, ['collectReply'], f.targetManual ? 'target_unbound' : null),
    step('restoreDraft', sourceId, ['restoreDraft'], f.sourceManual ? 'source_unverified' : null),
  ];
}

function createRoundtripRuntime(deps) {
  const { store, registry, port, workflow, limitFor, newId } = deps;
  const now = deps.now || (() => Date.now());
  const ttl = deps.ttlMs || RT_TTL_MS;
  const threadTtl = deps.threadTtlMs || deps.ttlMs || (typeof RT_THREAD_TTL_MS === 'number' ? RT_THREAD_TTL_MS : RT_TTL_MS);
  const patience = deps.opTimeoutMs || 40000;
  const wait = deps.setTimeout || setTimeout;
  const changed = () => { try { if (deps.onChange) deps.onChange(); } catch (e) {} };

  let lane = Promise.resolve();
  const exclusive = (fn) => {
    const job = lane.then(fn, fn);
    lane = job.catch(() => {});
    return job;
  };
  // The page operation this worker instance started. It dies with the worker,
  // which is exactly how a lost receipt is recognised after a restart.
  let live = null;
  // A run whose record could not be deleted. It may never be used again.
  let condemned = null;
  // Why the last task ended by itself (expired / corrupt), shown once.
  let farewell = null;

  const fail = (reason, extra) => Object.assign({ ok: false, reason }, extra);

  // What replaces a record that could not be deleted: no text, no addresses,
  // and never a task again. It survives a worker restart, which the in-memory
  // mark above does not.
  const tombstone = (run) => ({ schemaVersion: RT_SCHEMA, runId: (run && run.runId) || null, ended: true,
    expiresAt: (run && Number.isFinite(run.expiresAt)) ? run.expiresAt : now() + ttl });

  async function wipe(run) {
    if (run) condemned = run.runId;
    const tabs = [run && run.source && run.source.tabId, run && run.target && run.target.tabId, live && live.tabId];
    live = null;
    let gone = false;
    try {
      await store.remove();
      gone = true;
    } catch (e) {
      // Deleting failed. Overwrite the text instead, so nothing can come back.
      try { await store.set(tombstone(run)); gone = true; } catch (e2) { gone = false; }
    }
    if (!gone) { changed(); return false; }
    condemned = null;
    if (run) {
      tabs.filter((id, i) => id != null && tabs.indexOf(id) === i).forEach((id) => {
        try { port.forget(id, run.runId); } catch (e) {}
      });
    }
    changed();
    return true;
  }

  // Returns the usable run or null. Expired, damaged and condemned records are
  // removed on sight; an interrupted write becomes "please look for yourself".
  async function load() {
    const raw = await store.get();
    if (raw == null) { condemned = null; return null; }
    // Left behind by a cancel whose delete failed: try once more, never revive.
    if (raw.ended === true) { try { await store.remove(); } catch (e) {} return null; }
    if (condemned && raw.runId === condemned) {
      if (!(await wipe(raw))) throw new Error('cleanup_failed');
      return null;
    }
    const damaged = !rtValidRun(raw);
    if (damaged || now() >= raw.expiresAt) {
      farewell = damaged ? 'corrupt' : 'expired';
      if (!(await wipe(damaged ? { runId: raw && raw.runId } : raw))) throw new Error('cleanup_failed');
      return null;
    }
    if ((raw.phase === 'filling' || raw.phase === 'returning') && !(live && live.operationId === raw.operationId)) {
      return save(raw, { phase: raw.phase === 'filling' ? 'waiting' : 'deciding', operationId: null,
        reasonCode: raw.phase === 'filling' ? 'fill_receipt_lost' : 'return_receipt_lost' });
    }
    return raw;
  }

  async function save(run, patch) {
    const next = Object.assign({}, run, patch, { revision: run.revision + 1 });
    try {
      await store.set(next);
    } catch (e) {
      // Memory and storage may not disagree about a live task. End it.
      await wipe(run);
      throw new Error('storage_failed');
    }
    changed();
    return next;
  }

  const facts = (run) => ({
    sourceManual: run.source.basis === 'user',
    targetManual: run.phase !== 'preview' && !!run.target && run.target.basis === 'user',
  });

  // Which automatic steps this task has actually completed on a page.
  const done = (run, step) => ({
    readPair: run.source.basis === 'page',
    fill: run.phase !== 'preview' && run.phase !== 'filling' && !!run.target && run.target.basis === 'page' && !run.reasonCode,
    collectReply: run.provenance === 'matched',
    restoreDraft: false,
  })[step];

  function view(run) {
    if (!run) return null;
    return {
      runId: run.runId, revision: run.revision, phase: run.phase, workflowId: run.workflowId,
      expiresAt: run.expiresAt, reasonCode: run.reasonCode || null,
      source: rtRef(run.source), target: run.target ? rtRef(run.target) : null,
      question: run.frozenPair.question, answer: run.frozenPair.answer,
      selection: run.frozenPair.selection || null, picked: !!run.frozenPair.picked, options: run.options || null,
      outbound: run.outbound ? run.outbound.text : null,
      limit: limitFor(run.target && run.target.endpointId, run.thread ? 'thread' : 'pair'), returnLimit: limitFor(run.source.endpointId, run.thread ? 'thread' : 'pair'),
      thread: run.thread ? { messages: run.thread.messages, coverage: run.thread.coverage, anchored: !!run.thread.anchored } : null,
      review: run.review ? run.review.text : null, provenance: run.provenance || null,
      steps: rtPlan(registry, run.source.endpointId, run.target && run.target.endpointId, facts(run)).map((step) =>
        // "Automatic" is a plan until the page has really been through it.
        Object.assign(step, { checked: step.status !== 'auto' || done(run, step.step) })),
    };
  }

  // Load, then insist on the run, revision and phase the caller was looking at.
  async function claim(args, phases) {
    const run = await load();
    if (!run) return { error: fail(farewell || 'no_task') };
    if (!args || args.runId !== run.runId) return { error: fail('stale', { run: view(run) }) };
    if (args.revision !== run.revision) return { error: fail('stale', { run: view(run) }) };
    if (!phases.includes(run.phase)) return { error: fail('wrong_step', { run: view(run) }) };
    if (live) return { error: fail('in_progress', { run: view(run) }) };
    return { run };
  }

  const guard = (fn) => async (args) => {
    try {
      return await fn(args || {});
    } catch (e) {
      const code = e && e.message;
      return fail(['storage_failed', 'storage_unavailable', 'cleanup_failed'].includes(code) ? code : 'error');
    }
  };

  // Run page work outside the lane. A silent page counts as a lost receipt.
  function perform(job) {
    let timer = null;
    const late = new Promise((resolve) => { timer = wait(() => resolve({ ok: false, reason: 'receipt_lost', written: 'unknown' }), patience); });
    const work = Promise.resolve().then(job).catch(() => ({ ok: false, reason: 'receipt_lost', written: 'unknown' }));
    return Promise.race([work, late]).then((res) => {
      if (deps.clearTimeout) deps.clearTimeout(timer); else if (typeof clearTimeout === 'function') clearTimeout(timer);
      return res || { ok: false, reason: 'receipt_lost', written: 'unknown' };
    });
  }

  const settle = (operationId, fn) => exclusive(async () => {
    const mine = live && live.operationId === operationId;
    // Still marked as running while the record is read, so a finished write is
    // not mistaken for one that a restarted worker lost.
    const run = await load();
    if (mine) live = null;
    if (!mine || !run) return fail(farewell || 'cancelled', { run: view(run) });
    return fn(run);
  });

  const tooLong = (text, endpointId, kind) => text.length > limitFor(endpointId, kind);
  // Asked again before every step. An endpoint the browser or an administrator
  // blocks stops the task there; copying by hand is not a way around it.
  const refused = async (endpointId) => {
    const p = await port.probe(endpointId);
    return p && p.status === 'blocked' ? (p.reason || 'blocked') : null;
  };

  // Where a whole-conversation task stopped, as the page can check it again.
  const stopOf = (run) => {
    if (!run.thread) return null;
    const all = run.thread.marks.length;
    const end = run.options && run.options.end && run.options.end <= all ? run.options.end : all;
    return { end, mark: run.thread.marks[end - 1] };
  };
  const returnText = (run, lang, name) => {
    const task = run.thread && run.options && run.options.task;
    return task && typeof rtThreadReturn === 'function' ? rtThreadReturn(task, run.review.text, lang, name || '')
      : workflow(run.workflowId).returnDraft(run.review.text, lang);
  };

  const api = {
    status: guard(() => exclusive(async () => {
      const run = await load();
      const ended = farewell;
      farewell = null;
      return { ok: true, run: view(run), ended: run ? null : ended };
    })),

    // Read A (or take what the user pasted) and freeze the exchange.
    start: guard(async (args) => {
      const before = await exclusive(async () => {
        const run = await load();
        if (run && !(run.phase === 'preview' && args.replaceRunId === run.runId)) return fail('task_active', { run: view(run) });
        return { ok: true };
      });
      if (!before.ok) return before;
      let source, pair, thread = null;
      if (args.manual) {
        pair = { question: String(args.manual.question || '').trim(), answer: String(args.manual.answer || '').trim() };
        if (!registry.has(args.manual.endpointId)) return fail('unknown_endpoint');
        if (!pair.question) return fail('no_question');
        if (!pair.answer) return fail('no_answer');
        const no = await refused(args.manual.endpointId);
        if (no) return fail(no, { status: 'blocked' });
        source = { endpointId: args.manual.endpointId, basis: 'user' };
      } else if (args.thread) {
        // The conversation up to where the user stopped. Read from the page
        // that shows it; the earlier AI is asked nothing.
        const res = await perform(() => port.readThread(args.tabId, args.endpointId || null));
        if (!res.ok) return fail(res.reason === 'receipt_lost' ? 'page_not_ready' : res.reason, { status: res.status || 'manual' });
        if (!registry.has(res.endpointId)) return fail('unknown_endpoint');
        const list = Array.isArray(res.messages) ? res.messages : [];
        const lastOf = (role) => { for (let i = list.length - 1; i >= 0; i--) if (list[i].role === role) return String(list[i].text || ''); return ''; };
        pair = { question: lastOf('user'), answer: lastOf('assistant') };
        thread = { messages: list, marks: res.marks, coverage: res.coverage, anchored: !!res.anchored };
        source = rtRef(Object.assign({}, res, { tabId: args.tabId, basis: 'page' }));
      } else {
        const res = await perform(() => port.readPair(args.tabId, args.endpointId || null));
        if (!res.ok) return fail(res.reason === 'receipt_lost' ? 'page_not_ready' : res.reason, { status: res.status || 'manual' });
        if (!registry.has(res.endpointId)) return fail('unknown_endpoint');
        const can = registry.ability(res.endpointId, 'readPair');
        if (can.status !== 'auto') return fail(can.reason || 'manual_only', { status: can.status });
        pair = { question: res.question, answer: res.answer };
        // The user pointed at one answer, or selected part of one.
        if (res.picked) pair.picked = true;
        if (typeof res.selection === 'string' && res.selection.trim()) pair.selection = res.selection.trim();
        source = rtRef(Object.assign({}, res, { tabId: args.tabId, basis: 'page' }));
      }
      return exclusive(async () => {
        const run = await load();
        if (run && !(run.phase === 'preview' && args.replaceRunId === run.runId)) return fail('task_active', { run: view(run) });
        farewell = null;
        // A single exchange keeps exactly the fields it always had.
        const created = await save(Object.assign({ schemaVersion: RT_SCHEMA, workflowId: workflow().id, runId: newId(), revision: 0,
          phase: 'preview', expiresAt: now() + (thread ? threadTtl : ttl), source, target: null, frozenPair: pair,
          outbound: null, review: null, provenance: null, operationId: null, reasonCode: null, options: null }, thread ? { thread } : null), {});
        return { ok: true, run: view(created) };
      });
    }),

    // Freeze the reviewer and the exact text that would be written.
    prepare: guard((args) => exclusive(async () => {
      const { run, error } = await claim(args, ['preview']);
      if (error) return error;
      const id = args.targetId;
      if (!registry.has(id)) return fail('unknown_endpoint', { run: view(run) });
      if (id === run.source.endpointId) return fail('same_endpoint', { run: view(run) });
      const body = args.body != null ? String(args.body) : workflow(run.workflowId).request(run.frozenPair, args.lang, args.instruction);
      const target = run.target && run.target.endpointId === id ? run.target : { endpointId: id };
      if (!body.trim()) return fail('empty_draft', { run: view(run) });
      const next = await save(run, { target, outbound: { text: body }, reasonCode: null, options: rtOptions(args.options) || run.options || null });
      return { ok: true, run: view(next) };
    })),

    // The user confirmed the preview. The reviewer and text the panel displayed
    // have to be the frozen ones, so what was read is what gets written, there.
    confirmFill: guard(async (args) => {
      const begin = await exclusive(async () => {
        const { run, error } = await claim(args, ['preview']);
        if (error) return error;
        if (!run.target || !run.outbound) return fail('no_reviewer', { run: view(run) });
        const text = run.outbound.text;
        if (args.targetId !== run.target.endpointId || args.text !== text || !text.trim()) return fail('preview_stale', { run: view(run) });
        const plan = rtPlan(registry, run.source.endpointId, run.target.endpointId, facts(run));
        const no = plan[1].status === 'blocked' ? (plan[1].reason || 'blocked') : await refused(run.target.endpointId);
        if (no) return fail(no, { status: 'blocked', run: view(await save(run, { reasonCode: no })) });
        if (args.handoff === 'manual') {
          const next = await save(run, { phase: 'waiting', reasonCode: null, target: { endpointId: run.target.endpointId, basis: 'user' } });
          return { ok: true, manual: true, run: view(next) };
        }
        if (plan[1].status !== 'auto') return fail(plan[1].reason || 'manual_only', { run: view(run) });
        if (tooLong(text, run.target.endpointId, run.thread ? 'thread' : 'pair')) return fail('too_long', { run: view(run) });
        const operationId = newId();
        const next = await save(run, { phase: 'filling', operationId, reasonCode: null });
        live = { operationId, runId: run.runId, tabId: null, leg: 'fill', tries: 0, documentId: null };
        return { ok: true, run: next };
      });
      if (!begin.ok || begin.manual) return begin;
      const { run } = begin;
      const mark = live;
      const res = await perform(async () => {
        const opened = await port.openClean(run.target.endpointId, { tabId: run.target.tabId, windowId: args.windowId });
        if (!opened.ok) return Object.assign({ written: false }, opened);
        if (mark) mark.tabId = opened.tabId;
        // Cancelled, expired or replaced while the page was opening: the text
        // stays here.
        if (!mark || live !== mark) return { ok: false, reason: 'cancelled', written: false, tabId: opened.tabId };
        const filled = await port.fillDraft(run.target.endpointId, opened.tabId, {
          runId: run.runId, operationId: run.operationId, expiresAt: run.expiresAt, docId: opened.docId || null, text: run.outbound.text });
        return Object.assign({ tabId: opened.tabId }, filled);
      });
      return settle(run.operationId, async (cur) => {
        const target = rtRef(Object.assign({}, cur.target, { basis: 'page', tabId: res.tabId != null ? res.tabId : (mark && mark.tabId),
          site: res.site, docId: res.docId, salt: res.salt, accountKey: res.accountKey }));
        if (res.ok) {
          const next = await save(cur, { phase: 'waiting', target, operationId: null, reasonCode: null });
          return { ok: true, run: view(next) };
        }
        if (res.written === false) {
          const next = await save(cur, { phase: 'preview', target, operationId: null, reasonCode: res.reason });
          return fail(res.reason, { run: view(next) });
        }
        const reasonCode = res.reason === 'receipt_lost' ? 'fill_receipt_lost' : res.reason;
        const next = await save(cur, { phase: 'waiting', target, operationId: null, reasonCode });
        return fail(reasonCode, { run: view(next) });
      });
    }),

    // Asked by the page in the instant before it writes. A cancelled, expired
    // or replaced operation gets no permit, whatever message is still in flight.
    permit: guard((args) => exclusive(async () => {
      const run = await load();
      const mine = live;
      const ok = !!(run && mine && (run.phase === 'filling' || run.phase === 'returning')
        && run.runId === args.runId && run.operationId === args.operationId
        && mine.operationId === args.operationId && mine.tabId === args.tabId);
      if (!ok) return { ok: false };
      // Each permit is for one write. A replayed or third request gets none.
      const attempt = Number(args.attempt) || 1;
      if (attempt !== mine.tries + 1 || attempt > RT_WRITE_TRIES) return { ok: false };
      if (now() + RT_WRITE_MARGIN_MS >= run.expiresAt) return { ok: false };
      const ref = mine.leg === 'fill' ? run.target : run.source;
      if (await refused(ref.endpointId)) return { ok: false };
      // The browser's own word on which page is asking: right site, right
      // place, and the same document for both tries.
      const sender = args.sender || null;
      if (port.attest && port.attest(ref.endpointId, { leg: mine.leg, conversationId: ref.conversationId || null }, sender)) return { ok: false };
      const documentId = (sender && sender.documentId) || null;
      if (mine.documentId && documentId !== mine.documentId) return { ok: false };
      if (live !== mine) return { ok: false };
      mine.documentId = documentId;
      mine.tries = attempt;
      return { ok: true };
    })),

    collect: guard(async (args) => {
      const begin = await exclusive(async () => {
        const { run, error } = await claim(args, ['waiting']);
        if (error) return error;
        const step = rtPlan(registry, run.source.endpointId, run.target.endpointId, facts(run))[2];
        if (step.status !== 'auto') return fail(step.reason || 'manual_only', { run: view(run) });
        const no = await refused(run.target.endpointId);
        if (no) return fail(no, { status: 'blocked', run: view(await save(run, { reasonCode: no })) });
        live = { operationId: newId(), runId: run.runId, tabId: run.target.tabId, leg: 'collect', tries: 0 };
        return { ok: true, run, operationId: live.operationId };
      });
      if (!begin.ok) return begin;
      const { run, operationId } = begin;
      const res = await perform(() => port.collectReply(run.target.endpointId, run.target.tabId, {
        runId: run.runId, request: run.outbound.text, conversationId: run.target.conversationId || null,
        docId: run.target.docId || null, salt: run.target.salt || null, accountKey: run.target.accountKey || null }));
      return settle(operationId, async (cur) => {
        const target = res.conversationId ? rtRef(Object.assign({}, cur.target, { conversationId: res.conversationId, docId: res.docId })) : cur.target;
        if (!res.ok || !String(res.text || '').trim()) {
          const reasonCode = res.ok ? 'no_reply' : (res.reason === 'receipt_lost' ? 'page_not_ready' : res.reason);
          const next = await save(cur, { target, reasonCode });
          return fail(reasonCode, { run: view(next) });
        }
        const next = await save(cur, { phase: 'deciding', target, review: { text: res.text }, provenance: 'matched', reasonCode: null });
        return { ok: true, run: view(next) };
      });
    }),

    // The user pasted the review. It is labelled as theirs, never as matched.
    provideReview: guard((args) => exclusive(async () => {
      const { run, error } = await claim(args, ['waiting']);
      if (error) return error;
      const text = String(args.text || '').trim();
      if (!text) return fail('no_reply', { run: view(run) });
      const next = await save(run, { phase: 'deciding', review: { text }, provenance: 'user_provided', reasonCode: null });
      return { ok: true, run: view(next) };
    })),

    // The single decision. "return" only drafts; nothing is stored or written.
    decide: guard((args) => exclusive(async () => {
      const { run, error } = await claim(args, ['deciding']);
      if (error) return error;
      if (args.choice === 'keep') return (await wipe(run)) ? { ok: true, ended: 'kept', run: null } : fail('cleanup_failed');
      if (args.choice !== 'return') return fail('error', { run: view(run) });
      const no = await refused(run.source.endpointId);
      if (no) return fail(no, { status: 'blocked', run: view(run) });
      return { ok: true, run: view(run), draft: returnText(run, args.lang, args.name) };
    })),

    returnDraft: guard(async (args) => {
      const text = String(args.text || '');
      const begin = await exclusive(async () => {
        const { run, error } = await claim(args, ['deciding']);
        if (error) return error;
        if (!text.trim()) return fail('empty_draft', { run: view(run) });
        const step = rtPlan(registry, run.source.endpointId, run.target.endpointId, facts(run))[3];
        if (step.status !== 'auto') return fail(step.reason || 'manual_only', { run: view(run) });
        // What comes back is held to the same room as what went out for this kind of task.
        if (tooLong(text, run.source.endpointId, run.thread ? 'thread' : 'pair')) return fail('too_long', { run: view(run) });
        // Site access can be taken away after the decision. Ask again now.
        const no = await refused(run.source.endpointId);
        if (no) return fail(no, { status: 'blocked', run: view(await save(run, { reasonCode: no })) });
        const operationId = newId();
        const next = await save(run, { phase: 'returning', operationId, reasonCode: null });
        live = { operationId, runId: run.runId, tabId: run.source.tabId, leg: 'return', tries: 0, documentId: null };
        return { ok: true, run: next };
      });
      if (!begin.ok) return begin;
      const { run } = begin;
      const res = await perform(() => port.restoreDraft(run.source.endpointId, run.source.tabId, {
        runId: run.runId, operationId: run.operationId, expiresAt: run.expiresAt, text, pair: run.frozenPair, thread: stopOf(run),
        conversationId: run.source.conversationId, docId: run.source.docId || null,
        salt: run.source.salt || null, accountKey: run.source.accountKey || null }));
      return settle(run.operationId, async (cur) => {
        if (res.ok) return (await wipe(cur)) ? { ok: true, ended: 'returned', run: null } : fail('cleanup_failed');
        const reasonCode = res.written === false ? res.reason : (res.reason === 'receipt_lost' ? 'return_receipt_lost' : res.reason);
        const next = await save(cur, { phase: 'deciding', operationId: null, reasonCode });
        return fail(reasonCode, { run: view(next) });
      });
    }),

    // One tap on the reply: read it, then put it in the original chat as a
    // draft. The same two steps as Collect and Return, with the same checks;
    // the page that asks supplies no text. If the way back is closed the
    // reply stays with the task, to be copied by hand.
    bringBack: guard(async (args) => {
      const peek = await exclusive(async () => {
        const run = await load();
        if (!run) return fail(farewell || 'no_task');
        if (!run.target || run.target.tabId == null || run.target.tabId !== args.tabId) return fail('binding_unproven', { run: view(run) });
        if (!['waiting', 'deciding'].includes(run.phase)) return fail('wrong_step', { run: view(run) });
        return { ok: true, run };
      });
      if (!peek.ok) return peek;
      let at = { runId: peek.run.runId, revision: peek.run.revision };
      if (peek.run.phase === 'waiting') {
        const got = await api.collect(at);
        if (!got.ok) return got;
        at = { runId: got.run.runId, revision: got.run.revision };
      }
      const cur = await exclusive(() => load());
      if (!cur || cur.runId !== at.runId || !cur.review) return fail('stale', { run: view(cur) });
      const back = await api.returnDraft({ runId: cur.runId, revision: cur.revision, text: returnText(cur, args.lang, args.name) });
      return back.ok ? Object.assign(back, { sourceTabId: cur.source.tabId }) : back;
    }),

    // Set a task that is waiting for its reply aside, so another can start,
    // and take it up again later. The record moves as it is; the pages keep
    // what they know. Nothing is parked in the middle of a write.
    park: guard(() => exclusive(async () => {
      const run = await load();
      if (!run) return fail(farewell || 'no_task');
      if (live || !['waiting', 'deciding'].includes(run.phase)) return fail('in_progress', { run: view(run) });
      try { await store.remove(); } catch (e) { return fail('cleanup_failed', { run: view(run) }); }
      changed();
      return { ok: true, parked: run };
    })),
    adopt: guard((args) => exclusive(async () => {
      if (await load()) return fail('task_active');
      const raw = args.parked;
      if (!rtValidRun(raw) || now() >= raw.expiresAt || !['waiting', 'deciding'].includes(raw.phase)) return fail('expired');
      farewell = null;
      return { ok: true, run: view(await save(raw, {})) };
    })),

    // Always possible, from any step, without waiting for page work.
    cancel: guard((args) => exclusive(async () => {
      const raw = await store.get();
      if (raw == null) return { ok: true, ended: 'cancelled', run: null };
      if (args.runId && raw.runId && args.runId !== raw.runId) return fail('stale', { run: view(await load()) });
      return (await wipe(raw)) ? { ok: true, ended: 'cancelled', run: null } : fail('cleanup_failed');
    })),

    // Alarm tick: drop an expired task even if nobody opens the panel.
    sweep: guard(() => exclusive(async () => { await load(); return { ok: true }; })),

    // For privacy bypasses elsewhere in the extension (failure screenshots).
    active: () => exclusive(async () => { const raw = await store.get(); return raw != null && raw.ended !== true; }).catch(() => true),
  };
  return api;
}
