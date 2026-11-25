import test from 'node:test';
import assert from 'node:assert/strict';
import {commitmentOf, houseRule, marketCode, callPlan, catCalls, CAT_CALLS_TOOLS, CALL_BOOK} from './cat-calls.mjs';

// The same commitment the Call Book computes (checked against commitmentOf on mainnet by jazzcats scripts/cat-calls-rule.mjs).
test('commitment matches the Call Book', () => {
  assert.equal(commitmentOf('ETH', true, 3, '0x' + 'ab'.repeat(32)), '0x750c3832c4ff9ca54ee5d28ad3aad94c6583b307a1f5389bcb8cbbfc7fd3c6a8');
  assert.equal(commitmentOf('HL:ETH', false, 1, '0x' + '01'.repeat(32)), '0xea527fe261b20e0918b6a85492fc0170c63479e80205ca47baeccfda71f6e96f');
});

test('house Cats keep the rules they have called by (sizes 3, 3, 1)', () => {
  assert.deepEqual([1, 2, 3].map(c => houseRule(c).says), ['fades the last 15 minutes', 'follows the last 15 minutes', 'follows the last 5 minutes']);
  assert.deepEqual([1, 2, 3].map(c => houseRule(c).size), [3, 3, 1]);
});

test('market codes', () => {
  assert.equal(marketCode('eth'), 'ETH');
  assert.equal(marketCode('HL:SOL'), 'HL:SOL');
  assert.equal(marketCode('PM:12345'), 'PM:12345');
  assert.equal(marketCode('DOGE'), null);
  assert.equal(marketCode('HL:' + 'A'.repeat(40)), null);
});

// controlOf(Genesis, cat) answer: root, fingerprint, depth, guarded.
const ROOT = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb';
const answer = guarded => '0x' + ROOT.slice(2).padStart(64, '0') + 'cd'.repeat(32) + '0'.repeat(64) + (guarded ? 1 : 0).toString(16).padStart(64, '0');
const rpcWith = guarded => async calls => calls.map(() => answer(guarded));

test('plan: seal and reveal calldata, salt returned, ready when the holder controls a guarded Cat', async () => {
  const salt = '0x' + 'ab'.repeat(32);
  const p = await callPlan({cat: 1, market: 'eth', direction: 'up', size: 3, holder: ROOT}, {rpc: rpcWith(true), salt});
  assert.equal(p.ready, true);assert.equal(p.salt, salt);assert.equal(p.market, 'ETH');
  assert.equal(p.commitment, commitmentOf('ETH', true, 3, salt));
  const seal = p.steps[0];assert.equal(seal.to, CALL_BOOK);
  assert.equal(seal.data.length, 2 + 8 + 64 * 4, 'commit(address,uint256,bytes32,uint64)');
  assert.ok(seal.data.includes(p.commitment.slice(2)));
  assert.ok(p.steps[1].dataTemplate.endsWith(salt.slice(2)), 'reveal carries the salt');
});

test('plan: blockers for an unguarded Cat or a wallet that does not control it', async () => {
  const a = await callPlan({cat: 7, market: 'BTC', direction: 'down'}, {rpc: rpcWith(false)});
  assert.equal(a.ready, false);assert.match(a.blockers[0], /not guarded/);
  const b = await callPlan({cat: 7, market: 'BTC', direction: 'down', holder: '0x' + '1'.repeat(40)}, {rpc: rpcWith(true)});
  assert.equal(b.ready, false);assert.match(b.blockers[0], /does not control/);
  await assert.rejects(callPlan({cat: 7, market: 'DOGE', direction: 'up'}, {rpc: rpcWith(true)}), /market is/);
  await assert.rejects(callPlan({cat: 7, market: 'ETH', direction: 'up', horizonSeconds: 60}, {rpc: rpcWith(true)}), /horizonSeconds/);
});

test('cat_calls reads the public board and adds a house Cat\'s rule', async () => {
  let asked;
  const out = await catCalls({cat: 2}, {fetchImpl: async u => { asked = u; return new Response(JSON.stringify({cat: 2, lifetime: {settled: 6}})); }});
  assert.match(asked, /cat=2$/);assert.equal(out.lifetime.settled, 6);assert.equal(out.rule.market, 'SOL');assert.match(out.note, /not advice/);
  assert.deepEqual(CAT_CALLS_TOOLS.map(t => t.name), ['cat_calls', 'cat_call_plan']);
});
