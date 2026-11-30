// The direct $JAZZ buy (jazz-v4.mjs, laptop GO 11-29): encodings, the plan's amounts and minimum, the hook fee in plain
// words, and refusals, with the chain stubbed. The exact calldata was also sent on an anvil fork of Robinhood Chain
// (scripts/jazz-v4-fork-sim.mjs): USDG and ETH buys filled at the quote, an unmeetable minimum reverted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {jazzBuyV4, exactInSingle, execute, v4Input, POOL_KEY, POOL_ID, ROUTER, PERMIT2, USDG, JAZZ, V4_QUOTER, V3_QUOTER, STATE_VIEW, fmt} from './jazz-v4.mjs';

const w = n => BigInt(n).toString(16).padStart(64, '0'), wa = a => a.slice(2).padStart(64, '0');
const T = '0xabababababababababababababababababababab', NOW = 1_796_000_000_000;
// spot: sqrtPriceX96 for 9,776.39 $JAZZ per USDG (atoms: 9776.39e18 per 1e6) -> price(USDG/JAZZ atoms) = 1e6 / 9776.39e18
const SQRT = 801291110424942346240n; // sqrtPriceX96 for 9,776.39 $JAZZ per USDG: sqrt(1e6 / 9776.39e18) * 2^96
const OUT_PER_USDG = 9_355_286_546_060_486_268_442n;
function stubCall(log = []) {
  return async (to, data, block) => {
    log.push({to, sel: data.slice(0, 10), block});
    if (to === V4_QUOTER) { const amt = BigInt('0x' + data.slice(10 + 64 * 7, 10 + 64 * 8)); return '0x' + w(amt * OUT_PER_USDG / 1_000_000n) + w(84565); }
    if (to === V3_QUOTER) { const wei = BigInt('0x' + data.slice(10 + 64 * 2, 10 + 64 * 3)); return '0x' + w(wei * 1676n / 10n ** 12n) + w(0) + w(0) + w(0); }
    if (to === STATE_VIEW) return '0x' + w(SQRT) + w(0) + w(0) + w(0);
    throw Error('unexpected call ' + to);
  };
}

test('the pool key is the pool laptop named', () => {
  const enc = wa(POOL_KEY.currency0) + wa(POOL_KEY.currency1) + w(POOL_KEY.fee) + w(POOL_KEY.tickSpacing) + wa(POOL_KEY.hooks);
  assert.equal('0x' + bytesToHex(keccak_256(hexToBytes(enc))), POOL_ID);
  assert.equal(POOL_ID, '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3');
});

