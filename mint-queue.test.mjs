// Mint jobs (mint-queue.mjs): every signed mint is decoded and checked before a job is stored (chain, to, contract, calldata,
// value, nonce, signature, one per wallet) with one stage read and no per-wallet reads. The fee is x402, split City 20 (1.60 a
// wallet to the Cat, 0.40 to JazzFeeFlow): a 402 names every chunk's two parts, the job comes back with X-PAYMENT USDG
// authorizations (EIP-712), each checked for signer, payee, amount and window, plus balance and nonces in one read, stored with
// the job and never shown. A re-signed job replaces its old one by POST with replaces. The
// routes are dark unless MINT_JOBS is on, and the box's routes need its secret.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeMintTx, checkMintJob, checkAuthorizations, paymentOffer, readPaymentHeader, feeChunks, txInserts, cancelText, messageSigner, TX_ROWS_PER_INSERT, OPEN_CAP, authorizationSigner, usdgDomainSeparator, settlementRequest, transferWithAuthorizationData,
  mintJobsRoute, rlpDecode, MINT_FEE_MICRO, MINT_FACILITATOR, USDG, USDG_CHECKSUM, feeParts, FEE_PARTS, CAT_PART_MICRO, CITY_PART_MICRO, JAZZ_FEE_FLOW, mintJobPay, mintCityFees} from './mint-queue.mjs';
import {mintPublicData, SEADROP, COLLECTION, FEE} from './mint-plan.mjs';
import {fakeChain, signTx, signAuth, xPayment, xPayments, splitValues, signMessage, key, addressOf, NFT, START, PRICE, N, VIEM_RAW, VIEM_FROM, VIEM_AUTH} from './mint-fixture.mjs';
import worker from './worker.mjs';

const CAT_WALLET = '0x' + 'ca'.repeat(20), BUYER = key(900), PAYER = addressOf(BUYER);
const job = (signedTxs, over = {}) => ({nftContract: NFT, startTime: START, signedTxs, cat: 7, payment: {from: PAYER}, ...over});
const keys = n => Array.from({length: n}, (_, i) => key(i));
const rich = (over = {}) => fakeChain({usdg: {[PAYER]: 10_000_000_000n}, ...over});
const mintRule = 'Hire a Cat to mint: 1.60 USDG a wallet minted, paid into this Cat\'s own wallet when the mints are sent (the other 0.40 goes to JazzFeeFlow)';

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

