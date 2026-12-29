// cat_texel (texel.mjs): quote -> the holder's one signature -> relay -> the piece on the Cat's record, with every refusal.
// Synthetic Texel, chain and store; a throwaway key plays the holder. No network, nothing paid.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {d1} from './test-d1.mjs';
import {texelCall, authDigest, authSigner, terms, worksLedger, finishRound, proveMessage, _resetModels, CREDITS, PLAN_S} from './texel.mjs';
import {catRecord} from './cat-record.mjs';

const KEY = new Uint8Array(32).fill(7), HOLDER = '0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(KEY, false).slice(1)).slice(12)).toString('hex');
const OTHER = '0x' + '22'.repeat(20), USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const word = v => BigInt(v).toString(16).padStart(64, '0');
const sign = auth => { const s = secp256k1.sign(authDigest(auth), KEY); return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16); };
const MODELS = [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image', imageSizes: [{width: 1024, height: 1024}, {width: 1344, height: 768}]},
  {id: 'wan-2-6-video', kind: 'video', priceUsd: 0.5, unit: '5 seconds', videoSeconds: [5, 10, 15], videoAspectRatios: ['16:9', '9:16']},
  {id: 'chatterbox-turbo', kind: 'voice', priceUsd: 0.06, unit: '1,000 characters'}, {id: 'trellis', kind: '3d', priceUsd: 0.03, unit: '1 asset'}];
const FILE = Buffer.from('a jazz cat, in bytes'), FILE_SHA = createHash('sha256').update(FILE).digest('hex');
const PRICE = {'seedream-4': '18900', 'wan-2-6-video': '350000', 'chatterbox-turbo': '42000'};
const required = amount => btoa(JSON.stringify({x402Version: 2, resource: {url: 'https://texel.run/api/v1/outputs', description: 'One output of Texel', mimeType: 'application/json'},
  accepts: [{scheme: 'exact', network: 'eip155:4663', amount, asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: '0x0F9Ca8534Fe3E2282d3E483861319381219445f0', maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}}]}));

