// 12-02 (quant, index's Book snapshot): /cat/N/record's receipt book from index's signed copy when it is fresh and whole, with
// no chain read; stale, partial, malformed or absent: the chain path as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bookRows, bookCacheReset, sharedKvForTests, indexEnvForTests, proxyStateReset, BOOK_SNAPSHOT_MAX_AGE_MS, bookSnapshotUsable} from './worker.mjs';
globalThis.NJC_RPC_BACKOFF_MS = 0;
const realFetch = globalThis.fetch, realNow = Date.now;
const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
const w = v => BigInt(v).toString(16).padStart(64, '0'), label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
  data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
const v1Logs = Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000)), v2Logs = [logAt(V2, 1, 122_400_000), logAt(V2, 2, 126_999_900)];
const keep = l => ({data: l.data, topics: l.topics, transactionHash: l.transactionHash, blockNumber: l.blockNumber, logIndex: l.logIndex});
let rpc = 0, clock = realNow();
const chain = () => { globalThis.fetch = async (u, init) => { rpc++; return new Response(JSON.stringify(JSON.parse(init.body).map(c => {
  if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + (127_000_000).toString(16)};
  const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock));
  return {jsonrpc: '2.0', id: c.id, result: [...v1Logs, ...v2Logs].filter(l => l.address === f.address && Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b)};
}))); }; };
const env = snap => ({INDEX_PUSH_KEY: 'k'.repeat(32), USAGE: {get: async k => (k === 'index:book' && snap ? JSON.stringify(snap) : null), put: async () => {}}});
const snapshot = (o = {}) => ({v: 1, kind: 'njc-book', at: new Date(clock - 60e3).toISOString(), v1: {logs: v1Logs.map(keep)}, v2: {logs: v2Logs.map(keep), upTo: 126_999_950}, ...o});
const kvStub = () => { const m = new Map(); return {get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }}; };
test.beforeEach(() => { clock += 60e3; Date.now = () => clock; rpc = 0; chain(); bookCacheReset(); proxyStateReset?.(); sharedKvForTests(kvStub()); globalThis.caches = {default: {match: async () => undefined, put: async () => {}}}; });
test.afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; indexEnvForTests(null); sharedKvForTests(null); });

test('a fresh, whole snapshot: the book is served with no chain read at all, the same rows as the chain path', async () => {
  indexEnvForTests(env(snapshot()));
  const a = await bookRows(); assert.equal(rpc, 0, 'no head read, no tail read'); assert.equal(a.length, 244); assert.equal(a.partial, undefined);
  indexEnvForTests(null); bookCacheReset(); clock += 60e3;
  const b = await bookRows(); assert.ok(rpc > 0, 'the chain path reads');
  assert.deepEqual(a.map(r => [r.n, r.seq, r.label, r.recordTx, r.block]), b.map(r => [r.n, r.seq, r.label, r.recordTx, r.block]));
});

test('stale, partial, malformed or absent: the chain path as before', async () => {
  const cases = [snapshot({at: new Date(clock - BOOK_SNAPSHOT_MAX_AGE_MS - 120e3).toISOString()}), snapshot({v2: {logs: [keep(v2Logs[1])], upTo: 126_999_950}}),
    snapshot({v1: {logs: v1Logs.slice(1).map(keep)}}), snapshot({v2: {logs: v2Logs.map(keep), upTo: 'x'}}), snapshot({v1: {logs: [{...keep(v1Logs[0]), topics: ['0x' + '0'.repeat(64)]}, ...v1Logs.slice(1).map(keep)]}}), null];
  for (const [i, s] of cases.entries()) {
    clock += 60e3; bookCacheReset(); rpc = 0; indexEnvForTests(env(s));
    const r = await bookRows(); assert.ok(rpc > 0, 'case ' + i + ' reads the chain'); assert.equal(r.length, 244, 'case ' + i);
  }
});

test('bookSnapshotUsable: the window and the shapes', () => {
  const at = ageMs => ({...snapshot(), ageMs});
  assert.equal(bookSnapshotUsable(at(0)), true); assert.equal(bookSnapshotUsable(at(BOOK_SNAPSHOT_MAX_AGE_MS)), true);
  assert.equal(bookSnapshotUsable(at(BOOK_SNAPSHOT_MAX_AGE_MS + 1)), false); assert.equal(bookSnapshotUsable(at(-1)), false);
  assert.equal(bookSnapshotUsable(null), false); assert.equal(bookSnapshotUsable({ageMs: 0}), false);
});
