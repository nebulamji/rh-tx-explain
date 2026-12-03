import test from 'node:test';
import assert from 'node:assert/strict';
import {bucket, etOffset, decodeSwap, trade, price01, fold, interp, lookalike, trendRow, sides, ChartsLive, chartsRoute, BUDGET,
  TOPIC, PM, USDG, WETH, JAZZ, JAZZ_POOL, WETH_POOL, PARTNERS, foldSwaps, knownMeta, JAZZ_POOL_INIT, BACKFILL_POOLS} from './charts-live.mjs';

const w = v => (v < 0n ? (1n << 256n) + v : v).toString(16).padStart(64, '0');
const data = (...xs) => '0x' + xs.map(x => w(BigInt(x))).join('');
const Q96 = 2n ** 96n;
const spFor = (price, d0, d1) => BigInt(Math.round(Math.sqrt(price / 10 ** (d0 - d1)) * 2 ** 48)) * 2n ** 48n;// sqrt(p)·2^96
const JAZZ_META = {kind: 'v4', token0: JAZZ, token1: USDG, dec0: 18, dec1: 6, sym0: 'JAZZ', sym1: 'USDG'};
const WETH_META = {kind: 'v3', token0: WETH, token1: USDG, dec0: 18, dec1: 6, sym0: 'WETH', sym1: 'USDG'};
const INIT = '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438';
const initLog = (id, c0, c1) => ({topics: [INIT, id, '0x' + c0.slice(2).padStart(64, '0'), '0x' + c1.slice(2).padStart(64, '0')], address: PM, data: '0x', blockNumber: '0x1', logIndex: '0x0', transactionHash: '0x' + '00'.repeat(32)});
const v4log = (pool, a0, a1, sp, block = 100, li = 0) => ({topics: [TOPIC.v4, pool, '0x' + '0'.repeat(64)], address: PM, data: data(a0, a1, sp, 1, 0, 0), blockNumber: '0x' + block.toString(16), logIndex: '0x' + li.toString(16), transactionHash: '0x' + 'ab'.repeat(32)});
const v3log = (pool, a0, a1, sp, block = 100, li = 1) => ({topics: [TOPIC.v3, '0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], address: pool, data: data(a0, a1, sp, 1, 0), blockNumber: '0x' + block.toString(16), logIndex: '0x' + li.toString(16), transactionHash: '0x' + 'cd'.repeat(32)});

test('New York day candles: 1d starts at midnight ET, 6h at midnight/6/noon/6 ET; small frames are plain multiples', () => {
  const t = Date.UTC(2026, 11, 1, 12, 34, 56) / 1000;
  assert.equal(etOffset(t), -18000);
  assert.equal(bucket(t, '1d'), Date.UTC(2026, 11, 1, 5) / 1000);
  assert.equal(bucket(t, '6h'), Date.UTC(2026, 11, 1, 11) / 1000);
  assert.equal(bucket(t, '12h'), Date.UTC(2026, 11, 1, 5) / 1000);
  assert.equal(bucket(t, '5m'), Date.UTC(2026, 11, 1, 12, 30) / 1000);
  assert.equal(bucket(t, '1m'), Date.UTC(2026, 11, 1, 12, 34) / 1000);
  assert.equal(etOffset(Date.UTC(2026, 6, 1) / 1000), -14400);
});

test('v4 $JAZZ buy: trader side, price from sqrtPrice, USD volume', () => {
  const s = decodeSwap(v4log(JAZZ_POOL, 10n ** 18n * 1000n, -100_000n, spFor(1e-4, 18, 6)));
  assert.equal(s.pool, JAZZ_POOL);
  const x = trade(JAZZ_META, s, null);
  assert.ok(Math.abs(x.price - 1e-4) / 1e-4 < 1e-6);
  assert.equal(x.side, 'buy'); assert.equal(x.amount, 1000); assert.equal(x.usd, 0.1); assert.equal(x.token, JAZZ);
});

test('v3 WETH/USDG: pool-side amounts flip to the trader; WETH is the coin, USDG the unit', () => {
  const s = decodeSwap(v3log(WETH_POOL, -(10n ** 18n), 1638n * 10n ** 6n, spFor(1638, 18, 6)));
  assert.deepEqual(sides(WETH_META), {base: 0, quote: 1});
  const x = trade(WETH_META, s, null);
  assert.ok(Math.abs(x.price - 1638) < 1e-6); assert.equal(x.side, 'buy'); assert.equal(x.usd, 1638);
});

test('v2 coin/WETH sell priced through ETH', () => {
  const coin = '0x0000000000000000000000000000000000000001';// below WETH: token0
  const m = {kind: 'v2', token0: coin, token1: WETH, dec0: 18, dec1: 18, sym0: 'COIN', sym1: 'WETH'};
  const log = {topics: [TOPIC.v2, '0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], address: '0x' + '22'.repeat(20), data: data(5000n * 10n ** 18n, 0, 0, 10n ** 18n), blockNumber: '0x1', logIndex: '0x0', transactionHash: '0x' + '11'.repeat(32)};
  const x = trade(m, decodeSwap(log), 2000);
  assert.ok(Math.abs(x.price - 0.4) < 1e-12); assert.equal(x.side, 'sell'); assert.equal(x.usd, 2000); assert.equal(x.amount, 5000);
  assert.equal(trade(m, decodeSwap(log), null), null, 'a WETH pair with no ETH price yet is not priced');
});

test('fold: same candle updates, new candle opens, an older trade only widens its own candle, keep trims', () => {
  const l = [];
  fold(l, 60, 1, 10, 3); fold(l, 60, 3, 5, 3); fold(l, 60, 2, 1, 3);
  assert.deepEqual(l, [[60, 1, 3, 1, 2, 16, 3]]);
  fold(l, 120, 5, 1, 3); fold(l, 60, 0.5, 1, 3);
  assert.deepEqual(l[0], [60, 1, 3, 0.5, 2, 17, 4]);
  fold(l, 180, 1, 1, 3); fold(l, 240, 1, 1, 3);
  assert.equal(l.length, 3); assert.equal(l[0][0], 120);
});

test('interp, look-alikes, trending window', () => {
  const at = interp([[100, 1000], [200, 1100]]);
  assert.equal(at(150), 1050); assert.equal(at(50), 1000); assert.equal(at(300), 1100);
  assert.equal(lookalike('USDG', '0x' + '99'.repeat(20)), true); assert.equal(lookalike('USDG', USDG), false); assert.equal(lookalike('PEPE', '0x' + '99'.repeat(20)), false);
  const b = new Map([[0, [2, 10, 1, 1.5]], [3600, [1, 5, 2, 2]]]);
  assert.deepEqual(trendRow(b, 3700, 3600), {swaps: 3, volumeUsd: 15, price: 2, changePct: 100}, 'a 5-minute bucket overlapping the window edge counts');
  assert.deepEqual(trendRow(b, 4000, 3600), {swaps: 1, volumeUsd: 5, price: 2, changePct: 0});
  const r = trendRow(b, 3700, 86400);
  assert.equal(r.swaps, 3); assert.equal(r.volumeUsd, 15); assert.equal(r.changePct, 100);
});

// A connected viewer, as socket() leaves one: only an open socket keeps the live reader running.
const viewer = (doo, sub = {}) => { const ws = {sent: [], send(m) { this.sent.push(m); }}; doo.sockets.set(ws, {ip: '1.2.3.4', pools: new Set(), cats: new Set(), trending: false, calls: false, paper: false, ...sub}); return ws; };

function harness(answer) {
  const store = new Map();
  const storage = {get: async k => (Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, store.get(x)])) : store.get(k)),
    put: async o => { for (const [k, v] of Object.entries(o)) store.set(k, structuredClone(v)); }, getAlarm: async () => null, setAlarm: async () => {}};
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (String(url).includes('dexscreener')) return Response.json(answer.dex(url));
    const body = JSON.parse(init.body);
    return Response.json(body.map(c => ({jsonrpc: '2.0', id: c.id, result: answer.rpc(c.method, c.params)})));
  };
  let now = Date.UTC(2026, 11, 1, 15) ;
  const doo = new ChartsLive({storage, blockConcurrencyWhile: f => f()}, {USAGE: {get: async () => null}}, {fetchImpl, now: () => now, sleep: async ms => { const t = now + ms; await null; now = Math.max(now, t); }});   // a budget wait moves the clock
  return {doo, store, calls, tick: ms => { now += ms; }};
}

test('a live tick: every swap counted for trending, tracked pools get candles and trades, unknown pools queue for naming', async () => {
  const UNKNOWN = '0x' + '77'.repeat(32), T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const answer = {
    rpc: (m, p) => {
      if (m === 'eth_blockNumber') return '0x' + (1100).toString(16);
      if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (p[0] === '0x' + (1081).toString(16) ? T0 : T0 + 19).toString(16)};
      if (m === 'eth_getLogs') {
        if (p[0].topics?.[0] === INIT) return p[0].topics[1] === UNKNOWN ? [initLog(UNKNOWN, WETH, '0x' + '33'.repeat(20))] : [];
        if (p[0].address === PM) return [v4log(JAZZ_POOL, 10n ** 18n * 1000n, -100_000n, spFor(1e-4, 18, 6), 1090, 0), v4log(UNKNOWN, 5n, -5n, spFor(1, 18, 18), 1091, 0)];
        if (p[0].topics[0] === TOPIC.v3) return [v3log(WETH_POOL, -(10n ** 18n), 1638n * 10n ** 6n, spFor(1638, 18, 6), 1095, 1)];
        return [];
      }
      if (m === 'eth_call') return '0x' + w(18n);
      return null;
    },
    dex: () => ({pairs: [{pairAddress: UNKNOWN, baseToken: {address: '0x' + '33'.repeat(20), symbol: 'NEW'}, quoteToken: {address: WETH, symbol: 'WETH'}}]}),
  };
  const h = harness(answer);
  await h.doo.ready;
  h.doo.cursor = 1080; h.doo.tracked.add(JAZZ_POOL); h.doo.candles.set(JAZZ_POOL, {}); h.doo.upTo.set(JAZZ_POOL, 1080);   // as load1() leaves it
  await h.doo.tick(); await h.doo.side;   // naming and Calls repair run beside the live loop
  assert.equal(h.doo.cursor, 1100);
  assert.ok(Math.abs(h.doo.ethUsd - 1638) < 1e-6);
  const c = h.doo.candles.get(JAZZ_POOL)['1m'];
  assert.equal(c.length, 1); assert.equal(c[0][6], 1); assert.equal(c[0][5], 0.1);
  assert.equal(h.doo.trades.get(JAZZ_POOL).length, 1);
  assert.equal(h.doo.trend.size, 3, 'all three pools counted, named or not');
  assert.ok(h.doo.meta.get(UNKNOWN), 'the unknown pool was named through DexScreener in the same tick');
  assert.deepEqual([h.doo.meta.get(UNKNOWN).sym0, h.doo.meta.get(UNKNOWN).sym1], ['WETH', 'NEW'], 'token0 is the lower address');
  const rows = h.doo.trending(3600, 10);
  assert.deepEqual(rows.map(r => r.symbol), ['JAZZ'], 'WETH is the unit, not a trending coin; the new pool had no priced trade yet');
});

test('routes: bad input is refused before any read; status answers', async () => {
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  const get = async p => (await h.doo.fetch(new Request('https://x.test' + p)));
  assert.equal((await get('/charts/candles?token=nope')).status, 400);
  assert.equal((await get(`/charts/candles?token=${USDG}`)).status, 400);
  assert.equal((await get(`/charts/candles?pool=${JAZZ_POOL}&tf=2m`)).status, 400, 'a bad timeframe is refused before anything loads');
  assert.equal((await get('/charts/trending?window=7d')).status, 400);
  assert.equal((await get('/charts/cat/0')).status, 404);
  assert.equal((await get('/charts/live')).status, 426);
  const st = await (await get('/charts/status')).json();
  assert.equal(st.viewers, 0);
  assert.equal((await chartsRoute(new Request('https://x.test/charts/status'), {})).status, 404, 'no binding = switched off');
  assert.equal((await chartsRoute(new Request('https://x.test/charts/status', {method: 'POST'}), {CHARTS_LIVE: {}})).status, 405);
});