// One synthetic world per test: Texel (quote, paid POST, outputs), the chain (receipt, block, logs) and a clock.
function world({owner = HOLDER, key = true, outputStatus = 'ready', settleTx = '0x' + 'ab'.repeat(32), paidValue = null, transfers = 1, quoteStatus = 402, relayStatus = 201, nonceTx = null} = {}) {
  _resetModels();
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite), relayed = [];
  const sqliteAuth = () => sqlite.prepare('SELECT auth FROM njc_texel_works ORDER BY at DESC LIMIT 1').get()?.auth || '{}';
  let now = 1_795_800_000_000, epoch = '3', who = owner, amount = null;
  const out = {id: 'img_abc', kind: 'image', model: 'seedream-4', status: outputStatus, createdAt: new Date(now).toISOString(), price: {micros: 27000}};
  const fetcher = async (url, init = {}) => {
    if (url.endsWith('/models')) return Response.json({data: MODELS});
    if (url.endsWith('/outputs') && init.method === 'POST') {
      const body = JSON.parse(init.body), pay = init.headers['PAYMENT-SIGNATURE'];
      if (!pay) { amount = PRICE[body.model]; return new Response(JSON.stringify({error: {message: 'Pay'}}), {status: quoteStatus, headers: {'payment-required': required(amount)}}); }
      relayed.push({body, payment: JSON.parse(atob(pay))});
      if (relayStatus === 402) return new Response('{"error":{"message":"authorization invalid"}}', {status: 402, headers: {'payment-required': required(amount)}});
      if (relayStatus !== 201) return new Response('{}', {status: relayStatus, headers: settleTx ? {'payment-response': btoa(JSON.stringify({success: true, transaction: settleTx}))} : {}});
      return Response.json({id: out.id, status: 'queued'}, {status: 201, headers: settleTx ? {'payment-response': btoa(JSON.stringify({success: true, transaction: settleTx, network: 'eip155:4663'}))} : {}});
    }
    return new Response('no', {status: 404});
  };
  // proof.js's readOutput reads Texel through the global fetch
  globalThis.fetch = async url => {
    url = String(url);
    if (url.endsWith(`/outputs/${out.id}`)) return Response.json(out);
    if (url.endsWith(`/outputs/${out.id}/file`)) return new Response(FILE, {headers: {'content-type': 'image/jpeg'}});
    return new Response('offline', {status: 404});
  };
  const rpc = async calls => calls.map(([m, p]) => {
    if (m === 'eth_getTransactionReceipt') {
      const v = paidValue ?? amount, logs = [];
      for (let i = 0; i < transfers; i++) logs.push({address: USDG, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + word(HOLDER), '0x' + word(CREDITS)], data: '0x' + word(v)});
      logs.push({address: USDG, topics: ['0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5', '0x' + word(HOLDER), '0x' + 'cd'.repeat(32)], data: '0x'});
      return p[0] && (p[0] === settleTx || p[0] === nonceTx) ? {status: '0x1', blockNumber: '0x10', logs} : null;
    }
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + Math.floor(now / 1000).toString(16)};
    if (m === 'eth_blockNumber') return '0x100';
    if (m === 'eth_getLogs') return nonceTx && p[0].topics[2] === JSON.parse(sqliteAuth()).nonce ? [{transactionHash: nonceTx}] : [];
    return null;
  });
  const deps = {db, fetcher, rpc, clock: () => now, waitMs: 0, facts: async () => ({owner: who, epoch}), isKey: async () => key,
    signedBy: async (account, message, signature) => account === HOLDER && signature === 'holder-signs:' + message.length,
    proofVerify: async () => ({ok: false, pending: true, why: 'not sealed'})};
  return {sqlite, db, deps, relayed, out, tick: ms => { now += ms; }, sell: () => { who = OTHER; epoch = '4'; }, get now() { return now; }};
}

test('EIP-3009 digest: the domain is USDG on Robinhood Chain and a holder signature recovers to the holder', () => {
  const a = {from: HOLDER, to: CREDITS, value: '18900', validAfter: '1', validBefore: '2', nonce: '0x' + '11'.repeat(32)};
  assert.equal(authSigner(a, sign(a)), HOLDER);
  assert.notEqual(authSigner({...a, value: '18901'}, sign(a)), HOLDER, 'a different amount is a different digest');
  assert.equal(authSigner(a, '0x1234'), null);
});

test('Texel terms: anything but x402 v2 exact USDG to Texel Credits on Robinhood Chain is refused', () => {
  assert.equal(terms(required('18900')).amount, 18900n);
  const bad = o => btoa(JSON.stringify(o)), good = JSON.parse(atob(required('5')));
  assert.throws(() => terms(bad({...good, accepts: [{...good.accepts[0], payTo: OTHER}]})), /payee/);
  assert.throws(() => terms(bad({...good, accepts: [{...good.accepts[0], network: 'eip155:8453'}]})), /payee/);
  assert.throws(() => terms(bad({...good, accepts: [{...good.accepts[0], maxTimeoutSeconds: 3600}]})), /amount or domain/);
  assert.throws(() => terms(null), /no PAYMENT-REQUIRED/);
  // 12-04: Texel lists USDC on Base next to USDG on Robinhood Chain; the City takes the Robinhood Chain one either way round.
  const base = {...good.accepts[0], network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: '0x7FA91F28519b17AeD437e1cf1ee46f5ADf359EdD'};
  assert.equal(terms(bad({...good, accepts: [base, good.accepts[0]]})).accepted.network, 'eip155:4663');
  assert.equal(terms(bad({...good, accepts: [good.accepts[0], base]})).amount, BigInt(good.accepts[0].amount));
});

