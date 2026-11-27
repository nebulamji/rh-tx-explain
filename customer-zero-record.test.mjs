// Customer zero (tg-4d 11-27): jobs New Jazz City posted itself (receipts' customerZero) never count as a Cat's work or
// income: the record's cityJobs and flow.settled count outside posters only and list customer-zero jobs apart; the income
// read labels USDG released in a customer-zero job's transaction as related party; the credit file does the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catRecord} from './cat-record.mjs';
import {creditFile} from './credit.mjs';
const TX_CZ = '0x' + 'c'.repeat(64), TX_OUT = '0x' + 'd'.repeat(64);
const jobs = [{job: 'aaaaaaaaaaa1', pay: '50000', asset: 'JAZZ', releaseTx: TX_CZ, customerZero: true, poster: '0xc13d826a266c798062fbdf9376761fbea42c3ad0'},
  {job: 'aaaaaaaaaaa2', pay: '5', asset: 'USDG', releaseTx: TX_OUT, customerZero: false}];
test('catRecord: cityJobs and settled count outside posters only; customer zero listed apart', () => {
  const r = catRecord({cat: 1, wallet: '0x' + '1'.repeat(40), rows: [], income: null, title: null, cityJobs: jobs});
  assert.equal(r.cityJobs.released, 1); assert.deepEqual(r.cityJobs.byAsset, {USDG: 5}); assert.deepEqual(r.cityJobs.receipts.map(x => x.job), ['aaaaaaaaaaa2']);
  assert.equal(r.cityJobs.customerZero.released, 1); assert.deepEqual(r.cityJobs.customerZero.byAsset, {JAZZ: 50000});
  assert.equal(r.flow.settled.released, 1); assert.deepEqual(r.flow.settled.byAsset, {USDG: 5});
  const none = catRecord({cat: 1, wallet: '0x' + '1'.repeat(40), rows: [], income: null, title: null, cityJobs: [jobs[1]]});
  assert.equal(none.cityJobs.customerZero, undefined, 'no customer-zero block when there are none');
});
test('incomeRead: USDG released in a customer-zero job transaction is related, not outside', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  const WALLET = '1'.repeat(40), BULL = '7ab58faae65efcf0037635382caa546eac233da6', OUTSIDER = '5a'.repeat(20), w = n => BigInt(n).toString(16).padStart(64, '0');
  const logs = [{topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + BULL.padStart(64, '0'), '0x' + WALLET.padStart(64, '0')], data: '0x' + w(1_000_000), transactionHash: TX_CZ, blockNumber: '0x10'},
    {topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + OUTSIDER.padStart(64, '0'), '0x' + WALLET.padStart(64, '0')], data: '0x' + w(2_000_000), transactionHash: TX_OUT, blockNumber: '0x11'}];
  globalThis.fetch = async (_, init) => { const calls = JSON.parse(init.body);
    return Response.json(calls.map(c => c.method === 'eth_blockNumber' ? {jsonrpc: '2.0', id: c.id, result: '0x' + (1e8).toString(16)}
      : c.method === 'eth_getLogs' ? {jsonrpc: '2.0', id: c.id, result: c.params[0].topics[2] && c.params[0].topics[0]?.startsWith('0xddf2') && c.params[0].topics[1] === null ? logs : []}
      : c.method === 'eth_getTransactionByHash' ? {jsonrpc: '2.0', id: c.id, result: {from: '0x' + 'ee'.repeat(20)}}
      : {jsonrpc: '2.0', id: c.id, result: '0x'})); };
  const {incomeRead} = await import('./income.mjs');
  const a = await incomeRead('0x' + WALLET, 7, {relatedTx: new Set([TX_CZ])});
  const bull = a.payers.find(p => p.payer === '0x' + BULL), out = a.payers.find(p => p.payer === '0x' + OUTSIDER);
  assert.equal(bull.kind, 'related', 'the City\'s own job payout through Bull is related party'); assert.equal(out.kind, 'outside');
  assert.equal(a.income.outsideUsdg, 2, 'only the outsider counts');
  const b = await incomeRead('0x' + WALLET, 7);
  assert.equal(b.payers.find(p => p.payer === '0x' + BULL).kind, 'outside', 'without the hint the read is unchanged');
  const c = await incomeRead('0x' + WALLET, 7, {outsideFrom: new Set(['0x' + BULL])});
  assert.equal(c.income.outsideFromUsdg, 1, 'outsideFrom totals that payer\'s outside USDG over every row');
});
test('creditFile: counts outside jobs only and passes the customer-zero txs to the income read', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async u => String(u).includes('/api/jobs/receipts') ? Response.json({receipts: jobs.map(j => ({...j, agentId: 77}))}) : Response.json({});
  let seenTx = null;
  const f = await creditFile('77', {incomeRead: async (id, d, o) => { seenTx = o?.relatedTx; return {wallet: null, income: {outsideUsdg: 0, outsidePayers: 0}, payers: []}; }});
  assert.ok(seenTx?.has(TX_CZ) && !seenTx.has(TX_OUT), 'the income read gets exactly the customer-zero txs');
  assert.equal(f.cityJobs.released, 1); assert.equal(f.cityJobs.earned, 5); assert.equal(f.cityJobs.customerZero.released, 1);
});

test('a failed receipts read is unknown, never "no customer zero" (Codex #226)', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async u => String(u).includes('/api/jobs/receipts') ? new Response('busy', {status: 503}) : Response.json({});
  let seenTx;
  const BULL = '0x7ab58faae65efcf0037635382caa546eac233da6';
  const f = await creditFile('77', {incomeRead: async (id, d, o) => { seenTx = o?.relatedTx; return {wallet: null, income: {outsideUsdg: 7, outsidePayers: 2}, payers: [{payer: BULL, usdg: 5, kind: 'outside'}, {payer: '0x' + '5a'.repeat(20), usdg: 2, kind: 'outside'}]}; }});
  assert.equal(seenTx, null, 'the income read is told the receipts are unknown');
  assert.match(f.cityJobs.error, /did not answer/); assert.match(f.cityJobs.error, /5 USDG released by escrow is held out of the limit/);
  assert.equal(f.outsideIncome30d.usd, 2, 'the escrow USDG is held out of outside income and the limit until the receipts answer');
  const r = catRecord({cat: 1, wallet: '0x' + '1'.repeat(40), rows: [], income: {payers: [], customerZeroChecked: false}, title: null, cityJobs: null});
  assert.equal(r.chain.customerZeroChecked, false); assert.equal(r.cityJobs.error, "not read");
});

test('the escrow hold-back counts every payer, not only the 40 listed (Codex #226)', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async u => String(u).includes('/api/jobs/receipts') ? new Response('busy', {status: 503}) : Response.json({});
  let seenFrom;
  const many = Array.from({length: 40}, (_, i) => ({payer: '0x' + (i + 16).toString(16).padStart(40, '0'), usdg: 2, kind: 'outside'}));
  const f = await creditFile('77', {incomeRead: async (id, d, o) => { seenFrom = o?.outsideFrom; return {wallet: null, income: {outsideUsdg: 81, outsidePayers: 41, outsideFromUsdg: 1}, payers: many}; }});
  assert.ok(seenFrom?.has('0x7ab58faae65efcf0037635382caa546eac233da6'), 'the income read is asked to total the escrows');
  assert.equal(f.outsideIncome30d.usd, 80, 'the unlisted 1 USDG Bull payout is held back too');
});
