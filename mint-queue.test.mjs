// Mint jobs (mint-queue.mjs): every signed mint is decoded and checked before a job is stored (chain, to, contract, calldata,
// value, nonce, signature, one per wallet) with one stage read and no per-wallet reads. The fee is x402: a 402 names it, the job
// comes back with an X-PAYMENT USDG authorization (EIP-712), checked for signer, receiver, amount and window, plus balance and
// nonce in one read, stored with the job and never shown. A re-signed job replaces its old one by POST with replaces. The
// routes are dark unless MINT_JOBS is on, and the box's routes need its secret.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeMintTx, checkMintJob, checkAuthorization, paymentOffer, readPaymentHeader, authorizationSigner, usdgDomainSeparator, settlementRequest, transferWithAuthorizationData,
  mintJobsRoute, rlpDecode, MINT_FEE_MICRO, MINT_FACILITATOR, USDG, USDG_CHECKSUM} from './mint-queue.mjs';
import {mintPublicData, SEADROP, COLLECTION, FEE} from './mint-plan.mjs';
import {fakeChain, signTx, signAuth, xPayment, key, addressOf, NFT, START, PRICE, N, VIEM_RAW, VIEM_FROM, VIEM_AUTH} from './mint-fixture.mjs';
import worker from './worker.mjs';

const CAT_WALLET = '0x' + 'ca'.repeat(20), BUYER = key(900), PAYER = addressOf(BUYER);
const job = (signedTxs, over = {}) => ({nftContract: NFT, startTime: START, signedTxs, cat: 7, payment: {from: PAYER}, ...over});
const keys = n => Array.from({length: n}, (_, i) => key(i));
const rich = (over = {}) => fakeChain({usdg: {[PAYER]: 10_000_000_000n}, ...over});

test('decodes what a browser wallet library signs: viem\'s raw recovers its sender and hash', () => {
  const t = decodeMintTx(VIEM_RAW);
  assert.equal(t.from, VIEM_FROM); assert.equal(t.chainId, 4663n); assert.equal(t.nonce, 0n); assert.equal(t.to, SEADROP);
  assert.equal(t.data, mintPublicData(NFT, FEE, 3)); assert.equal(t.value, 600000000000000n);
  const k = key(1), t2 = decodeMintTx(signTx(k));
  assert.equal(t2.from, addressOf(k));
});

test('a job of good signed mints is accepted, with each wallet and hash', async () => {
  const c = fakeChain(), ks = keys(3);
  const r = await checkMintJob(job(ks.map(k => signTx(k))), {rpc: c.rpc});
  assert.equal(r.code, undefined, r.error);
  assert.deepEqual(r.txs.map(t => t.sender), ks.map(addressOf));
  assert.equal(r.job.count, 3); assert.equal(r.job.nfts, 3); assert.equal(r.job.priceWei, String(PRICE));
  // KB 12-04: no per-wallet reads from the worker: one batched stage read, nothing else
  assert.equal(c.log.filter(([m]) => m === 'eth_getTransactionCount').length, 0);
  assert.equal(c.log.filter(([m]) => m === 'eth_getBlockByNumber').length, 1);
});

test('wrong chain, wrong to, wrong contract, wrong value, a third-party minter, a disallowed fee recipient, an over-limit quantity: refused', async () => {
  const c = fakeChain(), k = key(9);
  const cases = [
    [{chainId: 1}, 'WRONG_CHAIN'],
    [{to: '0x' + '11'.repeat(20)}, 'WRONG_TO'],
    [{data: mintPublicData('0x' + '22'.repeat(20), FEE, 1)}, 'WRONG_CONTRACT'],
    [{value: PRICE + 1n}, 'WRONG_VALUE'],
    [{data: mintPublicData(NFT, FEE, 1).slice(0, 10 + 128) + '33'.repeat(12).padStart(64, '0') + mintPublicData(NFT, FEE, 1).slice(10 + 192)}, 'BAD_CALLDATA'],
    [{data: mintPublicData(NFT, '0x' + '44'.repeat(20), 1)}, 'BAD_CALLDATA'],
    [{data: mintPublicData(NFT, FEE, 11), value: PRICE * 11n}, 'OVER_WALLET_CAP'],
    [{data: mintPublicData(NFT, FEE, 1) + '3d958fe2'}, 'BAD_CALLDATA'],
    [{nonce: 1}, 'NONCE_NOT_ZERO'],
    [{maxFee: 1_000_000n}, 'FEE_TOO_LOW'],
  ];
  for (const [over, code] of cases) assert.equal((await checkMintJob(job([signTx(k, over)]), {rpc: c.rpc})).code, code, JSON.stringify(over, (_, v) => typeof v === 'bigint' ? String(v) : v));
});

