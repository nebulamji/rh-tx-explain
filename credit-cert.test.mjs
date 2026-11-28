// Certified credit file: canonical hash, EIP-712 sign/recover, and the paid route end to end with synthetic settlement.
// No real key, customer, funds or network call is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex} from '@noble/hashes/utils';
import {canonical, fileHash, certify, recoverCert, signerOf, certSubject, CERT_DOMAIN, CERT_TYPES, CREDIT_SOURCE} from './credit-cert.mjs';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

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
let verified = 0, settled = 0, fileReads = 0, fileOk = true, lag = 0;
const QDB = d1(new DatabaseSync(':memory:'));
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; if (lag) await new Promise(r => setTimeout(r, lag)); return Response.json({isValid: true}); }
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: PAYER}); }
  if (url.startsWith(CREDIT_SOURCE)) { fileReads++; return fileOk ? Response.json(FILE) : new Response('down', {status: 502}); }
  const body = JSON.parse(init.body);
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result: x.method === 'eth_getCode' ? '0xef0100' + '63c0c19a282a1b52b07dd5a65b58948a07dae32b' : '0x'})));
};
const env = {CITY_WALLET: CITY, CERT_KEY: KEY, QDB};
// Each call carries its own payment: one payment buys one certificate (x402-claim.mjs).
let n = 0;
// A well-formed EIP-3009 authorization (HEY retest note: malformed payments are refused before verify), a fresh nonce each time.
const pay = network => ({'x-payment': Buffer.from(JSON.stringify({x402Version: 1, network, payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: PAYER, to: CITY, value: '250000', validAfter: '0', validBefore: '9999999999', nonce: '0x' + (n++).toString(16).padStart(64, 'f')}}})).toString('base64')});

test('unpaid: a 402 at 0.25 USD to the City on Robinhood Chain, Base (7702 EOA) and Solana, without reading the file', async () => {
  verified = settled = fileReads = 0;
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1'), env, {});
  assert.equal(r.status, 402);
  // demand lane (x402-order.mjs): the body's accepts lists what the reference v1 client parses, Base first; Robinhood Chain sits in acceptsRobinhood.
  const o = await r.json(), all = [...o.acceptsRobinhood, ...o.accepts];
  assert.deepEqual(o.accepts.map(a => a.network), ['base', 'solana']); assert.deepEqual(o.acceptsRobinhood.map(a => a.network), ['robinhood', 'eip155:4663']);
  assert(all.every(a => a.maxAmountRequired === '250000'));
  assert.equal(o.acceptsRobinhood[0].payTo, CITY); assert.equal(o.accepts[0].payTo, CITY);
  assert.equal(fileReads, 0); assert.equal(settled, 0);
});

test('paid: the certificate verifies, is stored and listed; a failed file read is never charged', async () => {
  verified = settled = fileReads = 0; fileOk = true;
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
  // The payment verifies first (no file read for an invalid payment), then the read fails: released, never settled.
  assert.equal(down.status, 503); assert.equal(verified, 1); assert.equal(settled, 0);
});

test('without a CERT_KEY nothing is offered or charged', async () => {
  settled = 0;
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: pay('robinhood')}), {CITY_WALLET: CITY, QDB}, {});
  assert.equal(r.status, 503); assert.equal(settled, 0);
});

// QA 2026-11-26 (D1): one 0.25 payment sent at once to ?cat=1/2/3 bought three certificates, and the same request x3 bought
// three. The worker now claims each payment before the work and the settlement: one payment, one certificate.
const signed = (nonce, extra = {}) => ({'x-payment': Buffer.from(JSON.stringify({x402Version: 1, scheme: 'exact', network: 'robinhood', ...extra,
  payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: PAYER, to: CITY, value: '250000', validAfter: '0', validBefore: '9999999999', nonce}}})).toString('base64')});
// Certificates are deterministic per subject and second, so each test starts from an empty list.
const clearCerts = () => QDB.prepare('DELETE FROM njc_certificates').run();
const listedCount = async () => (await (await worker.fetch(new Request('https://fixture.example/certificates.json'), env, {})).json()).certificates.length;

test('one payment sent at once for three subjects buys one certificate; the others are refused and never settled', async () => {
  verified = settled = fileReads = 0; fileOk = true; lag = 15;
  await clearCerts(); const before = await listedCount(), h = signed('0x' + 'c1'.repeat(32));
  const rs = await Promise.all([1, 2, 3].map(cat => worker.fetch(new Request(`https://fixture.example/x402/credit-certificate?cat=${cat}`, {headers: h}), env, {})));
  lag = 0;
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409]);
  assert.equal(settled, 1); assert.equal(fileReads, 1); assert.equal(await listedCount(), before + 1);
  const refused = await rs.find(r => r.status === 409).json();
  assert.match(refused.error, /One payment buys one answer/); assert.ok(refused.accepts?.length, 'the refusal carries a fresh offer');
});

test('the same request three times at once, or the same authorization in a reworded header, buys one certificate', async () => {
  verified = settled = fileReads = 0; fileOk = true; lag = 15;
  await clearCerts(); const before = await listedCount(), nonce = '0x' + 'c2'.repeat(32);
  const heads = [signed(nonce), signed(nonce), signed(nonce, {x402Version: 1, extra: 'reworded'}), signed(nonce.toUpperCase().replace('0X', '0x'), {network: 'eip155:4663'})];
  const rs = await Promise.all(heads.map(h => worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), env, {})));
  lag = 0;
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409, 409]);
  assert.equal(settled, 1); assert.equal(await listedCount(), before + 1);
  // A later replay is refused by the claim before any settlement.
  const again = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=2', {headers: signed(nonce)}), env, {});
  assert.equal(again.status, 409); assert.equal(settled, 1);
});

test('a failed file read releases the claim: the same signed payment then buys its one certificate', async () => {
  verified = settled = fileReads = 0; fileOk = false;
  const h = signed('0x' + 'c3'.repeat(32));
  const down = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), env, {});
  assert.equal(down.status, 503); assert.equal(settled, 0);
  fileOk = true;
  const ok = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), env, {});
  assert.equal(ok.status, 200); assert.equal(settled, 1);
  const twice = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), env, {});
  assert.equal(twice.status, 409); assert.equal(settled, 1);
});

test('the 402 names the full URL as the resource, so a challenge is for one subject', async () => {
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=7'), env, {});
  assert.equal(r.status, 402); assert.equal((await r.json()).accepts[0].resource, 'https://fixture.example/x402/credit-certificate?cat=7');
});

test('a voided certificate leaves the list, stays on record with its reason, and answers 410', async () => {
  verified = settled = fileReads = 0; fileOk = true; await clearCerts();
  const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: signed('0x' + 'c5'.repeat(32))}), env, {});
  assert.equal(r.status, 200); const c = await r.json();
  await listedCount(); // creates the void table, as every list does
  await QDB.prepare('INSERT INTO njc_certificates_void (id, reason, at) VALUES (?,?,?)').bind(c.id, 'over-issued: one payment, several certificates', 1_795_800_000).run();
  const list = await (await worker.fetch(new Request('https://fixture.example/certificates.json'), env, {})).json();
  assert.equal(list.certificates.length, 0); assert.deepEqual(list.voided.map(v => v.id), [c.id]);
  const one = await worker.fetch(new Request(`https://fixture.example/certificates/${c.id}`), env, {});
  assert.equal(one.status, 410); const v = await one.json(); assert.equal(v.void, true); assert.match(v.reason, /over-issued/); assert.equal(v.payment.tx, TX);
});
