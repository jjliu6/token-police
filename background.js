// 后台协调"Refresh":
// - 轻页面(Codex)：后台悄悄开，抓完自己关。
// - 重页面(Claude/Cursor/Grok)：浏览器会冻结后台标签页导致抓不到，所以逐个"短暂切到前台"、
//   抓到就自动关，一个接一个，尽量少打扰。 Claude 的用量在 /new 的 hash 浮层里。
// - 只刷新用户在面板里勾选的产品（enabledAgents，缺省全开）。
// - 刷新结束后按 agent 记录成/败（refresh.results）。失败文案不要默认写成“可能未登录”。

importScripts('agents.js', 'i18n.js', 'update.js', 'capture-logs.js', 'review.js', 'activities.js', 'feature-logs.js', 'analytics-normalize.js', 'analytics-store.js',
  'roundtrip-workflow.js', 'roundtrip-runtime.js', 'roundtrip-adapters.js', 'roundtrip-background.js');

let refreshing = false;

// 本轮刷新打开的抓取标签页：tabId → { url, trigger }。content.js 在页面 URL 已被 SPA 改写、
// 认不出自己是抓取页时会来问（scrapeInfo），用原始 URL 判断该抓谁。
const scrapeTabs = {};
// 同上，但要活过 service worker 被杀掉：deadline / trigger 会写进 chrome.storage.session，
// 关页则另挂一个 chrome.alarms（setTimeout 随 worker 一起丢）。
const scrapeBook = {};
let quietRunning = false;
let batchClaimed = false;
let booting = Promise.resolve();

// 等页面多久：轻页面后台 25s 够用；重页面（Claude/Cursor/Grok 的 SPA）首屏加载慢，content.js
// 自己最多盯 36s 后会先把失败原因和文字样本报回来、再自关，所以这里只是兜底时限。
const LIGHT_PAGE_MS = 25000;
const HEAVY_PAGE_MS = 50000;
const QUIET_PAGE_MS = 40000;
// Give the two overlays time to hydrate before the 38 s content watcher expires.
function quietDeadlineMs(url) {
  return /^https:\/\/(claude\.ai|grok\.com)\//.test(url) ? HEAVY_PAGE_MS : QUIET_PAGE_MS;
}

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

// Older builds put the lowest remaining % on the toolbar icon. Users found
// that metric confusing, so the number is gone — clear leftover text on load
// so an in-place update does not keep a stale badge.
function clearBadge() {
  chrome.action.setBadgeText({ text: '' });
}

// 静默自动检查（默认每 60 分钟）：所有勾选的产品统一在后台标签页尽力抓，
// 绝不抢焦点。重页面(Cursor/Grok)在后台可能被浏览器节流渲染不出来——抓不到就保留
// 原数据，同时在卡片与本地日志里记录失败；要保证最新走手动 Refresh。
// 只在闹钟还不存在、或周期对不上时才 create。service worker 会被反复唤醒又休眠，
// 每次冷启动都重跑 syncAlarm/syncUpdateAlarm；chrome.alarms.create 用同一个名字再建
// 一次会取消旧闹钟、把周期倒计时清零。频繁重启就意味着倒计时永远走不到点。
// 先 get：同周期的已有闹钟别碰；关掉或改间隔才 clear / 重建。
//
// 抓取页另外两件不能只放在内存里的事：
// 1. openAndWait 的强制关页是 setTimeout。MV3 worker 空闲约 30s 就被杀掉，计时器不算
//    “还在干活”，QUIET_PAGE_MS（40s）经常走不到。页面若在启动/休眠后的后台标签里根本
//    没提交导航（地址栏是个地球图标），content.js 不会跑，closeMe 也等不来，标签就
//    一直空白挂着。浏览器下次打开还会把这些标签从会话里恢复出来，看起来像比设定间隔
//    更频繁地“又开了一轮”。
// 2. 周期闹钟在浏览器关闭或电脑睡眠期间过点的，会在下次唤醒时立刻补发。这时窗口往往
//    还在恢复、甚至还没画出来，后台标签更容易永远不加载。补发的那一轮推迟一分钟再开。
const CLOSE_ALARM = 'scrapeClose';
const SOON_ALARM = 'quietRefreshSoon';
const QUIET_CATCHUP_MS = 2 * 60 * 1000;
const QUIET_DEFER_MIN = 1;
const QUIET_SKEW_MS = 5000;
const SCRAPE_NUDGE_MS = 8000;

function ensureAlarm(name, info) {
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

// 多个产品可能共用同一个抓取页（Cursor 和 Grok Bot 都在 cursor.com/dashboard/spending），
// 同一 URL 只开一次：一页抓完会把页上所有产品的数据都发回来。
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

// 过点补发（scheduledTime 远早于现在）不要在浏览器刚醒来的那一下开一排后台页。
// 同一会话里只推迟一次，避免 quietRefreshSoon 自己也过点时无限推迟。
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
  // 这一轮已经排过 soon：周期闹钟再响一次就丢掉，等 soon 来开页。
  if (alarm.name === 'quietRefresh') return true;
  return false;
}

