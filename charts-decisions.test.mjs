// ChartsLive's half of "Watch your Cat trade, live" (KB 12:22 AM ET 12-02): a Cat's decisions from KV to the viewers who
// asked for them, and GET /charts/cat/<n>/decisions. Rows are checked by cat-decisions.mjs (its own tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import {ChartsLive} from './charts-live.mjs';

const T0 = Date.UTC(2026, 11, 2, 5, 30);
const ev = (seq, o = {}) => ({schema: 'njc-cat-decision/v1', cat: 4, ts: Math.floor(T0 / 1000) - 30 + seq, seq, action: 'hold',
  market: {chain: 'robinhood', pool: '0x' + 'ab'.repeat(32), base: 'QHOOKS', quote: 'WETH'}, reason: 'waiting ' + seq,
  levels: {ma: [{len: 20, value: 1.5}], support: 1, resistance: 2, stopLoss: 0.9, takeProfit: 2.4}, thesisId: 't-1', receipt: null, paper: true, ...o});

function make({on = true} = {}) {
  const kv = new Map(), store = new Map(), reads = [];
  const storage = {get: async k => store.get(k), put: async o => { for (const [k, v] of Object.entries(o)) store.set(k, v); }, getAlarm: async () => null, setAlarm: async () => {}};
  const env = {USAGE: {get: async (k, t) => { reads.push(k); return kv.get(k) ?? null; }}, ...(on ? {CAT_DECISIONS: 'on'} : {})};
  let now = T0;
  const doo = new ChartsLive({storage, blockConcurrencyWhile: f => f()}, env, {fetchImpl: async () => { throw new Error('no network in this test'); }, now: () => now});
  const viewer = sub => { const ws = {sent: [], send(m) { this.sent.push(JSON.parse(m)); }}; doo.sockets.set(ws, {ip: '1.2.3.4', pools: new Set(), cats: new Set(), trending: false, calls: false, paper: false, decisions: false, ...sub}); return ws; };
  return {doo, kv, reads, viewer, tick: ms => { now += ms; }, at: () => now};
}

test('GET /charts/cat/<n>/decisions: dark until on; public rows only; pages by since', async () => {
  const off = make({on: false});
  assert.equal((await off.doo.fetch(new Request('https://x.test/charts/cat/4/decisions'))).status, 404);
  const h = make();
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3)]});
  const r = await (await h.doo.fetch(new Request('https://x.test/charts/cat/4/decisions'))).json();
  assert.equal(r.cat, 4); assert.deepEqual(r.items.map(x => x.seq), [1, 2, 3]); assert.equal(r.next, 3);
  assert.equal(JSON.stringify(r).includes('stopLoss') || JSON.stringify(r).includes('takeProfit'), false, 'never public (shell 12:24)');
  const p = await (await h.doo.fetch(new Request('https://x.test/charts/cat/4/decisions?since=1&limit=1'))).json();
  assert.deepEqual(p.items.map(x => x.seq), [2]); assert.equal(p.next, 2);
  for (const bad of ['0', '5679', '9999']) assert.equal((await h.doo.fetch(new Request(`https://x.test/charts/cat/${bad}/decisions`))).status, 400, bad);
  assert.deepEqual((await (await h.doo.fetch(new Request('https://x.test/charts/cat/7/decisions'))).json()).items, [], 'a Cat with no log: empty');
});

test('the socket: an opening snapshot, then each new decision once, only to viewers who asked for that Cat\'s decisions', async () => {
  const h = make();
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2)]});
  const asked = h.viewer({cats: new Set([4]), decisions: true}), cardOnly = h.viewer({cats: new Set([4])}), other = h.viewer({cats: new Set([5]), decisions: true});
  const said = [];
  await h.doo.decisionSnapshots(h.doo.sockets.get(asked), m => said.push(m));
  assert.deepEqual(said.map(m => [m.type, m.cat, m.items.map(x => x.seq)]), [['decisions', 4, [1, 2]]]);
  await h.doo.decisionSnapshots(h.doo.sockets.get(asked), m => said.push(m)); assert.equal(said.length, 1, 'once per Cat per socket');
  // a new row lands between the snapshot and the first push: it still goes out
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3, {action: 'buy', amountIn: '0.002 WETH', receipt: {tradeTx: '0x' + 'cd'.repeat(32)}})]});
  h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(asked.sent.map(m => [m.type, m.seq, m.action]), [['decision', 3, 'buy']]);
  assert.equal(asked.sent[0].amountIn, '0.002 WETH'); assert.equal('stopLoss' in asked.sent[0].levels, false);
  assert.deepEqual(cardOnly.sent, [], 'a Cat card that did not ask gets no decisions'); assert.deepEqual(other.sent, []);
  // within 15 s nothing is read again; then nothing new, nothing sent
  const n = h.reads.length; h.doo.pushDecisions(); assert.equal(h.reads.length, n, '15 s between reads');
  h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop; assert.equal(asked.sent.length, 1, 'each decision once');
  // a stale read (an older log) never moves the mark back, so nothing is sent twice
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2)]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3)]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.equal(asked.sent.length, 1, 'seq 3 is not news a second time');
  // a row more than 10 minutes old is not pushed as live (it is in the next snapshot and the HTTP read)
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3), ev(4, {ts: Math.floor(h.at() / 1000) - 11 * 60})]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.equal(asked.sent.length, 1);
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3), ev(4), ev(5, {ts: Math.floor(h.at() / 1000)})]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(asked.sent.map(m => m.seq), [3, 5]);
});

