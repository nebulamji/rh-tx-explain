import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

async function call(name, args) {
  const response = await worker.fetch(new Request('https://worker.example/mcp?actions=on', {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}), {}, {waitUntil() {}});
  assert.equal(response.status, 200);
  return response.json();
}

test('direct and wrapped onboarding calls explain invalid input in text and structured content', async () => {
  const cases = [['cat_self', {cat: [1]}], ['agent_title', {agentId: true}],
    ['agent_title', {address: {toString: null}}], ['market_entry', {id: 42, chain: {toString: null}}], ['market_entry', {id: 42, payTo: '0x1234'}], ['qhooks_trade', {}],
    ['qhooks_trade', {chain: {toString: null}, token: {toString: null}, side: 'sell', amountIn: '1', trader: '0x' + 'a'.repeat(40)}]];
  for (const [name, args] of cases) {
    for (const reply of [await call(name, args), await call('run_tool', {name, arguments: args})]) {
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0].text, /Next:/);
      assert.ok(reply.result.structuredContent.next.do);
      assert.doesNotMatch(reply.result.content[0].text, /temporarily unavailable|did not answer/);
    }
  }
  const unknown = await call('run_tool', {name: 'agent_titles'});
  assert.equal(unknown.error.code, -32602);
  assert.match(unknown.error.message, /find_tool/);
});

test('cat_self resolves common Cat labels and rejects conflicting aliases before reading', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw Error('network unavailable'); };
  try {
    const conflict = await call('cat_self', {cat: 1, tokenId: 2});
    assert.match(conflict.result.content[0].text, /Two different Cats/);
    const wrongChain = await call('cat_self', {tokenId: 1, chain: 'base'});
    assert.equal(wrongChain.result.isError, true);
    assert.match(wrongChain.result.content[0].text, /Check the chain/);
    const result = (await call('cat_self', {tokenId: 'JazzCat #1'})).result;
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.cat, 1);
    assert.deepEqual(result.structuredContent.next.call, {tool: 'cat_self', arguments: {cat: 1}});
    // laptop 11-29: a pending answer says to call cat_self again soon, and carries no raw-record link to fetch instead.
    assert.match(result.structuredContent.next.do, /^Call cat_self again in a few seconds/);
    assert.match(result.structuredContent.next.do, /Do not fetch the record link/);
    assert.equal(result.structuredContent.links.record, undefined);
    assert.ok(result.structuredContent.links.card, 'the other links stay');
    assert.doesNotMatch(result.content[0].text, /30 seconds|\/cat\/1\/record/);
  } finally { globalThis.fetch = real; }
});

test('qhooks_trade scopes the $JAZZ alias to Robinhood Chain and handles an upstream SSE refusal', async () => {
  const real = globalThis.fetch, seen = [];
  let message = 'No route for this token';
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/qhooks\.com\/mcp/);
    seen.push(JSON.parse(init.body).params);
    return new Response(new ReadableStream({start(controller) {
      const progress = {jsonrpc: '2.0', method: 'notifications/progress'};
      const refusal = {jsonrpc: '2.0', id: 1, error: {code: -32602, message}};
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(progress)}\n\ndata: ${JSON.stringify(refusal)}\n\n`));
    }}), {headers: {'content-type': 'text/event-stream'}});
  };
  try {
    const args = {chain: 'base', token: '$JAZZ', trader: '0x' + 'a'.repeat(40), amountIn: '10', side: 'sell'};
    assert.equal((await call('qhooks_trade', args)).result.isError, true);
    assert.equal(seen.length, 0);
    const rejected = (await call('qhooks_trade', {...args, chain: ' robinhood ', side: ' SELL '})).result;
    assert.equal(seen.length, 1);
    assert.equal(seen[0].arguments.token, '0x1f243c6638a6becd787f326b240227687a3835bc');
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /No route for this token/);
    assert.match(rejected.structuredContent.next.do, /retry the quote/);
    assert.equal(rejected.structuredContent.steps, undefined);
    message = 'Not enough tokens for this sell.';
    const lowBalance = (await call('qhooks_trade', {...args, chain: 'robinhood'})).result;
    assert.match(lowBalance.structuredContent.next.do, /wallet’s token balance/);
  } finally { globalThis.fetch = real; }
});
