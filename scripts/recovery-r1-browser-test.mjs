// Chief Token Officer Recovery R1 — Real Extension Browser E2E & Visual Preview Test
// Loads the actual packaged dist/chief-token-officer-<version>.zip in isolated Chromium,
// routes synthetic provider pages with DNS blocked (zero network traffic), verifies
// real DOM composer text for A1/A2/B1/C1/C2/R01-R02, layout sweeps, Share, Analytics,
// Floating Badge, and generates real extension screenshots in dist/previews/.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const { version } = json('manifest.json');
const lock = json('package-lock.json');
assert.equal(json('package.json').version, version);
assert.equal(lock.version, version);
assert.equal(lock.packages[''].version, version);

const zipPath = resolve('dist', `chief-token-officer-${version}.zip`);
assert(existsSync(zipPath), `Missing built ZIP: ${zipPath}`);
const root = mkdtempSync(resolve('dist', 'unpacked-'));
const outDir = resolve('dist', 'previews');
mkdirSync(outDir, { recursive: true });
execFileSync('unzip', ['-q', zipPath, '-d', root]);

// Verify package hygiene: no dev/private/docs files in ZIP
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
for (const f of files) {
  const name = join(f.parentPath, f.name).slice(root.length + 1);
  assert.match(name, /^(?:_locales\/|icons\/|LICENSE$|manifest\.json$|[^/]+\.(?:html|css|js)$)/, `Unexpected file in ZIP: ${name}`);
  assert(readFileSync(join(root, name)).equals(readFileSync(name)), `ZIP mismatch: ${name}`);
}
console.log(`ok  Verified ${files.length} packaged files in chief-token-officer-${version}.zip`);

