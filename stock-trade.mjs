// A JazzCat trades Robinhood Chain stock tokens from its own wallet (KB 12-04: "Zolva is where people trade… qhooks/Zolva <->
// cats… picks and shovels for agents that trade on those, primarily for cats"). QHooks has no route for stock tokens, so the
// plan goes where Zolva's live agents trade: the token's Uniswap v3 USDG pool through SwapRouter02, priced by QuoterV2 with
// eth_call, at the fee tier that pays the most. Before any step:
//   - the token is a genuine Robinhood stock token (Robinhood's token beacon) and its price is live (stock_live: NYSE calendar,
//     exchange halts, Chainlink 24/5 feed age, 24/7 drift); anything else is refused, never guessed;
//   - the quote is within 3% of Chainlink's price for that stock, so a thin or pushed pool is refused;
//   - the Cat's wallet holds what it spends.
// The City's route fee (0.10%) is paid in USDG to JazzFeeFlow, which sells it for $JAZZ and burns the $JAZZ: on a buy from the
// USDG going in, on a sell from the USDG coming out (after the swap, from the guaranteed minimum). Unsigned:
// the holder sends each step through the Cat's wallet (execute), so the tokens stay in the Cat's wallet and go with it if sold.
// With a marketView reader (zolva-view.mjs), the plan also carries context.zolva: what Zolva's published paper agents on that
// token hold and their newest hourly reasons, asked by the verified address while the chain reads run. Context only: the steps,
// amounts and recipient are the same with or without it, and a slow or failed read leaves it out.
import {executeCalldata} from './cat-trade.mjs';
import {check as stockLiveCheck} from './stock-live/check.mjs';

export const SWAP_ROUTER_02 = '0xcaf681a66d020601342297493863e78c959e5cb2', QUOTER_V2 = '0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7';
export const V3_FACTORY = '0x1f7d7550b1b028f7571e69a784071f0205fd2efa', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e', ROUTE_FEE_BPS = 10, MAX_GAP_BPS = 300;
const TIERS = [100, 500, 3000, 10000];
const low = a => String(a || '').toLowerCase(), aw = a => low(a).replace(/^0x/, '').padStart(64, '0'), word = v => BigInt(v).toString(16).padStart(64, '0');
const fail = m => Object.assign(Error(m), {code: 400});
const units = (raw, d) => { const s = BigInt(raw).toString().padStart(d + 1, '0'); return (s.slice(0, -d) + '.' + s.slice(-d)).replace(/\.?0+$/, '') || '0'; };
export function parseUnits(text, d) {
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(String(text ?? '').trim());
  if (!m || (m[2] || '').length > d) throw fail(`amount is a number with at most ${d} decimals, for example 25 or 0.5`);
  const v = BigInt(m[1]) * 10n ** BigInt(d) + BigInt((m[2] || '').padEnd(d, '0') || 0);
  if (v <= 0n) throw fail('amount must be more than 0');
  return v;
}

export const CAT_STOCK_TRADE_TOOL = {name: 'cat_stock_trade', title: 'Buy or sell a stock token from your Cat\'s wallet (Robinhood Chain)',
  description: 'For a JazzCat\'s own wallet: buy a Robinhood Chain stock token (NVDA, TSLA, SPY…) with USDG, or sell it back to USDG, on its Uniswap USDG pool (the route Zolva\'s live agents use). Checks first: a genuine Robinhood stock token, its price live (market hours, halts, feed age), the quote within 3% of Chainlink\'s price, and the Cat\'s balance. Returns the steps for the holder to send through the Cat\'s wallet, with the minimum it accepts; the City never holds the tokens. The City\'s route fee is 0.10% in USDG, sent to JazzFeeFlow to buy back and burn $JAZZ. When Zolva\'s paper trading agents trade the token, the plan adds what they hold and their latest hourly reasons as context; it never changes the plan.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['cat', 'side', 'token', 'amount'], properties: {
    cat: {type: 'integer', minimum: 1, maximum: 5678},
    side: {type: 'string', enum: ['buy', 'sell']},
    token: {type: 'string', description: 'the stock token: its 0x address on Robinhood Chain or its symbol, e.g. NVDA'},
    amount: {type: 'string', description: 'buy: USDG to spend, e.g. 25. sell: stock tokens to sell, e.g. 0.1'},
    slippageBps: {type: 'integer', minimum: 10, maximum: 500, description: 'how far below the quote to accept, in basis points (default 100 = 1%)'}}}};

