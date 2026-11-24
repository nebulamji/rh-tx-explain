import test from 'node:test';
import assert from 'node:assert/strict';
import {jazzHolders, holderRow, JAZZ_STAKE_VAULT, JAZZ_TIMED_VAULT} from './jazz-holders.mjs';
import {JAZZ_CURVE, JAZZ_MINT_BLOCK} from './jazz-fees.mjs';
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0'), J = n => '0x' + (BigInt(n) * 10n ** 18n).toString(16);
const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), ZERO = '0x' + '0'.repeat(40);
const T0 = 1_790_000_000, DAY = 86400;
// block b happens at T0 + (b - mint) days, so days are easy to read
const tx = (b, i, from, to, n) => ({blockNumber: '0x' + (JAZZ_MINT_BLOCK + b).toString(16), logIndex: '0x' + i.toString(16), topics: ['0xddf2', pad(from), pad(to)], data: J(n)});
const LOGS = [
  tx(0, 0, ZERO, JAZZ_CURVE, 1_000_000_000),
  tx(1, 0, JAZZ_CURVE, A, 150_000),   // A: holder from day 1, above the minimum from day 1
  tx(2, 0, JAZZ_CURVE, B, 50_000),    // B: holder from day 2, below the minimum
  tx(5, 0, A, JAZZ_CURVE, 60_000),    // A drops to 90K on day 5: holding age resets
  tx(8, 0, JAZZ_CURVE, A, 20_000),    // A back to 110K on day 8
  tx(9, 0, B, B, 50_000),             // self-transfer changes nothing
];
const rpc = async calls => calls.map(([m, p]) => {
  if (m === 'eth_blockNumber') return '0x' + (JAZZ_MINT_BLOCK + 10).toString(16);
  if (m === 'eth_getLogs') return LOGS.filter(l => BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock));
  if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (T0 + Number(BigInt(p[0]) - BigInt(JAZZ_MINT_BLOCK)) * DAY).toString(16)};
  return null;
});
test('holding age resets when the balance falls under the minimum; the curve and zero address are not holders', async () => {
  const r = await jazzHolders({rpc, clock: () => (T0 + 10 * DAY) * 1000});
  assert.equal(r.holders, 2); assert.equal(r.atOrAboveMinimum, 1);
  const a = r.rows.find(x => x.address === A), b = r.rows.find(x => x.address === B);
  assert.equal(a.balance, 110000); assert.equal(a.daysHolding, 9); assert.equal(a.aboveMinimum, true); assert.equal(a.daysAboveMinimum, 2);
  assert.equal(a.firstReceived, new Date((T0 + DAY) * 1000).toISOString());
  assert.equal(b.balance, 50000); assert.equal(b.daysHolding, 8); assert.equal(b.aboveMinimum, false); assert.equal(b.aboveMinimumSince, null);
  assert.equal(holderRow(r, A.toUpperCase().replace('0X', '0x')).daysAboveMinimum, 2);
  assert.equal(holderRow(r, '0x' + 'c'.repeat(40)).holder, false);
  assert.throws(() => holderRow(r, 'nope'), /address/);
});
test('a failed log read is an error, never an empty holder list', async () => {
  await assert.rejects(jazzHolders({rpc: async calls => calls.map(([m]) => m === 'eth_blockNumber' ? '0x' + (JAZZ_MINT_BLOCK + 10).toString(16) : null)}), /could not be read/);
});
// A TimedStakeVault read: positionsOf(owner) lists ids, position(id) is 9 words (owner, lockDays, withdrawn, activation,
// lockEnd, requestedAt, settledAt, amount, unit).
const u64 = n => BigInt(n).toString(16).padStart(64, '0');
const timedVault = positions => ([m, p]) => {
  if (m !== 'eth_call') return undefined;
  const {to, data} = p[0]; assert.equal(to, JAZZ_TIMED_VAULT);
  if (data.startsWith('0xf867d46b')) { const who = '0x' + data.slice(-40), ids = Object.keys(positions).filter(id => positions[id].owner === who); return '0x' + u64(32) + u64(ids.length) + ids.map(u64).join(''); }
  if (data.startsWith('0xf7a95a9e')) { const q = positions[Number(BigInt('0x' + data.slice(10)))]; return '0x' + [0, 90, q.withdrawn ? 1 : 0, 0, 0, 0, 0].map(u64).join('') + u64(BigInt(q.amount) * 10n ** 18n) + u64(1); }
  return null;
};
const chainWith = (logs, onCall) => async calls => Promise.all(calls.map(async ([m, p]) => {
  const c = onCall([m, p]); if (c !== undefined) return c;
  if (m === 'eth_getLogs') return logs.filter(l => BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock));
  return (await rpc([[m, p]]))[0];
}));
test('a TimedStakeVault read (vault: the retired wrapper) still replays: staked JAZZ counts as held, the holding age keeps running, rewards add, income sent in is no one\'s stake', async () => {
  const V = JAZZ_TIMED_VAULT, C = '0x' + 'c'.repeat(40);
  const logs = [...LOGS,
    tx(9, 1, A, V, 100_000),            // A stakes 100K of 110K on day 9
    tx(9, 2, JAZZ_CURVE, C, 6_000),
    tx(9, 3, C, V, 5_000),              // C sends 5K straight in (income, not a stake)
    tx(10, 0, V, A, 2_000),             // A claims 2K of JAZZ rewards
    tx(10, 1, V, A, 40_000),            // then withdraws a 40K position: the vault still holds 60K for A
  ];
  const r = await jazzHolders({vault: V, clock: () => (T0 + 10 * DAY) * 1000, rpc: chainWith(logs, timedVault({1: {owner: A, amount: 60_000}, 2: {owner: A, amount: 40_000, withdrawn: true}}))});
  const a = r.rows.find(x => x.address === A), c = r.rows.find(x => x.address === C);
  assert.equal(r.stakeVault, V); assert.equal(r.rows.some(x => x.address === V), false);
  assert.equal(a.balance, 112000); assert.equal(a.staked, 60000); assert.equal(a.daysAboveMinimum, 2); assert.equal(a.daysHolding, 9);
  assert.equal(c.balance, 1000); assert.equal(c.staked, 0);
});
// $JAZZ's StakeKit vault: staked(who) is one word.
const directVault = stakes => ([m, p]) => {
  if (m !== 'eth_call') return undefined;
  const {to, data} = p[0]; assert.equal(to, JAZZ_STAKE_VAULT); assert.ok(data.startsWith('0x98807d84'));
  return '0x' + u64(BigInt(stakes['0x' + data.slice(-40)] || 0) * 10n ** 18n);
};
test('by default JAZZ staked in $JAZZ\'s StakeKit vault counts as held, like the site\'s holder check: no tier is lost by staking, nothing counted twice', async () => {
  const logs = [...LOGS, tx(9, 1, A, JAZZ_STAKE_VAULT, 100_000)]; // A stakes 100K of 110K directly
  const r = await jazzHolders({clock: () => (T0 + 10 * DAY) * 1000, rpc: chainWith(logs, directVault({[A]: 100_000}))});
  const a = r.rows.find(x => x.address === A);
  assert.equal(r.stakeVault, JAZZ_STAKE_VAULT);
  assert.equal(a.balance, 110000); assert.equal(a.staked, 100000); assert.equal(a.aboveMinimum, true); assert.equal(a.daysAboveMinimum, 2);
  assert.equal(r.rows.some(x => x.address === JAZZ_STAKE_VAULT), false);
});
test('the retired TimedStakeVault is never a holder, and what it deposits into the StakeKit vault is no one\'s stake', async () => {
  const W = JAZZ_TIMED_VAULT, logs = [...LOGS, tx(9, 1, A, W, 10_000), tx(9, 2, W, JAZZ_STAKE_VAULT, 10_000)];
  const r = await jazzHolders({clock: () => (T0 + 10 * DAY) * 1000, rpc: chainWith(logs, directVault({}))});
  const a = r.rows.find(x => x.address === A);
  assert.equal(a.balance, 100000); assert.equal(a.staked, 0);
  assert.equal(r.rows.some(x => x.address === W || x.address === JAZZ_STAKE_VAULT), false);
});
test('a failed staked read is an error, never a missing stake', async () => {
  const logs = [...LOGS, tx(9, 1, A, JAZZ_STAKE_VAULT, 100_000)];
  await assert.rejects(jazzHolders({rpc: chainWith(logs, ([m]) => m === 'eth_call' ? null : undefined)}), /Staked balances could not be read/);
});
