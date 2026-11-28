// Enter your Cat (KB 11-28; laptop: "bridge-executed txs from the Cat wallet count as the Cat's own actions via the grant").
// A receipt with CatWalletGuard's Acted(grantHash, ...) for a grant stored in city_guard_grants on this Cat's wallet is the Cat's own
// act, whoever sent the transaction; a grant on another wallet, or an Acted log from any other contract, is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {keccak_256} from '@noble/hashes/sha3';
import {d1} from './test-d1.mjs';
import {recordAction, walletActions, decodeAction, grantsOf, TOPICS, GUARD, JOB_BOARD} from './wallet-actions.mjs';

const W = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20), RUNNER = '0x3af629dc18572bf9ae3bb038c80f34710f269fb9', ATTACKER = '0x' + 'de'.repeat(20);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', PAYEE = '0x' + 'c3'.repeat(20);
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const G1 = '0x' + '11'.repeat(32), G2 = '0x' + '22'.repeat(32), H = k => '0x' + k.repeat(64).slice(0, 64);
const acted = (emitter, grant, target, sel = 'a9059cbb', value = 0) => ({address: emitter, topics: [TOPICS.acted, grant, pad(target)], data: '0x' + sel.padEnd(64, '0') + word(value)});
const transfer = (token, from, to, v) => ({address: token, topics: [TOPICS.transfer, pad(from), pad(to)], data: '0x' + word(v)});
const RC = {
  [H('1')]: {status: '0x1', from: RUNNER, to: GUARD, blockNumber: '0x70', logs: [transfer(USDG, W, PAYEE, 2_000_000), acted(GUARD, G1, USDG)]},
  [H('2')]: {status: '0x1', from: RUNNER, to: GUARD, blockNumber: '0x71', logs: [acted(GUARD, G1, JOB_BOARD, '5c0ffee0')]},
  [H('3')]: {status: '0x1', from: RUNNER, to: GUARD, blockNumber: '0x72', logs: [transfer(USDG, W, PAYEE, 1), acted(GUARD, G2, USDG)]},
  [H('4')]: {status: '0x1', from: ATTACKER, to: ATTACKER, blockNumber: '0x73', logs: [transfer(USDG, W, PAYEE, 1), acted(ATTACKER, G1, USDG)]}};
const chain = () => ({rpc: async cs => cs.map(([m, p]) => m === 'eth_getTransactionReceipt' ? RC[p[0]] || null
  : m === 'eth_getBlockByNumber' ? {timestamp: '0x' + (1_795_800_000 + Number(BigInt(p[0]))).toString(16)} : m === 'eth_getLogs' ? [] : null)});
function withGrants() {
  const db = d1(new DatabaseSync(':memory:'));
  return db.prepare('CREATE TABLE city_guard_grants (hash TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, control TEXT NOT NULL, grant_json TEXT NOT NULL, signature TEXT NOT NULL, expires INTEGER NOT NULL, cap_usdg REAL NOT NULL, created INTEGER NOT NULL, left INTEGER)').run()
    .then(() => db.prepare('INSERT INTO city_guard_grants VALUES (?,?,?,?,?,?,?,?,?,?)').bind(G1, 9, PAYEE, '0x' + '00'.repeat(32), JSON.stringify({wallet: W, agent: RUNNER}), '0x', 1, 25, 1, null).run())
    .then(() => db.prepare('INSERT INTO city_guard_grants VALUES (?,?,?,?,?,?,?,?,?,?)').bind(G2, 9, PAYEE, '0x' + '00'.repeat(32), JSON.stringify({wallet: OTHER, agent: RUNNER}), '0x', 1, 25, 1, 1).run())
    .then(() => db);
}

test('the Acted topic is the guard\'s event signature', () => {
  assert.equal(TOPICS.acted, '0x' + Buffer.from(keccak_256(new TextEncoder().encode('Acted(bytes32,address,bytes4,uint256)'))).toString('hex'));
});

test('grantsOf: only grants on this Cat\'s wallet; no table yet is no grants, never a throw', async () => {
  const db = await withGrants();
  assert.deepEqual([...await grantsOf(db, 9, W)], [G1]);
  assert.equal((await grantsOf(d1(new DatabaseSync(':memory:')), 9, W)).size, 0);
});

test('decodeAction: a payment through the guard on this wallet\'s grant is the Cat\'s own; a fake guard or another wallet\'s grant is not', () => {
  const g = new Set([G1]);
  const f = decodeAction(W, RC[H('1')], {grants: g});
  assert.equal(f.payments.length, 1); assert.equal(f.acted[0].grant, G1); assert.equal(f.acted[0].selector, '0xa9059cbb');
  assert.equal(decodeAction(W, RC[H('3')], {grants: g}).payments.length, 0, 'G2 is another wallet\'s grant');
  assert.equal(decodeAction(W, RC[H('4')], {grants: g}).payments.length, 0, 'an Acted log from any other contract proves nothing');
  assert.equal(decodeAction(W, RC[H('1')], {}).payments.length, 0, 'without the stored grant the runner\'s tx is not the Cat\'s');
});

test('recordAction writes grant acts for any entered Cat: a payment, and job work that moves no tokens (place: city-jobs)', async () => {
  const db = await withGrants(), {rpc} = chain();
  const pay = await recordAction({db, cat: 9, wallet: W, tx: H('1'), rpc});
  assert.equal(pay.recorded, true); assert.equal(pay.kind, 'payment'); assert.equal(pay.facts.acted.length, 1);
  const job = await recordAction({db, cat: 9, wallet: W, tx: H('2'), rpc});
  assert.equal(job.recorded, true); assert.equal(job.kind, 'grant-act'); assert.equal(job.place, 'city-jobs');
  await assert.rejects(recordAction({db, cat: 9, wallet: W, tx: H('4'), rpc}), /doesn't show/);
  const acts = await walletActions({db, cat: 9, wallet: W, rpc});
  assert.deepEqual(acts.map(a => a.kind).sort(), ['grant-act', 'payment']);
  assert.ok(acts.every(a => typeof a.at === 'string'), 'each act carries its block time');
});
