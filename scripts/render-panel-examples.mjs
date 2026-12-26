// Run npm run build, then node scripts/render-panel-examples.mjs from repo root.
// Requires Playwright Chromium (or CHROMIUM_PATH), unzip, ImageMagick and CJK fonts.
// Rebuild the social card afterwards with python3 scripts/build-og-image.py.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const { version } = JSON.parse(readFileSync('manifest.json'));
const bundle = `dist/chief-token-officer-${version}.zip`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const root = mkdtempSync(resolve('dist', 'examples-'));
try {
  execFileSync('unzip', ['-q', bundle, '-d', root]);
  for (const file of ['popup.html', 'popup.js', 'manifest.json', 'i18n.js']) {
    assert.deepEqual(readFileSync(resolve(root, file)), readFileSync(file), 'Rebuild the extension first');
  }
  const now = Date.parse('2026-12-20T08:43:00Z');
  const lim = (label, percent_left, resets_text, pool) => ({ label, percent_left, resets_text, pool });
  const normalAgents = {
    'claude-code': { id: 'claude-code', scraped_at: now, quota_at: now, plan: 'Max', limits: [lim('Weekly (All models)', 37, 'in 2 days'), lim('Session (5h)', 89, 'in 3 hours')] },
    codex: { id: 'codex', scraped_at: now, quota_at: now, plan: 'Plus', credits: '120', limits: [lim('5-hour limit', 12, 'in 1 hour'), lim('Weekly', 82, 'in 4 days')] },
    'grok-build': { id: 'grok-build', scraped_at: now, quota_at: now, plan: 'SuperGrok', limits: [lim('Weekly (SuperGrok)', 56, 'in 2 days')], breakdown: [{ name: 'Chat', percent: 38 }, { name: 'Grok Build', percent: 3 }, { name: 'Automations', percent: 26 }] },
    cursor: { id: 'cursor', scraped_at: now, quota_at: now, plan: 'Pro+', limits: [lim('Cursor Models', 82.78, '(12 days)'), lim('Other Models', 0, '(12 days)', 'alt')] },
    'grok-bot': { id: 'grok-bot', scraped_at: now, quota_at: now, limits: [lim('Weekly', 12, 'in 2 days')] },
    gemini: { id: 'gemini', scraped_at: now, quota_at: now, plan: 'Pro', limits: [lim('Weekly', 78, 'in 1 day'), lim('Current usage', 81, 'in 4 hours')] },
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

  for (const lang of ['en', 'zh', 'fr']) {
    const panel = await browser.newPage({
      viewport: { width: 420, height: 1100 }, deviceScaleFactor: 2,
      timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce', offline: true,
    });
    const errors = [];
    panel.on('pageerror', e => errors.push(e.message));
    await panel.clock.setFixedTime(new Date(now));
    // Supply only the extension APIs needed for local rendering. Never patch the DOM.
    await panel.addInitScript(({ version, store }) => {
      window.chrome = {
        runtime: { getManifest: () => ({ version }), getURL: path => path },
        storage: {
          local: { get: (keys, cb) => cb(Object.fromEntries(keys.map(k => [k, store[k]]).filter(([, v]) => v !== undefined))) },
          onChanged: { addListener() {} },
        },
      };
    }, { version, store: {
      uiLang: lang, uiTheme: 'dark', agents: normalAgents, history: demoHistory,
      sitAt: now - 35 * 60000, updateCheck: { latest: version, checkedAt: now },
    } });
    await panel.goto(pathToFileURL(resolve(root, 'popup.html')).href);
    await panel.evaluate(() => document.fonts.ready);
    const link = panel.locator('.ver-foot > a');
    const host = 'chief-token-officer.philosophie.ai';
    assert.equal(await link.getAttribute('href'), `https://${host}/${lang}/`);
    assert.ok((await link.innerText()).includes(host));
    assert.equal(await panel.locator('#grid [data-agent]').count(), 6);
    assert.ok(await link.evaluate(a => {

      const r = a.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        a.contains(document.elementFromPoint(r.right - 3, r.bottom - 3));
    }), `${lang}: footer clipped or obscured`);
    const path = `docs/shot-panel-${lang}.png`;
    await panel.screenshot({ path, animations: 'disabled' });
    await panel.click('[data-act="openRest"]');
    await panel.waitForSelector('#rest-overlay:not([hidden])');
    await panel.mouse.move(0, 0);
    await panel.screenshot({ path: `docs/shot-break-${lang}.png`, animations: 'disabled' });
    assert.deepEqual(errors, []);
    await panel.close();
    // The extension currently uses English preview artwork for French.
    if (lang !== 'fr') execFileSync('convert', [path, '-quality', '92', `icons/share-preview-${lang}.webp`]);
  }
  copyFileSync('icons/share-preview-en.webp', 'docs/dashboard.webp');
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