test('JazzCats and a moved start are refused; a used nonce is left to the box sender', async () => {
  const c = fakeChain();
  assert.equal((await checkMintJob(job([signTx(key(1), {data: mintPublicData(COLLECTION, FEE, 1)})], {nftContract: COLLECTION}), {rpc: c.rpc})).code, 'JAZZCATS_REFUSED');
  assert.equal(c.log.length, 0);
  assert.equal((await checkMintJob(job([signTx(key(1))], {startTime: START + 1}), {rpc: c.rpc})).code, 'START_MISMATCH');
  const used = fakeChain({nonces: {[addressOf(key(2))]: 1}});
  assert.equal((await checkMintJob(job([signTx(key(1)), signTx(key(2))]), {rpc: used.rpc})).code, undefined, 'the worker no longer reads nonces');
  assert.equal(used.log.filter(([m]) => m === 'eth_getTransactionCount').length, 0);
});

test('the same wallet twice, or the same transaction twice, is refused', async () => {
  const c = fakeChain(), k = key(3);
  const r = await checkMintJob(job([signTx(k), signTx(k, {gas: 200_000n})]), {rpc: c.rpc});
  assert.equal(r.code, 'DUPLICATE_SENDER'); assert.match(r.error, /transaction 2/);
  const raw = signTx(k);
  assert.equal((await checkMintJob(job([raw, raw]), {rpc: c.rpc})).code, 'DUPLICATE_TX');
  assert.equal((await checkMintJob(job([signTx(key(4))], {payment: {from: addressOf(key(4))}}), {rpc: c.rpc})).code, 'BAD_INPUT', 'the payer is not a minting wallet');
});

test('bad signatures: high s, yParity out of range, r or s zero or over n; malformed and other-type transactions', async () => {
  const k = key(5);
  const highS = signTx(k, {}, v => { v.s = N - v.s; v.yParity ^= 1n; });
  assert.throws(() => decodeMintTx(highS), e => e.code === 'BAD_SIGNATURE' && /high s/.test(e.message));
  assert.throws(() => decodeMintTx(signTx(k, {}, v => { v.yParity = 2n; })), e => e.code === 'BAD_SIGNATURE');
  assert.throws(() => decodeMintTx(signTx(k, {}, v => { v.r = 0n; })), e => e.code === 'BAD_SIGNATURE');
  assert.throws(() => decodeMintTx(signTx(k, {}, v => { v.s = 0n; })), e => e.code === 'BAD_SIGNATURE');
  assert.throws(() => decodeMintTx(signTx(k, {}, v => { v.r = N; })), e => e.code === 'BAD_SIGNATURE');
  // a flipped parity recovers some other wallet: never this one
  const flipped = decodeMintTx(signTx(k, {}, v => { v.yParity ^= 1n; }));
  assert.notEqual(flipped.from, addressOf(k));
  const good = signTx(k);
  for (const raw of [good.slice(0, -2), good + '00', '0x01' + good.slice(4), '0x04' + good.slice(4), 'nothex', good.slice(0, 3)]) assert.throws(() => decodeMintTx(raw), e => ['BAD_TX', 'BAD_SIGNATURE'].includes(e.code), raw.slice(0, 12));
  const c = fakeChain();
  const r = await checkMintJob(job([signTx(key(6)), highS]), {rpc: c.rpc});
  assert.equal(r.code, 'BAD_SIGNATURE'); assert.match(r.error, /^transaction 2: /);
  assert.throws(() => rlpDecode(new Uint8Array([0x81, 0x05])), /canonical/);
});