test('track: history from the pool\'s own swaps, caught up to the live cursor, switched on once', async () => {
  const T0 = Date.UTC(2026, 11, 1, 14) / 1000;
  let cursorMoves = 0;
  const answer = {
    rpc: (m, p) => {
      if (m === 'eth_blockNumber') return '0x' + (5000).toString(16);
      if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + (Number(BigInt(p[0])) - 4000)).toString(16)};
      if (m === 'eth_getLogs') {
        const from = Number(BigInt(p[0].fromBlock));
        if (from <= 4500) { h.doo.cursor = 5010; cursorMoves++; return [v3log(WETH_POOL, -(10n ** 18n), 1000n * 10n ** 6n, spFor(1000, 18, 6), 4500, 0)]; }
        return [v3log(WETH_POOL, -(10n ** 18n), 2000n * 10n ** 6n, spFor(2000, 18, 6), 5005, 0)];
      }
      return null;
    },
    dex: () => ({pairs: []}),
  };
  const h = harness(answer);
  await h.doo.ready;
  h.doo.cursor = 5000;
  await h.doo.track(WETH_POOL);   // any pool but $JAZZ loads its last 24 h ($JAZZ loads from its pool's first block)
  assert.ok(h.doo.tracked.has(WETH_POOL));
  const tr = h.doo.trades.get(WETH_POOL);
  assert.equal(tr.length, 2, 'the history and the catch-up both landed, once each');
  assert.ok(Math.abs(tr[1].price - 2000) / 2000 < 1e-6);
  assert.equal(cursorMoves, 1);
  assert.equal(h.doo.trend.size, 0, 'history never counts toward live trending');
});

test('clock changes: a New York day across a clock change is one candle of 23 or 25 hours', () => {
  const at = iso => Date.parse(iso) / 1000;
  assert.equal(bucket(at('2027-03-14T15:00:00Z'), '1d'), at('2027-03-14T05:00:00Z'), 'spring: the day starts on EST');
  assert.equal(bucket(at('2027-03-15T10:00:00Z'), '1d'), at('2027-03-15T04:00:00Z'), 'the next day starts on EDT: a 23-hour candle');
  assert.equal(bucket(at('2026-11-01T20:00:00Z'), '1d'), at('2026-11-01T04:00:00Z'), 'fall: the day starts on EDT');
  assert.equal(bucket(at('2026-11-02T10:00:00Z'), '1d'), at('2026-11-02T05:00:00Z'), 'the next day starts on EST: a 25-hour candle');
  assert.equal(bucket(at('2026-11-01T03:59:59Z'), '1d'), at('2026-10-31T04:00:00Z'));
  assert.equal(bucket(at('2026-11-01T12:30:00Z'), '6h'), at('2026-11-01T11:00:00Z'), '6 AM EST');
  assert.equal(bucket(at('2026-11-01T09:00:00Z'), '6h'), at('2026-11-01T04:00:00Z'), 'midnight EDT (the 6 AM block starts at 11:00Z)');
});

test('restart: the cursor and each pool\'s block mark come back, so no saved swap is counted twice', async () => {
  const T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const answer = {
    rpc: (m, p) => {
      if (m === 'eth_blockNumber') return '0x' + (1100).toString(16);
      if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + Number(BigInt(p[0])) - 1081).toString(16)};
      if (m === 'eth_getLogs') return p[0].address === PM ? [v4log(JAZZ_POOL, 10n ** 18n, -100n, spFor(1e-4, 18, 6), 1090, 0)] : [];
      return null;
    }, dex: () => ({pairs: []})};
  const h = harness(answer);
  await h.doo.ready;
  h.doo.cursor = 1080; h.doo.tracked.add(JAZZ_POOL); h.doo.candles.set(JAZZ_POOL, {}); h.doo.upTo.set(JAZZ_POOL, 1080);   // as load1() leaves it
  await h.doo.tick();
  await h.doo.persist(true);
  const again = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map(k.filter(x => h.store.has(x)).map(x => [x, h.store.get(x)])) : h.store.get(k)),
    put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {USAGE: {get: async () => null}}, {fetchImpl: async (u, init) => {
    const body = JSON.parse(init.body); return Response.json(body.map(c => ({jsonrpc: '2.0', id: c.id, result: answer.rpc(c.method, c.params)})));
  }});
  await again.ready;
  assert.equal(again.cursor, 1100); assert.equal(again.upTo.get(JAZZ_POOL), 1100);
  again.take(v4log(JAZZ_POOL, 10n ** 18n, -100n, spFor(1e-4, 18, 6), 1090, 0), T0 + 9, {live: false});
  assert.equal(again.candles.get(JAZZ_POOL)['1m'][0][6], 1, 'a replayed swap at or below the mark is skipped');
  await again.tick();
  assert.equal(again.trades.get(JAZZ_POOL).length, 1);
});

test('history is priced at its own ETH price; the live feed flags look-alikes; versions come from chain', async () => {
  const h = harness({rpc: (m, p) => (m === 'eth_call' && p[0].data === '0xddca3f43' ? '0x' + w(3000n) : '0x'), dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.candles.set(WETH_POOL, {'1m': [[1000, 1, 1, 1, 1500, 0, 1], [1060, 1, 1, 1, 1600, 0, 1]]});
  assert.equal(h.doo.ethAt(1059), null, 'the 1000 candle has not closed by 1059: no later price is used');
  assert.equal(h.doo.ethAt(1061), 1500); assert.equal(h.doo.ethAt(5000), 1600); assert.equal(h.doo.ethAt(10), null);
  h.doo.trades.set(WETH_POOL, [{t: 1030, price: 1510}, {t: 1050, price: 1520}]);
  assert.equal(h.doo.ethAt(1040), 1510, 'an exact trade at or before the swap wins');
  assert.equal(await h.doo.kindOf('0x' + '44'.repeat(20)), 'v3');
  assert.equal(await h.doo.kindOf(JAZZ_POOL), 'v4');
  const fake = '0x' + '55'.repeat(32), sent = [];
  h.doo.meta.set(fake, {kind: 'v4', token0: '0x0000000000000000000000000000000000000009', token1: USDG, dec0: 18, dec1: 6, sym0: 'USDG', sym1: 'USDG'});
  h.doo.tracked.add(fake); h.doo.candles.set(fake, {});
  h.doo.sockets.set({send: m => sent.push(JSON.parse(m))}, {pools: new Set([fake]), cats: new Set(), trending: false});
  h.doo.take(v4log(fake, 10n ** 18n, -(10n ** 6n), spFor(1, 18, 6), 5, 0), 100);
  assert.equal(sent[0].type, 'trade'); assert.equal(sent[0].lookalike, true);
});

test('round 2: a malformed log is skipped; a reverted probe never hides the other; a lagging pool repairs without double counting', async () => {
  assert.equal(decodeSwap({topics: [TOPIC.v3, '0x', '0x'], address: '0x' + '66'.repeat(20), data: '0x' + '00'.repeat(32)}), null);
  assert.equal(decodeSwap({topics: [TOPIC.v4, 'bad'], address: PM, data: data(1, 2, 3, 4, 5, 6)}), null);
  const revert = {rpc: (m, p) => { if (m === 'eth_call' && p[0].data === '0xddca3f43') throw Object.assign(Error('revert'), {rpc: true}); return m === 'eth_call' ? '0x' + w(1n) + w(2n) + w(3n) : null; }, dex: () => ({pairs: []})};
  const store = new Map();
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {
    fetchImpl: async (u, init) => { const body = JSON.parse(init.body); return Response.json(body.map(c => { try { return {jsonrpc: '2.0', id: c.id, result: revert.rpc(c.method, c.params)}; } catch { return {jsonrpc: '2.0', id: c.id, error: {message: 'execution reverted'}}; } })); }});
  await doo.ready;
  assert.equal(await doo.kindOf('0x' + '44'.repeat(20)), 'v2', 'fee() reverted, getReserves() answered');
  const T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const a = {rpc: (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (9000).toString(16);
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + Number(BigInt(p[0]))).toString(16)};
    if (m === 'eth_getLogs') {
      const from = Number(BigInt(p[0].fromBlock)), to = Number(BigInt(p[0].toBlock));
      const all = [v4log(JAZZ_POOL, 10n ** 18n, -100n, spFor(1e-4, 18, 6), 2000, 0), v4log(JAZZ_POOL, 10n ** 18n, -100n, spFor(1e-4, 18, 6), 8500, 0)];
      return p[0].address === PM ? all.filter(l => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to; }) : [];
    }
    return null;
  }, dex: () => ({pairs: []})};
  const h = harness(a);
  await h.doo.ready;
  h.doo.cursor = 1000; h.doo.tracked.add(JAZZ_POOL); h.doo.candles.set(JAZZ_POOL, {}); h.doo.upTo.set(JAZZ_POOL, 1000);
  await h.doo.tick();   // a 8,000-block pause: the pool lags; the live tick doesn't wait for its repair
  assert.equal(h.doo.lag.size, 1);
  await h.doo.historyRound();   // the background round repairs it from its own swaps
  assert.equal(h.doo.lag.size, 0);
  assert.equal(h.doo.trades.get(JAZZ_POOL).length, 2, 'both swaps once: the one in the pause and the one in the live window');
  assert.equal(h.doo.upTo.get(JAZZ_POOL), 9000);
});

test('round 2: unwatched pools are evicted after 6 hours; seeds and watched pools stay', async () => {
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  const old = '0x' + '88'.repeat(32), kept = '0x' + '99'.repeat(32);
  for (const p of [old, kept, JAZZ_POOL]) { h.doo.tracked.add(p); h.doo.used.set(p, 0); }
  h.doo.sockets.set({send() {}}, {pools: new Set([kept]), cats: new Set(), trending: false});
  h.tick(7 * 3600_000); h.doo.evict();
  assert.deepEqual([...h.doo.tracked].sort(), [JAZZ_POOL, kept].sort());
});

test('round 3: a refused live read is split and the cursor stops at what was read; marks behind the cursor repair after restart; caches stay bounded', async () => {
  const T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const a = {rpc: (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (1400).toString(16);
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + Number(BigInt(p[0]))).toString(16)};
    if (m === 'eth_getLogs') {
      const from = Number(BigInt(p[0].fromBlock)), to = Number(BigInt(p[0].toBlock));
      if (to - from > 150) throw Object.assign(Error('query returned more than 10000 results'), {rpc: true});
      if (from > 1300) throw Object.assign(Error('header not found'), {rpc: true});
      return p[0].address === PM && from <= 1250 && to >= 1250 ? [v4log(JAZZ_POOL, 10n ** 18n, -100n, spFor(1e-4, 18, 6), 1250, 0)] : [];
    }
    return null;
  }, dex: () => ({pairs: []})};
  const store = new Map();
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, store.get(x)])) : store.get(k)), put: async o => { for (const [k, v] of Object.entries(o)) store.set(k, v); },
    getAlarm: async () => null, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async (u, init) => {
    const body = JSON.parse(init.body);
    return Response.json(body.map(c => { try { return {jsonrpc: '2.0', id: c.id, result: a.rpc(c.method, c.params)}; } catch (e) { return {jsonrpc: '2.0', id: c.id, error: {message: e.message}}; } }));
  }});
  await doo.ready;
  doo.cursor = 1000; doo.tracked.add(JAZZ_POOL); doo.candles.set(JAZZ_POOL, {}); doo.upTo.set(JAZZ_POOL, 1000);
  await doo.tick();
  assert.ok(doo.cursor >= 1250 && doo.cursor <= 1300, `the cursor stopped inside what was read (${doo.cursor})`);
  assert.equal(doo.trades.get(JAZZ_POOL).length, 1);
  assert.equal(doo.upTo.get(JAZZ_POOL), doo.cursor);
  // restart with a pool mark behind the saved cursor: it is queued for repair
  store.set('tracked', [JAZZ_POOL]); store.set('cursor', 2000); store.set('u:' + JAZZ_POOL, 1500);
  const again = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, store.get(x)])) : store.get(k)), put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}},
    blockConcurrencyWhile: f => f()}, {});
  await again.ready;
  assert.ok(again.lag.has(JAZZ_POOL));
  // bounded caches
  for (let i = 0; i < 2500; i++) again.tokenPool.set('0x' + i.toString(16).padStart(40, '0'), {pool: null, at: Date.now()});
  again.prune();
  assert.ok(again.tokenPool.size <= 2000);
});

