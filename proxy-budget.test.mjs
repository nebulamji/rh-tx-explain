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
  const v1All = Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000));
  const chainLogs = [...v1All, logAt(V2, 1, 122_400_000), logAt(V2, 2, 126_999_900)];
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
    assert.deepEqual(first.map(r => r.n), [...Array.from({length: 242}, (_, i) => i + 1), 243, 244]);
    assert.ok(queries.some(q => q.address === V1), 'v1 read the first time');
    queries.length = 0; head += 1000; chainLogs.push(logAt(V2, 3, head - 10));
    const second = await bookRows();
    assert.deepEqual(second.map(r => r.n).slice(240), [241, 242, 243, 244, 245], 'the new row, no duplicates from the re-read margin'); assert.equal(second.length, 245);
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

// Review 0ccc51a: completeness, a stale in-flight read, copies per caller, a batch over the burst.
test('the receipt book: a short v1 answer is used but never kept; a v2 gap reads v2 again from the start; callers get copies; a stale in-flight read is replaced', async () => {
  const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
  const w = v => BigInt(v).toString(16).padStart(64, '0'), label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
  const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
    data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
  const head = 127_000_000, v1All = Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000));
  let v1Short = true, v2Drop = 0, hang = false;
  const v2 = [logAt(V2, 1, 122_400_000), logAt(V2, 2, 124_000_000), logAt(V2, 3, 126_999_000)];
  globalThis.fetch = async (u, init) => {
    if (hang) return new Promise(() => {});
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(body.map(c => {
      if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + head.toString(16)};
      const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock)), inR = l => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b;
      if (f.address === V1) return {jsonrpc: '2.0', id: c.id, result: (v1Short ? v1All.slice(0, 10) : v1All).filter(inR)};
      return {jsonrpc: '2.0', id: c.id, result: v2.filter(l => inR(l) && !(v2Drop && parseInt(l.topics[1], 16) === v2Drop))};
    })));
  };
  const edge = new Map(), hadCaches = 'caches' in globalThis;
  globalThis.caches = {default: {match: async r => (edge.has(r.url) ? new Response(edge.get(r.url)) : undefined), put: async (r, res) => { edge.set(r.url, await res.text()); }}};
  try {
    const a = await bookRows();
    assert.equal(a.filter(r => r.book === V1).length, 10, 'the short v1 answer is served');
    assert.ok(!edge.has('https://book.cache/v1'), 'but never kept at the edge');
    v1Short = false;
    const b = await bookRows();
    assert.equal(b.filter(r => r.book === V1).length, 242, 'the next read gets the whole v1, and keeps it');
    assert.ok(edge.has('https://book.cache/v1'));
    // A v2 gap (the node skipped row 2 this time): v2 is read again from its first block, never kept with a hole.
    bookCacheReset(); edge.delete('https://book.cache/v2'); v2Drop = 2;
    const c = await bookRows();
    assert.ok(!edge.has('https://book.cache/v2'), 'a v2 with a gap is never kept');
    v2Drop = 0;
    const d = await bookRows();
    assert.deepEqual(d.filter(r => r.book === V2).map(r => r.seq), [1, 2, 3], 'the gap closes on the next read');
    // Copies: one caller writing onto its rows doesn't reach another's.
    const [e1, e2] = await Promise.all([bookRows(), bookRows()]);
    e1[0].hash = 'x'; assert.equal(e2[0].hash, undefined);
    void c;
    // A read that never settles (its request cancelled) is replaced after BOOK_INFLIGHT_MAX_MS.
    bookCacheReset(); hang = true;
    const stuck = bookRows(); void stuck.catch(() => {});
    hang = false;
    const realNow = Date.now; Date.now = () => realNow() + 30_000;
    try { const f = await bookRows(); assert.ok(f.length >= 245, 'a fresh read answered'); } finally { Date.now = realNow; }
  } finally { if (!hadCaches) delete globalThis.caches; }
});

test('a batch bigger than the proxy burst still reaches the proxy when the official refuses', async () => {
  let proxyCalls = 0;
  globalThis.fetch = async (u, init) => (u === READ_PROXY ? (proxyCalls++, ok(init.body)) : busy());
  const calls = Array.from({length: 60}, () => ['eth_blockNumber', []]);
  const out = await rpcBatchRaw(calls, [OFF, READ_PROXY]);
  assert.equal(out.length, 60); assert.equal(proxyCalls, 1);
});

test('one gate for every module: income, poison, tba and title-refresh reads skip a resting proxy and go to their other node', async () => {
  const {proxyFetch} = await import('./read-proxy.mjs');
  const {rpc: incomeRpc} = await import('./income.mjs');
  let proxy = 0, off = 0;
  // the official refuses its first try each read, so each read's second try would be the proxy
  globalThis.fetch = async (u, init) => (u === READ_PROXY ? (proxy++, busy()) : (off++ % 2 === 0 ? busy() : ok(init.body)));
  globalThis.NJC_RPC_BACKOFF_MS = 1;
  try {
    // the first busy answer puts the proxy to rest; the read still answers from the official node
    assert.deepEqual(await incomeRpc([['eth_blockNumber', []]]), ['0x10']);
    assert.equal(proxy, 1, 'the proxy was tried once and answered busy');
    const before = proxy;
    for (let i = 0; i < 5; i++) await incomeRpc([['eth_blockNumber', []]]);
    assert.equal(proxy, before, 'while it rests no module reaches it');
    assert.ok(proxyStats().coolUntil > Date.now());
    await assert.rejects(proxyFetch(READ_PROXY, {method: 'POST', body: '[]'}), /resting/);
    globalThis.fetch = async (u, init) => ok(init.body);
    assert.equal((await proxyFetch(OFF, {method: 'POST', body: JSON.stringify([{jsonrpc: '2.0', id: 0, method: 'eth_blockNumber', params: []}])})).status, 200, 'other URLs pass straight through');
  } finally { delete globalThis.NJC_RPC_BACKOFF_MS; }
});

test('review 997f30e P2-A: a v2 gap re-read in the same request as a v1 read keeps rows 1-242', async () => {
  const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
  const w = v => BigInt(v).toString(16).padStart(64, '0'), label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
  const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
    data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
  let head = 127_000_000;
  const v1All = Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000));
  const v2 = [logAt(V2, 1, 122_400_000), logAt(V2, 2, 124_000_000)];
  let hideV1 = false;
  globalThis.fetch = async (u, init) => new Response(JSON.stringify(JSON.parse(init.body).map(c => {
    if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + head.toString(16)};
    const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock)), inR = l => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b;
    return {jsonrpc: '2.0', id: c.id, result: (f.address === V1 ? (hideV1 ? [] : v1All) : v2).filter(inR)};
  })));
  const hadCaches = 'caches' in globalThis; globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
  try {
    // A cold isolate whose v1 edge copy expired: the warm read gets a short v1 (never kept) and keeps v2 (1, 2).
    bookCacheReset(); hideV1 = true; await bookRows(); hideV1 = false;
    // Next read: v1 is read in this request, and v2's new blocks show row 4 without row 3, a gap that re-reads v2.
    head += 2000; v2.push(logAt(V2, 4, head - 100));
    const rows = await bookRows();
    assert.equal(rows.filter(r => r.book === V1).length, 242, 'rows 1-242 survive the gap re-read');
    assert.deepEqual(rows.filter(r => r.book === V2).map(r => r.seq), [1, 2, 4], 'the gap is served, never kept');
  } finally { if (!hadCaches) delete globalThis.caches; }
});
