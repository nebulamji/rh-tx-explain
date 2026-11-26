import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveTicker, TickerError} from './callouts.mjs';
import {swapTrades, curveTrades, primarySeries, scoreTrades, callerFlags, scoreCallout, poolsFrom, blockAt, chunked, logsMany, CalloutBusy, RPC_MAX_BATCH, ethUsdAt, ETH_USD_POOL, USDG, NATIVE, PONS_BUY, PONS_SELL, V4_INITIALIZE, V4_SWAP, PONS_LAUNCH, POOL_MANAGER, PONS_FACTORY, TRANSFER} from './callouts.mjs';
import worker from './worker.mjs';

const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const w = n => (BigInt.asUintN(256, BigInt(n))).toString(16).padStart(64, '0');
const TOKEN = '0x00000000000000000000000000000000000c0115';
const sqrtFor = price => BigInt(Math.round(Math.sqrt(price) * 2 ** 96)); // raw price token1 per token0
const swapLog = (block, a0, a1, rawPrice, i = 0) => ({blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: '0x' + block.toString(16).padStart(64, '0'),
  topics: [V4_SWAP, '0x' + 'ab'.repeat(32), pad('0x' + '1'.repeat(40))], data: '0x' + w(a0) + w(a1) + w(sqrtFor(rawPrice)) + w(1n) + w(0) + w(3000)});

test('v4 swaps: price after the swap in quote per token, whichever side the token is on', () => {
  // token currency0 (18 dec), USDG currency1 (6 dec): 1 token = 0.002 USDG → raw = 0.002e6 / 1e18
  const p0 = {id: '0xab', tokenIs0: true, quote: USDG};
  const [t0] = swapTrades([swapLog(10, -1_000_000n * 10n ** 18n, 2_000n * 10n ** 6n, 0.002e6 / 1e18)], p0, 18);
  assert.ok(Math.abs(t0.price - 0.002) / 0.002 < 1e-6); assert.equal(t0.quote, 'USDG'); assert.equal(t0.side, 'buy'); assert.equal(t0.quoteAmount, 2000);
  // native ETH currency0, token currency1: 1 token = 1e-6 ETH → raw (token per ETH) = 1e6
  const p1 = {id: '0xab', tokenIs0: false, quote: NATIVE};
  const [t1] = swapTrades([swapLog(11, 5n * 10n ** 17n, -500_000n * 10n ** 18n, 1e6)], p1, 18);
  assert.ok(Math.abs(t1.price - 1e-6) / 1e-6 < 1e-6); assert.equal(t1.quote, 'ETH'); assert.equal(t1.side, 'buy');
});

test('Pons curve: Buy is [quoteIn, tokensOut], Sell is [tokensIn, quoteOut]', () => {
  const buy = {topics: [PONS_BUY], data: '0x' + w(98n * 10n ** 15n) + w(54_597_021n * 10n ** 18n) + w(0) + w(0), blockNumber: '0x5', logIndex: '0x0', transactionHash: '0x1'};
  const sell = {topics: [PONS_SELL], data: '0x' + w(131_466n * 10n ** 18n) + w(301_931_690_017_088n) + w(0) + w(0), blockNumber: '0x6', logIndex: '0x0', transactionHash: '0x2'};
  const [b, s] = curveTrades([buy, sell], '0xc', NATIVE, 18);
  assert.equal(b.side, 'buy'); assert.ok(Math.abs(b.price - 0.098 / 54_597_021) < 1e-15);
  assert.equal(s.side, 'sell'); assert.ok(Math.abs(s.price - 0.000301931690017088 / 131_466) < 1e-15);
});

test('venues under 5% of the quote volume (spam pools) never set the price', () => {
  const t = (block, venue, price, quoteAmount, quote = 'USDG') => ({block, logIndex: 0, tx: '0x' + block, venue, quote, price, quoteAmount});
  const s = primarySeries([t(1, 'v4:real', 1, 1000), t(2, 'v4:real', 1.1, 1000), t(3, 'v4:spam', 500, 10), t(4, 'pons:c', 0.9, 30, 'ETH')]);
  assert.equal(s.quote, 'USDG'); assert.deepEqual(s.venues, ['v4:real']); assert.ok(s.trades.every(x => x.venue === 'v4:real'));
});

