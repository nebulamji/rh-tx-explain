// Granted signers on JazzCat wallets through D1 (cat-permissions.mjs, scripts/perm-sweep.mjs; KB 12-04 pq-perm-d1): the box
// sweep turns PermissionUpdated logs into rows (backfill per wallet, then forward chain-wide), keeps rows D1 refused for the next
// run, and the worker reads candidates (latest event per owner and caller) with how far the sweep has read. Fake chain; in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {PERMISSION_UPDATED, PERM_SQL, permissionRows, permissionSql, permissionCandidates, GRANTS_UNREAD, GRANTS_NOT_SWEPT} from './cat-permissions.mjs';
import {sweep} from './scripts/perm-sweep.mjs';

const W1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', W2 = '0xe954b56c13aa94fb60f6b3b38657eb82be74cd82', OTHER = '0x' + '77'.repeat(20);
const OWNER = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', EARLIER = '0xb7e507034618e122aef4a032d1678453b3c9f60b';
const G1 = '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9', G2 = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49';
const WALLETS = {[W1]: {cat: 1, created: 115_882_228}, [W2]: {cat: 2, created: 115_923_183}};
const w = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => a.slice(2).padStart(64, '0');
const log = (address, owner, caller, on, block, i = 0, tx = '0x' + w(block + i)) => ({address, topics: [PERMISSION_UPDATED], data: '0x' + aw(owner) + aw(caller) + w(on ? 1 : 0),
  blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: tx});
const freshDb = async () => { const db = d1(new DatabaseSync(':memory:')); for (const s of PERM_SQL) await db.prepare(s).run(); return db; };
const run = async (db, sql) => { for (const s of sql) await db.prepare(s).run(); };

test('rows: only Cat wallets, only PermissionUpdated with three words; owner, caller, granted, block, log index and tx', () => {
  const rows = permissionRows([log(W1, OWNER, G2, true, 126_639_306, 3), log(OTHER, OWNER, G2, true, 1), {...log(W2, OWNER, G1, true, 5), topics: ['0x' + 'ab'.repeat(32)]},
    {...log(W2, OWNER, G1, true, 6), data: '0x' + w(1)}, log(W2.toUpperCase().replace('0X', '0x'), EARLIER, G1, false, 7)], WALLETS);
  assert.deepEqual(rows, [{wallet: W1, cat: 1, owner: OWNER, caller: G2, granted: 1, block: 126_639_306, logIndex: 3, tx: '0x' + w(126_639_309)},
    {wallet: W2, cat: 2, owner: EARLIER, caller: G1, granted: 0, block: 7, logIndex: 0, tx: '0x' + w(7)}]);
});

test('the worker\'s read: the latest event per owner and caller decides; unswept or unreadable is never "no grants"', async () => {
  const db = await freshDb();
  assert.deepEqual(await permissionCandidates(db, W1), {unread: GRANTS_NOT_SWEPT}, 'not swept: not read, not empty');
  await run(db, permissionSql(permissionRows([log(W1, EARLIER, G1, true, 121_156_745), log(W1, OWNER, G1, true, 122_879_940), log(W1, OWNER, G1, false, 126_639_306, 0),
    log(W1, OWNER, G2, true, 126_639_306, 1)], WALLETS), {added: [{wallet: W1, cat: 1}, {wallet: W2, cat: 2}], through: 130_000_000}));
  assert.deepEqual(await permissionCandidates(db, W1.toUpperCase().replace('0X', '0x')), {through: 130_000_000, candidates: [{owner: EARLIER, caller: G1}, {owner: OWNER, caller: G2}]});
  assert.deepEqual(await permissionCandidates(db, W2), {through: 130_000_000, candidates: []}, 'swept, none granted: empty');
  // the same events again (a re-run, or backfill and forward overlapping) are stored once; coverage only moves forward
  await run(db, permissionSql(permissionRows([log(W1, OWNER, G2, true, 126_639_306, 1)], WALLETS), {through: 129_000_000}));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM njc_cat_permissions').first()).n, 4);
  assert.equal((await permissionCandidates(db, W1)).through, 130_000_000);
  assert.deepEqual(await permissionCandidates(d1(new DatabaseSync(':memory:')), W1), {unread: GRANTS_UNREAD}, 'no tables (0027 not applied): unread');
  assert.deepEqual(await permissionCandidates(undefined, W1), {unread: GRANTS_UNREAD});
  assert.equal(GRANTS_UNREAD, 'Granted signers: couldn\'t read right now.');
});

