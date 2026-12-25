// tg-4d deep review §10.1: cat_self's payout-address cache is keyed to the Cat's live owner and Genesis ownership epoch,
// so after a sale (or a buyback) the previous holder's payTo is never served. Synthetic values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {legsCacheKey, legsCacheable, catSelfOwnership} from './worker.mjs';
const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bb'.repeat(20);
test('the legs cache key changes with the owner and with the epoch; no live read, no key', () => {
  const k = legsCacheKey('61', {owner: A, epoch: '3'});
  assert.equal(k, `https://cat-legs.cache/v2/61/${A}/3`);
  assert.notEqual(legsCacheKey('61', {owner: B, epoch: '3'}), k, 'a sale');
  assert.notEqual(legsCacheKey('61', {owner: A, epoch: '4'}), k, 'a buyback: same owner, new epoch');
  assert.equal(legsCacheKey('61', null), null);
});
test('legs are stored only when computed under the same hands as the live read', () => {
  const live = {owner: A, epoch: '3'};
  assert.equal(legsCacheable({holder: A.toUpperCase().replace('0X', '0x'), ownershipEpoch: '3', legs: []}, live), true);
  assert.equal(legsCacheable({holder: B, ownershipEpoch: '3'}, live), false, 'sold between the two reads');
  assert.equal(legsCacheable({holder: A, ownershipEpoch: '4'}, live), false);
  assert.equal(legsCacheable({error: 'x'}, live), false);
  assert.equal(legsCacheable({holder: A, ownershipEpoch: '3'}, null), false);
});

test('an unfinished payout read preserves the independent on-chain holder and epoch',()=>{
  const live = {owner:A, epoch:'3'};
  assert.deepEqual(catSelfOwnership({error:'payout addresses pending'},live),{holder:A,ownershipEpoch:'3',houseHeld:null});
  assert.deepEqual(catSelfOwnership({},null),{holder:null,ownershipEpoch:null,houseHeld:null});
  assert.deepEqual(catSelfOwnership({holder:B,ownershipEpoch:'4',houseHeld:false},live),{holder:B,ownershipEpoch:'4',houseHeld:false});
});