async function runQuietRefresh(alarm) {
  if (refreshing || quietRunning) return; // 手动刷新或另一轮静默检查进行中就别添乱
  quietRunning = true;
  try {
    await booting;
    const res = await getLocal(['autoRefresh', 'autoRefreshInterval', 'quietRefreshAt', 'enabledAgents']);
    const mins = resolveAutoRefreshMinutes(res);
    if (!mins) return;
    if (res.quietRefreshAt && Date.now() - res.quietRefreshAt < quietGapMs(mins)) return;
    if (await deferQuietCatchup(alarm)) return;
    const started = Date.now();
    await new Promise((resolve) => chrome.storage.local.set({ quietRefreshAt: started }, resolve));
    const en = res.enabledAgents || {};
    const list = AGENTS.filter((a) => en[a.id] !== false);
    await sessionSet({ quietBatch: { started, trigger: 'automatic' } });
    // Claude's usage overlay often never paints in a background tab. Quiet
    // check still keeps Codex / Gemini / Grok / Cursor in the background, and
    // briefly brings only Claude forward so #settings/usage can open.
    const bg = uniqueUrls(list, (a) => a.id !== 'claude-code').map((u) => openAndWait(u, false, quietDeadlineMs(u), 'automatic'));
    for (const u of uniqueUrls(list, (a) => a.id === 'claude-code')) {
      await openAndWait(u, true, HEAVY_PAGE_MS, 'automatic');
    }
    await Promise.all(bg);
    await recordRefreshFailures(list, started, 'automatic');
    await sessionSet({ quietBatch: null });
  } finally {
    quietRunning = false;
  }
}

// 每天检查一次有没有新版本（checkUpdates，默认开）：向 GitHub 的公开 API 问一句
// "最新 Release 是哪个版本"，结果存进 updateCheck，面板底部据此显示"有新版本 ↗"。
// 用户点提示打开落地页（下载 + 安装步骤），不丢到 GitHub Releases。
// 只请求 GitHub、不带任何账号或用量数据。关掉开关就清掉闹钟和已存的结果。
function syncUpdateAlarm() {
  if (!chrome.alarms) return;
  chrome.storage.local.get(['checkUpdates'], (res) => {
    if (res.checkUpdates !== false) ensureAlarm('updateCheck', { periodInMinutes: UPDATE_INTERVAL_MS / 60000 });
    else chrome.alarms.clear('updateCheck', () => void chrome.runtime.lastError);
  });
}

// force=false 时只在"上次查过了一天以上"才真的发请求：service worker 每次被唤醒都会
// 跑到这里，不能每次都去撞网络。失败（断网、限流）就记下 failedAt，最少一小时后再试。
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
    // 保留上次查到的结果（有新版的提示不该因为一次断网就消失），只记一下失败时间
    chrome.storage.local.set({ updateCheck: Object.assign({}, prev, { failedAt: now }) });
  }
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((al) => {
    if (!al) return;
    // 把 Promise 交回去，worker 会等到抓取结束再睡；只靠 setTimeout 留不住它。
    if (al.name === 'quietRefresh' || al.name === SOON_ALARM) return runQuietRefresh(al);
    if (al.name === CLOSE_ALARM) return enforceScrapeDeadlines();
    if (al.name === RT_ALARM || al.name === RT_PARKED_ALARM) return rtHandleAlarm(al);
    if (al.name === 'updateCheck') checkForUpdate(true);
  });
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch) return;
  if (ch.autoRefresh || ch.autoRefreshInterval) syncAlarm();
  if (ch.checkUpdates) {
    syncUpdateAlarm();
    // 关掉：把结果也清掉，面板上不再显示；打开：马上查一次
    if (ch.checkUpdates.newValue === false) chrome.storage.local.remove('updateCheck', () => void chrome.runtime.lastError);
    else checkForUpdate(true);
  }
});

syncAlarm();
clearBadge();
syncUpdateAlarm();
checkForUpdate(false);
booting = recoverScrapeTabs().catch(() => {});
// Prompts that were waiting for a tab when the browser closed are dropped.
sweepDispatchPending();

function setRefresh(partial) {
  chrome.storage.local.get(['refresh'], (res) => {
    chrome.storage.local.set({ refresh: Object.assign({ running: false }, res.refresh, partial) });
  });
}

