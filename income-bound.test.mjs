// A bound agent's income is read from the bound token's own wallet, not from the ERC-8217 adapter that holds it.
import test from 'node:test';
import assert from 'node:assert/strict';
const BINDER = '000000009d62675362a58911e3f32fecf46f5e18', CAT = 'b3d33af2ce8ce0792942b487e2213ac665dd83e2', TBA = '1479be07e26976fd712db34f7bc1b8ac523f806e';
const w = n => BigInt(n).toString(16).padStart(64, '0'), word = a => a.padStart(64, '0');
const seen = [];
globalThis.fetch = async (_, init) => {
  const calls = JSON.parse(init.body);
  return Response.json(calls.map(c => { const d = c.params?.[0]?.data || '', to = String(c.params?.[0]?.to || '').toLowerCase().slice(2);
    if (c.method === 'eth_getLogs') { seen.push(c.params[0].topics.map(t => t && t.slice(-40))); return {jsonrpc: '2.0', id: c.id, result: []}; }
    const result = c.method === 'eth_blockNumber' ? '0x' + (1e8).toString(16)
      : d.startsWith('0x6352211e') ? '0x' + word(BINDER) : d.startsWith('0x00339509') ? '0x' + w(0)
      : d.startsWith('0x4d69ebc2') && to === BINDER ? '0x' + w(0) + word(CAT) + w(1)
      : d.startsWith('0xe0fa88e1') ? null : d.startsWith('0x246a0021') ? '0x' + word(TBA) : '0x';
    return result === null ? {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted'}} : {jsonrpc: '2.0', id: c.id, result};
  }));
};
test('incomeRead: an agent held by the adapter reads its bound token\'s wallet', async () => {
  const {incomeRead} = await import('./income.mjs');
  const r = await incomeRead('26026', 7);
  assert.equal(r.wallet, '0x' + TBA);
  assert.ok(seen.some(t => t.includes(TBA)), 'the USDG logs are read for the token wallet');
  assert.ok(!seen.some(t => t.includes(BINDER)), 'never for the adapter');
});
