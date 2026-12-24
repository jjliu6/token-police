// Unified Quota Contract (Single Source of Truth)
// Shared by background.js (importScripts), popup.html (<script>), float.js (content_scripts),
// router-core.js, and Node tests. Pure functions, zero Chrome I/O.
//
// Rules enforced across panel cards, floating badge, chips, notifications, and router:
// - Q01: Tightest applicable default window wins; stable tie-break by permanent limitKey.
//        Ring, label, reset, trend, and timestamp all come from that same selected window.
// - Q02: Additional real windows stay visible (3rd+ collapsible); never fabricate missing windows.
// - Q03: Independent pools (e.g. Cursor Other Models) are separated; never pull down main ring.
// - Q04: Remaining vs used semantics stay explicit; raw units (credits/tokens) stay raw.
// - Q05: True 0%, unknown, partial, failed, stale, and last-known readings are distinct states.
// - Q06: Source decimals are preserved (0.1% != 0%, 99.9% != 100%); logic uses raw values;
//        one canonical formatter (formatQuotaPct) serves every surface.
// - Q07: Displayability is separated from live recommendation eligibility (`eligibleForAuto`).
//        Cached/failed/partial/stale rows still render honestly but NEVER win `best` or Auto.

const QUOTA_CORE_STALE_MIN_MS = 2 * 3600000;
const QUOTA_CORE_CACHE_24H_MS = 24 * 3600000;

function formatQuotaPct(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return '—';
  if (value === 0) return '0%';
  if (value === 100) return '100%';
  if (value > 0 && value < 0.1) return '<0.1%';
  if (value > 99.9 && value < 100) return '>99.9%';
  const rounded = Math.round(value * 100) / 100;
  return `${Number(rounded.toFixed(2))}%`;
}

function quotaTone(value, state) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'muted';
  if (state && state !== 'live' && state !== 'partial') return 'muted';
  if (value < 15) return 'bad';
  if (value < 40) return 'warn';
  return 'mint';
}

function quotaToneColor(value, state) {
  const tone = quotaTone(value, state);
  if (tone === 'bad') return '#f07a7a';
  if (tone === 'warn') return '#e7b85a';
  if (tone === 'mint') return '#6ee0b8';
  return '#8e98a8';
}

function quotaValidPct(v) {
  if (typeof analyticsValidPct === 'function') return analyticsValidPct(v);
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
}