test('the 402 (City 20): accepts[0] the shared terms, split the two payees, every chunk of up to 50 wallets with the Cat\'s part and the City\'s', () => {
  assert.deepEqual(feeChunks(3), [{chunk: 0, first: 0, last: 2, wallets: 3, micro: 6_000_000}]);
  assert.deepEqual(feeChunks(120).map(c => [c.first, c.last, c.micro]), [[0, 49, 100_000_000], [50, 99, 100_000_000], [100, 119, 40_000_000]]);
  assert.equal(feeChunks(500).length, 10);
  assert.equal(CAT_PART_MICRO + CITY_PART_MICRO, MINT_FEE_MICRO); assert.deepEqual(FEE_PARTS.map(([to]) => to), ['cat', 'city']);
  assert.ok(feeParts(feeChunks(500), {catWallet: CAT_WALLET}).every(x => x.micro <= (x.to === 'cat' ? 80_000_000 : 20_000_000)), 'each part under the facilitator\'s ceiling');
  const now = (START - 7200) * 1000;
  const o = paymentOffer({parts: feeParts(feeChunks(120), {catWallet: CAT_WALLET}), catWallet: CAT_WALLET, startTime: START, now, resource: 'https://w.example/mint/jobs'});
  assert.equal(o.x402Version, 1); assert.equal(o.code, 'PAYMENT_REQUIRED'); assert.equal(o.accepts.length, 1);
  assert.match(o.note, /one per part whose maxAmountRequired is more than 0, by chunk index, the Cat's part before the City's/);
  const [a] = o.accepts;
  assert.deepEqual([a.scheme, a.network, a.asset, a.payTo, a.maxAmountRequired, a.maxTimeoutSeconds], ['exact', 'robinhood', USDG_CHECKSUM, CAT_WALLET, '240000000', 7200 + 3600]);
  assert.deepEqual(a.extra, {name: 'Global Dollar', version: '1'}); assert.match(a.description, /2 USDG a wallet, 1\.60 to the Cat you hire and 0\.40 to the City's \$JAZZ buyback and burn \(JazzFeeFlow\)/);
  assert.match(a.description, /You pay only for mints we send; if we fail to send, you pay nothing/);
  assert.deepEqual(o.split, {cat: {payTo: CAT_WALLET, perWalletMicro: '1600000'}, city: {payTo: JAZZ_FEE_FLOW, perWalletMicro: '400000'}});
  const part = (to, amount, carried = false) => ({to, payTo: to === 'cat' ? CAT_WALLET : JAZZ_FEE_FLOW, maxAmountRequired: amount, carried});
  assert.deepEqual(o.chunks, [{index: 0, wallets: 50, first: 1, last: 50, parts: [part('cat', '80000000'), part('city', '20000000')]},
    {index: 1, wallets: 50, first: 51, last: 100, parts: [part('cat', '80000000'), part('city', '20000000')]},
    {index: 2, wallets: 20, first: 101, last: 120, parts: [part('cat', '32000000'), part('city', '8000000')]}]);
  // a replacement's offer: a carried part says so and asks what is left (here nothing)
  const r = paymentOffer({parts: feeParts(feeChunks(4), {catWallet: CAT_WALLET, carried: new Map([['0:cat', 4_800_000], ['0:city', 1_200_000]])}), catWallet: CAT_WALLET, startTime: START, now, resource: 'x', carriedMicro: 6_000_000, replaces: 'ab'.repeat(16)});
  assert.equal(r.replaces, 'ab'.repeat(16)); assert.equal(r.carriedUsdg, 6); assert.deepEqual(r.chunks[0].parts, [part('cat', '1600000', true), part('city', '400000', true)]);
  assert.equal(r.accepts[0].maxAmountRequired, '2000000');
  // the v2 call ({micro} for a whole job) is read as that many wallets at 2 USDG, split
  assert.deepEqual(paymentOffer({micro: 6_000_000, catWallet: CAT_WALLET, startTime: START, now, resource: 'x'}).chunks[0].parts.map(x => x.maxAmountRequired), ['4800000', '1200000']);
});

test('payment checks: per part payee and amount exactly, signer, window, nonce, in order (chunk, the Cat before the City); then one read for the balance of all and every nonce unused', async () => {
  const owedOf = n => feeParts(feeChunks(n), {catWallet: CAT_WALLET}), c = rich(), ctx = {payer: PAYER, owed: owedOf(3), startTime: START, rpc: c.rpc};
  const p = xPayments(BUYER, {values: splitValues(CAT_WALLET, [3]), seed: 'p'}), good = p.parts;
  const [catOk, cityOk] = await checkAuthorizations(readPaymentHeader(p.header), ctx);
  assert.deepEqual(Object.keys(catOk.authorization).sort(), ['from', 'nonce', 'to', 'validAfter', 'validBefore', 'value']); assert.equal(catOk.signature, good[0].signature);
  assert.deepEqual([catOk.authorization.to, catOk.authorization.value, cityOk.authorization.to, cityOk.authorization.value], [CAT_WALLET, '4800000', JAZZ_FEE_FLOW, '1200000']);
  const reads = c.log.filter(([m]) => m === 'eth_call'); assert.equal(reads.length, 3, 'balanceOf + two authorizationStates, one batch');
  assert.ok(reads.every(([, q]) => q[0].to === USDG));
  const bad = async (pays, re, over = {}) => { await assert.rejects(checkAuthorizations(pays, {...ctx, ...over}), e => re.test(e.message) && typeof e.code === 'string', String(re)); };
  await bad([xPayment(BUYER, {to: '0x' + 'dd'.repeat(20), value: 4_800_000, nonceSeed: 'x1'}), good[1]], /^payment 1 \(wallets 1-3, the Cat's part\): the payment pays 0xdd.*; the Cat's wallet is 0xca/);
  await bad([good[0], xPayment(BUYER, {to: CAT_WALLET, value: 1_200_000, nonceSeed: 'x2'})], /^payment 2 \(wallets 1-3, the City's part\): the payment pays 0xca.*; the City's part goes to JazzFeeFlow 0x338363c90595b8a35539c5f232108cb4090f0d8e/);
  await bad([xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, nonceSeed: 'x3'}), good[1]], /the payment is 6 USDG; the Cat's part asks for 4\.8 USDG/, {});
  await bad([good[0], xPayment(BUYER, {to: JAZZ_FEE_FLOW, value: 4_800_000, nonceSeed: 'x4'})], /the payment is 4\.8 USDG; the City's part asks for 1\.2 USDG/);
  await bad([good[1], good[0]], /^payment 1 \(wallets 1-3, the Cat's part\): the payment pays 0x338363c9/, {});
  await bad([xPayment(BUYER, {to: CAT_WALLET, value: 4_800_000, validBefore: START + 3599, nonceSeed: 'x5'}), good[1]], /an hour after the open/);
  await bad([xPayment(BUYER, {to: CAT_WALLET, value: 4_800_000, validAfter: START + 1, nonceSeed: 'x6'}), good[1]], /no later than the open/);
  await bad([xPayment(key(901), {to: CAT_WALLET, value: 4_800_000}), good[1]], /not the paying wallet/);
  const forged = xPayment(key(901), {to: JAZZ_FEE_FLOW, value: 1_200_000}); forged.authorization.from = PAYER;
  await bad([good[0], forged], /signature is not the paying wallet's/);
  await bad([good[0]], /Send 2 payments, one per part the 402 lists as owing more than 0, by chunk, the Cat's part before the City's; 1 came/);
  await bad([good[0], xPayment(BUYER, {to: JAZZ_FEE_FLOW, value: 1_200_000, nonceSeed: 'p0'})], /Each payment needs its own random nonce/);
  await bad(good, /holds 5\.999999 USDG; the job needs 6 USDG/, {rpc: fakeChain({usdg: {[PAYER]: 5_999_999n}}).rpc});
  await bad(good, /already used or cancelled/, {rpc: rich({usedNonces: new Set([good[1].authorization.nonce])}).rpc});
  // three chunks: six payments in order (80 + 20, 80 + 20, 32 + 8), their own nonces, the balance read once for all (240 USDG)
  const six = xPayments(BUYER, {values: splitValues(CAT_WALLET, [50, 50, 20])}), c6 = rich();
  const got = await checkAuthorizations(readPaymentHeader(six.header), {...ctx, owed: owedOf(120), rpc: c6.rpc});
  assert.deepEqual(got.map(x => x.authorization.value), ['80000000', '20000000', '80000000', '20000000', '32000000', '8000000']); assert.equal(c6.log.length, 7);
  await bad(readPaymentHeader(six.header).slice(0, 5), /Send 6 payments/, {owed: owedOf(120)});
  await bad(readPaymentHeader(xPayments(BUYER, {values: splitValues(CAT_WALLET, [20, 50, 50])}).header), /^payment 1 \(wallets 1-50, the Cat's part\): the payment is 32 USDG; the Cat's part asks for 80 USDG/, {owed: owedOf(120)});
  await bad(readPaymentHeader(six.header), /holds 200 USDG; the job needs 240 USDG/, {owed: owedOf(120), rpc: fakeChain({usdg: {[PAYER]: 200_000_000n}}).rpc});
  assert.throws(() => readPaymentHeader('%%%'), e => e.code === 'BAD_PAYMENT');
  assert.throws(() => readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'base'}).header), /exact USDG payments on Robinhood Chain/);
  assert.equal(readPaymentHeader(xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000, network: 'eip155:4663'}).header)[0].authorization.value, '6000000', 'a single payload is an array of one');
  // the header holds a 500-wallet job's 20 payments (10 chunks, 2 parts each), no more
  assert.equal(readPaymentHeader(xPayments(BUYER, {values: splitValues(CAT_WALLET, Array(10).fill(50))}).header).length, 20);
  assert.throws(() => readPaymentHeader(xPayments(BUYER, {to: CAT_WALLET, values: Array(21).fill(1)}).header), /one per part owed/);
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
// A job's fee for n fresh wallets (City 20): per chunk of up to 50, the Cat's part then the City's, as X-PAYMENT.
const sizes = n => { const v = []; for (let left = n; left > 0; left -= 50) v.push(Math.min(left, 50)); return v; };
const pay = (n, seed = 'n', k = BUYER) => ({'X-PAYMENT': xPayments(k, {values: splitValues(CAT_WALLET, sizes(n)), seed}).header});
const payParts = (pairs, seed, k = BUYER) => ({'X-PAYMENT': xPayments(k, {values: pairs, seed}).header});
const part = (to, amount, carried = false) => ({to, payTo: to === 'cat' ? CAT_WALLET : JAZZ_FEE_FLOW, maxAmountRequired: amount, carried});

test('routes: dark unless MINT_JOBS is on (also through the worker)', async () => {
  const c = fakeChain();
  assert.equal((await mintJobsRoute(post('/mint/jobs', {}), {}, {rpc: c.rpc})).status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs/due'), {}, {waitUntil() {}})).status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs', {method: 'POST', body: '{}'}), {}, {waitUntil() {}})).status, 404);
  assert.equal((await mintJobsRoute(post('/mint/jobs', {}), routeEnv(), {rpc: c.rpc})).status, 400, 'open: an empty job is checked and refused (the page\'s probe)');
});

test('routes: 402 with the split, then the same job with both parts in X-PAYMENT is queued; the box gets mints and payment only with the secret; the public status shows neither', async () => {
  const c = rich(), env = routeEnv(), ks = keys(3), raws = ks.map(k => signTx(k));
  const at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const unpaid = await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at));
  assert.equal(unpaid.status, 402);
  const offer = await unpaid.json();
  assert.equal(offer.accepts[0].maxAmountRequired, '6000000'); assert.equal(offer.accepts[0].payTo, CAT_WALLET); assert.equal(offer.accepts[0].maxTimeoutSeconds, 7200);
  assert.deepEqual(offer.split, {cat: {payTo: CAT_WALLET, perWalletMicro: '1600000'}, city: {payTo: JAZZ_FEE_FLOW, perWalletMicro: '400000'}});
  assert.deepEqual(offer.chunks, [{index: 0, wallets: 3, first: 1, last: 3, parts: [part('cat', '4800000'), part('city', '1200000')]}]);
  assert.equal(offer.carriedUsdg, undefined, 'carriedUsdg only with replaces');
  assert.deepEqual(JSON.parse(atob(unpaid.headers.get('payment-required'))).split, offer.split);
  // the whole 6 USDG to the Cat (the pre-City 20 shape): refused, nothing stored
  const whole = await mintJobsRoute(post('/mint/jobs', job(raws), {'X-PAYMENT': xPayment(BUYER, {to: CAT_WALLET, value: 6_000_000}).header}), env, deps(at));
  assert.equal(whole.status, 402); const wj = await whole.json(); assert.equal(wj.code, 'BAD_PAYMENT'); assert.match(wj.error, /Send 2 payments/);
  const swapped = await mintJobsRoute(post('/mint/jobs', job(raws), payParts([[JAZZ_FEE_FLOW, 1_200_000], [CAT_WALLET, 4_800_000]], 'sw')), env, deps(at));
  assert.equal(swapped.status, 402); assert.match((await swapped.json()).error, /the Cat's part\): the payment pays 0x338363c9/);
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), pay(3)), env, deps(at));
  assert.equal(posted.status, 201);
  const p = await posted.json();
  assert.equal(p.status, 'queued'); assert.equal(p.mints, 3);
  assert.deepEqual(p.payment, {status: 'authorized', usdg: 6, to: CAT_WALLET, chunks: 1, split: {cat: {to: CAT_WALLET, usdg: 4.8}, city: {to: JAZZ_FEE_FLOW, usdg: 1.2}},
    settles: 'per chunk of up to 50 wallets, both parts together, at the open. You pay only for mints we send; if we fail to send, you pay nothing.'});
  assert.equal(c.log.filter(([m]) => m === 'eth_getTransactionCount').length, 0, 'no per-wallet reads from the worker');
  assert.equal((await (await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at))).json()).existing, true, 'the same job again is the same job');
  // one of its wallets in a new job, or one of its payment authorizations on a new job: refused
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([raws[0], signTx(key(40))]), pay(2, 'other')), env, deps(at))).status, 409);
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([signTx(key(42))]), pay(1, 'n')), env, deps(at))).status, 409, 'the stored nonce');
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
  const x = xPayments(BUYER, {values: splitValues(CAT_WALLET, [3]), seed: 'n'}).parts;
  assert.deepEqual(due.jobs[0].payment, [{part: 0, valueMicro: 4_800_000, authorization: x[0].authorization, signature: x[0].signature}, {part: 1, valueMicro: 1_200_000, authorization: x[1].authorization, signature: x[1].signature}]);
  const stored = (await env.QDB.prepare('SELECT part, pay_to FROM njc_mint_pay WHERE job=? ORDER BY part').bind(p.job).all()).results;
  assert.deepEqual(stored.map(r => [r.part, r.pay_to]), [[0, CAT_WALLET], [1, JAZZ_FEE_FLOW]]);
  // the public status: counts and each part's amount, never a signed transaction or a payment signature
  const status = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(status.status, 'queued'); assert.deepEqual(status.txs, {queued: 3}); assert.equal(status.payment, 'authorized');
  assert.deepEqual(status.feeParts, {cat: {to: CAT_WALLET, authorized: 4.8}, city: {to: JAZZ_FEE_FLOW, authorized: 1.2}});
  assert.doesNotMatch(JSON.stringify(status), /0x02f8|signature|authorization|nonce/);
  // the sender reports: sent with both parts settled, then done; a fee waived shows as such
  const hashes = due.jobs[0].txs.map(t => t.hash), tx = '0x' + '5e'.repeat(32), tx2 = '0x' + '5f'.repeat(32);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'done'}), env, deps(at))).status, 401);
  // a job moves only along its path: sent before firing does nothing; firing, then sent
  assert.equal((await (await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'sent'}, auth), env, deps(at))).json()).applied, false);
  assert.equal((await (await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'firing'}, auth), env, deps(at))).json()).applied, true);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'sent', payment: [{part: 0, status: 'settled', tx}, {part: 1, status: 'settled', tx: tx2}],
    txs: hashes.map(hash => ({hash, status: 'sent'}))}, auth), env, deps(at))).status, 200);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'done', note: '2 minted, 1 reverted',
    txs: [{hash: hashes[0], status: 'minted', block: 100}, {hash: hashes[1], status: 'minted', block: 100}, {hash: hashes[2], status: 'reverted', block: 101}]}, auth), env, deps(at))).status, 200);
  const after = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(after.status, 'done'); assert.equal(after.payment, 'settled'); assert.deepEqual(after.txs, {minted: 2, reverted: 1}); assert.equal(after.note, '2 minted, 1 reverted');
  assert.deepEqual(after.feeParts, {cat: {to: CAT_WALLET, settled: 4.8}, city: {to: JAZZ_FEE_FLOW, settled: 1.2}});
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, status: 'paid'}, auth), env, deps(at))).status, 400);
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: p.job, payment: [{part: 0, status: 'stolen'}]}, auth), env, deps(at))).status, 400);
  const w = await (await mintJobsRoute(post('/mint/jobs', job([signTx(key(45)), signTx(key(46))]), pay(2, 'w')), env, deps(at))).json();
  const why = '1 of 2 mints in the chunk were the City\'s to send and weren\'t';
  await mintJobsRoute(post('/mint/jobs/report', {job: w.job, status: 'sent', payment: [{part: 0, status: 'waived', error: why}, {part: 1, status: 'waived', error: why}]}, auth), env, deps(at));
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + w.job), env, deps(at))).json()).payment, 'waived');
  // within 90 s of the open, a new job is not taken
  const late = await mintJobsRoute(post('/mint/jobs', job([signTx(key(44))])), env, deps((START - 60) * 1000));
  assert.equal(late.status, 400); assert.equal((await late.json()).code, 'TOO_LATE');
});

