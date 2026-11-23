import test from 'node:test';
import assert from 'node:assert/strict';
import {jazzHolders, holderRow, JAZZ_STAKE_VAULT} from './jazz-holders.mjs';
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
test('staking is not an exit: staked JAZZ counts as held, the holding age keeps running, rewards add, income sent in is no one\'s stake', async () => {
  const V = JAZZ_STAKE_VAULT, C = '0x' + 'c'.repeat(40);
  const logs = [...LOGS,
    tx(9, 1, A, V, 100_000),            // A stakes 100K of 110K on day 9
    tx(9, 2, JAZZ_CURVE, C, 6_000),
    tx(9, 3, C, V, 5_000),              // C sends 5K straight in (income, not a stake)
    tx(10, 0, V, A, 2_000),             // A claims 2K of JAZZ rewards
    tx(10, 1, V, A, 40_000),            // then unstakes 40K: the vault still holds 60K for A
  ];
  const onChain = {[A]: 60_000n, [C]: 0n};
  const r = await jazzHolders({clock: () => (T0 + 10 * DAY) * 1000, rpc: async calls => Promise.all(calls.map(async ([m, p]) => {
    if (m === 'eth_call') { const who = '0x' + p[0].data.slice(-40); assert.equal(p[0].to, V); return '0x' + (((onChain[who] ?? 0n)) * 10n ** 18n).toString(16).padStart(64, '0'); }
    if (m === 'eth_getLogs') return logs.filter(l => BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock));
    return (await rpc([[m, p]]))[0];
  }))});
  const a = r.rows.find(x => x.address === A), c = r.rows.find(x => x.address === C);
  assert.equal(r.stakeVault, V); assert.equal(r.rows.some(x => x.address === V), false);
  assert.equal(a.balance, 112000); assert.equal(a.staked, 60000); assert.equal(a.daysAboveMinimum, 2); assert.equal(a.daysHolding, 9);
  assert.equal(c.balance, 1000); assert.equal(c.staked, 0);
});
test('a failed staked read is an error, never a missing stake', async () => {
  const logs = [...LOGS, tx(9, 1, A, JAZZ_STAKE_VAULT, 100_000)];
  await assert.rejects(jazzHolders({rpc: async calls => Promise.all(calls.map(async ([m, p]) => m === 'eth_call' ? null
    : m === 'eth_getLogs' ? logs.filter(l => BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock))
    : (await rpc([[m, p]]))[0]))}), /Staked balances could not be read/);
});