test('quote: one plan for the holder to sign, nothing paid; the plan says why the holder pays', async () => {
  const w = world();
  const q = await texelCall('1', {kind: 'image', prompt: 'a tabby cat with a gold saxophone in a late-night club'}, w.deps);
  assert.equal(q.status, 'quoted'); assert.match(q.job, /^tx_[0-9a-f]{24}$/);
  assert.equal(q.price.usdg, '0.018900'); assert.equal(q.payer, HOLDER);
  const m = q.sign.typedData.message;
  assert.equal(m.from.toLowerCase(), HOLDER); assert.equal(m.to.toLowerCase(), CREDITS); assert.equal(m.value, '18900');
  assert.equal(Number(m.validBefore) - Math.floor(w.now / 1000), PLAN_S);
  assert.equal(q.sign.typedData.primaryType, 'TransferWithAuthorization'); assert.equal(q.sign.method, 'eth_signTypedData_v4');
  assert.match(q.whoPays, /ERC-6551 wallet is a contract/); assert.match(q.whoPays, /EIP-3009/);
  assert.equal(w.relayed.length, 0, 'nothing was paid');
});

test('quote refusals: over the cap, cap above 2 USDG, a contract-wallet holder, a wrong model, a bad request, too many open quotes', async () => {
  const w = world();
  await assert.rejects(texelCall('1', {kind: 'clip', prompt: 'the club', max_usdg: '0.2'}, w.deps), e => e.status === 402 && /over this call's cap of 0.200000/.test(e.message));
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x', max_usdg: '2.5'}, w.deps), /at most 2.000000 USDG/);
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x', model: 'wan-2-6-video'}, w.deps), /model for a image is one of: seedream-4/);
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x', width: 999, height: 999}, w.deps), /takes these sizes/);
  await assert.rejects(texelCall('1', {kind: 'sculpture', prompt: 'x'}, w.deps), /image, clip or voice/);
  await assert.rejects(texelCall('1', {kind: 'image', prompt: ''}, w.deps), /prompt/);
  const c = world({key: false});
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x'}, c.deps), e => e.status === 409 && /contract wallet/.test(e.message));
  const n = world();
  for (let i = 0; i < 10; i++) await texelCall('1', {kind: 'image', prompt: 'cat ' + i}, n.deps);
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'one more'}, n.deps), e => e.status === 429);
  assert.equal(Number(w.sqlite.prepare("SELECT COUNT(*) n FROM njc_texel_works").get().n), 0, 'a refused quote stores nothing');
});

// 12-29: Texel's model list answered 522 and cat_market said "model for image is one of: .". cat_texel checks a model only
// against a list it read: a 522, a timeout or an empty list says Texel can't be reached (503, retryable), and nothing is
// quoted or stored; a good list still names its models for a wrong one; a good request is unchanged.
test('Texel\'s model list down (522, timeout, empty): "can\'t be reached", never an empty "one of"; a good list is unchanged', async () => {
  const DOWN = 'Texel (the maker) can\'t be reached right now, so nothing was quoted. Try again shortly.';
  const models = {522: async () => new Response('error code: 522', {status: 522}), timeout: async () => { throw new DOMException('timed out', 'TimeoutError'); },
    empty: async () => Response.json({data: []})};
  for (const [how, read] of Object.entries(models)) {
    const w = world(), base = w.deps.fetcher;
    w.deps.fetcher = (url, init) => String(url).endsWith('/models') ? read() : base(url, init);
    for (const a of [{kind: 'image', prompt: 'x'}, {kind: 'image', prompt: 'x', model: 'no-such-model'}, {kind: 'voice', prompt: 'hi'}])
      await assert.rejects(texelCall('1', a, w.deps), e => e.message === DOWN && e.status === 503 && e.code === 'texel_unavailable', `${how} ${a.kind} ${a.model || ''}`);
    const stored = w.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'njc_texel_works'").get() ? Number(w.sqlite.prepare('SELECT COUNT(*) n FROM njc_texel_works').get().n) : 0;
    assert.equal(stored, 0, how + ': nothing stored'); assert.equal(w.relayed.length, 0, how + ': nothing paid');
  }
  const g = world();
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x', model: 'no-such-model'}, g.deps), e => e.message === 'model for a image is one of: seedream-4.' && e.status === 400);
  const q = await texelCall('1', {kind: 'image', prompt: 'a cat'}, g.deps);
  assert.equal(q.status, 'quoted'); assert.equal(q.price.usdg, '0.018900', 'a good request is quoted as before');
  const only3d = world(), base3d = only3d.deps.fetcher;
  only3d.deps.fetcher = async (url, init) => String(url).endsWith('/models') ? Response.json({data: [{id: 'trellis', kind: '3d', priceUsd: 0.03, unit: '1 asset'}]}) : base3d(url, init);
  await assert.rejects(texelCall('1', {kind: 'image', prompt: 'x'}, only3d.deps), e => e.message === 'Texel lists no image models right now, so nothing was quoted. Try again shortly.' && e.status === 503);
});

