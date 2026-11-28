import test from 'node:test';
import assert from 'node:assert/strict';
import {readSnapshot} from './read-snapshot.mjs';
import worker from './worker.mjs';

function cacheFixture() {
  const values = new Map();
  return {
    values,
    match: async key => values.get(String(key))?.clone(),
    put: async (key, response) => { values.set(String(key), response.clone()); },
  };
}

test('cold pending answers quickly, a background read seeds the warm cache', async () => {
  const cache = cacheFixture(), tasks = [];
  let release, reads = 0;
  const data = new Promise(resolve => { release = resolve; });
  const options = {key: 'fixture/cold', cache, next: 'Retry the read.', waitUntil: task => tasks.push(task),
    read: () => { reads++; return data; }};
  const start = Date.now();
  const cold = await readSnapshot({...options, deadline: Date.now() + 20});
  assert.equal(cold.pending, true);
  assert.equal(cold.freshness.observedAt, null);
  assert.ok(Date.now() - start < 3000);
  release({value: 42});
  await Promise.all(tasks);
  const warm = await readSnapshot(options);
  assert.equal(warm.freshness.status, 'cached');
  assert.equal(warm.value, 42);
  assert.equal(reads, 1);
});

test('a stale snapshot can hide authority fields and expiry leaves only a retry', async () => {
  const cache = cacheFixture();
  let now = Date.now(), at = now;
  const options = {key: 'fixture/stale', cache, clock: () => now, freshFor: 100, cachedFor: 200, next: 'Verify the live scope.',
    read: async () => ({holder: 'fixture', public: 1}), staleView: ({holder, ...publicValue}) => publicValue};
  await readSnapshot(options);
  now += 150;
  const old = await readSnapshot(options);
  assert.equal(old.freshness.status, 'stale');
  assert.equal(old.freshness.observedAt, new Date(at).toISOString());
  assert.equal(old.holder, undefined);
  now += 100;
  const empty = await readSnapshot({...options, read: async () => { throw Error('source unavailable'); }});
  assert.equal(empty.freshness.status, 'unavailable');
  assert.equal(empty.holder, undefined);
  assert.equal(empty.public, undefined);
});

async function mcp(name, args, env = {}, ctx = {}) {
  const reply = await worker.fetch(new Request('https://fixture.example/mcp?actions=on', {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}), env, ctx);
  return (await reply.json()).result;
}

test('cat_calls uses the warm cache through MCP and preserves the source timestamp', async () => {
  const save = globalThis.fetch, priorCache = globalThis.caches;
  globalThis.caches = {default: cacheFixture()};
  let requestCount = 0;
  const readAt = new Date().toISOString();
  globalThis.fetch = async input => {
    requestCount++;
    if (String(input).includes('/api/public/chops')) return Response.json({cat: 321});
    return Response.json({books: [], readAt, cats: [{cat: 321}]});
  };
  try {
    assert.equal((await mcp('cat_calls', {cat: 321})).structuredContent.freshness.status, 'live');
    const t0 = Date.now();
    const warm = (await mcp('cat_calls', {cat: 321})).structuredContent;
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(warm.freshness.status, 'cached');
    assert.equal(warm.allBooks.readAt, readAt);
    assert.equal(requestCount, 2);
  } finally { globalThis.fetch = save; globalThis.caches = priorCache; }
});
