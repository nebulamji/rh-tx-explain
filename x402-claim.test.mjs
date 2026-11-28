// One payment, one answer: the claim key is what the payer signed, and the claim is atomic, released on failure, and taken
// over only when a request died before it settled. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {paymentId, claimPayment, releasePayment, settledPayment, claimFor, STALE_MS} from './x402-claim.mjs';

const FROM = '0x' + 'aB'.repeat(20), NONCE = '0x' + '5e'.repeat(32);
const evm = (extra = {}, auth = {}) => ({x402Version: 1, network: 'robinhood', ...extra, payload: {signature: '0x' + '11'.repeat(65), authorization: {from: FROM, nonce: NONCE, validBefore: '9999999999', ...auth}}});

test('EVM: keyed to network family, from and nonce; rewording the header or the signature does not make a new payment', () => {
  const id = paymentId(evm(), 'h1');
  assert.equal(id, `robinhood:${FROM.toLowerCase()}:${NONCE}`);
  assert.equal(paymentId(evm({network: 'eip155:4663', note: 'x'}), 'h2'), id);
  assert.equal(paymentId({x402Version: 2, accepted: {network: 'eip155:4663'}, payload: {signature: '0x' + '22'.repeat(65), authorization: {from: FROM.toUpperCase().replace('0X', '0x'), nonce: NONCE}}}, 'h3'), id);
  assert.notEqual(paymentId(evm({network: 'base'}), 'h4'), id);
  assert.notEqual(paymentId(evm({}, {nonce: '0x' + '5f'.repeat(32)}), 'h5'), id);
});

test('Solana: keyed to the signed message, not the signature slots', () => {
  const msg = Uint8Array.from({length: 40}, (_, i) => i + 1), tx = sig => Buffer.concat([Buffer.from([2]), Buffer.alloc(64, sig), Buffer.alloc(64, 0), Buffer.from(msg)]).toString('base64');
  const a = paymentId({x402Version: 2, accepted: {network: 'solana:5eyk'}, payload: {transaction: tx(1)}}, 'a'), b = paymentId({x402Version: 1, network: 'solana', payload: {transaction: tx(9)}}, 'b');
  assert.match(a, /^solana:msg:[0-9a-f]{64}$/); assert.equal(a, b);
});

test('anything else is keyed to the header itself', () => {
  assert.match(paymentId({payload: 'fixture'}, 'abc'), /^header:[0-9a-f]{64}$/);
  assert.equal(paymentId({payload: 'x'}, 'abc'), paymentId(null, 'abc'));
  assert.notEqual(paymentId(null, 'abc'), paymentId(null, 'abd'));
});

test('claim is insert-or-fail; release frees it; a settled claim is never taken over; a dead unsettled one is', async () => {
  const db = d1(new DatabaseSync(':memory:'));
  const t1 = await claimPayment(db, 'p', '/x402/riff?token=1', 1_000_000);
  assert.ok(t1); assert.equal(await claimPayment(db, 'p', '/x402/riff?token=2', 1_000_001), null);
  await releasePayment(db, 'p', 'not-the-token'); assert.equal(await claimPayment(db, 'p', '/x', 1_000_002), null, 'only the holder releases');
  await releasePayment(db, 'p', t1);
  const t2 = await claimPayment(db, 'p', '/x402/riff?token=2', 1_000_003); assert.ok(t2);
  assert.ok(await claimPayment(db, 'p', '/late', 1_000_003 + STALE_MS + 1), 'a claim that never settled in 10 minutes is taken over');
  const t3 = await claimPayment(db, 'q', '/a', 5_000_000); await settledPayment(db, 'q', t3, '0xtx');
  assert.equal(await claimPayment(db, 'q', '/b', 5_000_000 + 10 * STALE_MS), null, 'a settled payment is spent for good');
});

test('claimFor fails closed without a ledger or when the ledger errors, and says nothing was charged', async () => {
  assert.deepEqual(await claimFor(null, {}, 'h', '/p').then(r => [r.ok, r.status]), [false, 503]);
  const broken = {prepare: () => ({run: async () => { throw Error('D1 down'); }, bind() { return this; }})};
  const r = await claimFor(broken, evm(), 'h', '/p'); assert.equal(r.ok, false); assert.equal(r.status, 503); assert.match(r.error, /Nothing was charged/);
  const db = d1(new DatabaseSync(':memory:'));
  const a = await claimFor(db, evm(), 'h', '/p'), b = await claimFor(db, evm({note: 1}), 'h2', '/q');
  assert.equal(a.ok, true); assert.equal(b.ok, false); assert.equal(b.status, 409);
});

// tg-4d deep review §9.1: a Solana payment is keyed to its signed message only. An invented EVM-style authorization on a
// Solana payload must not give each copy its own claim id (one Solana payment settled many answers).
test('Solana: a decoy EVM authorization never makes a new claim id; one Solana payment buys one answer', async () => {
  const msg = new Uint8Array(100).map((_, i) => i), tx = new Uint8Array(1 + 64 + msg.length); tx[0] = 1; tx.set(msg, 65);
  const b64 = btoa(String.fromCharCode(...tx));
  const base = {x402Version: 2, accepted: {network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'}, payload: {transaction: b64}};
  const decoy = n => ({...base, payload: {...base.payload, authorization: {from: '0x' + '11'.repeat(20), nonce: '0x' + n.toString(16).padStart(64, '0'), validBefore: '1'}}});
  const id = paymentId(base, 'h');
  assert.match(id, /^solana:msg:[0-9a-f]{64}$/);
  assert.equal(paymentId(decoy(1), 'h1'), id, 'the decoy authorization is ignored on Solana');
  assert.equal(paymentId(decoy(2), 'h2'), id);
  const db = d1(new DatabaseSync(':memory:'));
  const claims = [await claimFor(db, decoy(1), 'h1', '/x402/riff'), await claimFor(db, decoy(2), 'h2', '/x402/riff'), await claimFor(db, base, 'h3', '/x402/riff')];
  assert.deepEqual(claims.map(c => c.ok), [true, false, false], 'only the first copy is answered');
  // a Solana payload without a readable transaction is refused before any claim
  const bad = await claimFor(db, {x402Version: 2, accepted: {network: 'solana:x'}, payload: {authorization: {from: '0x' + '11'.repeat(20), nonce: '0x' + '22'.repeat(32), validBefore: '1'}}}, 'h4', '/x402/riff');
  assert.equal(bad.ok, false); assert.equal(bad.status, 402);
});