test('pay: the holder\'s signature is relayed once, the piece is fingerprinted, the payment checked on chain, and it is on the record', async () => {
  const w = world();
  const q = await texelCall('1', {kind: 'image', prompt: 'a cat with a gold sax'}, w.deps);
  const signature = sign(q.sign.typedData.message);
  const r = await texelCall('1', {job: q.job, signature}, w.deps);
  assert.equal(w.relayed.length, 1);
  const p = w.relayed[0].payment;
  assert.equal(p.x402Version, 2); assert.equal(p.payload.signature, signature); assert.deepEqual(p.payload.authorization, q.sign.typedData.message);
  assert.equal(p.accepted.payTo.toLowerCase(), CREDITS); assert.equal(w.relayed[0].body.prompt, 'a cat with a gold sax');
  assert.equal(r.status, 'made'); assert.equal(r.file.sha256, FILE_SHA); assert.equal(r.payTx, '0x' + 'ab'.repeat(32)); assert.equal(r.paymentChecked, true);
  assert.equal(r.payer, HOLDER); assert.equal(r.output.id, 'img_abc');
  // the same signature again never pays twice
  const again = await texelCall('1', {job: q.job, signature}, w.deps);
  assert.equal(w.relayed.length, 1); assert.equal(again.status, 'made');
  const led = await worksLedger(w.db, '1');
  assert.equal(led.made, 1); assert.equal(led.paidUsdg, '0.018900'); assert.match(led.head, /^0x[0-9a-f]{64}$/); assert.equal(led.pieces[0].file.sha256, FILE_SHA);
  const rec = catRecord({cat: '1', wallet: '0x' + '1'.repeat(40), rows: [], income: {payers: []}, title: null, works: led});
  assert.equal(rec.works.made, 1); assert.match(rec.works.source, /holder's own wallet/);
  assert.equal(catRecord({cat: '1', wallet: '0x' + '1'.repeat(40), rows: [], income: {payers: []}, title: null}).works, undefined, 'records built without the source are unchanged');
});

test('pay refusals: a stranger\'s signature, an expired quote, a Cat that changed hands', async () => {
  const w = world();
  const q = await texelCall('1', {kind: 'image', prompt: 'x'}, w.deps);
  const strangerKey = new Uint8Array(32).fill(9), s = secp256k1.sign(authDigest(q.sign.typedData.message), strangerKey);
  await assert.rejects(texelCall('1', {job: q.job, signature: '0x' + s.toCompactHex() + (27 + s.recovery).toString(16)}, w.deps), e => e.status === 401);
  await assert.rejects(texelCall('2', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps), e => e.status === 404, 'a job is one Cat\'s');
  w.tick((PLAN_S - 5) * 1000);
  await assert.rejects(texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps), e => e.status === 410);
  const h = world(), q2 = await texelCall('1', {kind: 'image', prompt: 'x'}, h.deps);
  h.sell();
  await assert.rejects(texelCall('1', {job: q2.job, signature: sign(q2.sign.typedData.message)}, h.deps), e => e.status === 409 && /changed hands/.test(e.message));
  assert.equal(w.relayed.length + h.relayed.length, 0, 'nothing reached Texel');
});

