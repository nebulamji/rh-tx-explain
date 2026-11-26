import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = a => '0x' + a.slice(2).padStart(64, '0');
const C2906 = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', OUT = '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26';
const log = (from, to, usdg, block, tx) => ({topics: [T, pad(from), pad(to)], data: '0x' + (BigInt(usdg) * 1_000_000n).toString(16), transactionHash: tx, blockNumber: '0x' + block.toString(16), logIndex: '0x0'});

function stubRpc({fail = false} = {}) {
  const seen = [];
  const f = async (url, init) => {
    const calls = JSON.parse(init.body);
    return new Response(JSON.stringify(calls.map(c => {
      if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + (123_660_000).toString(16)};
      const [{topics}] = c.params; seen.push(topics);
      if (topics.some(t => Array.isArray(t))) return {jsonrpc: '2.0', id: c.id, error: {code: -32602, message: 'only 100000 are allowed; send one value per position'}};
      if (fail) return {jsonrpc: '2.0', id: c.id, error: {code: -32000, message: 'down'}};
      const from = '0x' + topics[1].slice(26);
      const rows = from === C2906 ? [log(C2906, CAT1, 18, 121161789, '0xaa'), log(C2906, OUT, 200, 121001687, '0xbb')] : [];
      return {jsonrpc: '2.0', id: c.id, result: rows};
    })), {headers: {'content-type': 'application/json'}});
  };
  return {f, seen};
}

test('city-ledger: per-wallet queries find 2906 -> JazzCat #1 and drop transfers to outside wallets', async () => {
  const real = globalThis.fetch, s = stubRpc();
  try {
    globalThis.fetch = s.f;
    const r = await worker.fetch(new Request('https://x/city-ledger'), {}, {waitUntil() {}});
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.deepEqual(j.rows.map(x => [x.from, x.to, x.usdg]), [['New Jazz City (2906)', 'JazzCat #1', 18]]);
    assert.ok(s.seen.length >= 4 && s.seen.every(t => t.every(v => !Array.isArray(v))), 'no OR arrays in any topic position');
  } finally { globalThis.fetch = real; }
});

test('city-ledger: a failed log read is an error, never an empty ledger', async () => {
  const real = globalThis.fetch, s = stubRpc({fail: true});
  try {
    globalThis.fetch = s.f;
    const r = await worker.fetch(new Request('https://x/city-ledger'), {}, {waitUntil() {}});
    assert.equal(r.status, 502);
  } finally { globalThis.fetch = real; }
});
