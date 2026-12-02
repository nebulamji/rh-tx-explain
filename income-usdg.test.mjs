// income.mjs with the indexer's USDG snapshot (index usdgOf, kind njc-usdg): used only when listed, complete, fresh and covering
// the window; then USDG is read on chain only after its block, and the result equals the chain-only read of the same data.
import test from 'node:test';
import assert from 'node:assert/strict';
const TBA = '1479be07e26976fd712db34f7bc1b8ac523f806e', HOLDER = '7a'.repeat(20), OUT = '3c'.repeat(20), USDG = '5fc5360d0400a0fd4f2af552add042d716f1d168';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', w = n => BigInt(n).toString(16).padStart(64, '0'), word = a => a.padStart(64, '0');
const LATEST = 100_000_000, B1 = 95_000_000, B2 = 95_000_001;
const logs = [{address: '0x' + USDG, topics: [TRANSFER, '0x' + word(HOLDER), '0x' + word(TBA)], data: '0x' + w(5_000_000), transactionHash: '0x' + 'a1'.repeat(32), blockNumber: '0x' + B1.toString(16)},
  {address: '0x' + USDG, topics: [TRANSFER, '0x' + word(OUT), '0x' + word(TBA)], data: '0x' + w(2_000_000), transactionHash: '0x' + 'b2'.repeat(32), blockNumber: '0x' + B2.toString(16)}];
const calls = [];
globalThis.fetch = async (_, init) => {
  const batch = JSON.parse(init.body);
  return Response.json(batch.map(c => { calls.push(c); const p = c.params?.[0] || {}, d = p.data || '', to = String(p.to || '').toLowerCase().slice(2);
    if (c.method === 'eth_getLogs') {
      const lo = Number(BigInt(p.fromBlock)), hi = Number(BigInt(p.toBlock)), inRange = l => Number(BigInt(l.blockNumber)) >= lo && Number(BigInt(l.blockNumber)) <= hi;
      return {jsonrpc: '2.0', id: c.id, result: p.address?.toLowerCase() === '0x' + USDG && p.topics?.[2]?.endsWith(TBA) && p.topics?.[1] == null ? logs.filter(inRange) : []};
    }
    if (c.method === 'eth_getTransactionByHash') return {jsonrpc: '2.0', id: c.id, result: {from: c.params[0].startsWith('0xa1') ? '0x' + HOLDER : '0x' + OUT}};
    const result = c.method === 'eth_blockNumber' ? '0x' + LATEST.toString(16) : d === '0x8da5cb5b' && to === TBA ? '0x' + word(HOLDER) : '0x';
    return {jsonrpc: '2.0', id: c.id, result};
  }));
};
globalThis.NJC_RPC_BACKOFF_MS = 0;
const snapshot = (o = {}) => ({v: 1, kind: 'njc-usdg', listed: true, complete: true, ageMs: 60_000, fromBlock: 90_000_000, asOfBlock: 99_999_000, wallet: '0x' + TBA,
  rows: [{dir: 'in', tx: '0x' + 'a1'.repeat(32), logIndex: 0, block: B1, time: null, from: '0x' + HOLDER, to: '0x' + TBA, txFrom: '0x' + HOLDER, amount: '5'},
    {dir: 'in', tx: '0x' + 'b2'.repeat(32), logIndex: 0, block: B2, time: null, from: '0x' + OUT, to: '0x' + TBA, txFrom: '0x' + OUT, amount: '2'}], ...o});
const usdgLogsFrom = () => calls.filter(c => c.method === 'eth_getLogs' && c.params[0].address?.toLowerCase() === '0x' + USDG).map(c => Number(BigInt(c.params[0].fromBlock)));
const same = r => ({payers: r.payers.map(p => [p.payer, p.kind, p.usdg]), income: r.income});

