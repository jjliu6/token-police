# Token Police

Chrome extension for remaining **Claude Code, Codex, Cursor, Grok and Gemini quota** — reset times, burn rate and low-quota alerts in one side panel, plus local usage analytics that show how you actually use them. Your quota history and analytics stay on your device, and no API keys are needed. A conversation or prompt reaches another AI service only when you send it there yourself with Cross-check or Dispatch.

This is the product, not a prompt-shortening guide. Canonical page: <https://token-police.philosophie.ai/en/> · 中文 <https://token-police.philosophie.ai/zh/> · français <https://token-police.philosophie.ai/fr/>.

A Chrome (Manifest V3) browser extension that shows your remaining usage for
**Claude Code, Codex, Grok, Cursor, Grok Bot and Gemini** at a glance — in one popup.

![The Token Police popup showing quota, resets, and burn-rate for Claude Code, Codex, Grok, Cursor, Grok Bot, and Gemini](docs/dashboard.webp)

<sub>Example popup with sample data.</sub>

## Download

[![Download the latest release (.zip)](https://img.shields.io/github/v/release/jjliu6/token-police?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20Download%20Chrome%20extension%20(.zip)&color=1a73e8)](https://github.com/jjliu6/token-police/releases/latest/download/token-police.zip)
[![Total downloads](https://img.shields.io/github/downloads/jjliu6/token-police/total?style=for-the-badge&label=downloads&color=1f9d7c)](https://github.com/jjliu6/token-police/releases)

The version on the button is the one you get. No GitHub account, no git, no build step —
[download the latest release](https://github.com/jjliu6/token-police/releases/latest/download/token-police.zip),
unzip it, and load the folder in Chrome. See [Install](#install) below. Every release also ships a
versioned copy (`token_police-<version>.zip`) on the
[releases page](https://github.com/jjliu6/token-police/releases) if you want to keep
several versions around.

**Not a GitHub person?** The same download plus step-by-step install instructions live on the
[product landing page](https://token-police.philosophie.ai/en/) — send that link to
anyone who just wants the extension. It shows the same latest version as the button above.

<sub>Want the newest unreleased code instead? Grab the
[source zip of `main`](https://github.com/jjliu6/token-police/archive/refs/heads/main.zip) —
it installs the same way, just with a few extra development files in the folder.</sub>

## What it does

- The ring shows the lowest remaining percentage among the known limits that apply together. Its label, reset and history follow that same window. Other limits are shown separately. Missing, failed or stale readings are not a fresh 0% or 100%. See the [provider matrix and internal preview guide](docs/product-design/2026-12-21-monitor-qa.md).
- **Grok Bot** (the weekly Grok Bot quota included in a Cursor plan) gets its own card. It lives on the same
  `cursor.com/dashboard/spending` page as the Cursor quota, so one scrape fills both cards. If your Cursor
  plan has no Grok Bot section, the card says so — untick it in ⚙ to hide it.
- **Gemini** reads `gemini.google.com/usage`: the weekly limit appears when available. “Current usage” is a separate snapshot; its duration and scope are unknown.
- Once it has a few hours of history, it estimates your burn rate and warns when you'll run out **before** the next reset. Each card also draws a 7-day sparkline of your remaining quota.
- When a tracked agent drops below 15% (and again below 5%) remaining, you get a desktop notification — togglable in settings.
- The toolbar icon has a decorative in-progress ring around the mascot (striped mint arc). It is static artwork, not remaining quota.
- A tiny **hair mascot** floats on the dashboard, loses hair on the sit clock (2 hours normally, 1 hour if a tracked agent burned more than 10% in that window; remaining quota is a ceiling), and can be dragged or left to wander — togglable in settings. When the clock runs out and hair is gone, it asks you to move: a frosted veil covers the quota cards and 2–3 random rest activities appear from a pool of 100. Pick one, go do it, tap Done — the veil lifts, hair grows back, and the numbers are readable again.
- **Move reminder** (on by default, switch in ⚙): when a tracked agent burns more than 10% of its quota within 2 hours, you get a nudge to stand up and touch some grass — at most once every 2 hours per agent. It is a nudge, not a lock: a browser extension can't stop your terminal.
- An hourly **quiet auto-check** re-reads your tracked agents in background tabs without stealing focus (togglable). If a page won't render in a background tab, the card keeps its last data. Click Refresh to retry; this may briefly bring that page to the foreground.
- **Grok reads its own API.** The first time the Grok usage dialog is scraped successfully, the extension matches the numbers against the JSON the page itself fetched and remembers which request and fields hold them. Every later refresh replays that request directly — no dialog, no animation, no frozen-tab problem. If xAI changes the response shape the DOM scrape takes over and re-learns the map automatically.
- **Failures say which layer broke.** A card that could not be read now tells you whether the page never rendered, asked for a sign-in, never showed its usage panel, or changed its wording — and the local log keeps a short, email-stripped text sample plus the requests seen, so a layout change can be fixed from the log instead of guesswork.
- The ⚙ button lets you pick which agents to track — unchecked ones are skipped by Refresh and hidden from the dashboard.
- If a refresh can't read a page (usually because you're signed out), the card says so and links straight to that product's usage page.
- The bottom of the panel shows the **installed version** (e.g. `v1.2.1`). Once a day it asks GitHub which
  release is the newest; when there is a newer one, that line turns into a **"New version vX.Y.Z available — download ↗"**
  link to the [landing page](https://token-police.philosophie.ai/en/). That check is the only network request
  outside the supported services during normal monitoring. It carries no account or usage data, and you can turn it off in ⚙.
- No API keys or account linking. Readings come from the provider's signed-in usage pages and their own usage requests. They may include usage from other devices sharing that allowance, but cannot identify devices.
- Quota readings and the analytics history stay local in your browser (`chrome.storage.local`, plus an IndexedDB database for the analytics history). Your usage data is never sent to any server. Cross-check and Dispatch are the deliberate exception for *conversations*: they put the transcript or prompt you chose into the AI service you picked, in a tab of your own browser, and only when you press the button.
- **Analytics** (footer): opens a full-tab dashboard built from your own local history — see [Usage analytics](#usage-analytics) below.
- **Share** (footer): share the public product link; the preview uses packaged artwork, not your screen or data.
- **Floating badge** (on by default, switch in ⚙): a small draggable shield on ChatGPT, Claude, Grok, Gemini and Cursor pages. Its ring shows the lowest remaining percentage across the current product’s shared quota windows. Open the badge for **Analytics**, **Cross-check** or **Dispatch**. Press Escape to close its menu. **Hide badge** hides it across all supported sites until you turn it back on in the side panel. **Restore badge** turns it on and resets its position near the bottom right. If a tab predates an extension update or reactivation, save your draft and use **Reload this tab** when prompted. Settings also offer light, dark and system themes. The move reminder also pops out of the badge with one concrete activity (Done / In 15 min). It lives in a closed Shadow DOM and adds no site permissions. **Alt+Shift+K** opens Cross-check from any tab (change it at `chrome://extensions/shortcuts`).
- [Badge preview](docs/previews/badge/badge.png) · [Dark mode](docs/previews/badge/dark.png) · [Panel](docs/previews/badge/panel.png) · [Settings](docs/previews/badge/settings.png) · [Dispatch](docs/previews/badge/dispatch.png)
- **Feature log** (local only): which features you use and how each auto-fill / auto-send ended (sent, no effect, prompt lost…). Never stores prompt or conversation text; a failed usage read keeps only the shape of the page (usage words, numbers, dates), no other word — for a hand-over it keeps the task, the two AIs, the step reached and counts only. Export it as JSON from the Logs view; pause or clear it in Insights.
- **Three places** (bottom of the side panel): **Quotas** (the cards, as before), **Ask AIs** (hand work to another AI) and **Insights** (how you use them). Cross-check and Dispatch are still there — they are now reached through Ask AIs.
- **Ask AIs → Playbooks**: one searchable list of ready-made requests — Ask several AIs, Deep research, Brainstorm, Fact check, Second opinion, Compare answers, Code review, Continue elsewhere, Logic check, Find bugs. Pin up to three; add your own typed prompts. Every one prefills and stops: **you** press send in the other AI.
- **Second opinion / Continue elsewhere**: by default the other AI receives the **entire conversation** of the current branch — message 1 through the message you chose, both sides, in order, with code and links — followed by the request. Nothing after the chosen message is included, and the first AI is not asked for anything. A **Brief** is optional: paste your own, or copy a request for one and ask the first AI yourself. Before reading, the page is taken to the top of the conversation so that messages a site only loads there are included, then put back where it was. If the start still cannot be confirmed (a page that drops messages as it scrolls, a "load earlier" control, a list that will not go to its top), the card says which range it has and asks before going on; if the text is too long for a prefill, it offers `conversation.md` (you attach it), a full copy, an earlier stopping point, or a brief — it never shortens silently.
- **Choose who gets it**: every task shows the AIs it can go to as one-tap chips. One is marked *suggested* with the reason (most quota left · last used · no quota reading); tapping another changes the button, the preview and where the tab opens, together.
- **Bring back**: when the other AI has answered, a **Bring back** button sits under its reply. One tap returns to the original conversation and prefills the reply there for you to send. It never overwrites a draft; if the way back is closed (a draft is there, the conversation moved on, the tab is gone) it says so and offers the reply to copy. Up to four tasks can wait for their replies at once; a fifth is refused rather than pushing one out.
- **On the page**: the floating badge suggests up to three things that fit — a blank chat, a conversation, a selection, a coding session, low quota — and each answer has a **Hand to another AI** entry that stops at that answer.
- **Insights → Activity**: a calendar of what you handed over, by day, by hour and by AI, from the local feature log (30 days; days it does not cover read "no record", not zero). **AI usage audit** prepares — never sends — a request asking an AI to summarise your own usage, for this conversation, the last 7 / 30 days or dates you choose. A chat that already has text in its box is left as it is. Each chat the audit opened gets its own line — filled, a draft was there, could not be filled, not confirmed — with **Show** and **Try again**. **My contribution** copies a request for the current conversation.
- **Drafts are yours**: Dispatch, Cross-check and the usage audit do not write into a message box that already holds text, and do not send it.
- **Dispatch** (footer): type a prompt, pick Chat vs Code, tick one or more destinations, and open them as real Chrome tabs with the prompt pre-filled. **Chat** opens Claude (`claude.ai/new`), ChatGPT (`chatgpt.com/`), Grok, and Gemini. **Code** opens Claude Code (`claude.ai/code`), Codex Cloud (`chatgpt.com/codex`), Cursor Agents, and Grok Build (`grok.com` in Build mode). Grok Bot stays quota-only (grayed out). Claude Code is the only official query-param prefill; the rest script-fill. By default the prompt is only pre-filled, **not sent** — an optional per-panel **Auto-send** toggle (off by default, Chat targets only for now) will actually submit and use quota. Auto-dispatch skips anyone under 15% remaining. An optional **Tile windows side by side** toggle (off by default) opens each destination as its own window laid out to fill the screen — 2 as columns, 3 as one big window plus two stacked, 4 as a 2×2 grid — so you can watch every AI answer at once instead of flipping between tabs.
- **Cross-check** (footer): from the **current tab** (ChatGPT, Claude, Grok, Gemini, Codex, Cursor Agents), hand the transcript to a second AI of the **same kind** — chat sources only offer chat reviewers, coding sources only offer coding reviewers. Two explicit reviewer modes: **System recommend** (default — the matching-kind reviewer with the most remaining quota) and **Pick myself**. Preview the loaded turns and check that the latest reply is present. If only your question was captured, sending stays disabled. Wait for the answer to finish, scroll to it, then reread and confirm the updated preview. Chat and coding each have their own default review instruction. **Prefill by default** — an optional **Auto-send** toggle (off by default, Chat targets only, same `canAutoSend()` gate as Dispatch) will actually submit and use quota. Coding reviewers stay prefill-only. Long sessions download `conversation.md` and always require manual submission. Check the attachment in the destination tab first. It does not call a model API or render the reviewer's findings.

## Usage analytics

The side panel answers "how much quota do I have left?". The **Analytics** page (footer button, opens in a tab)
answers "how do I actually use it?" — from history that stays on your device.

![The Analytics page: findings, a table of every quota with a trend line, and the detail view of one quota](docs/previews/analytics/dashboard-en.webp)

<sub>Shown with the built-in sample data (first-run screen → "See an example with sample data").</sub>

- **What stands out** — up to three findings backed by the data: a quota that ran out in *N of M* cycles, one
  that sat unused while another was empty, a week-over-week change, the hours where use shows up. Each links to
  its chart. Nothing is shown until there is enough history to support it.
- **Your quotas** — every quota window (Claude weekly and 5-hour session, Codex weekly and 5-hour, Cursor's two
  model pools…) on its own row: what is left now, a trend line for the period, days with use, how often it hit
  0%, how much was used by the time it reset, and how well the period is covered by readings.
- **Quota detail** — remaining quota over real time (the line breaks at resets, gaps and failed reads instead
  of drawing through them), observed decrease per day, a weekday × time-of-day heat map, and a row per cycle.
  The heat map is only as fine as the readings allow: hourly blocks when quotas are checked every 15 minutes,
  wider blocks (2, 3 or 6 hours) when they are checked less often. A fall is placed in a block when both
  readings around it lie inside it; otherwise the block is marked *possible*, not confirmed.
- **7 / 30 / 90 days**, English / français / 中文, light and dark.
- **My data** — how many readings are kept, since when, and how much space the extension uses; how long to
  keep history (30, 90, 180 or 365 days — shortening shows exactly what would be deleted and offers an export
  first); export of a chosen range as JSON or CSV; pause and resume; a new tracking period after changing
  account or plan; delete the history. Deleting it does not touch the side panel. Diagnostic logs are a
  separate thing: open **Diagnostic logs** directly in the side panel footer.
- **Switching accounts or workspaces?** Start a new tracking period in **My data** before refreshing. This separates the live cards, trends and recommendations; old periods remain exportable. The extension doesn't identify accounts automatically.
- **Analyse with your own AI** — download the JSON export and copy a ready-made analysis prompt, then upload
  both yourself to whichever assistant you choose. The extension never calls an AI, never uploads the file and
  needs no API key. The export explains itself: every field has an entry in its data dictionary, along with
  what the data cannot show.

What it will and will not claim:

- Use is measured in **percentage points of that quota** (80% → 60% is 20 pp). That is not tokens, requests,
  time worked or value produced, and percentages of different products are never added together.
- Two readings are compared only when they are in the same cycle, have no failed read between them, and are no
  further apart than the auto-check interval allows (75 minutes with checks every 15–30 minutes or manual
  refresh, 80 with hourly checks, 155 with 2-hourly, 305 with 4-hourly). A drop across a longer gap is shown
  separately as *unconfirmed*; a day or hour with no readings is shown as *no data*, never as zero use.
- Every successful reading keeps its own timestamp, even when the value did not change, together with how it
  was taken (automatic, manual or page), the check interval in force and the UTC offset.
- "Used by reset" is what had been used at the last reading before a reset — a lower bound ("at least"), unless
  that reading came within 15 minutes of the reset or the quota was seen at 0%.
- The heat map shows quota activity, which can include agents working in the background. It is not a record of
  your working hours.
- History starts with the first successful reading after updating to 1.9. The side panel's existing short-term
  history is left as it is and is not imported, because it has no reset times or per-window detail.

Recording uses no new permission and makes no network request. It stores quota percentages, timestamps and reset
times only — no chats, prompts, account details, URLs or page text. Opening the page or changing the period never
triggers a refresh; it only reads what is already stored, and only the period you are looking at. History is
kept for 90 days unless you choose 30, 180 or 365 under **My data**.

## Install

1. **[Download the extension as a .zip](https://github.com/jjliu6/token-police/releases/latest/download/token-police.zip)**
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
- `roundtrip-*.js` — review-and-return: the task record (`roundtrip-runtime.js`), wording and the whole-conversation text (`roundtrip-workflow.js`), per-site reading and writing with read-back (`roundtrip-adapters.js`, `roundtrip-page.js`), the service-worker side (`roundtrip-background.js`) and the card (`roundtrip-panel.js`)
- `ask-panel.js` — Ask AIs and Playbooks (built-ins, pins, your own prompts)
- `insights-panel.js` — Insights: activity calendar, AI usage audit, My contribution
- `review.js` — Cross-check prompt assembly (chat vs code defaults), GitHub-link detection, `conversation.md` fallback, same-kind highest-quota reviewer recommend
- `popup.html` / `popup.js` / `i18n.js` / `activities.js` — the side-panel dashboard (English / français / 中文) and the rest/move activity pool
- `analytics-normalize.js` — turns one freshly scraped payload into whitelisted observations: stable window keys, reset-time parsing, every statistical threshold (`ANALYTICS_CFG`)
- `analytics-store.js` — the local history (IndexedDB): one small record per quota window per day, 90-day retention, dedupe, pause/clear
- `analytics-metrics.js` — every number on the Analytics page: comparable intervals, cycles, daily and hourly aggregation, utilisation, period comparison, rule-based findings, export
- `analytics.html` / `analytics.js` / `analytics.css` / `analytics-i18n.js` / `analytics-demo.js` — the Analytics page, its strings, and the sample data behind "See an example"
- `_locales/` — Chrome Store / `chrome://extensions` name and description
- `icons/` — extension icons (`token-police.svg` is the source; `python3 scripts/render-icons.py` writes `mark-*.png`)
- `docs/` — the landing page (`index.html`) published to GitHub Pages, plus README screenshots

## Development

The extension is zero-dependency vanilla JS. The only tooling is dev-time
helpers for validating and packaging it (installed with `npm install`).

- `npm run validate` — check the manifest is valid MV3, every referenced script parses, extension pages load only packaged files, and the permission list has not grown.
- `npm test` — parser, content-script, side-panel, service-worker and analytics tests. `scripts/analytics-test.mjs` holds the analytics acceptance cases; it runs the real modules against `scripts/fake-idb.mjs`, a small in-memory IndexedDB, so no extra dependency is needed.
- `npm run build` — package the extension into `dist/token_police-<version>.zip`.
- `npm run test:preview` — build and load the ZIP in isolated Chromium with synthetic data. Requires `unzip` and `npx playwright install chromium --no-shell`. Screenshots go to `dist/previews/`.
- `npm start` — launch Chrome with the extension loaded for interactive testing (uses `web-ext run -t chromium`).
- After editing `icons/token-police.svg`, run `python3 scripts/render-icons.py`. If the mark changed, also run `python3 scripts/build-og-image.py` (both need Pillow; the icon script also needs cairosvg).

### Releasing

Merging to `main` requires explicit owner approval because publication is automatic. The Release workflow
(`.github/workflows/release.yml`) runs on every push to `main` that touches the
extension (docs-only changes are skipped): it validates, tests, and builds the
zip with `npm run build`, then publishes it as a GitHub Release with a
stable-named asset `token-police.zip` — which is what the Download button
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
<https://token-police.philosophie.ai/en/>. It is a template that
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
`releases/latest/download/token-police.zip` link as the README, and it
fetches the latest version number from GitHub's API when it loads, so it never
needs a manual update. One-time setup: **Settings → Pages → Source: GitHub Actions**.

## Disclaimer

Unofficial and not affiliated with Anthropic, OpenAI, xAI, Cursor, or Google. It only
reads usage numbers already shown on each product's own page.

---

Built by [Junjie Liu](https://www.linkedin.com/in/junjieliu/) at [Philosophie AI](https://philosophie.ai).
