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
import {decodeMintTx, checkMintJob, checkAuthorizations, paymentOffer, readPaymentHeader, feeChunks, txInserts, cancelText, messageSigner, TX_ROWS_PER_INSERT, OPEN_CAP, authorizationSigner, usdgDomainSeparator, settlementRequest, transferWithAuthorizationData,
  mintJobsRoute, rlpDecode, MINT_FEE_MICRO, MINT_FACILITATOR, USDG, USDG_CHECKSUM} from './mint-queue.mjs';
import {mintPublicData, SEADROP, COLLECTION, FEE} from './mint-plan.mjs';
import {fakeChain, signTx, signAuth, xPayment, xPayments, signMessage, key, addressOf, NFT, START, PRICE, N, VIEM_RAW, VIEM_FROM, VIEM_AUTH} from './mint-fixture.mjs';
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

test('the 402: accepts[0] the shared terms, chunks of up to 50 wallets in wallet order, each with its amount', () => {
  assert.deepEqual(feeChunks(3), [{chunk: 0, first: 0, last: 2, wallets: 3, micro: 6_000_000}]);
  assert.deepEqual(feeChunks(120).map(c => [c.first, c.last, c.micro]), [[0, 49, 100_000_000], [50, 99, 100_000_000], [100, 119, 40_000_000]]);
  assert.equal(feeChunks(500).length, 10); assert.ok(feeChunks(500).every(c => c.micro <= 100_000_000), 'never over the facilitator\'s ceiling');
  const now = (START - 7200) * 1000, owe = n => feeChunks(n).map(c => ({...c, owe: c.micro}));
  const o = paymentOffer({chunks: owe(120), catWallet: CAT_WALLET, startTime: START, now, resource: 'https://w.example/mint/jobs'});
  assert.equal(o.x402Version, 1); assert.equal(o.code, 'PAYMENT_REQUIRED'); assert.equal(o.accepts.length, 1); assert.match(o.note, /array of payloads, one per chunk/);
  const [a] = o.accepts;
  assert.deepEqual([a.scheme, a.network, a.asset, a.payTo, a.maxAmountRequired, a.maxTimeoutSeconds], ['exact', 'robinhood', USDG_CHECKSUM, CAT_WALLET, '240000000', 7200 + 3600]);
  assert.deepEqual(a.extra, {name: 'Global Dollar', version: '1'}); assert.match(a.description, /You pay only for mints we send; if we fail to send, you pay nothing/);
  assert.deepEqual(o.chunks.map(c => [c.wallets, c.maxAmountRequired, c.first, c.last]), [[50, '100000000', 1, 50], [50, '100000000', 51, 100], [20, '40000000', 101, 120]]);
  const r = paymentOffer({chunks: [{...feeChunks(4)[0], owe: 2_000_000}], catWallet: CAT_WALLET, startTime: START, now, resource: 'x', carriedMicro: 6_000_000, replaces: 'ab'.repeat(16)});
  assert.equal(r.replaces, 'ab'.repeat(16)); assert.equal(r.carriedUsdg, 6); assert.deepEqual(r.chunks.map(c => [c.wallets, c.maxAmountRequired]), [[4, '2000000']]);
});

