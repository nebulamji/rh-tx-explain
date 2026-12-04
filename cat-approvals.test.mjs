// Open approvals on a Cat's wallet (12-04): candidates from the sweep are checked live; only open ones are listed, and the
// ones an earlier holder gave are flagged. Fake chain; in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {catApprovals, revokeSteps} from './cat-approvals.mjs';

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
const rpc = live => async calls => calls.map(([, [{to, data}]]) => data.startsWith('0x95d89b41') ? strw(to === USDG ? 'USDG' : 'CATS') : data.startsWith('0x313ce567') ? hex(to === USDG ? 6 : 0) : live(to, data));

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
