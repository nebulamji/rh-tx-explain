// perps-live.mjs, offline: fake viewer sockets, a fake upstream, manual timers, a stubbed Hyperliquid /info.
import test from 'node:test';
import assert from 'node:assert/strict';
import {clientOf} from './charts-live.mjs';
import {PerpsLive, route, upstreamOf, keyOf, LIMITS} from './perps-live.mjs';

class Sock { constructor() { this.sent = []; this.l = {}; this.closed = false; }
  addEventListener(k, f) { (this.l[k] ||= []).push(f); } emit(k, ev = {}) { for (const f of this.l[k] || []) f(ev); }
  send(x) { if (this.closed) throw Error('closed'); this.sent.push(JSON.parse(x)); } close() { this.closed = true; } }
const META = {universe: [{name: 'BTC'}, {name: 'ETH'}, {name: 'HYPE'}, {name: 'OLD', isDelisted: true}, {name: 'SOL'}, {name: 'DOGE'}]};
function setup({fetchImpl} = {}) {
  const ups = [], timers = []; let now = 1_000_000;
  const hub = new PerpsLive({}, {}, {connect: () => { const s = new Sock(); ups.push(s); return s; },
    fetchImpl: fetchImpl || (async (u, i) => new Response(JSON.stringify(JSON.parse(i.body).type === 'meta' ? META : []))),
    now: () => now, setTimer: (f, ms) => { const t = {f, at: now + ms}; timers.push(t); return t; }, clearTimer: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }});
  const tick = ms => { now += ms; for (const t of [...timers].filter(t => t.at <= now)) { timers.splice(timers.indexOf(t), 1); t.f(); } };
  const viewer = (ip = '1.1.1.1') => { const s = new Sock(); hub.attach(s, ip); return s; };
  const ask = async (s, subscribe) => { s.emit('message', {data: JSON.stringify({subscribe})}); await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); };
  return {hub, ups, timers, tick, viewer, ask};
}
const lastUp = s => s.sent.filter(m => m.method !== 'ping');

test('feeds map to Hyperliquid subscriptions; upstream messages route to a key and carry no wallet addresses', () => {
  assert.deepEqual(upstreamOf('candle:1m', 'HYPE'), {type: 'candle', coin: 'HYPE', interval: '1m'});
  assert.deepEqual(upstreamOf('book', 'BTC'), {type: 'l2Book', coin: 'BTC'}); assert.deepEqual(upstreamOf('funding', 'BTC'), {type: 'activeAssetCtx', coin: 'BTC'});
  assert.equal(upstreamOf('candle:2m', 'BTC'), null); assert.equal(upstreamOf('userFills', 'BTC'), null);
  const [k, t] = route({channel: 'trades', data: [{coin: 'HYPE', side: 'A', px: '67.18', sz: '11.16', time: 1, hash: '0xab', tid: 2, users: ['0x' + 'f'.repeat(40), '0x' + 'e'.repeat(40)]}]});
  assert.equal(k, 'trades|HYPE'); assert.deepEqual(t, [{px: '67.18', sz: '11.16', side: 'sell', time: 1}]); assert.ok(!JSON.stringify(t).includes('0x'), 'no addresses, no hashes');
  const [bk, b] = route({channel: 'l2Book', data: {coin: 'BTC', time: 5, levels: [Array.from({length: 30}, (_, i) => ({px: String(100 - i), sz: '1', n: 1})), [{px: '101', sz: '2', n: 1}]]}});
  assert.equal(bk, 'book|BTC'); assert.equal(b.bids.length, LIMITS.book); assert.deepEqual(b.asks, [['101', '2']]);
  assert.equal(route({channel: 'activeAssetCtx', data: {coin: 'HYPE', ctx: {funding: '0.0000125', markPx: '67.2'}}})[0], 'funding|HYPE');
  assert.equal(route({channel: 'candle', data: {s: 'HYPE', i: '1m', o: '1', c: '2', h: '3', l: '0.5', v: '9', t: 1, T: 2, n: 3}})[0], 'candle:1m|HYPE');
  for (const bad of [{channel: 'pong'}, {channel: 'subscriptionResponse', data: {}}, {channel: 'trades', data: []}, {}, null]) assert.equal(route(bad), null);
});