test('payment checks: per chunk signer, receiver, amount, window, nonce; then one read for the balance of all and every nonce unused', async () => {
  const owe = n => feeChunks(n).map(c => ({...c, owe: c.micro})), c = rich(), ctx = {payer: PAYER, catWallet: CAT_WALLET, chunks: owe(3), startTime: START, rpc: c.rpc};
  const p = xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000});
  const [ok] = await checkAuthorizations(readPaymentHeader(p.header), ctx);
  assert.deepEqual(Object.keys(ok.authorization).sort(), ['from', 'nonce', 'to', 'validAfter', 'validBefore', 'value']); assert.equal(ok.signature, p.signature);
  const reads = c.log.filter(([m]) => m === 'eth_call'); assert.equal(reads.length, 2, 'balanceOf + authorizationState, one batch');
  assert.ok(reads.every(([, q]) => q[0].to === USDG));
  const bad = async (pay, re, over = {}) => { await assert.rejects(checkAuthorizations([pay], {...ctx, ...over}), e => re.test(e.message) && typeof e.code === 'string', String(re)); };
  await bad(xPayment(BUYER, {to: '0x' + 'dd'.repeat(20), value: 6_000_000}), /the Cat's wallet is/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 4_000_000}), /is 4 USDG; this asks for 6 USDG/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, validBefore: START + 3599}), /an hour after the open/);
  await bad(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, validAfter: START + 1}), /no later than the open/);
  await bad(xPayment(key(901), {to: CAT_WALLET, value: 6_000_000}), /not the paying wallet/);
  const forged = xPayment(key(901), {to: CAT_WALLET, value: 6_000_000}); forged.authorization.from = PAYER;
  await bad(forged, /signature is not the paying wallet's/);
  await assert.rejects(checkAuthorizations([p], {...ctx, rpc: fakeChain({usdg: {[PAYER]: 5_999_999n}}).rpc}), /holds 5.999999 USDG; the job needs 6 USDG/);
  await assert.rejects(checkAuthorizations([p], {...ctx, rpc: rich({usedNonces: new Set([p.authorization.nonce])}).rpc}), /already used or cancelled/);
  // three chunks: three payments in order, their own nonces, the balance read once for all (240 USDG)
  const three = xPayments(BUYER, {to: CAT_WALLET, values: [100e6, 100e6, 40e6]}), c3 = rich();
  const got = await checkAuthorizations(readPaymentHeader(three.header), {...ctx, chunks: owe(120), rpc: c3.rpc});
  assert.deepEqual(got.map(x => x.authorization.value), ['100000000', '100000000', '40000000']); assert.equal(c3.log.length, 4);
  await assert.rejects(checkAuthorizations(readPaymentHeader(three.header).slice(0, 2), {...ctx, chunks: owe(120)}), /Send 3 payments, one per chunk/);
  await assert.rejects(checkAuthorizations(readPaymentHeader(xPayments(BUYER, {to: CAT_WALLET, values: [40e6, 100e6, 100e6]}).header), {...ctx, chunks: owe(120)}), /payment 1 \(wallets 1-50\): the payment is 40 USDG; this asks for 100 USDG/);
  await assert.rejects(checkAuthorizations(readPaymentHeader(three.header), {...ctx, chunks: owe(120), rpc: fakeChain({usdg: {[PAYER]: 200_000_000n}}).rpc}), /holds 200 USDG; the job needs 240 USDG/);
  assert.throws(() => readPaymentHeader('%%%'), e => e.code === 'BAD_PAYMENT');
  assert.throws(() => readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'base'}).header), /exact USDG payments on Robinhood Chain/);
  assert.equal(readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'eip155:4663'}).header)[0].authorization.value, '6000000', 'a single payload is an array of one');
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
  assert.deepEqual(offer.chunks, [{index: 0, wallets: 3, maxAmountRequired: '6000000', carried: false, first: 1, last: 3}]);
  assert.deepEqual(JSON.parse(atob(unpaid.headers.get('payment-required'))).accepts, offer.accepts);
  const wrong = await mintJobsRoute(post('/mint/jobs', job(raws), pay(4_000_000)), env, deps(at));
  assert.equal(wrong.status, 402); assert.equal((await wrong.json()).code, 'BAD_PAYMENT');
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000)), env, deps(at));
  assert.equal(posted.status, 201);
  const p = await posted.json();
  assert.equal(p.status, 'queued'); assert.equal(p.mints, 3);
  assert.deepEqual(p.payment, {status: 'authorized', usdg: 6, to: CAT_WALLET, chunks: 1, settles: 'per chunk of up to 50 wallets, at the open. You pay only for mints we send; if we fail to send, you pay nothing.'});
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
  // a job moves only along its path: sent before firing does nothing; firing, then sent
  assert.equal((await (await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'sent'}, auth), env, deps(at))).json()).applied, false);
  assert.equal((await (await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'firing'}, auth), env, deps(at))).json()).applied, true);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'sent', payment: [{part: 0, status: 'settled', tx}],
    txs: hashes.map(hash => ({hash, status: 'sent'}))}, auth), env, deps(at))).status, 200);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'done', note: '2 minted, 1 reverted',
    txs: [{hash: hashes[0], status: 'minted', block: 100}, {hash: hashes[1], status: 'minted', block: 100}, {hash: hashes[2], status: 'reverted', block: 101}]}, auth), env, deps(at))).status, 200);
  const after = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(after.status, 'done'); assert.equal(after.payment, 'settled'); assert.deepEqual(after.txs, {minted: 2, reverted: 1}); assert.equal(after.note, '2 minted, 1 reverted');
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'paid'}, auth), env, deps(at))).status, 400);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, payment: [{part: 0, status: 'stolen'}]}, auth), env, deps(at))).status, 400);
  const w = await (await mintJobsRoute(post('/mint/jobs', job([signTx(key(45)), signTx(key(46))]), pay(4_000_000, 'w')), env, deps(at))).json();
  await mintJobsRoute(post('/mint/jobs/report', {job: w.job, status: 'sent', payment: [{part: 0, status: 'waived', error: '1 of 2 mints in the chunk were the City\'s to send and weren\'t'}]}, auth), env, deps(at));
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + w.job), env, deps(at))).json()).payment, 'waived');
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
  // a replaced job can't be replaced again; the new one can. With a fourth wallet its one chunk is 8 USDG: the 6 carried stay and
  // the 402 asks for the 2 USDG difference (the page's shape: every chunk, with what it still owes)
  assert.equal((await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 700_000n}))), replaces: id}), env, deps(at))).status, 409);
  const four = [...ks, key(60)].map(k => signTx(k, {gas: 650_000n}));
  const diff = await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}), env, deps(at));
  assert.equal(diff.status, 402);
  const d = await diff.json(); assert.deepEqual(d.chunks.map(c => [c.wallets, c.maxAmountRequired]), [[4, '2000000']]); assert.equal(d.carriedUsdg, 6); assert.equal(d.replaces, r2.job);
  const r3 = await (await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}, pay(2_000_000, 'diff')), env, deps(at))).json();
  assert.equal(r3.mints, 4);
  const due3 = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due3.jobs[0].payment.map(p => [p.part, p.valueMicro]), [[0, 6_000_000], [1, 2_000_000]], 'chunk 0: the carried 6 and the 2 top-up');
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
  assert.equal(otherCat.status, 402); const oc = await otherCat.json(); assert.equal(oc.accepts[0].maxAmountRequired, '6000000'); assert.equal(oc.accepts[0].payTo, '0x' + 'cb'.repeat(20)); assert.equal(oc.carriedUsdg, 0);
  // an authorization that ends too soon for the (moved) open is not carried: the whole fee is asked again
  const env2 = routeEnv(), short = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(6_000_000, 's', BUYER, {validBefore: START + 3600})), env2, deps(at))).json();
  await env2.QDB.prepare('UPDATE njc_mint_pay SET valid_before=? WHERE job=?').bind(START + 10, short.job).run();
  const full = await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: short.job}), env2, deps(at));
  assert.equal(full.status, 402); assert.equal((await full.json()).accepts[0].maxAmountRequired, '6000000');
});