function getLocal(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

// content.js 抓到的数据都经这里写入。多个抓取标签页可能同时完成，
// 各自 get→改→set 会丢更新，所以全部排进一个队列串行执行。
let writeQueue = Promise.resolve();

// 低额度提醒：剩余% 从阈值上方跌破阈值那一刻才通知（重置后涨回去，下次再跌破会再提醒）。
// 只在"穿越"时触发，天然去重，不会反复轰炸。
const LOW_THRESHOLDS = [15, 5];

function maybeNotify(a, oldPct, pct, limit) {
  if (!chrome.notifications || oldPct == null || pct == null) return;
  const crossed = LOW_THRESHOLDS.filter((T) => oldPct > T && pct <= T);
  if (!crossed.length) return;
  chrome.storage.local.get(['notifyLow', 'uiLang'], (res) => {
    if (res.notifyLow === false) return;
    applyStoredLang(res.uiLang);
    const meta = AGENTS.find((x) => x.id === a.id);
    const reset = limit.resets_text;
    chrome.notifications.create('low-' + a.id + '-' + crossed[crossed.length - 1], {
      type: 'basic',
      iconUrl: 'icons/mark-128.png',
      title: t('lowTitle', { name: (meta && meta.name) || a.id, n: pct }),
      message: reset ? t('lowBodyR', { r: reset }) : t('lowBody'),
    }, () => void chrome.runtime.lastError);
  });
}

// 动一动提醒（moveReminder，默认开）：某个产品在最近 2 小时内烧掉超过 10% 主额度，
// 就弹通知让人起来活动。每个产品 2 小时内最多提醒一次（moveNudgedAt 记上次时间）。
// 只看"上次重置之后"的那段：额度涨回去说明重置过，之前的消耗不算。
const MOVE_WINDOW_MS = 2 * 3600000;
const MOVE_DROP_PCT = 10;
const MOVE_COOLDOWN_MS = 2 * 3600000;

// 返回这段窗口里烧掉的百分点数；数据不够就返回 0
function recentBurn(hist, id, now) {
  const seg = hist.filter((h) => h.id === id && h.t >= now - MOVE_WINDOW_MS && h.t <= now)
    .sort((x, y) => x.t - y.t);
  if (seg.length < 2) return 0;
  let start = 0;
  for (let i = 1; i < seg.length; i++) { if (seg[i].pct > seg[i - 1].pct + 2) start = i; } // 涨上去=重置过
  const a = seg[start], b = seg[seg.length - 1];
  return a === b ? 0 : a.pct - b.pct;
}

function maybeMoveNudge(a, hist) {
  if (!chrome.notifications) return;
  const now = a.scraped_at;
  const burn = recentBurn(hist, a.id, now);
  if (burn <= MOVE_DROP_PCT) return;
  chrome.storage.local.get(['moveReminder', 'moveNudgedAt', 'uiLang'], (res) => {
    if (res.moveReminder === false) return; // 默认开：只有在 ⚙ 里明确关掉才不提醒
    const last = (res.moveNudgedAt || {})[a.id] || 0;
    if (now - last < MOVE_COOLDOWN_MS) return;
    applyStoredLang(res.uiLang);
    const meta = AGENTS.find((x) => x.id === a.id);
    chrome.notifications.create('move-' + a.id + '-' + now, {
      type: 'basic',
      iconUrl: 'icons/mark-128.png',
      title: t('moveTitle', { name: (meta && meta.name) || a.id, n: Math.round(burn) }),
      message: t('moveBody'),
    }, () => void chrome.runtime.lastError);
    const stamp = Object.assign({}, res.moveNudgedAt, { [a.id]: now });
    // The floating badge on the AI page shows the same nudge with one concrete
    // activity, so it lands where the user is actually looking.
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

// Usage Analytics history (analytics-store.js, IndexedDB). It rides on the same
// write queue as the cards but is fenced off from them: a missing, full, hung or
// broken database is noted in `analyticsHealth` and otherwise ignored, so the
// live quota cards, burn rate and alerts keep working exactly as before.
// analyticsCtl = { paused, resumedAt, seg: { agentId: n }, retentionDays } is
// owned by the Analytics page; nothing is recorded while paused.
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

// `a` must be the payload content.js just sent — never the merged card object,
// which can carry limits from an earlier scrape.
// intervalMin is the auto-check interval configured right now: it is stored
// with the reading, because it decides how far apart two readings may be and
// still be compared.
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

// A failed scrape is recorded as a known gap, so the dashboard can say "could
// not read" instead of implying nothing was used (or that quota hit zero).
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
    chrome.storage.local.get(['agents', 'history', 'captureLogs', 'latestAttempts', 'analyticsCtl', 'analyticsHealth', 'autoRefresh', 'autoRefreshInterval'], (res) => {
      const map = res.agents || {};
      const timestamp = Number(a.scraped_at) || Date.now();
      const seg = analyticsCurrentSeg(res.analyticsCtl, a.id);
      const started = timestamp - Math.max(0, Number(a.capture_duration_ms) || 0);
      const boundary = res.analyticsCtl?.segTimes?.[a.id] || 0;
      if (started < boundary) return resolve();
      const prev = (map[a.id]?.seg || 0) === seg ? map[a.id] : null;
      const hasMeter = Array.isArray(a.limits);
      const previousAt = prev?.quota_at ?? prev?.scraped_at;
      if (timestamp < (hasMeter ? previousAt : prev?.scraped_at)) return resolve();
      // Cursor's tokens-only page cannot refresh an older quota or re-record
      // it in history. Never carry fields across an explicit account switch.
      const merged = { ...(a.id === 'cursor' ? prev : null), ...a, seg };
      merged.quota_at = hasMeter ? timestamp : (previousAt ?? null);
      if (hasMeter) {
        merged.incomplete = !!a.incomplete;
        merged.quota_interval = resolveAutoRefreshMinutes(res);
      }
      map[a.id] = merged;

      const view = quotaView(a, timestamp);
      const main = view.live ? view.selected : null;
      const pct = main?.percent_left ?? null;
      const hist = Array.isArray(res.history) ? res.history.slice() : [];
      // Keep the bounded, lightweight monitor buffer separate from Analytics.
      // Append each known applicable window, never just the winner of the day.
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
        const same = prev?.limits?.find(l => l && quotaScope(a.id, l) === 'eligible' &&
          analyticsLimitKey(a.id, l.label) === analyticsLimitKey(a.id, main.label));
        const priorReset = same && quotaReset(same, previousAt);
        if (analyticsValidPct(same?.percent_left) && (priorReset == null || priorReset > timestamp)) {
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
        tokens_total: a.tokens?.total ?? null,
        credits: merged.credits == null ? null : String(merged.credits),
        plan: merged.plan == null ? null : String(merged.plan),
        source_url: sanitizeSourceUrl(a.capture_source_url),
        extension_version: chrome.runtime.getManifest().version,
      };
      const logs = pruneCaptureLogs([...(res.captureLogs || []), log], timestamp);
      const latestAttempts = { ...res.latestAttempts };
      if (hasMeter && !(quotaAttempt(res, a.id)?.attempted_at > timestamp)) {
        latestAttempts[a.id] = { status: 'success', attempted_at: timestamp, duration_ms: log.duration_ms,
          reason: '', trigger: log.trigger, seg };
      }
      chrome.storage.local.set({ agents: map, history: hist, captureLogs: logs, latestAttempts }, () => {
        // Cards are saved; analytics follows and can only ever resolve.
        recordAnalytics(a, res.analyticsCtl, res.analyticsHealth, resolveAutoRefreshMinutes(res)).then(resolve, resolve);
      });
    });
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

// A page adds diagnostics to the success it just saved (Grok: why the usage API
// was or was not learned). Only the newest success for that agent, and only if fresh.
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
      const boundary = res.analyticsCtl?.segTimes?.[agent.id] || 0;
      const last = quotaAttempt(res, agent.id);
      if (started < boundary || (last?.status === 'success' && last.attempted_at > started && last.attempted_at <= timestamp)) return resolve();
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
          seg: analyticsCurrentSeg(res.analyticsCtl, agent.id),
          status: log.status,
          attempted_at: timestamp,
          duration_ms: log.duration_ms,
          reason: log.reason,
          trigger,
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

// 最近一次抓取失败截图：只留一张（覆盖写），有大小上限。
// chrome.tabs.captureVisibleTab 只能拍当前窗口的可见标签——后台静默检查开的
// inactive 页经常没画出来，拍了也是空白，所以只在标签页 active/可见时拍。
// 空白页（blank_page）和缺区块（section_missing）也不拍。
const FAILURE_SHOT_KEY = 'lastFailureShot';
const FAILURE_SHOT_MAX_CHARS = 380000; // ~280KB JPEG data URL
const FAILURE_SHOT_MIN_CHARS = 6000;   // 明显过小的“空图”丢掉
const FAILURE_SHOT_SKIP = { blank_page: 1, section_missing: 1 };
let failureShotInflight = null;
const failureShotTabs = Object.create(null);

function estimateDataUrlBytes(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return 0;
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.floor(b64.length * 0.75);
}

function captureVisibleTabJpeg(windowId, quality) {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.captureVisibleTab) return resolve(null);
    const opts = { format: 'jpeg', quality: quality };
    const done = (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) return resolve(null);
      resolve(dataUrl);
    };
    try {
      if (windowId == null) chrome.tabs.captureVisibleTab(opts, done);
      else chrome.tabs.captureVisibleTab(windowId, opts, done);
    } catch (e) {
      resolve(null);
    }
  });
}

