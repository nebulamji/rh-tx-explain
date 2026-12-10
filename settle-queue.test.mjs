// The City settler's queue, the worker's half (settle-queue.mjs; demand 12-10): queueSettle (GPU parts) and selfSettle (paid tools,
// a bounded wait), then a paid tool end to end: the facilitator out of gas, the box settles the payer's own authorization, the
// answer carries that transaction. Only a City payee on Robinhood Chain is queued. D1 is node:sqlite; the box is a timer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {selfSettle, queueSettle, facilitatorDown, CITY_PAYEES} from './settle-queue.mjs';
import {CREDIT_SOURCE} from './credit-cert.mjs';
import {secp256k1} from '@noble/curves/secp256k1';
import {bytesToHex} from '@noble/hashes/utils';
import worker from './worker.mjs';

const T0 = 1_800_000_000_000, TX = '0x' + 'ee'.repeat(32), SIG = '0x' + '1b'.repeat(65);
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', PAYER = '0x' + '1'.repeat(40);
const A = (n, over = {}) => ({from: PAYER, to: CITY, value: '250000', validAfter: '0', validBefore: String(T0 / 1000 + 600), nonce: '0x' + n.repeat(64).slice(0, 64), ...over});
const fresh = () => { const raw = new DatabaseSync(':memory:'); return {raw, db: d1(raw)}; };
const row = (raw, n) => raw.prepare('SELECT * FROM njc_settle_queue WHERE nonce=?').get(('0x' + n.repeat(64).slice(0, 64)).toLowerCase());
// the clock moves only when the request sleeps; box(row, clock) runs on each sleep, as the box's settler would between polls
const io = (raw, box = () => {}) => { let clock = T0; return {now: () => clock, pollMs: 1_500, waitMs: 25_000,
  sleep: async ms => { clock += ms; const r = raw.prepare('SELECT * FROM njc_settle_queue').all().at(-1); if (r) box(r, clock); }}; };
const set = (raw, id, status, tx = null) => raw.prepare('UPDATE njc_settle_queue SET status=?, tx=COALESCE(?, tx) WHERE id=?').run(status, tx, id);

test('facilitatorDown and the City payees', () => {
  for (const st of [null, {success: false, errorReason: 'relayer_low_balance'}, {success: false}, {success: false, errorReason: 'fetch failed'}]) assert.equal(facilitatorDown(st), true, JSON.stringify(st));
  for (const st of [{success: true}, {success: false, errorReason: 'insufficient_funds'}, {success: false, errorReason: 'invalid_exact_evm_payload_signature'}, {success: false, errorReason: 'authorization expired'}])
    assert.equal(facilitatorDown(st), false, JSON.stringify(st));
  assert.deepEqual([...CITY_PAYEES].sort(), ['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0x338363c90595b8a35539c5f232108cb4090f0d8e', '0x7fe58713770d6fa2999bc7bcd9255e7a4556b09b']);
});

test('queueSettle: one row per payer + nonce, exactly the authorization, lower-cased', async () => {
  const {raw, db} = fresh(), a = A('1');
  assert.deepEqual(await queueSettle(db, {source: 'gpu', sourceId: 'gb_1', role: 'city', authorization: a, signature: SIG, now: T0}), {queued: true});
  assert.deepEqual(await queueSettle(db, {source: 'gpu', sourceId: 'gb_1', role: 'city', authorization: a, signature: SIG, now: T0}), {queued: false});
  const x = row(raw, '1');
  assert.deepEqual([x.source, x.source_id, x.role, x.payer, x.pay_to, x.value, x.valid_after, x.valid_before, x.signature, x.status], ['gpu', 'gb_1', 'city', PAYER, CITY.toLowerCase(), '250000', '0', T0 / 1000 + 600, SIG, 'queued']);
});

