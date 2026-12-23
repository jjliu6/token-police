# Token Police — Shared development roadmap / 共享开发计划

Last updated: 2026-12-23 (Asia/Shanghai). **This is the living execution index**: every coding agent must read and update it following [AGENTS.md](../AGENTS.md). Detailed product decisions, acceptance criteria and estimates: [2026-12-21 product design](product-design/2026-12-21-ui-quota-collection-roadmap.md). This document and design are currently proposed via [#95](https://github.com/jjliu6/token-police/pull/95); work from the latest branch/PR state, not an old copy. Dates are planning estimates, not release promises.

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
| P1-01 | 12/23–24 | Platform collection research, Cursor/Grok first | DRAFT-TESTED — [#98](https://github.com/jjliu6/token-police/pull/98) | Code-derived matrix; no live requests |
| P1-02 | 12/25–28 | Resident vs transient tab collection mock prototype | DRAFT-TESTED — [#98](https://github.com/jjliu6/token-police/pull/98) | 37 synthetic tests and 48h model; not wired into the extension |
| P1-03 | 12/28–31 | Proposed 24–48h pilot: 60m vs 15m transient vs 15m resident | BLOCKED — approval required | Coverage, freshness, requests, memory/CPU, storage, stop criteria, masked results |
| P1-04 | 01/04–08 | Extended internal pilot if P1-03 passes | TODO — Cursor (planned) | Consent UI, health, retention, pause/restart and migration, no false precision |
| P2-01 | 01/11 onward | Incremental advanced analytics/research | TODO — product owner + Cursor research | Prioritize proven data/adapter quality; longitudinal use, activity and export with confidence; avoid scope creep |
| P2-02 | Unscheduled | [Weekly unused quota, useful batch work and subscription review](product-design/2026-12-23-weekly-unused-quota.md) | TODO — unassigned, proposal only · `docs/weekly-unused-quota-2026-12-23` | Reuse #97 cycle metrics. First validate week attribution, coverage, peak pressure and deduplication with synthetic cases (1–2 dev days estimated). Advice only after evidence checks. |

## Update protocol / Agent handoff

1. Before work, read this document, AGENTS.md, linked design and open PRs; verify latest commit and claim a task by recording branch/PR/owner.
2. While working, append meaningful decisions and evidence to the design or linked PR. Keep user secrets/raw data out of repo.
3. At end or pause, update the row (status, owner or PR, actual tests, remaining action and blockers). If another change is concurrent, reconcile status without overwriting other agent's progress. If publishing to main is unsafe, keep updates in the task/planning PR. 
4. New scope must get a stable ID, rationale, prerequisites, acceptance criteria and tentative estimate. Preserve historical decisions in dated notes, but only this board tracks current status.
5. Distinguish verified implementation, draft/tested, approved merge, and public release. Never claim real account validation from mocks or assume old task state.

### Latest handoff (2026-12-23)
- 2026-12-23 · P2-02 recorded as a product idea. Documentation only, no app tests or live collection. Next step is a synthetic weekly report if prioritized. No change to P0/P1 ownership, scope or release gates.
- Product owner approved overall UI direction, targeted non-programmers, and wanted shared development planning plus cross-device account usage insight. Important details saved in dated design.
- #95 proposed documentation and collaboration rules; #96 tested only quota selection foundation. Neither is merged. Production code, release and Pages deployment untouched by these drafts.
- Integration includes #89/#96 and the #95 handoff. Do not separately merge these or the UI reference. Synthetic QA is not production verification.
- 2026-12-21 independent reviews accepted into #97: hydration of later windows, account-period write guards, cadence-aware freshness, Grok headline priority, short-panel Settings, stale badge copy. P1 remains a separate draft. Owner gates unchanged: no merge, release, extra permissions or real-account collection.
- 2026-12-21 delayed review follow-up on #97: Codex/Claude/Grok/Cursor/Gemini percentages keep a written decimal and reject a leading minus, so `-10% left` is unread and `99.9%` used stays `0.1%` left. Cursor dashboard fixtures that previously rounded `35.2`/`1.2` now keep `64.8`/`98.8` left. An unlabeled send-icon host outside the composer can be clicked; a feedback label on that host is still rejected. Claude Fable stays out of the weekly meter, matching the capability matrix.
