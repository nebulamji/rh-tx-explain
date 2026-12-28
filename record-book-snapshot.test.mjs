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
const snapshot = (o = {}) => ({v: 1, kind: 'njc-book', at: new Date(clock - 60e3).toISOString(), v1: {logs: v1Logs.map(keep)}, v2: {logs: v2Logs.map(keep), upTo: 126_999_950, upToAt: new Date(clock - 90e3).toISOString()}, ...o});
const kvStub = () => { const m = new Map(); return {get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }}; };
test.beforeEach(() => { clock += 60e3; Date.now = () => clock; rpc = 0; chain(); bookCacheReset(); proxyStateReset?.(); sharedKvForTests(kvStub()); globalThis.caches = {default: {match: async () => undefined, put: async () => {}}}; });
test.afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; indexEnvForTests(null); sharedKvForTests(null); });

test('a fresh, whole snapshot: the book is served with no chain read at all, the same rows as the chain path', async () => {
  indexEnvForTests(env(snapshot()));
  const a = await bookRows(); assert.equal(rpc, 0, 'no head read, no tail read'); assert.equal(a.length, 244); assert.equal(a.partial, undefined);
  assert.equal(a.from, 'index'); assert.equal(a.upTo, 126_999_950, 'the caller can say which block the receipts run through (P3-1)');
  indexEnvForTests(null); bookCacheReset(); clock += 60e3;
  const b = await bookRows(); assert.ok(rpc > 0, 'the chain path reads');
  assert.deepEqual(a.map(r => [r.n, r.seq, r.label, r.recordTx, r.block]), b.map(r => [r.n, r.seq, r.label, r.recordTx, r.block]));
});

