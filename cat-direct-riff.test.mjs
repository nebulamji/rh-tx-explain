// The riff sold to a Cat's own wallet (worker.mjs CAT_DIRECT; demand 12-11): POST /x402/cat/1/riff quotes x402 v2 in USDG on
// Robinhood Chain only, paid straight to JazzCat #1's 6551 wallet, only while the house holds the Cat; it verifies and settles with
// the market's facilitator (DIRECT_FACILITATOR), runs the riff only after the payment verifies, and lets the chain decide a settle
// that doesn't come back with a transaction (fac.chainDecides): never "nothing charged" unless the facilitator's refusal came
// before any broadcast and the chain reads the authorization unused.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {CREDIT_SOURCE} from './credit-cert.mjs';
import worker, {CAT_DIRECT, DIRECT_FACILITATOR, DIRECT_RIFF_MICRO, DIRECT_NOT_SENT} from './worker.mjs';

const WALLET = '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e', HOUSE = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', PAYER = '0x' + '1'.repeat(40), SIG = '0x' + '1b'.repeat(65);
const TOKEN = '0xedbf91223639800bcd5756815caf908df3b890be'; // a coin whose money trail the worker carries (no chain read for the riff)
const TX = '0x' + 'ab'.repeat(32), CHAIN_TX = '0x' + 'cd'.repeat(32);
const pad = a => '0x' + String(a).toLowerCase().slice(2).padStart(64, '0');
const AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5', TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// the world: who holds the Cat, what the market's facilitator answers, what the chain says about the authorization
const W = {holder: HOUSE, verify: {isValid: true}, settle: () => ({success: true, transaction: TX, network: 'eip155:4663', payer: PAYER}), chain: {state: 'unread', to: WALLET, value: 10000n}, calls: [], riffs: 0, riffThrows: false};
const raw = new DatabaseSync(':memory:'), QDB = d1(raw), env = {QDB, CITY_WALLET: CITY};
globalThis.caches = {default: {match: async () => { W.riffs++; if (W.riffThrows) throw Error('the money trail did not answer'); return undefined; }, put: async () => {}}};
const rpcAnswer = x => {
  if (x.method === 'eth_call' && x.params[0].data.startsWith('0xe94a0102')) return W.chain.state === 'unread' ? '0x' : pad(W.chain.state === 'used' ? '0x1' : '0x0');
  if (x.method === 'eth_call') return pad(W.holder) + 'f'.repeat(64) + '0'.repeat(128); // controlOf(genesis, cat): root, fingerprint
  if (x.method === 'eth_blockNumber') return '0x100000';
  if (x.method === 'eth_getLogs') return [{transactionHash: W.chain.tx || CHAIN_TX, topics: [AUTH_USED]}];
  if (x.method === 'eth_getTransactionReceipt') return {status: '0x1', logs: [{address: USDG, topics: [TRANSFER, pad(PAYER), pad(W.chain.to)], data: '0x' + W.chain.value.toString(16).padStart(64, '0')}]};
  if (x.method === 'eth_getCode') return '0x';
  return '0x';
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (/\/(verify|settle)$/.test(url)) {
    W.calls.push(url);
    if (url.endsWith('/verify')) return Response.json(W.verify);
    const s = W.settle(); if (s instanceof Error) throw s; return Response.json(s);
  }
  const body = JSON.parse(init.body);
  return Response.json(Array.isArray(body) ? body.map(x => ({jsonrpc: '2.0', id: x.id, result: rpcAnswer(x)})) : {jsonrpc: '2.0', id: body.id, result: rpcAnswer(body)});
};
const PATH = 'https://fixture.example/x402/cat/1/riff';
const quoteOf = r => JSON.parse(Buffer.from(r.headers.get('payment-required'), 'base64').toString());
// a payment as the market's SDK sends it: x402 v2, the accepted requirement as quoted, the payer's EIP-3009 authorization
const pay = (nonce, over = {}) => ({'payment-signature': Buffer.from(JSON.stringify({x402Version: 2, resource: {url: PATH},
  accepted: {scheme: 'exact', network: 'eip155:4663', amount: '10000', asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: WALLET, maxTimeoutSeconds: 300, extra: {name: 'Global Dollar', version: '1'}},
  payload: {signature: SIG, authorization: {from: PAYER, to: WALLET, value: '10000', validAfter: '0', validBefore: '9999999999', nonce, ...over}}})).toString('base64')});
