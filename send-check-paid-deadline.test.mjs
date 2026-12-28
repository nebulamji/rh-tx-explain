// MiraiFi 12-27 (tg/drafts/build-tickets/send-check-paid-timeout-20261227.md): two signed send checks answered 503 "Read timed
// out". The paid read started only after the seller terms, verify and the claim, and a cold history read of their pair takes
// 3.7-5.3 s, so it missed the deadline. Now a signed City check starts its read beside those, and the unpaid 402 prewarms the
// same pair's read so the signed call that follows finds it kept. Still: a read that doesn't complete answers 503 and settles
// nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import worker, {CHECK_DEADLINE_MS} from './worker.mjs';
import {reserveReadSlot, readSlotsInUse, PREWARM_CAP} from './poison.mjs';

const city = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const house = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const wallet = '0x' + '81'.repeat(20);
const account = key(1227), payer = addressOf(account), stranger = key(1228);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
let nonces = 9000, payees = 0x9000;
const freshPayee = () => '0x' + (payees++).toString(16).padStart(40, '0');   // send_check keeps answers per pair for 5 minutes

// A fake Robinhood Chain. ownerMs delays each seller-ownership read (the batch with eth_chainId: the offer's, the paid terms', the
// fresh seller check's). logsPlan says what the n-th eth_getLogs batch does: a delay in ms, or 'hang' (never answers); batches
// past the plan answer at once, or hang with rest: 'hang'. balance is every USDG balance read, in base units.
function fakeChain(t, {ownerMs = 0, logsPlan = [], rest = 0, balance = 10_000_000} = {}) {
  const seen = {logs: 0, urls: [], logsAt: [], searches: [], searchesAt: n => seen.searches.findIndex(x => x.url >= n) === -1 ? seen.searches.length : seen.searches.findIndex(x => x.url >= n)};
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input?.url || input); seen.urls.push(url);
    const hang = () => new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason)));
    if (!init.body) return new Response('not found', {status: 404});
    const calls = JSON.parse(init.body), list = Array.isArray(calls) ? calls : [calls];
    if (list.some(c => c.method === 'eth_chainId') && ownerMs) await new Promise(r => setTimeout(r, ownerMs));
    for (const c of list) if (c.method === 'eth_getLogs') { const f = c.params[0]; seen.searches.push({url: seen.urls.length - 1, address: f.address || null, span: Number(BigInt(f.toBlock) - BigInt(f.fromBlock))}); }
    if (list.some(c => c.method === 'eth_getLogs')) {
      const step = seen.logs < logsPlan.length ? logsPlan[seen.logs] : rest; seen.logs++; seen.logsAt.push(performance.now());
      if (step === 'hang') return hang();
      if (step) await new Promise(r => setTimeout(r, step));
    }
    const out = list.map(({id, method, params}) => {
      let result = null;
      if (method === 'eth_chainId') result = '0x1237';
      else if (method === 'eth_getBlockByNumber') result = {number: '0x100', hash: word(99), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
      else if (method === 'eth_getCode') result = '0x';
      else if (method === 'eth_blockNumber') result = '0x100';
      else if (method === 'eth_getLogs') result = [];
      else if (method === 'eth_call') {
        const {to, data} = params[0], sel = data.slice(0, 10);
        if (sel === '0xe94a0102') result = word(0);
        else if (sel === '0x70a08231') result = word(balance);
        else if (sel === '0x6352211e' && String(to).toLowerCase() === GENESIS) result = '0x' + '0'.repeat(24) + house;
        else result = '0x';
      }
      return {jsonrpc: '2.0', id, result};
    });
    return Response.json(Array.isArray(calls) ? out : out[0]);
  });
  return seen;
}

function store() {
  const sqlite = new DatabaseSync(':memory:'), QDB = d1(sqlite);
  const has = name => sqlite.prepare('SELECT count(*) AS n FROM sqlite_master WHERE name=?').get(name).n > 0;
  return {QDB, sqlite,
    queued: nonce => has('njc_settle_queue') ? sqlite.prepare('SELECT status FROM njc_settle_queue WHERE nonce=?').all(nonce.toLowerCase()).map(r => r.status) : [],
    openClaims: () => has('x402_claims') ? sqlite.prepare('SELECT count(*) AS n FROM x402_claims WHERE tx IS NULL').get().n : 0};
}

// A ctx whose waitUntil keeps every background promise, so a test can wait for them.
const context = () => { const waits = []; return {waits, waitUntil: p => { waits.push(p); }, done: () => Promise.allSettled(waits)}; };

