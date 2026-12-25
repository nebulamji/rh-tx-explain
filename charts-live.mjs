// Live charts for /cat (KB 1:37–1:44 PM ET 11-30): candles for $JAZZ and any Robinhood Chain coin, built live from the
// chain's own swap events; a live trade stream; trending coins; each JazzCat wallet's value and positions, priced live.
// One Durable Object (ChartsLive, id "rh") reads every Uniswap v4 (PoolManager), v3 and v2 swap on Robinhood Chain every
// few seconds while anyone is watching, folds them into 1m/5m/15m/30m/1h/6h/12h/1d candles (New York days for 6h and up),
// and pushes trades and candle updates to WebSocket subscribers. Older history comes from the box backfill in KV
// (charts:backfill:<pool>, charts:cat:<n>) or, for any other coin, from the pool's own last 24 h of swaps.
// Read only: chain reads, DexScreener's public pairs API for pool names. Holds no keys, moves nothing, signs nothing.
// Chart data, not copy: no price or returns talk belongs in captions built on it.
import {fakeToken} from './fake-tokens.mjs';
import {skeleton} from './lookalike.mjs';
import {paperEvents} from './autoportfolio-read.mjs';
import {decisionsRead, decisionsOpen, decisionsPage} from './cat-decisions.mjs';
const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
// Read budgets, in JSON-RPC calls (a batch of n costs n), refilled every second up to a burst. The read proxy serves every
// worker read (Cat records, cat_self), so this object may use only a slice of it: live d7b4c4a sent its 3-second tick,
// catch-up and naming there with no cap and saturated it ("upstream busy" on every worker read). The official RPC is the
// provider meant to carry this object, so its share is larger. A read waits its turn for the budget (reads are reserved in
// the order they ask, so the rate holds however many wait); one that would wait more than MAX_WAIT, or is bigger than the
// burst, is refused before it is sent.
// Two lanes per provider, each its own bucket: the live tick, so no queue of HTTP asks or history can hold up live charts,
// and everything else. The two lanes add up to the provider's share.
export const BUDGET = {[RPCS[0]]: {name: 'official', live: {rate: 4, burst: 40}, rest: {rate: 4, burst: 80}},
  [RPCS[1]]: {name: 'proxy', live: {rate: 0.5, burst: 20}, rest: {rate: 0.5, burst: 30}}};
export const MAX_WAIT = 60_000, READ_TIMEOUT = 15_000, CAT_DEADLINE = 20_000, CAT_INFLIGHT = 3;
export const PM = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
export const TOPIC = {
  v4: '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f',
  v3: '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67',
  v2: '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822',
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  // Cat Calls, Call Book v3 (JazzCatsCallRounds): a round sealed, a round revealed, one Cat's call scored.
  sealed: '0x4f6c6aa616d71d7c7208be3ad153a378da2f24379e3ea07ffa3085467673dfca',
  revealed: '0x3fff1c1a69bc115924d2ac8a4ac097ec74bfcfc559532b812527946973d1fad0',
  scored: '0x4a3655e27e1d909b90e6a08ce56fdd30d5e839e0f11a88119b5eea137b5fe553',
};
export const CALL_BOOK = '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca';
const HOUSE = new Set(['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0xb7e507034618e122aef4a032d1678453b3c9f60b']);   // house wallets v2, v1
const FEED = 500;
// One Call Book log → a feed item. Outcomes only: a call's asset, direction and size are the Cat's strategy and never
// appear here (KB 11-25), even after the round is revealed on chain.
export function callEvent(l, t) {
  const k = l?.topics?.[0], w = typeof l?.data === 'string' && /^0x([0-9a-fA-F]{64})*$/.test(l.data) ? words(l.data) : [];
  const base = {t, block: Number(BigInt(l.blockNumber)), tx: l.transactionHash};
  if (k === TOPIC.sealed && l.topics.length >= 3 && w.length >= 4) {
    const by = '0x' + l.topics[2].slice(26).toLowerCase();
    return {type: 'sealed', round: Number(BigInt(l.topics[1])), by, house: HOUSE.has(by), calls: Number(u256(w[1])), horizonAt: Number(u256(w[2])), mode: Number(u256(w[3])) === 0 ? 'paper' : 'live', ...base};
  }
  if (k === TOPIC.revealed && l.topics.length >= 2) return {type: 'revealed', round: Number(BigInt(l.topics[1])), ...base};
  if (k === TOPIC.scored && l.topics.length >= 3 && w.length >= 5) {
    const score = s256(w[2]), revealed = u256(w[4]) !== 0n;
    return {type: 'settled', round: Number(BigInt(l.topics[1])), index: Number(u256(w[0])), cat: Number(BigInt(l.topics[2])),
      outcome: !revealed ? 'forfeit' : score > 0n ? 'right' : score < 0n ? 'wrong' : 'flat', ...base};
  }
  return null;
}
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const NATIVE = '0x0000000000000000000000000000000000000000';
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const JAZZ_POOL = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3';
export const WETH_POOL = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca';
export const JAZZ_POOL_INIT = 122806635;   // $JAZZ's pool opened here: its whole history loads, not just the last 24 h
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', REGISTRY = '0x000000006551c19487814612e58fe06813775758', ACCOUNT_IMPL = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
const KNOWN = {
  [JAZZ_POOL]: {kind: 'v4', token0: JAZZ, token1: USDG, dec0: 18, dec1: 6, sym0: 'JAZZ', sym1: 'USDG'},
  [WETH_POOL]: {kind: 'v3', token0: WETH, token1: USDG, dec0: 18, dec1: 6, sym0: 'WETH', sym1: 'USDG'},
};
// The City's partner coins, tracked from the start so a Cat's positions price live.
export const PARTNERS = {QHOOKS: '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195', QCAT: '0x61efdbea23bbccbb091ecd480696f8d5687f3815',
  QWERTY: '0xebf69bb14d80e7c68f648fbae6050494923e480f', BRAIN: '0x42b96dbc55e79e930d866c1ee486a342366546bc', BULL: '0x30768b5482e5dd8a2487ce0be61e01fa03af37ff',
  TEXEL: '0x0ddcab9ae04bda0c87ecc1640636fa11e8e613e8', ORBIO: '0xaa07a0e9209e16ac99708c3ec70159c6ef3128a3', HEY: '0xb33eb16782776b4d738c0fd643577cb0284db610',
  FLOW: '0x47c1fd0c5c1947136c7aee3ce9046f697fc91ebe', LTNS: '0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9',
  ZOLVA: '0x8e04549484d0612be8373a0263b11928a5f7681f', UPOCH: '0xdafaa1ed0b9f5746a0cfa2be80371cf06a986977'};