test('round 3: a cost basis older than the live balance is unknown', async () => {
  const h = harness({rpc: (m) => (m === 'eth_getBalance' ? '0x0' : m === 'eth_call' ? '0x' + w(5n * 10n ** 18n) : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.env.USAGE = {get: async () => ({wallet: '0x' + '12'.repeat(20), positions: {[JAZZ]: {amount: 10, cost: 1, realized: 0, unpricedMoves: 0}}})};
  h.doo.candles.set(JAZZ_POOL, {'1m': [[0, 1, 1, 1, 0.5, 0, 1]]});
  const n = await h.doo.catNow(7);
  const j = n.positions.find(x => x.token === JAZZ);
  assert.equal(j.amount, 5); assert.equal(j.costUsd, null, 'moved since the backfill: unknown, not a fake loss'); assert.equal(j.unrealizedUsd, null);
});

test('calls feed: sealed, revealed and settled events, outcomes only, pushed to call viewers and served by seq', async () => {
  const {callEvent, CALL_BOOK} = await import('./charts-live.mjs');
  const by = '0x000000000000000000000000ff122dfec6029510aa36996ec6f5a67c84d75bdb';
  const sealed = {address: CALL_BOOK, topics: [TOPIC.sealed, '0x' + w(101n), by], data: data(0, 3, 1796070000, 0), blockNumber: '0x10', logIndex: '0x0', transactionHash: '0x' + 'aa'.repeat(32)};
  const scored = {address: CALL_BOOK, topics: [TOPIC.scored, '0x' + w(101n), '0x' + w(4n)], data: data(2, 7, -100, 55, 1), blockNumber: '0x11', logIndex: '0x0', transactionHash: '0x' + 'bb'.repeat(32)};
  const forfeit = {...scored, data: data(1, 7, -100, 0, 0)};
  assert.deepEqual(callEvent(sealed, 1).type, 'sealed'); assert.equal(callEvent(sealed, 1).house, true); assert.equal(callEvent(sealed, 1).calls, 3); assert.equal(callEvent(sealed, 1).mode, 'paper');
  const e = callEvent(scored, 2);
  assert.equal(e.cat, 4); assert.equal(e.outcome, 'wrong'); assert.equal(e.index, 2);
  assert.ok(!('asset' in e) && !('up' in e) && !('size' in e) && !('moveBps' in e), 'no strategy in the feed');
  assert.equal(callEvent(forfeit, 3).outcome, 'forfeit');
  assert.equal(callEvent({...scored, data: '0x1234'}, 3), null);
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  const sent = [];
  h.doo.sockets.set({send: m => sent.push(JSON.parse(m))}, {pools: new Set(), cats: new Set(), trending: false, calls: true});
  h.doo.call(sealed, 1); h.doo.call(scored, 2);
  assert.deepEqual(sent.map(x => `${x.type}:${x.event}:${x.seq}`), ['call:sealed:1', 'call:settled:2']);
  const r = await (await h.doo.fetch(new Request('https://x.test/charts/calls?since=1'))).json();
  assert.equal(r.items.length, 1); assert.equal(r.items[0].outcome, 'wrong');
  h.doo.env.USAGE = {get: async k => (k === 'calls:ranking' ? {window: {}, board: {status: 'empty', ranked: [], building: [], pending: []}} : {board: {ranked: [{cat: 4, n: 60, rank: 1}], building: [], pending: []}})};
  const c = await (await h.doo.fetch(new Request('https://x.test/charts/calls/cat/4'))).json();
  assert.equal(c.season.status, 'empty'); assert.equal(c.season.row, null); assert.equal(c.allCalls.row.rank, 1); assert.equal(c.recent.length, 1);
});

test('round 4: a failed save keeps pools unsaved; a pause\'s Call Book events are repaired into the feed; trending ages out; unminted Cats are 404', async () => {
  const store = new Map();
  let fail = true;
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : store.get(k)), put: async o => { if (fail) throw Error('write failed'); for (const [k, v] of Object.entries(o)) store.set(k, v); },
    getAlarm: async () => null, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async () => Response.json([])});
  await doo.ready;
  doo.candles.set(JAZZ_POOL, {'1m': [[60, 1, 1, 1, 1, 1, 1]]}); doo.markDirty(JAZZ_POOL);
  await assert.rejects(doo.persist(true));
  assert.ok(doo.dirty.has(JAZZ_POOL), 'still unsaved after the failed write');
  fail = false; await doo.persist(true);
  assert.ok(!doo.dirty.has(JAZZ_POOL)); assert.ok(store.has(`c:${JAZZ_POOL}:1m`));
  const {CALL_BOOK} = await import('./charts-live.mjs');
  const T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const sealedAt = b => ({address: CALL_BOOK, topics: [TOPIC.sealed, '0x' + w(BigInt(b)), '0x' + w(1n)], data: data(0, 2, 1, 0), blockNumber: '0x' + b.toString(16), logIndex: '0x0', transactionHash: '0x' + 'cc'.repeat(32)});
  const h = harness({rpc: (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (20000).toString(16);
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + Number(BigInt(p[0]))).toString(16)};
    if (m === 'eth_getLogs') { const f = Number(BigInt(p[0].fromBlock)), t = Number(BigInt(p[0].toBlock)); return p[0].address === CALL_BOOK && p[0].topics[0] === TOPIC.sealed ? [5000, 19000].filter(b => b >= f && b <= t).map(sealedAt) : []; }
    if (m === 'eth_call') throw Object.assign(Error('execution reverted'), {rpc: true});
    return null;
  }, dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.cursor = 1000;
  await h.doo.tick(); await h.doo.side;
  const types = h.doo.feed.map(x => `${x.round}${x.late ? ' late' : ''}`).sort();
  assert.deepEqual(types, ['19000', '5000 late'], 'the event inside the pause came back through the repair, marked late');
  assert.equal(h.doo.callsGap.length, 0);
  h.doo.trend.set('0x' + 'ab'.repeat(32), new Map([[0, [1, 1, 1, 1]]]));
  h.doo.prune();
  assert.ok(!h.doo.trend.has('0x' + 'ab'.repeat(32)), 'a pool with only old buckets leaves trending');
  assert.equal((await h.doo.fetch(new Request('https://x.test/charts/cat/5000'))).status, 404);
});

test('round 5: a repaired event next to a live one is published once; a cold-start pool load leaves the cursor to tick(); the newest events survive a big repair', async () => {
  const {CALL_BOOK} = await import('./charts-live.mjs');
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  const ev = b => ({address: CALL_BOOK, topics: [TOPIC.sealed, '0x' + w(BigInt(b)), '0x' + w(1n)], data: data(0, 1, 1, 0), blockNumber: '0x' + b.toString(16), logIndex: '0x3', transactionHash: '0x' + b.toString(16).padStart(64, '0')});
  h.doo.call(ev(700), 1); h.doo.call(ev(700), 1, {late: true});
  assert.equal(h.doo.feed.length, 1, 'same log, one item');
  for (let b = 1; b <= 600; b++) h.doo.call(ev(b), 1, {late: true});   // an old repair bigger than the feed
  assert.equal(h.doo.feed.length, 500);
  assert.ok(h.doo.feed.some(x => x.block === 700), 'the newest event (block 700) is kept');
  const r = await (await h.doo.fetch(new Request('https://x.test/charts/calls?limit=3'))).json();
  assert.deepEqual(r.items.map(x => x.block), [700, 600, 599], 'newest first by block');
  // a pool loaded before the first tick does not set the shared cursor
  const T0 = Date.UTC(2026, 11, 1, 15) / 1000;
  const g = harness({rpc: (m, p) => m === 'eth_blockNumber' ? '0x' + (5000).toString(16) : m === 'eth_getBlockByNumber' ? {timestamp: '0x' + (T0 + Number(BigInt(p[0]))).toString(16)} : m === 'eth_getLogs' ? [] : null, dex: () => ({pairs: []})});
  await g.doo.ready;
  await g.doo.track(WETH_POOL);
  assert.equal(g.doo.cursor, 0, 'tick() owns the cursor');
  assert.ok(g.doo.tracked.has(WETH_POOL));
});

test('round 6: the feed and caches persist in chunks and come back; tracked lists only saved pools; since-paging never skips', async () => {
  const store = new Map();
  const st = {get: async k => (Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, store.get(x)])) : store.get(k)),
    put: async o => { for (const [k, v] of Object.entries(o)) { assert.ok(JSON.stringify(v ?? null).length < 128 * 1024, `${k} under the value limit`); store.set(k, structuredClone(v)); } },
    getAlarm: async () => null, setAlarm: async () => {}};
  const {CALL_BOOK} = await import('./charts-live.mjs');
  const doo = new ChartsLive({storage: st, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async () => Response.json([])});
  await doo.ready;
  for (let b = 1; b <= 500; b++) doo.call({address: CALL_BOOK, topics: [TOPIC.sealed, '0x' + w(BigInt(b)), '0x' + w(1n)], data: data(0, 9, 1796070000, 0), blockNumber: '0x' + b.toString(16), logIndex: '0x0', transactionHash: '0x' + b.toString(16).padStart(64, 'f')}, b);
  doo.tracked.add(JAZZ_POOL); doo.tracked.add(WETH_POOL); doo.upTo.set(JAZZ_POOL, 10); doo.candles.set(JAZZ_POOL, {'1m': [[60, 1, 1, 1, 1, 1, 1]]}); doo.markDirty(JAZZ_POOL);
  await doo.persist(true);
  assert.deepEqual(store.get('tracked'), [JAZZ_POOL], 'WETH has no saved history yet, so it is not listed');
  const again = new ChartsLive({storage: st, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async () => Response.json([])});
  await again.ready;
  assert.equal(again.feed.length, 500); assert.equal(again.feedSeq, 500); assert.deepEqual([...again.tracked], [JAZZ_POOL]);
  const p1 = await (await again.fetch(new Request('https://x.test/charts/calls?since=0&limit=200'))).json();
  const p2 = await (await again.fetch(new Request(`https://x.test/charts/calls?since=${p1.next}&limit=200`))).json();
  assert.equal(p1.items[0].seq, 1); assert.equal(p1.next, 200); assert.equal(p2.items[0].seq, 201, 'the next page starts where the last one ended');
});

