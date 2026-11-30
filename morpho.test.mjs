import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';
import {runMorpho, readMorpho, catalogStatus, meetsLiquidityMinimum} from './morpho.mjs';

const rpc = async (method, params, options = '') => {
  const r = await worker.fetch(new Request('https://mcp.example/mcp' + options, {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc:'2.0', id: 1, method, params})
  }), {MCP_ACTIONS: 'enforce'}, {waitUntil() {}});
  return (await r.json()).result;
};

test('lending asks find the live read, and the unsigned plan works on the plain connection', async () => {
  const found = await rpc('tools/call', {name: 'find_tool', arguments: {query: 'What can my Cat earn lending USDG?'}});
  assert.match(found.content[0].text, /morpho_markets/);
  const read = await rpc('tools/list', {}, '?full=1');
  assert.ok(read.tools.some(t => t.name === 'cat_morpho' && t.annotations.readOnlyHint));
  assert.ok(read.tools.some(t => t.name === 'morpho_plan' && t.annotations.readOnlyHint));
  const acts = await rpc('tools/list', {}, '?full=1&actions=on');
  assert.ok(acts.tools.some(t => t.name === 'morpho_plan' && t.annotations.readOnlyHint));
  const refused = await rpc('tools/call', {name: 'morpho_plan', arguments: {}});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Give either your full wallet address or your Cat number/);
});

test('bad wallet and Cat numbers fail before reading the chain', async () => {
  const deps = {rpc: () => assert.fail('unexpected chain read')};
  await assert.rejects(runMorpho('cat_morpho', {}, deps), /Which Cat/);
  await assert.rejects(runMorpho('cat_morpho', {cat: true}, deps), /Which Cat/);
  await assert.rejects(runMorpho('morpho_plan', {cat: 7, wallet: '0x' + '1'.repeat(40)}, deps), /either/);
  await assert.rejects(runMorpho('morpho_plan', {wallet: '0x12'}, deps), /full wallet/);
});

test('missing discovery windows fail loudly instead of dropping markets', async () => {
  const source = async ([[method]]) => method === 'eth_blockNumber' ? ['0x980000'] :
    method === 'eth_getBlockByNumber' ? [{hash: '0x' + '1'.repeat(64), timestamp: '0x1'}] :
    Object.assign(new Array(2), {1: []});
  await assert.rejects(readMorpho({}, source), /discovery was incomplete/);
});

test('a catalog market needs supply, available liquidity and a recognized oracle', () => {
  assert.equal(catalogStatus([0n, 0n, 0n], 'factory-verified'), 'empty');
  assert.equal(catalogStatus([10n, 10n, 10n], 'factory-verified'), 'no available liquidity');
  assert.equal(catalogStatus([10n, 10n, 1n], 'unrecognized'), 'oracle needs review');
  assert.equal(catalogStatus([10n, 10n, 1n], 'verification unavailable'), 'oracle needs review');
  assert.equal(catalogStatus([10n, 10n, 1n], 'factory-verified'), 'active');
});


test('the liquidity threshold includes exactly 100 USDG for both supported quotes', () => {
  assert.equal(meetsLiquidityMinimum(99_999_999n), false);
  assert.equal(meetsLiquidityMinimum(100_000_000n), true);
  assert.equal(meetsLiquidityMinimum(49_999_999_999_999_999n, 2000n, 1n), false);
  assert.equal(meetsLiquidityMinimum(50_000_000_000_000_000n, 2000n, 1n), true);
});
