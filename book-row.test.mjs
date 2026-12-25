// The Book's row rule (book-row.mjs): an outside x402 payment is a settlement row naming the outside payer (the authorization's
// from, never the relayer), anchors carry no payer and no amount, escrow releases and our own wallets are never outside payers,
// and the rows written before the rule (V2 seq 98, 121, 137, 141, 143, 178) read as what they are. Receipts and rows are the
// chain's own (Robinhood Chain 4663, read 12-25); nothing here sends or writes anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementRecord, anchorRecord, paymentsIn, readRow, outsidePay, bookSummary, OUR_WALLETS, PASS_THROUGH, isOurs, ZERO, ZERO32, USDG} from './book-row.mjs';
import {PROJECT_WALLETS, INFRA_WALLETS} from './presale.mjs';
import {CITY_RELATED} from './relay-check.mjs';
import {CITY_PAYEES} from './settle-queue.mjs';
import {OURS as DEEDS_OURS} from './city-deeds.mjs';
import {LAB} from './lab.mjs';
import {ESCROWS} from './wallet-actions.mjs';

const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', HOUSE_V2 = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', CAT2 = '0xe954b56c13aa94fb60f6b3b38657eb82be74cd82';
const OUTSIDE = '0x4ef9b496c31ee57de1f58fac3d5b3aa84b34ec9d';   // paid two 0.90 USDG x402 checks on 12-15 (address check, send check)
const BULL_ESCROW = '0x7ab58faae65efcf0037635382caa546eac233da6', BUCKS = '0xf5858d7ea59b4fb176925df77d332a43e786bb65', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
// The two receipts as the chain returns them: the City settler (house v2) relayed the buyer's own transferWithAuthorization.
const receipt = (tx, nonce, idx) => ({transactionHash: tx, from: HOUSE_V2, to: USDG, status: '0x1', logs: [
  {address: USDG, topics: [AUTH_USED, pad(OUTSIDE), nonce], data: '0x', logIndex: '0x' + idx.toString(16)},
  {address: USDG, topics: [TRANSFER, pad(OUTSIDE), pad(CITY)], data: '0x' + (900000).toString(16).padStart(64, '0'), logIndex: '0x' + (idx + 1).toString(16)}]});
const ADDRESS_CHECK = receipt('0xb2fe3b655154a08ef6e75db6f4f93a07b2b7fb4289c0f9eaa27237ec9f473535', '0xaee5f26aad8ea5e7c46b997390c0997b6faf923f79da4defdd6dc5734f51e4b7', 0);
const SEND_CHECK = receipt('0x03bc3247fe15e1c5e7557f3e4cd126928f7c89b5f215a4b5073deeccb1681909', '0x8df79560e377443414b334ba1f36b5349d9c66afcafcec4a705395a42fca1094', 9);
// A record() call's args as the row a reader decodes from its Recorded event (amount in USDG, as bookRowsOf holds it).
const asRow = a => ({buyer: a[0], amount: Number(a[1]) / 1e6, token: a[2], chainId: Number(a[3]), payTx: a[4], workHash: a[5], label: a[6]});
const swap = (rc, from, to) => JSON.parse(JSON.stringify(rc).replaceAll(from.slice(2), to.slice(2)));

test('an outside x402 payment becomes a settlement row naming the outside payer, its transfer and its payee', () => {
  for (const rc of [ADDRESS_CHECK, SEND_CHECK]) {
    const got = paymentsIn(rc, {receivers: CITY_PAYEES, x402Only: true, label: p => `x402 read: ${Number(p.value) / 1e6} USDG`});
    assert.equal(got.length, 1);
    const [p] = got;
    assert.equal(p.x402, true); assert.equal(p.hold, undefined); assert.ok(p.book);
    const [buyer, amount, token, chainId, payTx, workHash, label] = p.book;
    assert.equal(buyer, OUTSIDE, 'payer = the authorization\'s from');
    assert.notEqual(buyer, rc.from, 'never the relayer (house v2 sent the transaction)');
    assert.equal(amount, 900000n); assert.equal(token, USDG); assert.equal(chainId, 4663n); assert.equal(payTx, rc.transactionHash); assert.equal(workHash, ZERO32);
    assert.equal(label, `x402 read: 0.9 USDG · from ${OUTSIDE} to ${CITY}`);
    assert.deepEqual(readRow(asRow(p.book)), {kind: 'settlement', payer: OUTSIDE, payee: CITY, outside: true});
    assert.equal(outsidePay(asRow(p.book)), true);
  }
});

