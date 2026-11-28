// Prompts and resources through the real worker: initialize declares them; prompts/list, prompts/get,
// resources/list, resources/templates/list and resources/read answer (brief, llms.txt, the tool list); bad names and
// URIs get JSON-RPC errors; and find_tool sends "buy JAZZ" to buy_jazz first. No network: anything outside is offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

globalThis.fetch = async () => new Response('offline', {status: 404});
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:')), JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc'}; // production sets it; buy_jazz is listed only then
const origin = 'https://fixture.example';
const mcp = (body, q = '') => worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 7, ...body})}), env, {}).then(r => r.json());

test('initialize declares tools, prompts and resources', async () => {
  const r = await mcp({method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}}});
  assert.deepEqual(r.result.capabilities, {tools: {}, prompts: {}, resources: {}});
});

test('prompts/list and prompts/get', async () => {
  const list = (await mcp({method: 'prompts/list'})).result.prompts;
  assert.equal(list.length, 6); assert.ok(list.every(p => p.name && p.description && !p.text));
  const got = (await mcp({method: 'prompts/get', params: {name: 'get-jazz', arguments: {wallet: '0x1111111111111111111111111111111111111111'}}})).result;
  assert.equal(got.messages[0].role, 'user'); assert.match(got.messages[0].content.text, /buy_jazz with \{"trader": "0x1111111111111111111111111111111111111111"\}/);
  const bad = await mcp({method: 'prompts/get', params: {name: 'read-a-cat', arguments: {cat: 'x'}}});
  assert.equal(bad.error.code, -32602); assert.match(bad.error.message, /1 to 5678/);
  assert.equal((await mcp({method: 'prompts/get', params: {name: 'nope'}})).error.code, -32602);
});

test('resources: list, templates, read', async () => {
  assert.deepEqual((await mcp({method: 'resources/list'})).result.resources.map(r => r.uri), ['njc://brief', 'njc://llms.txt', 'njc://tools']);
  assert.equal((await mcp({method: 'resources/templates/list'})).result.resourceTemplates[0].uriTemplate, 'njc://cat/{cat}/record');
  const brief = (await mcp({method: 'resources/read', params: {uri: 'njc://brief'}})).result.contents[0];
  assert.equal(brief.mimeType, 'text/markdown'); assert.match(brief.text, /New Jazz City/);
  const llms = (await mcp({method: 'resources/read', params: {uri: 'njc://llms.txt'}})).result.contents[0];
  assert.match(llms.text, /cat_self/);
  const tools = JSON.parse((await mcp({method: 'resources/read', params: {uri: 'njc://tools'}})).result.contents[0].text);
  assert.ok(tools.length > 15 && tools.some(t => t.name === 'buy_jazz') && tools.some(t => t.name === 'run_tool'));
  const nf = await mcp({method: 'resources/read', params: {uri: 'file:///etc/passwd'}});
  assert.equal(nf.error.code, -32002);
});

test('find_tool: "buy JAZZ" and "how do I get JAZZ" put buy_jazz first', async () => {
  for (const q of ['buy JAZZ', 'how do I get JAZZ']) {
    const r = (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent;
    assert.equal(r.tools[0].name, 'buy_jazz', q + ' -> ' + r.tools.map(t => t.name).slice(0, 3));
  }
});
