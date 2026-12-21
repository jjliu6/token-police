// Floating badge helpers (float.js), the feature-log privacy whitelist
// (feature-logs.js), and the multi-line composer match (content.js).
// Runs without a browser: float.js only exports its pure helpers when there is
// no chrome.storage, and never touches the DOM.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };

// --- float.js helpers ---
const fctx = vm.createContext({ Math, Number, String, Object, Array, isFinite });
vm.runInContext(readFileSync(resolve(root, 'analytics-normalize.js'), 'utf8'), fctx);
vm.runInContext(readFileSync(resolve(root, 'agents.js'), 'utf8'), fctx);
vm.runInContext(readFileSync(resolve(root, 'float.js'), 'utf8'), fctx, { filename: 'float.js' });
const F = vm.runInContext('globalThis.TPFloat', fctx);
check(F && typeof F.siteQuotaId === 'function', 'float.js should expose its helpers');

check(F.siteQuotaId('claude.ai', '/new') === 'claude-code', 'claude.ai maps to the Claude card');
check(F.siteQuotaId('gemini.google.com', '/app') === 'gemini', 'Gemini maps to its card');
check(F.siteQuotaId('grok.com', '/') === 'grok-build', 'grok.com maps to Grok');
check(F.siteQuotaId('chatgpt.com', '/c/abc') === null, 'ChatGPT chat has no quota card');
check(F.siteQuotaId('chatgpt.com', '/codex/tasks') === 'codex', 'chatgpt.com/codex maps to Codex');
check(F.siteQuotaId('evil-claude.ai.example.com', '/') === null, 'look-alike hosts do not match');

const agents = {
  'claude-code': { limits: [{ percent_left: 41 }] },
  gemini: { limits: [{ percent_left: 72.4 }] },
  'grok-build': { limits: [{ percent_left: 58 }] },
  cursor: { limits: [{}] },
};
const rows = F.quotaRows(agents, { 'grok-build': false });
check(rows.map((r) => r.id).join(',') === 'claude-code,gemini', 'rows skip disabled agents and agents with no number');
check(rows.find((r) => r.best).id === 'gemini', 'the highest remaining quota is flagged');
check(rows.find((r) => r.id === 'gemini').pct === 72, 'percentages are rounded');
check(F.quotaRows({}, {}).length === 0, 'no data -> no rows');
check(F.quotaMenuEmpty({}, {}) === 'none', 'empty badge menu says there is no quota yet');
check(F.quotaMenuEmpty({ codex: { id: 'codex', scraped_at: Date.now() - 5 * 3600000, limits: [{ label: 'Weekly', percent_left: 40 }] } }, {}) === 'stale',
  'cached but expired quota must not be described as missing');
check(F.quotaRows({ gemini: agents.gemini }, {})[0].best === false, 'a single row is not flagged as "most"');
check(F.ringColor(null) === '#8e98a8', 'unknown remaining uses muted gray');
check(F.ringColor(12) === '#f07a7a', 'low remaining uses rose');
check(F.ringColor(32) === '#e7b85a', 'mid remaining uses amber');
check(F.ringColor(72) === '#45d6a4', 'healthy remaining uses mint');
const cached = fctx.quotaMapForView({
  agents: {
    'claude-code': { scraped_at: Date.now(), limits: [{ label: 'Session (5h)', percent_left: 0 }] },
    codex: { scraped_at: Date.now() - 3 * 3600000, limits: [{ label: 'Weekly', percent_left: 78 }] },
    cursor: { scraped_at: Date.now(), limits: [{ label: 'Other Models', percent_left: 91 }] },
    gemini: { scraped_at: Date.now(), limits: [{ label: 'Current usage', percent_left: 70 }] },
    'grok-build': { scraped_at: Date.now(), limits: [{ label: 'Weekly (SuperGrok)', percent_left: 80 }] },
  },
  analyticsCtl: { seg: { 'grok-build': 1 } },
});
const fresh = F.quotaRows(cached, {});
check(fresh.length === 1 && fresh[0].pct === 0, 'float skips prior accounts, stale, unknown and independent-only meters, not zero');

