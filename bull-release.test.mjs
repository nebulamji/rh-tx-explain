// bull_release (plan 11-27 P1-8): the next step on a Bull agreement, built on the pinned contract, status read on chain, the
// release simulated first; an attest owed by a Cat's wallet is wrapped in execute() for its holder. Synthetic chain and Bull.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bullRelease, BULL_AGREEMENTS_RH, SEL, executeData, attestData, releaseTx, statusOf, BULL_RELEASE_TOOL} from './bull-release.mjs';

const word = v => BigInt(v).toString(16).padStart(64, '0');
const statusRaw = st => '0x' + [1, 2, 3, 4, 5].map(() => word(0)).join('').slice(0, 64 * 5) + word(st) + word(0);
const CATW = '0x' + 'c4'.repeat(20), HOLDER = '0x' + 'ff'.repeat(20), PAYER = '0x' + '11'.repeat(20), PAYEE = CATW;
function setup({status = 1, releaseOk = false, refundOk = false, bull = {}, walletCode = '0x6080'} = {}) {
  const calls = [];
  const rpc = async cs => cs.map(([m, [p]]) => { if (m === 'eth_getCode') { calls.push('getCode'); return walletCode; } calls.push(p.data.slice(0, 10));
    if (p.to !== BULL_AGREEMENTS_RH) throw Error('wrong contract ' + p.to);
    if (p.data.startsWith(SEL.status)) return statusRaw(status);
    if (p.data.startsWith(SEL.release)) return releaseOk ? '0x' : null;
    if (p.data.startsWith(SEL.refund)) return refundOk ? '0x' : null; return null; });
  const body = {id: '12', contract: BULL_AGREEMENTS_RH, payer: PAYER, payee: PAYEE, amount: '5', symbol: 'USDG', expiresAt: 1_900_000_000,
    conditions: [{index: 0, type: 'attest', met: false, target: PAYER}], releaseTransaction: null, ...bull};
  const fetch = async url => { assert.match(String(url), /\/agreements\/12\?chain=robinhood$/); return Response.json(body); };
  return {calls, deps: {rpc, fetch, catWallet: async n => n === '42' ? CATW : '0x' + '0'.repeat(40), catHolder: async () => HOLDER, now: 1_800_000_000_000}};
}

test('ready: release(id) on the pinned contract, built here and simulated first; any wallet can send it', async () => {
  const {deps, calls} = setup({releaseOk: true, bull: {conditions: [{index: 0, type: 'attest', met: true, target: PAYER}]}});
  const r = await bullRelease({id: 12}, deps);
  assert.equal(r.next, 'release'); assert.equal(r.ready, true); assert.deepEqual(r.transaction, releaseTx('12'));
  assert.equal(r.transaction.data, '0x37bdc99b' + word(12)); assert.equal(r.transaction.to, BULL_AGREEMENTS_RH); assert.equal(r.transaction.value, '0');
  assert.deepEqual(calls, [SEL.status, SEL.release]); assert.match(r.line, /pays 5 USDG to 0xc4/);
});
test('not ready: the attest owed; a JazzCat attester gets it wrapped in its wallet\'s execute() for its holder', async () => {
  const s1 = setup(); const plain = await bullRelease({id: '12'}, s1.deps);
  assert.equal(plain.next, 'attest'); assert.equal(plain.attests[0].by, PAYER); assert.equal(plain.attests[0].transaction.data, attestData('12', 0));
  assert.equal(plain.attests[0].transaction.to, BULL_AGREEMENTS_RH);
  const s2 = setup({bull: {conditions: [{index: 0, type: 'attest', met: false, target: CATW}]}}); const cat = await bullRelease({id: 12, cat: 42}, s2.deps);
  const a = cat.attests[0]; assert.equal(a.cat, 42); assert.equal(a.sendFrom, HOLDER); assert.equal(a.transaction.to, CATW);
  assert.equal(a.transaction.data, executeData(BULL_AGREEMENTS_RH, attestData('12', 0)));
  assert.ok(a.transaction.data.startsWith('0x51945447' + word(BULL_AGREEMENTS_RH) + word(0) + word(0x80) + word(0) + word(68)), 'execute(to, 0, data, CALL) with the 68-byte attest');
});
test('done, refunded, expired (refund step), and an id that isn\'t on the contract', async () => {
  assert.equal((await bullRelease({id: 12}, setup({status: 2}).deps)).next, 'done');
  assert.match((await bullRelease({id: 12}, setup({status: 3}).deps)).line, /refunded/);
  const exp = setup({refundOk: true, bull: {expiresAt: 1_700_000_000}}); const r = await bullRelease({id: 12}, exp.deps);
  assert.equal(r.next, 'refund'); assert.equal(r.refund.data, '0x278ecde1' + word(12));
  await assert.rejects(bullRelease({id: 12}, setup({status: 0}).deps), e => e.status === 404);
  await assert.rejects(bullRelease({id: 'x'}, setup().deps), e => e.status === 400);
  await assert.rejects(bullRelease({id: 12, cat: 9999}, setup().deps), e => e.status === 400);
});
test('a Bull answer for another contract is refused; Bull being down still gives the on-chain step', async () => {
  const bad = setup({bull: {contract: '0x' + '9'.repeat(40)}}); await assert.rejects(bullRelease({id: 12}, bad.deps), e => e.status === 502);
  const down = setup({releaseOk: true}); down.deps.fetch = async () => { throw Error('down'); };
  const r = await bullRelease({id: 12}, down.deps); assert.equal(r.next, 'release'); assert.equal(r.payee, null);
});
test('statusOf reads word 5; the tool is read-only, needs only id, and names qHooks for $JAZZ jobs', () => {
  assert.equal(statusOf(statusRaw(2)), 2); assert.equal(statusOf('0x'), null);
  assert.deepEqual(BULL_RELEASE_TOOL.inputSchema.required, ['id']); assert.equal(BULL_RELEASE_TOOL.annotations.readOnlyHint, true);
  assert.match(BULL_RELEASE_TOOL.description, /agreement_release/);
});

test('Codex #236: Bull down and the deal expired: the refund is still tried on chain and offered', async () => {
  const s = setup({refundOk: true}); s.deps.fetch = async () => { throw Error('Bull down'); };
  const r = await bullRelease({id: 12}, s.deps);
  assert.equal(r.next, 'refund'); assert.equal(r.refund.data, '0x278ecde1' + word(12)); assert.deepEqual(s.calls, [SEL.status, SEL.release, SEL.refund]);
});
test('Codex #236: a never-used Cat wallet as attester: create it first (registry createAccount), then the attest through it', async () => {
  const s = setup({walletCode: '0x', bull: {conditions: [{index: 0, type: 'attest', met: false, target: CATW}]}});
  const r = await bullRelease({id: 12, cat: 42}, s.deps), a = r.attests[0];
  assert.equal(a.walletCreatedHere, true); assert.equal(a.steps.length, 2);
  assert.equal(a.steps[0].to, '0x000000006551c19487814612e58fe06813775758'); assert.equal(a.steps[1].to, CATW); assert.equal(a.transaction, a.steps[1]);
  const used = await bullRelease({id: 12, cat: 42}, setup({bull: {conditions: [{index: 0, type: 'attest', met: false, target: CATW}]}}).deps);
  assert.equal(used.attests[0].steps.length, 1); assert.equal(used.attests[0].walletCreatedHere, false);
});
