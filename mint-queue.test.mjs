// Mint jobs (mint-queue.mjs): every signed mint is decoded and checked before a job is stored (chain, to, contract, calldata,
// value, nonce, signature, one per wallet), payment terms are a pure function (not wired), and the routes are dark unless
// MINT_JOBS is on; the sender's routes need its secret, and the public status never shows a signed transaction.
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeMintTx, checkMintJob, mintJobTerms, mintJobsRoute, rlpDecode, MINT_FEE_MICRO} from './mint-queue.mjs';
import {mintPublicData, SEADROP, COLLECTION, FEE} from './mint-plan.mjs';
import {fakeChain, signTx, key, addressOf, NFT, START, PRICE, N, VIEM_RAW, VIEM_FROM} from './mint-fixture.mjs';
import worker from './worker.mjs';

const PAYER = '0x' + 'ab'.repeat(20), CAT_WALLET = '0x' + 'ca'.repeat(20);
const job = (signedTxs, over = {}) => ({nftContract: NFT, startTime: START, signedTxs, cat: 7, payment: {from: PAYER}, ...over});
const keys = n => Array.from({length: n}, (_, i) => key(i));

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
  assert.equal(c.log.filter(([m]) => m === 'eth_getTransactionCount').length, 3, 'each wallet\'s nonce read on chain');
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

test('JazzCats, a moved start and a used nonce are refused', async () => {
  const c = fakeChain();
  assert.equal((await checkMintJob(job([signTx(key(1), {data: mintPublicData(COLLECTION, FEE, 1)})], {nftContract: COLLECTION}), {rpc: c.rpc})).code, 'JAZZCATS_REFUSED');
  assert.equal(c.log.length, 0);
  assert.equal((await checkMintJob(job([signTx(key(1))], {startTime: START + 1}), {rpc: c.rpc})).code, 'START_MISMATCH');
  const used = fakeChain({nonces: {[addressOf(key(2))]: 1}});
  assert.equal((await checkMintJob(job([signTx(key(1)), signTx(key(2))]), {rpc: used.rpc})).code, 'NONCE_USED');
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

test('payment terms (not wired): 2 USDG a mint, to the hired Cat\'s wallet, from the buyer\'s main wallet', () => {
  assert.deepEqual(mintJobTerms({count: 250, cat: 7, catWallet: CAT_WALLET, payer: PAYER}),
    {micro: 250 * MINT_FEE_MICRO, payTo: CAT_WALLET, exactPayer: PAYER, robinhoodOnly: true, description: 'JazzCat #7 sends 250 signed mints at the open of a public drop (2 USDG each)'});
  assert.equal(MINT_FEE_MICRO, 2_000_000);
  assert.throws(() => mintJobTerms({count: 0, cat: 7, catWallet: CAT_WALLET, payer: PAYER}));
  assert.throws(() => mintJobTerms({count: 501, cat: 7, catWallet: CAT_WALLET, payer: PAYER}));
});

const SECRET = 'test-sender-secret';
const req = (path, init = {}) => new Request('https://worker.example' + path, init);
function routeEnv(over = {}) {
  const db = d1(new DatabaseSync(':memory:'));
  // D1's batch is one transaction; the shared test binding has no batch, so this one adds it for these routes.
  db.batch = async stmts => { const out = []; for (const s of stmts) out.push(await s.run()); return out; };
  return {MINT_JOBS: 'on', QDB: db, MINT_SENDER_SECRET: SECRET, ...over};
}

test('routes: dark unless MINT_JOBS is on (also through the worker)', async () => {
  const c = fakeChain();
  const off = await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: '{}'}), {}, {rpc: c.rpc});
  assert.equal(off.status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs/due'), {}, {waitUntil() {}})).status, 404);
  assert.equal((await worker.fetch(req('/mint/jobs', {method: 'POST', body: '{}'}), {}, {waitUntil() {}})).status, 404);
});

