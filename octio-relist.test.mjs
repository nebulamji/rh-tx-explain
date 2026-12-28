// Octio relist (12-18, tg/drafts/build-tickets/octio-live-503-and-speed.md). Octio lists poison-check, send-check and
// full-check and charges its buyer for every 200. A paid City check that does not complete answers 503, releases its claim
// and queues no settlement, whichever nonce was signed; a complete one answers 200 and queues exactly one. The fresh seller
// check still runs after the read; the reads ask the City's keyed node first; the unpaid offer is bounded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import worker, {CHECK_DEADLINE_MS, OFFER_TERMS_MS, OFFER_QUOTES_MS, fullCheck} from './worker.mjs';
import {readChain} from './poison.mjs';
import {setKeyed, KEYED_LIMITS} from './read-proxy.mjs';
import {RELEASE_ALL} from './check-hold.mjs'; // these test a released check's paid path (held by default since P0 12-27)

const city = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const house = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb', outsider = '2222222222222222222222222222222222222222';
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const wallet = '0x687f8C8c1afEC96A7568Cf9de79872A0d79040d6';
const account = key(1218), payer = addressOf(account);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
let nonces = 5000, payees = 0x5000;
const freshPayee = () => '0x' + (payees++).toString(16).padStart(40, '0');   // send_check keeps answers per pair for 5 minutes
const route = (name, to = freshPayee()) => ({'poison-check': ['address=' + wallet, '900000'], 'send-check': ['from=' + wallet + '&to=' + to, '900000'],
  'full-check': ['address=' + wallet, '2700000']})[name];

// A fake Robinhood Chain. history: 'ok' (empty history), 'hang' (log searches never answer), 'error' (the head read gives
// no block number). owner(n) names Cat #1's holder at the n-th ownerOf read. Price feeds (plain GETs) answer 404, or hang.
function fakeChain(t, {history = 'ok', owner = () => house, logsMs = 0, ownerHang = false, feedsHang = false, supplyMs = 0} = {}) {
  const events = [], urls = []; let owners = 0;
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input?.url || input); urls.push(url);
    const hang = () => new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason)));
    if (!init.body) return feedsHang ? hang() : new Response('not found', {status: 404});
    const calls = JSON.parse(init.body), list = Array.isArray(calls) ? calls : [calls];
    if (url.endsWith('/verify') || url.endsWith('/settle')) assert.fail('a City check never calls a facilitator');
    const logs = list.some(c => c.method === 'eth_getLogs');
    if (list.some(c => c.method === 'eth_chainId')) { events.push('owner-read'); if (ownerHang) return hang(); }
    if (logs) { events.push('logs-start'); if (history === 'hang') return hang(); if (logsMs) await new Promise(r => setTimeout(r, logsMs)); }
    if (supplyMs && list.some(c => c.method === 'eth_call' && c.params[0].data === '0x18160ddd')) { events.push('supply-start'); await new Promise(r => setTimeout(r, supplyMs)); events.push('supply-end'); }
    const out = list.map(({id, method, params}) => {
      let result = null;
      if (method === 'eth_chainId') result = '0x1237';
      else if (method === 'eth_getBlockByNumber') result = {number: '0x100', hash: word(99), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
      else if (method === 'eth_getCode') result = '0x';
      else if (method === 'eth_blockNumber') result = history === 'error' ? null : '0x100';
      else if (method === 'eth_getLogs') result = [];
      else if (method === 'eth_call') {
        const {to, data} = params[0], sel = data.slice(0, 10);
        if (sel === '0xe94a0102') result = word(0);
        else if (sel === '0x70a08231') result = word(10_000_000);
        else if (sel === '0x6352211e' && String(to).toLowerCase() === GENESIS) result = '0x' + '0'.repeat(24) + owner(++owners);
        else result = '0x';
      }
      return {jsonrpc: '2.0', id, result};
    });
    if (logs) events.push('logs-end');
    return Response.json(Array.isArray(calls) ? out : out[0]);
  });
  return {events, urls};
}

function store() {
  const sqlite = new DatabaseSync(':memory:'), base = d1(sqlite), claimWrites = [];
  const QDB = {...base, prepare(sql) { if (/x402_claims/.test(sql) && /^\s*(INSERT|DELETE|UPDATE)/i.test(sql)) claimWrites.push(sql.trim().split(/\s+/)[0].toUpperCase()); return base.prepare(sql); }};
  const has = name => sqlite.prepare('SELECT count(*) AS n FROM sqlite_master WHERE name=?').get(name).n > 0;
  return {QDB, claimWrites,
    queued: nonce => has('njc_settle_queue') ? sqlite.prepare('SELECT status FROM njc_settle_queue WHERE nonce=?').all(nonce.toLowerCase()).map(r => r.status) : [],
    openClaims: () => has('x402_claims') ? sqlite.prepare('SELECT count(*) AS n FROM x402_claims WHERE tx IS NULL').get().n : 0};
}

