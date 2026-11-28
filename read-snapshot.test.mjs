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
    if (String(input).includes('/api/public/chops')) return Response.json({cat: 321, underCurrentOwner: {chops: 12}});
    return Response.json({books: {v3: {caughtUp: true}}, readAt, cats: [{cat: 321, underCurrentOwner: {chops: 21}, thisSeasonUnderCurrentOwner: {chops: 7}}]});
  };
  try {
    assert.equal((await mcp('cat_calls', {cat: 321})).structuredContent.freshness.status, 'live');
    const t0 = Date.now();
    const warm = (await mcp('cat_calls', {cat: 321})).structuredContent;
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(warm.freshness.status, 'cached');
    assert.equal(warm.allBooks.readAt, readAt);
    assert.equal(warm.underCurrentOwner, undefined);
    assert.equal(warm.underOwnerAtObservation.chops, 12);
    assert.equal(warm.allBooks.underCurrentOwner, undefined);
    assert.equal(warm.allBooks.underOwnerAtObservation.chops, 21);
    assert.equal(warm.allBooks.thisSeasonUnderOwnerAtObservation.chops, 7);
    assert.equal(requestCount, 2);
  } finally { globalThis.fetch = save; globalThis.caches = priorCache; }
});

test('mode snapshots use the resolver controller and bytes32 fingerprint, never a numeric NFT epoch', async () => {
  const save = globalThis.fetch, priorCache = globalThis.caches, cache = cacheFixture();
  globalThis.caches = {default: cache};
  const controller = '0x' + '3a'.repeat(20), fingerprint = '0x' + '4b'.repeat(32);
  const nftHolder = '0x' + '6d'.repeat(20);
  const key = 'https://njc-public-snapshot.cache/v1/cat-mode/1/' + controller + '/' + fingerprint + '/' + nftHolder + '/7';
  const snapshot = {cat: 1, now: {mode: 'manual', holder: controller, epoch: fingerprint},
    readCoverage: {enrollments: true, schedules: true, budget: true, spend: true}};
  await cache.put(key, Response.json({value: snapshot, at: Date.now()}));
  globalThis.fetch = async (url, init) => {
    const requests = JSON.parse(init.body);
    const result = '0x' + controller.slice(2).padStart(64, '0') + fingerprint.slice(2) + '0'.repeat(63) + '1' + '0'.repeat(63) + '1';
    return Response.json(requests.map((request, index) => ({jsonrpc: '2.0', id: request.id,
      result: requests.length === 1 ? result : '0x' + (index === 0 ? nftHolder.slice(2) : '7').padStart(64, '0')})));
  };
  try {
    const result = (await mcp('cat_mode', {cat: 1})).structuredContent;
    assert.equal(result.freshness.status, 'cached');
    assert.equal(result.now.epoch, fingerprint);
  } finally { globalThis.fetch = save; globalThis.caches = priorCache; }
});

test('warm payout reads require the current owner, epoch and primary binding rows', async () => {
  const save = globalThis.fetch, priorCache = globalThis.caches, cache = cacheFixture();
  globalThis.caches = {default: cache};
  const {keccak_256} = await import('@noble/hashes/sha3');
  const owner = '0x' + '5c'.repeat(20), payee = '0x' + '6d'.repeat(20);
  const emptyHash = [...keccak_256(new TextEncoder().encode('[]'))].map(x => x.toString(16).padStart(2, '0')).join('');
  const key = 'https://njc-public-snapshot.cache/v1/cat-legs/411/' + owner + '/7/' + emptyHash;
  await cache.put(key, Response.json({at: Date.now(), value: {
    cat: 411, holder: owner, ownershipEpoch: '7', legs: [{network: 'rh', payee}],
  }}));
  let primary = 0, count = 0;
  const db = {withSession(scope) {
    assert.equal(scope, 'first-primary'); primary++;
    return {prepare: () => ({bind: () => ({all: async () => ({results: []})})})};
  }};
  globalThis.fetch = async (url, init) => {
    count++;
    const requests = JSON.parse(init.body);
    return Response.json(requests.map(request => ({jsonrpc: '2.0', id: request.id,
      result: '0x' + (request.params[0].data.startsWith('0x6352211e') ? owner.slice(2) : '7').padStart(64, '0')})));
  };
  try {
    const start = Date.now(), result = (await mcp('cat_legs', {cat: 411}, {QDB: db})).structuredContent;
    assert.ok(Date.now() - start < 3000);
    assert.equal(result.freshness.status, 'cached');
    assert.equal(result.legs[0].payee, null);
    assert.match(result.next, /live payee/);
    assert.equal(primary, 1);
    assert.equal(count, 1);
  } finally { globalThis.fetch = save; globalThis.caches = priorCache; }
});