function storeFailureShot(shot) {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.set({ [FAILURE_SHOT_KEY]: shot }, resolve);
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

function clearFailureShot() {
  const run = () => new Promise((resolve) => {
    chrome.storage.local.remove(FAILURE_SHOT_KEY, resolve);
  });
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

async function maybeCaptureFailureShot(tab, info) {
  if (!tab || tab.id == null) return null;
  const reason = info && info.reason;
  if (reason && FAILURE_SHOT_SKIP[reason]) return null;
  // 只拍可见标签。静默刷新开 inactive 页时 captureVisibleTab 拍的是别的页 / 空白。
  if (!tab.active) return null;
  // Only a tab this extension opened to read usage. A page the user opened
  // themselves can be showing a conversation behind the usage view.
  const opened = () => !!scrapeTabs[tab.id] || isScrapeUrl(tab.url || '');
  if (!opened()) return null;
  if (failureShotTabs[tab.id]) return failureShotTabs[tab.id];

  // The picture is of whatever is in front when it is taken. It is kept only
  // if that same tab is in front, on its usage site, before and after.
  const inFront = () => new Promise((resolve) => {
    try {
      chrome.tabs.get(tab.id, (now) => {
        void chrome.runtime.lastError;
        resolve(!!(now && now.active && now.windowId === tab.windowId && opened() && onAgentSite(info.agentId, now.url || now.pendingUrl || '')));
      });
    } catch (e) { resolve(false); }
  });

  const job = (async () => {
    // captureVisibleTab takes whatever is in front by now, which during a
    // review-and-return task can be a page holding the user's draft.
    if (await rtRuntime.active()) return null;
    if (!(await inFront())) return null;
    let dataUrl = await captureVisibleTabJpeg(tab.windowId, 55);
    if (!dataUrl) return null;
    if (dataUrl.length > FAILURE_SHOT_MAX_CHARS) {
      dataUrl = await captureVisibleTabJpeg(tab.windowId, 35);
    }
    if (!dataUrl) return null;
    if (dataUrl.length < FAILURE_SHOT_MIN_CHARS) return null;
    if (dataUrl.length > FAILURE_SHOT_MAX_CHARS) return null;
    if (await rtRuntime.active()) return null;
    if (!(await inFront())) return null;
    const shot = {
      dataUrl,
      agent_id: info.agentId,
      reason: reason || 'read_failed',
      trigger: info.trigger || 'page',
      captured_at: Date.now(),
      bytes: estimateDataUrlBytes(dataUrl),
    };
    await storeFailureShot(shot);
    return shot;
  })().finally(() => { delete failureShotTabs[tab.id]; });

  failureShotTabs[tab.id] = job;
  failureShotInflight = job.finally(() => {
    if (failureShotInflight === job) failureShotInflight = null;
  });
  return job;
}

// 刷新结束后对账。页面自己已经报过失败（带原因和样本）的就不再重复记；
// 一声不吭就被杀掉的标签页（页面压根没加载到 content.js 运行）记成 tab_timeout。
async function recordRefreshFailures(list, started, trigger) {
  const res = await getLocal(['agents', 'latestAttempts', 'analyticsCtl']);
  const map = quotaMapForView(res);
  const fresh = (id) => !!(map[id]?.limits && (map[id].quota_at ?? map[id].scraped_at) >= started);
  const reported = (id) => {
    const attempt = quotaAttempt(res, id);
    return attempt && attempt.status !== 'success' && attempt.attempted_at >= started;
  };
  const statuses = {};
  for (const agent of list) {
    if (fresh(agent.id)) {
      statuses[agent.id] = 'ok';
      continue;
    }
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

// The floating badge (float.js) and the keyboard shortcut open the side panel
// and ask it to unfold Cross-check or Dispatch. sidePanel.open() must run
// synchronously inside the user's click, so nothing is awaited before it. The
// intent is kept here for the panel to collect when it loads (takePanelIntent)
// and also pushed in case the panel was already open.
const panelIntents = new Map();
const PANEL_INTENT_TTL_MS = 15000;
const PANEL_INTENTS = ['crosscheck', 'dispatch', 'ask', 'playbooks', 'insights'];

// Review-and-return tells this file what happened (ids and counts); the
// local feature log decides what it keeps.
function tpActivity(event, fields) { return logFeature(event, fields); }

function openPanelWithIntent(windowId, intent, done, detail) {
  const now = Date.now();
  for (const [id, pending] of panelIntents) {
    if (now - pending.at > PANEL_INTENT_TTL_MS) panelIntents.delete(id);
  }
  const pushed = intent ? { intent, detail: detail || null, at: now, id: now + ':' + Math.random().toString(36).slice(2, 7) } : null;
  if (pushed) panelIntents.set(windowId, pushed);
  else panelIntents.delete(windowId);
  const finish = (ok) => {
    if (pushed && panelIntents.get(windowId) === pushed) {
      if (ok) {
        try {
          chrome.runtime.sendMessage({ type: 'panelIntent', intent: pushed.intent, detail: pushed.detail, id: pushed.id, windowId }, () => void chrome.runtime.lastError);
        } catch (e) {}
      } else panelIntents.delete(windowId);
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

function takePanelIntent(windowId, now, id) {
  const it = panelIntents.get(windowId);
  if (id && it && it.id !== id) return null;
  panelIntents.delete(windowId);
  if (!it || (now || Date.now()) - it.at > PANEL_INTENT_TTL_MS) return null;
  return it;
}

// The page badge shows the Cross-check shortcut. Chrome may leave it
// unassigned (taken by another extension) or the user may change it in
// chrome://extensions/shortcuts, so publish the real one on each worker start.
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
    openPanelWithIntent(tab && tab.windowId, 'crosscheck');
  });
}

// Requests that open, close, focus or read tabs, start a refresh or wipe local
// records come from this extension's own pages: the side panel and Analytics.
// A script inside a web page is not one of them, this extension's included —
// if such a page were ever taken over, it could not use these.
const OWN_PAGE_ONLY = ['dispatchOpen', 'dispatchFocus', 'dispatchLiveTabs', 'dispatchCloseTabs', 'dispatchOutcomes', 'captureConversation', 'reviewOpen',
  'refreshAll', 'clearCaptureLogs', 'clearFailureShot', 'clearFeatureLogs', 'takePanelIntent'];

// How each tab that was opened with a prompt took it: one outcome word and a
// time, by tab. No text. Kept for the browser session, so the panel can say
// "filled", "a draft was there", "could not be filled" for each chat it opened
// even when the activity record is switched off.
const FILL_OUTCOME_KEEP_MS = 30 * 60 * 1000;
let fillOutcomes = null;
function fillOutcomesLoad() {
  if (fillOutcomes) return Promise.resolve(fillOutcomes);
  return new Promise((resolve) => {
    const done = (map) => { fillOutcomes = fillOutcomes || (map && typeof map === 'object' && !Array.isArray(map) ? map : {}); resolve(fillOutcomes); };
    try {
      if (!chrome.storage.session) { done({}); return; }
      chrome.storage.session.get(['fillOutcomes'], (res) => { void chrome.runtime.lastError; done(res && res.fillOutcomes); });
    } catch (e) { done({}); }
  });
}
function noteFillOutcome(tabId, outcome) {
  if (tabId == null || typeof outcome !== 'string') return Promise.resolve();
  return fillOutcomesLoad().then((map) => {
    const now = Date.now();
    Object.keys(map).forEach((key) => { if (!map[key] || !(now - map[key].at < FILL_OUTCOME_KEEP_MS)) delete map[key]; });
    map[tabId] = { outcome: outcome.replace(/[^a-z_]/gi, '').slice(0, 40), at: now };
    try { if (chrome.storage.session) chrome.storage.session.set({ fillOutcomes: map }, () => void chrome.runtime.lastError); } catch (e) {}
  });
}
function readFillOutcomes(tabIds) {
  return Promise.all([fillOutcomesLoad(), liveDispatchTabs(tabIds)]).then(([map, live]) => {
    const out = {};
    tabIds.forEach((id) => { out[id] = { outcome: map[id] ? map[id].outcome : null, open: Array.isArray(live) ? live.includes(id) : !!(live && live[id]) }; });
    return out;
  });
}
function fromOwnPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.url) return false;
  return String(sender.url).startsWith(chrome.runtime.getURL(''));
}
// A reading belongs to the site it was taken from: a page on one service
// cannot file numbers for another.
function agentSite(agentId) {
  const agent = AGENTS.find((a) => a.id === agentId);
  try { return agent && agent.page ? new URL(agent.page).origin : ''; } catch (e) { return ''; }
}
function onAgentSite(agentId, url) {
  const site = agentSite(agentId);
  if (!site || !url) return false;
  try { return new URL(url).origin === site; } catch (e) { return false; }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && ['roundtrip', 'rtPermit', 'rtQuick', 'rtBringBack'].includes(msg.type)) return rtHandleMessage(msg, sender, sendResponse);
  if (msg && OWN_PAGE_ONLY.includes(msg.type) && !fromOwnPage(sender)) {
    try { sendResponse({ ok: false, reason: 'not_allowed' }); } catch (e) {}
    return false;
  }
  if (msg && msg.type === 'openAnalytics') {
    openAnalytics((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg && msg.type === 'floatOpenPanel') {
    const intent = PANEL_INTENTS.includes(msg.intent) ? msg.intent : null;
    // A short id saying which task or playbook the badge was asked for. Never text.
    const detail = intent && typeof msg.detail === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(msg.detail) ? msg.detail : null;
    openPanelWithIntent(sender && sender.tab && sender.tab.windowId, intent, (ok) => {
      try { sendResponse({ ok }); } catch (e) {}
    }, detail);
    return true;
  }
  if (msg && msg.type === 'takePanelIntent') {
    sendResponse(takePanelIntent(msg.windowId, Date.now(), msg.id));
    return false;
  }
  if (msg && msg.type === 'featureLog' && typeof msg.event === 'string') {
    const host = (() => {
      try { return sender && sender.tab && sender.tab.url ? new URL(sender.tab.url).host : ''; } catch (e) { return ''; }
    })();
    logFeature(msg.event, Object.assign({}, msg, { type: undefined, event: undefined, host: msg.host || host }));
    if (msg.event === 'fill_result' && sender && sender.tab) noteFillOutcome(sender.tab.id, msg.outcome);
    return false;
  }
  if (msg && msg.type === 'dispatchOutcomes' && Array.isArray(msg.tabIds)) {
    readFillOutcomes(msg.tabIds.filter((id) => Number.isInteger(id)).slice(0, 20)).then((out) => sendResponse(out));
    return true;
  }
  if (msg && msg.type === 'clearFeatureLogs') {
    clearFeatureLogs().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg && msg.type === 'agentData' && msg.agent && typeof msg.agent.id === 'string') {
    const from = sender && sender.tab && sender.tab.url;
    if (from && !onAgentSite(msg.agent.id, from)) { sendResponse({ ok: false, reason: 'not_allowed' }); return false; }
    saveAgent(quotaCleanAgent(msg.agent)).then(() => sendResponse({ ok: true }));
    return true; // 等写完再 sendResponse
  }
  if (msg && msg.type === 'pageCaptureFailed' && typeof msg.agent_id === 'string') {
    const agent = AGENTS.find((a) => a.id === msg.agent_id);
    if (agent) {
      const trigger = (msg.trigger === 'manual' || msg.trigger === 'automatic') ? msg.trigger : 'page';
      const reason = msg.reason || 'read_failed';
      const tab = sender && sender.tab;
      Promise.all([
        saveFailedAttempt(
          agent,
          msg.status === 'missing' ? 'missing' : 'failed',
          reason,
          trigger,
          Number(msg.started) || Date.now(),
          msg.source_url || (tab && tab.url),
          msg.detail,
        ),
        maybeCaptureFailureShot(tab, {
          agentId: agent.id,
          reason,
          trigger,
        }),
      ]).then(() => sendResponse({ ok: true }));
      return true;
    }
  }
  if (msg && msg.type === 'captureDetail' && typeof msg.agent_id === 'string' && msg.detail) {
    saveCaptureDetail(msg.agent_id, msg.detail).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg && msg.type === 'scrapeInfo') {
    const tid = sender && sender.tab && sender.tab.id;
    sendResponse(tid != null && scrapeTabs[tid] ? scrapeTabs[tid] : null);
    return false;
  }
  if (msg && msg.type === 'clearCaptureLogs') {
    clearCaptureLogs().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg && msg.type === 'clearFailureShot') {
    clearFailureShot().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg && msg.type === 'closeMe' && sender.tab && sender.tab.id != null) {
    // 等失败截图拍完再关页，否则 captureVisibleTab 会落到别的标签 / 空窗。
    const tid = sender.tab.id;
    const wait = failureShotInflight || Promise.resolve();
    wait.finally(() => {
      chrome.tabs.remove(tid, () => {
        void chrome.runtime.lastError;
        try { sendResponse({ ok: true }); } catch (e) {}
      });
    });
    return true;
  }
  if (msg && msg.type === 'refreshAll') runRefresh();
  if (msg && msg.type === 'dispatchOpen' && Array.isArray(msg.jobs)) {
    openDispatchJobs(msg.jobs, { tile: !!msg.tile, screen: msg.screen }).then((opened) => sendResponse(opened));
    return true;
  }
  if (msg && msg.type === 'dispatchFocus') {
    focusDispatchTab(msg.tabId, msg.url).then((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg && msg.type === 'dispatchClaimFill') {
    claimDispatchFill(sender && sender.tab && sender.tab.id).then((job) => sendResponse(job || null));
    return true;
  }
  if (msg && msg.type === 'dispatchLiveTabs' && Array.isArray(msg.tabIds)) {
    liveDispatchTabs(msg.tabIds).then((live) => sendResponse(live));
    return true;
  }
  if (msg && msg.type === 'dispatchCloseTabs' && Array.isArray(msg.tabIds)) {
    closeDispatchTabs(msg.tabIds).then((closed) => sendResponse({ ok: true, closed }));
    return true;
  }
  if (msg && msg.type === 'captureConversation') {
    captureConversation(msg.tabId).then((res) => sendResponse(res));
    return true;
  }
  if (msg && msg.type === 'reviewOpen' && msg.job) {
    const windowId = (msg.windowId != null && Number.isFinite(Number(msg.windowId)))
      ? Number(msg.windowId)
      : undefined;
    openDispatchJobs([msg.job], { tile: false, active: true, windowId }).then((opened) => {
      const one = opened && opened[0];
      const tabId = one && one.tabId;
      if (tabId != null && chrome.tabs && chrome.tabs.update) {
        chrome.tabs.update(tabId, { active: true }, (tab) => {
          void chrome.runtime.lastError;
          const wid = windowId != null ? windowId : (tab && tab.windowId);
          if (wid != null && chrome.windows && chrome.windows.update) {
            chrome.windows.update(wid, { focused: true }, () => {
              void chrome.runtime.lastError;
              sendResponse(opened);
            });
          } else sendResponse(opened);
        });
        return;
      }
      sendResponse(opened);
    });
    return true;
  }
});

// Close the tabs a dispatch board opened. content/popup only has the ids; the
// service worker owns tab access, so removal happens here. Resolves with the
// ids actually removed so the popup only clears the board on success.
function closeDispatchTabs(tabIds) {
  const ids = (tabIds || []).map(Number).filter((n) => !Number.isNaN(n));
  if (!ids.length || !chrome.tabs || !chrome.tabs.remove) return Promise.resolve([]);
  return new Promise((resolve) => {
    chrome.tabs.remove(ids, () => { void chrome.runtime.lastError; resolve(ids); });
  });
}

// Which of these tab ids still point at an open tab. The board accumulates
// jobs across dispatches, so it must drop the ones the user has since closed.
function liveDispatchTabs(tabIds) {
  if (!chrome.tabs || !chrome.tabs.get) return Promise.resolve([]);
  return Promise.all(tabIds.map((id) => new Promise((resolve) => {
    if (id == null) return resolve(null);
    chrome.tabs.get(Number(id), (tab) => {
      resolve(chrome.runtime.lastError || !tab ? null : Number(id));
    });
  }))).then((ids) => ids.filter((x) => x != null));
}

// Open each dispatch job. Default: a background tab per job (focus stays on the
// dashboard). Tile mode: one window per job, laid out by tileRects so they fill
// the screen side by side (2), 1-big-left-plus-2-stacked (3), or a 2×2 grid (4).
// Either way the prompt is prefilled/sent the same, keyed off the tab id — a
// windowed tab has an id too, so the board can still focus and close it.
// Tiling tops out at 4 windows — past that each pane is too cramped to read a
// desktop site, so only the first 4 jobs get tiled windows and any extra opens
// as a normal background tab. (Dispatch already caps a batch at 4 per kind, so
// this is a guard, not the usual path.)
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
    getLocal(['dispatchPending']).then((stored) => {
      const pending = putDispatchPending(stored.dispatchPending, tabId, {
        prompt: job.prompt,
        host: hostFromUrl(job.url),
        send: job.send,
        mode: job.mode,
        attachName: job.attachName,
        attachText: job.attachText,
      });
      chrome.storage.local.set({ dispatchPending: pending }, () => {
        pingFill(tabId, job.prompt, 0, job.send, job.mode, job.attachName, job.attachText);
        resolve();
      });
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

function hostFromUrl(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}

function pingFill(tabId, prompt, attempt, send, mode, attachName, attachText) {
  if (!chrome.tabs.sendMessage) return;
  chrome.tabs.sendMessage(tabId, {
    type: 'dispatchFill',
    prompt,
    send: !!send,
    mode: mode || null,
    attachName: attachName || null,
    attachText: attachText || null,
  }, () => {
    const err = chrome.runtime.lastError;
    // Keep re-delivering until the content script is listening. A slow tab can
    // take many seconds to load content.js; ~21s of retries (was ~5.6s) covers
    // it. The content script also claims on its own once loaded, so this is a
    // best-effort nudge, not the only delivery path.
    if (!err || attempt >= 30) return;
    setTimeout(() => pingFill(tabId, prompt, attempt + 1, send, mode, attachName, attachText), 700);
  });
}

function captureConversation(tabId) {
  if (tabId == null || !chrome.tabs || !chrome.tabs.sendMessage) {
    return Promise.resolve({ ok: false, reason: 'error' });
  }
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(Number(tabId), { type: 'captureConversation' }, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, reason: 'error' });
        return;
      }
      resolve(res || { ok: false, reason: 'empty' });
    });
  });
}