test('finish: a payment that does not match the quote fails the piece; a render in progress waits for the cron; the cron closes old quotes', async () => {
  const w = world({paidValue: '99'});
  const q = await texelCall('1', {kind: 'image', prompt: 'x'}, w.deps);
  const r = await texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps);
  assert.equal(r.status, 'failed'); assert.match(r.why, /not the quoted 0.018900/);
  const two = world({transfers: 2}), q2 = await texelCall('1', {kind: 'image', prompt: 'x'}, two.deps);
  assert.equal((await texelCall('1', {job: q2.job, signature: sign(q2.sign.typedData.message)}, two.deps)).status, 'failed');
  const slow = world({outputStatus: 'running'});
  const q3 = await texelCall('1', {kind: 'image', prompt: 'x'}, slow.deps);
  assert.equal((await texelCall('1', {job: q3.job, signature: sign(q3.sign.typedData.message)}, slow.deps)).status, 'rendering');
  slow.out.status = 'ready';
  const q4 = await texelCall('1', {kind: 'image', prompt: 'never signed'}, slow.deps);
  slow.tick((PLAN_S + 120) * 1000);
  await finishRound(slow.deps);
  assert.equal((await texelCall('1', {read: q3.job}, slow.deps)).status, 'made');
  assert.equal((await texelCall('1', {read: q4.job}, slow.deps)).status, 'expired');
});

test('the proof: once the hours are sealed, jazzcat proof\'s verify ties the payment and its id goes on the record', async () => {
  const w = world();
  const q = await texelCall('1', {kind: 'image', prompt: 'x'}, w.deps);
  await texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps);
  let asked = 0;
  w.deps.proofVerify = async (output, tx) => { asked++; return {ok: true, id: 'f'.repeat(64), paid: {wallet: HOLDER}, file: {sha256: FILE_SHA}, output: {id: output}, tx}; };
  await finishRound(w.deps);
  assert.equal(asked, 0, 'not before the hours around the payment are sealed');
  w.tick(3 * 3600e3);
  await finishRound(w.deps);
  const r = await texelCall('1', {read: q.job}, w.deps);
  assert.equal(r.status, 'proven'); assert.equal(r.proof.id, 'f'.repeat(64)); assert.match(r.proof.check, /npx jazzcat proof <file> img_abc 0x/);
});