// $JAZZCAT was a test (KB 11-27): never promoted, so never trending here.
const NOT_PROMOTED = new Set(['0x623bd60147c0369599016c8bb1592f5f5722acd8']);
// A coin wearing one of these names at another address is a look-alike (fake USDG exists): flagged, kept out of trending.
const OFFICIAL = {ETH: NATIVE, ETHER: NATIVE, USDG, WETH, JAZZ, ...PARTNERS};
export const TF = {'1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '6h': 21600, '12h': 43200, '1d': 86400};
const KEEP = {'1m': 1440, '5m': 864, '15m': 672, '30m': 672, '1h': 720, '6h': 480, '12h': 360, '1d': 400};
const TRADES = 200, TICK = 3000, WINDOW = 3000, SELF_BACKFILL = 700_000, TREND_BUCKET = 300, TREND_KEEP = 288;
// Memory: a tracked pool holds at most ~5,600 candles + 200 trades (~0.6 MB); 60 pools stay near 40 MB, well inside the
// 128 MB isolate with trending, names and the feed. Unwatched pools leave after 6 h (their history stays on disk).
const MAX_SOCKETS = 500, MAX_TRACKED = 60, PERSIST = 30_000;
// Per client (by connecting IP): sockets, coins watched across them, and new-coin lookups a minute; and watched coins in all,
// so live viewers can never hold every slot an HTTP ask needs; loads that displace a pool are rate limited (IP_LOADS per client,
// ALL_LOADS in all, a minute).
const IP_SOCKETS = 4, IP_WATCH = 20, WATCH_MAX = 40, IP_LOOKUPS = 10, ALL_LOOKUPS = 60, LOAD_GRACE = 600_000, IP_LOADS = 4, ALL_LOADS = 12;
// Trending: the most recently active pools, evicted least-recently-active first, bounded by pools and by 5-minute buckets.
const TREND_TOTAL = 4000, UNNAMED_MAX = 600, BUCKET_MAX = 250_000;
// A client is its IPv4 address, or its IPv6 /64 (one machine can rotate inside it).
export const clientOf = ip => {
  const s = String(ip || 'unknown').toLowerCase();
  if (!s.includes(':')) return s;
  const v4 = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return v4[1];   // an IPv4-mapped address is that IPv4 client
  const [head, tail = ''] = s.split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;   // expanded to 8 groups
  return groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}
const isAddr = s => /^0x[0-9a-f]{40}$/.test(s), isPool = s => isAddr(s) || /^0x[0-9a-f]{64}$/.test(s);
const hex = n => '0x' + n.toString(16);
const s256 = w => { const v = BigInt('0x' + w); return v >= 1n << 255n ? v - (1n << 256n) : v; };
const u256 = w => BigInt('0x' + w);
const words = data => { const d = data.slice(2), out = []; for (let i = 0; i < d.length; i += 64) out.push(d.slice(i, i + 64)); return out; };
const cors = {'access-control-allow-origin': '*', 'cache-control': 'no-store'};
const json = (body, status = 200) => Response.json(body, {status, headers: cors});
const lim = (q, def, max) => Math.max(1, Math.min(max, Math.floor(Number(q.get('limit')) || def)));   // never 0, negative or huge

// The New York offset from UTC at time t (seconds; -18000 in winter, -14400 in summer).
const ET_FULL = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'});
const ET_HOUR = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit'});   // built once: history folds call these per swap
export function etOffset(t) {
  const p = Object.fromEntries(ET_FULL.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000) - t);
}
// New York wall-clock parts of time t.
function etParts(t) {
  const p = Object.fromEntries(ET_HOUR.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return {y: +p.year, m: +p.month, d: +p.day, h: +p.hour};
}
// The UTC instant of a New York wall-clock time, using the offset in force at that instant (not at the swap's time).
export function etToUtc(y, m, d, h) {
  const wall = Date.UTC(y, m - 1, d, h) / 1000;
  let t = wall - etOffset(wall);
  t = wall - etOffset(t);
  return t;
}
// A candle's start: plain multiples below 6 h; 6 h, 12 h and 1 d start at New York midnight (and 6 AM, noon, 6 PM),
// each boundary resolved to its own UTC instant, so a day across a clock change is one candle of 23 or 25 hours.
export function bucket(t, tf) {
  const s = TF[tf];
  if (s < 21600) return Math.floor(t / s) * s;
  const {y, m, d, h} = etParts(t), step = s / 3600;
  return etToUtc(y, m, d, s >= 86400 ? 0 : Math.floor(h / step) * step);
}

// One swap log → the trader's side of it (positive = the trader received that token) and the pool price after it.
export function decodeSwap(log) {
  const t0 = log?.topics?.[0], w = typeof log?.data === 'string' && /^0x([0-9a-fA-F]{64})*$/.test(log.data) ? words(log.data) : [];
  // Topic-only reads can match any contract that emits the same event name: a log without the expected layout is skipped.
  const need = {[TOPIC.v4]: [6, 3], [TOPIC.v3]: [5, 3], [TOPIC.v2]: [4, 3]}[t0];
  if (!need || w.length < need[0] || (log.topics || []).length < need[1] || (t0 === TOPIC.v4 && !/^0x[0-9a-fA-F]{64}$/.test(log.topics[1]))) return null;
  if (t0 === TOPIC.v4) return {kind: 'v4', pool: log.topics[1].toLowerCase(), a0: s256(w[0]), a1: s256(w[1]), sp: u256(w[2])};
  if (t0 === TOPIC.v3) return {kind: 'v3', pool: log.address.toLowerCase(), a0: -s256(w[0]), a1: -s256(w[1]), sp: u256(w[2])};
  if (t0 === TOPIC.v2) return {kind: 'v2', pool: log.address.toLowerCase(), a0: u256(w[2]) - u256(w[0]), a1: u256(w[3]) - u256(w[1]), sp: null};
  return null;
}
const abs = x => (x < 0n ? -x : x);
const num = (x, d) => Number(abs(x)) / 10 ** d;
// token1 per token0, decimals applied.
export function price01(m, s) {
  if (s.sp) { const r = Number(s.sp) / 2 ** 96; return r * r * 10 ** (m.dec0 - m.dec1); }
  const x = num(s.a0, m.dec0), y = num(s.a1, m.dec1);
  return x ? y / x : null;
}
const QUOTES = [USDG, WETH, NATIVE];
// Which side is the coin and which the unit: USDG first, then WETH or native ETH.
export function sides(m) {
  const q0 = QUOTES.indexOf(m.token0), q1 = QUOTES.indexOf(m.token1);
  if (q1 >= 0 && (q0 < 0 || q1 <= q0)) return {base: 0, quote: 1};
  if (q0 >= 0) return {base: 1, quote: 0};
  return null;
}
// One trade in USD: the coin's price, the coin amount, the USD amount and the side (buy = the trader got the coin).
export function trade(m, s, ethUsd) {
  const sd = sides(m);
  if (!sd) return null;
  const p = price01(m, s);
  if (!p) return null;
  const quote = sd.quote ? m.token1 : m.token0, qUsd = quote === USDG ? 1 : ethUsd;
  if (!qUsd) return null;
  const inQuote = sd.base === 0 ? p : 1 / p;
  const aBase = sd.base === 0 ? s.a0 : s.a1, aQuote = sd.base === 0 ? s.a1 : s.a0;
  const dBase = sd.base === 0 ? m.dec0 : m.dec1, dQuote = sd.base === 0 ? m.dec1 : m.dec0;
  return {price: inQuote * qUsd, amount: num(aBase, dBase), usd: num(aQuote, dQuote) * qUsd, side: aBase > 0n ? 'buy' : 'sell',
    token: sd.base === 0 ? m.token0 : m.token1, symbol: sd.base === 0 ? m.sym0 : m.sym1, name: (sd.base === 0 ? m.name0 : m.name1) ?? null, quote: sd.quote ? m.sym1 : m.sym0};
}
// Fold one trade into a candle list (each [t, open, high, low, close, volumeUsd, trades]), keeping the newest `keep`.
export function fold(list, t, price, usd, keep) {
  const last = list[list.length - 1];
  if (last && last[0] === t) { last[2] = Math.max(last[2], price); last[3] = Math.min(last[3], price); last[4] = price; last[5] += usd; last[6] += 1; return list; }
  if (last && t < last[0]) {
    const c = list.find(x => x[0] === t);
    if (c) { c[2] = Math.max(c[2], price); c[3] = Math.min(c[3], price); c[5] += usd; c[6] += 1; }
    return list;  // an older trade only widens its own candle; it never reopens a closed close
  }
  list.push([t, price, price, price, price, usd, 1]);
  if (list.length > keep) list.splice(0, list.length - keep);
  return list;
}
// The box backfill (index lane, 12-02 1:36 AM ET, option (a)): one pool's swap logs, oldest first, folded exactly as
// ChartsLive's take() folds them (decodeSwap → trade() → fold() per timeframe; the newest TRADES trades) into the value load1
// reads from KV charts:backfill:<pool>: {candles, trades, upToBlock, firstBlock}. Pure: the caller gives each log's time
// (timeOf(log) → unix seconds) and, for a pool quoted in WETH or ETH, the ETH price at each swap (ethUsdAt(t, block, li));
// a USDG-quoted pool ($JAZZ) needs none. upToBlock must be the block through which EVERY swap of the pool was read (the
// index's head), not just the last swap's: load1 reads the pool's logs from upToBlock + 1 on. meta: knownMeta(pool), or the
// {kind, token0, token1, dec0, dec1, sym0, sym1} ChartsLive names the pool with (knownMeta(pool) for the pools it knows).
export function foldSwaps(pool, meta, logs, {timeOf, ethUsdAt = null, upToBlock, firstBlock = null} = {}) {
  if (typeof timeOf !== 'function') throw Error('foldSwaps needs timeOf(log)');
  if (!Number.isSafeInteger(upToBlock)) throw Error('foldSwaps needs upToBlock: the block every swap was read through');
  // a pool with no meta, or one quoted in WETH/ETH with no ETH price per swap, would fold to nothing and look complete (P2-2)
  const sd = meta && sides(meta);
  if (!sd) throw Error('foldSwaps needs the pool\'s meta, quoted in USDG, WETH or ETH');
  if ((sd.quote ? meta.token1 : meta.token0) !== USDG && typeof ethUsdAt !== 'function') throw Error('foldSwaps needs ethUsdAt for a pool not quoted in USDG');
  const p = String(pool).toLowerCase(), candles = {}, trades = [];
  let first = null, prev = -1;
  for (const l of logs) {
    const s = decodeSwap(l);
    if (!s || s.pool !== p) continue;
    const block = Number(BigInt(l.blockNumber)), li = Number(BigInt(l.logIndex ?? '0x0')), at = block * 1e6 + li;
    if (at <= prev) throw Error('foldSwaps needs the logs oldest first, each once');
    if (block > upToBlock) throw Error('a log after upToBlock');
    prev = at;
    const t = Math.floor(timeOf(l)), x = trade(meta, s, ethUsdAt ? ethUsdAt(t, block, li) : null);
    if (!x) continue;
    for (const tf of Object.keys(TF)) candles[tf] = fold(candles[tf] || [], bucket(t, tf), x.price, x.usd, KEEP[tf]);
    trades.push({t, block, li, tx: l.transactionHash, side: x.side, price: x.price, amount: x.amount, usd: x.usd});
    if (trades.length > TRADES) trades.splice(0, trades.length - TRADES);
    first ??= block;
  }
  return {candles, trades, upToBlock, firstBlock: firstBlock ?? first};
}
export const BACKFILL_POOLS = {[JAZZ_POOL]: {firstBlock: JAZZ_POOL_INIT}}, BACKFILL_AHEAD = 10_000;
export const knownMeta = pool => (KNOWN[String(pool).toLowerCase()] ? {...KNOWN[String(pool).toLowerCase()]} : null);   // pools the box may backfill, and where each starts

// Block times between two read headers, by straight line (windows are seconds long live, ~20 minutes in a backfill).
export function interp(anchors) {
  const a = [...anchors].sort((x, y) => x[0] - y[0]);
  return b => {
    if (b <= a[0][0]) return a[0][1];
    for (let i = 1; i < a.length; i++) if (b <= a[i][0]) { const [b0, t0] = a[i - 1], [b1, t1] = a[i]; return b1 === b0 ? t1 : t0 + (b - b0) * (t1 - t0) / (b1 - b0); }
    return a[a.length - 1][1];
  };
}
// A fake: the City blocklist names it, or its ticker reads as one of ours or a partner's (invisible and look-alike
// characters dropped, the shared skeleton) at another contract. Same rule as every holder-facing read (fake-tokens.mjs).
export function lookalike(symbol, address, name = null) {
  if (fakeToken(address, 'robinhood', {symbol, name})) return true;
  if (name != null && OFFICIAL[skeleton(String(name)).replace(/^\$/, '')] && OFFICIAL[skeleton(String(name)).replace(/^\$/, '')] !== address) return true;
  const o = OFFICIAL[skeleton(String(symbol || '')).replace(/^\$/, '')];
  return !!o && o !== address;
}
// Trending: per pool, 5-minute buckets of [swaps, usd, firstPrice, lastPrice] over 24 h.
export function trendRow(b, now, window) {
  const from = now - window;
  let n = 0, usd = 0, first = null, last = null;
  for (const [t, c] of b) { if (t + TREND_BUCKET <= from) continue; n += c[0]; usd += c[1]; if (c[2] != null && first == null) first = c[2]; if (c[3] != null) last = c[3]; }
  return {swaps: n, volumeUsd: usd, price: last, changePct: first && last ? (100 * (last - first)) / first : null};
}

async function rpcBatch(calls, fetchImpl = fetch) {
  let err, perCallSeen = false, budgetSeen = false;
  for (let i = 0; i < RPCS.length * 2; i++) {
    try {
      const r = await fetchImpl(RPCS[i % RPCS.length], {method: 'POST', headers: {'content-type': 'application/json'}, timeout: READ_TIMEOUT,   // the fetch makes the signal after any budget wait; it covers the body too
        body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))});
      if (r.status === 429 || r.status >= 500) throw Error(`HTTP ${r.status}`);
      const b = await r.json();
      if (!Array.isArray(b)) throw Error(b?.error?.message || 'not a batch answer');
      const out = [];
      for (const x of b) {
        if (x.error) {
          const m = String(x.error.message || 'error');
          // a quota or rate limit is the provider's problem: try the next one; only a range or result-size refusal splits
          if (/rate|quota|request limit|too many requests|credits|capacity/i.test(m)) throw Error(m);
          if (/revert|invalid opcode|out of gas|nonexistent|invalid token/i.test(m)) throw Object.assign(Error(m), {final: true});   // the call's own answer: never retried
          if (/block range|spans|query returned more than|results|exceed|allowed for this request|too large/i.test(m)) throw Object.assign(Error(m), {split: true});
          // any other error in a call's own slot is tagged perCall (retried; the tag is kept once seen): reading one call at a
          // time isolates it, whatever its words. kindOf treats only a revert as 'not there', so a node fault is never stored.
          throw Object.assign(Error(m), {perCall: true});
        }
        out[x.id] = x.result;
      }
      for (let k = 0; k < calls.length; k++) if (!(k in out)) throw Error('a batch answer is missing a result');   // never a partial answer
      return out;
    } catch (e) {
      if (e.split || e.final) throw e;
      err = e; if (e.perCall) perCallSeen = true; if (e.budget) budgetSeen = true;
      if (i === RPCS.length * 2 - 1) break;
      if (!e.budget) await new Promise(res => setTimeout(res, (/429|rate|quota/i.test(e.message) ? 1500 : 250) * (i + 1)));   // a rate limit waits longer; a refused budget never waits
    }
  }
  throw Object.assign(Error(`Robinhood Chain read failed: ${err?.message}`), perCallSeen ? {perCall: true} : {}, budgetSeen ? {budget: true, status: 503} : {});   // a call's own error seen on any provider stays tagged
}

// Shared state goes in chunks of 100 entries, so no single stored value nears the 128 KiB limit.
const CHUNK = 100;
function chunks(prefix, list) {
  const out = {[`${prefix}:n`]: Math.ceil(list.length / CHUNK)};
  for (let i = 0; i * CHUNK < list.length; i++) out[`${prefix}:${i}`] = list.slice(i * CHUNK, (i + 1) * CHUNK);
  return out;
}
async function unchunk(st, prefix) {
  const n = (await st.get(`${prefix}:n`)) || 0;
  if (!n) return [];
  const got = await st.get(Array.from({length: n}, (_, i) => `${prefix}:${i}`));
  return Array.from({length: n}, (_, i) => got.get(`${prefix}:${i}`) || []).flat();
}

export class ChartsLive {
  constructor(ctx, env, {fetchImpl = fetch, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutSignal = ms => AbortSignal.timeout(ms)} = {}) {
    this.ctx = ctx; this.env = env; this.now = now; this.sleep = sleep; this.timeoutSignal = timeoutSignal;
    // A plain function, never a method: Workers' fetch called as this.fetch_(…) throws "Illegal invocation" (live d7b4c4a:
    // every pool lookup and name read failed). Every RPC read also passes the budget gate here, whoever calls it.
    this.budget = new Map(); this.reads = {}; this.fetches = 0;
    // A read's timeout starts after its budget wait (review 6ebe593 P1-1: a signal made before the wait cut off reads that
    // had waited, and their reserved calls were spent for nothing). Other fetches (DexScreener) bring their own signal.
    const gated = lane => async (url, init = {}) => {
      this.fetches++;
      await this.spend(url, init, lane);
      if (init.timeout == null) return fetchImpl(url, init);
      const {timeout, ...rest} = init;
      return fetchImpl(url, {...rest, signal: this.timeoutSignal(timeout)});
    };
    this.fetch_ = gated('rest'); this.fetchLive = gated('live');
    this.meta = new Map(Object.entries(KNOWN)); this.wanted = new Map(); this.tokenPool = new Map();
    this.candles = new Map(); this.trades = new Map(); this.trend = new Map(); this.dirty = new Map(); this.stamp = 0;
    this.feed = []; this.feedSeq = 0; this.callsGap = [];
    this.decimals = new Map([[USDG, 6], [WETH, 18], [NATIVE, 18], [JAZZ, 18]]);   // known units first, whatever runs first
    this.sockets = new Map(); this.cursor = 0; this.since = null; this.persisted = 0; this.ethUsd = null; this.catCache = new Map();
    this.ready = ctx.blockConcurrencyWhile ? ctx.blockConcurrencyWhile(() => this.load()) : this.load();
  }

  async load() {
    const st = this.ctx.storage;
    this.upTo = new Map(); this.lag = new Set(); this.saved = new Set(); this.seedNext = new Map(); this.gen = new Map(); this.lookups = new Map(); this.loadedAt = new Map(); this.evicting = new Set(); this.loads = new Map(); this.trendBuckets = 0; this.kinds = new Map(); this.trendUnnamed = new Set();
    this.used = new Map(Object.entries((await st.get('used')) || {}));   // when each pool was last asked for: the 6 h keep survives a restart
    this.firstBlock = new Map(Object.entries((await st.get('firstBlock')) || {}));   // where each pool's history starts
    this.tracked = new Set((await st.get('tracked')) || []);   // the first alarm seeds $JAZZ, WETH and the partner coins with history
    for (const [k, v] of await unchunk(st, 'meta')) this.meta.set(k, v);
    for (const [k, v] of await unchunk(st, 'tokenPool')) this.tokenPool.set(k, v);
    for (const [k, rows] of await unchunk(st, 'trend')) { this.trend.set(k, new Map(rows.map(([t, n, usd, a, b]) => [t, [n, usd, a, b]]))); this.trendBuckets = (this.trendBuckets || 0) + rows.length; }   // trending survives a restart
    for (const p of [...this.tracked]) {
      const got = await st.get([...Object.keys(TF).map(tf => `c:${p}:${tf}`), 't:' + p, 'u:' + p]);
      // A pool listed without its saved mark never finished saving its history: it loads again from scratch when asked.
      if (got.get('u:' + p) == null) { this.tracked.delete(p); continue; }
      this.upTo.set(p, got.get('u:' + p)); this.saved.add(p);
      const c = {};
      for (const tf of Object.keys(TF)) { const v = got.get(`c:${p}:${tf}`); if (v) c[tf] = v; }
      this.candles.set(p, c);
      if (got.get('t:' + p)) this.trades.set(p, got.get('t:' + p));
    }
    this.ethUsd = (await st.get('ethUsd')) || null;
    this.feed = await unchunk(st, 'calls:feed'); this.feedSeq = (await st.get('calls:seq')) || 0;
    this.callsGap = (await st.get('calls:gap')) || [];
    // Where the live reader stopped, and per pool the last block folded into its saved candles: a restart resumes there,
    // never re-counting a saved swap and never leaving a hole.
    this.cursor = (await st.get('cursor')) || 0;
    for (const p of this.tracked) if ((this.upTo.get(p) ?? 0) < this.cursor) this.lag.add(p);   // behind the cursor: repair it
  }

