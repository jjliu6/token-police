// Chief Token Officer Service Worker (Recovery R1 Rebuild)
// Coordinates:
// 1. Quiet & manual quota refresh (quiet NEVER steals foreground focus)
// 2. IndexedDB Analytics recording (tracking periods, gaps, health)
// 3. Atomic serialized unified Ask AIs / Bring Back / Audit task lifecycle
// 4. Strict sender / top-frame / host authorization and transient payload cleanup
// Zero captureVisibleTab, zero conversation text in persistent storage/logs.

importScripts(
  'analytics-normalize.js',
  'analytics-store.js',
  'quota-core.js',
  'agents.js',
  'i18n.js',
  'update.js',
  'capture-logs.js',
  'review.js',
  'activities.js',
  'feature-logs.js',
  'router-core.js',
);

let refreshing = false;
const scrapeTabs = {};
const scrapeBook = {};
let quietRunning = false;
let batchClaimed = false;
let booting = Promise.resolve();

const LIGHT_PAGE_MS = 25000;
const HEAVY_PAGE_MS = 50000;
const QUIET_PAGE_MS = 40000;
const CLOSE_ALARM = 'scrapeClose';
const SOON_ALARM = 'quietRefreshSoon';
const QUIET_CATCHUP_MS = 2 * 60 * 1000;
const QUIET_DEFER_MIN = 1;
const QUIET_SKEW_MS = 5000;
const SCRAPE_NUDGE_MS = 8000;
const TASK_TTL_MS = 24 * 3600000;

function quietDeadlineMs(url) {
  return /^https:\/\/(claude\.ai|grok\.com)\//.test(url) ? HEAVY_PAGE_MS : QUIET_PAGE_MS;
}

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

function clearBadge() {
  if (chrome.action && chrome.action.setBadgeText) {
    chrome.action.setBadgeText({ text: '' });
  }
}

// ---------------------------------------------------------------------------
// Sender / Origin / Frame Security Guards
// ---------------------------------------------------------------------------

const AGENT_HOSTS = {
  'claude-code': ['claude.ai'],
  codex: ['chatgpt.com'],
  'grok-build': ['grok.com'],
  cursor: ['cursor.com'],
  'grok-bot': ['cursor.com'],
  gemini: ['gemini.google.com'],
};

const ALL_AI_HOSTS = ['claude.ai', 'chatgpt.com', 'grok.com', 'cursor.com', 'gemini.google.com'];

function hostFromUrl(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
}

function isTopFrameSender(sender) {
  return !sender || sender.frameId == null || sender.frameId === 0;
}

function isExtensionSender(sender) {
  if (!sender) return true; // unit-test harness without sender metadata
  const myId = chrome.runtime && chrome.runtime.id;
  if (myId && sender.id && sender.id !== myId) return false;
  if (typeof sender.url === 'string' && sender.url) {
    const extPrefix = (chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL('') : 'chrome-extension://';
    return sender.url.startsWith(extPrefix);
  }
  return !sender.tab;
}

function isAllowedAiTabSender(sender) {
  if (!sender || !sender.tab || !isTopFrameSender(sender)) return false;
  if (chrome.runtime && chrome.runtime.id && sender.id && sender.id !== chrome.runtime.id) return false;
  const host = hostFromUrl(sender.tab.url);
  return ALL_AI_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

function isAgentHostSender(agentId, sender) {
  const allowed = AGENT_HOSTS[agentId];
  if (!allowed || !sender || !sender.tab || !isTopFrameSender(sender)) return false;
  const host = hostFromUrl(sender.tab.url);
  return allowed.some((h) => host === h || host.endsWith('.' + h));
}

// ---------------------------------------------------------------------------
// Storage Helpers & Serialized Queues (No Get->Modify->Set Races)
// ---------------------------------------------------------------------------

function getLocal(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, (res) => resolve(res || {})));
}

function setLocal(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, () => { void chrome.runtime.lastError; resolve(); }));
}

function sessionArea() {
  return chrome.storage && chrome.storage.session;
}

function sessionGet(keys) {
  return new Promise((resolve) => {
    const area = sessionArea();
    if (!area) return resolve({});
    area.get(keys, (res) => { void chrome.runtime.lastError; resolve(res || {}); });
  });
}

function sessionSet(obj) {
  return new Promise((resolve) => {
    const area = sessionArea();
    if (!area) return resolve();
    area.set(obj, () => { void chrome.runtime.lastError; resolve(); });
  });
}

let writeQueue = Promise.resolve();
let taskQueue = Promise.resolve();

function serializeTask(fn) {
  const run = () => Promise.resolve().then(fn);
  const next = taskQueue.then(run, run);
  taskQueue = next.then(() => {}, () => {});
  return next;
}

// ---------------------------------------------------------------------------
// Alarms, Quiet Refresh (STRICTLY background / active: false) & Update Check
// ---------------------------------------------------------------------------

function ensureAlarm(name, info) {
  if (!chrome.alarms) return;
  chrome.alarms.get(name, (existing) => {
    void chrome.runtime.lastError;
    if (!existing) chrome.alarms.create(name, info);
  });
}

function syncAlarm() {
  if (!chrome.alarms) return;
  chrome.storage.local.get(['autoRefresh', 'autoRefreshInterval'], (res) => {
    const mins = resolveAutoRefreshMinutes(res);
    if (!mins) {
      chrome.alarms.clear('quietRefresh', () => void chrome.runtime.lastError);
      chrome.alarms.clear(SOON_ALARM, () => void chrome.runtime.lastError);
      return;
    }
    chrome.alarms.get('quietRefresh', (existing) => {
      void chrome.runtime.lastError;
      if (existing && existing.periodInMinutes === mins) return;
      chrome.alarms.create('quietRefresh', { periodInMinutes: mins });
    });
  });
}

function uniqueUrls(list, pick) {
  const seen = {};
  const out = [];
  list.forEach((a) => {
    if (pick && !pick(a)) return;
    a.scrape.forEach((u) => { if (!seen[u]) { seen[u] = true; out.push(u); } });
  });
  return out;
}

function quietGapMs(mins) {
  return Math.max(0, mins * 60000 - QUIET_SKEW_MS);
}

async function deferQuietCatchup(alarm) {
  const scheduled = alarm && alarm.scheduledTime;
  const age = scheduled ? Date.now() - scheduled : 0;
  const catchup = alarm && alarm.name === 'quietRefresh' && age > QUIET_CATCHUP_MS;
  const soonStale = alarm && alarm.name === SOON_ALARM && age > QUIET_CATCHUP_MS;
  if (!catchup && !soonStale) return false;
  const sess = await sessionGet(['deferredQuiet']);
  const deferredAt = sess.deferredQuiet || 0;
  const recentlyDeferred = deferredAt && Date.now() - deferredAt < 10 * 60000;
  if (!recentlyDeferred) {
    await sessionSet({ deferredQuiet: Date.now() });
    chrome.alarms.create(SOON_ALARM, { delayInMinutes: QUIET_DEFER_MIN });
    return true;
  }
  if (alarm.name === 'quietRefresh') return true;
  return false;
}

