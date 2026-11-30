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
const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://njc-read-proxy.vercel.app/api/rpc'];
export const PM = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
export const TOPIC = {
  v4: '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f',
  v3: '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67',
  v2: '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822',
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
};
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const NATIVE = '0x0000000000000000000000000000000000000000';
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const JAZZ_POOL = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3';
export const WETH_POOL = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca';
const JAZZ_POOL_INIT = 122806635;   // $JAZZ's pool opened here: its whole history loads, not just the last 24 h
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', REGISTRY = '0x000000006551c19487814612e58fe06813775758', ACCOUNT_IMPL = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
const KNOWN = {
  [JAZZ_POOL]: {kind: 'v4', token0: JAZZ, token1: USDG, dec0: 18, dec1: 6, sym0: 'JAZZ', sym1: 'USDG'},
  [WETH_POOL]: {kind: 'v3', token0: WETH, token1: USDG, dec0: 18, dec1: 6, sym0: 'WETH', sym1: 'USDG'},
};
// The City's partner coins, tracked from the start so a Cat's positions price live.
export const PARTNERS = {QHOOKS: '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195', QCAT: '0x61efdbea23bbccbb091ecd480696f8d5687f3815',
  QWERTY: '0xebf69bb14d80e7c68f648fbae6050494923e480f', BRAIN: '0x42b96dbc55e79e930d866c1ee486a342366546bc', BULL: '0x30768b5482e5dd8a2487ce0be61e01fa03af37ff',
  TEXEL: '0x0ddcab9ae04bda0c87ecc1640636fa11e8e613e8', ORBIO: '0xaa07a0e9209e16ac99708c3ec70159c6ef3128a3', HEY: '0xb33eb16782776b4d738c0fd643577cb0284db610',
  FLOW: '0x47c1fd0c5c1947136c7aee3ce9046f697fc91ebe'};
// $JAZZCAT was a test (KB 11-27): never promoted, so never trending here.
const NOT_PROMOTED = new Set(['0x623bd60147c0369599016c8bb1592f5f5722acd8']);
// A coin wearing one of these names at another address is a look-alike (fake USDG exists): flagged, kept out of trending.
const OFFICIAL = {USDG, WETH, JAZZ, ...PARTNERS};
export const TF = {'1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '6h': 21600, '12h': 43200, '1d': 86400};
const KEEP = {'1m': 1440, '5m': 864, '15m': 672, '30m': 672, '1h': 720, '6h': 480, '12h': 360, '1d': 400};
const TRADES = 200, TICK = 3000, IDLE = 10 * 60_000, WINDOW = 3000, SELF_BACKFILL = 700_000, TREND_BUCKET = 300, TREND_KEEP = 288;
const MAX_SOCKETS = 500, MAX_TRACKED = 400, PERSIST = 30_000;
const isAddr = s => /^0x[0-9a-f]{40}$/.test(s), isPool = s => isAddr(s) || /^0x[0-9a-f]{64}$/.test(s);
const hex = n => '0x' + n.toString(16);
const s256 = w => { const v = BigInt('0x' + w); return v >= 1n << 255n ? v - (1n << 256n) : v; };
const u256 = w => BigInt('0x' + w);
const words = data => { const d = data.slice(2), out = []; for (let i = 0; i < d.length; i += 64) out.push(d.slice(i, i + 64)); return out; };
const cors = {'access-control-allow-origin': '*', 'cache-control': 'no-store'};
const json = (body, status = 200) => Response.json(body, {status, headers: cors});

// The New York offset from UTC at time t (seconds; -18000 in winter, -14400 in summer).
export function etOffset(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'}).formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000) - t);
}
// New York wall-clock parts of time t.
function etParts(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit'}).formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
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
    token: sd.base === 0 ? m.token0 : m.token1, symbol: sd.base === 0 ? m.sym0 : m.sym1, quote: sd.quote ? m.sym1 : m.sym0};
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
export function lookalike(symbol, address) {
  if (fakeToken(address, 'robinhood', {symbol})) return true;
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
  let err;
  for (let i = 0; i < RPCS.length * 2; i++) {
    try {
      const r = await fetchImpl(RPCS[i % RPCS.length], {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))});
      if (r.status === 429 || r.status >= 500) throw Error(`HTTP ${r.status}`);
      const b = await r.json();
      if (!Array.isArray(b)) throw Error(b?.error?.message || 'not a batch answer');
      const out = [];
      for (const x of b) { if (x.error) throw Error(x.error.message); out[x.id] = x.result; }
      return out;
    } catch (e) { err = e; await new Promise(res => setTimeout(res, 250 * (i + 1))); }
  }
  throw Error(`Robinhood Chain read failed: ${err?.message}`);
}

