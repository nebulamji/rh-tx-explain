// agent_title: exactly one of id/address, validated source, capped body. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTitle, AGENT_TITLE_TOOL} from './agent-title.mjs';
const res = (status, body) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

test('by id returns the full title with its page; by address the wallet\'s agents', async () => {
  const t = await agentTitle({id: 164}, {fetcher: async u => { assert.match(u, /api\/public\/agent\?id=164$/); return res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, lines: ['x']}); }});
  assert.equal(t.page, 'https://jazz.bot/title/164');
  const a = '0x' + 'ab'.repeat(20);
  const w = await agentTitle({address: a}, {fetcher: async u => { assert.match(u, /agents\?address=/); return res(200, {schema: 'njc-agent-core/v1', chainId: 4663, agents: []}); }});
  assert.deepEqual(w.agents, []);
});
test('links go to jazz.bot; the card and the income source stay as the source gives them', async () => {
  const W = '0x' + 'cd'.repeat(20), a = '0x' + 'ab'.repeat(20);
  const title = {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, lines: [], card: 'https://jazzcatsfun.pages.dev/agents/1.json',
    income: {source: `https://newjazzcity.pages.dev/api/public/streams?address=${W}`},
    links: {creditFile: `https://newjazzcity.pages.dev/api/public/credit?wallet=${W}`, priors: 'https://priors.trade/api/check?agent=164'}};
  const t = await agentTitle({id: 164}, {fetcher: async u => /api\/public\/agent\?id=164$/.test(u) ? res(200, title) : res(404, {})});
  assert.equal(t.page, 'https://jazz.bot/title/164');
  assert.equal(t.links.creditFile, `https://jazz.bot/api/public/credit?wallet=${W}`);
  assert.equal(t.links.priors, 'https://priors.trade/api/check?agent=164');
  assert.equal(t.card, 'https://jazzcatsfun.pages.dev/agents/1.json');
  assert.equal(t.income.source, `https://newjazzcity.pages.dev/api/public/streams?address=${W}`);
  const w = await agentTitle({address: a}, {fetcher: async () => res(200, {schema: 'njc-agent-core/v1', chainId: 4663,
    agents: [{agentId: 164, title: 'https://newjazzcity.pages.dev/title/164'}]})});
  assert.equal(w.agents[0].title, 'https://jazz.bot/title/164');
  assert.equal(w.page, `https://jazz.bot/title/${a}`);
  assert.match(AGENT_TITLE_TOOL.description, /Page: jazz\.bot\/title\/<id>\./);
});
test('rejects bad input, a mismatched source and a missing agent', async () => {
  for (const bad of [{}, {id: 0}, {id: 1, address: '0x' + '1'.repeat(40)}, {address: 'nope'}, {id: 1, x: 2}, null, [1]]) await assert.rejects(agentTitle(bad, {fetcher: async () => res(200, {})}), {status: 400});
  await assert.rejects(agentTitle({id: 5}, {fetcher: async () => res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 6})}), /Invalid/);
  await assert.rejects(agentTitle({id: 5}, {fetcher: async () => res(404, {error: 'No ERC-8004 agent 5 on Robinhood Chain.'})}), /No ERC-8004 agent 5/);
  assert.equal(AGENT_TITLE_TOOL.inputSchema.additionalProperties, false);
});

test('a slow cold title returns a pending answer only if the registry confirms the ID', async () => {
  let sourceSignal;
  const r = await agentTitle({agentId: '#164'}, {timeoutMs: 20, coreFallback: true, fetcher: async (url, {signal}) => {
    if (url.includes('/agents?')) return res(200, {schema: 'njc-agent-core/v1', chainId: 4663, agentId: 164, wallet: 'unverified'});
    sourceSignal = signal;
    return new Response(new ReadableStream({start() {}}), {headers: {'content-type': 'application/json'}});
  }});
  assert.equal(sourceSignal.aborted, true);
  assert.equal(r.partial, true);
  assert.equal(r.wallet, undefined);
  assert.deepEqual(r.next.call.arguments, {id: 164});
});

test('a stalled refresh returns the stored title with a stale marker and a retry', async () => {
  const stored = {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, stored: {ageMinutes: 400}};
  const r = await agentTitle({id: 164}, {timeoutMs: 20, fetcher: url => url.includes('fresh=1')
    ? new Promise(() => {}) : res(200, stored)});
  assert.equal(r.freshness.stale, true);
  assert.match(r.next.do, /Retry agent_title/);
});

test('a slow refresh continues after the stale title is returned when the Worker can keep it alive', async () => {
  const stored = {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, stored: {ageMinutes: 90}};
  let resolveRefresh, refreshSignal;
  const background = [];
  const result = await agentTitle({id: 164}, {timeoutMs: 20, maxAgeMinutes: 60,
    waitUntil: task => background.push(task), fetcher: (url, {signal}) => {
      if (!url.includes('fresh=1')) return res(200, stored);
      refreshSignal = signal;
      return new Promise(resolve => { resolveRefresh = resolve; });
    }});
  assert.equal(result.freshness.stale, true);
  assert.equal(refreshSignal.aborted, false);
  resolveRefresh(res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, complete: true}));
  assert.equal((await background.at(-1)).complete, true);
});

test('a cold full title is allowed to finish after a confirmed pending reply', async () => {
  let resolveCold, coldSignal;
  const background = [];
  const result = await agentTitle({id: 164}, {timeoutMs: 20, coreFallback: true,
    waitUntil: task => background.push(task), fetcher: (url, {signal}) => {
      if (url.includes('/agents?')) return res(200, {schema: 'njc-agent-core/v1', chainId: 4663, agentId: 164});
      coldSignal = signal;
      return new Promise(resolve => { resolveCold = resolve; });
    }});
  assert.equal(result.partial, true);
  assert.equal(coldSignal.aborted, false);
  resolveCold(res(200, {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164, complete: true}));
  assert.equal((await background.at(-1)).complete, true);
});


test('stored title fee prose is normalized only in the returned view', async () => {
  const stored = {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 164,
    lines: ['Pons creator fees: 0 USDG in 7 days.', 'Unrelated work receipt.']};
  const result = await agentTitle({id: 164}, {storedTitle: async () => stored});
  assert.deepEqual(result.lines, ['Launch creator fees: 0 USDG in 7 days.', 'Unrelated work receipt.']);
  assert.match(stored.lines[0], /^Pons creator fees/);
});
