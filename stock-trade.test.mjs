// cat_stock_trade (KB 12-04): a Cat buys or sells a Robinhood Chain stock token from its own wallet on the token's Uniswap v3
// USDG pool. Refused unless the token is genuine and live, the quote is near Chainlink's price and the wallet can pay. Fake chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catStockTrade, SWAP_ROUTER_02, QUOTER_V2, V3_FACTORY, USDG, FEE_FLOW} from './stock-trade.mjs';

const CATW = '0x' + 'c0'.repeat(20), HOLDER = '0x' + '48'.repeat(20), NVDA = '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec';
const facts = {cat: '589', owner: HOLDER, rhWallet: CATW}, hex = n => '0x' + BigInt(n).toString(16).padStart(64, '0'), E = 10n ** 18n;
const live = (over = {}) => async () => ({verdict: 'live', live: true, why: 'session on', symbol: 'NVDA', token: {address: NVDA, verified: true}, feed: {price: 143.15}, ...over});
// pools at 500 and 3000; 10 USDG (less the fee) buys 0.0696 NVDA at 500, a little less at 3000
function chain({usdg = 50_000_000n, nvda = 0n, out500 = 69_642_000_000_000_000n, out3000 = 69_000_000_000_000_000n} = {}) {
  const seen = [];
  return {seen, rpc: async calls => calls.map(([, [{to, data}]]) => { seen.push([to, data.slice(0, 10)]);
    if (data === '0x313ce567') return hex(18);
    if (to === V3_FACTORY) { const fee = Number(BigInt('0x' + data.slice(-64))); return hex([500, 3000].includes(fee) ? BigInt('0x' + String(fee).padStart(40, '7')) : 0n); }
    if (data.startsWith('0x70a08231')) return hex(to === USDG ? usdg : nvda);
    if (to === QUOTER_V2) { const fee = Number(BigInt('0x' + data.slice(2 + 8 + 64 * 3, 2 + 8 + 64 * 4))); return hex(fee === 500 ? out500 : out3000) + '0'.repeat(192); }
    return '0x'; })};
}
test('buy: fee to JazzFeeFlow, exact approval, swap at the best tier, minOut 1% under the quote; all through the Cat\'s wallet', async () => {
  const c = chain();
  const r = await catStockTrade({cat: 589, side: 'buy', token: NVDA, amount: '10'}, {facts, rpc: c.rpc, stockLive: live()});
  assert.equal(r.pool.fee, 500); assert.equal(r.quote.in, '9.99'); assert.equal(r.routeFee.amount, '0.01');
  assert.equal(r.steps.length, 3);
  for (const s of r.steps) { assert.equal(s.to, CATW); assert.equal(s.from, HOLDER); assert.ok(s.data.startsWith('0x51945447')); }
  assert.ok(r.steps[0].data.includes(USDG.slice(2)) && r.steps[0].data.includes('a9059cbb') && r.steps[0].data.includes(FEE_FLOW.slice(2)));
  assert.ok(r.steps[1].data.includes('095ea7b3') && r.steps[1].data.includes(SWAP_ROUTER_02.slice(2)));
  assert.ok(r.steps[2].data.includes(SWAP_ROUTER_02.slice(2)) && r.steps[2].data.includes('04e45aaf'));
  assert.equal(r.quote.minOut, '0.06894558', 'quote less 1%');
  assert.ok(r.quote.gapPct < 1);
});
test('refusals: not live, a pushed pool, no balance, a symbol nobody lists, bad input', async () => {
  await assert.rejects(catStockTrade({cat: 589, side: 'buy', token: NVDA, amount: '10'}, {facts, rpc: chain().rpc, stockLive: live({verdict: 'halted', live: false, why: 'on the halt list'})}), /halted/);
  await assert.rejects(catStockTrade({cat: 589, side: 'buy', token: NVDA, amount: '10'}, {facts, rpc: chain({out500: 50_000_000_000_000_000n, out3000: 1n}).rpc, stockLive: live()}), /from the stock's/);
  await assert.rejects(catStockTrade({cat: 589, side: 'buy', token: NVDA, amount: '100'}, {facts, rpc: chain().rpc, stockLive: live()}), /holds 50 USDG/);
  await assert.rejects(catStockTrade({cat: 589, side: 'buy', token: 'ZZZZ', amount: '1'}, {facts, rpc: chain().rpc, stockLive: live(), resolve: async () => null}), /not a stock token we can find/);
  await assert.rejects(catStockTrade({cat: 589, side: 'hold', token: NVDA, amount: '1'}, {facts, rpc: chain().rpc, stockLive: live()}), /side is buy or sell/);
  await assert.rejects(catStockTrade({cat: 589, side: 'buy', token: NVDA, amount: '1', slippageBps: 900}, {facts, rpc: chain().rpc, stockLive: live()}), /slippageBps/);
});
test('sell: stock tokens in, USDG out, the fee in the stock token; a symbol resolves to its address', async () => {
  const c = chain({nvda: E, out500: 14_300_000n, out3000: 14_200_000n});
  const r = await catStockTrade({cat: 589, side: 'sell', token: 'nvda', amount: '0.1'}, {facts, rpc: c.rpc, stockLive: live(), resolve: async s => (assert.equal(s, 'nvda'), NVDA)});
  assert.equal(r.side, 'sell'); assert.equal(r.quote.out, '14.3'); assert.equal(r.quote.minOut, '14.157'); assert.equal(r.routeFee.amount, '0.014157'); assert.equal(r.routeFee.asset, 'USDG');
  assert.equal(r.steps.length, 3); assert.ok(r.steps[0].data.includes('095ea7b3') && r.steps[0].data.includes(NVDA.slice(2)), 'approve the stock token first');
  assert.ok(r.steps[2].data.includes(USDG.slice(2)) && r.steps[2].data.includes('a9059cbb') && r.steps[2].data.includes(FEE_FLOW.slice(2)), 'the fee is USDG from the proceeds, after the swap');
});