test('the same payment authorized by one of our own wallets is held, never booked', () => {
  for (const ours of [CAT1, HOUSE_V2, '0xb7e507034618e122aef4a032d1678453b3c9f60b', '0xc13d826a266c798062fbdf9376761fbea42c3ad0']) {
    const [p] = paymentsIn(swap(ADDRESS_CHECK, OUTSIDE, ours), {receivers: CITY_PAYEES, x402Only: true});
    assert.equal(p.payer, ours); assert.equal(p.hold, 'our own wallet'); assert.equal(p.book, undefined);
  }
  // and a row that names one anyway (written by hand, or before the rule) is a settlement, never outside pay
  const own = asRow(settlementRecord({payer: CAT1, payee: CITY, token: USDG, amount: 18_000000n, chainId: 4663, payTx: ADDRESS_CHECK.transactionHash}));
  assert.equal(readRow(own).kind, 'settlement'); assert.equal(readRow(own).outside, false); assert.equal(outsidePay(own), false);
});

test('a plain transfer into a City payee is not an x402 sale; into a Cat wallet it is booked, payer = the transfer\'s from', () => {
  const plain = {...ADDRESS_CHECK, logs: ADDRESS_CHECK.logs.filter(l => l.topics[0] !== AUTH_USED)};
  const [held] = paymentsIn(plain, {receivers: CITY_PAYEES, x402Only: true});
  assert.equal(held.x402, false); assert.match(held.hold, /not an x402 settlement/); assert.equal(held.book, undefined);
  const toCat = swap(plain, CITY, CAT2), [booked] = paymentsIn(toCat, {receivers: [CAT2]});
  assert.equal(booked.book[0], OUTSIDE); assert.ok(booked.book[6].endsWith(` · from ${OUTSIDE} to ${CAT2}`));
  // a transfer to someone else in the same transaction, a failed transaction and another token are not payments to us
  assert.deepEqual(paymentsIn(ADDRESS_CHECK, {receivers: [CAT2]}), []);
  assert.deepEqual(paymentsIn({...ADDRESS_CHECK, status: '0x0'}, {receivers: CITY_PAYEES}), []);
  assert.deepEqual(paymentsIn(ADDRESS_CHECK, {receivers: CITY_PAYEES, token: JAZZ}), []);
});

test('an escrow release is booked with the escrow as the transfer\'s from and reads as a release, naming no outside payer (as V2 seq 141)', () => {
  const release = swap(swap({...ADDRESS_CHECK, logs: ADDRESS_CHECK.logs.slice(1)}, OUTSIDE, BULL_ESCROW), CITY, CAT2);
  const [p] = paymentsIn(release, {receivers: [CAT2], label: () => 'Cat #2 · job release'});
  assert.equal(p.release, true); assert.equal(p.x402, false); assert.equal(p.hold, undefined);
  assert.deepEqual(p.book.slice(0, 5), [BULL_ESCROW, 900000n, USDG, 4663n, release.transactionHash]);
  assert.equal(p.book[6], `Cat #2 · job release · from ${BULL_ESCROW} to ${CAT2}`);
  const k = readRow(asRow(p.book));
  assert.equal(k.kind, 'release'); assert.equal(k.payer, null); assert.equal(k.outside, null); assert.equal(k.payee, CAT2);
  assert.equal(outsidePay(asRow(p.book)), true, 'still a Cat being paid: the release stays paid work, as the old rows do');
  // an authorized-only receiver (a City payee) never books a release as a sale
  const [held] = paymentsIn(swap(release, CAT2, CITY), {receivers: CITY_PAYEES, x402Only: true});
  assert.match(held.hold, /not an x402 settlement/);
  // the old row naming the escrow reads the same way
  const seq141 = {buyer: BULL_ESCROW, amount: 1, token: USDG, chainId: 4663, payTx: '0x2aea7de3beb3e7289009ab89f6355808c66d74d74476498f3559d2cc5968f28d', label: `Cat #2 · payment (unlabeled ${BULL_ESCROW}) · job to label`};
  assert.deepEqual([readRow(seq141).kind, readRow(seq141).payer, readRow(seq141).outside], ['release', null, null]);
  for (const e of Object.keys(ESCROWS)) assert.ok(PASS_THROUGH.has(e));
});