test('selfSettle: settled = its tx; sent alone is still the box\'s (unknown at the end); given up = abandoned in the same step; sent again = queued again', async () => {
  let {raw, db} = fresh();
  assert.deepEqual(await selfSettle(db, {source: 'tool', sourceId: '/x', authorization: A('2'), signature: SIG}, io(raw, (x, c) => { if (c >= T0 + 3_000) set(raw, x.id, 'settled', TX); })), {tx: TX});
  assert.deepEqual(await selfSettle(db, {source: 'tool', sourceId: '/x', authorization: A('3'), signature: SIG}, io(raw, x => { if (x.status === 'queued') set(raw, x.id, 'sent', TX); })), {unknown: true});
  assert.deepEqual(await selfSettle(db, {source: 'tool', sourceId: '/x', authorization: A('4'), signature: SIG}, io(raw)), {abandoned: true});
  assert.equal(raw.prepare("UPDATE njc_settle_queue SET status='sending' WHERE id=? AND status='queued'").run(row(raw, '4').id).changes, 0, 'an abandoned row is never taken');
  assert.deepEqual(await selfSettle(db, {source: 'tool', sourceId: '/x', authorization: A('4'), signature: SIG}, io(raw, (x, c) => { if (x.status === 'queued') set(raw, x.id, 'settled', TX); })), {tx: TX}, 'the same payment again: queued again');
  for (const [n, st, want] of [['5', 'used', {used: true}], ['6', 'refused', {refused: 'r'}], ['7', 'lapsed', {refused: 'r'}]])
    assert.deepEqual(await selfSettle(db, {source: 'tool', sourceId: '/x', authorization: A(n), signature: SIG}, io(raw, x => raw.prepare("UPDATE njc_settle_queue SET status=?, why='r' WHERE id=?").run(st, x.id))), want, st);
  assert.deepEqual(await selfSettle(null, {source: 'tool', sourceId: '/x', authorization: A('8'), signature: SIG}, io(raw)), {unqueued: true});
});

// ---- a paid tool end to end: the credit certificate (0.25 USDG to the City wallet) ----
const FILE = {schema: 'njc-credit-file/v2', subject: {cat: 1}, stages: {}, answer: {limitUsdg: 5}};
let settleAnswer = null, settles = 0;
const {raw: RAW, db: QDB} = fresh();
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) return Response.json({isValid: true});
  if (url.endsWith('/settle')) { settles++; return Response.json(settleAnswer); }
  if (url.startsWith(CREDIT_SOURCE)) return Response.json(FILE);
  const body = JSON.parse(init.body);
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result: x.method === 'eth_getCode' ? '0x' : '0x'})));
};
const KEY = '0x' + bytesToHex(secp256k1.utils.randomPrivateKey());
const pay = (nonce, network = 'robinhood', to = CITY) => ({'x-payment': Buffer.from(JSON.stringify({x402Version: 1, scheme: 'exact', network,
  payload: {signature: SIG, authorization: {from: PAYER, to, value: '250000', validAfter: '0', validBefore: '9999999999', nonce}}})).toString('base64')});
const cert = (h, env = {CITY_WALLET: CITY, CERT_KEY: KEY, QDB}) => worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), env, {});

test('a paid tool to the City wallet, the facilitator out of gas: the box settles the payer\'s own authorization and the answer carries that transaction', async () => {
  settleAnswer = {success: false, errorReason: 'relayer_low_balance'}; settles = 0;
  const nonce = '0x' + 'd1'.repeat(32);
  // the box: takes the queued row and settles it (as jobs/city-settler would, after its own checks)
  const box = setInterval(() => { const q = RAW.prepare("SELECT * FROM njc_settle_queue WHERE status='queued'").get(); if (q) RAW.prepare("UPDATE njc_settle_queue SET status='settled', tx=? WHERE id=?").run(TX, q.id); }, 50);
  try {
    const r = await cert(pay(nonce));
    assert.equal(r.status, 200); const c = await r.json();
    assert.equal(c.payment.tx, TX); assert.equal(settles, 1, 'the facilitator asked once');
    const q = RAW.prepare('SELECT * FROM njc_settle_queue WHERE nonce=?').get(nonce);
    assert.deepEqual([q.source, q.source_id, q.payer, q.pay_to, q.value, q.status], ['tool', '/x402/credit-certificate', PAYER, CITY.toLowerCase(), '250000', 'settled']);
    const claim = {...RAW.prepare('SELECT tx, pay_to, value FROM x402_claims WHERE id=?').get(`robinhood:${PAYER}:${nonce}`)};
    assert.deepEqual(claim, {tx: TX, pay_to: CITY.toLowerCase(), value: '250000'}, 'the claim holds the route\'s own payee and price, and the box\'s transaction');
  } finally { clearInterval(box); }
});

test('never queued: a refusal of the payment itself, a payment on Base, or a payee that is not the City\'s', async () => {
  const count = () => RAW.prepare('SELECT COUNT(*) n FROM njc_settle_queue').get().n, before = count();
  settleAnswer = {success: false, errorReason: 'insufficient_funds'};
  assert.equal((await cert(pay('0x' + 'd2'.repeat(32)))).status, 402);
  settleAnswer = {success: false, errorReason: 'relayer_low_balance'};
  assert.equal((await cert(pay('0x' + 'd3'.repeat(32), 'base'))).status, 402, 'Base USDC is not the settler\'s');
  const other = '0x' + '42'.repeat(20);
  assert.equal((await cert(pay('0x' + 'd4'.repeat(32), 'robinhood', other), {CITY_WALLET: other, CERT_KEY: KEY, QDB})).status, 402, 'a payee not the City\'s');
  assert.equal(count(), before, 'nothing queued');
});
