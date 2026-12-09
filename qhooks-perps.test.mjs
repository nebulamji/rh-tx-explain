// qhooks_perps: reads only, dark until QHOOKS_PERPS=on.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from './worker.mjs';
import {qhooksPerps, QHOOKS_PERPS_TOOL, TERMS, NO_ORDERS, CAT_WALLET, NOT_OPEN} from './qhooks-perps.mjs';
import {HL_INFO} from './perps-markets.mjs';

const W = '0x' + 'aB'.repeat(20), NOW = 1_796_855_000_000;
const ctx = (vol, funding = '0.0000125') => ({markPx: '100.5', oraclePx: '100.4', midPx: '100.45', funding, openInterest: '12.5', dayNtlVlm: vol});
const meta = () => [{universe: [{name: 'OLD', szDecimals: 2, maxLeverage: 5, isDelisted: true}, {name: 'ETH', szDecimals: 4, maxLeverage: 25}, {name: 'BTC', szDecimals: 5, maxLeverage: 40}, {name: 'kPEPE', szDecimals: 0, maxLeverage: 10}]},
  [ctx('999999'), ctx('500.5'), ctx('9000.1', '-0.00002'), ctx('20')]];
const pos = (szi, over = {}) => ({type: 'oneWay', position: {coin: 'BTC', szi, leverage: {type: 'isolated', value: 3}, entryPx: '99.1', positionValue: '201', unrealizedPnl: '-2.8', liquidationPx: '70.25', ...over}});
const state = (list = []) => ({marginSummary: {accountValue: '107.7'}, withdrawable: '100.1', assetPositions: list, time: NOW});
// every request the tool makes, refused unless it is one of the two public reads
function venue({list = [], answer} = {}) {
  const seen = [];
  const fetcher = async (url, opts) => {
    assert.equal(url, HL_INFO); assert.equal(opts.method, 'POST'); assert.equal(opts.credentials, 'omit'); assert.equal(opts.headers.authorization, undefined);
    const q = JSON.parse(opts.body); seen.push(q); assert.ok(['metaAndAssetCtxs', 'clearinghouseState'].includes(q.type), q.type);
    return answer ? answer(q) : Response.json(q.type === 'metaAndAssetCtxs' ? meta() : state(list));
  };
  return {fetcher, seen};
}
const run = (args, v = venue(), codeAt = async () => '0x') => qhooksPerps(args, {fetcher: v.fetcher, clock: () => NOW, codeAt});

test('markets: busiest first, delisted out, the terms on every answer', async () => {
  const r = await run({action: 'markets'});
  assert.deepEqual(r.markets.map(m => m.coin), ['BTC', 'ETH', 'kPEPE']); assert.equal(r.count, 3);
  assert.deepEqual(r.markets[0], {coin: 'BTC', markPrice: '100.5', fundingPerHour: '-0.00002', openInterest: '12.5', dayVolumeUsdc: '9000.1', maxLeverage: 40});
  assert.equal(r.terms, TERMS); assert.match(TERMS, /Not available to people in the US/); assert.equal(r.orders, NO_ORDERS); assert.equal(r.execution, false); assert.equal(r.spendingAuthority, false);
  assert.deepEqual((await run({action: 'markets', limit: 1})).markets.map(m => m.coin), ['BTC']);
});

