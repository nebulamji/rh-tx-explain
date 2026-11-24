// agent_title: exactly one of id/address, validated source, capped body. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTitle, AGENT_TITLE_TOOL} from './agent-title.mjs';
const res = (status, body) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

test('by id returns the full title with its page; by address the wallet\'s agents', async () => {
  const t = await agentTitle({id: 164}, {fetcher: async u => { assert.match(u, /api\/public\/agent\?id=164$/); return res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, lines: ['x']}); }});
  assert.equal(t.page, 'https://newjazzcity.pages.dev/title/164');
  const a = '0x' + 'ab'.repeat(20);
  const w = await agentTitle({address: a}, {fetcher: async u => { assert.match(u, /agents\?address=/); return res(200, {schema: 'njc-agent-core/v1', chainId: 4663, agents: []}); }});
  assert.deepEqual(w.agents, []);
});
test('rejects bad input, a mismatched source and a missing agent', async () => {
  for (const bad of [{}, {id: 0}, {id: 1, address: '0x' + '1'.repeat(40)}, {address: 'nope'}, {id: 1, x: 2}, null, [1]]) await assert.rejects(agentTitle(bad, {fetcher: async () => res(200, {})}), /exactly one/);
  await assert.rejects(agentTitle({id: 5}, {fetcher: async () => res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 6})}), /Invalid/);
  await assert.rejects(agentTitle({id: 5}, {fetcher: async () => res(404, {error: 'No ERC-8004 agent 5 on Robinhood Chain.'})}), /No ERC-8004 agent 5/);
  assert.equal(AGENT_TITLE_TOOL.inputSchema.additionalProperties, false);
});