// The unpaid offer, then a signed v2 USDG authorization for it: the offer's own nonce, or one the client made up.
async function purchase(name, env, {nonce = 'offer', query} = {}) {
  const [q, amount] = query || route(name), url = 'https://test.invalid/x402/' + name + '?' + q;
  const challenge = await worker.fetch(new Request(url), env, {});
  assert.equal(challenge.status, 402);
  const offered = JSON.parse(atob(challenge.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
  const authorization = {from: payer, to: city, value: amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240),
    nonce: nonce === 'offer' && offered.extra.authorizationNonce || word(++nonces)};
  const proof = {x402Version: 2, accepted: offered, payload: {authorization, signature: signAuth(account, authorization)}};
  return {nonce: authorization.nonce, offered,
    send: async () => { const t0 = performance.now(), res = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(proof))}}), env, {});
      return {res, body: await res.json(), ms: performance.now() - t0}; }};
}

function assertNothingCharged(s, buy, {res, body}, label) {
  assert.equal(res.status, 503, label + ': ' + JSON.stringify(body));
  assert.equal(res.headers.get('content-type'), 'application/json', label);
  assert.equal(res.headers.has('payment-response') || res.headers.has('x-payment-response'), false, label);
  assert.equal(body.paid, false, label);
  assert.equal(body.payment, undefined, label);
  assert.deepEqual(s.queued(buy.nonce), [], label + ': no settlement queued');
  assert.equal(s.openClaims(), 0, label + ': the claim is released');
  assert.deepEqual(s.claimWrites.slice(-2), ['INSERT', 'DELETE'], label + ': verified and claimed, then released');
}

test('an incomplete paid check answers 503, releases its claim and queues nothing, whichever nonce was signed', async t => {
  fakeChain(t, {history: 'error'});
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  for (const [name, nonce] of [['poison-check', 'offer'], ['poison-check', 'client'], ['send-check', 'offer'], ['send-check', 'client'], ['full-check', 'client']]) {
    const buy = await purchase(name, env, {nonce});
    if (name !== 'full-check') assert.match(buy.offered.extra.checkFailure, /503 and is never charged/);
    const got = await buy.send();
    assertNothingCharged(s, buy, got, `${name} (${nonce} nonce, history error)`);
    if (name !== 'full-check') assert.equal(got.body.complete, false);
    else assert.match(got.body.error, /nothing was charged/);
  }
});

test('a full check whose reads never answer answers 503 inside its deadline and settles nothing', async t => {
  fakeChain(t, {history: 'hang'});
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase('full-check', env, {nonce: 'client'}), got = await buy.send();
  assertNothingCharged(s, buy, got, 'full-check (history hangs)');
  assert.ok(got.ms < CHECK_DEADLINE_MS + 500, `answered in ${Math.round(got.ms)} ms`);
});

test('a complete paid check answers 200 and queues exactly one settlement; a replay gets the same answer and still one', async t => {
  fakeChain(t);
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  for (const [name, nonce] of [['poison-check', 'offer'], ['send-check', 'client'], ['full-check', 'client']]) {
    const buy = await purchase(name, env, {nonce}), first = await buy.send();
    assert.equal(first.res.status, 200, name + ': ' + JSON.stringify(first.body));
    assert.equal(first.res.headers.get('content-type'), 'application/json');
    assert.equal(first.body.payment.settlement, 'pending', name);
    if (name === 'full-check') assert.equal(first.body.complete, true);
    assert.deepEqual(s.queued(buy.nonce), ['queued'], name + ': one settlement queued');
    const replay = await buy.send();
    assert.equal(replay.res.status, 200, name);
    assert.deepEqual(replay.body, first.body, name + ': the replay gets the saved answer');
    assert.deepEqual(s.queued(buy.nonce), ['queued'], name + ': still exactly one');
  }
});

test('the fresh seller check runs after the read; a Cat that changed hands during the read settles nothing (409)', async t => {
  // ownerOf reads: offer 2, paid terms 2, then the fresh check 2. The Cat changes hands while the history read is out: its log
  // search answers after 200 ms and the holder is new from then on. (The read starts beside the paid terms since MiraiFi 12-27,
  // so "from the first log search" would now flip the holder before the paid terms are read: a refusal, not this case.)
  const c = fakeChain(t, {owner: () => c.events.includes('logs-end') ? outsider : house, logsMs: 200});
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase('poison-check', env, {nonce: 'offer'}), got = await buy.send();
  assert.equal(got.res.status, 409, JSON.stringify(got.body));
  assert.match(got.body.error, /receiver changed/);
  assert.deepEqual(s.queued(buy.nonce), []);
  assert.equal(s.openClaims(), 0);
  const ownerReads = c.events.map((e, i) => e === 'owner-read' ? i : -1).filter(i => i >= 0), lastLogsEnd = c.events.lastIndexOf('logs-end');
  assert.equal(ownerReads.length, 3, 'offer, paid terms, fresh check');
  assert.ok(ownerReads[2] > lastLogsEnd, 'the fresh seller check started after the read ended: ' + c.events.join(','));
});

