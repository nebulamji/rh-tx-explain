// A QHooks prepare_trade plan with the live router call layout (trade-guard.mjs), for tests. Synthetic values only.
import {keccak_256} from '@noble/hashes/sha3';
import {QHOOKS_ROUTERS} from './trade-guard.mjs';
const word = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.slice(2).toLowerCase().padStart(64, '0');
const ZERO = '0x' + '0'.repeat(40);
export function qhooksPlan({chainId = 4663, token, side = 'buy', amountIn, trader, net = 1_000_000n, slip = 100, deadline = Math.floor(Date.now() / 1000) + 300, approve = side === 'sell', router = QHOOKS_ROUTERS[chainId], minOut} = {}) {
  const min = minOut ?? BigInt(net) * BigInt(10000 - slip) / 10000n, [tin, tout] = side === 'buy' ? [ZERO, token] : [token, ZERO];
  const data = '0xa1dfd5d8' + aw('0x0000000000001ff3684f28c67538d4d072c22734') + word(0x140) + aw(tin) + aw(tout) + word(amountIn) + word(min) + word(side === 'buy' ? 1 : 0) + word(100) + word(deadline) + word(0);
  const trade = {to: router, data, value: side === 'buy' ? '0x' + BigInt(amountIn).toString(16) : '0x0', chainId: String(chainId)};
  const ap = {to: token, data: '0x095ea7b3' + aw(router) + word(amountIn), value: '0x0', chainId: String(chainId)};
  const transactions = approve ? [ap, trade] : [trade];
  return {chain: String(chainId), token: token.toLowerCase(), side, trader: trader.toLowerCase(), amountIn: String(amountIn), minOut: null, slippageBps: slip, deadline, chainId,
    quote: {amountOut: String(net), netAmountOut: String(net), routerFeeBps: 100}, transactions,
    ...(approve ? {batch: {method: 'wallet_sendCalls', params: {version: '2.0.0', chainId: '0x' + chainId.toString(16), from: trader.toLowerCase(), atomicRequired: true, calls: transactions.map(({to, data, value}) => ({to, data, value}))}}} : {})};
}

// The direct V4 route (swap, f5ec7c4b) qHooks plans for its own WETH-quoted launches on Robinhood Chain, built like the live
// plans read 2026-11-27 (QHOOKS/WETH pool: fee 10000, tick spacing 200, qHooks' hook). Synthetic values unless passed in.
export const RH_WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73', QHOOKS_HOOK = '0x023623568f41c032ec2f4bba368dbafc123160cc', V4_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
export const poolIdOf = keyHex => '0x' + Array.from(keccak_256(Uint8Array.from(keyHex.match(/../g), h => parseInt(h, 16))), b => b.toString(16).padStart(2, '0')).join('');
export function qhooksSwapPlan({token, side = 'buy', amountIn, trader, net = 1_000_000n, slip = 100, deadline = Math.floor(Date.now() / 1000) + 300, referrer = ZERO, weth = RH_WETH,
  fee = 10000, tickSpacing = 200, hooks = QHOOKS_HOOK, hookData = '', minOut, nativeIn = false} = {}) {
  const router = QHOOKS_ROUTERS[4663], t = token.toLowerCase(), [c0, c1] = weth < t ? [weth, t] : [t, weth];
  const zeroForOne = side === 'buy' ? c0 === weth : c0 === t, min = minOut ?? BigInt(net) * BigInt(10000 - slip) / 10000n;
  const key = aw(c0) + aw(c1) + word(fee) + word(tickSpacing) + aw(hooks), hd = hookData.replace(/^0x/, '');
  const data = '0xf5ec7c4b' + aw(V4_MANAGER) + word(0x120) + word(amountIn) + word(min) + aw(nativeIn ? weth : ZERO) + word(side === 'buy' ? 1 : 0) + word(100) + word(deadline) + aw(referrer)
    + word(1) + word(0x20) + key + word(zeroForOne ? 1 : 0) + word(0xe0) + word(hd.length / 2) + hd.padEnd(Math.ceil(hd.length / 64) * 64, '0');
  const trade = {to: router, data, value: nativeIn ? '0x' + BigInt(amountIn).toString(16) : '0x0', chainId: '4663'};
  const ap = {to: side === 'buy' ? weth : t, data: '0x095ea7b3' + aw(router) + word(amountIn), value: '0x0', chainId: '4663'};
  const transactions = nativeIn ? [trade] : [ap, trade];
  return {chain: '4663', token: t, side, trader: trader.toLowerCase(), inputCurrency: side === 'buy' ? weth : t, amountIn: String(amountIn), minOut: String(min), slippageBps: slip, deadline, chainId: 4663,
    quote: {poolId: poolIdOf(key), zeroForOne, amountOut: String(net), netAmountOut: String(net), routerFeeBps: 100}, transactions,
    batch: {method: 'wallet_sendCalls', params: {version: '2.0.0', chainId: '0x1237', from: trader.toLowerCase(), atomicRequired: true, calls: transactions.map(({to, data, value}) => ({to, data, value}))}}};
}