// The unpaid offer (with ctx, so a prewarm can run), then a signed v2 USDG authorization for it.
// amount: sign a different amount than the offer's, and declare it in accepted (the caller's own terms).
async function purchase(env, {to = freshPayee(), nonce = 'client', ctx = {}, signer = account, amount = null, from = wallet} = {}) {
  const url = 'https://test.invalid/x402/send-check?from=' + from + '&to=' + to;
  const challenge = await worker.fetch(new Request(url), env, ctx);
  assert.equal(challenge.status, 402);
  const offered = JSON.parse(atob(challenge.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
  if (amount !== null) offered.amount = amount;
  const authorization = {from: payer, to: city, value: amount ?? '900000', validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240),
    nonce: nonce === 'offer' ? offered.extra.authorizationNonce : word(++nonces)};
  const proof = {x402Version: 2, accepted: offered, payload: {authorization, signature: signAuth(signer, authorization)}};
  return {nonce: authorization.nonce, url,
    send: async (sendCtx = {}) => { const t0 = performance.now(), res = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(proof))}}), env, sendCtx);
      return {res, body: await res.json(), ms: performance.now() - t0}; }};
}

const facilitatorCalls = seen => seen.urls.filter(u => /\/(verify|settle)$/.test(u));

test('a cold 4.5 s history read on the signed path completes and settles, with slow seller reads (was 503 Read timed out)', async t => {
  // Each seller read takes 1.2 s. Started after the terms, verify and the claim, the read ran past the deadline less the reserve.
  const seen = fakeChain(t, {ownerMs: 1200, logsPlan: [4500, 0]});
  const s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  for (const nonce of ['offer', 'client']) {
    seen.logs = 0;
    const buy = await purchase(env, {nonce});
    assert.equal(seen.logs, 0, 'the offer without waitUntil read no history: this read is cold');
    const got = await buy.send();
    assert.equal(got.res.status, 200, nonce + ': ' + JSON.stringify(got.body));
    assert.equal(got.body.verdict, 'UNKNOWN', nonce);
    assert.equal(got.body.cached, undefined, nonce + ': a cold read, not a kept one');
    assert.equal(got.body.payment.settlement, 'pending', nonce);
    assert.deepEqual(s.queued(buy.nonce), ['queued'], nonce + ': exactly one settlement queued, after the read');
    assert.ok(got.ms < CHECK_DEADLINE_MS + 500, `${nonce}: answered in ${Math.round(got.ms)} ms`);
  }
  assert.deepEqual(facilitatorCalls(seen), [], 'a City check never calls a facilitator');
});

test('a 5.8 s cold history read with no prewarm completes and settles inside the 8 s deadline (was 503 at 6.5 s)', async t => {
  // No waitUntil on the offer, so no prewarm: the read is cold and has only the deadline less the recheck reserve.
  const seen = fakeChain(t, {logsPlan: [5800, 0]});
  const s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  assert.ok(CHECK_DEADLINE_MS >= 8000, 'the deadline this case needs');
  const buy = await purchase(env);
  assert.equal(seen.logs, 0, 'the offer read no history: this read is cold');
  const got = await buy.send();
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.verdict, 'UNKNOWN');
  assert.equal(got.body.cached, undefined, 'a cold read, not a kept one');
  assert.equal(got.body.payment.settlement, 'pending');
  assert.deepEqual(s.queued(buy.nonce), ['queued'], 'exactly one settlement queued, after the read');
  assert.ok(got.ms > 5800 && got.ms < CHECK_DEADLINE_MS + 500, `answered in ${Math.round(got.ms)} ms`);
  assert.deepEqual(facilitatorCalls(seen), []);
});

test('a 12 s cold history read completes and settles inside the 25 s deadline (P0 12-28: was 503 at 8 s)', async t => {
  const seen = fakeChain(t, {logsPlan: [12000, 0]});
  const s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  assert.equal(CHECK_DEADLINE_MS, 25000);
  const buy = await purchase(env, {from: '0x' + '88'.repeat(20)}), got = await buy.send();
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.payment.settlement, 'pending');
  assert.deepEqual(s.queued(buy.nonce), ['queued']);
  assert.ok(got.ms > 12000 && got.ms < CHECK_DEADLINE_MS, `answered in ${Math.round(got.ms)} ms`);
  assert.ok(seen.logs > 0);
});

