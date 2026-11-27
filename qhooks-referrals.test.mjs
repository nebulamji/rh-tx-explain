// The City's qHooks referral credits come back in plain units, labelled as qHooks' partial stored credits.
import test from 'node:test';
import assert from 'node:assert/strict';
import {qhooksReferrals} from './qhooks-referrals.mjs';

const REF = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
test('credits by chain and currency, in plain units, with qHooks\' coverage note', async () => {
  const stats = {credited: [{chainId: '4663', currency: '0x0000000000000000000000000000000000000000', creditedRaw: '86259407712249'},
    {chainId: '4663', currency: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', creditedRaw: '2000'}], observedReferralEvents: 4};
  let asked;
  const r = await qhooksReferrals(async (name, args) => { asked = {name, args}; return {content: [{type: 'text', text: JSON.stringify(stats)}]}; }, REF);
  assert.deepEqual(asked, {name: 'agent_stats', args: {referrer: REF}});
  assert.equal(r.referralEvents, 4);
  assert.equal(r.credited[0].symbol, 'ETH'); assert.equal(r.credited[0].amount, 0.000086259407712249);
  assert.equal(r.credited[1].symbol, 'USDG'); assert.equal(r.credited[1].amount, 0.002);
  assert.match(r.note, /not lifetime earnings/);
});
test('no answer is an error, never zeros', async () => {
  assert.deepEqual(await qhooksReferrals(async () => ({isError: true}), REF), {referrer: REF, error: 'qHooks did not answer'});
  assert.deepEqual(await qhooksReferrals(async () => { throw Error('x'); }, REF), {referrer: REF, error: 'qHooks did not answer'});
});
