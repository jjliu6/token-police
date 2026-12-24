// npm run test:preview (after npx playwright install chromium --no-shell).
// Load the actual distribution in a temporary profile. Do not use a user's
// browser, sessions, provider traffic or real observations in preview images.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const { version } = json('manifest.json');
const lock = json('package-lock.json');
for (const v of [json('package.json').version, lock.version, lock.packages[''].version]) assert.equal(v, version);
const root = mkdtempSync(resolve('dist', 'unpacked-'));
const out = resolve('dist', 'previews');
mkdirSync(out, { recursive: true });
execFileSync('unzip', ['-q', `dist/token_police-${version}.zip`, '-d', root]);
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile());
for (const f of files) {
  const name = join(f.parentPath, f.name).slice(root.length + 1);
  assert.match(name, /^(?:_locales\/|icons\/|LICENSE$|manifest\.json$|[^/]+\.(?:html|css|js)$)/);
  assert(readFileSync(join(root, name)).equals(readFileSync(name)), name);
}
console.log(`Verified ${files.length} package files, v${version}`);
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce',
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
});
context.setDefaultTimeout(5000);
const errors = [];
const fixture = 'https://claude.ai/new';
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`), animations: 'disabled' });
try {
  await context.route(/^https?:/, route => {
    // Worker boot may precede storage setup. Intercept the existing public
    // update check; only its exact GET, without a body, is expected.
    if (route.request().url() === 'https://api.github.com/repos/jjliu6/token-police/releases/latest') {
      assert.equal(route.request().method(), 'GET');
      assert.equal(route.request().postData(), null);
      return route.fulfill({ json: { tag_name: `v${version}` } });
    }
    if (route.request().url() === fixture) {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="background:#edf1f5"></body>' });
    }
    errors.push('unexpected page request: ' + route.request().url());
    return route.abort();
  });
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  const url = file => new URL(file, worker.url()).href;
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), version);
  const store = patch => worker.evaluate(p => chrome.storage.local.set(p), patch);
  const at = Date.now();
  const limit = (label, percent_left, resets_text, pool) => ({ label, percent_left, resets_text, pool });
  const row = (...limits) => ({ scraped_at: at, limits });
  const agents = {
    'claude-code': row(limit('Weekly (All models)', 82, 'in 4 days'), limit('Session (5h)', 12, 'in 2 hours')),
    codex: row(limit('Weekly', 24, 'in 3 days'), limit('5-hour limit', 95, 'in 4 hours')),
    'grok-build': { ...row(limit('Weekly (SuperGrok)', 67, 'in 5 days')), breakdown: [{ name: 'Chat', percent: 18 }, { name: 'Grok Build', percent: 15 }] },
    cursor: { ...row(limit('Cursor Models', 56, 'in 9 days'), limit('Other Models', 8, 'in 9 days', 'alt')), plan: 'Pro' },
    'grok-bot': row(limit('Weekly', 0, 'in 6 hours')),
    gemini: row(limit('Weekly', 71, 'in 3 days'), limit('Current usage', 46, 'in 1 hour')),
  };
  for (const [id, a] of Object.entries(agents)) a.id = id;
  const states = {
    normal: { agents, latestAttempts: {} },
    empty: { agents: {}, latestAttempts: {} },
    failure: { agents: { codex: { ...agents.codex, scraped_at: at - 26 * 3600000 } },
      latestAttempts: { 'claude-code': { status: 'failed', reason: 'login_required', attempted_at: at }, codex: { status: 'failed', attempted_at: at } } },
    mixed: { agents: { ...agents, cursor: { id: 'cursor', scraped_at: at, tokens: { total: 123456 } },
      codex: row(limit('Weekly', 0), limit('5-hour limit', 20), limit('New unverified model window', 9)) }, latestAttempts: {} },
  };
  await store({ autoRefresh: false, checkUpdates: false, showHair: false, ...states.normal });
  const page = await context.newPage();
  await page.goto(url('popup.html'));
  const panel = async (lang, theme, state) => {
    await store({ uiLang: lang, uiTheme: theme, ...states[state] });
    await page.waitForFunction(([lang, theme, state]) => {
      const doc = document.documentElement;
      if (!doc.lang.startsWith(lang) || doc.dataset.theme !== theme) return false;
      const n = selector => document.querySelectorAll('#grid ' + selector).length;
      return state === 'normal' ? n('.secondary') === 4 && n('.ring') === 6 :
        state === 'empty' ? n('.card.empty') === 6 :
        state === 'failure' ? n('.fail') === 2 && n('.cache') === 1 : n('.secondary') === 4 && document.querySelector('#grid').innerText.includes('123.5K');
    }, [lang, theme, state]);
  };
  let count = 0;
  for (const lang of ['en', 'zh', 'fr']) for (const theme of ['light', 'dark']) {
    for (const state of Object.keys(states)) {
      await panel(lang, theme, state);
      for (const width of [320, 360, 420, 480, 600]) {
        await page.setViewportSize({ width, height: 860 });
        const issues = await page.evaluate(() => {
          const fail = [];
          for (const el of document.querySelectorAll('.brand,.card,.barwrap,.l0,.bottom,.footer-actions button,#logs,#stage,.right')) {
            const r = el.getBoundingClientRect();
            if (!r.width || r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1 ||
                (el.closest('.bottom') && r.bottom > innerHeight + 1)) fail.push(el.id || el.className);
          }
          const stage = document.querySelector('#stage');
          const footer = document.querySelector('.bottom');
          const y = footer.getBoundingClientRect().y;
          stage.scrollTop = stage.scrollHeight;
          if (footer.getBoundingClientRect().y !== y || stage.clientHeight < 100) fail.push('sticky actions');
          stage.scrollTop = 0;
          return fail;
        });
        const key = `${lang}-${theme}-${state}-${width}`;
        if (issues.length) errors.push(`${key}: ${issues.join(',')}`);
        if (['zh-dark-normal-420', 'en-light-normal-600', 'fr-light-failure-320', 'zh-light-empty-360', 'en-dark-mixed-480'].includes(key)) {
          await shot(page, key);
        }
        count++;
      }
    }
  }
  console.log(`${count} panel layouts checked`, errors);
  await panel('fr', 'light', 'normal');
  await page.setViewportSize({ width: 320, height: 480 });
  await page.click('#gear');
  await page.waitForFunction(() => !document.querySelector('#settings').hidden);
  const short = await page.evaluate(() => {
    const stage = document.querySelector('#stage');
    const footer = document.querySelector('.bottom').getBoundingClientRect();
    const settings = document.querySelector('#settings');
    const box = settings.getBoundingClientRect();
    const opened = {
      stage: stage.clientHeight,
      footerVisible: footer.top >= 0 && footer.bottom <= innerHeight + 1,
      settingsVisible: !settings.hidden && box.height > 40 && box.top >= 0 && box.top < innerHeight,
      overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    };
    stage.scrollTop = stage.scrollHeight;
    const cardReachable = [...document.querySelectorAll('#grid .card')].some((card) => {
      const box = card.getBoundingClientRect();
      return box.height > 40 && box.bottom > 0 && box.top < innerHeight;
    });
    return { ...opened, cardReachable };
  });
  assert(short.stage >= 80 && short.footerVisible && short.settingsVisible && short.cardReachable && !short.overflowX,
    `short settings panel clipped: ${JSON.stringify(short)}`);
  await page.evaluate(() => { document.querySelector('#stage').scrollTop = 0; });
  await shot(page, 'settings-fr-320x480');
  await page.click('#gear');
  await store({ uiTheme: 'system' });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(mode => document.documentElement.dataset.theme === mode, colorScheme);
  }
  await panel('zh', 'dark', 'normal');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.focus('#share');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#share-card');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'share-close');
  await page.locator('#share-shot').evaluate(img => img.decode());
  assert(await page.locator('#share-shot').evaluate(img => img.naturalWidth > 0 && img.src.startsWith(chrome.runtime.getURL('icons/'))));
  assert.match(await page.innerText('#share-url'), /^https:\/\/token-police\.philosophie\.ai\/(?:en\/)?$/);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'share');
  for (const tool of ['crosscheck', 'dispatch', 'logs']) {
    // Cross-check and Dispatch now sit behind Ask AIs; diagnostics stay a direct link.
    if (tool !== 'logs') await page.click('#ask-open');
    await page.click(tool === 'logs' ? '#logs' : `#${tool}-toggle`);
    await page.click(`#${tool}-close`);
    await page.waitForSelector(`#${tool}-close`, { state: 'hidden' });
  }
  const opened = context.waitForEvent('page');
  // Insights holds the activity view; the full quota analytics page is one button further.
  await page.click('#insights-open');
  await page.waitForSelector('#ins-grid');
  await shot(page, 'insights-zh');
  await page.click('#analytics-open');
  const analytics = await opened;
  await analytics.waitForURL(url('analytics.html'));
  await analytics.waitForSelector('#data');
  await analytics.goto(url('analytics.html?demo=1&lang=zh'));
  await analytics.waitForSelector('.banner.demo');
  for (const width of [320, 360, 420, 480, 600, 1280]) {
    await analytics.setViewportSize({ width, height: 900 });
    for (const days of [7, 90, 30]) {
      await analytics.click(`[data-range="${days}"]`);
      assert(await analytics.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Analytics overflow at ${width}`);
    }
  }
  await shot(analytics, 'analytics-zh');
  // Closed shadow root: test via actual mouse/keyboard and storage, not by
  // exposing extension internals or altering the distribution.
  const tab = await context.newPage();
  await tab.setViewportSize({ width: 420, height: 610 });
  await tab.goto(fixture);
  await tab.waitForSelector('#token-police-float', { state: 'attached' });
  await tab.mouse.click(370, 464);
  const cdp = await context.newCDPSession(tab);
  const controls = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes
    .filter(n => n.role.value === 'button').map(n => n.name.value);
  assert((await controls()).some(name => name.includes('用量分析')), 'badge menu did not open');
  await shot(tab, 'badge-zh');
  await tab.keyboard.press('Escape');
  assert.equal((await controls()).length, 1);
  await tab.keyboard.press('Enter');
  assert((await controls()).some(name => name.includes('同时问多个 AI')), 'keyboard must open the menu, with what fits a blank page');
  await tab.keyboard.press('Escape');
  await tab.mouse.move(370, 464);
  await tab.mouse.down();
  await tab.mouse.move(210, 400, { steps: 10 });
  await tab.mouse.up();
  await page.waitForFunction(async () => (await chrome.storage.local.get('floatPos')).floatPos?.right > 120);
  // Back to Quotas: the Insights sheet was left open above.
  await page.click('#nav-quotas');
  await page.waitForSelector('#insights-view', { state: 'hidden' });
  await page.click('#badge-toggle');
  await tab.waitForSelector('#token-police-float', { state: 'detached' });
  await page.click('#badge-reset');
  await tab.waitForSelector('#token-police-float', { state: 'attached' });
  assert.deepEqual(errors, []);
  console.log('System theme, Share focus/privacy, tool dialogs, Analytics, badge drag/hide/restore passed; no unexpected page requests or console errors.');
} finally {
  await context.close();
  rmSync(root, { recursive: true, force: true });
}