for (const route of ['poison-check', 'full-check']) {
  test(`the unpaid 402 of a ${route} keeps the wallet's history where any isolate reads it; the signed call reads only the blocks since`, async t => {
    const seen = fakeChain(t), s = store(), env = {CITY_WALLET: city, QDB: s.QDB}, ctx = context(), who = '0x' + (route === 'poison-check' ? '89' : '8a').repeat(20);
    const url = 'https://test.invalid/x402/' + route + '?address=' + who;
    const challenge = await worker.fetch(new Request(url), env, ctx);
    assert.equal(challenge.status, 402);
    await ctx.done();
    assert.ok(seen.logs > 0, 'the 402 started the read');
    assert.equal(s.sqlite.prepare('SELECT count(*) AS n FROM njc_history_reads WHERE wallet=?').get(who).n, 1, 'and kept it in D1');
    const offered = JSON.parse(atob(challenge.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
    const authorization = {from: payer, to: city, value: offered.amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240), nonce: offered.extra.authorizationNonce || word(++nonces)};
    const before = seen.urls.length;
    const res = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify({x402Version: 2, accepted: offered, payload: {authorization, signature: signAuth(account, authorization)}}))}}), env, {});
    const body = await res.json();
    if (route === 'poison-check') assert.equal(res.status, 200, JSON.stringify(body));
    const wide = seen.searches.slice(seen.searchesAt(before)).filter(f => f.span > 1000 && !f.address);
    assert.deepEqual(wide, [], 'no window search of the wallet history in the signed call');
  });
}

test('the unpaid 402 prewarms the pair: the signed call is answered from the kept read, with no history read of its own', async t => {
  const seen = fakeChain(t), s = store(), env = {CITY_WALLET: city, QDB: s.QDB}, ctx = context();
  const buy = await purchase(env, {ctx});
  await ctx.done();
  const prewarmed = seen.logs;
  assert.ok(prewarmed > 0, 'the 402 started a send-check read');
  const got = await buy.send();
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.cached, true, 'answered from the prewarmed read');
  assert.equal(seen.logs, prewarmed, 'the signed call read no history of its own');
  assert.deepEqual(s.queued(buy.nonce), ['queued']);
});

test('repeated 402s for one pair start one prewarm read', async t => {
  const seen = fakeChain(t, {rest: 300}), s = store(), env = {CITY_WALLET: city, QDB: s.QDB}, ctx = context();
  // Each pair pays from its own wallet: a second pair from the same wallet would read only the blocks since the shared store's copy.
  const offerFor = (to, from = wallet) => worker.fetch(new Request('https://test.invalid/x402/send-check?from=' + from + '&to=' + to), env, ctx);
  assert.equal((await offerFor(freshPayee(), '0x' + '87'.repeat(20))).status, 402);
  await ctx.done();
  const oneRead = seen.logs;   // the log batches of one whole send-check read of a wallet read nowhere before
  assert.ok(oneRead > 0);
  const to = freshPayee(), other = '0x' + '86'.repeat(20);
  for (let i = 0; i < 3; i++) assert.equal((await offerFor(to, other)).status, 402);
  await ctx.done();
  assert.equal(seen.logs, 2 * oneRead, 'three 402s for one pair started one read, not three');
  for (const bad of ['0x1234', wallet.slice(0, 41)]) {   // not a full address: no read
    const before = seen.logs, r = await worker.fetch(new Request('https://test.invalid/x402/send-check?from=' + wallet + '&to=' + bad), env, ctx);
    await ctx.done();
    assert.equal(r.status, 400);
    assert.equal(seen.logs, before, bad + ': no prewarm');
  }
});

test('a signed call that arrives while the prewarm is still reading answers with the prewarm\'s read when it lands', async t => {
  // Log batch 1 is the prewarm's read (2.5 s); every later batch (the signed call's own read) never answers. Without the
  // prewarm, or without looking at the kept reads, the signed call can only time out.
  const seen = fakeChain(t, {logsPlan: [2500], rest: 'hang'});
  const s = store(), env = {CITY_WALLET: city, QDB: s.QDB}, ctx = context();
  const buy = await purchase(env, {ctx}), got = await buy.send();
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.cached, true);
  assert.deepEqual(s.queued(buy.nonce), ['queued']);
  assert.ok(seen.logs >= 2, 'the signed call started its own read too: ' + seen.logs);
  await ctx.done();
});