// Q11: Quiet auto-check ALWAYS uses active: false (background only, never steals focus).
async function runQuietRefresh(alarm) {
  if (refreshing || quietRunning) return;
  quietRunning = true;
  try {
    await booting;
    const res = await getLocal(['autoRefresh', 'autoRefreshInterval', 'quietRefreshAt', 'enabledAgents']);
    const mins = resolveAutoRefreshMinutes(res);
    if (!mins) return;
    if (res.quietRefreshAt && Date.now() - res.quietRefreshAt < quietGapMs(mins)) return;
    if (await deferQuietCatchup(alarm)) return;
    const started = Date.now();
    await setLocal({ quietRefreshAt: started });
    const en = res.enabledAgents || {};
    const list = AGENTS.filter((a) => en[a.id] !== false);
    await sessionSet({ quietBatch: { started, trigger: 'automatic' } });
    await Promise.all(uniqueUrls(list).map((u) => openAndWait(u, false, quietDeadlineMs(u), 'automatic')));
    await recordRefreshFailures(list, started, 'automatic');
    await sessionSet({ quietBatch: null });
  } finally {
    quietRunning = false;
  }
}

function syncUpdateAlarm() {
  if (!chrome.alarms) return;
  chrome.storage.local.get(['checkUpdates'], (res) => {
    if (res.checkUpdates !== false) ensureAlarm('updateCheck', { periodInMinutes: UPDATE_INTERVAL_MS / 60000 });
    else chrome.alarms.clear('updateCheck', () => void chrome.runtime.lastError);
  });
}

async function checkForUpdate(force) {
  if (typeof fetch !== 'function') return;
  const res = await getLocal(['checkUpdates', 'updateCheck']);
  if (res.checkUpdates === false) return;
  const prev = res.updateCheck || {};
  const now = Date.now();
  if (!force) {
    if (prev.checkedAt && now - prev.checkedAt < UPDATE_INTERVAL_MS) return;
    if (prev.failedAt && now - prev.failedAt < UPDATE_RETRY_MS) return;
  }
  try {
    const r = await fetch(UPDATE_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const body = await r.json();
    const latest = parseVersionTag(body && body.tag_name);
    if (!latest) throw new Error('no version tag in response');
    chrome.storage.local.set({ updateCheck: { checkedAt: now, latest, url: UPDATE_PAGE } });
  } catch (e) {
    chrome.storage.local.set({ updateCheck: Object.assign({}, prev, { failedAt: now }) });
  }
}

if (chrome.alarms && chrome.alarms.onAlarm && chrome.alarms.onAlarm.addListener) {
  chrome.alarms.onAlarm.addListener((al) => {
    if (!al) return;
    if (al.name === 'quietRefresh' || al.name === SOON_ALARM) return runQuietRefresh(al);
    if (al.name === CLOSE_ALARM) return enforceScrapeDeadlines();
    if (al.name === 'updateCheck') checkForUpdate(true);
  });
}

if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch) return;
    if (ch.autoRefresh || ch.autoRefreshInterval) syncAlarm();
    if (ch.checkUpdates) {
      syncUpdateAlarm();
      if (ch.checkUpdates.newValue === false) chrome.storage.local.remove('updateCheck', () => void chrome.runtime.lastError);
      else checkForUpdate(true);
    }
  });
}

syncAlarm();
clearBadge();
syncUpdateAlarm();
checkForUpdate(false);
booting = Promise.all([
  recoverScrapeTabs().catch(() => {}),
  pruneStalePendingAndTasks().catch(() => {}),
]);

function setRefresh(partial) {
  chrome.storage.local.get(['refresh'], (res) => {
    chrome.storage.local.set({ refresh: Object.assign({ running: false }, res && res.refresh, partial) });
  });
}

// ---------------------------------------------------------------------------
// Notifications (Low Quota & Move Reminder — Same Tightest-Window Contract)
// ---------------------------------------------------------------------------

const LOW_THRESHOLDS = [15, 5];
const MOVE_WINDOW_MS = 2 * 3600000;
const MOVE_DROP_PCT = 10;
const MOVE_COOLDOWN_MS = 2 * 3600000;

function maybeNotify(a, oldPct, pct, mainLimit) {
  if (!chrome.notifications || oldPct == null || pct == null) return;
  const crossed = LOW_THRESHOLDS.filter((T) => oldPct > T && pct <= T);
  if (!crossed.length) return;
  chrome.storage.local.get(['notifyLow', 'uiLang'], (res) => {
    if (res && res.notifyLow === false) return;
    applyStoredLang(res && res.uiLang);
    const meta = AGENTS.find((x) => x.id === a.id);
    const reset = (mainLimit && mainLimit.resets_text) || (a.limits && a.limits[0] && a.limits[0].resets_text);
    const pctText = typeof formatQuotaPct === 'function' ? formatQuotaPct(pct).replace(/%$/, '') : String(pct);
    chrome.notifications.create('low-' + a.id + '-' + crossed[crossed.length - 1], {
      type: 'basic',
      iconUrl: 'icons/mark-128.png',
      title: t('lowTitle', { name: (meta && meta.name) || a.id, n: pctText }),
      message: reset ? t('lowBodyR', { r: reset }) : t('lowBody'),
    }, () => void chrome.runtime.lastError);
  });
}

function recentBurn(hist, id, now) {
  const seg = hist.filter((h) => h.id === id && h.t >= now - MOVE_WINDOW_MS && h.t <= now)
    .sort((x, y) => x.t - y.t);
  if (seg.length < 2) return 0;
  let start = 0;
  for (let i = 1; i < seg.length; i++) { if (seg[i].pct > seg[i - 1].pct + 2) start = i; }
  const a = seg[start], b = seg[seg.length - 1];
  return a === b ? 0 : a.pct - b.pct;
}

function maybeMoveNudge(a, hist) {
  if (!chrome.notifications) return;
  const now = a.scraped_at;
  const burn = recentBurn(hist, a.id, now);
  if (burn <= MOVE_DROP_PCT) return;
  chrome.storage.local.get(['moveReminder', 'moveNudgedAt', 'uiLang'], (res) => {
    if (res && res.moveReminder === false) return;
    const last = (res && res.moveNudgedAt && res.moveNudgedAt[a.id]) || 0;
    if (now - last < MOVE_COOLDOWN_MS) return;
    applyStoredLang(res && res.uiLang);
    const meta = AGENTS.find((x) => x.id === a.id);
    chrome.notifications.create('move-' + a.id + '-' + now, {
      type: 'basic',
      iconUrl: 'icons/mark-128.png',
      title: t('moveTitle', { name: (meta && meta.name) || a.id, n: Math.round(burn) }),
      message: t('moveBody'),
    }, () => void chrome.runtime.lastError);
    const stamp = Object.assign({}, res && res.moveNudgedAt, { [a.id]: now });
    const moveNudge = makeMoveNudge(a.id, (meta && meta.name) || a.id, burn, now);
    chrome.storage.local.set({ moveNudgedAt: stamp, moveNudge });
  });
}

function makeMoveNudge(id, name, burn, now) {
  const pool = (typeof ACTS === 'object' && ACTS && ACTS.high) || [];
  const actId = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  const row = actId && typeof ACT_BY_ID === 'object' ? ACT_BY_ID[actId] : null;
  return {
    id,
    name,
    burn: Math.round(burn),
    at: now,
    act: row ? { en: row.en, zh: row.zh, fr: row.fr } : null,
  };
}

// ---------------------------------------------------------------------------
// Quota Persistence & IndexedDB Analytics Recording (#97 Contract)
// ---------------------------------------------------------------------------

const analyticsStore = analyticsCreateStore(typeof indexedDB !== 'undefined' ? indexedDB : null);
const ANALYTICS_WRITE_TIMEOUT_MS = 4000;

function noteAnalyticsHealth(prev, code) {
  const was = prev && prev.status === 'error' ? prev.code : null;
  if (was === code) return Promise.resolve();
  const next = code
    ? { status: 'error', code, at: Date.now() }
    : { status: 'ok', at: Date.now() };
  return new Promise((resolve) => chrome.storage.local.set({ analyticsHealth: next }, resolve));
}

