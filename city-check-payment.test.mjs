import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import {QUEUE_SQL, queueSettle} from './settle-queue.mjs';
import {cityCheck, verifyCityCheck, settleCityCheck} from './city-check-payment.mjs';
import worker, {CHECK_DEADLINE_MS} from './worker.mjs';
import {RELEASE_ALL} from './check-hold.mjs'; // these test a released check's paid path (held by default since P0 12-27)

const city = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const house = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const asset = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const terms = {payTo: city, asset, maxAmountRequired: '900000'};
const accepted = {network: 'eip155:4663', scheme: 'exact', amount: terms.maxAmountRequired, payTo: city, asset};
const account = key(526), payer = addressOf(account), tx = '0x' + '44'.repeat(32);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
function payment(n, time, overrides = {}) {
  const authorization = {from: payer, to: city, value: accepted.amount, validAfter: '0', validBefore: String(time+240), nonce: word(n), ...overrides};
  return {x402Version: 2, accepted, payload: {authorization, signature: signAuth(account, authorization)}};
}

test('only the four City USDG checks use this settler', () => {
  for (const route of ['poison-check','send-check','halt-check','full-check']) assert.equal(cityCheck(route, terms), true);
  assert.equal(cityCheck('ledger', terms), false);
  assert.equal(cityCheck('send-check', {...terms, payTo: payer}), false);
  assert.equal(cityCheck('send-check', {...terms, asset: payer}), false);
});

test('City verification binds terms, authorization, signature, time, nonce and balance', async () => {
  const now = 1700000000, proof = payment(1, now);
  for (const p of [{...proof, accepted: {...accepted, asset: payer}}, {...proof, accepted: {...accepted, amount: '1'}},
      payment(2, now, {to: payer}), payment(3, now, {value: '1'}), payment(4, now, {validBefore: String(now)}),
      payment(5, now, {validAfter: String(now+50)}), {...proof, payload: {...proof.payload, signature: '0x'+'00'.repeat(65)}}]) {
    let calls = 0;
    const got = await verifyCityCheck(p, terms, async () => { calls++; }, now);
    assert.equal(got.isValid, false);
    assert.equal(calls, 0);
  }
  for (const [used, balance, expected] of [[word(1), word(900000), 'authorization_already_used'],
      [word(0),word(899999),'insufficient_funds'], ['0x',word(900000),'Payment verification temporarily unavailable'],
      [word(0), word(900000), undefined]]) {
    const got = await verifyCityCheck(proof, terms, async calls => {
      assert.deepEqual(calls.map(([method]) => method), ['eth_call','eth_call']);
      return [used,balance];
    }, now);
    assert.equal(got.invalidReason, expected);
    assert.equal(got.isValid, !expected);
  }
});

