import test from 'node:test';
import assert from 'node:assert/strict';
import {burnRows, leaderboard, seasonAt, SEASON1, timeWeight, tierMultiplier, effectiveTier, readBurns, FEE_FLOW, DEAD, ZERO, JAZZ, BUY_TOPIC, CITY, whole, PATRON_CARD} from './jazz-burns.mjs';

const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const amt = n => '0x' + (BigInt(n) * 10n ** 18n).toString(16).padStart(64, '0');
const A = '0x00000000000000000000000000000000000000a1', B = '0x00000000000000000000000000000000000000b2', CATW = '0x00000000000000000000000000000000000000c3';
const log = (from, to, n, block, tx, i = 0) => ({topics: [T, pad(from), pad(to)], data: amt(n), blockNumber: '0x' + block.toString(16), transactionHash: tx, logIndex: '0x' + i.toString(16)});
const t0 = SEASON1.start / 1000;

test('seasons: S1 is launch to 2027-02-28 23:59:59 UTC, then quarterly', () => {
  assert.equal(seasonAt(Date.UTC(2026, 11, 1)).n, 1);
  assert.equal(seasonAt(SEASON1.end).n, 1);
  const s2 = seasonAt(Date.UTC(2027, 2, 1, 0, 0, 1));
  assert.equal(s2.n, 2); assert.equal(new Date(s2.start).toISOString(), '2027-03-01T00:00:00.000Z'); assert.equal(new Date(s2.end).toISOString(), '2027-05-31T23:59:59.000Z');
  assert.equal(seasonAt(Date.UTC(2027, 11, 15)).n, 5);
  assert.equal(new Date(seasonAt(Date.UTC(2027, 11, 15)).end).toISOString(), '2028-02-29T23:59:59.000Z');
});

test('time weight: 1.5 at season start, 1.0 at the end; tier multipliers', () => {
  assert.equal(timeWeight(SEASON1.start, SEASON1), 1.5);
  assert.equal(timeWeight(SEASON1.end, SEASON1), 1);
  assert.equal(tierMultiplier(0, false), 1); assert.equal(tierMultiplier(1, false), 1.1); assert.equal(tierMultiplier(4, true), 2.1);
});

test('burned counts toward tier: holding plus lifetime burned, so burning never lowers a tier', () => {
  const W = 10n ** 18n;
  assert.equal(effectiveTier(0n, 100_000n * W).name, 'Member');
  assert.equal(effectiveTier(0n, 100_000n * W).by, 'burned');
  assert.equal(effectiveTier(2_000_000n * W, 100_000n * W).name, 'Partner');
  assert.equal(effectiveTier(0n, 99_999n * W).level, 0);
  assert.equal(effectiveTier(60_000n * W, 50_000n * W).name, 'Member'); assert.equal(effectiveTier(60_000n * W, 50_000n * W).by, 'holding + burned');
  // Burning part of a holding keeps the tier: 150K held, then 60K of it burned, is still 150K.
  assert.equal(effectiveTier(90_000n * W, 60_000n * W).name, effectiveTier(150_000n * W, 0n).name);
});

test('rows: auction burns name the bidder, burnHeld is city-fees, the rest direct', () => {
  const buys = [{topics: [BUY_TOPIC, pad(A)], transactionHash: '0xa1'}];
  const rows = burnRows([log(A, ZERO, 5000, 10, '0xa1'), log(FEE_FLOW, ZERO, 700, 11, '0xf1'), log(B, DEAD, 300, 12, '0xb1')], buys, new Map([[10, t0 + 10], [11, t0 + 11], [12, t0 + 12]]));
  assert.deepEqual(rows.map(r => [r.from, r.source, r.jazz]), [[B, 'direct', '300'], [FEE_FLOW, 'city-fees', '700'], [A, 'auction', '5000']]);
  assert.equal(rows[2].at, new Date((t0 + 10) * 1000).toISOString());
});

test('leaderboard: weighted score, Cat wallets roll up to the holder, project wallets and city fees excluded', () => {
  const day = 86400, rows = burnRows([
    log(A, DEAD, 1000, 1, '0x1'), log(CATW, DEAD, 1000, 2, '0x2'), log(B, ZERO, 1500, 3, '0x3'), log(CITY, DEAD, 9e6, 4, '0x4'), log(FEE_FLOW, ZERO, 9e6, 5, '0x5')], [],
    new Map([[1, t0 + day], [2, t0 + day], [3, t0 + 80 * day], [4, t0], [5, t0]]));
  const who = new Map([[A, {owner: A, level: 1, holdsCat: true}], [CATW, {owner: A, level: 1, holdsCat: true, cat: 7}], [B, {owner: B, level: 0, holdsCat: false}]]);
  const lb = leaderboard(rows, SEASON1, who);
  assert.equal(lb.length, 2, 'City wallet and the fee flow are not on the board');
  assert.equal(lb[0].wallet, A); assert.equal(lb[0].burned, '2000'); assert.deepEqual(lb[0].viaCats, [7]); assert.equal(lb[0].multiplier, 1.2);
  assert.equal(lb[1].wallet, B);
  assert.ok(lb[0].score > lb[1].score, 'early burns and tier lift A above a bigger late burner');
  assert.equal(lb[0].rank, 1);
});