async function recordAnalytics(a, ctl, health, intervalMin) {
  if (!analyticsStore.available || (ctl && ctl.paused)) return;
  try {
    const got = analyticsObservations(a, { now: Date.now(), intervalMin });
    if (!got.obs.length) return;
    await analyticsWithTimeout(analyticsStore.write(got.obs, ctl), ANALYTICS_WRITE_TIMEOUT_MS);
    await noteAnalyticsHealth(health, null);
  } catch (e) {
    await noteAnalyticsHealth(health, taErrorCode(e)).catch(() => {});
  }
}

async function recordAnalyticsFailure(agentId, t, type, reason, ctl, health) {
  if (!analyticsStore.available || (ctl && ctl.paused)) return;
  try {
    await analyticsWithTimeout(analyticsStore.event(agentId, t, type, reason), ANALYTICS_WRITE_TIMEOUT_MS);
  } catch (e) {
    await noteAnalyticsHealth(health, taErrorCode(e)).catch(() => {});
  }
}

function saveAgent(a) {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.get([
      'agents', 'history', 'captureLogs', 'latestAttempts',
      'analyticsCtl', 'analyticsHealth', 'autoRefresh', 'autoRefreshInterval',
    ], (res) => {
      const map = res.agents || {};
      const timestamp = Number(a.scraped_at) || Date.now();
      const seg = analyticsCurrentSeg(res.analyticsCtl, a.id);
      const started = timestamp - Math.max(0, Number(a.capture_duration_ms) || 0);
      const boundary = (res.analyticsCtl && res.analyticsCtl.segTimes && res.analyticsCtl.segTimes[a.id]) || 0;
      if (started < boundary) return resolve();
      const prev = map[a.id] && (map[a.id].seg || 0) === seg ? map[a.id] : null;
      const hasMeter = Array.isArray(a.limits);
      const previousAt = prev ? (prev.quota_at != null ? prev.quota_at : prev.scraped_at) : null;
      if (previousAt != null && timestamp < (hasMeter ? previousAt : prev.scraped_at)) return resolve();

      const merged = Object.assign({}, a.id === 'cursor' ? prev : null, a, { seg });
      merged.quota_at = hasMeter ? timestamp : (previousAt != null ? previousAt : null);
      if (hasMeter) {
        merged.incomplete = !!a.incomplete;
        merged.quota_interval = resolveAutoRefreshMinutes(res);
      }
      map[a.id] = merged;

      const view = quotaView(a, timestamp);
      const main = view.live ? view.selected : null;
      const pct = main ? main.percent_left : null;
      const hist = Array.isArray(res.history) ? res.history.slice() : [];
      for (const limit of view.limits) {
        const key = analyticsLimitKey(a.id, limit.label);
        const def = analyticsWindowDef(a.id, key);
        if (!def || quotaScope(a.id, limit) !== 'eligible' || !analyticsValidPct(limit.percent_left)) continue;
        const last = quotaHistory(hist, merged, limit).at(-1);
        if (!last || timestamp - last.t > 300000 || Math.abs(last.pct - limit.percent_left) >= 1 ||
            (last.resetAt != null && last.resetAt <= timestamp)) {
          hist.push({ id: a.id, t: timestamp, pct: limit.percent_left, key, rev: def.rev, seg, resetAt: quotaReset(limit, timestamp) });
        }
      }
      if (hist.length > 1200) hist.splice(0, hist.length - 1200);
      if (main) {
        const same = prev && Array.isArray(prev.limits) ? prev.limits.find((l) => l && quotaScope(a.id, l) === 'eligible' &&
          analyticsLimitKey(a.id, l.label) === analyticsLimitKey(a.id, main.label)) : null;
        const priorReset = same && quotaReset(same, previousAt);
        if (same && analyticsValidPct(same.percent_left) && (priorReset == null || priorReset > timestamp)) {
          maybeNotify(merged, same.percent_left, pct, main);
        }
        maybeMoveNudge(merged, quotaCycle(quotaHistory(hist, merged, main), timestamp));
      }
      const log = {
        timestamp,
        attempted_at: timestamp,
        status: 'success',
        agent_id: a.id,
        agent_name: merged.name || (AGENTS.find((x) => x.id === a.id) || {}).name || a.id,
        trigger: a.capture_trigger || 'page',
        duration_ms: Math.max(0, Number(a.capture_duration_ms) || 0),
        reason: '',
        percent_left: pct,
        limits: view.limits.map((limit) => ({
          label: limit.label == null ? '' : String(limit.label),
          percent_left: limit.percent_left == null ? null : Number(limit.percent_left),
          resets_text: limit.resets_text == null ? null : String(limit.resets_text),
        })),
        tokens_total: a.tokens && a.tokens.total != null ? a.tokens.total : null,
        credits: merged.credits == null ? null : String(merged.credits),
        plan: merged.plan == null ? null : String(merged.plan),
        source_url: sanitizeSourceUrl(a.capture_source_url),
        extension_version: chrome.runtime.getManifest().version,
      };
      const logs = pruneCaptureLogs([...(res.captureLogs || []), log], timestamp);
      const latestAttempts = Object.assign({}, res.latestAttempts);
      const prevAttempt = quotaAttempt(res, a.id);
      if (hasMeter && !(prevAttempt && prevAttempt.attempted_at > timestamp)) {
        latestAttempts[a.id] = {
          status: 'success',
          attempted_at: timestamp,
          duration_ms: log.duration_ms,
          reason: '',
          trigger: log.trigger,
          seg,
        };
      }
      chrome.storage.local.set({ agents: map, history: hist, captureLogs: logs, latestAttempts }, () => {
        recordAnalytics(a, res.analyticsCtl, res.analyticsHealth, resolveAutoRefreshMinutes(res)).then(resolve, resolve);
      });
    });
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

function saveCaptureDetail(agentId, detail) {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.get(['captureLogs'], (res) => {
      const logs = (res.captureLogs || []).slice();
      for (let i = logs.length - 1; i >= 0; i--) {
        const log = logs[i];
        if (!log || log.agent_id !== agentId) continue;
        if (log.status !== 'success' || Date.now() - (Number(log.timestamp) || 0) > 2 * 60000) break;
        logs[i] = Object.assign({}, log, { detail: String(detail || '').slice(0, 1500) });
        chrome.storage.local.set({ captureLogs: logs }, resolve);
        return;
      }
      resolve();
    });
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

function saveFailedAttempt(agent, status, reason, trigger, started, sourceUrl, detail) {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.get(['captureLogs', 'latestAttempts', 'analyticsCtl', 'analyticsHealth'], (res) => {
      const timestamp = Date.now();
      const seg = analyticsCurrentSeg(res.analyticsCtl, agent.id);
      const boundary = (res.analyticsCtl && res.analyticsCtl.segTimes && res.analyticsCtl.segTimes[agent.id]) || 0;
      if (started < boundary) return resolve();
      const log = {
        timestamp,
        attempted_at: timestamp,
        status: status === 'missing' ? 'missing' : 'failed',
        agent_id: agent.id,
        agent_name: agent.name || agent.id,
        trigger,
        duration_ms: Math.max(0, timestamp - started),
        reason: reason || 'read_failed',
        percent_left: null,
        limits: [],
        tokens_total: null,
        credits: null,
        plan: null,
        source_url: sanitizeSourceUrl(sourceUrl || agent.page),
        extension_version: chrome.runtime.getManifest().version,
        detail: detail ? String(detail).slice(0, 1500) : '',
      };
      const logs = pruneCaptureLogs([...(res.captureLogs || []), log], timestamp);
      const latestAttempts = Object.assign({}, res.latestAttempts, {
        [agent.id]: {
          status: log.status,
          attempted_at: timestamp,
          duration_ms: log.duration_ms,
          reason: log.reason,
          trigger,
          seg,
        },
      });
      chrome.storage.local.set({ captureLogs: logs, latestAttempts }, () => {
        recordAnalyticsFailure(agent.id, timestamp, log.status === 'missing' ? 'missing' : 'fail', log.reason, res.analyticsCtl, res.analyticsHealth)
          .then(resolve, resolve);
      });
    });
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

function clearCaptureLogs() {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.set({ captureLogs: [] }, resolve);
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

async function recordRefreshFailures(list, started, trigger) {
  const res = await getLocal(['agents', 'latestAttempts', 'analyticsCtl']);
  const map = res.agents || {};
  const fresh = (id) => {
    const seg = analyticsCurrentSeg(res.analyticsCtl, id);
    return !!(map[id] && (map[id].seg || 0) === seg && (map[id].quota_at ?? map[id].scraped_at) >= started);
  };
  const reported = (id) => {
    const att = quotaAttempt(res, id);
    return !!(att && att.status !== 'success' && att.attempted_at >= started);
  };
  const statuses = {};
  for (const agent of list) {
    if (fresh(agent.id)) { statuses[agent.id] = 'ok'; continue; }
    const missing = agent.id === 'grok-bot' && fresh('cursor');
    statuses[agent.id] = missing ? 'missing' : 'fail';
    if (reported(agent.id)) continue;
    await saveFailedAttempt(
      agent,
      missing ? 'missing' : 'failed',
      missing ? 'section_missing' : 'tab_timeout',
      trigger,
      started,
      agent.id === 'grok-bot' ? 'https://cursor.com/dashboard/spending' : agent.page,
    );
  }
  return statuses;
}

// ---------------------------------------------------------------------------
// Panel Intent & Shortcuts
// ---------------------------------------------------------------------------

let panelIntent = null;
const PANEL_INTENT_TTL_MS = 15000;

function openPanelWithIntent(windowId, intent, extra, done) {
  panelIntent = intent ? {
    intent,
    extra: extra || null,
    at: Date.now(),
    id: Date.now() + ':' + Math.random().toString(36).slice(2, 7),
  } : null;
  const pushed = panelIntent;
  const finish = (ok) => {
    if (ok && pushed) {
      try {
        chrome.runtime.sendMessage({
          type: 'panelIntent',
          intent: pushed.intent,
          extra: pushed.extra,
          id: pushed.id,
          windowId,
        }, () => void chrome.runtime.lastError);
      } catch (e) {}
    }
    logFeature('panel_open', { intent: intent || 'panel', ok: !!ok });
    if (done) done(!!ok);
  };
  try {
    if (!chrome.sidePanel || !chrome.sidePanel.open || windowId == null) return finish(false);
    chrome.sidePanel.open({ windowId }).then(() => finish(true), () => finish(false));
  } catch (e) {
    finish(false);
  }
}

function takePanelIntent(now) {
  const it = panelIntent;
  panelIntent = null;
  if (!it || (now || Date.now()) - it.at > PANEL_INTENT_TTL_MS) return null;
  return it;
}

function publishShortcut() {
  if (!chrome.commands || !chrome.commands.getAll) return;
  chrome.commands.getAll((list) => {
    const cmd = (list || []).find((c) => c && c.name === 'crosscheck');
    chrome.storage.local.set({ crosscheckShortcut: (cmd && cmd.shortcut) || '' });
  });
}
publishShortcut();

if (chrome.commands && chrome.commands.onCommand && chrome.commands.onCommand.addListener) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'crosscheck') return;
    openPanelWithIntent(tab && tab.windowId, 'ask', { taskId: 'second' });
  });
}

