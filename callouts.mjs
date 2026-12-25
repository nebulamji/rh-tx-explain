// Cat Calls lookup (call_lookup): what happened after someone called a coin on Robinhood Chain, rebuilt from the chain's logs alone.
// Read-only. No signer, no trade, no price API.
//   - Uniswap v4 pools (where Pons coins trade after graduation, and most other pools): the pool's own Swap events carry
//     sqrtPriceX96 after every swap, so the price path is exact. Pools come from the PoolManager's Initialize events.
//   - Anything else (a Pons curve before graduation, other pools): a trade is a token leg and a quote leg (USDG or WETH)
//     moving in opposite directions through the same contract in one tx, read from Transfer logs.
// A coin has many pools, most of them empty or spam, so only venues that carry at least 5% of the window's quote volume
// count, and the series uses the quote with the most volume (USDG, or ETH counting WETH and native ETH alike).
//
// A call is (token, a moment, optional caller wallets). Per horizon the score reports the multiple at its end (the
// score; ≤ 0.1× is a rug and scores 0) and the peak and low inside it. Peaks on micro-caps are big even for a coin flip,
// so the horizon multiple, not the peak, is the score. Caller flags: held the coin at the call, bought between the call
// and its reveal, sent or sold within 24 h. Anyone can recompute it from the method in the answer.
export const CALLOUT_SCHEMA = 'njc-call-lookup/v1', METHOD_VERSION = 'callout-score-v2';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const V4_INITIALIZE = '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438';
export const V4_SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const NATIVE = '0x0000000000000000000000000000000000000000';
export const POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951'; // Uniswap v4 on Robinhood Chain
export const PONS_FACTORY = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e', PONS_LAUNCH = '0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607'; // Launch(token, curve, creator; quote, …)
// A Pons curve's own trade events: Buy data [quoteIn, tokensOut, fee, …], Sell data [tokensIn, quoteOut, fee, …].
export const PONS_BUY = '0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455', PONS_SELL = '0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df';
export const QUOTES = {[USDG]: {symbol: 'USDG', decimals: 6}, [WETH]: {symbol: 'ETH', decimals: 18}, [NATIVE]: {symbol: 'ETH', decimals: 18}};
// New Jazz City's own wallets: if they hold a called coin, the score says so.
export const CITY_WALLETS = ['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0x1479be07e26976fd712db34f7bc1b8ac523f806e', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb'];
export const ISSUER_TOKENS = new Set(['0x1f243c6638a6becd787f326b240227687a3835bc']);
export const HORIZONS = {'1h': 3600, '24h': 86400, '7d': 7 * 86400};
export const RUG_MULTIPLE = 0.1, LOOKBACK_SECONDS = 6 * 3600, SOLD_WITHIN_SECONDS = 86400, MIN_VENUE_SHARE = 0.05;
// The official RPC allows 10M-block windows for single-value topic filters (100K when a position ORs values).
export const LOG_WINDOW = 9_000_000, POOL_SEARCH_BLOCKS = 45_000_000, RPC_MAX_BATCH = 40; // the read proxy refuses batches over 40 calls
// Heavy log reads go two at a time with a short pause: bursts of six made the proxy's upstream answer 429 for whole
// scorings; two-and-pause scored a 7-day $BULL call in 24 s with no 429 (11-26).
export const BATCH = 2, PACE_MS = 250;
// ETH volume is turned into dollars before quotes are compared, at the price of Robinhood Chain's deepest WETH/USDG pool
// (Uniswap v3, token0 WETH, token1 USDG; about 9.8M USD deep on 11-26) read from its own Swap logs at the call.
export const ETH_USD_POOL = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca', V3_SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67';
// One scoring may spend this long on chain reads; past it the answer is a clear 'busy, try again' rather than no answer.
export const READ_BUDGET_MS = 40_000, BUSY_RETRY_SECONDS = 60;
// The error every failed chain read becomes: says what happened, that nothing was scored, and when to retry.
export class CalloutBusy extends Error {
  constructor(detail) { super(`Robinhood Chain's read RPC is busy or refused a read while scoring this call (${detail}). Nothing was scored; try again in about a minute.`); this.code = 'rpc-busy'; this.retryAfterSeconds = BUSY_RETRY_SECONDS; }
}

const hex = n => '0x' + BigInt(n).toString(16);
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const addr = t => '0x' + t.slice(26).toLowerCase();
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const word = (d, i) => BigInt('0x' + (d.slice(2 + i * 64, 2 + i * 64 + 64) || '0'));
const int = w => (w >= 1n << 255n ? w - (1n << 256n) : w);
const round = x => (Number.isFinite(x) ? Math.round(x * 10_000) / 10_000 : null);
const median = xs => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
function str(d) { // ABI string return, or bytes32 for old tokens
  if (!d || d === '0x') return null;
  try {
    const off = Number(word(d, 0)) * 2, len = Number(BigInt('0x' + d.slice(2 + off, 2 + off + 64))) * 2;
    if (len > 0 && len < 200) return new TextDecoder().decode(Uint8Array.from(d.slice(2 + off + 64, 2 + off + 64 + len).match(/../g).map(h => parseInt(h, 16))));
  } catch {}
  const h = d.slice(2, 66).match(/../g) || [];
  return new TextDecoder().decode(Uint8Array.from(h.map(x => parseInt(x, 16)))).replace(/\0+$/, '') || null;
}

async function one(rpc, method, params) { const [r] = await rpc([[method, params]]); return r; }

// Many filters over many windows, in batches; a window that errors (too many results) is split and re-read. A batch the
// RPC refuses whole (busy, rate limit) is retried after a pause, never split: splitting a refused batch multiplies the
// reads exactly when the RPC is asking for fewer.
export async function logsMany(rpc, jobs, {sleep = ms => new Promise(r => setTimeout(r, ms)), deadline = Infinity, now = () => Date.now()} = {}) {
  let queue = jobs.map((j, k) => ({...j, k})), out = jobs.map(() => []);
  while (queue.length) {
    const next = [];
    for (let i = 0; i < queue.length; i += BATCH) {
      const part = queue.slice(i, i + BATCH);
      let res = null, last = '';
      for (let attempt = 0; attempt < 3 && !res; attempt++) {
        if (now() > deadline) throw new CalloutBusy('the read budget ran out');
        try { res = await rpc(part.map(j => ['eth_getLogs', [{...j.filter, fromBlock: hex(j.from), toBlock: hex(j.to)}]])); }
        catch (e) { last = String(e?.message || e).slice(0, 80); await sleep(1500 * 2 ** attempt); }
      }
      if (!res) throw new CalloutBusy(last || 'log read refused');
      if (i + BATCH < queue.length) await sleep(PACE_MS);
      part.forEach((j, n) => {
        if (Array.isArray(res[n])) out[j.k].push(...res[n]);
        else if (j.to - j.from < 20_000) throw new CalloutBusy('a log read failed even at 20,000 blocks');
        else { const mid = Math.floor((j.from + j.to) / 2); next.push({...j, to: mid}, {...j, from: mid + 1}); }
      });
    }
    queue = next;
  }
  return out;
}
const windows = (filter, from, to, size = LOG_WINDOW) => {
  const w = []; for (let a = Math.max(0, from); a <= to; a += size) w.push({filter, from: a, to: Math.min(to, a + size - 1)}); return w;
};

// Block at a unix time: rounds of 32 probes in one batched read, each round narrowing the bracket 32×.
// The chain makes ~8 blocks a second; the first bracket is the estimate ± 2% of the distance, widened if it misses.
export async function blockAt(ts, {rpc, head, headTs}) {
  if (ts >= headTs) return {n: head, t: headTs};
  const est = head - (headTs - ts) * 8, spread = Math.max(2_000, (headTs - ts) * 8 * 0.02);
  const loN = Math.min(head - 1, Math.max(1, Math.floor(est - spread)));
  let lo = {n: loN, t: null}, hi = {n: Math.min(head, Math.max(loN + 1, Math.ceil(est + spread))), t: null};
  for (let round = 0; round < 12; round++) {
    // At most 32 probes a round (the read proxy refuses batches over 40): ceil, not floor, so a 33-63 block bracket is
    // probed in steps of 2, not 63 single blocks.
    const step = Math.max(1, Math.ceil((hi.n - lo.n) / 31)), ns = [];
    for (let n = lo.n; n <= hi.n; n += step) ns.push(n);
    if (ns.at(-1) !== hi.n) ns.push(hi.n);
    const res = await rpc(ns.map(n => ['eth_getBlockByNumber', [hex(n), false]]));
    const bs = ns.map((n, i) => ({n, t: res[i] ? Number(BigInt(res[i].timestamp)) : null}));
    if (bs.some(b => b.t == null)) throw Error('block read failed');
    if (bs[0].t > ts) { const d = (bs[0].t - ts) * 10 + 1_000; hi = bs[0]; lo = {n: Math.max(1, bs[0].n - d)}; continue; }
    if (bs.at(-1).t <= ts) { if (bs.at(-1).n >= head) return bs.at(-1); const d = (ts - bs.at(-1).t) * 10 + 1_000; lo = bs.at(-1); hi = {n: Math.min(head, lo.n + d)}; continue; }
    const k = bs.findIndex(b => b.t > ts);
    lo = bs[k - 1]; hi = bs[k];
    if (step === 1) break;
  }
  if (lo.t == null) throw Error('block search did not converge');
  return lo; // the last block at or before ts
}

// v4: Initialize(id, currency0, currency1, fee, tickSpacing, hooks, sqrtPriceX96, tick) → the coin's pools with a quote we price.
export function poolsFrom(initLogs, token) {
  const t = token.toLowerCase(), pools = [];
  for (const l of initLogs) {
    const c0 = addr(l.topics[2]), c1 = addr(l.topics[3]), other = c0 === t ? c1 : c1 === t ? c0 : null;
    if (!other || !QUOTES[other]) continue;
    pools.push({id: l.topics[1], tokenIs0: c0 === t, quote: other, hooks: '0x' + l.data.slice(2 + 64 * 2 + 24, 2 + 64 * 3), block: Number(BigInt(l.blockNumber))});
  }
  return pools;
}
// Swap(id, sender, amount0, amount1, sqrtPriceX96, liquidity, tick, fee): the price after the swap, in quote per token.
export function swapTrades(swapLogs, pool, decimals) {
  const q = QUOTES[pool.quote], scale = 10 ** (decimals - q.decimals), out = [];
  for (const l of swapLogs) {
    const a0 = int(word(l.data, 0)), a1 = int(word(l.data, 1)), sp = Number(word(l.data, 2)) / 2 ** 96, raw = sp * sp;
    if (!(raw > 0)) continue;
    const price = (pool.tokenIs0 ? raw : 1 / raw) * scale, qa = pool.tokenIs0 ? a1 : a0, ta = pool.tokenIs0 ? a0 : a1;
    // amounts are the pool's deltas from the swapper's side: the token amount is negative when the swapper takes the token (a buy)
    out.push({block: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex ?? '0x0')), tx: l.transactionHash, venue: 'v4:' + pool.id, quote: q.symbol,
      side: ta < 0n ? 'buy' : 'sell', price, quoteAmount: Number(qa < 0n ? -qa : qa) / 10 ** q.decimals});
  }
  return out;
}

