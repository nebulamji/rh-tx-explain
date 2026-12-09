// Fix lane 12-09 (send_check answered PENDING on every live read). The City's relay answers 429 with a retry-after when its
// share of the official node is spent ("rate limited (bulk read; retry shortly)"). batch() read that as a bad answer and
// rested the relay 30 s in the isolate, so every later try went to nodes that refuse Cloudflare. A busy relay is now asked
// again after its retry-after (within the read's deadline), never rested and never split. Plus the two Codex P2s on 7eaad50:
// an older read never replaces a newer verdict, and a verdict that lands during the wait is answered instead of PENDING.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setKeyed, keyedResting} from './read-proxy.mjs';
import {readChain, sendCheckFast} from './poison.mjs';

const RELAY = 'https://relay.test/t0ken-for-tests-only';
setKeyed({RPC_KEYED: RELAY});
const busy = (ra = '1') => new Response(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32005, message: 'rate limited (bulk read; retry shortly)'}}), {status: 429, headers: {'content-type': 'application/json', 'retry-after': ra}});
const answer = init => Response.json(JSON.parse(init.body).map(x => ({jsonrpc: '2.0', id: x.id, result: '0x10'})));
let seen = [];
const mock = relay => { seen = []; globalThis.fetch = async (u, init) => { seen.push(u === RELAY ? 'relay' : new URL(u).host);
  if (u === RELAY) return relay(init); return new Response('refused', {status: 503}); }; };
const relayCalls = () => seen.filter(x => x === 'relay').length;

test('a busy relay is asked again after its retry-after, within the read\'s deadline', async () => {
  let n = 0; mock(init => (++n === 1 ? busy('1') : answer(init)));
  const t0 = Date.now();
  assert.deepEqual(await readChain([['eth_blockNumber', []]], Date.now() + 10_000), ['0x10']);
  assert.equal(relayCalls(), 2, seen.join(','));
  assert.equal(seen[1], 'relay', 'the second ask goes to the relay again, not to a node that refuses Cloudflare');
  assert.ok(Date.now() - t0 >= 900, 'it waited the retry-after');
  assert.equal(keyedResting(RELAY), false);
});

test('a busy relay is never rested, even with no deadline left (other readers in the isolate keep it)', async () => {
  mock(() => busy('3'));
  await assert.rejects(readChain([['eth_blockNumber', []]], 0), /unavailable right now; nothing was charged/);
  assert.equal(keyedResting(RELAY), false);
  // and the next read asks the relay first
  mock(init => answer(init));
  assert.deepEqual(await readChain([['eth_blockNumber', []]]), ['0x10']);
  assert.deepEqual(seen, ['relay']);
});

test('a busy relay never splits a batch (a split only sends it more requests)', async () => {
  mock(() => busy('1'));
  await assert.rejects(readChain(Array.from({length: 8}, () => ['eth_blockNumber', []]), 0), /nothing was charged/);
  assert.ok(seen.length <= 3, `${seen.length} requests: ${seen.join(',')}`);
});

test('a long retry-after (the daily cap) is an outage: the relay rests as before', async () => {
  mock(() => busy('3600'));
  await assert.rejects(readChain([['eth_blockNumber', []]], Date.now() + 10_000), /nothing was charged/);
  assert.equal(keyedResting(RELAY), true);
  assert.equal(relayCalls(), 1, 'never waited an hour inside a read');
  setKeyed({RPC_KEYED: ''}); setKeyed({RPC_KEYED: RELAY});   // a fresh relay list clears the rest for the next tests
});

test('with a second keyed node, a busy relay hands the next try to it at once (no wait)', async () => {
  const SECOND = 'https://second.test/k3y-for-tests-only';
  setKeyed({RPC_KEYED: RELAY + ',' + SECOND});
  try {
    seen = []; globalThis.fetch = async (u, init) => { seen.push(u === RELAY ? 'relay' : u === SECOND ? 'second' : new URL(u).host);
      return u === RELAY ? busy('3') : u === SECOND ? answer(init) : new Response('refused', {status: 503}); };
    const t0 = Date.now();
    assert.deepEqual(await readChain([['eth_blockNumber', []]], Date.now() + 10_000), ['0x10']);
    assert.deepEqual(seen, ['relay', 'second']);
    assert.ok(Date.now() - t0 < 2000, 'no retry-after wait');
    assert.equal(keyedResting(RELAY), false);
  } finally { setKeyed({RPC_KEYED: RELAY}); }
});

const addr = n => '0x' + n.toString(16).padStart(40, '0');
let next = 0xb05e00;
const pair = () => [addr(next++), addr(next++)];
const at = (from, to, verdict, toBlock) => ({chainId: 4663, from, to, verdict, payeeWindow: {toBlock}});

test('Codex P2 (7eaad50): an older read that finishes last never replaces a newer BLOCKED, and answers with it', async () => {
  const [from, to] = pair();
  let finishOld; const old = sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: () => new Promise(r => { finishOld = r; })});
  const fresh = await sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: async () => at(from, to, 'BLOCKED', 200)});
  assert.equal(fresh.verdict, 'BLOCKED');
  finishOld(at(from, to, 'UNKNOWN', 100));
  assert.equal((await old).verdict, 'BLOCKED', 'the older request answers with the newer verdict');
  const later = await sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: () => { throw new Error('memo should answer'); }});
  assert.equal(later.verdict, 'BLOCKED');
});

test('Codex P2 (7eaad50): a verdict that lands during the wait is answered instead of PENDING', async () => {
  const [from, to] = pair();
  const first = sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: async () => { await new Promise(r => setTimeout(r, 10)); return at(from, to, 'REVIEW', 300); }});
  const retry = sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 40, check: () => new Promise(() => {})});
  assert.equal((await first).verdict, 'REVIEW');
  assert.equal((await retry).verdict, 'REVIEW');
});

test('a newer read that finishes last replaces the older answer', async () => {
  const [from, to] = pair();
  let finishNew; const newer = sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: () => new Promise(r => { finishNew = r; })});
  const older = await sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: async () => at(from, to, 'UNKNOWN', 100)});
  assert.equal(older.verdict, 'UNKNOWN');
  finishNew(at(from, to, 'BLOCKED', 200));
  assert.equal((await newer).verdict, 'BLOCKED');
  const later = await sendCheckFast(from, to, {owner: {}, cache: null, budgetMs: 1000, check: () => { throw new Error('memo should answer'); }});
  assert.equal(later.verdict, 'BLOCKED');
});

test('the Cache API write keeps the newer head too', async () => {
  const [from, to] = pair(), store = new Map();
  const cache = {match: async k => (store.has(k.url) ? new Response(store.get(k.url)) : undefined), put: async (k, r) => { store.set(k.url, await r.text()); }};
  let finishOld; const old = sendCheckFast(from, to, {owner: {}, cache, budgetMs: 1000, check: () => new Promise(r => { finishOld = r; })});
  await sendCheckFast(from, to, {owner: {}, cache, budgetMs: 1000, check: async () => at(from, to, 'BLOCKED', 200)});
  finishOld(at(from, to, 'UNKNOWN', 100)); await old;
  assert.equal(JSON.parse([...store.values()][0]).verdict, 'BLOCKED');
});