const floatSource = readFileSync(resolve(root, 'float.js'), 'utf8');
check(/svg:rect/.test(floatSource) && /core-pct/.test(floatSource), 'badge uses a rounded-square ring with an inset percentage');
check(/aria-haspopup': 'dialog'/.test(floatSource), 'badge exposes its menu as an accessible dialog');

const windows = F.quotaRows({
  'claude-code': { limits: [{ percent_left: 90 }, { percent_left: 0 }] },
  gemini: { limits: [{ percent_left: 60 }] },
  cursor: { limits: [{ percent_left: 44 }, { pool: 'alt', percent_left: 0 }] },
}, {});
check(windows.find(r => r.id === 'claude-code').pct === 0 && windows.find(r => r.id === 'gemini').best && windows.find(r => r.id === 'cursor').pct === 44, 'badge respects binding windows and independent Cursor pool');
check(!F.quotaRows({ gemini: { limits: [{ percent_left: 0 }] }, codex: { limits: [{ percent_left: 0 }] } }, {}).some((r) => r.best), 'zero is never recommended');

const p = F.clampPos({ right: -50, bottom: 99999 }, 1280, 800);
check(p.right === 8 && p.bottom === 800 - 52 - 8, 'position is clamped inside the viewport');
check(F.clampPos(null, 1280, 800).right === 24, 'default position is bottom-right');
const nearTopLeft = F.cardPlacement({ right: 1200, bottom: 700 }, 1280, 800);
check(nearTopLeft.alignRight === false && nearTopLeft.above === false, 'top-left badge opens its card down and to the right');
const bottomRight = F.cardPlacement({ right: 24, bottom: 120 }, 1280, 800);
check(bottomRight.alignRight === true && bottomRight.above === true, 'bottom-right badge opens its card up and to the left');

check(F.shortcutText('Alt+Shift+K', false) === 'Alt+Shift+K', 'shortcut text as Chrome reports it');
check(F.shortcutText('Alt+Shift+K', true) === '\u2325\u21e7K', 'Mac shows the option / shift symbols');
check(F.shortcutText('', true) === '', 'an unassigned shortcut shows nothing');

const now = 10_000_000;
check(F.nudgeVisible({ at: now - 60000 }, now) === true, 'a fresh nudge shows');
check(F.nudgeVisible({ at: now - 60000, done: true }, now) === false, 'a done nudge hides');
check(F.nudgeVisible({ at: now - 60000, snoozeUntil: now + 1 }, now) === false, 'a snoozed nudge hides');
check(F.nudgeVisible({ at: now - 46 * 60000 }, now) === false, 'a nudge older than 45 min expires');

// --- feature-logs.js privacy whitelist ---
const lctx = vm.createContext({ Date, Math, Number, String, Object, Array, JSON, Promise });
vm.runInContext(readFileSync(resolve(root, 'feature-logs.js'), 'utf8'), lctx, { filename: 'feature-logs.js' });
const makeFeatureEntry = vm.runInContext('makeFeatureEntry', lctx);
const pruneFeatureLogs = vm.runInContext('pruneFeatureLogs', lctx);
const e = makeFeatureEntry('dispatch_send', {
  prompt: 'secret prompt text', conversation: [{ text: 'x' }], promptChars: 18.4,
  targets: ['gemini', 7, 'claude-chat'], autoSend: true, kind: 'chat',
}, 123);
check(!('prompt' in e) && !('conversation' in e), 'prompt / conversation text never enter the log');
check(e.promptChars === 18 && e.autoSend === true && e.kind === 'chat', 'whitelisted fields are kept');
check(JSON.stringify(e.targets) === '["gemini","claude-chat"]', 'arrays keep only strings');
const pruned = pruneFeatureLogs([{ timestamp: 1 }, { timestamp: Date.now() }], Date.now());
check(pruned.length === 1, 'entries older than 30 days are dropped');

// --- content.js: multi-line prompt in a rich editor ---
const cctx = vm.createContext({
  Date, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  document: { querySelectorAll: () => [], body: { querySelectorAll: () => [] } },
  location: { hostname: 'chatgpt.com', pathname: '/codex', search: '', hash: '', href: 'https://chatgpt.com/codex' },
  chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: () => {}, lastError: null } },
});
vm.runInContext(readFileSync(resolve(root, 'parse.js'), 'utf8'), cctx);
vm.runInContext(readFileSync(resolve(root, 'content.js'), 'utf8'), cctx);
const has = vm.runInContext('composerHasPrompt', cctx);
const prompt = 'Review this\n\nSource: chatgpt (chat)\n---\nUSER: hi';
const rich = { isContentEditable: true, textContent: prompt.split('\n').join('') }; // <p> per line
check(has(rich, prompt) === true, 'a short multi-line prompt in a rich editor counts as filled');
check(has({ isContentEditable: true, textContent: 'Review this' }, prompt) === false, 'a partial fill still does not count');

if (problems.length) {
  console.error('float-test failed:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log('ok  floating badge helpers, feature-log privacy whitelist, multi-line composer match');