// ---------------------------------------------------------------------------
// Atomic Serialized Task Store & Transient Pending Prefills
// Zero conversation text stored in persistent chrome.storage.local!
// ---------------------------------------------------------------------------

async function getPendingStore() {
  if (sessionArea()) {
    const res = await sessionGet(['dispatchPending']);
    return (res && res.dispatchPending) || {};
  }
  const res = await getLocal(['dispatchPending']);
  return (res && res.dispatchPending) || {};
}

async function setPendingStore(map) {
  if (sessionArea()) {
    await sessionSet({ dispatchPending: map });
    return;
  }
  await setLocal({ dispatchPending: map });
}

function putPendingAtomic(tabId, job) {
  return serializeTask(async () => {
    const cur = await getPendingStore();
    const next = putDispatchPending(cur, tabId, job);
    await setPendingStore(next);
    return next;
  });
}

function claimDispatchFill(tabId, expectedHost) {
  return serializeTask(async () => {
    const cur = await getPendingStore();
    const key = String(tabId);
    const existing = cur && (cur[key] || cur[tabId]);
    if (!existing || !existing.prompt) return null;
    if (expectedHost && existing.host && existing.host.toLowerCase() !== expectedHost.toLowerCase()) {
      return null;
    }
    const taken = takeDispatchPending(cur, tabId);
    await setPendingStore(taken.map);
    return taken.job;
  });
}

async function pruneStalePendingAndTasks() {
  return serializeTask(async () => {
    const tabs = await queryTabs();
    const liveIds = new Set(tabs.map((t) => String(t.id)));
    const curPending = await getPendingStore();
    const prunedPending = pruneDispatchPending(curPending, [...liveIds]);
    await setPendingStore(prunedPending);

    const stored = await getLocal(['tpTasks']);
    const now = Date.now();
    const list = Array.isArray(stored.tpTasks) ? stored.tpTasks : [];
    const next = list
      .filter((t) => t && now - (t.updatedAt || t.createdAt || 0) < TASK_TTL_MS)
      .map((t) => {
        if (t.targetTabId != null && !liveIds.has(String(t.targetTabId)) && !['returned', 'cancelled', 'closed'].includes(t.state)) {
          return Object.assign({}, t, { state: 'closed', updatedAt: now });
        }
        return t;
      });
    await setLocal({ tpTasks: next });
  });
}

function upsertTasksAtomic(mutator) {
  return serializeTask(async () => {
    const stored = await getLocal(['tpTasks']);
    const now = Date.now();
    const cur = (Array.isArray(stored.tpTasks) ? stored.tpTasks : [])
      .filter((t) => t && now - (t.updatedAt || t.createdAt || 0) < TASK_TTL_MS);
    const result = mutator(cur, now);
    const next = Array.isArray(result && result.tasks) ? result.tasks : cur;
    await setLocal({ tpTasks: next.slice(-40) });
    return result;
  });
}

function countActiveTasks(tasks) {
  return (tasks || []).filter((t) => t && !['returned', 'cancelled', 'closed', 'fill_failed'].includes(t.state)).length;
}