test('routes: a job is stored queued, handed to the sender only with its secret near the open, reported back; the status never shows a signed mint', async () => {
  const c = fakeChain(), env = routeEnv(), ks = keys(3), raws = ks.map(k => signTx(k));
  const at = (START - 3600) * 1000, deps = t => ({rpc: c.rpc, catWallet: async () => CAT_WALLET, now: () => t});
  const posted = await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: JSON.stringify(job(raws))}), env, deps(at));
  assert.equal(posted.status, 201);
  const p = await posted.json();
  assert.equal(p.status, 'queued'); assert.equal(p.mints, 3); assert.deepEqual(p.payment, {status: 'todo', terms: {usdg: 6, payTo: CAT_WALLET, from: PAYER}});
  // the same job again is the same job; one of its wallets in a new job is refused
  assert.equal((await (await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: JSON.stringify(job(raws))}), env, deps(at))).json()).existing, true);
  const again = await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: JSON.stringify(job([raws[0], signTx(key(40))]))}), env, deps(at));
  assert.equal(again.status, 409);
  // a bad job is refused with its code
  const bad = await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: JSON.stringify(job([signTx(key(41), {chainId: 1})]))}), env, deps(at));
  assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'WRONG_CHAIN');
  // due: secret only, and only within the minute before the open
  assert.equal((await mintJobsRoute(req('/mint/jobs/due'), env, deps(at))).status, 401);
  assert.equal((await mintJobsRoute(req('/mint/jobs/due', {headers: {authorization: 'Bearer wrong'}}), env, deps(at))).status, 401);
  assert.equal((await mintJobsRoute(req('/mint/jobs/due', {headers: {authorization: 'Bearer ' + SECRET}}), routeEnv({MINT_SENDER_SECRET: undefined}), deps(at))).status, 401, 'no secret set: closed');
  const auth = {headers: {authorization: 'Bearer ' + SECRET}};
  assert.deepEqual((await (await mintJobsRoute(req('/mint/jobs/due', auth), env, deps(at))).json()).jobs, []);
  const due = await (await mintJobsRoute(req('/mint/jobs/due', auth), env, deps((START - 30) * 1000))).json();
  assert.equal(due.jobs.length, 1); assert.equal(due.jobs[0].id, p.job); assert.equal(due.jobs[0].startTime, START);
  assert.deepEqual(due.jobs[0].txs.map(t => t.raw), raws.map(r => r.toLowerCase()));
  // the public status: counts, never a signed transaction
  const status = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(status.status, 'queued'); assert.deepEqual(status.txs, {queued: 3}); assert.doesNotMatch(JSON.stringify(status), /0x02f8/);
  // report
  const hashes = due.jobs[0].txs.map(t => t.hash);
  assert.equal((await mintJobsRoute(req('/mint/jobs/report', {method: 'POST', body: JSON.stringify({job: p.job, status: 'done'})}), env, deps(at))).status, 401);
  const rep = await mintJobsRoute(req('/mint/jobs/report', {method: 'POST', headers: auth.headers, body: JSON.stringify({job: p.job, status: 'done', note: '2 minted, 1 reverted',
    txs: [{hash: hashes[0], status: 'minted', block: 100}, {hash: hashes[1], status: 'minted', block: 100}, {hash: hashes[2], status: 'reverted', block: 101}]})}), env, deps(at));
  assert.equal(rep.status, 200);
  const after = await (await mintJobsRoute(req('/mint/jobs/' + p.job), env, deps(at))).json();
  assert.equal(after.status, 'done'); assert.deepEqual(after.txs, {minted: 2, reverted: 1}); assert.equal(after.note, '2 minted, 1 reverted');
  assert.equal((await mintJobsRoute(req('/mint/jobs/report', {method: 'POST', headers: auth.headers, body: JSON.stringify({job: p.job, status: 'paid'})}), env, deps(at))).status, 400);
  // after the open, a new job is not taken
  const late = await mintJobsRoute(req('/mint/jobs', {method: 'POST', body: JSON.stringify(job([signTx(key(42))]))}), env, deps((START + 120) * 1000));
  assert.equal(late.status, 400);
});