test('prove: only the holder (signed) or the runtime puts a piece made elsewhere on the record, only the holder\'s own, once', async () => {
  const w = world();
  const okProof = wallet => async () => ({ok: true, id: 'e'.repeat(64), says: 'Wallet paid', paid: {wallet, usdgMicros: '350000', paidAt: new Date(w.now).toISOString()},
    file: {sha256: FILE_SHA, bytes: FILE.length, contentType: 'video/mp4'}, output: {id: 'vid_x', kind: 'video', model: 'wan-2-6-video'}});
  w.deps.proofVerify = okProof(HOLDER);
  const tx = '0x' + 'ef'.repeat(32);
  await assert.rejects(texelCall('1', {prove: {output: 'vid_x', tx}}, w.deps), e => e.status === 401 && /personal_signs/.test(e.message) && e.sign.includes('put Texel output vid_x'));
  const at = Math.floor(w.now / 1000), msg = proveMessage({cat: 1, holder: HOLDER, output: 'vid_x', at});
  const r = await texelCall('1', {prove: {output: 'vid_x', tx, at, signature: 'holder-signs:' + msg.length}}, w.deps);
  assert.equal(r.status, 'proven'); assert.equal(r.kind, 'clip'); assert.equal(r.usdg, '0.350000');
  await assert.rejects(texelCall('2', {prove: {output: 'vid_x', tx}}, w.deps, {runtime: true}), e => e.status === 409 && /already on JazzCat #1/.test(e.message));
  w.deps.proofVerify = okProof(OTHER);
  await assert.rejects(texelCall('1', {prove: {output: 'vid_y', tx}}, w.deps, {runtime: true}), e => e.status === 403);
  w.deps.proofVerify = async () => ({ok: false, step: 'payment', why: 'That transaction is not a USDG payment to Texel Credits.'});
  await assert.rejects(texelCall('1', {prove: {output: 'vid_z', tx}}, w.deps, {runtime: true}), /not a USDG payment/);
});

test('the brief: the Cat writes the prompt on its holder\'s Orbio balance, with the same auth as cat_sets', async () => {
  const w = world();
  let seen = null;
  w.deps.ask = async (cat, body, runtime) => { seen = {cat, body, runtime}; return {answer: '{"prompt": "I play a gold sax under a neon moon"}', spend: {receipt: 7, charged: '0.01'}}; };
  const q = await texelCall('1', {kind: 'image', prompt: 'me at the club', brief: true, at: 1, signature: '0xsig'}, w.deps);
  assert.equal(q.prompt, 'I play a gold sax under a neon moon'); assert.equal(q.brief.receipt, 7);
  assert.equal(seen.body.at, 1); assert.equal(seen.body.signature, '0xsig'); assert.match(seen.body.messages[0].content, /JazzCat #1/);
  assert.match(seen.body.messages[0].content, /No real people, no brand names, no logos/);
});

test('the vendored jazzcat proof is jazzcat@1.0.0\'s own files, unchanged (so the City\'s proof and npx jazzcat proof agree)', () => {
  const h = f => createHash('sha256').update(readFileSync(new URL(f, import.meta.url))).digest('hex');
  assert.equal(h('./vendor/jazzcat/proof.js'), 'c62b515516b39f22067c59dc98fdb9ca3c694dc919cac892af33cc5f84e7d467');
  assert.equal(h('./vendor/jazzcat/keccak.js'), '54b920de3d5ce5214b63d96394d71fe9dd8484daeb8e78e88e9c684874e576d0');
});

test('a relay with no output: Texel refusing the payment is not on the record; no answer is failed until the chain shows what it paid', async () => {
  const r402 = world({relayStatus: 402}), q = await texelCall('1', {kind: 'image', prompt: 'x'}, r402.deps);
  await assert.rejects(texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, r402.deps), /refused the payment, so nothing was paid/);
  assert.equal((await texelCall('1', {read: q.job}, r402.deps)).status, 'refused');
  assert.equal((await worksLedger(r402.db, '1')).pieces.length, 0);
  const lost = world({relayStatus: 500, settleTx: null, nonceTx: '0x' + '9a'.repeat(32)}), q2 = await texelCall('1', {kind: 'image', prompt: 'x'}, lost.deps);
  await assert.rejects(texelCall('1', {job: q2.job, signature: sign(q2.sign.typedData.message)}, lost.deps), /shows on this job within 10 minutes/);
  assert.equal((await worksLedger(lost.db, '1')).pieces.length, 0, 'nothing on the record until a payment is found');
  await finishRound(lost.deps);
  const j = await texelCall('1', {read: q2.job}, lost.deps);
  assert.equal(j.status, 'failed'); assert.equal(j.payTx, '0x' + '9a'.repeat(32)); assert.match(j.why, /did settle \(0.018900 USDG\); Texel keeps it as credit/);
  assert.equal((await worksLedger(lost.db, '1')).pieces.length, 1);
});

test('Codex #230: a pending imported proof is tied later; a rejected payment never counts as paid; the cron rotates unresolved jobs', async () => {
  // 1. prove before Texel seals the hours: made, then proven by the cron
  const w = world(), at = Math.floor(w.now / 1000);
  let sealed = false;
  w.deps.proofVerify = async () => ({ok: sealed, pending: !sealed, why: sealed ? undefined : 'not sealed', id: 'd'.repeat(64), paid: {wallet: HOLDER, usdgMicros: '18900', paidAt: new Date(w.now).toISOString()},
    file: {sha256: FILE_SHA, bytes: FILE.length, contentType: 'image/jpeg'}, output: {id: 'img_late', kind: 'image', model: 'seedream-4'}});
  const msg = proveMessage({cat: 1, holder: HOLDER, output: 'img_late', at});
  const r = await texelCall('1', {prove: {output: 'img_late', tx: '0x' + 'ee'.repeat(32), at, signature: 'holder-signs:' + msg.length}}, w.deps);
  assert.equal(r.status, 'made'); assert.equal(r.why, undefined);
  sealed = true; w.tick(3 * 3600e3);
  await finishRound(w.deps);
  assert.equal((await texelCall('1', {read: r.job}, w.deps)).status, 'proven');
  // 2. a payment that did not match the quote is listed but not counted
  const bad = world({paidValue: '99'}), q = await texelCall('1', {kind: 'image', prompt: 'x'}, bad.deps);
  await texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, bad.deps);
  const led = await worksLedger(bad.db, '1');
  assert.equal(led.pieces.length, 1); assert.equal(led.pieces[0].status, 'failed'); assert.equal(led.paidUsdg, '0.000000');
  // 3. four relays with no answer: the fourth is checked within two rounds, not after the first three age out
  const many = world({relayStatus: 500, settleTx: null}), jobs = [];
  for (let i = 0; i < 4; i++) {
    const qi = await texelCall('1', {kind: 'image', prompt: 'x' + i}, many.deps); jobs.push(qi.job);
    await assert.rejects(texelCall('1', {job: qi.job, signature: sign(qi.sign.typedData.message)}, many.deps));
    many.tick(1000);
  }
  const looked = [];
  const rpc0 = many.deps.rpc;
  many.deps.rpc = async calls => { for (const [m, p] of calls) if (m === 'eth_getLogs') looked.push(p[0].topics[2]); return rpc0(calls); };
  await finishRound(many.deps); many.tick(600e3); await finishRound(many.deps);
  const nonces = jobs.map(j => JSON.parse(many.sqlite.prepare('SELECT auth FROM njc_texel_works WHERE id=?').get(j).auth).nonce);
  assert.ok(looked.includes(nonces[3]), 'the fourth unresolved job was looked up');
});

