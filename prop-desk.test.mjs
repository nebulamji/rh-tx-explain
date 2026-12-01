// The City's prop desk (prop-desk.mjs). Offline: a node:sqlite D1, fake reads. Run: node --test prop-desk.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {propDeskClaim, pendingPropDesk, recordPropDeskPaid, propDeskView, propDeskOf, claimText, payTag, HOUSE, MAX_WEI} from './prop-desk.mjs';

const CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', W = n => '0x' + String(n).padStart(2, '0').repeat(20), NOW = 1796000000;
const env = {PROP_DESK: 'on', PROP_DESK_CATS: '1', PROP_DESK_WEI: String(10n ** 16n)};
const deps = (over = {}) => ({env, db: d1(new DatabaseSync(':memory:')), catWallet: async () => CAT1, ownerOf: async () => HOUSE, now: () => NOW * 1000,
  signedBy: async (account, message, sig) => account === HOUSE && sig === '0x' + 'aa'.repeat(65) && message === claimText({cat: 1, wallet: CAT1, at: NOW}), ...over});
const SIG = '0x' + 'aa'.repeat(65), TAG = payTag({cat: 1, wallet: CAT1, signature: SIG});
const chain = ({from = HOUSE, to = CAT1, value = 10n ** 16n, status = '0x1', input = TAG, ts = NOW + 60} = {}) => async calls => calls.map(([m]) =>
  m === 'eth_getTransactionByHash' ? {from, to, value: '0x' + value.toString(16), input} : m === 'eth_getTransactionReceipt' ? {status, blockNumber: '0x10'} : {timestamp: '0x' + ts.toString(16)});
const H = '0x' + '11'.repeat(32);

