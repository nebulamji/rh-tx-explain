import test from 'node:test';
import assert from 'node:assert/strict';
import {lastGood, refresh, decorate, blockTimesRpc, FRESH_S, STALE_S, BACKOFF_MS, _reset} from './last-good.mjs';

const T0 = Date.parse('2026-11-26T22:50:00Z');
const kvOf = () => { const m = new Map(), puts = []; return {m, puts, get: async (k) => m.has(k) ? JSON.parse(m.get(k)) : null, put: async (k, v) => { puts.push(k); m.set(k, v); }}; };
const copyAt = (t, extra = {}) => ({schema: 'njc-bandstand/v1', observedAt: new Date(t).toISOString(), block: 123, ...extra});

test('no copy: the reader waits on the replay once, then the copy is served with its own observedAt', async () => {
  _reset(); const kv = kvOf(); let runs = 0;
  const compute = async () => { runs++; return copyAt(T0); };
  const a = await lastGood({kv, name: 'bandstand', compute, now: () => T0 + 1000});
  assert.equal(runs, 1); assert.equal(a.ageSeconds, 1); assert.equal(a.stale, false); assert.equal(a.observedAt, new Date(T0).toISOString());
  assert.deepEqual(kv.puts, ['lastgood:bandstand']);
  const b = await lastGood({kv, name: 'bandstand', compute, now: () => T0 + 60_000});
  assert.equal(runs, 1, 'a fresh copy is served without a replay'); assert.equal(b.ageSeconds, 60);
});

test('an old copy is served at once and refreshed in the background; a failed refresh keeps the copy and backs off', async () => {
  _reset(); const kv = kvOf(); kv.m.set('lastgood:holders', JSON.stringify(copyAt(T0)));
  const bg = []; let runs = 0;
  const failing = async () => { runs++; throw Error('RPC unavailable (HTTP 429)'); };
  const t1 = T0 + (STALE_S + 60) * 1000;
  const a = await lastGood({kv, name: 'holders', compute: failing, waitUntil: p => bg.push(p), now: () => t1});
  assert.equal(a.stale, true); assert.equal(a.ageSeconds, STALE_S + 60); assert.equal(a.block, 123, 'the copy keeps its block');
  await Promise.all(bg); assert.equal(runs, 1);
  await lastGood({kv, name: 'holders', compute: failing, waitUntil: p => bg.push(p), now: () => t1 + 1000});
  await Promise.all(bg); assert.equal(runs, 1, 'no new refresh during the back-off');
  assert.equal(JSON.parse(kv.m.get('lastgood:holders')).observedAt, new Date(T0).toISOString(), 'a failed refresh never overwrites the copy');
  // after the back-off a refresh runs, and a success replaces the copy
  const ok = async () => { runs++; return copyAt(t1 + BACKOFF_MS + 2000); };
  await lastGood({kv, name: 'holders', compute: ok, waitUntil: p => bg.push(p), now: () => t1 + BACKOFF_MS + 1000});
  await Promise.all(bg); assert.equal(runs, 2);
  const c = await lastGood({kv, name: 'holders', compute: ok, now: () => t1 + BACKOFF_MS + 5000});
  assert.equal(c.ageSeconds, 3); assert.equal(c.stale, false);
});

test('a copy younger than FRESH_S starts no refresh; maxAgeS makes the reader wait for a fresh one', async () => {
  _reset(); const kv = kvOf(); kv.m.set('lastgood:burns', JSON.stringify(copyAt(T0)));
  const bg = []; let runs = 0; const compute = async () => { runs++; return copyAt(T0 + 700_000); };
  await lastGood({kv, name: 'burns', compute, waitUntil: p => bg.push(p), now: () => T0 + (FRESH_S - 1) * 1000});
  assert.equal(bg.length, 0); assert.equal(runs, 0);
  const r = await lastGood({kv, name: 'burns', compute, maxAgeS: FRESH_S, now: () => T0 + 700_000});
  assert.equal(runs, 1); assert.equal(r.ageSeconds, 0, 'waited for the replay instead of serving the 700 s copy');
});

test('concurrent refreshes share one replay', async () => {
  _reset(); let runs = 0, release; const gate = new Promise(r => { release = r; });
  const compute = async () => { runs++; await gate; return copyAt(T0); };
  const p = Promise.all([refresh({name: 'x', compute}), refresh({name: 'x', compute}), lastGood({name: 'x', compute, now: () => T0})]);
  release(); const [a, b, c] = await p;
  assert.equal(runs, 1); assert.equal(a.observedAt, b.observedAt); assert.equal(c.stale, false);
});

test('decorate: no observedAt is stale', () => {
  assert.deepEqual(decorate({a: 1}, T0), {a: 1, ageSeconds: null, stale: true});
});

test('block times: memo, then public nodes, then the official node; other calls go to the official node unchanged', async () => {
  const memo = new Map([['0x10', '0x100']]), used = new Map(), seen = {pub: [], off: []};
  const publicBatch = async calls => { seen.pub.push(calls.map(c => c[1][0]));
    return calls.map(([, [h]]) => h === '0x11' ? {number: '0x11', timestamp: '0x111'} : h === '0x12' ? {number: '0x99', timestamp: '0x999'} : null); };
  const officialBatch = async calls => { seen.off.push(calls.map(c => c[0] + ':' + (c[1][0]?.toString?.() || ''))); return calls.map(([m, [h]]) => m === 'eth_getBlockByNumber' ? {number: h, timestamp: '0xabc'} : '0x1'); };
  const rpc = blockTimesRpc({memo, used, publicBatch, officialBatch});
  const r = await rpc(['0x10', '0x11', '0x12', '0x13'].map(h => ['eth_getBlockByNumber', [h, false]]));
  assert.deepEqual(r.map(x => x.timestamp), ['0x100', '0x111', '0xabc', '0xabc'], 'a public answer for the wrong block is refetched from the official node');
  assert.deepEqual(seen.pub, [['0x11', '0x12', '0x13']]);
  assert.deepEqual(seen.off, [['eth_getBlockByNumber:0x12', 'eth_getBlockByNumber:0x13']]);
  assert.deepEqual([...used.keys()], ['0x10', '0x11', '0x12', '0x13']);
  const head = await rpc([['eth_blockNumber', []]]);
  assert.deepEqual(head, ['0x1']); assert.equal(seen.pub.length, 1, 'the head never goes to a public node');
});

test('block times: a public node that hangs or throws falls back to the official node', async () => {
  for (const publicBatch of [() => new Promise(() => {}), async () => { throw Error('down'); }]) {
    const used = new Map(), rpc = blockTimesRpc({memo: new Map(), used, publicBatch, officialBatch: async c => c.map(([, [h]]) => ({number: h, timestamp: '0x5'})), publicTimeoutMs: 20});
    const r = await rpc([['eth_getBlockByNumber', ['0x1', false]]]);
    assert.equal(r[0].timestamp, '0x5'); assert.equal(used.get('0x1'), '0x5');
  }
});