test('scoring: the horizon multiple is the score, a rug scores 0, open horizons are pending', () => {
  const t = (block, price) => ({block, logIndex: 0, tx: '0x' + block, venue: 'v', quote: 'USDG', price, quoteAmount: 1});
  const trades = [t(90, 1), t(100, 1), t(150, 3), t(200, 1.5), t(400, 0.05), t(420, 0.04), t(440, 0.05)];
  const r = scoreTrades(trades, {callBlock: 100, lookbackBlock: 50, ends: {'1h': 210, '24h': 450, '7d': 900}, head: 500, hourBlocks: 60});
  assert.equal(r.call.price, 1); assert.equal(r.call.note, 'last trade at or before the call');
  assert.deepEqual([r.horizons['1h'].multiple, r.horizons['1h'].peak.multiple, r.horizons['1h'].status], [1.5, 3, 'final']);
  assert.deepEqual([r.horizons['24h'].multiple, r.horizons['24h'].rug, r.horizons['24h'].scored], [0.05, true, 0]);
  // one late trade can't set the close: the median of the last hour (or last 5 trades) does
  const nudged = scoreTrades([t(100, 1), t(300, 1), t(310, 1), t(320, 1), t(449, 9)], {callBlock: 100, lookbackBlock: 50, ends: {'24h': 450}, head: 500, hourBlocks: 200});
  assert.equal(nudged.horizons['24h'].multiple, 1); assert.equal(nudged.horizons['24h'].peak.multiple, 9);
  assert.equal(r.horizons['7d'].status, 'pending');
  assert.equal(scoreTrades([], {callBlock: 1, lookbackBlock: 0, ends: {}, head: 2}).call, null);
});

test('caller flags: held at the call, bought before the reveal, sent or sold within 24h', () => {
  const C = '0x' + 'c'.repeat(40), X = '0x' + 'e'.repeat(40);
  const l = (block, from, to, v) => ({blockNumber: '0x' + block.toString(16), topics: [TRANSFER, pad(from), pad(to)], data: '0x' + w(BigInt(v) * 10n ** 18n)});
  const f = callerFlags([l(10, X, C, 100), l(120, X, C, 50), l(150, C, X, 30), l(600, X, C, 7), l(5000, C, X, 1)], C, {callBlock: 100, revealBlock: 130, soldBy: 1000, decimals: 18});
  assert.deepEqual([f.heldAtCall, f.boughtBetweenCallAndReveal, f.boughtWithin24h, f.sentOrSoldWithin24h, f.flagged], [100, 50, 57, 30, true]);
  const late = callerFlags([l(600, X, C, 7)], C, {callBlock: 100, revealBlock: null, soldBy: 1000, decimals: 18});
  assert.deepEqual([late.heldAtCall, late.boughtWithin24h, late.flagged], [0, 7, true], 'a buy after the call is flagged even with no reveal');
  const clean = callerFlags([], C, {callBlock: 100, revealBlock: null, soldBy: 1000, decimals: 18});
  assert.equal(clean.flagged, false); assert.equal(clean.boughtBetweenCallAndReveal, null);
});

test('v4 Initialize: only pools against USDG or ETH are priced', () => {
  const init = (c0, c1) => ({topics: [V4_INITIALIZE, '0x' + 'ab'.repeat(32), pad(c0), pad(c1)], data: '0x' + w(3000) + w(60) + w(0) + w(1n) + w(0), blockNumber: '0x9'});
  const ps = poolsFrom([init(USDG, TOKEN), init(TOKEN, '0x' + '7'.repeat(40)), init(NATIVE, TOKEN)], TOKEN);
  assert.deepEqual(ps.map(p => [p.quote, p.tokenIs0]), [[USDG, false], [NATIVE, false]]);
});

