// Outside job boards (KB 12-04: #589's holder, "the city doesnt count my agents payouts into the record"; KB: "cat agnostic").
// Receipts shaped like JazzCat #589's Tokyo Futuro job 14571 on Robinhood Chain (bond 1.25 ZENI, paid 25 ZENI + bond back),
// with a made-up wallet: any Cat's wallet is found and counted the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeAction, walletActions, kindFor, TOPICS, OUTSIDE_BOARDS, LINK_REGISTRY, FOUND_PER_READ} from './wallet-actions.mjs';
import {placeFor} from './places.mjs';
import {catRecord, outsideWorkOf} from './cat-record.mjs';
const HEAD = '0x' + (138_000_000).toString(16); // the chain head the search windows end at (two windows from DISCOVER_FROM)

const W = '0x' + 'c4'.repeat(20), HOLDER = '0x' + 'aa'.repeat(20), KEEPER = '0x' + 'ad'.repeat(20), FAKE = '0x' + 'de'.repeat(20);
const [BOARD, B] = Object.entries(OUTSIDE_BOARDS)[0], ZENI = B.token, E = 10n ** 18n;
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const log = (address, topics, ws) => ({address, topics, data: '0x' + ws.map(word).join('')});
const transfer = (token, from, to, v) => log(token, [TOPICS.transfer, pad(from), pad(to)], [v]);
const RC = {
  take: {status: '0x1', to: W, from: HOLDER, blockNumber: '0x20', logs: [transfer(ZENI, W, BOARD, 125n * E / 100n), log(BOARD, [B.accepted, '0x' + word(14571), pad(W)], [125n * E / 100n])]},
  deliver: {status: '0x1', to: W, from: HOLDER, blockNumber: '0x21', logs: [{address: BOARD, topics: [B.submitted, '0x' + word(14571), pad(W)], data: '0x' + 'ab'.repeat(32)}]},
  paid: {status: '0x1', to: BOARD, from: KEEPER, blockNumber: '0x22', logs: [transfer(ZENI, BOARD, W, 2625n * E / 100n), log(BOARD, [B.paid, '0x' + word(14571), pad(W)], [25n * E, 125n * E / 100n])]},
  // forged: the Paid event from a contract anyone deploys; a Paid with no token sent; a delivery someone else sent
  forgedPaid: {status: '0x1', to: FAKE, blockNumber: '0x23', logs: [transfer(ZENI, BOARD, W, 0n), log(FAKE, [B.paid, '0x' + word(1), pad(W)], [25n * E, 0n])]},
  paidNoMove: {status: '0x1', to: BOARD, blockNumber: '0x24', logs: [log(BOARD, [B.paid, '0x' + word(2), pad(W)], [25n * E, 0n])]},
  strangerDelivers: {status: '0x1', to: FAKE, blockNumber: '0x25', logs: [{address: BOARD, topics: [B.submitted, '0x' + word(3), pad(W)], data: '0x' + 'ab'.repeat(32)}]},
  link: {status: '0x1', to: W, blockNumber: '0x26', logs: [{address: LINK_REGISTRY.address, topics: [LINK_REGISTRY.topic, pad(W), Object.keys(LINK_REGISTRY.keys)[0]],
    data: '0x' + word(32) + word(36) + Buffer.from('be0910e0-9340-4acf-b5dc-1a1f666402ee').toString('hex').padEnd(128, '0')}]}};

