// laptop 12-01 11:35 AM ET (quant): one per-isolate read budget for the read proxy in rpcBatchRaw, waits not refusals;
// and the receipt book read incrementally (rows were the record's slowest source, and the one that timed out).
import test from 'node:test';
import assert from 'node:assert/strict';
import {READ_PROXY, PROXY_BUDGET, RPC_BUDGET, rpcBatchRaw, proxyStateReset, proxyStats, bookRows, bookCacheReset} from './worker.mjs';
const OFF = 'https://rpc.mainnet.chain.robinhood.com', realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; proxyStateReset(); bookCacheReset(); });
const ok = body => new Response(JSON.stringify(JSON.parse(body).map(c => ({jsonrpc: '2.0', id: c.id, result: '0x10'}))));
const busy = () => new Response('{"error":"upstream busy"}', {status: 429});

test('the official refusing: a batch reaches the proxy once and gets its answer', async () => {
  const hits = {off: 0, proxy: 0};
  globalThis.fetch = async (u, init) => (u === READ_PROXY ? (hits.proxy++, ok(init.body)) : (hits.off++, busy()));
  assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]], [OFF, READ_PROXY]), ['0x10']);
  assert.equal(hits.proxy, 1);
});

test('the proxy busy too: one proxy attempt per batch, then a cool-off in which no batch tries it', async () => {
  const saved = {...RPC_BUDGET}; RPC_BUDGET.ms = 2500;
  const hits = {off: 0, proxy: 0};
  globalThis.fetch = async u => (u === READ_PROXY ? (hits.proxy++, busy()) : (hits.off++, busy()));
  try {
    await assert.rejects(rpcBatchRaw([['eth_blockNumber', []]], [OFF, READ_PROXY]), /RPC unavailable|RPC call failed/);
    assert.equal(hits.proxy, 1, 'was up to 4 a batch');
    await assert.rejects(rpcBatchRaw([['eth_blockNumber', []]], [OFF, READ_PROXY]));
    assert.equal(hits.proxy, 1, 'cooling off: the second batch never reached it');
    assert.ok(proxyStats().coolUntil > Date.now() && proxyStats().skipped >= 1);
  } finally { Object.assign(RPC_BUDGET, saved); }
});

test('the budget: many reads at once with the official refusing reach the proxy at its rate, waiting their turn; a proxy-only list is never skipped', async () => {
  const saved = {...PROXY_BUDGET}; Object.assign(PROXY_BUDGET, {rate: 20, burst: 10}); proxyStateReset();
  const sent = [];
  globalThis.fetch = async (u, init) => (u === READ_PROXY ? (sent.push({at: Date.now(), n: JSON.parse(init.body).length}), ok(init.body)) : busy());
  try {
    const t0 = Date.now();
    const out = await Promise.all(Array.from({length: 12}, () => rpcBatchRaw([['eth_blockNumber', []], ['eth_chainId', []]], [OFF, READ_PROXY]).catch(e => e)));
    const secs = (Date.now() - t0) / 1000, total = sent.reduce((a, x) => a + x.n, 0);
    assert.ok(out.every(x => Array.isArray(x)), 'every read answered (they waited, none was refused)');
    assert.ok(total <= PROXY_BUDGET.burst + PROXY_BUDGET.rate * secs + 2, `${total} calls in ${secs}s within ${PROXY_BUDGET.burst} + ${PROXY_BUDGET.rate}/s`);
    assert.ok(proxyStats().waitedMs > 0, 'some waited');
    proxyStateReset(); Object.assign(PROXY_BUDGET, {rate: 0.001, burst: 1});
    assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []], ['eth_chainId', []]], [READ_PROXY]), ['0x10', '0x10'], 'a proxy-only list still reads (nothing else to fall back to)');
  } finally { Object.assign(PROXY_BUDGET, saved); }
});

test('the receipt book: v1 (closed) is read once; v2 only from its last block (minus a re-read margin) on; duplicates dropped; the edge copy serves a cold isolate', async () => {
  const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
  const w = v => BigInt(v).toString(16).padStart(64, '0');
  const label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
  const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
    data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
  let head = 127_000_000;
  const chainLogs = [logAt(V1, 1, 116_400_000), logAt(V1, 2, 117_000_000), logAt(V2, 1, 122_400_000), logAt(V2, 2, 126_999_900)];
  const queries = [];
  globalThis.fetch = async (u, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(body.map(c => {
      if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + head.toString(16)};
      const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock));
      queries.push({address: f.address, a, b});
      return {jsonrpc: '2.0', id: c.id, result: chainLogs.filter(l => l.address === f.address && Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b)};
    })));
  };
  const edge = new Map(), hadCaches = 'caches' in globalThis;
  globalThis.caches = {default: {match: async r => (edge.has(r.url) ? new Response(edge.get(r.url)) : undefined), put: async (r, res) => { edge.set(r.url, await res.text()); }}};
  try {
    const first = await bookRows();
    assert.deepEqual(first.map(r => r.n), [1, 2, 243, 244]);
    assert.ok(queries.some(q => q.address === V1), 'v1 read the first time');
    queries.length = 0; head += 1000; chainLogs.push(logAt(V2, 3, head - 10));
    const second = await bookRows();
    assert.deepEqual(second.map(r => r.n), [1, 2, 243, 244, 245], 'the new row, no duplicates from the re-read margin');
    assert.ok(!queries.some(q => q.address === V1), 'v1 never read again');
    assert.ok(queries.every(q => q.address === V2 && q.b - q.a < 2000), `v2 read only from near its last block: ${JSON.stringify(queries)}`);
    // A cold isolate: memory gone, the edge copy (v1 kept, v2 written on the first read) serves it.
    bookCacheReset(); queries.length = 0;
    const cold = await bookRows();
    assert.ok(!queries.some(q => q.address === V1), 'the edge copy of v1 serves a cold isolate');
    assert.ok(cold.map(r => r.n).includes(245));
  } finally { if (hadCaches) {} else delete globalThis.caches; }
});

test('a proxy answer that is an error (not busy) is still tried once per batch', async () => {
  const saved = {...RPC_BUDGET}; RPC_BUDGET.ms = 2500;
  let proxy = 0;
  globalThis.fetch = async (u, init) => (u === READ_PROXY ? (proxy++, new Response(JSON.stringify(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id, error: {code: -32000, message: 'header not found'}}))))) : busy());
  try { await assert.rejects(rpcBatchRaw([['eth_blockNumber', []]], [OFF, READ_PROXY])); assert.equal(proxy, 1); }
  finally { Object.assign(RPC_BUDGET, saved); }
});
