import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CityLive, cityLiveSwitch} from './city-live.mjs';

function fixture() {
  const local = new DatabaseSync(':memory:'), source = new DatabaseSync(':memory:');
  source.exec('CREATE TABLE njc_callouts(n INTEGER PRIMARY KEY, cat INTEGER, received_at INTEGER, hash TEXT, note TEXT)');
  const sql = {exec(statement, ...args) {
    const steps = statement.trim().split(';').filter(s => s.trim());
    if (steps.length > 1) return local.exec(statement);
    const result = local.prepare(statement).all(...args);
    return {one: () => result[0], toArray: () => result};
  }};
  const storage = {sql, transactionSync(fn) {
    local.exec('BEGIN');
    try { const result = fn(); local.exec('COMMIT'); return result; }
    catch (error) { local.exec('ROLLBACK'); throw error; }
  }};
  const env = {QDB: {prepare(statement) {
    return {bind: (...args) => ({all: async () => ({results: source.prepare(statement).all(...args)}),
      first: async () => source.prepare(statement).get(...args)})};
  }}};
  const ctx = {storage, getWebSockets: () => []};
  const start = () => new CityLive(ctx, env);
  return {start, on: active => local.prepare('UPDATE control SET enabled=?').run(Number(active)),
    call: (n, cat, at) => source.prepare('INSERT INTO njc_callouts VALUES (?,?,?,?,?)').run(n, cat, at, '0x' + 'a'.repeat(64), 'omitted')};
}

test('park survives a restart and a delayed call, retains the exact call, and only a newer call moves it', async () => {
  const f = fixture(), first = f.start();
  f.on(true);
  const park = {cat: 42, place: 'bank', version: 0, until: 2000};
  assert.equal(first.park(park, 1000).status, 200);
  assert.equal(first.park(park, 1001).status, 409);
  f.call(1, 42, 999);
  const second = f.start();
  await second.pull();
  assert.deepEqual({...second.place(42)}, {cat: 42, place: 'bank', moved: 1000, move: 'park-1', call: 1, callAt: 999, version: 2});
  assert.deepEqual(await (await second.receipt('call-1')).json(), {cat: 42, at: 999, hash: '0x' + 'a'.repeat(64), id: 'call-1', place: 'call-book'});
  await second.pull();
  assert.equal(second.clock().seq, 2);
  f.call(2, 42, 1050);
  await second.pull();
  assert.deepEqual({...second.place(42)}, {cat: 42, place: 'call-book', moved: 1050, move: 'call-2', call: 2, callAt: 1050, version: 3});
  assert.equal((await second.receipt('park-1')).status, 200);
});

test('off state refuses a receipt and leaves the source cursor alone', async () => {
  const f = fixture(), state = f.start();
  f.call(1, 1, 1000);
  f.on(false);
  assert.equal((await state.fetch(new Request('https://city-live.local/receipt/call-1'))).status, 404);
  await state.pull();
  assert.equal(state.clock().source, 0);
});

test('the operator switch requires its own credential and forwards only the fixed command', async () => {
  const token = 'local-switch-fixture-'.padEnd(32, '0');
  const routed = [];
  const env = {CITY_LIVE_CONTROL: token, CITY_LIVE: {idFromName: name => name,
    get: () => ({fetch: async (url, init) => { routed.push([url, init.method]); return Response.json({open: false}); }})}};
  const request = (credential, action = 'stop') => new Request('https://city.example/_city-live/' + action, {method: 'POST',
    headers: {authorization: 'Bearer ' + credential}});
  assert.equal((await cityLiveSwitch(request(token), {})).status, 404);
  assert.equal((await cityLiveSwitch(request(token.slice(1) + 'x'), env)).status, 403);
  assert.equal((await cityLiveSwitch(request(token, 'wake'), env)).status, 404);
  assert.equal((await cityLiveSwitch(request(token), env)).status, 200);
  assert.deepEqual(routed, [['https://city-live.local/stop', 'POST']]);
});