test('chunks end to end: 120 wallets, a 402 for three chunks, X-PAYMENT with three payloads, three chunks stored; re-signs carry what still fits', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const ks = Array.from({length: 120}, (_, i) => key(1000 + i)), raws = ks.map(k => signTx(k));
  const offer = await (await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at))).json();
  assert.deepEqual(offer.chunks.map(c => [c.index, c.maxAmountRequired, c.first, c.last, c.carried]), [[0, '100000000', 1, 50, false], [1, '100000000', 51, 100, false], [2, '40000000', 101, 120, false]]);
  assert.equal(offer.accepts.length, 1); assert.equal(offer.accepts[0].maxAmountRequired, '240000000');
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), {'X-PAYMENT': xPayments(BUYER, {to: CAT_WALLET, values: [100e6, 100e6, 40e6]}).header}), env, deps(at));
  assert.equal(posted.status, 201); const p = await posted.json(); assert.equal(p.payment.chunks, 3); assert.equal(p.payment.usdg, 240);
  const due = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due.jobs[0].payment.map(x => [x.part, x.valueMicro]), [[0, 100e6], [10, 100e6], [20, 40e6]], 'part = chunk × 10 + slot'); assert.equal(due.jobs[0].txs.length, 120);
  // re-signed with the same 120 wallets: every chunk is covered, so no 402 and nothing to sign
  const same = ks.map(k => signTx(k, {gas: 450_000n}));
  const r0 = await mintJobsRoute(post('/mint/jobs', {...job(same), replaces: p.job}), env, deps(at));
  assert.equal(r0.status, 201); const j0 = await r0.json(); assert.equal(j0.payment.carriedUsdg, 240);
  // then with 10 more wallets: every chunk is listed; chunks 0 and 1 are carried whole (maxAmountRequired '0', their old
  // authorizations stay live), chunk 2 owes 20 (40 carried of 60): X-PAYMENT carries one payload, for chunk 2
  const more = [...ks, ...Array.from({length: 10}, (_, i) => key(2000 + i))].map(k => signTx(k, {gas: 500_000n}));
  const r = await mintJobsRoute(post('/mint/jobs', {...job(more), replaces: j0.job}), env, deps(at));
  assert.equal(r.status, 402); const o = await r.json();
  assert.deepEqual(o.chunks.map(c => [c.index, c.wallets, c.maxAmountRequired, c.carried]), [[0, 50, '0', true], [1, 50, '0', true], [2, 30, '20000000', true]]);
  assert.equal(o.carriedUsdg, 240); assert.equal(o.accepts[0].maxAmountRequired, '20000000');
  assert.equal(o.chunks.reduce((t, c) => t + c.wallets, 0), 130);
  const r2 = await (await mintJobsRoute(post('/mint/jobs', {...job(more), replaces: j0.job}, {'X-PAYMENT': xPayments(BUYER, {to: CAT_WALLET, values: [20e6], seed: 'c2'}).header}), env, deps(at))).json();
  assert.equal(r2.payment.carriedUsdg, 240);
  const due2 = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due2.jobs.map(j => j.id), [r2.job]); assert.deepEqual(due2.jobs[0].payment.map(x => [x.part, x.valueMicro]), [[0, 100e6], [10, 100e6], [20, 40e6], [21, 20e6]]);
  assert.equal((await env.QDB.prepare(`SELECT COUNT(*) AS n FROM njc_mint_pay WHERE status='void'`).first()).n, 0, 'nothing voided');
});