test('Codex #230 round 2: Texel not answering during the proof is retried; a failed relay that named its tx is checked and counted', async () => {
  const w = world();
  const q = await texelCall('1', {kind: 'image', prompt: 'x'}, w.deps);
  await texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps);
  w.tick(3 * 3600e3);
  w.deps.proofVerify = async () => ({ok: false, step: 'output', why: 'Texel did not answer; try again.'});
  await finishRound(w.deps);
  assert.equal((await texelCall('1', {read: q.job}, w.deps)).why, undefined, 'a transient answer is not stored as the verdict');
  w.deps.proofVerify = async () => ({ok: true, id: 'c'.repeat(64), paid: {wallet: HOLDER}, file: {sha256: FILE_SHA}});
  w.tick(600e3); await finishRound(w.deps);
  assert.equal((await texelCall('1', {read: q.job}, w.deps)).status, 'proven');
  // a paid relay that answered 500 but named its transaction
  const f = world({relayStatus: 500}), q2 = await texelCall('1', {kind: 'image', prompt: 'x'}, f.deps);
  await assert.rejects(texelCall('1', {job: q2.job, signature: sign(q2.sign.typedData.message)}, f.deps), /A payment did settle/);
  assert.equal((await worksLedger(f.db, '1')).paidUsdg, '0.000000', 'not counted before it is checked');
  await finishRound(f.deps);
  const j = await texelCall('1', {read: q2.job}, f.deps);
  assert.equal(j.paymentChecked, true); assert.match(j.why, /did settle \(0.018900 USDG\)/);
  assert.equal((await worksLedger(f.db, '1')).paidUsdg, '0.018900');
});

