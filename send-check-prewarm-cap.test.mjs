// The unpaid 402's send-check prewarm (MiraiFi 12-27) is capped, because anyone can ask for a 402: full addresses only, never a
// blocklisted payee, nothing for a pair already kept, one read per pair and at most PREWARM_CAP background reads in flight in
// this isolate, counted per read. The slot is taken before any await (review on 7f757f2c: with an async cache a burst of 20
// started 20 reads). Its own file: the slots are per module.
import test from 'node:test';
import assert from 'node:assert/strict';
import {prewarmSendCheck, reserveReadSlot, readSlotsInUse, PREWARM_CAP} from './poison.mjs';

const from = '0x' + '82'.repeat(20);
let n = 0x7000;
const pair = () => '0x' + (n++).toString(16).padStart(40, '0');
const tick = ms => new Promise(r => setTimeout(r, ms));
// Reads that answer only when the test says so; calls counts every read that reached the chain.
function reads() {
  const open = [];
  const check = (f, t) => new Promise(r => open.push(() => r({chainId: 4663, from: f.toLowerCase(), to: t.toLowerCase(), verdict: 'UNKNOWN', payeeWindow: {toBlock: 256}})));
  return {open, check, finishAll: () => open.splice(0).forEach(done => done())};
}
// A Cache API that answers a miss after a delay, as the Workers cache does: the await the review's burst got through.
const slowCache = {match: async () => { await tick(20); return undefined; }, put: async () => {}};

test('the prewarm cap: inputs, one read per pair, PREWARM_CAP in flight, nothing kept', async () => {
  const r = reads(), waits = [], waitUntil = p => { waits.push(p); }, opts = {waitUntil, cache: null, check: r.check};
  assert.equal(prewarmSendCheck(from, pair(), {...opts, waitUntil: null}), false, 'no waitUntil: nothing to run it in');
  assert.equal(prewarmSendCheck(from, '0x1234', opts), false, 'not a full address');
  assert.equal(prewarmSendCheck('0xnot', pair(), opts), false, 'not a full address');
  assert.equal(prewarmSendCheck(from, '0x14791c5aa6232334056f66ec273ee1e26fe6806e', opts), false, 'a blocklisted payee answers without a read');
  assert.equal(readSlotsInUse(), 0);

  const first = pair();
  assert.equal(prewarmSendCheck(from, first, opts), true);
  assert.equal(prewarmSendCheck(from, first, opts), false, 'the same pair again while its read is out');
  assert.equal(prewarmSendCheck(from.toUpperCase().replace('0X', '0x'), first.toUpperCase().replace('0X', '0x'), opts), false, 'case does not make a new pair');
  let started = 1;
  while (prewarmSendCheck(from, pair(), opts)) started++;
  assert.equal(started, PREWARM_CAP, 'reads in flight stop at the cap');
  assert.equal(readSlotsInUse(), PREWARM_CAP);
  assert.equal(r.open.length, PREWARM_CAP, 'exactly PREWARM_CAP reads reached the chain');

  r.finishAll();
  await Promise.all(waits);
  assert.equal(readSlotsInUse(), 0, 'every finished read gave its slot back');
  assert.equal(prewarmSendCheck(from, first, opts), false, 'a pair already kept needs no read');
  assert.equal(prewarmSendCheck(from, pair(), opts), true, 'finished reads free the cap');
  r.finishAll();
  await Promise.all(waits);
  assert.equal(readSlotsInUse(), 0);
});

test('with an async cache, a burst of 20 prewarms starts at most PREWARM_CAP reads, and one pair twice starts one', async () => {
  const r = reads(), waits = [], opts = {waitUntil: p => { waits.push(p); }, cache: slowCache, check: r.check};
  const burst = Array.from({length: 20}, () => prewarmSendCheck(from, pair(), opts));
  assert.equal(burst.filter(Boolean).length, PREWARM_CAP, 'only PREWARM_CAP of the burst were started');
  await tick(100);   // past the cache lookups
  assert.equal(r.open.length, PREWARM_CAP, 'at most PREWARM_CAP reads reached the chain');
  r.finishAll();
  await Promise.all(waits);
  assert.equal(readSlotsInUse(), 0);

  const same = pair(), twice = [prewarmSendCheck(from, same, opts), prewarmSendCheck(from, same, opts)];
  assert.deepEqual(twice, [true, false]);
  await tick(100);
  assert.equal(r.open.length, 1, 'one read for the pair');
  r.finishAll();
  await Promise.all(waits);
  assert.equal(readSlotsInUse(), 0);
});

test('slots count reads, not keys: unkeyed reads each hold one, and a released slot is reusable', () => {
  const held = [];
  for (let i = 0; i < PREWARM_CAP; i++) { const release = reserveReadSlot(null); assert.ok(release, 'slot ' + i); held.push(release); }
  assert.equal(reserveReadSlot(null), null, 'the cap is full');
  assert.equal(reserveReadSlot('send-check:a-b'), null, 'a keyed read waits for the cap too');
  held.pop()();
  const keyed = reserveReadSlot('send-check:a-b');
  assert.ok(keyed);
  held.forEach(release => release()); keyed();
  assert.equal(readSlotsInUse(), 0);
  const again = reserveReadSlot('send-check:a-b');
  assert.ok(again); again(); again();   // releasing twice is harmless
  assert.equal(readSlotsInUse(), 0);
});