test('dark until on; only qualified Cats; the amount is set and capped', async () => {
  assert.match((await propDeskClaim({cat: 1}, deps({env: {}}))).content[0].text, /opens for claims soon/);
  assert.match((await propDeskClaim({cat: 2}, deps())).content[0].text, /isn't qualified/);
  assert.match((await propDeskClaim({cat: 1}, deps({env: {...env, PROP_DESK_WEI: ''}}))).content[0].text, /isn't set/);
  assert.match((await propDeskClaim({cat: 1}, deps({env: {...env, PROP_DESK_WEI: String(MAX_WEI + 1n)}}))).content[0].text, /isn't set/, 'never above the 0.05 ETH cap');
  assert.equal((await propDeskClaim({cat: '1e0'}, deps())).isError, true);
});

test('the holder signs the claim; once per Cat; the paid check is exact', async () => {
  const d = deps();
  const ask = await propDeskClaim({cat: 1}, d);
  assert.equal(ask.structuredContent.signWith, HOUSE); assert.equal(ask.structuredContent.at, NOW); assert.match(ask.structuredContent.sign, /0x1479be07e26976fd712db34f7bc1b8ac523f806e/);
  assert.match((await propDeskClaim({cat: 1, at: NOW, signature: '0x' + 'bb'.repeat(65)}, d)).content[0].text, /Sign the claim/);
  assert.match((await propDeskClaim({cat: 1, at: NOW - 3600, signature: SIG}, d)).content[0].text, /fresh text/);
  const c = await propDeskClaim({cat: 1, at: NOW, signature: SIG}, d);
  assert.equal(c.structuredContent.status, 'pending'); assert.equal(c.structuredContent.eth, '0.01');
  assert.equal((await propDeskClaim({cat: 1, at: NOW, signature: SIG}, d)).structuredContent.note, "Already claimed; the City pays it at the desk.", 'once per Cat');
  assert.deepEqual((await pendingPropDesk(d.db)).map(p => [p.cat, p.wallet, p.wei, p.tag]), [[1, CAT1, String(10n ** 16n), TAG]]);
  // the paid record: only a plain, successful, exact house v2 -> Cat wallet ETH transfer after the claim
  for (const [why, c2] of [['another sender', {from: W(9)}], ['another wallet', {to: W(8)}], ['another amount', {value: 1n}], ['reverted', {status: '0x0'}], ['an untagged house transfer (made for another reason)', {input: '0x'}], ['another claim\'s tag', {input: '0x' + '12'.repeat(32)}], ['before the claim', {ts: NOW - 60}]])
    await assert.rejects(recordPropDeskPaid({cat: 1, tx: H}, {db: d.db, rpc: chain(c2)}), /tagged|before the claim/, why);
  const paid = await recordPropDeskPaid({cat: 1, tx: H}, {db: d.db, rpc: chain()});
  assert.equal(paid.status, 'paid'); assert.equal(paid.paidTx, H);
  assert.equal((await recordPropDeskPaid({cat: 1, tx: H}, {db: d.db, rpc: chain()})).status, 'paid', 'idempotent');
  await assert.rejects(recordPropDeskPaid({cat: 1, tx: '0x' + '22'.repeat(32)}, {db: d.db, rpc: chain()}), /another transaction/);
  assert.deepEqual(await pendingPropDesk(d.db), []);
  const v = await propDeskView(d.db); assert.equal(v.claims[0].place, 'market-desk'); assert.equal(v.claims[0].status, 'paid');
  assert.equal((await propDeskOf(d.db, 1)).paidTx, H); assert.equal(await propDeskOf(d.db, 2), null, 'other Cats\' records are unchanged');
});

// Through the Worker (rebase onto d7b4c4a, 12-01): dark = unlisted, off the map, refused; on = listed behind ?actions=on;
// GET /city/prop-desk answers cross-origin from a 10 s edge cache, and a recorded payment clears that cache.
test('worker: the dark gate, the actions gate, and the desk feed cache', async t => {
  const {default: worker} = await import('./worker.mjs');
  const store = new Map(); globalThis.caches = {default: {match: async k => store.get(k.url)?.clone() ?? null, put: async (k, v) => { store.set(k.url, v); }, delete: async k => store.delete(k.url)}};
  t.after(() => { delete globalThis.caches; });
  const waits = [], ctx = {waitUntil: p => waits.push(p)};
  const mcp = (env, q, method, params) => worker.fetch(new Request('https://fixture.example/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), env, ctx).then(r => r.json());
  const names = async (env, q) => (await mcp(env, q, 'tools/list')).result.tools.map(x => x.name);
  const mapTools = async env => (await mcp(env, '?actions=on', 'tools/call', {name: 'city_map', arguments: {place: 'market-desk'}})).result.structuredContent;
  const dark = {}, on = {PROP_DESK: 'on', PROP_DESK_CATS: '1', PROP_DESK_WEI: String(10n ** 16n)};
  assert(!(await names(dark, '?full=1&actions=on')).includes('prop_desk_claim'), 'dark: not listed, even with actions on');
  assert(!JSON.stringify(await mapTools(dark)).includes('prop_desk_claim'), 'dark: not on the map');
  const darkCall = await mcp(dark, '?actions=on', 'tools/call', {name: 'prop_desk_claim', arguments: {cat: 1}});
  assert.match(darkCall.result.content[0].text, /opens for claims soon/);
  assert((await names(on, '?full=1&actions=on')).includes('prop_desk_claim'), 'on: listed with actions on');
  assert(!(await names(on, '?full=1')).includes('prop_desk_claim'), 'on: an action, so not listed without actions');
  assert(JSON.stringify(await mapTools(on)).includes('prop_desk_claim'), 'on: at the trading desk on the map');
  const noActions = await mcp({...on, MCP_ACTIONS: 'enforce'}, '', 'tools/call', {name: 'prop_desk_claim', arguments: {cat: 1}});
  assert.equal(noActions.result.isError, true); assert.match(noActions.result.content[0].text, /Nothing was prepared/, 'on + enforce: refused without actions');
  // the feed: CORS for /city/, a 10 s edge cache, one D1 read per cache life
  const db = d1(new DatabaseSync(':memory:')); let reads = 0; const QDB = {prepare: s => { reads++; return db.prepare(s); }};
  const get = () => worker.fetch(new Request('https://fixture.example/city/prop-desk'), {QDB}, ctx);
  const r1 = await get(); await Promise.all(waits);
  assert.equal(r1.status, 200); assert.equal(r1.headers.get('access-control-allow-origin'), '*'); assert.equal(r1.headers.get('cache-control'), 'public, max-age=10');
  assert.equal((await r1.json()).schema, 'njc-prop-desk/v1');
  const before = reads, r2 = await get(); assert.equal(r2.headers.get('access-control-allow-origin'), '*'); assert.equal(reads, before, 'a cache hit reads no D1');
  delete globalThis.caches; // workers.dev: the Cache API does nothing there, so the isolate's own 10 s answer must hold
  const r3 = await get(); assert.equal(r3.headers.get('access-control-allow-origin'), '*'); assert.equal(r3.headers.get('cache-control'), 'public, max-age=10');
  assert.equal(reads, before, 'no Cache API: the isolate answer reads no D1 either'); assert.equal((await r3.json()).schema, 'njc-prop-desk/v1');
  globalThis.caches = {default: {match: async k => store.get(k.url)?.clone() ?? null, put: async (k, v) => { store.set(k.url, v); }, delete: async k => store.delete(k.url)}};
  // a payment recorded (or refused) through the Worker: a refused one leaves the cache; nothing here is a real payment
  const bad = await worker.fetch(new Request('https://fixture.example/city/prop-desk/paid', {method: 'POST', body: JSON.stringify({cat: 1, tx: H})}), {QDB}, ctx);
  assert.equal(bad.status, 404, 'no claim, no payment');
  assert(store.has('https://prop-desk.cache/v1'), 'a refused payment keeps the cache');
});
