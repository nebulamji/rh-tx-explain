// QHooks trade plans are checked before New Jazz City hands them out (QA 2026-11-26, finding #2). qhooks_trade built a buy of
// a token on the City's own fake-USDG blocklist, and buy_jazz passed QHooks' steps through with their own from/chainId and
// nothing pinning where they go or what they spend. Now, on the EVM chains where the City knows QHooks' router:
//   - a blocklisted token is refused before QHooks is asked;
//   - every step is for the requested chain and wallet; the trade goes to QHooks' router and nowhere else;
//   - a buy sends exactly amountIn of native value and has no approval; a sell sends none, and its one approval is exactly
//     amountIn of the token to the router;
//   - the router call is decoded: it trades the requested pair and amount, its minimum output is not below the quote less
//     slippage, and its deadline has not passed; a wallet_sendCalls batch must repeat the steps exactly.
// Anything else refuses the plan. Two router calls are known (QFeeRouterV2, verified source on Sourcify, read 2026-11-27):
//   - swapVia(target, data, tokenIn, tokenOut, amountIn, minOut, feeOnInput, feeBps, deadline, referrer) = a1dfd5d8, the 0x
//     route, read from live plans on 4663, 8453, 1, 42161 and 56; native is the zero address.
//   - swap(manager, hops[], amountIn, minOut, wrapNative, feeOnInput, feeBps, deadline, referrer) = f5ec7c4b, the direct V4
//     route qHooks uses for its own WETH-quoted launches on Robinhood Chain (QHOOKS, QCAT, QWERTY): one hop, WETH in on a buy
//     (an exact WETH approval, or native value with wrapNative = WETH), WETH or native out on a sell. The hop must be the
//     pool qHooks quoted (its pool id is keccak256 of the hop's pool key).
// Both routers send the output only to the caller, so no calldata field can redirect it.
import {keccak_256} from '@noble/hashes/sha3';
import {isAddress as isSolAddress} from '@solana/addresses';
import {listed, teamFake, teamFakeWhy} from './blocklist.mjs';

const ROUTER_EVM = '0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff';
export const QHOOKS_ROUTERS = {4663: '0x352a4a1d927ed21bddf5e22b1eed728714438bcd', 8453: ROUTER_EVM, 1: ROUTER_EVM, 42161: ROUTER_EVM, 56: ROUTER_EVM};
const CHAIN_IDS = {robinhood: 4663, 4663: 4663, base: 8453, 8453: 8453, ethereum: 1, eth: 1, mainnet: 1, 1: 1, arbitrum: 42161, arb: 42161, 42161: 42161, bnb: 56, bsc: 56, 56: 56};
export const chainIdOf = c => {
  if (c != null && typeof c !== 'number' && typeof c !== 'string') return null;
  const key = String(c ?? '4663').trim().toLowerCase();
  return Object.hasOwn(CHAIN_IDS, key) ? CHAIN_IDS[key] : null;
};
export const isSolana = c => typeof c === 'string' && c.trim().toLowerCase() === 'solana';
const ZERO = '0x' + '0'.repeat(40), SWAP_VIA = '0xa1dfd5d8', SWAP = '0xf5ec7c4b', MAX_SLIP = 1000;
// tg-4d deep review §9.3: swapVia's target is 0x's AllowanceHolder (the same address on every chain here; read from live
// plans 11-26/27), the router fee is at most QHooks' 1%, the direct route trades on Robinhood Chain's v4 PoolManager, and a
// deadline is at most an hour out.
export const ZEROX_ALLOWANCE_HOLDER = '0x0000000000001ff3684f28c67538d4d072c22734';
export const MAX_ROUTER_FEE_BPS = 100n, MAX_DEADLINE_SECONDS = 3600;
export const V4_MANAGERS = {4663: '0x8366a39cc670b4001a1121b8f6a443a643e40951'};
/// The wrapped native coin that quotes qHooks' own V4 launch pools, per chain where the direct swap route is checked.
export const WRAPPED = {4663: '0x0bd7d308f8e1639fab988df18a8011f41eacad73'};
const addr = a => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null;
const big = v => { try { return v == null || v === '' ? 0n : BigInt(v); } catch { return null; } };
export const REAL_USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';