test('Codex #230 round 3: a chain error inside the tie is retried, a computed tie verdict is kept, and retries are bounded', async () => {
  const mk = async () => { const w = world(), q = await texelCall('1', {kind: 'image', prompt: 'x'}, w.deps);
    await texelCall('1', {job: q.job, signature: sign(q.sign.typedData.message)}, w.deps); w.tick(3 * 3600e3); return {w, job: q.job}; };
  // the tie's own catch turns an RPC failure into {step: 'tie', why: 'Robinhood Chain: …'} with no hours
  const a = await mk();
  a.w.deps.proofVerify = async () => ({ok: false, step: 'tie', why: 'Robinhood Chain: no endpoint answered', tie: {tied: false, why: 'Robinhood Chain: no endpoint answered'}});
  await finishRound(a.w.deps);
  assert.equal((await texelCall('1', {read: a.job}, a.w.deps)).why, undefined);
  a.w.deps.proofVerify = async () => ({ok: true, id: 'b'.repeat(64), paid: {wallet: HOLDER}, file: {sha256: FILE_SHA}});
  a.w.tick(600e3); await finishRound(a.w.deps);
  assert.equal((await texelCall('1', {read: a.job}, a.w.deps)).status, 'proven');
  // a tie computed from the sealed hours is a verdict
  const b = await mk();
  b.w.deps.proofVerify = async () => ({ok: false, step: 'tie', why: '2 paid outputs of this kind, model, length and price were made around this payment', tie: {tied: false, hours: [{hour: 'x', sealed: true, fits: 2}]}});
  await finishRound(b.w.deps);
  assert.match((await texelCall('1', {read: b.job}, b.w.deps)).why, /2 paid outputs/);
  // an answer that never becomes a verdict stops after TIE_TRIES
  const c = await mk();
  c.w.deps.proofVerify = async () => ({ok: false, step: 'output', why: 'Texel did not answer; try again.'});
  for (let i = 0; i < 12; i++) { await finishRound(c.w.deps); c.w.tick(600e3); }
  assert.match((await texelCall('1', {read: c.job}, c.w.deps)).why, /after 12 tries/);
});

// Review 2026-11-28: quotes need no signature, so one caller could fill a Cat's 10 open-quote slots every 10 minutes and
// lock its holder out. The Cat's cap now counts each caller's own quotes; each caller also has a cap across Cats; the
// City-wide cap (it protects Texel) stays.
test('quote spam: another caller cannot use up the holder\'s quotes; each caller has its own caps', async () => {
  const w = world();
  const ask = (caller, cat = '1') => texelCall(cat, {kind: 'image', prompt: 'a tabby cat with a gold saxophone'}, {...w.deps, caller});
  for (let i = 0; i < 10; i++) await ask('203.0.113.9');
  await assert.rejects(ask('203.0.113.9'), e => e.status === 429 && /10 unpaid quotes/.test(e.message), 'the spammer hits its own cap');
  const mine = await ask('198.51.100.7');
  assert.equal(mine.status, 'quoted', 'the holder, from another address, still gets a quote');
  // across Cats: one caller holds at most 30 open quotes
  const w2 = world();
  const many = (caller, cat) => texelCall(cat, {kind: 'image', prompt: 'a tabby cat'}, {...w2.deps, caller});
  for (let c = 1; c <= 30; c++) await many('192.0.2.5', String(c));
  await assert.rejects(many('192.0.2.5', '31'), e => e.status === 429 && /30 unpaid quotes/.test(e.message));
  assert.equal((await many('192.0.2.6', '31')).status, 'quoted');
  // the City runtime is not capped per caller
  const w3 = world();
  for (let i = 0; i < 12; i++) await texelCall('1', {kind: 'image', prompt: 'a tabby cat'}, {...w3.deps, caller: '203.0.113.9'}, {runtime: true}).catch(e => { if (!/10 unpaid/.test(e.message)) throw e; });
});