test('payment: the USDG EIP-712 domain is the one on chain, and a viem-signed authorization recovers its signer', () => {
  assert.equal(usdgDomainSeparator(), '0x7a3d7400b27830f4f91c2c16a082486d67c1befecaec2f53b33f1f35d5b62036', 'DOMAIN_SEPARATOR() read from USDG on Robinhood Chain, 12-04');
  assert.equal(authorizationSigner(VIEM_AUTH.authorization, VIEM_AUTH.signature), VIEM_FROM);
  assert.notEqual(authorizationSigner({...VIEM_AUTH.authorization, value: '6000001'}, VIEM_AUTH.signature), VIEM_FROM, 'a changed amount is someone else\'s signature');
  const sig = VIEM_AUTH.signature, s = BigInt('0x' + sig.slice(66, 130));
  assert.equal(authorizationSigner(VIEM_AUTH.authorization, sig.slice(0, 130) + '01'), null, 'v is 27 or 28');
  assert.equal(authorizationSigner(VIEM_AUTH.authorization, sig.slice(0, 66) + (N - s).toString(16).padStart(64, '0') + '1c'), null, 'high s refused');
  assert.equal(authorizationSigner(VIEM_AUTH.authorization, '0x1234'), null);
  const k = key(77), a = {from: addressOf(k), to: CAT_WALLET, value: '2000000', validAfter: '0', validBefore: String(START + 3600), nonce: '0x' + '11'.repeat(32)};
  assert.equal(authorizationSigner(a, signAuth(k, a)), addressOf(k));
});

test('the 402: exact USDG on Robinhood Chain to the Cat\'s wallet, N × 2 USDG, good until an hour after the open', () => {
  const now = (START - 7200) * 1000, o = paymentOffer({micro: 6_000_000, catWallet: CAT_WALLET, startTime: START, now, resource: 'https://w.example/mint/jobs'});
  assert.equal(o.x402Version, 1); assert.equal(o.code, 'PAYMENT_REQUIRED'); assert.equal(o.accepts.length, 1);
  const [a] = o.accepts;
  assert.deepEqual([a.scheme, a.network, a.asset, a.payTo, a.maxAmountRequired, a.maxTimeoutSeconds], ['exact', 'robinhood', USDG_CHECKSUM, CAT_WALLET, '6000000', 7200 + 3600]);
  assert.deepEqual(a.extra, {name: 'Global Dollar', version: '1'});
  const r = paymentOffer({micro: 2_000_000, catWallet: CAT_WALLET, startTime: START, now, resource: 'x', carriedMicro: 6_000_000, replaces: 'ab'.repeat(16)});
  assert.equal(r.replaces, 'ab'.repeat(16)); assert.equal(r.carriedUsdg, 6); assert.equal(r.accepts[0].maxAmountRequired, '2000000');
});

