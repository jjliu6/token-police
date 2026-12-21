# P0-03–07 · Monitor capability matrix and preview QA

[Integration draft](https://github.com/jjliu6/token-police/pull/97) · [execution board](../ROADMAP.md) · [design and Q01–Q10](2026-12-21-ui-quota-collection-roadmap.md)

## What the adapters actually provide

Code and synthetic fixtures only. Plan names are optional display metadata, **not** evidence that a particular window exists. All percentages are points remaining in the specific window, never an absolute quantity. “Default” means applicable to the monitored activity, not to every feature of a subscription. Other devices, reporting lag and individual plan entitlements have not been tested.

| Product / surface | Meters, scope and unit | Reset / availability | Account and coverage limits |
|---|---|---|---|
| Claude Code · Claude usage settings | All-model weekly and/or session (5h), default; convert used → remaining. No Fable, Duet or product slices as totals. | Parse the reset within its own section; session-only needs usage context. No reset text ≠ imminent reset. | [Claude documents shared limits](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work); not every feature consumes both. Confirm the working account and plan. |
| Codex · ChatGPT usage overview | Weekly and/or five-hour remaining, default. Credits are a separate raw balance, not convertible to a limit. | Relative, local clock or dated zoned reset per row. Ignore analytics headings. | [Plan-dependent allowance](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan); no assumption that ChatGPT chat, separate workspaces or API billing share it. |
| Grok · usage dialog | SuperGrok weekly used → remaining; Chat/Build/etc. are category slices, not independent budgets. | Weekly reset from dialog or the existing matched usage response. | Account aggregation across surfaces unverified. Never borrow Grok Bot's value. |
| Cursor · spending | Cursor Models default; Other Models independent even for older DOM readings missing `pool`. Token totals (when available) are amounts, not percentages. | Exact billing cycle end if present, otherwise page estimate; no fixed cycle length assumed. Tokens-only updates never refresh an earlier percentage. | Personal/team, external keys and other-device coverage unverified. An independent-only plan has no default percentage. |
| Grok Bot · Cursor spending | Separate product, weekly used → remaining, not a dispatch target. | Own reset. A missing section, pooled allowance or no included quota is not a full or empty meter. | Same source page as Cursor, not evidence of the same allowance. No cross-device claim. |
| Gemini · usage | Weekly default; Current usage is a snapshot of unknown applicability and duration. | Separate reset text; never borrow the next row. | Plan and workspace differences unverified. No inference of a 5h limit. |

## Decision log

- `analytics-normalize.js` owns stable keys and definitions. Choose the lowest known applicable remaining percentage, with ties ordered by stable key. This is a risk signal, not a sum or a guarantee a request will succeed. Keep secondary rows, including independent or unknown observations. Do not infer a missing period or “unlimited”.
- Resolve reset countdowns at observation time. The live monitor warns after 2 hours and labels the 24-hour cache separately. A failed latest read or expired value cannot stand in for a fresh recommendation. The Analytics range (7/30/90 days) is not a reset cycle.
- Live monitor history stays bounded to 1,200 samples and separate from IndexedDB. Match product, key, definition revision and local period. Untagged v1.8 samples are only eligible for their original primary definition in period 0. No backfill of invented reset times. Alerts compare the selected window to its own earlier value.
- There is **no automatic account detection**. In **Analytics → My data**, start a new tracking period when changing account, workspace or plan, before taking a new reading. This is a local boundary, not a login, device identifier or identity service. Previous observations remain available for export. If the user omits the boundary the extension cannot distinguish accounts.
- `popup.html`, `popup.js`, `float.js`: ported styling and direct Share from [#94](https://github.com/jjliu6/token-police/pull/94), not its manifest, package or complete files. Retained [#89](https://github.com/jjliu6/token-police/pull/89) Analytics and interaction controls, and [#96](https://github.com/jjliu6/token-police/pull/96) selector contract. The v1.8.2 base is an ancestor. No runtime dependency or permission increase.

## Reproduce safely

`npm ci`, `npm run validate`, `npm test`, `npx playwright install chromium --no-shell`, `npm run test:preview` (requires `unzip`). The last command checks the built ZIP against the checkout and opens it in a disposable profile, with DNS blocked, a stub for the optional GitHub version check and a blank local response for the badge host. Screenshots in `dist/previews/` use synthetic data; no signed-in pages. The panel is exercised as its actual extension document in sized tabs, not the native Chrome side-panel frame.

For an internal trial, unzip `dist/token_police-1.9.0.zip` and load the directory containing `manifest.json` in `chrome://extensions` → Developer mode → Load unpacked. Use a separate, signed-out profile for preview; the normal hourly auto-check is unchanged. Disable it in settings before signing in. Do not install over a working profile without a backup. Rollback: disable the preview, return to the original profile and prior build. No public release or hosted deployment is part of this check.

## P0-08 — only after consent

1. Agree on providers, plans, workspace, shared pool and a small test budget. Record only anonymous case labels, observed window, reset, percentage and elapsed lag. No account IDs, screenshots of personal usage, URLs, messages or logs in Git.
2. Verify the native side panel, default mascot, manual refresh and failure recovery, floating badge drag/hide/restore and reload-on-click. With a disposable transcript check Grok → Gemini preview, missing reply, reread consent and manual send, and Dispatch prefill. Do not send prompts or use quota without consent.
3. Take a baseline. Perform one normal action from an approved second surface (e.g. desktop, CLI or mobile), then refresh. Confirm only the applicable pool moves. Report rounding, delayed updates or unchanged readings as inconclusive. Compare a separate account or separately billed path only if approved. Never infer which device caused a delta.
4. Start a new period before switching accounts. Check no old headline, sparkline, alert or recommendation crosses the boundary, exports remain separate and sleep/offline gaps are not counted as zero usage. Stop on authentication challenges or rate limits. P1 live sampling needs separate authorization.
