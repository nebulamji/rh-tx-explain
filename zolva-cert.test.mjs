// A trading agent's certificate (KB 12-04): the file is read from Zolva's public API, names the JazzCat behind the wallet the
// agent names, keeps the rules out, and refuses an agent Zolva doesn't return. Fake fetch and chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {zolvaSubject, fetchZolvaAgentFile} from './zolva-cert.mjs';

const ID = 'be0910e0-9340-4acf-b5dc-1a1f666402e7', CATW = '0xc0b60dd250e1f8baaf1011b70e1ee298b8258e06';
const w = n => BigInt(n).toString(16).padStart(64, '0');
const agent = {id: ID, name: 'JazzCat #589', strategyName: 'Mean reversion', markets: ['ETH', 'BTC', 'NVDA'], venue: 'spot', paper: true, status: 'active', returnPct: -0.49, holdingReturnPct: -4.98,
  vsHoldingPts: 4.5, maxDrawdownPct: 0.7, trades: 1, hoursRun: 9, fingerprint: {sha256: 'bb90', version: 'zr1'}, howItTrades: 'rule text', palisecAccount: {chainId: 4663, address: CATW}};
const fetcher = async url => ({ok: true, json: async () => url.endsWith('/verify') ? {status: 'match', hoursReplayed: 9, hoursVerified: 9, hoursDiffering: 0, trades: {matched: 1}}
  : {agent, decisions: [{at: '2026-12-04T06:00:00.000Z', market: 'NVDA', action: 'hold', reasoning: 'z -2.42'}]}});
const rpc = async () => ['0x' + w(4663) + w('0xb3d33af2ce8ce0792942b487e2213ac665dd83e2') + w(589)];

test('subject: a Zolva agent id only', () => {
  const s = zolvaSubject(new URLSearchParams('zolva=' + ID.toUpperCase())); assert.equal(s.kind, 'zolva-agent'); assert.equal(s.agentId, ID); assert.equal(s.id, BigInt('0x' + ID.replace(/-/g, '')));
  assert.throws(() => zolvaSubject(new URLSearchParams('zolva=nope')), /Zolva agent id/);
});
test('the file: results, Zolva\'s replay check, fingerprint, the Cat behind the wallet; never the rules', async () => {
  const f = await fetchZolvaAgentFile(zolvaSubject(new URLSearchParams('zolva=' + ID)), {fetcher, rpc, now: Date.parse('2026-12-04T09:00:00Z')});
  assert.equal(f.schema, 'njc-trading-agent-file/v1'); assert.equal(f.agent.vsHoldingPts, 4.5); assert.equal(f.verify.status, 'match'); assert.equal(f.agent.fingerprint, 'bb90');
  assert.deepEqual(f.wallet, {chainId: 4663, address: CATW, jazzCat: 589});
  assert.ok(!JSON.stringify(f).includes('rule text') && !JSON.stringify(f).includes('z -2.42'));
  await assert.rejects(fetchZolvaAgentFile(zolvaSubject(new URLSearchParams('zolva=' + ID)), {fetcher: async () => ({ok: false}), rpc}), /nothing was charged/);
});
