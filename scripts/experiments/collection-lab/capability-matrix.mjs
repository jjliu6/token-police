// P1-01 research matrix for Cursor and Grok collection (offline, static).
//
// Every entry is derived from reading this repository's existing adapters
// (content.js, parse.js, grok-rest-tap.js, background.js) and public
// documentation links. Nothing here was observed on a live account. Each
// claim carries `evidence` (where it comes from) and `verified` (what level
// of proof exists). P1-03 must upgrade `verified` with owner-approved,
// masked pilot evidence before any of these drives product behaviour.

export const VERIFICATION_LEVELS = Object.freeze([
  'code-reading',      // inferred from this repo's adapter source only
  'public-doc',        // stated in provider documentation
  'synthetic-test',    // exercised against fixtures in this lab
  'live-pilot',        // observed with consent in a real signed-in browser (P1-03)
]);

export const SOURCE_KINDS = Object.freeze([
  'site-internal-json', // JSON the provider's own page calls; undocumented, may change
  'learned-request',    // request learned by matching page JSON to DOM, then replayed
  'dom-text',           // rendered page text
  'official-api',       // documented public usage API (none known for these providers)
]);

export const STATUS_VALUES = Object.freeze([
  'ok', 'unsupported', 'logged_out', 'stale', 'frozen', 'disconnected',
  'failed', 'rate_limited', 'sleeping', 'paused', 'user_closed',
]);

// Fields an observation may carry out of a provider read. Anything else is
// dropped by whitelist.mjs before storage or export.
export const OBSERVATION_FIELDS = Object.freeze([
  'agentId', 'windowKey', 'pctLeft', 'unit', 'resetAt', 'resetPrecision',
  'observedAt', 'providerUpdatedAt', 'source', 'trigger', 'mode', 'intervalMin',
  'definitionRev', 'tzOffsetMin',
]);

export const FORBIDDEN_DATA = Object.freeze([
  'cookies / session ids / auth or csrf tokens',
  'request or response headers',
  'raw HTTP payloads (request bodies, full JSON responses)',
  'account email, name, user id, team or billing identifiers',
  'page text, DOM snapshots, screenshots',
  'conversation or prompt content',
  'full URLs with query strings beyond the registered usage page',
  'spend amounts or invoices unless separately approved',
]);

