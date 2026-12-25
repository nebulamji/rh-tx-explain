// perps-live.mjs: live Hyperliquid perps for the Explorer's charts (KB's Programmable Wallets plan, S1 feeds): ONE upstream
// WebSocket to Hyperliquid, held by one Durable Object (PerpsLive, id "hl"), fanned out to every viewer. Hyperliquid limits
// connections and subscriptions per IP, and the Worker's egress IPs are shared, so viewers never connect to it themselves.
// - A viewer connects to GET /perps/live (WebSocket) and sends {subscribe: [{coin, feeds: ["candle:1m", "book", "trades",
//   "funding"]}]}: at most 4 coins and 8 feeds a viewer, coins from Hyperliquid's own perps list (meta), never delisted.
// - The object subscribes upstream once per (feed, coin) while at least one viewer wants it, and unsubscribes when the last
//   one leaves; at most MAX_UPSTREAM distinct subscriptions. It pings every 50 s (Hyperliquid drops a silent socket at 60 s),
//   reconnects with backoff and subscribes again, and closes the upstream 30 s after the last viewer leaves.
// - Out to viewers: {type: "perps", feed, coin, data}. Trades carry only price, size, side and time (Hyperliquid's trade
//   messages name both wallets; we pass on no addresses). The book is cut to 20 levels a side.
// - GET /perps/candles?coin&interval&limit: history for the chart (Hyperliquid's candleSnapshot). One read per (coin,
//   interval) every 10 s at most, shared by every viewer and sliced to `limit` (review-2 12:28 P2: a key with limit in it
//   let anyone turn each request into a Hyperliquid call). Upstream reads are budgeted per address (IPv6 per /64) and in
//   all, with a reserve for the default coins; over budget, the last copy is served marked stale, or a 503.
// - Availability (shell 12:29): an address opens at most 8 new upstream subscriptions a minute, and 12 of the 60 upstream
//   subscriptions are kept for the default coins, so a few addresses can't take the charts from everyone else.
// Read only: public market data. Holds no keys, moves nothing, signs nothing. Chart data, not copy: no price or returns talk.

import {clientOf} from './charts-live.mjs';   // one address per IPv4, one per IPv6 /64