test('round 6: a cost basis holds only when the wallet had no transfer of that token since the backfill block', async () => {
  let moves = [];
  const h = harness({rpc: (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (10_500).toString(16);
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_call') return '0x' + w(10n * 10n ** 18n);
    if (m === 'eth_getLogs') return moves;
    return null;
  }, dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.env.USAGE = {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 10_000, positions: {[JAZZ]: {amount: 10, cost: 1, realized: 0, unpricedMoves: 0}}})};
  h.doo.candles.set(JAZZ_POOL, {'1m': [[0, 1, 1, 1, 0.5, 0, 1]]});
  let j = (await h.doo.catNow(7)).positions.find(x => x.token === JAZZ);
  assert.equal(j.costUsd, 1); assert.equal(j.unrealizedUsd, 4);
  moves = [{address: JAZZ}]; h.doo.catCache.clear();
  j = (await h.doo.catNow(7)).positions.find(x => x.token === JAZZ);
  assert.equal(j.costUsd, null, 'a sale and re-buy since the backfill: the old basis is not used');
});

test('round 7: trending survives a restart and every checkpoint value stays under 128 KiB at full size; in-flight names are kept; seed misses retry', async () => {
  const store = new Map();
  let biggest = 0;
  const st = {get: async k => (Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, store.get(x)])) : store.get(k)),
    put: async o => { assert.ok(Object.keys(o).length <= 128); for (const [k, v] of Object.entries(o)) { biggest = Math.max(biggest, JSON.stringify(v ?? null).length); store.set(k, structuredClone(v)); } },
    getAlarm: async () => null, setAlarm: async () => {}};
  let now = Date.UTC(2026, 11, 1, 15);
  const doo = new ChartsLive({storage: st, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async () => Response.json([]), now: () => now});
  await doo.ready;
  const t0 = Math.floor(now / 1000) - 86000;
  for (let p = 0; p < 150; p++) { const b = new Map(); for (let i = 0; i < 288; i++) b.set(Math.floor((t0 + i * 300) / 300) * 300, [12, 12345.678, 0.000123456789, 0.000123987654]); doo.trend.set('0x' + p.toString(16).padStart(64, 'a'), b); }
  await doo.persist(true);
  assert.ok(biggest < 128 * 1024, `largest value ${biggest} bytes`);
  const again = new ChartsLive({storage: st, blockConcurrencyWhile: f => f()}, {}, {fetchImpl: async () => Response.json([]), now: () => now});
  await again.ready;
  assert.equal(again.trend.size, 150);
  // in-flight load keeps its names through prune
  const pool = '0x' + 'de'.repeat(32);
  again.meta.set(pool, {kind: 'v4', token0: JAZZ, token1: USDG, dec0: 18, dec1: 6, sym0: 'JAZZ', sym1: 'USDG'});
  again.tracking = new Map([[pool, Promise.resolve()]]);
  again.prune();
  assert.ok(again.meta.has(pool));
  // a seed whose pool is not indexed yet is retried later, not marked done
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.poolFor = async () => null;
  viewer(h.doo);   // only a viewer runs the reader
  await h.doo.alarm();
  assert.ok(!h.doo.seedDone?.size, 'nothing marked done'); assert.ok(h.doo.seedNext.size >= 1, 'a retry is scheduled');
});

