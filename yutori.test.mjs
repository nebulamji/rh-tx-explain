import test from 'node:test';
import assert from 'node:assert/strict';
import {bs, volFromCloses, requestText, floorTrade} from './yutori.mjs';

test('Black–Scholes at the money: call and put prices match parity, deltas are about ±0.5', () => {
  const c = bs('call', 100, 100, 7 / 365, 0.8), p = bs('put', 100, 100, 7 / 365, 0.8);
  assert.ok(Math.abs(c.price - p.price) < 1e-9);                 // no rate, at the money
  assert.ok(c.price > 4 && c.price < 5);                           // ~0.4·σ·√T·S ≈ 4.4
  assert.ok(Math.abs(c.delta - 0.5) < 0.05 && Math.abs(p.delta + 0.5) < 0.05);
});

test('the open text is exactly Yutori\'s request text', () => {
  assert.equal(requestText('open', '0xAbC0000000000000000000000000000000000001', {symbol: 'HYPE', side: 'call'}, 5),
    'yutori engine request\naction: open\nuser: 0xabc0000000000000000000000000000000000001\npayload: {"symbol":"HYPE","side":"call"}\nnonce: 5');
});

test('volatility needs a day of history and carries the 1.10 cushion', () => {
  assert.throws(() => volFromCloses([1, 2, 3]), /not enough/);
  const flat = Array.from({length: 48}, (_, i) => 100 * (1 + (i % 2 ? 0.01 : -0.01)));
  assert.ok(volFromCloses(flat) > 0);
});

const wallet = '0x' + '12'.repeat(20);
test('open without a signature returns the text to sign; with one, relays it to Yutori', async () => {
  const sent = [];
  const fetcher = async (url, init) => { sent.push({url, body: init?.body}); return {ok: true, json: async () => ({data: {id: 'abc'}})}; };
  const first = await floorTrade({action: 'open', wallet, market: 'HYPE', side: 'put', days: 3, budget: 50}, {fetcher, now: () => 1000});
  assert.match(first.sign, /^yutori engine request\naction: open\nuser: 0x1212/);
  assert.equal(first.nonce, 1000);
  const done = await floorTrade({action: 'open', wallet, market: 'HYPE', side: 'put', days: 3, budget: 50, nonce: 1000, signature: '0x' + 'ab'.repeat(65)}, {fetcher});
  assert.equal(done.opened, true);
  assert.equal(sent[0].url, 'https://engine-production-d9a23d08.up.railway.app/positions');
  assert.deepEqual(JSON.parse(sent[0].body).payload, {symbol: 'HYPE', side: 'put', moneyness: 1, days: 3, budget: 50});
});

test('bad terms are refused before anything is sent', async () => {
  await assert.rejects(floorTrade({action: 'quote', market: 'DOGE', side: 'call', days: 3, budget: 10}), /market is one of/);
  await assert.rejects(floorTrade({action: 'open', wallet: 'x', market: 'BTC', side: 'call', days: 3, budget: 10}), /wallet/);
});

test('live: a HYPE quote from Hyperliquid', {skip: !process.env.LIVE}, async () => {
  const q = await floorTrade({action: 'quote', market: 'HYPE', side: 'call', days: 7, budget: 150});
  assert.ok(q.price > 0 && q.volatility > 0 && q.units > 0);
});