test('worker returns verified v2 data while settlement is pending and recovers a confirmed receipt', async t => {
  const db = new DatabaseSync(':memory:'), store = d1(db);
  let losePoll = false;
  const env = {...RELEASE_ALL, CITY_WALLET: city, QDB: {prepare(sql) {
    if (losePoll && sql.startsWith('SELECT status, tx, why FROM njc_settle_queue')) {
      return {bind: () => ({first: async () => { throw Error('simulated disconnect while the box waits for its receipt'); }})};
    }
    return store.prepare(sql);
  }}};
  const url = 'https://fixture.example/x402/poison-check?address='+payer;
  let requestsToToll = 0, networkCalls = 0, stallNonceRead = false;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    networkCalls++;
    if (String(input).endsWith('/verify')) { requestsToToll++; return new Response('error code: 526', {status:526}); }
    const batch = JSON.parse(init.body);
    if (stallNonceRead && batch.some(call => call.params?.[0]?.data?.startsWith('0xe94a0102'))) return new Promise(() => {});
    return Response.json(batch.map(({method,id,params}) => {
      let result;
      if (method==='eth_getBlockByNumber') result={number:'0x100',hash:word(99),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)};
      else if (method==='eth_chainId') result='0x1237';
      else if (method==='eth_getCode') result='0x';
      else if (method==='eth_blockNumber') result='0x100';
      else if (method==='eth_getLogs') result=[];
      else if (method==='eth_call') {
        const selector=params[0].data.slice(0,10);
        result=selector==='0xe94a0102' ? word(0) :
          selector==='0x70a08231' ? word(1000000) : '0x'+'0'.repeat(24)+house;
      } else throw Error('unexpected RPC '+method);
      return {jsonrpc:'2.0',id,result};
    }));
  });
  db.exec(QUEUE_SQL);
  // Stand in for the box, only inside SQLite. It must see the open claim's exact terms.
  db.exec(`CREATE TRIGGER confirmed AFTER INSERT ON njc_settle_queue WHEN EXISTS (
    SELECT 1 FROM x402_claims WHERE id='robinhood:'||NEW.payer||':'||NEW.nonce AND pay_to=NEW.pay_to AND value=NEW.value AND tx IS NULL)
    BEGIN UPDATE njc_settle_queue SET status='settled', tx='${tx}' WHERE id=NEW.id; END`);
  const buy = (p, target = url) => worker.fetch(new Request(target, {headers:{'payment-signature':btoa(JSON.stringify(p))}}),env,{});
  const proof = payment(11, Math.floor(Date.now()/1000));
  const bad = {...proof, payload:{...proof.payload,signature:'0x'+'00'.repeat(65)}};
  assert.equal((await (await buy(bad)).json()).error, 'invalid_signature');
  const legacy = {...bad, x402Version:1, network:'robinhood', scheme:'exact', accepted:undefined};
  assert.equal((await (await buy(legacy)).json()).error, 'invalid_signature');
  assert.equal(requestsToToll,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n,0);
  const res = await buy(proof);
  assert.equal(res.status,200);
  assert.equal((await res.json()).payment.tx,tx);
  assert.equal(JSON.parse(atob(res.headers.get('payment-response'))).transaction,tx);
  assert.equal((await buy(proof)).status,409);
  db.exec("DROP TRIGGER confirmed; CREATE TRIGGER in_flight AFTER INSERT ON njc_settle_queue BEGIN UPDATE njc_settle_queue SET status='sent' WHERE id=NEW.id; END");
  losePoll = true;
  const second = payment(12, Math.floor(Date.now()/1000));
  const unknown=await buy(second);
  assert.equal(db.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n, 2, 'distinct nonces with the same prefix both reached the box');
  assert.equal(unknown.status,200);
  const early = await unknown.json();
  assert.equal(early.payment.settlement, 'pending');
  assert.equal(early.payment.tx, undefined);
  assert.equal(unknown.headers.has('payment-response'), false);
  assert.equal(unknown.headers.has('x-payment-response'), false);
  const callsAtDelivery = networkCalls;
  const retry = await buy(second);
  assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(), early);
  assert.equal(networkCalls, callsAtDelivery);
  assert.equal(db.prepare('SELECT tx FROM x402_claims WHERE id=?').get('robinhood:'+payer.toLowerCase()+':'+word(12)).tx,null);
  const overlapping = payment(14, Math.floor(Date.now()/1000));
  assert.equal((await buy(overlapping)).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM x402_claims').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n, 2);
  // The box later confirms the send. Its saved answer must survive expiry.
  db.prepare("UPDATE njc_settle_queue SET status='settled', tx=? WHERE nonce=?").run(tx, second.payload.authorization.nonce);
  const snap = JSON.parse(db.prepare('SELECT check_answer FROM njc_settle_queue WHERE nonce=?').get(second.payload.authorization.nonce).check_answer);
  t.mock.method(Date, 'now', () => (Number(second.payload.authorization.validBefore)+60)*1000);
  const callsBefore = networkCalls;
  assert.equal((await buy(second,url+'&other=1')).status,409);
  const wrongProof = {...second,payload:{...second.payload,signature:'0x'+'01'.repeat(65)}};
  assert.equal((await buy(wrongProof)).status,409);
  const late = await buy(second);
  assert.equal(late.status,200);
  assert.deepEqual(await late.json(), {...snap.result, payment:{...snap.payment,tx}});
  assert.equal(JSON.parse(atob(late.headers.get('payment-response'))).transaction, tx);
  assert.equal(networkCalls,callsBefore,'recovery neither reruns the read nor submits another payment');
  const claim = db.prepare('SELECT tx FROM x402_claims WHERE id=?').get(snap.claimId);
  assert.equal(claim.tx,tx);
  assert.equal(db.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n,2);
  assert.equal(requestsToToll,1);
  // A terminal queue failure remains visible, and its nonce cannot buy another read.
  const third = payment(13, Math.floor(Date.now()/1000));
  assert.equal((await buy(third)).status, 200);
  db.prepare("UPDATE njc_settle_queue SET status='refused', why='balance moved' WHERE nonce=?").run(word(13));
  assert.equal((await buy(third)).status,402);
  assert.equal(db.prepare('SELECT why FROM njc_settle_queue WHERE nonce=?').get(word(13)).why, 'balance moved');
  stallNonceRead = true;
  const before = performance.now();
  const unavailable = await buy(payment(15, Math.floor(Date.now()/1000)));
  assert.equal(unavailable.status,503);
  assert.ok(performance.now() - before < CHECK_DEADLINE_MS + 500);   // the check's deadline: 6.5 s at the Octio relist 12-18 (was 4.4 s), 8 s since MiraiFi 12-27
  assert.equal(db.prepare('SELECT count(*) AS n FROM njc_settle_queue WHERE nonce=?').get(word(15)).n, 0);
});

