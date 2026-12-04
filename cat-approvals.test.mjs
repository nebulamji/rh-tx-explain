// Open approvals on a Cat's wallet (12-04): candidates from the sweep are checked live; only open ones are listed, and the
// ones an earlier holder gave are flagged. Fake chain; in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {catApprovals, revokeSteps, CITY_GUARDS, unpermitData} from './cat-approvals.mjs';
import {PERM_SQL} from './cat-permissions.mjs';
import {keccak_256} from '@noble/hashes/sha3';

const W = '0x' + 'c4'.repeat(20), USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', NFT = '0x' + 'aa'.repeat(20), THIEF = '0x' + 'de'.repeat(20), ROUTER = '0xcaf681a66d020601342297493863e78c959e5cb2';
const hex = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const strw = s => '0x' + (32).toString(16).padStart(64, '0') + s.length.toString(16).padStart(64, '0') + Buffer.from(s).toString('hex').padEnd(64, '0');
async function db(rows, held) {
  const d = d1(new DatabaseSync(':memory:'));
  await d.prepare('CREATE TABLE njc_cat_approvals (cat INTEGER NOT NULL, wallet TEXT NOT NULL, token TEXT NOT NULL, spender TEXT NOT NULL, kind TEXT NOT NULL, token_id TEXT, block INTEGER NOT NULL, tx TEXT NOT NULL, PRIMARY KEY (cat, token, spender, kind, tx))').run();
  await d.prepare('CREATE TABLE njc_cat_held (cat INTEGER PRIMARY KEY, since_block INTEGER NOT NULL, owner TEXT NOT NULL)').run();
  for (const r of rows) await d.prepare('INSERT INTO njc_cat_approvals VALUES (?,?,?,?,?,?,?,?)').bind(7, W, r.token, r.spender, r.kind, r.tokenId ?? null, r.block, r.tx).run();
  if (held) await d.prepare('INSERT INTO njc_cat_held VALUES (?,?,?)').bind(7, held, '0x' + '11'.repeat(20)).run();
  return d;
}
// The chain for the permission read too: the Cat's owner (ownerOf on JazzCats), its code and nonce, permissions(owner, caller)
// (true for the live grants), and a test isValidSignature on each grantee (none answer: no ERC-1271). Logs are never read here.
const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', HOLDER = '0x' + '11'.repeat(20), PU = '0x394777a58092892d136a90c4bb7e4350c72ac50fba6a0208128677f36527dcf5';
const rpc = (live, grants = []) => async calls => calls.map(([m, p]) => {
  if (m === 'eth_blockNumber' || m === 'eth_getLogs') throw Error('the worker never reads logs for permissions');
  if (m === 'eth_getCode') return p[0] === HOLDER ? '0x' : '0x6080';
  if (m === 'eth_getTransactionCount') return '0x5';
  const {to, data} = p[0];
  if (to === JAZZCATS && data.startsWith('0x6352211e')) return '0x' + HOLDER.slice(2).padStart(64, '0');
  if (data.startsWith('0x1f9838b5')) return hex(grants.some(g => g.on && data.includes(g.owner.slice(2)) && data.includes(g.caller.slice(2))) ? 1 : 0);
  if (data.startsWith('0x1626ba7e')) return null;
  return data.startsWith('0x95d89b41') ? strw(to === USDG ? 'USDG' : 'CATS') : data.startsWith('0x313ce567') ? hex(to === USDG ? 6 : 0) : live(to, data); });

