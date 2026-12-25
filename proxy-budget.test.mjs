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
    assert.deepEqual(a.partial, ['receipt book v1 (rows 1-242)'], 'a short v1 answer is marked partial (shell 08dc1ae P2)');
    assert.ok(!edge.has('https://shared.cache/book:v1'), 'and never kept at the edge');
    v1Short = false;
    const b = await bookRows();
    assert.equal(b.filter(r => r.book === V1).length, 242, 'the next read gets the whole v1, and keeps it');
    assert.ok(edge.has('https://shared.cache/book:v1'));
    // A v2 gap (the node skipped row 2 this time): v2 is read again from its first block, never kept with a hole.
    bookCacheReset(); edge.delete('https://shared.cache/book:v2'); v2Drop = 2;
    const c = await bookRows();
    assert.deepEqual(c.partial, ['receipt book v2 (a gap)'], 'a v2 gap the re-read did not close is marked partial');
    assert.ok(!edge.has('https://shared.cache/book:v2'), 'and never kept');
    v2Drop = 0;
    const d = await bookRows();
    assert.deepEqual(d.filter(r => r.book === V2).map(r => r.seq), [1, 2, 3], 'the gap closes on the next read');
    // Copies: one caller writing onto its rows doesn't reach another's.
    const [e1, e2] = await Promise.all([bookRows(), bookRows()]);
    e1[0].hash = 'x'; assert.equal(e2[0].hash, undefined);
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

test('one gate for every module: income, poison, tba and title-refresh reads skip a resting proxy and go to their other node', {skip: 'laptop 12-03: the read proxy is disabled at its host, so no module list sends to it; restore this test when the proxy returns'}, async () => {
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
  const edge = new Map(), hadCaches = 'caches' in globalThis;
  globalThis.caches = {default: {match: async r => (edge.has(r.url) ? new Response(edge.get(r.url)) : undefined), put: async (r, res) => { edge.set(r.url, await res.text()); }}};
  try {
    await bookRows();   // a whole read: v1 and v2 kept in memory and at the edge
    // A cold isolate whose v1 edge copy expired (7 days) while v2's is fresh: v1 is read in this request, v2 comes from
    // the edge, and its new blocks show row 4 without row 3: a gap that re-reads v2 in the same request.
    bookCacheReset(); edge.delete('https://shared.cache/book:v1');
    head += 2000; v2.push(logAt(V2, 4, head - 100));
    assert.deepEqual((await bookRows()).partial, ['receipt book v2 (a gap)'], 'the gap is marked, and v1 is whole (not "v1 unread")');
    v2.push(logAt(V2, 3, head - 50));
    bookCacheReset(); edge.delete('https://shared.cache/book:v1');
    const rows = await bookRows();
    assert.equal(rows.filter(r => r.book === V1).length, 242, 'rows 1-242 survive the gap re-read');
    assert.deepEqual(rows.filter(r => r.book === V2).map(r => r.seq), [1, 2, 3, 4]);
  } finally { if (!hadCaches) delete globalThis.caches; }
});

test('review 08dc1ae: a short rest is waited out, not refused; a 4xx neither rests nor resets; the gated fetcher counts a batch; poison never splits over a refusal', {skip: 'laptop 12-03: the read proxy is disabled at its host, so no module list sends to it; restore this test when the proxy returns'}, async () => {
  const {proxyFetch, gated, proxyBusy} = await import('./read-proxy.mjs');
  // a rest with less than the allowed wait left: waited out, then sent
  globalThis.fetch = async (u, init) => ok(init.body);
  proxyBusy();   // 10 s rest
  const t0 = Date.now();
  await assert.rejects(proxyFetch(READ_PROXY, {method: 'POST', body: '[]'}, {maxWaitMs: 2000}), /resting/, 'a 10 s rest is more than a 2 s wait: refused');
  proxyStateReset();
  const saved = {...PROXY_BUDGET}; Object.assign(PROXY_BUDGET, {coolMs: 300});
  try {
    proxyBusy();   // 0.3 s rest
    const r = await proxyFetch(READ_PROXY, {method: 'POST', body: JSON.stringify([{jsonrpc: '2.0', id: 0, method: 'eth_blockNumber', params: []}])}, {maxWaitMs: 2000});
    assert.equal(r.status, 200); assert.ok(Date.now() - t0 >= 250, 'it waited the rest out');
  } finally { Object.assign(PROXY_BUDGET, saved); }
  // a 4xx: no rest, and the doubling isn't reset
  proxyStateReset(); proxyBusy(); proxyStateReset();
  globalThis.fetch = async () => new Response('bad', {status: 400});
  await proxyFetch(READ_PROXY, {method: 'POST', body: '[]'});
  assert.equal(proxyStats().coolUntil, 0, 'a 400 does not put the proxy to rest');
  // the gated fetcher counts the batch's calls and passes other URLs through untouched
  proxyStateReset(); Object.assign(PROXY_BUDGET, {burst: 3});
  try {
    let hits = 0; const f = gated(async (u, init) => { hits++; return ok(init.body); });
    const body = JSON.stringify(Array.from({length: 3}, (_, id) => ({jsonrpc: '2.0', id, method: 'eth_blockNumber', params: []})));
    await f(READ_PROXY, {method: 'POST', body});
    assert.ok(proxyStats().tokens < 1, 'the batch of 3 used the burst of 3');
    await f(OFF, {method: 'POST', body}); assert.equal(hits, 2);
  } finally { Object.assign(PROXY_BUDGET, saved); }
  // poison: a refusal never splits a batch into single calls
  proxyStateReset(); proxyBusy(); Object.assign(PROXY_BUDGET, {coolMs: 60_000}); proxyBusy();
  const {readChain} = await import('./poison.mjs').then(m => ({readChain: m.readChain ?? null}));
  if (readChain) {
    let sent = 0; globalThis.fetch = async u => { sent++; return busy(); };
    globalThis.NJC_RPC_BACKOFF_MS = 1;
    await assert.rejects(readChain(Array.from({length: 8}, () => ['eth_blockNumber', []])), /nothing was charged/);
    assert.ok(sent <= 3, `${sent} requests (a split would send many more)`);
    delete globalThis.NJC_RPC_BACKOFF_MS;
  }
  Object.assign(PROXY_BUDGET, saved);
});