test('a partial Call Book result can be retained for retries with its incomplete stamp', async () => {
  const cache = cacheFixture();
  const opts = {key: 'fixture/incomplete', cache, next: 'Retry the archive read.', retainIncompleteFor: 20_000,
    read: async () => ({callBook: 'verified', records: []}), complete: value => !!value.allBooks};
  assert.equal((await readSnapshot(opts)).freshness.status, 'incomplete');
  const repeat = await readSnapshot({...opts, read: () => assert.fail('incomplete observation can be reused')});
  assert.equal(repeat.freshness.status, 'incomplete');
  assert.deepEqual(repeat.records, []);
  assert.match(repeat.next, /archive/);
});

test('mode refresh refuses to publish if the controller changes during the read', async () => {
  const savedFetch = globalThis.fetch, savedCaches = globalThis.caches, cache = cacheFixture();
  globalThis.caches = {default: cache};
  const cat = 283, holder = '0x' + '3a'.repeat(20), epoch = '0x' + '4b'.repeat(32);
  const nextEpoch = '0x' + '5c'.repeat(32);
  let controls = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/city/modes')) return Response.json({holder, epoch, modes: {work: []}});
    if (String(url).includes('/api/city/cats')) return Response.json({cats: []});
    const requests = JSON.parse(init.body);
    const fingerprint = requests.length === 1 && ++controls === 1 ? epoch : nextEpoch;
    const result = '0x' + holder.slice(2).padStart(64, '0') + fingerprint.slice(2) + '0'.repeat(63) + '1' + '0'.repeat(63) + '1';
    return Response.json(requests.map((request, index) => ({jsonrpc: '2.0', id: request.id,
      result: requests.length === 1 ? result : '0x' + (index === 0 ? holder.slice(2) : '7').padStart(64, '0')})));
  };
  try {
    const db = {prepare: () => ({bind() { return this; }, run: async () => ({}), first: async () => null, all: async () => ({results: []})})};
    const result = (await mcp('cat_mode', {cat}, {QDB: db})).structuredContent;
    assert.equal(result.pending, true);
    assert.equal(result.now, undefined);
    assert.equal(await cache.match(`https://njc-public-snapshot.cache/v1/cat-mode/${cat}/${holder}/${epoch}/${holder}/7`), undefined);
    assert.ok(controls >= 2);
  } finally { globalThis.fetch = savedFetch; globalThis.caches = savedCaches; }
});

test('out-of-range REST leg IDs are rejected without an RPC', async () => {
  const savedFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw Error('unexpected RPC'); };
  try {
    const response = await worker.fetch(new Request('https://fixture.example/cat/5679/legs'), {}, {});
    assert.equal(response.status, 400);
    assert.equal(attempts, 0);
  } finally { globalThis.fetch = savedFetch; }
});

test('a canceled leg RPC aborts the in-flight fetch without retrying a mirror', async () => {
  const {evmRpc} = await import('./chains.mjs');
  const controller = new AbortController();
  let attempts = 0;
  const fetcher = async (_, {signal}) => {
    attempts++;
    controller.abort();
    signal.throwIfAborted();
  };
  await assert.rejects(evmRpc('rh', [['eth_blockNumber', []]], fetcher, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(attempts, 1);
});

test('an archive still catching up is retained only as an incomplete Call Book observation', async () => {
  const savedFetch = globalThis.fetch, savedCaches = globalThis.caches;
  globalThis.caches = {default: cacheFixture()};
  globalThis.fetch = async input => String(input).includes('/api/public/chops')
    ? Response.json({cat: 322})
    : Response.json({books: {v3: {caughtUp: false}}, cats: [{cat: 322}], indexing: {readUpTo: 2, of: 3}});
  try {
    const first = (await mcp('cat_calls', {cat: 322})).structuredContent;
    assert.equal(first.freshness.status, 'incomplete');
    assert.equal(first.allBooks.indexing.readUpTo, 2);
    const repeat = (await mcp('cat_calls', {cat: 322})).structuredContent;
    assert.equal(repeat.freshness.status, 'incomplete');
  } finally { globalThis.fetch = savedFetch; globalThis.caches = savedCaches; }
});
