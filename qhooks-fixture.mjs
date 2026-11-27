// A QHooks prepare_trade plan with the live router call layout (trade-guard.mjs), for tests. Synthetic values only.
import {QHOOKS_ROUTERS} from './trade-guard.mjs';
const word = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.slice(2).toLowerCase().padStart(64, '0');
const ZERO = '0x' + '0'.repeat(40);
export function qhooksPlan({chainId = 4663, token, side = 'buy', amountIn, trader, net = 1_000_000n, slip = 100, deadline = Math.floor(Date.now() / 1000) + 300, approve = side === 'sell', router = QHOOKS_ROUTERS[chainId], minOut} = {}) {
  const min = minOut ?? BigInt(net) * BigInt(10000 - slip) / 10000n, [tin, tout] = side === 'buy' ? [ZERO, token] : [token, ZERO];
  const data = '0xa1dfd5d8' + word(0x1ff3684fn) + word(0x140) + aw(tin) + aw(tout) + word(amountIn) + word(min) + word(side === 'buy' ? 1 : 0) + word(100) + word(deadline) + word(0);
  const trade = {to: router, data, value: side === 'buy' ? '0x' + BigInt(amountIn).toString(16) : '0x0', chainId: String(chainId)};
  const ap = {to: token, data: '0x095ea7b3' + aw(router) + word(amountIn), value: '0x0', chainId: String(chainId)};
  const transactions = approve ? [ap, trade] : [trade];
  return {chain: String(chainId), token: token.toLowerCase(), side, trader: trader.toLowerCase(), amountIn: String(amountIn), minOut: null, slippageBps: slip, deadline, chainId,
    quote: {amountOut: String(net), netAmountOut: String(net), routerFeeBps: 100}, transactions,
    ...(approve ? {batch: {method: 'wallet_sendCalls', params: {version: '2.0.0', chainId: '0x' + chainId.toString(16), from: trader.toLowerCase(), atomicRequired: true, calls: transactions.map(({to, data, value}) => ({to, data, value}))}}} : {})};
}