const call = (headers = {}, body = {token: TOKEN}, path = PATH, method = 'POST') => worker.fetch(new Request(path, {method, headers: {'content-type': 'application/json', ...headers}, ...(method === 'POST' ? {body: JSON.stringify(body)} : {})}), env, {});
const claimOf = n => raw.prepare('SELECT tx, pay_to, value FROM x402_claims WHERE id=?').get(`robinhood:${PAYER}:${n}`);
const reset = (over = {}) => Object.assign(W, {holder: HOUSE, verify: {isValid: true}, settle: () => ({success: true, transaction: TX, network: 'eip155:4663', payer: PAYER}), chain: {state: 'unread', to: WALLET, value: 10000n}, calls: [], riffs: 0, riffThrows: false}, over);

test('the constants: Cat #1 only, its own wallet, the house as holder, the riff\'s City price', () => {
  assert.deepEqual(Object.keys(CAT_DIRECT), ['1']);
  assert.deepEqual({...CAT_DIRECT[1]}, {wallet: WALLET, holder: HOUSE});
  assert.equal(DIRECT_FACILITATOR, 'https://merxagent.com/api/facilitator');
  assert.equal(DIRECT_RIFF_MICRO, 10000);
  for (const r of ['payee_not_served', 'relayer_reserved', 'daily_limit', 'insufficient_funds', 'invalid_payload', 'invalid_payment_requirements', 'invalid_exact_evm_payload_signature']) assert.match(r, DIRECT_NOT_SENT);
  for (const r of ['invalid_transaction_state', 'unexpected_settle_error', '', 'The operation was aborted', 'relayer_low_balance']) assert.doesNotMatch(r, DIRECT_NOT_SENT, r);
});

test('unpaid: a 402 whose v2 header offers only USDG on Robinhood Chain, paid to the Cat\'s own wallet; no facilitator call, no riff', async () => {
  reset();
  const r = await call();
  assert.equal(r.status, 402);
  const q = quoteOf(r);
  assert.equal(q.x402Version, 2);
  assert.equal(q.accepts.length, 1);
  const [a] = q.accepts;
  assert.deepEqual([a.scheme, a.network, a.asset.toLowerCase(), a.amount, a.payTo, a.extra.name, a.extra.version, a.maxTimeoutSeconds], ['exact', 'eip155:4663', USDG, '10000', WALLET, 'Global Dollar', '1', 300]);
  assert.equal(W.calls.length, 0); assert.equal(W.riffs, 0);
});

test('refused before any quote: another Cat, a new holder, a bad token; GET describes', async () => {
  reset();
  assert.equal((await call({}, {token: TOKEN}, 'https://fixture.example/x402/cat/2/riff')).status, 404);
  reset({holder: '0x' + '42'.repeat(20)});
  const moved = await call(); assert.equal(moved.status, 404); assert.match((await moved.json()).error, /new holder/);
  reset();
  for (const body of [{}, {token: '0x12'}, {token: 7}, null, []]) assert.equal((await call({}, body)).status, 400, JSON.stringify(body));
  const g = await call({}, null, PATH, 'GET'); assert.equal(g.status, 200);
  const d = await g.json(); assert.equal(d.payTo, WALLET); assert.equal(d.price, 0.01);
  assert.equal(W.calls.length, 0);
});