test('one market: any case finds it; an unknown or delisted one says so; a failed read is never an empty list', async () => {
  for (const coin of ['btc', 'BTC']) assert.deepEqual((await run({action: 'markets', coin})).markets.map(m => m.coin), ['BTC']);
  assert.equal((await run({action: 'markets', coin: 'KPEPE'})).markets[0].coin, 'kPEPE');
  for (const coin of ['JAZZ', 'OLD']) await assert.rejects(run({action: 'markets', coin}), e => e.status === 404 && e.message.includes(coin));
  for (const answer of [() => new Response('', {status: 500}), () => Response.json([{universe: [{name: 'BTC'}]}, []]), () => { throw Error('socket'); }])
    await assert.rejects(run({action: 'markets'}, venue({answer})), e => e.status === 503 && /didn't answer/.test(e.message));
});

test('positions: long and short, sizes without a sign, no liquidation price stays null', async () => {
  const v = venue({list: [pos('2'), pos('-0.3', {coin: 'kPEPE', liquidationPx: null, leverage: {type: 'cross', value: 10}})]});
  const r = await run({action: 'positions', wallet: W}, v);
  assert.deepEqual(r.positions.map(p => [p.coin, p.side, p.size, p.liquidationPrice, p.leverage, p.margin]), [['BTC', 'long', '2', '70.25', 3, 'isolated'], ['kPEPE', 'short', '0.3', null, 10, 'cross']]);
  assert.equal(r.accountValueUsdc, '107.7'); assert.equal(r.withdrawableUsdc, '100.1'); assert.equal(r.terms, TERMS); assert.equal(r.walletCheck, undefined);
  assert.deepEqual(v.seen, [{type: 'clearinghouseState', user: W.toLowerCase()}]);
});

test('a Cat, or a contract, never reads as "no positions": it says why and reads nothing', async () => {
  const v = venue();
  for (const r of [await run({action: 'positions', cat: 1}, v), await run({action: 'positions', wallet: W}, v, async () => '0x6080604052')]) {
    assert.equal(r.supported, false); assert.ok(r.why.includes(CAT_WALLET)); assert.equal(r.positions, undefined); assert.equal(r.accountValueUsdc, undefined);
  }
  assert.deepEqual(v.seen, []);
  // a plain wallet that EIP-7702 points at code still signs with its own key
  assert.equal((await run({action: 'positions', wallet: W}, v, async () => '0xef0100' + '11'.repeat(20))).supported, true);
});

test('no positions says so, and names the Cat case; an unread wallet check is said, not hidden', async () => {
  const r = await run({action: 'positions', wallet: W});
  assert.deepEqual(r.positions, []); assert.match(r.note, /^No open perps positions/); assert.match(r.note, /belongs to a Cat/); assert.equal(r.walletCheck, undefined);
  for (const codeAt of [async () => { throw Error('rpc'); }, async () => null]) assert.match((await run({action: 'positions', wallet: W}, venue(), codeAt)).walletCheck, /Couldn't check/);
});

test('a malformed account is an error, never a short list', async () => {
  for (const bad of [pos('x'), pos('1', {coin: 'a b'}), pos('1', {liquidationPx: 'soon'}), pos('1', {entryPx: 7}), pos('1', {leverage: {type: 'odd', value: 3}}), pos('1', {unrealizedPnl: undefined}), {}])
    await assert.rejects(run({action: 'positions', wallet: W}, venue({list: [pos('1'), bad]})), e => e.status === 503);
  for (const s of [null, {}, {...state(), withdrawable: 5}, {...state(), assetPositions: null}]) await assert.rejects(run({action: 'positions', wallet: W}, venue({answer: () => Response.json(s)})), e => e.status === 503);
});

test('bad asks are refused before any read', async () => {
  const v = venue();
  for (const args of [null, [], {}, {action: 'order'}, {action: 'open'}, {action: 'close'}, {action: 'constructor'}, {action: 'markets', wallet: W}, {action: 'positions'}, {action: 'positions', wallet: W, cat: 1}, {action: 'positions', wallet: '0x12'},
    {action: 'positions', wallet: W, coin: 'BTC'}, {action: 'positions', cat: 5679}, {action: 'positions', cat: '1'}, {action: 'markets', coin: 'a b'}, {action: 'markets', limit: 21}, {action: 'markets', limit: 0}, {action: 'markets', coin: 'BTC', limit: 3}])
    await assert.rejects(run(args, v), e => e.status === 400, JSON.stringify(args));
  assert.deepEqual(v.seen, []);
});

test('it cannot order: no order action, and no path to an exchange, QHooks or a signature in the file', () => {
  assert.deepEqual(QHOOKS_PERPS_TOOL.inputSchema.properties.action.enum, ['markets', 'positions']); assert.equal(QHOOKS_PERPS_TOOL.annotations.readOnlyHint, true);
  const code = readFileSync(new URL('./qhooks-perps.mjs', import.meta.url), 'utf8').split('\n').filter(l => !l.startsWith('//')).join('\n');
  assert.doesNotMatch(code, /https?:|\/exchange|prepare_perps_order|typedData|privateKey|signature:/);
});

// ---- in the worker
const ask = (env, name, args, full = '') => worker.fetch(new Request('https://w.example/mcp' + full, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: name, params: args})}), env, {waitUntil() {}}).then(r => r.json());
const call = (env, args) => ask(env, 'tools/call', {name: 'qhooks_perps', arguments: args}).then(j => j.result);
const names = async env => (await ask(env, 'tools/list', {}, '?full=1')).result.tools.map(t => t.name);
async function withFetch(fn, run) { const old = globalThis.fetch; globalThis.fetch = fn; try { return await run(); } finally { globalThis.fetch = old; } }

