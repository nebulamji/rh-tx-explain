// cat-activity.mjs: lastPlace and the per-day earned/spent view for any entered Cat (KB 11-28 Enter your Cat; journey's map ask).
import test from 'node:test';
import assert from 'node:assert/strict';
import {lastPlaceOf, dailyOf, placeInfo, dailyGaps} from './cat-activity.mjs';
import {catRecord} from './cat-record.mjs';

const W = '0x' + 'c'.repeat(40), USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const now = Date.parse('2026-11-28T20:00:00Z');

test('placeInfo: id, name and the live map landmark', () => {
  assert.deepEqual(placeInfo('market-desk'), {id: 'market-desk', name: 'Market Desk', map: 'market'});
  assert.deepEqual(placeInfo('city-jobs').map, 'gig-board');
  assert.equal(placeInfo('nowhere'), null);
});

test('lastPlace: the newest action that has a place; zero-cost polling and customer-zero jobs never move the pin', () => {
  const src = {
    walletActions: [{tx: '0x' + '1'.repeat(64), kind: 'qhooks-trade', place: 'market-desk', block: 100, at: '2026-11-28T10:00:00Z'}],
    compute: {receipts: [{kind: 'tool', name: 'social.x.posts', charged: '0.00', at: '2026-11-28T19:00:00Z'}, {kind: 'model', charged: '0.01', at: '2026-11-28T12:00:00Z'}]},
    dues: {payments: [{tx: '0x' + '2'.repeat(64), payer: W, jazz: 100, block: 90, at: '2026-11-28T06:00:00Z'}]},
    cityJobs: [{job: 'x', pay: '1', asset: 'USDG', customerZero: true, at: '2026-11-28T18:00:00Z'}],
  };
  const lp = lastPlaceOf(src);
  assert.equal(lp.id, 'label', 'the paid model call at 12:00 is the newest real work (the 19:00 free read and the 18:00 customer-zero job are not)');
  assert.equal(lp.section, 'compute'); assert.equal(lp.at, '2026-11-28T12:00:00.000Z'); assert.equal(lp.map, 'label');
  src.cityJobs.push({job: 'y', pay: '5', asset: 'USDG', at: '2026-11-28T13:00:00Z', releaseTx: '0x' + '3'.repeat(64)});
  assert.equal(lastPlaceOf(src).id, 'city-jobs', 'an outside job released later moves the pin');
  assert.equal(lastPlaceOf({}), null, 'nothing yet: null, never a guess');
  assert.equal(lastPlaceOf({walletActions: [{place: 'market-desk', block: 5, at: null}]}), null, 'an action with no time is not placed by guess');
});

test('daily: earned is outside pay only, spent is split between the Cat wallet and the holder, UTC days, newest first', () => {
  const src = {
    rows: [{amount: 0.9, label: 'Cat #1 · poison check', at: '2026-11-28T09:00:00Z'}, {amount: 0.05, label: 'Cat #1 · ledger', at: '2026-11-27T23:59:00Z'},
      {amount: 180200, label: 'City Job 9ec974e1fcf8', at: '2026-11-28T01:00:00Z'}, {amount: 5, label: 'burn: x', at: '2026-11-28T01:00:00Z'}, {amount: 2, label: 'old', at: '2026-10-01T00:00:00Z'}],
    cityJobs: [{pay: '110700', asset: 'JAZZ', at: '2026-11-28T15:00:00Z'}, {pay: '1', asset: 'USDG', customerZero: true, at: '2026-11-28T15:00:00Z'}],
    walletActions: [{at: '2026-11-28T11:00:00Z', payments: [{token: USDG, amount: '6.1'}, {token: JAZZ, amount: '100'}]}],
    dues: {payments: [{payer: W, jazz: 24534, at: '2026-11-28T06:35:04Z'}, {payer: '0x' + 'd'.repeat(40), jazz: 999, at: '2026-11-28T06:00:00Z'}]},
    compute: {receipts: [{charged: '0.02', at: '2026-11-28T12:00:00Z'}, {charged: '0.00', at: '2026-11-28T12:05:00Z'}]},
    works: {pieces: [{usdg: '0.0189', payTx: '0x' + 'e'.repeat(64), paidAt: '2026-11-27T23:37:55Z'}]},
  };
  const d = dailyOf(src, {now, wallet: W});
  assert.deepEqual(d.map(x => x.dayUtc), ['2026-11-28', '2026-11-27']);
  const [d28, d27] = d;
  assert.equal(d28.earned.usdg, 0.9, 'Book paid rows only: City Job and burn rows are not pay, and the October row is outside 14 days');
  assert.equal(d28.earned.jazz, 110700, 'an outside City Job in $JAZZ; the customer-zero job is not earnings');
  assert.deepEqual(d28.earned.from, {book: 1, cityJobs: 1});
  assert.equal(d28.spentFromCatWallet.usdg, 6.1); assert.equal(d28.spentFromCatWallet.jazz, 24634, '100 paid out + 24,534 dues from the Cat wallet; another payer\'s dues are not this Cat\'s');
  assert.deepEqual(d28.spentByHolder, {computeUsd: 0.02, worksUsdg: 0});
  assert.equal(d27.earned.usdg, 0.05, '23:59 UTC is still the 27th'); assert.equal(d27.spentByHolder.worksUsdg, 0.0189);
});

