// cat-decisions.mjs: the public decision feed for "Watch your Cat trade, live" (KB 12:22 AM ET 12-02, quant 12:23/12:25).
import test from 'node:test';
import assert from 'node:assert/strict';
import {decisionRow, decisionLog, decisionsRead, decisionsPage, plain, decisionsOpen, SCHEMA} from './cat-decisions.mjs';

const NOW = Date.parse('2026-12-02T05:30:00Z'), TS = Math.floor(NOW / 1000) - 60;
const POOL = '0x' + 'ab'.repeat(32), TX = '0x' + 'cd'.repeat(32), MARK = '0x' + 'ef'.repeat(32);
const ev = (o = {}) => ({schema: SCHEMA, cat: 4, ts: TS, seq: 1, action: 'skip', market: {chain: 'robinhood', pool: POOL, base: 'QHOOKS', quote: 'WETH'},
  amountIn: null, minOut: null, reason: 'The 1-hour trend is flat and the book is thin; waiting.',
  levels: {ma: [{len: 20, value: 0.0001021}, {len: 50, value: 0.0001013}], support: 0.000099, resistance: 0.000106, stopLoss: 0.000093, takeProfit: 0.000119},
  thesisId: 't-4-1', thesis: {text: 'Buy strength above the 50-period average.', changesMind: 'A close under support.'}, receipt: null, paper: true, ...o});
const opts = {now: NOW};

test('a well-formed row is rebuilt from its known fields; stop and target never leave', () => {
  const r = decisionRow(ev({extra: 'x', levels: {...ev().levels, secret: 1}}), 4, opts);
  assert.deepEqual(Object.keys(r).sort(), ['action', 'cat', 'levels', 'market', 'paper', 'reason', 'receipt', 'schema', 'seq', 'thesis', 'thesisId', 'ts']);
  assert.deepEqual(r.levels, {ma: [{len: 20, value: 0.0001021}, {len: 50, value: 0.0001013}], support: 0.000099, resistance: 0.000106});
  assert.equal(JSON.stringify(r).includes('stopLoss') || JSON.stringify(r).includes('takeProfit') || JSON.stringify(r).includes('0.000093'), false, 'shell 12:24: holder-only');
  assert.equal(r.market.pool, POOL); assert.equal(r.receipt, null); assert.equal(r.paper, true);
});

test('sizes only on a buy or a sell; receipts only on a buy or a sell, and only real tx hashes', () => {
  const buy = decisionRow(ev({action: 'buy', seq: 2, paper: false, amountIn: '0.002 WETH', minOut: '19,400 QHOOKS', receipt: {markTx: MARK.toUpperCase().replace('0X', '0x'), tradeTx: TX}}), 4, opts);
  assert.equal(buy.amountIn, '0.002 WETH'); assert.equal(buy.minOut, '19,400 QHOOKS'); assert.deepEqual(buy.receipt, {markTx: MARK, tradeTx: TX});
  const hold = decisionRow(ev({action: 'hold', amountIn: '0.002 WETH', receipt: {tradeTx: TX}}), 4, opts);
  assert.equal('amountIn' in hold, false); assert.equal(hold.receipt, null);
  const junk = decisionRow(ev({action: 'sell', amountIn: '<b>1</b> WETH', minOut: '1 WETH; DROP', receipt: {markTx: '0x' + '1'.repeat(63), tradeTx: 'javascript:alert(1)'}}), 4, opts);
  assert.equal(junk.amountIn, null); assert.equal(junk.minOut, null); assert.equal(junk.receipt, null);
});

test('a live trade (buy, sell, or a stop/target exit) waits for its trade: at its mark or with no receipt it is held back; paper rows pass', () => {
  for (const receipt of [{markTx: MARK}, null, {tradeTx: 'not a hash'}])
    for (const action of ['buy', 'sell', 'stop', 'target']) assert.equal(decisionRow(ev({action, paper: false, receipt}), 4, opts), null, `${action} ${JSON.stringify(receipt)}`);
  const exit = decisionRow(ev({action: 'stop', paper: false, amountIn: '19,400 QHOOKS', receipt: {markTx: MARK, tradeTx: TX}}), 4, opts);
  assert.equal(exit.receipt.tradeTx, TX); assert.equal(exit.amountIn, '19,400 QHOOKS', 'an exit carries its receipt and size like a sell (review-2 12:41)');
  assert.equal(decisionRow(ev({action: 'buy', paper: false, receipt: {markTx: MARK, tradeTx: TX}}), 4, opts).receipt.tradeTx, TX);
  assert.equal(decisionRow(ev({action: 'buy', paper: true, receipt: null}), 4, opts).action, 'buy', 'a paper buy has no trade to front-run');
  assert.equal(decisionRow(ev({action: 'hold', paper: false, receipt: null}), 4, opts).action, 'hold');
  // the same seq stored twice, first at the mark and then filled: the filled one is the row
  const log = decisionLog({events: [ev({seq: 7, action: 'buy', paper: false, receipt: {markTx: MARK}}), ev({seq: 7, action: 'buy', paper: false, receipt: {markTx: MARK, tradeTx: TX}})]}, 4, opts);
  assert.deepEqual(log.map(r => [r.seq, r.receipt.tradeTx]), [[7, TX]]);
});

