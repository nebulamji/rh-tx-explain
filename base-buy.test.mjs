import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jazzBuyFromBase, parseUSDC} from './base-buy.mjs';
// A real Relay quote (11-27, 5 USDC on Base -> $JAZZ on 4663, trader = recipient = the City wallet), saved as a fixture.
const Q = JSON.parse(readFileSync(new URL('./fixtures/relay-quote-base-usdc-jazz.json', import.meta.url)));
const T = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const fx = mut => async () => { const q = structuredClone(Q); mut?.(q); return new Response(JSON.stringify(q), {status: 200}); };
// the saved order stays open until its deadline; tests run an hour before it, whatever today's date
const clock = () => (Q.protocol.v2.orderData.output.deadline - 3600) * 1000;
const buy = (a, mut) => jazzBuyFromBase(a, {fetcher: fx(mut), clock});
test('a good Relay quote becomes an unsigned two-step Base plan', async () => {
  const r = await buy({trader: T, usdc: '5'});
  assert.equal(r.route, 'relay'); assert.equal(r.transactions.length, 2);
  assert.deepEqual(r.transactions.map(t => t.name), ['approve', 'deposit']);
  assert.equal(r.receive.chainId, 4663); assert.ok(BigInt(r.receive.minimum) > 0n);
  assert.equal(r.stepCount, 2); assert.equal(r.oneStep, false); assert.equal(r.orderId, Q.protocol.v2.orderId);
});
test('every tampered quote is refused', async () => {
  const cases = [
    q => { q.details.currencyOut.currency.address = '0x' + '1'.repeat(40); },
    q => { q.details.recipient = '0x' + '2'.repeat(40); },
    q => { q.steps[1].items[0].data.to = '0x' + '3'.repeat(40); },
    q => { const d = q.steps[0].items[0].data; d.data = d.data.slice(0, 74) + 'f'.repeat(64); },
    q => { q.steps[0].items[0].data.chainId = 1; },
    q => { delete q.details.currencyOut.minimumAmount; },
    q => { q.details.currencyIn.amount = '6000000'; },
    // the deposit itself: depositErc20(depositor, token, amount, id), no ETH, for the quoted order
    q => { const d = q.steps[1].items[0].data; d.data = d.data.slice(0, 34) + '9'.repeat(40) + d.data.slice(74); },
    q => { const d = q.steps[1].items[0].data; d.data = d.data.slice(0, 98) + '9'.repeat(40) + d.data.slice(138); },
    q => { const d = q.steps[1].items[0].data; d.data = d.data.slice(0, 138) + (6_000_000).toString(16).padStart(64, '0') + d.data.slice(202); },
    q => { const d = q.steps[1].items[0].data; d.data = d.data.slice(0, 202) + 'f'.repeat(64); },
    q => { const d = q.steps[1].items[0].data; d.data = '0x49290c1c' + d.data.slice(10); }, q => { q.steps[1].items[0].data.data += '00'; },
    q => { q.steps[1].items[0].data.value = '1'; },
    q => { q.steps.unshift(structuredClone(q.steps[0])); }, q => { q.steps[0].kind = 'signature'; },
    // the order behind it
    q => { q.protocol.v2.orderData.salt = '1'; }, q => { q.protocol.v2.orderData.output.payments[0].recipient = '0x' + '9'.repeat(40); },
    q => { q.protocol.v2.orderData.inputs[0].payment.amount = '6000000'; }, q => { delete q.protocol; }, q => { q.requestId = '0x' + 'e'.repeat(64); },
    q => { q.fees.app = {amount: '1', amountUsd: '0.01'}; },
  ];
  for (const [i, mut] of cases.entries()) await assert.rejects(buy({trader: T, usdc: '5'}, mut), /refused|different/, 'case ' + i);
});
test('with an allowance already in place, Relay returns only the deposit: one transaction, counted as one', async () => {
  const r = await buy({trader: T, usdc: '5'}, q => { q.steps.shift(); });
  assert.equal(r.transactions.length, 1); assert.equal(r.stepCount, 1); assert.equal(r.oneStep, true); assert.match(r.note, /allowance already covers it/);
});
test('the two-step plan carries the same disclosures and impact limits as one step', async () => {
  const r = await buy({trader: T, usdc: '5'});
  assert.equal(typeof r.priceImpactPct, 'number'); assert.match(r.custody, /never holds/); assert.equal(r.signed, false); assert.ok('relayerUsd' in r.fees);
  assert.match((await buy({trader: T, usdc: '5'}, q => { q.details.totalImpact = {percent: '-12'}; })).impactWarning, /12%/);
  await assert.rejects(buy({trader: T, usdc: '5'}, q => { q.details.totalImpact = {percent: '-30'}; }), /price impact is 30%/);
});
test('an expired order is refused', async () => {
  await assert.rejects(jazzBuyFromBase({trader: T, usdc: '5'}, {fetcher: fx(), clock: () => Q.protocol.v2.orderData.output.deadline * 1000}), /expired/);
});
test('input checks: amount bounds, decimals, addresses', async () => {
  assert.equal(parseUSDC('5'), 5_000_000n); assert.equal(parseUSDC('12.5'), 12_500_000n);
  assert.throws(() => parseUSDC('0.5')); assert.throws(() => parseUSDC('5001')); assert.throws(() => parseUSDC('1.1234567'));
  await assert.rejects(buy({trader: T, usdc: '5', recipient: '0x' + '0'.repeat(40)}), /zero address/);
  return assert.rejects(buy({trader: 'nope', usdc: '5'}), /trader/);
});
