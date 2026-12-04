// partner_standing and latens_stake (KB 12-03 "what about $LTNS etc"): a Cat's partner tokens, the levels they give, and
// $LTNS staking steps sent through the Cat's own wallet. Fake chain and fetch; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerStanding, PARTNER_TOKENS} from './partner-tokens.mjs';
import {latensStake, parseLtns} from './latens-stake.mjs';

const CATW = '0xc0b60dd250e1f8baaf1011b70e1ee298b8258e06', HOLDER = '0x' + '48'.repeat(20);
const hex = n => '0x' + BigInt(n).toString(16).padStart(64, '0'), E = 10n ** 18n;
const fetcher = async url => {
  if (url.includes('latens.trade')) return {ok: true, json: async () => ({standing: {walletBalanceTokens: 50000, stakedBalanceTokens: 60000,
    tier: {label: 'Verified Holder', deskFeeBps: 75, brokerLimit15m: 75}, nextTier: {label: 'Priority', deskFeeBps: 50, minTokens: 1000000}, tokensToNextTier: 890000}})};
  const token = url.split('/').pop();
  const usd = {[PARTNER_TOKENS.ZOLVA.token]: '0.0001', [PARTNER_TOKENS.UPOCH.token]: '0.00008', [PARTNER_TOKENS.QHOOKS.token]: '0.0003'}[token];
  return {ok: true, json: async () => ({pairs: [{chainId: 'robinhood', baseToken: {address: token}, priceUsd: usd, liquidity: {usd: 9000}},
    {chainId: 'base', baseToken: {address: token}, priceUsd: '99', liquidity: {usd: 1e9}}]})};
};

test('partner_standing: each partner\'s level and the next one, for a Cat\'s own wallet', async () => {
  let asked;
  const rpc = async calls => { asked = calls; return [hex(300000n * E), hex(400000n * E), hex(700000n * E), hex(150000n * E)]; };
  const r = await partnerStanding({cat: 1}, {rpc, catWallet: async () => CATW, fetcher});
  assert.equal(r.wallet, CATW); assert.equal(r.cat, 'JazzCat #1');
  assert.equal(asked.length, 4, 'ZOLVA held, Upoch held and staked, QHOOKS held');
  const by = Object.fromEntries(r.partners.map(p => [p.token, p]));
  assert.match(by.$LTNS.level, /Verified Holder: Latens fee 0\.75%/); assert.equal(by.$LTNS.next.more, 890000);
  assert.match(by.ZOLVA.level, /^Holder/, '300,000 ZOLVA at $0.0001 is $30: Holder ($25), not Pro ($150)'); assert.equal(by.ZOLVA.next.needUsd, 150);
  assert.match(by.Upoch.level, /^Tier 1/, '400k held + 700k staked = 1.1M'); assert.equal(by.Upoch.next.staked, true);
  assert.match(by.$QHOOKS.level, /40% swap cashback/);
  assert.equal(by.ZOLVA.priceUsd, 0.0001, 'the Robinhood Chain pair, never another chain\'s');
  await assert.rejects(partnerStanding({cat: 9999}, {rpc, fetcher}), /1 to 5678/);
  await assert.rejects(partnerStanding({}, {rpc, fetcher}), /cat number or a wallet/);
});

test('latens_stake: steps go through the Cat\'s wallet, within what it holds', async () => {
  const facts = {cat: '1', owner: HOLDER, rhWallet: CATW};
  const rpc = async () => [hex(150000n * E), hex(0n), hex(0n)];
  const read = await latensStake({action: 'read', cat: 1}, {facts, rpc});
  assert.match(read.now.level, /Verified Holder/); assert.match(read.next, /850,000 more \$LTNS/);
  const st = await latensStake({action: 'stake', cat: 1, amount: '100000'}, {facts, rpc});
  assert.equal(st.steps.length, 2);
  for (const s of st.steps) { assert.equal(s.to, CATW, 'sent to the Cat\'s wallet'); assert.equal(s.from, HOLDER); assert.ok(s.data.startsWith('0x51945447'), 'execute'); }
  assert.ok(st.steps[0].data.includes(PARTNER_TOKENS.LTNS.token.slice(2)) && st.steps[0].data.includes('095ea7b3'), 'approve on the $LTNS contract');
  assert.ok(st.steps[1].data.includes(PARTNER_TOKENS.LTNS.staking.slice(2)) && st.steps[1].data.includes('a694fc3a'), 'stake on Latens\'s staking contract');
  await assert.rejects(latensStake({action: 'stake', cat: 1, amount: '200000'}, {facts, rpc}), /holds 150,000 \$LTNS/);
  await assert.rejects(latensStake({action: 'withdraw', cat: 1, amount: '1'}, {facts, rpc}), /0 \$LTNS staked/);
  await assert.rejects(latensStake({action: 'claim', cat: 1}, {facts, rpc}), /no staking rewards/);
  assert.equal(parseLtns('2500.5'), 2500n * E + 5n * 10n ** 17n);
  assert.throws(() => parseLtns('-1'), /amount/); assert.throws(() => parseLtns('0'), /more than 0/);
});
