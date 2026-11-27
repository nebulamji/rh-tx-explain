// QHooks trade plans are checked before New Jazz City hands them out (QA 2026-11-26, finding #2). qhooks_trade built a buy of
// a token on the City's own fake-USDG blocklist, and buy_jazz passed QHooks' steps through with their own from/chainId and
// nothing pinning where they go or what they spend. Now, on the EVM chains where the City knows QHooks' router:
//   - a blocklisted token is refused before QHooks is asked;
//   - every step is for the requested chain and wallet; the trade goes to QHooks' router and nowhere else;
//   - a buy sends exactly amountIn of native value and has no approval; a sell sends none, and its one approval is exactly
//     amountIn of the token to the router;
//   - the router call is decoded: it trades the requested pair and amount, its minimum output is not below the quote less
//     slippage, and its deadline has not passed; a wallet_sendCalls batch must repeat the steps exactly.
// Anything else refuses the plan. The router call head was read from live plans on 4663, 8453, 1, 42161 and 56 (2026-11-27):
// a1dfd5d8(bytes32, offset, tokenIn, tokenOut, amountIn, minOut, nativeIn, feeBps, deadline, ...); native is the zero address.
import {listed} from './blocklist.mjs';

const ROUTER_EVM = '0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff';
export const QHOOKS_ROUTERS = {4663: '0x352a4a1d927ed21bddf5e22b1eed728714438bcd', 8453: ROUTER_EVM, 1: ROUTER_EVM, 42161: ROUTER_EVM, 56: ROUTER_EVM};
const CHAIN_IDS = {robinhood: 4663, 4663: 4663, base: 8453, 8453: 8453, ethereum: 1, eth: 1, mainnet: 1, 1: 1, arbitrum: 42161, arb: 42161, 42161: 42161, bnb: 56, bsc: 56, 56: 56};
export const chainIdOf = c => CHAIN_IDS[String(c ?? '4663').trim().toLowerCase()] ?? null;
export const isSolana = c => String(c ?? '').trim().toLowerCase() === 'solana';
const ZERO = '0x' + '0'.repeat(40), SELECTOR = '0xa1dfd5d8', MAX_SLIP = 1000;
const addr = a => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null;
const big = v => { try { return v == null || v === '' ? 0n : BigInt(v); } catch { return null; } };
export const REAL_USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';

// Before QHooks is asked: a reason to refuse, or null.
export function tradeRefusal(a = {}) {
  const hit = listed(a.token);
  if (hit) return `No plan: ${a.token} is on New Jazz City's poisoner blocklist (${hit.kind}${hit.symbolShown ? ', shows as ' + hit.symbolShown : ''}). The real USDG on Robinhood Chain is ${REAL_USDG}.`;
  if (!['buy', 'sell'].includes(a.side)) return 'side is buy or sell.';
  if (!/^[1-9][0-9]{0,77}$/.test(String(a.amountIn ?? ''))) return 'amountIn is a positive whole number of raw units of the input currency.';
  if (a.slippageBps != null && !(Number.isInteger(a.slippageBps) && a.slippageBps >= 0 && a.slippageBps <= MAX_SLIP)) return `slippageBps is a whole number from 0 to ${MAX_SLIP}.`;
  if (isSolana(a.chain)) return null;
  if (!chainIdOf(a.chain)) return 'New Jazz City checks QHooks plans on Robinhood Chain (4663), Base (8453), Ethereum (1), Arbitrum (42161), BNB Chain (56) and Solana, where it knows the route; trade other chains on qhooks.com.';
  if (!addr(a.token) || !addr(a.trader)) return 'token and trader are full 0x addresses on EVM chains.';
  return null;
}