export const HL_WS = 'wss://api.hyperliquid.xyz/ws', HL_INFO = 'https://api.hyperliquid.xyz/info';
export const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const IV_MS = {'1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3};
export const LIMITS = {sockets: 500, perIp: 4, coins: 4, feeds: 8, upstream: 60, upstreamReserved: 12, newKeysPerIp: 8, book: 20, candles: 500, msgChars: 2000,
  candleReadsPerIp: 8, candleReads: 30, candleReadsReserved: 10};
export const DEFAULT_COINS = new Set(['BTC', 'ETH', 'HYPE']);
const PING_MS = 50_000, IDLE_CLOSE_MS = 30_000, META_TTL = 600_000, CANDLE_TTL = 10_000, MINUTE = 60_000, READ_MS = 8_000;
const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store'}});

// A viewer's feed name -> Hyperliquid's subscription for a coin (pure, tested).
export function upstreamOf(feed, coin) {
  if (feed === 'book') return {type: 'l2Book', coin};
  if (feed === 'trades') return {type: 'trades', coin};
  if (feed === 'funding') return {type: 'activeAssetCtx', coin};
  const m = /^candle:(\w+)$/.exec(String(feed)); if (m && INTERVALS.includes(m[1])) return {type: 'candle', coin, interval: m[1]};
  return null;
}
export const keyOf = (feed, coin) => `${feed}|${coin}`;
const coinOf = key => key.slice(key.indexOf('|') + 1);
// Calls in the last minute, per name: take() counts one if under the cap.
class PerMinute {
  constructor(now) { this.now = now; this.m = new Map(); }
  count(k) { const cut = this.now() - MINUTE, l = (this.m.get(k) || []).filter(t => t > cut); if (l.length) this.m.set(k, l); else this.m.delete(k); return l.length; }
  take(k, cap) { if (this.count(k) >= cap) return false; (this.m.get(k) || this.m.set(k, []).get(k)).push(this.now()); if (this.m.size > 5000) this.m.delete(this.m.keys().next().value); return true; }
}

// An upstream message -> [key, data to send] (pure, tested). Unknown channels and malformed data give null.
export function route(msg) {
  const d = msg?.data;
  switch (msg?.channel) {
    case 'candle': return d?.s && d?.i ? [keyOf('candle:' + d.i, d.s), {t: d.t, T: d.T, o: d.o, h: d.h, l: d.l, c: d.c, v: d.v, n: d.n}] : null;
    case 'l2Book': return d?.coin && Array.isArray(d.levels) ? [keyOf('book', d.coin), {time: d.time, bids: (d.levels[0] || []).slice(0, LIMITS.book).map(x => [x.px, x.sz]), asks: (d.levels[1] || []).slice(0, LIMITS.book).map(x => [x.px, x.sz])}] : null;
    case 'trades': return Array.isArray(d) && d[0]?.coin ? [keyOf('trades', d[0].coin), d.map(t => ({px: t.px, sz: t.sz, side: t.side === 'B' ? 'buy' : 'sell', time: t.time}))] : null;
    case 'activeAssetCtx': return d?.coin && d.ctx ? [keyOf('funding', d.coin), {funding: d.ctx.funding, markPx: d.ctx.markPx, oraclePx: d.ctx.oraclePx, openInterest: d.ctx.openInterest, dayNtlVlm: d.ctx.dayNtlVlm, prevDayPx: d.ctx.prevDayPx}] : null;
    default: return null;
  }
}

export class PerpsLive {
  // deps: connect() -> a WebSocket-like {send, close, addEventListener}; fetchImpl for /info; now; setTimer/clearTimer.
  constructor(ctx, env, {connect = () => { const ws = new WebSocket(HL_WS); return ws; }, fetchImpl = (...a) => fetch(...a), now = () => Date.now(),
    setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t)} = {}) {
    this.ctx = ctx; this.env = env; this.connectImpl = connect; this.fetchImpl = fetchImpl; this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.viewers = new Map();   // socket -> {ip, keys: Set}
    this.wanted = new Map();    // key -> Set(socket)
    this.up = null; this.upOpen = false; this.upTries = 0; this.pingT = null; this.idleT = null; this.retryT = null;
    this.meta = null; this.metaAt = 0; this.candleCache = new Map(); this.candleInflight = new Map();
    this.reads = new PerMinute(now); this.newKeys = new PerMinute(now);
  }

  info(body) {
    return this.fetchImpl(HL_INFO, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(READ_MS)});
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith('/candles')) return this.candles(url, clientOf(req.headers.get('cf-connecting-ip') || 'unknown'));
    return this.socket(req);
  }

  // Hyperliquid's live perps (not delisted), refreshed every 10 minutes.
  async coins() {
    if (this.meta && this.now() - this.metaAt < META_TTL) return this.meta;
    const j = await (await this.info({type: 'meta'})).json();
    const list = (j?.universe || []).filter(u => u?.name && !u.isDelisted).map(u => u.name);
    if (!list.length) throw Error('Hyperliquid listed no perps');
    this.meta = new Set(list); this.metaAt = this.now();
    return this.meta;
  }

  async candles(url, ip = 'unknown') {
    const coin = String(url.searchParams.get('coin') || ''), interval = String(url.searchParams.get('interval') || '1h');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), LIMITS.candles);
    if (!INTERVALS.includes(interval)) return json({error: `interval is one of ${INTERVALS.join(', ')}`}, 400);
    let list; try { list = await this.coins(); } catch { return json({error: 'Hyperliquid did not answer; try again'}, 503); }
    if (!list.has(coin)) return json({error: 'coin is a live Hyperliquid perp, e.g. BTC, ETH, HYPE'}, 400);
    const k = `${coin}|${interval}`, hit = this.candleCache.get(k);
    const out = (h, extra = {}) => json({schema: 'njc-perps-candles/v1', venue: 'Hyperliquid', coin, interval, candles: h.rows.slice(-limit), ageMs: this.now() - h.at, ...extra});
    if (hit && this.now() - hit.at < CANDLE_TTL) return out(hit);
    if (!this.candleInflight.has(k)) {
      // one upstream read per key at a time; the asker's address and the total pay for it, the defaults keep a reserve
      const cap = DEFAULT_COINS.has(coin) ? LIMITS.candleReads : LIMITS.candleReads - LIMITS.candleReadsReserved;
      if (this.reads.count('*') >= cap || !this.reads.take(ip, LIMITS.candleReadsPerIp)) {
        return hit ? out(hit, {stale: true}) : json({error: 'charts are busy; try again in a minute'}, 503);
      }
      this.reads.take('*', Infinity);
      const end = this.now(), start = end - IV_MS[interval] * LIMITS.candles;
      this.candleInflight.set(k, (async () => {
        const rows = await (await this.info({type: 'candleSnapshot', req: {coin, interval, startTime: start, endTime: end}})).json();
        if (!Array.isArray(rows)) throw Error('not a list');
        const h = {at: this.now(), rows: rows.slice(-LIMITS.candles).map(d => ({t: d.t, o: d.o, h: d.h, l: d.l, c: d.c, v: d.v}))};
        this.candleCache.set(k, h); if (this.candleCache.size > 200) this.candleCache.delete(this.candleCache.keys().next().value);
        return h;
      })().finally(() => this.candleInflight.delete(k)));
    }
    try { return out(await this.candleInflight.get(k)); }
    catch { return hit ? out(hit, {stale: true}) : json({error: 'Hyperliquid did not answer; try again'}, 503); }
  }

  socket(req) {
    if (req.headers.get('upgrade') !== 'websocket') return json({error: 'this is a WebSocket: connect with Upgrade: websocket'}, 426);
    const ip = clientOf(req.headers.get('cf-connecting-ip') || 'unknown'), no = this.admit(ip);
    if (no) return no;
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    this.attach(server, ip);
    return new Response(null, {status: 101, webSocket: client});
  }

  // Room for one more viewer from this address (one per IPv4, one per IPv6 /64): null, or the refusal.
  admit(ip) {
    if (this.viewers.size >= LIMITS.sockets) return json({error: 'too many viewers right now; try again shortly'}, 503);
    if ([...this.viewers.values()].filter(v => v.ip === ip).length >= LIMITS.perIp) return json({error: `at most ${LIMITS.perIp} live connections from one viewer`}, 429);
    return null;
  }

  // A viewer's socket (a real one, or a test double): its messages, its subscriptions, its end.
  attach(ws, ip) {
    const v = {ip, keys: new Set(), busy: false};
    this.viewers.set(ws, v);
    this.say(ws, {type: 'hello', venue: 'Hyperliquid', feeds: ['candle:<1m|5m|15m|1h|4h|1d>', 'book', 'trades', 'funding'], limits: {coins: LIMITS.coins, feeds: LIMITS.feeds}});
    ws.addEventListener('message', ev => { this.onViewer(ws, ev.data).catch(() => {}); });
    const drop = () => this.detach(ws);
    ws.addEventListener('close', drop); ws.addEventListener('error', drop);
    if (this.idleT) { this.clearTimer(this.idleT); this.idleT = null; }
  }

  say(ws, o) { try { ws.send(JSON.stringify(o)); } catch { this.detach(ws); } }

  async onViewer(ws, raw) {
    const v = this.viewers.get(ws); if (!v) return;
    if (v.busy) { this.say(ws, {type: 'error', error: 'one message at a time: wait for "subscribed"'}); return; }
    let m; try { m = JSON.parse(String(raw).slice(0, LIMITS.msgChars)); } catch { return; }
    v.busy = true;
    try {
      const want = new Set();
      if (Array.isArray(m?.subscribe)) {
        let list; try { list = await this.coins(); } catch { this.say(ws, {type: 'error', error: 'Hyperliquid did not answer; try again'}); return; }
        const coins = new Set();
        for (const s of m.subscribe.slice(0, LIMITS.coins * 2)) {
          const coin = String(s?.coin || '');
          if (!list.has(coin)) { this.say(ws, {type: 'error', error: `${coin.slice(0, 20)} is not a live Hyperliquid perp`}); continue; }
          if (!coins.has(coin) && coins.size >= LIMITS.coins) continue;
          coins.add(coin);
          for (const f of (Array.isArray(s.feeds) ? s.feeds : []).slice(0, LIMITS.feeds)) if (upstreamOf(f, coin) && want.size < LIMITS.feeds) want.add(keyOf(f, coin));
        }
      }
      // replace the viewer's subscriptions with what it asked for now
      for (const k of [...v.keys]) if (!want.has(k)) this.release(ws, k);
      const refused = [];
      for (const k of want) if (!v.keys.has(k) && !this.hold(ws, k)) refused.push(k);
      this.say(ws, {type: 'subscribed', feeds: [...v.keys].map(k => { const [feed, coin] = k.split('|'); return {feed, coin}; }), ...(refused.length ? {full: refused.length} : {})});
    } finally { v.busy = false; }
  }

  hold(ws, key) {
    const v = this.viewers.get(ws); if (!v) return false;
    let set = this.wanted.get(key);
    if (!set) {
      // the upstream budget, refused and never queued: the last 12 are for the default coins, and one address opens at
      // most 8 new upstream subscriptions a minute (shell 12:29)
      if (this.wanted.size >= (DEFAULT_COINS.has(coinOf(key)) ? LIMITS.upstream : LIMITS.upstream - LIMITS.upstreamReserved)) return false;
      if (!this.newKeys.take(v.ip, LIMITS.newKeysPerIp)) return false;
      set = new Set(); this.wanted.set(key, set);
      this.upSend('subscribe', key);
    }
    set.add(ws); v.keys.add(key);
    this.ensureUp();
    return true;
  }

  release(ws, key) {
    const v = this.viewers.get(ws); if (v) v.keys.delete(key);
    const set = this.wanted.get(key); if (!set) return;
    set.delete(ws);
    if (!set.size) { this.wanted.delete(key); this.upSend('unsubscribe', key); }
  }

  detach(ws) {
    const v = this.viewers.get(ws); if (!v) return;
    for (const k of [...v.keys]) this.release(ws, k);
    this.viewers.delete(ws);
    if (!this.viewers.size && !this.idleT) this.idleT = this.setTimer(() => { this.idleT = null; if (!this.viewers.size) this.closeUp(); }, IDLE_CLOSE_MS);
  }

  upSend(method, key) {
    if (!this.up || !this.upOpen) return;   // sent on open for everything wanted
    const [feed, coin] = key.split('|');
    try { this.up.send(JSON.stringify({method, subscription: upstreamOf(feed, coin)})); } catch {}
  }

  ensureUp() {
    if (this.up || this.retryT) return;
    let ws; try { ws = this.connectImpl(); } catch { this.retry(); return; }
    this.up = ws; this.upOpen = false;
    ws.addEventListener('open', () => {
      this.upOpen = true; this.upTries = 0;
      for (const k of this.wanted.keys()) this.upSend('subscribe', k);
      this.pingT = this.setTimer(() => this.ping(), PING_MS);
    });
    ws.addEventListener('message', ev => this.onUp(ev.data));
    const lost = () => { if (this.up !== ws) return; this.up = null; this.upOpen = false; if (this.pingT) { this.clearTimer(this.pingT); this.pingT = null; } if (this.wanted.size) this.retry(); };
    ws.addEventListener('close', lost); ws.addEventListener('error', lost);
  }

  ping() {
    this.pingT = null;
    if (!this.up || !this.upOpen) return;
    try { this.up.send(JSON.stringify({method: 'ping'})); } catch {}
    this.pingT = this.setTimer(() => this.ping(), PING_MS);
  }

  retry() {
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(this.upTries++, 5));
    this.retryT = this.setTimer(() => { this.retryT = null; if (this.wanted.size) this.ensureUp(); }, wait);
  }

  closeUp() {
    const ws = this.up; this.up = null; this.upOpen = false;
    if (this.pingT) { this.clearTimer(this.pingT); this.pingT = null; }
    try { ws?.close(); } catch {}
  }

  onUp(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const r = route(m); if (!r) return;
    const [key, data] = r, set = this.wanted.get(key); if (!set) return;
    const [feed, coin] = key.split('|'), out = JSON.stringify({type: 'perps', feed, coin, data});
    for (const ws of [...set]) { try { ws.send(out); } catch { this.detach(ws); } }
  }
}