// An rpc over a tiny fake chain: 1 block per second from t=1,000,000; the coin trades in one v4 pool against USDG.
function chain({symbol = 'CALL', swaps = [], head = 200_000} = {}) {
  const T0 = 1_000_000, ts = n => T0 + n, sym = '0x' + w(32) + w(symbol.length) + Buffer.from(symbol).toString('hex').padEnd(64, '0');
  const pool = '0x' + 'ab'.repeat(32);
  return async calls => calls.map(([method, params]) => {
    if (method === 'eth_getBlockByNumber') { const n = params[0] === 'latest' ? head : Number(BigInt(params[0])); return {number: '0x' + n.toString(16), timestamp: '0x' + ts(n).toString(16)}; }
    if (method === 'eth_call') { const d = params[0].data; return d === '0x95d89b41' ? sym : d === '0x313ce567' ? '0x' + w(18) : d === '0x18160ddd' ? '0x' + w(10n ** 27n) : '0x' + w(0); }
    if (method === 'eth_getLogs') {
      const f = params[0], from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock));
      if (f.topics.some(t => Array.isArray(t))) return null;
      if (f.address === POOL_MANAGER && f.topics[0] === V4_INITIALIZE && f.topics[3] === pad(TOKEN) && from <= 5 && to >= 5)
        return [{topics: [V4_INITIALIZE, pool, pad(USDG), pad(TOKEN)], data: '0x' + w(3000) + w(60) + w(0) + w(1n) + w(0), blockNumber: '0x5'}];
      if (f.address === POOL_MANAGER && f.topics[0] === V4_SWAP && f.topics[1] === pool) return swaps.filter(s => s.block >= from && s.block <= to).map(s => ({...swapLog(s.block, 10n ** 6n, -(10n ** 18n), 1 / (s.price / 1e12)), topics: [V4_SWAP, pool, pad('0x' + '1'.repeat(40))]}));
      return [];
    }
    return null;
  });
}

test('scoreCallout end to end on a v4 USDG pool; $JAZZ and symbol JAZZ are never scored', async () => {
  const swaps = [{block: 1_000, price: 0.001}, {block: 4_000, price: 0.002}, {block: 50_000, price: 0.0015}, {block: 150_000, price: 0.0004}];
  const r = await scoreCallout({token: TOKEN, at: new Date((1_000_000 + 3_000) * 1000).toISOString()}, {rpc: chain({swaps})});
  assert.equal(r.scored, true); assert.equal(r.callout.block, 3_000);
  assert.ok(Math.abs(r.call.price - 0.001) < 1e-9); assert.equal(r.call.quote, 'USDG'); assert.ok(Math.abs(r.call.mcap - 1_000_000) < 1);
  assert.equal(r.horizons['1h'].multiple, 1.5); assert.equal(r.horizons['1h'].peak.multiple, 2); assert.equal(r.horizons['24h'].multiple, 1.5); assert.equal(r.horizons['24h'].peak.multiple, 2);
  assert.equal(r.horizons['7d'].status, 'pending'); assert.equal(r.horizons['7d'].multiple, 1.25); assert.equal(r.final, false); assert.equal(r.methodVersion, 'callout-score-v2');
  assert.equal(r.coverage.v4Pools, 1);
  const j = await scoreCallout({token: '0x1f243c6638a6becd787f326b240227687a3835bc', block: 10}, {rpc: chain()});
  assert.deepEqual([j.scored, j.reason], [false, 'not scored']);
  const c = await scoreCallout({token: TOKEN, block: 10}, {rpc: chain({symbol: 'jazz'})});
  assert.deepEqual([c.scored, c.reason], [false, 'not scored']);
  const none = await scoreCallout({token: TOKEN, block: 10}, {rpc: chain()});
  assert.equal(none.scored, false); assert.match(none.reason, /venue not covered/);
  await assert.rejects(scoreCallout({token: 'nope'}, {rpc: chain()}), /token must be/);
  await assert.rejects(scoreCallout({token: TOKEN, at: new Date((1_000_000 + 900_000) * 1000).toISOString()}, {rpc: chain()}), /future/);
});

test('GET /callouts/score refuses a bad token with 400', async () => {
  const r = await worker.fetch(new Request('https://x/callouts/score?token=nope&at=2026-11-26T00:00:00Z'), {}, {waitUntil() {}});
  assert.equal(r.status, 400);
});

