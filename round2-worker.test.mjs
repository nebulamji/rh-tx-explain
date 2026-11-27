// Round-2 review fixes: a failed income window fails the read instead of leaving a silent gap, and the city round keeps a
// Cat enrolled when its grant can't be read (a flaky RPC must not deactivate Cats).
import test from 'node:test';
import assert from 'node:assert/strict';
const EOA = 'e0a'.padEnd(40, '1'), w = n => BigInt(n).toString(16).padStart(64, '0');
let failIncoming = true, failOutgoing = false, failOnce = 0;
globalThis.NJC_RPC_BACKOFF_MS = 1; // income.mjs retries fast in tests
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body), calls = Array.isArray(body) ? body : [body];
  const out = calls.map(c => {
    const d = c.params?.[0]?.data || '';
    if (c.method === 'eth_getLogs') {
      const t = c.params[0].topics || [], incoming = t.length === 3 && t[1] === null && t[2], outgoing = t.length === 2 && t[1];
      if ((incoming && failIncoming) || (outgoing && failOutgoing) || (outgoing && failOnce > 0 && failOnce--)) return {jsonrpc: '2.0', id: c.id, error: {code: -32000, message: 'boom'}};
      return {jsonrpc: '2.0', id: c.id, result: []};
    }
    if (c.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: c.id, result: '0x' + (1e8).toString(16)};
    if (c.method === 'eth_call') {
      if (d.startsWith('0x6352211e')) return {jsonrpc: '2.0', id: c.id, result: '0x' + EOA.padStart(64, '0')}; // ownerOf
      if (d.startsWith('0x8127a896')) return {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted'}}; // controlOf reverts: no answer
      return {jsonrpc: '2.0', id: c.id, result: '0x' + w(0)};
    }
    return {jsonrpc: '2.0', id: c.id, result: null};
  });
  return Response.json(Array.isArray(body) ? out : out[0]);
};
test('income: a window whose incoming transfers fail is an error (nothing charged), not a quiet gap', async () => {
  const {incomeRead} = await import('./income.mjs');
  // HEY R-1 (11-27): only an execution revert is an answer. Any other node error fails the attempt and, after the
  // retries, the whole read (nothing charged), for incoming and outgoing windows alike.
  failIncoming = true; failOutgoing = false;
  await assert.rejects(incomeRead('7622', 7), /nothing was charged/);
  failIncoming = false; failOutgoing = true;
  await assert.rejects(incomeRead('7622', 7), /nothing was charged/);
  // A one-off node error is retried and the read comes back whole, with nothing in partial.
  failOutgoing = false; failOnce = 1;
  const r = await incomeRead('7622', 7);
  assert.equal(r.partial, undefined); assert.equal(failOnce, 0);
});
test('city round: an unreadable grant skips the Cat this round and never deactivates it', async () => {
  const {cityRound} = await import('./city.mjs');
  const updates = [], db = {prepare(sql) { const q = {args: [], bind(...a) { this.args = a; return this; },
    async all() { return /FROM city_cats WHERE active=1/.test(sql) ? {results: [{cat: 9, holder: '0x' + '9'.repeat(40), control: '0x' + '1'.repeat(64), expires: Date.now() / 1000 + 86400, checked: 0, grant_json: '{}'}]} : {results: []}; },
    async run() { if (/UPDATE city_cats/.test(sql)) updates.push(sql); return {}; }, async first() { return null; }}; return q; }, async batch() { return []; }};
  const r = await cityRound({QDB: db}, {run: {}, catWallet: async () => '0x' + 'c'.repeat(40), jazzOf: async () => '0x0', skillsOf: async () => new Set()});
  assert.ok(!updates.some(s => /active=0/.test(s)), 'no deactivation on a read error');
  assert.deepEqual(r.skipped, [{cat: 9, why: 'grant unreadable this round'}]);
  assert.deepEqual(r.dropped ?? [], []);
});
