// One Cat, one agent: each Cat card lists the Cat's agent first, then its earlier registration.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.fetch = async (_, init) => { const calls = [].concat(JSON.parse(init.body));
  const out = calls.map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_chainId' ? '0x1237' : c.method === 'eth_call'
    ? '0x' + '0'.repeat(24) + 'e954b56c13aa94fb60f6b3b38657eb82be74cd82' : c.method === 'eth_getCode' ? '0x' : null}));
  return Response.json(Array.isArray(JSON.parse(init.body)) ? out : out[0]); };
const {default: worker} = await import('./worker.mjs');
const card = async n => (await worker.fetch(new Request(`https://x.example/agents/cat/${n}.json`), {}, {})).json();
test('Cat cards: the Cat\'s agent first, then its earlier registration', async () => {
  assert.deepEqual((await card(1)).registrations.map(r => r.agentId), [26026, 26063]);
  assert.deepEqual((await card(2)).registrations.slice(0, 2).map(r => r.agentId), [26466, 26078]);
  assert.deepEqual((await card(3)).registrations.slice(0, 2).map(r => r.agentId), [26467, 26079]);
});
