// Cat markets through the real worker: the routes answer, a dark lane never offers a payment, /routers and /router/stats
// read, the MCP lists cat_market and find_tool finds it. Synthetic chain only (house v2 holds Cat #1).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {payeeOf} from './cat-intel.mjs';

const word = n => BigInt(n).toString(16).padStart(64, '0'), HOUSE = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
let burnReads = 0;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url === 'https://texel.run/api/v1/models') return Response.json({data: [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image'}]});
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method !== 'eth_call' ? null
    : x.params[0].data === '0xd89135cd' ? (burnReads++, '0x' + word(1_125_431n * 10n ** 18n))
    : '0x' + '0'.repeat(24) + HOUSE + '1'.repeat(64) + word(1) + word(1)});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:')), ROUTER_HOUSE_CATS: '1', ROUTER_HOUSE_FEE_BPS: '2000', ROUTER_CAT_DAILY_USDG: '5', ROUTER_CITY_DAILY_USDG: '20', ROUTER_LIST_USDG: '25', ROUTER_SEASON_DAYS: '90'};
const origin = 'https://fixture.example';
const get = p => worker.fetch(new Request(origin + p), env, {waitUntil() {}});
const mcp = (body, q = '') => worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, {waitUntil() {}}).then(r => r.json());

test('a house Cat\'s market: open at the City\'s fee; model text dark (no 402 it can\'t fill), in the standard error shape', async () => {
  const m = await (await get('/cat/1/v1/models')).json();
  assert.equal(m.object, 'list');
  assert.equal(m.njc.open, true);
  assert.equal(m.njc.feePct, 20);
  assert.equal(m.njc.payTo, payeeOf(1));
  assert.deepEqual(m.njc.kinds, ['image', 'video', 'voice'], 'model text dark; GPU hours only once the Cat is seated');
  const r = await worker.fetch(new Request(origin + '/cat/1/v1/chat/completions', {method: 'POST', body: JSON.stringify({model: 'deepseek-v3', messages: [{role: 'user', content: 'hi'}]})}), env, {waitUntil() {}});
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('payment-required'), null);
  const j = await r.json();
  assert.equal(j.error.code, 'no_live_source');
  assert.equal(j.error.type, 'server_error');
  const closed = await (await get('/cat/9/v1/models')).json();
  assert.equal(closed.njc.open, false);
  const paying = await worker.fetch(new Request(origin + '/cat/1/v1/chat/completions', {method: 'POST', headers: {'x-payer': 'nope', 'x-payment': 'e30='}, body: '{}'}), env, {waitUntil() {}});
  assert.equal(paying.status, 503, 'model text is a stub: even a request carrying a payment gets the plain answer, never a charge');
  assert.equal((await paying.json()).error.code, 'no_live_source');
});

test('/routers and /router/stats answer 200; the board says what the 90/10 applies to on each lane', async () => {
  const b = await get('/routers');
  assert.equal(b.status, 200);
  const board = await b.json();
  const one = board.markets.find(x => x.cat === 1);
  assert.ok(one, 'Cat #1 is on the board');
  assert.deepEqual(one.lanes.map(l => l.appliesTo), ['the fee only']);
  assert.equal(board.howToList.everyoneElse, undefined, 'markets of your own are dark');
  const s = await get('/router/stats');
  assert.equal(s.status, 200);
  const stats = await s.json();
  assert.equal(stats.ordersFilled, 0);
  assert.equal(stats.usdgGross, '0.000000');
  assert.match(stats.scope, /GPU bookings through a Cat are counted by the Compute Desk/);
  assert.equal(stats.jazzBurnedByBurnAuction, '1,125,431');
  const list = await get('/router/list');
  assert.equal(list.status, 503);
  assert.equal((await list.json()).error, 'Markets of your own are not open yet: nothing was listed, burned or charged.');
});

test('the MCP lists cat_market, and find_tool puts it first for plain asks', async () => {
  const all = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result.tools, t = all.find(x => x.name === 'cat_market');
  assert.ok(t, 'cat_market is listed');
  assert.deepEqual(t.inputSchema.properties.action.enum, ['quote', 'buy', 'set_fee', 'list']);
  const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent.tools.map(x => x.name);
  for (const q of ['buy ai from a jazzcat', 'open my cat\'s market', 'compute market']) assert.equal((await find(q))[0], 'cat_market', q);
  const r = (await mcp({method: 'tools/call', params: {name: 'cat_market', arguments: {action: 'quote', cat: 1, kind: 'image'}}})).result.structuredContent;
  assert.equal(r.payTo, payeeOf(1));
  assert.equal(r.split.appliesTo, 'the fee only');
});