test('a fresh, complete snapshot: USDG read on chain only after its block, no sender lookups, the same income as the chain read', async () => {
  const {incomeRead} = await import('./income.mjs');
  calls.length = 0; const chain = await incomeRead('0x' + TBA, 7);
  assert.equal(chain.read.from, 'chain'); assert.ok(calls.some(c => c.method === 'eth_getTransactionByHash'));
  calls.length = 0; const idx = await incomeRead('0x' + TBA, 7, {usdg: async () => snapshot()});
  assert.equal(idx.read.from, 'index'); assert.equal(idx.read.asOfBlock, 99_999_000);
  assert.deepEqual(usdgLogsFrom(), [99_999_001, 99_999_001], 'USDG in and out only from the snapshot\'s next block');
  assert.ok(!calls.some(c => c.method === 'eth_getTransactionByHash'), 'the rows carry their sender');
  assert.deepEqual(same(idx), same(chain), 'the same payers, kinds and totals');
});

test('stale, incomplete, unlisted, not covering the window, or no snapshot: the chain read, unchanged', async () => {
  const {incomeRead} = await import('./income.mjs');
  for (const o of [{ageMs: 31 * 60e3}, {complete: false}, {listed: false}, {fromBlock: 99_000_000}, {asOfBlock: LATEST + 10}]) {
    calls.length = 0; const r = await incomeRead('0x' + TBA, 7, {usdg: async () => snapshot(o)});
    assert.equal(r.read.from, 'chain', JSON.stringify(o)); assert.ok(usdgLogsFrom()[0] < 95_000_000, 'USDG read from the window\'s start');
  }
  calls.length = 0; const none = await incomeRead('0x' + TBA, 7, {usdg: async () => null}); assert.equal(none.read.from, 'chain');
  calls.length = 0; const err = await incomeRead('0x' + TBA, 7, {usdg: async () => { throw Error('kv down'); }}); assert.equal(err.read.from, 'chain');
});

test('a snapshot amount becomes the exact raw USDG value', async () => {
  const {usdgLog} = await import('./income.mjs');
  const raw = a => BigInt(usdgLog({tx: '0x' + '00'.repeat(32), block: 1, from: '0x' + OUT, to: '0x' + TBA, amount: a}).data);
  assert.equal(raw('5'), 5_000_000n); assert.equal(raw('0.000001'), 1n); assert.equal(raw('123.456789'), 123_456_789n); assert.equal(raw('0.5'), 500_000n);
});

test('review b2310fc P3s: a malformed snapshot row means the chain read, never a failed read; lastTx follows chain order either way', async () => {
  const {incomeRead} = await import('./income.mjs');
  calls.length = 0; const bad = await incomeRead('0x' + TBA, 7, {usdg: async () => snapshot({rows: [{dir: 'in', tx: '0x' + 'a1'.repeat(32), block: B1, from: '0xnope', to: '0x' + TBA, amount: 'x'}]})});
  assert.equal(bad.read.from, 'chain'); assert.equal(bad.income.outsideUsdg, 2);
  const two = {dir: 'in', tx: '0x' + 'c3'.repeat(32), logIndex: 4, block: B2 + 5, time: null, from: '0x' + OUT, to: '0x' + TBA, txFrom: '0x' + OUT, amount: '1'};
  const rows = [two, ...snapshot().rows];   // the index wrote the newer row first
  const r = await incomeRead('0x' + TBA, 7, {usdg: async () => snapshot({rows})});
  assert.equal(r.payers.find(p => p.payer === '0x' + OUT).lastTx, '0x' + 'c3'.repeat(32), 'the newest transfer is lastTx, whatever the row order');
});

test('review e2a5607 P3-a: a snapshot whose blocks or log index don\'t convert also falls back to the chain read', async () => {
  const {incomeRead} = await import('./income.mjs');
  for (const o of [{fromBlock: 'x'}, {asOfBlock: 1.5}, {rows: [{...snapshot().rows[0], logIndex: 0.5}]}]) {
    const r = await incomeRead('0x' + TBA, 7, {usdg: async () => snapshot(o)});
    assert.equal(r.read.from, 'chain', JSON.stringify(o)); assert.equal(r.income.outsideUsdg, 2);
  }
});
