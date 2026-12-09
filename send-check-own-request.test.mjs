// send_check joins a read in flight only from the request that started it (feature audit 12-08). A Worker promise settles
// only in the request that created it; a later request that awaited an earlier one's read failed with "This promise was
// created by a request that has since ended, so it can never settle". Finished answers still pass between requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sendCheckFast} from './poison.mjs';

const addr = n => '0x' + n.toString(16).padStart(40, '0');
let next = 0x5e11d0;
const pair = () => [addr(next++), addr(next++)];   // a fresh pair per test: no memo carried over
const answer = (from, to, tag) => ({chainId: 4663, from, to, verdict: 'UNKNOWN', why: tag});
const counting = (impl) => { const f = (...a) => { f.calls++; return impl(...a); }; f.calls = 0; return f; };

test('one request: the early background read and the answer share one history read', async () => {
  const [from, to] = pair(), owner = {}, kept = [];
  const check = counting(async (f, t) => { await new Promise(r => setTimeout(r, 20)); return answer(f, t, 'one read'); });
  const [a, b] = await Promise.all([
    sendCheckFast(from, to, {owner, check, cache: null, budgetMs: 1000, waitUntil: p => kept.push(p)}),
    sendCheckFast(from, to, {owner, check, cache: null, budgetMs: 1000})]);
  assert.equal(check.calls, 1);
  assert.equal(a.why, 'one read'); assert.equal(b.why, 'one read');
  assert.equal(kept.length, 1);
});

test('another request never awaits the first one\'s read: it reads for itself and answers', async () => {
  const [from, to] = pair();
  // Request A's read never settles (its request ended while the read was still running).
  const stuck = counting(() => new Promise(() => {}));
  await assert.rejects(sendCheckFast(from, to, {owner: {}, check: stuck, cache: null, budgetMs: 30}), /^Error: PENDING/);
  // Request B, a different owner: its own read, its own answer, nothing of A's awaited.
  const own = counting(async (f, t) => answer(f, t, 'B read it'));
  const b = await sendCheckFast(from, to, {owner: {}, check: own, cache: null, budgetMs: 1000});
  assert.equal(own.calls, 1);
  assert.equal(b.why, 'B read it');
  assert.equal(stuck.calls, 1);
});

test('without an owner nothing is joined', async () => {
  const [from, to] = pair();
  const check = counting(async (f, t) => { await new Promise(r => setTimeout(r, 10)); return answer(f, t, 'x'); });
  await Promise.all([sendCheckFast(from, to, {check, cache: null, budgetMs: 1000}), sendCheckFast(from, to, {check, cache: null, budgetMs: 1000})]);
  assert.equal(check.calls, 2);
});

test('a finished answer still serves the next request (a value, not a promise)', async () => {
  const [from, to] = pair();
  const check = counting(async (f, t) => answer(f, t, 'first'));
  await sendCheckFast(from, to, {owner: {}, check, cache: null, budgetMs: 1000});
  const again = await sendCheckFast(from, to, {owner: {}, check, cache: null, budgetMs: 1000});
  assert.equal(check.calls, 1);
  assert.equal(again.cached, true);
  assert.equal(again.why, 'first');
});

test('every send_check entry point passes its request as the owner', () => {
  const src = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  const calls = src.match(/sendCheckFast\([^;]*?\{[^}]*\}\)/g) ?? [];
  assert.equal(calls.length, 3, calls.join('\n'));
  for (const c of calls) assert.match(c, /owner: ?ctx/, c);
});
