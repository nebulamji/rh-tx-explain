// The readers of the Book (a Cat's record, its daily earnings) follow the row rule (book-row.mjs): a row one of New Jazz City's
// own wallets paid is never outside pay, a row with an amount but no asset (written before the rule) is never paid work, and an
// escrow release stays paid work, marked as naming no payer. Synthetic rows in the chain's shape; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catRecord} from './cat-record.mjs';
import {dailyOf} from './cat-activity.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', HOUSE_V2 = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb';
const OUTSIDE = '0x4ef9b496c31ee57de1f58fac3d5b3aa84b34ec9d', BULL_ESCROW = '0x7ab58faae65efcf0037635382caa546eac233da6';
const tx = n => '0x' + String(n).repeat(64).slice(0, 64), NOW = Date.parse('2026-12-25T20:00:00Z');
const rows = [
  {buyer: OUTSIDE, amount: 0.9, token: USDG, chainId: 4663, payTx: tx(1), label: `Cat #1 · x402 read · from ${OUTSIDE} to ${CITY}`, at: '2026-12-25T12:00:00Z'},
  {buyer: CITY, amount: 18, token: USDG, chainId: 4663, payTx: tx(2), label: 'Cat #1 · payment (Jazz.Bot 2906)', at: '2026-12-25T13:00:00Z'},
  {buyer: HOUSE_V2, amount: 2, token: USDG, chainId: 4663, payTx: tx(3), label: 'Cat #1 · payment (house)', at: '2026-12-25T13:30:00Z'},
  {buyer: OUTSIDE, amount: 50000, token: ZERO, chainId: 4663, payTx: tx(4), label: 'Cat #1 · 50000 JAZZ (no asset on the row)', at: '2026-12-25T14:00:00Z'},
  {buyer: BULL_ESCROW, amount: 1, token: USDG, chainId: 4663, payTx: tx(5), label: 'Cat #1 · payment (escrow release)', at: '2026-12-25T15:00:00Z'},
  {buyer: ZERO, amount: 0, token: ZERO, chainId: 4663, payTx: tx(6), label: 'agent check-up sweep 2026-12-25T18:00Z', at: '2026-12-25T18:00:00Z'}];

test('a Cat\'s paid work never counts a row New Jazz City\'s own wallets paid, or an amount with no asset', () => {
  const r = catRecord({cat: '1', wallet: CAT1, rows, income: {payers: []}, title: null, at: '2026-12-25T20:00:00Z'});
  assert.deepEqual(r.paidWork.byPayer.map(b => b.payer), [BULL_ESCROW, OUTSIDE], 'the release and the outside payer, by USDG; never 2906 or house v2');
  assert.equal(r.paidWork.rows, 2); assert.equal(r.paidWork.usdgReported, 1.9);
  assert.equal(r.paidWork.leftOut.ownRows, 2); assert.equal(r.paidWork.leftOut.legacyRows, 1);
  assert.equal(r.anchors.rows, 1);
  assert.match(r.paidWork.byPayer.find(b => b.payer === BULL_ESCROW).via, /funder is not on the row/);
  assert.equal(r.paidWork.byPayer.find(b => b.payer === OUTSIDE).via, undefined);
});

test('a Cat\'s daily earnings are outside pay only: never our own wallets or an amount with no asset', () => {
  const [d] = dailyOf({rows}, {days: 14, now: NOW, wallet: CAT1});
  assert.equal(d.dayUtc, '2026-12-25');
  assert.equal(d.earned.usdg, 1.9);
  assert.equal(d.earned.from.book, 2);
});
