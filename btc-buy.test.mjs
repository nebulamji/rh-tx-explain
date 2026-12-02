// buy_btc (btc-buy.mjs): native Bitcoin from Robinhood Chain ETH or USDG through Relay, to the holder's own bc1 address.
// Fixtures read live 12-02 (research/airport-btc-20261202): a random throwaway trader and Bitcoin address, not ours.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {btcFromRobinhood, MIN_SATS} from './btc-buy.mjs';

const fx = f => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
const Q = {eth: JSON.parse(fx('relay-quote-rh-eth-btc.json')), usdg: JSON.parse(fx('relay-quote-rh-usdg-btc.json'))};
const CHAINS = fx('relay-chains-20261202.json'), CODE = fx('relay-depository-code-robinhood.hex').trim();
const TRADER = '0x' + 'a7'.repeat(20), BTC = 'bc1qak7f4nxpgjmcdkhv5nz5mgqmjjelu4afhqczus', DEP = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const clock = () => (Number(Q.eth.protocol.v2.orderData.output.deadline) - 3600) * 1000;

function deps({quote, code = CODE, traderCode = '0x'} = {}) {
  const asked = [];
  const fetcher = async (u, init) => {
    if (String(u).endsWith('/chains')) return new Response(CHAINS);
    const b = JSON.parse(init.body); asked.push(b);
    return Response.json(structuredClone(quote));
  };
  const rpc = async (m, p) => { assert.equal(m, 'eth_getCode'); return p[0].toLowerCase() === DEP ? code : traderCode; };
  return {fetcher, rpc, clock, asked};
}

test('ETH: one deposit for exactly the amount, the order to exactly this Bitcoin address, the depository checked by code', async () => {
  const d = deps({quote: Q.eth});
  const p = await btcFromRobinhood({trader: TRADER, btcAddress: BTC.toUpperCase(), eth: '0.003'}, d);
  assert.deepEqual([d.asked[0].originChainId, d.asked[0].destinationChainId, d.asked[0].recipient, d.asked[0].destinationCurrency], [4663, 8253038, BTC, 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8'], 'asked for the canonical lowercase address');
  assert.equal(p.stepCount, 1); assert.equal(p.transactions[0].to, DEP); assert.equal(p.transactions[0].value, '3000000000000000');
  assert.equal(p.receive.address, BTC); assert.equal(p.receive.addressType, 'P2WPKH'); assert.equal(p.receive.minimumSats, Q.eth.details.currencyOut.minimumAmount);
  assert.match(p.receive.minimum, /sats \(0\.0000\d+ BTC\)/); assert.match(p.warning, /confirm every character/);
  assert.equal(p.depository.codehash, '0xc8b9128d5bc2534ff2b2d7a45fd35a657ec345f5b9ad1d7a05b47b73d1ef4b07');
  assert.equal(p.signed, false); assert.equal(p.broadcast, false);
});

test('USDG: an exact approval to the depository, then depositErc20 for this order', async () => {
  const p = await btcFromRobinhood({trader: TRADER, btcAddress: BTC, usdg: '20'}, deps({quote: Q.usdg}));
  assert.deepEqual(p.transactions.map(t => [t.name, t.to]), [['approve', '0x5fc5360d0400a0fd4f2af552add042d716f1d168'], ['deposit', DEP]]);
  assert.equal(BigInt('0x' + p.transactions[0].data.slice(74)), 20_000_000n);
  assert.equal(p.spend.asset, 'USDG on Robinhood Chain');
});

test('refused before any quote: a bad Bitcoin address, two amounts, a contract trader', async () => {
  for (const [a, re] of [[{btcAddress: 'bc1qak7f4nxpgjmcdkhv5nz5mgqmjjelu4afhqczut'}, /checksum/], [{btcAddress: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'}, /legacy/], [{btcAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'}, /test-network/],
    [{eth: '0.003', usdg: '5'}, /exactly one amount/], [{eth: '0.0001'}, /at least 0.0005/]]) {
    const d = deps({quote: Q.eth});
    await assert.rejects(btcFromRobinhood({trader: TRADER, btcAddress: BTC, eth: '0.003', ...a}, d), re);
    assert.equal(d.asked.length, 0, 'nothing was quoted');
  }
  await assert.rejects(btcFromRobinhood({trader: TRADER, btcAddress: BTC, eth: '0.003'}, deps({quote: Q.eth, traderCode: '0x6080604052'})), /contract/);
  assert.ok((await btcFromRobinhood({trader: TRADER, btcAddress: BTC, eth: '0.003'}, deps({quote: Q.eth, traderCode: '0xef0100' + '12'.repeat(20)}))).transactions, 'an EIP-7702 account is still an EOA');
});

test('refused: a quote to another address, another output, a moved deposit, a changed order, a tiny minimum, wrong depository code', async () => {
  const tamper = f => { const q = structuredClone(Q.eth); f(q); return q; };
  const OTHER = 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3';
  const cases = [
    [q => { q.details.recipient = OTHER; }, /different Bitcoin address/],
    [q => { q.protocol.v2.orderData.output.payments[0].recipient = OTHER; q.details.recipient = BTC; }, /output is not the payment shown/],
    [q => { q.details.currencyOut.currency.address = '0x' + '00'.repeat(20); }, /native Bitcoin/],
    [q => { q.steps[0].items[0].data.to = '0x' + '66'.repeat(20); }, /not the checked depository/],
    [q => { q.steps[0].items[0].data.value = '1'; }, /exactly this amount/],
    [q => { q.protocol.v2.orderData.inputs[0].refunds[1].recipient = OTHER; }, /refunds to someone else/],
    [q => { q.protocol.v2.orderData.salt = '0x' + '11'.repeat(32); }, /does not commit/],
    [q => { q.details.currencyOut.minimumAmount = String(MIN_SATS - 1n); }, /under 1000 sats/],
    [q => { q.fees.app = {amount: '5', amountUsd: '0.01'}; }, /app fee/],
  ];
  for (const [f, re] of cases) await assert.rejects(btcFromRobinhood({trader: TRADER, btcAddress: BTC, eth: '0.003'}, deps({quote: tamper(f)})), re, String(re));
  await assert.rejects(btcFromRobinhood({trader: TRADER, btcAddress: BTC, eth: '0.003'}, deps({quote: Q.eth, code: fx('relay-depository-code-base.hex').trim()})), /not the pinned code/);
});