async function createUnifiedTasks(spec) {
  const targets = Array.isArray(spec.targets) ? spec.targets.filter(Boolean) : [];
  if (!targets.length || !spec.payload) return { ok: false, reason: 'invalid_spec', tasks: [] };

  const batchId = `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const jobs = [];
  for (const targetId of targets) {
    const agent = dispatchById(targetId);
    if (!agent || !canDispatch(agent)) continue;
    const allowAuto = spec.prefillOnly === false && spec.autoSend === true && canAutoSend(agent) && !spec.attachName;
    const job = makeDispatchJob(agent, spec.payload, spec.repo || '', false, allowAuto);
    job.prefillOnly = !allowAuto;
    job.send = allowAuto;
    job.targetId = targetId;
    if (spec.attachName && spec.attachText) {
      job.attachName = spec.attachName;
      job.attachText = spec.attachText;
      if (job.fill === 'query') {
        try { const u = new URL(job.url); u.searchParams.delete('prompt'); job.url = u.toString(); } catch (e) {}
        job.fill = 'script';
        job.send = false;
        job.prefillOnly = true;
      }
    }
    if (job.fill === 'query' && spec.payload.length > 1500) {
      try { const u = new URL(job.url); u.searchParams.delete('prompt'); job.url = u.toString(); } catch (e) {}
      job.fill = 'script';
      job.send = false;
      job.prefillOnly = true;
    }
    const taskId = `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    job.taskId = taskId;
    jobs.push(job);
  }
  if (!jobs.length) return { ok: false, reason: 'no_valid_targets', tasks: [] };

  const preCheck = await upsertTasksAtomic((tasks) => {
    const active = countActiveTasks(tasks);
    if (active + jobs.length > TP_MAX_CONCURRENT_TASKS) {
      return { ok: false, reason: 'too_many_active_tasks', tasks };
    }
    return { ok: true, tasks };
  });
  if (!preCheck.ok) return { ok: false, reason: preCheck.reason, tasks: [] };

  const opened = await openDispatchJobs(jobs, {
    tile: !!spec.tile,
    screen: spec.screen,
    active: spec.active !== false && !spec.tile,
    windowId: spec.windowId,
  });

  const created = [];
  await upsertTasksAtomic((tasks, now) => {
    const next = tasks.slice();
    for (const o of opened) {
      const rec = {
        taskId: o.taskId,
        batchId,
        type: spec.taskId || 'ask',
        sourceTabId: spec.sourceTabId != null ? Number(spec.sourceTabId) : null,
        sourceWindowId: spec.sourceWindowId != null ? Number(spec.sourceWindowId) : null,
        sourceSite: spec.sourceSite || null,
        sourceConversationId: spec.sourceConversationId || null,
        sourceBranchSig: spec.sourceBranchSig || null,
        anchorIndex: spec.anchorIndex != null ? Number(spec.anchorIndex) : null,
        contentHash: spec.contentHash || null,
        targetSite: o.targetId || o.agentId,
        targetName: o.name,
        targetTabId: o.tabId != null ? Number(o.tabId) : null,
        targetUrl: o.url,
        state: o.tabId != null ? (o.fill === 'query' ? 'prefilled' : 'prepared') : 'fill_failed',
        prefillOnly: o.prefillOnly !== false,
        createdAt: now,
        updatedAt: now,
      };
      next.push(rec);
      created.push(rec);
    }
    return { tasks: next };
  });

  logFeature('task_prepared', {
    eid: `prep-${batchId}`,
    task: spec.taskId || 'ask',
    stage: 'prepared',
    source: spec.sourceSite || '',
    targets: created.map((c) => c.targetSite),
    count: created.length,
    chars: spec.payload.length,
  });

  return { ok: true, batchId, tasks: created };
}

async function handleBringBack(taskId, replyText, sender) {
  if (!taskId || !replyText || !sender || !sender.tab || !isTopFrameSender(sender)) {
    return { ok: false, reason: 'invalid_sender' };
  }
  const stored = await getLocal(['tpTasks', 'uiLang']);
  const lang = (stored && stored.uiLang) || 'en';
  const list = Array.isArray(stored.tpTasks) ? stored.tpTasks : [];
  const task = list.find((t) => t && t.taskId === taskId);
  if (!task) return { ok: false, reason: 'task_not_found' };
  if (task.targetTabId != null && Number(task.targetTabId) !== Number(sender.tab.id)) {
    return { ok: false, reason: 'tab_mismatch' };
  }
  if (task.state === 'returned') return { ok: false, reason: 'already_returned' };
  if (task.state === 'cancelled') return { ok: false, reason: 'task_cancelled' };

  const targetMeta = dispatchById(task.targetSite);
  const formatted = buildBringBackPayload(task.type, (targetMeta && targetMeta.name) || task.targetName || task.targetSite, replyText, lang);

  if (task.sourceTabId == null) {
    return { ok: false, reason: 'source_closed', fallbackText: formatted };
  }

  const srcTab = await new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.get) return resolve(null);
    chrome.tabs.get(Number(task.sourceTabId), (t) => resolve(chrome.runtime.lastError ? null : t));
  });
  if (!srcTab || srcTab.id == null) {
    return { ok: false, reason: 'source_closed', fallbackText: formatted };
  }

  // Verify source tab still hosts the expected provider origin/conversation
  const expectedHost = task.sourceSite ? hostFromUrl((buildDispatch(dispatchById(task.sourceSite), '', '') || {}).url) : '';
  if (expectedHost && hostFromUrl(srcTab.url) !== expectedHost) {
    return { ok: false, reason: 'source_navigated', fallbackText: formatted };
  }
  if (task.sourceConversationId && srcTab.url && !srcTab.url.includes(task.sourceConversationId)) {
    return { ok: false, reason: 'source_conversation_changed', fallbackText: formatted };
  }

  const writeRes = await new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.sendMessage) return resolve({ ok: false, reason: 'no_tabs_api' });
    chrome.tabs.sendMessage(Number(srcTab.id), {
      type: 'tpRestoreBringBack',
      text: formatted,
      expectedConversationId: task.sourceConversationId || null,
      expectedBranchSig: task.sourceBranchSig || null,
    }, { frameId: 0 }, (res) => {
      if (chrome.runtime.lastError || !res) return resolve({ ok: false, reason: 'source_unreachable' });
      resolve(res);
    });
  });

  if (!writeRes.ok) {
    return { ok: false, reason: writeRes.reason || 'write_refused', fallbackText: formatted };
  }

  await upsertTasksAtomic((tasks, now) => ({
    tasks: tasks.map((t) => (t.taskId === taskId ? Object.assign({}, t, { state: 'returned', updatedAt: now }) : t)),
  }));

  logFeature('bring_back', {
    eid: `back-${taskId}`,
    task: task.type,
    stage: 'returned',
    source: task.sourceSite || '',
    agent: task.targetSite || '',
    chars: formatted.length,
    ok: true,
  });

  await focusDispatchTab(srcTab.id, null);
  return { ok: true, reason: null };
}

