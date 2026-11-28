// laptop 11-28 (cat-names found it): Cat #1's record booked job #1's 180,200 $JAZZ paid TO Bucks as 180,200 USDG paid BY Bucks to
// Cat #1. City Job release rows and $JAZZ burn rows in the Book are not the Cat being paid: they never count as paidWork.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catRecord} from './cat-record.mjs';
const W = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', BUCKS = '0xf5858d7ea59b4fb176925df77d332a43e786bb65', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x' + '0'.repeat(40);
const rows = [
  {buyer: BUCKS, token: USDG, amount: 1, label: '$PRIORS money trail (bucksonchain, x402)'},
  {buyer: BUCKS, token: ZERO, amount: 180200, label: 'City Job fa5df98918a8: Re-derive the $JAZZ season pool from chain · 180200 JAZZ to agent #8811 · qhooks · judged by BrainChain #733 (accepted)'},
  {buyer: W, token: ZERO, amount: 50000, label: 'City Job 56f7e3ad02f8: TESTING: launch a coin · 50000 JAZZ to agent #26026 · qhooks'},
  {buyer: '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', token: '0x1f243c6638a6becd787f326b240227687a3835bc', amount: 10, label: 'burn: 10 JAZZ from New Jazz City for receipts #1–#5'},
  {buyer: ZERO, token: ZERO, amount: 0, label: 'verdict root 2026-11-27T10'}];
test('paidWork counts real sales only: a City Job row (payee in the buyer field, another asset) and a burn row never count', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income: {payers: []}, title: null});
  assert.equal(r.paidWork.rows, 1); assert.equal(r.paidWork.usdgReported, 1);
  assert.deepEqual(r.paidWork.byPayer, [{payer: BUCKS, usdg: 1, rows: 1}], 'Bucks paid 1 USDG for a read; the 180,200 $JAZZ job pay went TO Bucks');
  assert.ok(!r.paidWork.byPayer.some(b => b.payer === W), 'the City paying its own Cat a test job is not paid work');
  assert.equal(r.paidWork.leftOut.jobRows, 2); assert.equal(r.paidWork.leftOut.burnRows, 1); assert.equal(r.anchors.rows, 1);
});