test('one upstream socket, one subscription per (feed, coin) however many viewers; the last one out unsubscribes', async () => {
  const {hub, ups, viewer, ask} = setup();
  const a = viewer(), b = viewer('2.2.2.2');
  await ask(a, [{coin: 'HYPE', feeds: ['candle:1m', 'book']}]);
  assert.equal(ups.length, 1, 'one upstream'); ups[0].emit('open');
  assert.deepEqual(lastUp(ups[0]).map(m => [m.method, m.subscription.type]), [['subscribe', 'candle'], ['subscribe', 'l2Book']]);
  await ask(b, [{coin: 'HYPE', feeds: ['book']}]);
  assert.equal(lastUp(ups[0]).length, 2, 'a second viewer of the same book adds no upstream subscription');
  ups[0].emit('message', {data: JSON.stringify({channel: 'l2Book', data: {coin: 'HYPE', time: 1, levels: [[{px: '1', sz: '1'}], [{px: '2', sz: '1'}]]}})});
  assert.ok(a.sent.some(m => m.type === 'perps' && m.feed === 'book') && b.sent.some(m => m.type === 'perps' && m.feed === 'book'), 'fanned out to both');
  ups[0].emit('message', {data: JSON.stringify({channel: 'candle', data: {s: 'HYPE', i: '1m', o: '1', c: '1', h: '1', l: '1', v: '1', t: 1, T: 2, n: 1}})});
  assert.ok(a.sent.some(m => m.feed === 'candle:1m') && !b.sent.some(m => m.feed === 'candle:1m'), 'only to who asked');
  a.emit('close');
  assert.deepEqual(lastUp(ups[0]).slice(2).map(m => [m.method, m.subscription.type]), [['unsubscribe', 'candle']], 'the candle had one viewer; the book still has b');
  b.emit('close');
  assert.deepEqual(lastUp(ups[0]).slice(3).map(m => [m.method, m.subscription.type]), [['unsubscribe', 'l2Book']]);
  assert.equal(hub.wanted.size, 0);
});

test('a viewer may ask only for live perps, at most 4 coins and 8 feeds; a new ask replaces the old one', async () => {
  const {hub, viewer, ask, tick} = setup();
  const a = viewer();
  await ask(a, [{coin: 'OLD', feeds: ['book']}, {coin: 'NOPE', feeds: ['book']}]);
  assert.equal(a.sent.filter(m => m.type === 'error').length, 2, 'a delisted perp and an unknown coin are refused');
  await ask(a, ['BTC', 'ETH', 'HYPE', 'SOL', 'DOGE'].map(coin => ({coin, feeds: ['book', 'trades']})));
  const sub = a.sent.filter(m => m.type === 'subscribed').at(-1);
  assert.equal(sub.feeds.length, LIMITS.feeds); assert.ok(new Set(sub.feeds.map(f => f.coin)).size <= LIMITS.coins);
  await ask(a, [{coin: 'BTC', feeds: ['funding']}]);
  assert.equal(a.sent.filter(m => m.type === 'subscribed').at(-1).full, 1, 'a 9th new upstream subscription from one address in a minute is refused (shell 12:29)');
  tick(60_000);
  await ask(a, [{coin: 'BTC', feeds: ['funding']}]);
  assert.deepEqual(a.sent.filter(m => m.type === 'subscribed').at(-1).feeds, [{feed: 'funding', coin: 'BTC'}]);
  assert.deepEqual([...hub.wanted.keys()], [keyOf('funding', 'BTC')], 'the old feeds were released upstream');
});

test('upstream: ping every 50 s, reconnect with backoff and subscribe again, close 30 s after the last viewer', async () => {
  const {hub, ups, tick, viewer, ask} = setup();
  const a = viewer(); await ask(a, [{coin: 'BTC', feeds: ['trades']}]); ups[0].emit('open');
  tick(50_000); assert.ok(ups[0].sent.some(m => m.method === 'ping'));
  ups[0].emit('close');
  assert.equal(ups.length, 1); tick(1000); assert.equal(ups.length, 2, 'reconnected after 1 s');
  ups[1].emit('open'); assert.deepEqual(lastUp(ups[1]).map(m => m.subscription.type), ['trades'], 'subscribed again');
  a.emit('close'); assert.equal(ups[1].closed, false); tick(29_000); assert.equal(ups[1].closed, false); tick(1000); assert.equal(ups[1].closed, true, 'closed 30 s after the last viewer');
  // a viewer arriving inside the grace keeps it open
  const {ups: u2, tick: t2, viewer: v2, ask: k2} = setup();
  const x = v2(); await k2(x, [{coin: 'BTC', feeds: ['trades']}]); u2[0].emit('open'); x.emit('close'); t2(10_000);
  const y = v2(); await k2(y, [{coin: 'BTC', feeds: ['trades']}]); t2(60_000); assert.equal(u2[0].closed, false);
});

