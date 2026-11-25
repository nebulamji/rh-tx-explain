// Any coin pays a read only when its own pool is deep enough; blocklisted and thin coins are refused; an any-coin quote
// can't be redeemed for a different coin. Synthetic chain and market data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {anyCoin, parsePayToken, quoteText, readQuote, ANY_MIN_LIQ_USD} from './token-pay.mjs';
const T = '0x' + 'ab'.repeat(20), word = n => BigInt(n).toString(16).padStart(64, '0');
const sym = s => '0x' + word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const rpc = async (chain, m, [{data}]) => data === '0x313ce567' ? '0x' + word(18) : sym('COIN');
const market = liq => async () => ({json: async () => ({pairs: [{chainId: 'robinhood', baseToken: {address: T}, priceUsd: '0.5', liquidity: {usd: liq}, pairAddress: '0x' + '1'.repeat(40)},
  {chainId: 'base', baseToken: {address: T}, priceUsd: '9', liquidity: {usd: 1e9}}]})});

test('a coin with a deep pool on its own chain gets a price; a thin one is refused', async () => {
  const c = await anyCoin({chain: 'robinhood', address: T}, 0.9, {rpc, fetcher: market(50000)});
  assert.equal(c.priceUsd, 0.5); assert.equal(c.decimals, 18); assert.equal(c.symbol, 'COIN'); assert.equal(c.id, 'ANY:robinhood:' + T);
  await assert.rejects(anyCoin({chain: 'robinhood', address: T}, 0.9, {rpc, fetcher: market(ANY_MIN_LIQ_USD - 1)}), /deepest pool/);
});

test('blocklisted coins and malformed X-PAY-TOKEN headers are refused', async () => {
  await assert.rejects(anyCoin({chain: 'robinhood', address: T}, 0.9, {rpc, fetcher: market(1e6), listed: a => a === T}), /blocklist/);
  assert.equal(parsePayToken('bnb:' + T), null); assert.equal(parsePayToken('robinhood:0x12'), null);
  assert.deepEqual(parsePayToken('base:' + T.toUpperCase().replace('0X', '0x')), {chain: 'base', address: T});
});

test('an any-coin quote redeems only for the coin, payee and read it was sealed for', async () => {
  const seal = async s => Buffer.from(s).toString('hex').slice(0, 64).padEnd(64, '0');
  const id = 'ANY:robinhood:' + T, raw = '1800000000000000000', expires = Math.floor(Date.now() / 1000) + 600, to = '0x' + 'c'.repeat(40), path = '/x402/ledger?address=0x1';
  const q = `ANY.${raw}.${expires}.${await seal(quoteText({symbol: id, raw, to, path, expires}))}`;
  assert.deepEqual(await readQuote(q, {symbol: id, payTo: to, path, seal}), {raw: BigInt(raw), expires});
  assert.equal(await readQuote(q, {symbol: 'ANY:robinhood:0x' + 'cd'.repeat(20), payTo: to, path, seal}), null);
  assert.equal(await readQuote(q, {symbol: 'FLOW', payTo: to, path, seal}), null);
});