test('a payment signed by someone other than the payer starts no read and settles nothing', async t => {
  const seen = fakeChain(t), s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase(env, {signer: stranger}), got = await buy.send();
  assert.equal(got.res.status, 402, JSON.stringify(got.body));
  assert.equal(got.body.error, 'invalid_signature');
  assert.equal(seen.logs, 0, 'no history read for a payload that fails verify');
  assert.deepEqual(s.queued(buy.nonce), []);
});

test('a correctly signed authorization from an empty wallet starts no read and settles nothing', async t => {
  // Signing costs nothing; the early read waits for verify's chain half (balance and nonce), so this drives no history read.
  const seen = fakeChain(t, {balance: 0}), s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase(env), got = await buy.send();
  assert.equal(got.res.status, 402, JSON.stringify(got.body));
  assert.equal(got.body.error, 'insufficient_funds');
  assert.equal(seen.logs, 0, 'no history read for an unfunded payer');
  assert.deepEqual(s.queued(buy.nonce), []);
  assert.equal(s.openClaims(), 0);
});

test('a signed call at the route\'s own price from a funded payer starts its read before the seller terms are read', async t => {
  // Seller reads take 1.5 s each; the early read's first log search starts right after the early verify, not after the terms.
  const seen = fakeChain(t, {ownerMs: 1500}), s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase(env), t0 = performance.now(), got = await buy.send();
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.ok(seen.logsAt.length > 0 && seen.logsAt[0] - t0 < 750, `first log search ${Math.round(seen.logsAt[0] - t0)} ms in`);
  assert.deepEqual(s.queued(buy.nonce), ['queued']);
  assert.equal(readSlotsInUse(), 0, 'the early read gave its slot back');
});

for (const [label, amount, balance] of [['a zero-value authorization from an empty key', '0', 0], ['a dust authorization declaring its dust', '1', 1]]) {
  test(label + ' starts no read and settles nothing (review on 7f757f2c)', async t => {
    // The early verify checks the payment against the terms the caller declared; at 0 (or 1) the balance covers it. The read
    // still waits for the route's own price.
    const seen = fakeChain(t, {balance}), s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
    const buy = await purchase(env, {amount}), got = await buy.send();
    await new Promise(r => setTimeout(r, 300));   // anything started in the background would have searched logs by now
    assert.equal(got.res.status, 402, JSON.stringify(got.body));
    assert.equal(got.body.error, 'payment_requirements_mismatch');
    assert.equal(seen.logs, 0, 'no history read');
    assert.deepEqual(s.queued(buy.nonce), []);
    assert.equal(s.openClaims(), 0);
  });
}

test('the paid early read takes a background-read slot: with every slot held it waits for the claim, and still completes', async t => {
  const seen = fakeChain(t, {ownerMs: 1500}), s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  const held = Array.from({length: PREWARM_CAP}, () => reserveReadSlot(null));
  try {
    assert.ok(held.every(Boolean));
    const buy = await purchase(env), t0 = performance.now(), got = await buy.send();
    assert.equal(got.res.status, 200, JSON.stringify(got.body));
    assert.ok(seen.logsAt[0] - t0 >= 1400, `no early read: first log search ${Math.round(seen.logsAt[0] - t0)} ms in, after the terms`);
    assert.deepEqual(s.queued(buy.nonce), ['queued']);
  } finally { held.forEach(release => release?.()); }
  assert.equal(readSlotsInUse(), 0);
});

test('a signed read that never completes answers 503 inside the deadline, releases its claim and settles nothing', async t => {
  const seen = fakeChain(t, {ownerMs: 300, rest: 'hang'});
  const s = store(), env = {CITY_WALLET: city, QDB: s.QDB};
  for (const nonce of ['offer', 'client']) {
    const buy = await purchase(env, {nonce}), got = await buy.send();
    assert.equal(got.res.status, 503, nonce + ': ' + JSON.stringify(got.body));
    assert.equal(got.body.paid, false, nonce);
    assert.equal(got.body.payment, undefined, nonce);
    assert.equal(got.res.headers.has('payment-response') || got.res.headers.has('x-payment-response'), false, nonce);
    assert.deepEqual(s.queued(buy.nonce), [], nonce + ': no settlement queued');
    assert.equal(s.openClaims(), 0, nonce + ': the claim is released');
    assert.ok(got.ms < CHECK_DEADLINE_MS + 500, `${nonce}: answered in ${Math.round(got.ms)} ms`);
  }
  assert.deepEqual(facilitatorCalls(seen), [], 'no facilitator verify or settle');
});
