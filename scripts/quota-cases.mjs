import assert from 'node:assert/strict';

// Exercise real card markup and the common recommendation path. Inputs are
// account observations; they deliberately contain no device or user identity.
export function checkQuotaCards(ctx) {
  const at = Date.now();
  const week = percent_left => ({ label: 'Weekly', percent_left, resets_text: 'in 4 days' });
  const short = percent_left => ({ label: '5-hour limit', percent_left, resets_text: 'in 3 hours' });
  const row = (...limits) => ({ id: 'codex', scraped_at: at, limits });
  const render = (a, h = []) => ctx.card(a.id, a, h, false);
  for (const [name, a, pct, reset] of [
    ['Q01', row(week(82), short(12)), 12, '3h'],
    ['Q02', row(short(95), week(24)), 24, '4d'],
    ['Q03', row(week(0)), 0, '4d'],
    ['Q04', row(week(67)), 67, '4d'],
    ['Q08a', row(week(55), short(55)), 55, '3h'],
    ['Q08b', row(short(55), week(55)), 55, '3h'],
  ]) {
    const card = render(a);
    assert(card.includes(`>${pct}%</b>`) && card.includes(`class="r">reset in ${reset}<`), name + ' same-window reset');
    assert.equal(ctx.leftoverOf({ id: 'codex' }, { codex: a }), pct, name + ' recommendation');
    assert.equal(card.split('class="barwrap secondary"').length, a.limits.length, name + ' secondary count');
  }
  const independent = { label: 'Other Models', percent_left: 8 };
  const cur = { id: 'cursor', scraped_at: at, limits: [independent, { label: 'Cursor Models', percent_left: 56 }] };
  assert(ctx.quotaRemaining(cur) === 56 && render(cur).includes('Separate pool'), 'Q05 independent Cursor DOM row');
  cur.limits.pop();
  assert(ctx.quotaRemaining(cur) === null && !render(cur).includes('>8%</b>'), 'Q05 independent-only');
  const three = row(week(75), { label: 'Daily', scope: 'eligible', percent_left: 20 }, short(50));
  assert(render(three).includes('>20%</b>') && render(three).includes('75% left') && render(three).includes('50% left'), 'Q06 three real windows');
  for (const n of [null, undefined, -1, NaN, '40', 101, Infinity]) {
    const a = row(week(n));
    assert.equal(ctx.quotaRemaining(a), null, 'Q07 unavailable ' + n);
    assert.doesNotMatch(render(a), /NaN%|null%|>\d+%<\/b>/);
  }
  assert.match(render({ ...row(), tokens: { total: 0 } }), />0<\/b><span>TOKENS/, 'Q07 preserve raw zero');
  const unknown = { label: 'Mystery', percent_left: 1 };
  const partial = row(unknown, week(67));
  assert(ctx.quotaRemaining(row(unknown)) === null && ctx.quotaRemaining(partial) === 67 &&
    render(partial).includes('Scope unknown') && render(partial).includes('Some limits are unknown'), 'Q09 mixed coverage');
  const snapshot = row(week(40));
  assert.equal(ctx.quotaRemaining({ ...snapshot, scraped_at: at - 3 * 3600000 }), null, 'Q09 stale');
  assert.equal(ctx.quotaRemaining(row({ ...week(55), resets_at: at - 1 })), null, 'Q09 passed reset');
  const uncertain = row(week(90), { ...short(0), resets_at: at - 1 });
  assert.match(render(uncertain), /Some limits are unknown/);
  for (const a of [uncertain, row(week(90), short(null)), { ...snapshot, incomplete: true }]) {
    assert.equal(ctx.pickAutoDispatch('code', { codex: a }), null, 'unconfirmed known constraint blocks Auto');
    assert.equal(ctx.pickCrosscheckReviewer({ codex: a }, { kind: 'code' }), null, 'unconfirmed known constraint blocks review recommendation');
  }
  assert.equal(ctx.quotaRemaining({ ...snapshot, quota_interval: 240, scraped_at: at - 121 * 60000 }), 40, 'allow 4h cadence within grace');
  assert.equal(ctx.quotaRemaining({ ...snapshot, quota_interval: 240, scraped_at: at - 306 * 60000 }), null, '4h cadence beyond grace');
  assert.equal(ctx.quotaRemaining(row({ ...week(55), scope: 'eligible', rev: 2 })), null, 'revision mismatch overrides eligibility');
  const res = { agents: { codex: snapshot }, latestAttempts: { codex: { attempted_at: at + 1, status: 'failed' } } };
  assert.equal(ctx.quotaRemaining(ctx.quotaMapForView(res).codex), null, 'Q09 failed read is not actionable');
  assert(!ctx.quotaMapForView({ ...res, analyticsCtl: { seg: { codex: 1 } } }).codex, 'Q09 account boundary');
  const legacy = [5, 3, 1].map(h => ({ id: 'codex', t: at - h * 3600000, pct: 50 + h }));
  const h5 = legacy.map(h => ({ ...h, key: 'five_hour', seg: 1, rev: 1 }));
  const fast = { ...row(week(75), short(20)), seg: 1 };
  assert(render(snapshot, legacy).includes('class="spark"') && !render(fast, legacy).includes('class="spark"'), 'Q10 legacy weekly only');
  assert(render(fast, h5).includes('class="spark"') && !render(fast, h5.map(h => ({ ...h, rev: 2 }))).includes('class="spark"') &&
    !render({ ...fast, seg: 2 }, h5).includes('class="spark"'), 'Q10 segment and revision isolation');
  console.log('ok  Q01–Q10 rendered windows, freshness, recommendations and history isolation');
}
