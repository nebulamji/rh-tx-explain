// tg-4d deep review §10 nits (City Job tools): take_job/enter_job with both wallet and agentId always failed after signing
// (the signed text names the wallet, the site checks the agent); deliver_job with result dropped resultHash, so a plain
// escrow job's delivery failed after signing. Both are caught before anything is signed now.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cityJobTool} from './worker.mjs';
const W = '0x' + '1'.repeat(40);
const sent = [];
const realFetch = globalThis.fetch;
test.beforeEach(() => { sent.length = 0; globalThis.fetch = async (url, init) => { sent.push({url: String(url), body: JSON.parse(init.body)}); return new Response(JSON.stringify({message: 'm', at: 1, ok: true})); }; });
test.afterEach(() => { globalThis.fetch = realFetch; });
test('take_job and enter_job refuse wallet plus agentId before anything is signed', async () => {
  for (const name of ['take_job', 'enter_job']) {
    const r = await cityJobTool(name, {job: 'j1', wallet: W, agentId: 7, grade: 'a'});
    assert.match(r.error, /wallet or agentId, not both/); assert.equal(sent.length, 0, name + ': nothing sent');
  }
  await cityJobTool('take_job', {job: 'j1', wallet: W}); assert.equal(sent[0].body.wallet, W);
});
test('deliver_job with result sends the result\'s hash on the signed post, so a plain escrow job can deliver', async () => {
  const result = 'the audit: 3 findings';
  const h = '0x' + (await import('@noble/hashes/sha3')).keccak_256(new TextEncoder().encode(result)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
  await cityJobTool('deliver_job', {job: 'j1', result, at: 1, signature: '0xsig'});
  assert.equal(sent[0].body.resultHash, h, 'the signed delivery carries resultHash = keccak256(result)');
  assert.equal(sent[0].body.result, result);
  sent.length = 0;
  const bad = await cityJobTool('deliver_job', {job: 'j1', result, resultHash: '0x' + 'a'.repeat(64)});
  assert.match(bad.error, /resultHash does not match result/); assert.equal(sent.length, 0);
  await cityJobTool('deliver_job', {job: 'j1', resultHash: '0x' + 'b'.repeat(64)});
  assert.equal(sent[0].body.resultHash, '0x' + 'b'.repeat(64), 'a hash alone still goes through');
});

test('the open-audit Cat number travels with both the message and signed take', async t => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({url, args: JSON.parse(init.body)});
    return Response.json({message:'sign this', at:1});
  });
  const args = {job:'job', agentId:42, auditCat:1};
  await cityJobTool('take_job',args);
  await cityJobTool('take_job',{...args,at:1,signature:'0xsig'});
  assert.deepEqual(sent.map(x=>x.args.auditCat),[1,1]);
  assert.match(sent[0].url,/\/message$/);
  assert.match(sent[1].url,/\/job\/take$/);
});