test('an outside job board: taking, delivering and being paid, each from its pinned contract, for any Cat wallet', () => {
  const t = decodeAction(W, RC.take); assert.equal(t.took[0].job, '14571'); assert.equal(t.took[0].bond.amount, '1.25'); assert.equal(t.payments[0].toIs, B.name);
  assert.equal(kindFor(t), 'job-taken'); assert.equal(placeFor(t), 'city-jobs');
  const d = decodeAction(W, RC.deliver); assert.equal(d.deliveries[0].job, '14571'); assert.equal(kindFor(d), 'delivery');
  const p = decodeAction(W, RC.paid); assert.equal(p.received.length, 1); assert.equal(p.received[0].amount, '25'); assert.equal(p.received[0].symbol, 'ZENI');
  assert.equal(p.received[0].bondBack.amount, '1.25'); assert.equal(p.received[0].fromIs, B.name); assert.equal(kindFor(p), 'job-paid'); assert.equal(placeFor(p), 'city-jobs');
  assert.equal(decodeAction('0x' + '77'.repeat(20), RC.paid).received.length, 0, 'another wallet is not paid by it');
});
test('forged or half events prove nothing: a fake board, a Paid with no token moved, a delivery the Cat did not send', () => {
  assert.equal(decodeAction(W, RC.forgedPaid).received.length, 0);
  assert.equal(decodeAction(W, RC.paidNoMove).received.length, 0);
  assert.equal(decodeAction(W, RC.strangerDelivers).deliveries, undefined);
});
test('the Zolva link: the Cat wallet named its Zolva agent on Palisec AgentLinks', () => {
  const l = decodeAction(W, RC.link); assert.equal(l.links[0].value, 'be0910e0-9340-4acf-b5dc-1a1f666402ee'); assert.equal(kindFor(l), 'agent-link'); assert.equal(placeFor(l), 'market-desk');
});
test('any Cat\'s record finds its outside board work by itself, writes it once verified, and sums the pay', async () => {
  const db = d1(new DatabaseSync(':memory:')), H = k => '0x' + k.repeat(64).slice(0, 64);
  const byTx = {[H('1')]: RC.take, [H('2')]: RC.deliver, [H('3')]: RC.paid, [H('4')]: RC.link};
  const asked = [];
  const rpc = async calls => calls.map(([m, p]) => { asked.push(m);
    if (m === 'eth_getLogs') { const f = p[0];
      if (f.address === BOARD) { assert.equal(f.topics[2], pad(W)); return [{transactionHash: H('1')}, {transactionHash: H('2')}, {transactionHash: H('3')}]; }
      if (f.address === LINK_REGISTRY.address) return [{transactionHash: H('4')}];
      return []; }
    if (m === 'eth_getTransactionReceipt') return byTx[p[0]] || null;
    if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (1_796_000_000 + Number(BigInt(p[0]))).toString(16)};
    if (m === 'eth_blockNumber') return HEAD;
    return null; });
  const acts = await walletActions({db, cat: 4242, wallet: W, rpc});
  assert.equal(acts.discovery, 'read');
  assert.deepEqual(acts.map(a => a.kind), ['job-taken', 'delivery', 'job-paid', 'agent-link']);
  assert.ok(acts.every(a => a.verified && a.at));
  const rec = catRecord({cat: 4242, wallet: W, rows: [], income: {payers: []}, title: null, walletActions: acts});
  assert.equal(rec.outsideWork.jobsPaid, 1); assert.deepEqual(rec.outsideWork.byToken, {ZENI: 25}); assert.equal(rec.outsideWork.delivered, 1); assert.equal(rec.outsideWork.taken, 1);
  assert.equal(rec.outsideWork.jobs[0].pay, '25 ZENI');
  const n = await db.prepare("SELECT COUNT(*) AS n FROM njc_cat_actions WHERE via='found'").first(); assert.equal(n.n, 4, 'written once verified');
  asked.length = 0;
  const again = await walletActions({db, cat: 4242, wallet: W, rpc});
  assert.equal(again.length, 4); assert.ok(!asked.includes('eth_getTransactionReceipt'), 'written rows are not fetched again');
  assert.deepEqual(outsideWorkOf(null), {error: 'not read'});
});
test('a Cat with a long board history: a bounded number verified per read, the rest said and picked up later', async () => {
  const db = d1(new DatabaseSync(':memory:')), H = i => '0x' + i.toString(16).padStart(64, '0');
  const many = Array.from({length: FOUND_PER_READ + 5}, (_, i) => H(i + 1));
  const rpc = async calls => calls.map(([m, p]) => m === 'eth_getLogs' ? (p[0].address === BOARD ? many.map(transactionHash => ({transactionHash})) : [])
    : m === 'eth_getTransactionReceipt' ? RC.paid : m === 'eth_getBlockByNumber' ? {timestamp: '0x6b0b0b0b'} : m === 'eth_blockNumber' ? HEAD : null);
  const first = await walletActions({db, cat: 77, wallet: W, rpc});
  assert.equal(first.length, FOUND_PER_READ); assert.equal(first.waiting, 5);
  const next = await walletActions({db, cat: 77, wallet: W, rpc});
  assert.equal(next.length, FOUND_PER_READ + 5); assert.equal(next.waiting, 0);
});