test('system anchors mark themselves non-settlement on chain: buyer 0x0, amount 0 (as V2\'s 1,428 anchor rows already are)', () => {
  const root = '0xe12fe2c0420000000000000000000000000000000000000000000000000000ab', id = '0x' + 'cd'.repeat(32);
  const a = anchorRecord({chainId: 4663, id, workHash: root, label: 'agent check-up sweep 2026-12-25T18:00Z: 14 public agent files, 0 BLOCK, 0 REVIEW'});
  assert.deepEqual(a.slice(0, 4), [ZERO, 0n, ZERO, 4663n]); assert.equal(a[4], id); assert.equal(a[5], root);
  assert.deepEqual(readRow(asRow(a)), {kind: 'anchor', payer: null, payee: null, outside: false});
  // V2 rows as written: a check-up sweep (seq 1435), a Base verdict root (seq 1434), a call grade naming its coin (seq 1207)
  for (const r of [{buyer: ZERO, amount: 0, token: ZERO, chainId: 4663, label: 'agent check-up sweep 2026-12-25T18:00Z: 14 public agent files, 0 BLOCK, 0 REVIEW · njc-tx-explain.departmentofjazz.workers.dev/checkups'},
    {buyer: ZERO, amount: 0, token: ZERO, chainId: 8453, label: 'JazzCat #1 verdict root: 22 Base verdicts, 2026-12-25T18:00Z, list at newjazzcity.pages.dev/verdicts/'},
    {buyer: ZERO, amount: 0, token: '0x3ddeea73a656cb789d5cd70f292071b14e9d8579', chainId: 4663, label: 'call graded 72h: JazzCat #1 bearish $CLAWD at $169K → -48.8% (right) · rushr.trade/u/jazzcat1'}]) {
    assert.equal(readRow(r).kind, 'anchor'); assert.equal(outsidePay(r), false);
  }
  assert.throws(() => anchorRecord({chainId: 4663, id, label: `x · from ${OUTSIDE} to ${CITY}`}), /settlement/);
});

test('rows written before the rule never name an outside payer (V2 seq 121 named Bucks, the payee of 180,200 $JAZZ)', () => {
  const tx = '0x' + '1'.repeat(64);
  const legacy = [
    {seq: 98, buyer: CAT1, amount: 50000, token: ZERO, label: 'City Job 56f7e3ad02f8: TESTING: launch a coin · 50000 JAZZ to agent #26026 · qhooks'},
    {seq: 121, buyer: BUCKS, amount: 180200, token: ZERO, label: 'City Job fa5df98918a8: Re-derive the $JAZZ season pool from chain · 180200 JAZZ to agent #8811 · qhooks'},
    {seq: 137, buyer: '0xc13d826a266c798062fbdf9376761fbea42c3ad0', amount: 0, token: JAZZ, label: 'City Job 9ec974e1fcf8: Re-derive the $JAZZ fee splitter · 135400 JAZZ to agent #8811 · qhooks'},
    {seq: 143, buyer: CAT1, amount: 0, token: USDG, label: 'City Job 34660d34c643: TESTING (customer zero) · 1 USDG to agent #26467 · bull'}];
  for (const r of legacy) { const k = readRow({...r, chainId: 4663, payTx: tx}); assert.equal(k.kind, 'legacy', `seq ${r.seq}`); assert.equal(k.payer, null); assert.equal(outsidePay(r), false); }
  // the same 180,200 without the City Job label is still not a payment: an amount with token 0x0 has no asset
  assert.equal(readRow({buyer: BUCKS, amount: 180200, token: ZERO, label: 'x'}).kind, 'legacy');
  // a label naming a different payer than the row's buyer is refused, not believed
  assert.equal(readRow({buyer: BUCKS, amount: 1, token: USDG, label: `x · from ${OUTSIDE} to ${CITY}`}).kind, 'legacy');
});