test('cat_market under MCP_ACTIONS=enforce: reads run on a plain connection; anything that prepares a signature or relays one needs the opt-in', async () => {
  const strict = {...env, MCP_ACTIONS: 'enforce'};
  const call = (args, q = '', via = 'direct') => worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: via === 'run_tool' ? {name: 'run_tool', arguments: {name: 'cat_market', arguments: args}} : {name: 'cat_market', arguments: args}})}), strict, {waitUntil() {}}).then(r => r.json());
  const read = await call({action: 'quote', cat: 1, kind: 'image'});
  assert.ok(!read.result.isError, 'an estimate is a read');
  for (const args of [{action: 'set_fee', cat: 7, fee: 10}, {action: 'quote', cat: 1, kind: 'image', prompt: 'a cat', payer: '0x' + '12'.repeat(20)},
    {action: 'list', name: 'gpu-bar', lister: '0x' + '12'.repeat(20), fee: 10}, {action: 'buy', cat: 1, order: 'mo_' + 'ab'.repeat(12), signature: '0x' + '11'.repeat(65)},
    {action: 'quote', market: 'gpu-bar', kind: 'image', prompt: 'x', payer: '0x' + '12'.repeat(20)}]) {
    for (const via of ['direct', 'run_tool']) {
      const r = await call(args, '', via);
      assert.equal(r.result.isError, true, `${via} ${JSON.stringify(args)} is refused without the opt-in`);
      assert.match(r.result.content[0].text, /actions=on/);
    }
  }
  const on = await call({action: 'set_fee', cat: 7, fee: 10}, '?actions=on');
  assert.ok(on.result.structuredContent.sign, 'with the opt-in it prepares the text to sign');
});

test('an order status that can\'t be read says unconfirmed (read it again), never "nothing was charged"', async () => {
  const broken = {...env, QDB: {prepare: () => ({run: async () => { throw Error('D1 down'); }, bind: () => ({first: async () => { throw Error('D1 down'); }, run: async () => { throw Error('D1 down'); }, all: async () => { throw Error('D1 down'); }})})}};
  const order = 'mo_' + 'ab'.repeat(12);
  const r = await worker.fetch(new Request(origin + '/cat/1/v1/media/' + order), broken, {waitUntil() {}});
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.equal(j.error.code, 'unconfirmed');
  assert.equal(j.order, order);
  assert.doesNotMatch(JSON.stringify(j), /Nothing was charged/);
});

test('without its ledger, an order route answers unconfirmed with the order id', async () => {
  const order = 'mo_' + 'cd'.repeat(12);
  const r = await worker.fetch(new Request(origin + '/cat/1/v1/media/' + order), {...env, QDB: undefined}, {waitUntil() {}});
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.deepEqual([j.error.code, j.order], ['unconfirmed', order]);
});

test('the totals are read once per 30 seconds per isolate, and concurrent misses share one read', async () => {
  // a fresh copy of the worker: its memo is cold
  const {default: cold} = await import('./worker.mjs?memo-cold');
  const coldGet = p => cold.fetch(new Request(origin + p), env, {waitUntil() {}});
  burnReads = 0;
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => coldGet('/router/stats')));
  assert.ok(rs.every(r => r.status === 200));
  const bodies = await Promise.all(rs.map(r => r.json()));
  assert.ok(bodies.every(b => b.jazzBurnedByBurnAuction === '1,125,431'));
  assert.equal(burnReads, 1, `${burnReads} burn reads for 5 concurrent cold requests`);
  const again = await coldGet('/router/stats');
  assert.equal(again.status, 200);
  assert.equal(burnReads, 1, 'a read within 30 s is the memo');
  for (const r of [...rs, again]) { const m = /max-age=(\d+)$/.exec(r.headers.get('cache-control')); assert.ok(m && Number(m[1]) <= 30, r.headers.get('cache-control')); }
});
