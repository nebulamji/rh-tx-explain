import test from 'node:test';
import assert from 'node:assert/strict';
import {gpuRent, feeSplit} from './latens-rent.mjs';
import {JAZZ_FEE_FLOW} from './airport-fly.mjs';

const PAYER = '0x' + '12'.repeat(20), CATW = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', TREAS = '0x304ba12941910e932ed92d650a66391f527d2d29';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const base = {offerId: 'vast:dedicated_instance:62621650', hours: 1, sshPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOnjcQ test', payer: PAYER, cat: 1};
const catWallet = async () => CATW;
const quote = {status: 402, json: async () => ({quote: {gpuModel: 'RTX 2080 Ti', gpuCount: 2, durationHours: 1, region: 'US'},
  accepts: [{scheme: 'evm-transfer', tokenAddress: USDG, recipient: TREAS, maxAmountRequired: '210000', amountFormatted: '0.21', quoteId: 'q1', expiresAt: 'soon'}]})};
const w = a => a.slice(2).padStart(64, '0'), log = (from, to, amt) => ({address: USDG, topics: [T, '0x' + w(from), '0x' + w(to)], data: '0x' + amt.toString(16).padStart(64, '0')});

test('the route fee is 0.25%: 80% to the Cat, 20% to the burn', () => {
  assert.deepEqual(feeSplit(210000n), {fee: 525n, cat: 420n, burn: 105n});
});

test('plan: Latens\'s exact quote, then the route fee transfers', async () => {
  const p = await gpuRent({action: 'plan', ...base}, {fetcher: async () => quote, catWallet});
  assert.equal(p.quoteId, 'q1'); assert.equal(p.plan.length, 3);
  assert.equal(p.plan[0].data.slice(-64), (210000).toString(16).padStart(64, '0'));
  assert.ok(p.plan[1].data.includes(CATW.slice(2))); assert.ok(p.plan[2].data.includes(JAZZ_FEE_FLOW.slice(2)));
  assert.equal(p.routeFeeUsdg, '0.000525');
});

test('a Cat paying from its own wallet pays no route fee', async () => {
  const p = await gpuRent({action: 'plan', ...base, payer: CATW}, {fetcher: async () => quote, catWallet});
  assert.equal(p.plan.length, 1);
});

test('claim checks the route fee on chain before asking Latens for access', async () => {
  const h = n => '0x' + String(n).repeat(64).slice(0, 64);
  const receipts = {[h(1)]: {logs: [log(PAYER, TREAS, 210000n)]}, [h(2)]: {logs: [log(PAYER, CATW, 420n), log(PAYER, JAZZ_FEE_FLOW, 105n)]}, [h(3)]: {logs: [log(PAYER, CATW, 100n)]}};
  const rpc = async (m, [x]) => receipts[x] || null;
  let asked = 0;
  const fetcher = async (url, init) => { asked++; assert.ok(init.headers['x-payment']); return {ok: true, json: async () => ({rentalId: 'r1', rentalAccessToken: 't'})}; };
  await assert.rejects(gpuRent({action: 'claim', ...base, quoteId: 'q1', paymentTx: h(1), feeTx: h(3)}, {fetcher, catWallet, rpc}), /route fee is not on chain/);
  assert.equal(asked, 0);
  const ok = await gpuRent({action: 'claim', ...base, quoteId: 'q1', paymentTx: h(1), feeTx: h(2)}, {fetcher, catWallet, rpc});
  assert.equal(ok.claimed, true); assert.equal(asked, 1);
});

test('only Vast.ai offers, real SSH keys and a wallet', async () => {
  await assert.rejects(gpuRent({action: 'plan', ...base, offerId: 'akash:x:y'}, {catWallet}), /Vast\.ai/);
  await assert.rejects(gpuRent({action: 'plan', ...base, sshPublicKey: 'nope'}, {catWallet}), /sshPublicKey/);
});

test('$LTNS (KB 12-03): Latens\'s $LTNS quote, and the route fee in $LTNS', async () => {
  const LTNS = '0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9', raw = 2751572327044025157233n;
  const ltnsQuote = {status: 402, json: async () => ({quote: {gpuModel: 'RTX 2080 Ti', gpuCount: 2, durationHours: 1, platformFeeBps: 85, holderTier: 'open'},
    accepts: [{scheme: 'evm-transfer', tokenAddress: USDG, recipient: TREAS, maxAmountRequired: '210000', quoteId: 'u'},
      {scheme: 'evm-transfer', tokenAddress: LTNS, recipient: TREAS, maxAmountRequired: String(raw), amountFormatted: '2,751.57', quoteId: 'l1'}]})};
  let sent;
  const p = await gpuRent({action: 'plan', ...base, asset: 'LTNS'}, {fetcher: async (u, init) => { sent = JSON.parse(init.body); return ltnsQuote; }, catWallet});
  assert.equal(sent.paymentAsset, 'LTNS'); assert.equal(p.quoteId, 'l1'); assert.equal(p.asset, '$LTNS');
  assert.ok(p.plan.every(s => s.to === LTNS), 'every transfer is $LTNS');
  const {cat, burn} = feeSplit(raw);
  assert.equal(BigInt('0x' + p.plan[1].data.slice(-64)), cat); assert.equal(BigInt('0x' + p.plan[2].data.slice(-64)), burn);
  assert.match(p.latensFee, /0\.85%/); assert.match(p.routeFee, /\$LTNS$/);
  await assert.rejects(gpuRent({action: 'plan', ...base, asset: 'LTNS'}, {fetcher: async () => quote, catWallet}), /did not quote a \$LTNS transfer/);
  await assert.rejects(gpuRent({action: 'plan', ...base, asset: 'DOGE'}, {fetcher: async () => quote, catWallet}), /USDG or LTNS/);
});

test('$LTNS claim: a USDG fee does not count for an $LTNS rental', async () => {
  const LTNS = '0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9', h = n => '0x' + String(n).repeat(64).slice(0, 64);
  const lg = (token, from, to, amt) => ({address: token, topics: [T, '0x' + w(from), '0x' + w(to)], data: '0x' + amt.toString(16).padStart(64, '0')});
  const raw = 2751572327044025157233n, {cat, burn} = feeSplit(raw);
  const receipts = {[h(1)]: {logs: [lg(LTNS, PAYER, TREAS, raw)]}, [h(2)]: {logs: [lg(USDG, PAYER, CATW, cat), lg(USDG, PAYER, JAZZ_FEE_FLOW, burn)]},
    [h(3)]: {logs: [lg(LTNS, PAYER, CATW, cat), lg(LTNS, PAYER, JAZZ_FEE_FLOW, burn)]}};
  const rpc = async (m, [x]) => receipts[x] || null, fetcher = async () => ({ok: true, json: async () => ({rentalId: 'r'})});
  await assert.rejects(gpuRent({action: 'claim', ...base, asset: 'LTNS', quoteId: 'l1', paymentTx: h(1), feeTx: h(2)}, {fetcher, catWallet, rpc}), /route fee is not on chain/);
  assert.equal((await gpuRent({action: 'claim', ...base, asset: 'LTNS', quoteId: 'l1', paymentTx: h(1), feeTx: h(3)}, {fetcher, catWallet, rpc})).claimed, true);
});