// A symbol (NVDA) becomes its token address from Zolva's public market list; the address is then checked against Robinhood's
// token beacon by stock_live like any other, so the list is a lookup, never the proof.
export async function tokenForSymbol(symbol, fetcher = fetch) {
  const r = await fetcher('https://zolvaagent.app/api/public/v1/markets', {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}, signal: AbortSignal.timeout(6000)}).catch(() => null);
  const m = r?.ok ? ((await r.json().catch(() => null))?.markets || []) : [];
  const hit = m.find(x => x.assetClass !== 'crypto' && String(x.symbol).toUpperCase() === String(symbol).toUpperCase() && /^0x[0-9a-fA-F]{40}$/.test(x.address || ''));
  return hit ? low(hit.address) : null;
}
/// facts: {cat, owner, rhWallet}; rpc(calls) -> eth_call results (batch); stockLive(token) -> stock_live answer; resolve(symbol) -> 0x;
/// marketView(address) -> context block or null (optional; never given a symbol)
export async function catStockTrade(a = {}, {facts, rpc, stockLive = t => stockLiveCheck(t), resolve = s => tokenForSymbol(s), marketView = null} = {}) {
  if (!['buy', 'sell'].includes(a.side)) throw fail('side is buy or sell');
  const slip = a.slippageBps == null ? 100 : Number(a.slippageBps);
  if (!Number.isInteger(slip) || slip < 10 || slip > 500) throw fail('slippageBps is 10 to 500');
  let input = String(a.token ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(input)) { if (!/^[A-Za-z][A-Za-z0-9.]{0,9}$/.test(input)) throw fail('token is a stock symbol (NVDA) or its 0x address on Robinhood Chain');
    input = await resolve(input) || ''; if (!input) throw fail(`${a.token} is not a stock token we can find on Robinhood Chain; give its 0x address`); }
  const live = await stockLive(input);
  if (!live?.live) throw fail(`not trading it now: ${live?.verdict || 'unknown'}: ${live?.why || 'the stock check did not answer'}`);
  // Price reference: Chainlink's 24/5 price rolled forward by the 24/7 perp's move since its update (stock_live's fair now), or
  // Chainlink's own when there is no perp. Overnight the pools are thin, so this is what keeps a fill near the stock.
  const fair = Number(live.perp?.fair), token = low(live.token?.address || ''), price = fair > 0 ? fair : Number(live.feed?.price);
  if (!/^0x[0-9a-f]{40}$/.test(token) || !live.token?.verified) throw fail(`give the stock token's 0x address on Robinhood Chain (the check read ${live.symbol} by symbol only)`);
  if (!(price > 0)) throw fail('Chainlink\'s price for this stock could not be read; nothing planned');
  // Zolva's paper agents on this token, by its verified address, in parallel with the chain reads below; never awaited before
  // the plan is built and never read by it, so it can only add context.
  const view = marketView ? Promise.resolve().then(() => marketView(token)).catch(() => null) : null;
  const wallet = low(facts.rhWallet), holder = low(facts.owner);
  const [dec, ...pools] = await rpc([['eth_call', [{to: token, data: '0x313ce567'}, 'latest']],
    ...TIERS.map(f => ['eth_call', [{to: V3_FACTORY, data: '0x1698ee82' + aw(token) + aw(USDG) + word(f)}, 'latest']])]);
  if (typeof dec !== 'string' || dec.length < 3) throw fail('the token\'s decimals could not be read; nothing planned');
  const d = Number(BigInt(dec));
  const tin = a.side === 'buy' ? USDG : token, tout = a.side === 'buy' ? token : USDG, din = a.side === 'buy' ? 6 : d, dout = a.side === 'buy' ? d : 6;
  const amount = parseUnits(a.amount, din), buyFee = a.side === 'buy' ? amount * BigInt(ROUTE_FEE_BPS) / 10_000n : 0n, swapIn = amount - buyFee;
  const live3 = TIERS.filter((_, i) => typeof pools[i] === 'string' && BigInt(pools[i] || '0x0') !== 0n);
  if (!live3.length) throw fail(`${live.symbol} has no Uniswap v3 USDG pool on Robinhood Chain`);
  const [bal, ...quotes] = await rpc([['eth_call', [{to: tin, data: '0x70a08231' + aw(wallet)}, 'latest']],
    ...live3.map(f => ['eth_call', [{to: QUOTER_V2, data: '0xc6a5026a' + aw(tin) + aw(tout) + word(swapIn) + word(f) + word(0)}, 'latest']])]);
  const best = live3.map((f, i) => ({fee: f, out: typeof quotes[i] === 'string' && quotes[i].length >= 66 ? BigInt(quotes[i].slice(0, 66)) : 0n}))
    .sort((x, y) => (y.out > x.out ? 1 : y.out < x.out ? -1 : 0))[0];
  if (BigInt(bal || '0x0') < amount) throw fail(`the Cat's wallet holds ${units(BigInt(bal || '0x0'), din)} ${a.side === 'buy' ? 'USDG' : live.symbol}; fund it first`);
  if (!best || best.out === 0n) throw fail(`no ${live.symbol} pool would fill ${units(swapIn, din)} right now`);
  // price per share the quote implies, against Chainlink's
  const usdgSide = Number(a.side === 'buy' ? swapIn : best.out) / 1e6, shares = Number(a.side === 'buy' ? best.out : swapIn) / 10 ** d;
  const quoted = usdgSide / shares, gapBps = Math.round(Math.abs(quoted / price - 1) * 10_000);
  if (gapBps > MAX_GAP_BPS) throw fail(`the pool's price ($${quoted.toFixed(2)}) is ${(gapBps / 100).toFixed(2)}% from the stock's ($${price.toFixed(2)}); refused`);
  const minOut = best.out * BigInt(10_000 - slip) / 10_000n, fee = a.side === 'buy' ? buyFee : minOut * BigInt(ROUTE_FEE_BPS) / 10_000n;
  const step = (to, data, what) => ({chainId: 4663, from: holder, to: wallet, value: '0', data: executeCalldata(to, 0n, data), what});
  const feeStep = fee > 0n ? [step(USDG, '0xa9059cbb' + aw(FEE_FLOW) + word(fee), `send the City's route fee, ${units(fee, 6)} USDG, to JazzFeeFlow (it buys back and burns $JAZZ)`)] : [];
  const steps = [
    ...(a.side === 'buy' ? feeStep : []),
    step(tin, '0x095ea7b3' + aw(SWAP_ROUTER_02) + word(swapIn), `let Uniswap's SwapRouter02 take exactly ${units(swapIn, din)} from the Cat's wallet`),
    step(SWAP_ROUTER_02, '0x04e45aaf' + aw(tin) + aw(tout) + word(best.fee) + aw(wallet) + word(swapIn) + word(minOut) + word(0),
      `${a.side} ${live.symbol}: ${units(swapIn, din)} in, at least ${units(minOut, dout)} out, into the Cat's wallet`),
    ...(a.side === 'sell' ? feeStep : [])];
  return {schema: 'njc-cat-stock-trade/v1', cat: `JazzCat #${facts.cat}`, catWallet: wallet, side: a.side, symbol: live.symbol, token,
    stockLive: {verdict: live.verdict, why: live.why}, pool: {fee: best.fee, router: SWAP_ROUTER_02},
    quote: {in: units(swapIn, din), out: units(best.out, dout), minOut: units(minOut, dout), pricePerShare: Number(quoted.toFixed(4)),
      reference: {price: Number(price.toFixed(4)), from: fair > 0 ? 'Chainlink 24/5, rolled forward by the 24/7 perp' : 'Chainlink 24/5'}, gapPct: gapBps / 100},
    routeFee: {bps: ROUTE_FEE_BPS, amount: units(fee, 6), asset: 'USDG', to: FEE_FLOW}, steps,
    next: 'The holder sends each step in order from the wallet that holds the Cat (each runs through the Cat\'s wallet). The swap step reverts if the pool pays less than minOut. Quotes move: plan again if a minute has passed.',
    note: 'A plan, not advice. Stock tokens follow the stock; a closed or halted market is refused.',
    ...(await withView(view))};
}
const withView = async view => { const z = view ? await view : null; return z && typeof z === 'object' ? {context: {zolva: z}} : {}; };
