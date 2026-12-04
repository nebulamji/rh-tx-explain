// A Cat's stock-token trade on the record (12-04): a Uniswap v3 swap through SwapRouter02 sent through the Cat's wallet is a
// trade (sold and bought from the wallet's own legs), not a payment to a pool. Synthetic receipt; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeAction, kindFor, TOPICS, SWAP_ROUTER_02, V3_SWAP} from './wallet-actions.mjs';
import {placeFor} from './places.mjs';

const W = '0x' + 'c4'.repeat(20), POOL = '0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', NVDA = '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec';
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0');
const transfer = (token, from, to, v) => ({address: token, topics: [TOPICS.transfer, pad(from), pad(to)], data: '0x' + word(v)});
const swap = (pool, sender, recipient) => ({address: pool, topics: [V3_SWAP, pad(sender), pad(recipient)], data: '0x' + [-999000n, 6954068253002610n, 0n, 0n, 0n].map(word).join('')});
const rc = (to, logs) => ({status: '0x1', to, blockNumber: '0x30', logs});

test('a stock buy through the Cat wallet is a trade: USDG sold, NVDA bought, the pool leg not a payment', () => {
  const f = decodeAction(W, rc(W, [transfer(USDG, W, POOL, 999000n), transfer(NVDA, POOL, W, 6954068253002610n), swap(POOL, SWAP_ROUTER_02, W)]));
  assert.equal(f.trades.length, 1); assert.equal(f.trades[0].via, 'Uniswap v3');
  assert.equal(f.trades[0].sold.amount, '0.999'); assert.equal(f.trades[0].sold.symbol, 'USDG'); assert.equal(f.trades[0].bought.amount, '0.00695406825300261');
  assert.equal(f.payments.length, 0); assert.equal(kindFor(f), 'stock-trade'); assert.equal(placeFor(f), 'market-desk');
});
test('the same swap sent by someone else, or routed by another router, is not the Cat\'s trade', () => {
  assert.equal(decodeAction(W, rc('0x' + 'de'.repeat(20), [transfer(USDG, W, POOL, 1n), transfer(NVDA, POOL, W, 1n), swap(POOL, SWAP_ROUTER_02, W)])).trades.length, 0);
  assert.equal(decodeAction(W, rc(W, [transfer(USDG, W, POOL, 1n), transfer(NVDA, POOL, W, 1n), swap(POOL, '0x' + 'ab'.repeat(20), W)])).trades.length, 0);
});
