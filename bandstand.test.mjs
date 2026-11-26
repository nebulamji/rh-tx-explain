import test from 'node:test';
import assert from 'node:assert/strict';
import {bandstand, bandstandRow, publicView, SEATS, SEAT_NAMES, MINT_LIMITS, BANDSTAND_TOOL, RULE, SNAPSHOT_RULE} from './bandstand.mjs';

const NOW = Date.parse('2026-11-26T19:00:00Z'), day = 86400e3;
const A = i => '0x' + i.toString(16).padStart(40, '0');
const holder = (i, balance, daysAt1M = null, staked = 0) => ({address: A(i), balance, staked, aboveMinimum: daysAt1M != null,
  aboveMinimumSince: daysAt1M != null ? new Date(NOW - daysAt1M * day).toISOString() : null});
const burn = (i, jazz) => ({from: A(i), amount: (BigInt(jazz) * 10n ** 18n).toString()});

test('score = (held + staked + burned) x (1 + min(days at 1M, 30)/30); seats by rank; excluded wallets never sit', () => {
  const rows = [holder(1, 2_000_000, 15), holder(2, 3_000_000, null), holder(3, 1_500_000, 60, 500_000),
    holder(0x8366a39c, 9e9), // a big balance on an excluded wallet: never ranked
    ...Array.from({length: 45}, (_, k) => holder(100 + k, 100_000 + k))];
  const h = {block: 1, rows: rows.map(r => r.address === A(0x8366a39c) ? {...r, address: '0x8366a39cc670b4001a1121b8f6a443a643e40951'} : r)};
  const b = bandstand(h, {rows: [burn(2, 1_000_000), burn(200, 50_000)]}, {now: NOW});
  // #3: 1.5M (incl. 0.5M staked) x 2.0 (capped at 30 days) = 3.0M; #2: 3M held + 1M burned, no age = 4M; #1: 2M x 1.5 = 3M
  assert.deepEqual(b.headliners.slice(0, 3).map(r => [r.address, r.score]), [[A(2), 4_000_000], [A(1), 3_000_000], [A(3), 3_000_000]].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)));
  assert.equal(b.headliners.find(r => r.address === A(3)).factor, 2, 'age factor caps at 30 days');
  assert.equal(b.headliners.length, SEATS.headliner); assert.equal(b.bandleaders.length, SEATS.bandleader);
  assert.ok(![...b.headliners, ...b.bandleaders, ...b.next].some(r => r.address === '0x8366a39cc670b4001a1121b8f6a443a643e40951'), 'the PoolManager never sits');
  assert.ok(b._rows.some(r => r.address === A(200) && r.burned === 50_000 && r.held === 0), 'a wallet that only burned still scores');
  assert.equal(b.mintLimits.bySeat.filter(x => x.limit === MINT_LIMITS.headliner).length, 10);
  assert.equal(b.mintLimits.bySeat.filter(x => x.limit === MINT_LIMITS.bandleader).length, 30);
  assert.match(b.mintLimits.rule, /2026-12-02T16:00:00Z/);
  assert.equal(publicView(b)._rows, undefined, 'the full ranking stays internal');
  assert.doesNotMatch(JSON.stringify(publicView(b)) + BANDSTAND_TOOL.description, /yield|return(s)? on|APR|profit|price will/i);

  // one wallet: seated, ranked below the seats (gap), unranked, excluded, bad input
  const top = bandstandRow(b, A(2));
  assert.equal(top.seat, 'headliner'); assert.equal(top.rank, 1); assert.equal(top.mintLimit, 10); assert.ok(top.leadOverNext >= 0);
  const outside = b._rows.find(r => !r.seat);
  const o = bandstandRow(b, outside.address);
  assert.equal(o.status, 'ranked'); assert.ok(o.gapTo.bandleader.jazz > 0); assert.ok(o.gapTo.headliner.jazz > o.gapTo.bandleader.jazz);
  const bl = b.bandleaders[0], blr = bandstandRow(b, bl.address);
  assert.equal(blr.seat, 'bandleader'); assert.equal(blr.gapTo.bandleader, undefined); assert.ok(blr.gapTo.headliner.score >= 0);
  assert.equal(bandstandRow(b, A(9999)).status, 'unranked');
  assert.equal(bandstandRow(b, '0x8366a39cc670b4001a1121b8f6a443a643e40951').status, 'excluded');
  assert.throws(() => bandstandRow(b, 'nope'), /address/);

  // naming (KB 20:15Z, plain copy): public names Top 10 holder / Top 40 holder; internal ids and arrays stay; aliases are the same rows
  assert.deepEqual(SEAT_NAMES, {headliner: 'Top 10 holder', bandleader: 'Top 40 holder'});
  assert.equal(b.firstChair, b.headliners); assert.equal(b.frontLine, b.bandleaders);
  assert.equal(b.headliners[0].seat, 'headliner'); assert.equal(b.headliners[0].seatName, 'Top 10 holder'); assert.equal(b.bandleaders[0].seatName, 'Top 40 holder');
  assert.equal(b.cutoff.firstChair, b.cutoff.headliner); assert.equal(b.mintLimits.firstChair, 10); assert.equal(b.mintLimits.frontLine, 7);
  assert.equal(o.gapTo.firstChair, o.gapTo.headliner); assert.equal(o.gapTo.frontLine.seatName, 'Top 40 holder');
  assert.equal(top.seatName, 'Top 10 holder');
  const copy = [RULE, SNAPSHOT_RULE, BANDSTAND_TOOL.title, BANDSTAND_TOOL.description, b.unlocks.now, b.note, top.note, blr.note].join(' ');
  assert.doesNotMatch(copy, /Headliner seat|Bandleader seat|Headliner \d|Bandleader \d/, 'no seat goes by a holder-tier name in public copy');
  assert.match(copy, /top 10 holders/); assert.match(copy, /holders ranked 11 to 40/);
  assert.doesNotMatch(copy, /First Chair|Front Line|Bandstand|\bseats?\b/, 'plain words in public copy (KB 20:15Z)');
});
