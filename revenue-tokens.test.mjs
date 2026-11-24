// Hookr revenue tokens, shaped on AGENT CITYr (0x56dc…8547) as read 2026-11-23: its creator deposited a 100 AGENT CITY
// bonus against 117.59 AGENT CITY its doors delivered, so 46% of that asset's income was the creator's own top-up.
import test from 'node:test'; import assert from 'node:assert/strict';
import {revenueTokens, TOKENIZERS} from './revenue-tokens.mjs';
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0'), u = n => BigInt(n).toString(16).padStart(64, '0');
const TOKEN = '0x56dcaec2dec56a8b6eb3f2dbbabb276b17648547', CREATOR = '0x9a91f71dd392953f93553dd877b2e50cccba02b4', OTHER = '0x' + 'b'.repeat(40);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ACITY = '0x878fbde429e1b21522735ed9dcf25e752a119284';
const SYNC = '0x' + '11'.repeat(32), BONUS_ID = '0x' + '22'.repeat(32);
const INCOME = '0xdacbe98cd2d30ca5d448bc75018a7e771182393cfd3fe25b1aeb8804891617ba', BONUS = '0x6cd1d240f14a42b74728997435422a0ac5f57bea21d2ca312f7037927c577a61';
const log = (address, topics, data, block, tx = '0x' + block.toString(16)) => ({address, topics, data, blockNumber: '0x' + block.toString(16), transactionHash: tx});
const str = s => '0x' + u(32) + u(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const LOGS = [
  log(TOKENIZERS[0].address, [TOKENIZERS[0].tokenized, pad(TOKEN), pad(CREATOR)], '0x', 116818352),
  log(TOKEN, [INCOME, '0x' + u(1), SYNC], '0x' + u(97111n) + u(0), 116900000),
  log(TOKEN, [INCOME, '0x' + u(2), SYNC], '0x' + u(117590278702568276308n) + u(0), 116900001),
  log(TOKEN, [INCOME, '0x' + u(2), BONUS_ID], '0x' + u(100n * 10n ** 18n) + u(0), 116836111),
  log(TOKEN, [BONUS, pad(CREATOR), '0x' + u(2)], '0x' + u(100n * 10n ** 18n), 116836111, '0x4357'),
];
const call = (to, data) => {
  if (to === TOKEN && data === '0x95d89b41') return str('AGENT CITYr');
  if (to === TOKEN && data === '0xeafe7a74') return '0x' + u(3);
  if (to === TOKEN && data === '0xef7418a2') return BONUS_ID;
  if (to === TOKEN && data.startsWith('0xaa9239f5')) return '0x' + ['0'.repeat(40), USDG.slice(2), ACITY.slice(2)][Number(BigInt('0x' + data.slice(10)))].padStart(64, '0') + u(5) + u(6);
  if (to === USDG) return data === '0x95d89b41' ? str('USDG') : '0x' + u(6);
  if (to === ACITY) return data === '0x95d89b41' ? str('AGENT CITY') : '0x' + u(18);
  return null;
};
const rpc = async calls => calls.map(([m, p]) => m === 'eth_blockNumber' ? '0x' + (121800000).toString(16)
  : m === 'eth_getLogs' ? LOGS.filter(l => l.address === p[0].address && (!p[0].topics?.[0] || l.topics[0] === p[0].topics[0]) && BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock))
  : m === 'eth_call' ? call(p[0].to, p[0].data) : null);

test('a creator top-up is flagged and its share of the asset\'s income is stated', async () => {
  const r = await revenueTokens({rpc});
  assert.equal(r.tokens.length, 1); assert.equal(r.flagged, 1);
  const [t] = r.tokens;
  assert.equal(t.symbol, 'AGENT CITYr'); assert.equal(t.creator, CREATOR); assert.equal(t.creatorTopUp, true);
  assert.deepEqual(t.income.map(i => [i.asset, i.bonusShare]), [['USDG', 0], ['AGENT CITY', 46]]);
  assert.equal(t.income[0].sync, 0.097111);
  assert.deepEqual(t.bonusDeposits.map(d => [d.from, d.byCreator, d.asset, d.amount, d.tx]), [[CREATOR, true, 'AGENT CITY', 100, '0x4357']]);
  assert.match(t.verdict, /^creator topped up: 100 AGENT CITY/);
});

test('a bonus from someone other than the creator is income, not a top-up', async () => {
  LOGS[4] = log(TOKEN, [BONUS, pad(OTHER), '0x' + u(2)], '0x' + u(100n * 10n ** 18n), 116836111, '0x4357');
  const [t] = (await revenueTokens({rpc})).tokens;
  assert.equal(t.creatorTopUp, false); assert.equal(t.verdict, 'bonus income from wallets other than the creator');
});
