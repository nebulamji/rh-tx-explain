import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jazzBuyFromBase, parseUSDC} from './base-buy.mjs';
// A real Relay quote (11-27, 5 USDC on Base -> $JAZZ on 4663, trader = recipient = the City wallet), saved as a fixture.
const Q = JSON.parse(readFileSync(new URL('./fixtures/relay-quote-base-usdc-jazz.json', import.meta.url)));
const T = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const fx = mut => async () => { const q = structuredClone(Q); mut?.(q); return new Response(JSON.stringify(q), {status: 200}); };
test('a good Relay quote becomes an unsigned two-step Base plan', async () => {
  const r = await jazzBuyFromBase({trader: T, usdc: '5'}, {fetcher: fx()});
  assert.equal(r.route, 'relay'); assert.equal(r.transactions.length, 2);
  assert.deepEqual(r.transactions.map(t => t.name), ['approve', 'deposit']);
  assert.equal(r.receive.chainId, 4663); assert.ok(BigInt(r.receive.minimum) > 0n);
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
  ];
  for (const [i, mut] of cases.entries()) await assert.rejects(jazzBuyFromBase({trader: T, usdc: '5'}, {fetcher: fx(mut)}), /refused|different/, 'case ' + i);
});
test('input checks: amount bounds, decimals, addresses', () => {
  assert.equal(parseUSDC('5'), 5_000_000n); assert.equal(parseUSDC('12.5'), 12_500_000n);
  assert.throws(() => parseUSDC('0.5')); assert.throws(() => parseUSDC('5001')); assert.throws(() => parseUSDC('1.1234567'));
  return assert.rejects(jazzBuyFromBase({trader: 'nope', usdc: '5'}, {fetcher: fx()}), /trader/);
});