test('re-sign: resign_needed with its reason on the job; the re-signed job replaces it by POST with replaces, carrying each part', async () => {
  const c = rich(), env = routeEnv(), ks = keys(3), raws = ks.map(k => signTx(k)), at = (START - 3600) * 1000;
  const deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(3, 'first')), env, deps(at))).json();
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
  // the re-signed job, same wallets, more gas: no new payment needed, both old authorizations carry over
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
  const firstParts = xPayments(BUYER, {values: splitValues(CAT_WALLET, [3]), seed: 'first'}).parts;
  assert.deepEqual(due.jobs[0].payment.map(x => x.authorization.nonce), firstParts.map(x => x.authorization.nonce));
  assert.deepEqual(due.jobs[0].txs.map(t => t.raw), again.map(r => r.toLowerCase()));
  // a replaced job can't be replaced again; the new one can. With a fourth wallet the chunk's parts are 6.4 and 1.6 USDG: the 4.8
  // and 1.2 carried stay, and the 402 asks for the differences, part by part (1.6 to the Cat, 0.4 to JazzFeeFlow)
  assert.equal((await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 700_000n}))), replaces: id}), env, deps(at))).status, 409);
  const four = [...ks, key(60)].map(k => signTx(k, {gas: 650_000n}));
  const diff = await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}), env, deps(at));
  assert.equal(diff.status, 402);
  const d = await diff.json(); assert.deepEqual(d.chunks, [{index: 0, wallets: 4, first: 1, last: 4, parts: [part('cat', '1600000', true), part('city', '400000', true)]}]);
  assert.equal(d.carriedUsdg, 6); assert.equal(d.replaces, r2.job); assert.equal(d.accepts[0].maxAmountRequired, '2000000');
  const r3 = await (await mintJobsRoute(post('/mint/jobs', {...job(four), replaces: r2.job}, payParts([[CAT_WALLET, 1_600_000], [JAZZ_FEE_FLOW, 400_000]], 'diff')), env, deps(at))).json();
  assert.equal(r3.mints, 4);
  const due3 = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due3.jobs[0].payment.map(p => [p.part, p.valueMicro, p.authorization.to]), [[0, 4_800_000, CAT_WALLET], [1, 1_200_000, JAZZ_FEE_FLOW], [2, 1_600_000, CAT_WALLET], [3, 400_000, JAZZ_FEE_FLOW]],
    'chunk 0: the carried parts, then the two top-ups');
  // a replacement that repeats an unchanged signed mint for one wallet is fine: the old job's hashes are released
  const partial = [signTx(ks[0], {gas: 650_000n}), signTx(ks[1], {gas: 900_000n}), signTx(ks[2], {gas: 900_000n}), signTx(key(60), {gas: 650_000n})];
  const r4 = await mintJobsRoute(post('/mint/jobs', {...job(partial), replaces: r3.job}), env, deps(at));
  assert.equal(r4.status, 201, JSON.stringify(await r4.clone().json()));
  // a signed mint stored in a finished job is refused cleanly (409), not half-written
  await mintJobsRoute(post('/mint/jobs/report', {job: (await r4.json()).job, status: 'aborted'}, auth), env, deps(at));
  const dupe = await mintJobsRoute(post('/mint/jobs', job([partial[1]]), pay(1, 'dupe')), env, deps(at));
  assert.equal(dupe.status, 409); assert.equal((await dupe.json()).code, 'DUPLICATE_TX');
  // a replacement hiring another Cat: the Cat's part paid the old Cat, so it is not carried (asked in full, to the new Cat); the
  // City's part paid JazzFeeFlow, the same payee, so it carries
  const OTHER = '0x' + 'cb'.repeat(20), env3 = routeEnv(), first = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(3, 'c3')), env3, deps(at))).json();
  const otherCat = await mintJobsRoute(post('/mint/jobs', {...job(again), cat: 8, replaces: first.job}), env3, {...deps(at), catWallet: async n => n === 8 ? OTHER : CAT_WALLET});
  assert.equal(otherCat.status, 402); const oc = await otherCat.json();
  assert.equal(oc.accepts[0].maxAmountRequired, '4800000'); assert.equal(oc.accepts[0].payTo, OTHER); assert.equal(oc.carriedUsdg, 1.2); assert.equal(oc.split.cat.payTo, OTHER);
  assert.deepEqual(oc.chunks[0].parts, [{to: 'cat', payTo: OTHER, maxAmountRequired: '4800000', carried: false}, part('city', '0', true)]);
  // paid: the new Cat's part only; the old Cat's authorization is void, the City's moves to the new job
  const oc2 = await mintJobsRoute(post('/mint/jobs', {...job(again), cat: 8, replaces: first.job}, payParts([[OTHER, 4_800_000]], 'oc')), env3, {...deps(at), catWallet: async n => n === 8 ? OTHER : CAT_WALLET});
  assert.equal(oc2.status, 201); const ocj = (await oc2.json()).job;
  assert.match((await env3.QDB.prepare(`SELECT error FROM njc_mint_pay WHERE job=? AND status='void'`).bind(first.job).first())?.error || '', /another Cat's wallet than the replacement/);
  assert.deepEqual((await env3.QDB.prepare('SELECT part, pay_to, value_micro FROM njc_mint_pay WHERE job=? ORDER BY part').bind(ocj).all()).results.map(r => [r.part, r.pay_to, r.value_micro]),
    [[0, JAZZ_FEE_FLOW, 1_200_000], [1, OTHER, 4_800_000]], 'the carried City part first, then the new Cat\'s part');
  // an authorization that ends too soon for the (moved) open is not carried: the whole fee is asked again
  const env2 = routeEnv(), short = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(3, 's')), env2, deps(at))).json();
  await env2.QDB.prepare('UPDATE njc_mint_pay SET valid_before=? WHERE job=?').bind(START + 10, short.job).run();
  const full = await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: short.job}), env2, deps(at));
  assert.equal(full.status, 402); assert.equal((await full.json()).accepts[0].maxAmountRequired, '6000000');
  // a job stored before City 20 (one 2 USDG-a-wallet authorization to the Cat): more than the Cat's part, so it is voided and
  // both parts are asked in full
  const env4 = routeEnv(), pre = await (await mintJobsRoute(post('/mint/jobs', job(raws), pay(3, 'pre')), env4, deps(at))).json();
  await env4.QDB.prepare('DELETE FROM njc_mint_pay WHERE job=? AND part=1').bind(pre.job).run();
  await env4.QDB.prepare('UPDATE njc_mint_pay SET value_micro=6000000 WHERE job=? AND part=0').bind(pre.job).run();
  const o4 = await (await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: pre.job}), env4, deps(at))).json();
  assert.deepEqual(o4.chunks[0].parts, [part('cat', '4800000'), part('city', '1200000')]); assert.equal(o4.accepts[0].maxAmountRequired, '6000000');
  assert.equal((await mintJobsRoute(post('/mint/jobs', {...job(again), replaces: pre.job}, pay(3, 'pre2')), env4, deps(at))).status, 201);
  assert.match((await env4.QDB.prepare(`SELECT error FROM njc_mint_pay WHERE job=? AND status='void'`).bind(pre.job).first())?.error || '', /more than the Cat's part of that chunk/);
});

