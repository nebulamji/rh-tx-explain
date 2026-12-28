// paid-lab.mjs (P0 12-28): the settlement stub, the funded-payer read and the trace header exist only on the lab Worker's own
// hostname with LAB_PAID=on. A production hostname refuses the lab even with the var set, and the lab host refuses it without.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import worker from './worker.mjs';
import {LAB_HOST, labOn} from './paid-lab.mjs';

const city = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', house = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', wallet = '0x' + '83'.repeat(20);
const account = key(1229), payer = addressOf(account);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
let nonces = 12000, payees = 0xb000;

function fakeChain(t, {balance = 0} = {}) {
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    if (!init.body) return new Response('not found', {status: 404});
    const calls = JSON.parse(init.body), list = Array.isArray(calls) ? calls : [calls];
    const out = list.map(({id, method, params}) => {
      let result = null;
      if (method === 'eth_chainId') result = '0x1237';
      else if (method === 'eth_getBlockByNumber') result = {number: '0x100', hash: word(99), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
      else if (method === 'eth_getCode') result = '0x';
      else if (method === 'eth_blockNumber') result = '0x100';
      else if (method === 'eth_getLogs') result = [];
      else if (method === 'eth_call') {
        const {to, data} = params[0], sel = data.slice(0, 10);
        result = sel === '0xe94a0102' ? word(0) : sel === '0x70a08231' ? word(balance)
          : sel === '0x6352211e' && String(to).toLowerCase() === GENESIS ? '0x' + '0'.repeat(24) + house : '0x';
      }
      return {jsonrpc: '2.0', id, result};
    });
    return Response.json(Array.isArray(calls) ? out : out[0]);
  });
}
function store() {
  const sqlite = new DatabaseSync(':memory:'), has = name => sqlite.prepare('SELECT count(*) AS n FROM sqlite_master WHERE name=?').get(name).n > 0;
  return {QDB: d1(sqlite), queued: nonce => has('njc_settle_queue') ? sqlite.prepare('SELECT status FROM njc_settle_queue WHERE nonce=?').all(nonce.toLowerCase()).map(r => r.status) : []};
}
async function signedCall(host, env) {
  const to = '0x' + (payees++).toString(16).padStart(40, '0'), url = `https://${host}/x402/send-check?from=${wallet}&to=${to}`;
  const challenge = await worker.fetch(new Request(url), env, {});
  assert.equal(challenge.status, 402);
  const offered = JSON.parse(atob(challenge.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
  const authorization = {from: payer, to: city, value: '900000', validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240), nonce: word(++nonces)};
  const proof = {x402Version: 2, accepted: offered, payload: {authorization, signature: signAuth(account, authorization)}};
  const res = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(proof))}}), env, {});
  return {res, body: await res.json(), nonce: authorization.nonce};
}

test('labOn needs both the lab var and the lab hostname', () => {
  assert.equal(labOn({LAB_PAID: 'on'}, new URL('https://' + LAB_HOST + '/x')), true);
  for (const host of ['njc-tx-explain.departmentofjazz.workers.dev', 'jazz.bot', 'newjazzcity.pages.dev', LAB_HOST + '.evil.test', 'x' + LAB_HOST])
    assert.equal(labOn({LAB_PAID: 'on'}, new URL('https://' + host + '/x')), false, host);
  for (const v of [undefined, '', '1', 'true', 'ON']) assert.equal(labOn({LAB_PAID: v}, new URL('https://' + LAB_HOST + '/x')), false, String(v));
});

test('a production hostname with LAB_PAID=on: no stub, no funded payer, no trace', async t => {
  fakeChain(t, {balance: 0});
  for (const host of ['njc-tx-explain.departmentofjazz.workers.dev', 'jazz.bot']) {
    const s = store(), env = {CITY_WALLET: city, QDB: s.QDB, LAB_PAID: 'on'}, got = await signedCall(host, env);
    assert.equal(got.res.status, 402, host + ': ' + JSON.stringify(got.body));
    assert.equal(got.body.error, 'insufficient_funds', host + ': the empty payer reads empty');
    assert.equal(got.res.headers.has('x-lab-trace'), false, host);
    assert.deepEqual(s.queued(got.nonce), []);
  }
  t.mock.restoreAll();
  fakeChain(t, {balance: 10_000_000});
  const s = store(), got = await signedCall('njc-tx-explain.departmentofjazz.workers.dev', {CITY_WALLET: city, QDB: s.QDB, LAB_PAID: 'on'});
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.payment.settlement, 'pending', 'the real settlement path: a queued settlement, not the stub');
  assert.deepEqual(s.queued(got.nonce), ['queued']);
  assert.equal(got.res.headers.has('x-lab-trace'), false);
});

test('the lab hostname without the var is production behavior', async t => {
  fakeChain(t, {balance: 0});
  const s = store(), got = await signedCall(LAB_HOST, {CITY_WALLET: city, QDB: s.QDB});
  assert.equal(got.res.status, 402);
  assert.equal(got.body.error, 'insufficient_funds');
  assert.equal(got.res.headers.has('x-lab-trace'), false);
});

test('the lab: an empty throwaway payer reads funded, the settlement is stubbed (no queue row), and the trace times each phase', async t => {
  fakeChain(t, {balance: 0});
  const s = store(), got = await signedCall(LAB_HOST, {CITY_WALLET: city, QDB: s.QDB, LAB_PAID: 'on'});
  assert.equal(got.res.status, 200, JSON.stringify(got.body));
  assert.equal(got.body.payment.settlement, 'lab-stub');
  assert.deepEqual(s.queued(got.nonce), [], 'nothing queued for the settler');
  const trace = JSON.parse(atob(got.res.headers.get('x-lab-trace')));
  const names = trace.phases.map(p => p[0]);
  for (const name of ['early-verify:true', 'terms', 'verify', 'claim', 'read-start', 'read-end', 'recheck', 'settle-stub']) assert.ok(names.includes(name), name + ' in ' + names);
  assert.ok(trace.calls.length > 0 && trace.calls.every(c => typeof c.ms === 'number' && c.host), JSON.stringify(trace.calls[0]));
  assert.equal(JSON.stringify(trace).includes('/v2/'), false, 'hostnames only, never a path');
});
