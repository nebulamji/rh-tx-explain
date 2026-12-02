// 12-02 (quant): /cat/N/record took 14-31 s cold. caches.default does nothing on *.workers.dev, so the receipt book's edge
// copy never served a cold isolate, and every record read waited ~11 s on the site's title. Both are now shared through KV.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bookRows, bookCacheReset, sharedKvForTests, titleCacheReset, TITLE_FRESH_MS, proxyStateReset} from './worker.mjs';
const realFetch = globalThis.fetch, realNow = Date.now;
const kvStub = () => { const m = new Map(), puts = []; return {m, puts, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v, o) => { puts.push({k, o}); m.set(k, v); }}; };
test.afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; sharedKvForTests(null); bookCacheReset(); titleCacheReset(); proxyStateReset(); });

test('the receipt book: a cold isolate is served from the shared KV copy, with no chain read for v1', async () => {
  const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
  const w = v => BigInt(v).toString(16).padStart(64, '0'), label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
  const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
    data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
  const chainLogs = [...Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000)), logAt(V2, 1, 122_400_000), logAt(V2, 2, 126_999_900)], queries = [];
  globalThis.fetch = async (u, init) => new Response(JSON.stringify(JSON.parse(init.body).map(c => {
    if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + (127_000_000).toString(16)};
    const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock)); queries.push(f.address);
    return {jsonrpc: '2.0', id: c.id, result: chainLogs.filter(l => l.address === f.address && Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b)};
  })));
  const hadCaches = 'caches' in globalThis; globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};   // workers.dev: the edge cache keeps nothing
  const kv = kvStub(); sharedKvForTests(kv);
  try {
    assert.equal((await bookRows()).length, 244);
    assert.ok(kv.m.has('cache:book:v1') && kv.m.has('cache:book:v2'), 'both copies shared');
    assert.equal(kv.puts.find(p => p.k === 'cache:book:v1').o.expirationTtl, 7 * 86400);
    bookCacheReset(); queries.length = 0;   // a cold isolate
    const cold = await bookRows();
    assert.equal(cold.length, 244); assert.ok(!queries.includes(V1), 'v1 never read again from the chain'); assert.equal(cold.partial, undefined);
  } finally { if (!hadCaches) delete globalThis.caches; }
});

test('the title: one site read serves every isolate for 2 minutes; then it is read again; a failed read is never kept', async () => {
  let reads = 0, fail = false;
  globalThis.fetch = async u => { if (String(u).includes('/api/public/title')) { reads++; return fail ? new Response('{}', {status: 503}) : Response.json({data: {owner: '0x' + '0c'.repeat(20), n: reads}}); } return new Response('{}', {status: 404}); };
  const kv = kvStub(); sharedKvForTests(kv);
  const worker = (await import('./worker.mjs'));
  const title = n => worker.siteTitleForTests(n);
  let t = 1_800_000_000_000; Date.now = () => t;
  assert.equal((await title(7)).data.n, 1);
  titleCacheReset();   // another isolate
  assert.equal((await title(7)).data.n, 1, 'the shared copy'); assert.equal(reads, 1);
  t += TITLE_FRESH_MS + 1; titleCacheReset();
  assert.equal((await title(7)).data.n, 2, 'read again after 2 minutes'); assert.equal(reads, 2);
  fail = true; t += TITLE_FRESH_MS + 1; titleCacheReset();
  assert.equal(await title(7), null); const before = kv.m.get('cache:title:7');
  t += 1; titleCacheReset(); await title(7); assert.equal(reads, 4, 'a failure is not kept: the next read tries again'); assert.equal(kv.m.get('cache:title:7'), before);
  // a shared copy from the future (a skewed clock) is not trusted
  kv.m.set('cache:title:8', JSON.stringify({at: t + 60_000, data: {n: 99}})); fail = false;
  assert.notEqual((await title(8)).data.n, 99);
});