test('paid City checks ask the City keyed node first, and the key never reaches the answer', async t => {
  const c = fakeChain(t), s = store(), keyedUrl = 'https://rh.keyed.test/v2/SECRETKEY0123456789abcdef';
  const env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB, RPC_KEYED: keyedUrl};
  try {
    for (const [name, nonce] of [['poison-check', 'offer'], ['send-check', 'client'], ['full-check', 'client']]) {
      const before = c.urls.length, buy = await purchase(name, env, {nonce}), got = await buy.send();
      assert.equal(got.res.status, 200, name + ': ' + JSON.stringify(got.body));
      const rpcUrls = c.urls.slice(before).filter(u => !/^https:\/\/(api\.dexscreener|claus\.si|[^/]*\/__network)/.test(u) && !u.includes('/latest/dex/'));
      assert.ok(rpcUrls.length > 5, name);
      assert.deepEqual([...new Set(rpcUrls)], [keyedUrl], name + ': every chain read went to the keyed node');
      const visible = JSON.stringify(got.body) + JSON.stringify([...got.res.headers]);
      assert.equal(visible.includes('SECRETKEY0123456789'), false, name + ': no key in the answer');
    }
  } finally { setKeyed({}); }
});

test('a hung keyed node hands a poison read on after the keyed cap, not after 6 s', async t => {
  const keyedUrl = 'https://rh.keyed.test/v2/ANOTHERKEY0123456789', seen = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    seen.push(String(input));
    if (String(input) === keyedUrl) return new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
    return Response.json(JSON.parse(init.body).map(({id}) => ({jsonrpc: '2.0', id, result: '0x100'})));
  });
  setKeyed({RPC_KEYED: keyedUrl});
  try {
    const t0 = performance.now(), [head] = await readChain([['eth_blockNumber', []]]), ms = performance.now() - t0;
    assert.equal(head, '0x100');
    assert.equal(seen[0], keyedUrl, 'the keyed node is asked first');
    assert.notEqual(seen[1], keyedUrl, 'then a free node');
    assert.ok(ms >= KEYED_LIMITS.attemptMs - 50 && ms < KEYED_LIMITS.attemptMs + 1500, `handed on after ${Math.round(ms)} ms`);
  } finally { setKeyed({}); }
});

test('the unpaid offer is bounded: a hung seller read is a fast 503 with no payment attempted; hung price feeds leave quotes out', async t => {
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB}, url = 'https://test.invalid/x402/poison-check?address=' + wallet;
  fakeChain(t, {ownerHang: true});
  let t0 = performance.now(), res = await worker.fetch(new Request(url), env, {}), ms = performance.now() - t0;
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /no payment was attempted/);
  assert.ok(ms < OFFER_TERMS_MS + 500, `offer answered in ${Math.round(ms)} ms`);
  t.mock.restoreAll();
  fakeChain(t, {feedsHang: true});
  t0 = performance.now(); res = await worker.fetch(new Request(url), env, {}); ms = performance.now() - t0;
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.ok(ms < OFFER_QUOTES_MS + 1000, `offer answered in ${Math.round(ms)} ms`);
  assert.deepEqual(body.alternatives.map(a => a.token), ['any coin'], 'no token quotes, the generic any-coin route stays');
  assert.ok(JSON.parse(atob(res.headers.get('payment-required'))).accepts.some(a => a.network === 'eip155:4663' && a.amount === '900000'));
});

test('a full check starts its wallet legs without waiting for the token test', async t => {
  const c = fakeChain(t, {supplyMs: 300});
  const r = await fullCheck(wallet);
  assert.equal(r.complete, true, JSON.stringify(r.failedReads));
  assert.equal(r.kind, 'wallet');
  assert.ok(c.events.indexOf('logs-start') >= 0 && c.events.indexOf('logs-start') < c.events.indexOf('supply-end'), c.events.join(','));
});

