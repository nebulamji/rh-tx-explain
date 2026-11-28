// The MCP in-band payment path end to end on the actual Worker, with a synthetic facilitator (as paid-success.test.mjs).
// No real signature, customer, funds, network call or payment is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', A = '0x' + '1'.repeat(40), TX = '0x' + '2'.repeat(64);
let verify = true, settled = 0, ownerChanged = false, flipAfterCalls = 0, ethCalls = 0, failAfterCalls = 0, changeDuringWork = false;
globalThis.fetch = async (input, init) => {
  const url = String(input), body = JSON.parse(init.body);
  if (url.endsWith('/verify')) return Response.json({isValid: verify, invalidReason: 'synthetic denial'});
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: A}); }
  assert(Array.isArray(body));
  // The holder flips after the first chain read when a test asks for it: the MCP lookup sees house v2, paid() sees an outside holder.
  const owner = ownerChanged ? '3'.repeat(40) : 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
  if (body.some(x => x.method === 'eth_call') && flipAfterCalls && ++ethCalls >= flipAfterCalls) ownerChanged = true;
  if (body.some(x => x.method === 'eth_call') && failAfterCalls && ++ethCalls > failAfterCalls) return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'node down'}})));
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + owner : x.method === 'eth_getCode' ? '0x' :
    x.method === 'eth_blockNumber' ? '0x10' : x.method === 'eth_getLogs' ? (changeDuringWork && (ownerChanged = true), []) : null})));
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

test('Codex 11-28: a refused in-band payment offers the terms paid() checked, not the earlier MCP lookup (the Cat changed hands in between)', async () => {
  // Chain reads in order: poison_check's holder-guard read, the MCP handler's seller lookup, then paid()'s own reads. Flipping
  // after the third makes the MCP lookup see house v2 and paid() an outside holder (checked: this test fails on 1887fd1).
  verify = false; settled = 0; ownerChanged = false; ethCalls = 0; flipAfterCalls = 3;
  const r = await call({'x402/payment': payment('eip155:4663')});
  flipAfterCalls = 0; const flipped = ownerChanged; ownerChanged = false;
  assert.ok(flipped, 'the owner flipped between the two lookups');
  assert.equal(r.isError, true); assert.equal(settled, 0);
  const sc = r.structuredContent;
  // paid() saw an outside holder of Cat #1: Robinhood Chain pays Cat #1's own wallet, Base the holder, and no house Solana rail.
  assert.equal(sc.accepts.find(a => a.network === 'eip155:4663').payTo.toLowerCase(), '0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  assert.equal(sc.accepts.find(a => a.network === 'eip155:8453').payTo, '0x' + '3'.repeat(40));
  assert.ok(!sc.accepts.some(a => a.network.startsWith('solana')), JSON.stringify(sc.accepts));
  assert.equal(sc.paymentRequired.payTo.toLowerCase(), '0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  assert.deepEqual(JSON.parse(r.content[0].text), sc);
});

test('paymentRequiredFromHeader: decodes the base64 v2 header, null for anything else', async () => {
  const {paymentRequiredFromHeader} = await import('./x402-mcp.mjs');
  const o = {x402Version: 2, error: 'e', resource: {url: 'u'}, accepts: [{network: 'eip155:8453'}]};
  assert.deepEqual(paymentRequiredFromHeader(Buffer.from(JSON.stringify(o)).toString('base64')), o);
  for (const bad of [null, '', 'not-base64!!', Buffer.from('{"accepts":[]}').toString('base64'), Buffer.from('[1]').toString('base64')]) assert.equal(paymentRequiredFromHeader(bad), null, String(bad));
});

test('Codex 11-28: the seller changed during the read (409) is a plain tool error, not a challenge naming the stale receiver', async () => {
  // paid()'s 409 carries a PAYMENT-REQUIRED header built from the terms before the change; it must not become an MCP challenge.
  verify = true; settled = 0; ownerChanged = false; ethCalls = 0; flipAfterCalls = 0; failAfterCalls = 0; changeDuringWork = true;
  const r = await call({'x402/payment': payment('eip155:4663')});
  changeDuringWork = false; const flipped = ownerChanged; ownerChanged = false;
  assert.ok(flipped, 'ownership changed during the work');
  assert.equal(r.isError, true); assert.equal(settled, 0, 'nothing settles to the old receiver');
  assert.equal(r.structuredContent?.x402Version, undefined, JSON.stringify(r).slice(0, 400));
  assert.match(r.structuredContent.error, /receiver changed/i); assert.equal(r.structuredContent.accepts, undefined); assert.match(r.structuredContent.retry, /without a payment/);
  assert.equal(r._meta?.['x402/payment-required'], undefined);
});

test('Codex 11-28: a reused authorization (claim 409) is not told "nothing was charged"', async () => {
  verify = true; settled = 0; ownerChanged = false; changeDuringWork = false; flipAfterCalls = 0; failAfterCalls = 0;
  const pay = payment('eip155:4663');
  const first = await call({'x402/payment': pay});
  assert.notEqual(first.isError, true); assert.equal(settled, 1);
  const again = await call({'x402/payment': pay});
  assert.equal(again.isError, true); assert.equal(settled, 1, 'the same authorization never settles twice');
  assert.equal(again.structuredContent.x402Version, undefined); assert.equal(again.structuredContent.retry, undefined, JSON.stringify(again.structuredContent));
  assert.doesNotMatch(JSON.stringify(again), /Nothing was charged/);
});