test('chunks end to end: 120 wallets, a 402 for three chunks of two parts, X-PAYMENT with six payloads, all stored; re-signs carry what still fits, part by part', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const ks = Array.from({length: 120}, (_, i) => key(1000 + i)), raws = ks.map(k => signTx(k));
  const offer = await (await mintJobsRoute(post('/mint/jobs', job(raws)), env, deps(at))).json();
  assert.deepEqual(offer.chunks.map(c => [c.index, c.first, c.last, ...c.parts.map(x => x.maxAmountRequired), ...c.parts.map(x => x.carried)]),
    [[0, 1, 50, '80000000', '20000000', false, false], [1, 51, 100, '80000000', '20000000', false, false], [2, 101, 120, '32000000', '8000000', false, false]]);
  assert.equal(offer.accepts.length, 1); assert.equal(offer.accepts[0].maxAmountRequired, '240000000');
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), pay(120)), env, deps(at));
  assert.equal(posted.status, 201); const p = await posted.json(); assert.equal(p.payment.chunks, 3); assert.equal(p.payment.usdg, 240);
  assert.deepEqual([p.payment.split.cat.usdg, p.payment.split.city.usdg], [192, 48]);
  const due = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due.jobs[0].payment.map(x => [x.part, x.valueMicro]), [[0, 80e6], [1, 20e6], [10, 80e6], [11, 20e6], [20, 32e6], [21, 8e6]], 'part = chunk × 10 + slot');
  assert.equal(due.jobs[0].txs.length, 120);
  // re-signed with the same 120 wallets: every part is covered, so no 402 and nothing to sign
  const same = ks.map(k => signTx(k, {gas: 450_000n}));
  const r0 = await mintJobsRoute(post('/mint/jobs', {...job(same), replaces: p.job}), env, deps(at));
  assert.equal(r0.status, 201); const j0 = await r0.json(); assert.equal(j0.payment.carriedUsdg, 240);
  // then with 10 more wallets: every chunk is listed; chunks 0 and 1 are carried whole (both parts '0', their old authorizations
  // stay live), chunk 2 owes 16 + 4 (32 + 8 carried of 48 + 12): X-PAYMENT carries two payloads, chunk 2's
  const more = [...ks, ...Array.from({length: 10}, (_, i) => key(2000 + i))].map(k => signTx(k, {gas: 500_000n}));
  const r = await mintJobsRoute(post('/mint/jobs', {...job(more), replaces: j0.job}), env, deps(at));
  assert.equal(r.status, 402); const o = await r.json();
  assert.deepEqual(o.chunks.map(c => [c.index, c.wallets, ...c.parts.map(x => x.maxAmountRequired), ...c.parts.map(x => x.carried)]),
    [[0, 50, '0', '0', true, true], [1, 50, '0', '0', true, true], [2, 30, '16000000', '4000000', true, true]]);
  assert.equal(o.carriedUsdg, 240); assert.equal(o.accepts[0].maxAmountRequired, '20000000');
  assert.equal(o.chunks.reduce((t, c) => t + c.wallets, 0), 130); assert.ok(o.chunks.every(c => c.parts.length === 2), 'two parts on every chunk, covered or not');
  const r2 = await (await mintJobsRoute(post('/mint/jobs', {...job(more), replaces: j0.job}, payParts([[CAT_WALLET, 16e6], [JAZZ_FEE_FLOW, 4e6]], 'c2')), env, deps(at))).json();
  assert.equal(r2.payment.carriedUsdg, 240);
  const due2 = await (await mintJobsRoute(req('/mint/jobs/due', {headers: auth}), env, deps((START - 30) * 1000))).json();
  assert.deepEqual(due2.jobs.map(j => j.id), [r2.job]);
  assert.deepEqual(due2.jobs[0].payment.map(x => [x.part, x.valueMicro]), [[0, 80e6], [1, 20e6], [10, 80e6], [11, 20e6], [20, 32e6], [21, 8e6], [22, 16e6], [23, 4e6]]);
  assert.equal((await env.QDB.prepare(`SELECT COUNT(*) AS n FROM njc_mint_pay WHERE status='void'`).first()).n, 0, 'nothing voided');
});

