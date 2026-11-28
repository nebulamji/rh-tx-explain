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
  assert.deepEqual(await readQuote(q, {symbol: id, payTo: to, path, seal}), {raw: BigInt(raw), expires, mac: q.split('.')[3], nonce: ''}, 'a quote from before nonces still redeems');
  assert.equal(await readQuote(q, {symbol: 'ANY:robinhood:0x' + 'cd'.repeat(20), payTo: to, path, seal}), null);
  assert.equal(await readQuote(q, {symbol: 'FLOW', payTo: to, path, seal}), null);
});

// tg-4d deep review §9.5: a coin the attacker made must not buy reads for gas. One quote pays one transfer, an any-coin
// token pays at most ANY_DAILY_READS reads a day, its pool is re-checked when the payment is verified (anyCoin, above),
// and the record never counts any-coin reads as partner-token income.
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {claimQuote, releaseQuote, anyCoinPaidToday, reserveAnyCoinRead, releaseAnyCoinRead, ANY_DAILY_READS, quoteNonce, quoteHeader} from './token-pay.mjs';
import {catRecord} from './cat-record.mjs';
test('one sealed quote pays one transfer; the same transfer may retry it; a released claim frees it', async () => {
  const db = d1(new DatabaseSync(':memory:')), mac = 'ab'.repeat(32);
  assert.equal(await claimQuote(db, mac, 'robinhood:0x' + '1'.repeat(64)), true);
  assert.equal(await claimQuote(db, mac, 'robinhood:0x' + '1'.repeat(64)), true, 'the same transfer retrying after a failed read');
  assert.equal(await claimQuote(db, mac, 'robinhood:0x' + '2'.repeat(64)), false, 'a second transfer on the same quote');
  await releaseQuote(db, mac, 'robinhood:0x' + '1'.repeat(64));
  assert.equal(await claimQuote(db, mac, 'robinhood:0x' + '2'.repeat(64)), true, 'free again after the read failed and released it');
});
test('an any-coin token pays at most ANY_DAILY_READS reads a UTC day, reserved atomically, given back on a failed read (Codex #255)', async () => {
  const db = d1(new DatabaseSync(':memory:')), sym = 'ANY:robinhood:0x' + 'ab'.repeat(20), now = Date.parse('2026-11-28T12:00:00Z');
  const tries = await Promise.all(Array.from({length: ANY_DAILY_READS + 10}, () => reserveAnyCoinRead(db, sym, now)));
  assert.equal(tries.filter(Boolean).length, ANY_DAILY_READS, 'concurrent payments can never pass the cap');
  assert.equal(await anyCoinPaidToday(db, sym, now), ANY_DAILY_READS);
  await releaseAnyCoinRead(db, sym, now);
  assert.equal(await reserveAnyCoinRead(db, sym, now), true, 'a failed read gave its reservation back');
  assert.equal(await reserveAnyCoinRead(db, 'ANY:base:0x' + 'cd'.repeat(20), now), true, 'another coin has its own allowance');
  assert.equal(await reserveAnyCoinRead(db, sym, now + 86400000), true, 'a new UTC day');
});
test('two customers quoted the same terms in the same second get two quotes, each redeemable once (Codex #255)', async () => {
  const seal = async s => Buffer.from(s).toString('hex').slice(-64).padStart(64, '0');
  const id = 'ANY:robinhood:' + T, raw = '1800000000000000000', expires = Math.floor(Date.now() / 1000) + 600, to = '0x' + 'c'.repeat(40), path = '/x402/ledger?address=0x1';
  const mk = async () => { const nonce = quoteNonce(); return quoteHeader({prefix: 'ANY', raw, expires, nonce, seal, text: quoteText({symbol: id, raw, to, path, expires, nonce})}); };
  const [a, b] = [await mk(), await mk()];
  assert.notEqual(a, b);
  const qa = await readQuote(a, {symbol: id, payTo: to, path, seal}), qb = await readQuote(b, {symbol: id, payTo: to, path, seal});
  assert.ok(qa && qb); assert.notEqual(qa.mac, qb.mac);
  const db = d1(new DatabaseSync(':memory:'));
  assert.equal(await claimQuote(db, qa.mac, 'robinhood:0x' + '1'.repeat(64)), true);
  assert.equal(await claimQuote(db, qb.mac, 'robinhood:0x' + '2'.repeat(64)), true, 'the second customer is not refused');
});
test('the record counts partner-token reads apart from any-coin reads (value unverified)', () => {
  const r = catRecord({cat: '4', wallet: '0x' + '1'.repeat(40), rows: [], income: {}, title: null,
    tokenPaid: [{tx: 'a', token: 'FLOW'}, {tx: 'b', token: 'ANY:robinhood:0x' + 'ab'.repeat(20)}, {tx: 'c', token: 'ANY:base:0x' + 'cd'.repeat(20)}]});
  assert.equal(r.tokenPaid.rows, 1, 'only $FLOW/$RCPT reads count as token-paid reads');
  assert.equal(r.tokenPaid.anyCoin.rows, 2);
  assert.match(r.tokenPaid.anyCoin.note, /not verified/);
});
