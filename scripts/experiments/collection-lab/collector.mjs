// P1-02 mock prototype: resident vs transient usage-tab collection.
//
// Pure scheduler/state machine with injected clock, tabs, source, storage and
// store. It is NOT wired into the extension and must never be imported by any
// file the manifest loads. Behaviour mirrors constraints from the 2026-12-21
// design (section 4): opt-in, no focus steal, one in-flight read per
// provider, bounded owned tabs, backoff, stop on auth/rate-limit, user-closed
// tabs stay closed until an explicit resume, graceful fallback to Standard,
// and gaps (sleep/offline) recorded as gaps rather than failures.
//
// Ownership: a tab is ours only if its id is in the persisted ledger AND its
// current URL equals the exact approved usage URL with our marker. Every
// reuse, close and restart path checks both; a tab that fails either check
// is never adopted and never closed.

import { PROVIDERS } from './capability-matrix.mjs';
import { enumReason, finiteNonNeg, PROVIDER_REASONS, sanitizeObservation } from './whitelist.mjs';

const MIN = 60000;
const DAY = 24 * 60 * MIN;

export const LAB_MARK = 'cawlab';

export const DEFAULTS = Object.freeze({
  optIn: false,
  mode: 'transient',         // 'transient' | 'resident'
  intervalMin: 15,
  providers: ['cursor', 'grok'],
  maxOwnedTabs: 2,
  deadlineMs: 40000,
  jitterMs: 60000,
  backoffBaseMs: 2 * MIN,
  backoffMaxMs: 60 * MIN,
  maxRetryAfterMs: DAY,
  rateLimitStopAfter: 2,
  fallbackAfterFailures: 4,
  fallbackIntervalMin: 60,
  sleepSlackMs: 2 * MIN,
  catchupDeferMs: 1 * MIN,
});

const STOP_STATUSES = new Set(['paused', 'user_closed', 'blocked']);
const TIMEOUT = Symbol('deadline');
const THREW = Symbol('threw');

export function labUrl(page, providerId) {
  const u = new URL(page);
  u.searchParams.set(LAB_MARK, providerId);
  return u.toString();
}

