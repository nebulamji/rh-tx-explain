// HEY Research review (11-26): "partial reads still settle". full_check (2.7 USD) returned failed legs as {error} and the
// x402 handler settled anyway. Now an incomplete read is released, never settled, and the same payment can be sent again.
// Synthetic verification/settlement and native reads only; no real signature, funds or payment.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {RELEASE_ALL} from './check-hold.mjs';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', A = '0x' + '1'.repeat(40), TX = '0x' + '2'.repeat(64);
let verified = 0, settled = 0, logsFail = true;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; return Response.json({isValid: true}); }
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: A}); }
  let body; try { body = JSON.parse(init?.body); } catch { return new Response('no', {status: 500}); }
  if (!Array.isArray(body)) body = [body];
  const out = body.map(x => {
    if (x.method === 'eth_getLogs' && logsFail) return {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'synthetic log failure'}};
    let result;
    if (x.method === 'eth_chainId') result = '0x' + (4663).toString(16);
    else if (x.method === 'eth_getBlockByNumber') result = {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
    else if (x.method === 'eth_call') result = '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
    else if (x.method === 'eth_getCode') result = '0x';
    else if (x.method === 'eth_blockNumber') result = '0x10';
    else if (x.method === 'eth_getLogs') result = [];
    else if (x.method === 'eth_getBalance') result = '0x0';
    else return {jsonrpc: '2.0', id: x.id, error: {code: -32601, message: 'synthetic: ' + x.method}};
    return {jsonrpc: '2.0', id: x.id, result};
  });
  return Response.json(Array.isArray(JSON.parse(init.body)) ? out : out[0]);
};
const ENV = {...RELEASE_ALL, CITY_WALLET: CITY, QDB: d1(new DatabaseSync(':memory:'))}; // a released check's paid path (check-hold.mjs)
const hdr = {'x-payment': Buffer.from(JSON.stringify({x402Version: 1, network: 'robinhood', payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, validBefore: '9999999999', nonce: '0x' + 'e5'.repeat(32)}}})).toString('base64')};
const buy = () => worker.fetch(new Request('https://fixture.example/x402/full-check?address=' + A, {headers: hdr}), ENV, {waitUntil: () => {}});

test('an incomplete full_check is never settled, says which part failed, and the same payment works once it is whole', async () => {
  verified = settled = 0; logsFail = true;
  const r = await buy(), j = await r.json();
  assert.equal(r.status, 503, JSON.stringify(j).slice(0, 300)); assert.equal(settled, 0); assert.equal(j.paid, false);
  assert.match(j.error, /did not come back \(.+\); nothing was charged/); assert.ok(j.missing.length >= 1);
  logsFail = false;
  const r2 = await buy(), j2 = await r2.json();
  assert.notEqual(r2.status, 409, 'the payment was released, not burned'); assert.equal(verified, 2);
  if (r2.status === 200) { assert.equal(j2.complete, true); assert.equal(settled, 1); } else assert.equal(settled, 0);
});
