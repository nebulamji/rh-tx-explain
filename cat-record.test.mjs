// A Cat's record: paid work apart from anchors, Book vs chain differences listed, in-kind settlements never priced at a
// negotiated mark, and reputation naming the registration it scores. Synthetic inputs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catRecord, IN_KIND, RCPT} from './cat-record.mjs';
import {renderPublicCat} from './public-cat.mjs';
const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), W = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', TX = '0x' + '1'.repeat(64);
const rows = [{buyer: A, amount: 3, chainId: 4663, payTx: TX, label: 'audit (A)'}, {buyer: A, amount: 1, chainId: 4663, payTx: TX, label: 'trail (A)'},
  {buyer: B, amount: 0, chainId: 8453, payTx: TX, label: 'JazzCat #1 verdict root: 40 Base verdicts'}];
const income = {payers: [{payer: A, usdg: 4, kind: 'outside'}, {payer: B, usdg: 2, kind: 'outside'}, {payer: W, usdg: 9, kind: 'own'}]};
const title = {transfers: {agent: {erc8004Agent: 26026, reviews: {count: 3}, trust: {rung: 'Earning', source: 'https://api.raeto.cc/v1/trust/26063'}, credit: {score: 1, source: 'https://priors.trade/api/check?agent=26063'}}}};

test('paid work and anchors are counted apart, and Book vs chain differences are listed, not picked', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1]});
  assert.equal(r.paidWork.rows, 2); assert.equal(r.paidWork.usdgReported, 4); assert.equal(r.anchors.rows, 1);
  assert.equal(r.chain.usdg, 6); assert.equal(r.chain.payers, 2); // own wallet never counts as outside
  assert.deepEqual(r.chain.differsFromBook, [{payer: B, bookUsdg: 0, chainUsdg: 2}]);
});

test('a token settlement is shown with its mark and proof but never counted as USD', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1]});
  const flow = r.inKind.find(x => x.amount === '82465956.905561');
  assert.equal(flow.tokenAddress, RCPT); assert.equal(flow.usd, null); assert.equal(flow.mark.usdg, 15.2);
  assert.match(flow.tx, /^0x[0-9a-f]{64}$/); assert.match(flow.via.tx, /^0x[0-9a-f]{64}$/); assert.match(flow.note, /8\.2%/);
  assert(r.inKind.every(x => x.usd === null));
  assert.equal(r.inKind.find(x => x.amount === '10000').tx, null);
});

test('reputation names the registration each source scores', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title});
  assert.equal(r.reputation.agent, 26026);
  assert.equal(r.reputation.trust.scoresRegistration, '26063'); assert.equal(r.reputation.credit.scoresRegistration, '26063');
});

test('a failed chain read is named, never filled in', () => {
  const r = catRecord({cat: '2', wallet: W, rows: [], income: {error: 'RPC down'}, title: null});
  assert.deepEqual(r.chain, {error: 'RPC down'}); assert.equal(r.reputation, null); assert.equal(r.paidWork.rows, 0);
});

test('the card splits paid work from anchors and lists in-kind settlements with proof or "proof pending"', () => {
  const html = renderPublicCat({cat: '1', wallet: W, holder: null, balanceAtoms: '1000000', rows, inKind: IN_KIND[1], origin: 'https://fixture.example'});
  assert.match(html, /3 house-recorded rows: 2 paid work, 1 anchors/);
  assert.match(html, /Paid in other tokens/); assert.match(html, /82,465,956\.9\d* RCPT/); assert.match(html, /basescan\.org\/tx\/0x798293fc/);
  assert.match(html, /proof pending/); assert.match(html, /\/cat\/1\/record/);
});
