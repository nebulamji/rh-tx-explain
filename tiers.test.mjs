import test from 'node:test';
import assert from 'node:assert/strict';
import {TIERS, holdFor, tierOf} from './tiers.mjs';
const J = n => (BigInt(n) * 10n ** 18n).toString();

test('tiers are fixed whole-token amounts: Member 100K, Player 1M, Bandleader 10M, Headliner 30M', () => {
  assert.deepEqual(TIERS.map(t => [t.name, t.min]), [['Member', 100000], ['Player', 1000000], ['Bandleader', 10000000], ['Headliner', 30000000]]);
  assert.equal(tierOf(J(99999)).level, 0);
  assert.equal(tierOf(J(100000)).name, 'Member');
  assert.equal(tierOf(J(1000000)).name, 'Player');
  assert.equal(tierOf(J(29999999)).name, 'Bandleader');
  assert.equal(tierOf(J(30000000)).name, 'Headliner');
  assert.equal(tierOf('not a number').level, 0);
});

test('Cat ownership adds exactly one tier, capped at Headliner', () => {
  for (const [standing, level, name, baseLevel] of [
    [0, 1, 'Member', 0], [99_999, 1, 'Member', 0], [100_000, 2, 'Player', 1],
    [1_000_000, 3, 'Bandleader', 2], [10_000_000, 4, 'Headliner', 3], [30_000_000, 4, 'Headliner', 4],
  ]) {
    const tier = tierOf(J(standing), {cat: true});
    assert.deepEqual([tier.level, tier.name, tier.baseLevel, tier.cat], [level, name, baseLevel, true]);
  }
  assert.deepEqual([tierOf(J(0)).baseLevel, tierOf(J(0)).cat], [0, false]);
  assert.deepEqual([holdFor(2, true), holdFor(4, true), holdFor(1, true), holdFor(4, false)], [100_000, 10_000_000, 0, 30_000_000]);
});

test('the leaderboard scores the unbumped tier plus its existing Cat multiplier', async () => {
  const {effectiveTier, tierMultiplier} = await import('./jazz-burns.mjs');
  const tier = effectiveTier(J(100_000), J(0));
  assert.equal(tier.name, 'Member');
  assert.equal(tierMultiplier(tier.level, true), 1.2);
});
