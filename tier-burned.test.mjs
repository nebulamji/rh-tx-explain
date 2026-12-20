import test from 'node:test';
import assert from 'node:assert/strict';
import {standingOf} from './holder-entitlement.mjs';
import {holderPass} from './holder-pass.mjs';

test('holder proof standing: burned counts, malformed or lower standing never trusted', () => {
  assert.equal(standingOf({balance: '0', standing: '200000000000000000000000'}), '200000000000000000000000');
  assert.equal(standingOf({balance: '5', standing: '3'}), '5', 'standing below the holding is ignored');
  assert.equal(standingOf({balance: '5', standing: 'lots'}), '5', 'malformed standing is ignored');
  assert.equal(standingOf({balance: '5'}), '5', 'older proofs fall back to the holding');
});

test('holder pass: a wallet that burned 100K is a Member for good', () => {
  const p = holderPass({address: '0xa1', balance: 0, staked: 0, daysAboveMinimum: null}, {burned: 100_000});
  assert.equal(p.tier.name, 'Member'); assert.equal(p.tier.by, 'burned'); assert.equal(p.standing, 100_000);
  const q = holderPass({address: '0xa1', balance: 2_000_000, staked: 0, daysAboveMinimum: null}, {burned: 100_000});
  assert.equal(q.tier.name, 'Partner'); assert.equal(q.tier.by, 'holding + burned'); assert.equal(q.standing, 2_100_000);
  // KB 11-27: added, not compared. 60K held + 50K burned is a Member (the higher of the two never was); staked counts too.
  const r = holderPass({address: '0xa1', balance: 60_000, staked: 0, daysAboveMinimum: null}, {burned: 50_000});
  assert.equal(r.tier.name, 'Member'); assert.equal(r.standing, 110_000);
  const s = holderPass({address: '0xa1', balance: 70_000, staked: 30_000, daysAboveMinimum: null}, {burned: 30_000});
  assert.equal(s.tier.name, 'Member'); assert.equal(s.standing, 100_000); assert.equal(s.next.toNext, 900_000);
  const t = holderPass({address: '0xa1', balance: 150_000, staked: 0, daysAboveMinimum: null}, {burned: 0});
  assert.equal(t.tier.by, 'holding'); assert.equal(t.tier.name, 'Member');
});