// A Pons curve before graduation: its Buy and Sell events, in the launch's quote (native ETH, USDG, …).
export function curveTrades(curveLogs, curve, quote, decimals) {
  const q = QUOTES[quote]; if (!q) return [];
  return curveLogs.map(l => {
    const buy = l.topics[0] === PONS_BUY, a = Number(word(l.data, 0)), b = Number(word(l.data, 1));
    const quo = (buy ? a : b) / 10 ** q.decimals, tok = (buy ? b : a) / 10 ** decimals;
    return tok > 0 && quo > 0 ? {block: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex ?? '0x0')), tx: l.transactionHash, venue: 'pons:' + curve, quote: q.symbol, side: buy ? 'buy' : 'sell', price: quo / tok, quoteAmount: quo} : null;
  }).filter(Boolean);
}

// Other venues: token and quote legs in opposite directions through the same contract in one tx (kept for pools that
// are neither v4 nor a Pons curve; not used by scoreCallout today).
export function tradesFrom(tokenLogs, quoteLogs, venues, decimals) {
  const V = new Set(venues), byTx = new Map();
  const touch = tx => byTx.get(tx) || byTx.set(tx, {dT: new Map(), dQ: new Map(), block: 0, li: Infinity}).get(tx);
  for (const l of tokenLogs) {
    const t = touch(l.transactionHash), from = addr(l.topics[1]), to = addr(l.topics[2]), v = BigInt(l.data);
    t.block = Number(BigInt(l.blockNumber)); t.li = Math.min(t.li, Number(BigInt(l.logIndex ?? '0x0')));
    if (V.has(from)) t.dT.set(from, (t.dT.get(from) || 0n) - v);
    if (V.has(to)) t.dT.set(to, (t.dT.get(to) || 0n) + v);
  }
  for (const l of quoteLogs) {
    const t = byTx.get(l.transactionHash); if (!t) continue;
    const q = l.address.toLowerCase(), from = addr(l.topics[1]), to = addr(l.topics[2]), v = BigInt(l.data);
    for (const [who, s] of [[from, -1n], [to, 1n]]) if (V.has(who)) { const k = who + '|' + q; t.dQ.set(k, (t.dQ.get(k) || 0n) + s * v); }
  }
  const trades = [];
  for (const [tx, t] of byTx) for (const [venue, dT] of t.dT) {
    if (dT === 0n) continue;
    for (const q of [USDG, WETH]) { // USDG first: a route through WETH and USDG prices in dollars
      const dQ = t.dQ.get(venue + '|' + q) || 0n;
      if (dQ === 0n || (dQ > 0n) === (dT > 0n)) continue;
      const tok = Number(dT < 0n ? -dT : dT) / 10 ** decimals, quo = Number(dQ < 0n ? -dQ : dQ) / 10 ** QUOTES[q].decimals;
      if (tok > 0 && quo > 0) trades.push({block: t.block, logIndex: t.li, tx, venue, quote: QUOTES[q].symbol, side: dT < 0n ? 'buy' : 'sell', price: quo / tok, quoteAmount: quo});
      break;
    }
  }
  return trades.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

// Keep the quote with the most volume and the venues that carry ≥ 5% of it (drops empty and spam pools).
// Volumes are compared in dollars: USDG at 1, ETH at ethUsd. Without that, 300 USDG of dust pools outvoted 50 ETH
// ($85K) of a coin's real pool ($BULL, 11-26), and the score came from pools holding $10.
export function primarySeries(all, {ethUsd = null} = {}) {
  const usd = t => t.quote === 'USDG' ? t.quoteAmount : t.quote === 'ETH' && ethUsd ? t.quoteAmount * ethUsd : null;
  const quotes = new Set(all.map(t => t.quote)), unit = quotes.size > 1 && !ethUsd ? 'native' : 'usd';
  const amt = t => unit === 'usd' ? (usd(t) ?? 0) : t.quoteAmount;
  const vol = {}, venueVol = {};
  for (const t of all) { vol[t.quote] = (vol[t.quote] || 0) + amt(t); const k = t.quote + '|' + t.venue; venueVol[k] = (venueVol[k] || 0) + amt(t); }
  const quote = Object.keys(vol).sort((a, b) => vol[b] - vol[a])[0] || null;
  if (!quote) return {quote: null, venues: [], trades: []};
  const venues = Object.entries(venueVol).filter(([k, v]) => k.startsWith(quote + '|') && v >= MIN_VENUE_SHARE * vol[quote]).map(([k]) => k.slice(quote.length + 1));
  const V = new Set(venues);
  return {quote, venues, volume: vol[quote], volumeUnit: unit, volumes: vol, trades: all.filter(t => t.quote === quote && V.has(t.venue)).sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)};
}

