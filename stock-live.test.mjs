// stock_live (the open-source stock-token check, vendored in stock-live/): the HTTP route, the MCP tool and find_tool.
// The check's own 21 tests live with it (github.com/newjazzcity/stock-token-live); these cover the City wiring, on recorded
// answers (no network): a lookalike token is refused before any feed read, the route needs a token, and the tool answers.
import test from 'node:test';
import assert from 'node:assert/strict';

const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50', FAKE = '0x' + 'f'.repeat(40);
const seen = [];
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input); seen.push(url);
  if (/robinhood/.test(url) && init?.body) {
    const b = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
      x.method === 'eth_getStorageAt' && x.params[1] === BEACON_SLOT ? '0x' + '9'.repeat(64) // not Robinhood's beacon
      : x.method === 'eth_call' ? '0x' : x.method === 'eth_chainId' ? '0x1237' : null});
    return Response.json(Array.isArray(b) ? b.map(one) : one(b));
  }
  return new Response('offline', {status: 503});
};
const {default: worker} = await import('./worker.mjs');
const get = p => worker.fetch(new Request('https://fixture.example' + p), {}, {});
const mcp = body => worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), {}, {}).then(r => r.json());

test('GET /stock/live: a token is required; a lookalike token is refused (unknown, never live)', async () => {
  assert.equal((await get('/stock/live')).status, 400);
  const r = await get('/stock/live?token=' + FAKE);
  assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), '*');
  const j = await r.json();
  assert.equal(j.schema, 'stock-token-live/v1'); assert.equal(j.verdict, 'unknown'); assert.equal(j.live, false);
  assert.match(j.why, /not a Robinhood stock token/);
});

test('every source offline: a symbol fails closed (unknown, never live)', async () => {
  const j = await (await get('/stock/live?token=TSLA')).json();
  assert.equal(j.verdict, 'unknown'); assert.equal(j.live, false);
});

test('the MCP tool: listed in the full list, answers with structuredContent, sits at the Market Desk', async () => {
  const list = await mcp({method: 'tools/list'});
  assert.ok(list.result.tools.some(t => t.name === 'stock_live'));
  const r = await mcp({method: 'tools/call', params: {name: 'stock_live', arguments: {token: FAKE}}});
  assert.equal(r.result.structuredContent.verdict, 'unknown');
  const {placeOf} = await import('./places.mjs');
  assert.equal(placeOf('stock_live')?.id, 'market-desk');
});

test('find_tool: plain stock-token asks land on stock_live first', async () => {
  for (const q of ['is the TSLA stock token price live', 'is the stock market open', 'was NVDA halted']) {
    const r = (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent;
    const names = (r.tools || r.results || []).map(t => t.name);
    assert.equal(names[0], 'stock_live', q + ' -> ' + names.slice(0, 3).join(','));
  }
});
