import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteRaw, parsePaymentTx, verifyTokenPayment, tokenOffers, tokenPayMessage, readQuote, PAY_TOKENS} from './token-pay.mjs';

const PAYTO = '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e', HASH = '0x' + 'ab'.repeat(32);
const word = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const receipt = (value, {to = PAYTO, token = PAY_TOKENS.FLOW.address, status = '0x1'} = {}) => ({status, blockNumber: '0x10',
  logs: [{address: token, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', word('0x' + '11'.repeat(20)), word(to)], data: '0x' + value.toString(16)}]});
const rpcWith = (rc, ts = Math.floor(Date.now() / 1000)) => async (chain, m) => m === 'eth_getTransactionReceipt' ? rc : {timestamp: '0x' + ts.toString(16)};

test('quote rounds up to the token amount worth the USD price', () => {
  assert.equal(quoteRaw(1, 0.000025), 40000n * 10n ** 18n);
  assert.ok(quoteRaw(0.9, 0.0000001843) * 1843n >= 9n * 10n ** 21n * 10n ** 3n / 1n / 1000n);
});
test('payment header parses chain and hash', () => {
  assert.deepEqual(parsePaymentTx('robinhood:' + HASH), {chain: 'robinhood', hash: HASH});
  assert.equal(parsePaymentTx('solana:' + HASH), null);
  assert.equal(parsePaymentTx('0x12'), null);
});
test('a full transfer to the payee passes', async () => {
  const r = await verifyTokenPayment({chain: 'robinhood', hash: HASH}, {symbol: 'FLOW', payTo: PAYTO, minRaw: '100'}, rpcWith(receipt(100n)));
  assert.equal(r.ok, true); assert.equal(r.value, '100'); assert.equal(r.tx, 'robinhood:' + HASH);
});
test('short, wrong payee, wrong token, reverted, wrong chain and stale payments fail', async () => {
  const q = {symbol: 'FLOW', payTo: PAYTO, minRaw: '100'};
  assert.equal((await verifyTokenPayment({chain: 'robinhood', hash: HASH}, q, rpcWith(receipt(99n)))).ok, false);
  assert.equal((await verifyTokenPayment({chain: 'robinhood', hash: HASH}, q, rpcWith(receipt(100n, {to: '0x' + '22'.repeat(20)})))).ok, false);
  assert.equal((await verifyTokenPayment({chain: 'robinhood', hash: HASH}, q, rpcWith(receipt(100n, {token: '0x' + '33'.repeat(20)})))).ok, false);
  assert.equal((await verifyTokenPayment({chain: 'robinhood', hash: HASH}, q, rpcWith(receipt(100n, {status: '0x0'})))).ok, false);
  assert.equal((await verifyTokenPayment({chain: 'base', hash: HASH}, q, rpcWith(receipt(100n)))).ok, false);
  assert.equal((await verifyTokenPayment({chain: 'robinhood', hash: HASH}, q, rpcWith(receipt(100n), Math.floor(Date.now() / 1000) - 7200))).ok, false);
});
test('offers carry both partner tokens with live prices, and skip a token without one', async () => {
  const fetcher = async u => ({json: async () => u.includes('claus.si') ? {market: {priceUsd: '0.000025'}} : {pairs: []}});
  const o = await tokenOffers({usd: 1, payTo: PAYTO, basePayTo: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'}, fetcher);
  assert.deepEqual(o.map(x => x.token), ['FLOW']);
  assert.equal(o[0].amountRaw, (40000n * 10n ** 18n).toString());
});

test('the payer signs a message bound to the tx and the read it pays for', () => {
  assert.equal(tokenPayMessage({chain: 'robinhood', hash: HASH}, '/x402/money-trail?token=0x1'), `New Jazz City read robinhood:${HASH} /x402/money-trail?token=0x1`);
});

test('a 402 quote is pinned: sealed to its token, amount, payee, path and expiry, and read back only intact', async () => {
  const fetcher = async u => ({json: async () => u.includes('claus.si') ? {market: {priceUsd: '0.000025'}} : {pairs: []}});
  const seal = async t => { const {createHmac} = await import('node:crypto'); return createHmac('sha256', 'k').update(t).digest('hex'); };
  const path = '/x402/riff?token=0xabc&cat=1';
  const [o] = await tokenOffers({usd: 1, payTo: PAYTO, path, seal}, fetcher);
  assert.match(o.quote, /^FLOW\.\d+\.\d+\.[0-9a-f]{16}\.[0-9a-f]{64}$/, 'the quote carries its sealed nonce (Codex #255)');
  assert.equal(await readQuote(o.quote.replace(/\.([0-9a-f]{16})\./, (m, n) => '.' + (n[0] === 'a' ? 'b' : 'a') + n.slice(1) + '.'), {symbol: 'FLOW', payTo: PAYTO, path, seal}), null, 'a changed nonce');
  const q = await readQuote(o.quote, {symbol: 'FLOW', payTo: PAYTO, path, seal});
  assert.equal(q.raw, BigInt(o.amountRaw), 'the pinned amount is the quoted one, not a fresh price');
  assert.equal(await readQuote(o.quote, {symbol: 'FLOW', payTo: PAYTO, path: '/x402/money-trail?token=0xabc', seal}), null, 'another read');
  assert.equal(await readQuote(o.quote, {symbol: 'FLOW', payTo: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', path, seal}), null, 'another payee');
  assert.equal(await readQuote(o.quote.replace(/^FLOW\.\d+/, 'FLOW.1'), {symbol: 'FLOW', payTo: PAYTO, path, seal}), null, 'a changed amount');
  assert.equal(await readQuote(o.quote, {symbol: 'FLOW', payTo: PAYTO, path, seal, now: Date.now() + 2 * 3600e3}), null, 'expired');
  const v = await verifyTokenPayment({chain: 'robinhood', hash: HASH}, {symbol: 'FLOW', payTo: PAYTO, minRaw: o.amountRaw}, rpcWith(receipt(BigInt(o.amountRaw))));
  assert.ok(v.ok && Number.isInteger(v.at), 'verification reports when the transfer landed');
});
