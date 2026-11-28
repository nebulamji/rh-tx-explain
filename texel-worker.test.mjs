// cat_texel through the real worker: the MCP lists it, find_tool finds it for plain asks ("make a clip", "make a meme",
// "make art of my cat"), llms.txt and the OpenAPI document name it, and a quote comes back as one plan for the holder to
// sign with nothing paid. Synthetic chain and Texel only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

const word = n => BigInt(n).toString(16).padStart(64, '0'), HOLDER = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
let paidPosts = 0, code = '0x';
const required = btoa(JSON.stringify({x402Version: 2, resource: {url: 'https://texel.run/api/v1/outputs'}, accepts: [{scheme: 'exact', network: 'eip155:4663', amount: '18900',
  asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: '0x0F9Ca8534Fe3E2282d3E483861319381219445f0', maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}}]}));
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url === 'https://texel.run/api/v1/models') return Response.json({data: [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image', imageSizes: [{width: 1024, height: 1024}]}]});
  if (url === 'https://texel.run/api/v1/outputs' && init?.method === 'POST') {
    if (init.headers?.['PAYMENT-SIGNATURE']) { paidPosts++; return new Response('{}', {status: 500}); }
    return new Response('{"error":{"message":"Pay"}}', {status: 402, headers: {'payment-required': required}});
  }
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getCode' ? code : x.method !== 'eth_call' ? null
    : /^0x(6352211e|246a0021)/.test(x.params[0].data) ? '0x' + word(0).slice(0, 24) + HOLDER
    : x.params[0].data.startsWith('0x957b389a') ? '0x' + word(3)
    : '0x' + '0'.repeat(24) + HOLDER + '1'.repeat(64) + word(1) + word(1)});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:')), ORBIO_RUNTIME_SECRET: 'runtime-secret'};
const origin = 'https://fixture.example';
const mcp = (body, q = '') => worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, {}).then(r => r.json());

test('the MCP lists cat_texel, and find_tool puts it first for plain asks', async () => {
  const all = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result.tools, t = all.find(x => x.name === 'cat_texel');
  assert.ok(t, 'cat_texel is listed');
  assert.deepEqual(t.inputSchema.properties.kind.enum, ['image', 'clip', 'voice']);
  assert.match(t.description, /at most 1 USDG a call/); assert.match(t.description, /never above 2/); assert.match(t.description, /ERC-6551 wallet is a contract/);
  const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent.tools.map(x => x.name);
  for (const q of ['make a clip', 'make a meme', 'make art of my cat', 'make an image', 'voice line', 'texel']) assert.equal((await find(q))[0], 'cat_texel', q + ' -> ' + (await find(q)).slice(0, 3));
});

test('llms.txt and the OpenAPI document name cat_texel and /cat/{N}/texel', async () => {
  const llms = await (await worker.fetch(new Request(origin + '/llms.txt'), env, {})).text();
  assert.ok(llms.includes('cat_texel(') && llms.includes('/cat/{N}/texel'));
  const paths = (await (await worker.fetch(new Request(origin + '/openapi.json'), env, {})).json()).paths;
  assert.ok(paths['/cat/{N}/texel']?.get && paths['/cat/{N}/texel']?.post);
});

test('a quote through the MCP and over HTTP: one plan to sign, nothing paid, never cached', async () => {
  const r = (await mcp({method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'cat_texel', arguments: {cat: 1, kind: 'image', prompt: 'a cat with a gold sax'}}}})).result;
  assert.ok(!r.isError, JSON.stringify(r).slice(0, 300));
  const q = r.structuredContent;
  assert.equal(q.status, 'quoted'); assert.equal(q.price.usdg, '0.018900'); assert.equal(q.payer, '0x' + HOLDER);
  assert.equal(q.sign.typedData.message.from.toLowerCase(), '0x' + HOLDER); assert.equal(paidPosts, 0);
  const list = await worker.fetch(new Request(origin + '/cat/1/texel'), env, {});
  assert.equal(list.status, 200); assert.equal(list.headers.get('cache-control'), 'private, no-store');
  const j = await list.json(); assert.equal(j.schema, 'njc-cat-texel-works/v1'); assert.equal(j.made, 0);
  const bad = await worker.fetch(new Request(origin + '/cat/1/texel', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({job: q.job, signature: '0x' + '11'.repeat(65)})}), env, {});
  assert.equal(bad.status, 401); assert.equal(paidPosts, 0, 'a wrong signature never reaches Texel');
  code = '0x6080604052';
  const contract = (await mcp({method: 'tools/call', params: {name: 'cat_texel', arguments: {cat: 2, kind: 'image', prompt: 'x'}}})).result;
  assert.ok(contract.isError); assert.match(contract.content[0].text, /contract wallet/);
  code = '0x';
});
