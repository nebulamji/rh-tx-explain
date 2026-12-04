// The Zolva section of a Cat's record (KB 12-04): only an on-chain link counts, results and Zolva's replay check are shown,
// never the rules; a half link and a silent Zolva say so. Fake chain and fetch; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {zolvaRecord} from './zolva-record.mjs';

const W = '0x' + 'c0'.repeat(20), ID = 'be0910e0-9340-4acf-b5dc-1a1f666402e7';
const linkWord = id => { const h = Buffer.from(id).toString('hex'); return '0x' + (32).toString(16).padStart(64, '0') + (id.length).toString(16).padStart(64, '0') + h.padEnd(128, '0'); };
const agent = (acct, paper = true) => ({agent: {id: ID, name: 'JazzCat #589', strategyName: 'Mean reversion', markets: ['ETH', 'BTC', 'NVDA'], venue: 'spot', paper, status: 'active',
  valueUsd: 9951.09, returnPct: -0.49, holdingReturnPct: -4.98, vsHoldingPts: 4.5, maxDrawdownPct: 0.7, trades: 1, hoursRun: 9, palisecAccount: {chainId: 4663, address: acct},
  howItTrades: 'buys dips below z -2.5', fingerprint: {sha256: 'bb90'}}, decisions: [{at: '2026-12-04T06:00:00.000Z', market: 'NVDA', action: 'hold', reasoning: 'z -2.42', explanation: ['rule text']}]});
const verify = {status: 'match', hoursReplayed: 9, hoursVerified: 9, hoursDiffering: 0, trades: {replay: 1, recorded: 1, matched: 1}};
const fetcher = acct => async url => ({ok: true, json: async () => url.endsWith('/verify') ? verify : agent(acct)});

test('a Cat linked both ways: results, Zolva\'s replay check, last actions without the rules, paper label', async () => {
  const r = await zolvaRecord(W, {rpc: async () => linkWord(ID), fetcher: fetcher(W.toUpperCase().replace('0X', '0x'))});
  assert.match(r.linked, /^both ways/); assert.equal(r.agent.vsHoldingPts, 4.5); assert.equal(r.agent.paper, true);
  assert.equal(r.verify.status, 'match'); assert.equal(r.verify.hoursDiffering, 0); assert.equal(r.fingerprint, 'bb90');
  assert.deepEqual(r.lastActions, [{at: '2026-12-04T06:00:00.000Z', market: 'NVDA', action: 'hold'}]);
  assert.ok(!JSON.stringify(r).includes('rule text') && !JSON.stringify(r).includes('z -2.42') && !JSON.stringify(r).includes('buys dips'), 'no strategy rules on the record');
  assert.match(r.note, /Paper trading/);
});
test('no on-chain link: no section; a half link and a silent Zolva say so', async () => {
  assert.equal(await zolvaRecord(W, {rpc: async () => '0x', fetcher: fetcher(W)}), null);
  const half = await zolvaRecord(W, {rpc: async () => linkWord(ID), fetcher: fetcher('0x' + '11'.repeat(20))}); assert.match(half.linked, /^half/);
  const down = await zolvaRecord(W, {rpc: async () => linkWord(ID), fetcher: async () => ({ok: false})}); assert.match(down.error, /did not answer/);
});