// After QHooks answers: the City's check of the plan, or a thrown refusal (status 502).
export function checkQhooksPlan(plan, req, now = Math.floor(Date.now() / 1000)) {
  const fail = m => { throw Object.assign(Error('New Jazz City refused this QHooks plan: ' + m + '. Nothing to sign.'), {status: 502}); };
  const chainId = chainIdOf(req.chain), router = QHOOKS_ROUTERS[chainId];
  if (!router) fail('no known QHooks router for chain ' + req.chain);
  const token = addr(req.token), trader = addr(req.trader), amountIn = big(req.amountIn), side = req.side;
  if (!token || !trader || !amountIn || amountIn <= 0n || !['buy', 'sell'].includes(side)) fail('the request is not a valid trade');
  if (!plan || typeof plan !== 'object') fail('no plan');
  if (addr(plan.token) !== token || addr(plan.trader) !== trader || String(plan.amountIn) !== amountIn.toString() || plan.side !== side || Number(plan.chainId ?? chainId) !== chainId)
    fail('it does not match the request');
  const txs = plan.transactions;
  if (!Array.isArray(txs) || !txs.length || txs.length > 2) fail('unexpected steps');
  for (const t of txs) {
    if (!t || typeof t !== 'object' || !addr(t.to) || typeof t.data !== 'string') fail('a step is malformed');
    if (Number(t.chainId ?? chainId) !== chainId) fail('a step names another chain');
    if (t.from != null && addr(t.from) !== trader) fail('a step is sent from another wallet');
    if (big(t.value) === null) fail('a step has an unreadable value');
  }
  const last = txs.at(-1), approve = txs.length === 2 ? txs[0] : null, value = big(last.value);
  if (addr(last.to) !== router) fail(`the trade is not sent to QHooks' router ${router}`);
  if (side === 'buy') {
    if (approve) fail('a buy has no approval step');
    if (value !== amountIn) fail(`a buy sends exactly ${amountIn} wei, not ${value}`);
  } else {
    if (value !== 0n) fail('a sell sends no native value');
    if (approve) {
      const d = approve.data.toLowerCase();
      if (addr(approve.to) !== token || big(approve.value) !== 0n || d.length !== 138 || !d.startsWith('0x095ea7b3') || '0x' + d.slice(34, 74) !== router || BigInt('0x' + d.slice(74)) !== amountIn)
        fail('the approval is not exactly amountIn of this token to the router');
    }
  }
  const d = last.data.toLowerCase();
  if (!d.startsWith(SELECTOR) || !/^0x[0-9a-f]*$/.test(d) || d.length < 10 + 64 * 9 || (d.length - 10) % 64) fail('the router call is not a QHooks trade');
  const w = i => BigInt('0x' + d.slice(10 + i * 64, 74 + i * 64)), wa = i => '0x' + d.slice(34 + i * 64, 74 + i * 64);
  const [tokenIn, tokenOut] = side === 'buy' ? [ZERO, token] : [token, ZERO];
  if (wa(2) !== tokenIn || wa(3) !== tokenOut) fail('the router call trades other tokens');
  if (w(4) !== amountIn) fail('the router call spends another amount');
  const minOut = w(5), net = big(plan.quote?.netAmountOut), slip = BigInt(plan.slippageBps ?? req.slippageBps ?? 100);
  if (!minOut) fail('it has no minimum output');
  if (net && minOut * 10000n < net * (10000n - slip - 10n)) fail('its minimum output is below the quote less slippage');
  const deadline = Number(w(8));
  if (!(deadline > now)) fail('its deadline has passed');
  if (plan.batch != null) {
    const p = plan.batch?.params;
    if (plan.batch?.method !== 'wallet_sendCalls' || addr(p?.from) !== trader || Number(p?.chainId) !== chainId || !Array.isArray(p?.calls) || p.calls.length !== txs.length
      || p.calls.some((c, i) => addr(c?.to) !== addr(txs[i].to) || String(c?.data).toLowerCase() !== txs[i].data.toLowerCase() || big(c?.value) !== big(txs[i].value)))
      fail('its batch differs from its steps');
  }
  return {checked: true, chainId, router, side, token, trader, valueWei: value.toString(), minOut: minOut.toString(), deadline, steps: txs.length,
    by: 'New Jazz City', note: 'Checked before it reached you: the router, the native value, the approval, the traded pair and amount, the minimum output (in the calldata) and the deadline. Still simulate before you sign.'};
}