test('60 to 70 wallets asks for 20 USDG in all, not 120', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  const ks = Array.from({length: 70}, (_, i) => key(3000 + i));
  const first = await (await mintJobsRoute(post('/mint/jobs', job(ks.slice(0, 60).map(k => signTx(k))), {'X-PAYMENT': xPayments(BUYER, {to: CAT_WALLET, values: [100e6, 20e6], seed: 's60'}).header}), env, deps)).json();
  assert.equal(first.status, 'queued');
  const r = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 450_000n}))), replaces: first.job}), env, deps);
  assert.equal(r.status, 402); const o = await r.json();
  assert.equal(o.accepts[0].maxAmountRequired, '20000000'); assert.equal(o.carriedUsdg, 120);
  assert.deepEqual(o.chunks.map(c => [c.index, c.wallets, c.maxAmountRequired, c.carried]), [[0, 50, '0', true], [1, 20, '20000000', true]]);
  const ok = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 450_000n}))), replaces: first.job}, {'X-PAYMENT': xPayments(BUYER, {to: CAT_WALLET, values: [20e6], seed: 's70'}).header}), env, deps);
  assert.equal(ok.status, 201); assert.equal((await ok.json()).payment.carriedUsdg, 120);
});

test('one open holds at most 500 wallets across all jobs: beyond that OPEN_FULL with a plain reason', async () => {
  assert.equal(OPEN_CAP, 500);
  const rich2 = k => fakeChain({usdg: {[addressOf(k)]: 10_000_000_000n}}), A = key(910), Bk = key(911), C = key(912), at = (START - 3600) * 1000, env = routeEnv();
  const jobOf = (k, raws) => ({nftContract: NFT, startTime: START, signedTxs: raws, cat: 7, payment: {from: addressOf(k)}});
  const deps = k => ({rpc: rich2(k).rpc, catWallet: async () => CAT_WALLET, now: () => at});
  const values = n => { const v = []; for (let left = n; left > 0; left -= 50) v.push(Math.min(left, 50) * 2e6); return v; };
  const raws = n => Array.from({length: n}, () => signTx(key(Math.random())));
  const a = await mintJobsRoute(post('/mint/jobs', jobOf(A, raws(480)), {'X-PAYMENT': xPayments(A, {to: CAT_WALLET, values: values(480), seed: 'a'}).header}), env, deps(A));
  assert.equal(a.status, 201);
  const b = await mintJobsRoute(post('/mint/jobs', jobOf(Bk, raws(30))), env, deps(Bk));
  assert.equal(b.status, 409); const bj = await b.json(); assert.equal(bj.code, 'OPEN_FULL');
  assert.match(bj.error, /room for 20 more wallets with New Jazz City \(480 of 500 are waiting\); this job has 30\. Send 20 or fewer/);
  const b2 = await mintJobsRoute(post('/mint/jobs', jobOf(Bk, raws(20)), {'X-PAYMENT': xPayments(Bk, {to: CAT_WALLET, values: [40e6], seed: 'b'}).header}), env, deps(Bk));
  assert.equal(b2.status, 201, 'exactly 500');
  const c = await mintJobsRoute(post('/mint/jobs', jobOf(C, raws(1))), env, deps(C));
  assert.equal(c.status, 409); assert.match((await c.json()).error, /This drop's open is full: 500 wallets are already waiting/);
  // another drop open (another start) is not counted; a replacement does not count the job it replaces
  const other = await mintJobsRoute(post('/mint/jobs', {...jobOf(C, raws(1)), startTime: START + 1}), env, deps(C));
  assert.notEqual((await other.json()).code, 'OPEN_FULL');
});

test('stale gas: a mint signed under mint_plan\'s gas limit as it reads now is refused; one plan reading per job', async () => {
  const c = rich(), ks = keys(3);
  const low = await checkMintJob(job([signTx(ks[0]), signTx(ks[1], {gas: 398_063n}), signTx(ks[2])]), {rpc: c.rpc});
  assert.equal(low.code, 'GAS_TOO_LOW'); assert.match(low.error, /^transaction 2: .*398063; mint_plan's limit now is 398064/);
  const c2 = rich(), ok = await checkMintJob(job(ks.map(k => signTx(k, {gas: 398_064n}))), {rpc: c2.rpc});
  assert.equal(ok.code, undefined, ok.error);
  assert.equal(c2.log.filter(([m]) => m === 'eth_estimateGas').length, 1, 'one plan reading for the job');
  const est = c2.log.find(([m]) => m === 'eth_estimateGas')[1]; assert.deepEqual(est[3], {time: '0x' + START.toString(16)}, 'read at the stage start, as mint_plan does');
  // and on a replacement, the same check
  const env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  const {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(ks.map(k => signTx(k))), pay(6_000_000, 'g')), env, deps)).json();
  const rep = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 300_000n}))), replaces: id}), env, deps);
  assert.equal(rep.status, 400); assert.equal((await rep.json()).code, 'GAS_TOO_LOW');
});

