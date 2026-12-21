# Token Police — Shared development roadmap / 共享开发计划

Last updated: 2026-12-21 (Asia/Shanghai). **This is the living execution index**: every coding agent must read and update it following [AGENTS.md](../AGENTS.md). Detailed product decisions, acceptance criteria and estimates: [2026-12-21 product design](product-design/2026-12-21-ui-quota-collection-roadmap.md). This document and design are currently proposed via [#95](https://github.com/jjliu6/token-police/pull/95); work from the latest branch/PR state, not an old copy. Dates are planning estimates, not release promises.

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

2026-12-21 · Cursor claimed P0-03–07 on `cursor/quota-dashboard-db9c` (base #96 including #89; #94 selective port). P1-01/02 on `cursor/collection-lab-db9c` only (synthetic fixtures). This board incorporates #95 b13546f. P0-08/09 and P1-03 remain gated. No live sampling, new permissions or publication.

States: TODO / IN PROGRESS / BLOCKED / DRAFT-TESTED / REVIEW / DONE (accepted in the intended target branch; actual release is tracked separately). Keep dates/owner/PR/evidence current. “Unassigned” means available unless other active PRs already cover it.

| ID | Planned dates | Task | Status / coordination | Acceptance / next step |
|---|---|---|---|---|
| P0-01 | 12/21 | Design, branch baseline, planning and Agent handoff | REVIEW — #95; product owner approved direction; docs draft | Review and safely publish planning docs only after approval; old PR deduplication in P0-06 |
| P0-02 | 12/21 | Shared limiting-window selection foundation | DRAFT-TESTED — #96; stacked on #89 | `node --check agents.js`, `node scripts/dispatch-test.mjs` passed; exact committed files verified; full QA later |
| P0-03 | 12/21–22 | Each provider/plan scope, reset, unit, freshness/coverage capability matrix | TODO — Cursor (planned) | Q01–Q10 fixtures; scope/independent/unknown; include cross-device account shared quota cases; do not assume coverage |
| P0-04 | 12/22 | Merge visual strengths into #89; direct Share + Analytics + existing tools | TODO — Cursor (planned) | Narrow/wide, EN/ZH/FR, dark/light, visible change screenshots/videos; preserve v1.9 features |
| P0-05 | 12/22–23 | Wire main and secondary quota-window UI | TODO — Cursor (planned) | Real 0 vs missing/stale, consistent reset/history, no invented 5h/weekly windows or min across unrelated pools |
| P0-06 | 12/23 | Deduplicate/reconcile #90/#76/#66 plus existing fixes | TODO — Cursor (planned) | Full Cross-check/Dispatch/float functional regression; only port missing validated fixes |
| P0-07 | 12/23–24 | Full regression, preview build, packaging, migration/export/retention checks | TODO — Cursor (planned) | `npm run validate`, `npm test`, installable preview, required screenshots, no regressions |
| P0-08 | 12/24–25 | Owner-assisted real-account QA (including cross-device shared quotas) | TODO — owner + Cursor QA | Consent, representative accounts, record observed deltas and timing, gaps/unsupported cases; actual test report |
| P0-09 | After gates | Review ship/no-ship and one cohesive final integration PR | BLOCKED — owner decision required | Recheck latest main, all gates passed; explicit permission for merge/release separate from preview |
| P1-01 | 12/23–24 | Platform collection research, Cursor/Grok first | TODO — Cursor (planned) | Source/refresh/cross-device visibility matrix, data whitelist, limits, lawful/read-only access |
| P1-02 | 12/25–28 | Resident vs transient tab collection mock prototype | TODO — Cursor (planned) | Opt-in, no broad permissions, lifecycle/stop/restart/backoff, fake tests, separate PR |
| P1-03 | 12/28–31 | Approved 24–48h pilot: 60m vs 15m transient vs 15m resident | TODO — owner + Cursor QA | Coverage, freshness, requests, memory/CPU, storage, stop criteria, masked results |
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
- Cursor is the designated implementation coordinator (not started/claimed in this planning PR). Resume at P0-03 (provider capability inventory) and then P0-04/P0-05 (combined UI/semantics) on integration workstream, after checking latest PRs. Experimental P1 is separate. Current pause is a handoff, not cancellation or a promise to run unattended.
