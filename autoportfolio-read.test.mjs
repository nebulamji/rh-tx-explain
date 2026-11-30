import test from 'node:test';
import assert from 'node:assert/strict';
import {paperRecord, paperEvents, paperRow, PAPER_LABEL} from './autoportfolio-read.mjs';
import {ChartsLive} from './charts-live.mjs';

const H = n => n.toString(16).padStart(64, '0'), COIN = '0x' + 'c0'.repeat(20);
const fill = (i, cat = 4) => ({cat, at: `2026-12-01T1${i}:00:00.000Z`, paper: true, kind: 'paper-fill', intent: {side: 'buy', token: COIN, reason: 'entry: 5-minute and 1-hour moves up, buyers ahead'}, fill: {side: 'buy', token: COIN, usdg: 5}, hash: H(i + 1), prev: H(i)});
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
});

test('the City feed lists paper fills only, newest first; /charts/paper serves it; viewers who asked get each new fill once', async () => {
  const env = {USAGE: kv({'autoportfolio:events': {paper: true, events: [fill(1), refusal, fill(2)]}})};
  const e = await paperEvents(env);
  assert.deepEqual(e.items.map(x => x.hash), [H(3), H(2)]);
  const doo = new ChartsLive({storage: {get: async k => (Array.isArray(k) ? new Map() : undefined), put: async () => {}, getAlarm: async () => 1, setAlarm: async () => {}}, blockConcurrencyWhile: f => f()}, env, {fetchImpl: async () => Response.json([])});
  await doo.ready;
  const j = await (await doo.fetch(new Request('https://x.test/charts/paper'))).json();
  assert.equal(j.items.length, 2); assert.equal(j.label, PAPER_LABEL);
  const sent = [];
  doo.sockets.set({send: m => sent.push(JSON.parse(m))}, {pools: new Set(), cats: new Set(), trending: false, calls: false, paper: true});
  await doo.pushPeriodic(); await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(sent.filter(x => x.type === 'paper').map(x => x.hash), [H(2), H(3)], 'oldest first, once each');
  doo.lastTrend = 0; doo.lastPaper = 0; await doo.pushPeriodic(); await new Promise(r => setTimeout(r, 10));
  assert.equal(sent.filter(x => x.type === 'paper').length, 2, 'no repeats');
});