test('payment checks: signer, receiver, amount, window, nonce; then one read for balance and the nonce unused', async () => {
  const c = rich(), ctx = {payer: PAYER, catWallet: CAT_WALLET, micro: 6_000_000, startTime: START, rpc: c.rpc};
  const p = xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000});
  const ok = await checkAuthorization(readPaymentHeader(p.header), ctx);
  assert.deepEqual(Object.keys(ok.authorization).sort(), ['from', 'nonce', 'to', 'validAfter', 'validBefore', 'value']); assert.equal(ok.signature, p.signature);
  const reads = c.log.filter(([m]) => m === 'eth_call'); assert.equal(reads.length, 2, 'balanceOf + authorizationState, one batch');
  assert.ok(reads.every(([, q]) => q[0].to === USDG));
  const bad = async (pay, re, over = {}) => { await assert.rejects(checkAuthorization(pay, {...ctx, ...over}), e => re.test(e.message) && typeof e.code === 'string', String(re)); };
  await bad(xPayment(BUYER, {to: '0x' + 'dd'.repeat(20), value: 6_000_000}), /the Cat's wallet is/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 4_000_000}), /is 4 USDG; this job asks for 6 USDG/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, validBefore: START + 3599}), /an hour after the open/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, validAfter: START + 1}), /no later than the open/);
  await bad(xPayment(key(901), {to: CAT_WALLET, value: 6_000_000}), /not the paying wallet/);
  const forged = xPayment(key(901), {to: CAT_WALLET, value: 6_000_000}); forged.authorization.from = PAYER;
  await bad(forged, /signature is not the paying wallet's/);
  const poor = fakeChain({usdg: {[PAYER]: 5_999_999n}});
  await assert.rejects(checkAuthorization(p, {...ctx, rpc: poor.rpc}), /holds 5.999999 USDG; the job needs 6 USDG/);
  await assert.rejects(checkAuthorization(p, {...ctx, rpc: rich({usedNonces: new Set([p.authorization.nonce])}).rpc}), /already used or cancelled/);
  assert.throws(() => readPaymentHeader('%%%'), e => e.code === 'BAD_PAYMENT');
  assert.throws(() => readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'base'}).header), /exact USDG payment on Robinhood Chain/);
  assert.deepEqual(readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'eip155:4663'}).header).authorization.value, '6000000');
});

test('settlement: the exact /verify and /settle body the worker\'s x402Charge sends, to the City\'s facilitator; the direct call data', () => {
  assert.match(readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'), new RegExp(`FACILITATOR = '${MINT_FACILITATOR.replace(/\./g, '\\.')}'`), 'the same facilitator as x402Charge');
  const r = settlementRequest(VIEM_AUTH, {job: 'ab'.repeat(16)});
  assert.equal(r.verify, 'https://x402.t0ll.xyz/verify'); assert.equal(r.settle, 'https://x402.t0ll.xyz/settle');
  assert.deepEqual(r.body.paymentPayload, {x402Version: 1, scheme: 'exact', network: 'robinhood', payload: VIEM_AUTH});
  assert.deepEqual({...r.body.paymentRequirements, description: undefined, resource: undefined}, {scheme: 'exact', network: 'robinhood', maxAmountRequired: '6000000',
    description: undefined, resource: undefined, mimeType: 'application/json', payTo: VIEM_AUTH.authorization.to, maxTimeoutSeconds: 300, asset: USDG_CHECKSUM, extra: {name: 'Global Dollar', version: '1'}});
  assert.equal(r.body.x402Version, 1);
  const d = transferWithAuthorizationData(VIEM_AUTH);
  assert.equal(d.slice(0, 10), '0xe3ee160e'); assert.equal(d.length, 10 + 9 * 64);
  assert.equal(BigInt('0x' + d.slice(10 + 6 * 64, 10 + 7 * 64)), 27n);
});

const SECRET = 'test-sender-secret';
const req = (path, init = {}) => new Request('https://worker.example' + path, init);
function routeEnv(over = {}) {
  const db = d1(new DatabaseSync(':memory:'));
  // D1's batch is one transaction; the shared test binding has no batch, so this one adds it for these routes.
  db.batch = async stmts => { const out = []; for (const s of stmts) out.push(await s.run()); return out; };
  return {MINT_JOBS: 'on', QDB: db, MINT_SENDER_SECRET: SECRET, ...over};
}
const post = (path, body, headers = {}) => req(path, {method: 'POST', headers, body: JSON.stringify(body)});
const auth = {authorization: 'Bearer ' + SECRET};
const pay = (value, seed = 'n', k = BUYER, over = {}) => ({'X-PAYMENT': xPayment(k, {to: CAT_WALLET, value, nonceSeed: seed, ...over}).header});

test('routes: dark unless MINT_JOBS is on (also through the worker)', async () => {
  const c = fakeChain();
  assert.equal((await mintJobsRoute(post('/mint/jobs', {}), {}, {rpc: c.rpc})).status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs/due'), {}, {waitUntil() {}})).status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs', {method: 'POST', body: '{}'}), {}, {waitUntil() {}})).status, 404);
  assert.equal((await mintJobsRoute(post('/mint/jobs', {}), routeEnv(), {rpc: c.rpc})).status, 400, 'open: an empty job is checked and refused (the page\'s probe)');
});

