// A cold public read that misses its response deadline answers with the last complete observation (stale, with its age), not
// "pending" (demand 12-10, review-2's 35-set: a cold cat_legs read gave the chat and the lab nothing). The durable copy is the
// caller's (cat_legs keeps it in D1 under its live owner/epoch scope key); a copy that isn't live never carries payees.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readSnapshot} from './read-snapshot.mjs';
import {lastKnownStore, LEGS_LAST_KNOWN_MS} from './worker.mjs';

const cacheFixture = () => { const values = new Map(); return {values, match: async k => values.get(String(k))?.clone(), put: async (k, r) => { values.set(String(k), r.clone()); }}; };
const memStore = () => { const m = new Map(); return {m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }}; };
function d1() {
  const raw = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({bind: (...a) => stmt(sql, a), run: async () => raw.prepare(sql).run(...args), first: async () => raw.prepare(sql).get(...args) ?? null});
  return {raw, prepare: sql => stmt(sql)};
}
const slow = value => () => new Promise(r => setTimeout(() => r(value), 200));

test('cold and slow: the last complete copy answers as stale with its age, the live read goes on and refreshes it', async () => {
  let now = 1_800_000_000_000; const store = memStore(), tasks = [];
  await store.put('legs/2/scope-a', {value: {cat: 2, legs: ['old']}, at: now - 3600e3});
  const opts = {key: 'legs/2/scope-a', cache: cacheFixture(), clock: () => now, next: 'Retry.', waitUntil: t => tasks.push(t),
    read: slow({cat: 2, legs: ['new']}), lastKnown: store, lastKnownFor: 86_400e3, staleView: v => ({...v, view: 'stale'})};
  const r = await readSnapshot({...opts, deadline: Date.now() + 20});
  assert.equal(r.pending, undefined); assert.equal(r.freshness.status, 'stale'); assert.equal(r.freshness.ageSeconds, 3600);
  assert.deepEqual(r.legs, ['old']); assert.equal(r.view, 'stale', 'the stale view applies'); assert.equal(r.next, 'Retry.');
  await Promise.all(tasks);
  assert.deepEqual((await store.get('legs/2/scope-a')).value.legs, ['new'], 'the background read refreshed the durable copy');
  assert.equal((await store.get('legs/2/scope-a')).at, now);
});

test('no usable copy: pending as before (none, too old, out of scope, incomplete, or the store fails)', async () => {
  const now = 1_800_000_000_000, base = {cache: cacheFixture(), clock: () => now, next: 'Retry.', read: slow({cat: 2, legs: []}), lastKnownFor: 86_400e3};
  const cold = async extra => readSnapshot({key: 'k' + Math.random(), ...base, deadline: Date.now() + 20, ...extra});
  assert.equal((await cold({lastKnown: memStore()})).pending, true, 'nothing stored');
  const old = memStore(); old.get = async () => ({value: {cat: 2, legs: []}, at: now - 86_400e3 - 1});
  assert.equal((await cold({lastKnown: old})).pending, true, 'older than lastKnownFor');
  const other = memStore(); other.get = async () => ({value: {cat: 3, legs: []}, at: now - 1000});
  assert.equal((await cold({lastKnown: other, validate: v => v.cat === 2})).pending, true, 'fails the scope check');
  const part = memStore(); part.get = async () => ({value: {cat: 2, legs: null}, at: now - 1000});
  assert.equal((await cold({lastKnown: part, complete: v => Array.isArray(v.legs)})).pending, true, 'an incomplete copy');
  const broken = {get: async () => { throw Error('d1 down'); }, put: async () => { throw Error('d1 down'); }};
  assert.equal((await cold({lastKnown: broken})).pending, true, 'the store failing is only a miss');
  assert.equal((await cold({lastKnown: memStore(), lastKnownFor: 0})).pending, true, 'off unless asked for');
  // a 404 is still a 404
  await assert.rejects(readSnapshot({key: 'nf', ...base, lastKnown: memStore(), read: async () => { throw Object.assign(Error('no such Cat'), {status: 404}); }}), /no such Cat/);
});

test('only a complete live read is kept; a fast live read answers live', async () => {
  const now = 1_800_000_000_000, store = memStore();
  const live = await readSnapshot({key: 'legs/1/s', cache: cacheFixture(), clock: () => now, next: 'Retry.', read: async () => ({cat: 1, legs: ['a']}), lastKnown: store, lastKnownFor: 86_400e3});
  assert.equal(live.freshness.status, 'live'); assert.deepEqual((await store.get('legs/1/s')).value.legs, ['a']);
  await readSnapshot({key: 'legs/1/t', cache: cacheFixture(), clock: () => now, next: 'Retry.', read: async () => ({cat: 1, legs: null}),
    complete: v => Array.isArray(v.legs), lastKnown: store, lastKnownFor: 86_400e3});
  assert.equal(await store.get('legs/1/t'), null, 'an incomplete read is never the last-known copy');
});

test('the D1 store: one row a scope key, never overwritten by an older read, round-trips the value', async () => {
  // times inside the 3 days: a put prunes rows older than that on 2% of writes (fixes' run 12-10 4:5x AM: rows stamped at epoch
  // 1000-3000 ms were old, and a prune now and then took the row this test reads)
  const T = Date.now(), db = d1(), s = lastKnownStore(db);
  assert.equal(lastKnownStore(null), null); assert.equal(LEGS_LAST_KNOWN_MS, 3 * 86_400_000);
  assert.equal(await s.get('cat-legs/2/x'), null);
  await s.put('cat-legs/2/x', {value: {cat: 2, legs: [{network: 'base', payee: '0xabc'}]}, at: T - 2000});
  await s.put('cat-legs/2/x', {value: {cat: 2, legs: []}, at: T - 3000});
  assert.deepEqual(await s.get('cat-legs/2/x'), {value: {cat: 2, legs: [{network: 'base', payee: '0xabc'}]}, at: T - 2000});
  await s.put('cat-legs/2/x', {value: {cat: 2, legs: ['newer']}, at: T - 1000});
  assert.deepEqual((await s.get('cat-legs/2/x')).value.legs, ['newer']);
  assert.equal(await s.get('cat-legs/2/another-owner'), null, 'a sale is a new scope key: no copy');
  // the prune: a row past the 3 days goes, a recent one stays (random pinned so the test decides when it runs)
  const r = Math.random; Math.random = () => 0;
  try {
    await s.put('cat-legs/9/old', {value: {cat: 9, legs: []}, at: T - LEGS_LAST_KNOWN_MS - 60_000});
    await s.put('cat-legs/2/y', {value: {cat: 2, legs: []}, at: T});
  } finally { Math.random = r; }
  assert.equal(await s.get('cat-legs/9/old'), null, 'older than 3 days: pruned');
  assert.deepEqual((await s.get('cat-legs/2/x')).value.legs, ['newer'], 'inside the 3 days: kept');
});
