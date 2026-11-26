// Callout scores: what happened after someone called a coin on Robinhood Chain, rebuilt from the chain's Transfer logs alone.
// Read-only. No signer, no trade, no price API: every trade is a token leg and a quote leg (USDG or WETH) moving in
// opposite directions through the same venue (a Pons curve, the Uniswap v4 PoolManager, any pool) in the same tx.
//
// A callout is (token, a moment, optional caller wallets). The score reports, per horizon:
//   - the multiple at the horizon (last trade at or before it / the call price); a rug (≤ 0.1×) scores 0;
//   - the peak multiple inside the horizon and when it came (peaks on micro-caps are big even for a coin flip, so the
//     horizon multiple, not the peak, is the score);
// and integrity flags for the caller wallets: held the coin at the call, bought between the call and its reveal, sold
// within 24 h of the call (or the reveal). Anyone can recompute it: the method is in the answer.
export const CALLOUT_SCHEMA = 'njc-callout-score/v1';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951'; // Uniswap v4 on Robinhood Chain (Swap 0x40e9cecb…)
export const QUOTES = {[USDG]: {symbol: 'USDG', decimals: 6}, [WETH]: {symbol: 'WETH', decimals: 18}};
// New Jazz City's own wallets: if they hold a called coin, the score says so.
export const CITY_WALLETS = ['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0x1479be07e26976fd712db34f7bc1b8ac523f806e', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb'];
export const ISSUER_TOKENS = new Set(['0x1f243c6638a6becd787f326b240227687a3835bc']);
export const HORIZONS = {'1h': 3600, '24h': 86400, '7d': 7 * 86400};
export const RUG_MULTIPLE = 0.1, LOOKBACK_SECONDS = 6 * 3600, SOLD_WITHIN_SECONDS = 86400, LOG_CHUNK = 2_000_000;
const ZERO = '0x0000000000000000000000000000000000000000', DEAD = '0x000000000000000000000000000000000000dead';

const hex = n => '0x' + BigInt(n).toString(16);
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const addr = t => '0x' + t.slice(26).toLowerCase();
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const word = (d, i) => BigInt('0x' + (d.slice(2 + i * 64, 2 + i * 64 + 64) || '0'));
function str(d) { // ABI string return, or bytes32 for old tokens
  if (!d || d === '0x') return null;
  try {
    const off = Number(word(d, 0)) * 2, len = Number(BigInt('0x' + d.slice(2 + off, 2 + off + 64))) * 2;
    if (len > 0 && len < 200) return Buffer.from(d.slice(2 + off + 64, 2 + off + 64 + len), 'hex').toString('utf8');
  } catch {}
  return Buffer.from(d.slice(2, 66), 'hex').toString('utf8').replace(/\0+$/, '') || null;
}

// One batch at a time through the caller's rpc(calls) → results[] (null for an errored call).
async function one(rpc, method, params) { const [r] = await rpc([[method, params]]); return r; }

// Block at a unix time: secant steps from the head, then a short walk; the chain makes ~8 blocks a second.
export async function blockAt(ts, {rpc, head}) {
  const blk = async n => { const b = await one(rpc, 'eth_getBlockByNumber', [hex(n), false]); if (!b) throw Error('block read failed'); return {n: Number(BigInt(b.number)), t: Number(BigInt(b.timestamp))}; };
  let hi = await blk(head);
  if (ts >= hi.t) return hi;
  let lo = await blk(Math.max(1, Math.floor(hi.n - (hi.t - ts) * 8)));
  for (let i = 0; i < 8; i++) {
    if (lo.t > ts) { hi = lo; lo = await blk(Math.max(1, Math.floor(lo.n - (lo.t - ts) * 8 * 1.2) - 50)); continue; }
    const rate = (hi.n - lo.n) / Math.max(1, hi.t - lo.t), guess = Math.floor(lo.n + (ts - lo.t) * rate);
    if (guess <= lo.n || guess >= hi.n) break;
    const g = await blk(guess);
    if (g.t <= ts) lo = g; else hi = g;
    if (hi.n - lo.n <= 1) break;
  }
  return lo; // the last block at or before ts
}

async function logs(rpc, filter, from, to) {
  const out = [];
  for (let a = from; a <= to; a += LOG_CHUNK) {
    const z = Math.min(to, a + LOG_CHUNK - 1);
    const r = await one(rpc, 'eth_getLogs', [{...filter, fromBlock: hex(a), toBlock: hex(z)}]);
    if (!Array.isArray(r)) {
      if (z - a < 20_000) throw Error('log read failed');
      const mid = Math.floor((a + z) / 2);
      out.push(...await logs(rpc, filter, a, mid), ...await logs(rpc, filter, mid + 1, z));
      continue;
    }
    out.push(...r);
  }
  return out;
}

// Trades: for every tx where the token and a quote move in opposite directions at the same venue.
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

// Scoring over one quote's trades. callBlock is the call; ends are horizon end blocks (≤ head, or pending).
export function scoreTrades(trades, {callBlock, lookbackBlock, ends, head}) {
  const before = trades.filter(t => t.block <= callBlock && t.block >= lookbackBlock);
  const call = before.at(-1) || trades.find(t => t.block > callBlock) || null;
  if (!call) return {call: null};
  const callNote = before.length ? 'last trade at or before the call' : 'no trade in the 6 h before the call; first trade after it';
  const horizons = {};
  for (const [h, end] of Object.entries(ends)) {
    const inside = trades.filter(t => t.block > callBlock && t.block <= Math.min(end, head));
    const last = [...trades].reverse().find(t => t.block <= Math.min(end, head) && t.block >= call.block) || call;
    const peak = inside.reduce((p, t) => (t.price > p.price ? t : p), call);
    const low = inside.reduce((p, t) => (t.price < p.price ? t : p), call);
    const multiple = last.price / call.price, rug = multiple <= RUG_MULTIPLE;
    horizons[h] = {status: end <= head ? 'final' : 'pending', endBlock: end, multiple: round(multiple), scored: rug ? 0 : round(multiple), rug,
      peak: {multiple: round(peak.price / call.price), block: peak.block, tx: peak === call ? null : peak.tx}, low: {multiple: round(low.price / call.price)}, trades: inside.length};
  }
  return {call: {price: call.price, block: call.block, tx: call.tx, quote: call.quote, venue: call.venue, note: callNote}, horizons};
}
const round = x => Math.round(x * 10_000) / 10_000;

// Caller flags from the caller's own token Transfer logs (public RPCs keep no old state, so balances are rebuilt from logs).
export function callerFlags(callerLogs, caller, {callBlock, revealBlock, soldBy, decimals, venues}) {
  const c = caller.toLowerCase(), V = new Set(venues);
  let held = 0n, boughtBetween = 0n, sold = 0n, soldToVenue = false;
  for (const l of callerLogs) {
    const b = Number(BigInt(l.blockNumber)), from = addr(l.topics[1]), to = addr(l.topics[2]), v = BigInt(l.data);
    const d = to === c ? v : from === c ? -v : 0n;
    if (b <= callBlock) held += d;
    else if (revealBlock && b <= revealBlock && d > 0n) boughtBetween += d;
    if (b > (revealBlock || callBlock) && b <= soldBy && d < 0n) { sold -= d; if (V.has(to)) soldToVenue = true; }
  }
  const n = x => Number(x) / 10 ** decimals;
  return {wallet: c, heldAtCall: n(held), boughtBetweenCallAndReveal: revealBlock ? n(boughtBetween) : null, soldWithin24h: n(sold), soldIntoPool: soldToVenue,
    flagged: held > 0n || boughtBetween > 0n || sold > 0n};
}

export async function scoreCallout(args, {rpc, clock = () => Date.now()}) {
  const token = String(args?.token || '').toLowerCase();
  if (!isAddr(token)) throw Error('token must be a 0x address on Robinhood Chain');
  const callers = [...new Set((args.callers || []).map(a => String(a).toLowerCase()))];
  if (callers.length > 5 || callers.some(a => !isAddr(a))) throw Error('callers: up to 5 0x addresses');
  const headNum = Number(BigInt(await one(rpc, 'eth_blockNumber', []) || '0x0'));
  if (!headNum) throw Error('RPC unavailable');
  const headBlk = await one(rpc, 'eth_getBlockByNumber', [hex(headNum), false]), headTs = Number(BigInt(headBlk.timestamp));
  let callBlock, callTs;
  if (args.block != null) { callBlock = Number(args.block); const b = await one(rpc, 'eth_getBlockByNumber', [hex(callBlock), false]); callTs = Number(BigInt(b.timestamp)); }
  else { const ts = args.at ? Math.floor(Date.parse(args.at) / 1000) : NaN; if (!Number.isFinite(ts)) throw Error('at (ISO time) or block is required'); const b = await blockAt(ts, {rpc, head: headNum}); callBlock = b.n; callTs = b.t; }
  if (callBlock > headNum) throw Error('the call is in the future');
  let revealBlock = null;
  if (args.revealAt) revealBlock = (await blockAt(Math.floor(Date.parse(args.revealAt) / 1000), {rpc, head: headNum})).n;

  const [sym, dec, sup] = await rpc([['eth_call', [{to: token, data: '0x95d89b41'}, 'latest']], ['eth_call', [{to: token, data: '0x313ce567'}, 'latest']], ['eth_call', [{to: token, data: '0x18160ddd'}, 'latest']]]);
  if (!dec || dec === '0x') return {schema: CALLOUT_SCHEMA, token: {address: token}, scored: false, reason: 'not an ERC-20 on Robinhood Chain'};
  const symbol = str(sym), decimals = Number(BigInt(dec)), supply = sup && sup !== '0x' ? Number(BigInt(sup)) / 10 ** decimals : null;
  const tokenOut = {chain: 'robinhood', chainId: 4663, address: token, symbol, decimals, totalSupply: supply};
  if (ISSUER_TOKENS.has(token) || /^\$?jazz$/i.test(symbol || '')) return {schema: CALLOUT_SCHEMA, token: tokenOut, scored: false, reason: 'not scored'};

  const rate = (headNum - callBlock) / Math.max(1, headTs - callTs) || 8;
  const blocksFor = s => Math.ceil(s * (Number.isFinite(rate) && rate > 0 ? rate : 8));
  const ends = Object.fromEntries(Object.entries(HORIZONS).map(([h, s]) => [h, callBlock + blocksFor(s)]));
  const lookbackBlock = Math.max(0, callBlock - blocksFor(LOOKBACK_SECONDS));
  const to = Math.min(headNum, Math.max(...Object.values(ends)));
  const tokenLogs = await logs(rpc, {address: token, topics: [TRANSFER]}, lookbackBlock, to);

  // Venues: contracts that both send and receive the coin, the v4 PoolManager first.
  const sends = new Map(), gets = new Map();
  for (const l of tokenLogs) { const f = addr(l.topics[1]), t = addr(l.topics[2]); sends.set(f, (sends.get(f) || 0) + 1); gets.set(t, (gets.get(t) || 0) + 1); }
  const cand = [...sends.keys()].filter(a => gets.get(a) && a !== ZERO && a !== DEAD).sort((a, b) => (sends.get(b) + gets.get(b)) - (sends.get(a) + gets.get(a)));
  const ordered = [...new Set([...(cand.includes(POOL_MANAGER) ? [POOL_MANAGER] : []), ...cand])].slice(0, 6);
  const codes = ordered.length ? await rpc(ordered.map(a => ['eth_getCode', [a, 'latest']])) : [];
  const venues = ordered.filter((a, i) => codes[i] && codes[i] !== '0x').slice(0, 3);

  const quoteLogs = [];
  for (const v of venues) for (const q of [USDG, WETH]) {
    quoteLogs.push(...await logs(rpc, {address: q, topics: [TRANSFER, pad(v)]}, lookbackBlock, to), ...await logs(rpc, {address: q, topics: [TRANSFER, null, pad(v)]}, lookbackBlock, to));
  }
  const all = tradesFrom(tokenLogs, quoteLogs, venues, decimals);
  const byQuote = all.reduce((m, t) => (m[t.quote] = (m[t.quote] || 0) + 1, m), {});
  const quote = Object.keys(byQuote).sort((a, b) => byQuote[b] - byQuote[a])[0] || null;
  const trades = all.filter(t => t.quote === quote);
  const s = scoreTrades(trades, {callBlock, lookbackBlock, ends, head: headNum});

  const flags = [];
  for (const c of callers) {
    const cl = [...await logs(rpc, {address: token, topics: [TRANSFER, pad(c)]}, 0, headNum), ...await logs(rpc, {address: token, topics: [TRANSFER, null, pad(c)]}, 0, headNum)];
    flags.push(callerFlags(cl, c, {callBlock, revealBlock, soldBy: (revealBlock || callBlock) + blocksFor(SOLD_WITHIN_SECONDS), decimals, venues}));
  }
  const bals = await rpc(CITY_WALLETS.map(w => ['eth_call', [{to: token, data: '0x70a08231' + w.slice(2).padStart(64, '0')}, 'latest']]));
  const cityHolds = bals.some(b => b && b !== '0x' && BigInt(b) > 0n);

  const final = s.call ? Object.values(s.horizons).every(h => h.status === 'final') : true;
  return {
    schema: CALLOUT_SCHEMA, observedAt: new Date(clock()).toISOString(), head: headNum, token: tokenOut,
    callout: {block: callBlock, at: new Date(callTs * 1000).toISOString(), revealBlock, callers},
    scored: !!s.call, reason: s.call ? null : 'venue not covered: no USDG or WETH trade found through a pool or curve around the call',
    call: s.call ? {...s.call, mcap: supply != null ? round(s.call.price * supply) : null, mcapUnit: s.call.quote} : null,
    horizons: s.horizons || null, final,
    coverage: {venues, quote, tradesInQuote: trades.length, tradesOtherQuote: all.length - trades.length, tokenTransfers: tokenLogs.length, chunk: LOG_CHUNK},
    callerFlags: flags, flagged: flags.some(f => f.flagged),
    disclosure: cityHolds ? "New Jazz City's own wallets hold this coin." : null,
    method: 'Trades are token and quote (USDG or WETH) legs moving in opposite directions through the same contract in one transaction (a Pons curve, the Uniswap v4 PoolManager, any pool), read from Transfer logs. The call price is the last trade at or before the call (else the first after). Each horizon reports the multiple at its end, which is the score (≤ 0.1× is a rug and scores 0), plus the peak and low inside it. Caller flags come from the caller wallets\' own Transfer logs: held at the call, bought between the call and its reveal, sold within 24 h. Multiples are in the quote token. A public record, not advice.',
  };
}
