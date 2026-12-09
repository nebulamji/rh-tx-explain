import test from 'node:test';
import assert from 'node:assert/strict';
import {sel} from './montra.mjs';
import {catUpoch, bindUpoch, upochAgentsOf, upochMessage, BATCH} from './cat-upoch.mjs';

const HOLDER = '0xaac70494b8e0a5315176cef5bf996f63a38cde2c', OTHER = '0x' + '11'.repeat(20);
const w = n => BigInt(n).toString(16).padStart(64, '0'), a = x => x.slice(2).padStart(64, '0');
// getWorkflow's reply: offset, owner, pendingOwner, status, 6 policy words, count, head, headHash, proposal, uri offset, uri.
function workflowReply(owner, checkpoints, name) {
  const uri = 'data:application/json;base64,' + btoa(JSON.stringify({name}));
  const hex = [...new TextEncoder().encode(uri)].map(b => b.toString(16).padStart(2, '0')).join('');
  return '0x' + [w(32), a(owner), w(0), w(0), w(0), w(1), w(0), w(3600), w(86400), w(86400), w(checkpoints), w(checkpoints ? checkpoints - 1 : 0),
    'ab'.repeat(32), w(0), w(14 * 32), w(hex.length / 2), hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')].join('');
}
const S = {count: sel('workflowCount()'), get: sel('getWorkflow(uint256)'), guard: sel('getGuardians(uint256)'), roll: sel('rollbackCount(uint256)')};
function chain(flows, {guardians = {}, rollbacks = {}} = {}) {
  return async calls => calls.map(([, [{data}]]) => {
    const s = data.slice(2, 10), id = data.length > 10 ? Number(BigInt('0x' + data.slice(10))) : null;
    if (s === S.count) return '0x' + w(Object.keys(flows).length);
    if (s === S.get) return flows[id] ? workflowReply(...flows[id]) : '0x';
    if (s === S.guard) { const g = guardians[id] || []; return '0x' + w(32) + w(g.length) + g.map(a).join(''); }
    if (s === S.roll) return '0x' + w(rollbacks[id] || 0);
    throw Error('unexpected call');
  });
}
const flows = {1: [OTHER, 5, 'Other'], 2: [HOLDER, 3, 'JazzCat'], 3: [OTHER, 0, 'x']};
const facts = {cat: 589, owner: HOLDER, epoch: '2'};

test('lists the holder\'s Upoch agents with what the chain shows, never as the Cat\'s until tied', async () => {
  const r = await catUpoch(facts, {rpc: chain(flows, {rollbacks: {2: 0}})});
  assert.equal(r.tied, null);
  assert.equal(r.holderAgents.length, 1);
  const [x] = r.holderAgents;
  assert.equal(x.workflow, 2); assert.equal(x.name, 'JazzCat'); assert.equal(x.checkpoints, 3);
  assert.deepEqual([x.seatbelt.checkpoint, x.seatbelt.rollback, x.seatbelt.guardian], [true, false, false]);
  assert.deepEqual(r.own, []);
  assert.equal(x.ownerSteps.length, 3);
  assert.match(r.note, /belong to this Cat's holder\. None is tied/);
});

test('a tie by the current holder, in this epoch, for an agent they still own, reads as tied', async () => {
  const r = await catUpoch(facts, {rpc: chain(flows, {guardians: {2: [OTHER]}}), row: {workflow: 2, epoch: '2', holder: HOLDER, at: 5}});
  assert.equal(r.tied.workflow, 2);
  assert.equal(r.tied.seatbelt.guardian, true);
  assert.deepEqual(r.holderAgents, []);
});

test('a sale voids the tie; so does the agent leaving the holder', async () => {
  const sold = await catUpoch({...facts, owner: OTHER, epoch: '3'}, {rpc: chain(flows), row: {workflow: 2, epoch: '2', holder: HOLDER, at: 5}});
  assert.equal(sold.tied, null); assert.match(sold.stale.reason, /changed hands/);
  const moved = await catUpoch(facts, {rpc: chain({...flows, 2: [OTHER, 3, 'JazzCat']}), row: {workflow: 2, epoch: '2', holder: HOLDER, at: 5}});
  assert.equal(moved.tied, null); assert.match(moved.stale.reason, /no longer owns/);
});

test('binding: text first, then only the current holder\'s signature for an agent they own on chain', async () => {
  const now = 1_800_000_000_000, rpc = chain(flows);
  const first = await bindUpoch({workflow: 2}, facts, {rpc, now});
  assert.equal(first.sign, upochMessage({cat: 589, workflow: 2, epoch: '2', holder: HOLDER, at: now}));
  const ok = await bindUpoch({workflow: 2, at: now, holderSignature: '0xsig'}, facts, {rpc, now, verify: async (acct, msg, sig) => acct === HOLDER && msg === first.sign && sig === '0xsig'});
  assert.deepEqual({...ok.row, message: undefined}, {cat: 589, workflow: 2, epoch: '2', holder: HOLDER, at: now, message: undefined, holder_sig: '0xsig'});
  await assert.rejects(bindUpoch({workflow: 2, at: now, holderSignature: '0xbad'}, facts, {rpc, now, verify: async () => false}), /not from this Cat's current holder/);
  await assert.rejects(bindUpoch({workflow: 1}, facts, {rpc, now}), /owned by 0x1111.*not by this Cat's holder/);
  await assert.rejects(bindUpoch({workflow: 2, at: now - 16 * 60_000, holderSignature: '0xsig'}, facts, {rpc, now, verify: async () => true}), /within the last 15 minutes/);
});

// Live, read-only: Upoch agent #22 on Robinhood Chain is owned by this holder.
test('live: the holder\'s Upoch agent #22 reads from Robinhood Chain', {skip: !process.env.LIVE}, async () => {
  const rpc = async calls => {
    const out = [];
    for (const [method, params] of calls) {
      const r = await fetch('https://rpc.mainnet.chain.robinhood.com', {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-test/1'},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
      out.push((await r.json()).result);
    }
    return out;
  };
  const agents = await upochAgentsOf(HOLDER, rpc);
  const a22 = agents.find(x => x.workflow === 22);
  assert.ok(a22); assert.equal(a22.name, 'JazzCat'); assert.ok(a22.checkpoints >= 3);
});

test('an Upoch agent owned by the Cat\'s own wallet is the Cat\'s, with no tie', async () => {
  const CATWALLET = '0x' + '22'.repeat(20);
  const r = await catUpoch({...facts, rhWallet: CATWALLET}, {rpc: chain({...flows, 4: [CATWALLET, 1, 'JazzCat #589']})});
  assert.deepEqual(r.own.map(a => a.workflow), [4]);
  assert.match(r.note, /owns Upoch agent 4 through its own wallet/);
  assert.deepEqual(r.holderAgents.map(a => a.workflow), [2]);
});

// 12-09 (feature audit): the City's keyed relay refuses a batch over 40 calls; Upoch had 50 agents, so cat_upoch failed every time.
test('reads go in batches the relay takes (at most 40 calls), each answer kept at its own workflow id', async () => {
  assert.ok(BATCH <= 40);
  const many = {}; for (let id = 1; id <= 95; id++) many[id] = [OTHER, 1, 'w' + id];
  many[7] = [HOLDER, 2, 'Seven']; many[45] = [HOLDER, 4, 'FortyFive']; many[91] = [HOLDER, 1, 'NinetyOne'];
  const inner = chain(many, {guardians: {45: [OTHER]}, rollbacks: {91: 2}}), sizes = [];
  // a relay-shaped fake: refuses a batch over 40
  const relay = async calls => { sizes.push(calls.length); if (calls.length > 40) throw Error('a batch holds 1 to 40 calls'); return inner(calls); };
  const got = await upochAgentsOf(HOLDER, relay);
  assert.deepEqual(sizes, [1, 40, 40, 15, 6]);   // the count, 95 workflows, then guardians + rollbacks for the holder's 3
  assert.deepEqual(got.map(x => [x.workflow, x.name, x.checkpoints]), [[91, 'NinetyOne', 1], [45, 'FortyFive', 4], [7, 'Seven', 2]]);
  assert.deepEqual(got.map(x => [x.guardians, x.rollbacks]), [[0, 2], [1, 0], [0, 0]]);
});

// review f1dfa05: a reply the node never sent is not "no such agent": the read fails (retry), never "the holder no longer owns it"
test('a missing reply fails the read instead of untying the holder\'s agent; the batches share one deadline', async () => {
  const many = {}; for (let id = 1; id <= 50; id++) many[id] = [OTHER, 1, 'w' + id];
  many[11] = [HOLDER, 2, 'Tied'];   // newest first: id 11 is the 40th call of the first batch
  const inner = chain(many);
  const short = async calls => { const r = await inner(calls); return calls.length === 40 ? r.slice(0, 39) : r; };
  await assert.rejects(catUpoch(facts, {rpc: short, row: {workflow: 11, epoch: '2', holder: HOLDER, at: 5}}), /incomplete; try again/);
  const ok = await catUpoch(facts, {rpc: inner, row: {workflow: 11, epoch: '2', holder: HOLDER, at: 5}});
  assert.equal(ok.tied.workflow, 11); assert.equal(ok.stale, undefined);
  // a slow chain: each batch takes 20 s, so the third batch would start past the 30 s deadline
  const many2 = {}; for (let id = 1; id <= 95; id++) many2[id] = [OTHER, 1, 'w' + id];
  let t = 0; const slow = async calls => { t += 20_000; return chain(many2)(calls); };
  await assert.rejects(upochAgentsOf(HOLDER, slow, {now: () => t}), /slow right now; try again/);
});