function sweepDispatchPending() {
  return Promise.all([getLocal(['dispatchPending']), queryTabs()]).then(([res, tabs]) => {
    const have = res && res.dispatchPending;
    if (!have || typeof have !== 'object' || !Object.keys(have).length) return null;
    const next = pruneDispatchPending(have, (tabs || []).map((t) => t && t.id).filter((id) => id != null));
    if (JSON.stringify(next) === JSON.stringify(have)) return null;
    return new Promise((resolve) => chrome.storage.local.set({ dispatchPending: next }, resolve));
  }).catch(() => {});
}

function claimDispatchFill(tabId) {
  return getLocal(['dispatchPending']).then((res) => {
    const taken = takeDispatchPending(res.dispatchPending, tabId);
    return new Promise((resolve) => {
      chrome.storage.local.set({ dispatchPending: taken.map }, () => resolve(taken.job));
    });
  });
}

if (chrome.tabs.onRemoved && chrome.tabs.onRemoved.addListener) {
  chrome.tabs.onRemoved.addListener((id) => {
    claimDispatchFill(id);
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
    if (tabId != null && chrome.tabs.get) {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          if (url) {
            chrome.tabs.create({ url, active: true }, (created) => resolve(!!(created && created.id)));
          } else resolve(false);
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

// 最早一个 deadline 到点就醒过来关页。worker 中途被杀掉也没关系：闹钟在浏览器进程里。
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

// 后台标签在浏览器刚恢复、窗口还没画出来、或被 Memory Saver 丢掉时，导航不会提交。
// 这种页重载一次才跑得了 content.js；已经重载过还是空白的，交给 deadline 关掉。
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
  try {
    const n = Number(new URL(url).searchParams.get('cawdue'));
    return n || 0;
  } catch (e) { return 0; }
}

function triggerFromUrl(url) {
  try {
    const t = new URL(url).searchParams.get('cawtrigger');
    if (t === 'automatic' || t === 'manual') return t;
  } catch (e) {}
  return 'automatic';
}

function queryTabs() {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.query) return resolve([]);
    chrome.tabs.query({}, (tabs) => {
      void chrome.runtime.lastError;
      resolve(tabs || []);
    });
  });
}