// Before QHooks is asked: a reason to refuse, or null.
export function tradeRefusal(a = {}) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'Pass an object with token, side, amountIn and trader.';
  const hit = typeof a.token === 'string' ? listed(a.token) : null;
  if (teamFake(hit)) return `No plan: ${a.token} is on ${teamFakeWhy(hit)}.`;
  if (hit) return `No plan: ${a.token} is on Jazz.Bot's poisoner blocklist (${hit.kind}${hit.symbolShown ? ', shows as ' + hit.symbolShown : ''}). The real USDG on Robinhood Chain is ${REAL_USDG}.`;
  if (!['buy', 'sell'].includes(a.side)) return 'side is buy or sell.';
  if (!(typeof a.amountIn === 'string' || Number.isSafeInteger(a.amountIn)) || !/^[1-9][0-9]{0,77}$/.test(String(a.amountIn ?? '')) || BigInt(a.amountIn) >= (1n << 256n)) return 'amountIn is a positive whole number of raw units of the input currency.';
  if (a.slippageBps != null && !(Number.isInteger(a.slippageBps) && a.slippageBps >= 0 && a.slippageBps <= MAX_SLIP)) return `slippageBps is a whole number from 0 to ${MAX_SLIP}.`;
  if (isSolana(a.chain)) return typeof a.token === 'string' && isSolAddress(a.token) && typeof a.trader === 'string' && isSolAddress(a.trader)
    ? null : 'On Solana, pass the full base58 token mint as token and your full base58 wallet as trader.';
  if (!chainIdOf(a.chain)) return 'Jazz.Bot checks QHooks plans on Robinhood Chain (4663), Base (8453), Ethereum (1), Arbitrum (42161), BNB Chain (56) and Solana, where it knows the route; trade other chains on qhooks.com.';
  if (!addr(a.token) || !addr(a.trader)) return 'token and trader are full 0x addresses on EVM chains.';
  return null;
}

// After QHooks answers: the City's check of the plan, or a thrown refusal (status 502).
// QHooks asks for an approval of 2^128-1 on a sell (read 12-10 for the City wallet: approve(router, 340282366920938463463374607431768211455)),
// and checkApproval rightly refuses anything but exactly amountIn, so no token sell reached anyone. The approval step is written here
// instead (box-build 12-10; shell's condition): approve(router, amount) on the token the swap spends, where the router is exactly the
// one the swap calls and the amount is exactly the swap's own amountIn, decoded from its calldata, never QHooks' answer. Only a two-step
// plan whose first step approves at least that amount to that router, on that token, with no native value, is rewritten; anything
// else is left as QHooks sent it, and checkQhooksPlan refuses it as before. A batch, if there is one, gets the same step.
export function exactApproval(plan, req) {
  try {
    const chainId = chainIdOf(req?.chain), router = QHOOKS_ROUTERS[chainId], txs = plan?.transactions;
    if (!router || !Array.isArray(txs) || txs.length !== 2) return plan;
    const [a, swap] = txs;
    if (addr(swap?.to) !== router || typeof a?.data !== 'string') return plan;
    const r = routerCall(String(swap.data), chainId, () => { throw Error('not a trade'); }), d = a.data.toLowerCase();
    if (d.length !== 138 || !d.startsWith('0x095ea7b3') || d.slice(10, 34) !== '0'.repeat(24) || '0x' + d.slice(34, 74) !== router || big(a.value) !== 0n) return plan;
    if (r.tokenIn === ZERO || addr(a.to) !== r.tokenIn || !(r.amountIn > 0n) || BigInt('0x' + d.slice(74)) < r.amountIn) return plan;
    const data = '0x095ea7b3' + '0'.repeat(24) + router.slice(2) + r.amountIn.toString(16).padStart(64, '0');
    const next = {...plan, transactions: [{...a, data}, swap], approval: 'exactly the trade amount, written by Jazz.Bot'};
    const calls = plan.batch?.params?.calls;
    if (Array.isArray(calls) && calls.length === 2) next.batch = {...plan.batch, params: {...plan.batch.params, calls: [{...calls[0], data}, calls[1]]}};
    return next;
  } catch { return plan; }
}