// $BULL 11-26: the read proxy refuses batches over 40 calls; blockAt sent up to 63 single-block probes when its bracket
// was 33-63 blocks wide, so whether a call scored depended on its timestamp (503 at some times, nothing at others).
test('blockAt: every round stays within the read proxy batch limit, at any time', async () => {
  const head = 123_000_000, headTs = 1_795_000_000, tsOf = n => headTs - Math.floor((head - n) / 8);
  let maxBatch = 0;
  const rpc = async calls => { maxBatch = Math.max(maxBatch, calls.length);
    if (calls.length > RPC_MAX_BATCH) throw Error('read methods only, at most 40 per batch');
    return calls.map(([, [h]]) => ({timestamp: '0x' + tsOf(Number(BigInt(h))).toString(16)})); };
  for (const back of [7, 3600, 86_400 + 37, 5 * 86_400 + 1234, 6 * 86_400 + 59]) {
    const b = await blockAt(headTs - back, {rpc, head, headTs});
    assert.ok(tsOf(b.n) <= headTs - back && tsOf(b.n + 1) > headTs - back - 0, `block at ${back}s back`);
  }
  assert.ok(maxBatch <= 33, `largest batch ${maxBatch}`);
});

test('chunked: any list of calls goes out in pieces of at most 40, answers back in order', async () => {
  const sizes = [], rpc = async calls => { sizes.push(calls.length); return calls.map(([, [i]]) => i); };
  const out = await chunked(rpc)(Array.from({length: 95}, (_, i) => ['m', [i]]));
  assert.deepEqual(sizes, [40, 40, 15]); assert.deepEqual(out, Array.from({length: 95}, (_, i) => i));
});

test('logsMany: a batch refused whole is retried after a pause, never split; still refused → a clear busy error', async () => {
  let calls = 0, slept = [];
  const flaky = async parts => { calls++; if (calls < 3) throw Error('RPC unavailable (HTTP 429)'); return parts.map(() => [{blockNumber: '0x1'}]); };
  const got = await logsMany(flaky, [{filter: {}, from: 0, to: 5_000_000}], {sleep: async ms => { slept.push(ms); }});
  assert.equal(got[0].length, 1); assert.equal(calls, 3, 'retried, not split into more reads'); assert.deepEqual(slept, [1500, 3000]);
  const down = async () => { throw Error('RPC unavailable (HTTP 429)'); };
  await assert.rejects(logsMany(down, [{filter: {}, from: 0, to: 5_000_000}], {sleep: async () => {}}), e => e instanceof CalloutBusy && e.code === 'rpc-busy' && /Nothing was scored/.test(e.message));
  // a single window that errors (too many results) is still split, as before
  let reads = 0; const big = async parts => { reads += parts.length; return parts.map(p => { const [{fromBlock, toBlock}] = p[1]; return Number(BigInt(toBlock)) - Number(BigInt(fromBlock)) > 1_000_000 ? null : []; }); };
  await logsMany(big, [{filter: {}, from: 0, to: 3_999_999}], {sleep: async () => {}}); assert.ok(reads > 1);
});

test('scoreCallout: a chain that will not answer gives a clear busy error with a retry time, never nothing', async () => {
  await assert.rejects(scoreCallout({token: TOKEN, at: '2026-11-20T12:00:00Z'}, {rpc: async () => { throw Error('RPC unavailable (HTTP 400)'); }}),
    e => e.code === 'rpc-busy' && e.retryAfterSeconds === 60 && /try again/.test(e.message));
  let t = 0; const slow = async calls => { t += 50_000; return calls.map(() => null); };
  await assert.rejects(scoreCallout({token: TOKEN, at: '2026-11-20T12:00:00Z'}, {rpc: slow, clock: () => t}), e => e.code === 'rpc-busy');
});