// Review FIX on 01dda44 (STATUS 12-17 10:46 PM, probes in reviews/octio-503-speed-01dda44): two reads that came back incomplete
// without throwing still answered 200 and settled. A chain with one scripted history: logs(filter) answers each log search,
// txFrom(hash) the sender of a transaction (null: the node has not got it).
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const ABC = '0x' + word(32).slice(2) + word(3).slice(2) + '414243'.padEnd(64, '0');
function historyChain(t, {logs = () => [], txFrom = () => null} = {}) {
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    if (!init.body) return new Response('not found', {status: 404});
    const calls = JSON.parse(init.body), list = Array.isArray(calls) ? calls : [calls];
    const out = list.map(({id, method, params}) => {
      let result = null;
      if (method === 'eth_chainId') result = '0x1237';
      else if (method === 'eth_getBlockByNumber') result = {number: '0x100', hash: word(99), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
      else if (method === 'eth_getCode') result = '0x';
      else if (method === 'eth_blockNumber') result = '0x100';
      else if (method === 'eth_getTransactionByHash') { const from = txFrom(params[0]); result = from ? {hash: params[0], from} : null; }
      else if (method === 'eth_getLogs') result = logs(params[0]);
      else if (method === 'eth_call') {
        const {to, data} = params[0], sel = data.slice(0, 10);
        result = sel === '0x95d89b41' ? ABC : sel === '0xe94a0102' ? word(0) : sel === '0x70a08231' ? word(10_000_000)
          : sel === '0x6352211e' && String(to).toLowerCase() === GENESIS ? '0x' + '0'.repeat(24) + house : '0x';
      }
      return {jsonrpc: '2.0', id, result};
    });
    return Response.json(Array.isArray(calls) ? out : out[0]);
  });
}
// A "sent by this wallet" transfer of a token that is not USDG, to `payee`: poisoning when someone else sent the transaction.
const plantedTo = payee => f => !f.address && String(f.topics?.[1]).toLowerCase() === pad(wallet)
  ? [{address: '0x' + '5a'.repeat(20), topics: [TRANSFER, pad(wallet), pad(payee)], data: word(1), blockNumber: '0xf0', transactionHash: word(4242), logIndex: '0x0'}] : [];
const PLANTER = '0x' + '7c'.repeat(20);

test('a poison history row whose transaction lookup comes back empty: poison and send checks answer 503, nothing queued', async t => {
  const payee = '0x' + '6b'.repeat(20);
  historyChain(t, {logs: plantedTo(payee), txFrom: () => null});
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  for (const [name, query, nonce] of [['poison-check', ['address=' + wallet, '900000'], 'offer'], ['send-check', ['from=' + wallet + '&to=' + payee, '900000'], 'client']]) {
    const buy = await purchase(name, env, {nonce, query}), got = await buy.send();
    assertNothingCharged(s, buy, got, name + ' (sender lookup empty)');
    assert.equal(got.body.complete, false);
  }
});

test('with the lookup answered, the same history is poisoned and BLOCKED, and billable as before', async t => {
  const payee = '0x' + '6c'.repeat(20);
  historyChain(t, {logs: plantedTo(payee), txFrom: () => PLANTER});
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  const poison = await purchase('poison-check', env, {nonce: 'offer', query: ['address=' + wallet, '900000']}), p = await poison.send();
  assert.equal(p.res.status, 200, JSON.stringify(p.body));
  assert.match(p.body.verdict, /^poisoned/);
  assert.equal(p.body.poisoned.length, 1);
  assert.match(p.body.poisoned[0].why.join(' '), new RegExp('came from ' + PLANTER));
  assert.deepEqual(s.queued(poison.nonce), ['queued']);
  const send = await purchase('send-check', env, {nonce: 'client', query: ['from=' + wallet + '&to=' + payee, '900000']}), b = await send.send();
  assert.equal(b.res.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.verdict, 'BLOCKED');
  assert.deepEqual(s.queued(send.nonce), ['queued']);
});

test('a full check whose income leg comes back partial answers 503, nothing queued', async t => {
  // One USDG payment into the wallet whose transaction the node has not got: incomeRead answers with partial, not a throw.
  const inLog = {address: USDG, topics: [TRANSFER, pad('0x' + '33'.repeat(20)), pad(wallet)], data: word(1_000_000), blockNumber: '0xf0', transactionHash: word(777), logIndex: '0x0'};
  historyChain(t, {logs: f => typeof f.address === 'string' && f.address.toLowerCase() === USDG && f.topics?.[1] == null && String(f.topics?.[2]).toLowerCase() === pad(wallet) ? [inLog] : [], txFrom: () => null});
  const leg = await fullCheck(wallet);
  assert.equal(leg.complete, false);
  assert.ok(leg.failedReads.includes('incomeRead'), JSON.stringify(leg.failedReads));
  const s = store(), env = {...RELEASE_ALL, CITY_WALLET: city, QDB: s.QDB};
  const buy = await purchase('full-check', env, {nonce: 'client'}), got = await buy.send();
  assertNothingCharged(s, buy, got, 'full-check (income leg partial)');
  assert.ok(got.body.missing.includes('incomeRead'), JSON.stringify(got.body));
});