// ---------------------------------------------------------------------------
// Message Router (Strict Authorization per Message Type)
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  // --- Content-script -> Worker (validated AI tab top-frame) ---
  if (msg.type === 'floatOpenPanel') {
    if (!isAllowedAiTabSender(sender)) { sendResponse({ ok: false }); return false; }
    const allowed = ['quota', 'ask', 'books', 'insights', 'audit', 'crosscheck', 'dispatch'];
    const intent = allowed.includes(msg.intent) ? msg.intent : 'quota';
    openPanelWithIntent(sender.tab.windowId, intent, msg.extra || null, (ok) => {
      try { sendResponse({ ok }); } catch (e) {}
    });
    return true;
  }

  if (msg.type === 'agentData' && msg.agent && typeof msg.agent.id === 'string') {
    if (!isAgentHostSender(msg.agent.id, sender)) {
      sendResponse({ ok: false, reason: 'wrong_host' });
      return false;
    }
    saveAgent(msg.agent).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'pageCaptureFailed' && typeof msg.agent_id === 'string') {
    if (!isAgentHostSender(msg.agent_id, sender)) {
      sendResponse({ ok: false, reason: 'wrong_host' });
      return false;
    }
    const agent = AGENTS.find((a) => a.id === msg.agent_id);
    if (agent) {
      const trigger = (msg.trigger === 'manual' || msg.trigger === 'automatic') ? msg.trigger : 'page';
      const reason = msg.reason || 'read_failed';
      const tab = sender && sender.tab;
      saveFailedAttempt(
        agent,
        msg.status === 'missing' ? 'missing' : 'failed',
        reason,
        trigger,
        Number(msg.started) || Date.now(),
        msg.source_url || (tab && tab.url),
        msg.detail,
      ).then(() => sendResponse({ ok: true }));
      return true;
    }
    return false;
  }

  if (msg.type === 'captureDetail' && typeof msg.agent_id === 'string' && msg.detail) {
    if (!isAgentHostSender(msg.agent_id, sender)) { sendResponse({ ok: false }); return false; }
    saveCaptureDetail(msg.agent_id, msg.detail).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'scrapeInfo') {
    const tid = sender && sender.tab && sender.tab.id;
    sendResponse(tid != null && isTopFrameSender(sender) && scrapeTabs[tid] ? scrapeTabs[tid] : null);
    return false;
  }

  if (msg.type === 'closeMe' && sender && sender.tab && sender.tab.id != null) {
    const tid = sender.tab.id;
    if (!scrapeBook[tid] && !scrapeTabs[tid]) {
      sendResponse({ ok: false, reason: 'not_owned_scrape_tab' });
      return false;
    }
    chrome.tabs.remove(tid, () => {
      void chrome.runtime.lastError;
      try { sendResponse({ ok: true }); } catch (e) {}
    });
    return true;
  }

  if (msg.type === 'dispatchClaimFill') {
    if (!sender || !sender.tab || sender.tab.id == null || !isTopFrameSender(sender)) {
      sendResponse(null);
      return false;
    }
    const host = hostFromUrl(sender.tab.url);
    claimDispatchFill(sender.tab.id, host).then((job) => sendResponse(job || null));
    return true;
  }

  if (msg.type === 'tpTaskStatus' && typeof msg.taskId === 'string') {
    if (!isAllowedAiTabSender(sender)) return false;
    const valid = ['prefilled', 'draft_kept', 'fill_failed', 'prompt_lost', 'sent', 'reply_ready'];
    if (!valid.includes(msg.outcome)) return false;
    upsertTasksAtomic((tasks, now) => ({
      tasks: tasks.map((t) => {
        if (t.taskId !== msg.taskId) return t;
        if (t.targetTabId != null && Number(t.targetTabId) !== Number(sender.tab.id)) return t;
        if (t.state === 'returned' || t.state === 'cancelled') return t;
        return Object.assign({}, t, { state: msg.outcome, updatedAt: now });
      }),
    })).then(() => {
      logFeature('task_stage', {
        eid: `st-${msg.taskId}-${msg.outcome}`,
        stage: msg.outcome,
        outcome: msg.outcome,
        host: hostFromUrl(sender.tab.url),
      });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'tpGetTabTasks') {
    if (!sender || !sender.tab || !isTopFrameSender(sender)) { sendResponse([]); return false; }
    const tid = Number(sender.tab.id);
    getLocal(['tpTasks']).then((res) => {
      const list = Array.isArray(res.tpTasks) ? res.tpTasks : [];
      sendResponse(list.filter((t) => t && Number(t.targetTabId) === tid && !['returned', 'cancelled', 'closed'].includes(t.state)));
    });
    return true;
  }

  if (msg.type === 'tpBringBack' && typeof msg.taskId === 'string') {
    if (!isAllowedAiTabSender(sender)) { sendResponse({ ok: false, reason: 'unauthorized' }); return false; }
    handleBringBack(msg.taskId, msg.replyText, sender).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'tpPageStartTask' && msg.spec) {
    if (!isAllowedAiTabSender(sender)) { sendResponse({ ok: false, reason: 'unauthorized' }); return false; }
    const spec = Object.assign({}, msg.spec, {
      sourceTabId: sender.tab.id,
      sourceWindowId: sender.tab.windowId,
      prefillOnly: true,
      autoSend: false,
    });
    createUnifiedTasks(spec).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'tpOpenAnalytics') {
    if (!isExtensionSender(sender) && !isAllowedAiTabSender(sender)) { sendResponse({ ok: false }); return false; }
    openAnalytics((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.type === 'featureLog' && typeof msg.event === 'string') {
    const host = sender && sender.tab && sender.tab.url ? hostFromUrl(sender.tab.url) : '';
    logFeature(msg.event, Object.assign({}, msg, { type: undefined, event: undefined, host: msg.host || host }));
    return false;
  }

  // --- Extension-page-only privileged commands ---
  if (msg.type === 'takePanelIntent') {
    if (!isExtensionSender(sender)) { sendResponse(null); return false; }
    sendResponse(takePanelIntent());
    return false;
  }

  if (msg.type === 'clearFeatureLogs') {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false }); return false; }
    clearFeatureLogs().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'clearCaptureLogs') {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false }); return false; }
    clearCaptureLogs().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'refreshAll') {
    if (!isExtensionSender(sender)) return false;
    runRefresh(msg.agentIds || null);
    return false;
  }

  if (msg.type === 'tpTaskCreate' && msg.spec) {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false, reason: 'unauthorized' }); return false; }
    createUnifiedTasks(msg.spec).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'tpTaskCancel' && typeof msg.taskId === 'string') {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false }); return false; }
    upsertTasksAtomic((tasks, now) => ({
      tasks: tasks.map((t) => (t.taskId === msg.taskId ? Object.assign({}, t, { state: 'cancelled', updatedAt: now }) : t)),
    })).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'dispatchOpen' && Array.isArray(msg.jobs)) {
    if (!isExtensionSender(sender)) { sendResponse([]); return false; }
    openDispatchJobs(msg.jobs, { tile: !!msg.tile, screen: msg.screen }).then((opened) => sendResponse(opened));
    return true;
  }

  if (msg.type === 'dispatchFocus') {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false }); return false; }
    focusDispatchTab(msg.tabId, msg.url).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.type === 'dispatchLiveTabs' && Array.isArray(msg.tabIds)) {
    if (!isExtensionSender(sender)) { sendResponse([]); return false; }
    liveDispatchTabs(msg.tabIds).then((live) => sendResponse(live));
    return true;
  }

  if (msg.type === 'dispatchCloseTabs' && Array.isArray(msg.tabIds)) {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false, closed: [] }); return false; }
    closeDispatchTabs(msg.tabIds).then((closed) => sendResponse({ ok: true, closed }));
    return true;
  }

  if (msg.type === 'captureConversation') {
    if (!isExtensionSender(sender)) { sendResponse({ ok: false, reason: 'unauthorized' }); return false; }
    captureConversation(msg.tabId).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'reviewOpen' && msg.job) {
    if (!isExtensionSender(sender)) { sendResponse([]); return false; }
    const windowId = (msg.windowId != null && Number.isFinite(Number(msg.windowId))) ? Number(msg.windowId) : undefined;
    openDispatchJobs([msg.job], { tile: false, active: true, windowId }).then((opened) => {
      const one = opened && opened[0];
      const tabId = one && one.tabId;
      if (tabId != null && chrome.tabs && chrome.tabs.update) {
        chrome.tabs.update(tabId, { active: true }, (tab) => {
          void chrome.runtime.lastError;
          const wid = windowId != null ? windowId : (tab && tab.windowId);
          if (wid != null && chrome.windows && chrome.windows.update) {
            chrome.windows.update(wid, { focused: true }, () => { void chrome.runtime.lastError; sendResponse(opened); });
          } else sendResponse(opened);
        });
        return;
      }
      sendResponse(opened);
    });
    return true;
  }

  return false;
});

