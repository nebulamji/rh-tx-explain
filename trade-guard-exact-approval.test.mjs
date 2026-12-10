// QHooks' sell plans ask for an approval of 2^128-1 (read live 12-10 for the City wallet), which the guard rightly refuses, so no token
// sell reached anyone. exactApproval writes the approval step as exactly the swap's own amountIn, decoded from the swap's calldata, to
// exactly the router the swap calls; anything else is left as QHooks sent it and the guard refuses it as before (box-build 12-10;
// shell's condition 3). Run: node --test trade-guard-exact-approval.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkQhooksPlan, exactApproval, QHOOKS_ROUTERS} from './trade-guard.mjs';
import {qhooksPlan, qhooksSwapPlan} from './qhooks-fixture.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', T = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const R = QHOOKS_ROUTERS[4663], MAX = (1n << 128n) - 1n, word = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => '0'.repeat(24) + a.slice(2).toLowerCase();
const sell = {chain: '4663', token: USDG, side: 'sell', amountIn: '5000000', trader: T};
const approveOf = (to, spender, amount, value = '0x0') => ({to, data: '0x095ea7b3' + aw(spender) + word(amount), value, chainId: '4663'});
// the live shape: QHooks' own sell, its first step approving 2^128-1 to the router (in the steps and in the batch)
const live = (over = {}) => { const p = qhooksPlan({...sell, side: 'sell'}), a = {...approveOf(USDG, R, MAX), ...over};
  return {...p, transactions: [a, p.transactions[1]], batch: {...p.batch, params: {...p.batch.params, calls: [{to: a.to, data: a.data, value: a.value}, p.batch.params.calls[1]]}}}; };
const amountOf = d => BigInt('0x' + d.slice(74));

test('the live shape: refused as QHooks sends it; written as exactly the trade amount, it passes the same guard, steps and batch alike', () => {
  assert.throws(() => checkQhooksPlan(live(), sell), /the approval is not exactly amountIn/);
  const p = exactApproval(live(), sell);
  assert.equal(amountOf(p.transactions[0].data), 5_000_000n); assert.equal('0x' + p.transactions[0].data.slice(34, 74), R); assert.equal(p.transactions[0].to, USDG);
  assert.equal(p.batch.params.calls[0].data, p.transactions[0].data, 'the batch carries the same step'); assert.deepEqual(p.transactions[1], live().transactions[1], 'the swap is untouched');
  assert.match(p.approval, /exactly the trade amount/);
  const c = checkQhooksPlan(p, sell); assert.equal(c.steps, 2); assert.equal(c.pays.amount, '5000000');
});
test('the amount is the swap\'s own, decoded from its calldata: a swap that spends more is still refused by the guard', () => {
  const p = live(), d = p.transactions[1].data, more = d.slice(0, 10 + 4 * 64) + word(9_000_000) + d.slice(10 + 5 * 64);
  const q = exactApproval({...p, transactions: [p.transactions[0], {...p.transactions[1], data: more}], batch: undefined}, sell);
  assert.equal(amountOf(q.transactions[0].data), 9_000_000n, 'the approval follows the swap, never QHooks\' amountIn field');
  assert.throws(() => checkQhooksPlan(q, sell), /the router call spends another amount/);
});
test('anything else is left as QHooks sent it, and the guard refuses it as before', () => {
  const other = '0x' + '77'.repeat(20);
  for (const [why, plan] of [['another spender', live(approveOf(USDG, other, MAX))], ['another token', live(approveOf(JAZZ, R, MAX))], ['less than the trade', live(approveOf(USDG, R, 4_999_999n))],
    ['native value on the approval', live(approveOf(USDG, R, MAX, '0x1'))], ['not an approve', live({data: '0x39509351' + aw(R) + word(MAX)})], ['extra bytes', live({data: approveOf(USDG, R, MAX).data + '00'})]]) {
    const p = {...plan, batch: undefined}; assert.deepEqual(exactApproval(p, sell), p, why); assert.throws(() => checkQhooksPlan(p, sell), Error, why); }
  const one = qhooksPlan({...sell, side: 'sell', approve: false}); assert.equal(exactApproval(one, sell), one, 'one step: nothing to write');
  const three = live(); three.transactions = [three.transactions[0], three.transactions[0], three.transactions[1]]; assert.equal(exactApproval(three, sell), three, 'three steps: left alone');
  const tail = live(); tail.transactions = [tail.transactions[0], tail.transactions[1], tail.transactions[1]]; tail.batch = undefined;
  assert.equal(exactApproval(tail, sell), tail, 'approve, swap and one more: never cut down to two steps'); assert.throws(() => checkQhooksPlan(tail, sell), /unexpected steps/);
  const elsewhere = live(); elsewhere.transactions = [elsewhere.transactions[0], {...elsewhere.transactions[1], to: '0x' + '66'.repeat(20)}]; assert.equal(exactApproval(elsewhere, sell), elsewhere, 'a swap not to the router');
  for (const bad of [null, {}, {transactions: 'x'}]) assert.equal(exactApproval(bad, sell), bad);
  assert.equal(exactApproval(live(), {...sell, chain: '99901'}).transactions[0].data, live().transactions[0].data, 'a chain with no known router: left alone');
});
test('a buy paid in ETH has no approval and is untouched; an exact approval already is kept as it is', () => {
  const b = qhooksPlan({chain: '4663', token: JAZZ, side: 'buy', amountIn: '100000000000000', trader: T}); assert.equal(exactApproval(b, {chain: '4663', token: JAZZ, side: 'buy', amountIn: '100000000000000', trader: T}), b);
  const ok = qhooksPlan({...sell, side: 'sell'}), p = exactApproval(ok, sell); assert.equal(p.transactions[0].data, ok.transactions[0].data); assert.equal(checkQhooksPlan(p, sell).steps, 2);
});