test('round 8: one token\'s failing decimals holds back only its pool; in-flight loads count toward the cap; names are checked for look-alikes; native ETH basis is unknown', async () => {
  const good = '0x' + '31'.repeat(20), bad = '0x' + '32'.repeat(20), P1 = '0x' + '41'.repeat(32), P2 = '0x' + '42'.repeat(32);
  const h = harness({rpc: (m, p) => { if (m === 'eth_call' && p[0].to === bad) throw Object.assign(Error('execution reverted'), {rpc: true}); return m === 'eth_call' ? '0x' + w(18n) : null; },
    dex: () => ({pairs: [{pairAddress: P1, baseToken: {address: good, symbol: 'GOOD', name: 'Good'}, quoteToken: {address: USDG, symbol: 'USDG', name: 'USDG'}},
      {pairAddress: P2, baseToken: {address: bad, symbol: 'BAD', name: 'Bad'}, quoteToken: {address: USDG, symbol: 'USDG', name: 'USDG'}}]})});
  const errFetch = h.doo.fetch_;
  h.doo.fetch_ = async (u, init) => {
    if (String(u).includes('dexscreener')) return errFetch(u, init);
    const body = JSON.parse(init.body);
    return Response.json(body.map(c => { try {
      if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + (101_000_000).toString(16)};
      if (c.method === 'eth_getLogs') return {jsonrpc: '2.0', id: c.id, result: c.params[0].topics[1] === P1 ? [initLog(P1, good, USDG)] : c.params[0].topics[1] === P2 ? [initLog(P2, bad, USDG)] : []};
      return {jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' && c.params[0].to === bad ? (() => { throw 0; })() : '0x' + w(18n)}; } catch { return {jsonrpc: '2.0', id: c.id, error: {message: 'execution reverted'}}; } }));
  };
  await h.doo.ready;
  h.doo.wanted.set(P1, {kind: 'v4', n: 5}); h.doo.wanted.set(P2, {kind: 'v4', n: 9});
  await h.doo.resolve();
  assert.ok(h.doo.meta.get(P1), 'the good pool is named'); assert.ok(!h.doo.meta.get(P2), 'the bad one waits'); assert.ok(h.doo.wanted.get(P2).retryAt);
  assert.equal(lookalike('XYZ', '0x' + '77'.repeat(20), 'USDG'), true, 'a token named USDG is a look-alike whatever its ticker');
  h.doo.tracking = new Map(Array.from({length: 60}, (_, i) => ['0x' + i.toString(16).padStart(64, '0'), new Promise(() => {})]));
  await assert.rejects(h.doo.track('0x' + 'ee'.repeat(32)), /too many/);
});

test('round 9: ETH-quoted pools wait for the WETH/USDG repair; the alarm never waits on history', async () => {
  const h = harness({rpc: m => { if (m === 'eth_getLogs') throw Object.assign(Error('header not found'), {rpc: true}); return null; }, dex: () => ({pairs: []})});
  await h.doo.ready;
  const ethPool = '0x' + '5e'.repeat(32);
  h.doo.meta.set(ethPool, {kind: 'v4', token0: '0x0000000000000000000000000000000000000000', token1: '0x' + '77'.repeat(20), dec0: 18, dec1: 18, sym0: 'ETH', sym1: 'X'});
  for (const p of [ethPool, WETH_POOL]) { h.doo.tracked.add(p); h.doo.lag.add(p); h.doo.upTo.set(p, 10); }
  h.doo.cursor = 100;
  let calls = 0; const orig = h.doo.catchUp.bind(h.doo); h.doo.catchUp = async (p, to) => { calls++; if (p === ethPool) throw Error('ran before WETH'); return orig(p, to); };
  await h.doo.historyRound();
  assert.ok(h.doo.lag.has(ethPool) && h.doo.lag.has(WETH_POOL), 'WETH failed, so the ETH pool did not run');
  let resolved = false;
  h.doo.historyRound = () => new Promise(() => {});   // a history round that never ends
  h.doo.tick = async () => { resolved = true; };
  viewer(h.doo);
  await h.doo.alarm();
  assert.ok(resolved, 'the alarm finished its tick and rescheduled without waiting on history');
});

test('round 10: a pool quoted in a fake USDG is refused and flagged; daily ETH candles end at New York midnight; ETH-quoted loads wait for WETH repair', async () => {
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  const fakePool = '0x' + 'fa'.repeat(32), FAKE_USDG = '0x' + '0f'.repeat(20);
  h.doo.meta.set(fakePool, {kind: 'v4', token0: FAKE_USDG, token1: '0x' + 'f1'.repeat(20), dec0: 6, dec1: 18, sym0: 'USDG', sym1: 'PEPE'});
  h.doo.tracked.add(fakePool); h.doo.candles.set(fakePool, {});
  const r = await h.doo.fetch(new Request(`https://x.test/charts/candles?pool=${fakePool}&tf=5m`));
  assert.equal(r.status, 400); const j = await r.json(); assert.equal(j.lookalike, true); assert.equal(j.fakes[0].token, FAKE_USDG);
  const day = Date.parse('2026-11-01T04:00:00Z') / 1000;   // Nov 1 midnight EDT; the day is 25 h long
  h.doo.candles.set(WETH_POOL, {'1d': [[day, 1, 1, 1, 1600, 0, 1]]});
  assert.equal(h.doo.ethAt(day + 86400 + 1800), null, '24.5 h in: the 25-hour day has not ended');
  assert.equal(h.doo.ethAt(day + 90000 + 1), 1600);
  const ethPool = '0x' + '5f'.repeat(32);
  h.doo.meta.set(ethPool, {kind: 'v4', token0: '0x0000000000000000000000000000000000000000', token1: '0x' + '78'.repeat(20), dec0: 18, dec1: 18, sym0: 'ETH', sym1: 'Y'});
  h.doo.tracked.add(WETH_POOL); h.doo.lag.add(WETH_POOL);
  await assert.rejects(h.doo.track(ethPool), /catching up/);
});

test('round 11: quota errors fail over; partial batches are refused; wallet fakes are flagged and left out; unread balances are not zero; index outages are not cached; unsupported pools never take a slot', async () => {
  let calls = 0;
  const quota = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {
    fetchImpl: async (u, init) => { calls++; const body = JSON.parse(init.body); return Response.json(body.map(c => (calls === 1 ? {jsonrpc: '2.0', id: c.id, error: {message: 'monthly request limit reached'}} : {jsonrpc: '2.0', id: c.id, result: '0x10'}))); }});
  await quota.ready;
  assert.equal(await quota.kindOf('0x' + '44'.repeat(20)).catch(() => 'threw'), null, 'answers on the next provider (0x10 is not a v3/v2 shape)');
  assert.ok(calls >= 2, 'the quota error went to the next provider, not a split');
  const partial = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {
    fetchImpl: async (u, init) => { const body = JSON.parse(init.body); return Response.json(body.slice(0, 1).map(c => ({jsonrpc: '2.0', id: c.id, result: '0x1'}))); }});
  await partial.ready;
  const FAKE = '0x48309609749d73113a37fbd1da74805b84fe4e26';   // a blocklisted look-alike address
  partial.env.USAGE = {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, positions: {[FAKE]: {amount: 1, cost: 1, symbol: 'USDG'}}})};
  await assert.rejects(partial.catNow(3), /missing a result/, 'a partial batch is refused, never read as zero (only a revert reads one by one)');
  const h = harness({rpc: (m, p) => (m === 'eth_blockNumber' ? '0x10' : m === 'eth_getBalance' ? '0x0' : m === 'eth_getLogs' ? [] : m === 'eth_call' && p[0].data.startsWith('0x313ce567') ? '0x' + w(6n) : m === 'eth_call' && p[0].to === FAKE ? '0x' + w(5n * 10n ** 6n) : m === 'eth_call' ? '0xzz' : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.env.USAGE = {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, positions: {[FAKE]: {amount: 5, cost: 1, symbol: 'USDG'}}})};
  const now = await h.doo.catNow(3);
  const f = now.positions.find(x => x.token === FAKE);
  assert.equal(f.fake, true); assert.ok(now.fakes.includes(FAKE)); assert.equal(now.valueUsd, 0, 'a fake never counts');
  assert.ok(now.unread.includes(JAZZ), 'a malformed balance is unread, not zero');
  const down = harness({rpc: () => null, dex: () => ({pairs: []})});
  await down.doo.ready;
  down.doo.fetch_ = async u => (String(u).includes('dexscreener') ? new Response('{"error":"rate"}', {status: 429}) : Response.json([]));
  await assert.rejects(down.doo.poolFor('0x' + '91'.repeat(20)), /did not answer/);
  assert.ok(!down.doo.tokenPool.has('0x' + '91'.repeat(20)), 'an outage is not cached as "no pool"');
  const u = harness({rpc: () => null, dex: () => ({pairs: []})});
  await u.doo.ready;
  const odd = '0x' + 'ab'.repeat(32);
  u.doo.meta.set(odd, {kind: 'v4', token0: '0x' + '01'.repeat(20), token1: '0x' + '02'.repeat(20), dec0: 18, dec1: 18, sym0: 'A', sym1: 'B'});
  await assert.rejects(u.doo.track(odd), /not quoted in USDG/);
  assert.ok(!u.doo.tracked.has(odd) && !u.doo.used.has(odd), 'no slot, no memory of it');
});

test('code review: a lagging pool still counts in trending at its value; a full tracker gives the oldest unwatched slot to a new ask; limits are clamped; reverts are not retried', async () => {
  const h = harness({rpc: () => null, dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.tracked.add(JAZZ_POOL); h.doo.lag.add(JAZZ_POOL); h.doo.upTo.set(JAZZ_POOL, 10); h.doo.candles.set(JAZZ_POOL, {});
  h.doo.take(v4log(JAZZ_POOL, 10n ** 18n * 1000n, -100_000n, spFor(1e-4, 18, 6), 50, 0), Date.UTC(2026, 11, 1, 15) / 1000);
  const b = [...h.doo.trend.get(JAZZ_POOL).values()][0];
  assert.equal(b[1], 0.1, 'trending got the swap\'s real 0.1 USD'); assert.ok(!h.doo.candles.get(JAZZ_POOL)['1m'], 'candles wait for the repair');
  for (let i = 0; i < 60; i++) { const p = '0x' + i.toString(16).padStart(64, '7'); h.doo.tracked.add(p); h.doo.used.set(p, i); }
  h.tick(3600_000);
  assert.equal(h.doo.makeRoom(), true);
  assert.ok(!h.doo.tracked.has('0x' + (0).toString(16).padStart(64, '7')), 'the least recently used went'); assert.ok(h.doo.tracked.has(JAZZ_POOL), 'seeds stay');
  const r = await (await h.doo.fetch(new Request('https://x.test/charts/calls?limit=-5'))).json();
  assert.ok(Array.isArray(r.items));
  let n = 0;
  const once = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, {}, {
    fetchImpl: async (u, init) => { n++; const body = JSON.parse(init.body); return Response.json(body.map(c => ({jsonrpc: '2.0', id: c.id, error: {message: 'execution reverted'}}))); }});
  await once.ready;
  await assert.rejects(once.walletOf(9000 % 5678 + 1), /not been minted/);
  assert.equal(n, 1, 'one call: a revert is the answer, not a reason to retry');
  await assert.rejects(once.walletOf(9000 % 5678 + 1), /not been minted/);
  assert.equal(n, 1, 'an unminted Cat is remembered');
});

test('review at da3d8ba: a repair never moves a dropped pool\'s mark; per-viewer limits; a reverting balance leaves the rest read; asks survive a restart; index errors wait; trending is bounded', async () => {
  const h = harness({rpc: m => (m === 'eth_blockNumber' ? '0x10' : m === 'eth_getLogs' ? [] : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  const P = '0x' + '5a'.repeat(20), X = '0x' + '03'.repeat(20);
  h.doo.meta.set(P, {kind: 'v2', token0: USDG, token1: X, dec0: 6, dec1: 18, sym0: 'USDG', sym1: 'X'});
  let release;
  h.doo.poolLogs = () => new Promise(r => { release = () => r([]); });
  h.doo.tracked.add(P); h.doo.upTo.set(P, 100); h.doo.lag.add(P);
  const run = h.doo.catchUp(P, 200); await new Promise(r => setTimeout(r, 0));
  h.doo.drop(P); release(); await run;
  assert.equal(h.doo.upTo.has(P), false); assert.equal(h.doo.dirty.has(P), false, 'dropped mid-repair: no mark moved, nothing saved');
  h.doo.tracked.add(P); h.doo.upTo.set(P, 100);
  const run2 = h.doo.catchUp(P, 200); await new Promise(r => setTimeout(r, 0));
  h.doo.drop(P); h.doo.tracked.add(P); h.doo.upTo.set(P, 100); release(); await run2;
  assert.equal(h.doo.upTo.get(P), 100, 'dropped and loaded again mid-repair: the old repair does not move the new mark');
  // per client: sockets, watched coins (checked again after the awaits), new-coin lookups
  for (let i = 0; i < 4; i++) h.doo.sockets.set({send() {}}, {ip: '1.2.3.4', pools: new Set(), cats: new Set()});
  const r = h.doo.socket({headers: new Map([['upgrade', 'websocket'], ['cf-connecting-ip', '1.2.3.4']])});
  assert.equal(r.status, 429); h.doo.sockets.clear();
  const known = Array.from({length: 22}, (_, i) => '0x' + (i + 16).toString(16).padStart(2, '0').repeat(20));
  for (const k of known) { h.doo.meta.set(k, {kind: 'v2'}); h.doo.tracked.add(k); }
  const say = [], subA = {ip: '9.9.9.9', pools: new Set(), cats: new Set()}, subB = {ip: '9.9.9.9', pools: new Set(), cats: new Set()};
  h.doo.sockets.set({send() {}}, subA); h.doo.sockets.set({send() {}}, subB);
  await Promise.all([h.doo.subscribe(subA, known.slice(0, 15), o => say.push(o)), h.doo.subscribe(subB, known.slice(15, 22), o => say.push(o))]);
  assert.equal(new Set([...subA.pools, ...subB.pools]).size, 20, 'one client watches at most 20 coins across its sockets, even in a burst');
  assert.ok(say.some(o => /at most 20 coins watched from one viewer/.test(o.error)));
  for (let i = 0; i < 10; i++) assert.equal(h.doo.lookup('5.5.5.5'), true);
  assert.equal(h.doo.lookup('5.5.5.5'), false, 'the 11th new coin in a minute waits'); assert.equal(h.doo.lookup('6.6.6.6'), true, 'another client has its own budget');
  assert.equal(h.doo.known(known[0]), true);
  // a Cat wallet holding a token whose balanceOf reverts: that coin is unread, the rest are read
  const BAD = '0x' + 'bd'.repeat(20);
  const rev = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()},
    {USAGE: {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, tokens: [BAD], positions: {}})}}, {fetchImpl: async (u, init) => Response.json(JSON.parse(init.body).map(c => {
      if (c.method === 'eth_call' && c.params[0].to === BAD && c.params[0].data.startsWith('0x70a08231')) return {jsonrpc: '2.0', id: c.id, error: {message: 'execution reverted'}};
      const res = c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : c.method === 'eth_getLogs' ? [] : c.params?.[0]?.data?.startsWith('0x313ce567') ? '0x' + w(18n) : '0x' + w(0n);
      return {jsonrpc: '2.0', id: c.id, result: res}; }))});
  await rev.ready;
  const cat = await rev.catNow(3);
  assert.ok(cat.unread.includes(BAD)); assert.equal(cat.positions.find(x => x.token === 'ETH').amount, 1);
  // when each pool was last asked for is saved, so a restart does not make every pool look 6 hours idle
  h.doo.used.set(P, 12345); await h.doo.persist(true);
  assert.equal(h.store.get('used')[P], 12345);
  // the index answering an error is a wait, not "no such pair"
  h.doo.wanted.set('0x' + '6b'.repeat(20), {kind: 'v2', n: 5});
  h.doo.fetch_ = async () => new Response('{"error":"rate"}', {status: 429});
  await h.doo.resolve();
  assert.equal(h.doo.wanted.get('0x' + '6b'.repeat(20)).retryAt, undefined); assert.ok(h.doo.resolveWait > 0);
  // trending stays current and bounded: a new pool always gets in, the least recently active one makes room; unnamed pools
  // have a share of 600; the map holds at most 4,000 pools and 250,000 five-minute buckets
  h.doo.trend.clear(); h.doo.trendUnnamed.clear(); h.doo.trendBuckets = 0;
  const nowS = Math.floor(h.doo.now() / 1000);
  for (let i = 0; i < 600; i++) h.doo.count('junk' + i, nowS, 0, null);
  h.doo.count('junk-new', nowS, 0, null);
  assert.ok(h.doo.trend.has('junk-new') && !h.doo.trend.has('junk0') && h.doo.trendUnnamed.size === 600, 'the newest unnamed pool gets in; the least recently active unnamed one goes');
  h.doo.count('junk1', nowS, 0, null);   // active again: moves to the back
  for (let i = 0; i < 4100; i++) { const k = 'n' + i; h.doo.meta.set(k, {kind: 'v2'}); h.doo.count(k, nowS, 1, 1); }
  assert.equal(h.doo.trend.size, 4000, 'at most 4,000 pools'); assert.ok(h.doo.trend.has('n4099'), 'the newest active pool is always in');
  assert.ok(h.doo.trendBuckets <= 250_000 && h.doo.trendBuckets === [...h.doo.trend.values()].reduce((s, b) => s + b.size, 0), 'the bucket count is exact');
});

test('review delta at 45e1705: known coins cost nothing, asks are charged only when valid, cached misses and kinds cost no new reads, slots can\'t be held by refreshing, the socket queue is bounded, rate limits never fan out', async () => {
  const reads = [];
  const h = harness({rpc: (m, p) => { reads.push(m); return m === 'eth_blockNumber' ? '0x10' : m === 'eth_getLogs' ? [] : m === 'eth_call' ? '0x' : null; }, dex: () => ({pairs: []})});
  await h.doo.ready;
  assert.equal(h.doo.known(JAZZ), true); assert.equal(h.doo.known(WETH), true, '$JAZZ and WETH never spend the budget');
  const MISS = '0x' + '9c'.repeat(20);
  h.doo.tokenPool.set(MISS, {pool: null, at: Date.UTC(2026, 11, 1, 15)});
  assert.equal(h.doo.known(MISS), false, 'a cached "no pool" is not known');
  // an HTTP ask with nothing to look up is refused before it is charged
  const r = await h.doo.fetch(new Request('https://x.test/charts/candles', {headers: {'cf-connecting-ip': '7.7.7.7'}}));
  assert.equal(r.status, 400); assert.equal(h.doo.lookups.has('7.7.7.7'), false);
  // garbage on the socket is refused without a charge
  const say = [], sub = {ip: '8.8.8.8', pools: new Set(), cats: new Set()};
  await h.doo.subscribe(sub, ['not-an-address', 'x'.repeat(500)], o => say.push(o));
  assert.equal(h.doo.lookups.has('8.8.8.8'), false); assert.equal(say.length, 2);
  // kindOf keeps a positive answer for the hour; 'not a pool' is asked again (a node fault is never cached as one)
  const A = '0x' + '3e'.repeat(20);
  h.doo.kinds.set(A, {kind: 'v2', at: h.doo.now()}); const n = reads.length;
  assert.equal(await h.doo.kindOf(A), 'v2'); assert.equal(reads.length, n, 'no new chain reads for a known kind');
  const B = '0x' + '3f'.repeat(20); await h.doo.kindOf(B); assert.ok(!h.doo.kinds.has(B), 'a "not a pool" answer is not kept');
  // an IPv6 client is its /64
  const {clientOf} = await import('./charts-live.mjs').then(m => ({clientOf: m.clientOf ?? null}));
  if (clientOf) {
    assert.equal(clientOf('2001:db8:1:2:aaaa::1'), clientOf('2001:db8:1:2:bbbb::9'));
    assert.equal(clientOf('2001:db8::1:2:3:4'), clientOf('2001:db8:0:0:5::'), 'one /64 is one client, however it is written');
    assert.notEqual(clientOf('2001::5:a:b:c:d'), clientOf('2001::6:a:b:c:d'), 'two /64s are two clients');
    assert.equal(clientOf('::ffff:1.2.3.4'), '1.2.3.4');
  }
  // slots: a pool is protected only for its first 10 minutes after loading; asking again never extends it; the least
  // recently asked goes first; a pool with unsaved candles is saved, then dropped (unless it got watched meanwhile)
  const T0 = Date.UTC(2026, 11, 1, 15);
  h.doo.tracked.clear(); h.doo.used.clear(); h.doo.loadedAt.clear(); h.doo.dirty.clear();
  const pools = Array.from({length: 3}, (_, i) => '0x' + (0x40 + i).toString(16).repeat(20));
  pools.forEach((p, i) => { h.doo.tracked.add(p); h.doo.loadedAt.set(p, T0 + i * 1000); h.doo.used.set(p, T0 + i * 1000); });
  assert.equal(h.doo.makeRoom(), true, 'graced across all clients, but never all of them: an ask always finds room');
  assert.ok(!h.doo.tracked.has(pools[0]), 'the oldest-loaded unwatched pool is the one left free');
  h.tick(11 * 60_000);
  await h.doo.track(pools[1]);   // asked again: used moves, the grace does not
  assert.equal(h.doo.makeRoom(), true); assert.ok(!h.doo.tracked.has(pools[2]) && h.doo.tracked.has(pools[1]), 'past the grace the least recently asked goes first');
  // new loads are rate limited per client and in all
  for (let i = 0; i < 4; i++) assert.equal(h.doo.loadOk('9.9.9.9'), true);
  assert.equal(h.doo.loadOk('9.9.9.9'), false, 'a 5th load from one client in a minute waits');
  h.doo.tracked.clear();
  const D = '0x' + '5d'.repeat(20); h.doo.tracked.add(D); h.doo.used.set(D, 0); h.doo.markDirty(D); h.doo.candles.set(D, {});
  const W = '0x' + '5e'.repeat(20); h.doo.tracked.add(W); h.doo.used.set(W, 0); h.doo.markDirty(W); h.doo.candles.set(W, {});
  const watcher = {ip: '3.3.3.3', pools: new Set(), cats: new Set()}; h.doo.sockets.set({send() {}}, watcher);
  const r1 = h.doo.makeRoom(), r2 = h.doo.makeRoom();   // two asks at once pick different pools
  watcher.pools.add(h.doo.evicting.has(W) ? W : D);           // one of them gets watched while it saves
  assert.deepEqual([await r1, await r2].sort(), [false, true], 'a pool watched during its save stays');
  h.doo.sockets.clear(); h.doo.tracked.clear();
  h.doo.tracked.add(D); h.doo.used.set(D, 0); h.doo.markDirty(D); h.doo.candles.set(D, {});
  const room = h.doo.makeRoom();
  assert.ok(room instanceof Promise); assert.equal(await room, true); assert.ok(!h.doo.tracked.has(D) && h.store.has('u:' + D), 'saved first, then dropped');
  // a rate-limited balance batch is not fanned out into one read per coin
  let calls = 0;
  const rl = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()},
    {USAGE: {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, positions: {}})}}, {fetchImpl: async (u, init) => { calls++; const b = JSON.parse(init.body); return Response.json(b.map(c => (c.method === 'eth_blockNumber' ? {jsonrpc: '2.0', id: c.id, result: '0x10'} : {jsonrpc: '2.0', id: c.id, error: {message: 'rate limit exceeded'}}))); }});
  await rl.ready;
  await assert.rejects(rl.catNow(3));
  assert.ok(calls < 12, `a rate limit waits instead of fanning out (${calls} requests)`);
  // a DexScreener that never answers makes resolve() wait, so live ticks don't stall on it
  h.doo.wanted.set('0x' + '6c'.repeat(20), {kind: 'v2', n: 1}); h.doo.resolveWait = 0;
  h.doo.fetch_ = async () => { throw Error('The operation was aborted due to timeout'); };
  await h.doo.resolve(); assert.ok(h.doo.resolveWait > 0);
});

