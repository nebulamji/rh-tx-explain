// Certified credit file: canonical hash, EIP-712 sign/recover, and the paid route end to end with synthetic settlement.
// No real key, customer, funds or network call is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex} from '@noble/hashes/utils';
import {canonical, fileHash, certify, recoverCert, signerOf, certSubject, CERT_DOMAIN, CERT_TYPES, CREDIT_SOURCE} from './credit-cert.mjs';
import worker from './worker.mjs';

const KEY = '0x' + bytesToHex(secp256k1.utils.randomPrivateKey());
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', TX = '0x' + '2'.repeat(64), PAYER = '0x' + '1'.repeat(40);
const FILE = {schema: 'njc-credit-file/v2', subject: {cat: 1, wallet: '0x1479be07e26976fd712db34f7bc1b8ac523f806e'}, stages: {post: {robinhood: {outsideUsdg30d: 31.55}}}, answer: {limitUsdg: 5}};

test('canonical form sorts keys at every depth, so key order never changes the hash', () => {
  assert.equal(canonical({b: 1, a: {d: [2, {z: 1, y: 2}], c: null}}), '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
  assert.equal(fileHash({answer: FILE.answer, subject: FILE.subject, stages: FILE.stages, schema: FILE.schema}), fileHash(FILE));
});

test('the EIP-712 signature recovers to the published signer; any change to the file, time or subject does not', async () => {
  const c = certify({file: FILE, subject: {kind: 'cat', id: 1n}, key: KEY, issuer: {agentId: 26221}, now: 1_790_000_000_000});
  assert.equal(c.signer, signerOf(KEY));
  assert.equal(recoverCert(c.typedData.message, c.signature), c.signer);
  for (const tamper of [{fileHash: fileHash({...FILE, answer: {limitUsdg: 50}})}, {issuedAt: c.typedData.message.issuedAt + 1}, {subject: '2'}, {subjectKind: 'agent'}])
    assert.notEqual(recoverCert({...c.typedData.message, ...tamper}, c.signature), c.signer);
  // Independent check with viem's verifyTypedData when this machine has it (CI may not).
  const viem = await import(process.env.HOME + '/metal/worktrees/jc-presale/node_modules/viem/_esm/index.js').catch(() => null);
  if (viem) assert.equal(await viem.verifyTypedData({address: c.signer, domain: CERT_DOMAIN, types: CERT_TYPES, primaryType: 'CreditCertificate',
    message: {...c.typedData.message, issuedAt: BigInt(c.typedData.message.issuedAt), subject: BigInt(c.typedData.message.subject)}, signature: c.signature}), true);
});

test('subjects: exactly one of cat, agent or wallet; an agent resolves to its Robinhood Chain wallet', async () => {
  const q = s => new URLSearchParams(s);
  assert.equal((await certSubject(q('cat=569'))).query, 'cat=569');
  assert.equal((await certSubject(q('agent=26063'), {agentWallet: async () => '0x1479BE07e26976Fd712db34f7Bc1B8Ac523f806e'})).query, 'wallet=0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  await assert.rejects(certSubject(q('cat=1&wallet=0x' + '1'.repeat(40))), /one of/);
  await assert.rejects(certSubject(q('cat=9999')), /1–5678/);
  await assert.rejects(certSubject(q('agent=5'), {agentWallet: async () => '0x' + '0'.repeat(40)}), /no wallet/);
});

// Worker route with synthetic facilitator, credit source and chain reads.
let verified = 0, settled = 0, fileReads = 0, fileOk = true;
const rows = new Map();
const QDB = {prepare: sql => ({args: [], bind(...a) { this.args = a; return this; },
  async run() { if (/^INSERT/.test(sql)) rows.set(this.args[0], {id: this.args[0], subject_kind: this.args[1], subject: this.args[2], file_hash: this.args[3], issued_at: this.args[4], signer: this.args[5], signature: this.args[6], file: this.args[7], network: this.args[8], pay_tx: this.args[9], payer: this.args[10]}); return {}; },
  async first() { return rows.get(this.args[0]) || null; }, async all() { return {results: [...rows.values()]}; }})};
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; return Response.json({isValid: true}); }
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: PAYER}); }
  if (url.startsWith(CREDIT_SOURCE)) { fileReads++; return fileOk ? Response.json(FILE) : new Response('down', {status: 502}); }
  const body = JSON.parse(init.body);
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result: x.method === 'eth_getCode' ? '0xef0100' + '63c0c19a282a1b52b07dd5a65b58948a07dae32b' : '0x'})));
};
const env = {CITY_WALLET: CITY, CERT_KEY: KEY, QDB};
const pay = network => ({'x-payment': Buffer.from(JSON.stringify({x402Version: 1, network, payload: 'fixture'})).toString('base64')});

test('unpaid: a 402 at 0.25 USD to the City on Robinhood Chain, Base (7702 EOA) and Solana, without reading the file', async () => {
  verified = settled = fileReads = 0;
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1'), env, {});
  assert.equal(r.status, 402);
  const o = await r.json(), nets = o.accepts.map(a => a.network);
  assert.deepEqual(nets, ['robinhood', 'eip155:4663', 'base', 'solana']);
  assert(o.accepts.every(a => a.maxAmountRequired === '250000'));
  assert.equal(o.accepts[0].payTo, CITY); assert.equal(o.accepts[2].payTo, CITY);
  assert.equal(fileReads, 0); assert.equal(settled, 0);
});

test('paid: the certificate verifies, is stored and listed; a failed file read is never charged', async () => {
  verified = settled = fileReads = 0; fileOk = true; rows.clear();
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: pay('base')}), env, {});
  assert.equal(r.status, 200);
  const c = await r.json();
  assert.equal(c.schema, 'njc-credit-certificate/v1'); assert.equal(c.fileHash, fileHash(FILE)); assert.equal(c.signer, signerOf(KEY));
  assert.equal(recoverCert(c.typedData.message, c.signature), c.signer);
  assert.equal(c.payment.tx, TX); assert.equal(c.payment.network, 'base'); assert.equal(settled, 1); assert.equal(fileReads, 1);
  const listed = await (await worker.fetch(new Request('https://fixture.example/certificates.json'), env, {})).json();
  assert.equal(listed.certificates.length, 1); assert.equal(listed.certificate.signer, signerOf(KEY));
  const one = await (await worker.fetch(new Request(`https://fixture.example/certificates/${c.id}`), env, {})).json();
  assert.equal(recoverCert(one.typedData.message, one.signature), signerOf(KEY)); assert.deepEqual(one.file, FILE);
  verified = settled = 0; fileOk = false;
  const down = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: pay('robinhood')}), env, {});
  assert.equal(down.status, 503); assert.equal(verified, 0); assert.equal(settled, 0);
});

test('without a CERT_KEY nothing is offered or charged', async () => {
  settled = 0;
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: pay('robinhood')}), {CITY_WALLET: CITY, QDB}, {});
  assert.equal(r.status, 503); assert.equal(settled, 0);
});
