// buy_jazz through the real worker when QHooks has no route for $JAZZ: the direct plan on $JAZZ's own Uniswap v4 pool
// comes back (laptop GO 11-29); QHooks stays first when it quotes; bad arguments still fail before any route. Network faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {V4_QUOTER, STATE_VIEW, V3_QUOTER, ROUTER} from './jazz-v4.mjs';

const w = n => BigInt(n).toString(16).padStart(64, '0');
const T = '0xabababababababababababababababababababab';
let qhooks = 'no-route', qhooksCalls = 0;
const ethCall = p => {
  const to = String(p?.[0]?.to || '').toLowerCase(), data = String(p?.[0]?.data || '');
  if (to === V4_QUOTER) { const amt = BigInt('0x' + data.slice(10 + 64 * 7, 10 + 64 * 8)); return '0x' + w(amt * 9355n * 10n ** 12n) + w(84565); }
  if (to === V3_QUOTER) return '0x' + w(3_352_470n) + w(0) + w(0) + w(0);
  if (to === STATE_VIEW) return '0x' + w(801291110424942346240n) + w(0) + w(0) + w(0);
  if (to === '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca' && data.startsWith('0x3850c7bd')) return '0x' + w(3243600000000000000000000n) + w(0).repeat(6); // ETH ≈ 1,676 USDG
  return null; // every other read (the old curve): unavailable
};
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = init.body ? JSON.parse(init.body) : null;
  if (u.startsWith('https://qhooks.com/mcp')) {
    qhooksCalls++;
    const result = qhooks === 'no-route' ? {isError: true, content: [{type: 'text', text: 'No route for this token right now.'}]} : {content: [{type: 'text', text: 'x'}]};
    return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result}), {status: 200, headers: {'content-type': 'application/json'}});
  }
  const one = c => { const r = c.method === 'eth_call' ? ethCall(c.params) : c.method === 'eth_getBlockByNumber' ? {number: '0x786c2f2', hash: '0x' + 'ef'.repeat(32), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} : null; return r == null ? {jsonrpc: '2.0', id: c.id, error: {code: -32000, message: 'unavailable'}} : {jsonrpc: '2.0', id: c.id, result: r}; };
  if (Array.isArray(body)) return new Response(JSON.stringify(body.map(one)), {status: 200});
  if (body?.method) return new Response(JSON.stringify(one(body)), {status: 200});
  return new Response('offline', {status: 404});
};
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:')), JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc'};
const buy = async args => (await (await worker.fetch(new Request('https://fixture.example/mcp?actions=on', {method: 'POST',
  body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'buy_jazz', arguments: args}})}), env, {waitUntil() {}})).json()).result;

test('no QHooks route: buy_jazz answers with the direct USDG plan on $JAZZ\'s own pool', async () => {
  qhooks = 'no-route'; qhooksCalls = 0;
  const r = await buy({usdg: '5', trader: T});
  assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300));
  assert.equal(qhooksCalls, 1, 'QHooks was asked first and said no route (Codex c3fbc47 P3)');
  const p = r.structuredContent;
  assert.equal(p.route, 'uniswap-v4-direct'); assert.equal(p.inputCurrency, 'USDG'); assert.equal(p.transactions.length, 3); assert.deepEqual(p.quote.block, {number: '0x786c2f2', hash: '0x' + 'ef'.repeat(32)});
  assert.equal(p.transactions[2].to, ROUTER); assert.match(p.inPlainWords, /The pool's hook takes about/);
  assert.doesNotMatch(r.content[0].text, /QHooks|no route|outage/i, 'no public mention of the other route');
});

test('no QHooks route: an ETH buy is one transaction through the router', async () => {
  qhooks = 'no-route'; qhooksCalls = 0;
  const r = await buy({eth: '0.002', trader: T});
  assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300));
  assert.equal(qhooksCalls, 1, 'QHooks was asked first');
  const p = r.structuredContent; assert.equal(p.inputCurrency, 'ETH (native)'); assert.equal(p.transactions.length, 1);
  assert.equal(p.transactions[0].value, '0x' + (2n * 10n ** 15n).toString(16));
});

test('a USDG amount too small for the ETH route still reaches the direct quote (Codex c3fbc47 P2)', async () => {
  qhooks = 'no-route'; qhooksCalls = 0;
  const r = await buy({usdg: '0.000001', trader: T});
  assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300)); assert.equal(r.structuredContent.route, 'uniswap-v4-direct'); assert.equal(qhooksCalls, 0, 'too small to ask QHooks');
});

test('the buy_jazz description never says Pons (KB 11-30)', async () => {
  const l = await (await worker.fetch(new Request('https://fixture.example/mcp?actions=on&full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), env, {waitUntil() {}})).json();
  const t = l.result.tools.find(x => x.name === 'buy_jazz');
  assert.ok(t, 'listed'); assert.doesNotMatch(JSON.stringify(t), /Pons/); assert.match(t.description, /the pool's fee said in plain words/);
});

test('bad arguments fail before any route, as before', async () => {
  qhooksCalls = 0;
  const r = await buy({usdg: '5', trader: 'not-an-address'});
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trader/i); assert.equal(qhooksCalls, 0);
});