test('review delta at d167397: an EVM fault in one balance call leaves the rest read; a node outage is never cached as "not a pool"; a pool asked as a coin costs a lookup', async () => {
  const BAD = '0x' + 'bd'.repeat(20);
  const fault = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()},
    {USAGE: {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, tokens: [BAD], positions: {}})}}, {fetchImpl: async (u, init) => Response.json(JSON.parse(init.body).map(c => {
      if (c.method === 'eth_call' && c.params[0].to === BAD && c.params[0].data.startsWith('0x70a08231')) return {jsonrpc: '2.0', id: c.id, error: {message: 'invalid jump destination'}};
      const res = c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : c.method === 'eth_getLogs' ? [] : c.params?.[0]?.data?.startsWith('0x313ce567') ? '0x' + w(18n) : '0x' + w(0n);
      return {jsonrpc: '2.0', id: c.id, result: res}; }))});
  await fault.ready;
  const cat = await fault.catNow(3);
  assert.ok(cat.unread.includes(BAD)); assert.equal(cat.positions.find(x => x.token === 'ETH').amount, 1);
  const down = harness({rpc: () => null, dex: () => ({pairs: []})}); await down.doo.ready;
  down.doo.fetch_ = async () => new Response('', {status: 503});
  const P = '0x' + '7a'.repeat(20);
  await assert.rejects(down.doo.kindOf(P)); assert.ok(!down.doo.kinds.has(P), 'nothing cached for an outage');
  down.doo.meta.set(P, {kind: 'v2'});
  assert.equal(down.doo.knownPool(P), true); assert.equal(down.doo.knownToken(P), false, 'as ?token= it is a coin ask, charged like any new coin');
});

test('review delta at d726f77: only displacing loads are rate limited, checked before anything is displaced; any per-call error reads balances one by one; unnamed pools keep an hour', async () => {
  const h = harness({rpc: m => (m === 'eth_blockNumber' ? '0x10' : m === 'eth_getLogs' ? [] : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  // with room, no limit: a client opening many coins is never held back (loadOk is not charged)
  assert.equal(h.doo.loadOk('4.4.4.4', {peek: true}), true); assert.equal(h.doo.loads.has('4.4.4.4'), false, 'a peek charges nothing');
  // full, over budget: refused before makeRoom, so no other viewer's pool is displaced
  for (let i = 0; i < 4; i++) h.doo.loadOk('4.4.4.4');
  const full = Array.from({length: 60}, (_, i) => '0x' + (0x10 + i).toString(16).padStart(2, '0').repeat(20));
  h.doo.tracked.clear(); for (const p of full) { h.doo.tracked.add(p); h.doo.loadedAt.set(p, 0); h.doo.used.set(p, 0); }
  const NEW = '0x' + 'ce'.repeat(20); h.doo.meta.set(NEW, {kind: 'v2'});
  await assert.rejects(h.doo.track(NEW, '4.4.4.4'), /loading too many coins/);
  assert.equal(h.doo.tracked.size, 60, 'nothing was displaced for a refused load');
  // geth-style faults that no word list knew still isolate the one bad token
  const BAD = '0x' + 'bd'.repeat(20);
  const f = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: g => g()},
    {USAGE: {get: async () => ({wallet: '0x' + '12'.repeat(20), asOfBlock: 1, tokens: [BAD], positions: {}})}}, {fetchImpl: async (u, init) => Response.json(JSON.parse(init.body).map(c => {
      if (c.method === 'eth_call' && c.params[0].to === BAD && c.params[0].data.startsWith('0x70a08231')) return {jsonrpc: '2.0', id: c.id, error: {message: 'return data out of bounds'}};
      const res = c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : c.method === 'eth_getLogs' ? [] : c.params?.[0]?.data?.startsWith('0x313ce567') ? '0x' + w(18n) : '0x' + w(0n);
      return {jsonrpc: '2.0', id: c.id, result: res}; }))});
  await f.ready;
  const cat = await f.catNow(3);
  assert.ok(cat.unread.includes(BAD)); assert.equal(cat.positions.find(x => x.token === 'ETH').amount, 1);
  // an unnamed pool keeps its last hour of buckets only
  h.doo.trend.clear(); h.doo.trendUnnamed.clear(); h.doo.trendBuckets = 0;
  const base = Math.floor(h.doo.now() / 1000);
  for (let i = 0; i < 30; i++) h.doo.count('spam', base + i * 300, 0, null);
  assert.ok(h.doo.trend.get('spam').size <= 13, 'an unnamed pool never holds a day of buckets');
});

test('review delta at d2feb83: a displacing load is charged first and refunded if nothing moved, a retry never displaces twice; a node fault is never stored as "not a pool"', async () => {
  const h = harness({rpc: m => (m === 'eth_blockNumber' ? '0x10' : m === 'eth_getLogs' ? [] : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  const full = Array.from({length: 60}, (_, i) => '0x' + (0x10 + i).toString(16).padStart(2, '0').repeat(20));
  const fill = () => { h.doo.tracked.clear(); for (const p of full) { h.doo.tracked.add(p); h.doo.loadedAt.set(p, h.doo.now()); h.doo.used.set(p, 0); } };
  // every pool watched or graced: nothing can move, and the charge is given back
  fill(); h.doo.sockets.set({send() {}}, {ip: 'w', pools: new Set(full), cats: new Set()});
  const NEW = '0x' + 'ce'.repeat(20); h.doo.meta.set(NEW, {kind: 'v2'});
  await assert.rejects(h.doo.track(NEW, '7.7.7.7'), /too many coins tracked/);
  assert.equal((h.doo.loads.get('7.7.7.7') || []).length, 0, 'refunded: nothing was displaced');
  // a charged retry that finds the tracker full again is refused, never a second displacement
  h.doo.sockets.clear(); fill();
  await assert.rejects(h.doo.track(NEW, '7.7.7.7', true), /too many coins tracked/);
  assert.equal(h.doo.tracked.size, 60);
  // a node fault in a call's own slot: kindOf rejects (nothing cached, nothing stored as kind null)
  const node = harness({rpc: () => null, dex: () => ({pairs: []})}); await node.doo.ready;
  node.doo.fetch_ = async (u, init) => Response.json(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id, error: {message: 'header not found'}})));
  const P = '0x' + '8a'.repeat(20);
  await assert.rejects(node.doo.kindOf(P)); assert.ok(!node.doo.kinds.has(P));
});

// Forward fix for live d7b4c4a (12-01): "Illegal invocation" on every lookup, and the shared read proxy saturated by a reader
// that ran for 10 minutes after any HTTP hit.
const OFFICIAL_RPC = 'https://rpc.mainnet.chain.robinhood.com', PROXY_RPC = 'https://njc-read-proxy.vercel.app/api/rpc';
const proxyCap = secs => { const b = BUDGET[PROXY_RPC]; return b.live.burst + b.rest.burst + secs * (b.live.rate + b.rest.rate); };

test('fix d7b4c4a (a): pool lookups and names call fetch as a plain function, as Workers requires', async () => {
  const P = '0x' + '61'.repeat(20), COIN = '0x' + '62'.repeat(20), seen = [];
  // Workers' fetch checks its receiver and throws when called as a method of anything else; Node's doesn't, so this one does.
  const fetchImpl = function (url, init) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    seen.push(String(url));
    if (String(url).includes('/tokens/')) return Promise.resolve(Response.json({pairs: [{chainId: 'robinhood', labels: ['v2'], dexId: 'uniswap', pairAddress: P,
      baseToken: {address: COIN, symbol: 'CN'}, quoteToken: {address: USDG, symbol: 'USDG'}, liquidity: {usd: 5}}]}));
    if (String(url).includes('/pairs/')) return Promise.resolve(Response.json({pairs: [{pairAddress: P, baseToken: {address: COIN, symbol: 'CN', name: 'Coin'},
      quoteToken: {address: USDG, symbol: 'USDG', name: 'USDG'}}]}));
    const body = JSON.parse(init.body), word = a => '0x' + a.slice(2).padStart(64, '0');
    return Promise.resolve(Response.json(body.map(c => ({jsonrpc: '2.0', id: c.id,
      result: c.params[0].data === '0x0dfe1681' ? word(USDG) : c.params[0].data === '0xd21220a7' ? word(COIN) : '0x' + w(18n)}))));
  };
  assert.throws(() => fetchImpl.call({}, 'https://x.test'), /Illegal invocation/, 'the stand-in bites like Workers');
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}},
    blockConcurrencyWhile: f => f()}, {}, {fetchImpl, now: () => Date.UTC(2026, 11, 1, 15)});
  await doo.ready;
  doo.kinds.set(P, {kind: 'v2', at: doo.now()});
  assert.equal(await doo.poolFor(COIN), P, 'the coin lookup answers');
  await doo.resolve(1, [P]);
  assert.deepEqual([doo.meta.get(P)?.sym0, doo.meta.get(P)?.sym1], ['USDG', 'CN'], 'the pool is named');
  assert.ok(seen.some(u => u.includes('/tokens/')) && seen.some(u => u.includes('/pairs/')) && seen.includes(OFFICIAL_RPC));
});