// worker 被杀掉之后：session 里还记着的页继续盯到 deadline；URL 上带 cawdue、
// 但会话里已经没有账本的（上次没写完，或浏览器重启把 session 清了）按截止时间收养或关掉。
// 浏览器重启后恢复出来的过期抓取页没有账本、cawdue 也过了，这里会直接关掉，
// 不会一直空白挂在标签栏上。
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
  // 账本按 tabId 认页，不认当前 URL：SPA 可能已经把 cawrefresh 从地址栏抹掉。
  Object.keys(scrapeBook).forEach((id) => {
    const tab = byId[id];
    if (!tab) {
      delete scrapeBook[id];
      delete scrapeTabs[id];
      return;
    }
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
  // 会话账本丢了（浏览器重启会清 session，或上次还没写完 worker 就死了）：
  // URL 上的 cawdue 还在。过点或没有截止时间的，当成恢复出来的空白页直接关。
  tabs.forEach((tab) => {
    if (!tab || tab.id == null || scrapeBook[tab.id]) return;
    const url = tab.url || tab.pendingUrl || '';
    if (!isScrapeUrl(url)) return;
    const due = deadlineFromUrl(url) || deadlineFromUrl(tab.pendingUrl || '');
    if (!due || due <= now) {
      chrome.tabs.remove(tab.id, () => void chrome.runtime.lastError);
      return;
    }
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
    // 闹钟可能比 when 早一点点；留 1s 余量，避免空响一轮又要再排。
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

// 静默检查的对账原本在 runQuietRefresh 末尾。worker 若死在关页之前，那次对账不会发生；
// 账本清空时（正常关完，或恢复逻辑把过期页关掉）补记一次。quietRunning 期间由
// runQuietRefresh 自己记，这里不重复写。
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

if (chrome.tabs && chrome.tabs.onRemoved && chrome.tabs.onRemoved.addListener) {
  chrome.tabs.onRemoved.addListener((id) => {
    if (!scrapeBook[id] && !scrapeTabs[id]) return;
    forgetScrapeTab(id);
  });
}

// 打开一个标签页，等它被 content.js 抓完自己关掉；最多等 maxMs 就强制关、继续下一个。
// 截止时间写在 URL（cawdue）和 session 账本里，并挂 scrapeClose 闹钟。worker 被杀掉后
// 内存里的 setTimeout 没了，恢复逻辑或闹钟仍会把页关掉。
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
      } catch (e) { /* keep the registered URL */ }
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
        chrome.tabs.onRemoved.removeListener(onRemoved);
        forgetScrapeTab(tid);
        resolve();
      }
      function onRemoved(id) {
        if (id !== tid) return;
        done();
      }
      chrome.tabs.onRemoved.addListener(onRemoved);
      if (tabNeverLoaded(tab)) nudgeStuckTab(tid);
      scrapeBook[tid].nudge = setTimeout(() => nudgeStuckTab(tid), SCRAPE_NUDGE_MS);
    });
  });
}

async function runRefresh() {
  if (refreshing) return;
  refreshing = true;
  const started = Date.now();
  // 等启动扫尾结束再开页，避免把刚打开的抓取页当成“账本里有、查询结果里还没有”而丢掉。
  await booting;
  let results = null;
  setRefresh({ running: true, started, finished: null, results: null });
  try {
    const en = (await getLocal(['enabledAgents'])).enabledAgents || {};
    const list = AGENTS.filter((a) => en[a.id] !== false);
    // 轻页面：后台并行；重页面：前台逐个，抓到即关（同一 URL 只开一次）
    const bg = uniqueUrls(list, (a) => !a.foreground).map((u) => openAndWait(u, false, LIGHT_PAGE_MS, 'manual'));
    for (const u of uniqueUrls(list, (a) => a.foreground)) await openAndWait(u, true, HEAVY_PAGE_MS, 'manual');
    await Promise.all(bg);
    results = await recordRefreshFailures(list, started, 'manual');
  } finally {
    refreshing = false;
    setRefresh({ running: false, finished: Date.now(), results });
  }
}