  async persist(force = false) {
    if (!force && this.now() - this.persisted < PERSIST) return;
    this.persisted = this.now();
    const st = this.ctx.storage, puts = {};
    // One key per pool and timeframe, prices to 8 significant digits, so each value stays well inside the storage limit.
    const trim = c => [c[0], +c[1].toPrecision(8), +c[2].toPrecision(8), +c[3].toPrecision(8), +c[4].toPrecision(8), Math.round(c[5] * 100) / 100, c[6]];
    // Each pool's keys go in one put (atomic), its block mark with them; the shared state and cursor go last.
    const groups = [];
    for (const [p, stamp] of [...this.dirty]) {
      const g = {};
      for (const [tf, list] of Object.entries(this.candles.get(p) || {})) g[`c:${p}:${tf}`] = list.map(trim);
      if (this.trades.has(p)) g['t:' + p] = this.trades.get(p);
      g['u:' + p] = this.upTo.get(p) ?? null;   // the block these candles are complete through, in the same write
      groups.push({p, stamp, kv: g});
    }
    // A pool stays unsaved until the write that carries it succeeds, and a change made during the write keeps it unsaved.
    for (let i = 0; i < groups.length; i += 10) {
      const part = groups.slice(i, i + 10);
      await st.put(Object.assign({}, ...part.map(g => g.kv)));
      for (const g of part) { this.saved.add(g.p); if (this.dirty.get(g.p) === g.stamp) this.dirty.delete(g.p); }
    }
    puts.cursor = this.cursor;
    puts.tracked = [...this.tracked].filter(p => this.saved.has(p));   // only pools whose history and mark are already on disk
    this.prune();
    // Only what a restart needs, bounded: names for tracked pools plus the 500 busiest, and the coin → pool cache.
    const busy = new Set([...this.trend].sort((a, b) => b[1].size - a[1].size).slice(0, 500).map(([k]) => k));
    const sig = x => (x == null ? null : +x.toPrecision(6));
    const hot = [...this.trend].map(([k, b]) => [k, [...b.values()].reduce((s, c) => s + c[1], 0)]).sort((a, b) => b[1] - a[1]).slice(0, 150).map(([k]) => k);
    const rows = hot.map(k => [k, [...this.trend.get(k)].map(([t, c]) => [t, c[0], Math.round(c[1]), sig(c[2]), sig(c[3])])]);
    for (let i = 0; i * 7 < rows.length || i === 0; i++) puts[`trend:${i}`] = rows.slice(i * 7, (i + 1) * 7);   // 7 pools a key: < 128 KiB at 24 h
    puts['trend:n'] = Math.max(1, Math.ceil(rows.length / 7));
    Object.assign(puts, chunks('meta', [...this.meta].filter(([k, m]) => !m.unknown && (this.tracked.has(k) || busy.has(k)))),
      chunks('tokenPool', [...this.tokenPool]), chunks('calls:feed', this.feed));
    if (this.ethUsd) puts.ethUsd = this.ethUsd;
    puts['calls:seq'] = this.feedSeq;
    puts.firstBlock = Object.fromEntries([...this.firstBlock].filter(([k, v]) => v != null && (this.tracked.has(k) || this.saved.has(k))).slice(-500));
    puts['calls:gap'] = this.callsGap;
    puts.used = Object.fromEntries([...this.used].filter(([p]) => this.tracked.has(p)));   // ≤ 60 pools
    await st.put(puts);   // ≤ 50 keys (meta 6, tokenPool 20, feed 5, cursor and the rest): one atomic checkpoint
  }

  markDirty(pool) { this.dirty.set(pool, ++this.stamp); }

  // Caches stay bounded: coin lookups (negative ones expire after an hour) at 2,000, unnamed pools at 2,000, empty trend rows gone.
  prune() {
    const now = this.now();
    for (const [k, v] of this.tokenPool) if (!v.pool && v.at < now - 3600_000) this.tokenPool.delete(k);
    if (this.tokenPool.size > 2000) [...this.tokenPool].sort((a, b) => a[1].at - b[1].at).slice(0, this.tokenPool.size - 2000).forEach(([k]) => this.tokenPool.delete(k));
    if (this.wanted.size > 2000) [...this.wanted].sort((a, b) => a[1].n - b[1].n).slice(0, this.wanted.size - 2000).forEach(([k]) => this.wanted.delete(k));
    const oldest = Math.floor(now / 1000) - TREND_BUCKET * TREND_KEEP;
    for (const [k, b] of this.trend) { for (const t of b.keys()) { if (t < oldest) { b.delete(t); this.trendBuckets--; } else break; } if (!b.size) this.trend.delete(k); }
    for (const k of this.trendUnnamed) { const m = this.meta.get(k); if (!this.trend.has(k) || (m && !m.unknown)) this.trendUnnamed.delete(k); }
    const seen = new Set([...this.trend.keys(), ...this.tracked, ...(this.tracking?.keys() || []), ...Object.keys(KNOWN)]);   // in-flight loads keep their names
    for (const k of this.meta.keys()) if (!seen.has(k)) this.meta.delete(k);
  }

  // Reserves a read's cost from its RPC's budget (BUDGET) and waits until it is covered, or refuses it (over MAX_WAIT, or
  // bigger than the burst). The balance may go below zero while reads wait: each later read waits behind the earlier ones.
  // Anything else (DexScreener) is not an RPC read. Counts are per attempt (rpcBatch tries each provider twice).
  async spend(url, init, lane = 'rest') {
    const p = BUDGET[url];
    if (!p) return;
    const b = p[lane];
    let n = 1;
    try { const body = JSON.parse(init?.body); if (Array.isArray(body)) n = body.length; } catch {}
    const key = url + ' ' + lane, t = this.now(), s = this.budget.get(key) || {tokens: b.burst, at: t}, r = (this.reads[`${p.name} ${lane}`] ??= {callsSent: 0, callsRefused: 0, waitedMs: 0});
    s.tokens = Math.min(b.burst, s.tokens + Math.max(0, t - s.at) / 1000 * b.rate); s.at = t; this.budget.set(key, s);
    // The live tick borrows the rest lane's unused tokens before it waits (review 68563f8 P2-2): the provider's total
    // never grows, and an idle rest lane gives live charts its share.
    if (lane === 'live' && s.tokens < n) {
      const rb = p.rest, rk = url + ' rest', rs = this.budget.get(rk) || {tokens: rb.burst, at: t};
      rs.tokens = Math.min(rb.burst, rs.tokens + Math.max(0, t - rs.at) / 1000 * rb.rate); rs.at = t; this.budget.set(rk, rs);
      const need = n - s.tokens;   // tokens move between the lanes, never appear: the provider's total holds
      if (rs.tokens >= need) { rs.tokens -= need; s.tokens += need; }
    }
    const wait = s.tokens >= n ? 0 : ((n - s.tokens) / b.rate) * 1000;
    if (n > b.burst || wait > MAX_WAIT) { r.callsRefused += n; throw Object.assign(Error('read budget used up; try again shortly'), {budget: true, status: 503}); }
    s.tokens -= n; r.callsSent += n;
    if (wait) { r.waitedMs += Math.round(wait); await this.sleep(wait); }
  }

  // Only a live viewer (an open socket) starts the reader. An HTTP read never does: live d7b4c4a kept reading for 10 minutes
  // after any /charts/ hit, and that saturated the shared read proxy. A save alarm set later (saveSoon) is brought forward.
  async wake() {
    const at = await this.ctx.storage.getAlarm();
    // A tick already due within TICK stays as it is, so reconnecting never drives extra ticks (review 6ebe593 P3-1).
    if (!at || at > this.now() + TICK) await this.ctx.storage.setAlarm(this.now() + 50);
  }
  // What an HTTP ask learned (a coin's pool, names, a loaded chart) is saved by one alarm, which reads nothing without a viewer.
  async saveSoon() {
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(this.now() + PERSIST);
  }
  // A viewer that subscribed to nothing never gets a message, so a dead connection would keep the reader on: ping every 30 s.
  pingViewers() {
    if (this.now() - (this.lastPing || 0) < 30_000) return;
    this.lastPing = this.now();
    for (const ws of [...this.sockets.keys()]) { try { ws.send('{"type":"ping"}'); } catch { this.sockets.delete(ws); } }
  }

  async alarm() {
    await this.ready;
    this.pingViewers();   // drops a viewer whose connection is gone
    // No viewer: nothing is read. The state is saved and the reader stops until a socket opens.
    if (!this.sockets.size) { try { await this.persist(true); } catch (e) { this.lastError = `persist: ${String(e.message).slice(0, 120)}`; } return; }
    try { await this.tick(); } catch (e) { this.lastError = String(e.message).slice(0, 200); }
    this.pushPaper();
    // History work (seed loads, repairs) runs in the background: the next live tick is scheduled at once, whatever it costs.
    this.history ??= this.historyRound().catch(e => { this.lastError = `history: ${String(e.message).slice(0, 120)}`; }).finally(() => { this.history = null; });
    try { await this.persist(); } catch (e) { this.lastError = `persist: ${String(e.message).slice(0, 120)}`; }
    await this.ctx.storage.setAlarm(this.now() + TICK);
  }

  // Background history work, one round at a time: WETH/USDG first (it prices every ETH-quoted pool), then the other lagging
  // pools, then the seeds ($JAZZ, WETH and the partner coins, each retried with backoff until it loads, two a round).
  async historyRound() {
    this.lagNext ??= new Map();
    const order = [...this.lag].filter(p => (this.lagNext.get(p)?.at || 0) <= this.now()).sort((a, b) => (b === WETH_POOL) - (a === WETH_POOL) || (this.lagNext.get(a)?.at || 0) - (this.lagNext.get(b)?.at || 0));
    for (const pool of order.slice(0, 5)) {
      if (!this.tracked.has(pool)) { this.lag.delete(pool); continue; }   // dropped since the order was made: nothing to repair
      const m = this.meta.get(pool), sd = m && sides(m), quote = sd && (sd.quote ? m.token1 : m.token0);
      if (pool !== WETH_POOL && quote !== USDG && this.lag.has(WETH_POOL)) continue;   // waits until the ETH quote is repaired
      try {
        // catch up to the live cursor, again if it moved meanwhile; the pool leaves the queue with no await in between
        for (let pass = 0; pass < 5 && (this.upTo.get(pool) ?? 0) < this.cursor; pass++) await this.catchUp(pool, this.cursor);
        if ((this.upTo.get(pool) ?? 0) >= this.cursor) {
          this.lag.delete(pool);
          if (pool === WETH_POOL) { const last = this.trades.get(WETH_POOL)?.at(-1); if (last) this.ethUsd = last.price; }
          const cs = this.candles.get(pool) || {};
          this.broadcast(pool, {type: 'resync', pool, candles: Object.fromEntries(Object.keys(TF).map(tf => [tf, cs[tf]?.slice(-300) || []]))});
        }
      } catch (e) {   // back off this pool only, so a stuck one never blocks a healthy one
        const n = (this.lagNext.get(pool)?.n || 0) + 1; this.lagNext.set(pool, {n, at: this.now() + Math.min(600_000, 5_000 * 2 ** n)});
        this.lastError = `catch-up ${pool}: ${String(e.message).slice(0, 100)}`;
      }
    }
    const due = [WETH, JAZZ, ...Object.values(PARTNERS)].filter(a => !this.seedDone?.has(a) && (this.seedNext.get(a)?.at || 0) <= this.now()).slice(0, 2);
    for (const a of due) {
      this.seedDone ??= new Set();
      try {
        const p = await this.poolFor(a);
        if (!p) throw Error('no pool indexed yet');   // a miss is retried like a failure
        await this.track(p); this.seedDone.add(a);
      } catch (e) { const n = (this.seedNext.get(a)?.n || 0) + 1; this.seedNext.set(a, {n, at: this.now() + Math.min(3600_000, 30_000 * 2 ** n)}); this.lastError = `seed ${a}: ${String(e.message).slice(0, 120)}`; }
    }
  }

