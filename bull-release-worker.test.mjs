// bull_release through the real worker: the MCP lists it next to bull_deal, llms.txt names it, and a call reads the chain
// (the agreement held and its release simulating) and returns release(id) on the pinned contract. Synthetic chain and Bull.
import test from 'node:test';
import assert from 'node:assert/strict';
const word = v => BigInt(v).toString(16).padStart(64, '0'), C = '0x7ab58faae65efcf0037635382caa546eac233da6';
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url.startsWith('https://www.bull.family/api/v1/agreements/7')) return Response.json({id: '7', contract: C, payer: '0x' + '11'.repeat(20), payee: '0x' + '22'.repeat(20), amount: '3', symbol: 'USDG', conditions: [{index: 0, type: 'attest', met: true, target: '0x' + '11'.repeat(20)}]});
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => x.method === 'eth_call' && x.params[0].to === C
    ? (x.params[0].data.startsWith('0xd5a7420d') ? {jsonrpc: '2.0', id: x.id, result: '0x' + word(0).repeat(5) + word(1) + word(0)} : {jsonrpc: '2.0', id: x.id, result: '0x'})
    : {jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x1237' : null};
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const origin = 'https://fixture.example';
const mcp = async (msg, q = '') => (await worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...msg})}), {}, {})).json();
test('bull_release is on the MCP and in llms.txt; a ready agreement returns release(7) on the pinned contract', async () => {
  const all = (await mcp({method: 'tools/list'}, '?full=1')).result.tools, names = all.map(t => t.name); // unsigned release plan available on plain MCP
  assert.ok(names.includes('bull_release')); assert.equal(names.indexOf('bull_release'), names.indexOf('bull_deal') + 1);
  const llms = await (await worker.fetch(new Request(origin + '/llms.txt'), {}, {})).text(); assert.ok(llms.includes('bull_release({id, contract?, cat?})'));
  const r = (await mcp({method: 'tools/call', params: {name: 'bull_release', arguments: {id: 7}}})).result;
  assert.equal(r.isError, undefined, JSON.stringify(r)); assert.equal(r.structuredContent.next, 'release');
  assert.deepEqual(r.structuredContent.transaction, {chainId: 4663, to: C, value: '0', data: '0x37bdc99b' + word(7)});
});