test('a seller\'s leftover USDG approval and operator approval are flagged; a used-up approval is not listed', async () => {
  const d = await db([
    {token: USDG, spender: THIEF, kind: 'erc20', block: 100, tx: '0x01'},
    {token: USDG, spender: ROUTER, kind: 'erc20', block: 300, tx: '0x02'},
    {token: NFT, spender: THIEF, kind: 'all', block: 120, tx: '0x03'}], 200);
  const r = await catApprovals({db: d, cat: 7, wallet: W, rpc: rpc((to, data) => to === USDG && data.includes(THIEF.slice(2)) ? hex(10_000_000) : to === USDG ? hex(0) : hex(1))});
  assert.equal(r.open, 2); assert.equal(r.setBeforeThisHolder, 2); assert.equal(r.holderSinceBlock, 200);
  const usdg = r.approvals.find(a => a.token === USDG); assert.equal(usdg.covers, '10 USDG'); assert.equal(usdg.setBeforeThisHolder, true);
  assert.match(r.approvals.find(a => a.kind === 'all').covers, /every token/);
  assert.ok(!r.approvals.some(a => a.spender === ROUTER), 'a spent approval is gone');
});
test('unlimited, the latest approval per pair wins, no rows, unreadable tables', async () => {
  const d = await db([{token: USDG, spender: ROUTER, kind: 'erc20', block: 300, tx: '0x02'}, {token: USDG, spender: ROUTER, kind: 'erc20', block: 400, tx: '0x04'}], 350);
  const r = await catApprovals({db: d, cat: 7, wallet: W, rpc: rpc(() => '0x' + 'f'.repeat(64))});
  assert.equal(r.approvals.length, 1); assert.equal(r.approvals[0].covers, 'unlimited'); assert.equal(r.approvals[0].setAt.tx, '0x04'); assert.equal(r.approvals[0].setBeforeThisHolder, false);
  assert.equal(r.approvals[0].spenderIs, 'Uniswap SwapRouter02');
  assert.equal((await catApprovals({db: await db([], null), cat: 7, wallet: W, rpc: rpc(() => hex(0))})).open, 0);
  assert.match((await catApprovals({db: d1(new DatabaseSync(':memory:')), cat: 7, wallet: W, rpc: rpc(() => hex(0))})).error, /not read/);
});

test('revoke: one unsigned step per open approval, through the Cat wallet, from the holder', async () => {
  const d = await db([{token: USDG, spender: THIEF, kind: 'erc20', block: 100, tx: '0x01'}, {token: NFT, spender: THIEF, kind: 'all', block: 120, tx: '0x03'}], 200);
  const read = await catApprovals({db: d, cat: 7, wallet: W, rpc: rpc(() => hex(1))});
  const steps = revokeSteps(read, {owner: '0x' + '48'.repeat(20), rhWallet: W});
  assert.equal(steps.length, 2);
  for (const s of steps) { assert.equal(s.to, W); assert.ok(s.data.startsWith('0x51945447')); }
  assert.ok(steps[0].data.includes('095ea7b3') && steps[0].data.includes(THIEF.slice(2)));
  assert.ok(steps[1].data.includes('a22cb465'));
});

// The sweep's record in D1 (cat-permissions.mjs): PermissionUpdated events for W, and W swept up to `through` (null: not swept).
async function withGrants(d, grants, through = 129_999_999) {
  for (const x of PERM_SQL) await d.prepare(x).run();
  if (through != null) await d.prepare('INSERT INTO njc_cat_permission_sweep VALUES (?,?,?)').bind(W, 7, through).run();
  for (const [i, g] of grants.entries()) await d.prepare('INSERT INTO njc_cat_permissions VALUES (?,?,?,?,?,?,?,?)').bind(W, 7, g.owner, g.caller, g.on ? 1 : 0, g.block, 0, '0x' + String(i).padStart(64, '0')).run();
  return d;
}
const watch = (inner, seen) => async calls => { seen.push(...calls.map(([m]) => m)); return inner(calls); };