test('the SQL: quotes escaped, events inserted once, coverage upserted; migration 0027 holds the same statements', () => {
  const [ins, cov, upd] = permissionSql([{wallet: W1, cat: 1, owner: OWNER, caller: G2, granted: 1, block: 5, logIndex: 0, tx: "0x'"}], {added: [{wallet: W1, cat: 1}], through: 9});
  assert.match(ins, /^INSERT OR IGNORE INTO njc_cat_permissions .* VALUES \('0x1479.*', 1, '0xff12.*', '0x7978.*', 1, 5, 0, '0x'''\)$/);
  assert.match(cov, /ON CONFLICT\(wallet\) DO UPDATE SET through_block=excluded.through_block$/); assert.equal(upd, 'UPDATE njc_cat_permission_sweep SET through_block=9 WHERE through_block<9');
  const norm = t => t.replace(/--[^\n]*\n/g, '').replace(/\s+/g, ' ').replace(/;\s*/g, ';').trim();
  assert.equal(norm(readFileSync(new URL('./migrations/0027-cat-permissions.sql', import.meta.url), 'utf8')), norm(PERM_SQL.join(';') + ';'));
});

// A fake chain for the sweep: the head, and getLogs answered from `events` by address (or none: every wallet) and block range.
function chain(head, events) {
  const calls = [];
  const rpc = async (method, params) => { calls.push([method, params[0]]);
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    const {address, topics, fromBlock, toBlock} = params[0]; assert.deepEqual(topics, [PERMISSION_UPDATED]);
    if (address) assert.ok(Number(toBlock) - Number(fromBlock) < 10_000_000, 'one address: windows of 10M at most'); else assert.ok(Number(toBlock) - Number(fromBlock) < 5_000, 'no address: 5,000 blocks at most');
    return events.filter(e => (!address || e.address === address) && Number(e.blockNumber) >= Number(fromBlock) && Number(e.blockNumber) <= Number(toBlock)); };
  return {rpc, calls};
}

test('the sweep: backfill each wallet once, then forward chain-wide; rows D1 refuses wait in the state and go with the next run', async () => {
  const events = [log(W1, EARLIER, G1, true, 121_156_745), log(W1, OWNER, G2, true, 126_639_306), log(OTHER, OWNER, G2, true, 126_000_000)];
  const state = {}, sqls = [], db = await freshDb();
  let refuse = 'Error: no such table: njc_cat_permissions';
  const write = text => { sqls.push(text); if (refuse) throw Object.assign(Error('wrangler failed'), {stderr: refuse}); return run(db, text.trim().replace(/;$/, '').split(';\n')); };
  const c1 = chain(130_000_000, events);
  const r1 = await sweep({state, wallets: WALLETS, rpc: c1.rpc, write, pause: 0});
  assert.deepEqual([r1.backfilled, r1.windows, r1.found, r1.pending, r1.written, r1.through], [2, 0, 2, 2, false, 130_000_000]);
  assert.match(r1.waiting, /no such table/);
  assert.equal(c1.calls.filter(([m, p]) => m === 'eth_getLogs' && p.address).length, 2 + 2, 'two 10M windows per wallet (115.9M to 130M)');
  assert.deepEqual(Object.keys(state.backfilled).sort(), [W1, W2].sort()); assert.equal(state.pending.length, 2); assert.equal(state.forward, 130_000_001);
  // the next run: 12,000 new blocks forward in 3 windows, a new grant on W2 found; D1 takes everything now
  refuse = null;
  const c2 = chain(130_012_000, [...events, log(W2, OWNER, G1, true, 130_011_000)]);
  const r2 = await sweep({state, wallets: WALLETS, rpc: c2.rpc, write: t => { sqls.push(t); return run(db, t.trim().replace(/;$/, '').split(';\n')); }, pause: 0});
  assert.deepEqual([r2.backfilled, r2.windows, r2.found, r2.pending, r2.written, r2.through], [0, 3, 1, 3, true, 130_012_000]);
  assert.ok(c2.calls.every(([m, p]) => m !== 'eth_getLogs' || !p.address), 'no backfill again');
  assert.deepEqual([state.pending, state.added, state.written], [[], [], 3]);
  assert.deepEqual(await permissionCandidates(db, W1), {through: 130_012_000, candidates: [{owner: EARLIER, caller: G1}, {owner: OWNER, caller: G2}]});
  assert.deepEqual(await permissionCandidates(db, W2), {through: 130_012_000, candidates: [{owner: OWNER, caller: G1}]});
  // a Cat wallet that appears later is backfilled from its creation to where the forward read stands; dry runs write nothing
  const W3 = '0x' + '33'.repeat(20), dryState = JSON.parse(JSON.stringify(state)), c3 = chain(130_012_000, [log(W3, OWNER, G2, true, 130_005_000)]);
  const r3 = await sweep({state: dryState, wallets: {...WALLETS, [W3]: {cat: 3, created: 130_000_500}}, rpc: c3.rpc, write: () => assert.fail('dry'), dry: true, pause: 0});
  assert.deepEqual([r3.backfilled, r3.found, r3.written], [1, 1, false]);
});