function quotaLimitKey(agentId, label) {
  if (typeof analyticsLimitKey === 'function') return analyticsLimitKey(agentId, label);
  const s = String(label == null ? '' : label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return s || 'unnamed';
}

function quotaWindowDef(agentId, key) {
  if (typeof analyticsWindowDef === 'function') return analyticsWindowDef(agentId, key);
  return null;
}

function quotaClassifyScope(agentId, limit) {
  if (!limit || typeof limit !== 'object') return 'unknown';
  const key = quotaLimitKey(agentId, limit.label);
  const def = quotaWindowDef(agentId, key);
  if (limit.pool === 'alt' || (def && def.scope === 'independent') || limit.scope === 'independent') {
    return 'independent';
  }
  if ((limit.scope && limit.scope !== 'eligible' && limit.scope !== 'default') ||
      (limit.pool && limit.pool !== 'main') ||
      (def && limit.rev != null && limit.rev !== def.rev)) {
    return 'unknown';
  }
  if (typeof analyticsIsDefaultScope === 'function') {
    if (analyticsIsDefaultScope(agentId, limit)) return 'eligible';
    if (!def && key && (limit.scope === 'eligible' || limit.scope === 'default')) return 'eligible';
    return 'unknown';
  }
  return limit.pool === 'alt' ? 'independent' : 'eligible';
}

function quotaResolveResetAt(limit, at) {
  if (!limit || typeof limit !== 'object') return null;
  if (Number.isFinite(limit.resets_at)) return limit.resets_at;
  if (typeof analyticsParseReset === 'function') {
    const parsed = analyticsParseReset(limit.resets_text, at);
    return parsed ? parsed.at : null;
  }
  return null;
}

function quotaMaxAgeMs(row) {
  const gap = typeof analyticsGapLimit === 'function' ? analyticsGapLimit(row && row.quota_interval) : QUOTA_CORE_STALE_MIN_MS;
  return Math.max(QUOTA_CORE_STALE_MIN_MS, gap);
}

// Evaluate one stored product row + latest attempt into the unified quota contract.
// Pure and non-mutating: never sorts or alters row.limits in place.
function evaluateQuotaCard(agentMeta, row, attempt, now) {
  const tNow = now == null ? Date.now() : now;
  const id = (agentMeta && agentMeta.id) || (row && row.id) || '';
  const name = (agentMeta && agentMeta.name) || (row && row.name) || id;
  const color = (agentMeta && agentMeta.color) || (row && row.color) || '#6ee0b8';
  const plan = (row && row.plan) || null;
  const at = row ? (row.quota_at != null ? row.quota_at : row.scraped_at) : null;
  const hasAt = Number.isFinite(at);
  const limits = row && Array.isArray(row.limits) ? row.limits.filter((l) => l && typeof l === 'object') : [];

  const attemptFailed = !!(attempt && attempt.status === 'failed' && (!hasAt || attempt.attempted_at >= at));
  const attemptMissing = !!(attempt && attempt.status === 'missing' && (!hasAt || attempt.attempted_at >= at));
  const failed = !!(row && row.failed) || attemptFailed;
  const missing = attemptMissing && !limits.length;

  const annotated = limits.map((limit, index) => {
    const key = quotaLimitKey(id, limit.label);
    const def = quotaWindowDef(id, key);
    const scope = quotaClassifyScope(id, limit);
    const valid = quotaValidPct(limit.percent_left);
    const resetAt = hasAt ? quotaResolveResetAt(limit, at) : null;
    const expired = resetAt != null && resetAt <= tNow;
    const isSnapshot = !!(id === 'gemini' && key === 'current');
    return {
      limit,
      index,
      key,
      def,
      scope,
      valid,
      pct: valid ? limit.percent_left : null,
      resetAt,
      expired,
      isSnapshot,
    };
  });

  const eligibleAll = annotated.filter((x) => x.scope === 'eligible');
  const eligibleValid = eligibleAll
    .filter((x) => x.valid)
    .slice()
    .sort((a, b) => a.key.localeCompare(b.key) || a.index - b.index);

  const pickTightest = (list) => {
    let best = null;
    for (const item of list) {
      if (best === null || item.pct < best.pct) best = item;
    }
    return best;
  };

  const current = pickTightest(eligibleValid.filter((x) => !x.expired));
  const selectedItem = current || pickTightest(eligibleValid);

  const blocked = !!(row && row.incomplete) || eligibleAll.some((x) => !x.valid || x.expired);
  const hasUnverifiedUnknown = annotated.some((x) => x.scope === 'unknown' && !x.isSnapshot);
  const hasSnapshot = annotated.some((x) => x.isSnapshot);

  const maxAge = quotaMaxAgeMs(row);
  const stale = !hasAt || at > tNow + 300000 || (tNow - at > maxAge) || (!current && !!selectedItem);
  const cached24h = hasAt && (tNow - at > QUOTA_CORE_CACHE_24H_MS);

  let state = 'no_data';
  if (missing) {
    state = 'missing';
  } else if (failed) {
    state = 'failed';
  } else if (!row) {
    state = 'no_data';
  } else if (!selectedItem) {
    state = 'unknown';
  } else if (stale) {
    state = 'stale';
  } else if (blocked) {
    state = 'partial';
  } else {
    state = 'live';
  }

  const rawPct = selectedItem ? selectedItem.pct : null;
  const displayPct = formatQuotaPct(rawPct);
  const eligibleForAuto = state === 'live' && rawPct != null && rawPct > 0;
  const live = state === 'live' && rawPct != null;
  const lastKnown = !!(selectedItem && (state === 'failed' || state === 'stale'));

  const secondaryApplicable = annotated
    .filter((x) => x.scope === 'eligible' && x !== selectedItem)
    .map((x) => ({
      key: x.key,
      label: x.limit.label,
      pct: x.pct,
      displayPct: formatQuotaPct(x.pct),
      resets_text: x.limit.resets_text || null,
      resetAt: x.resetAt,
      expired: x.expired,
      scope: 'eligible',
    }));

  const independent = annotated
    .filter((x) => x.scope === 'independent')
    .map((x) => ({
      key: x.key,
      label: x.limit.label,
      pct: x.pct,
      displayPct: formatQuotaPct(x.pct),
      resets_text: x.limit.resets_text || null,
      resetAt: x.resetAt,
      expired: x.expired,
      scope: 'independent',
    }));

  const unknownWindows = annotated
    .filter((x) => x.scope === 'unknown')
    .map((x) => ({
      key: x.key,
      label: x.limit.label,
      pct: x.pct,
      displayPct: formatQuotaPct(x.pct),
      resets_text: x.limit.resets_text || null,
      resetAt: x.resetAt,
      expired: x.expired,
      scope: 'unknown',
      isSnapshot: x.isSnapshot,
    }));

  const reason = (attempt && attempt.status !== 'success' && attempt.reason)
    ? attempt.reason
    : (state === 'partial' && row && row.incomplete ? 'incomplete_limits'
      : state === 'stale' ? 'stale_reading'
      : state === 'missing' ? 'section_missing'
      : null);

  return {
    id,
    name,
    color,
    plan,
    state,
    live,
    stale,
    cached24h,
    failed,
    missing,
    partial: blocked || hasUnverifiedUnknown,
    incomplete: !!(row && row.incomplete),
    hasSnapshot,
    lastKnown,
    eligibleForAuto,
    rawPct,
    displayPct,
    tone: quotaTone(rawPct, state),
    toneColor: quotaToneColor(rawPct, state),
    at: hasAt ? at : null,
    attemptAt: attempt ? attempt.attempted_at : null,
    reason,
    selected: selectedItem ? selectedItem.limit : null,
    selectedKey: selectedItem ? selectedItem.key : null,
    selectedResetAt: selectedItem ? selectedItem.resetAt : null,
    selectedResetText: selectedItem ? (selectedItem.limit.resets_text || null) : null,
    secondaryApplicable,
    independent,
    unknownWindows,
    allSecondary: secondaryApplicable.concat(independent, unknownWindows),
    breakdown: (row && Array.isArray(row.breakdown)) ? row.breakdown.slice() : [],
    credits: row && row.credits != null ? String(row.credits) : null,
    tokens: row && row.tokens ? row.tokens : null,
    row: row || null,
    best: false,
  };
}

// Rank evaluated quota cards to mark `best` ONLY among live, non-failed,
// non-partial, non-stale, positive-quota cards (and only when >= 2 such cards exist).
function rankQuotaCards(cards) {
  const list = (cards || []).map((c) => Object.assign({}, c, { best: false }));
  const eligible = list.filter((c) => c.eligibleForAuto && c.rawPct != null && c.rawPct > 0);
  if (eligible.length < 2) return list;
  let maxPct = -1;
  for (const c of eligible) {
    if (c.rawPct > maxPct) maxPct = c.rawPct;
  }
  const winners = eligible.filter((c) => c.rawPct === maxPct);
  if (winners.length === 1) winners[0].best = true;
  return list;
}
