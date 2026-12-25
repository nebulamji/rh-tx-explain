// Fair use on the MCP (slime's review, P0-2f): with the MCP_LIMIT binding, every MCP answer carries RateLimit-Policy and a
// caller over the limit gets a JSON-RPC error with HTTP 429 and Retry-After; a limiter fault never blocks; without the
// binding nothing is limited or advertised; /llms.txt says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {MCP_POLICY} from './worker.mjs';
const ctx = {waitUntil: () => {}};
const mcp = (env, ip = '1.2.3.4') => worker.fetch(new Request('https://example.com/mcp', {method: 'POST', headers: {'cf-connecting-ip': ip}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}})}), env, ctx);
const base = {USAGE: {get: async () => null, put: async () => {}}};
test('under the limit: the answer carries RateLimit-Policy; over it: 429 with Retry-After', async () => {
  const keys = [];
  const ok = await mcp({...base, MCP_LIMIT: {limit: async ({key}) => { keys.push(key); return {success: true}; }}});
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('RateLimit-Policy'), `${MCP_POLICY.limit};w=${MCP_POLICY.windowSeconds}`); assert.deepEqual(keys, ['1.2.3.4']);
  assert.ok((await ok.json()).result.tools.length > 0);
  const no = await mcp({...base, MCP_LIMIT: {limit: async () => ({success: false})}});
  assert.equal(no.status, 429); assert.equal(no.headers.get('retry-after'), '60'); assert.equal(no.headers.get('RateLimit-Policy'), '120;w=60');
  const body = await no.json(); assert.equal(body.error.code, -32029); assert.match(body.error.message, /120 calls a minute/);
});
test('a limiter fault never blocks; no binding, no limit and no header', async () => {
  const f = await mcp({...base, MCP_LIMIT: {limit: async () => { throw Error('down'); }}}); assert.equal(f.status, 200);
  const n = await mcp(base); assert.equal(n.status, 200); assert.equal(n.headers.get('RateLimit-Policy'), null);
  const g = await worker.fetch(new Request('https://example.com/llms.txt'), {...base, MCP_LIMIT: {limit: async () => ({success: false})}}, ctx);
  assert.notEqual(g.status, 429, 'only the MCP is limited');
});
test('/llms.txt has the fair-use note', async () => {
  const t = await (await worker.fetch(new Request('https://example.com/llms.txt'), base, ctx)).text();
  assert.match(t, /## Fair use\nThe MCP takes 120 calls a minute per caller\. Over that it answers HTTP 429 with Retry-After/);
});
