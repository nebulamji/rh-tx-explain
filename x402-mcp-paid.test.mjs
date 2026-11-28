// The MCP in-band payment path end to end on the actual Worker, with a synthetic facilitator (as paid-success.test.mjs).
// No real signature, customer, funds, network call or payment is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', A = '0x' + '1'.repeat(40), TX = '0x' + '2'.repeat(64);
let verify = true, settled = 0;
globalThis.fetch = async (input, init) => {
  const url = String(input), body = JSON.parse(init.body);
  if (url.endsWith('/verify')) return Response.json({isValid: verify, invalidReason: 'synthetic denial'});
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: A}); }
  assert(Array.isArray(body));
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' :
    x.method === 'eth_blockNumber' ? '0x10' : x.method === 'eth_getLogs' ? [] : null})));
};
const ENV = {CITY_WALLET: CITY, QDB: d1(new DatabaseSync(':memory:'))};
let n = 0;
const payment = network => ({x402Version: network.includes(':') ? 2 : 1, network, ...(network.includes(':') ? {accepted: {scheme: 'exact', network}} : {}),
  payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, validBefore: '9999999999', nonce: '0x' + (n++).toString(16).padStart(64, 'e')}}});
const call = meta => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({jsonrpc: '2.0', id: 9, method: 'tools/call', params: {name: 'poison_check', arguments: {address: A}, _meta: meta}})}), ENV, {}).then(r => r.json()).then(j => j.result);

for (const [network, caip] of [['robinhood', 'eip155:4663'], ['eip155:4663', 'eip155:4663'], ['eip155:8453', 'eip155:8453']])
  test(`MCP in-band payment (${network}): the answer carries a spec SettlementResponse`, async () => {
    verify = true; settled = 0;
    const r = await call({'x402/payment': payment(network)});
    assert.notEqual(r.isError, true, JSON.stringify(r).slice(0, 300)); assert.equal(settled, 1);
    const st = r._meta['x402/payment-response'];
    assert.equal(st.success, true); assert.equal(st.transaction, TX); assert.equal(st.payer, A); assert.equal(st.network, caip);
    assert.equal(r.structuredContent.payment.tx, TX, 'the read keeps its own payment record');
  });

test('MCP in-band payment refused by the facilitator: a fresh v2 PaymentRequired with the reason, nothing settled', async () => {
  verify = false; settled = 0;
  const r = await call({'x402/payment': payment('eip155:4663')});
  assert.equal(r.isError, true); assert.equal(settled, 0);
  const sc = r.structuredContent;
  assert.equal(sc.x402Version, 2); assert.equal(sc.error, 'synthetic denial'); assert.ok(Array.isArray(sc.accepts) && sc.accepts.length >= 2);
  assert.deepEqual(JSON.parse(r.content[0].text), sc);
  assert.equal(r._meta['x402/payment-response'], undefined);
});
