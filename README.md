# Chief Token Officer

**Your AI team’s CTO.** Formerly Token Police.

Already installed? Replace the contents of your existing extension folder and reload it in Chrome. Keep the same folder and do not uninstall the extension.

Chrome extension for remaining **Claude Code, Codex, Cursor, Grok and Gemini quota** — reset times, burn rate and low-quota alerts in one side panel. No API keys, nothing leaves the browser.

Canonical page: <https://chief-token-officer.philosophie.ai/en/> · 中文 <https://chief-token-officer.philosophie.ai/zh/> · français <https://chief-token-officer.philosophie.ai/fr/>.

A Chrome (Manifest V3) browser extension that shows your remaining usage for
**Claude Code, Codex, Grok, Cursor, Grok Bot and Gemini** at a glance — in one popup.

![The Chief Token Officer popup showing quota, resets, and burn-rate for Claude Code, Codex, Grok, Cursor, Grok Bot, and Gemini](docs/dashboard.webp)

<sub>Example popup with sample data.</sub>

## Download

[![Download the latest release (.zip)](https://img.shields.io/github/v/release/Philosophie-Lab/chief-token-officer?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20Download%20Chrome%20extension%20(.zip)&color=1a73e8)](https://github.com/Philosophie-Lab/chief-token-officer/releases/latest/download/chief-token-officer.zip)
[![Total downloads](https://img.shields.io/github/downloads/Philosophie-Lab/chief-token-officer/total?style=for-the-badge&label=downloads&color=1f9d7c)](https://github.com/Philosophie-Lab/chief-token-officer/releases)

The version on the button is the one you get. No GitHub account, no git, no build step —
[download chief-token-officer.zip](https://github.com/Philosophie-Lab/chief-token-officer/releases/latest/download/chief-token-officer.zip),
unzip it, and load the folder in Chrome. See [Install](#install) below. Every release also ships a
versioned copy (`chief-token-officer-<version>.zip`) on the
[releases page](https://github.com/Philosophie-Lab/chief-token-officer/releases) if you want to keep
several versions around.

**Not a GitHub person?** The same download plus step-by-step install instructions live on the
[product landing page](https://chief-token-officer.philosophie.ai/) — send that link to
anyone who just wants the extension. It shows the same latest version as the button above.

<sub>Want the newest unreleased code instead? Grab the
[source zip of `main`](https://github.com/Philosophie-Lab/chief-token-officer/archive/refs/heads/main.zip) —
it installs the same way, just with a few extra development files in the folder.</sub>

## What it does

- One click shows the remaining weekly / short-term quota for all six agents, and when each one resets.
- **Grok Bot** (the weekly Grok Bot quota included in a Cursor plan) gets its own card. It lives on the same
  `cursor.com/dashboard/spending` page as the Cursor quota, so one scrape fills both cards. If your Cursor
  plan has no Grok Bot section, the card says so — untick it in ⚙ to hide it.
- **Gemini** reads `gemini.google.com/usage`: the weekly limit is the main ring, the short-term "Current usage"
  window is the bar below it.
- Once it has a few hours of history, it estimates your burn rate and warns when you'll run out **before** the next reset. Each card also draws a 7-day sparkline of your remaining quota.
- When a tracked agent drops below 15% (and again below 5%) remaining, you get a desktop notification — togglable in settings.
- The toolbar icon has a decorative in-progress ring around the mascot (striped mint arc). It is static artwork, not remaining quota.
- A tiny **hair mascot** floats on the dashboard, loses hair on the sit clock (2 hours normally, 1 hour if a tracked agent burned more than 10% in that window; remaining quota is a ceiling), and can be dragged or left to wander — togglable in settings. When the clock runs out and hair is gone, it asks you to move: a frosted veil covers the quota cards and 2–3 random rest activities appear from a pool of 100. Pick one, go do it, tap Done — the veil lifts, hair grows back, and the numbers are readable again.
- **Move reminder** (on by default, switch in ⚙): when a tracked agent burns more than 10% of its quota within 2 hours, you get a nudge to stand up and touch some grass — at most once every 2 hours per agent. It is a nudge, not a lock: a browser extension can't stop your terminal.
- An hourly **quiet auto-check** re-scrapes your tracked agents in background tabs without stealing focus (togglable). Pages that won't render in a background tab (can happen with Cursor) just keep their last data — click Refresh for a guaranteed update.
- **Grok reads its own API.** The first time the Grok usage dialog is scraped successfully, the extension matches the numbers against the JSON the page itself fetched and remembers which request and fields hold them. Every later refresh replays that request directly — no dialog, no animation, no frozen-tab problem. If xAI changes the response shape the DOM scrape takes over and re-learns the map automatically.
- **Failures say which layer broke.** A card that could not be read now tells you whether the page never rendered, asked for a sign-in, never showed its usage panel, or changed its wording — and the local log keeps a short, email-stripped text sample plus the requests seen, so a layout change can be fixed from the log instead of guesswork.
- The ⚙ button lets you pick which agents to track — unchecked ones are skipped by Refresh and hidden from the dashboard.
- If a refresh can't read a page (usually because you're signed out), the card says so and links straight to that product's usage page.
- The bottom of the panel shows the **installed version** (e.g. `v1.2.1`). Once a day it asks GitHub which
  release is the newest; when there is a newer one, that line turns into a **"New version vX.Y.Z available — download ↗"**
  link to the [landing page](https://chief-token-officer.philosophie.ai/). That check is the only network request
  the extension makes — it carries no account or usage data — and you can turn it off in ⚙.
- No API and no account linking — it reads the numbers straight off each tool's own usage page that you're already logged into.
- Everything stays local in your browser (`chrome.storage.local`). Your usage data is never sent to any server.
- **Floating badge** (on by default, switch in ⚙): a small draggable shield on ChatGPT, Claude, Grok, Gemini and Cursor pages. Its ring is the current site's remaining quota; click it for every tracked quota plus **Cross-check** and **Dispatch**, which open the side panel already unfolded. The move reminder also pops out of the badge with one concrete activity (Done / In 15 min). It lives in a closed Shadow DOM and adds no site permissions. **Alt+Shift+K** opens Cross-check from any tab (change it at `chrome://extensions/shortcuts`).
- **Feature log** (local only): which features you use and how each auto-fill / auto-send ended (sent, no effect, prompt lost…). Never stores prompt or conversation text. Export it as JSON from the Logs view.
- **Dispatch** (Ask AIs → Ask multiple AIs): type a prompt, pick Chat vs Code, tick one or more destinations, and open them as real Chrome tabs with the prompt pre-filled. **Chat** opens Claude (`claude.ai/new`), ChatGPT (`chatgpt.com/`), Grok, and Gemini. **Code** opens Claude Code (`claude.ai/code`), Codex Cloud (`chatgpt.com/codex`), Cursor Agents, and Grok Build (`grok.com` in Build mode). Grok Bot stays quota-only (grayed out). Claude Code is the only official query-param prefill; the rest script-fill. By default the prompt is only pre-filled, **not sent** — an optional per-panel **Auto-send** toggle (off by default, Chat targets only for now) will actually submit and use quota. Auto-dispatch skips anyone under 15% remaining. An optional **Tile windows side by side** toggle (off by default) opens each destination as its own window laid out to fill the screen — 2 as columns, 3 as one big window plus two stacked, 4 as a 2×2 grid — so you can watch every AI answer at once instead of flipping between tabs.
- **Cross-check** (Ask AIs → Second opinion): from the **current tab** (ChatGPT, Claude, Grok, Gemini, Codex, Cursor Agents), hand the transcript to a second AI of the **same kind** — chat sources only offer chat reviewers, coding sources only offer coding reviewers. Two explicit reviewer modes: **System recommend** (default — the matching-kind reviewer with the most remaining quota) and **Pick myself**. Chat and coding each have their own default review instruction. **Prefill by default** — an optional **Auto-send** toggle (off by default, Chat targets only, same `canAutoSend()` gate as Dispatch) will actually submit and use quota. Coding reviewers stay prefill-only. Long sessions download `conversation.md` instead of stuffing the composer. It does not call a model API or render the reviewer's findings.

## Install

1. **[Download chief-token-officer.zip](https://github.com/Philosophie-Lab/chief-token-officer/releases/latest/download/chief-token-officer.zip)**
   (or clone this repository, if you prefer git).
2. **Unzip** the file (double-click on macOS, right-click → **Extract All…** on Windows).
   You'll get a folder with `manifest.json` inside — keep it somewhere permanent
   (not the Downloads folder you might clean up later); Chrome loads the extension from this
   folder every time it starts.
3. Open `chrome://extensions` in Chrome.
4. Turn on **Developer mode** (toggle in the top-right corner).
5. Click **Load unpacked** and select the unzipped folder (the one that contains `manifest.json`).
6. Click the toolbar icon. The dashboard opens in the **side panel** so it stays visible while Refresh scrapes.
7. Click **Refresh** (or open a product's usage page in a normal tab) to populate the data.
8. The dashboard defaults to **English**. The header shows **FR**, **EN** and **中文** as three buttons — click one to switch; the choice is stored locally (`uiLang`) and does not follow Chrome's UI language.

**Upgrading from Token Police?** Keep your original folder and Chrome profile. Do not remove the extension. Older builds may report “up to date” even when a newer ZIP is available. Check the release page directly.

To update later: when the bottom of the panel says a new version is available (or the version on the
Download button above is higher than the `vX.Y.Z` at the bottom of your panel), download the zip again,
replace the folder's contents, then click the ↻ reload button on the extension's card in
`chrome://extensions`. The panel shows the new version right away.

## Files

- `manifest.json` — extension manifest (Manifest V3)
- `agents.js` — shared registry of the six agents (names, colors, usage-page URLs, chat vs code, dispatch URLs)
- `update.js` — version helpers shared by background and popup (reads the version from the manifest, compares release tags)
- `background.js` — service worker that coordinates the "Refresh" flow and opens/focuses dispatch and Cross-check tabs
- `content.js` — content script that reads usage numbers from each product page, extracts a Cross-check transcript, and fills a prompt on dispatch
- `conversation-adapters.js` — per-host transcript extractors (ChatGPT, Claude, Grok, Gemini, Codex, Cursor)
- `float.js` — the floating badge content script (quota ring, quick menu, move-reminder card)
- `feature-logs.js` — local feature-usage log with a strict field whitelist (no prompt text)
- `review.js` — Cross-check prompt assembly (chat vs code defaults), GitHub-link detection, `conversation.md` fallback, same-kind highest-quota reviewer recommend
- `popup.html` / `popup.js` / `i18n.js` / `activities.js` — the side-panel dashboard (English / français / 中文) and the rest/move activity pool
- `_locales/` — Chrome Store / `chrome://extensions` name and description
- `icons/` — extension icons (`token-police.svg` is the source; `python3 scripts/render-icons.py` writes `mark-*.png`)
- `docs/` — the landing page (`index.html`) published to GitHub Pages, plus README screenshots

## Development

The extension is zero-dependency vanilla JS. The only tooling is dev-time
helpers for validating and packaging it (installed with `npm install`).

- `npm run validate` — check the manifest is valid MV3 and every referenced script parses.
- `npm run build` — package the extension into `dist/chief-token-officer-<version>.zip`.
- `npm start` — launch Chrome with the extension loaded for interactive testing (uses `web-ext run -t chromium`).
- After editing `icons/token-police.svg`, run `python3 scripts/render-icons.py`. If the mark changed, also run `python3 scripts/build-og-image.py` (both need Pillow; the icon script also needs cairosvg).

### Releasing

Releases are automatic — just merge to `main`. The Release workflow
(`.github/workflows/release.yml`) runs on every push to `main` that touches the
extension (docs-only changes are skipped): it validates, tests, and builds the
zip with `npm run build`, then publishes it as a GitHub Release with a
stable-named asset `chief-token-officer.zip` — which is what the Download button
at the top of this README points to.

Versioning is automatic too: if `manifest.json`'s current version is already
released, the workflow bumps the patch version and commits the bump back to
`main`. For a minor/major release, bump `version` in `manifest.json` and
`package.json` in your PR — that exact version is released when it lands. The
workflow can also be run manually from the Actions tab.

`manifest.json` is the single source of truth for the version: the panel reads
it at runtime (`chrome.runtime.getManifest().version`), `npm run build` puts
it in the zip's filename, and the Release workflow uses it for the `vX.Y.Z` tag
that the Download badge above and the in-panel update check both look at.
`npm test` fails if `package.json` drifts out of sync with it.

### Landing page

`docs/index.html` is the landing page for people who don't use GitHub:
<https://chief-token-officer.philosophie.ai/en/>. It is a template that
`scripts/build-pages.mjs` renders once per language (`npm run build:pages`
→ `dist/site`):

| URL | What it serves |
|---|---|
| `/` | English, plus a tiny script that sends readers whose browser (or last choice) is Chinese to `/zh/` or French to `/fr/`. Old `?lang=zh` / `?lang=fr` links still work. |
| `/en/` | English |
| `/fr/` | French, with the strings from `docs/i18n/fr.mjs` |
| `/zh/` | Chinese, with the strings from `docs/i18n/zh.mjs` |

Each language is a real file, so a shared `/zh/` or `/fr/` link opens that
language for whoever receives it, and search engines index the versions
separately (`hreflang`). To change copy, edit the English in `docs/index.html`
and the matching key in `docs/i18n/zh.mjs` / `docs/i18n/fr.mjs`; `npm test`
fails if they drift apart.
Preview locally with `npm run build:pages && npx serve dist/site` (asset paths
are absolute, so open the template through a server rather than as a file).

The Landing page workflow (`.github/workflows/pages.yml`) renders and publishes
the site on every push to `main` that touches `docs/` or the build script, and
again after every successful Release so the version baked into the page is
current. The page's Download button uses the same
`releases/latest/download/chief-token-officer.zip` link as the README, and it
fetches the latest version number from GitHub's API when it loads, so it never
needs a manual update. One-time setup: **Settings → Pages → Source: GitHub Actions**.

## Disclaimer

Unofficial and not affiliated with Anthropic, OpenAI, xAI, Cursor, or Google. It only
reads usage numbers already shown on each product's own page.

---

Built by [Junjie Liu](https://www.linkedin.com/in/junjieliu/) at [Philosophie AI](https://philosophie.ai).
