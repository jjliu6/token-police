// Lightweight validator for this Chrome (Manifest V3) extension.
// Chrome-only, zero-dependency vanilla JS, so `web-ext lint` (Firefox-oriented)
// is not a good pass/fail gate. Instead we validate the manifest structure and
// check that every referenced JavaScript file is syntactically valid.

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function fail(msg) {
  problems.push(msg);
}

function readJson(rel) {
  const abs = resolve(root, rel);
  if (!existsSync(abs)) {
    fail(`Missing required file: ${rel}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in ${rel}: ${err.message}`);
    return null;
  }
}

const manifest = readJson('manifest.json');
const jsFiles = new Set();

if (manifest) {
  if (manifest.manifest_version !== 3) {
    fail(`manifest_version must be 3 (found ${JSON.stringify(manifest.manifest_version)}).`);
  }
  for (const key of ['name', 'version', 'action']) {
    if (!manifest[key]) fail(`manifest.json is missing required key "${key}".`);
  }
  if (typeof manifest.version === 'string' && /^\d+\.\d+\.\d+$/.test(manifest.version)) {
    const patch = Number(manifest.version.split('.')[2]);
    if (patch >= 10) {
      fail(`version patch must stay 1–9 (got ${manifest.version}); bump minor instead, e.g. 1.6.10 → 1.7.1`);
    }
  }

  if (manifest.action?.default_popup) jsFiles.add(manifest.action.default_popup.replace(/\.html$/, '.js'));
  if (manifest.background?.service_worker) jsFiles.add(manifest.background.service_worker);
  for (const cs of manifest.content_scripts ?? []) {
    for (const js of cs.js ?? []) jsFiles.add(js);
    // v1.6.1 switched the scrape script to document_start so Cursor JSON
    // could fire earlier. Quiet refresh opens those tabs inactive; Chrome
    // freezes them before paint, so the start-time watcher never sees numbers
    // and every agent dies at the 25s tab-kill. Scrape at idle like v1.5.10.
    if ((cs.js || []).includes('content.js') && cs.run_at !== 'document_idle') {
      fail('content.js must run_at document_idle (document_start freezes background usage tabs).');
    }
    // grok-rest-tap.js is the one MAIN-world script: it only mirrors grok.com
    // /rest/ JSON responses to content.js so the Grok quota can be read from
    // the API the page itself uses (see parse.js learnGrokApiMap). Keep it
    // alone, grok-only, top-frame, document_start — never bundle content.js
    // with it or let it near another host.
    if ((cs.js || []).includes('grok-rest-tap.js')) {
      if ((cs.js || []).length !== 1) fail('grok-rest-tap.js must be injected on its own (no other scripts in its block).');
      if (cs.world !== 'MAIN') fail('grok-rest-tap.js must run in world MAIN (it wraps the page\'s fetch).');
      if (cs.run_at !== 'document_start') fail('grok-rest-tap.js must run_at document_start (requests fire before idle).');
      if (cs.all_frames) fail('grok-rest-tap.js must not run in sub-frames.');
      if ((cs.matches || []).some((m) => !m.startsWith('https://grok.com/'))) fail('grok-rest-tap.js may only match grok.com.');
    } else if (cs.world === 'MAIN') {
      fail('only grok-rest-tap.js may run in world MAIN.');
    }
    if ((cs.js || []).includes('grok-hook.js')) {
      fail('grok-hook.js is gone; the MAIN-world tap is grok-rest-tap.js.');
    }
  }

  const iconSet = { ...(manifest.icons ?? {}), ...(manifest.action?.default_icon ?? {}) };
  for (const [size, path] of Object.entries(iconSet)) {
    if (!existsSync(resolve(root, path))) fail(`Icon (${size}) referenced but missing: ${path}`);
  }
}

// popup.js is loaded via popup.html, agents.js via popup.html + importScripts.
jsFiles.add('popup.js');
jsFiles.add('i18n.js');
jsFiles.add('agents.js');
jsFiles.add('activities.js');
jsFiles.add('update.js');
jsFiles.add('capture-logs.js');
jsFiles.add('review.js');
jsFiles.add('conversation-adapters.js');
// Usage Analytics: shared modules (service worker + analytics.html) and the page itself.
for (const f of ['analytics-normalize.js', 'analytics-store.js', 'analytics-metrics.js', 'analytics-i18n.js', 'analytics-demo.js', 'analytics.js']) jsFiles.add(f);
// Review-and-return: worker, page and panel parts (manifest and popup.html list the rest).
for (const f of ['roundtrip-workflow.js', 'roundtrip-runtime.js', 'roundtrip-adapters.js', 'roundtrip-background.js', 'roundtrip-page.js', 'roundtrip-panel.js']) jsFiles.add(f);
// Extension pages may only load scripts and styles that ship in the package:
// no CDN, no remote chart service, nothing that needs a new permission.
for (const page of ['popup.html', 'analytics.html']) {
  const abs = resolve(root, page);
  if (!existsSync(abs)) { fail(`Missing page: ${page}`); continue; }
  const html = readFileSync(abs, 'utf8');
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^(?:https?:)?\/\//.test(ref)) fail(`${page} loads a remote resource: ${ref}`);
    else if (!existsSync(resolve(root, ref))) fail(`${page} references a missing file: ${ref}`);
    else if (ref.endsWith('.js')) jsFiles.add(ref);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) fail(`${page} has an inline <script> (blocked by the MV3 content security policy).`);
}
if (manifest) {
  const perms = [...(manifest.permissions ?? [])].sort().join(',');
  if (perms !== 'alarms,notifications,sidePanel,storage,tabs') fail(`permissions changed (${perms}); analytics must not need any new permission.`);
}
if (manifest && !manifest.default_locale) fail('manifest.json is missing default_locale (required for i18n).');
if (!existsSync(resolve(root, '_locales/en/messages.json'))) fail('Missing _locales/en/messages.json');
if (!existsSync(resolve(root, '_locales/zh_CN/messages.json'))) fail('Missing _locales/zh_CN/messages.json');
if (!existsSync(resolve(root, '_locales/fr/messages.json'))) fail('Missing _locales/fr/messages.json');
if (!existsSync(resolve(root, '_locales/fr_FR/messages.json'))) fail('Missing _locales/fr_FR/messages.json');

for (const rel of jsFiles) {
  const abs = resolve(root, rel);
  if (!existsSync(abs)) {
    fail(`Referenced script not found: ${rel}`);
    continue;
  }
  try {
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
  } catch (err) {
    fail(`Syntax error in ${rel}:\n${err.stderr?.toString() ?? err.message}`);
  }
}

if (problems.length) {
  console.error(`Validation failed with ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log('Validation passed: manifest is valid MV3 and all referenced scripts parse.');
