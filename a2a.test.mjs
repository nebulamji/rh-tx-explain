import test from 'node:test';
import assert from 'node:assert/strict';
import {a2aAnswer} from './a2a.mjs';
import worker from './worker.mjs';
const tools = [{name: 'base_verdict', title: 'Base token verdict', price: '0.03', route: 'base-verdict'}];
const T = '0x00e25c310e9305cab0b75020bd8e9689e4586cbd';
const msg = text => ({jsonrpc: '2.0', id: 7, method: 'message/send', params: {message: {role: 'user', kind: 'message', messageId: 'm', parts: [{kind: 'text', text}]}}});
const deps = v => ({tools, origin: 'https://o', uuid: () => 'u', baseVerdict: async t => v ?? {token: t, symbol: 'LU N C', verdict: 'read the flags', flags: ['minted 2 times'], launcher: '0xe820', fullRead: 'https://o/x402/base-trail?token=' + t}});
test('a message naming a Base token gets a free verdict sample and the paid menu', async () => {
  const r = await a2aAnswer(msg(`verdict please for ${T.toUpperCase().replace('0X', '0x')} thanks`), deps());
  assert.equal(r.id, 7); assert.equal(r.result.kind, 'message'); assert.equal(r.result.role, 'agent');
  assert.match(r.result.parts[0].text, /Free sample/); assert.match(r.result.parts[0].text, /minted 2 times/);
  assert.equal(r.result.parts[1].data.sample.token, T); assert.equal(r.result.parts[1].data.reads[0].x402, 'https://o/x402/base-verdict');
});
test('a message with no address gets the menu; a failed read says so and charges nothing', async () => {
  const m = await a2aAnswer(msg('what do you sell?'), deps());
  assert.match(m.result.parts[0].text, /Send a Base token address/);
  const f = await a2aAnswer(msg(T), {...deps(), baseVerdict: async () => { throw Error('no launch found'); }});
  assert.match(f.result.parts[0].text, /couldn't read/);
});
test('other JSON-RPC methods are refused with -32601', async () => {
  const r = await a2aAnswer({jsonrpc: '2.0', id: 1, method: 'initialize'}, deps());
  assert.equal(r.error.code, -32601);
});
test('the worker answers A2A on /a2a and on the root, and its card points at /a2a', async () => {
  const env = {}, ctx = {waitUntil() {}};
  const card = await (await worker.fetch(new Request('https://x.example/.well-known/agent-card.json'), env, ctx)).json();
  assert.equal(card.url, 'https://x.example/a2a'); assert.equal(card.preferredTransport, 'JSONRPC');
  for (const p of ['/a2a', '/']) {
    const r = await worker.fetch(new Request('https://x.example' + p, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(msg('hello'))}), env, ctx);
    const j = await r.json(); assert.equal(j.result.role, 'agent', p); assert.match(j.result.parts[0].text, /JazzCat #1/);
  }
  const other = await worker.fetch(new Request('https://x.example/', {method: 'POST', body: '{"hello":1}'}), env, ctx);
  assert.equal(other.status, 404, 'a non-A2A POST to the root still gets the old answer');
});
