import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import {QUEUE_SQL, queueSettle} from './settle-queue.mjs';
import {cityCheck, verifyCityCheck, settleCityCheck} from './city-check-payment.mjs';
import worker from './worker.mjs';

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

test('worker delivers once on confirmed City settlement and retains an uncertain claim', async t => {
  const db = new DatabaseSync(':memory:'), store = d1(db);
  let losePoll = false;
  const env = {CITY_WALLET: city, QDB: {prepare(sql) {
    if (losePoll && sql.startsWith('SELECT status, tx, why FROM njc_settle_queue')) {
      return {bind: () => ({first: async () => { throw Error('simulated disconnect while the box waits for its receipt'); }})};
    }
    return store.prepare(sql);
  }}};
  const url = 'https://fixture.example/x402/poison-check?address='+payer;
  let requestsToToll = 0, networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    networkCalls++;
    if (String(input).endsWith('/verify')) { requestsToToll++; return new Response('error code: 526', {status:526}); }
    const batch = JSON.parse(init.body);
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
  assert.equal(unknown.status,502);
  assert.equal((await unknown.json()).paid,'checking');
  assert.equal((await buy(second)).status,502,'a retry while sent keeps waiting for the receipt');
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
});

test('a queued authorization for a different purchase cannot pay for a check', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  const payload = payment(99, 1700000000);
  await queueSettle(db, {source: 'order', sourceId: 'other', ...payload.payload});
  sqlite.prepare("UPDATE njc_settle_queue SET status='settled', tx=?").run(tx);
  const result = await settleCityCheck(db, '/x402/poison-check', payload, () => assert.fail('unexpected RPC'));
  assert.deepEqual(result, {conflict: true});
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM njc_settle_queue').get().n, 1);
});