test('settlementRecord refuses a row that breaks the rule', () => {
  const ok = {payer: OUTSIDE, payee: CITY, token: USDG, amount: 900000n, chainId: 4663, payTx: ADDRESS_CHECK.transactionHash};
  assert.equal(settlementRecord(ok)[0], OUTSIDE);
  for (const [k, v, re] of [['payer', ZERO, /payer/], ['payee', ZERO, /payee/], ['token', ZERO, /token/], ['amount', 0n, /amount/], ['payTx', ZERO32, /payTx/], ['payTx', '0x12', /payTx/], ['chainId', 0, /chainId/]])
    assert.throws(() => settlementRecord({...ok, [k]: v}), re, k);
  // a caller's text never carries a second parties tag
  assert.equal(settlementRecord({...ok, what: `read · from ${CAT1} to ${CAT2}`})[6], `read · from ${OUTSIDE} to ${CITY}`);
});

test('every own-wallet list in the worker is ours; the past outside payers are not', () => {
  for (const a of [...PROJECT_WALLETS, ...INFRA_WALLETS, ...CITY_RELATED, ...CITY_PAYEES, ...DEEDS_OURS, LAB.runner, HOUSE_V2, CITY, CAT1, CAT2]) assert.ok(OUR_WALLETS.has(a), a);
  // Octio's buyer (12-15), Agent_Minimum, FlowExecutor, bucksonchain, the v1 x402 ledger buyer and 0xd8de (11-20)
  for (const a of [OUTSIDE, '0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a', '0x3d650013f46dd2d96b5afefe4acab7a7f2727561', BUCKS, '0xf9e72f015314262856109ceccd789e4fa9d3e0da', '0xd8def6161efc4a825d2c41501aa5d6ef5b935a5b']) {
    assert.equal(isOurs(a), false, a);
    assert.equal(readRow({buyer: a, amount: 1, token: USDG, label: 'read'}).outside, true, a);
  }
});

test('the Book\'s totals count settlement payers and USDG settled, never an anchor\'s 0x0 or a legacy row\'s 180,200', () => {
  const rows = [{buyer: ZERO, amount: 0, token: ZERO, label: 'agent check-up sweep'}, {buyer: ZERO, amount: 0, token: ZERO, label: 'JazzCat #1 verdict root'},
    {buyer: BUCKS, amount: 180200, token: ZERO, label: 'City Job fa5df98918a8: · 180200 JAZZ to agent #8811'},
    {buyer: OUTSIDE, amount: 0.9, token: USDG, label: `x402 read · from ${OUTSIDE} to ${CITY}`}, {buyer: OUTSIDE, amount: 0.9, token: USDG, label: `x402 read · from ${OUTSIDE} to ${CITY}`},
    {buyer: CITY, amount: 18, token: USDG, label: `transfer · from ${CITY} to ${CAT1}`}, {buyer: BULL_ESCROW, amount: 1, token: USDG, label: 'Cat #2 · payment'}];
  assert.deepEqual(bookSummary(rows), {usdgSettled: 20.8, payers: 2, outsidePayers: 1, kinds: {anchor: 2, legacy: 1, settlement: 3, release: 1}});
});