// ---------------------------------------------------------------------------
// Tab Lifecycle, Dispatch Opening, Fill Ping & Scrape Recovery
// ---------------------------------------------------------------------------

function closeDispatchTabs(tabIds) {
  const ids = (tabIds || []).map(Number).filter((n) => !Number.isNaN(n));
  if (!ids.length || !chrome.tabs || !chrome.tabs.remove) return Promise.resolve([]);
  return new Promise((resolve) => {
    chrome.tabs.remove(ids, () => { void chrome.runtime.lastError; resolve(ids); });
  });
}

function liveDispatchTabs(tabIds) {
  if (!chrome.tabs || !chrome.tabs.get) return Promise.resolve([]);
  return Promise.all(tabIds.map((id) => new Promise((resolve) => {
    if (id == null) return resolve(null);
    chrome.tabs.get(Number(id), (tab) => {
      resolve(chrome.runtime.lastError || !tab ? null : Number(id));
    });
  }))).then((ids) => ids.filter((x) => x != null));
}

const TILE_MAX = 4;

function openDispatchJobs(jobs, opts) {
  const tile = !!(opts && opts.tile) && chrome.windows && chrome.windows.create;
  const rects = tile ? tileRects(Math.min(jobs.length, TILE_MAX), opts && opts.screen) : null;
  const opened = [];
  const afterOpen = (job, tab, resolve) => {
    const tabId = tab && tab.id;
    const next = Object.assign({}, job, { tabId: tabId == null ? null : tabId });
    opened.push(next);
    if (tabId == null || job.fill !== 'script' || !job.prompt) { resolve(); return; }
    putPendingAtomic(tabId, {
      prompt: job.prompt,
      host: hostFromUrl(job.url),
      send: !!job.send,
      prefillOnly: job.prefillOnly !== false,
      taskId: job.taskId || null,
      targetId: job.targetId || job.agentId || null,
      mode: job.mode,
      attachName: job.attachName,
      attachText: job.attachText,
    }).then(() => {
      pingFill(tabId, job.prompt, 0, job.send, job.mode, job.attachName, job.attachText, job.prefillOnly !== false, job.taskId);
      resolve();
    });
  };
  return jobs.reduce((chain, job, i) => chain.then(() => new Promise((resolve) => {
    if (tile && rects && rects[i]) {
      const r = rects[i];
      chrome.windows.create({
        url: job.url,
        focused: i === jobs.length - 1,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      }, (win) => {
        void chrome.runtime.lastError;
        afterOpen(job, win && win.tabs && win.tabs[0], resolve);
      });
      return;
    }
    const createOpts = { url: job.url, active: !!(opts && opts.active) };
    if (opts && opts.windowId != null) createOpts.windowId = opts.windowId;
    chrome.tabs.create(createOpts, (tab) => afterOpen(job, tab, resolve));
  })), Promise.resolve()).then(() => opened);
}

function pingFill(tabId, prompt, attempt, send, mode, attachName, attachText, prefillOnly, taskId) {
  if (!chrome.tabs || !chrome.tabs.sendMessage) return;
  chrome.tabs.sendMessage(tabId, {
    type: 'dispatchFill',
    prompt,
    send: !!send,
    prefillOnly: prefillOnly !== false,
    taskId: taskId || null,
    mode: mode || null,
    attachName: attachName || null,
    attachText: attachText || null,
  }, { frameId: 0 }, () => {
    const err = chrome.runtime.lastError;
    if (!err || attempt >= 30) return;
    setTimeout(() => pingFill(tabId, prompt, attempt + 1, send, mode, attachName, attachText, prefillOnly, taskId), 700);
  });
}

function captureConversation(tabId) {
  if (tabId == null || !chrome.tabs || !chrome.tabs.sendMessage) {
    return Promise.resolve({ ok: false, reason: 'error' });
  }
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(Number(tabId), { type: 'captureConversation' }, { frameId: 0 }, (res) => {
      if (chrome.runtime.lastError) { resolve({ ok: false, reason: 'error' }); return; }
      resolve(res || { ok: false, reason: 'empty' });
    });
  });
}

if (chrome.tabs && chrome.tabs.onRemoved && chrome.tabs.onRemoved.addListener) {
  chrome.tabs.onRemoved.addListener((id) => {
    claimDispatchFill(id, null);
    upsertTasksAtomic((tasks, now) => ({
      tasks: tasks.map((t) => (Number(t.targetTabId) === Number(id) && !['returned', 'cancelled'].includes(t.state)
        ? Object.assign({}, t, { state: 'closed', updatedAt: now })
        : t)),
    }));
    if (scrapeBook[id] || scrapeTabs[id]) forgetScrapeTab(id);
  });
}

function focusDispatchTab(tabId, url) {
  return new Promise((resolve) => {
    const focus = (tab) => {
      if (!tab || tab.id == null) return resolve(false);
      chrome.tabs.update(tab.id, { active: true }, () => {
        if (tab.windowId != null && chrome.windows && chrome.windows.update) {
          chrome.windows.update(tab.windowId, { focused: true }, () => resolve(true));
        } else resolve(true);
      });
    };
    if (tabId != null && chrome.tabs && chrome.tabs.get) {
      chrome.tabs.get(Number(tabId), (tab) => {
        if (chrome.runtime.lastError || !tab) {
          if (url) chrome.tabs.create({ url, active: true }, (created) => resolve(!!(created && created.id)));
          else resolve(false);
          return;
        }
        focus(tab);
      });
      return;
    }
    if (url) chrome.tabs.create({ url, active: true }, (created) => resolve(!!(created && created.id)));
    else resolve(false);
  });
}

function bookSnapshot() {
  const out = {};
  Object.keys(scrapeBook).forEach((id) => {
    const rec = scrapeBook[id];
    out[id] = { url: rec.url, deadline: rec.deadline, trigger: rec.trigger, reloaded: !!rec.reloaded };
  });
  return out;
}

function persistBook() {
  return sessionSet({ scrapeBook: bookSnapshot() });
}

function armCloseAlarm() {
  if (!chrome.alarms) return;
  let soonest = 0;
  Object.keys(scrapeBook).forEach((id) => {
    const d = scrapeBook[id].deadline;
    if (!soonest || d < soonest) soonest = d;
  });
  if (!soonest) {
    chrome.alarms.clear(CLOSE_ALARM, () => void chrome.runtime.lastError);
    return;
  }
  chrome.alarms.create(CLOSE_ALARM, { when: soonest });
}

function forgetScrapeTab(id) {
  const rec = scrapeBook[id];
  if (!rec && !scrapeTabs[id]) return;
  if (rec && rec.timer) clearTimeout(rec.timer);
  if (rec && rec.nudge) clearTimeout(rec.nudge);
  delete scrapeBook[id];
  delete scrapeTabs[id];
  persistBook();
  armCloseAlarm();
  maybeFinishQuietBatch();
}

function armTabTimer(tid) {
  const rec = scrapeBook[tid];
  if (!rec) return;
  if (rec.timer) clearTimeout(rec.timer);
  const wait = Math.max(0, rec.deadline - Date.now());
  rec.timer = setTimeout(() => {
    if (!scrapeBook[tid]) return;
    if (!chrome.tabs || !chrome.tabs.remove) return;
    chrome.tabs.remove(Number(tid), () => void chrome.runtime.lastError);
  }, wait);
}