export function checkQhooksPlan(plan, req, now = Math.floor(Date.now() / 1000)) {
  const fail = m => { throw Object.assign(Error('Jazz.Bot refused this QHooks plan: ' + m + '. Nothing to sign.'), {status: 502}); };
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
  const r = routerCall(last.data, chainId, fail), weth = WRAPPED[chainId] ?? null;
  // Direction: a buy takes native (or, on the direct route, WETH) in and the token out; a sell the reverse.
  const quoteIn = side === 'buy' ? r.tokenIn : r.tokenOut, other = side === 'buy' ? r.tokenOut : r.tokenIn;
  if (other !== token || !(quoteIn === ZERO || (r.route === 'swap' && quoteIn === weth))) fail('the router call trades other tokens');
  if (r.amountIn !== amountIn) fail('the router call spends another amount');
  let pays;
  if (side === 'buy') {
    if (r.tokenIn === ZERO || r.wrapNative) {
      if (approve) fail('a buy paid in native coin has no approval step');
      if (value !== amountIn) fail(`a buy sends exactly ${amountIn} wei, not ${value}`);
      if (r.wrapNative && r.wrapNative !== r.tokenIn) fail('the router call wraps into another token');
      pays = {currency: ZERO, amount: amountIn};
    } else {
      if (value !== 0n) fail('a buy paid in WETH sends no native value');
      if (!approve) fail('a buy paid in WETH needs its exact approval');
      checkApproval(approve, r.tokenIn, router, amountIn, fail);
      pays = {currency: r.tokenIn, amount: amountIn};
    }
  } else {
    if (value !== 0n) fail('a sell sends no native value');
    if (r.wrapNative) fail('a sell wraps nothing');
    if (approve) checkApproval(approve, token, router, amountIn, fail);
    pays = {currency: token, amount: amountIn};
  }
  // §9.3: the slippage is the caller's (default 100 bps), never the plan's; a plan asking for more is refused, and a plan
  // without a quote can't be checked, so it isn't handed out.
  const minOut = r.minOut, net = big(plan.quote?.netAmountOut), slip = BigInt(req.slippageBps ?? 100);
  if (!minOut) fail('it has no minimum output');
  if (plan.slippageBps != null && !(Number(plan.slippageBps) <= Number(slip))) fail('the plan allows more slippage than asked');
  if (!net || net <= 0n) fail('it has no quote to check its minimum output against');
  if (minOut * 10000n < net * (10000n - slip - 10n)) fail('its minimum output is below the quote less slippage');
  const deadline = Number(r.deadline);
  if (!(deadline > now)) fail('its deadline has passed');
  if (deadline > now + MAX_DEADLINE_SECONDS) fail('its deadline is more than an hour out');
  if (r.poolId && plan.quote?.poolId != null && String(plan.quote.poolId).toLowerCase() !== r.poolId) fail('its pool is not the pool qHooks quoted');
  if (plan.batch != null) {
    const p = plan.batch?.params;
    if (plan.batch?.method !== 'wallet_sendCalls' || addr(p?.from) !== trader || Number(p?.chainId) !== chainId || !Array.isArray(p?.calls) || p.calls.length !== txs.length
      || p.calls.some((c, i) => addr(c?.to) !== addr(txs[i].to) || String(c?.data).toLowerCase() !== txs[i].data.toLowerCase() || big(c?.value) !== big(txs[i].value)))
      fail('its batch differs from its steps');
  }
  const inWeth = pays.currency === weth;
  return {checked: true, chainId, router, side, token, trader, route: r.route, currencyIn: r.tokenIn, currencyOut: r.tokenOut, pays: {currency: pays.currency, amount: pays.amount.toString()},
    valueWei: value.toString(), minOut: minOut.toString(), deadline, steps: txs.length, referrer: r.referrer, ...(r.poolId ? {poolId: r.poolId} : {}),
    by: 'Jazz.Bot', note: 'Checked before it reached you: the router, the native value, the approval, the traded pair and amount, the minimum output (in the calldata), the deadline' + (r.poolId ? ' and the pool' : '') + '. Still simulate before you sign.' +
      (inWeth ? ` This coin trades against WETH: the wallet pays ${pays.amount} wei of WETH (${weth}), not ETH; wrap ETH first (WETH deposit()) if it holds only ETH.` : '')};
}