export class ChartsLive {
  constructor(ctx, env, {fetchImpl = fetch, now = () => Date.now()} = {}) {
    this.ctx = ctx; this.env = env; this.fetch_ = fetchImpl; this.now = now;
    this.meta = new Map(Object.entries(KNOWN)); this.wanted = new Map(); this.tokenPool = new Map();
    this.candles = new Map(); this.trades = new Map(); this.trend = new Map(); this.dirty = new Set();
    this.sockets = new Map(); this.cursor = 0; this.since = null; this.lastHit = 0; this.persisted = 0; this.ethUsd = null; this.catCache = new Map();
    this.ready = ctx.blockConcurrencyWhile ? ctx.blockConcurrencyWhile(() => this.load()) : this.load();
  }

  async load() {
    const st = this.ctx.storage;
    this.upTo = new Map(); this.lag = new Set(); this.used = new Map();
    this.tracked = new Set((await st.get('tracked')) || []);   // the first alarm seeds $JAZZ, WETH and the partner coins with history
    for (const [k, v] of Object.entries((await st.get('meta')) || {})) this.meta.set(k, v);
    for (const [k, v] of Object.entries((await st.get('tokenPool')) || {})) this.tokenPool.set(k, v);
    for (const p of this.tracked) {
      const got = await st.get([...Object.keys(TF).map(tf => `c:${p}:${tf}`), 't:' + p, 'u:' + p]);
      if (got.get('u:' + p) != null) this.upTo.set(p, got.get('u:' + p));
      const c = {};
      for (const tf of Object.keys(TF)) { const v = got.get(`c:${p}:${tf}`); if (v) c[tf] = v; }
      this.candles.set(p, c);
      if (got.get('t:' + p)) this.trades.set(p, got.get('t:' + p));
    }
    this.ethUsd = (await st.get('ethUsd')) || null;
    // Where the live reader stopped, and per pool the last block folded into its saved candles: a restart resumes there,
    // never re-counting a saved swap and never leaving a hole.
    this.cursor = (await st.get('cursor')) || 0;
  }

  async persist(force = false) {
    if (!force && this.now() - this.persisted < PERSIST) return;
    this.persisted = this.now();
    const st = this.ctx.storage, puts = {};
    // One key per pool and timeframe, prices to 8 significant digits, so each value stays well inside the storage limit.
    const trim = c => [c[0], +c[1].toPrecision(8), +c[2].toPrecision(8), +c[3].toPrecision(8), +c[4].toPrecision(8), Math.round(c[5] * 100) / 100, c[6]];
    // Each pool's keys go in one put (atomic), its block mark with them; the shared state and cursor go last.
    const groups = [];
    for (const p of this.dirty) {
      const g = {};
      for (const [tf, list] of Object.entries(this.candles.get(p) || {})) g[`c:${p}:${tf}`] = list.map(trim);
      if (this.trades.has(p)) g['t:' + p] = this.trades.get(p);
      g['u:' + p] = this.upTo.get(p) ?? null;   // the block these candles are complete through, in the same write
      groups.push(g);
    }
    this.dirty.clear();
    for (let i = 0; i < groups.length; i += 10) await st.put(Object.assign({}, ...groups.slice(i, i + 10)));
    puts.cursor = this.cursor;
    puts.tracked = [...this.tracked];
    puts.meta = Object.fromEntries([...this.meta].filter(([, m]) => !m.unknown));
    puts.tokenPool = Object.fromEntries(this.tokenPool);
    if (this.ethUsd) puts.ethUsd = this.ethUsd;
    await st.put(puts);
  }

  async wake() {
    this.lastHit = this.now();
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(this.now() + 50);
  }

  async alarm() {
    await this.ready;
    try { await this.tick(); } catch (e) { this.lastError = String(e.message).slice(0, 200); }
    if (!this.seeded) {
      this.seeded = true;
      for (const a of [JAZZ, WETH, ...Object.values(PARTNERS)]) {
        try { const p = await this.poolFor(a); if (p) await this.track(p); } catch (e) { this.lastError = `seed ${a}: ${String(e.message).slice(0, 120)}`; }
      }
    }
    await this.persist();
    if (this.sockets.size || this.now() - this.lastHit < IDLE) await this.ctx.storage.setAlarm(this.now() + TICK);
    else await this.persist(true);
  }