test('GET /callouts/score: a busy chain answers 503 with Retry-After and a JSON reason', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"error":"upstream busy"}', {status: 429});
  try {
    const r = await worker.fetch(new Request('https://w.example/callouts/score?token=0x30768b5482e5dd8a2487ce0be61e01fa03af37ff&at=2026-11-20T12:00:00Z'), {}, {waitUntil: () => {}});
    assert.equal(r.status, 503); assert.equal(r.headers.get('retry-after'), '60');
    const j = await r.json(); assert.equal(j.code, 'rpc-busy'); assert.equal(j.scored, false); assert.match(j.error, /try again/);
  } finally { globalThis.fetch = real; }
});

// $BULL 11-26: volumes were compared in raw units, so 300 USDG through two dust USDG pools ($13 and $10 deep) outvoted
// ~50 ETH (~$85K) through the coin's real ETH pool, and the score came from the dust.
test('primarySeries: quotes compete in dollars, so dust USDG pools cannot outvote the real ETH pool', () => {
  const t = (venue, quote, quoteAmount, block) => ({venue, quote, quoteAmount, block, logIndex: 0, price: 1, side: 'buy', tx: '0x' + block});
  const all = [...Array.from({length: 10}, (_, i) => t('v4:eth-main', 'ETH', 5, 100 + i)), ...Array.from({length: 30}, (_, i) => t('v4:usdg-dust', 'USDG', 10, 200 + i))];
  assert.equal(primarySeries(all).volumeUnit, 'native', 'without a rate the comparison is in raw units; scoreCallout refuses to score on that');
  const s = primarySeries(all, {ethUsd: 1693});
  assert.equal(s.quote, 'ETH'); assert.equal(s.volumeUnit, 'usd'); assert.deepEqual(s.venues, ['v4:eth-main']);
  assert.equal(Math.round(s.volumes.ETH), 84650); assert.equal(s.volumes.USDG, 300);
  // a real USDG market still wins when it is bigger in dollars
  const usdgBig = [...all, ...Array.from({length: 20}, (_, i) => t('v4:usdg-real', 'USDG', 9000, 300 + i))];
  assert.equal(primarySeries(usdgBig, {ethUsd: 1693}).quote, 'USDG');
});

test('ethUsdAt: the last swap at or before the block in the deepest WETH/USDG v3 pool', async () => {
  const sp = BigInt(Math.round(Math.sqrt(1693.17e-12) * 2 ** 96)); // token0 WETH (18), token1 USDG (6): raw = USDG per WETH / 1e12
  const log = '0x' + w(-1n) + w(1693n) + w(sp) + w(1n) + w(0);
  let seen = null;
  const rpc = async calls => { seen = calls[0][1][0]; return calls.map(() => [{data: log, blockNumber: '0x10'}]); };
  const p = await ethUsdAt(rpc, 1_000_000, {sleep: async () => {}});
  assert.ok(Math.abs(p - 1693.17) < 0.5, String(p)); assert.equal(seen.address, ETH_USD_POOL);
  assert.equal(await ethUsdAt(async calls => calls.map(() => []), 1_000_000, {sleep: async () => {}}), null);
});

// Tickers through HEY Research's list ($BULL 11-26: two BULL tokens on chain 4663, one verified).
const BULL = '0x30768b5482e5dd8a2487ce0be61e01fa03af37ff', OTHER = '0x6a33a75195145d1dcf68bd6b50f3dd4b0b39e58c';
const heyItem = (slug, symbol, contract, status, chainId = 4663) => ({slug, symbol, url: `https://heyresearch.xyz/projects/${slug}`, token: {chainId, contractAddress: contract}, tokenVerification: status ? {status, reason: 'site_names_contract'} : null});
const heyFetch = pagesOf => { const calls = []; return {calls, fetcher: async url => { calls.push(url); const off = Number(new URL(url).searchParams.get('offset') || 0), page = pagesOf[off];
  return new Response(JSON.stringify(page || {items: [], nextOffset: null}), {status: 200, headers: {'content-type': 'application/json'}}); }}; };