test('fix d7b4c4a (b): with no viewer, HTTP reads start nothing and send no read; an open socket runs the reader, and it stops with the last one', async () => {
  const h = harness({rpc: (m, p) => (m === 'eth_blockNumber' ? '0x' + (2000).toString(16) : m === 'eth_getBlockByNumber' ? {timestamp: '0x' + (Date.UTC(2026, 11, 1, 15) / 1000).toString(16)}
    : m === 'eth_getLogs' ? [] : m === 'eth_call' ? '0x' + w(18n) : null), dex: () => ({pairs: []})});
  let alarms = 0;
  h.doo.ctx.storage.setAlarm = async () => { alarms++; };
  await h.doo.ready;
  // A $JAZZ chart in memory, as an earlier viewer session leaves it.
  h.doo.tracked.add(JAZZ_POOL); h.doo.meta.set(JAZZ_POOL, JAZZ_META); h.doo.candles.set(JAZZ_POOL, {'5m': [[1, 1, 1, 1, 1, 0, 0]]}); h.doo.upTo.set(JAZZ_POOL, 1990); h.doo.cursor = 1990;
  const get = p => h.doo.fetch(new Request('https://x.test' + p, {headers: {'cf-connecting-ip': '1.2.3.4'}}));
  const paths = ['/charts/status', '/charts/trending', '/charts/calls', `/charts/candles?token=${JAZZ}&tf=5m`, `/charts/token?token=${JAZZ}`, `/charts/trades?pool=${JAZZ_POOL}`];
  for (let i = 0; i < 25; i++) for (const p of paths) assert.equal((await get(p)).status, 200, p);
  assert.equal(h.calls.length, 0, '150 HTTP reads: not one chain or index read');
  assert.equal(alarms, 0, 'and no reader started');
  const c = await (await get(`/charts/candles?token=${JAZZ}&tf=5m`)).json();
  assert.equal(c.updating, false, 'the answer says the candles are not being extended'); assert.equal(c.throughBlock, 1990);
  // An alarm left over (set before a restart) reads nothing without a viewer and does not reschedule.
  await h.doo.alarm();
  assert.equal(h.calls.length, 0); assert.equal(alarms, 0);
  // A viewer: the reader ticks and reschedules.
  const ws = viewer(h.doo);
  await h.doo.alarm(); await h.doo.history;
  assert.ok(h.calls.length > 0, 'a viewer starts reads'); assert.equal(alarms, 1); assert.equal(h.doo.cursor, 2000);
  assert.equal((await (await get('/charts/status')).json()).updating, true);
  // The last viewer leaves: the next alarm saves and stops.
  h.doo.sockets.delete(ws);
  const before = h.calls.length;
  await h.doo.alarm();
  assert.equal(h.calls.length, before, 'no reads after the last viewer'); assert.equal(alarms, 1, 'and no next alarm');
});

test('fix d7b4c4a (b): the read budget caps the proxy at its burst plus 1 call a second (reads wait their turn), and an ask that would wait too long answers 503 at once', {skip: 'laptop 12-03: the read proxy is disabled at its host, so no module list sends to it; restore this test when the proxy returns'}, async () => {
  let now = Date.UTC(2026, 11, 1, 15);
  const sent = {[OFFICIAL_RPC]: 0, [PROXY_RPC]: 0};
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    sent[url] += body.length;
    return Response.json(body.map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_blockNumber' ? '0x' + Math.floor(now / 250).toString(16)
      : c.method === 'eth_getBlockByNumber' ? {timestamp: '0x' + Math.floor(now / 1000).toString(16)} : c.method === 'eth_getLogs' ? [] : '0x' + w(18n)})));
  };
  // The official RPC refusing everything (as it does this object's batches), so every read falls to the proxy.
  const off = BUDGET[OFFICIAL_RPC], keep = {live: {...off.live}, rest: {...off.rest}};
  Object.assign(off.live, {rate: 0, burst: 0}); Object.assign(off.rest, {rate: 0, burst: 0});
  try {
    const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}},
      blockConcurrencyWhile: f => f()}, {}, {fetchImpl, now: () => now, sleep: async ms => { const t = now + ms; await null; now = Math.max(now, t); }});
    await doo.ready;
    viewer(doo);
    const t0 = now;
    for (let i = 0; i < 60; i++) { await doo.alarm(); await doo.history; now += 3000; }   // 3 simulated minutes of 3-second ticks
    const secs = (now - t0) / 1000;
    assert.equal(sent[OFFICIAL_RPC], 0, 'a refused budget sends nothing');
    assert.ok(sent[PROXY_RPC] <= proxyCap(secs), `proxy calls ${sent[PROXY_RPC]} within ${proxyCap(secs)} in ${secs} s`);
    assert.ok(doo.reads['proxy live'].waitedMs > 0, 'the reader waited for the budget instead of sending more');
    assert.ok(doo.cursor > 0, 'the reader still moves inside the budget');
    // Over budget, an HTTP ask is refused at once, never held or retried with waits.
    doo.budget.set(PROXY_RPC + ' rest', {tokens: -1000, at: now});   // a queue far longer than MAX_WAIT
    const t = Date.now(), r = await doo.fetch(new Request('https://x.test/charts/cat/5'));
    assert.equal(r.status, 503); assert.ok(Date.now() - t < 1000, 'answered without waiting');
    const st = await (await doo.fetch(new Request('https://x.test/charts/status'))).json();
    assert.ok(st.reads['proxy live'].callsSent > 0 && st.reads['proxy rest'].callsRefused > 0, 'status shows the budget');
  } finally { Object.assign(off.live, keep.live); Object.assign(off.rest, keep.rest); }
});

// Review of b4c20cc (ISSUES): background reads wait for the budget instead of being refused, so a gap repairs; the official
// share is above the tick's own cost; big Cat wallets read in chunks; HTTP-only changes are saved; Cat reads are rate limited.
function gapSim({gapBlocks, swapEvery, officialUp = true, backTokens = 0}) {
  const T0ms = Date.UTC(2026, 11, 1, 15), H0 = 200_000_000; let now = T0ms;
  const head = () => H0 + gapBlocks + Math.floor((now - T0ms) / 125);   // about 8 blocks a second
  const sent = {[OFFICIAL_RPC]: 0, [PROXY_RPC]: 0};
  const v3at = b => ({topics: [TOPIC.v3, '0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], address: WETH_POOL,
    data: data(-(10n ** 18n), 3000n * 10n ** 6n, spFor(3000, 18, 6), 1, 0), blockNumber: '0x' + b.toString(16), logIndex: '0x1', transactionHash: '0x' + 'cd'.repeat(32)});
  const fetchImpl = async (url, init) => {
    if (String(url).includes('dexscreener')) return Response.json({pairs: []});
    const body = JSON.parse(init.body);
    sent[url] += body.length;
    if (url === OFFICIAL_RPC && !officialUp) return new Response('busy', {status: 429});
    return Response.json(body.map(c => {
      let result = null;
      if (c.method === 'eth_blockNumber') result = '0x' + head().toString(16);
      else if (c.method === 'eth_getBlockByNumber') result = {timestamp: '0x' + Math.floor(T0ms / 1000 + Number(BigInt(c.params[0])) / 8).toString(16)};
      else if (c.method === 'eth_getLogs') {
        const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock));
        result = [];
        if (f.topics?.[0] === TOPIC.v3 && (!f.address || f.address === WETH_POOL)) for (let x = Math.ceil(a / swapEvery) * swapEvery; x <= b; x += swapEvery) result.push(v3at(x));
      } else result = '0x' + w(10n ** 18n);
      return {jsonrpc: '2.0', id: c.id, result};
    }));
  };
  const toks = Array.from({length: backTokens}, (_, i) => '0x' + (0x10 + i).toString(16).padStart(2, '0').repeat(20));
  let alarmAt = null;
  const storage = {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => alarmAt, setAlarm: async t => { alarmAt = t; }};
  const env = {USAGE: {get: async k => (k.startsWith('charts:cat:') ? {wallet: '0x' + '99'.repeat(20), tokens: toks} : null)}};
  const doo = new ChartsLive({storage, blockConcurrencyWhile: f => f()}, env, {fetchImpl, now: () => now, sleep: async ms => { const t = now + ms; await null; now = Math.max(now, t); }});
  return {doo, sent, H0, adv: ms => { now += ms; }, alarm: () => alarmAt, clearAlarm: () => { alarmAt = null; }, now: () => now};
}

test('review b4c20cc P1-1/P1-2: after a 1 h pause a new viewer\'s WETH/USDG catch-up finishes, with the official RPC up and with it refusing (proxy only)', {skip: 'laptop 12-03: the read proxy is disabled at its host, so no module list sends to it; restore this test when the proxy returns'}, async () => {
  const realST = globalThis.setTimeout;
  for (const officialUp of [true, false]) {
    // rpcBatch's own wait after a provider's 429 is wall-clock; here it is collapsed, and the injected clock alone moves time.
    globalThis.setTimeout = officialUp ? realST : (f, ms, ...a) => realST(f, 0, ...a);
    const s = gapSim({gapBlocks: 28_800, swapEvery: 400, officialUp}), {doo} = s;
    await doo.ready;
    doo.seedDone = new Set([WETH, JAZZ, ...Object.values(PARTNERS)]);
    doo.meta.set(WETH_POOL, WETH_META); doo.tracked.add(WETH_POOL); doo.upTo.set(WETH_POOL, s.H0); doo.cursor = s.H0; doo.candles.set(WETH_POOL, {}); doo.trades.set(WETH_POOL, []);
    viewer(doo, {pools: new Set([WETH_POOL])});
    const t0 = s.now();
    let doneAt = null;
    for (let i = 0; i < 400 && doneAt == null; i++) { await doo.alarm(); await doo.history; if (!doo.lag.has(WETH_POOL)) doneAt = (s.now() - t0) / 1000; s.adv(3000); }
    assert.ok(doneAt != null, `official ${officialUp ? 'up' : 'refusing'}: the catch-up finished (last error ${doo.lastError})`);
    assert.ok(doneAt < (officialUp ? 120 : 1200), `official ${officialUp ? 'up' : 'refusing'}: done in ${doneAt} s`);
    assert.ok(doo.candles.get(WETH_POOL)['1m']?.length > 0, 'and the gap\'s swaps are in the candles');
    const secs = (s.now() - t0) / 1000;
    assert.ok(s.sent[PROXY_RPC] <= proxyCap(secs), `proxy ${s.sent[PROXY_RPC]} calls in ${secs} s stays within its share (${proxyCap(secs)})`);
    globalThis.setTimeout = realST;
  }
});

test('review b4c20cc P2-1: a Cat wallet whose backfill lists 40 extra coins still reads (balances in batches of 20)', async () => {
  const s = gapSim({gapBlocks: 0, swapEvery: 1e9, backTokens: 40}), {doo} = s;
  await doo.ready;
  const r = await doo.fetch(new Request('https://x.test/charts/cat/5', {headers: {'cf-connecting-ip': '5.6.7.8'}}));
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()).slice(0, 200));
  assert.equal((await r.json()).now.unread.length, 0, 'every coin read');
});