test('rows that are not this Cat\'s well-formed decision are dropped', () => {
  for (const bad of [ev({schema: 'other/v1'}), ev({cat: 5}), ev({cat: '4'}), ev({seq: -1}), ev({seq: 1.5}), ev({action: 'liquidate'}),
    ev({ts: 1_700_000_000}), ev({ts: Math.floor(NOW / 1000) + 3600}), ev({market: {chain: 'base', pool: POOL}}), ev({market: null}), null, 'x', 7])
    assert.equal(decisionRow(bad, 4, opts), null, JSON.stringify(bad));
});

test('plain words: invisible, direction and control characters go; lengths are capped', () => {
  const r = decisionRow(ev({reason: 'Buy​ now‮ ok󠁁 a️bㅤc͏d\nline\ttab', thesisId: 't 4', thesis: {text: 'x'.repeat(900), changesMind: '​'}}), 4, opts);
  assert.equal(r.reason, 'Buy now ok abcd line tab');
  assert.equal(r.thesisId, null, 'a thesis id is a short token');
  assert.equal([...r.thesis.text].length, 400); assert.equal(r.thesis.changesMind, null);
  assert.equal(plain('x'.repeat(500), 200).length, 200); assert.equal(plain(5, 10), null); assert.equal(plain('​‮', 10), null);
  const lv = decisionRow(ev({levels: {ma: [{len: 0, value: 1}, {len: 20, value: -1}, {len: 20, value: Infinity}, {len: 9, value: 2}, ...Array(9).fill({len: 5, value: 1})], support: 'x', resistance: 1e20}}), 4, opts).levels;
  assert.deepEqual(lv, {ma: [{len: 9, value: 2}, {len: 5, value: 1}], support: null, resistance: null}, 'five averages read at most; bad numbers dropped');
});

test('the log: by seq, each seq once (first stored wins), the newest 200; a bare list or {events}', () => {
  const list = [ev({seq: 3, reason: 'three'}), ev({seq: 1}), ev({seq: 3, reason: 'again'}), ev({seq: 2, cat: 9}), ev({seq: 2})];
  assert.deepEqual(decisionLog({events: list}, 4, opts).map(r => [r.seq, r.reason.slice(0, 5)]), [[1, 'The 1'], [2, 'The 1'], [3, 'three']]);
  assert.deepEqual(decisionLog(list, 4, opts).map(r => r.seq), [1, 2, 3]);
  assert.deepEqual(decisionLog(null, 4, opts), []); assert.deepEqual(decisionLog({events: 'x'}, 4, opts), []);
  const many = Array.from({length: 450}, (_, i) => ev({seq: i}));
  const out = decisionLog({events: many}, 4, opts); assert.equal(out.length, 200); assert.equal(out[0].seq, 250); assert.equal(out.at(-1).seq, 449);
});

test('read from KV cat:decisions:<cat>; pages by since; the gate', async () => {
  const kv = new Map([['cat:decisions:4', {events: [ev({seq: 1}), ev({seq: 2}), ev({seq: 3})]}]]), asked = [];
  const env = {USAGE: {get: async (k, t) => { asked.push([k, t]); return kv.get(k) ?? null; }}};
  const rows = await decisionsRead(env, 4, opts);
  assert.deepEqual(asked, [['cat:decisions:4', 'json']]); assert.equal(rows.length, 3);
  assert.deepEqual(await decisionsRead({USAGE: {get: async () => { throw new Error('kv down'); }}}, 4, opts), []);
  assert.deepEqual(await decisionsRead({}, 4, opts), []);
  const q = s => new URLSearchParams(s);
  assert.deepEqual(decisionsPage(rows, q('')).items.map(r => r.seq), [1, 2, 3]);
  assert.deepEqual(decisionsPage(rows, q('limit=2')).items.map(r => r.seq), [2, 3], 'without since: the newest');
  const p = decisionsPage(rows, q('since=1&limit=1')); assert.deepEqual(p.items.map(r => r.seq), [2]); assert.equal(p.next, 2);
  assert.deepEqual(decisionsPage(rows, q('since=3')).items, []); assert.equal(decisionsPage(rows, q('since=3')).next, 3);
  assert.equal(decisionsOpen({CAT_DECISIONS: 'on'}), true); assert.equal(decisionsOpen({}), false); assert.equal(decisionsOpen({CAT_DECISIONS: 'true'}), false);
});
