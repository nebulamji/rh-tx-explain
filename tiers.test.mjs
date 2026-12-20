import test from 'node:test';
import assert from 'node:assert/strict';
import {TIERS, holdFor, tierOf, tierName, tierByName} from './tiers.mjs';
const J = n => (BigInt(n) * 10n ** 18n).toString();

test('tiers are fixed whole-token amounts: Member 100K, Partner 1M, Major 10M, Prime 30M', () => {
  assert.deepEqual(TIERS.map(t => [t.name, t.min]), [['Member', 100000], ['Partner', 1000000], ['Major', 10000000], ['Prime', 30000000]]);
  assert.equal(tierOf(J(99999)).level, 0);
  assert.equal(tierOf(J(100000)).name, 'Member');
  assert.equal(tierOf(J(1000000)).name, 'Partner');
  assert.equal(tierOf(J(29999999)).name, 'Major');
  assert.equal(tierOf(J(30000000)).name, 'Prime');
  assert.equal(tierOf('not a number').level, 0);
});

test('Cat ownership adds exactly one tier, capped at Prime', () => {
  for (const [standing, level, name, baseLevel] of [
    [0, 1, 'Member', 0], [99_999, 1, 'Member', 0], [100_000, 2, 'Partner', 1],
    [1_000_000, 3, 'Major', 2], [10_000_000, 4, 'Prime', 3], [30_000_000, 4, 'Prime', 4],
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

test('back-compat (12-20 rename): the old tier names still resolve, in any case, so stored rows and saved settings keep working', () => {
  assert.deepEqual(['Player', 'Bandleader', 'Headliner', 'headliner', 'BANDLEADER'].map(tierName), ['Partner', 'Major', 'Prime', 'Prime', 'Major']);
  assert.deepEqual(['Member', 'Partner', 'major', 'none', '', 'Open', undefined].map(tierName), ['Member', 'Partner', 'Major', 'none', '', 'Open', '']);
  assert.equal(tierByName('Bandleader').min, 10_000_000); assert.equal(tierByName('Headliner').level, 4); assert.equal(tierByName('player').name, 'Partner');
  assert.equal(tierByName('Prime').level, 4); assert.equal(tierByName('nope'), null); assert.equal(tierByName('none'), null);
  assert(!TIERS.some(t => /Player|Bandleader|Headliner/.test(t.name)), 'no music word is a tier name');
});