test('cancel: the payer\'s signature cancels the whole job until 15 s before the open; never sent or settled; part of a job can\'t be cancelled', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const {job: id, cancel} = await (await mintJobsRoute(post('/mint/jobs', job(keys(3).map(k => signTx(k))), pay(6_000_000, 'cx')), env, deps(at))).json();
  assert.equal(cancel.sign, `New Jazz City mint job cancel ${id} on Robinhood Chain (4663)`); assert.equal(cancelText(id), cancel.sign);
  assert.equal(messageSigner(cancel.sign, signMessage(BUYER, cancel.sign)), PAYER);
  const st = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json();
  assert.equal(st.cancel.sign, cancel.sign); assert.equal(st.cancel.until, START - 15); assert.match(st.cancel.note, /Cancelling part of a job doesn't lower the fee/);
  const try_ = async (body, t = at) => { const r = await mintJobsRoute(post(`/mint/jobs/${id}/cancel`, {from: PAYER, message: cancel.sign, ...body}), env, deps(t)); return [r.status, (await r.json()).code]; };
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign), message: 'cancel it'}), [400, 'BAD_INPUT'], 'the exact text only');
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign), from: addressOf(key(901))}), [403, 'NOT_PAYER']);
  assert.deepEqual(await try_({signature: signMessage(key(901), cancel.sign)}), [403, 'NOT_PAYER']);
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancelText('0'.repeat(32)))}), [403, 'NOT_PAYER'], 'another job\'s text');
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign), wallets: [1, 2]}), [400, 'PARTIAL_CANCEL']);
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign)}, (START - 14) * 1000), [409, 'TOO_LATE']);
  const done = await mintJobsRoute(post(`/mint/jobs/${id}/cancel`, {from: PAYER, message: cancel.sign, signature: signMessage(BUYER, cancel.sign)}), env, deps((START - 16) * 1000));
  assert.equal(done.status, 200); assert.equal((await done.json()).status, 'cancelled');
  const after = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json();
  assert.equal(after.status, 'cancelled'); assert.equal(after.payment, 'void'); assert.deepEqual(after.txs, {cancelled: 3}); assert.equal(after.cancel, undefined);
  assert.deepEqual((await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json()).jobs, [], 'never sent');
  assert.equal((await env.QDB.prepare('SELECT status FROM njc_mint_pay WHERE job=?').bind(id).first()).status, 'void', 'never settled');
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign)}), [409, 'NOT_QUEUED']);
  // a sender that pulled the job before the cancel: its firing report does not apply, so it neither sends nor settles
  const firing = await (await mintJobsRoute(post('/mint/jobs/report', {job: id, status: 'firing'}, auth), env, deps(at))).json();
  assert.equal(firing.applied, false);
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json()).status, 'cancelled');
  // a late report for a cancelled job never brings its mints back
  await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: decodeMintTx(signTx(key(0))).hash, status: 'sent'}]}, auth), env, deps(at));
  assert.deepEqual((await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json()).txs, {cancelled: 3});
});