  // One read of every swap since the last one, folded and pushed.
  async tick() {
    const [headHex] = await rpcBatch([['eth_blockNumber', []]], this.fetch_);
    const head = Number(BigInt(headHex));
    if (!this.cursor) this.cursor = head - 20;
    if (head <= this.cursor) return;
    let from = this.cursor + 1;
    if (head - from > WINDOW) {
      // After a pause: every tracked pool catches up from its own swaps (exact), chain-wide trending restarts here.
      this.gap = {from, to: head - WINDOW};
      for (const pool of this.tracked) this.lag.add(pool);
      from = head - WINDOW;
    }
    const range = {fromBlock: hex(from), toBlock: hex(head)};
    const [l4, l3, l2, h0, h1] = await rpcBatch([
      ['eth_getLogs', [{address: PM, topics: [TOPIC.v4], ...range}]], ['eth_getLogs', [{topics: [TOPIC.v3], ...range}]], ['eth_getLogs', [{topics: [TOPIC.v2], ...range}]],
      ['eth_getBlockByNumber', [hex(from), false]], ['eth_getBlockByNumber', [hex(head), false]]], this.fetch_);
    const at = interp([[from, Number(BigInt(h0.timestamp))], [head, Number(BigInt(h1.timestamp))]]);
    const logs = [...l4, ...l3, ...l2].sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)));
    this.since ??= Math.floor(at(from));
    for (const l of logs) { try { this.take(l, Math.floor(at(Number(BigInt(l.blockNumber))))); } catch { /* one bad log never holds the cursor */ } }
    this.cursor = head;
    for (const pool of this.tracked) if (!this.lag.has(pool) && (this.upTo.get(pool) ?? 0) < head) this.upTo.set(pool, head);
    // A pool behind its mark (a pause, a failed read) catches up from its own swaps; until then live trades skip it, so
    // the repair can't count anything twice. Five a tick.
    for (const pool of [...this.lag].slice(0, 5)) {
      try { await this.catchUp(pool, head); this.lag.delete(pool); } catch (e) { this.lastError = `catch-up ${pool}: ${String(e.message).slice(0, 100)}`; }
    }
    this.evict();
    await this.resolve();
    this.pushPeriodic().catch(() => {});
  }

  // One tracked pool's own swaps from its last folded block to `to`, folded as history (never counted as live trending).
  // Read first, fold after: a failed read changes nothing and the pool stays behind its mark to try again.
  async catchUp(pool, to) {
    const m = this.meta.get(pool), from = (this.upTo.get(pool) ?? to) + 1;
    if (!m || m.unknown || from > to) return;
    const logs = await this.poolLogs(m.kind === 'v4' ? {address: PM, topics: [TOPIC.v4, pool]} : {address: pool, topics: [TOPIC[m.kind]]}, from, to);
    const at = logs.length ? await this.anchors(from, to) : null;
    for (const l of logs) { try { this.take(l, Math.floor(at(Number(BigInt(l.blockNumber)))), {live: false, repair: true}); } catch { /* skip a bad log */ } }
    this.upTo.set(pool, to); this.dirty.add(pool);
  }

  // Pools nobody has asked for in 6 hours stop being read live (their saved history stays and resumes on the next ask).
  evict() {
    const now = this.now();
    if (now - (this.lastEvict || 0) < 60_000) return;
    this.lastEvict = now;
    const watched = new Set([...this.sockets.values()].flatMap(sub => [...sub.pools]));
    const seeds = new Set([JAZZ_POOL, WETH_POOL, ...Object.values(PARTNERS).map(a => this.tokenPool.get(a)?.pool).filter(Boolean)]);
    for (const pool of this.tracked) {
      if (seeds.has(pool) || watched.has(pool) || now - (this.used.get(pool) || 0) < 6 * 3600_000) continue;
      this.tracked.delete(pool); this.candles.delete(pool); this.trades.delete(pool); this.lag.delete(pool);
    }
  }

  // Block times across a range: a header every 20,000 blocks (~40 minutes), straight line between.
  async anchors(from, to) {
    const marks = [];
    for (let b = from; b < to; b += 20_000) marks.push(b);
    marks.push(to);
    const hs = [];
    for (let i = 0; i < marks.length; i += 20) hs.push(...await rpcBatch(marks.slice(i, i + 20).map(b => ['eth_getBlockByNumber', [hex(b), false]]), this.fetch_));
    return interp(marks.map((b, i) => [b, Number(BigInt(hs[i].timestamp))]));
  }

  // ETH in USD at time t, from the WETH/USDG pool's own candles (live trades use the latest).
  ethAt(t) {
    const c = this.candles.get(WETH_POOL) || {};
    for (const tf of ['1m', '5m', '1h', '1d']) {
      const l = c[tf];
      if (!l?.length || l[0][0] > t) continue;
      let lo = 0, hi = l.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (l[mid][0] <= t) lo = mid; else hi = mid - 1; }
      return l[lo][4];
    }
    return null;
  }

  take(l, t, {live = true, into = null, repair = false} = {}) {
    const s = decodeSwap(l);
    if (!s) return;
    const m = this.meta.get(s.pool);
    const tally = (usd, price) => { if (live) this.count(s.pool, t, usd, price); };
    if (!m) { if (!this.wanted.has(s.pool)) this.wanted.set(s.pool, {kind: s.kind, n: 0}); this.wanted.get(s.pool).n++; return tally(0, null); }
    if (m.unknown) return tally(0, null);
    const block = Number(BigInt(l.blockNumber));
    if (!into && this.tracked.has(s.pool) && (block <= (this.upTo.get(s.pool) ?? -1) || (!repair && this.lag.has(s.pool)))) { tally(0, null); return; }
    if (s.pool === WETH_POOL && live) { const p = price01(m, s); if (p) this.ethUsd = p; }
    const x = trade(m, s, live ? this.ethUsd : this.ethAt(t));
    if (!x) return tally(0, null);
    tally(x.usd, x.price);
    if (!into && !this.tracked.has(s.pool)) return;
    const cs = into?.candles || this.candles.get(s.pool) || {};
    for (const tf of Object.keys(TF)) cs[tf] = fold(cs[tf] || [], bucket(t, tf), x.price, x.usd, KEEP[tf]);
    const row = {t, block, tx: l.transactionHash, side: x.side, price: x.price, amount: x.amount, usd: x.usd};
    const tr = into?.trades || this.trades.get(s.pool) || [];
    tr.push(row); if (tr.length > TRADES) tr.splice(0, tr.length - TRADES);
    if (into) return;
    this.candles.set(s.pool, cs); this.trades.set(s.pool, tr); this.dirty.add(s.pool);
    if (live) this.broadcast(s.pool, {type: 'trade', token: x.token, symbol: x.symbol, lookalike: lookalike(x.symbol, x.token), pool: s.pool, ...row,
      candles: Object.fromEntries(Object.keys(TF).map(tf => [tf, cs[tf][cs[tf].length - 1]]))});
  }

  count(pool, t, usd, price) {
    const b = this.trend.get(pool) || new Map(), k = Math.floor(t / TREND_BUCKET) * TREND_BUCKET;
    const c = b.get(k) || [0, 0, null, null];
    c[0]++; c[1] += usd; if (price != null) { if (c[2] == null) c[2] = price; c[3] = price; }
    b.set(k, c);
    for (const key of b.keys()) { if (key < k - TREND_BUCKET * TREND_KEEP) b.delete(key); else break; }
    this.trend.set(pool, b);
  }

  // Name the busiest unnamed pools through DexScreener's public pairs API (30 a call), decimals from chain.
  async resolve(limit = 30) {
    const now = this.now();
    const todo = [...this.wanted].filter(([, w]) => !w.retryAt || w.retryAt < now).sort((a, b) => b[1].n - a[1].n).slice(0, limit);
    if (!todo.length) return;
    let pairs = [];
    try {
      const r = await this.fetch_(`https://api.dexscreener.com/latest/dex/pairs/robinhood/${todo.map(([p]) => p).join(',')}`);
      pairs = (await r.json())?.pairs || [];
    } catch { return; }
    const byId = new Map(pairs.map(p => [String(p.pairAddress).toLowerCase(), p]));
    const need = new Set();
    for (const [p] of todo) { const d = byId.get(p); if (d) { need.add(String(d.baseToken.address).toLowerCase()); need.add(String(d.quoteToken.address).toLowerCase()); } }
    const dec = this.decimals ||= new Map([[USDG, 6], [WETH, 18], [NATIVE, 18], [JAZZ, 18]]);
    const ask = [...need].filter(a => !dec.has(a) && isAddr(a));
    if (ask.length) {
      try {
        const res = await rpcBatch(ask.map(a => ['eth_call', [{to: a, data: '0x313ce567'}, 'latest']]), this.fetch_);
        ask.forEach((a, i) => { const v = res[i] && res[i] !== '0x' ? Number(BigInt(res[i])) : null; if (v != null && v <= 36) dec.set(a, v); });
      } catch { return; }
    }
    for (const [p, w] of todo) {
      const d = byId.get(p);
      if (!d) { this.wanted.set(p, {...w, retryAt: now + 10 * 60_000}); continue; }
      const b = String(d.baseToken.address).toLowerCase(), q = String(d.quoteToken.address).toLowerCase();
      const [token0, token1] = b < q ? [b, q] : [q, b];
      const sym = a => (a === b ? d.baseToken.symbol : d.quoteToken.symbol);
      if (!dec.has(token0) || !dec.has(token1)) { this.wanted.set(p, {...w, retryAt: now + 10 * 60_000}); continue; }
      this.meta.set(p, {kind: w.kind, token0, token1, dec0: dec.get(token0), dec1: dec.get(token1), sym0: sym(token0), sym1: sym(token1)});
      this.wanted.delete(p);
    }
  }

  // The deepest Robinhood Chain pool for a coin, against USDG or WETH/ETH (cached for an hour).
  async poolFor(token) {
    if (token === JAZZ) return JAZZ_POOL;
    if (token === WETH) return WETH_POOL;
    const hit = this.tokenPool.get(token);
    if (hit && hit.at > this.now() - 3600_000) return hit.pool;
    const r = await this.fetch_(`https://api.dexscreener.com/latest/dex/tokens/${token}`);
    const ps = ((await r.json())?.pairs || []).filter(p => p.chainId === 'robinhood' && ['v2', 'v3', 'v4'].includes((p.labels || [])[0] || (p.dexId === 'uniswap' ? 'v2' : '')))
      .filter(p => QUOTES.includes(String(p.quoteToken.address).toLowerCase()) || QUOTES.includes(String(p.baseToken.address).toLowerCase()))
      .sort((a, b) => ((b.liquidity || {}).usd || 0) - ((a.liquidity || {}).usd || 0));
    const p = ps[0];
    if (!p) { this.tokenPool.set(token, {pool: null, at: this.now()}); return null; }
    const pool = String(p.pairAddress).toLowerCase();
    if (!this.meta.has(pool)) this.wanted.set(pool, {kind: await this.kindOf(pool), n: 1e9});
    this.tokenPool.set(token, {pool, at: this.now()});
    return pool;
  }

  // Start building a pool's candles: the box backfill from KV, else the pool's own last 24 h of swaps. The history is
  // built off to the side, caught up to the live cursor, and switched on in one synchronous step, so no live trade is lost
  // or counted twice while it loads.
  track(pool) {
    this.used.set(pool, this.now());
    if (this.tracked.has(pool)) return Promise.resolve();
    this.tracking ??= new Map();
    if (!this.tracking.has(pool)) this.tracking.set(pool, this.load1(pool).finally(() => this.tracking.delete(pool)));
    return this.tracking.get(pool);
  }

  async load1(pool) {
    if (this.tracked.size >= MAX_TRACKED) throw Object.assign(Error('too many coins tracked right now'), {status: 503});
    if (!this.meta.get(pool)) { this.wanted.set(pool, {kind: this.wanted.get(pool)?.kind || await this.kindOf(pool), n: 1e9}); await this.resolve(); }
    const m = this.meta.get(pool);
    if (!m || m.unknown) throw Object.assign(Error('this pool is not named yet; try again in a minute'), {status: 503});
    if (!m.kind) throw Object.assign(Error('this pool is not a Uniswap v2, v3 or v4 pool'), {status: 404});
    const sd = sides(m), quote = sd && (sd.quote ? m.token1 : m.token0);
    if (pool !== WETH_POOL && quote !== USDG) await this.track(WETH_POOL);   // ETH-quoted history is priced at its own time
    let back = null;
    try { back = this.env.USAGE ? await this.env.USAGE.get('charts:backfill:' + pool, 'json') : null; } catch { back = null; }
    const into = {candles: this.candles.get(pool) || {}, trades: this.trades.get(pool) || []};
    let upTo;
    // An evicted pool's saved history comes back from storage and resumes from its own mark.
    const saved = await this.ctx.storage.get([...Object.keys(TF).map(tf => `c:${pool}:${tf}`), 't:' + pool, 'u:' + pool]);
    if (saved.get('u:' + pool) != null) {
      for (const tf of Object.keys(TF)) if (saved.get(`c:${pool}:${tf}`)) into.candles[tf] = saved.get(`c:${pool}:${tf}`);
      into.trades = saved.get('t:' + pool) || []; upTo = saved.get('u:' + pool);
    } else if (back?.candles && back.upToBlock) { into.candles = JSON.parse(JSON.stringify(back.candles)); into.trades = back.trades || []; upTo = back.upToBlock; }
    let head = this.cursor || Number(BigInt((await rpcBatch([['eth_blockNumber', []]], this.fetch_))[0]));
    upTo ??= pool === JAZZ_POOL ? JAZZ_POOL_INIT - 1 : Math.max(0, head - SELF_BACKFILL);
    const filter = m.kind === 'v4' ? {address: PM, topics: [TOPIC.v4, pool]} : {address: pool, topics: [TOPIC[m.kind]]};
    for (let pass = 0; pass < 5 && head > upTo; pass++) {
      const logs = await this.poolLogs(filter, upTo + 1, head);
      if (logs.length) {
        const at = await this.anchors(upTo + 1, head);
        for (const l of logs) this.take(l, Math.floor(at(Number(BigInt(l.blockNumber)))), {live: false, into});
      }
      upTo = head;
      if (!this.cursor) this.cursor = head;
      head = this.cursor;   // the live reader may have moved on while this loaded: catch up to it
    }
    // From here the live reader adds this pool's trades; nothing awaits between the last catch-up and the switch.
    this.candles.set(pool, into.candles); this.trades.set(pool, into.trades); this.upTo.set(pool, upTo); this.tracked.add(pool); this.dirty.add(pool);
    if (pool === WETH_POOL && !this.ethUsd) this.ethUsd = into.candles['1m']?.at(-1)?.[4] ?? null;
  }

  // A pool's Uniswap version, read from chain: a 32-byte id is a v4 pool; a v3 pool answers fee(), a v2 pair getReserves().
  async kindOf(pool) {
    if (/^0x[0-9a-f]{64}$/.test(pool)) return 'v4';
    // Each probe on its own: the selector a pool doesn't have reverts, and that must not hide the one it does.
    const probe = data => rpcBatch([['eth_call', [{to: pool, data}, 'latest']]], this.fetch_).then(r => r[0], () => null);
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
      } catch (e) { if (b - a < 2000) throw e; const mid = Math.floor((a + b) / 2); await go(a, mid); await go(mid + 1, b); }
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
      if (NOT_PROMOTED.has(token) || lookalike(symbol, token) || QUOTES.includes(token)) continue;
      const r = trendRow(b, now, window);
      if (r.swaps && r.price != null) rows.push({token, symbol, pool, kind: m.kind, ...r});  // a coin needs at least one priced trade
    }
    const best = new Map();
    for (const r of rows.sort((a, b) => b.volumeUsd - a.volumeUsd)) if (!best.has(r.token)) best.set(r.token, r);
    return [...best.values()].slice(0, limit);
  }

  broadcast(pool, msg) {
    const s = JSON.stringify(msg);
    for (const [ws, sub] of this.sockets) if (sub.pools.has(pool)) { try { ws.send(s); } catch { this.sockets.delete(ws); } }
  }

  async pushPeriodic() {
    const t = this.now();
    if (t - (this.lastTrend || 0) < 15_000) return;
    this.lastTrend = t;
    const want = [...this.sockets].filter(([, s]) => s.trending);
    if (want.length) { const s = JSON.stringify({type: 'trending', window: '1h', coins: this.trending(3600, 25)}); for (const [ws] of want) { try { ws.send(s); } catch { this.sockets.delete(ws); } } }
    // Cat wallets: refreshed off the swap loop (never awaited by a tick), each Cat once however many watch it, at most 50.
    if (!this.catLoop) {
      const cats = [...new Set([...this.sockets.values()].flatMap(sub => [...sub.cats]))].slice(0, 50);
      if (cats.length) this.catLoop = (async () => {
        for (const n of cats) {
          let msg;
          try { msg = JSON.stringify({type: 'cat', ...(await this.catNow(n))}); } catch { continue; }
          for (const [ws, sub] of this.sockets) if (sub.cats.has(n)) { try { ws.send(msg); } catch { this.sockets.delete(ws); } }
        }
      })().finally(() => { this.catLoop = null; });
    }
  }

  // A Cat's wallet now: balances read live (15 s cache), priced at the live candles; cost basis from the box backfill.
  async catNow(n) {
    const back = (this.env.USAGE ? await this.env.USAGE.get('charts:cat:' + n, 'json').catch(() => null) : null) || {};
    const wallet = back.wallet || await this.walletOf(n);
    let hit = this.catCache.get(n);
    if (!hit || hit.at < this.now() - 15_000) {
      const toks = [JAZZ, USDG, WETH, ...Object.values(PARTNERS)];
      const pad = '000000000000000000000000' + wallet.slice(2);
      const res = await rpcBatch([['eth_getBalance', [wallet, 'latest']], ...toks.map(a => ['eth_call', [{to: a, data: '0x70a08231' + pad}, 'latest']])], this.fetch_);
      const dec = {[JAZZ]: 18, [USDG]: 6, [WETH]: 18, ...(back.decimals || {})};
      const bal = {ETH: Number(BigInt(res[0])) / 1e18};
      toks.forEach((a, i) => { const v = res[i + 1] && res[i + 1] !== '0x' ? BigInt(res[i + 1]) : 0n; if (v) bal[a] = Number(v) / 10 ** (dec[a] ?? 18); });
      hit = {at: this.now(), bal}; this.catCache.set(n, hit);
    }
    const price = a => (a === USDG ? 1 : a === 'ETH' || a === WETH ? this.ethUsd : this.lastPrice(a));
    const positions = Object.entries(hit.bal).map(([a, q]) => {
      // A cost basis with an unpriced arrival (e.g. $JAZZ received before its pool opened) is unknown, never a guess.
      const bp = (back.positions || {})[a], p = price(a), cost = bp && !bp.unpricedMoves ? bp.cost : null, realized = bp?.realized ?? 0;
      return {token: a, amount: q, price: p ?? null, valueUsd: p != null ? q * p : null, costUsd: cost, unrealizedUsd: p != null && cost != null ? q * p - cost : null, realizedUsd: realized};
    });
    const value = positions.reduce((s, x) => s + (x.valueUsd || 0), 0);
    return {cat: n, wallet, at: Math.floor(this.now() / 1000), valueUsd: value, positions, unpriced: positions.filter(x => x.price == null).map(x => x.token)};
  }

  // A Cat's wallet: its ERC-6551 account (Tokenbound AccountV3, salt 0, Robinhood Chain), the same address cat_self gives.
  async walletOf(n) {
    this.wallets ??= new Map();
    if (!this.wallets.has(n)) {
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
    await this.wake();
    const url = new URL(req.url), q = url.searchParams, path = url.pathname;
    try {
      if (path === '/charts/live') return this.socket(req);
      if (path === '/charts/status') return json({block: this.cursor, liveSince: this.since, tracked: this.tracked.size, named: this.meta.size, naming: this.wanted.size,
        pools: this.trend.size, viewers: this.sockets.size, catchingUp: this.lag.size, ethUsd: this.ethUsd, lastError: this.lastError || null, gap: this.gap || null});
      if (path === '/charts/trending') {
        const w = {'5m': 300, '1h': 3600, '24h': 86400}[q.get('window') || '1h'];
        if (!w) return json({error: 'window is 5m, 1h or 24h'}, 400);
        return json({window: q.get('window') || '1h', countingSince: this.since, coins: this.trending(w, Math.min(100, Number(q.get('limit')) || 25)),
          note: 'All Uniswap v2, v3 and v4 swaps on Robinhood Chain, priced in USD through USDG or WETH. Look-alike coins and $JAZZCAT are left out.'});
      }
      const cat = /^\/charts\/cat\/(\d{1,4})$/.exec(path);
      if (cat) {
        const n = Number(cat[1]);
        if (n < 1 || n > 5678) return json({error: 'no such JazzCat'}, 404);
        const back = this.env.USAGE ? await this.env.USAGE.get('charts:cat:' + n, 'json').catch(() => null) : null;
        return json({cat: n, backfill: back ? {asOf: back.asOf, value: back.value, earnings: back.earnings, positions: back.positions} : null, now: await this.catNow(n),
          valueNote: back ? null : 'the day-by-day history joins from the box backfill; the live point and positions are read now',
          rule: 'value in USD (USDG at 1); cost basis = each coin\'s value when it arrived; P&L is on paper until sold'});
      }
      const token = String(q.get('token') || q.get('address') || '').toLowerCase(), poolQ = String(q.get('pool') || '').toLowerCase();
      if (!['/charts/candles', '/charts/trades', '/charts/token'].includes(path)) return json({error: 'not found'}, 404);
      if (token && !isAddr(token)) return json({error: 'token must be a 0x address'}, 400);
      if (poolQ && !isPool(poolQ)) return json({error: 'pool must be a pool address or a v4 pool id'}, 400);
      if (token === USDG) return json({error: 'USDG is the unit these charts are priced in'}, 400);
      const tf = q.get('tf') || '5m';
      if (path === '/charts/candles' && !TF[tf]) return json({error: `tf is one of ${Object.keys(TF).join(', ')}`}, 400);
      const pool = poolQ || (token && await this.poolFor(token));
      if (!pool) return json({error: 'no Robinhood Chain pool against USDG or WETH found for this coin'}, 404);
      await this.track(pool);
      const m = this.meta.get(pool), sd = m && sides(m);
      const base = m && sd ? {token: sd.base === 0 ? m.token0 : m.token1, symbol: sd.base === 0 ? m.sym0 : m.sym1, quote: sd.quote ? m.sym1 : m.sym0} : null;
      const head = {pool, kind: m?.kind ?? null, ...(base || {}), lookalike: base ? lookalike(base.symbol, base.token) : false, liveSince: this.since};
      if (path === '/charts/trades') return json({...head, trades: (this.trades.get(pool) || []).slice(-Math.min(200, Number(q.get('limit')) || 50)).reverse()});
      if (path === '/charts/token') {
        const c = this.candles.get(pool) || {}, d = c['1h'] || [], now = Math.floor(this.now() / 1000);
        const day = d.filter(x => x[0] >= now - 86400);
        return json({...head, price: (this.trades.get(pool) || []).at(-1)?.price ?? c['1m']?.at(-1)?.[4] ?? null, volume24hUsd: day.reduce((s, x) => s + x[5], 0), trades24h: day.reduce((s, x) => s + x[6], 0),
          high24h: day.length ? Math.max(...day.map(x => x[2])) : null, low24h: day.length ? Math.min(...day.map(x => x[3])) : null});
      }
      const list = (this.candles.get(pool) || {})[tf] || [];
      return json({...head, tf, candles: list.slice(-Math.min(KEEP[tf], Number(q.get('limit')) || 300)), columns: ['t', 'open', 'high', 'low', 'close', 'volumeUsd', 'trades']});
    } catch (e) {
      return json({error: String(e.message).slice(0, 200)}, e.status || 502);
    }
  }

  socket(req) {
    if (req.headers.get('upgrade') !== 'websocket') return json({error: 'this is a WebSocket: connect with Upgrade: websocket'}, 426);
    if (this.sockets.size >= MAX_SOCKETS) return json({error: 'too many viewers right now; try again shortly'}, 503);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const sub = {pools: new Set(), cats: new Set(), trending: false};
    this.sockets.set(server, sub);
    server.send(JSON.stringify({type: 'hello', liveSince: this.since, block: this.cursor, timeframes: Object.keys(TF)}));
    server.addEventListener('message', async ev => {
      let m;
      try { m = JSON.parse(String(ev.data).slice(0, 4000)); } catch { return; }
      for (const a of (Array.isArray(m.subscribe) ? m.subscribe : []).slice(0, 20)) {
        if (sub.pools.size >= 20) break;   // 20 coins a viewer
        const x = String(a).toLowerCase();
        try {
          const pool = this.meta.has(x) ? x : isAddr(x) ? await this.poolFor(x) : isPool(x) ? x : null;
          if (pool) { await this.track(pool); sub.pools.add(pool); }
        } catch (e) { server.send(JSON.stringify({type: 'error', subscribe: x, error: String(e.message).slice(0, 120)})); }
      }
      for (const n of (Array.isArray(m.cats) ? m.cats : []).slice(0, 5)) if (Number.isInteger(n) && n >= 1 && n <= 5678 && sub.cats.size < 5) sub.cats.add(n);   // 5 Cats a viewer
      if (typeof m.trending === 'boolean') sub.trending = m.trending;
      server.send(JSON.stringify({type: 'subscribed', pools: [...sub.pools], cats: [...sub.cats], trending: sub.trending}));
    });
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
