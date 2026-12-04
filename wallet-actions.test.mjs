// What a Cat did from its own wallet: each recorded hash is re-verified from its receipt. Synthetic receipts shaped like the
// fork run of 2026-11-27 (JazzCat #1: 1 USDG -> ETH -> $JAZZ through qHooks, City as referrer; 6.10 USDG to qHooks).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeAction, walletActions, TOPICS, QHOOKS_ROUTER} from './wallet-actions.mjs';
import {catRecord} from './cat-record.mjs';

const W = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', QH = '0xaf48a5ab32ef96ee7a72ed6ed4534be1bc928c73';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', ZERO = '0x' + '0'.repeat(40);
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const log = (address, topics, ws) => ({address, topics, data: '0x' + ws.map(word).join('')});
const swap = (tin, tout, i, o, fee) => log(QHOOKS_ROUTER, [TOPICS.swap, pad(W), pad(tin), pad(tout)], [i, o, 0, fee]);
const referral = v => log(QHOOKS_ROUTER, [TOPICS.referral, pad(CITY), pad(W)], [0, v]);
const transfer = (token, from, to, v) => log(token, [TOPICS.transfer, pad(from), pad(to)], [v]);
const R = {
  approve: {status: '0x1', to: W, blockNumber: '0x10', logs: [log(USDG, [TOPICS.approval, pad(W), pad(QHOOKS_ROUTER)], [1_000_000])]},
  sell: {status: '0x1', to: W, blockNumber: '0x11', logs: [transfer(USDG, W, QHOOKS_ROUTER, 1_000_000), swap(USDG, ZERO, 1_000_000, 572143466241492n, 5779226931732n), referral(1155845386346n)]},
  buy: {status: '0x1', to: W, blockNumber: '0x12', logs: [transfer(JAZZ, '0x' + '9'.repeat(40), W, 16638256113253352356735n), swap(ZERO, JAZZ, 572143466241492n, 16638256113253352356735n, 5721434662414n), referral(1144286932482n)]},
  pay: {status: '0x1', to: W, blockNumber: '0x13', logs: [transfer(USDG, W, QH, 6_100_000)]},
  failed: {status: '0x0', blockNumber: '0x14', logs: []}};

test('a qHooks trade from the Cat wallet: what it sold and bought, the router fee, and the City referral credit', () => {
  const s = decodeAction(W, R.sell);
  assert.deepEqual(s.trades[0].sold, {raw: '1000000', amount: '1', symbol: 'USDG'}); assert.equal(s.trades[0].bought.symbol, 'ETH');
  assert.equal(s.trades[0].routerFee.raw, '5779226931732'); assert.equal(s.referrals[0].referrer, CITY); assert.equal(s.referrals[0].credit.raw, '1155845386346');
  assert.equal(s.payments.length, 0, 'the USDG leg into the router is the trade, not a payment');
  const b = decodeAction(W, R.buy); assert.equal(b.trades[0].bought.symbol, '$JAZZ'); assert.equal(b.trades[0].bought.amount, '16638.256113253352356735');
});
test('an approval and a payment from the Cat wallet; another wallet\'s logs and a failed tx prove nothing', () => {
  assert.equal(decodeAction(W, R.approve).approvals[0].spenderIs, 'qHooks fee router');
  const p = decodeAction(W, R.pay).payments[0]; assert.equal(p.to, QH); assert.equal(p.amount, '6.1'); assert.match(p.toIs, /qHooks/);
  assert.equal(decodeAction('0x' + '7'.repeat(40), R.pay).payments.length, 0);
  assert.deepEqual(decodeAction(W, R.failed), {trades: [], referrals: [], approvals: [], payments: [], received: []});
});
test('the record lists each recorded hash, verified from the chain at read; an unverified one says so', async () => {
  const db = d1(new DatabaseSync(':memory:'));
  await walletActions({db, cat: 1, wallet: W, rpc: async () => []});
  const ins = (tx, kind, at) => db.prepare('INSERT INTO njc_cat_actions (tx, cat, kind, note, at) VALUES (?,?,?,?,?)').bind(tx, 1, kind, null, at).run();
  const H = k => '0x' + k.repeat(64).slice(0, 64);
  await ins(H('a'), 'approval', 1); await ins(H('b'), 'qhooks-trade', 2); await ins(H('c'), 'qhooks-trade', 3); await ins(H('d'), 'payment', 4); await ins(H('e'), 'payment', 5);
  const byTx = {[H('a')]: R.approve, [H('b')]: R.sell, [H('c')]: R.buy, [H('d')]: R.pay, [H('e')]: R.failed};
  const acts = await walletActions({db, cat: 1, wallet: W, rpc: async calls => calls.map(([, [tx]]) => byTx[tx] || null)});
  assert.deepEqual(acts.map(a => [a.kind, a.verified]), [['approval', true], ['qhooks-trade', true], ['qhooks-trade', true], ['payment', true], ['payment', false]]);
  const rec = catRecord({cat: 1, wallet: W, rows: [], income: {payers: []}, title: null, walletActions: acts});
  assert.equal(rec.walletActions.count, 5); assert.equal(rec.walletActions.verified, 4); assert.equal(rec.walletActions.actions[3].payments[0].amount, '6.1');
  const none = await walletActions({db, cat: 2, wallet: W, rpc: async () => { throw Error('node down'); }});
  assert.deepEqual(none, []); assert.equal(none.discovery, 'unavailable', 'a failed trade search is said, never read as no trades');
});

// Customer zero (11-27): a trade the Cat made through the MCP lands on its record by itself, found from the router's
// Swap(trader = the Cat's wallet) events and verified from its receipt like any recorded hash; recorded hashes aren't doubled.
test('a qHooks trade from the Cat\'s wallet that nobody recorded is found on chain and listed, verified', async () => {
  const db = d1(new DatabaseSync(':memory:'));
  const H = k => '0x' + k.repeat(64).slice(0, 64);
  await walletActions({db, cat: 3, wallet: W, rpc: async calls => calls.map(() => [])});
  await db.prepare('INSERT INTO njc_cat_actions (tx, cat, kind, note, at) VALUES (?,?,?,?,?)').bind(H('b'), 3, 'qhooks-trade', 'recorded', 1).run();
  const byTx = {[H('b')]: R.sell, [H('c')]: R.buy};
  const seen = [];
  const acts = await walletActions({db, cat: 3, wallet: W, rpc: async calls => calls.map(([m, p]) => { seen.push(m);
    if (m === 'eth_getLogs') { if (p[0].address !== QHOOKS_ROUTER) return []; assert.equal(p[0].topics[1], '0x' + W.slice(2).toLowerCase().padStart(64, '0')); return [{transactionHash: H('b')}, {transactionHash: H('c')}]; }
    return byTx[p[0]] || null; })});
  assert.equal(acts.discovery, 'read'); assert.equal(acts.length, 2, 'the recorded hash is not listed twice');
  const found = acts.find(a => a.tx === H('c')); assert.ok(found.verified); assert.match(found.note, /Found on chain/); assert.equal(found.trades.length, 1);
  assert.equal(seen[0], 'eth_getLogs');
});