test('fee reasons and the refusal list: per-mint reasons are recorded; a payer whose fee could not be collected is refused future jobs', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  const ks = keys(3), {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(ks.map(k => signTx(k))), pay(6_000_000, 'rf')), env, deps)).json();
  const hashes = ks.map(k => decodeMintTx(signTx(k)).hash);
  const r = await mintJobsRoute(post('/mint/jobs/report', {job: id, status: 'sent', txs: [{hash: hashes[0], status: 'sent', fee: 'charge: sent'},
    {hash: hashes[1], status: 'failed', error: 'insufficient funds for gas * price + value', fee: 'charge: the wallet was not funded at the open'},
    {hash: hashes[2], status: 'sent', fee: 'charge: sent'}], payment: [{part: 0, status: 'failed', error: 'settle: insufficient_funds', refuse: true}]}, auth), env, deps);
  assert.equal(r.status, 200); assert.equal((await r.json()).refused, true);
  const st = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps)).json();
  assert.deepEqual(st.fee, {charged: 3}); assert.equal(st.payment, 'not collected');
  assert.equal(st.attention.find(x => x.wallet === addressOf(ks[1])).fee, 'charge: the wallet was not funded at the open');
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: hashes[0], status: 'sent', fee: 'maybe'}]}, auth), env, deps)).status, 400);
  // a long or multi-line reason is cleaned and cut, never a reason to lose the report (its payment results ride with it)
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: hashes[0], status: 'sent', fee: 'charge: sent\nand more ' + 'x'.repeat(400)}]}, auth), env, deps)).status, 200);
  const f = await env.QDB.prepare('SELECT fee FROM njc_mint_txs WHERE hash=?').bind(hashes[0]).first(); assert.ok(f.fee.length <= 200 && !f.fee.includes('\n'));
  const next = await mintJobsRoute(post('/mint/jobs', job([signTx(key(70))]), pay(2_000_000, 'next')), env, deps);
  assert.equal(next.status, 403); const n = await next.json();
  assert.equal(n.code, 'PAYER_REFUSED'); assert.match(n.error, /This wallet can't hire a Cat to mint: an earlier job's fee from it could not be collected \(settle: insufficient_funds\)/);
  // another payer is not affected
  const other = key(902), otherJob = {nftContract: NFT, startTime: START, signedTxs: [signTx(key(71))], cat: 7, payment: {from: addressOf(other)}};
  const ok = await mintJobsRoute(post('/mint/jobs', otherJob, {'X-PAYMENT': xPayment(other, {to: CAT_WALLET, value: 2_000_000}).header}), env, {...deps, rpc: fakeChain({usdg: {[addressOf(other)]: 10_000_000n}}).rpc});
  assert.equal(ok.status, 201);
});

