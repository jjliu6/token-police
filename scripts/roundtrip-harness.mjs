// Shared browser harness: loads the built package in a throwaway profile,
// serves the synthetic pages for the five hosts and drives the real panel.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { ENDPOINTS, EXCHANGE, HISTORY, HOSTS, REVIEW, sitePage } from './roundtrip-sites.mjs';

export async function launch({ lang = 'zh', theme = 'light', local = {}, scale = 1, root: oldRoot, profile: oldProfile } = {}) {
  const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
  const root = oldRoot || mkdtempSync(join(tmpdir(), 'rt-ext-'));
  const profile = oldProfile || mkdtempSync(join(tmpdir(), 'rt-profile-'));
  // RT_ZIP runs the same checks against another build of the package.
  if (!oldRoot) execFileSync('unzip', ['-q', process.env.RT_ZIP || resolve('dist', `token_police-${version}.zip`), '-d', root]);
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, reducedMotion: 'reduce', viewport: { width: 420, height: 900 }, deviceScaleFactor: scale,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  context.setDefaultTimeout(20000);
  const h = { context, root, profile, pages: {}, errors: [], requests: [], logs: [], pagesFor: new Map() };
  // What each address serves. Tests change it before opening a page.
  h.serve = (id, path, cfg) => h.pagesFor.set(ENDPOINTS[id].origin + path, { id, ...cfg });
  await context.route(/^https?:/, (route) => {
    const u = new URL(route.request().url());
    if (u.href.startsWith('https://api.github.com/')) return route.fulfill({ json: { tag_name: `v${version}` } });
    h.requests.push(u.href);
    const cfg = h.pagesFor.get(u.origin + u.pathname);
    if (HOSTS.includes(u.origin) && cfg) return route.fulfill({ contentType: 'text/html', body: sitePage(cfg) });
    if (HOSTS.includes(u.origin) && route.request().resourceType() !== 'document') return route.fulfill({ status: 204, body: '' });
    h.errors.push('unexpected request: ' + u.href);
    return route.abort();
  });
  context.on('page', (page) => {
    page.on('pageerror', (e) => h.errors.push(`${page.url()}: ${e.message}`));
    page.on('console', (m) => { h.logs.push(m.text()); if (m.type() === 'error') h.errors.push(m.text()); });
    page.on('download', (d) => h.errors.push('download: ' + d.suggestedFilename()));
  });
  h.worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  h.url = (file) => new URL(file, h.worker.url()).href;
  await h.worker.evaluate((p) => chrome.storage.local.set(p), { autoRefresh: false, checkUpdates: false, showHair: false, floatBadge: false, uiLang: lang, uiTheme: theme, ...local });
  h.session = () => h.worker.evaluate(() => chrome.storage.session.get(null));
  h.local = () => h.worker.evaluate(() => chrome.storage.local.get(null));
  // Poll from here. (An async function handed to waitForFunction is a promise,
  // which is always truthy: it would pass at once.)
  h.until = async (what, test, ms = 30000) => {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      last = await test();
      if (last) return last;
      if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((r) => setTimeout(r, 400));
    }
  };
  h.reading = async (id) => ((await h.local()).agents || {})[id] || null;
  h.close = async () => { await context.close(); if (!h.keepProfile) [root, profile].forEach((d) => rmSync(d, { recursive: true, force: true })); };

  h.panel = await context.newPage();
  await h.panel.goto(h.url('popup.html'));
  await h.panel.waitForFunction((l) => document.documentElement.lang.startsWith(l), lang);

  h.openPage = async (id, path) => { const page = await context.newPage(); await page.goto(ENDPOINTS[id].origin + path); return page; };
  // The source conversation: one unrelated round, then the exchange.
  h.openSource = async (id, cfg = {}) => {
    const path = ENDPOINTS[id].talk(cfg.key || 'a0a0a0a0a0a0');
    h.serve(id, path, { title: `${id} source`, messages: [...HISTORY, ...EXCHANGE], ...cfg });
    return h.openPage(id, path);
  };
  h.serveReviewer = (id, cfg = {}) => h.serve(id, ENDPOINTS[id].blank, { title: `${id} new`, reply: REVIEW, nextId: 'b1b1b1b1b1b1', ...cfg });

  h.openCard = async () => {
    await h.panel.bringToFront();
    // The card now opens from Ask AIs; the helper opens it the way a playbook does.
    if (await h.panel.locator('#crosscheck-float').isHidden()) await h.panel.evaluate(() => setCrosscheckOpen(true));
    if (!(await h.panel.isChecked('#rt-enable'))) await h.panel.check('#rt-enable');
    await h.panel.waitForSelector('#rt-source', { state: 'attached' });
  };
  h.unfold = (sel) => h.panel.evaluate((q) => { const d = document.querySelector(q); if (d && !d.open) d.open = true; }, sel);
  h.tabOf = (page) => h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).map((t) => t.id).pop(), page.url());
  h.read = async (page) => {
    const id = await h.tabOf(page);
    // The list is taken when the card opens; reopen it to see new tabs.
    if (!(await h.panel.locator(`#rt-source option[value="${id}"]`).count())) { await h.panel.click('#crosscheck-close'); await h.panel.evaluate(() => setCrosscheckOpen(true)); await h.panel.waitForSelector(`#rt-source option[value="${id}"]`, { state: 'attached' }); }
    // The conversation picker sits in a folded section.
    await h.unfold('#rt-source-box');
    await h.panel.selectOption('#rt-source', String(id));
    // Wait for this reading, not for what an earlier one left on the card.
    await h.panel.waitForFunction((tab) => !rtUi.busy && ((rtUi.run && String(rtUi.run.source.tabId) === String(tab) && document.querySelector('#rt-target')) || document.querySelector('#rt-note')), id);
    // Keep the exchange unfolded through the redraws that follow a reading: the
    // card remembers a fold only once its toggle event has run.
    await h.panel.evaluate(() => { rtUi.pairOpen = true; const d = document.querySelector('#rt-pair'); if (d) d.open = true; });
  };
  // Reviewers are chips in the open: one tap picks one.
  h.choose = async (id) => { await h.panel.click('#rt-to-' + id); await h.panel.waitForFunction((want) => rtUi.target === want && (rtFrozen() || !!rtUi.note || !!(rtUi.run && rtUi.run.reasonCode)), id); await h.panel.waitForSelector('#rt-fill, #rt-byhand, #rt-note, #rt-reason'); };
  h.newTab = (id) => context.waitForEvent('page', { predicate: (p) => p !== h.panel, timeout: 20000 });
  // Grok's Build mode is the user's to choose: the page opens in Auto, and the
  // person at the keyboard picks Build while the extension waits and watches.
  h.pickMode = async (page, mode) => { await page.click('#mode'); await page.click(`#modes [data-mode="${mode}"]`); };
  h.fill = async (id) => {
    const opened = h.newTab(id);
    await h.panel.click('#rt-fill');
    const page = await opened;
    if (id && ENDPOINTS[id].mode === 'Build') { await page.waitForSelector('#mode'); await h.pickMode(page, 'Build'); }
    await h.settled();
    return page;
  };
  h.settled = () => h.panel.waitForFunction(() => !rtUi.busy && (!rtUi.run || !['filling', 'returning'].includes(rtUi.run.phase)), null, { timeout: 60000 });
  h.phase = () => h.panel.evaluate(() => (rtUi.run ? rtUi.run.phase : null));
  h.reason = () => h.panel.evaluate(() => (rtUi.run && rtUi.run.reasonCode) || null);
  h.note = () => h.panel.evaluate(() => rtUi.note);
  h.text = (key, vars) => h.panel.evaluate(([k, v]) => t(k, v), [key, vars]);
  h.send = async (page) => { await page.bringToFront(); await page.click('#send'); };
  h.site = (page) => page.evaluate(() => ({ sends: site.sends.length, trusted: site.sends.every((s) => s.trusted), enters: site.enters, submits: site.submits, model: site.model, writes: site.writes, mode: site.mode, path: location.pathname + location.search,
    clicks: site.clicks.filter((c) => !c.trusted).map((c) => c.what), userClicks: site.clicks.filter((c) => c.trusted).map((c) => c.what) }));
  h.collect = async () => { await h.panel.bringToFront(); await h.panel.click('#rt-collect'); await h.settled(); await h.unfold('#rt-pair'); await h.unfold('#rt-back-box'); };
  // The return draft is ready as soon as the review is in; open it to read or edit.
  h.backDraft = async () => { await h.panel.waitForSelector('#rt-back', { state: 'attached' }); await h.unfold('#rt-back-box'); };
  // Back to a blank slate between tests, without a new browser.
  h.reset = async () => {
    // End whatever is left, and take the one-time "it expired" notice with it.
    await h.panel.evaluate(() => rtCall('cancel', {}).then(() => rtCall('status')));
    for (const p of context.pages()) if (p !== h.panel) await p.close();
    h.pagesFor.clear(); h.errors.length = 0; h.logs.length = 0; h.requests.length = 0;
    await h.panel.setViewportSize({ width: 420, height: 900 });
    await h.panel.reload();
    await h.panel.waitForFunction(() => rtUi.drawn !== undefined && document.documentElement.lang);
  };
  return h;
}