test('the socket: no reads while dark or while nobody asked; a cold object starts at the log\'s end', async () => {
  const off = make({on: false}); off.kv.set('cat:decisions:4', {events: [ev(1)]});
  const v = off.viewer({cats: new Set([4]), decisions: true});
  off.doo.pushDecisions(); assert.equal(off.reads.length, 0); assert.deepEqual(v.sent, []);
  const h = make(); h.kv.set('cat:decisions:4', {events: [ev(1), ev(2)]});
  h.viewer({cats: new Set([4])}); h.doo.pushDecisions(); assert.equal(h.reads.length, 0, 'nobody asked for decisions');
  const w = h.viewer({cats: new Set([4]), decisions: true});
  h.doo.pushDecisions(); await h.doo.decLoop; assert.deepEqual(w.sent, [], 'the first read only marks where the log is');
  h.kv.set('cat:decisions:4', {events: [ev(1), ev(2), ev(3)]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(w.sent.map(m => m.seq), [3]);
});

test('shell 12:35: a live buy at its mark is not pushed; it is pushed once its trade lands', async () => {
  const h = make(); h.kv.set('cat:decisions:4', {events: [ev(1)]});
  const w = h.viewer({cats: new Set([4]), decisions: true});
  await h.doo.decisionSnapshots(h.doo.sockets.get(w), () => {});
  const buy = r => ev(2, {action: 'buy', paper: false, amountIn: '0.002 WETH', receipt: r});
  h.kv.set('cat:decisions:4', {events: [ev(1), buy({markTx: '0x' + 'ef'.repeat(32)})]}); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(w.sent, [], 'marked, not traded: held back');
  assert.deepEqual((await (await h.doo.fetch(new Request('https://x.test/charts/cat/4/decisions'))).json()).items.map(x => x.seq), [1], 'nor served');
  h.kv.set('cat:decisions:4', {events: [ev(1), buy({markTx: '0x' + 'ef'.repeat(32), tradeTx: '0x' + 'cd'.repeat(32)})]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(w.sent.map(m => [m.seq, m.action, m.receipt.tradeTx.slice(0, 6)]), [[2, 'buy', '0xcdcd']]);
  // review-2 12:41: a stop exit the same way
  const stop = r => ev(3, {action: 'stop', paper: false, reason: 'price fell through my stop', receipt: r});
  h.kv.set('cat:decisions:4', {events: [ev(1), buy({tradeTx: '0x' + 'cd'.repeat(32)}), stop(null)]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.equal(w.sent.length, 1, 'an exit not yet landed is not pushed');
  h.kv.set('cat:decisions:4', {events: [ev(1), buy({tradeTx: '0x' + 'cd'.repeat(32)}), stop({tradeTx: '0x' + 'ab'.repeat(32)})]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(w.sent.map(m => m.action), ['buy', 'stop']);
});

for (const action of ['stop', 'target']) test(`a live ${action} exit is held until its trade lands, then pushed and served once (shell 12:43)`, async () => {
  const h = make(); h.kv.set('cat:decisions:4', {events: [ev(1)]});
  const w = h.viewer({cats: new Set([4]), decisions: true});
  await h.doo.decisionSnapshots(h.doo.sockets.get(w), () => {});
  const row = r => ev(2, {action, paper: false, amountIn: '19,400 QHOOKS', receipt: r});
  const served = async () => (await (await h.doo.fetch(new Request('https://x.test/charts/cat/4/decisions'))).json()).items.map(x => [x.seq, x.action]);
  for (const r of [null, {markTx: '0x' + 'ef'.repeat(32)}]) {
    h.kv.set('cat:decisions:4', {events: [ev(1), row(r)]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
    assert.deepEqual(w.sent, [], `${action} with ${JSON.stringify(r)}: not pushed`); assert.deepEqual(await served(), [[1, 'hold']], 'nor served');
  }
  h.kv.set('cat:decisions:4', {events: [ev(1), row({markTx: '0x' + 'ef'.repeat(32), tradeTx: '0x' + 'cd'.repeat(32)})]}); h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.deepEqual(w.sent.map(m => [m.seq, m.action, m.amountIn, m.receipt.tradeTx.slice(0, 6)]), [[2, action, '19,400 QHOOKS', '0xcdcd']]);
  assert.deepEqual(await served(), [[1, 'hold'], [2, action]]);
  h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop; assert.equal(w.sent.length, 1, 'once');
});

test('at most 20 Cats a round, rotating, so every watched Cat is read', async () => {
  const h = make();
  for (let i = 0; i < 5; i++) h.viewer({cats: new Set([1, 2, 3, 4, 5].map(c => c + i * 5)), decisions: true});   // 25 Cats
  h.doo.pushDecisions(); await h.doo.decLoop; assert.equal(h.reads.length, 20);
  h.tick(15_000); h.doo.pushDecisions(); await h.doo.decLoop;
  assert.equal(new Set(h.reads).size, 25, 'the second round reaches the other five');
});