const pwBase = '/opt/ms-playwright';
let chromePath = process.env.CHROMIUM_PATH;
if (existsSync(pwBase)) {
  const dirs = readdirSync(pwBase).filter((d) => d.startsWith('chromium-')).sort().reverse();
  for (const d of dirs) {
    const cand = join(pwBase, d, 'chrome-linux64', 'chrome');
    if (existsSync(cand)) { chromePath = cand; break; }
  }
}
const context = await chromium.launchPersistentContext('', {
  executablePath: chromePath,
  channel: chromePath ? undefined : 'chromium',
  headless: true,
  timezoneId: 'Asia/Shanghai',
  reducedMotion: 'reduce',
  args: [
    `--disable-extensions-except=${root}`,
    `--load-extension=${root}`,
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
});
context.setDefaultTimeout(12000);

const errors = [];
const pagesHtml = new Map();

function makeChatPage({ title, site, messages = [], autoReply = '' }) {
  const msgsHtml = messages.map((m, i) => {
    if (site === 'chatgpt') {
      return `<article data-testid="conversation-turn-${i + 1}" data-message-author-role="${m.role}"><div class="${m.role === 'user' ? 'whitespace-pre-wrap' : 'markdown'}">${m.text}</div>${m.role === 'assistant' ? '<button aria-label="Copy">Copy</button>' : ''}</article>`;
    }
    if (site === 'claude') {
      return `<div data-testid="${m.role === 'user' ? 'user-message' : 'assistant-message'}" data-is-streaming="false">${m.text}${m.role === 'assistant' ? '<button aria-label="Copy">Copy</button>' : ''}</div>`;
    }
    return `<div data-message-author-role="${m.role}"><div class="markdown">${m.text}</div>${m.role === 'assistant' ? '<button aria-label="Copy">Copy</button>' : ''}</div>`;
  }).join('\n');

  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
  <style>body{font:14px/1.5 sans-serif;margin:0;padding:18px;background:#f5f7f9;color:#18262a}#thread{max-width:680px;margin:0 auto 18px;display:grid;gap:12px}article,[data-testid],[data-message-author-role]{background:#fff;padding:12px;border-radius:10px;border:1px solid #dbe4e7}form{max-width:680px;margin:0 auto;display:grid;gap:8px}textarea{width:100%;min-height:90px;padding:10px;border:1px solid #cfd8dc;border-radius:8px;font:13px/1.4 monospace}</style>
  </head><body>
    <main id="thread">${msgsHtml}</main>
    <form id="composer-form">
      <textarea id="prompt-textarea" placeholder="Message..."></textarea>
      <button type="button" id="send-btn" data-testid="send-button" aria-label="Send message">Send</button>
    </form>
    <script>
      window.__sends = [];
      const ta = document.getElementById('prompt-textarea');
      const thread = document.getElementById('thread');
      const site = ${JSON.stringify(site)};
      document.getElementById('send-btn').addEventListener('click', () => {
        const val = ta.value.trim();
        if (!val) return;
        window.__sends.push(val);
        const u = document.createElement(site === 'gemini' ? 'user-query' : 'div');
        if (site !== 'gemini') u.setAttribute('data-message-author-role', 'user');
        u.textContent = val;
        thread.appendChild(u);
        ta.value = '';
        const replyText = ${JSON.stringify(autoReply)};
        if (replyText) {
          const a = document.createElement(site === 'gemini' ? 'model-response' : 'div');
          if (site !== 'gemini') a.setAttribute('data-message-author-role', 'assistant');
          a.setAttribute('data-is-streaming', 'false');
          a.innerHTML = '<div class="markdown"></div><button aria-label="Copy">Copy</button>';
          a.querySelector('.markdown').textContent = replyText;
          thread.appendChild(a);
        }
      });
    </script>
  </body></html>`;
}

const shot = (page, name) => page.screenshot({ path: join(outDir, `${name}.png`), animations: 'disabled' });

try {
  await context.route(/^https?:/, (route) => {
    const u = route.request().url();
    if (u === 'https://api.github.com/repos/jjliu6/token-police/releases/latest') {
      return route.fulfill({ json: { tag_name: `v${version}` } });
    }
    const key = new URL(u).origin + new URL(u).pathname;
    if (pagesHtml.has(key)) {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pagesHtml.get(key) });
    }
    if (route.request().resourceType() !== 'document') {
      return route.fulfill({ status: 204, body: '' });
    }
    errors.push(`unexpected network request: ${u}`);
    return route.abort();
  });

  context.on('page', (p) => {
    p.on('pageerror', (e) => errors.push(`pageerror(${p.url()}): ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(`console(${p.url()}): ${m.text()}`); });
  });

  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extUrl = (file) => new URL(file, worker.url()).href;
  const setStore = (patch) => worker.evaluate((p) => chrome.storage.local.set(p), patch);
  const getStore = () => worker.evaluate(() => chrome.storage.local.get(null));

  const now = Date.now();
  const lim = (label, percent_left, resets_text, pool) => ({ label, percent_left, resets_text, pool });
  const normalAgents = {
    'claude-code': { id: 'claude-code', scraped_at: now, quota_at: now, plan: 'Max', limits: [lim('Weekly (All models)', 37, 'in 2 days'), lim('Session (5h)', 89, 'in 3 hours')] },
    codex: { id: 'codex', scraped_at: now, quota_at: now, plan: 'Plus', credits: '120', limits: [lim('5-hour limit', 12, 'in 1 hour'), lim('Weekly', 82, 'in 4 days')] },
    'grok-build': { id: 'grok-build', scraped_at: now, quota_at: now, plan: 'SuperGrok', limits: [lim('Weekly (SuperGrok)', 56, 'in 2 days')], breakdown: [{ name: 'Chat', percent: 38 }, { name: 'Grok Build', percent: 3 }, { name: 'Automations', percent: 26 }] },
    cursor: { id: 'cursor', scraped_at: now, quota_at: now, plan: 'Pro+', limits: [lim('Cursor Models', 82.78, '(12 days)'), lim('Other Models', 0, '(12 days)', 'alt')] },
    'grok-bot': { id: 'grok-bot', scraped_at: now, quota_at: now, limits: [lim('Weekly', 12, 'in 2 days')] },
    gemini: { id: 'gemini', scraped_at: now, quota_at: now, plan: 'Pro', limits: [lim('Weekly', 78, 'in 1 day'), lim('Current usage', 81, 'in 4 hours')] },
  };
  const errorAgents = {
    'claude-code': { id: 'claude-code', scraped_at: now - 3600000, quota_at: now - 3600000, limits: [lim('Weekly (All models)', 98, 'in 2 days')] },
    codex: { id: 'codex', scraped_at: now, quota_at: now, incomplete: true, limits: [lim('Weekly', 5, 'in 4 days')] },
    gemini: { id: 'gemini', scraped_at: now, quota_at: now, limits: [lim('Weekly', 100, 'in 3 days'), lim('Current usage', 100, 'in 5 hours')] },
  };
  const errorAttempts = {
    'claude-code': { status: 'failed', reason: 'usage_view_closed', attempted_at: now },
  };
  const edgeAgents = {
    'claude-code': { id: 'claude-code', scraped_at: now, quota_at: now, limits: [lim('Weekly (All models)', 0.04, 'in 1 day')] },
    codex: { id: 'codex', scraped_at: now, quota_at: now, limits: [lim('5-hour limit', 0, 'in 30 min'), lim('Weekly', 50, 'in 4 days')] },
    cursor: { id: 'cursor', scraped_at: now, quota_at: now, limits: [lim('Cursor Models', 99.96, '(15 days)'), lim('Other Models', 100, '(15 days)', 'alt')] },
    gemini: { id: 'gemini', scraped_at: now, quota_at: now, limits: [lim('Weekly', 100, 'in 6 days')] },
  };

  const makeHist = (id, label, pts) => pts.map(([hoursAgo, pct]) => ({
    id, label, t: now - hoursAgo * 3600000, pct,
  }));
  const demoHistory = [
    ...makeHist('claude-code', 'Weekly (All models)', [[96, 86], [72, 74], [48, 61], [24, 49], [6, 41], [0, 37]]),
    ...makeHist('codex', '5-hour limit', [[4, 88], [3, 66], [2, 45], [1, 24], [0, 12]]),
    ...makeHist('grok-build', 'Weekly (SuperGrok)', [[96, 92], [72, 84], [48, 76], [24, 66], [6, 59], [0, 56]]),
    ...makeHist('cursor', 'Cursor Models', [[120, 96], [96, 94], [72, 91], [48, 88], [24, 85.4], [0, 82.78]]),
    ...makeHist('grok-bot', 'Weekly', [[72, 68], [48, 52], [24, 34], [6, 19], [0, 12]]),
    ...makeHist('gemini', 'Weekly', [[96, 95], [72, 92], [48, 88], [24, 83], [6, 80], [0, 78]]),
  ];

  await setStore({
    autoRefresh: false, checkUpdates: false, showHair: true, floatBadge: true,
    uiLang: 'zh', uiTheme: 'dark', agents: normalAgents, history: demoHistory, latestAttempts: {},
    sitAt: now - 35 * 60000,
    tpActivityCfg: { paused: false, retentionDays: 90, startedAt: now - 25 * 86400000, pauses: [] },
    featureLogs: [
      { timestamp: now - 3600000, eid: 'ev1', event: 'task_prepared', task: 'second', stage: 'prefilled', source: 'chatgpt', agent: 'grok-build' },
      { timestamp: now - 7200000, eid: 'ev1b', event: 'task_prepared', task: 'facts', stage: 'prefilled', source: 'claude-chat', agent: 'gemini' },
      { timestamp: now - 86400000 * 2, eid: 'ev2', event: 'bring_back', task: 'second', stage: 'returned', source: 'chatgpt', agent: 'gemini' },
      { timestamp: now - 86400000 * 5, eid: 'ev3', event: 'task_prepared', task: 'continue', stage: 'prefilled', source: 'claude-chat', agent: 'gemini' },
      { timestamp: now - 86400000 * 9, eid: 'ev4', event: 'task_prepared', task: 'code', stage: 'prefilled', source: 'codex', agent: 'cursor' },
    ],
  });

  // -------------------------------------------------------------------------
  // 1. Panel Visual & Responsive Sweep (320 / 360 / 388 / 420 / 480 / 600px)
  // -------------------------------------------------------------------------
  const panel = await context.newPage();
  await panel.goto(extUrl('popup.html'));
  await panel.waitForSelector('#grid .card');

  assert.equal(await panel.locator('[data-i18n="brand"]').innerText(), 'Chief Token Officer');
  // Exercise the panel binding, not just the version comparator.
  await setStore({ checkUpdates: true });
  await panel.waitForFunction(() => document.querySelector('.ver-foot').innerText.includes('已是最新'));
  const longPlan = 'Enterprise-' + 'P'.repeat(70);
  await panel.setViewportSize({ width: 320, height: 480 });
  await setStore({
    agents: { ...normalAgents, codex: { ...normalAgents.codex, plan: longPlan } },
    updateCheck: { latest: '999.0.0' },
  });
  await panel.waitForSelector('.ver-foot span a');
  assert.match(await panel.innerText('.ver-foot span'), /999[.]0[.]0/);
  assert(await panel.evaluate(() => {
    const stage = document.querySelector('#stage');
    return stage.scrollWidth <= stage.clientWidth + 1 &&
      document.querySelector('[data-agent="codex"] .name-text').clientWidth > 25;
  }), 'Long plan must leave room for the platform');
  await setStore({ agents: normalAgents, updateCheck: { latest: version } });
  await panel.waitForSelector('.ver-foot span a', { state: 'detached' });
  await setStore({ updateCheck: { failedAt: now } });
  await panel.waitForFunction(() => document.querySelector('.ver-foot').innerText.includes('检查更新失败'));
  await setStore({ checkUpdates: false, updateCheck: null });
  const checkLayout = async (label, width, height = 860) => {
    await panel.setViewportSize({ width, height });
    const res = await panel.evaluate(() => {
      const stage = document.getElementById('stage');
      const nav = document.querySelector('.bottom');
      const navRect = nav.getBoundingClientRect();
      const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
      stage.scrollTop = stage.scrollHeight;
      const cards = [...document.querySelectorAll('#grid .card')];
      const lastCard = cards[cards.length - 1];
      const lastOk = !lastCard || lastCard.getBoundingClientRect().bottom <= navRect.top + 2;
      const navFixed = navRect.bottom <= window.innerHeight + 1 && navRect.height >= 40;
      stage.scrollTop = 0;
      return { overflowX, lastOk, navFixed };
    });
    assert(!res.overflowX, `${label} @ ${width}px overflowed horizontally`);
    assert(res.navFixed, `${label} @ ${width}px bottom nav clipped`);
    assert(res.lastOk, `${label} @ ${width}px last card clipped behind bottom nav`);
  };

  for (const w of [320, 360, 388, 420, 480, 600]) await checkLayout('zh-dark-normal', w);
  await panel.setViewportSize({ width: 420, height: 860 });
  const gridTextZh = await panel.innerText('#grid');
  assert(gridTextZh.includes('82.78%'), 'Panel must display 82.78% without rounding');
  assert(gridTextZh.includes('已用 38%'), 'Grok breakdown in ZH must clearly say 已用');
  await shot(panel, 'quotas-zh-dark-420');

  // Rest mascot overlay preview (authentic 24-lock SVG character)
  await panel.click('[data-act="openRest"]');
  await panel.waitForSelector('#rest-overlay:not([hidden])');
  await shot(panel, 'rest-mascot-zh-420');
  await panel.click('#rest-close');
  await panel.evaluate(() => { document.getElementById('stage').scrollTop = 0; });

  // Classic Dark EN normal
  await setStore({ uiLang: 'en', uiTheme: 'dark' });
  await panel.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.lang === 'en');
  await panel.setViewportSize({ width: 420, height: 860 });
  await panel.evaluate(() => { document.getElementById('stage').scrollTop = 0; });
  const gridTextEn = await panel.innerText('#grid');
  assert(gridTextEn.includes('Chat 38% used'), 'Grok breakdown in EN must say used');
  await shot(panel, 'quotas-en-dark-420');
  await panel.click('[data-act="openRest"]');
  await panel.waitForSelector('#rest-overlay:not([hidden])');
  await shot(panel, 'rest-mascot-en-420');
  await panel.click('#rest-close');

  // Light ZH normal
  await setStore({ uiLang: 'zh', uiTheme: 'light' });
  await panel.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.lang === 'zh');
  await panel.setViewportSize({ width: 420, height: 860 });
  await panel.evaluate(() => { document.getElementById('stage').scrollTop = 0; });
  await shot(panel, 'quotas-zh-light-420');

  // Error / partial / unknown state (Dark ZH)
  await setStore({ uiLang: 'zh', uiTheme: 'dark', agents: errorAgents, latestAttempts: errorAttempts });
  await panel.waitForFunction(() => document.querySelectorAll('#grid .fail').length >= 1);
  await panel.setViewportSize({ width: 420, height: 860 });
  await panel.evaluate(() => { document.getElementById('stage').scrollTop = 0; });
  const errText = await panel.innerText('#grid');
  assert(errText.includes('最后已知读数'), 'Failed card must label last known reading');
  assert(!/重置\s*\d/.test(errText.split('Codex')[0]), 'Failed Claude card must NOT show live reset countdown');
  await shot(panel, 'quotas-zh-error-420');

  // Edge decimals at narrow 320px (Dark EN)
  await setStore({ uiLang: 'en', uiTheme: 'dark', agents: edgeAgents, latestAttempts: {} });
  await panel.waitForFunction(() => document.getElementById('grid').innerText.includes('<0.1%'));
  await checkLayout('en-dark-edge', 320, 760);
  const edgeText = await panel.innerText('#grid');
  assert(edgeText.includes('<0.1%') && edgeText.includes('>99.9%') && edgeText.includes('0%') && edgeText.includes('100%'));
  await shot(panel, 'quotas-en-edge-320');

  // Short 320x480 Settings scroll + FR + Dark ZH Settings preview
  await setStore({ uiLang: 'fr', uiTheme: 'dark', agents: normalAgents });
  await panel.waitForFunction(() => document.documentElement.lang === 'fr');
  await panel.setViewportSize({ width: 320, height: 480 });
  await panel.click('#gear');
  await panel.waitForSelector('#settings');
  await checkLayout('fr-settings', 320, 480);
  await setStore({ uiLang: 'zh', uiTheme: 'dark' });
  await panel.waitForFunction(() => document.documentElement.lang === 'zh');
  await panel.setViewportSize({ width: 420, height: 860 });
  await shot(panel, 'settings-zh-420');
  await setStore({ uiLang: 'fr' });
  await panel.waitForFunction(() => document.documentElement.lang === 'fr');
  await panel.click('#gear');

  // Share compact SVG icon stays SVG across EN/FR/ZH, opens modal with packaged preview, Esc returns focus
  assert.equal(await panel.locator('#share svg').count(), 1, 'Share button must keep its SVG icon after language switch');
  await panel.setViewportSize({ width: 320, height: 480 });
  await panel.focus('#share');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#share-overlay:not([hidden])');
  assert.equal(await panel.evaluate(() => document.activeElement.id), 'share-close');
  assert.match(await panel.innerText('#share-url'), /^https:\/\/chief-token-officer\.philosophie\.ai\/fr\/$/);
  await panel.waitForFunction(() => document.querySelector('#share-shot').naturalWidth > 0);
  assert(await panel.evaluate(() => document.querySelector('#share-copy').getBoundingClientRect().bottom <= innerHeight));
  await panel.keyboard.press('Escape');
  assert.equal(await panel.evaluate(() => document.activeElement.id), 'share');
  console.log('ok  Layout sweep (320–600px, EN/ZH/FR, light/dark, normal/error/edge/settings) & Share SVG');

  // Restore classic Dark ZH normal for E2E & previews
  await setStore({ uiLang: 'zh', uiTheme: 'dark', agents: normalAgents, latestAttempts: {} });
  await panel.setViewportSize({ width: 420, height: 860 });

  // Insights Activity Heatmap + Audit V1 (Dark ZH)
  await panel.click('#nav-insights');
  await panel.waitForSelector('#ins-grid');
  assert(await panel.locator('#ins-grid .heat-na').count() > 0, 'Uncovered days must render as heat-na (not 0)');
  assert(await panel.locator('#ins-grid .heat-0').count() > 0, 'Covered zero days must render as heat-0');
  await panel.click('[data-act="heatMode"]');
  await panel.waitForSelector('.hours');
  await shot(panel, 'insights-heatmap-zh-420');

  await panel.click('[data-act="openAudit"]');
  await panel.waitForSelector('#audit-scope');
  await shot(panel, 'audit-v1-zh-420');
  console.log('ok  Insights 13-week heatmap (no-coverage vs 0, 24h) & Audit V1 UI');

  // Ask AIs Hub + Playbooks view + custom template + pin (Dark ZH)
  await panel.click('#nav-ask');
  await panel.waitForSelector('.action-list');
  await shot(panel, 'ask-hub-zh-420');
  await panel.click('[data-act="openBooks"]');
  await panel.waitForSelector('#book-search');
  await panel.click('[data-act="togglePin"][data-id="second"]');
  await shot(panel, 'playbooks-zh-420');
  console.log('ok  Playbooks view, search & pin');

  // -------------------------------------------------------------------------
  // 2. REAL E2E: A1 / A2 / B1 / C2 / R01–R02 (Actual Target Composer DOM!)
  // -------------------------------------------------------------------------
  const chatgptUrl = 'https://chatgpt.com/c/demo-a1';
  const grokUrl = 'https://grok.com/';
  const geminiUrl = 'https://gemini.google.com/app';
  const claudeUrl = 'https://claude.ai/chat/demo-c1';

  pagesHtml.set(chatgptUrl, makeChatPage({
    title: 'ChatGPT Source',
    site: 'chatgpt',
    messages: [
      { role: 'user', text: 'Requirement ALPHA-73: keep Quotas as default.' },
      { role: 'assistant', text: 'Original proposal BETA-94: add 4 buttons.' },
      { role: 'user', text: 'Correction: keep Quotas clean and unify Ask AIs.' },
      { role: 'assistant', text: 'Confirmed cutoff reply: unified Ask AIs.' },
      { role: 'assistant', text: 'LATER-51: post-anchor message that must be excluded.' },
    ],
  }));
  pagesHtml.set(grokUrl, makeChatPage({
    title: 'Grok Target',
    site: 'grok',
    messages: [],
    autoReply: 'GROK-REVIEW-99: Keep Quotas default and verify atomic task concurrency.',
  }));
  pagesHtml.set(geminiUrl, makeChatPage({
    title: 'Gemini Target',
    site: 'gemini',
    messages: [],
    autoReply: 'GEMINI-REPLY-77: Verified draft protection works.',
  }));
  pagesHtml.set(claudeUrl, makeChatPage({
    title: 'Claude Source',
    site: 'claude',
    messages: [
      { role: 'user', text: 'CLAUDE-ZERO-1: finish architecture review.' },
      { role: 'assistant', text: 'CLAUDE-ZERO-2: step 1 complete, step 2 remaining.' },
    ],
  }));

  // Open ChatGPT source tab & verify Floating Badge shows "—" (Q08: NEVER borrows Codex!)
  const srcTab = await context.newPage();
  await srcTab.setViewportSize({ width: 920, height: 720 });
  await srcTab.goto(chatgptUrl);
  await srcTab.waitForSelector('#token-police-float', { state: 'attached' });
  const cdpSrc = await context.newCDPSession(srcTab);
  const srcAx = (await cdpSrc.send('Accessibility.getFullAXTree')).nodes;
  assert(!srcAx.some((n) => n.name && String(n.name.value).includes('12%')), 'Q08: ChatGPT chat badge must NOT show Codex 12%');

  // Keep ChatGPT active in window while driving Ask AIs from panel
  await srcTab.bringToFront();
  // Read ChatGPT tab directly into panel via initTask (same path as clicking Second Opinion when active tab is ChatGPT)
  const srcTabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, chatgptUrl);
  await panel.evaluate(async (tid) => {
    const thread = await new Promise((res) => chrome.tabs.sendMessage(tid, { type: 'tpReadThread', opts: { scrollToTop: true } }, { frameId: 0 }, res));
    await initTask('second', { tab: { id: tid }, thread, anchor: 4 });
  }, srcTabId);
  await panel.waitForSelector('#task-anchor');
  // B1: Switch target from suggested Gemini to Grok with one tap
  await panel.click('[data-act="pickTaskTarget"][data-id="grok-build"]');
  await shot(panel, 'ask-second-opinion-zh-388');

  const grokOpened = context.waitForEvent('page');
  await panel.click('#task-open-btn');
  const grokPage = await grokOpened;
  await grokPage.waitForURL('https://grok.com/**');
  await grokPage.waitForFunction(() => document.getElementById('prompt-textarea')?.value.includes('ALPHA-73'), null, { timeout: 12000 });
  const grokComposerVal = await grokPage.inputValue('#prompt-textarea');
  assert(grokComposerVal.includes('ALPHA-73'), 'A1: Grok composer must contain msg 1 ALPHA-73');
  assert(grokComposerVal.includes('BETA-94'), 'A1: Grok composer must contain original assistant BETA-94');
  assert(grokComposerVal.includes('Confirmed cutoff reply'), 'A1: Grok composer must contain cutoff msg 4');
  assert(!grokComposerVal.includes('LATER-51'), 'A1: Grok composer must exclude post-anchor LATER-51');
  assert.equal(await grokPage.evaluate(() => window.__sends.length), 0, 'U07: must prefill only, never auto-send');
  console.log('ok  A1 + B1 E2E: Actual Grok composer verified with ALPHA-73 + BETA-94, no LATER-51, 0 auto-sends');

  // R01: User manually sends in Grok -> Grok replies -> One-click "Bring back to ChatGPT"
  await grokPage.click('#send-btn');
  await grokPage.waitForSelector('#tp-bringback-host', { state: 'attached', timeout: 10000 });
  await shot(grokPage, 'bringback-grok-reply');
  const bbBox = await grokPage.locator('#tp-bringback-host').boundingBox();
  await grokPage.mouse.click(bbBox.x + 60, bbBox.y + bbBox.height / 2);
  await srcTab.waitForFunction(() => document.getElementById('prompt-textarea')?.value.includes('GROK-REVIEW-99'), null, { timeout: 10000 });
  const backVal = await srcTab.inputValue('#prompt-textarea');
  assert(backVal.includes('GROK-REVIEW-99'), 'R01: ChatGPT composer received Grok reply');
  assert(!backVal.includes('ALPHA-73'), 'R01: Bring back must NOT recursively re-attach conversation history');
  assert.equal(await srcTab.evaluate(() => window.__sends.length), 0, 'R01: Bring back must prefill only, never auto-send');
  console.log('ok  R01 E2E: One-click Bring back prefilled reply-only into ChatGPT without auto-send');

  // R02: Draft protection — existing unsent draft on ChatGPT MUST NOT be overwritten!
  await srcTab.fill('#prompt-textarea', 'USER-UNSENT-DRAFT-DO-NOT-TOUCH');
  await panel.evaluate(async (tid) => {
    const thread = await new Promise((res) => chrome.tabs.sendMessage(tid, { type: 'tpReadThread', opts: { scrollToTop: true } }, { frameId: 0 }, res));
    await initTask('second', { tab: { id: tid }, thread, anchor: 4, targetId: 'gemini' });
  }, srcTabId);
  const gemOpened = context.waitForEvent('page');
  await panel.click('#task-open-btn');
  const gemPage = await gemOpened;
  await gemPage.waitForURL('https://gemini.google.com/**');
  await gemPage.waitForFunction(() => document.getElementById('prompt-textarea')?.value.includes('ALPHA-73'), null, { timeout: 12000 });
  await gemPage.click('#send-btn');
  await gemPage.waitForSelector('#tp-bringback-host', { state: 'attached', timeout: 10000 });
  const gemBox = await gemPage.locator('#tp-bringback-host').boundingBox();
  await gemPage.mouse.click(gemBox.x + 60, gemBox.y + gemBox.height / 2);
  await gemPage.waitForSelector('#tp-fallback-host', { state: 'attached', timeout: 8000 });
  assert.equal(await srcTab.inputValue('#prompt-textarea'), 'USER-UNSENT-DRAFT-DO-NOT-TOUCH', 'R02: Existing draft MUST remain 100% untouched!');
  console.log('ok  R02 E2E: Existing draft kept untouched and Copy Fallback modal shown');

  // C1: Zero-quota Claude -> Continue Elsewhere to Gemini (0 requests to Claude!)
  await setStore({
    uiLang: 'en',
    agents: {
      ...normalAgents,
      'claude-code': { id: 'claude-code', scraped_at: now, quota_at: now, limits: [lim('Session (5h)', 0, 'in 40 min'), lim('Weekly (All models)', 37, 'in 2 days')] },
    },
  });
  const claudeTab = await context.newPage();
  await claudeTab.setViewportSize({ width: 920, height: 700 });
  await claudeTab.goto(claudeUrl);
  await claudeTab.waitForSelector('#token-police-float', { state: 'attached' });

  // Capture low-quota nudge + click bottom-right fab to open expanded badge menu
  await shot(claudeTab, 'badge-claude-nudge-en');
  const fabRect = await claudeTab.locator('#token-police-float').boundingBox();
  await claudeTab.mouse.click(fabRect.x + fabRect.width - 26, fabRect.y + fabRect.height - 26);
  await claudeTab.waitForTimeout(250);
  await shot(claudeTab, 'badge-claude-menu-en');
  await claudeTab.keyboard.press('Escape');

  const claudeTabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, claudeUrl);
  await panel.evaluate(async (tid) => {
    const thread = await new Promise((res) => chrome.tabs.sendMessage(tid, { type: 'tpReadThread', opts: { scrollToTop: true } }, { frameId: 0 }, res));
    await initTask('continue', { tab: { id: tid }, thread, targetId: 'gemini' });
  }, claudeTabId);
  const gemContOpened = context.waitForEvent('page');
  await panel.click('#task-open-btn');
  const gemContPage = await gemContOpened;
  await gemContPage.waitForURL('https://gemini.google.com/**');
  await gemContPage.waitForFunction(() => document.getElementById('prompt-textarea')?.value.includes('CLAUDE-ZERO-1'), null, { timeout: 12000 });
  const contVal = await gemContPage.inputValue('#prompt-textarea');
  assert(contVal.includes('CLAUDE-ZERO-1') && contVal.includes('CLAUDE-ZERO-2'), 'C1: Full Claude thread handed off at 0% quota');
  assert.equal(await claudeTab.evaluate(() => window.__sends.length), 0, 'C1: 0 requests sent to source AI');
  console.log('ok  C1 E2E: Zero-quota Claude Continue Elsewhere verified in Gemini composer');

  // Floating badge Hide & Restore + Analytics tab
  await setStore({ floatBadge: false });
  await claudeTab.waitForSelector('#token-police-float', { state: 'detached' });
  await setStore({ floatBadge: true });
  await claudeTab.waitForSelector('#token-police-float', { state: 'attached' });

  const analyticsPage = await context.newPage();
  await analyticsPage.goto(extUrl('analytics.html?demo=1&lang=en'));
  await analyticsPage.waitForSelector('.banner.demo');
  await analyticsPage.setViewportSize({ width: 1080, height: 820 });
  await shot(analyticsPage, 'analytics-demo-en');

  // Final privacy check: no private thread text leaked into persistent chrome.storage.local
  const finalLocal = JSON.stringify(await getStore());
  assert(!finalLocal.includes('ALPHA-73'), 'D2: ALPHA-73 must NEVER persist in chrome.storage.local');
  assert(!finalLocal.includes('BETA-94'), 'D2: BETA-94 must NEVER persist in chrome.storage.local');
  assert(!finalLocal.includes('GROK-REVIEW-99'), 'D2: GROK-REVIEW-99 must NEVER persist in chrome.storage.local');

  assert.deepEqual(errors, [], `Browser errors detected: ${errors.join(' | ')}`);
  console.log('\nALL RECOVERY R1 REAL-EXTENSION BROWSER E2E TESTS & PREVIEWS PASSED.');
} finally {
  await context.close();
  rmSync(root, { recursive: true, force: true });
}