test('USDG buy: exact approvals to Permit2 and the router, a V4_SWAP with the live minimum, the hook fee in words', async () => {
  const log = [], p = await jazzBuyV4({usdgAtoms: 5_000_000n, trader: T, slippageBps: 100}, {call: stubCall(log), blockNumber: async () => '0x786c2f2', now: () => NOW});
  assert.equal(p.route, 'uniswap-v4-direct'); assert.equal(p.transactions.length, 3);
  const [a, b, c] = p.transactions;
  assert.equal(a.to, USDG); assert.equal(a.data, '0x095ea7b3' + wa(PERMIT2) + w(5_000_000n), 'approve exactly 5 USDG to Permit2');
  assert.equal(b.to, PERMIT2); assert.equal(b.data, '0x87517c45' + wa(USDG) + wa(ROUTER) + w(5_000_000n) + w(NOW / 1000 + 1800), 'Permit2: the router, exactly 5 USDG, 30 minutes');
  assert.equal(c.to, ROUTER); assert.ok(c.data.startsWith('0x3593564c')); assert.equal(c.value, '0x0');
  const out = OUT_PER_USDG * 5n, min = out * 9900n / 10000n;
  assert.equal(p.quote.expectedOutputAtoms, out.toString()); assert.equal(p.quote.minimumOutputAtoms, min.toString());
  assert.ok(c.data.includes(w(min)), 'the minimum is in the calldata'); assert.ok(c.data.includes(w(NOW / 1000 + 600)), 'a 10-minute deadline');
  assert.ok(p.quote.hookFeePercent > 4 && p.quote.hookFeePercent < 5, 'about 4.3% at this spot: ' + p.quote.hookFeePercent);
  assert.match(p.inPlainWords, /^The pool's hook takes about 4\.\d+% of a \$JAZZ buy \(an estimate from live quotes\)\. At this size the buy also moves the price about [\d.]+%\. You get at least [\d,.]+ \$JAZZ, or the trade does not happen\.$/);
  assert.equal(p.signed, false); assert.equal(p.broadcast, false); assert.equal(p.execution, false);
  assert.ok(log.every(x => [V4_QUOTER, STATE_VIEW].includes(x.to)), 'reads only the quoter and StateView');
  assert.ok(log.length === 3 && log.every(x => x.block === '0x786c2f2'), 'every read at one block (Codex c3fbc47 P2)'); assert.equal(p.quote.block, '0x786c2f2'); assert.equal(p.quote.feeIsEstimate, true);
  const H = '0x' + 'cd'.repeat(32), byHash = [];
  const ph = await jazzBuyV4({usdgAtoms: 5_000_000n, trader: T}, {call: stubCall(byHash), blockNumber: async () => ({blockHash: H, number: '0x786c2f2'}), now: () => NOW});
  assert.ok(byHash.every(x => x.block?.blockHash === H), 'pinned by hash when the reader gives one (Codex 342aba3 P2)'); assert.deepEqual(ph.quote.block, {number: '0x786c2f2', hash: H});
  await assert.rejects(jazzBuyV4({usdgAtoms: 5_000_000n, trader: T}, {call: stubCall(), blockNumber: async () => ({blockHash: H, number: '0x1', timestamp: '0x' + (NOW / 1000 - 600).toString(16)}), now: () => NOW}),
    /behind/, 'a block ten minutes old is refused (Codex de4b897 P2)');
  assert.match(a.what, /USDG is 0x5fc5360d0400a0fd4f2af552add042d716f1d168 on Robinhood Chain: fake USDG tokens exist/, 'the approval warns about fake USDG');
  assert.match(p.warning, /fake USDG tokens exist, so check every full address/);
  assert.doesNotMatch(JSON.stringify(p), /QHooks|no route|outage/i, 'no mention of another route being down');
  assert.doesNotMatch(JSON.stringify(p), /Pons/, 'KB 11-30: never Pons in what a buyer reads');
});

test('ETH buy: one transaction with the ETH as value, wrap, v3 to USDG, v4 to $JAZZ', async () => {
  const p = await jazzBuyV4({ethWei: 2n * 10n ** 15n, trader: T, slippageBps: 50}, {call: stubCall(), blockNumber: async () => '0x100', now: () => NOW});
  assert.equal(p.transactions.length, 1); const t = p.transactions[0];
  assert.equal(t.to, ROUTER); assert.equal(t.value, '0x' + (2n * 10n ** 15n).toString(16));
  assert.ok(t.data.includes('04' + '0b00100c'.padEnd(62, '0')), 'commands WRAP_ETH, V3_SWAP_EXACT_IN, V4_SWAP, UNWRAP_WETH (leftover WETH back to the signer)');
  const usdg = 2n * 10n ** 15n * 1676n / 10n ** 12n;
  assert.equal(p.ethLeg.usdgQuoted, usdg.toString()); assert.equal(p.ethLeg.usdgMinimum, (usdg * 9950n / 10000n).toString());
  assert.ok(t.data.includes(w(BigInt(p.quote.minimumOutputAtoms))));
});

test('encodings: the 2.1.2 single-swap layout carries minHopPriceX36 before hookData', () => {
  const e = exactInSingle({zeroForOne: false, amountIn: 7n, minOut: 5n});
  const words = e.slice(2).match(/.{64}/g);
  assert.equal(words.length, 1 + 10 + 1); assert.equal(BigInt('0x' + words[0]), 32n);
  assert.equal(BigInt('0x' + words[7]), 7n); assert.equal(BigInt('0x' + words[8]), 5n); assert.equal(BigInt('0x' + words[9]), 0n, 'minHopPriceX36');
  assert.equal(BigInt('0x' + words[10]), 320n, 'hookData offset'); assert.equal(BigInt('0x' + words[11]), 0n, 'empty hookData');
  const x = execute([0x10], [v4Input([0x06, 0x0c, 0x0f], ['0x01', '0x02', '0x03'])], 99n);
  assert.ok(x.startsWith('0x3593564c' + w(96))); assert.ok(x.includes(w(99n)));
});

test('refusals: one amount, an exact trader, slippage 0-500', async () => {
  const call = stubCall(), B = {blockNumber: async () => '0x100'};
  await assert.rejects(jazzBuyV4({usdgAtoms: 1n, ethWei: 1n, trader: T}, {call, ...B}), /Pass usdg or eth/);
  await assert.rejects(jazzBuyV4({trader: T}, {call, ...B}), /Pass usdg or eth/);
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: '0x' + '0'.repeat(40)}, {call, ...B}), /trader/);
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: 'ABAB'}, {call, ...B}), /trader/);
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: T, slippageBps: 501}, {call, ...B}), /slippageBps/);
  assert.equal(fmt(46223267915917478355005n, 18), '46,223.267915');
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: T}, {call, blockNumber: async () => null}), /did not give a block/, 'no block, no plan');
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: T}, {call}), /did not give a block/, 'no block reader, no plan');
  await assert.rejects(jazzBuyV4({usdgAtoms: 1_000_000n, trader: T}, {call, blockNumber: async () => 'latest'}), /did not give a block/, "'latest' is not a block");
  const tiny = await jazzBuyV4({ethWei: 1_900_000_000_000n, trader: T}, {call, ...B, now: () => NOW});
  assert.match(tiny.transactions[0].what, /for exactly 0\.0000019 ETH/, 'the exact ETH, not truncated');
});