test('D1: the mints go in multi-row INSERTs under the 100-parameter cap: 500 wallets in 32 statements, all stored', async () => {
  assert.equal(TX_ROWS_PER_INSERT, 16);
  const stmts = []; const fake = {prepare: sql => ({bind: (...a) => { stmts.push({sql, params: a.length}); return {}; }})};
  txInserts(fake, 'ab'.repeat(16), Array.from({length: 500}, (_, i) => ({i, sender: '0x' + i.toString(16).padStart(40, '0'), hash: '0x' + i.toString(16).padStart(64, '0'), raw: '0x02', quantity: 1})));
  assert.equal(stmts.length, 32); assert.ok(stmts.every(x => x.params <= 100)); assert.equal(stmts.reduce((s, x) => s + x.params, 0), 500 * 6);
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  let queries = 0; const batch = env.QDB.batch; env.QDB.batch = async st => { queries += st.length; return batch(st); };
  const ks = Array.from({length: 500}, (_, i) => key(5000 + i)), raws = ks.map(k => signTx(k));
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), {'X-PAYMENT': xPayments(BUYER, {to: CAT_WALLET, values: Array(10).fill(100e6), seed: 'd1'}).header}), env, deps);
  assert.equal(posted.status, 201); const {job: id} = await posted.json();
  assert.equal((await env.QDB.prepare('SELECT COUNT(*) AS n FROM njc_mint_txs WHERE job=?').bind(id).first()).n, 500);
  assert.equal(queries, 1 + 32 + 10, 'the job, 32 mint inserts, 10 chunk payments: one batch');
});

test('one wallet can\'t promise the same USDG twice: the balance must cover this job and its other waiting jobs', async () => {
  const c = fakeChain({usdg: {[PAYER]: 8_000_000n}}), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  assert.equal((await mintJobsRoute(post('/mint/jobs', job(keys(3).map(k => signTx(k))), pay(6_000_000, 'r1')), env, deps)).status, 201);
  const second = await mintJobsRoute(post('/mint/jobs', job([signTx(key(80)), signTx(key(81))]), pay(4_000_000, 'r2')), env, deps);
  assert.equal(second.status, 402); assert.match((await second.json()).error, /holds 8 USDG; the job needs 4 USDG on top of 6 USDG already promised to its other waiting jobs/);
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([signTx(key(80))]), pay(2_000_000, 'r3')), env, deps)).status, 201, '8 covers 6 + 2');
});
