import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {manualCityRound, withCityRoundLease} from './city-manual.mjs';

test('manual City round is dark, authenticated, expiring and single-use under concurrency', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = {prepare: (query, args = []) => ({
    bind: (...values) => db.prepare(query, values),
    run: async () => ({changes: sqlite.prepare(query).run(...args).changes}),
  })};
  const secret = 'test fixture';
  const env = {CITY_ROUND_MANUAL: 'on', CITY_ROUND_MANUAL_SECRET: secret, QDB: db};
  const now = 1796057085000;
  const nonce = 'ab'.repeat(16);
  const signed = (at, key = secret) => {
    const mac = createHmac('sha256', key).update(`POST\n/internal/city/round\n${at}\n${nonce}`).digest('hex');
    return request(`${at}.${nonce}.${mac}`);
  };
  const request = proof => new Request('https://city.example/internal/city/round', {method: 'POST', headers: {'x-city-round': proof}});
  let runs = 0;
  const run = async () => ({took: [], enrolled: ++runs});
  assert.equal((await manualCityRound(signed(now), {}, run, now)).status, 404);
  assert.equal((await manualCityRound(signed(now, 'bad key'), env, run, now)).status, 401);
  assert.equal((await manualCityRound(signed(now - 60_001), env, run, now)).status, 401);
  assert.equal(runs, 0);
  const calls = await Promise.all([manualCityRound(signed(now), env, run, now), manualCityRound(signed(now), env, run, now)]);
  assert.deepEqual(calls.map(r => r.status).sort(), [200, 409]);
  assert.equal(calls[0].headers.get('cache-control'), 'private, no-store');
  assert.equal((await calls.find(r => r.status === 200).json()).round.enrolled, 1);
  assert.equal(runs, 1);
});

test('manual and scheduled paths share one City round lease', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = {prepare: (query, args = []) => ({
    bind: (...values) => db.prepare(query, values),
    run: async () => ({changes: sqlite.prepare(query).run(...args).changes}),
  })};
  const env = {CITY_ROUND_MANUAL: 'on', QDB: db};
  let end;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const first = withCityRoundLease(env, () => {
    entered();
    return new Promise(resolve => { end = resolve; });
  });
  await started;
  assert.equal(await withCityRoundLease(env, () => assert.fail('second round ran')), null);
  end('first');
  assert.equal(await first, 'first');
  assert.equal(await withCityRoundLease(env, async () => 'after'), 'after');
});