test('60 to 70 wallets asks for 20 USDG in all (16 to the Cat, 4 to JazzFeeFlow), not 120', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  const ks = Array.from({length: 70}, (_, i) => key(3000 + i));
  const first = await (await mintJobsRoute(post('/mint/jobs', job(ks.slice(0, 60).map(k => signTx(k))), pay(60, 's60')), env, deps)).json();
  assert.equal(first.status, 'queued');
  const r = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 450_000n}))), replaces: first.job}), env, deps);
  assert.equal(r.status, 402); const o = await r.json();
  assert.equal(o.accepts[0].maxAmountRequired, '20000000'); assert.equal(o.carriedUsdg, 120);
  assert.deepEqual(o.chunks.map(c => [c.index, c.wallets, ...c.parts.map(x => x.maxAmountRequired)]), [[0, 50, '0', '0'], [1, 20, '16000000', '4000000']]);
  const ok = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 450_000n}))), replaces: first.job}, payParts([[CAT_WALLET, 16e6], [JAZZ_FEE_FLOW, 4e6]], 's70')), env, deps);
  assert.equal(ok.status, 201); assert.equal((await ok.json()).payment.carriedUsdg, 120);
});

test('one open holds at most 500 wallets across all jobs: beyond that OPEN_FULL with a plain reason', async () => {
  assert.equal(OPEN_CAP, 500);
  const rich2 = k => fakeChain({usdg: {[addressOf(k)]: 10_000_000_000n}}), A = key(910), Bk = key(911), C = key(912), at = (START - 3600) * 1000, env = routeEnv();
  const jobOf = (k, raws) => ({nftContract: NFT, startTime: START, signedTxs: raws, cat: 7, payment: {from: addressOf(k)}});
  const deps = k => ({rpc: rich2(k).rpc, catWallet: async () => CAT_WALLET, now: () => at});
  const raws = n => Array.from({length: n}, () => signTx(key(Math.random())));
  const a = await mintJobsRoute(post('/mint/jobs', jobOf(A, raws(480)), pay(480, 'a', A)), env, deps(A));
  assert.equal(a.status, 201);
  const b = await mintJobsRoute(post('/mint/jobs', jobOf(Bk, raws(30))), env, deps(Bk));
  assert.equal(b.status, 409); const bj = await b.json(); assert.equal(bj.code, 'OPEN_FULL');
  assert.match(bj.error, /room for 20 more wallets with New Jazz City \(480 of 500 are waiting\); this job has 30\. Send 20 or fewer/);
  const b2 = await mintJobsRoute(post('/mint/jobs', jobOf(Bk, raws(20)), pay(20, 'b', Bk)), env, deps(Bk));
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
  const {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(ks.map(k => signTx(k))), pay(3, 'g')), env, deps)).json();
  const rep = await mintJobsRoute(post('/mint/jobs', {...job(ks.map(k => signTx(k, {gas: 300_000n}))), replaces: id}), env, deps);
  assert.equal(rep.status, 400); assert.equal((await rep.json()).code, 'GAS_TOO_LOW');
});

