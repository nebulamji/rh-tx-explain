// 12-02 (quant): the record's rows are dated from block headers (datedRows). A final block's time never changes, so it is read
// once and kept in the isolate and the shared KV copy; a young one is used but not kept; a wrong answer is never used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {datedRows, blockTimes, blockTimeReset, sharedKvForTests, proxyStateReset, BLOCK_TIME_FINAL_MS, BLOCK_TIME_MAX} from './worker.mjs';
globalThis.NJC_RPC_BACKOFF_MS = 0;
const realFetch = globalThis.fetch;
const kvStub = () => { const m = new Map(), puts = []; return {m, puts, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v, o) => { puts.push({k, o}); m.set(k, v); }}; };
const NOW = Date.now(), OLD = Math.floor((NOW - 3 * 86400e3) / 1000);
const tsOf = b => Math.floor(NOW / 1000) - 10 * 86400 + Math.floor((b - 100_000_000) / 1000);   // in block order, all final
let asked = [], wrong = new Set(), fail = false, young = new Set();
const chain = () => { globalThis.fetch = async (u, init) => { const batch = JSON.parse(init.body); if (fail) throw Error('down');
  return new Response(JSON.stringify(batch.map(c => { const b = Number(BigInt(c.params[0])); asked.push(b);
    const ts = young.has(b) ? Math.floor(NOW / 1000) - 60 : tsOf(b);
    return {jsonrpc: '2.0', id: c.id, result: {number: '0x' + (wrong.has(b) ? b + 1 : b).toString(16), timestamp: '0x' + ts.toString(16)}}; }))); }; };
test.beforeEach(() => { asked = []; wrong = new Set(); fail = false; young = new Set(); blockTimeReset(); proxyStateReset?.(); chain(); });
test.afterEach(() => { globalThis.fetch = realFetch; sharedKvForTests(null); });
const rows = bs => bs.map((b, i) => ({seq: i + 1, block: b}));

test('a final block is read once: the same isolate and a cold one (from the shared copy) read no header again', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  const a = await datedRows(rows([100_000_001, 100_000_002, 100_000_002]));
  assert.deepEqual(asked.sort(), [100_000_001, 100_000_002]); assert.ok(a.every(r => typeof r.at === 'string' && r.at.endsWith('Z')));
  assert.equal(kv.puts.length, 1); assert.equal(kv.puts[0].k, 'cache:blocktimes:v1'); assert.equal(kv.puts[0].o.expirationTtl, 30 * 86400);
  asked = []; const b = await datedRows(rows([100_000_001, 100_000_002])); assert.deepEqual(asked, [], 'this isolate');
  assert.deepEqual(b.map(r => r.at), a.slice(0, 2).map(r => r.at));
  blockTimeReset(); asked = []; const c = await datedRows(rows([100_000_002, 100_000_001]));
  assert.deepEqual(asked, [], 'a cold isolate: the shared copy'); assert.deepEqual(c.map(r => r.at), [a[1].at, a[0].at]);
  asked = []; await datedRows(rows([100_000_003, 100_000_001])); assert.deepEqual(asked, [100_000_003], 'only the new block');
});

test('a block younger than the finality margin is used but not kept; a wrong-numbered or failed answer is not used', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  young.add(200_000_001); wrong.add(200_000_002);
  const r = await datedRows(rows([200_000_001, 200_000_002, 200_000_003]));
  assert.ok(r[0].at && Date.now() - Date.parse(r[0].at) < BLOCK_TIME_FINAL_MS, 'young: dated'); assert.equal(r[1].at, null, 'wrong number: not used');
  assert.ok(r[2].at);
  asked = []; await datedRows(rows([200_000_001, 200_000_002, 200_000_003])); assert.deepEqual(asked.sort(), [200_000_001, 200_000_002], 'young and wrong are asked again; the final one is kept');
  const kept = JSON.parse(kv.m.get('cache:blocktimes:v1')); assert.deepEqual(Object.keys(kept), ['200000003']);
  blockTimeReset(); fail = true; const f = await datedRows(rows([300_000_001])); assert.equal(f[0].at, null, 'a failed read dates nothing'); assert.equal(kv.puts.length, 1, 'and keeps nothing');
});

test('the shared copy keeps the newest BLOCK_TIME_MAX blocks; a malformed shared copy is ignored', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  kv.m.set('cache:blocktimes:v1', JSON.stringify({'x': 'y', '5': 'not a date', '7': '2026-01-01T00:00:00.000Z'}));
  const one = await blockTimes([7, 400_000_000]); assert.equal(one.get(7), '2026-01-01T00:00:00.000Z'); assert.deepEqual(asked, [400_000_000]);
  blockTimeReset(); asked = [];
  const many = Array.from({length: BLOCK_TIME_MAX + 50}, (_, i) => 500_000_000 + i);
  for (let i = 0; i < many.length; i += 120) await datedRows(rows(many.slice(i, i + 120)));
  const kept = Object.keys(JSON.parse(kv.m.get('cache:blocktimes:v1'))).map(Number);
  assert.equal(kept.length, BLOCK_TIME_MAX); assert.equal(Math.min(...kept), many[50], 'the oldest 50 dropped');
});

test('review e631d2e P3-1: a time out of order with its known neighbours is shown but not kept', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  await datedRows(rows([600_000_100, 600_000_300]));   // both kept, in block order
  const realF = globalThis.fetch; globalThis.fetch = async (u, init) => new Response(JSON.stringify(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id,
    result: {number: c.params[0], timestamp: '0x' + (tsOf(600_000_300) + 900).toString(16)}}))));   // block 600_000_200 claims a time after block 600_000_300's
  try {
    const r = await datedRows(rows([600_000_200])); assert.ok(r[0].at, 'still dated for this read');
    assert.ok(!Object.keys(JSON.parse(kv.m.get('cache:blocktimes:v1'))).includes('600000200'), 'not kept');
  } finally { globalThis.fetch = realF; }
});

test('review e631d2e P3-2: a write merges what another isolate kept since this one loaded', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  await datedRows(rows([700_000_001]));
  const other = JSON.parse(kv.m.get('cache:blocktimes:v1')); other['700000500'] = '2026-11-29T00:00:00.000Z'; kv.m.set('cache:blocktimes:v1', JSON.stringify(other));
  await datedRows(rows([700_000_002]));
  assert.deepEqual(Object.keys(JSON.parse(kv.m.get('cache:blocktimes:v1'))).sort(), ['700000001', '700000002', '700000500']);
});

test('datedRows says how many headers it read from the chain: all of them cold, none once kept', async () => {
  const kv = kvStub(); sharedKvForTests(kv);
  const a = await datedRows(rows([900_000_001, 900_000_002, 900_000_003])); assert.equal(a.datesFetched, 3);
  const b = await datedRows(rows([900_000_001, 900_000_002, 900_000_003])); assert.equal(b.datesFetched, 0);
});
