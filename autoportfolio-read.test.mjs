import test from 'node:test';
import assert from 'node:assert/strict';
import {paperRecord, paperEvents, paperRow, PAPER_LABEL} from './autoportfolio-read.mjs';
import {ChartsLive} from './charts-live.mjs';

const H = n => n.toString(16).padStart(64, '0'), COIN = '0x' + 'c0'.repeat(20);
const fill = (i, cat = 4) => ({cat, at: new Date(Date.UTC(2026, 11, 1, 12) + i * 60_000).toISOString(), paper: true, kind: 'paper-fill', intent: {side: 'buy', token: COIN, reason: 'entry: 5-minute and 1-hour moves up, buyers ahead'}, fill: {side: 'buy', token: COIN, usdg: 5}, hash: H(i + 1), prev: H(i)});
const refusal = {cat: 4, at: '2026-12-01T09:00:00.000Z', paper: true, kind: 'refused', why: 'thin pool (900 USD, floor 20000)', hash: H(99), prev: null};
const kv = v => ({get: async k => v[k] ?? null});

test('the Cat record shows the paper book and the latest receipts, newest first, each with its reason; nothing else gets through', async () => {
  const env = {USAGE: kv({'autoportfolio:cat:4': {cat: 4, paper: true, book: {positions: {[COIN]: {amount: 4.9, cost: 5}, 'not-an-address': {amount: 1}}, realizedUsdg: 0.2}, receipts: [refusal, fill(1), fill(2)]}})};
  const r = await paperRecord(env, 4);
  assert.equal(r.paper, true); assert.equal(r.label, PAPER_LABEL);
  assert.deepEqual(Object.keys(r.positions), [COIN]);
  assert.deepEqual(r.recent.map(x => x.kind), ['paper-fill', 'paper-fill', 'refused']);
  assert.match(r.recent[2].why, /thin pool/);
  assert.equal(await paperRecord(env, 5), null, 'another Cat\'s key is never shown');
  assert.equal(await paperRecord({USAGE: kv({'autoportfolio:cat:4': {cat: 4, paper: false}})}, 4), null, 'only paper records');
  assert.equal(paperRow({kind: 'paper-fill', fill: {token: 'javascript:alert(1)', usdg: 'x'}}).token, null);
  const sold = {USAGE: kv({'autoportfolio:cat:4': {cat: 4, paper: true, book: {epoch: '0xbb', positions: {}}, receipts: [{...fill(1), epoch: '0xaa'}, {...refusal, hash: H(50)}, {...fill(2), epoch: '0xbb'}]}})};
  assert.deepEqual((await paperRecord(sold, 4)).recent.map(x => x.hash), [H(3), H(50)], 'after a sale the buyer never sees the last holder\'s trades');
});

test('the City feed lists paper fills only, newest first; /charts/paper serves it with a clamped limit; viewers get each new fill once, never old ones after a restart', async () => {
  const feed = {paper: true, events: [fill(1), refusal, fill(2)]};
  const env = {USAGE: kv({'autoportfolio:events': feed})};
  const e = await paperEvents(env);
  assert.deepEqual(e.items.map(x => x.hash), [H(3), H(2)]);
  assert.equal((await paperEvents(env, -5)).items.length, 2, 'a negative limit is the default page, never slice(5)');
  assert.equal((await paperEvents(env, 1)).items.length, 1);
  const store = new Map();
  const storage = {get: async k => (Array.isArray(k) ? new Map() : store.get(k)), put: async (k, v) => { if (typeof k === 'string') store.set(k, structuredClone(v)); }, getAlarm: async () => 1, setAlarm: async () => {}};
  let clock = Date.UTC(2026, 11, 1, 12, 10);
  const make = () => new ChartsLive({storage, blockConcurrencyWhile: f => f()}, env, {fetchImpl: async () => Response.json([]), now: () => clock});
  let doo = make(); await doo.ready;
  const j = await (await doo.fetch(new Request('https://x.test/charts/paper?limit=-5'))).json();
  assert.equal(j.items.length, 2); assert.equal(j.label, PAPER_LABEL);
  const sent = [], watch = d => d.sockets.set({send: m => sent.push(JSON.parse(m))}, {pools: new Set(), cats: new Set(), trending: false, calls: false, paper: true});
  const tick = async d => { d.lastTrend = 0; d.lastPaper = 0; await d.pushPeriodic(); await new Promise(r => setTimeout(r, 10)); };
  watch(doo); await tick(doo);
  assert.equal(sent.length, 0, 'the first read only records where the feed is: old fills are not news');
  feed.events.push(fill(3), fill(4));
  await tick(doo);
  assert.deepEqual(sent.filter(x => x.type === 'paper').map(x => x.hash), [H(4), H(5)], 'new fills, oldest first');
  await tick(doo);
  assert.equal(sent.length, 2, 'no repeats');
  doo = make(); await doo.ready; watch(doo); await tick(doo);   // a restarted object reads the mark from storage
  assert.equal(sent.length, 2, 'a restart replays nothing');
  feed.events.push(fill(5)); await tick(doo);
  assert.deepEqual(sent.map(x => x.hash), [H(4), H(5), H(6)]);
  clock += 60 * 60_000; feed.events.push(fill(6)); await tick(doo);   // nobody was told for an hour: never pushed as live
  assert.equal(sent.length, 3, 'a fill more than 10 minutes old is not news');
  // an empty feed at first is a mark too: the first fills after it are pushed
  const store2 = new Map(), st2 = {...storage, get: async k => (Array.isArray(k) ? new Map() : store2.get(k)), put: async (k, v) => { if (typeof k === 'string') store2.set(k, structuredClone(v)); }};
  const empty = {paper: true, events: []}, env2 = {USAGE: kv({'autoportfolio:events': empty})};
  const d2 = new ChartsLive({storage: st2, blockConcurrencyWhile: f => f()}, env2, {fetchImpl: async () => Response.json([]), now: () => clock}); await d2.ready;
  const sent2 = []; d2.sockets.set({send: m => sent2.push(JSON.parse(m))}, {pools: new Set(), cats: new Set(), trending: false, calls: false, paper: true});
  await tick(d2); empty.events.push({...fill(1), at: new Date(clock - 60_000).toISOString()}); await tick(d2);
  assert.equal(sent2.length, 1, 'the City\'s first paper fill reaches live viewers');
});