test('cancel: the payer\'s signature cancels the whole job until 15 s before the open; never sent or settled; part of a job can\'t be cancelled', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const {job: id, cancel} = await (await mintJobsRoute(post('/mint/jobs', job(keys(3).map(k => signTx(k))), pay(3, 'cx')), env, deps(at))).json();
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
  assert.deepEqual((await env.QDB.prepare('SELECT status, COUNT(*) AS n FROM njc_mint_pay WHERE job=? GROUP BY status').bind(id).all()).results.map(r => [r.status, r.n]), [['void', 2]], 'neither part settled');
  assert.deepEqual(await try_({signature: signMessage(BUYER, cancel.sign)}), [409, 'NOT_QUEUED']);
  // a sender that pulled the job before the cancel: its firing report does not apply, so it neither sends nor settles
  const firing = await (await mintJobsRoute(post('/mint/jobs/report', {job: id, status: 'firing'}, auth), env, deps(at))).json();
  assert.equal(firing.applied, false);
  assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json()).status, 'cancelled');
  // a late report for a cancelled job never brings its mints back
  await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: decodeMintTx(signTx(key(0))).hash, status: 'sent'}]}, auth), env, deps(at));
  assert.deepEqual((await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps(at))).json()).txs, {cancelled: 3});
});

