import test from 'node:test';
import assert from 'node:assert/strict';
import {paperRecord, paperEvents, paperRow, PAPER_LABEL} from './autoportfolio-read.mjs';
import {ChartsLive} from './charts-live.mjs';

const H = n => n.toString(16).padStart(64, '0'), COIN = '0x' + 'c0'.repeat(20), HOLDER = '0x' + 'a1'.repeat(20), E1 = '0x' + 'e1'.repeat(32), E2 = '0x' + 'e2'.repeat(32);
const fill = (i, cat = 4, extra = {}) => ({cat, at: new Date(Date.UTC(2026, 11, 1, 12) + i * 60_000).toISOString(), paper: true, kind: 'paper-fill', intent: {side: 'buy', token: COIN, reason: 'entry: 5-minute and 1-hour moves up, buyers ahead'}, fill: {side: 'buy', token: COIN, usdg: 5}, hash: H(i + 1), prev: H(i), ...extra});
const refusal = (i, extra = {}) => ({cat: 4, at: new Date(Date.UTC(2026, 11, 1, 9) + i * 60_000).toISOString(), paper: true, kind: 'refused', why: 'thin pool (900 USD, floor 20000)', hash: H(90 + i), prev: null, ...extra});
const kv = v => ({get: async k => v[k] ?? null});
const ctl = (root = HOLDER, fingerprint = E2) => ({controlOf: async () => ({root, fingerprint})});

test('the public record: results and records, never rules: counts and the receipt chain only, the live holder\'s era only, and nothing on a mismatch or a failed read', async () => {
  const receipts = [fill(1, 4, {epoch: E1, holder: '0x' + 'dd'.repeat(20)}), refusal(1), refusal(2, {epoch: E2, holder: HOLDER}), fill(3, 4, {epoch: E2, holder: HOLDER}), refusal(4)];
  const env = {USAGE: kv({'autoportfolio:cat:4': {cat: 4, paper: true, book: {epoch: E2, holder: HOLDER, positions: {[COIN]: {amount: 4.9, cost: 5}}, realizedUsdg: 0.2}, receipts}})};
  const r = await paperRecord(env, 4, ctl());
  assert.equal(r.paper, true); assert.equal(r.label, PAPER_LABEL);
  assert.equal(r.fills, 1); assert.equal(r.refusals, 2, 'from the first receipt stamped with this era: the seller\'s unstamped refusal before it is not shown');
  assert.deepEqual(r.recent.map(x => x.hash), [H(94), H(4), H(92)]);
  const text = JSON.stringify(r);
  assert.ok(!text.includes(COIN) && !/entry:|thin pool|usdg|buy|positions|realized/i.test(text), 'no coin, side, size, reason or positions in public');
  assert.equal(await paperRecord(env, 4, ctl('0x' + 'dd'.repeat(20))), null, 'another holder now: nothing');
  assert.equal(await paperRecord(env, 4, ctl(HOLDER, E1)), null, 'another control era now: nothing');
  assert.equal(await paperRecord(env, 4, {controlOf: async () => { throw Error('rpc'); }}), null, 'a failed control read: nothing');
  assert.equal(await paperRecord(env, 4), null, 'no control reader: nothing');
  assert.equal(await paperRecord(env, 5, ctl()), null, 'another Cat\'s key is never shown');
  assert.equal(paperRow({at: 'not a date', kind: 'paper-fill'}), null); assert.equal(typeof paperRow({at: '2026-12-01T12:00:00.000Z', hash: [H(1)]}).hash, 'string'); assert.equal(paperRow({at: '2026-12-01T12:00:00.000Z', hash: {}}).hash, null);
});

test('the City feed: paper fills only, newest first, no coin, side, size or reason; a clamped limit; viewers get each new fill once, never old ones, and the mark never moves backwards', async () => {
  const feed = {paper: true, events: [fill(1), refusal(1), fill(2)]};
  const env = {USAGE: kv({'autoportfolio:events': feed})};
  const e = await paperEvents(env);
  assert.deepEqual(e.items.map(x => x.hash), [H(3), H(2)]);
  assert.ok(!JSON.stringify(e).includes(COIN) && !/entry:|usdg/.test(JSON.stringify(e)));
  assert.equal((await paperEvents(env, -5)).items.length, 2); assert.equal((await paperEvents(env, 1)).items.length, 1);
  const store = new Map();
  const storage = {get: async k => (Array.isArray(k) ? new Map() : store.get(k)), put: async (k, v) => { if (typeof k === 'string') store.set(k, structuredClone(v)); }, getAlarm: async () => 1, setAlarm: async () => {}};
  let clock = Date.UTC(2026, 11, 1, 12, 10);
  const make = () => new ChartsLive({storage, blockConcurrencyWhile: f => f()}, env, {fetchImpl: async () => Response.json([]), now: () => clock});
  let doo = make(); await doo.ready;
  const sent = [], watch = d => d.sockets.set({send: m => sent.push(JSON.parse(m))}, {pools: new Set(), cats: new Set(), trending: false, calls: false, paper: true});
  const tick = async d => { d.lastTrend = 0; d.lastPaper = 0; await d.pushPeriodic(); await new Promise(r => setTimeout(r, 10)); };
  watch(doo); await tick(doo);
  assert.equal(sent.length, 0, 'the first read only records where the feed is');
  feed.events.push(fill(3), fill(4)); await tick(doo);
  assert.deepEqual(sent.map(x => x.hash), [H(4), H(5)], 'new fills, oldest first');
  await tick(doo); assert.equal(sent.length, 2, 'no repeats');
  // an older read (a stale KV answer) never moves the mark back
  const saved = feed.events; feed.events = saved.slice(0, 3); await tick(doo);
  feed.events = saved; await tick(doo);
  assert.equal(sent.length, 2, 'nothing sent twice after a stale read');
  doo = make(); await doo.ready; watch(doo); await tick(doo);
  assert.equal(sent.length, 2, 'a restart replays nothing');
  clock += 60 * 60_000; feed.events.push(fill(6)); await tick(doo);
  assert.equal(sent.length, 2, 'a fill more than 10 minutes old is not news');
});
