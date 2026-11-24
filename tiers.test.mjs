import test from 'node:test';
import assert from 'node:assert/strict';
import {TIERS, tierOf} from './tiers.mjs';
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