export function createCollector(deps) {
  const { clock, tabs, source, store, session, local } = deps;
  const random = deps.random || Math.random;
  const online = deps.online || (() => true);
  const cfg = { ...DEFAULTS, ...(deps.config || {}) };
  const byId = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));
  const approvedUrl = {};
  const state = {};
  const ledger = new Map(); // tabId -> { provider, url }
  const closing = new Set();
  const aborts = {};
  let running = false;

  for (const id of cfg.providers) {
    if (!byId[id]) throw new Error(`unknown provider ${id}`);
    approvedUrl[id] = labUrl(byId[id].page, id);
    state[id] = freshState(id);
  }

  function freshState(id) {
    return {
      id,
      status: 'idle',
      blockReason: null,
      mode: cfg.mode,
      intervalMin: cfg.intervalMin,
      nextDueAt: null,
      inFlight: false,
      generation: 0,
      consecutiveFailures: 0,
      rateLimitHits: 0,
      backoffUntil: 0,
      tabId: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
    };
  }

  function log(provider, type, extra = {}) {
    const p = provider ? state[provider] : null;
    const e = { t: clock.now(), provider, type, mode: p ? p.mode : null, ...extra };
    if ('reason' in e) e.reason = enumReason(e.reason);
    store.log(e);
  }

  function jitter() { return Math.floor(random() * cfg.jitterMs); }

  function persist() {
    const book = {};
    for (const p of Object.values(state)) {
      book[p.id] = {
        mode: p.mode, intervalMin: p.intervalMin, nextDueAt: p.nextDueAt, tabId: p.tabId,
        consecutiveFailures: p.consecutiveFailures, rateLimitHits: p.rateLimitHits, backoffUntil: p.backoffUntil,
      };
    }
    session.set('labBook', { running, book, ledger: [...ledger].map(([id, v]) => ({ id, ...v })) });
    const intent = {};
    for (const p of Object.values(state)) {
      // Retry-After must survive browser restarts too, so it lives with intent.
      if (STOP_STATUSES.has(p.status) || p.backoffUntil > clock.now()) {
        intent[p.id] = { status: p.status, blockReason: p.blockReason, backoffUntil: p.backoffUntil };
      }
    }
    local.set('labIntent', intent);
  }

  // Exact ownership: ledger id + approved URL (marker included).
  function ownedTab(id) {
    const entry = ledger.get(id);
    if (!entry) return { owned: false, tab: null };
    const tab = tabs.get(id);
    if (!tab) return { owned: false, tab: null, gone: true };
    if (tab.url !== entry.url || tab.url !== approvedUrl[entry.provider]) return { owned: false, tab, navigated: true };
    return { owned: true, tab };
  }

  // Close only if still exactly ours; otherwise just drop ownership.
  function closeOwned(id) {
    if (id == null) return;
    const chk = ownedTab(id);
    const entry = ledger.get(id);
    ledger.delete(id);
    if (chk.owned) {
      closing.add(id);
      tabs.remove(id);
      closing.delete(id);
    } else if (chk.navigated && entry) {
      log(entry.provider, 'tab_left_open', { reason: 'tab_navigated' });
    }
  }

  function releaseTab(p) {
    const id = p.tabId;
    p.tabId = null;
    closeOwned(id);
  }

  function pauseFor(p, reason, status = 'paused') {
    p.status = status;
    p.blockReason = reason;
    p.generation++;
    p.inFlight = false;
    aborts[p.id]?.();
    if (status === 'user_closed') log(p.id, 'user_closed', { reason });
    else if (status === 'paused') log(p.id, 'paused', { reason });
  }

  tabs.onRemoved((id) => {
    if (closing.has(id) || !ledger.has(id)) return;
    const entry = ledger.get(id);
    ledger.delete(id);
    const p = state[entry.provider];
    if (!p || p.tabId !== id) return;
    p.tabId = null;
    pauseFor(p, 'user', 'user_closed');
    persist();
  });

  function ownedTabCount() {
    return ledger.size;
  }

  // Returns { tabId } | { cap: true } | { stopped: true }.
  function acquireTab(p) {
    if (p.mode === 'resident' && p.tabId != null) {
      const chk = ownedTab(p.tabId);
      if (chk.owned) {
        if (chk.tab.discarded) {
          tabs.reload(p.tabId);
          log(p.id, 'tab_reload', { reason: 'discarded' });
        }
        return { tabId: p.tabId };
      }
      // Gone without an onRemoved we saw, or navigated by the user: never
      // reopen or close behind their back.
      ledger.delete(p.tabId);
      p.tabId = null;
      if (chk.navigated) log(p.id, 'tab_left_open', { reason: 'tab_navigated' });
      pauseFor(p, chk.navigated ? 'tab_navigated' : 'tab_lost');
      persist();
      return { stopped: true };
    }
    if (ownedTabCount() >= cfg.maxOwnedTabs) return { cap: true };
    const url = approvedUrl[p.id];
    const id = tabs.create({ url, active: false });
    ledger.set(id, { provider: p.id, url });
    p.tabId = id;
    log(p.id, 'tab_open');
    persist();
    return { tabId: id };
  }

  function backoffMs(n) {
    return Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, n - 1));
  }

  function block(p, reason) {
    releaseTab(p);
    pauseFor(p, reason, 'blocked');
    log(p.id, 'blocked', { reason });
  }

  function maybeFallback(p) {
    if (p.mode === 'standard' || p.consecutiveFailures < cfg.fallbackAfterFailures) return;
    releaseTab(p);
    p.mode = 'standard';
    p.intervalMin = cfg.fallbackIntervalMin;
    p.consecutiveFailures = 0;
    log(p.id, 'fallback_standard');
  }

  function httpReason(code) {
    if (!Number.isInteger(code)) return 'unknown';
    if (code >= 500 && code <= 599) return 'http_5xx';
    if (code >= 400 && code <= 499) return 'http_4xx';
    return 'unknown';
  }

  function handleResult(p, res) {
    const now = clock.now();
    const st = res?.status;
    if (st === 'ok') {
      const readings = Array.isArray(res.readings) ? res.readings : [];
      const clean = readings.map((raw) => sanitizeObservation({ ...raw, trigger: 'scheduled', mode: p.mode, intervalMin: p.intervalMin }));
      const rejected = clean.filter((r) => !r.ok).length;
      // A read that carried anything non-allowlisted is distrusted whole.
      if (!clean.length || rejected) return fail(p, 'empty_or_rejected', { rejected });
      let stored = 0, changed = 0, equal = 0;
      for (const r of clean) {
        const kind = store.addObservation(r.obs);
        stored++;
        if (kind === 'changed') changed++;
        if (kind === 'equal') equal++;
      }
      p.consecutiveFailures = 0;
      p.rateLimitHits = 0;
      p.lastSuccessAt = now;
      p.nextDueAt = now + p.intervalMin * MIN + jitter();
      log(p.id, 'success', { stored, changed, equal, rejected, latencyMs: finiteNonNeg(res.latencyMs) });
      return;
    }
    if (st === 'http' && res.code === 429) {
      p.rateLimitHits++;
      const retryAfter = finiteNonNeg(res.retryAfterMs, cfg.maxRetryAfterMs) || 0;
      const wait = Math.max(retryAfter, backoffMs(p.rateLimitHits));
      p.backoffUntil = now + wait;
      p.nextDueAt = p.backoffUntil;
      if (p.rateLimitHits >= cfg.rateLimitStopAfter) return block(p, 'rate_limited');
      log(p.id, 'failure', { reason: 'rate_limited', waitMs: wait });
      return;
    }
    if (st === 'login') return block(p, 'logged_out');
    if (st === 'http' && (res.code === 401 || res.code === 403)) return block(p, `auth_${res.code}`);
    if (st === 'unsupported') return block(p, 'unsupported');
    if (st === 'http') return fail(p, httpReason(res.code));
    if (st === 'timeout') return fail(p, res.reason === 'frozen' ? 'frozen' : 'timeout');
    return fail(p, PROVIDER_REASONS.includes(res?.reason) ? res.reason : 'unknown');
  }

  function fail(p, reason, extra = {}) {
    p.consecutiveFailures++;
    const wait = backoffMs(p.consecutiveFailures);
    p.backoffUntil = clock.now() + wait;
    p.nextDueAt = p.backoffUntil;
    log(p.id, 'failure', { reason, waitMs: wait, ...extra });
    maybeFallback(p);
  }

  async function attempt(p, trigger) {
    p.inFlight = true;
    const gen = p.generation;
    p.lastAttemptAt = clock.now();
    const got = acquireTab(p);
    if (got.stopped) return;
    if (got.cap) {
      p.inFlight = false;
      p.mode = 'standard';
      p.intervalMin = cfg.fallbackIntervalMin;
      p.nextDueAt = clock.now() + p.intervalMin * MIN;
      log(p.id, 'tab_cap_fallback');
      persist();
      return;
    }
    const { tabId } = got;
    log(p.id, 'attempt');
    let res;
    const deadline = new Promise((resolve) => { aborts[p.id] = () => resolve(TIMEOUT); });
    try {
      res = await Promise.race([source.read(p.id, { tabId, mode: p.mode, trigger }), deadline]);
    } catch (e) {
      res = THREW;
    }
    delete aborts[p.id];
    if (gen !== p.generation || !running) {
      log(p.id, 'discarded_after_stop');
      return;
    }
    p.inFlight = false;
    if (res === TIMEOUT) {
      // The hung read is abandoned: its late result can no longer land, and
      // its tab is released so the next cycle starts clean.
      releaseTab(p);
      fail(p, 'timeout');
      persist();
      return;
    }
    if (p.mode !== 'resident' && p.tabId != null) releaseTab(p);
    if (res === THREW) fail(p, 'read_threw');
    else handleResult(p, res);
    persist();
  }

  function scheduleFirst(p) {
    p.nextDueAt = Math.max(clock.now() + jitter(), p.backoffUntil || 0);
  }

  function applyIntent() {
    const intent = local.get('labIntent') || {};
    for (const p of Object.values(state)) {
      const i = intent[p.id];
      if (!i) continue;
      p.status = i.status;
      p.blockReason = i.blockReason;
      p.backoffUntil = Math.max(p.backoffUntil || 0, finiteNonNeg(i.backoffUntil) || 0);
    }
  }

  return {
    config: cfg,
    approvedUrl: (id) => approvedUrl[id],
    state: () => structuredClone(state),
    ledger: () => [...ledger.keys()],

    start() {
      if (!cfg.optIn) {
        log(null, 'start_refused', { reason: 'not_opted_in' });
        return { started: false, reason: 'not_opted_in' };
      }
      running = true;
      applyIntent();
      for (const p of Object.values(state)) {
        if (p.nextDueAt == null) scheduleFirst(p);
      }
      log(null, 'started');
      persist();
      return { started: true };
    },

    // One alarm wake-up. Never issues more than one read per provider.
    tick() {
      if (!running) return Promise.resolve([]);
      const now = clock.now();
      const work = [];
      for (const p of Object.values(state)) {
        if (p.inFlight && p.lastAttemptAt != null && now - p.lastAttemptAt >= cfg.deadlineMs && aborts[p.id]) {
          log(p.id, 'deadline', { reason: 'timeout' });
          aborts[p.id]();
          continue;
        }
        if (STOP_STATUSES.has(p.status)) continue;
        if (p.nextDueAt == null) continue;
        const dueAt = Math.max(p.nextDueAt, p.backoffUntil || 0);
        if (now < dueAt) continue;
        if (p.inFlight) {
          log(p.id, 'skip', { reason: 'in_flight' });
          p.nextDueAt = now + p.intervalMin * MIN;
          continue;
        }
        const overdue = now - dueAt;
        const intervalMs = p.intervalMin * MIN;
        // Alarms do not fire while the machine sleeps; a late wake-up is a
        // coverage gap, and the catch-up read is deferred instead of bursting.
        if (overdue > cfg.sleepSlackMs) {
          const missed = Math.floor(overdue / intervalMs);
          log(p.id, 'gap', { reason: 'sleeping', missed, overdueMs: overdue });
          p.nextDueAt = now + cfg.catchupDeferMs;
          continue;
        }
        if (!online()) {
          log(p.id, 'skip', { reason: 'offline' });
          p.nextDueAt = now + intervalMs;
          continue;
        }
        work.push(attempt(p, 'scheduled'));
      }
      persist();
      return Promise.all(work);
    },

    pause(id) {
      const ids = id ? [id] : Object.keys(state);
      for (const k of ids) {
        const p = state[k];
        releaseTab(p);
        pauseFor(p, 'user');
      }
      persist();
    },

    // Only stopped providers resume; resuming an active one is a no-op so it
    // can never orphan its tab or open a duplicate. Retry-After still holds.
    resume(id) {
      const ids = id ? [id] : Object.keys(state);
      for (const k of ids) {
        const p = state[k];
        if (!STOP_STATUSES.has(p.status)) { log(k, 'resume_noop'); continue; }
        if (p.tabId != null) releaseTab(p);
        Object.assign(p, freshState(k), { generation: p.generation + 1, backoffUntil: p.backoffUntil });
        scheduleFirst(p);
        log(k, 'resumed');
      }
      persist();
    },

    stop() {
      running = false;
      for (const p of Object.values(state)) {
        p.generation++;
        p.inFlight = false;
        aborts[p.id]?.();
        releaseTab(p);
      }
      log(null, 'stopped');
      persist();
    },

    // Called on a fresh service-worker / collector instance. Never opens a
    // tab. Adopts only exactly-owned resident tabs, closes only exactly-owned
    // tabs it no longer needs, pauses providers whose resident tab vanished
    // or was navigated while the worker was asleep, and leaves every other
    // tab (including marked tabs it cannot prove it owns) untouched.
    recover() {
      const saved = session.get('labBook');
      const book = saved?.book || {};
      const summary = { adopted: [], closed: [], forgotten: [], leftNavigated: [], leftUnowned: [] };
      for (const p of Object.values(state)) {
        const b = book[p.id];
        if (b) Object.assign(p, {
          mode: b.mode, intervalMin: b.intervalMin, nextDueAt: b.nextDueAt, tabId: b.tabId,
          consecutiveFailures: b.consecutiveFailures, rateLimitHits: b.rateLimitHits, backoffUntil: b.backoffUntil,
        });
      }
      applyIntent();
      ledger.clear();
      for (const e of saved?.ledger || []) {
        if (state[e.provider] && e.url === approvedUrl[e.provider]) ledger.set(e.id, { provider: e.provider, url: e.url });
      }
      const wasRunning = !!saved?.running && cfg.optIn;
      for (const [id, entry] of [...ledger]) {
        const p = state[entry.provider];
        const chk = ownedTab(id);
        const isResident = p.tabId === id && p.mode === 'resident';
        if (!chk.owned) {
          ledger.delete(id);
          if (chk.navigated) { summary.leftNavigated.push(id); log(p.id, 'tab_left_open', { reason: 'tab_navigated' }); }
          else summary.forgotten.push(id);
          if (isResident) {
            p.tabId = null;
            if (!STOP_STATUSES.has(p.status)) pauseFor(p, chk.navigated ? 'tab_navigated' : 'tab_lost');
          }
          continue;
        }
        if (isResident && wasRunning && !STOP_STATUSES.has(p.status)) { summary.adopted.push(id); continue; }
        if (p.tabId === id) p.tabId = null;
        closeOwned(id);
        summary.closed.push(id);
      }
      for (const p of Object.values(state)) {
        if (p.tabId != null && !ledger.has(p.tabId)) {
          const wasResident = p.mode === 'resident';
          summary.forgotten.push(p.tabId);
          p.tabId = null;
          if (wasResident && !STOP_STATUSES.has(p.status)) pauseFor(p, 'tab_lost');
        }
        // A transient read that was in flight when the worker died is gone.
        p.inFlight = false;
      }
      // Marked tabs with the exact approved URL that we cannot prove we own
      // (e.g. restored by the browser with new ids) are left open, and their
      // provider is paused so starting again cannot create a duplicate.
      for (const t of tabs.query()) {
        if (ledger.has(t.id)) continue;
        const owner = Object.keys(approvedUrl).find((k) => approvedUrl[k] === t.url);
        if (!owner) continue;
        summary.leftUnowned.push(t.id);
        const p = state[owner];
        if (!STOP_STATUSES.has(p.status)) pauseFor(p, 'unowned_lab_tab');
        log(owner, 'unowned_lab_tab', { reason: 'unowned_lab_tab' });
      }
      running = wasRunning;
      log(null, 'recovered', { adopted: summary.adopted.length, closed: summary.closed.length, leftUnowned: summary.leftUnowned.length });
      persist();
      return summary;
    },

    isRunning: () => running,
  };
}
