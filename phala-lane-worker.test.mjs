// The verified text lane through the real worker, with the City's key set and a fresh attestation pass: /cat/1/v1/models
// lists verified/* text, a chat request with X-PAYER gets a 402 to the City's wallet at cost + fee, and one without
// X-PAYER is refused before any offer. (The dark lane, with no key, is cat-market-worker.test.mjs, unchanged.)
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

const word = n => BigInt(n).toString(16).padStart(64, '0'), HOUSE = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const NOW = Math.floor(Date.now() / 1000), CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', BUYER = '0x' + '33'.repeat(20);
const hostCalls = [];
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url === 'https://texel.run/api/v1/models') return Response.json({data: [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image'}]});
  if (url === 'https://inference.phala.com/v1/models') return Response.json({data: [{id: 'qwen/qwen4-35b-a3b', input_modalities: ['text'], output_modalities: ['text'],
    context_length: 1048576, max_output_length: 65536, is_tee: true, pricing: {prompt: '0.00000006', completion: '0.00000036'}}]});
  if (url.startsWith('https://inference.phala.com/')) { hostCalls.push(url); return new Response('{}', {status: 500}); }
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method !== 'eth_call' ? null : '0x' + '0'.repeat(24) + HOUSE + '1'.repeat(64) + word(1) + word(1)});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const raw = new DatabaseSync(':memory:');
raw.exec('CREATE TABLE njc_phala_keyset(digest TEXT PRIMARY KEY, keys TEXT NOT NULL, not_after INTEGER NOT NULL, compose TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL)');
raw.prepare('INSERT INTO njc_phala_keyset VALUES (?,?,?,?,?,?)').run('sha256:' + 'd9'.repeat(32), '[]', NOW + 86400, 'c0', NOW - 3600, NOW - 60);
const env = {QDB: d1(raw), ROUTER_HOUSE_CATS: '1', ROUTER_HOUSE_FEE_BPS: '2000', PHALA_API_KEY: 'test-key', CITY_WALLET: CITY};
const origin = 'https://fixture.example';
const ask = headers => worker.fetch(new Request(origin + '/cat/1/v1/chat/completions', {method: 'POST', headers,
  body: JSON.stringify({model: 'verified/qwen/qwen4-35b-a3b', messages: [{role: 'user', content: 'hello'}], max_tokens: 100})}), env, {waitUntil() {}});

test('with the key and a fresh attestation: verified text is listed, and the offer is a 402 to the City at cost + fee, bound to X-PAYER', async () => {
  const m = await (await worker.fetch(new Request(origin + '/cat/1/v1/models'), env, {waitUntil() {}})).json();
  assert.ok(m.data.some(x => x.id === 'verified/qwen/qwen4-35b-a3b'), 'listed');
  assert.ok(m.njc.kinds.includes('chat'));
  assert.doesNotMatch(JSON.stringify(m), /phala/i, 'the host is not named');
  const r = await ask({'x-payer': BUYER});
  assert.equal(r.status, 402);
  const offer = await r.json(), a = offer.accepts[0];
  assert.equal(a.payTo, CITY);
  assert.equal(a.maxAmountRequired, '1038', '38 micro cost + the 0.001 USDG minimum fee');
  assert.deepEqual([...new Set(offer.accepts.map(x => x.network))].sort(), ['eip155:4663', 'robinhood'], 'USDG on Robinhood Chain only');
  const no = await ask({});
  assert.equal(no.status, 400);
  assert.equal((await no.json()).error.code, 'payer_required');
  assert.deepEqual(hostCalls, [], 'an offer never reaches the host');
  const st = await worker.fetch(new Request(origin + '/cat/1/v1/chat/completions/mo_' + 'ab'.repeat(12)), env, {waitUntil() {}});
  assert.equal(st.status, 404);
});
