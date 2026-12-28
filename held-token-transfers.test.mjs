// The refund list for token transfers sent just before the hold (scripts/held-token-transfers.mjs, review 12-28 P1): which block
// to start from, and which rows are possible refunds. Pure functions only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fromBlock, label, WINDOW_S, PAYEES} from './scripts/held-token-transfers.mjs';

const LIVE = 1798500000, CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', FLOW = '0x47c1fd0c5c1947136c7aee3ce9046f697fc91ebe', BUYER = '0x' + '7'.repeat(40);

test('the window starts a full hour (plus a margin) before go-live, from the measured block rate', () => {
  const b = fromBlock({head: 1_000_000, headTs: LIVE + 600, blocksPerSecond: 8, liveTs: LIVE});
  assert.equal(b, 1_000_000 - (600 + WINDOW_S) * 8 - 600);
  assert.equal(fromBlock({head: 100, headTs: LIVE, blocksPerSecond: 8, liveTs: LIVE}), 0, 'never below block 0');
  assert.ok(PAYEES[CITY]);
});

test('a direct transfer from an outside payer inside the hour is a refund candidate; x402, house and older ones are not', () => {
  const at = LIVE - 900;
  assert.equal(label({token: FLOW, payer: BUYER, payee: CITY, value: '5', time: at, auth: []}, LIVE).refundCandidate, true);
  assert.equal(label({token: FLOW, payer: BUYER, payee: CITY, value: '5', time: LIVE + 60, auth: []}, LIVE).refundCandidate, true, 'sent after go-live: nothing redeems it');
  const x402 = label({token: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', payer: BUYER, payee: CITY, value: '900000', time: at, auth: [{authorizer: BUYER}]}, LIVE);
  assert.equal(x402.kind, 'x402'); assert.equal(x402.refundCandidate, false);
  const house = label({token: FLOW, payer: '0x6cf1456958a7853b4e9114e08b723745fcd857a2', payee: CITY, value: '5', time: at, auth: []}, LIVE);
  assert.equal(house.house, '$JAZZ payee splitter'); assert.equal(house.refundCandidate, false);
  assert.equal(label({token: FLOW, payer: BUYER, payee: CITY, value: '5', time: LIVE - WINDOW_S - 1, auth: []}, LIVE).refundCandidate, false, 'older than the hour');
  assert.match(label({token: FLOW, payer: BUYER, payee: CITY, value: '5', time: at, auth: []}, LIVE).timeEt, /(AM|PM)$/);
});