test('dark: not listed, not found, not on the map, refused by name, and nothing is read', async () => {
  for (const env of [{}, {QHOOKS_PERPS: 'off'}, {QHOOKS_PERPS: 'true'}]) await withFetch(async u => { throw Error('read while dark: ' + u); }, async () => {
    assert.ok(!(await names(env)).includes('qhooks_perps'));
    const found = await ask(env, 'tools/call', {name: 'find_tool', arguments: {query: 'perps markets on QHooks'}}); assert.doesNotMatch(JSON.stringify(found), /qhooks_perps/);
    const map = await ask(env, 'tools/call', {name: 'city_map', arguments: {place: 'market'}}); assert.doesNotMatch(JSON.stringify(map), /qhooks_perps/);
    const r = await call(env, {action: 'markets'}); assert.equal(r.isError, true); assert.equal(r.content[0].text, NOT_OPEN);
    const viaRun = await ask(env, 'tools/call', {name: 'run_tool', arguments: {name: 'qhooks_perps', arguments: {action: 'markets'}}}); assert.equal(viaRun.result?.structuredContent, undefined);
  });
});

test('the app card\'s markets read is public market data: it answers with the tool dark, the same 20 for everyone, never a wallet', async () => {
  await withFetch(venue().fetcher, async () => { for (const q of ['', '?limit=1', '?action=positions&wallet=' + W]) {
    const r = await worker.fetch(new Request('https://w.example/qhooks/perps' + q), {}, {waitUntil() {}}); assert.equal(r.status, 200);
    const b = await r.json(); assert.equal(b.action, 'markets'); assert.equal(b.markets.length, 3); assert.doesNotMatch(JSON.stringify(b), /0x/); } });
  assert.equal((await worker.fetch(new Request('https://w.example/qhooks/perps', {method: 'POST'}), {}, {waitUntil() {}})).status === 200, false);
});

test('on: listed as a read, answers over MCP and the web; a failure is plain words', async () => {
  const env = {QHOOKS_PERPS: 'on'};
  assert.ok((await names(env)).includes('qhooks_perps'));
  await withFetch(venue().fetcher, async () => {
    const r = await call(env, {action: 'markets', coin: 'BTC'}); assert.equal(r.structuredContent.markets[0].coin, 'BTC'); assert.equal(r.structuredContent.terms, TERMS);
    const web = await worker.fetch(new Request('https://w.example/qhooks/perps?limit=1'), env, {waitUntil() {}}); assert.equal(web.status, 200); assert.equal(web.headers.get('cache-control'), 'public, max-age=30');
    assert.deepEqual((await web.json()).markets.map(m => m.coin), ['BTC', 'ETH', 'kPEPE']);
    const bad = await call(env, {action: 'open'}); assert.equal(bad.isError, true); assert.match(bad.content[0].text, /^action is "markets" or "positions"\.$/);
  });
  await withFetch(async () => { throw Error('secret detail'); }, async () => {
    const r = await call(env, {action: 'markets'}); assert.equal(r.isError, true); assert.equal(r.content[0].text, 'Hyperliquid didn\'t answer. Try again in a moment.');
    assert.equal((await worker.fetch(new Request('https://w.example/qhooks/perps'), env, {waitUntil() {}})).status, 503);
  });
  assert.ok(!(await names({})).includes('qhooks_perps'), 'the switch is per request, not left on');
});