test('stale, partial, malformed or absent: the chain path as before', async () => {
  const cases = [snapshot({at: new Date(clock - BOOK_SNAPSHOT_MAX_AGE_MS - 120e3).toISOString()}), snapshot({v2: {logs: [keep(v2Logs[1])], upTo: 126_999_950, upToAt: new Date(clock - 90e3).toISOString()}}),
    snapshot({v1: {logs: v1Logs.slice(1).map(keep)}}), snapshot({v2: {logs: v2Logs.map(keep), upTo: 'x', upToAt: new Date(clock - 90e3).toISOString()}}), snapshot({v1: {logs: [{...keep(v1Logs[0]), topics: ['0x' + '0'.repeat(64)]}, ...v1Logs.slice(1).map(keep)]}}), null];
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

test('review ac61e74 P2-1: a fresh push of a stale book (upToAt a day behind) or one without upToAt is never served without the chain', async () => {
  const fresh = snapshot();
  for (const v2 of [{...fresh.v2, upToAt: new Date(clock - 86400e3).toISOString()}, {logs: fresh.v2.logs, upTo: fresh.v2.upTo}, {...fresh.v2, upToAt: new Date(clock + 3600e3).toISOString()}]) {
    clock += 60e3; bookCacheReset(); rpc = 0; indexEnvForTests(env({...fresh, at: new Date(clock - 30e3).toISOString(), v2}));
    const r = await bookRows(); assert.ok(rpc > 0, JSON.stringify(v2.upToAt ?? 'no upToAt')); assert.equal(r.from, 'chain');
  }
});

test('review ac61e74 P3-3, P3-2: a two-topic log falls back to the chain instead of failing; a newer book already held wins', async () => {
  const two = snapshot(); two.v2.logs = [{...two.v2.logs[0], topics: two.v2.logs[0].topics.slice(0, 2)}, two.v2.logs[1]];
  indexEnvForTests(env(two)); const r = await bookRows(); assert.ok(rpc > 0); assert.equal(r.length, 244, 'the record still has its rows');
  clock += 60e3; bookCacheReset(); rpc = 0; indexEnvForTests(null); await bookRows();   // the chain path: this isolate now holds upTo ~ head
  clock += 60e3; rpc = 0; const old = snapshot(); old.v2 = {logs: [old.v2.logs[0]], upTo: 126_999_000, upToAt: new Date(clock - 90e3).toISOString()};
  indexEnvForTests(env(old));   // a snapshot behind what the isolate holds (upTo 126,999,500 from its chain read)
  const r2 = await bookRows(); assert.ok(rpc > 0, 'the newer copy is kept: the chain tail is read'); assert.equal(r2.from, 'chain');
});

test('a snapshot row past its own upTo is not served', async () => {
  const bad = snapshot(); bad.v2 = {...bad.v2, upTo: 126_999_000};   // row 2 sits at 126,999,900
  indexEnvForTests(env(bad)); await bookRows(); assert.ok(rpc > 0);
});

test('review 25568fa P3-2: a snapshot is skipped when this isolate holds a later receipt than its newest, whatever the two upTo say', async () => {
  const extra = logAt(V2, 3, 126_999_990); v2Logs.push(extra);   // the chain now has row 3
  try {
    indexEnvForTests(null); await bookRows();   // the chain path: this isolate holds rows 1-3 (upTo = head - 500)
    clock += 60e3; rpc = 0; const s = snapshot(); s.v2 = {...s.v2, logs: s.v2.logs.slice(0, 2), upTo: 126_999_999};   // a higher upTo than the isolate's, but only rows 1-2
    indexEnvForTests(env(s)); const r = await bookRows();
    assert.ok(rpc > 0, 'not served from the snapshot'); assert.ok(r.some(x => x.book === V2 && x.seq === 3), 'row 3 does not vanish');
  } finally { v2Logs.pop(); }
});

test('review 25568fa P3-c: a log whose data is too short for its label is not usable', () => {
  const s = {...snapshot(), ageMs: 60e3}; assert.equal(bookSnapshotUsable(s), true, 'the whole one is');
  const short = structuredClone(s); short.v2.logs[0].data = short.v2.logs[0].data.slice(0, 2 + 64 * 6);   // the length word, no label bytes
  assert.equal(bookSnapshotUsable(short), false);
  const odd = structuredClone(s); odd.v2.logs[0].data = odd.v2.logs[0].data + '0'; assert.equal(bookSnapshotUsable(odd), false, 'an odd hex length');
});

test('review ac61e74 P3-1: the source and upTo reach datedRows (and so the record\'s bookRead)', async () => {
  const {datedRows} = await import('./worker.mjs');
  indexEnvForTests(env(snapshot())); const rows = await bookRows();
  const d = await datedRows(rows); assert.equal(d.from, 'index'); assert.equal(d.upTo, 126_999_950);
  const src = (await import('node:fs')).readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /out\.from = all\.from; out\.upTo = all\.upTo; return out; \};/, 'catRows carries them');
  // fast-record 12-28: the record is built as `rec` first (its reputation gets the title's read time), then spread
  assert.match(src, /const rec = catRecord\(\{cat: n, wallet, rows,/, 'the record is built from the rows');
  assert.match(src, /return \{bookRead: \{from: rows\?\.from \?\? null, upTo: rows\?\.upTo \?\? null, datesFetched: rows\?\.datesFetched \?\? null\}, \.\.\.rec,/, 'the record says it');
});

test('index 09daa74\'s rule mirrored: a repeated seq in either book makes a snapshot unusable', () => {
  const s = {...snapshot(), ageMs: 60e3}; assert.equal(bookSnapshotUsable(s), true);
  const r2 = structuredClone(s); r2.v2.logs = [r2.v2.logs[0], r2.v2.logs[0], r2.v2.logs[1]]; assert.equal(bookSnapshotUsable(r2), false, 'v2 seq 1 twice');
  const r1 = structuredClone(s); r1.v1.logs = [...r1.v1.logs, r1.v1.logs[5]]; assert.equal(bookSnapshotUsable(r1), false, 'v1 seq 6 twice');
});

test('the record times its book and its dates apart, and says how many headers it read from the chain', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /timed\('rows', timed\('book', catRows\(n\)\)\.then\(rs => timed\('dates', datedRows\(rs\)\)\)\)/);
  assert.match(src, /bookRead: \{from: rows\?\.from \?\? null, upTo: rows\?\.upTo \?\? null, datesFetched: rows\?\.datesFetched \?\? null\}/);
});