test('limits: 4 sockets an IP; the upstream budget refuses past 60 subscriptions; a dead viewer is dropped, not thrown', async () => {
  const {hub, viewer, ask} = setup();
  const req = ip => new Request('https://x/perps/live', {headers: {upgrade: 'websocket', 'cf-connecting-ip': ip}});
  for (let i = 0; i < LIMITS.perIp; i++) viewer('9.9.9.9');
  assert.equal((await hub.fetch(req('9.9.9.9'))).status, 429);
  assert.equal((await hub.fetch(new Request('https://x/perps/live'))).status, 426, 'not a WebSocket');
  hub.wanted = new Map(Array.from({length: LIMITS.upstream}, (_, i) => [`book|C${i}`, new Set([{}])]));
  const a = viewer(); await ask(a, [{coin: 'BTC', feeds: ['book']}]);
  assert.equal(a.sent.filter(m => m.type === 'subscribed').at(-1).full, 1);
  const {hub: h2, ups, viewer: v, ask: k} = setup();
  const d = v(); await k(d, [{coin: 'ETH', feeds: ['trades']}]); ups[0].emit('open'); d.closed = true;
  ups[0].emit('message', {data: JSON.stringify({channel: 'trades', data: [{coin: 'ETH', side: 'B', px: '1', sz: '1', time: 1}]})});
  assert.equal(h2.viewers.size, 0); assert.equal(h2.wanted.size, 0);
});

test('GET /perps/candles: Hyperliquid candleSnapshot, checked coin and interval, cached 10 s', async () => {
  let calls = 0;
  const fetchImpl = async (u, i) => { const b = JSON.parse(i.body); if (b.type === 'meta') return new Response(JSON.stringify(META)); calls++;
    assert.equal(b.type, 'candleSnapshot'); assert.equal(b.req.coin, 'HYPE'); assert.equal(b.req.interval, '1h');
    return new Response(JSON.stringify([{t: 1, T: 2, s: 'HYPE', i: '1h', o: '1', c: '2', h: '3', l: '0.5', v: '9', n: 4}])); };
  const {hub} = setup({fetchImpl});
  const r = await (await hub.fetch(new Request('https://x/perps/candles?coin=HYPE&interval=1h&limit=2'))).json();
  assert.deepEqual(r.candles, [{t: 1, o: '1', h: '3', l: '0.5', c: '2', v: '9'}]); assert.equal(r.venue, 'Hyperliquid');
  await hub.fetch(new Request('https://x/perps/candles?coin=HYPE&interval=1h&limit=2')); assert.equal(calls, 1, 'cached');
  assert.equal((await hub.fetch(new Request('https://x/perps/candles?coin=OLD&interval=1h'))).status, 400);
  assert.equal((await hub.fetch(new Request('https://x/perps/candles?coin=HYPE&interval=2h'))).status, 400);
});

test('worker: /perps/live and /perps/candles are dark until PERPS_LIVE = on, then go to the one PerpsLive object', async () => {
  const {default: worker} = await import('./worker.mjs');
  for (const env of [{}, {PERPS_LIVE: 'on'}, {PERPS_HUB: {}}]) {
    const r = await worker.fetch(new Request('https://x.example/perps/candles?coin=BTC&interval=1h'), env, {waitUntil() {}});
    assert.equal(r.status, 404); assert.match((await r.json()).error, /not open yet/);
  }
  const names = []; const hub = {idFromName: n => { names.push(n); return n; }, get: () => ({fetch: async req => new Response(JSON.stringify({via: new URL(req.url).pathname}))})};
  const r = await worker.fetch(new Request('https://x.example/perps/candles?coin=BTC&interval=1h'), {PERPS_LIVE: 'on', PERPS_HUB: hub}, {waitUntil() {}});
  assert.deepEqual(await r.json(), {via: '/perps/candles'}); assert.deepEqual(names, ['hl']);
});

// review-2 12:28 P2 and shell 12:29: no request shape turns into a Hyperliquid call per viewer.
const MANY = {universe: ['BTC', 'ETH', 'HYPE', ...Array.from({length: 30}, (_, i) => 'C' + i)].map(name => ({name}))};
const candleHub = () => {
  const asked = [];
  const fetchImpl = async (u, i) => { const b = JSON.parse(i.body); if (b.type === 'meta') return new Response(JSON.stringify(MANY));
    asked.push(`${b.req.coin}|${b.req.interval}`); assert.ok(i.signal, 'every Hyperliquid read has a timeout');
    return new Response(JSON.stringify(Array.from({length: 600}, (_, t) => ({t, o: '1', c: '1', h: '1', l: '1', v: '1'})))); };
  const h = setup({fetchImpl});
  const get = (q, ip = '1.1.1.1') => h.hub.fetch(new Request('https://x/perps/candles?' + q, {headers: {'cf-connecting-ip': ip}}));
  return {...h, asked, get};
};