test('Tokenbound permissions from D1, each confirmed live: a City guard the holder granted counts as open (never "0 open" while one is live); an earlier holder\'s does not; no log reads', async () => {
  const GUARD2 = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49', GUARD1 = '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9', EARLIER = '0x' + 'b7'.repeat(20);
  const grants = [{owner: EARLIER, caller: GUARD1, on: true, block: 121_000_000}, {owner: HOLDER, caller: GUARD1, on: true, block: 122_000_000},
    {owner: HOLDER, caller: GUARD1, on: false, block: 126_000_000}, {owner: HOLDER, caller: GUARD2, on: true, block: 126_000_000}], seen = [];
  const live = grants.filter(g => !(g.owner === HOLDER && g.caller === GUARD1));
  const r = await catApprovals({db: await withGrants(await db([], null), grants), cat: 7, wallet: W, rpc: watch(rpc(() => hex(0), live), seen)});
  assert.equal(r.approvalsOpen, 0); assert.equal(r.permissionsLive, 1); assert.equal(r.open, 1, 'never 0 open while a permission is live');
  assert.equal(r.permissionsReadThrough, 129_999_999);
  assert.deepEqual(r.permissions.map(p => p.signer).sort(), [GUARD1, GUARD2].sort(), 'the revoked pair (latest event: off) is not a candidate');
  assert.ok(!seen.includes('eth_getLogs') && !seen.includes('eth_blockNumber'), 'no log reads from the worker');
  assert.equal(seen.filter(m => m === 'eth_call').length >= 2, true);
  const g2 = r.permissions.find(p => p.signer === GUARD2), g1 = r.permissions.find(p => p.signer === GUARD1);
  assert.deepEqual([g2.name, g2.effectiveNow, g2.type, g2.erc1271Test], ['City guard v2', true, 'contract', 'reverted']);
  assert.equal(g2.can, 'A City guard this wallet\'s holder granted: a contract that acts only within its own rules and can\'t sign for the wallet.');
  assert.equal(g1.effectiveNow, false); assert.match(g1.can, /^Not in force now/);
  assert.match(r.permissionsNote, /wallet_pq_check/); assert.equal(r.signatures, 'wallet_pq_check');
  assert.equal(CITY_GUARDS['0xe3655432a5a5f5de6e95b2cd704c2cb5359f6378'].name, 'City TradeBridge guard');
  // revoke: the live permission gets the holder's own setPermissions([guard], [false]) call to the wallet; the earlier holder's none
  const steps = revokeSteps(r, {owner: HOLDER, rhWallet: W}), un = steps.filter(s => s.data.startsWith(unpermitData(GUARD2).slice(0, 10)));
  assert.equal(un.length, 1); assert.equal(un[0].to, W); assert.equal(un[0].from, HOLDER); assert.equal(un[0].data, unpermitData(GUARD2));
  assert.equal(unpermitData(GUARD2).slice(0, 10), '0x' + Buffer.from(keccak_256(new TextEncoder().encode('setPermissions(address[],bool[])'))).toString('hex').slice(0, 8));
  assert.match(un[0].what, /City guard v2 \(what it does for this Cat stops/);
  // a candidate D1 still lists but the chain says is no longer granted (revoked since the sweep read): not listed
  const gone = await catApprovals({db: await withGrants(await db([], null), grants), cat: 7, wallet: W, rpc: rpc(() => hex(0), [])});
  assert.deepEqual([gone.open, gone.permissionsLive, gone.permissions], [0, 0, []]);
  // swept, no grants at all: 0 open, and not even an owner read
  const quiet = [], none = await catApprovals({db: await withGrants(await db([], null), []), cat: 7, wallet: W, rpc: watch(rpc(() => hex(0)), quiet)});
  assert.deepEqual([none.open, none.permissionsLive, none.permissions], [0, 0, []]); assert.deepEqual(quiet, []);
});

test('permissions that can\'t be read never fail cat_approvals: it answers with the approvals and says so plainly', async () => {
  const approval = [{token: USDG, spender: THIEF, kind: 'erc20', block: 100, tx: '0x01'}], open = (to, data) => to === USDG ? hex(5_000_000) : hex(0);
  const check = (r, re) => { assert.equal(r.error, undefined); assert.equal(r.open, 1); assert.equal(r.approvalsOpen, 1); assert.equal(r.permissions, null); assert.equal(r.permissionsLive, null);
    assert.match(r.permissionsUnread, re); assert.match(r.openCounts, /open approvals only/); };
  // the migration not applied yet (no tables)
  check(await catApprovals({db: await db(approval, null), cat: 7, wallet: W, rpc: rpc(open)}), /^Granted signers: couldn't read right now\.$/);
  // the wallet not swept yet
  check(await catApprovals({db: await withGrants(await db(approval, null), [], null), cat: 7, wallet: W, rpc: rpc(open)}), /^Granted signers: not read for this wallet\./);
  // the confirming eth_call not answering
  const d = await withGrants(await db(approval, null), [{owner: HOLDER, caller: THIEF, on: true, block: 126_000_000}]);
  check(await catApprovals({db: d, cat: 7, wallet: W, rpc: async calls => { if (calls.some(([, p]) => String(p?.[0]?.data || '').startsWith('0x1f9838b5'))) throw Error('down'); return rpc(open)(calls); }}), /couldn't read right now/);
});