// Scoring over one series. ends are horizon end blocks (pending while past the head).
export function scoreTrades(trades, {callBlock, lookbackBlock, ends, head, hourBlocks = 28_800}) {
  const before = trades.filter(t => t.block <= callBlock && t.block >= lookbackBlock);
  const call = before.at(-1) || trades.find(t => t.block > callBlock) || null;
  if (!call) return {call: null};
  const callNote = before.length ? 'last trade at or before the call' : 'no trade in the 6 h before the call; first trade after it';
  const horizons = {};
  for (const [h, end] of Object.entries(ends)) {
    const stop = Math.min(end, head), inside = trades.filter(t => t.block > callBlock && t.block <= stop);
    // The horizon price is the median of the trades in its last hour (at least the last 5 trades up to it), so one
    // trade at the end of a thin pool can't set the score.
    const upTo = trades.filter(t => t.block <= stop && t.block >= call.block), lastHour = upTo.filter(t => t.block > stop - hourBlocks);
    const tail = lastHour.length >= 3 ? lastHour : upTo.slice(-5);
    const close = median(tail.map(t => t.price)) ?? call.price;
    const peak = inside.reduce((p, t) => (t.price > p.price ? t : p), call), low = inside.reduce((p, t) => (t.price < p.price ? t : p), call);
    // A rug is judged on the last trade (a pulled pool's last trades crash, and the median would lag them).
    const multiple = close / call.price, lastPrice = (upTo.at(-1) || call).price, rug = multiple <= RUG_MULTIPLE || lastPrice / call.price <= RUG_MULTIPLE;
    horizons[h] = {status: end <= head ? 'final' : 'pending', endBlock: end, multiple: round(multiple), closeFrom: tail.length, scored: rug ? 0 : round(multiple), rug,
      peak: {multiple: round(peak.price / call.price), block: peak.block, tx: peak === call ? null : peak.tx}, low: {multiple: round(low.price / call.price)}, trades: inside.length};
  }
  return {call: {price: call.price, block: call.block, tx: call.tx, quote: call.quote, venue: call.venue, note: callNote}, horizons};
}

