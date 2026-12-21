# P1-01 / P1-02 collection lab — research matrix and offline prototype

**2026-12-21 · Draft-tested, synthetic only.** Branch `cursor/collection-lab-db9c` (worktree from `origin/pr95` @ `b13546f`). Parent design: [2026-12-21 product design §4](2026-12-21-ui-quota-collection-roadmap.md#4-collection-evolution-experiment-not-release-blocker).

Nothing here was run against a real provider, account, browser session or network. No extension file, manifest, permission or shipping behaviour changed. Every result below is a model of scheduling behaviour on fake tabs and synthetic data; it is **not** pilot evidence and does not replace P1-03.

## Where the code lives

`scripts/experiments/collection-lab/` (excluded from `web-ext build`, which ignores `scripts/` and `docs/`; not part of `npm test`):

| File | Role |
|---|---|
| `capability-matrix.mjs` | P1-01 matrix as data: sources, windows/scope, refresh, cross-device expectation + caveat, limits, policy, data allowlist and forbidden data; `validateMatrix()` refuses `live-pilot` claims |
| `whitelist.mjs` | Observation allowlist; drops unknown fields, rejects secret/identifier-like values and URLs, never clamps or invents a percentage; aggregate export |
| `collector.mjs` | P1-02 resident/transient state machine with injected clock/tabs/source/storage |
| `metrics.mjs` | Coverage, success rate (eligible awake+online), changed vs equal samples, success intervals, page loads, requests, stop rules, mode comparison |
| `fake-env.mjs` | Fake clock, tabs (discard/freeze/user-close), session/local storage, scripted source, store |
| `simulate.mjs` | Seeded 48 h comparison of the three P1-03 arms; prints a "SYNTHETIC MODEL" report |
| `collection-lab-test.mjs` | 37 `node:test` cases: lifecycle, failure/backoff, metrics, privacy, matrix, packaging |

Run: `node --test scripts/experiments/collection-lab/collection-lab-test.mjs` and `node scripts/experiments/collection-lab/simulate.mjs [--json] [--seed N]`.

## P1-01 research matrix (Cursor and Grok first)

Verification level for every row: **code-reading** of this repo's adapters (content.js, parse.js, grok-rest-tap.js, background.js). No live observation.

| Provider / page | Source used today | Windows (scope) | Refresh / freshness | Cross-device visibility | Main limits |
|---|---|---|---|---|---|
| Cursor `cursor.com/dashboard/spending` (also serves Grok Bot) | Site-internal JSON: `POST /api/dashboard/get-current-period-usage`, `get-plan-info`, `get-sand-usage-status`; `GET /api/usage-summary` fallback; DOM fallback | `cursor-models` (eligible default), `other-models` (independent; constraint on default activity unverified), `grok-bot-weekly` (independent product) | No provider "updated at" field is parsed, so source lag cannot be measured directly. content.js is one-shot: a resident tab must actively re-read; leaving it open does not refresh data | Expected account-level (IDE/CLI/cloud use on the same account moves the meter). Unverified per plan/team; BYO API keys and team pools may not appear. No device attribution | Undocumented endpoints may change; requires existing signed-in session; heavy SPA freezes in background; rate limits unknown |
| Grok `grok.com/?_s=usage` | Learned request (`grokApiMap`) matched against DOM, replayed with credentials; DOM dialog fallback | `supergrok-weekly` (eligible) + category breakdown | Not exposed; dialog renders on open; replay fails closed on shape mismatch | Presented as an account weekly limit; which surfaces (web, mobile, X) count is unverified | Learned request drifts; heavy SPA; rate limits unknown |

Data allowlist (only fields that may leave a read): `agentId, windowKey, pctLeft, unit, resetAt, resetPrecision, observedAt, providerUpdatedAt, source, trigger, mode, intervalMin, definitionRev, tzOffsetMin`. Forbidden: cookies/session/auth/CSRF tokens, headers, raw HTTP payloads, account email/name/ids/team/billing identifiers, page text/DOM/screenshots, conversation content, full URLs beyond the registered usage page, spend amounts unless separately approved.

Policy for any pilot: same-origin, read-only usage requests the provider page already makes; no new hosts or permissions; stop on 401/403/login challenge; stop after repeated 429 and honour Retry-After; check each provider's terms before raising frequency.

## P1-02 prototype behaviour (tested on fakes)

- Disabled unless `optIn: true`; never opens tabs or reads otherwise.
- Tabs always created inactive (focus-steal counter must stay 0); lab tabs carry a `cawlab=<provider>` URL marker; at most `maxOwnedTabs` (2) open; over-cap providers fall back to Standard.
- Transient: open → read → close each cycle. Resident: one reused tab per provider; discarded tab reloaded once; a still-frozen tab is a `frozen` failure, never data.
- Single flight per provider; overlapping wake-ups log `skip in_flight`. Cursor and Grok Bot share one read.
- Pause/stop: closes owned tabs, discards any in-flight result, no reads afterwards. A user-closed resident tab sets `user_closed` and is not reopened until explicit resume. Pause/block intent persists across restart.
- Restart: adopts only tabs the session book still owns (resident, running); closes other lab-marked orphans; leaves unmarked user tabs alone; never opens tabs during recovery. Lost session (browser restart) closes all lab tabs and does not auto-run.
- Failures: exponential backoff 2/4/8/16 min (cap 60); 429 waits max(Retry-After, backoff) and blocks on the 2nd consecutive 429; 401/403/login block immediately with no retry or login attempt; 4 consecutive temporary failures fall back to Standard 60 m.
- Sleep: a late wake-up is logged as a `gap` with missed-interval count and one deferred catch-up read (no burst, not a failure). Offline windows are skipped and excluded from success rate.

## Synthetic 48 h model output (seed 20261221)

Scenario: 7 h sleep, 30 min offline, one Cursor 429 (Retry-After 20 m), one Grok resident-tab discard, two Grok temporary failures. Truth = random step decreases during local 09:00–24:00.

| Arm | Settled reads | OK rate | True changes detected | Detection lag median / p95 | Page loads | Requests | Peak tabs | Focus steals |
|---|---|---|---|---|---|---|---|---|
| Standard 60 m transient | 83 | 0.964 | 105 / 133 | 21.7 / 51.5 min | 83 | 83 | 2 | 0 |
| 15 m transient | 306 | 0.990 | 133 / 133 | 10.1 / 17.7 min | 306 | 306 | 2 | 0 |
| 15 m resident | 306 | 0.990 | 133 / 133 | 10.1 / 17.7 min | 3 | 306 | 2 | 0 |

Interpretation, limited to the model: at equal interval, residency cannot improve freshness because the read cadence, not tab lifetime, bounds detection (content.js does not stream). Its only modelled gain is far fewer page loads; whether that saves real CPU/RAM/network, or costs more through a long-lived heavy SPA, is unknown offline (`cpu/ram/battery = null`). The comparator therefore returns `resident-candidate-cost-only (needs real CPU/RAM evidence)`. The 60 m arm misses intermediate states the 15 m arms observe; that is a cadence effect, not evidence that providers refresh that fast.

## Limitations and open questions for P1-03

- No provider source freshness was measured: neither Cursor nor Grok exposes a parsed "updated at", and real refresh lag can only be observed in an owner-approved pilot.
- Fake tabs model discard/freeze as binary flags; real Chrome freezing, Memory Saver, and MV3 worker death timing are not reproduced. The collector is not wired to `chrome.alarms`/`chrome.tabs`; an integration spike would need review for permissions (none new expected).
- Rate limits, terms-of-service tolerance for 15 m (or 5 m) reads, and CPU/RAM/battery cost are unknown.
- Cross-device rows are expectations from product wording, not verified behaviour.
- Thresholds (95 % success, 2 tabs, 2× 429 stop, 4 failures → Standard) are design proposals encoded as defaults, to be revisited with baseline data.

Next: owner decision on running P1-03 (consent, accounts, providers, duration) and on whether an extension integration spike of this collector is in scope; until then nothing here ships.