test('leaderboard: a Patron Card wallet rolls up to the card holder (and is not a Cat)', () => {
  const day = 86400, CARDW = '0x' + 'c4'.repeat(20);
  const rows = burnRows([log(B, DEAD, 1000, 1, '0x1'), log(CARDW, DEAD, 3000, 2, '0x2')], [], new Map([[1, t0 + day], [2, t0 + day]]));
  const who = new Map([[B, {owner: B, level: 0, holdsCat: false}], [CARDW, {owner: B, level: 0, holdsCat: false, card: 1}]]);
  const lb = leaderboard(rows, SEASON1, who);
  assert.equal(lb.length, 1, 'the card wallet counts for its holder');
  assert.equal(lb[0].wallet, B); assert.equal(lb[0].burned, '4000'); assert.deepEqual(lb[0].viaCards, [1]); assert.deepEqual(lb[0].viaCats, []);
  assert.equal(lb[0].holdsCat, false, 'a card is not a Cat');
});

test('readBurns: a burn from a Patron Card wallet is credited to the card holder (token() -> card contract)', async () => {
  const W = 10n ** 18n, head = 123_700_000, CARDW = '0x' + 'c4'.repeat(20), HOLDER = '0x' + 'd5'.repeat(20);
  const rpc = async batch => batch.map(([m, p]) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      const f = p[0];
      if (f.address === JAZZ && f.topics[2] === pad(DEAD) && BigInt(f.fromBlock) <= 123_500_000n && (f.toBlock === 'latest' || BigInt(f.toBlock) >= 123_500_000n)) return [log(CARDW, DEAD, 150_000, 123_500_000, '0xd2')];
      return [];
    }
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (t0 + 3600).toString(16)};
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_call') {
      const {to, data} = p[0];
      if (to === JAZZ && data === '0x18160ddd') return '0x' + (10n ** 27n).toString(16);
      if (to === JAZZ && data.startsWith('0x70a08231') && data.endsWith(DEAD.slice(2))) return '0x' + (150_000n * W).toString(16);
      if (to === CARDW && data === '0xfc0c546a') return '0x' + '0'.repeat(62) + '12' + '0'.repeat(24) + PATRON_CARD.slice(2) + '0'.repeat(63) + '1'; // chainId, card contract, id 1
      if (data === '0xfc0c546a') return '0x';
      if (to === PATRON_CARD && data === '0x6352211e' + '0'.repeat(63) + '1') return '0x' + '0'.repeat(24) + HOLDER.slice(2);
      return '0x' + '0'.repeat(64);
    }
    return null;
  });
  const r = await readBurns({rpc, fetcher: async () => ({ok: false}), now: SEASON1.start + 2 * 86400e3});
  assert.equal(r.leaders[0].wallet, HOLDER, 'the holder of Patron Card #1 gets the burn');
  assert.deepEqual(r.leaders[0].viaCards, [1]);
  assert.equal(r.leaders[0].tier, 'Member', '150K burned through the card makes its holder a Member');
});

test('readBurns end to end on a stubbed chain', async () => {
  const W = 10n ** 18n, head = 123_700_000;
  const calls = [];
  const rpc = async batch => batch.map(([m, p]) => {
    calls.push(m);
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      const f = p[0];
      assert.ok((f.toBlock === 'latest' ? head : Number(BigInt(f.toBlock))) - Number(BigInt(f.fromBlock)) < 10_000_000, 'log windows under 10M blocks');
      if (f.address === JAZZ && f.topics[2] === pad(DEAD) && BigInt(f.fromBlock) <= 123_500_000n && (f.toBlock === 'latest' || BigInt(f.toBlock) >= 123_500_000n)) return [log(A, DEAD, 200_000, 123_500_000, '0xd1')];
      return [];
    }
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (t0 + 3600).toString(16)};
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_call') {
      const {to, data} = p[0];
      if (to === JAZZ && data === '0x18160ddd') return '0x' + (10n ** 27n).toString(16);
      if (to === JAZZ && data.startsWith('0x70a08231') && data.endsWith(DEAD.slice(2))) return '0x' + (200_000n * W).toString(16);
      if (data === '0xfc0c546a') return '0x';
      return '0x' + '0'.repeat(64);
    }
    return null;
  });
  const r = await readBurns({rpc, fetcher: async () => ({ok: false}), now: SEASON1.start + 2 * 86400e3});
  assert.equal(r.totalBurned, '200000');
  assert.equal(r.burns, 1);
  assert.equal(r.leaders[0].wallet, A);
  assert.equal(r.leaders[0].tier, 'Member', 'a 200K burn makes A a Member for good');
  assert.equal(r.season.n, 1);
  assert.equal(r.season.pool.usd, r.season.pool.inWalletUsdg, 'the headline is what the wallet holds');
  assert.equal(whole(10n ** 18n), '1');
  assert.ok(!calls.includes(undefined));
});

test('every log read stays under 10M blocks far into the future (season ~20M blocks, mint +40M)', async () => {
  const head = 119_655_290 + 40_000_000, spans = [];
  const rpc = async batch => batch.map(([m, p]) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') { const f = p[0]; spans.push((f.toBlock === 'latest' ? head : Number(BigInt(f.toBlock))) - Number(BigInt(f.fromBlock))); return []; }
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_call') return '0x' + '0'.repeat(64);
    return null;
  });
  const r = await readBurns({rpc, fetcher: async () => ({ok: false}), now: SEASON1.end - 1000});
  assert.ok(spans.length > 4 && spans.every(x => x < 10_000_000), JSON.stringify(spans));
  assert.equal(r.season.pool.usd, '0');
});