test('routes: 402, then the same job with X-PAYMENT is queued; the box gets mints and payment only with the secret; the public status shows neither', async () => {
  const c = rich(), env = routeEnv(), ks = keys(3), raws = ks.map(k => signTx(k));
  const at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const unpaid = await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at));
  assert.equal(unpaid.status, 402);
  const offer = await unpaid.json();
  assert.equal(offer.accepts[0].maxAmountRequired, '6000000'); assert.equal(offer.accepts[0].payTo, CAT_WALLET); assert.equal(offer.accepts[0].maxTimeoutSeconds, 7200);
  assert.deepEqual(JSON.parse(atob(unpaid.headers.get('payment-required'))).accepts, offer.accepts);
  const wrong = await mintJobsRoute(post('/mint/jobs', job(raws), pay(4_000_000)), env, deps(at));
  assert.equal(wrong.status, 402); assert.equal((await wrong.json()).code, 'BAD_PAYMENT');
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000)), env, deps(at));
  assert.equal(posted.status, 201);
  const p = await posted.json();
  assert.equal(p.status, 'queued'); assert.equal(p.mints, 3); assert.deepEqual(p.payment, {status: 'authorized', usdg: 6, to: CAT_WALLET, settles: 'only if every mint of the job is sent at the open'});
  assert.equal(c.log.filter(([m]) => m === 'eth_getTransactionCount').length, 0, 'no per-wallet reads from the worker');
  assert.equal((await (await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at))).json()).existing, true, 'the same job again is the same job');
  // one of its wallets in a new job, or its payment authorization on a new job: refused
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([raws[0], signTx(key(40))]), pay(4_000_000, 'other')), env, deps(at))).status, 409);
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([signTx(key(42))]), pay(2_000_000, 'n')), env, deps(at))).status, 409, 'the stored nonce');
  const bad = await mintJobsRoute(post('/mint/jobs', job([signTx(key(43), {chainId: 1})])), env, deps(at));
  assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'WRONG_CHAIN');
  // due: secret only, within the minute before the open, with the payment for settling
  assert.equal((await mintJobsRoute(req('/mint/jobs/due'), env, deps(at))).status, 401);
  assert.equal((await mintJobsRoute(req('/mint/jobs/due', {headers: {authorization: 'Bearer wrong'}}), env, deps(at))).status, 401);
  assert.equal((await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), routeEnv({MINT_SENDER_SECRET: undefined}), deps(at))).status, 401, 'no secret set: closed');
  assert.deepEqual((await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps(at))).json()).jobs, []);
  const due = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.equal(due.jobs.length, 1); assert.equal(due.jobs[0].id, p.job); assert.equal(due.jobs[0].count, 3); assert.equal(due.jobs[0].feeMicro, 6_000_000);
  assert.deepEqual(due.jobs[0].txs.map(t => t.raw), raws.map(r => r.toLowerCase()));
  const x = xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000});
  assert.deepEqual(due.jobs[0].payment, [{part: 0, valueMicro: 6_000_000, authorization: x.authorization, signature: x.signature}]);
  // the public status: counts, never a signed transaction or a payment signature
  const status = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(status.status, 'queued'); assert.deepEqual(status.txs, {queued: 3}); assert.equal(status.payment, 'authorized');
  assert.doesNotMatch(JSON.stringify(status), /0x02f8|signature|authorization|nonce/);
  // the sender reports: sent with the payment settled, then done; a fee waived shows as such
  const hashes = due.jobs[0].txs.map(t => t.hash), tx = '0x' + '5e'.repeat(32);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'done'}), env, deps(at))).status, 401);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'sent', payment: [{part: 0, status: 'settled', tx}],
    txs: hashes.map(hash => ({hash, status: 'sent'}))}, auth), env, deps(at))).status, 200);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'done', note: '2 minted, 1 reverted',
    txs: [{hash: hashes[0], status: 'minted', block: 100}, {hash: hashes[1], status: 'minted', block: 100}, {hash: hashes[2], status: 'reverted', block: 101}]}, auth), env, deps(at))).status, 200);
  const after = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(after.status, 'done'); assert.equal(after.payment, 'settled'); assert.deepEqual(after.txs, {minted: 2, reverted: 1}); assert.equal(after.note, '2 minted, 1 reverted');
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'paid'}, auth), env, deps(at))).status, 400);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, payment: [{part: 0, status: 'stolen'}]}, auth), env, deps(at))).status, 400);
  const w = await (await mintJobsRoute(post('/mint/jobs', job([signTx(key(45)), signTx(key(46))]), pay(4_000_000, 'w')), env, deps(at))).json();
  await mintJobsRoute(post('/mint/jobs/report', {job: w.job, status: 'sent', payment: [{part: 0, status: 'waived', error: 'partial, fee waived: 1 of 2 mints were sent'}]}, auth), env, deps(at));
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + w.job), env, deps(at))).json()).payment, 'partial, fee waived');
  // within 90 s of the open, a new job is not taken
  const late = await mintJobsRoute(post('/mint/jobs', job([signTx(key(44))])), env, deps((START - 60) * 1000));
  assert.equal(late.status, 400); assert.equal((await late.json()).code, 'TOO_LATE');
});