test('candles: one read per (coin, interval) shared by every limit and every parallel asker, sliced to the limit', async () => {
  const {asked, get, tick} = candleHub();
  for (let n = 1; n <= 100; n++) await get(`coin=BTC&interval=1m&limit=${n}`, '9.9.9.' + (n % 250));
  assert.deepEqual(asked, ['BTC|1m'], 'review-2\'s probe: 100 limits in 10 s, one upstream read (was 100)');
  const r = await (await get('coin=BTC&interval=1m&limit=3')).json();
  assert.deepEqual(r.candles.map(c => c.t), [597, 598, 599]); assert.equal(typeof r.ageMs, 'number');
  assert.equal((await (await get('coin=BTC&interval=1m&limit=900')).json()).candles.length, 500, 'at most 500');
  tick(10_000);
  await Promise.all(Array.from({length: 20}, (_, i) => get(`coin=BTC&interval=1m&limit=${i + 1}`, '8.8.8.' + i)));
  assert.deepEqual(asked, ['BTC|1m', 'BTC|1m'], '20 parallel askers after the cache ends share one read');
});

test('candles: an address reads upstream at most 8 times a minute (IPv6 per /64); over it, the last copy is served stale', async () => {
  const {asked, get, tick} = candleHub();
  for (let i = 0; i < 8; i++) assert.equal((await get(`coin=C${i}&interval=1h`, '2001:db8:1:2::' + i)).status, 200);
  const r = await get('coin=C8&interval=1h', '2001:db8:1:2:ffff::9');
  assert.equal(r.status, 503, 'the same /64 shares one budget'); assert.equal(asked.length, 8);
  assert.equal((await get('coin=C8&interval=1h', '2001:db8:1:3::1')).status, 200, 'another /64 has its own');
  tick(10_000);
  const stale = await (await get('coin=C0&interval=1h', '2001:db8:1:2::1')).json();
  assert.equal(stale.stale, true, 'a copy past 10 s, over budget: served, marked stale'); assert.equal(asked.length, 9);
  tick(60_000);
  assert.equal((await get('coin=C8&interval=1h', '2001:db8:1:2::1')).status, 200, 'a minute later the budget is back');
});

test('candles: 30 upstream reads a minute in all, the last 10 kept for BTC, ETH and HYPE', async () => {
  const {asked, get} = candleHub();
  for (let i = 0; i < 20; i++) assert.equal((await get(`coin=C${i}&interval=1h`, '7.7.7.' + i)).status, 200);
  assert.equal((await get('coin=C20&interval=1h', '7.7.8.1')).status, 503, 'other coins stop at 20');
  for (const [i, iv] of ['1m', '5m', '15m', '1h', '4h', '1d', '1m', '5m', '15m', '1h'].entries()) {
    const coin = i < 6 ? 'BTC' : 'ETH';
    assert.equal((await get(`coin=${coin}&interval=${iv}`, '6.6.6.' + i)).status, 200, `${coin} ${iv}`);
  }
  assert.equal((await get('coin=HYPE&interval=1h', '6.6.7.1')).status, 503, '30 in all'); assert.equal(asked.length, 30);
});

test('socket: 12 of the 60 upstream subscriptions are kept for the default coins; one /64 is one address', async () => {
  const {hub, viewer, ask} = setup({fetchImpl: async () => new Response(JSON.stringify(MANY))});
  const feeds = ['book', 'trades', 'funding', 'candle:1m'];
  for (let v = 0; v < 6; v++) await ask(viewer('5.5.5.' + v), [0, 1].map(j => ({coin: 'C' + (v * 2 + j), feeds})));
  assert.equal(hub.wanted.size, 48);
  const late = viewer('5.5.6.1'); await ask(late, [{coin: 'C20', feeds: ['book']}]);
  assert.equal(late.sent.filter(m => m.type === 'subscribed').at(-1).full, 1, 'other coins stop at 48');
  await ask(late, [{coin: 'BTC', feeds: ['book']}]);
  assert.deepEqual(late.sent.filter(m => m.type === 'subscribed').at(-1).feeds, [{feed: 'book', coin: 'BTC'}], 'a default coin still gets in');
  for (let i = 0; i < 4; i++) { assert.equal(hub.admit(clientOf('2001:db8:9:9::' + i)), null); viewer(clientOf('2001:db8:9:9::' + i)); }
  assert.equal(hub.admit(clientOf('2001:db8:9:9:ffff::1')).status, 429, 'a fifth socket from the same /64');
  assert.equal(hub.admit(clientOf('2001:db8:9:a::1')), null, 'the next /64 is another address');
});