test('a queued authorization for a different purchase cannot pay for a check', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  const payload = payment(99, 1700000000);
  await queueSettle(db, {source: 'order', sourceId: 'other', ...payload.payload});
  sqlite.prepare("UPDATE njc_settle_queue SET status='settled', tx=?").run(tx);
  const result = await settleCityCheck(db, '/x402/poison-check', payload, () => assert.fail('unexpected RPC'), {}, '900000');
  assert.deepEqual(result, {conflict: true});
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n, 1);
});

// Octio relist 12-18: this used to queue a paid UNKNOWN (offer nonce) or answer 200 paid:false (client nonce). Octio bills its
// buyer for every 200, so a read that stalls now answers 503 and queues nothing, whichever nonce was signed.
test('verified poison and send checks answer 503 and queue nothing when history stalls, whichever nonce was signed', async t => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  const dead = '0x000000000000000000000000000000000000dEaD';
  const to = '0x1111111111111111111111111111111111111111';
  t.mock.method(globalThis, 'fetch', async (_url, {body}) => {
    const calls = JSON.parse(body);
    if (calls.some(c => c.method === 'eth_getLogs')) return new Promise(() => {});
    return Response.json(calls.map(({id, method, params}) => {
      if (method === 'eth_chainId') return {id, result: '0x1237'};
      if (method === 'eth_getCode') return {id, result: '0x'};
      if (method === 'eth_blockNumber') return {id, result: '0x100'};
      if (method === 'eth_getBlockByNumber') return {id, result: {number: '0x100', hash: word(99), timestamp: '0x'+Math.floor(Date.now()/1000).toString(16)}};
      assert.equal(method, 'eth_call');
      const selector = params[0].data.slice(0,10);
      const result = {'0xe94a0102': word(0), '0x70a08231': word(3000000), '0x6352211e': '0x'+'0'.repeat(24)+house}[selector];
      assert.ok(result);
      return {id, result};
    }));
  });
  const invalid = await worker.fetch(new Request('https://test.invalid/x402/send-check?from='+dead,
    {headers: {'payment-signature': btoa(JSON.stringify(payment(100, Math.floor(Date.now()/1000))))}}),
    {...RELEASE_ALL, CITY_WALLET: city, QDB: db}, {});
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.has('payment-required'), false);
  assert.match((await invalid.json()).error, /to/);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='x402_claims'").get().n, 0);
  for (const [route, query, nonce] of [
    ['poison-check', 'address='+dead, 101], ['send-check', 'from='+dead+'&to='+to, 102]
  ]) {
    const url = 'https://test.invalid/x402/'+route+'?'+query;
    const challenge = await worker.fetch(new Request(url), {...RELEASE_ALL, CITY_WALLET: city, QDB: db}, {});
    assert.equal(challenge.status, 402);
    const offer = JSON.parse(atob(challenge.headers.get('payment-required')));
    const offered = offer.accepts.find(entry => entry.network === accepted.network);
    const proof = payment(nonce, Math.floor(Date.now()/1000), {nonce: offered.extra.authorizationNonce});
    proof.accepted = offered;
    assert.match(proof.accepted.extra.checkFailure, /503 and is never charged/);
    const buy = () => worker.fetch(new Request('https://test.invalid/x402/'+route+'?'+query,
      {headers: {'payment-signature': btoa(JSON.stringify(proof))}}), {...RELEASE_ALL, CITY_WALLET: city, QDB: db}, {});
    const queued = n => sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='njc_settle_queue'").get()
      ? sqlite.prepare('SELECT count(*) AS n FROM njc_settle_queue WHERE nonce=?').get(n).n : 0;
    const open = () => sqlite.prepare('SELECT count(*) AS n FROM x402_claims WHERE tx IS NULL').get().n;
    const res = await buy();
    const data = await res.json();
    assert.equal(res.status, 503, data.error);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(data.check, route);
    assert.equal(data.complete, false);
    assert.equal(data.paid, false);
    assert.equal(data.verdict, undefined);
    assert.equal(data.error, 'Read timed out');
    assert.equal(data.payment, undefined);
    assert.equal(res.headers.has('payment-response'), false);
    assert.equal(queued(proof.payload.authorization.nonce), 0);
    assert.equal(open(), 0);
    const legacy = payment(nonce+100, Math.floor(Date.now()/1000));
    legacy.accepted = offered; // A refreshed envelope cannot change what this payer signed.
    const old = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(legacy))}}),
      {...RELEASE_ALL, CITY_WALLET: city, QDB: db}, {});
    assert.equal(old.status, 503);
    assert.equal((await old.json()).paid, false);
    assert.equal(queued(word(nonce+100)), 0);
    assert.equal(open(), 0);
  }
});