test('re-sign: resign_needed with its reason on the job; the re-signed job replaces it by POST with replaces, carrying the payment', async () => {
  const c = rich(), env = routeEnv(), ks = keys(3), raws = ks.map(k => signTx(k)), at = (START - 3600) * 1000;
  const deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000, 'first')), env, deps(at))).json();
  // the box's queued list: secret only, mints without payment, and not jobs inside the last 90 s
  assert.equal((await mintJobsRoute(req('/mint/jobs/queued'), env, deps(at))).status, 401);
  const queued = await (await mintJobsRoute(req('/mint/jobs/queued', {headers: auth}), env, deps(at))).json();
  assert.equal(queued.jobs.length, 1); assert.equal(queued.jobs[0].payment, undefined); assert.equal(queued.jobs[0].txs.length, 3);
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/queued', {headers: auth}), env, deps((START - 60) * 1000))).json()).jobs.length, 0);
  // the re-simulation's per-mint report (no job status): the job reads resign_needed, with the reason
  const [h0] = queued.jobs[0].txs.map(t => t.hash), reason = 'Signed with too little gas for the network\'s current data cost. Plan again and sign this mint again with the new gas limit.';
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: h0, status: 'resign_needed', error: reason}]}, auth), env, deps(at))).status, 200);
  const st = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json();
  assert.equal(st.status, 'resign_needed'); assert.equal(st.reason, `1 of 3 mints need signing again: ${reason}`);
  assert.deepEqual(st.attention, [{wallet: addressOf(ks[0]), status: 'resign_needed', reason}]);
  // the re-signed job, same wallets, more gas: no new payment needed, the old authorization carries over
  const again = ks.map(k => signTx(k, {gas: 600_000n}));
  const notPayer = await mintJobsRoute(post('/mint/jobs', {...job(again), payment: {from: addressOf(key(901))}, replaces: id}), env, deps(at));
  assert.equal(notPayer.status, 403); assert.equal((await notPayer.json()).code, 'NOT_PAYER');
  const rep = await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: id}), env, deps(at));
  assert.equal(rep.status, 201);
  const r2 = await rep.json();
  assert.equal(r2.replaces, id); assert.equal(r2.payment.carriedUsdg, 6); assert.notEqual(r2.job, id);
  const old = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json();
  assert.equal(old.status, 'replaced'); assert.equal(old.payment, 'moved to ' + r2.job); assert.deepEqual(old.txs, {replaced: 3});
  const due = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due.jobs.map(j => j.id), [r2.job], 'the replaced job is never sent or settled');
  assert.equal(due.jobs[0].payment.length, 1); assert.equal(due.jobs[0].payment[0].authorization.nonce, xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, nonceSeed: 'first'}).authorization.nonce);
  assert.deepEqual(due.jobs[0].txs.map(t => t.raw), again.map(r => r.toLowerCase()));
  // a replaced job can't be replaced again; the new one can, and with a fourth wallet it asks only for the difference
  assert.equal((await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 700_000n}))), replaces: id}), env, deps(at))).status, 409);
  const four = [...ks, key(60)].map(k => signTx(k, {gas: 650_000n}));
  const diff = await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}), env, deps(at));
  assert.equal(diff.status, 402);
  const d = await diff.json(); assert.equal(d.accepts[0].maxAmountRequired, '2000000'); assert.equal(d.carriedUsdg, 6); assert.equal(d.replaces, r2.job);
  const r3 = await (await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}, pay(2_000_000, 'diff')), env, deps(at))).json();
  assert.equal(r3.mints, 4);
  const due3 = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due3.jobs[0].payment.map(p => [p.part, p.valueMicro]), [[0, 6_000_000], [1, 2_000_000]]);
  // a replacement that repeats an unchanged signed mint for one wallet is fine: the old job's hashes are released
  const partial = [signTx(ks[0], {gas: 650_000n}), signTx(ks[1], {gas: 900_000n}), signTx(ks[2], {gas: 900_000n}), signTx(key(60), {gas: 650_000n})];
  const r4 = await mintJobsRoute(post('/mint/jobs', {...job(partial), replaces: r3.job}), env, deps(at));
  assert.equal(r4.status, 201, JSON.stringify(await r4.clone().json()));
  // a signed mint stored in a finished job is refused cleanly (409), not half-written
  await mintJobsRoute(post('/mint/jobs/report', {job: (await r4.json()).job, status: 'aborted'}, auth), env, deps(at));
  const dupe = await mintJobsRoute(post('/mint/jobs', job([partial[1]]), pay(2_000_000, 'dupe')), env, deps(at));
  assert.equal(dupe.status, 409); assert.equal((await dupe.json()).code, 'DUPLICATE_TX');
  // a replacement hiring another Cat: the old authorization pays the old Cat, so it is not carried; the full fee is asked
  const env3 = routeEnv(), first = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000, 'c3')), env3, deps(at))).json();
  const otherCat = await mintJobsRoute(post('/mint/jobs', {...job(again), cat: 8, replaces: first.job}), env3, {...deps(at), catWallet: async n => n === 8 ? '0x' + 'cb'.repeat(20) : CAT_WALLET});
  assert.equal(otherCat.status, 402); const oc = await otherCat.json(); assert.equal(oc.accepts[0].maxAmountRequired, '6000000'); assert.equal(oc.accepts[0].payTo, '0x' + 'cb'.repeat(20));
  // an authorization that ends too soon for the (moved) open is not carried: the whole fee is asked again
  const env2 = routeEnv(), short = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000, 's', BUYER, {validBefore: START + 3600})), env2, deps(at))).json();
  await env2.QDB.prepare('UPDATE njc_mint_pay SET valid_before=? WHERE job=?').bind(START + 10, short.job).run();
  const full = await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: short.job}), env2, deps(at));
  assert.equal(full.status, 402); assert.equal((await full.json()).accepts[0].maxAmountRequired, '6000000');
});