  // One read of every swap since the last one, folded and pushed.
  async tick() {
    const [headHex] = await rpcBatch([['eth_blockNumber', []]], this.fetchLive);
    const head = Number(BigInt(headHex));
    if (!this.cursor) this.cursor = head - 20;
    if (head <= this.cursor) return;
    let from = this.cursor + 1;
    if (head - from > WINDOW) {
      // After a pause: every tracked pool catches up from its own swaps (exact), chain-wide trending restarts here.
      this.gap = {from, to: head - WINDOW};
      for (const pool of this.tracked) this.lag.add(pool);
      this.callsGap.push([from, head - WINDOW - 1]);   // the skipped blocks only: the live read starts at head - WINDOW
      from = head - WINDOW;
      this.cursor = from - 1;   // the pause now belongs to the repair queue, so a failed live read can't queue it twice
    }
    // Any tracked pool whose saved mark is behind this window (a cold start, a pool loaded before the first tick) repairs
    // from its own swaps; live trades skip it until then.
    for (const pool of this.tracked) if ((this.upTo.get(pool) ?? 0) < from - 1) this.lag.add(pool);
    // Read in pieces: a piece the node refuses or caps is halved; the cursor moves only through pieces read in full.
    const got = [];
    let a = from, span = head - from + 1;
    while (a <= head) {
      const b = Math.min(head, a + span - 1), range = {fromBlock: hex(a), toBlock: hex(b)};
      try {
        const [l4, l3, l2, h0, h1, c1, c2, c3] = await rpcBatch([
          ['eth_getLogs', [{address: PM, topics: [TOPIC.v4], ...range}]], ['eth_getLogs', [{topics: [TOPIC.v3], ...range}]], ['eth_getLogs', [{topics: [TOPIC.v2], ...range}]],
          ['eth_getBlockByNumber', [hex(a), false]], ['eth_getBlockByNumber', [hex(b), false]],
          ...[TOPIC.sealed, TOPIC.revealed, TOPIC.scored].map(t => ['eth_getLogs', [{address: CALL_BOOK, topics: [t], ...range}]])], this.fetchLive);
        if ([l4, l3, l2, c1, c2, c3].some(x => !Array.isArray(x) || x.length >= 10_000)) throw Object.assign(Error('capped'), {split: true});
        const at = interp([[a, Number(BigInt(h0.timestamp))], [b, Number(BigInt(h1.timestamp))]]);
        // Candles and Calls events get each block's own time; trending (5-minute buckets) uses the line between the ends.
        const exact = new Set([...l4, ...l3, ...l2].filter(l => { const d = decodeSwap(l); return d && this.tracked.has(d.pool); })
          .concat(c1, c2, c3).map(l => Number(BigInt(l.blockNumber))));
        const times = new Map();
        const want = [...exact];   // every one: the window is at most 3,000 blocks
        for (let i = 0; i < want.length; i += 20) {   // 20 a batch: inside every lane's burst
          const hs = await rpcBatch(want.slice(i, i + 20).map(x => ['eth_getBlockByNumber', [hex(x), false]]), this.fetchLive);
          want.slice(i, i + 20).forEach((x, j) => times.set(x, Number(BigInt(hs[j].timestamp))));
        }
        got.push(...[...l4, ...l3, ...l2, ...c1, ...c2, ...c3].map(l => { const bn = Number(BigInt(l.blockNumber)); return [l, times.get(bn) ?? Math.floor(at(bn))]; }));
        this.since ??= Math.floor(at(a));
        a = b + 1;
      } catch (e) {
        if (!e.split || span <= 1) { if (a === from) throw e; break; }
        span = Math.max(1, Math.floor(span / 2));
      }
    }
    const through = a - 1;
    got.sort((x, y) => Number(BigInt(x[0].blockNumber) - BigInt(y[0].blockNumber)) || Number(BigInt(x[0].logIndex) - BigInt(y[0].logIndex)));
    for (const [l, t] of got) {
      try { if (l.address?.toLowerCase() === CALL_BOOK) this.call(l, t); else this.take(l, t); } catch { /* one bad log never holds the cursor */ }
    }
    this.cursor = through;
    for (const pool of this.tracked) if (!this.lag.has(pool) && (this.upTo.get(pool) ?? 0) < through) this.upTo.set(pool, through);
    // A pool behind its mark (a pause, a failed read) catches up from its own swaps in the background history round; until
    // then live trades skip it, so the repair can't count anything twice.
    this.evict();
    // Calls repair and naming read on the rest lane: in the background, so outside load never holds the live loop
    // (review 68563f8 P2-1), one round at a time.
    this.side ??= Promise.all([this.repairCalls(), this.resolve()]).catch(() => {}).finally(() => { this.side = null; });
    this.pushPeriodic().catch(() => {});
  }

  // Seals, reveals and settlements from a pause, read from the Call Book itself and added to the feed (marked late), oldest
  // range first; a failed read keeps the range for the next tick.
  async repairCalls() {
    if (!this.callsGap.length) return;
    const [from, to] = this.callsGap[0];
    try {
      const logs = [];
      for (const t of [TOPIC.sealed, TOPIC.revealed, TOPIC.scored]) logs.push(...await this.poolLogs({address: CALL_BOOK, topics: [t]}, from, to));
      logs.sort((x, y) => Number(BigInt(x.blockNumber) - BigInt(y.blockNumber)) || Number(BigInt(x.logIndex) - BigInt(y.logIndex)));
      const at = logs.length ? await this.anchors(from, to, logs.map(l => Number(BigInt(l.blockNumber)))) : null;
      for (const l of logs) this.call(l, Math.floor(at(Number(BigInt(l.blockNumber)))), {late: true});
      this.callsGap.shift();
    } catch (e) { this.lastError = `calls repair ${from}-${to}: ${String(e.message).slice(0, 100)}`; }
  }

  // One tracked pool's own swaps from its last folded block to `to`, folded as history (never counted as live trending).
  // Read first, fold after: a failed read changes nothing and the pool stays behind its mark to try again.
  async catchUp(pool, to) {
    const m = this.meta.get(pool), from = (this.upTo.get(pool) ?? to) + 1, g0 = this.gen.get(pool) || 0;
    if (!m || m.unknown || from > to || !this.tracked.has(pool)) return;
    const logs = await this.poolLogs(m.kind === 'v4' ? {address: PM, topics: [TOPIC.v4, pool]} : {address: pool, topics: [TOPIC[m.kind]]}, from, to);
    const at = logs.length ? await this.anchors(from, to, logs.map(l => Number(BigInt(l.blockNumber)))) : null;
    // Dropped (or dropped and loaded again) while this read: its mark is not this repair's to move, or a gap would be saved.
    if (!this.tracked.has(pool) || (this.gen.get(pool) || 0) !== g0) return;
    for (const l of logs) { try { this.take(l, Math.floor(at(Number(BigInt(l.blockNumber)))), {live: false, repair: true}); } catch { /* skip a bad log */ } }
    this.upTo.set(pool, to); this.markDirty(pool);
  }

  // Full: the least recently asked-for pool that nobody is watching, isn't a seed and was loaded at least LOAD_GRACE ago gives
  // up its slot (its history stays on disk). Asks never extend that grace, so asking again can't hold a slot: a pool is
  // protected only for its first 10 minutes, which also bounds reloads. Watched pools stay (WATCH_MAX in all).
  // Returns true (a slot is free now), false (none can be freed), or a promise: a pool with unsaved candles is saved first,
  // then dropped if it is still free to drop.
  makeRoom() {
    const now = this.now(), watched = () => new Set([...this.sockets.values()].flatMap(sub => [...sub.pools]));
    const seeds = new Set([JAZZ_POOL, WETH_POOL, ...Object.values(PARTNERS).map(a => this.tokenPool.get(a)?.pool).filter(Boolean)]);
    // The grace is capped across all clients: of the unwatched pools, all but the oldest-loaded one may be graced, so there
    // is always one an ask can take (and new loads are rate limited, so this can't churn).
    const gracedSet = w => {
      const un = [...this.tracked].filter(p => !seeds.has(p) && !w.has(p) && now - (this.loadedAt.get(p) || 0) < LOAD_GRACE).sort((a, b) => (this.loadedAt.get(b) || 0) - (this.loadedAt.get(a) || 0));
      const unwatched = [...this.tracked].filter(p => !seeds.has(p) && !w.has(p)).length;
      return new Set(un.slice(0, Math.max(0, unwatched - 1)));
    };
    const freeNow = (p, w, g = gracedSet(w)) => this.tracked.has(p) && !seeds.has(p) && !w.has(p) && !this.evicting.has(p) && !g.has(p);
    const w = watched();
    const free = [...this.tracked].filter(p => freeNow(p, w)).sort((a, b) => (this.dirty.has(a) - this.dirty.has(b)) || (this.used.get(a) || 0) - (this.used.get(b) || 0));
    if (!free.length) return false;
    const p = free[0];
    if (!this.dirty.has(p)) { this.drop(p); return true; }
    this.evicting.add(p);   // no other ask picks the same pool while it saves
    return this.persist(true).then(() => {
      this.evicting.delete(p);
      if (this.dirty.has(p) || !freeNow(p, watched())) return false;   // watched (or newly graced) meanwhile: it stays; an ask alone doesn't keep it
      this.drop(p); return true;
    }, () => { this.evicting.delete(p); return false; });
  }
  // A pool stops being read live: its saved history stays on disk (with its own mark) and comes back on the next ask.
  drop(p) {
    this.tracked.delete(p); this.candles.delete(p); this.trades.delete(p); this.lag.delete(p); this.used.delete(p); this.upTo.delete(p);
    this.gen.set(p, (this.gen.get(p) || 0) + 1);   // a repair in flight for it no longer moves its mark
    this.loadedAt.delete(p);
  }

  // Pools nobody has asked for in 6 hours stop being read live (their saved history stays and resumes on the next ask).
  evict() {
    const now = this.now();
    if (now - (this.lastEvict || 0) < 60_000) return;
    this.lastEvict = now;
    const watched = new Set([...this.sockets.values()].flatMap(sub => [...sub.pools]));
    const seeds = new Set([JAZZ_POOL, WETH_POOL, ...Object.values(PARTNERS).map(a => this.tokenPool.get(a)?.pool).filter(Boolean)]);
    for (const pool of this.tracked) {
      if (seeds.has(pool) || watched.has(pool) || this.dirty.has(pool) || now - (this.used.get(pool) || 0) < 6 * 3600_000) continue;   // unsaved data waits for the next save
      this.drop(pool);
    }
  }

  // Block times for history: the exact header of every block that holds a swap (up to 2,500 blocks), else a header every
  // 2,000 blocks (~4 minutes at ~8 blocks a second) with a straight line between, which keeps a swap within seconds of its time.
  async anchors(from, to, blocks = []) {
    const uniq = [...new Set(blocks)].sort((x, y) => x - y);
    const marks = uniq.length && uniq.length <= 2500 ? uniq : [];
    if (!marks.length) { for (let b = from; b < to; b += 2_000) marks.push(b); marks.push(to); }
    const hs = [];
    for (let i = 0; i < marks.length; i += 20) {   // paced: a long history is read without bursting the node
      hs.push(...await rpcBatch(marks.slice(i, i + 20).map(b => ['eth_getBlockByNumber', [hex(b), false]]), this.fetch_));
      if (i + 20 < marks.length) await new Promise(res => setTimeout(res, 150));
    }
    return interp(marks.map((b, i) => [b, Number(BigInt(hs[i].timestamp))]));
  }