test('resolveTicker: the one verified token wins; others come back marked unverified, never called anything else', async () => {
  const {fetcher, calls} = heyFetch({0: {items: [heyItem('bull', 'BULL', BULL, 'VERIFIED'), heyItem('blue-bull-by-virtuals', 'BULL', OTHER, 'UNVERIFIED'), heyItem('lul-bull', 'LULB', '0xc715ff70bfc083b1ac0c73abc44b53cc8a8d5ee5', 'VERIFIED'), heyItem('base-bull', 'BULL', '0x' + '1'.repeat(40), 'VERIFIED', 8453)], nextOffset: null}});
  const r = await resolveTicker('$bull', {fetcher});
  assert.equal(r.ticker, 'BULL'); assert.equal(r.contract, BULL); assert.equal(r.project, 'bull');
  assert.deepEqual(r.sameTickerOthers, [{contract: OTHER, project: 'blue-bull-by-virtuals', verified: false}], 'other chains and other tickers are not candidates');
  assert.ok(!/copycat/i.test(JSON.stringify(r)));
  assert.match(calls[0], /q=BULL&limit=48&offset=0/);
});

test('resolveTicker: none verified, several verified, a bad ticker or HEY down are all refused with a reason', async () => {
  const none = heyFetch({0: {items: [heyItem('x', 'ZED', OTHER, 'UNVERIFIED')], nextOffset: null}});
  await assert.rejects(resolveTicker('ZED', {fetcher: none.fetcher}), e => e instanceof TickerError && e.code === 'ticker-unresolved' && /pass the contract address/.test(e.message) && e.candidates.length === 1 && e.candidates[0].verified === false && !/copycat/i.test(e.message));
  const two = heyFetch({0: {items: [heyItem('a', 'TWIN', BULL, 'VERIFIED'), heyItem('b', 'TWIN', OTHER, 'VERIFIED')], nextOffset: null}});
  await assert.rejects(resolveTicker('TWIN', {fetcher: two.fetcher}), e => /2 verified projects/.test(e.message) && e.candidates.length === 2);
  await assert.rejects(resolveTicker('not a ticker!', {fetcher: none.fetcher}), e => e.code === 'ticker-unresolved' && /0x address/.test(e.message));
  await assert.rejects(resolveTicker('BULL', {fetcher: async () => new Response('busy', {status: 503})}), e => /HEY Research answered 503/.test(e.message));
  await assert.rejects(resolveTicker('BULL', {fetcher: async () => { throw Error('down'); }}), e => /did not answer/.test(e.message));
});

test('resolveTicker: an exact match on a later page is found', async () => {
  const {fetcher, calls} = heyFetch({0: {items: [heyItem('noise', 'BULLISH', OTHER, 'VERIFIED')], nextOffset: 48}, 48: {items: [heyItem('bull', 'BULL', BULL, 'VERIFIED')], nextOffset: null}});
  assert.equal((await resolveTicker('BULL', {fetcher})).contract, BULL); assert.equal(calls.length, 2);
});

test('GET /callouts/score: an unknown ticker is a 400 with candidates; $JAZZ never asks HEY', async () => {
  const real = globalThis.fetch, hey = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://heyresearch.xyz/')) { hey.push(String(url)); return new Response(JSON.stringify({items: [], nextOffset: null}), {status: 200}); }
    return new Response('{"error":"upstream busy"}', {status: 429});
  };
  try {
    const r = await worker.fetch(new Request('https://w.example/callouts/score?token=%24NOPE&at=2026-11-24T12:00:00Z'), {}, {waitUntil: () => {}});
    assert.equal(r.status, 400); const j = await r.json(); assert.equal(j.code, 'ticker-unresolved'); assert.deepEqual(j.candidates, []);
    hey.length = 0;
    const z = await worker.fetch(new Request('https://w.example/callouts/score?token=%24JAZZ&at=2026-11-24T12:00:00Z'), {}, {waitUntil: () => {}});
    assert.equal(hey.length, 0, '$JAZZ is never looked up'); assert.notEqual(z.status, 400);
  } finally { globalThis.fetch = real; }
});

test('Cat Calls names: /calls/lookup is the route, /callouts/score still works', async () => {
  for (const path of ['/calls/lookup', '/callouts/score']) {
    const r = await worker.fetch(new Request('https://x' + path + '?token=nope&at=2026-11-26T00:00:00Z'), {}, {waitUntil() {}});
    assert.equal(r.status, 400, path);
  }
});
