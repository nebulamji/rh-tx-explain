// Fix lane 12-09 (relay shapes: title reads ~40% of all chain calls). A card or cat_self needs only the Cat's agent id; a
// whole site title read ran for it whenever the stored title was over 2 minutes old. The stored copy (KV, 10 minutes)
// answers the agent id first; a fresh read only when there is none, or it is older than 10 minutes or from the future.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sharedKvForTests, titleCacheReset, catAgentForTests, catAgentCacheReset, AGENT_FROM_TITLE_MS, TITLE_FRESH_MS} from './worker.mjs';

const realFetch = globalThis.fetch, realNow = Date.now;
const kvStub = () => { const m = new Map(); return {m, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }}; };
test.afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; sharedKvForTests(null); titleCacheReset(); catAgentCacheReset(); });

test('the agent id comes from the stored title for 10 minutes; a site title read only when none is kept', async () => {
  let reads = 0;
  globalThis.fetch = async u => { if (String(u).includes('/api/public/title')) { reads++; return Response.json({transfers: {agent: {erc8004Agent: 700 + reads}}}); } return new Response('{}', {status: 404}); };
  const hadCaches = 'caches' in globalThis; globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};   // workers.dev: the edge cache keeps nothing
  sharedKvForTests(kvStub());
  let t = 1_800_000_000_000; Date.now = () => t;
  try {
    assert.equal(await catAgentForTests(9), 701); assert.equal(reads, 1);
    t += TITLE_FRESH_MS + 60_000; titleCacheReset(); catAgentCacheReset();   // past the 2-minute title freshness, another isolate
    assert.equal(await catAgentForTests(9), 701, 'the kept title answers'); assert.equal(reads, 1, 'no site title read');
    t += AGENT_FROM_TITLE_MS; titleCacheReset(); catAgentCacheReset();      // past 10 minutes
    assert.equal(await catAgentForTests(9), 702); assert.equal(reads, 2, 'read again after 10 minutes');
  } finally { if (!hadCaches) delete globalThis.caches; }
});

test('a stored title from the future is not trusted for the agent id', async () => {
  let reads = 0;
  globalThis.fetch = async u => { if (String(u).includes('/api/public/title')) { reads++; return Response.json({transfers: {agent: {erc8004Agent: 42}}}); } return new Response('{}', {status: 404}); };
  const kv = kvStub(); sharedKvForTests(kv);
  const t = 1_800_000_000_000; Date.now = () => t;
  kv.m.set('cache:title:11', JSON.stringify({at: t + 60_000, data: {transfers: {agent: {erc8004Agent: 99}}}}));
  assert.equal(await catAgentForTests(11), 42); assert.equal(reads, 1);
});

test('review-2 P3: a kept title with no agent id is not used; a just-turned-on Cat gets its id from a fresh read', async () => {
  let reads = 0;
  globalThis.fetch = async u => { if (String(u).includes('/api/public/title')) { reads++; return Response.json({transfers: {agent: {erc8004Agent: 31337}}}); } return new Response('{}', {status: 404}); };
  const kv = kvStub(); sharedKvForTests(kv);
  const t = 1_800_000_000_000; Date.now = () => t;
  kv.m.set('cache:title:12', JSON.stringify({at: t - 5 * 60_000, data: {transfers: {agent: {erc8004Agent: null}}}}));   // kept 5 min ago, before the Cat was turned on (past siteTitle's 2-min freshness)
  assert.equal(await catAgentForTests(12), 31337); assert.equal(reads, 1, 'a fresh title read');
});