test('paid, the market settles and the chain shows it: the riff with that transaction; verify and settle went to the market\'s facilitator only', async () => {
  reset({chain: {state: 'used', to: WALLET, value: 10000n, tx: TX}});
  const n = '0x' + 'a1'.repeat(32), r = await call(pay(n));
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.match(b.riff, /^\$/); assert.equal(b.by, 'JazzCat #1');
  assert.deepEqual([b.payment.tx, b.payment.paidTo, b.payment.price], [TX, WALLET, 0.01]);
  assert.deepEqual(W.calls, [DIRECT_FACILITATOR + '/verify', DIRECT_FACILITATOR + '/settle']);
  assert.equal(JSON.parse(Buffer.from(r.headers.get('payment-response'), 'base64').toString()).transaction, TX);
  assert.deepEqual({...claimOf(n)}, {tx: TX, pay_to: WALLET.toLowerCase(), value: '10000'});
});

test('the market says settled, the chain decides (review-2 + shell P3): unconfirmed or wrong is never delivered and never "not charged"', async () => {
  const run = async (n, chain) => { reset({chain: {to: WALLET, value: 10000n, ...chain}});
    const t0 = Date.now(), r = await call(pay(n)); return {status: r.status, body: await r.json(), claim: claimOf(n), ms: Date.now() - t0}; };
  // the chain doesn't show it (read again twice, 1.5 s apart): kept, checking
  let o = await run('0x' + 'c2'.repeat(32), {state: 'unused'});
  assert.equal(o.status, 502); assert.match(o.body.error, /may have gone through/); assert.ok(o.claim); assert.equal(o.claim.tx, null);
  assert.ok(o.ms >= 2900, `read again before giving up (${o.ms} ms)`);
  // used, but of another amount or to another payee: kept, no riff
  o = await run('0x' + 'c3'.repeat(32), {state: 'used', value: 1n, tx: TX}); assert.equal(o.status, 502); assert.equal(o.claim.tx, null);
  o = await run('0x' + 'c4'.repeat(32), {state: 'used', to: CITY, tx: TX}); assert.equal(o.status, 502);
  // the chain shows it under another transaction (the same authorization, exactly as priced): delivered with the chain's
  o = await run('0x' + 'c5'.repeat(32), {state: 'used'}); assert.equal(o.status, 200); assert.equal(o.body.payment.tx, CHAIN_TX); assert.equal(o.claim.tx, CHAIN_TX);
});

test('paid, not valid: no riff, no settle', async () => {
  reset({verify: {isValid: false, invalidReason: 'invalid_exact_evm_payload_signature'}});
  const r = await call(pay('0x' + 'a2'.repeat(32)));
  assert.equal(r.status, 402); assert.equal(W.riffs, 0); assert.deepEqual(W.calls, [DIRECT_FACILITATOR + '/verify']);
});

test('paid, the riff fails: not charged, no settle, the claim released', async () => {
  reset({riffThrows: true});
  const n = '0x' + 'a3'.repeat(32), r = await call(pay(n));
  assert.equal(r.status, 503); assert.equal((await r.json()).paid, false);
  assert.deepEqual(W.calls, [DIRECT_FACILITATOR + '/verify']); assert.equal(claimOf(n), undefined);
});

