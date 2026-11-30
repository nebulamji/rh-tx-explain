import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const WALLET = '0x1111111111111111111111111111111111111111';
const word = n => BigInt(n).toString(16).padStart(64, '0');
const OPEN = '2026-11-16T13:30:00Z', CLOSE = '2026-12-03T16:15:00Z';
const signedMint = (qty) => '0x4b61cd6f' + [
  '0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2', '0x0000a26b00c1F0DF003000390027140000fAa719', 0, qty,
  10000000000000000n, 9, Date.parse(OPEN) / 1000, Date.parse(CLOSE) / 1000, 1, 3074, 1000, 1, 13, 448, 65,
].map(word).join('') + 'aa'.repeat(65) + '00'.repeat(31) + '3d958fe2';
const PLAN = {
  stage: 'allowlist', chainId: 4663, collection: '0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2',
  from: WALLET, to: '0x00005EA00Ac477B1030CE78506496e8C2dE24bf5', data: signedMint(7),
  value: '70000000000000000', pricePerCatWei: '10000000000000000', qty: 7, maxQty: 7,
  opensAt: OPEN, closesAt: CLOSE,
};

const rpc = async (method, params = {}, optIn = true) => {
  const req = new Request('https://worker.example/mcp?full=1' + (optIn ? '&actions=on' : ''), {
    method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
  });
  const response = await worker.fetch(req, {MCP_ACTIONS: 'enforce'}, {});
  return (await response.json()).result;
};

test('plain mint ask finds the action and the read-only connection does not run it', async () => {
  const answer = await rpc('tools/call', {name: 'find_tool', arguments: {query: 'mint JazzCats from this wallet'}}, false);
  assert.equal(answer.structuredContent.tools[0].name, 'mint_jazzcats');
  assert.match(answer.structuredContent.tools[0].needsActions, /actions=on/);
  const {tools} = await rpc('tools/list');
  assert.equal(tools.find(tool => tool.name === 'mint_jazzcats').annotations.destructiveHint, true);
  assert.equal((await rpc('tools/list', {}, false)).tools.some(tool => tool.name === 'mint_jazzcats'), false);
  const blocked = await rpc('tools/call', {name: 'mint_jazzcats', arguments: {wallet: WALLET, qty: 9}}, false);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /Nothing was prepared/);
});

test('run_tool forwards only the public wallet and count and returns the checked unsigned plan', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse(OPEN) + 1000);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'https://newjazzcity.pages.dev/api/mint-plan?wallet=' + WALLET + '&qty=9');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers, undefined);
    return Response.json({...PLAN, 'private-upstream-field': 'strip me'});
  });
  const answer = await rpc('tools/call', {name: 'run_tool', arguments: {name: 'mint_jazzcats', arguments: {wallet: WALLET, qty: 9}}});
  assert.equal(answer.isError, undefined);
  assert.equal(answer.structuredContent.data, PLAN.data);
  assert.equal(answer.structuredContent.qty, 7);
  assert.equal(answer.structuredContent.value, PLAN.value);
  assert.equal(answer.structuredContent['private-upstream-field'], undefined);
});

test('invalid input, refusals and mismatched transaction targets never return a plan', async (t) => {
  let mode = 'refuse';
  const mock = t.mock.method(globalThis, 'fetch', async () => mode === 'refuse'
    ? Response.json({code: 'NOT_ON_ALLOWLIST', error: 'upstream debug'}, {status: 403})
    : Response.json(mode === 'wrong-target' ? {...PLAN, to: WALLET} : {...PLAN, data: signedMint(8)}));
  const ask = (qty) => rpc('tools/call', {name: 'mint_jazzcats', arguments: {wallet: WALLET, qty}});
  assert.equal((await ask(1.5)).structuredContent.code, 'BAD_QTY');
  assert.equal(mock.mock.callCount(), 0);
  const blocked = await ask(9);
  assert.equal(blocked.isError, true);
  assert.equal(blocked.structuredContent.code, 'NOT_ON_ALLOWLIST');
  assert.doesNotMatch(blocked.content[0].text, /upstream debug/);
  mode = 'wrong-target';
  const bad = await ask(9);
  assert.equal(bad.isError, true);
  assert.equal(bad.structuredContent.code, 'MINT_UNAVAILABLE');
  assert.equal(bad.structuredContent.data, undefined);
  mode = 'wrong-quantity-in-calldata';
  assert.equal((await ask(9)).structuredContent.code, 'MINT_UNAVAILABLE');
});

test('does not return a valid-looking plan after its stage closes', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(PLAN));
  t.mock.method(Date, 'now', () => Date.parse(CLOSE));
  const answer = await rpc('tools/call', {name: 'mint_jazzcats', arguments: {wallet: WALLET, qty: 9}});
  assert.equal(answer.structuredContent.code, 'MINT_CLOSED');
  assert.equal(answer.structuredContent.data, undefined);
});
