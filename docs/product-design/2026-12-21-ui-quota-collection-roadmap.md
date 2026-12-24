# Token Police 产品设计与迭代计划 / Product design & iteration roadmap

**2026-12-21 · 产品决策记录 + 执行清单**  
状态：UI 总体方案已获产品 owner 确认；额度展示建议待分支评审；常驻采集为实验，不是已交付功能。日期为建议排期（北京时间），不是发布承诺。  
适用范围：从 v1.8.2 到 v1.9.0 以及后续 usage analytics / collection experiments。

## 1. North star / 产品方向

Token Police 不仅回答 “我还剩多少 AI 额度？”，还要帮助用户理解 “我是如何使用 AI 的？”：使用强度、时间轨迹、跨 AI 使用、套餐利用率、长期行为变化。Monitor 负责当前可用额度；Analytics 负责独立时间序列和观察质量；数据层为未来研究提供可导出、可复核的事实。

不是跨平台批量操作工具。Cross-check、Dispatch 仍是提升用户工作流的功能，但不能为了分析而默认记录对话。用量采集本地运行，用户可暂停、导出、删除；对话仅在主动使用 Cross-check / Dispatch 并明确确认时进入目标 AI 服务。

## 2. 基线、已知事实和不可退化项（2026-12-21）

| 来源 | 当前核对版本 / 提交 | 已有能力 / 问题 |
|---|---|---|
| main | v1.8.2 / `ac386647039555f796798b76d1485c8b6cb1ea0f` | 正式线；默认每 60 分钟静默抓取，现有手动刷新、设置、日志、浮标、Share、Cross-check、Dispatch |
| [PR #89](https://github.com/jjliu6/token-police/pull/89) | v1.9.0 draft / `d3fd4f228283177af67bd0c68e52aa71da0b06f1` | IndexedDB history、Analytics（7/30/90 天、趋势、热力图、周期利用率、My data/export/retention）、浮标恢复与 reload-on-click、主题、完整对话预览、缺失回答阻止发送；Share 隐藏 More 菜单 |
| [PR #94](https://github.com/jjliu6/token-police/pull/94) | v1.8.4 / `c9796fe1352197154589a9cacddb84e41d9c4a24` | Share 直接显示、深色与 mint 高对比、圆角、空/失败卡、窄屏标签换行、圆角方形浮标；没有 Analytics |
| [PR #90](https://github.com/jjliu6/token-police/pull/90) | Open / `fff15d6a64c93a34d1066c8d6827c21fe424a331` | Cross-check / Dispatch close、ChatGPT 新 DOM、提交修复，须按最新代码确认哪些已在 #89，不盲合 |
| [PR #76](https://github.com/jjliu6/token-police/pull/76), [#66](https://github.com/jjliu6/token-police/pull/66) | older open drafts | 额度 headline 正确性、light/dark 与 float；先去重验证，不直接合并旧 PR |
| [PR #43](https://github.com/jjliu6/token-police/pull/43) | open parked Insights idea | 思想沿革；不是当前规格，不直接合并旧草稿 |

共同基线以上两 PR 已分叉，不把 #94 整套文件覆盖 #89。不把 PR 合入 main 来试用——Release workflow 对非文档 main push 自动发布，docs/** 的 main push 仍会触发 Pages workflow。保持工作在独立分支、draft PR、unpacked/preview；任何正式合并或发布需再次由产品 owner 决定。可见 UI/UX 改动必须按 AGENTS.md 在 PR 和回复带截图或视频。上轮独立交互 HTML 验证的是模拟环境，不是生产插件或真实账号认证结果。

## 3. v1.9.0 UI 综合方案（总体已确认）

### 3.1 Side panel
- Analytics 唯一主按钮；Cross-check、Dispatch、Share 同级直接显示，单击进入；诊断日志保留直接可达的低权重文字入口，不塞回 More。Share 只分享产品链接/公开产品图，不携带个人用量、日志、账号或对话；实际截图必须为演示数据。
- 窄屏主按钮占一行，下方三个次级操作同行或合理换行，诊断日志独立；≥约 540px 允许四个主操作同行。操作区固定在面板内底部，额度卡片独立可滚动；无论宽度、语言或卡片数量都保留 4 个高频入口。
- 保留 #94 的对比度、圆角层级、无数据虚线和失败色块、长标签完整、产品名不截断、reset 文本可换行。沿用 #89 的系统/深/浅主题；三语言 EN / 中文 / FR 不回归。
- 浮标移植 #94 圆角方形/内嵌百分比/健康 mint、警告 amber、低额 rose；保留 #89 键盘与焦点、drag、hide、restore、手动 reload、menu Analytics/Cross-check/Dispatch、已有动一动提醒；默认不改吉祥物开关（之前 HTML 临时隐藏是评审需要）。
- Cross-check 必须能预览完整 user + assistant transcript、reread 时清除确认、缺失答案禁止发送、长对话按既有手动确认；确认与实际提交仍分开。Dispatch、记录/清理日志、设置、通知、导出不回归。不能让新版界面覆盖已有 API/解析、权限、持久化和回退逻辑。

### 3.2 Quota display: do not hard-code weekly vs 5h

用户的套餐及 AI 提供商可能有 5h、weekly、daily、rolling、特定模型额度或其他周期；不必均存在。当前 #89 `popup.js:card()` 直接用 `limits[0]`（主环）和 `limits[1]`，而 `agents.js:quotaRemaining()` 使用有效的最低剩余百分比并跳过 `pool:'alt'`，浮标/Cross-check/Dispatch 使用该启发式。Analytics 的 7/30/90 天是查询跨度，绝不是平台额度周期。

目标设计：
1. 先按**适用范围**分类：确认对同一默认活动同时生效的额度（eligible）、独立模型/功能/备用额度（independent）、无法确认适用关系（unknown）。不同物理 quota pool ID 并不等于不存在共同约束；例如 5h 与 weekly 可以同时限制同一请求。未知范围不能猜。
2. 主环显示已知适用的最紧张额度（剩余百分比最低仅为**可解释的风险启发式**，不代表实际剩余 tokens 或请求数）；同百分比稳定排序，标签、重置时间、状态和时间戳必须来自同一条读数。存在未知/失效读数提示部分未知；只有独立额度时分开显示，不冒充默认额度。若明确没有百分比，保留原计量单位，不合成一个百分比。无数据或过期读数、抓取失败、套餐未提供/不可读与真实 0% 必须区别。
3. 再显示每个其他实际观察到的周期；第三个及以后可折叠但可展开。仅一周期时不展示虚假次项；独立池注明范围。无用量的账号不应显示 100%，失败不应显示 0%；百分比与 raw amount 能同时获得则分别记录，不能将百分比相加或换算成 tokens。
4. 颜色与推荐使用同一适用性规则；共享算法可返回被选中的 observation，不能只有数字。切换主展示周期不允许污染 sparkline、burn rate、reset 预测：按真实 window key + definition revision 绘制相同窗口；如果现存 legacy history 只有第一周期，则只有对应周期可用于图/消耗预测，不可把旧周数据当作 5h 数据。切换周期不改变真实历史。Mascot 的跨产品数值仅作非精确提醒，不暗示额度总和。
5. 对真实账号支持情况按平台/套餐实测建立 capability matrix（不假定所有账号一致）；新窗口保存为 unknown/snapshot，定义变化由 revision 区隔，账户切换用本地 tracking-period boundary 或非识别性的本地 profile 标识，禁止猜出/存储邮箱。对于真正长期无额度限制，只有平台明确说明时显示 no published limit。
6. Analytics 趋势/周期单独按 agentId、windowKey、definitionRev、tracking period；不跨时间跨度、计量单位、账户/定义做虚假比较。保留 observed_at / reset_at 质量与缺口，不能将两次读数之间推断出来的活动标为事实。所有输出包括数据可用性、覆盖率和精度。

验收示例（仅模拟）：

| case | input | expected |
|---|---|---|
| Q01 | 5h 12%, weekly 82%, same activity | 12% **5h**，weekly 82% secondary |
| Q02 | 5h 95%, weekly 24%, same activity | 24% **weekly** |
| Q03 | actual 0% one applicable window | 0% / low; 不误判无数据 |
| Q04 | only actual weekly 67% | 仅 weekly；无伪造 5h |
| Q05 | default 56%, independent 8% | 默认 56%，8% 独立；切目标范围另算 |
| Q06 | three actual windows 75/20/50 | 20% + 两个其他周期，均可达 |
| Q07 | null/NaN/invalid/>100%, tokens-only or failure | unavailable/not a percentage; no fake 0/100 |
| Q08 | equal percentages or reordered input | stable documented tie; correct same-window reset/burn |
| Q09 | unknown scope/label, account change, stale observation | unknown/partial/stale explicitly; no mixing history |
| Q10 | main ring switches from weekly to 5h | trend and reset follow chosen window; no legacy series mismatch |

## 4. Collection evolution (experiment, not release blocker)

### 4.1 Current plumbing
- `background.js:syncAlarm/runQuietRefresh/openAndWait/runRefresh` uses alarms (60 min default, other presets), unique URL dedupe, temporary background tabs; heavy manual scrape can briefly foreground pages. Pages auto-close after capture or deadline, persist cleanup across worker restart. Cursor/SuperGrok Grok Bot can share a spending page.
- `content.js:beginUsageWatch/tryOnce` is one-shot: DOM observer and 2s polling while loading, each agent saved once, stop/close once done. Merely keeping tabs open does **not** continue data collection.
- Cursor has usage-specific JSON reads + DOM fallback; Grok learns a narrowly verified usage request from page and reuses it. These are existing site-specific mechanisms, not a promise of public APIs or continuous freshness. Other adapters need separate research.
- Chrome documents frozen tabs and discarded tabs; `autoDiscardable:false` is not a guarantee against freeze. MV3 worker may stop after inactivity; alarms do not wake a sleeping machine. Design for missing observations, not “always-on” claims.
  - [Chrome Tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs)
  - [Extension service-worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
  - [Alarms / sleep](https://developer.chrome.com/docs/extensions/reference/api/alarms)

### 4.2 Experimental modes
- **Standard** (default, preserve existing ~60 min/user setting): temporary tabs and low resource use.
- **Live / High-frequency (name provisional)**: opt-in per provider; initial experiment 5–15 minute sampling, only if source actually refreshes and service rules permit. Reuse designated background usage page/session, no focus steal, use official/approved usage APIs when available or existing verified usage-only read paths where appropriate. A frequency setting is a best-effort target, not SLA. User can see/close collection tabs, pause/resume, restore manually; user-closed tabs do not auto-reopen without explicit resume. Distinguish unsupported / logged out / stale / frozen / disconnected / failed / rate limited / sleeping. Graceful fallback to Standard; no automatic account login, no forced foreground, no attempts to defeat Chrome memory/energy policy or service access controls.
- **Research** (later, not approved to ship): opt-in expanded structured usage metadata and higher precision only as warranted; local data scope UI, retention, export and delete. Avoid all-website browsing and transcript collection. No “raw everything” or invasive monitoring. Neither mode sends data to Token Police server. All modes stop when disabled or browser closed.

### 4.3 Architecture / contracts
Provider adapter -> acquisition scheduler (reuse/poll/observe, single flight, jitter, backoff) -> allowlisted observation + collection event -> local IndexedDB facts -> monitoring/dashboard/export -> optional later analytics.

Design iteration (spike before schema change):
- Store existing observation schema where possible: agent/product stable keys, per-window key and label dictionary, pool/scope if known, unit/remaining/observed time, reset time precision/quality, definition revision, trigger, source and source freshness, successful/failed attempt and collection method, expected cadence, time-zone offset, tracking period. Only add raw amount/unit and provider-updated-at when actually exposed and mapped. Keep timestamps of equal readings (already supported in #89). A timestamp of a read is not a timestamp of a consumption event.
- Store collection health / missed intervals separately: last attempt and last success, reason, observed change, stale source, latency, sampling interval and requested/actual coverage. No fake gap data. Record changes to cadence/mode/definitions/retention so historical comparisons remain interpretable.
- Reuse bounded retention (default 90d; 30/180/365d options in #89) and user-controlled export, pause, delete. For schema change use migration fixtures and version/revision compatibility; never silently overwrite old interpretation. Future exports documented schema/dictionary/version, no tokens/passwords/cookies/session IDs/account email/page text/headers/raw HTTP payload/chat content or unnecessary URLs. Separate diagnostic export (existing) from analytics dataset; no new permissions in spike.
- In standard vs high-frequency evaluation compare unique changes per observed active hour, median/p95 source lag/interval when measurable, coverage/failed reads, CPU/RAM/network request count / data transfer / battery proxies, DB growth / export size and no foreground interruptions. Equal samples separate from changed samples. Measure in actual signed-in Chrome with consent; use masked synthetic fixtures and redacted aggregate metrics in repo. No upload of personal logs, no bypass/stealth requests; stop on 429/403/login, respect retry-after; no retries that defeat limits.
- Do not infer exact tokens, spend, number of messages, which model/task or that a Personal Agent caused a decrease unless independently exposed and attributable. A change in quota during idle can be potential signal only. More useful facts and uncertainty, not artificial precision.

### 4.4 Pilot acceptance / stop rules (proposed thresholds, validate with baseline)
- Stage A adapters: 24–48h on Cursor and Grok in real Chrome; synthetic fixture tests prior. Compare Standard 60m vs existing short preset (e.g. 15m) vs resident 15m; same usage-page semantics, do not issue duplicate concurrent requests. If 15m resident works and yields more useful changes, consider 5m under approved limits.
- Aim for >=95% successful scheduled reads during *eligible awake online* windows; provide sample size and per-provider metrics. Success rate not enough: demonstrably newer data or lower reload/resource cost, and different state transitions captured; otherwise abandon resident mode in favor of bounded polling. No duplicate owned tabs/requests or orphan tabs at restart; user closure/pause stops within one scheduling cycle and no new reads after stop; no focus steals. No account/session content leaks or unexpected external sends. Pilot caps 2 designated tabs, one in-flight request/provider, incremental backoff for temporary errors; any repeated rate-limit/auth challenge or unacceptable CPU/RAM/battery load stops/pauses provider. Set explicit resource budgets after baseline; report before/after, not fabricated pass.
- Stage B controlled internal trials: 3–7 days, variable observation cadence, source schema change (mock), sleep/restore, offline/403/429, two accounts switching (local reset scope), extension reload. Evaluate if analytics improves: heatmap granularity follows effective interval, reset matching, verified vs possible activity. Only broaden providers when success and cost support it.

## 5. Development schedule / work breakdown

Effort estimates are focused developer/agent hours plus real elapsed observation; one product owner reviews gates; independent agents may work on separate branches with one integration owner. Dates CN, tentative. No strict release date or new version number for experiments until gates pass. P0 release blockers are isolated from P1 experiments.

| ID | Priority | Target date | Owner role | Work / files | Acceptance / dependency | Est. |
|---|---|---|---|---|---|---|
| P0-01 | P0 | 12/21 | Product owner + integration | Record this design / work breakdown; pin branch SHAs; compare #89/#94 and check #90/#76/#66, review current main and release workflows | Doc draft available; no existing branch mutated | 1–2h |
| P0-02 | P0 | 12/21 | Quota logic | Extract shared limiting-window selection in `agents.js` with legacy dispatch behavior preserved; add fixture tests including optional explicit applicability | Unit tests for min, alt, 0, unknown, invalid, tie, no mutation; no UI yet | 1–2h |
| P0-03 | P0 | 12/21–22 | Quota/data | Review every parser's actual scope, label, unit, reset; build test capability matrix per provider; confirm unknown/independent cases | Q01–Q10 fixtures; no hard-coded account plans; no unknown-scope recommendation | 3–5h |
| P0-04 | P0 | 12/22 | UI | Port #94 visual delta to #89 popup/float; footer direct Share, analytics, cross-check, dispatch, logs; sticky footer and responsive cards | Preserve v1.9.0 features/three languages/theme; provide screenshot/video per AGENTS.md | 3–5h |
| P0-05 | P0 | 12/22–23 | UI/data | Wire main quota window + all secondary windows with consistent reset/chart/health; handle unknown, stale, true 0; select display scope for float and recommendations | No weekly/5h history mismatches; no blind min independent pools; Q01–Q10 rendered | 4–7h |
| P0-06 | P0 | 12/23 | Integration | Cross-check #90, #76, #66 vs #89/main and port only missing validated fixes; regression tests and docs | Question+answer, missing reply block, reread consent, long transcript, close button, manual auto-send paths, Grok headline, dark/light and dispatch | 3–5h |
| P0-07 | P0 | 12/23–24 | QA | `npm run validate`, `npm test`, build unpacked & zip; UI screenshots EN/ZH/FR × 320/360/420/480/600px × states, light/dark, keyboard & refresh; DB migration/export/retention & performance; ensure stable IDs | No console errors/network leaks; verify GitHub PR screenshots; code/manifests versions match; record actual test results | 4–6h |
| P0-08 | P0 | 12/24–25 | Product owner + QA | Real signed-in Chrome preview on selected accounts, use old and new panel, float restore/reload/drag, Grok→Gemini, refresh/failure; actual plan/window variants, Analytics sessions | Mandatory human gate. If login/account or 1.9 regression unresolved, keep draft; no automatic release | 2–4h plus account access |
| P0-09 | Gate | after pass | Product owner | Approve 1.9.0 preview and release separately. Rebase onto verified latest main, one cohesive final PR, don't independently merge both #89/#94 | Explicit approve publication; release action risk; validate exact release assets/tag and rollback plan | 1–2h |
| P1-01 | P1 | 12/23–24 (parallel after doc) | Research | Inventory Cursor and Grok usage endpoints, refresh behavior and existing constraints, no session secrets; compare with temporary tab logic; agree data whitelist and policies | Provider capabilities table + source freshness tests; no live calls without user consent | 2–4h |
| P1-02 | P1 | 12/25–28 | Collection engineer | Isolated resident/scheduler prototype using mocks; tab ownership/state machine, create/reuse/manual close, stop/restart, existing read-only adapter, per-provider single flight/backoff, fallback Standard; local-only coverage stats | Disabled by default, no extra permission, no scope expansion; fake-tabs/time fixtures; isolated PR | 5–8h |
| P1-03 | P1 | 12/28–31 | QA + owner | Real opt-in 24–48h pilot for Cursor/Grok, compare 60m, 15m transient, 15m resident; 5m only if justified and allowed | Report coverage / freshness / CPU/RAM / requests / growth, stop rules, masked metrics. No public shipping | 2–4h + 24–48h observation |
| P1-04 | P1 | 01/04–08 | Data engineer + QA | If pilot passes, 3–7d internal experiment, mode UI/health settings, schema/export additive fields if needed; compare heatmap and cycles with consistent definitions | Consent UX, retention, stop and restart, migration/privacy tests, no false precision. If pilot fails, retain Standard and write decision | 6–10h + 3–7d observation |
| P2-01 | P2 | 01/11 onward | Product research | Extend only proven provider adapters and metrics, research capability matrix/API availability, longitudinal visualization, user-defined exports, multi-AI activity and inferred usage with confidence/coverage | Incremental PR/benchmark per platform. Preserve historical compatibility; plan after P1 gate | TBD |

**Release gate checklist (same branch, do not skip):**
- [ ] Capture latest branch SHAs and per-file conflict summary; no unnecessary merges.
- [ ] UI preview can actually be installed; original behavior preserved; 3 language screenshots plus narrow theme/error/empty/floating menu states.
- [ ] Quota scope and stale/absent labels accurate, actual 0 distinct, no invalid or unscoped inference; every visible chart/reset uses correct window.
- [ ] All unit/integration tests pass; production manifest / package/lock match; verify full release zip contents.
- [ ] Real account checks with owner-approved pages; record limitations where different subscription/locale is unavailable.
- [ ] Product owner makes explicit ship/no-ship decision. Only then consider main merge (release automation).
- [ ] Later collection PR must be separate, opt-in experiment, with comparative measurement and rollback.

## 6. Branching, coordination and status

- Source-of-truth for current execution status: [`docs/ROADMAP.md`](../ROADMAP.md) and the latest verified evidence in linked working PRs. This dated document preserves product decisions, design rationale and acceptance details. Use stable task IDs above in commit/PR descriptions. Do not duplicate a task already underway; report owner/branch/head and completed gates. Follow the collaboration rules in [`AGENTS.md`](../../AGENTS.md).
- Recommended integration branch from #89 pinned head; use #94 as visual source, not wholesale merge. Code-only foundation can land on this draft with harmless tests before any UI changes; visual changes get preview evidence. Reconcile latest main before final final-release candidate.
- Background collection work on dedicated experiment branch after P1-01, no release-version bump and never enable broad live capture by default. No new manifests/permissions without review.
- Initial status on 2026-12-21: design and schedule drafted; earlier HTML mock reviewed; prior independent prototype passed mock Chromium checks. #89 and #94 remain open. New implementation tasks not assumed complete merely because discussed. All production releases and Pages deployments remain unapproved.

Product owner confirmed overall dashboard direction on 2026-12-21. Proposed scope/pacing/thresholds are decision points, not commitments. Update this document as work is verified, linking PR and actual evidence.


### Execution log / 执行记录（2026-12-21）

| Task | Status | Evidence / Next step |
|---|---|---|
| P0-01 | 文档草案与两条主要分支基线已记录；旧 PR 去重待完成 | [#95](https://github.com/jjliu6/token-police/pull/95); P0-06 |
| P0-02 | 基础层已提交，针对性测试通过；未合并 | [#96](https://github.com/jjliu6/token-police/pull/96), `9c151de0c1b7fd2e6a59b2cf988c885c7525d2a9` (commit 标题写 P0-03，实际对应 P0-02). `node --check agents.js` and `node scripts/dispatch-test.mjs` passed; remote file bytes matched tested source. |
| P0-03–P0-09 | 下一阶段；未完成 | Provider capability matrix → UI integration & wiring → deduped fixes → full QA → owner gate. |
| P1/P2 | 待实验 / 研究 | No resident tabs, new permissions or live collection enabled yet. |

#96 builds on #89 only, so it must not be merged independently into main. The selector preserves the legacy numeric contract; it explicitly supports a caller-supplied eligibility predicate but does not yet classify each platform or check freshness. No UI was changed; full regression/real-account QA is still pending. No merge, release or deployment authorized.


## 7. Product positioning follow-up (2026-12-21)

Product owner explicitly clarified the target group: **non-programmers / AI-native knowledge workers**, especially product managers, researchers, founders and other people working with multiple AI products. The Orca comparison is a useful conceptual reference, not a goal of cloning its UI or feature set. Orca is oriented around developers and coding workspaces; Token Police should provide analogous AI-management visibility without demanding knowledge of terminals, Git worktrees or coding-specific infrastructure. See [Orca product documentation](https://orca.dev/docs) and [usage documentation](https://orca.dev/docs/agents/usage-tracking).

The near-term product remains *AI Usage Analytics*: understand AI consumption and usage behavior across providers. Dispatch and Cross-check support existing multi-AI workflows; new orchestration and advanced task-management features are not required for v1.9.0 and must not compete with core monitoring/analytics reliability. Design for natural language, clear explanations and low setup friction. Product/agent/workspace expansion is a research direction, not an already delivered capability.

### 7.1 Browser extension, account-level observation, cross-device coverage

The extension observes the provider's signed-in account quota/usage display rather than logging all activity on the browser or inspecting users' desktop/mobile applications. For usage that actually shares the same account, workspace and allowance, requests originating from a desktop app, phone, CLI/IDE, or cloud-delegated task can change the same observed meter. Provider surface and plan differences must be verified, not assumed:

- [Claude usage limits](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work) explicitly describe shared account limits across Claude surfaces, with exceptions such as proactive Duet work affecting weekly rather than five-hour quota.
- [Codex usage with ChatGPT plans](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) describes plan-dependent shared allowance and separate API-key billing. Quota/account/workspace differences and reporting latency must be tested.
- Other providers: record verified source, plan, scope, coverage and refresh lag in P0-03/P1-01 capability matrix. Do not generalize the above evidence to all providers.
- Label account observations as aggregate usage, not device attribution. A delta is not a precise per-request token count, device event, active human time or proof of which application generated it. Do not infer sources without additional authorized evidence.
- Current extension background collection requires a running browser, valid signed-in session and reachable provider; browser sleep/closure, outages, auth failures and machine shutdown are coverage gaps. A resident browser tab is not a hosted cloud service. No hosted sessions, credentials, desktop agents, cross-device identity service, or server-side collection are approved by this direction. Real hosted collection would need separate design/consent/security review.
- Acceptance: with owner-approved same-account desktop/CLI/mobile tests, take a baseline provider observation, perform a small normal task on the other surface, observe the account's reported change and refresh lag, and verify that only the actual observable quota pool changes. Test separate accounts/API usage where practical, no-change/rounding cases, stale/gap states and manual refresh. Label inconclusive evidence as such; do not consume substantial allowance or access other accounts without authorization. Keep test evidence anonymized. Add these cases to P0-03/P0-08/P1-01/P1-03.

### 7.2 Development coordination

Owner approved a stable shared roadmap (`docs/ROADMAP.md`) and mandatory read/update instructions in `AGENTS.md`. All planning, implementation, experiment evidence, and unresolved decisions must survive session handoffs; use the repository, not only chat history. The current docs PR is #95 and the quota foundation PR is #96. No formal code release, merge, or deployment is approved in this session; main automation remains a separate release/deployment gate.
