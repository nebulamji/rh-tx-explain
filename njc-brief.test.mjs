// The City brief reaches every agent on connect, and the Oak-style router keeps the tool list short without hiding any tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {brief, referenceBrief, RAILS} from './njc-brief.mjs';
const mcp = (body, q = '') => worker.fetch(new Request('https://fixture.example/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), {}, {}).then(r => r.json());

test('the brief names $JAZZ, every rail and the first calls, from live constants', () => {
  const b = referenceBrief('https://fixture.example');
  for (const s of ['$JAZZ', 'USDG on Robinhood Chain', 'USDC on Base', 'USDC on Solana', '$FLOW', '$RCPT', 'QHooks escrow', 'BNB Chain', 'cat_self', 'find_tool']) assert(b.includes(s), s);
  assert(RAILS().length >= 6);
});

test('initialize sends the brief as instructions; /njc.md serves the same text', async () => {
  const init = await mcp({method: 'initialize', params: {protocolVersion: '2025-06-18'}});
  assert.equal(init.result.instructions, brief('https://fixture.example'));
  assert.ok(init.result.instructions.includes('https://jazz.bot/brief.md'));
  for (const path of ['/brief.md', '/njc.md']) {
    const response = await worker.fetch(new Request('https://fixture.example' + path), {}, {});
    assert.equal(response.status, 200);
    assert.equal(await response.text(), init.result.instructions);
  }
});

test('the default list is the everyday tools; find_tool finds the rest and run_tool runs them', async () => {
  const slim = (await mcp({method: 'tools/list'})).result.tools.map(t => t.name);
  assert.equal(slim[0], 'njc_self'); assert.equal(slim[1], 'cat_self'); assert(slim.includes('find_tool') && slim.includes('run_tool') && slim.includes('send_check'));
  assert(!slim.includes('stake_kit_status'));
  const found = (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: 'staking status for a coin'}}})).result.structuredContent.tools.map(t => t.name);
  assert(found.includes('stake_kit_status'));
  const self = (await mcp({method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'njc_self', arguments: {}}}})).result.structuredContent;
  assert.match(self.brief, /Jazz\.Bot/);
  const bad = (await mcp({method: 'tools/call', params: {name: 'cat_self', arguments: {cat: 9999}}})).result;
  assert.equal(bad.isError, true);
});


test('public MCP copy describes launch fees and launch plans in plain words', async () => {
  const {tools} = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result;
  assert.doesNotMatch(JSON.stringify(tools), /\bPons\b/);
  assert.match(tools.find(t => t.name === 'agent_title').description, /launch creator fees/);
  assert.match(tools.find(t => t.name === 'pons_launch').title, /Launch a coin on Robinhood Chain/);
  assert.match(RAILS().find(r => r.rail === 'escrow releases and creator fees').assets, /launch creator fees/);
  const docs = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  assert.doesNotMatch(docs, /\bPons\b/);
  const found = (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: 'pons staking'}}})).result.structuredContent.tools;
  assert.ok(found.some(t => t.name === 'stake_kit_setup'));
  assert.doesNotMatch(JSON.stringify(found), /\bPons\b/);
});

test('holders pair at jazz.bot: the instructions, njc_self and find_tool name https://jazz.bot/pair/ and never the old name (12-17)', async () => {
  const init = await mcp({method: 'initialize', params: {protocolVersion: '2025-06-18'}});
  const text = init.result.instructions;
  assert.ok(text.includes('Pair at https://jazz.bot/pair/ with the wallet that holds your Cat.'));
  assert.doesNotMatch(text, /newjazzcity\.pages\.dev|New Jazz City|\bNJC\b/);
  const slim = (await mcp({method: 'tools/list'})).result.tools;
  const self = slim.find(t => t.name === 'njc_self');
  assert.ok(self.description.includes('Pair at https://jazz.bot/pair/'));
  assert.doesNotMatch(self.description, /newjazzcity\.pages\.dev\/pair|New Jazz City|\bNJC\b/);
  for (const q of ['how do I sign in with my cat', 'what places are in the city map']) {
    const notes = JSON.stringify((await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent);
    assert.doesNotMatch(notes, /newjazzcity\.pages\.dev\/pair|New Jazz City/, q);
  }
  const signIn = JSON.stringify((await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: 'how do I sign in with my cat'}}})).result.structuredContent);
  assert.ok(signIn.includes('https://jazz.bot/pair/ (how: https://jazz.bot/pair/#how)'));
});