// approve(router, amountIn) on `token`, exactly.
function checkApproval(t, token, router, amountIn, fail) {
  const d = t.data.toLowerCase();
  if (addr(t.to) !== token || big(t.value) !== 0n || d.length !== 138 || !d.startsWith('0x095ea7b3') || '0x' + d.slice(10, 34) !== '0x' + '0'.repeat(24) || '0x' + d.slice(34, 74) !== router || BigInt('0x' + d.slice(74)) !== amountIn)
    fail('the approval is not exactly amountIn of this token to the router');
}

// The router call, decoded strictly: {route, tokenIn, tokenOut, amountIn, minOut, deadline, referrer, wrapNative, poolId}.
function routerCall(data, chainId, fail) {
  const d = String(data).toLowerCase();
  if (!/^0x[0-9a-f]*$/.test(d) || (d.length - 10) % 64) fail('the router call is not a QHooks trade');
  const n = (d.length - 10) / 64, w = i => BigInt('0x' + d.slice(10 + i * 64, 74 + i * 64)), wa = i => '0x' + d.slice(34 + i * 64, 74 + i * 64);
  const isAddr = i => d.slice(10 + i * 64, 34 + i * 64) === '0'.repeat(24), bool = i => { const v = w(i); if (v > 1n) fail('the router call is not a QHooks trade'); return v === 1n; };
  if (d.startsWith(SWAP_VIA)) {
    if (n < 9 || ![0, 2, 3].every(isAddr)) fail('the router call is not a QHooks trade');
    if (wa(0) !== ZEROX_ALLOWANCE_HOLDER) fail('the router call does not go through the 0x target QHooks uses');
    bool(6); if (w(7) > MAX_ROUTER_FEE_BPS) fail('its router fee is above 1%');
    return {route: 'swapVia', tokenIn: wa(2), tokenOut: wa(3), amountIn: w(4), minOut: w(5), deadline: w(8), referrer: n >= 10 && isAddr(9) ? wa(9) : null, wrapNative: null, poolId: null};
  }
  if (!d.startsWith(SWAP) || !WRAPPED[chainId]) fail('the router call is not a QHooks trade');
  // Head (9 words), then hops: length 1, offset 0x20, the hop (pool key 5 words, zeroForOne, hookData offset 0xe0), hookData.
  if (n < 19 || w(1) !== 0x120n || w(9) !== 1n || w(10) !== 0x20n || w(17) !== 0xe0n || ![0, 4, 8, 11, 12, 15].every(isAddr))
    fail('the router call is not a one-pool QHooks trade');
  const hookLen = w(18);
  if (hookLen > 4096n || n !== 19 + Number((hookLen + 31n) / 32n)) fail('the router call is not a one-pool QHooks trade');
  if (wa(0) !== V4_MANAGERS[chainId]) fail('the router call does not trade on the PoolManager');
  if (w(6) > MAX_ROUTER_FEE_BPS) fail('its router fee is above 1%');
  bool(5); const zeroForOne = bool(16), c0 = wa(11), c1 = wa(12);
  const key = d.slice(10 + 11 * 64, 10 + 16 * 64), bytes = Uint8Array.from(key.match(/../g), h => parseInt(h, 16));
  const poolId = '0x' + Array.from(keccak_256(bytes), b => b.toString(16).padStart(2, '0')).join('');
  return {route: 'swap', tokenIn: zeroForOne ? c0 : c1, tokenOut: zeroForOne ? c1 : c0, amountIn: w(2), minOut: w(3), deadline: w(7), referrer: wa(8),
    wrapNative: wa(4) === ZERO ? null : wa(4), poolId};
}