function tabNeverLoaded(tab) {
  if (!tab) return false;
  const url = tab.url || '';
  if (tab.discarded || tab.status === 'unloaded') return true;
  if (!url || url === 'about:blank') return true;
  return false;
}

function nudgeStuckTab(tid) {
  const rec = scrapeBook[tid];
  if (!rec || rec.reloaded || !chrome.tabs || !chrome.tabs.get) return;
  chrome.tabs.get(Number(tid), (tab) => {
    void chrome.runtime.lastError;
    const cur = scrapeBook[tid];
    if (!tab || !cur || cur.reloaded || !tabNeverLoaded(tab)) return;
    cur.reloaded = true;
    persistBook();
    if (chrome.tabs.reload) chrome.tabs.reload(Number(tid), () => void chrome.runtime.lastError);
  });
}

function isScrapeUrl(url) {
  return typeof url === 'string' && url.indexOf('cawrefresh') !== -1;
}

function deadlineFromUrl(url) {
  try { return Number(new URL(url).searchParams.get('cawdue')) || 0; } catch (e) { return 0; }
}

function triggerFromUrl(url) {
  try {
    const trig = new URL(url).searchParams.get('cawtrigger');
    if (trig === 'automatic' || trig === 'manual') return trig;
  } catch (e) {}
  return 'automatic';
}

function queryTabs() {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.query) return resolve([]);
    chrome.tabs.query({}, (tabs) => { void chrome.runtime.lastError; resolve(tabs || []); });
  });
}

async function recoverScrapeTabs() {
  const stored = await sessionGet(['scrapeBook']);
  const saved = (stored && stored.scrapeBook) || {};
  Object.keys(saved).forEach((id) => {
    const rec = saved[id];
    if (!rec || !rec.deadline) return;
    scrapeBook[id] = { url: rec.url, deadline: rec.deadline, trigger: rec.trigger || 'automatic', reloaded: !!rec.reloaded };
    scrapeTabs[id] = { url: rec.url, trigger: rec.trigger || 'automatic' };
  });
  const now = Date.now();
  const tabs = await queryTabs();
  const byId = {};
  tabs.forEach((tab) => { if (tab && tab.id != null) byId[tab.id] = tab; });
  Object.keys(scrapeBook).forEach((id) => {
    const tab = byId[id];
    if (!tab) { delete scrapeBook[id]; delete scrapeTabs[id]; return; }
    const rec = scrapeBook[id];
    if (rec.deadline <= now) {
      if (rec.timer) clearTimeout(rec.timer);
      if (rec.nudge) clearTimeout(rec.nudge);
      delete scrapeBook[id];
      delete scrapeTabs[id];
      chrome.tabs.remove(Number(id), () => void chrome.runtime.lastError);
      return;
    }
    armTabTimer(id);
    if (tabNeverLoaded(tab)) nudgeStuckTab(id);
  });
  tabs.forEach((tab) => {
    if (!tab || tab.id == null || scrapeBook[tab.id]) return;
    const url = tab.url || tab.pendingUrl || '';
    if (!isScrapeUrl(url)) return;
    const due = deadlineFromUrl(url) || deadlineFromUrl(tab.pendingUrl || '');
    if (!due || due <= now) { chrome.tabs.remove(tab.id, () => void chrome.runtime.lastError); return; }
    const who = triggerFromUrl(url);
    scrapeBook[tab.id] = { url, deadline: due, trigger: who, reloaded: false };
    scrapeTabs[tab.id] = { url, trigger: who };
    armTabTimer(tab.id);
    if (tabNeverLoaded(tab)) nudgeStuckTab(tab.id);
  });
  await persistBook();
  armCloseAlarm();
  await maybeFinishQuietBatch();
}

async function enforceScrapeDeadlines() {
  const now = Date.now();
  Object.keys(scrapeBook).forEach((id) => {
    const rec = scrapeBook[id];
    if (!rec || rec.deadline > now + 1000) return;
    if (rec.timer) clearTimeout(rec.timer);
    if (rec.nudge) clearTimeout(rec.nudge);
    delete scrapeBook[id];
    delete scrapeTabs[id];
    if (chrome.tabs && chrome.tabs.remove) chrome.tabs.remove(Number(id), () => void chrome.runtime.lastError);
  });
  await persistBook();
  armCloseAlarm();
  await maybeFinishQuietBatch();
}

async function maybeFinishQuietBatch() {
  if (quietRunning || batchClaimed) return;
  if (Object.keys(scrapeBook).length) return;
  batchClaimed = true;
  try {
    const stored = await sessionGet(['quietBatch']);
    const batch = stored && stored.quietBatch;
    if (!batch || !batch.started) return;
    await sessionSet({ quietBatch: null });
    const en = (await getLocal(['enabledAgents'])).enabledAgents || {};
    const list = AGENTS.filter((a) => en[a.id] !== false);
    await recordRefreshFailures(list, batch.started, batch.trigger || 'automatic');
  } finally {
    batchClaimed = false;
  }
}

function openAndWait(url, active, maxMs, trigger) {
  return new Promise((resolve) => {
    const deadline = Date.now() + maxMs;
    let target = url;
    if (trigger) {
      try {
        const parsed = new URL(url);
        parsed.searchParams.set('cawtrigger', trigger);
        parsed.searchParams.set('cawdue', String(deadline));
        target = parsed.toString();
      } catch (e) {}
    }
    chrome.tabs.create({ url: target, active }, (tab) => {
      const tid = tab && tab.id;
      if (tid == null) return resolve();
      const who = trigger || 'manual';
      scrapeTabs[tid] = { url: target, trigger: who };
      scrapeBook[tid] = { url: target, deadline, trigger: who, reloaded: false };
      persistBook();
      armCloseAlarm();
      armTabTimer(tid);
      if (chrome.tabs.update) chrome.tabs.update(tid, { autoDiscardable: false }, () => void chrome.runtime.lastError);
      let finished = false;
      function done() {
        if (finished) return;
        finished = true;
        if (chrome.tabs.onRemoved && chrome.tabs.onRemoved.removeListener) {
          chrome.tabs.onRemoved.removeListener(onRemoved);
        }
        forgetScrapeTab(tid);
        resolve();
      }
      function onRemoved(id) {
        if (id !== tid) return;
        done();
      }
      if (chrome.tabs.onRemoved && chrome.tabs.onRemoved.addListener) {
        chrome.tabs.onRemoved.addListener(onRemoved);
      }
      if (tabNeverLoaded(tab)) nudgeStuckTab(tid);
      scrapeBook[tid].nudge = setTimeout(() => nudgeStuckTab(tid), SCRAPE_NUDGE_MS);
    });
  });
}

async function runRefresh(onlyIds) {
  if (refreshing) return;
  refreshing = true;
  const started = Date.now();
  await booting;
  let results = null;
  setRefresh({ running: true, started, finished: null, results: null });
  try {
    const en = (await getLocal(['enabledAgents'])).enabledAgents || {};
    let list = AGENTS.filter((a) => en[a.id] !== false);
    if (Array.isArray(onlyIds) && onlyIds.length) {
      list = list.filter((a) => onlyIds.includes(a.id));
    }
    const bg = uniqueUrls(list, (a) => !a.foreground).map((u) => openAndWait(u, false, LIGHT_PAGE_MS, 'manual'));
    for (const u of uniqueUrls(list, (a) => a.foreground)) await openAndWait(u, true, HEAVY_PAGE_MS, 'manual');
    await Promise.all(bg);
    results = await recordRefreshFailures(list, started, 'manual');
  } finally {
    refreshing = false;
    setRefresh({ running: false, finished: Date.now(), results });
  }
}
