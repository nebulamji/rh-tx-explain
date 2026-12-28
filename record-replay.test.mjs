// P0 reliability §5 (12-28, fast-record): box relay calls on a replay of a realistic /cat/N/record mix: 50 reads over 20
// Cats (Cat #1 and a few others often, a tail once or twice), spread over 10 and over 30 minutes, sent at random to three
// isolates (each its own copy of the worker module, so its own in-isolate caches) that share one KV. The chain, the site
// and D1 are faked and answer at once; every call sent to the keyed relay (RPC_KEYED) is counted, and so is every site
// title fetch. Two worlds:
// - today: no read is whole (live, 12-28: income, the wallet search or the title's agent part unread on every read, and no
//   last whole copy for Cats #1 or #22), so nothing can be answered from a kept copy;
// - seeded: one whole copy per Cat, a minute old at the first read (as a budgeted read or an earlier whole read leaves it).
//   The faked chain never makes a whole record (its receipt book reads partial), so refreshes do not renew the copies: a
//   conservative count, since a real whole refresh would keep the copies young and start fewer refreshes.
// With BASE_WORKER=<dir of an origin/main export>, the same replay runs through that tree too, for the saving. The clock is
// virtual (Date is replaced for the replay).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const RELAY = 'https://relay.test/k', OWNER = '0x' + 'ab'.repeat(20), w = h => '0x' + String(h).replace(/^0x/, '').padStart(64, '0');
const CATS = [1, 22, 3, 45, 123, 214, 2, 589, 77, 12, 300, 41, 9, 150, 512, 88, 640, 7, 233, 19];
const WEIGHT = [12, 6, 4, 4, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
let seed = 20261228; const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const mix = spanMin => CATS.flatMap((c, i) => Array.from({length: WEIGHT[i]}, () => c)).map(c => ({cat: c, t: Math.floor(rand() * spanMin * 60_000), iso: Math.floor(rand() * 3)})).sort((a, b) => a.t - b.t);

const RealDate = Date;
async function replay(dir, reads, seeded) {
  let clock = RealDate.parse('2026-12-28T21:00:00Z');
  const t0 = clock, whole = true;
  class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } }
  const realFetch = globalThis.fetch, hadCaches = 'caches' in globalThis, c = {relay: 0, titles: 0};
  globalThis.Date = FakeDate;
  if (!hadCaches) globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};   // workers.dev: the edge cache keeps nothing
  globalThis.fetch = async (u, o) => {
    const url = String(u?.url ?? u);
    if (url.includes('/api/public/title')) { c.titles++; return Response.json({cat: 1, observedAt: new FakeDate().toISOString(), transfers: {agent: null}, unread: []}); }
    if (url.includes('/api/jobs/receipts')) return whole ? Response.json({receipts: [], audits: []}) : new Response('busy', {status: 503});
    const b = String(o?.body || '');
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('{}', {status: 404});
    const j = JSON.parse(b), qs = Array.isArray(j) ? j : [j];
    if (url.startsWith(RELAY)) c.relay += qs.length;
    const one = q => { const d = q.params?.[0]?.data || '';
      return {jsonrpc: '2.0', id: q.id, result: q.method === 'eth_blockNumber' ? '0x10' : q.method === 'eth_getLogs' ? [] : d.startsWith('0x6352211e') ? w(OWNER) : d.startsWith('0x957b389a') ? w('7')
        : d.startsWith('0x246a0021') ? w('c4'.repeat(20)) : '0x' + '0'.repeat(63) + '1'}; };
    return Response.json(Array.isArray(j) ? qs.map(one) : one(j));
  };
  const m = new Map();
  if (seeded) for (const n of CATS) { const at = new RealDate(t0 - 60_000).toISOString();
    m.set('record:lastgood:v1:' + n, JSON.stringify({owner: OWNER, epoch: '7', at, value: {schema: 'njc-cat-record/v1', cat: n, observedAt: at, paidWork: {rows: 1}}})); }
  const kv = {get: async (k, o) => { const v = m.get(k); if (v == null) return null; return (o === 'json' || o?.type === 'json') ? JSON.parse(v) : v; }, put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }};
  const QDB = {prepare: () => { const st = {bind: () => st, all: async () => ({results: []}), first: async () => null, run: async () => ({success: true})}; return st; }};
  const env = {USAGE: kv, QDB, RPC_KEYED: RELAY};
  try {
    const isolates = await Promise.all([0, 1, 2].map(i => import(pathToFileURL(path.join(dir, 'worker.mjs')).href + `?replay=${seeded}-${i}-${Math.random()}`)));
    const served = {swr: 0, live: 0, slow: 0};
    for (const r of reads) {
      clock = RealDate.parse('2026-12-28T21:00:00Z') + r.t;
      const kept = [], t0 = performance.now();
      const res = await isolates[r.iso].default.fetch(new Request(`https://example.com/cat/${r.cat}/record`), env, {waitUntil: p => kept.push(p)});
      const j = await res.json(), ms = performance.now() - t0; await Promise.allSettled(kept);
      if (j.lastGood?.refreshing !== undefined) served.swr++; else served.live++;
      if (ms > 3000) served.slow++;
    }
    return {...c, served, kept: [...m.keys()].filter(k => k.startsWith('record:lastgood:v1:')).length - (seeded ? CATS.length : 0)};
  } finally { globalThis.fetch = realFetch; globalThis.Date = RealDate; if (!hadCaches) delete globalThis.caches; }
}

test('relay calls on a replay of 50 record reads over 20 Cats (this tree, and origin/main when BASE_WORKER is set)', {timeout: 600_000}, async () => {
  const here = path.dirname(new URL(import.meta.url).pathname), base = process.env.BASE_WORKER ? path.resolve(process.env.BASE_WORKER) : null;
  for (const spanMin of [30, 10]) {
    const reads = mix(spanMin);
    assert.equal(reads.length, 50); assert.equal(new Set(reads.map(r => r.cat)).size, 20);
    for (const seeded of [false, true]) {
      const mine = await replay(here, reads, seeded), old = base ? await replay(base, reads, seeded) : null;
      console.log(`record replay, 50 reads / 20 Cats / ${spanMin} min, ${seeded ? 'a whole copy per Cat at the start' : 'today: no whole copy'}: this tree ${mine.relay} relay calls, ${mine.titles} site title fetches, ` +
        `${mine.served.swr} answered from the kept copy, ${mine.served.live} live, ${mine.served.slow} over 3 s` +
        (old ? `; origin/main ${old.relay} relay calls, ${old.titles} site title fetches; saved ${old.relay - mine.relay} relay calls, ${old.titles - mine.titles} title fetches` : ''));
      assert.equal(mine.kept, 0, 'a record that is not whole is never kept');
      if (seeded) assert.ok(mine.served.swr > 0, 'whole copies answer'); else assert.equal(mine.served.swr, 0);
      // today: not one relay call more than origin/main. Seeded: each answer from a kept copy first reads the owner and epoch
      // live (2 calls, the same-hands check); it is reported, and bounded at 2 per such answer.
      if (old && !seeded) assert.equal(mine.relay, old.relay, 'today: no extra relay calls');
      if (old && seeded) assert.ok(mine.relay <= old.relay + 2 * mine.served.swr, 'at most 2 more calls per answer from a kept copy');
    }
  }
});