test('any Cat: a Cat with nothing yet gets lastPlace null and no daily rows, never a throw', () => {
  const r = catRecord({cat: 4242, wallet: W, rows: [], income: {error: 'not read'}, title: null, cityJobs: [], compute: null, walletActions: [], at: new Date(now).toISOString()});
  assert.equal(r.lastPlace, null); assert.deepEqual(r.daily.rows, []); assert.equal(r.daily.dayIs, 'UTC'); assert.equal(r.schema, 'njc-cat-record/v1');
});

test('the record puts place on the other sections\' rows (journey ask 2) and dates City Jobs receipts', () => {
  const r = catRecord({cat: 7, wallet: W, rows: [], income: {payers: []}, title: null,
    cityJobs: [{job: 'j1', pay: '3', asset: 'USDG', releaseTx: '0x' + '4'.repeat(64), at: '2026-11-28T14:00:00Z'}],
    compute: {receipts: [{kind: 'model', charged: '0.01', at: '2026-11-28T10:00:00Z'}]}, walletActions: [],
    works: {pieces: [{usdg: '0.01', at: '2026-11-28T09:00:00Z'}]}, dues: {payments: [{payer: W, jazz: 10, at: '2026-11-28T08:00:00Z'}]}, at: new Date(now).toISOString()});
  assert.equal(r.cityJobs.receipts[0].place, 'city-jobs'); assert.equal(r.cityJobs.receipts[0].at, '2026-11-28T14:00:00Z');
  assert.equal(r.compute.receipts[0].place, 'label'); assert.equal(r.works.pieces[0].place, 'label'); assert.equal(r.dues.payments[0].place, 'call-book');
  assert.equal(r.lastPlace.id, 'city-jobs'); assert.equal(r.lastPlace.map, 'gig-board');
});

test('Codex round 1: dues paid through a recorded wallet transfer count once; only checked Texel payments; a retired place id never hides a valid pin', () => {
  const tx = '0x' + '9'.repeat(64);
  const d = dailyOf({walletActions: [{tx, at: '2026-11-28T06:35:04Z', payments: [{token: JAZZ, amount: '24534'}]}], dues: {payments: [{tx, payer: W, jazz: 24534, at: '2026-11-28T06:35:04Z'}]},
    works: {pieces: [{usdg: '0.5', at: '2026-11-28T09:00:00Z'}, {usdg: '0.02', payTx: '0x' + 'a'.repeat(64), paidAt: '2026-11-28T09:00:00Z'}]}}, {now, wallet: W});
  assert.equal(d[0].spentFromCatWallet.jazz, 24534, 'once, not twice'); assert.equal(d[0].spentByHolder.worksUsdg, 0.02, 'the unpaid piece is not spending');
  const lp = lastPlaceOf({walletActions: [{place: 'old-retired-place', at: '2026-11-28T19:00:00Z'}, {place: 'market-desk', at: '2026-11-28T10:00:00Z'}]});
  assert.equal(lp.id, 'market-desk');
});

test('Codex round 1: a daily view cut short by a display cap says so', () => {
  const g = dailyGaps({compute: {calls: 900, receipts: [{at: '2026-11-28T10:00:00Z'}]}, rows: [{amount: 1, at: null, block: 5}]}, {now});
  assert.equal(g.length, 2); assert.match(g[0], /compute/); assert.match(g[1], /book/);
  assert.deepEqual(dailyGaps({compute: {calls: 1, receipts: [{at: '2026-11-28T10:00:00Z'}]}}, {now}), []);
});