test('the settle doesn\'t come back with a transaction: the chain decides', async () => {
  const run = async (n, settle, chain = {}) => { reset({settle, chain: {state: 'unread', to: WALLET, value: 10000n, ...chain}});
    const r = await call(pay(n)); return {status: r.status, body: await r.json(), claim: claimOf(n)}; };
  // a refusal before any broadcast, the chain reads it unused: nothing charged, released
  let o = await run('0x' + 'b1'.repeat(32), () => ({success: false, errorReason: 'daily_limit', transaction: ''}), {state: 'unused'});
  assert.equal(o.status, 402); assert.match(o.body.error, /Nothing was charged/); assert.equal(o.claim, undefined);
  // the same refusal, the chain unread: never "nothing charged"; kept
  o = await run('0x' + 'b2'.repeat(32), () => ({success: false, errorReason: 'daily_limit', transaction: ''}));
  assert.equal(o.status, 502); assert.doesNotMatch(o.body.error, /Nothing was charged/); assert.ok(o.claim);
  // invalid_transaction_state (also given after a broadcast it couldn't confirm), the chain unused: kept, checking
  o = await run('0x' + 'b3'.repeat(32), () => ({success: false, errorReason: 'invalid_transaction_state', transaction: ''}), {state: 'unused'});
  assert.equal(o.status, 502); assert.match(o.body.error, /may have gone through/); assert.ok(o.claim); assert.equal(o.claim.tx, null);
  // no answer (a timeout), the chain shows exactly the price to the Cat's wallet: the riff goes out with the chain's transaction
  o = await run('0x' + 'b4'.repeat(32), () => Error('The operation was aborted'), {state: 'used'});
  assert.equal(o.status, 200); assert.equal(o.body.payment.tx, CHAIN_TX); assert.equal(o.claim.tx, CHAIN_TX);
  // no answer, the chain unread: kept, checking
  o = await run('0x' + 'b5'.repeat(32), () => Error('The operation was aborted'));
  assert.equal(o.status, 502); assert.ok(o.claim);
  // success without a transaction hash, the chain unused: kept, checking (never "settled" without a transaction)
  o = await run('0x' + 'b6'.repeat(32), () => ({success: true, transaction: ''}), {state: 'unused'});
  assert.equal(o.status, 502); assert.ok(o.claim);
  // used, but to another payee or of another amount: kept, no riff
  o = await run('0x' + 'b7'.repeat(32), () => ({success: false, errorReason: 'daily_limit'}), {state: 'used', to: CITY});
  assert.equal(o.status, 502); assert.equal(o.claim.tx, null);
  o = await run('0x' + 'b8'.repeat(32), () => Error('aborted'), {state: 'used', value: 1n});
  assert.equal(o.status, 502);
  // a refusal before broadcast but the chain shows it paid (spent some other way, exactly as priced): delivered
  o = await run('0x' + 'b9'.repeat(32), () => ({success: false, errorReason: 'daily_limit'}), {state: 'used'});
  assert.equal(o.status, 200); assert.equal(o.body.payment.tx, CHAIN_TX);
});

test('other routes are unchanged: a paid tool to a payee outside the City, the settle failing, still answers 402 with no chain read', async () => {
  reset({settle: () => ({success: false, errorReason: 'invalid_transaction_state'})});
  const other = '0x' + '42'.repeat(20), reads = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => { const url = String(input);
    if (url.startsWith(CREDIT_SOURCE)) return Response.json({schema: 'njc-credit-file/v2', subject: {cat: 1}, stages: {}, answer: {limitUsdg: 5}});
    if (init.body && !/\/(verify|settle)$/.test(url)) reads.push(...[].concat(JSON.parse(init.body)).map(x => x.params?.[0]?.data?.slice(0, 10)));
    return before(input, init); };
  try {
    const h = {'x-payment': Buffer.from(JSON.stringify({x402Version: 1, scheme: 'exact', network: 'robinhood',
      payload: {signature: SIG, authorization: {from: PAYER, to: other, value: '250000', validAfter: '0', validBefore: '9999999999', nonce: '0x' + 'c1'.repeat(32)}}})).toString('base64')};
    const r = await worker.fetch(new Request('https://fixture.example/x402/credit-certificate?cat=1', {headers: h}), {CITY_WALLET: other, CERT_KEY: '0x' + '07'.repeat(32), QDB}, {});
    assert.equal(r.status, 402); assert.match((await r.json()).error, /invalid_transaction_state/);
    assert.ok(!reads.includes('0xe94a0102'), 'no authorizationState read: the chain decides only where a route asks');
    assert.ok(W.calls.every(u => !u.startsWith(DIRECT_FACILITATOR)), 'the default facilitator, not the market\'s');
  } finally { globalThis.fetch = before; }
});
