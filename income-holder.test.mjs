// tg-4d 11-28: a holder moving their own USDG into their Cat's wallet is not outside income (income read and credit file).
import test from 'node:test';
import assert from 'node:assert/strict';
const TBA = '1479be07e26976fd712db34f7bc1b8ac523f806e', HOLDER = '7a'.repeat(20), OUT = '3c'.repeat(20), USDG = '5fc5360d0400a0fd4f2af552add042d716f1d168';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', w = n => BigInt(n).toString(16).padStart(64, '0'), word = a => a.padStart(64, '0');
const logs = [{address: '0x' + USDG, topics: [TRANSFER, '0x' + word(HOLDER), '0x' + word(TBA)], data: '0x' + w(5_000_000), transactionHash: '0x' + 'a1'.repeat(32), blockNumber: '0x10'},
  {address: '0x' + USDG, topics: [TRANSFER, '0x' + word(OUT), '0x' + word(TBA)], data: '0x' + w(2_000_000), transactionHash: '0x' + 'b2'.repeat(32), blockNumber: '0x11'}];
let ownerFails = false;
globalThis.fetch = async (_, init) => {
  const calls = JSON.parse(init.body);
  return Response.json(calls.map(c => { const p = c.params?.[0] || {}, d = p.data || '', to = String(p.to || '').toLowerCase().slice(2);
    if (c.method === 'eth_getLogs') return {jsonrpc: '2.0', id: c.id, result: p.address?.toLowerCase() === '0x' + USDG && p.topics?.[2]?.endsWith(TBA) && p.topics?.[1] == null ? logs : []};
    if (c.method === 'eth_getTransactionByHash') return {jsonrpc: '2.0', id: c.id, result: {from: c.params[0].startsWith('0xa1') ? '0x' + HOLDER : '0x' + OUT}};
    if (ownerFails && d === '0x8da5cb5b') return {jsonrpc: '2.0', id: c.id, error: {code: -32000, message: 'upstream unavailable'}};
    const result = c.method === 'eth_blockNumber' ? '0x' + (1e8).toString(16) : d === '0x8da5cb5b' && to === TBA ? '0x' + word(HOLDER) : '0x';
    return {jsonrpc: '2.0', id: c.id, result};
  }));
};
test('incomeRead: the Cat\'s holder funding its wallet is "holder", not outside income; an outside payer still counts', async () => {
  const {incomeRead} = await import('./income.mjs');
  const r = await incomeRead('0x' + TBA, 7);
  const by = Object.fromEntries(r.payers.map(p => [p.payer, p.kind]));
  assert.equal(by['0x' + HOLDER], 'holder'); assert.equal(by['0x' + OUT], 'outside');
  assert.equal(r.income.outsideUsdg, 2); assert.equal(r.income.outsidePayers, 1);
  assert.ok(r.flags.some(f => /from the holder's own wallet/.test(f)));
});
test('Codex #252: when the holder can\'t be read (a node error, not a revert), the read fails; the deposit is never counted as outside', async () => {
  const {incomeRead} = await import('./income.mjs');
  ownerFails = true;
  await assert.rejects(incomeRead('0x' + TBA, 7), /holder could not be read right now; nothing was charged/);
  ownerFails = false;
});