// Caller flags from the caller's own token Transfer logs (public RPCs keep no old state, so balances are rebuilt from logs).
export function callerFlags(callerLogs, caller, {callBlock, revealBlock, soldBy, decimals}) {
  const c = caller.toLowerCase();
  let held = 0n, boughtBetween = 0n, boughtAfter = 0n, sold = 0n;
  for (const l of callerLogs) {
    const b = Number(BigInt(l.blockNumber)), from = addr(l.topics[1]), to = addr(l.topics[2]), v = BigInt(l.data);
    const d = to === c && from !== c ? v : from === c && to !== c ? -v : 0n;
    if (b <= callBlock) held += d;
    else if (revealBlock && b <= revealBlock && d > 0n) boughtBetween += d;
    if (b > callBlock && b <= soldBy && d > 0n) boughtAfter += d;
    if (b > (revealBlock || callBlock) && b <= soldBy && d < 0n) sold -= d;
  }
  const n = x => Number(x) / 10 ** decimals;
  return {wallet: c, heldAtCall: n(held), boughtBetweenCallAndReveal: revealBlock ? n(boughtBetween) : null, sentOrSoldWithin24h: n(sold), boughtWithin24h: n(boughtAfter), flagged: held > 0n || boughtBetween > 0n || boughtAfter > 0n || sold > 0n};
}

