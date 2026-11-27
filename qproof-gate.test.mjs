// QProof before a buy: Danger refuses (except official $JAZZ, USDG, WETH), everything else rides along, sells and
// Solana are never checked, and QProof is only ever asked for stored evidence (request:false), never a scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import {qproofGate, refusalText} from './qproof-gate.mjs';

const T = '0x' + 'ab'.repeat(20), JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const answer = verdict => ({content: [{type: 'text', text: JSON.stringify({verdict, freshness: {checkedAt: '2026-11-27T00:00:00Z', stale: false}, links: {report: 'https://qhooks.com/qproof/x'}})}]});
const stub = verdict => { const asked = []; const fn = async (name, args) => { asked.push({name, args}); return answer(verdict); }; fn.asked = asked; return fn; };

test('a Danger buy is refused, with the reason and the report', async () => {
  const q = stub({level: 'danger', label: 'Danger', headline: 'Sell blocked in simulation'});
  const r = await qproofGate({chain: '4663', token: T, side: 'buy'}, q);
  assert.equal(r.gate, 'refuse');
  assert.match(refusalText(r.qproof), /Danger: Sell blocked in simulation.*selling still works.*https:\/\/qhooks.com\/qproof\/x/);
  assert.deepEqual(q.asked, [{name: 'qproof_check', args: {chain: '4663', token: T, request: false}}], 'stored evidence only');
});

test('Watch, Clear, Partly checked and no answer all pass, and say what they are', async () => {
  for (const level of ['watch', 'clear', 'info']) assert.equal((await qproofGate({chain: 'base', token: T, side: 'buy'}, stub({level}))).gate, 'pass');
  const inc = await qproofGate({chain: '4663', token: T, side: 'buy'}, stub({level: 'incomplete', label: 'Partly checked'}));
  assert.equal(inc.gate, 'pass'); assert.match(inc.qproof.note, /Not fully checked/);
  const down = await qproofGate({chain: '4663', token: T, side: 'buy'}, async () => ({isError: true}));
  assert.equal(down.gate, 'pass'); assert.equal(down.qproof.level, 'unavailable');
  const threw = await qproofGate({chain: '4663', token: T, side: 'buy'}, async () => { throw Error('timeout'); });
  assert.equal(threw.gate, 'pass'); assert.equal(threw.qproof.level, 'unavailable');
});

test('official $JAZZ is never refused; sells and Solana are never checked', async () => {
  assert.equal((await qproofGate({chain: '4663', token: JAZZ, side: 'buy'}, stub({level: 'danger'}))).gate, 'pass');
  const q = stub({level: 'danger'});
  assert.deepEqual(await qproofGate({chain: '4663', token: T, side: 'sell'}, q), {gate: 'pass', qproof: null});
  assert.deepEqual(await qproofGate({chain: 'solana', token: T, side: 'buy'}, q), {gate: 'pass', qproof: null});
  assert.equal(q.asked.length, 0);
});
