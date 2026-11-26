import test from 'node:test';
import assert from 'node:assert/strict';
import {commitmentOf, HOUSE_CATS, marketCode, callPlan, catCalls, callsMethod, CALLS_METHOD, CAT_CALLS_TOOLS, CALL_BOOK, CALL_ROUNDS, leafOf, inputsManifest} from './cat-calls.mjs';

// The same commitment the Call Book computes (checked against commitmentOf on mainnet by jazzcats scripts/cat-calls-rule.mjs).
test('commitment matches the Call Book', () => {
  assert.equal(commitmentOf('ETH', true, 3, '0x' + 'ab'.repeat(32)), '0x750c3832c4ff9ca54ee5d28ad3aad94c6583b307a1f5389bcb8cbbfc7fd3c6a8');
  assert.equal(commitmentOf('HL:ETH', false, 1, '0x' + '01'.repeat(32)), '0xea527fe261b20e0918b6a85492fc0170c63479e80205ca47baeccfda71f6e96f');
});

test('house Cats are public by personality only (no rule, window or size)', () => {
  assert.deepEqual(HOUSE_CATS, {1: 'the contrarian', 2: 'the chaser', 3: 'the hothead'});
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

test('plan: a one-call round on Call Book v3, seal and reveal calldata, salt and inputs returned', async () => {
  const salt = '0x' + 'ab'.repeat(32);
  const p = await callPlan({cat: 1, market: 'eth', direction: 'up', size: 3, holder: ROOT, inputs: {feeds: ['coinbase:ETH-USD:1m']}}, {rpc: rpcWith(true), salt});
  assert.equal(p.ready, true);assert.equal(p.salt, salt);assert.equal(p.market, 'ETH');assert.equal(p.book, CALL_ROUNDS);
  assert.equal(p.inputs, '{"feeds":["coinbase:ETH-USD:1m"],"tools":[],"v":1}');
  assert.equal(p.leaf, leafOf(0, 1, 'ETH', true, 3, salt, p.inputsHash));
  const seal = p.steps[0];assert.equal(seal.to, CALL_ROUNDS);
  assert.equal(seal.data.length, 2 + 8 + 64 * 6, 'commitRound(bytes32,uint256[],uint64,uint8) with one Cat');
  assert.ok(seal.data.includes(p.leaf.slice(2)), 'a one-call round: the root is the leaf');
  assert.ok(p.steps[1].dataTemplate.includes(salt.slice(2)) && p.steps[1].dataTemplate.endsWith(p.inputsHash.slice(2)), 'reveal carries the salt and inputs');
  assert.ok(p.steps[1].dataTemplate.includes('cd'.repeat(32)), 'reveal carries the control fingerprint the round was sealed under');
  // Checked byte for byte against viem's encoder and the runner's rounds-lib on 11-26 (scratchpad plan-check).
  assert.equal(inputsManifest({feeds: ['b:x:1m', 'a:y:1m', 'a:y:1m'], tools: ['bad tool']}), '{"feeds":["a:y:1m","b:x:1m"],"tools":[],"v":1}');
});

test('plan: blockers for an unguarded Cat or a wallet that does not control it', async () => {
  const a = await callPlan({cat: 7, market: 'BTC', direction: 'down'}, {rpc: rpcWith(false)});
  assert.equal(a.ready, false);assert.match(a.blockers[0], /not guarded/);
  const b = await callPlan({cat: 7, market: 'BTC', direction: 'down', holder: '0x' + '1'.repeat(40)}, {rpc: rpcWith(true)});
  assert.equal(b.ready, false);assert.match(b.blockers[0], /does not control/);
  await assert.rejects(callPlan({cat: 7, market: 'DOGE', direction: 'up'}, {rpc: rpcWith(true)}), /market is/);
  await assert.rejects(callPlan({cat: 7, market: 'ETH', direction: 'up', horizonSeconds: 60}, {rpc: rpcWith(true)}), /horizonSeconds/);
  // Hyperliquid perps are priced by the v3 judge (house Cats call HL:BNB, HL:HYPE, HL:TAO from 2026-11-26 21:00Z)
  const c = await callPlan({cat: 7, market: 'HL:SOL', direction: 'up', holder: ROOT}, {rpc: rpcWith(true)});
  assert.ok(!c.blockers.some(x => /judge prices/.test(x)), 'HL perps are priced');
  // a market code the registry knows but the v3 judge doesn't post is still blocked
  const d = await callPlan({cat: 7, market: 'PM:123456', direction: 'up', holder: ROOT}, {rpc: rpcWith(true)});
  assert.equal(d.ready, false);assert.match(d.blockers[0], /judge prices BTC, ETH, SOL, AVAX and Hyperliquid perps/);
});

test('cat_calls reads the public board and adds a house Cat\'s rule', async () => {
  let asked;
  const out = await catCalls({cat: 2}, {fetchImpl: async u => { if (/\/api\/public\/calls/.test(u)) return new Response(JSON.stringify({books: {v2: {}, v3: {}}, readAt: 'x', cats: [{cat: 2, lifetime: {settled: 9}}]}));
    asked = u; return new Response(JSON.stringify({cat: 2, lifetime: {settled: 6}})); }});
  assert.match(asked, /cat=2$/);assert.equal(out.allBooks.lifetime.settled, 9);assert.ok(out.allBooks.books.v3);assert.equal(out.callRounds, CALL_ROUNDS);assert.equal(out.lifetime.settled, 6);assert.equal(out.houseCat, 'the chaser');assert.equal(out.rule, undefined, 'no strategy on a public read');assert.match(out.note, /not advice/);
  assert.deepEqual(CAT_CALLS_TOOLS.map(t => t.name), ['cat_calls', 'cat_calls_method', 'cat_call_plan']);
});

test('cat_calls_method: the method plus the live record, and the method alone when the record is down', async () => {
  let asked;
  const rec = {readAt: '2026-11-26T15:40:00.000Z', judge: '0xf4dd', calls: 259, settled: 256, open: 3, total: {right: 118, wrong: 133, flat: 2, forfeit: 3},
    cats: [{cat: 1, personality: 'the contrarian'}], agents: [], checks: {rebuiltMatchesContract: true}, note: 'not advice'};
  const out = await callsMethod({fetchImpl: async u => { asked = u; return new Response(JSON.stringify(rec)); }});
  assert.match(asked, /\/api\/public\/calls\?network=mainnet$/);
  assert.equal(out.total.right, 118);assert.equal(out.callBook, CALL_BOOK);assert.equal(out.checks.rebuiltMatchesContract, true);
  assert.deepEqual(out.method.steps.map(s => s.step), ['seal', 'reveal', 'settle', 'price', 'score', 'records']);
  assert.match(out.method.mode, /^PAPER/);
  const down = await callsMethod({fetchImpl: async () => new Response('no', {status: 503})});
  assert.ok(down.recordError);assert.equal(down.method, CALLS_METHOD);assert.equal(down.total, undefined);
  // Personalities only: nothing in the method names a rule, a lookback or a size per Cat.
  assert.doesNotMatch(JSON.stringify(CALLS_METHOD), /follow|fade|lookback|minutes of|loyalty|craving|courage/i);
});