// ETH/USD at a block: the last swap at or before it in the deepest WETH/USDG pool (looks back ~40 min, then ~14 h).
export async function ethUsdAt(rpc, block, opts = {}) {
  for (const back of [20_000, 400_000]) {
    const [logs] = await logsMany(rpc, [{filter: {address: ETH_USD_POOL, topics: [V3_SWAP]}, from: Math.max(0, block - back), to: block}], opts);
    const l = logs.at(-1); if (!l) continue;
    const sp = Number(word(l.data, 2)) / 2 ** 96, p = sp * sp * 10 ** (18 - 6);
    if (p > 0 && Number.isFinite(p)) return p;
  }
  return null;
}
// Tickers. A ticker resolves only to the one project HEY Research lists with exactly that ticker on Robinhood Chain and a
// VERIFIED token contract (its own site names the contract, or a deploy record in its own repo). None or several: refused,
// with every same-ticker token listed as verified or not, so nobody scores the wrong coin. ($BULL, 11-26: HEY lists two
// BULL tokens on chain 4663; one is verified.) $JAZZ never reaches this: the worker refuses it before any lookup.
export const HEY = 'https://heyresearch.xyz', TICKER_UA = 'new-jazz-city-callouts/1 (+https://njc-tx-explain.departmentofjazz.workers.dev/llms.txt)';
export class TickerError extends Error {
  constructor(message, candidates = []) { super(message); this.code = 'ticker-unresolved'; this.candidates = candidates; }
}
export async function resolveTicker(input, {fetcher = (...a) => globalThis.fetch(...a), pages = 4} = {}) {
  const sym = String(input || '').trim().replace(/^\$/, '').toUpperCase();
  if (!/^[A-Z0-9]{2,15}$/.test(sym)) throw new TickerError('token must be a 0x address on Robinhood Chain, or a ticker like $BULL');
  const items = [];
  for (let off = 0, i = 0; i < pages; i++) {
    let r;
    try { r = await fetcher(`${HEY}/api/projects?q=${encodeURIComponent(sym)}&limit=48&offset=${off}`, {headers: {accept: 'application/json', 'user-agent': TICKER_UA}, signal: AbortSignal.timeout(10_000)}); }
    catch { throw new TickerError(`HEY Research did not answer, so $${sym} could not be checked; pass the contract address`); }
    if (!r.ok) throw new TickerError(`HEY Research answered ${r.status}, so $${sym} could not be checked; pass the contract address`);
    const j = await r.json(); items.push(...(Array.isArray(j.items) ? j.items : []));
    if (j.nextOffset == null) break; off = j.nextOffset;
  }
  const seen = new Set(), same = [];
  for (const x of items) {
    const c = String(x?.token?.contractAddress || '').toLowerCase();
    if (String(x?.symbol || '').toUpperCase() !== sym || x?.token?.chainId !== 4663 || !isAddr(c) || seen.has(c)) continue;
    seen.add(c);
    same.push({contract: c, project: String(x.slug || '').slice(0, 80), verified: x.tokenVerification?.status === 'VERIFIED',
      url: /^https:\/\/heyresearch\.xyz\//.test(String(x.url || '')) ? x.url : `${HEY}/projects/${encodeURIComponent(x.slug || '')}`});
  }
  const verified = same.filter(x => x.verified);
  if (verified.length === 1) return {ticker: sym, ...verified[0], sameTickerOthers: same.filter(x => x !== verified[0]).map(({contract, project, verified}) => ({contract, project, verified}))};
  throw new TickerError(verified.length > 1
    ? `$${sym} is used by ${verified.length} verified projects on Robinhood Chain; pass the contract address of the one you mean`
    : same.length ? `No project with a verified token on Robinhood Chain uses $${sym}; pass the contract address`
    : `No project on Robinhood Chain uses $${sym} in HEY Research's list; pass the contract address`, same);
}

// Any list of calls in chunks of at most RPC_MAX_BATCH, results back in order: no read path can exceed the proxy's limit.
export const chunked = (rpc, max = RPC_MAX_BATCH) => async calls => {
  if (calls.length <= max) return rpc(calls);
  const out = []; for (let i = 0; i < calls.length; i += max) out.push(...(await rpc(calls.slice(i, i + max)))); return out;
};
export async function scoreCallout(args, {rpc: rawRpc, clock = () => Date.now()}) {
  // Every read goes through: chunks of at most 40 calls, and any transport failure becomes a clear CalloutBusy.
  const started = clock(), deadline = started + READ_BUDGET_MS, rpc = async calls => {
    if (clock() > deadline) throw new CalloutBusy('the read budget ran out');
    try { return await chunked(rawRpc)(calls); } catch (e) { throw e instanceof CalloutBusy ? e : new CalloutBusy(String(e?.message || e).slice(0, 80)); }
  };
  const logOpts = {deadline, now: clock};
  const token = String(args?.token || '').toLowerCase();
  if (!isAddr(token)) throw Error('token must be a 0x address on Robinhood Chain');
  const callers = [...new Set((args.callers || []).map(a => String(a).toLowerCase()))];
  if (callers.length > 5 || callers.some(a => !isAddr(a))) throw Error('callers: up to 5 0x addresses');
  // One batched read: the head block, the coin's symbol/decimals/supply, and the City wallets' balances of it.
  const first = await rpc([['eth_getBlockByNumber', ['latest', false]], ['eth_call', [{to: token, data: '0x95d89b41'}, 'latest']], ['eth_call', [{to: token, data: '0x313ce567'}, 'latest']], ['eth_call', [{to: token, data: '0x18160ddd'}, 'latest']],
    ...CITY_WALLETS.map(w => ['eth_call', [{to: token, data: '0x70a08231' + w.slice(2).padStart(64, '0')}, 'latest']])]);
  if (!first[0]) throw new CalloutBusy('the head block did not come back');
  const headNum = Number(BigInt(first[0].number)), headTs = Number(BigInt(first[0].timestamp));
  const [, sym, dec, sup, ...bals] = first;
  let callBlock, callTs;
  if (args.block != null) {
    callBlock = Number(args.block);
    if (!Number.isInteger(callBlock) || callBlock < 1 || callBlock > headNum) throw Error('block must be a past Robinhood Chain block');
    callTs = Number(BigInt((await one(rpc, 'eth_getBlockByNumber', [hex(callBlock), false])).timestamp));
  } else {
    const ts = args.at ? Math.floor(Date.parse(args.at) / 1000) : NaN;
    if (!Number.isFinite(ts)) throw Error('at (ISO time) or block is required');
    if (ts > headTs) throw Error('the call is in the future');
    const b = await blockAt(ts, {rpc, head: headNum, headTs}); callBlock = b.n; callTs = b.t;
  }
  const revealBlock = args.revealAt ? (await blockAt(Math.floor(Date.parse(args.revealAt) / 1000), {rpc, head: headNum, headTs})).n : null;

  if (!dec || dec === '0x') return {schema: CALLOUT_SCHEMA, token: {chain: 'robinhood', chainId: 4663, address: token}, scored: false, reason: 'not an ERC-20 on Robinhood Chain'};
  const symbol = str(sym), decimals = Number(BigInt(dec)), supply = sup && sup !== '0x' ? Number(BigInt(sup)) / 10 ** decimals : null;
  const tokenOut = {chain: 'robinhood', chainId: 4663, address: token, symbol, decimals, totalSupply: supply};
  if (ISSUER_TOKENS.has(token) || /^\$?jazz$/i.test(symbol || '')) return {schema: CALLOUT_SCHEMA, token: tokenOut, scored: false, reason: 'not scored'};

  const rate = (headNum - callBlock) / Math.max(1, headTs - callTs);
  const blocksFor = s => Math.ceil(s * (Number.isFinite(rate) && rate > 0 ? rate : 8));
  const ends = Object.fromEntries(Object.entries(HORIZONS).map(([h, s]) => [h, callBlock + blocksFor(s)]));
  const lookbackBlock = Math.max(0, callBlock - blocksFor(LOOKBACK_SECONDS)), to = Math.min(headNum, Math.max(...Object.values(ends)));

  // The coin's v4 pools and its Pons curve (if it launched on Pons): one batched read.
  const search = Math.max(0, headNum - POOL_SEARCH_BLOCKS);
  const initJobs = [2, 3].flatMap(pos => windows({address: POOL_MANAGER, topics: pos === 2 ? [V4_INITIALIZE, null, pad(token)] : [V4_INITIALIZE, null, null, pad(token)]}, search, headNum));
  const launchJobs = windows({address: PONS_FACTORY, topics: [PONS_LAUNCH, pad(token)]}, search, headNum);
  const got = await logsMany(rpc, [...initJobs, ...launchJobs], logOpts);
  const pools = poolsFrom(got.slice(0, initJobs.length).flat(), token).filter(p => p.block <= to);
  const launch = got.slice(initJobs.length, initJobs.length + launchJobs.length).flat()[0] || null;
  const curve = launch ? addr(launch.topics[2]) : null, curveQuote = launch ? '0x' + launch.data.slice(26, 66) : null;

  const swapGot = pools.length ? await logsMany(rpc, pools.map(p => ({filter: {address: POOL_MANAGER, topics: [V4_SWAP, p.id]}, from: lookbackBlock, to})), logOpts) : [];
  const v4 = pools.flatMap((p, i) => swapTrades(swapGot[i], p, decimals));

  // The Pons curve's own Buy/Sell events (two single-topic reads: an OR'd topic would cap the window at 100K blocks).
  const curveGot = curve && QUOTES[curveQuote] ? await logsMany(rpc, [PONS_BUY, PONS_SELL].map(t => ({filter: {address: curve, topics: [t]}, from: lookbackBlock, to})), logOpts) : [];
  const legs = curve ? curveTrades(curveGot.flat(), curve, curveQuote, decimals) : [];

  // Both quotes traded: read ETH/USD at the call from the deepest WETH/USDG pool's own swaps, so volumes compare in dollars.
  const quotesSeen = new Set([...v4, ...legs].map(t => t.quote));
  const ethUsd = quotesSeen.has('ETH') && quotesSeen.has('USDG') ? await ethUsdAt(rpc, callBlock, logOpts) : null;
  // Comparing ETH and USDG in raw units is the bug this rate exists to prevent: no rate, no score.
  if (quotesSeen.has('ETH') && quotesSeen.has('USDG') && !ethUsd) throw new CalloutBusy('the ETH/USD price at the call could not be read, so ETH and USDG markets could not be compared');
  const series = primarySeries([...v4, ...legs], {ethUsd});
  const s = scoreTrades(series.trades, {callBlock, lookbackBlock, ends, head: headNum, hourBlocks: blocksFor(3600)});

  const flags = [];
  if (callers.length) {
    const jobs = callers.flatMap(c => [...windows({address: token, topics: [TRANSFER, pad(c)]}, Math.max(0, headNum - POOL_SEARCH_BLOCKS), headNum), ...windows({address: token, topics: [TRANSFER, null, pad(c)]}, Math.max(0, headNum - POOL_SEARCH_BLOCKS), headNum)]);
    const res = await logsMany(rpc, jobs, logOpts), per = jobs.length / callers.length;
    callers.forEach((c, i) => flags.push(callerFlags(res.slice(i * per, (i + 1) * per).flat(), c, {callBlock, revealBlock, soldBy: (revealBlock || callBlock) + blocksFor(SOLD_WITHIN_SECONDS), decimals})));
  }
  const cityHolds = bals.some(b => b && b !== '0x' && BigInt(b) > 0n);

  return {
    schema: CALLOUT_SCHEMA, methodVersion: METHOD_VERSION, observedAt: new Date(clock()).toISOString(), head: headNum, token: tokenOut,
    callout: {block: callBlock, at: new Date(callTs * 1000).toISOString(), revealBlock, callers},
    scored: !!s.call, reason: s.call ? null : 'venue not covered: no USDG or ETH trade found in a v4 pool or supported launch curve around the call',
    call: s.call ? {...s.call, mcap: supply != null ? round(s.call.price * supply) : null, mcapUnit: s.call.quote} : null,
    horizons: s.horizons || null, final: s.call ? Object.values(s.horizons).every(h => h.status === 'final') : true,
    coverage: {quote: series.quote, venues: series.venues, trades: series.trades.length, v4Pools: pools.length, ponsCurve: curve, ponsCurveQuote: curveQuote,
      ...(ethUsd ? {ethUsd: Math.round(ethUsd * 100) / 100, ethUsdSource: 'Uniswap v3 WETH/USDG ' + ETH_USD_POOL} : {}),
      volumeByQuote: Object.fromEntries(Object.entries(series.volumes || {}).map(([q, v]) => [q, Math.round(v * 100) / 100])), volumeUnit: series.volumeUnit},
    callerFlags: flags, flagged: flags.some(f => f.flagged),
    disclosure: cityHolds ? "New Jazz City's own wallets hold this coin." : null,
    method: 'Prices come from Robinhood Chain logs only. Uniswap v4 pools: the price after every swap (sqrtPriceX96 in the pool\'s Swap event). Before graduation, curve trades are covered only for launches registered by the factory at ' + PONS_FACTORY + '. The curve’s own Buy and Sell events give the quote paid or received per token. The quote with the most volume in dollars is used (USDG, or ETH counting WETH and native ETH, converted at the deepest WETH/USDG pool\'s price at the call), and only venues with at least 5% of its volume. The call price is the last trade at or before the call (else the first after). Each horizon\'s score is its close (the median of the trades in its last hour, at least the last 5 trades) over the call price; a close or last trade at ≤ 0.1× is a rug and scores 0; the peak and low inside it are shown too. Caller flags come from the caller wallets\' own Transfer logs: held at the call, bought between the call and its reveal or within 24 h, sent or sold within 24 h. A public record, not advice.',
  };
}