test('fee reasons and the refusal list: per-mint reasons are recorded; one part not collected is recorded and its payer refused future jobs', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  const ks = keys(3), {job: id} = await (await mintJobsRoute(post('/mint/jobs', job(ks.map(k => signTx(k))), pay(3, 'rf')), env, deps)).json();
  const hashes = ks.map(k => decodeMintTx(signTx(k)).hash), tx = '0x' + '7a'.repeat(32);
  // the Cat's part settled, the City's failed on the payer's balance: recorded, and the payer is refused
  const r = await mintJobsRoute(post('/mint/jobs/report', {job: id, status: 'sent', txs: [{hash: hashes[0], status: 'sent', fee: 'charge: sent'},
    {hash: hashes[1], status: 'failed', error: 'insufficient funds for gas * price + value', fee: 'charge: the wallet was not funded at the open'},
    {hash: hashes[2], status: 'sent', fee: 'charge: sent'}], payment: [{part: 0, status: 'settled', tx}, {part: 1, status: 'failed', error: 'settle: insufficient_funds', refuse: true}]}, auth), env, deps);
  assert.equal(r.status, 200); assert.equal((await r.json()).refused, true);
  const st = await (await mintJobsRoute(req('/mint/jobs/' + id), env, deps)).json();
  assert.deepEqual(st.fee, {charged: 3}); assert.equal(st.payment, 'partly collected');
  assert.deepEqual(st.feeParts, {cat: {to: CAT_WALLET, settled: 4.8}, city: {to: JAZZ_FEE_FLOW, failed: 1.2}});
  assert.equal((await env.QDB.prepare('SELECT error FROM njc_mint_pay WHERE job=? AND part=1').bind(id).first()).error, 'settle: insufficient_funds');
  assert.equal(st.attention.find(x => x.wallet === addressOf(ks[1])).fee, 'charge: the wallet was not funded at the open');
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: hashes[0], status: 'sent', fee: 'maybe'}]}, auth), env, deps)).status, 400);
  // a long or multi-line reason is cleaned and cut, never a reason to lose the report (its payment results ride with it)
  assert.equal((await mintJobsRoute(post('/mint/jobs/report', {job: id, txs: [{hash: hashes[0], status: 'sent', fee: 'charge: sent\nand more ' + 'x'.repeat(400)}]}, auth), env, deps)).status, 200);
  const f = await env.QDB.prepare('SELECT fee FROM njc_mint_txs WHERE hash=?').bind(hashes[0]).first(); assert.ok(f.fee.length <= 200 && !f.fee.includes('\n'));
  const next = await mintJobsRoute(post('/mint/jobs', job([signTx(key(70))]), pay(1, 'next')), env, deps);
  assert.equal(next.status, 403); const n = await next.json();
  assert.equal(n.code, 'PAYER_REFUSED'); assert.match(n.error, /This wallet can't hire a Cat to mint: an earlier job's fee from it could not be collected \(settle: insufficient_funds\)/);
  // another payer is not affected; both its parts failing (the facilitator down, not the payer) is 'not collected', no refusal
  const other = key(902), otherJob = {nftContract: NFT, startTime: START, signedTxs: [signTx(key(71))], cat: 7, payment: {from: addressOf(other)}};
  const ok = await mintJobsRoute(post('/mint/jobs', otherJob, pay(1, 'o', other)), env, {...deps, rpc: fakeChain({usdg: {[addressOf(other)]: 10_000_000n}}).rpc});
  assert.equal(ok.status, 201); const oj = (await ok.json()).job;
  const down = await (await mintJobsRoute(post('/mint/jobs/report', {job: oj, status: 'firing', payment: [{part: 0, status: 'failed', error: 'verify: fetch failed'}, {part: 1, status: 'failed', error: 'verify: fetch failed'}]}, auth), env, deps)).json();
  assert.equal(down.refused, undefined); assert.equal((await (await mintJobsRoute(req('/mint/jobs/' + oj), env, deps)).json()).payment, 'not collected');
});

