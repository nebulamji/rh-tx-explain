import test from 'node:test';
import assert from 'node:assert/strict';
import {jazzFees, JAZZ_CURVE, PONS_FEE_ESCROW, USDG, JAZZ_MINT_BLOCK, ESCROW_CREDIT} from './jazz-fees.mjs';
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', pad = a => '0x' + a.slice(2).padStart(64, '0');
const log = (from, to, usdg, block = JAZZ_MINT_BLOCK + 5) => ({topics: ['0xddf2', pad(from), pad(to)], data: '0x' + BigInt(Math.round(usdg * 1e6)).toString(16), blockNumber: '0x' + block.toString(16), transactionHash: '0x' + 'ab'.repeat(32)});
function fakeRpc({head = JAZZ_MINT_BLOCK + 100, fail = false} = {}) {
  const seen = [];
  const rpc = async calls => calls.map(([m, p]) => {
    seen.push(m);
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      if (fail) return null;
      if (p[0].address === PONS_FEE_ESCROW) { assert.equal(p[0].topics[0], ESCROW_CREDIT); return [{...log(PONS_FEE_ESCROW, CITY, 0), topics: [ESCROW_CREDIT, pad(CITY), pad('0x' + '9'.repeat(40)), pad(JAZZ_CURVE)], data: '0x' + (9_000000n).toString(16).padStart(64, '0') + '0'.repeat(64)}]; }
      const [, from, to] = p[0].topics, f = from && '0x' + from.slice(26), t = to && '0x' + to.slice(26);
      if (f === JAZZ_CURVE && !t) return [log(JAZZ_CURVE, PONS_FEE_ESCROW, 3.3), log(JAZZ_CURVE, PONS_FEE_ESCROW, 6.6), log(JAZZ_CURVE, '0x' + '3'.repeat(40), 50)];
      if (f === PONS_FEE_ESCROW && t === CITY) return [log(PONS_FEE_ESCROW, CITY, 5)];
      if (!f && t === JAZZ_CURVE) return [log('0x' + '1'.repeat(40), JAZZ_CURVE, 100), log('0x' + '2'.repeat(40), JAZZ_CURVE, 200), log(PONS_FEE_ESCROW, JAZZ_CURVE, 1)];
      return [];
    }
    if (m === 'eth_call') return '0x' + (400_000000n).toString(16).padStart(64, '0');
    return null;
  });
  return {rpc, seen};
}
test('creator tax accrued, claimed and unclaimed come from the transfer logs; trades are buys plus sells, not tax sweeps', async () => {
  const {rpc} = fakeRpc();
  const r = await jazzFees({rpc, city: CITY, quote: async () => ({tokensOut: String(200000n * 10n ** 18n)}), clock: () => 0});
  assert.equal(r.creatorTax.accruedUsdg, 9); assert.equal(r.creatorTax.taxToEscrowUsdg, 9.9); assert.ok(Math.abs(r.creatorTax.ponsShareUsdg - 0.9) < 1e-9);
  assert.equal(r.creatorTax.sweeps, 2); assert.equal(r.creatorTax.trades, undefined);
  assert.equal(r.creatorTax.claimedToCityUsdg, 5); assert.equal(r.creatorTax.unclaimedUsdg, 4);
  assert.equal(r.curve.buys, 2); assert.equal(r.curve.buysUsdg, 300); assert.equal(r.curve.reserveUsdg, 400);
  assert.equal(r.curve.sells, 1); assert.equal(r.curve.sellsUsdg, 50); assert.equal(r.curve.trades, 3); assert.equal(r.curveContract, JAZZ_CURVE);
  assert.equal(r.curve.price.jazzPerUsdg, 200000); assert.equal(r.curve.price.impliedFdvUsdg, 5000);
  assert.equal(r.execution, false); assert.equal(r.spendingAuthority, false);
});
test('a failed log read is an error, never a zero', async () => {
  await assert.rejects(jazzFees({rpc: fakeRpc({fail: true}).rpc, city: CITY}), /could not be read/);
  await assert.rejects(jazzFees({rpc: fakeRpc().rpc, city: null}), /City wallet/);
});
test('long histories are read in windows', async () => {
  const {rpc, seen} = fakeRpc({head: JAZZ_MINT_BLOCK + 20_000_000});
  const r = await jazzFees({rpc, city: CITY});
  assert.equal(seen.filter(m => m === 'eth_getLogs').length, 12); // 3 windows × (3 transfer filters + escrow credits)
  assert.equal(r.creatorTax.sweeps, 6); assert.equal(r.curve.trades, 9);
});
