# Token Police — Shared development roadmap / 共享开发计划

Last updated: 2026-12-24 (Asia/Singapore). **This is the living execution index**: every coding agent must read and update it following [AGENTS.md](../AGENTS.md). Detailed product decisions, acceptance criteria and estimates: [2026-12-21 product design](product-design/2026-12-21-ui-quota-collection-roadmap.md). This document and design are currently proposed via [#95](https://github.com/jjliu6/token-police/pull/95); work from the latest branch/PR state, not an old copy. Dates are planning estimates, not release promises.

## Product guardrails

- AI Usage Analytics for non-programmers and AI-native knowledge workers: monitor usage, understand patterns, keep exportable timestamped account observations. Preserve Cross-check/Dispatch/Share; no full orchestration platform or proprietary UI clone.
- Account-scoped monitoring may cover consumption from other devices if the provider exposes shared quotas. Verify by plan/workspace/pool; do not invent device attribution or exact token counts. Unknown, unavailable, stale, and 0% are distinct.
- Browser-local storage/collection first. Resident tabs are an opt-in experiment, not an always-on hosted service. Preserve privacy, minimal permissions, bounded retention, pause/delete/export, and coverage labels.
- No main merge/release/deployment without owner approval. Release automation currently treats root AGENTS.md as a release-triggering change; docs/** can trigger Pages. Keep documentation/experiments on drafts until an approved safe publication path is available.

## Current baseline and workstreams

- main: v1.8.2 at `ac386647039555f796798b76d1485c8b6cb1ea0f` (checked 2026-12-21).
- [#89](https://github.com/jjliu6/token-police/pull/89): v1.9.0 Analytics draft and integration base, `d3fd4f228283177af67bd0c68e52aa71da0b06f1`.
- [#94](https://github.com/jjliu6/token-police/pull/94): v1.8.4 visual integration reference (direct Share), `c9796fe1352197154589a9cacddb84e41d9c4a24`. Port relevant changes rather than wholesale merge.
- [#95](https://github.com/jjliu6/token-police/pull/95): design/roadmap/Agent rules draft, no merge.
- [#96](https://github.com/jjliu6/token-police/pull/96): quota selection foundation draft stacked on #89, `9c151de0c1b7fd2e6a59b2cf988c885c7525d2a9`. No UI changes; targeted Node tests passed, full QA pending.

## Execution ownership (owner decision, 2026-12-21)

**Cursor is the primary and sole development coordinator for this iteration.** The product owner can choose/switch models or run independent reviews inside Cursor; there is no requirement to involve separate external coding-agent services. Keep one coherent implementation workstream for P0; use independent model review and tests before owner acceptance. If Cursor runs parallel model sessions, use distinct worktrees/branches for competing implementations or the isolated P1 experiment, then let the primary Cursor session integrate reviewed changes. Do not concurrently edit the same working tree or blindly merge overlapping branches. The product owner retains authorization for real-account experiments, permission changes, main merge and publication. A planned assignment to Cursor below does not indicate that a Cursor session has started or claimed a specific branch.

## Execution board

2026-12-21 · [P0 integration #97](https://github.com/jjliu6/token-police/pull/97) · `cursor/quota-dashboard-db9c` (base #96 including #89; #94 selective port). P1-01/02 on [draft #98](https://github.com/jjliu6/token-police/pull/98) · `cursor/collection-lab-db9c` (synthetic fixtures only). This board incorporates #95 b13546f. P0-08/09 and P1-03 remain gated. No live sampling, new permissions or publication.

States: TODO / IN PROGRESS / BLOCKED / DRAFT-TESTED / REVIEW / DONE (accepted in the intended target branch; actual release is tracked separately). Keep dates/owner/PR/evidence current. “Unassigned” means available unless other active PRs already cover it.

| ID | Planned dates | Task | Status / coordination | Acceptance / next step |
|---|---|---|---|---|
| P0-01 | 12/21 | Design, branch baseline, planning and Agent handoff | REVIEW — #95; product owner approved direction; docs draft | Review and safely publish planning docs only after approval; old PR deduplication in P0-06 |
| P0-02 | 12/21 | Shared limiting-window selection foundation | DRAFT-TESTED — #96; stacked on #89 | `node --check agents.js`, `node scripts/dispatch-test.mjs` passed; exact committed files verified; full QA later |
| P0-03 | 12/21–22 | Capability matrix | DRAFT-TESTED — #97 | [Six product matrix and owner QA plan](product-design/2026-12-21-monitor-qa.md); simulated account periods only |
| P0-04 | 12/22 | Direct Share + Analytics + existing tools | DRAFT-TESTED — #97 | 120 Chromium panel layouts plus 320×480 Settings scroll; previews in draft PR |
| P0-05 | 12/22–23 | Main and secondary windows | DRAFT-TESTED — #97 | Q01–Q10 rendered; sibling-window hydration; keyed history; expired/unknown/independent states |
| P0-06 | 12/23 | Reconcile #90/#76/#66 | DRAFT-TESTED — #97 | #90 already on main/#89; #66 theme already present; #76 headline-over-slices ported with regressions. Cross-check/Dispatch/theme suites passed |
| P0-07 | 12/23–24 | Regression, preview build, migration/export/retention | DRAFT-TESTED — #97 | `npm run validate`, `npm test`, `npm run test:preview` passed on v1.9.1 ZIP (39 files). Signed/decimal percentages and unlabeled send-icon hosts covered. Internal ZIP only; not released |
| P0-08 | 12/24–25 | Owner-assisted real-account QA (including cross-device shared quotas) | BLOCKED — approval required | Consent, representative accounts, record observed deltas and timing, gaps/unsupported cases; actual test report |
| P0-09 | After gates | Review ship/no-ship and one cohesive final integration PR | BLOCKED — owner decision required | Recheck latest main, all gates passed; explicit permission for merge/release separate from preview |
| TP-UX43 | 12/23 | V4.3 interaction pass: Quotas / Ask AIs / Insights, whole-conversation Second opinion and Continue elsewhere, one-tap target choice, Bring back, Playbooks, Activity, AI usage audit V1 | MERGED to main on the owner's instruction (2026-12-24) as v1.9.2, from `tp-ux43/v4.3-r3`: #101 `41d44c6` (contains #97 `ef7e82c`) + main `26f3026`. Tested on synthetic sites only; **not yet verified on real accounts** | Synthetic sites only. `npm run validate`, `npm test`, `npm run test:preview`, `npm run build` — results in the 2026-12-23 handoff note. Next: owner trial of v1.9.2 on real accounts (P0-08), feedback and fixes in a follow-up task |
| P1-01 | 12/23–24 | Platform collection research, Cursor/Grok first | DRAFT-TESTED — [#98](https://github.com/jjliu6/token-police/pull/98) | Code-derived matrix; no live requests |
| P1-02 | 12/25–28 | Resident vs transient tab collection mock prototype | DRAFT-TESTED — [#98](https://github.com/jjliu6/token-police/pull/98) | 37 synthetic tests and 48h model; not wired into the extension |
| P1-03 | 12/28–31 | Proposed 24–48h pilot: 60m vs 15m transient vs 15m resident | BLOCKED — approval required | Coverage, freshness, requests, memory/CPU, storage, stop criteria, masked results |
| P1-04 | 01/04–08 | Extended internal pilot if P1-03 passes | TODO — Cursor (planned) | Consent UI, health, retention, pause/restart and migration, no false precision |
| P2-01 | 01/11 onward | Incremental advanced analytics/research | TODO — product owner + Cursor research | Prioritize proven data/adapter quality; longitudinal use, activity and export with confidence; avoid scope creep |

## Update protocol / Agent handoff

1. Before work, read this document, AGENTS.md, linked design and open PRs; verify latest commit and claim a task by recording branch/PR/owner.
2. While working, append meaningful decisions and evidence to the design or linked PR. Keep user secrets/raw data out of repo.
3. At end or pause, update the row (status, owner or PR, actual tests, remaining action and blockers). If another change is concurrent, reconcile status without overwriting other agent's progress. If publishing to main is unsafe, keep updates in the task/planning PR. 
4. New scope must get a stable ID, rationale, prerequisites, acceptance criteria and tentative estimate. Preserve historical decisions in dated notes, but only this board tracks current status.
5. Distinguish verified implementation, draft/tested, approved merge, and public release. Never claim real account validation from mocks or assume old task state.

### Latest handoff (2026-12-21)
- Product owner approved overall UI direction, targeted non-programmers, and wanted shared development planning plus cross-device account usage insight. Important details saved in dated design.
- #95 proposed documentation and collaboration rules; #96 tested only quota selection foundation. Neither is merged. Production code, release and Pages deployment untouched by these drafts.
- Integration includes #89/#96 and the #95 handoff. Do not separately merge these or the UI reference. Synthetic QA is not production verification.
- 2026-12-21 independent reviews accepted into #97: hydration of later windows, account-period write guards, cadence-aware freshness, Grok headline priority, short-panel Settings, stale badge copy. P1 remains a separate draft. Owner gates unchanged: no merge, release, extra permissions or real-account collection.
- 2026-12-21 delayed review follow-up on #97: Codex/Claude/Grok/Cursor/Gemini percentages keep a written decimal and reject a leading minus, so `-10% left` is unread and `99.9%` used stays `0.1%` left. Cursor dashboard fixtures that previously rounded `35.2`/`1.2` now keep `64.8`/`98.8` left. An unlabeled send-icon host outside the composer can be clicked; a feedback label on that host is still rejected. Claude Fable stays out of the weekly meter, matching the capability matrix.

### Handoff (2026-12-23) — TP-UX43
- Started from #101 `41d44c6af3442e702f318f6b42337919ae9dea5b` (review-and-return), which already contains #97 `ef7e82c`. Neither is on main; main is v1.8.3 `26f3026` with three commits these branches lack (docs, AGENTS.md, version). Work is a local branch in an isolated worktree: nothing pushed, no PR, no release.
- Owner decision implemented: Second opinion and Continue elsewhere send the whole current branch (message 1 → the chosen message, inclusive) by default; a brief is optional and user-supplied; the first AI is not called. One reader and one text builder serve both tasks (`rtThreadMessages` / `rtComposeThread`).
- Every task's destination is a visible one-tap choice; the suggestion is a pure function (`rtRecommend`) returning candidates, the pick, the reason and when it was computed. The record's target is what is opened; a confirm that names a different AI is refused.
- Bring back: a page-initiated, user-gesture-only request; returns only the reply plus a short request, checks the original branch up to the chosen message, never writes over a draft.
- New flows are prefill-only. Dispatch's optional auto-send is unchanged and is not inherited by any new flow. No new permissions, hosts or storage areas; the feature log gained `task`, `stage`, `eid` and a pause switch, still no text.
- Limits kept honest in the UI: a 30,000-character prefill cap for whole conversations (real site limits are unverified), "earlier messages may not be loaded" needs a tick before going on, uploaded files are named but not transferred, Activity covers the 30 days the feature log keeps.
- Not done / not verified: real-account runs on any site; the provider's own "edit and branch" UIs; Gemini/Grok virtualised long threads beyond the synthetic model; a stored history older than 30 days; Firefox. Question-only "independent view" is no longer offered in the card (the workflow mode remains for compatibility).
- Tests added: `scripts/ux43-test.mjs` (in `npm test`) and `scripts/ux43-browser-test.mjs` (in `npm run test:preview`); three older browser tests were updated where V4.3 deliberately replaces #101 behaviour (independent view, badge entry, footer navigation).

### Review follow-up (2026-12-24) — TP-UX43
Two independent read-only reviews (Cursor, Grok) of main `26f3026`, #101 `41d44c6` and the TP-UX43 patch were checked against the code and, where possible, reproduced with a failing test on the 2026-12-23 build before fixing. Local branch `tp-ux43/v4.3-review-fixes` on top of `tp-ux43/v4.3-preview`; still not pushed, no PR.

- Reproduced and fixed in this branch: a conversation whose list was at its own top inside a scrolled page was called complete (`rtThreadStart` now needs every enclosing box and the page at the top, and the first message on screen); earlier messages were not actually loaded on sites other than ChatGPT, and the reading happened after the page was scrolled back (both readings now happen at the top, then the page is restored); a waiting task could be lost when bringing it in front failed, and a fifth waiting task silently pushed out the oldest (now refused, `aside_full`); a reply over 8,000 characters could not be brought back to a whole-conversation task (now the same 30,000 as outbound); Dispatch / legacy Cross-check / the usage audit wrote over a draft already in the target's box (now kept, outcome `draft_kept`); the legacy fill confirmed in the same tick as its write and could report `filled` for an editor that then put its own state back (now confirmed on a later tick, retried as a paste, and reported honestly); the paste fallback's data was invisible to the page; tab, refresh and wipe requests were accepted from any extension context (now only from the extension's own pages), and a reading from any site (now only from the agent's own); the failure screenshot could be of a page the user opened (now only a refresh tab still in front on its usage site); prompts waiting for closed tabs stayed in local storage (dropped at start); the badge could list four suggestions from an answer (three); README language links.
- Added to the usage audit from main's plan where it does not conflict with the V4.3 shell: custom dates, a double-press guard, and saying when a chat was not filled. Still open against that plan: per-target retry, and the footer layout (the V4.3 handoff's Quotas / Ask AIs / Insights is the later owner decision; `docs/AI-USAGE-AUDIT.md` and the AGENTS.md paragraph on main need to be reconciled with it at integration).
- Main only, not in this branch: on v1.8.3 a Claude conversation page is watched for usage and ordinary chat text parses as a reading (confirmed by running main's parser). #97/#101 already gate this with `quotaSurface()`. A separate local patch for main exists; shipping it is an owner decision.
- Trial merge of main into this branch (scratch copy, discarded): conflicts only in the three version files (`manifest.json`, `package.json`, `package-lock.json`, 1.8.3 vs 1.9.1); `AGENTS.md` merges cleanly and `docs/AI-USAGE-AUDIT.md` arrives intact. A version bump is still needed at integration.
- Observed in Chromium with the packaged build: `chrome.tabs.captureVisibleTab` is refused ("Either the '<all_urls>' or 'activeTab' permission is required") with today's permissions, so the failure screenshot is not actually taken; the rule above matters if that permission is ever added. On main `26f3026`, an invented Claude conversation page containing quota wording stored a Claude Code reading; with the main patch, and on this branch, it does not.
- Not verified, unchanged: every real site and account; pages that drop messages as they scroll (Grok is treated as unverified on purpose; others are detected only when the page resists going to the top); Firefox.

### Round 3 (2026-12-24) — TP-UX43
- Remaining review items closed in the branch: the diagnostic log keeps the shape of a failed page (usage words, numbers, dates) and no other word; the Grok usage listener checks origin and field shapes; the usage audit shows one status row per chat it opened (opening / filled / a draft was there / could not be filled / not confirmed / closed) with Show and Try again, prefers the AI of the page in front, opens the exact prompt when copying fails, and exposes the plan's null context seam; Bring back takes a page to its top for the check when the conversation's beginning is no longer on the page.
- main `26f3026` is merged into the branch (local merge): the only conflicts were the three version files. Version set to **1.9.2** so this build is not confused with the 1.9.1 of #97 / #101; the owner may renumber at release. `docs/AI-USAGE-AUDIT.md` and the AGENTS.md paragraph carry a status note for the one placement change (Audit under Insights).
- Trial merge of #94 `c9796fe` (1.8.4 quota labels) onto this branch (scratch copy, discarded): conflicts in `float.js` (6 places), `popup.html` (6), `popup.js` (2), `scripts/float-test.mjs` (1) and the version files. Not merged here: it is a separate open PR, and whichever lands second has to resolve these by hand.
- A main-only patch for the same five problems on v1.8.3 (usage read only on usage pages; a draft in the target box kept; tab / refresh / wipe requests only from the extension's own pages; the paste fallback; README links) was prepared and compared in Chromium before and after. It is superseded by the merge below and was not pushed.
- Still not verified: every real site and account.

### Merge (2026-12-24) — TP-UX43
- The owner authorised merging this branch into main. That brings #97 (account-aware dashboard and Analytics) and #101 (review-and-return) to main together with TP-UX43, and the release workflow publishes v1.9.2.
- State at merge: `npm run validate`, `npm test`, `npm run test:preview` (122 / 37 / 14 existing browser checks, 43 new) and `npm run build` pass on `205e5ce`. Every one of those runs is on synthetic sites with invented text. **Nothing has been run against a real account or a real site.** P0-08 (owner-assisted real-account QA) is the next step and now happens after release, by the owner's decision.
- What to watch first on real accounts: quota refresh for all five products (readings are now accepted only from the agent's own site); whole-conversation reading on long threads per site (the page is taken to the top to load earlier messages; "earlier messages may not be loaded" is expected on Grok); whether a target's editor keeps pasted text as written; Bring back, including with a draft in the original box.
- Open after the merge: #101 and #100 are based on #97's branch and stay open although their content is on main; #94 conflicts with main in `float.js`, `popup.html`, `popup.js` and one test; the failure screenshot does not work under the current permissions; `docs/AI-USAGE-AUDIT.md` carries a note for the one placement change.

### Follow-up (2026-12-24) — v1.9.3 panel / Claude scrape
- Branch `cursor/claude-panel-ui-fix-56a7`, version **1.9.3**. Not merged.
- Claude scrape: remember refresh tabs after the SPA drops `cawrefresh` / `#settings/usage`, keep restoring the usage hash, and bring Claude forward on quiet refresh. `content.js` stays `document_idle`.
- Panel: last cards scroll above the footer; failed cards lead with the error and mark cached numbers; percents share one integer format; Grok slices say used; Gemini current usage is a snapshot; incomplete Codex stays visible on the badge.
- Tests: `npm run validate`, `npm test` passed on synthetic fixtures. Real signed-in Chrome was not available.