test('shell 08dc1ae P2: a partial book never publishes a head (/book.json 503), and a Cat record over it is marked partial (a paid read releases payment)', async () => {
  const worker = (await import('./worker.mjs')).default;
  const {incompleteRead} = await import('./paid-complete.mjs');
  globalThis.fetch = async (u, init) => {
    const b = String(init?.body || '');
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('{}', {status: 404});
    const one = c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_blockNumber' ? '0x' + (127_000_000).toString(16) : c.method === 'eth_getLogs' ? [] : '0x' + '0'.repeat(63) + '1'});
    const j = JSON.parse(b); return new Response(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)));
  };
  const hadCaches = 'caches' in globalThis; globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
  try {
    const r = await worker.fetch(new Request('https://x.test/book.json'), {}, {waitUntil: () => {}});
    assert.equal(r.status, 503); assert.match((await r.json()).error, /did not come back whole/);
    const rows = await bookRows();
    assert.ok(rows.partial?.length, 'an empty v1 answer is partial');
    assert.ok(incompleteRead({partial: rows.partial}), 'and incomplete for a paid read');
  } finally { if (!hadCaches) delete globalThis.caches; }
});

test('shell b414c5e P3-3: the newest-rows read failing while an older v2 is held serves the held rows marked partial', async () => {
  const RECORDED = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', V1 = '0x1fa93616bf71263559faf09ced9ba77574555213', V2 = '0x9a0ddf018d9b00bafb570984ae7aa4875e019faa';
  const w = v => BigInt(v).toString(16).padStart(64, '0');
  const label = 'Cat #1 · test', hex = Buffer.from(label).toString('hex');
  const logAt = (book, seq, block) => ({address: book, topics: [RECORDED, '0x' + w(seq), '0x' + w('0x' + '11'.repeat(20)), '0x' + w('0x' + '22'.repeat(20))],
    data: '0x' + w(1_000_000) + w(4663) + w('0x' + 'aa'.repeat(32)) + w('0x' + 'bb'.repeat(32)) + w(160) + w(label.length) + hex.padEnd(64, '0'), transactionHash: '0x' + w(seq * 1000 + block), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
  const head = 127_000_000, chainLogs = [...Array.from({length: 242}, (_, i) => logAt(V1, i + 1, 116_400_000 + i * 1000)), logAt(V2, 1, 122_400_000), logAt(V2, 2, 126_999_900)];
  let v2Fails = false;
  globalThis.fetch = async (u, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(body.map(c => {
      if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + head.toString(16)};
      const f = c.params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock));
      if (v2Fails && f.address === V2) return {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted'}};   // a revert is the call's own answer (null); any other error throws
      return {jsonrpc: '2.0', id: c.id, result: chainLogs.filter(l => l.address === f.address && Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b)};
    })));
  };
  const hadCaches = 'caches' in globalThis; globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
  try {
    const whole = await bookRows();
    assert.equal(whole.length, 244); assert.equal(whole.partial, undefined, 'the first read is whole');
    v2Fails = true;
    const held = await bookRows();
    assert.equal(held.length, 244, 'the held rows are still served');
    assert.ok(held.partial?.some(m => /newest/.test(m)), `marked partial: ${JSON.stringify(held.partial)}`);
  } finally { if (!hadCaches) delete globalThis.caches; }
});
