// The unpaid 402's send-check prewarm (MiraiFi 12-27) is capped, because anyone can ask for a 402: full addresses only, never a
// blocklisted payee, one read per pair, at most PREWARM_CAP reads in flight in this isolate (paid reads count too), and nothing
// for a pair already kept. Its own file: the in-flight count is per module.
import test from 'node:test';
import assert from 'node:assert/strict';
import {prewarmSendCheck, sendCheckFast, PREWARM_CAP} from './poison.mjs';

const from = '0x' + '82'.repeat(20);
let n = 0x7000;
const pair = () => '0x' + (n++).toString(16).padStart(40, '0');
// A read that answers only when the test says so.
function reads() {
  const open = [];
  const check = (f, t) => new Promise(r => open.push(() => r({chainId: 4663, from: f.toLowerCase(), to: t.toLowerCase(), verdict: 'UNKNOWN', payeeWindow: {toBlock: 256}})));
  return {open, check, finishAll: () => open.splice(0).forEach(done => done())};
}

test('the prewarm cap: one read per pair, PREWARM_CAP in flight, full addresses, no blocklisted payee, nothing kept', async () => {
  const r = reads(), waits = [], waitUntil = p => { waits.push(p); }, opts = {waitUntil, cache: null, check: r.check};
  assert.equal(prewarmSendCheck(from, pair(), {...opts, waitUntil: null}), false, 'no waitUntil: nothing to run it in');
  assert.equal(prewarmSendCheck(from, '0x1234', opts), false, 'not a full address');
  assert.equal(prewarmSendCheck('0xnot', pair(), opts), false, 'not a full address');
  assert.equal(prewarmSendCheck(from, '0x14791c5aa6232334056f66ec273ee1e26fe6806e', opts), false, 'a blocklisted payee answers without a read');
  assert.equal(r.open.length, 0);

  const first = pair();
  assert.equal(prewarmSendCheck(from, first, opts), true);
  assert.equal(prewarmSendCheck(from, first, opts), false, 'the same pair again while its read is out');
  assert.equal(prewarmSendCheck(from.toUpperCase().replace('0X', '0x'), first.toUpperCase().replace('0X', '0x'), opts), false, 'case does not make a new pair');
  // A paid read in flight counts toward the cap too.
  const paid = sendCheckFast(from, pair(), {cache: null, check: r.check, budgetMs: 60_000});
  let started = 2;
  while (prewarmSendCheck(from, pair(), opts)) started++;
  assert.equal(started, PREWARM_CAP, 'reads in flight stop at the cap');
  assert.equal(r.open.length, PREWARM_CAP, 'exactly PREWARM_CAP reads reached the chain');

  r.finishAll();
  await Promise.all([paid, ...waits]);
  assert.equal(prewarmSendCheck(from, first, opts), false, 'a pair already kept needs no read');
  assert.equal(prewarmSendCheck(from, pair(), opts), true, 'finished reads free the cap');
  assert.equal(r.open.length, 1);
  r.finishAll();
  await Promise.all(waits);
});