test('review b4c20cc P2-2/P2-3: an HTTP ask that learned something sets one save alarm, which reads nothing without a viewer; uncached Cat reads are rate limited per client', async () => {
  const s = gapSim({gapBlocks: 0, swapEvery: 1e9}), {doo} = s;
  await doo.ready;
  const get = (p, ip = '9.9.9.9') => doo.fetch(new Request('https://x.test' + p, {headers: {'cf-connecting-ip': ip}}));
  assert.equal((await get('/charts/cat/7')).status, 200);
  const at = s.alarm();
  assert.ok(at != null && at > s.now(), 'a save alarm, after the ask');
  const sentBefore = s.sent[OFFICIAL_RPC] + s.sent[PROXY_RPC];
  await doo.alarm();
  assert.equal(s.sent[OFFICIAL_RPC] + s.sent[PROXY_RPC], sentBefore, 'the save alarm reads nothing with no viewer');
  // Cached Cats are free; a new Cat each time counts as a lookup: 10 a minute per client.
  let ok = 0, limited = 0;
  for (let n = 10; n < 30; n++) { const r = await get(`/charts/cat/${n}`, '1.1.1.1'); if (r.status === 200) ok++; else if (r.status === 429) limited++; }
  assert.equal(ok, 10); assert.equal(limited, 10);
  assert.equal((await get('/charts/cat/19', '1.1.1.1')).status, 200, 'a cached Cat (the last one read, within 15 s) is never limited');
  assert.equal((await get('/charts/cat/31', '2.2.2.2')).status, 200, 'another client has its own share');
});

test('review 6ebe593 P1-1: a read\'s timeout starts after its budget wait, so a read that waited is still sent; the live tick has its own lane', async () => {
  let now = Date.UTC(2026, 11, 1, 15);
  const made = [], seen = [];
  const fetchImpl = async (url, init) => { seen.push({at: now, hasTimeoutKey: 'timeout' in init, signal: init.signal}); if (String(url).includes('dexscreener')) return Response.json({pairs: []});
    return Response.json(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id, result: '0x10'}))); };
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}},
    blockConcurrencyWhile: f => f()}, {}, {fetchImpl, now: () => now, sleep: async ms => { now += ms; }, timeoutSignal: ms => { made.push({at: now, ms}); return AbortSignal.timeout(60_000); }});
  await doo.ready;
  doo.budget.set(OFFICIAL_RPC + ' rest', {tokens: -40, at: now});   // a 10 s queue in the rest lane (4 calls a second)
  const t0 = now, body = JSON.stringify([{jsonrpc: '2.0', id: 0, method: 'eth_blockNumber', params: []}]);
  await doo.fetch_(OFFICIAL_RPC, {method: 'POST', body, timeout: 15_000});
  assert.ok(now - t0 >= 10_000, 'it waited its turn');
  assert.equal(made.length, 1); assert.ok(made[0].at >= t0 + 10_000, 'the timeout was made after the wait'); assert.equal(made[0].ms, 15_000);
  assert.equal(seen[0].hasTimeoutKey, false); assert.ok(seen[0].signal, 'the fetch gets a signal, not the timeout number');
  // The live lane is its own bucket: the rest lane's queue never holds up the tick.
  const t1 = now;
  doo.budget.set(OFFICIAL_RPC + ' rest', {tokens: -100, at: now});
  await doo.fetchLive(OFFICIAL_RPC, {method: 'POST', body, timeout: 15_000});
  assert.equal(now, t1, 'the live read went at once');
  // DexScreener reads bring their own signal and never wait.
  await doo.fetch_('https://api.dexscreener.com/latest/dex/pairs/robinhood/x', {signal: AbortSignal.timeout(10_000)});
  assert.equal(made.length, 2, 'no timeout made for a fetch that brought its own signal');
});

test('review 68563f8 P2s: the tick never waits on naming or the Calls repair; the live lane borrows idle rest tokens (the total holds); Cat reads in flight are capped', async () => {
  // 1. A naming read that never ends doesn't hold the tick.
  const h = harness({rpc: m => (m === 'eth_blockNumber' ? '0x' + (2000).toString(16) : m === 'eth_getBlockByNumber' ? {timestamp: '0x6000'} : m === 'eth_getLogs' ? [] : null), dex: () => ({pairs: []})});
  await h.doo.ready;
  h.doo.cursor = 1990; h.doo.resolve = () => new Promise(() => {});
  await h.doo.tick();
  assert.equal(h.doo.cursor, 2000, 'the tick finished with naming still out');
  // 2. Borrowing: the live lane, empty, takes from an idle rest lane at once; both lanes' tokens add up as before.
  const d = h.doo, t = d.now(), url = OFFICIAL_RPC;
  d.budget.set(url + ' live', {tokens: 0, at: t}); d.budget.set(url + ' rest', {tokens: 50, at: t});
  const body = JSON.stringify(Array.from({length: 8}, (_, i) => ({jsonrpc: '2.0', id: i, method: 'eth_blockNumber', params: []})));
  const before = d.now();
  await d.spend(url, {body}, 'live');
  assert.equal(d.now(), before, 'no wait');
  assert.equal(d.budget.get(url + ' rest').tokens + d.budget.get(url + ' live').tokens, 42, '50 - 8: tokens moved, none appeared');
  d.budget.set(url + ' live', {tokens: -5, at: d.now()}); d.budget.set(url + ' rest', {tokens: 3, at: d.now()});
  await d.spend(url, {body}, 'live');   // rest can't cover the debt: the live read waits on its own lane
  assert.ok(d.now() > before, 'it waited');
  // 3. A fourth uncached Cat read while three are in flight is 503 at once.
  const s = gapSim({gapBlocks: 0, swapEvery: 1e9}); await s.doo.ready;
  s.doo.catNow = () => new Promise(() => {});
  const ask = (n, ip) => s.doo.fetch(new Request(`https://x.test/charts/cat/${n}`, {headers: {'cf-connecting-ip': ip}}));
  const pending = [ask(11, '1.0.0.1'), ask(12, '1.0.0.2'), ask(13, '1.0.0.3')];
  await new Promise(r => setTimeout(r, 20));
  assert.equal(s.doo.catInflight.size, 3);
  assert.equal((await ask(14, '1.0.0.4')).status, 503, 'over the cap: busy at once');
  void pending;
});

test('foldSwaps (the box backfill, index 12-02): the same candles and trades ChartsLive builds from the chain; a load from it reads only after upToBlock', async () => {
  const T0 = Date.UTC(2026, 11, 1, 6) / 1000, B0 = JAZZ_POOL_INIT, timeAt = b => T0 + (b - B0);   // one block a second: interpolation is exact
  const logs = [];
  for (let i = 0; i < 400; i++) {   // buys and sells over ~3 hours, prices drifting
    const block = B0 + 10 + i * 27, buy = i % 3 !== 0, px = 1e-4 * (1 + 0.002 * Math.sin(i / 7) + i * 0.0005);
    logs.push(v4log(JAZZ_POOL, (buy ? -1n : 1n) * 10n ** 18n * BigInt(100 + i), (buy ? 1n : -1n) * BigInt(Math.round(1e4 * (100 + i) * px * 100)), spFor(px, 18, 6), block, i % 2));
  }
  logs.forEach((l, i) => { l.transactionHash = '0x' + (i + 1).toString(16).padStart(64, '0'); });
  const head = B0 + 10 + 400 * 27 + 5, upToBlock = head;
  const v = foldSwaps(JAZZ_POOL, knownMeta(JAZZ_POOL), logs, {timeOf: l => timeAt(Number(BigInt(l.blockNumber))), upToBlock, firstBlock: BACKFILL_POOLS[JAZZ_POOL].firstBlock});
  assert.equal(v.upToBlock, head); assert.equal(v.firstBlock, JAZZ_POOL_INIT); assert.equal(v.trades.length, 200); assert.ok(v.candles['1m'].length > 100);
  // ChartsLive's own load of the same pool from the chain
  const rpc = (logsOf, headB) => (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + headB.toString(16);
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + timeAt(Number(BigInt(p[0]))).toString(16)};
    if (m === 'eth_getLogs') { const a = Number(BigInt(p[0].fromBlock)), b = Number(BigInt(p[0].toBlock)); return p[0].address === PM ? logsOf.filter(l => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b; }) : []; }
    return null;
  };
  const h = harness({rpc: rpc(logs, head), dex: () => ({pairs: []})});
  await h.doo.ready; await h.doo.track(JAZZ_POOL);
  assert.deepEqual(h.doo.candles.get(JAZZ_POOL), v.candles, 'every timeframe, every candle');
  assert.deepEqual(h.doo.trades.get(JAZZ_POOL), v.trades, 'the newest 200 trades');
  // a load from the backfill: the chain is read only after upToBlock, and the result is the same history plus what came after
  const later = [v4log(JAZZ_POOL, -(10n ** 21n), 123_456n, spFor(1.3e-4, 18, 6), head + 50, 0)];
  later[0].transactionHash = '0x' + 'ff'.repeat(32);
  const ranges = [];
  const h2 = harness({rpc: (m, p) => { if (m === 'eth_getLogs' && p[0].address === PM) ranges.push(Number(BigInt(p[0].fromBlock))); return rpc([...logs, ...later], head + 100)(m, p); }, dex: () => ({pairs: []})});
  h2.doo.env.USAGE = {get: async k => (k === 'charts:backfill:' + JAZZ_POOL ? JSON.parse(JSON.stringify(v)) : null)};
  await h2.doo.ready; await h2.doo.track(JAZZ_POOL);
  assert.ok(ranges.length && ranges.every(f => f > upToBlock), `only blocks after upToBlock are read: ${ranges}`);
  assert.equal(h2.doo.trades.get(JAZZ_POOL).at(-1).tx, later[0].transactionHash); assert.equal(h2.doo.trades.get(JAZZ_POOL).length, 200);
  // refusals: out of order, after upToBlock, no upToBlock
  assert.throws(() => foldSwaps(JAZZ_POOL, knownMeta(JAZZ_POOL), [logs[1], logs[0]], {timeOf: () => T0, upToBlock}), /oldest first/);
  assert.throws(() => foldSwaps(JAZZ_POOL, knownMeta(JAZZ_POOL), logs, {timeOf: () => T0, upToBlock: B0}), /after upToBlock/);
  assert.throws(() => foldSwaps(JAZZ_POOL, knownMeta(JAZZ_POOL), logs, {timeOf: () => T0}), /upToBlock/);
  // review b9c8792: no meta, or an ETH-quoted pool without ETH prices, refuses; a backfill claiming blocks far ahead is ignored
  assert.throws(() => foldSwaps(JAZZ_POOL, null, logs, {timeOf: () => T0, upToBlock}), /meta/);
  assert.throws(() => foldSwaps(WETH_POOL, {kind: 'v4', token0: JAZZ, token1: WETH, dec0: 18, dec1: 18, sym0: 'JAZZ', sym1: 'WETH'}, [], {timeOf: () => T0, upToBlock}), /ethUsdAt/);
  const h3 = harness({rpc: rpc(logs, head), dex: () => ({pairs: []})});
  h3.doo.env.USAGE = {get: async k => (k === 'charts:backfill:' + JAZZ_POOL ? {...JSON.parse(JSON.stringify(v)), upToBlock: head + 1_000_000} : null)};
  await h3.doo.ready; await h3.doo.track(JAZZ_POOL);
  assert.deepEqual(h3.doo.candles.get(JAZZ_POOL), v.candles, 'a backfill far ahead of the chain is ignored: the normal load builds the same history');
  assert.ok(h3.doo.upTo.get(JAZZ_POOL) <= head, 'and the pool resumes from the real head, not the claimed one (live swaps are not dropped)');
});