  // ETH in USD at time t, known at t: the last WETH/USDG trade at or before it, else the close of the last candle that had
  // finished by then. Nothing later than t ever prices a swap at t (live trades use the latest).
  ethAt(t, block = null, li = Infinity) {
    const tr = this.trades.get(WETH_POOL) || [];
    // in chain order when the swap's place is known (a WETH swap later in the same block never prices an earlier one)
    const before = x => (block != null && x.block != null ? x.block < block || (x.block === block && (x.li ?? -1) < li) : x.t <= t);
    if (tr.length && before(tr[0])) {
      let lo = 0, hi = tr.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (before(tr[mid])) lo = mid; else hi = mid - 1; }
      return tr[lo].price;
    }
    const c = this.candles.get(WETH_POOL) || {};
    for (const tf of ['1m', '5m', '1h', '1d']) {
      const l = c[tf], span = TF[tf];
      // a candle's end is the next one's start: for 6 h and up, the next New York boundary (a 23- or 25-hour day included)
      const end = c0 => (span < 21600 ? c0 + span : bucket(c0 + span + 3600, tf));
      if (!l?.length || end(l[0][0]) > t) continue;
      let lo = 0, hi = l.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (end(l[mid][0]) <= t) lo = mid; else hi = mid - 1; }
      return l[lo][4];
    }
    return null;
  }

  take(l, t, {live = true, into = null, repair = false, meta = null} = {}) {
    const s = decodeSwap(l);
    if (!s) return;
    const m = (meta && s.pool === into?.pool ? meta : null) || this.meta.get(s.pool);
    const tally = (usd, price) => { if (live) this.count(s.pool, t, usd, price); };
    if (!m) { if (!this.wanted.has(s.pool)) this.wanted.set(s.pool, {kind: s.kind, n: 0}); this.wanted.get(s.pool).n++; return tally(0, null); }
    if (m.unknown) return tally(0, null);
    const block = Number(BigInt(l.blockNumber));
    if (!into && this.tracked.has(s.pool) && block <= (this.upTo.get(s.pool) ?? -1)) return;   // already counted and folded
    const lagging = !into && !repair && this.tracked.has(s.pool) && this.lag.has(s.pool);
    if (s.pool === WETH_POOL && live) { const p = price01(m, s); if (p) this.ethUsd = p; }
    const x = trade(m, s, live ? this.ethUsd : this.ethAt(t, block, Number(BigInt(l.logIndex ?? '0x0'))));
    if (!x) return tally(0, null);
    tally(x.usd, x.price);   // trending counts every live swap at its value, a lagging pool's included
    if (lagging) return;      // its candles and trades come from the repair (which never counts trending)
    if (!into && !this.tracked.has(s.pool)) return;
    const cs = into?.candles || this.candles.get(s.pool) || {};
    for (const tf of Object.keys(TF)) cs[tf] = fold(cs[tf] || [], bucket(t, tf), x.price, x.usd, KEEP[tf]);
    const row = {t, block, li: Number(BigInt(l.logIndex ?? '0x0')), tx: l.transactionHash, side: x.side, price: x.price, amount: x.amount, usd: x.usd};
    const tr = into?.trades || this.trades.get(s.pool) || [];
    tr.push(row); if (tr.length > TRADES) tr.splice(0, tr.length - TRADES);
    if (into) return;
    this.candles.set(s.pool, cs); this.trades.set(s.pool, tr); this.markDirty(s.pool);
    if (live) this.broadcast(s.pool, {type: 'trade', token: x.token, symbol: x.symbol, lookalike: lookalike(x.symbol, x.token, x.name), pool: s.pool, ...row,
      candles: Object.fromEntries(Object.keys(TF).map(tf => [tf, cs[tf][cs[tf].length - 1]]))});
  }

  // A Cat Calls event: into the feed (the newest 500) and out to every viewer who asked for calls.
  call(l, t, {late = false} = {}) {
    const e = callEvent(l, t);
    if (!e) return;
    const id = `${Number(BigInt(l.blockNumber))}:${l.transactionHash}:${Number(BigInt(l.logIndex ?? '0x0'))}`;
    this.feedIds ??= new Set(this.feed.map(x => x.id));
    if (this.feedIds.has(id)) return;   // the same log, read twice (a repair next to a live read), is published once
    const item = {seq: ++this.feedSeq, id, logIndex: Number(BigInt(l.logIndex ?? '0x0')), ...e, ...(late ? {late: true} : {})};
    this.feed.push(item); this.feedIds.add(id);
    if (this.feed.length > FEED) {
      // keep the newest 500 by block: a repaired pause never pushes out newer settlements
      this.feed.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
      for (const x of this.feed.splice(0, this.feed.length - FEED)) this.feedIds.delete(x.id);
    }
    const msg = JSON.stringify({...item, type: 'call', event: item.type});   // on the socket every Calls message is type "call"; event says which
    for (const [ws, sub] of this.sockets) if (sub.calls) { try { ws.send(msg); } catch { this.sockets.delete(ws); } }
  }

  count(pool, t, usd, price) {
    const m = this.meta.get(pool), unnamed = !m || m.unknown;
    let b = this.trend.get(pool);
    if (!b) {
      // A new pool always gets in: the least recently active pool makes room (anyone can emit swap-shaped logs, so unnamed
      // pools, which trending never shows, have a share of their own).
      if (unnamed && this.trendUnnamed.size >= UNNAMED_MAX) { const out = this.trendUnnamed.values().next().value; if (out) this.trendDrop(out); }
      b = new Map();
      if (unnamed) this.trendUnnamed.add(pool);
    }
    const k = Math.floor(t / TREND_BUCKET) * TREND_BUCKET;
    let c = b.get(k);
    if (!c) { c = [0, 0, null, null]; b.set(k, c); this.trendBuckets++; }
    c[0]++; c[1] += usd; if (price != null) { if (c[2] == null) c[2] = price; c[3] = price; }
    const keep = unnamed ? 12 : TREND_KEEP;   // an unnamed pool (never shown) keeps its last hour only, so spam can't crowd the bucket budget
    for (const key of b.keys()) { if (key < k - TREND_BUCKET * keep) { b.delete(key); this.trendBuckets--; } else break; }
    this.trend.delete(pool); this.trend.set(pool, b);   // most recently active last
    if (this.trendUnnamed.has(pool)) { this.trendUnnamed.delete(pool); if (unnamed) this.trendUnnamed.add(pool); }
    while ((this.trend.size > TREND_TOTAL || this.trendBuckets > BUCKET_MAX) && this.trend.size > 1) {
      const out = this.trend.keys().next().value;   // least recently active
      if (out === pool) break;
      this.trendDrop(out);
    }
  }
  trendDrop(k) { const b = this.trend.get(k); if (b) this.trendBuckets -= b.size; this.trend.delete(k); this.trendUnnamed.delete(k); }

  // Name the busiest unnamed pools through DexScreener's public pairs API (30 a call), decimals from chain.
  async resolve(limit = 10, only = null) {   // 10 a tick: about 40 reads at most, inside the budget
    const now = this.now();
    if ((this.resolveWait || 0) > now) return;   // the index said no (a rate limit, an error): wait, never read it as "no such pair"
    const todo = (only ? only.filter(p => this.wanted.has(p)).map(p => [p, this.wanted.get(p)]) : [...this.wanted].sort((a, b) => b[1].n - a[1].n))
      .filter(([, w]) => !w.retryAt || w.retryAt < now).slice(0, limit);
    if (!todo.length) return;
    let pairs = [];
    try {
      const r = await this.fetch_(`https://api.dexscreener.com/latest/dex/pairs/robinhood/${todo.map(([p]) => p).join(',')}`, {signal: AbortSignal.timeout(10_000)});
      const body = r.ok ? await r.json().catch(() => null) : null;
      if (!body || (body.pairs != null && !Array.isArray(body.pairs))) { this.resolveWait = now + 60_000; return; }
      pairs = body.pairs || [];
    } catch { this.resolveWait = now + 60_000; return; }   // no answer (a timeout, a reset): wait too, so live ticks never stall on it
    const byId = new Map(pairs.map(p => [String(p.pairAddress).toLowerCase(), p]));
    const need = new Set();
    for (const [p] of todo) { const d = byId.get(p); if (d) { need.add(String(d.baseToken.address).toLowerCase()); need.add(String(d.quoteToken.address).toLowerCase()); } }
    const dec = this.decimals;
    const ask = [...need].filter(a => !dec.has(a) && isAddr(a));
    if (ask.length) {
      try {
        // one token at a time: a token whose decimals() reverts holds back only its own pools
        await Promise.all(ask.map(async a => {
          const r = await rpcBatch([['eth_call', [{to: a, data: '0x313ce567'}, 'latest']]], this.fetch_).then(x => x[0], () => null);
          const v = r && r !== '0x' && r.length <= 66 ? Number(BigInt(r)) : null;
          if (v != null && v <= 36) dec.set(a, v);
        }));
      } catch { /* each pool below backs off on its own if its decimals are missing */ }
    }
    let v4Looks = 0;
    for (const [p, w] of todo) {
      const d = byId.get(p);
      if (!d) { this.wanted.set(p, {...w, retryAt: now + 10 * 60_000}); continue; }
      const b = String(d.baseToken.address).toLowerCase(), q = String(d.quoteToken.address).toLowerCase();
      // The pool's own token order, from chain: v2/v3 token0()/token1(); v4 its Initialize event (five a round). The index
      // can report WETH for a v4 pool's native ETH side, so its addresses are never sorted into an order.
      let pair = null;
      if (w.kind === 'v4') { if (v4Looks++ < 5) pair = await this.v4Currencies(p).catch(() => null); }
      else pair = await Promise.all(['0x0dfe1681', '0xd21220a7'].map(sel => rpcBatch([['eth_call', [{to: p, data: sel}, 'latest']]], this.fetch_).then(r => '0x' + String(r[0]).slice(-40).toLowerCase()))).catch(() => null);
      if (!pair) { this.wanted.set(p, {...w, retryAt: now + 2 * 60_000}); continue; }
      const [token0, token1] = pair;
      const side = a => (a === b ? 'base' : a === q ? 'quote' : a === NATIVE && (b === WETH || q === WETH) ? (b === WETH ? 'base' : 'quote') : null);
      if (!side(token0) || !side(token1)) { this.wanted.set(p, {...w, retryAt: now + 10 * 60_000}); continue; }   // the index and the chain disagree: not named
      const sym = a => (a === NATIVE ? 'ETH' : side(a) === 'base' ? d.baseToken.symbol : d.quoteToken.symbol), nm = a => (a === NATIVE ? 'Ether' : (side(a) === 'base' ? d.baseToken.name : d.quoteToken.name) ?? null);
      if (!dec.has(token0) || !dec.has(token1)) { this.wanted.set(p, {...w, retryAt: now + 10 * 60_000}); continue; }
      this.meta.set(p, {kind: w.kind, token0, token1, dec0: dec.get(token0), dec1: dec.get(token1), sym0: sym(token0), sym1: sym(token1), name0: nm(token0), name1: nm(token1)});
      this.wanted.delete(p);
    }
  }

  // A v4 pool's currencies, from its Initialize event at the PoolManager (one-topic reads in 9M-block windows).
  async v4Currencies(id) {
    const [h] = await rpcBatch([['eth_blockNumber', []]], this.fetch_), head = Number(BigInt(h));
    for (let a = head > 100_000_000 ? 100_000_000 : 0; a <= head; a += 9_000_000) {   // the PoolManager is younger than block 100M
      const [ls] = await rpcBatch([['eth_getLogs', [{address: PM, topics: ['0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438', id], fromBlock: hex(a), toBlock: hex(Math.min(head, a + 8_999_999))}]]], this.fetch_);
      if (ls?.length) return ['0x' + ls[0].topics[2].slice(26).toLowerCase(), '0x' + ls[0].topics[3].slice(26).toLowerCase()];
    }
    return null;
  }

  // The deepest Robinhood Chain pool for a coin, against USDG or WETH/ETH (cached for an hour).
  async poolFor(token) {
    if (token === JAZZ) return JAZZ_POOL;
    if (token === WETH) return WETH_POOL;
    const hit = this.tokenPool.get(token);
    if (hit && hit.at > this.now() - 3600_000) return hit.pool;
    const r = await this.fetch_(`https://api.dexscreener.com/latest/dex/tokens/${token}`, {signal: AbortSignal.timeout(10_000)});
    const body = r.ok ? await r.json().catch(() => null) : null;
    if (!body || (body.pairs != null && !Array.isArray(body.pairs))) throw Object.assign(Error('the pool index did not answer; try again shortly'), {status: 503});   // never cached as "no pool"
    const ps = (body.pairs || []).filter(p => p.chainId === 'robinhood' && ['v2', 'v3', 'v4'].includes((p.labels || [])[0] || (p.dexId === 'uniswap' ? 'v2' : '')))
      .filter(p => QUOTES.includes(String(p.quoteToken.address).toLowerCase()) || QUOTES.includes(String(p.baseToken.address).toLowerCase()))
      .sort((a, b) => ((b.liquidity || {}).usd || 0) - ((a.liquidity || {}).usd || 0));
    const p = ps[0];
    if (!p) { this.tokenPool.set(token, {pool: null, at: this.now()}); return null; }
    const pool = String(p.pairAddress).toLowerCase();
    if (!this.meta.has(pool) && !this.wanted.has(pool)) this.wanted.set(pool, {kind: await this.kindOf(pool), n: 1});
    this.tokenPool.set(token, {pool, at: this.now()});
    return pool;
  }

  // Start building a pool's candles: the box backfill from KV, else the pool's own last 24 h of swaps. The history is
  // built off to the side, caught up to the live cursor, and switched on in one synchronous step, so no live trade is lost
  // or counted twice while it loads.
  track(pool, ip = null, charged = false) {
    if (this.tracked.has(pool)) { this.used.set(pool, this.now()); return Promise.resolve(); }
    this.tracking ??= new Map();
    if (!this.tracking.has(pool)) {
      if (this.tracked.size + this.tracking.size >= MAX_TRACKED) {
        // Full: this load has to displace a pool. Only such loads are rate limited (a viewer opening coins while there is
        // room is never held back). The charge is taken before anything is displaced and given back if nothing was; a
        // charged ask displaces at most one pool, and if another ask took that slot meanwhile it is refused, not retried.
        const full = Object.assign(Error('too many coins tracked right now; try again shortly'), {status: 503});
        if (charged) return Promise.reject(full);
        if (ip && !this.loadOk(ip)) return Promise.reject(Object.assign(Error('loading too many coins right now; try again in a minute'), {status: 429}));
        const room = this.makeRoom();
        if (room === false) { if (ip) this.loadRefund(ip); return Promise.reject(full); }
        if (room !== true) return room.then(ok => { if (!ok) { if (ip) this.loadRefund(ip); return Promise.reject(full); } return this.track(pool, ip, true); });
      }
      this.tracking.set(pool, this.load1(pool).finally(() => this.tracking.delete(pool)));   // the slot is held while it loads, freed if it fails
    }
    return this.tracking.get(pool);
  }

  async load1(pool) {

    if (!this.meta.get(pool)) {
      const w = this.wanted.get(pool);
      if (w?.retryAt > this.now()) throw Object.assign(Error('this pool is not named yet; try again in a few minutes'), {status: 503});   // a miss is remembered, not re-asked
      if (!w) this.wanted.set(pool, {kind: await this.kindOf(pool), n: 1});
      await this.resolve(1, [pool]);   // this pool alone: an ask never jumps ahead of the pools seen on chain
    }
    const m = this.meta.get(pool);
    if (!m || m.unknown) throw Object.assign(Error('this pool is not named yet; try again in a minute'), {status: 503});
    if (!m.kind) throw Object.assign(Error('this pool is not a Uniswap v2, v3 or v4 pool'), {status: 404});
    if (!sides(m)) throw Object.assign(Error('this pool is not quoted in USDG, WETH or ETH, so it is not charted'), {status: 400});   // before any history or slot
    const sd = sides(m), quote = sd && (sd.quote ? m.token1 : m.token0);
    if (pool !== WETH_POOL && quote !== USDG) {
      await this.track(WETH_POOL);   // ETH-quoted history is priced at its own time…
      if (this.lag.has(WETH_POOL)) throw Object.assign(Error('the ETH price history is catching up; try again in a minute'), {status: 503});   // …never at a stale one
    }
    let back = null;
    try { back = this.env.USAGE ? await this.env.USAGE.get('charts:backfill:' + pool, 'json') : null; } catch { back = null; }
    const into = {pool, candles: this.candles.get(pool) || {}, trades: this.trades.get(pool) || []};
    let upTo;
    // An evicted pool's saved history comes back from storage and resumes from its own mark.
    const saved = await this.ctx.storage.get([...Object.keys(TF).map(tf => `c:${pool}:${tf}`), 't:' + pool, 'u:' + pool]);
    if (saved.get('u:' + pool) != null) {
      for (const tf of Object.keys(TF)) if (saved.get(`c:${pool}:${tf}`)) into.candles[tf] = saved.get(`c:${pool}:${tf}`);
      into.trades = saved.get('t:' + pool) || []; upTo = saved.get('u:' + pool);
    }
    let head = this.cursor || Number(BigInt((await rpcBatch([['eth_blockNumber', []]], this.fetch_))[0]));
    // the box backfill, unless it claims blocks the chain hasn't reached (a wrong head would make take() drop every live swap
    // up to it as already counted: review b9c8792 P2-1); a few blocks ahead is a node lag, fine
    if (upTo == null && back?.candles && Number.isSafeInteger(back.upToBlock) && back.upToBlock <= head + BACKFILL_AHEAD) {
      into.candles = JSON.parse(JSON.stringify(back.candles)); into.trades = back.trades || []; upTo = back.upToBlock;
    }
    const fresh = upTo == null;
    upTo ??= pool === JAZZ_POOL ? JAZZ_POOL_INIT - 1 : Math.max(0, head - SELF_BACKFILL);
    // A fresh ETH-quoted pool's history starts no earlier than the WETH/USDG history that prices it, so no swap is skipped
    // unpriced inside a range marked complete. (Restored history keeps its own start.)
    if (fresh && quote !== USDG && pool !== WETH_POOL) upTo = Math.max(upTo, (this.firstBlock.get(WETH_POOL) ?? head) - 1);
    if (fresh) this.firstBlock.set(pool, upTo + 1);                                       // a fresh load starts here
    else if (!this.firstBlock.has(pool) && back?.firstBlock) this.firstBlock.set(pool, back.firstBlock);   // a backfill says where it starts
    const filter = m.kind === 'v4' ? {address: PM, topics: [TOPIC.v4, pool]} : {address: pool, topics: [TOPIC[m.kind]]};
    for (let pass = 0; pass < 5 && head > upTo; pass++) {
      const logs = await this.poolLogs(filter, upTo + 1, head);
      if (logs.length) {
        const at = await this.anchors(upTo + 1, head, logs.map(l => Number(BigInt(l.blockNumber))));
        for (const l of logs) this.take(l, Math.floor(at(Number(BigInt(l.blockNumber)))), {live: false, into, meta: m});
      }
      upTo = head;
      if (!this.cursor) break;   // before the first tick there is no live reader to catch up to; tick() starts it
      head = this.cursor;   // the live reader may have moved on while this loaded: catch up to it
    }
    // From here the live reader adds this pool's trades; nothing awaits between the last catch-up and the switch.
    if (this.cursor > upTo) this.lag.add(pool);   // the live reader stayed ahead of the passes: repair the rest before live folding
    this.used.set(pool, this.now()); this.loadedAt.set(pool, this.now());   // only admitted pools are remembered; the grace runs from the load
    this.candles.set(pool, into.candles); this.trades.set(pool, into.trades); this.upTo.set(pool, upTo); this.tracked.add(pool); this.markDirty(pool);
    if (pool === WETH_POOL && !this.ethUsd) this.ethUsd = into.candles['1m']?.at(-1)?.[4] ?? null;
  }

  // Displacing loads a minute: IP_LOADS per client and ALL_LOADS in all (the object's own loads, with no client, and loads
  // into a free slot are not counted). peek checks without charging.
  loadRefund(ip) { for (const k of [clientOf(ip), '*']) { const a = this.loads.get(k); if (a?.length) a.pop(); } }
  loadOk(ip, {peek = false} = {}) {
    const now = this.now(), cut = now - 60_000, c = clientOf(ip), live = k => (this.loads.get(k) || []).filter(t => t > cut);
    const mine = live(c), all = live('*');
    if (mine.length >= IP_LOADS || all.length >= ALL_LOADS) return false;
    if (peek) return true;
    this.loads.set(c, [...mine, now]); this.loads.set('*', [...all, now]);
    if (this.loads.size > 5000) for (const [k, a] of this.loads) if (!a.some(t => t > cut)) this.loads.delete(k);
    return true;
  }
  // A coin or pool the object already knows costs nothing to ask about. As a coin: $JAZZ, WETH (answered from memory) or a
  // cached pool (a cached "no pool" is not known). As a pool: named or tracked. A pool address asked as ?token= is a coin ask.
  knownToken(x) { const hit = this.tokenPool.get(x); return !!x && (x === JAZZ || x === WETH || !!(hit?.pool && hit.at > this.now() - 3600_000)); }
  knownPool(x) { return !!x && (this.meta.has(x) || this.tracked.has(x)); }
  known(x) { return this.knownToken(x) || this.knownPool(x); }
  // New-coin lookups reach DexScreener and the chain: at most IP_LOOKUPS a minute per client and ALL_LOOKUPS in all.
  lookup(ip) {
    const now = this.now(), cut = now - 60_000, c = clientOf(ip), live = k => (this.lookups.get(k) || []).filter(t => t > cut);
    const mine = live(c), all = live('*');
    if (mine.length >= IP_LOOKUPS || all.length >= ALL_LOOKUPS) return false;   // refused: nothing stored for it
    this.lookups.set(c, [...mine, now]); this.lookups.set('*', [...all, now]);
    if (this.lookups.size > 5000) for (const [k, a] of this.lookups) if (!a.some(t => t > cut)) this.lookups.delete(k);
    return true;
  }

  // A pool's Uniswap version, read from chain: a 32-byte id is a v4 pool; a v3 pool answers fee(), a v2 pair getReserves().
  async kindOf(pool) {
    if (/^0x[0-9a-f]{64}$/.test(pool)) return 'v4';
    const hit = this.kinds?.get(pool);
    if (hit && hit.at > this.now() - 3600_000) return hit.kind;   // asked again within the hour: no new chain reads
    const kind = await this.kindOfRead(pool);
    if (this.kinds && kind) { this.kinds.set(pool, {kind, at: this.now()}); if (this.kinds.size > 2000) this.kinds.delete(this.kinds.keys().next().value); }   // only a positive answer is kept: 'not a pool' is asked again
    return kind;
  }
  async kindOfRead(pool) {
    // Each probe on its own: the selector a pool doesn't have reverts, and that must not hide the one it does.
    // a revert is an answer (that selector isn't there); a node that can't be reached is not, and nothing is cached for it
    const probe = data => rpcBatch([['eth_call', [{to: pool, data}, 'latest']]], this.fetch_).then(r => r[0], e => (e.final ? null : Promise.reject(e)));   // only a revert means 'not there'; any node fault rejects, nothing stored
    const [fee, res] = await Promise.all([probe('0xddca3f43'), probe('0x0902f1ac')]);
    if (fee && fee !== '0x' && fee.length === 66) return 'v3';
    if (res && res !== '0x' && res.length >= 194) return 'v2';
    return null;
  }

  async poolLogs(filter, from, to) {
    const out = [];
    const go = async (a, b) => {
      try {
        const [r] = await rpcBatch([['eth_getLogs', [{...filter, fromBlock: hex(a), toBlock: hex(b)}]]], this.fetch_);
        if (r.length >= 10_000) throw Object.assign(Error('cap'), {split: true});
        out.push(...r);
      } catch (e) { if (!e.split || b <= a) throw e; const mid = Math.floor((a + b) / 2); await go(a, mid); await go(mid + 1, b); }
    };
    for (let a = from; a <= to; a += 9_000_000) await go(a, Math.min(to, a + 8_999_999));
    return out.sort((x, y) => Number(BigInt(x.blockNumber) - BigInt(y.blockNumber)) || Number(BigInt(x.logIndex) - BigInt(y.logIndex)));
  }

  trending(window, limit) {
    const now = Math.floor(this.now() / 1000), rows = [];
    for (const [pool, b] of this.trend) {
      const m = this.meta.get(pool);
      if (!m || m.unknown) continue;
      const sd = sides(m);
      if (!sd) continue;
      const token = sd.base === 0 ? m.token0 : m.token1, symbol = sd.base === 0 ? m.sym0 : m.sym1;
      if (NOT_PROMOTED.has(token) || lookalike(symbol, token, sd.base === 0 ? m.name0 : m.name1) || QUOTES.includes(token)) continue;
      const r = trendRow(b, now, window);
      if (r.swaps && r.price != null) rows.push({token, symbol, pool, kind: m.kind, quoteToken: sd.quote ? m.token1 : m.token0, ...r});  // a coin needs at least one priced trade
    }
    const best = new Map();
    for (const r of rows.sort((a, b) => b.volumeUsd - a.volumeUsd)) if (!best.has(r.token)) best.set(r.token, r);
    return [...best.values()].slice(0, limit);
  }

  broadcast(pool, msg) {
    const s = JSON.stringify(msg);
    for (const [ws, sub] of this.sockets) if (sub.pools.has(pool)) { try { ws.send(s); } catch { this.sockets.delete(ws); } }
  }

  // New paper fills go out once each, oldest first. The high-water mark (the newest fill already seen) is kept in storage, so
  // a restarted or evicted object never replays old fills as new: its first read only records where the feed is (an empty
  // feed is a mark too), and a fill more than 10 minutes old is never pushed as live (a quiet spell with no viewers).
  async paperPush(env) {
    const {items} = await paperEvents(env, 200);   // newest first
    if (this.paperHw === undefined) this.paperHw = (await this.ctx.storage.get('paper:hw')) ?? null;
    const hw = this.paperHw, top = items.length ? {at: items[0].at, hash: items[0].hash} : {at: '', hash: null};
    const mark = async () => { await this.ctx.storage.put('paper:hw', top); this.paperHw = top; };   // in memory only once stored
    if (!hw) return mark();
    if (!items.length || items[0].hash === hw.hash) return;
    const i = hw.hash ? items.findIndex(x => x.hash === hw.hash) : -1;
    const newer = (i >= 0 ? items.slice(0, i) : items.filter(x => x.at && x.at > hw.at)).reverse();
    if (!newer.length || (hw.at && top.at < hw.at)) return;   // the mark never moves backwards (a stale or older read is not news)
    await mark();
    const fresh = newer.filter(x => this.now() - Date.parse(x.at) <= 10 * 60_000);
    for (const x of fresh) { const msg = JSON.stringify({type: 'paper', ...x}); for (const [ws, sub] of this.sockets) if (sub.paper) { try { ws.send(msg); } catch { this.sockets.delete(ws); } } }
  }

  // New paper fills to viewers who asked: at most once a minute, from every alarm (not only ticks that saw a new block, so a
  // stalled chain read never holds them back past the 10-minute window).
  pushPaper() {
    const t = this.now();
    if (this.paperBusy || ![...this.sockets.values()].some(sub => sub.paper) || t - (this.lastPaper || 0) < 60_000) return;
    this.lastPaper = t; this.paperBusy = true;
    this.paperPush(this.env).catch(() => {}).finally(() => { this.paperBusy = false; });
  }

  // "Watch your Cat trade, live" (KB 12:22 AM ET 12-02): each Cat's new decisions to the viewers who asked for that Cat's
  // decisions, once each, in seq order. The high-water mark per Cat starts where the log is (a viewer's opening snapshot
  // sets it too, so nothing between the snapshot and the first read is lost), never moves backwards (a stale KV read is
  // not news), and a row more than 10 minutes old is never pushed as live. At most 20 Cats a round, rotating.
  pushDecisions() {
    const t = this.now();
    if (this.decBusy || !decisionsOpen(this.env) || t - (this.lastDec || 0) < 15_000) return;
    const all = [...new Set([...this.sockets.values()].filter(sub => sub.decisions).flatMap(sub => [...sub.cats]))].sort((a, b) => a - b);
    if (!all.length) return;
    this.decTurn = (this.decTurn || 0) % all.length;
    const cats = [...new Set([...all.slice(this.decTurn, this.decTurn + 20), ...all.slice(0, Math.max(0, this.decTurn + 20 - all.length))])].slice(0, 20);
    this.decTurn += 20; this.lastDec = t; this.decBusy = true;
    this.decLoop = (async () => {
      this.decHw ??= new Map();
      for (const n of cats) {
        const rows = await decisionsRead(this.env, n, {now: this.now()}), top = rows.at(-1)?.seq ?? -1, hw = this.decHw.get(n);
        if (hw === undefined) { this.decHw.set(n, top); continue; }
        if (top <= hw) continue;
        this.decHw.set(n, top);
        for (const r of rows.filter(r => r.seq > hw && this.now() - r.ts * 1000 <= 10 * 60_000)) {
          const msg = JSON.stringify({type: 'decision', ...r});
          for (const [ws, sub] of this.sockets) if (sub.decisions && sub.cats.has(n)) { try { ws.send(msg); } catch { this.sockets.delete(ws); } }
        }
      }
    })().catch(() => {}).finally(() => { this.decBusy = false; });
  }

  // A viewer's opening view of a Cat's decisions: the newest 20, once per Cat per socket.
  async decisionSnapshots(sub, say) {
    if (!sub.decisions) { sub.decSent?.clear(); return; }
    sub.decSent ??= new Set(); this.decHw ??= new Map();
    for (const n of sub.cats) {
      if (sub.decSent.has(n)) continue;
      sub.decSent.add(n);
      const rows = await decisionsRead(this.env, n, {now: this.now()});
      if (!this.decHw.has(n)) this.decHw.set(n, rows.at(-1)?.seq ?? -1);
      say({type: 'decisions', cat: n, items: rows.slice(-20)});
    }
  }

  async pushPeriodic() {
    const t = this.now();
    if (t - (this.lastTrend || 0) < 15_000) return;
    this.lastTrend = t;
    const want = [...this.sockets].filter(([, s]) => s.trending);
    if (want.length) { const s = JSON.stringify({type: 'trending', window: '1h', coins: this.trending(3600, 25)}); for (const [ws] of want) { try { ws.send(s); } catch { this.sockets.delete(ws); } } }
    this.pushPaper();   // paper fills (the box writes them to KV): to viewers who asked, once a minute at most
    this.pushDecisions();   // each watched Cat's decisions (the City's runner writes them to KV): every 15 s at most
    // Cat wallets: refreshed off the swap loop (never awaited by a tick), each Cat once however many watch it, at most 50.
    if (!this.catLoop) {
      // 50 a round, rotating through every Cat someone is watching, so no viewer waits on another's disconnect.
      const all = [...new Set([...this.sockets.values()].flatMap(sub => [...sub.cats]))].sort((a, b) => a - b);
      this.catTurn = all.length ? (this.catTurn || 0) % all.length : 0;
      const cats = [...new Set([...all.slice(this.catTurn, this.catTurn + 50), ...all.slice(0, Math.max(0, this.catTurn + 50 - all.length))])].slice(0, 50);
      this.catTurn += 50;
      if (cats.length) this.catLoop = (async () => {
        for (const n of cats) {
          let msg;
          try { msg = JSON.stringify({type: 'cat', ...(await this.catNowShared(n))}); } catch { continue; }
          for (const [ws, sub] of this.sockets) if (sub.cats.has(n)) { try { ws.send(msg); } catch { this.sockets.delete(ws); } }
        }
      })().finally(() => { this.catLoop = null; });
    }
  }

  // One read per Cat at a time: asks that arrive while it runs share it.
  catNowShared(n) {
    this.catInflight ??= new Map();
    if (!this.catInflight.has(n)) this.catInflight.set(n, this.catNow(n).finally(() => this.catInflight.delete(n)));
    return this.catInflight.get(n);
  }

  // A Cat's wallet now: balances read live (15 s cache), priced at the live candles; cost basis from the box backfill.
  async catNow(n) {
    const back = (this.env.USAGE ? await this.env.USAGE.get('charts:cat:' + n, 'json').catch(() => null) : null) || {};
    const wallet = back.wallet || await this.walletOf(n);
    let hit = this.catCache.get(n), hitUnread = null;
    if (!hit || hit.at < this.now() - 15_000 || hit.asOfBlock !== (back.asOfBlock ?? null)) {
      // The tracked coins plus every coin the wallet backfill has seen; anything else is outside this read (said in `coverage`).
      const toks = [...new Set([JAZZ, USDG, WETH, ...Object.values(PARTNERS), ...Object.keys(back.positions || {}).filter(isAddr), ...(back.tokens || []).filter(isAddr)])];
      const pad = '0x000000000000000000000000' + wallet.slice(2).toLowerCase(), padData = pad.slice(2);
      // One block for everything: the balances and the transfer check both read at `head`.
      const head = await rpcBatch([['eth_blockNumber', []]], this.fetch_).then(r => Number(BigInt(r[0]))).catch(() => 0);
      const at = head ? hex(head) : 'latest';
      // One batch; if any call in it fails (a token whose balanceOf reverts), each is read on its own and a failure is that coin unread.
      const calls = [['eth_getBalance', [wallet, at]], ...toks.map(a => ['eth_call', [{to: a, data: '0x70a08231' + padData}, at]])];
      // In batches of 20, so a wallet with many coins never needs more than the budget's burst at once.
      const res = [];
      for (let i = 0; i < calls.length; i += 20) {
        const part = calls.slice(i, i + 20);
        res.push(...await rpcBatch(part, this.fetch_).catch(e => (e.final || e.split || e.perCall ? Promise.all(part.map(c => rpcBatch([c], this.fetch_).then(r => r[0], () => null))) : Promise.reject(e))));   // only a revert reads one by one
      }
      if (res[0] == null) throw Object.assign(Error('the wallet could not be read right now'), {status: 503});
      const known = this.decimals || new Map();
      const dec = {[JAZZ]: 18, [USDG]: 6, [WETH]: 18, ...Object.fromEntries([...known]), ...(back.decimals || {})};
      for (const a of toks) if (dec[a] == null) {   // read on chain once; never assume 18
        const r = await rpcBatch([['eth_call', [{to: a, data: '0x313ce567'}, 'latest']]], this.fetch_).then(x => x[0], () => null);
        if (r && r !== '0x' && r.length <= 66) { dec[a] = Number(BigInt(r)); (this.decimals ||= new Map()).set(a, dec[a]); }
      }
      const bal = {ETH: Number(BigInt(res[0])) / 1e18};
      const unread = [];
      toks.forEach((a, i) => {
        const r = res[i + 1];
        if (typeof r !== 'string' || !/^0x[0-9a-fA-F]*$/.test(r)) { unread.push(a); return; }   // never read as zero
        const v = r === '0x' ? 0n : BigInt(r);
        if (v && dec[a] != null) bal[a] = Number(v) / 10 ** dec[a]; else if (v) unread.push(a);
      });
      hitUnread = unread;
      // Did any token move in or out since the backfill block? Only an unmoved position keeps its cost basis. The span is
      // under the node's 30,000-block limit for reads without an address while the backfill is fresh (hourly).
      let moved = null;
      if (back.asOfBlock && head && head - back.asOfBlock < 29_000) {
        try {
          const r = {fromBlock: hex(back.asOfBlock + 1), toBlock: hex(head)};
          const [outs, ins] = await rpcBatch([['eth_getLogs', [{topics: [TOPIC.transfer, pad], ...r}]], ['eth_getLogs', [{topics: [TOPIC.transfer, null, pad], ...r}]]], this.fetch_);
          moved = new Set([...outs, ...ins].map(l => String(l.address).toLowerCase()));
        } catch { moved = null; }
      }
      hit = {at: this.now(), bal, moved, block: head || null, asOfBlock: back.asOfBlock ?? null, unread: hitUnread || []}; this.catCache.set(n, hit);
    }
    const price = a => (a === USDG ? 1 : a === 'ETH' || a === WETH ? this.ethUsd : this.lastPrice(a));
    const positions = Object.entries(hit.bal).map(([a, q]) => {
      // A cost basis with an unpriced arrival (e.g. $JAZZ received before its pool opened) is unknown, never a guess.
      // The basis counts only if the wallet hasn't moved since the backfill (same amount); otherwise it's unknown until the next one.
      const bp = (back.positions || {})[a], p = price(a);
      // native ETH moves leave no Transfer log, so its basis can't be proven unmoved: always unknown
      const same = a !== 'ETH' && bp && hit.moved && !hit.moved.has(a) && Math.abs((bp.amount ?? -1) - q) <= Math.max(1e-9, 1e-9 * q);   // checked, unmoved, same amount
      // realized gains count only through the backfill block, and only while the position is proven unmoved since
      const cost = bp && !bp.unpricedMoves && same ? bp.cost : null, realized = same ? bp.realized ?? 0 : null;
      const fake = a !== 'ETH' ? (fakeToken(a, 'robinhood', {symbol: bp?.symbol}) || (bp?.symbol && lookalike(bp.symbol, a) ? {why: 'a look-alike ticker'} : null)) : null;
      if (fake) return {token: a, amount: q, fake: true, why: fake.why, price: null, valueUsd: null, costUsd: null, unrealizedUsd: null, realizedUsd: null};
      return {token: a, amount: q, price: p ?? null, valueUsd: p != null ? q * p : null, costUsd: cost, unrealizedUsd: p != null && cost != null ? q * p - cost : null, realizedUsd: realized,
        realizedNote: realized == null ? null : 'through the last backfill'};
    });
    const value = positions.reduce((s, x) => s + (x.fake ? 0 : x.valueUsd || 0), 0);   // a fake never counts toward the value
    return {cat: n, wallet, at: Math.floor(this.now() / 1000), valueUsd: value, positions, unpriced: positions.filter(x => x.price == null && !x.fake).map(x => x.token),
      unread: hit.unread || [], fakes: positions.filter(x => x.fake).map(x => x.token),
      coverage: 'partial: ETH, $JAZZ, USDG, WETH, the partner coins and every coin the wallet backfill has seen; another coin sent to this wallet since is not in this total'};
  }

  // A Cat's wallet: its ERC-6551 account (Tokenbound AccountV3, salt 0, Robinhood Chain), the same address cat_self gives.
  async walletOf(n) {
    this.wallets ??= new Map(); this.unminted ??= new Map();
    if ((this.unminted.get(n) || 0) > this.now()) throw Object.assign(Error('this JazzCat has not been minted'), {status: 404});
    if (!this.wallets.has(n)) {
      // Only a minted Cat has a wallet here: the registry would compute an address for any id (ownerOf reverts if unminted).
      const owner = await rpcBatch([['eth_call', [{to: GENESIS, data: '0x6352211e' + n.toString(16).padStart(64, '0')}, 'latest']]], this.fetch_).then(r => r[0], e => (/revert|nonexistent|invalid token|OwnerQueryForNonexistentToken/i.test(e.message) ? null : Promise.reject(e)));
      if (!owner || owner === '0x' || /^0x0*$/.test(owner)) { this.unminted.set(n, this.now() + 600_000); if (this.unminted.size > 500) this.unminted.clear(); throw Object.assign(Error('this JazzCat has not been minted'), {status: 404}); }
      const p = x => x.replace(/^0x/, '').padStart(64, '0');
      const [r] = await rpcBatch([['eth_call', [{to: REGISTRY, data: '0x246a0021' + p(ACCOUNT_IMPL) + p('0') + p((4663).toString(16)) + p(GENESIS) + p(n.toString(16))}, 'latest']]], this.fetch_);
      this.wallets.set(n, '0x' + r.slice(-40));
    }
    return this.wallets.get(n);
  }

  lastPrice(token) {
    const pool = token === JAZZ ? JAZZ_POOL : this.tokenPool.get(token)?.pool;
    const c = pool && this.candles.get(pool)?.['1m'];
    return c?.length ? c[c.length - 1][4] : null;
  }

  async fetch(req) {
    await this.ready;
    const url = new URL(req.url), q = url.searchParams, path = url.pathname;
    try {
      if (path === '/charts/live') {   // only a viewer starts the reader
        const r = this.socket(req);
        if (r.status === 101) {
          try { await this.wake(); } catch (e) { for (const [ws, sub] of this.sockets) if (sub.req === req) { this.sockets.delete(ws); try { ws.close(1011, 'try again'); } catch {} } throw e; }
        }
        return r;
      }
      const before = this.fetches, out = await this.answer(req, url, q, path);
      if (!this.sockets.size && (this.fetches !== before || this.dirty.size)) await this.saveSoon().catch(() => {});
      return out;
    } catch (e) {
      return json({error: String(e.message).slice(0, 200)}, e.status || 502);
    }
  }

  async answer(req, url, q, path) {
    try {
      if (path === '/charts/status') return json({block: this.cursor, liveSince: this.since, tracked: this.tracked.size, named: this.meta.size, naming: this.wanted.size,
        pools: this.trend.size, viewers: this.sockets.size, catchingUp: this.lag.size, ethUsd: this.ethUsd, lastError: this.lastError || null, gap: this.gap || null,
        updating: this.sockets.size > 0, reads: this.reads, readsNote: 'calls counted per attempt (each provider is tried twice)'});
      if (path === '/charts/trending') {
        const w = {'5m': 300, '1h': 3600, '24h': 86400}[q.get('window') || '1h'];
        if (!w) return json({error: 'window is 5m, 1h or 24h'}, 400);
        return json({window: q.get('window') || '1h', countingSince: this.since, coins: this.trending(w, lim(q, 25, 100)),
          note: 'All Uniswap v2, v3 and v4 swaps on Robinhood Chain, priced in USD through USDG or WETH. Look-alike coins and $JAZZCAT are left out.'});
      }
      if (path === '/charts/calls') {
        const since = Math.max(0, Number(q.get('since')) || 0), limit = lim(q, 100, FEED);
        // With since: the next page in delivery order, and `next` to ask for after it (nothing retained is skipped).
        // Without: the newest events by block.
        const items = q.has('since') ? this.feed.filter(x => x.seq > since).sort((a, b) => a.seq - b.seq).slice(0, limit)
          : [...this.feed].sort((a, b) => b.block - a.block || b.logIndex - a.logIndex).slice(0, limit);
        const next = q.has('since') ? (items.at(-1)?.seq ?? since) : this.feedSeq;
        return json({seq: this.feedSeq, next, liveSince: this.since, items,
          note: 'New sealed rounds, reveals and settlements on Call Book v3, every Cat and every agent (house rounds marked). Outcomes only: a call\'s asset and direction are its Cat\'s strategy and are never listed. Paper results. Not financial advice.'});
      }
      if (path === '/charts/paper') return json(await paperEvents(this.env, q.get('limit')));   // the City's paper autoportfolio fills
      const decCat = /^\/charts\/cat\/(\d{1,4})\/decisions$/.exec(path);
      if (decCat) {   // a Cat's decision feed (cat-decisions.mjs): public rows only, dark until CAT_DECISIONS = on
        if (!decisionsOpen(this.env)) return json({error: 'the decision feed is not open yet'}, 404);
        const n = Number(decCat[1]);
        if (n < 1 || n > 5678) return json({error: 'cat is 1-5678'}, 400);
        return json({cat: n, ...decisionsPage(await decisionsRead(this.env, n, {now: this.now()}), q)});
      }
      if (path === '/charts/calls/rank') {
        const r = this.env.USAGE ? await this.env.USAGE.get('calls:ranking', 'json').catch(() => null) : null;
        return r ? json(r) : json({error: 'the ranking is not published yet'}, 503);
      }
      const callCat = /^\/charts\/calls\/cat\/(\d{1,4})$/.exec(path);
      if (callCat) {
        const n = Number(callCat[1]);
        if (n < 1 || n > 5678) return json({error: 'no such JazzCat'}, 404);
        const [season, all] = this.env.USAGE ? await Promise.all(['calls:ranking', 'calls:ranking:all'].map(k => this.env.USAGE.get(k, 'json').catch(() => null))) : [null, null];
        const find = b => b && ['ranked', 'building', 'pending'].flatMap(k => b.board?.[k] || []).find(r => r.cat === n) || null;
        return json({cat: n, season: season ? {window: season.window, status: season.board?.status, row: find(season), asOf: season.asOf, rule: season.rule?.id} : null,
          allCalls: all ? {row: find(all), asOf: all.asOf, note: 'every settled paper call to date, by the same rule; not the Season 1 board'} : null,
          recent: this.feed.filter(x => x.type === 'settled' && x.cat === n).sort((a, b) => b.block - a.block || b.logIndex - a.logIndex).slice(0, 20), label: 'Paper results. Not financial advice.'});
      }
      const cat = /^\/charts\/cat\/(\d{1,4})$/.exec(path);
      if (cat) {
        const n = Number(cat[1]);
        if (n < 1 || n > 5678) return json({error: 'no such JazzCat'}, 404);
        const back = this.env.USAGE ? await this.env.USAGE.get('charts:cat:' + n, 'json').catch(() => null) : null;
        // An uncached Cat costs about 19 reads: it counts as a lookup, per client and in all, like a new coin. Cached means
        // catNow's own rule (15 s, same backfill block); a read already in flight for this Cat is shared, not charged.
        const hit = this.catCache.get(n), cached = hit && hit.at >= this.now() - 15_000 && hit.asOfBlock === (back?.asOfBlock ?? null);
        if (!cached && !this.catInflight?.has(n) && (this.catInflight?.size || 0) >= CAT_INFLIGHT) return json({error: 'Cat wallet reads are busy right now; try again in a moment'}, 503);   // review 68563f8 P2-3
        if (!cached && !this.catInflight?.has(n) && !this.lookup(req.headers.get('cf-connecting-ip') || 'unknown')) return json({error: 'too many Cat wallets looked up; try again in a minute'}, 429);
        // One deadline for the ask (review 6ebe593 P2-1): past it the answer is 503 and the read finishes for the next ask.
        let t; const late = new Promise(r => { t = setTimeout(() => r(null), CAT_DEADLINE); });
        const live = await Promise.race([this.catNowShared(n), late]).finally(() => clearTimeout(t));
        if (!live) return json({error: 'Cat wallet reads are busy right now; try again in a moment'}, 503);
        return json({cat: n, backfill: back ? {asOf: back.asOf, value: back.value, earnings: back.earnings, positions: back.positions} : null, now: live,
          valueNote: back ? null : 'the day-by-day history joins from the box backfill; the live point and positions are read now',
          rule: 'value in USD (USDG at 1); cost basis = each coin\'s value when it arrived; unrealized = value now less that cost. Chart data for the holder\'s own Cat, not advice.'});
      }
      const token = String(q.get('token') || q.get('address') || '').toLowerCase(), poolQ = String(q.get('pool') || '').toLowerCase();
      if (!['/charts/candles', '/charts/trades', '/charts/token'].includes(path)) return json({error: 'not found'}, 404);
      if (token && !isAddr(token)) return json({error: 'token must be a 0x address'}, 400);
      if (poolQ && !isPool(poolQ)) return json({error: 'pool must be a pool address or a v4 pool id'}, 400);
      if (token === USDG) return json({error: 'USDG is the unit these charts are priced in'}, 400);
      const tf = q.get('tf') || '5m';
      if (path === '/charts/candles' && !TF[tf]) return json({error: `tf is one of ${Object.keys(TF).join(', ')}`}, 400);
      if (!token && !poolQ) return json({error: 'token or pool is needed'}, 400);
      const ip = req.headers.get('cf-connecting-ip') || 'unknown';   // charged only after the ask is valid, and only for a coin not known yet
      if (!(poolQ ? this.knownPool(poolQ) : this.knownToken(token)) && !this.lookup(ip)) return json({error: 'too many new coins looked up; try again in a minute'}, 429);
      const pool = poolQ || (token && await this.poolFor(token));
      if (!pool) return json({error: 'no Robinhood Chain pool against USDG or WETH found for this coin'}, 404);
      await this.track(pool, ip);
      const m = this.meta.get(pool), sd = m && sides(m);
      if (m && !sd) {   // neither side is the real USDG, WETH or ETH: refuse, and say if a side impersonates one
        const fakes = [[m.token0, m.sym0, m.name0], [m.token1, m.sym1, m.name1]].filter(([a, sy, nm]) => lookalike(sy, a, nm)).map(([a, sy]) => ({token: a, symbol: sy}));
        return json({error: 'this pool is not quoted in USDG, WETH or ETH, so it is not charted', pool, lookalike: fakes.length > 0, fakes}, 400);
      }
      const base = m && sd ? {token: sd.base === 0 ? m.token0 : m.token1, symbol: sd.base === 0 ? m.sym0 : m.sym1, quote: sd.quote ? m.sym1 : m.sym0,
        quoteToken: sd.quote ? m.token1 : m.token0} : null;   // the unit's own contract: only USDG, WETH or native ETH by address
      // updating: a viewer keeps the live reader on, so these candles grow each tick; otherwise they end at throughBlock.
      const head = {pool, kind: m?.kind ?? null, ...(base || {}), lookalike: base ? lookalike(base.symbol, base.token, sd.base === 0 ? m.name0 : m.name1) : false, liveSince: this.since,
        throughBlock: this.upTo.get(pool) ?? null, updating: this.sockets.size > 0};
      if (path === '/charts/trades') return json({...head, trades: (this.trades.get(pool) || []).slice(-lim(q, 50, 200)).reverse()});
      if (path === '/charts/token') {
        const c = this.candles.get(pool) || {}, d = c['1m'] || [], now = Math.floor(this.now() / 1000);   // 1-minute candles: the 24 h edge is exact to the minute
        const day = d.filter(x => x[0] >= now - 86400);
        return json({...head, price: (this.trades.get(pool) || []).at(-1)?.price ?? c['1m']?.at(-1)?.[4] ?? null, volume24hUsd: day.reduce((s, x) => s + x[5], 0), trades24h: day.reduce((s, x) => s + x[6], 0),
          high24h: day.length ? Math.max(...day.map(x => x[2])) : null, low24h: day.length ? Math.min(...day.map(x => x[3])) : null});
      }
      const list = (this.candles.get(pool) || {})[tf] || [];
      return json({...head, tf, candles: list.slice(-lim(q, 300, KEEP[tf])), columns: ['t', 'open', 'high', 'low', 'close', 'volumeUsd', 'trades']});
    } catch (e) {
      return json({error: String(e.message).slice(0, 200)}, e.status || 502);
    }
  }

  // Coins a viewer asks to watch live: 20 a viewer, IP_WATCH per client across its sockets, WATCH_MAX in all; new-coin
  // lookups within the client's budget. Every limit is checked again after the awaits.
  async subscribe(sub, list, say) {
    const watchedBy = who => new Set([...this.sockets.values()].filter(x => who == null || x.ip === who).flatMap(x => [...x.pools]));
    const full = () => (sub.pools.size >= 20 ? 'at most 20 coins a viewer' : watchedBy(sub.ip).size >= IP_WATCH ? `at most ${IP_WATCH} coins watched from one viewer` : null);
    for (const a of list.slice(0, 20)) {
      const x = String(a).toLowerCase().slice(0, 80);
      if (sub.ws && !this.sockets.has(sub.ws)) return;   // closed while it waited: nothing more for it
      if (full()) { say({type: 'error', subscribe: x, error: full()}); break; }
      if (!isAddr(x) && !isPool(x)) { say({type: 'error', subscribe: x, error: 'a coin address, a pool address or a v4 pool id'}); continue; }   // never charged
      try {
        if (!this.known(x) && !this.lookup(sub.ip || 'unknown')) { say({type: 'error', subscribe: x, error: 'too many new coins looked up; try again in a minute'}); break; }
        // a coin address, a v2/v3 pool address, or a v4 pool id
        let pool = this.meta.has(x) ? x : isAddr(x) ? await this.poolFor(x) : isPool(x) ? x : null;
        if (!pool && isAddr(x) && await this.kindOf(x)) pool = x;
        if (!pool) { say({type: 'error', subscribe: x, error: 'no Robinhood Chain pool against USDG or WETH found for this'}); continue; }
        const all = watchedBy(null);
        if (!all.has(pool) && all.size >= WATCH_MAX) { say({type: 'error', subscribe: x, error: 'too many coins watched live right now; the chart still loads over HTTP'}); continue; }
        await this.track(pool, sub.ip);
        if (full() || (!watchedBy(null).has(pool) && watchedBy(null).size >= WATCH_MAX)) { say({type: 'error', subscribe: x, error: full() || 'too many coins watched live right now'}); break; }
        sub.pools.add(pool);
      } catch (e) { say({type: 'error', subscribe: x, error: String(e.message).slice(0, 120)}); }
    }
  }

  socket(req) {
    if (req.headers.get('upgrade') !== 'websocket') return json({error: 'this is a WebSocket: connect with Upgrade: websocket'}, 426);
    if (this.sockets.size >= MAX_SOCKETS) return json({error: 'too many viewers right now; try again shortly'}, 503);
    const ip = clientOf(req.headers.get('cf-connecting-ip') || 'unknown');
    if ([...this.sockets.values()].filter(x => x.ip === ip).length >= IP_SOCKETS) return json({error: `at most ${IP_SOCKETS} live connections from one viewer`}, 429);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const sub = {ip, ws: server, req, pools: new Set(), cats: new Set(), trending: false, calls: false, paper: false, decisions: false};
    this.sockets.set(server, sub);
    server.send(JSON.stringify({type: 'hello', liveSince: this.since, block: this.cursor, timeframes: Object.keys(TF)}));
    const say = o => { try { server.send(JSON.stringify(o)); } catch { this.sockets.delete(server); } };   // a closed socket is dropped, never thrown
    // One message at a time per socket, so a burst can't pass the limits while earlier ones are still awaiting. Each message
    // is parsed (4,000 characters at most) before it waits, and at most 3 wait: more is refused, never held.
    sub.queue = Promise.resolve(); sub.waiting = 0;
    server.addEventListener('message', ev => {
      let m;
      try { m = JSON.parse(String(ev.data).slice(0, 4000)); } catch { return; }
      if (sub.waiting >= 3) { say({type: 'error', error: 'one message at a time: wait for "subscribed"'}); return; }
      sub.waiting++;
      sub.queue = sub.queue.then(() => (this.sockets.has(server) ? onMessage(m) : null)).catch(() => {}).finally(() => { sub.waiting--; });
    });
    const onMessage = async m => {
      if (!m || typeof m !== 'object') return;
      await this.subscribe(sub, Array.isArray(m.subscribe) ? m.subscribe : [], say);
      for (const n of (Array.isArray(m.cats) ? m.cats : []).slice(0, 5)) if (Number.isInteger(n) && n >= 1 && n <= 5678 && sub.cats.size < 5) sub.cats.add(n);   // 5 Cats a viewer
      if (typeof m.trending === 'boolean') sub.trending = m.trending;
      if (typeof m.calls === 'boolean') sub.calls = m.calls;
      if (typeof m.paper === 'boolean') sub.paper = m.paper;
      if (typeof m.decisions === 'boolean') sub.decisions = m.decisions && decisionsOpen(this.env);   // the Cats' decision feeds, while open
      say({type: 'subscribed', pools: [...sub.pools], cats: [...sub.cats], trending: sub.trending, calls: sub.calls, paper: sub.paper, decisions: sub.decisions});
      await this.decisionSnapshots(sub, say);
    };
    const drop = () => this.sockets.delete(server);
    server.addEventListener('close', drop); server.addEventListener('error', drop);
    return new Response(null, {status: 101, webSocket: client});
  }
}

// The worker's /charts/* routes all go to the one ChartsLive object.
export async function chartsRoute(req, env) {
  if (!env.CHARTS_LIVE) return json({error: 'live charts are not switched on'}, 404);
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: {...cors, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'content-type'}});
  if (req.method !== 'GET') return json({error: 'GET only'}, 405);
  return env.CHARTS_LIVE.get(env.CHARTS_LIVE.idFromName('rh')).fetch(req);
}