test('D1: the mints go in multi-row INSERTs under the 100-parameter cap: 500 wallets in 32 statements, all stored; a report carries all 20 payments', async () => {
  assert.equal(TX_ROWS_PER_INSERT, 16);
  const stmts = []; const fake = {prepare: sql => ({bind: (...a) => { stmts.push({sql, params: a.length}); return {}; }})};
  txInserts(fake, 'ab'.repeat(16), Array.from({length: 500}, (_, i) => ({i, sender: '0x' + i.toString(16).padStart(40, '0'), hash: '0x' + i.toString(16).padStart(64, '0'), raw: '0x02', quantity: 1})));
  assert.equal(stmts.length, 32); assert.ok(stmts.every(x => x.params <= 100)); assert.equal(stmts.reduce((s, x) => s + x.params, 0), 500 * 6);
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  let queries = 0; const batch = env.QDB.batch; env.QDB.batch = async st => { queries += st.length; return batch(st); };
  const ks = Array.from({length: 500}, (_, i) => key(5000 + i)), raws = ks.map(k => signTx(k));
  const posted = await mintJobsRoute(post('/mint/jobs', job(raws), pay(500, 'd1')), env, deps);
  assert.equal(posted.status, 201); const {job: id} = await posted.json();
  assert.equal((await env.QDB.prepare('SELECT COUNT(*) AS n FROM njc_mint_txs WHERE job=?').bind(id).first()).n, 500);
  assert.equal(queries, 1 + 32 + 20, 'the job, 32 mint inserts, 20 part payments (10 chunks × 2): one batch');
  // the sender's report for all 20 is applied whole (the report once kept only the first 10)
  const parts = (await env.QDB.prepare('SELECT part FROM njc_mint_pay WHERE job=? ORDER BY part').bind(id).all()).results.map(r => r.part);
  assert.equal(parts.length, 20);
  await mintJobsRoute(post('/mint/jobs/report', {job: id, status: 'firing', payment: parts.map(part => ({part, status: 'settled', tx: '0x' + part.toString(16).padStart(64, '0')}))}, auth), env, deps);
  assert.equal((await env.QDB.prepare(`SELECT COUNT(*) AS n FROM njc_mint_pay WHERE job=? AND status='settled'`).bind(id).first()).n, 20);
  assert.equal((await env.QDB.prepare('SELECT payment FROM njc_mint_jobs WHERE id=?').bind(id).first()).payment, 'settled');
});

test('one wallet can\'t promise the same USDG twice: the balance must cover this job and its other waiting jobs', async () => {
  const c = fakeChain({usdg: {[PAYER]: 8_000_000n}}), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  assert.equal((await mintJobsRoute(post('/mint/jobs', job(keys(3).map(k => signTx(k))), pay(3, 'r1')), env, deps)).status, 201);
  const second = await mintJobsRoute(post('/mint/jobs', job([signTx(key(80)), signTx(key(81))]), pay(2, 'r2')), env, deps);
  assert.equal(second.status, 402); assert.match((await second.json()).error, /holds 8 USDG; the job needs 4 USDG on top of 6 USDG already promised to its other waiting jobs/);
  assert.equal((await mintJobsRoute(post('/mint/jobs', job([signTx(key(80))]), pay(1, 'r3')), env, deps)).status, 201, '8 covers 6 + 2');
});

test('where the fee shows: the Cat\'s settled parts as its job pay (1.60 a wallet), the City\'s as JazzFeeFlow inflow; never an unsettled one', async () => {
  const c = rich(), env = routeEnv(), at = (START - 3600) * 1000, deps = {rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => at};
  assert.deepEqual(await mintJobPay(d1(new DatabaseSync(':memory:')), {cat: 7, wallet: CAT_WALLET}), {kind: 'job pay', rule: mintRule, jobs: 0, wallets: 0, usdg: '0.00', payments: []}, 'no tables yet: none');
  assert.deepEqual((await mintCityFees(d1(new DatabaseSync(':memory:')))).usdg, '0.00');
  const a = (await (await mintJobsRoute(post('/mint/jobs', job(keys(3).map(k => signTx(k))), pay(3, 'wa')), env, deps)).json()).job;
  const b = (await (await mintJobsRoute(post('/mint/jobs', job([signTx(key(81)), signTx(key(82))]), pay(2, 'wb')), env, deps)).json()).job;
  assert.equal((await mintJobPay(env.QDB, {cat: 7, wallet: CAT_WALLET})).usdg, '0.00', 'authorized is not pay');
  const tx = n => '0x' + n.repeat(64);
  await mintJobsRoute(post('/mint/jobs/report', {job: a, status: 'firing', payment: [{part: 0, status: 'settled', tx: tx('a')}, {part: 1, status: 'settled', tx: tx('b')}]}, auth), env, deps);
  await mintJobsRoute(post('/mint/jobs/report', {job: b, status: 'firing', payment: [{part: 0, status: 'settled', tx: tx('c')}, {part: 1, status: 'failed', error: 'settle: x'}]}, auth), env, deps);
  const pay7 = await mintJobPay(env.QDB, {cat: 7, wallet: CAT_WALLET});
  assert.deepEqual([pay7.kind, pay7.jobs, pay7.wallets, pay7.usdg], ['job pay', 2, 5, '8.00']);
  assert.deepEqual(pay7.payments.map(p => [p.job, p.pay, p.wallets, p.tx]), [[a, '4.80 USDG', 3, tx('a')], [b, '3.20 USDG', 2, tx('c')]].sort((x, y) => x[0] < y[0] ? -1 : 1));
  assert.match(pay7.rule, /1\.60 USDG a wallet minted, paid into this Cat's own wallet/);
  assert.equal((await mintJobPay(env.QDB, {cat: 8, wallet: CAT_WALLET})).jobs, 0, 'only the hired Cat');
  // a job the City paid for itself is listed apart, never as pay
  const house = await mintJobPay(env.QDB, {cat: 7, wallet: CAT_WALLET, house: [PAYER]});
  assert.deepEqual([house.usdg, house.customerZero.usdg, house.customerZero.jobs], ['0.00', '8.00', 2]);
  const city = await mintCityFees(env.QDB);
  assert.deepEqual([city.usdg, city.jobs, city.wallets], ['1.20', 1, 3], 'only the settled City part (job b\'s failed)');
  assert.deepEqual(city.payments, [{job: a, cat: 7, usdg: '1.20', tx: tx('b'), at: new Date(at).toISOString()}]);
});
