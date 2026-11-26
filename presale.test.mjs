import test from 'node:test';
import assert from 'node:assert/strict';
import {presaleList, presaleRow, PRESALE_CAP, INFRA_WALLETS} from './presale.mjs';
const now = Date.parse('2026-11-25T00:00:00Z'), h = (addr, hoursAgo, above = true) => ({address: addr, aboveMinimum: above, aboveMinimumSince: above ? new Date(now - hoursAgo * 3600e3).toISOString() : null});
const A = i => '0x' + i.toString(16).padStart(40, '0');
test('first holders by holding age make the presale; 24h hold; project wallets never take a slot', () => {
  const r = {block: 1, minimum: 100000, rows: [h(A(1), 50), h(A(2), 30), h(A(3), 2), h(A(4), 0, false), h('0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', 999)]};
  const p = presaleList(r, {clock: () => now});
  assert.deepEqual(p.list.map(x => [x.rank, x.address]), [[1, A(1)], [2, A(2)]]);
  assert.equal(p.qualified, 2); assert.equal(p.slotsLeft, PRESALE_CAP - 2); assert.equal(p.pending, 1);
  assert.equal(presaleRow(p, A(3)).status, 'qualifies-after-24h'); assert.equal(presaleRow(p, A(4)).status, 'not-holding-the-minimum');
  assert.equal(presaleRow(p, '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906').status, 'project-wallet');
  assert.equal(presaleRow(p, A(2)).rank, 2);
});
test('the list stops at the cap', () => {
  const rows = Array.from({length: PRESALE_CAP + 20}, (_, i) => h(A(i + 10), 100 + i));
  const p = presaleList({block: 1, minimum: 100000, rows}, {clock: () => now});
  assert.equal(p.list.length, PRESALE_CAP); assert.equal(p.slotsLeft, 0);
  assert.equal(presaleRow(p, A(10)).status, 'past-the-cap', 'the most recent of 370 is past the cap'); assert.equal(p.waitlisted, 20);
});
test('infrastructure contracts (v4 PoolManager, Pons locker/curve, burn) never take a slot', () => {
  const pm = '0x8366a39cc670b4001a1121b8f6a443a643e40951', locker = '0x267444d099b10fb5ed7c3cc7b7c767adca574952';
  const r = {block: 1, minimum: 100000, rows: [h(pm, 80), h(A(1), 50), h(locker.toUpperCase().replace('0X', '0x'), 40), h(A(2), 30)]};
  const p = presaleList(r, {clock: () => now});
  assert.deepEqual(p.list.map(x => [x.rank, x.address]), [[1, A(1)], [2, A(2)]]);
  assert.equal(p.qualified, 2);
  assert.equal(presaleRow(p, pm).status, 'infrastructure'); assert.equal(presaleRow(p, locker).status, 'infrastructure');
  assert.ok(INFRA_WALLETS.has('0xe33e9e479df8802cb0866d5d05258bec4cf62948'), 'the Pons V2 launcher is infrastructure');
});
