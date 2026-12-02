import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {indexRoute} from './index-snapshots.mjs';
import {feedsRoute} from './feeds.mjs';

const KEY = 'k'.repeat(40);
const kv = () => { const m = new Map(); return {m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }}; };
const sign = (name, body, ts) => createHmac('sha256', KEY).update(`${ts}|${name}|${createHash('sha256').update(body).digest('hex')}`).digest('hex');
const push = (env, obj, now = Date.now()) => {
  const body = JSON.stringify(obj), ts = Math.floor(now / 1000);
  return indexRoute(new Request('https://w/index/airport-prices', {method: 'POST', body, headers: {'x-index-ts': String(ts), 'x-index-sig': sign('airport-prices', body, ts)}}), env);
};
const snap = at => ({v: 1, kind: 'njc-airport-prices', at, chains: {
  base: [{symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', listed: true, lookalike: false, priceUsd: 1669.58, change24h: -2.4, liquidityUsd: 3.1e8, updatedAt: at}],
  bsc: {unavailable: true, why: 'http'}}});

test('dark without INDEX_PUSH_KEY', async () => {
  assert.equal((await feedsRoute(new Request('https://w/feeds/prices'), {USAGE: kv()})).status, 404);
});

test("the box pushes airport-prices signed; GET /feeds/prices serves it with each row's age; an unavailable chain stays so", async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  assert.equal((await feedsRoute(new Request('https://w/feeds/prices'), env)).status, 404, 'not published yet');
  const at = new Date(Date.now() - 60_000).toISOString();
  assert.equal((await push(env, snap(at))).status, 200);
  assert.equal((await push(env, {...snap(at), kind: 'njc-pulse'})).status, 400, 'only the airport-prices kind under that name');
  const r = await feedsRoute(new Request('https://w/feeds/prices'), env);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.chains.base[0].symbol, 'WETH');
  assert.ok(j.chains.base[0].ageMs >= 60_000 && j.chains.base[0].ageMs < 70_000);
  assert.deepEqual(j.chains.bsc, {unavailable: true});
  assert.ok(!/birdeye/i.test(JSON.stringify(j)), 'no vendor name');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal((await feedsRoute(new Request('https://w/feeds/other'), env)).status, 404);
  assert.equal((await feedsRoute(new Request('https://w/feeds/prices', {method: 'POST'}), env)).status, 405);
});
