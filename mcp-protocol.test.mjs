// tg-4d deep review §10 nits: a JSON-RPC batch gets an answer (a clear refusal), never a silent 202; initialize answers
// with a protocol version the server supports, never whatever string the client sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {MCP_VERSIONS} from './worker.mjs';
const post = body => worker.fetch(new Request('https://example.com/mcp', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}), {}, {waitUntil: () => {}});
test('a JSON-RPC batch is refused with an answer, not dropped', async () => {
  const r = await post([{jsonrpc: '2.0', id: 1, method: 'tools/list'}, {jsonrpc: '2.0', id: 2, method: 'tools/list'}]);
  assert.notEqual(r.status, 202);
  const j = await r.json(); assert.equal(j.error?.code, -32600); assert.match(j.error.message, /one request per POST/);
});
test('initialize echoes only a supported protocol version', async () => {
  const ok = await (await post({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26'}})).json();
  assert.equal(ok.result.protocolVersion, '2025-03-26');
  const odd = await (await post({jsonrpc: '2.0', id: 2, method: 'initialize', params: {protocolVersion: '1999-01-01-made-up'}})).json();
  assert.ok(MCP_VERSIONS.includes(odd.result.protocolVersion), 'answers with its own version: ' + odd.result.protocolVersion);
});