export const PROVIDERS = Object.freeze([
  {
    id: 'cursor',
    agents: ['cursor', 'grok-bot'],
    page: 'https://cursor.com/dashboard/spending',
    sharedPage: 'Cursor and Grok Bot quotas come from the same spending page; one tab or read serves both.',
    sources: [
      {
        kind: 'site-internal-json',
        what: 'POST /api/dashboard/get-current-period-usage, get-plan-info, get-sand-usage-status (cookie-authenticated, same-origin, redirect:manual)',
        evidence: 'content.js startCursorApi / cursorDashboardPost; parse.js parseCursorDashboard',
        verified: 'code-reading',
      },
      {
        kind: 'site-internal-json',
        what: 'GET /api/usage-summary fallback when the POST shape does not parse',
        evidence: 'content.js startCursorApi fallback',
        verified: 'code-reading',
      },
      {
        kind: 'dom-text',
        what: 'Spending page text as last resort; heavy SPA, often unpainted in background tabs',
        evidence: 'background.js header comment; agents.js foreground:true',
        verified: 'code-reading',
      },
    ],
    windows: [
      { agentId: 'cursor', windowKey: 'cursor-models', unit: 'percent', reset: 'billing-cycle end timestamp', scope: 'eligible (default model usage)' },
      { agentId: 'cursor', windowKey: 'other-models', unit: 'percent', reset: 'billing-cycle end timestamp', scope: 'independent (apiPercentUsed); unverified whether it constrains default activity' },
      { agentId: 'grok-bot', windowKey: 'grok-bot-weekly', unit: 'percent', reset: 'nextResetTimestampUtc', scope: 'independent product quota on Cursor account' },
    ],
    refresh: {
      providerUpdatedAt: 'not exposed in parsed fields; source lag cannot be measured directly',
      pageRefreshesItself: 'unknown — a resident tab must re-issue the read; leaving the page open does not refresh content.js (one-shot watcher)',
      expectedChangeGranularity: 'percent of billing-cycle usage; integer rounding likely',
      verified: 'code-reading',
    },
    crossDevice: {
      expectation: 'Account-level plan usage: IDE, CLI and cloud-agent use on the same Cursor account is expected to move the same meter.',
      caveat: 'Not verified per plan/team. Team pools, BYO API keys and separately billed usage may not appear. No device attribution.',
      verified: 'code-reading',
    },
    limits: [
      'Undocumented endpoints: shape and CSRF/origin rules can change without notice.',
      'Requires an existing signed-in browser session; no automatic login.',
      'Background tab may be frozen/discarded; DOM fallback needs paint.',
      'Rate limits unknown; pilot must stop on 429/403 and honour Retry-After.',
    ],
    policy: 'Read-only same-origin reads the page itself makes; no new hosts or permissions; check Cursor terms before raising frequency.',
  },
  {
    id: 'grok',
    agents: ['grok-build'],
    page: 'https://grok.com/?_s=usage',
    sharedPage: null,
    sources: [
      {
        kind: 'learned-request',
        what: 'Usage JSON request learned from the page (grokApiMap) when DOM and JSON agree, then replayed with credentials:include',
        evidence: 'grok-rest-tap.js; parse.js learnGrokApiMap/readGrokApiMap; content.js startGrokApi',
        verified: 'code-reading',
      },
      {
        kind: 'dom-text',
        what: 'Usage dialog text (Weekly SuperGrok Limit, category breakdown)',
        evidence: 'parse.js parseGrokUsage',
        verified: 'code-reading',
      },
    ],
    windows: [
      { agentId: 'grok-build', windowKey: 'supergrok-weekly', unit: 'percent', reset: 'parsed reset time (precision varies)', scope: 'eligible (SuperGrok weekly)' },
    ],
    refresh: {
      providerUpdatedAt: 'not exposed in learned map',
      pageRefreshesItself: 'unknown; dialog renders on open. Replay requires a valid learned map; map is invalidated on shape mismatch.',
      expectedChangeGranularity: 'percent used, category slices; rounding unknown',
      verified: 'code-reading',
    },
    crossDevice: {
      expectation: 'SuperGrok weekly limit is presented as an account limit; use from grok.com, mobile apps or X integration may share it.',
      caveat: 'Unverified which surfaces count toward this window; X-native Grok may be separate. No device attribution.',
      verified: 'code-reading',
    },
    limits: [
      'Learned request is site-internal and can drift; replay fails closed (no_map / unverified_map / shape_mismatch).',
      'Heavy SPA; background tabs often never paint the dialog.',
      'Rate limits unknown; stop on 429/403/login challenge.',
    ],
    policy: 'Replay only the verified usage request on grok.com; never widen the tap beyond grok.com usage pages; no new permissions.',
  },
]);

export function validateMatrix(matrix = PROVIDERS) {
  const problems = [];
  const seenAgents = new Set();
  for (const p of matrix) {
    if (!p.id || !p.page) problems.push(`provider missing id/page: ${JSON.stringify(p.id)}`);
    if (!/^https:\/\//.test(p.page || '')) problems.push(`${p.id}: page must be https`);
    if (!p.agents?.length) problems.push(`${p.id}: no agents`);
    for (const a of p.agents || []) {
      if (seenAgents.has(a)) problems.push(`${p.id}: agent ${a} listed under two providers`);
      seenAgents.add(a);
    }
    for (const s of p.sources || []) {
      if (!SOURCE_KINDS.includes(s.kind)) problems.push(`${p.id}: unknown source kind ${s.kind}`);
      if (!VERIFICATION_LEVELS.includes(s.verified)) problems.push(`${p.id}: unknown verification ${s.verified}`);
      if (!s.evidence) problems.push(`${p.id}: source without evidence`);
      if (s.verified === 'live-pilot') problems.push(`${p.id}: live-pilot evidence cannot be claimed by the offline lab`);
    }
    for (const w of p.windows || []) {
      if (!p.agents.includes(w.agentId)) problems.push(`${p.id}: window ${w.windowKey} for foreign agent ${w.agentId}`);
      if (!w.scope) problems.push(`${p.id}: window ${w.windowKey} without scope`);
    }
    if (!p.crossDevice?.caveat) problems.push(`${p.id}: cross-device claim without caveat`);
    if (p.crossDevice?.verified === 'live-pilot') problems.push(`${p.id}: cross-device cannot be live-verified offline`);
  }
  return problems;
}
