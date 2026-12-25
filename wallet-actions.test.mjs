// What a Cat did from its own wallet: each recorded hash is re-verified from its receipt. Synthetic receipts shaped like the
// fork run of 2026-11-27 (JazzCat #1: 1 USDG -> ETH -> $JAZZ through qHooks, City as referrer; 6.10 USDG to qHooks).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {decodeAction, walletActions, TOPICS, QHOOKS_ROUTER, DISCOVER_FROM, LOG_WINDOW, LAST_MIN, BATCH_CALLS, discoverWindows, OUTSIDE_BOARDS, FOUND_PER_READ} from './wallet-actions.mjs';
import {splitOrTopics} from './worker.mjs';
import {catRecord, stableUnits, CITY_LABEL} from './cat-record.mjs';
import {LABELS} from './wallet-actions.mjs';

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
  const acts = await walletActions({db, cat: 3, wallet: W, rpc: async calls => calls.map(([m, p]) => { seen.push(m); if (m === 'eth_blockNumber') return '0x' + (138_000_000).toString(16);
    if (m === 'eth_getLogs') { if (p[0].address !== QHOOKS_ROUTER) return []; assert.equal(p[0].topics[1], '0x' + W.slice(2).toLowerCase().padStart(64, '0')); return [{transactionHash: H('b')}, {transactionHash: H('c')}]; }
    return byTx[p[0]] || null; })});
  assert.equal(acts.discovery, 'read'); assert.equal(acts.length, 2, 'the recorded hash is not listed twice');
  const found = acts.find(a => a.tx === H('c')); assert.ok(found.verified); assert.match(found.note, /Found on chain/); assert.equal(found.trades.length, 1);
  assert.deepEqual(seen.slice(0, 2), ['eth_blockNumber', 'eth_getLogs']);
});

// 12-14: the search ran from DISCOVER_FROM to 'latest' in one query per contract. The official node refuses a log query over
// 10,000,000 blocks per topic value (100,000 for an OR list): "query spans N blocks (a to b), but only 10000000 are allowed for
// this request; narrow the block range". The span passed that on 12-09, so the search stopped answering and records waited out
// the RPC budget. This stub answers like that node: the head, logs by block range, the cap, and the split of OR lists that the
// worker's rpcBatch does (splitOrTopics); a refused query fails the whole batch, as rpcBatchRaw does.
const HEAD = DISCOVER_FROM + 14_182_908; // the head on 12-14
function nodeLike({head = HEAD, logs = [], receipts = {}, down = () => false, wait = () => 0} = {}) {
  const spans = [], asked = [], batches = [];
  const one = ([m, p]) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getTransactionReceipt') { asked.push(p[0]); return receipts[p[0]] || null; }
    if (m !== 'eth_getLogs') return null;
    const f = p[0], lo = Number(BigInt(f.fromBlock)), hi = f.toBlock === 'latest' ? head : Number(BigInt(f.toBlock));
    const or = (f.topics || []).some(t => Array.isArray(t) && t.length > 1), cap = or ? 100_000 : 10_000_000;
    spans.push([lo, hi]);
    if (hi - lo + 1 > cap) throw Error(`RPC call failed (query spans ${hi - lo + 1} blocks (${lo} to ${hi}), but only ${cap} are allowed for this request; narrow the block range); nothing was charged.`);
    if (down(lo, hi)) throw Error('RPC unavailable (HTTP 503); nothing was charged.');
    const fits = l => l.address === f.address && l.block >= lo && l.block <= hi && (f.topics || []).every((t, i) => t == null || (Array.isArray(t) ? t : [t]).includes(l.topics[i]));
    return logs.filter(fits).map(l => ({address: l.address, topics: l.topics, transactionHash: l.tx, blockNumber: '0x' + l.block.toString(16), logIndex: '0x0'}));
  };
  const rpc = async calls => { const ms = wait(calls); if (ms === Infinity) return new Promise(() => {}); if (ms) await new Promise(r => setTimeout(r, ms));
    batches.push(calls.flatMap(splitOrTopics).length);
    return calls.map(c => { const parts = splitOrTopics(c).map(one); return parts.length === 1 ? parts[0] : parts.flat().sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber))); }); };
  return {rpc, spans, asked, batches};
}
const HX = i => '0x' + i.toString(16).padStart(64, '0');

test('the search windows cover the start to the head with no gap or overlap, each under the node\'s 10M cap', () => {
  const B = DISCOVER_FROM + LOG_WINDOW + LAST_MIN; // the first head that needs two windows
  for (const head of [DISCOVER_FROM, DISCOVER_FROM + LOG_WINDOW - 1, DISCOVER_FROM + LOG_WINDOW, B - 1, B, B + 1, HEAD, DISCOVER_FROM + 5 * LOG_WINDOW, DISCOVER_FROM + 5 * LOG_WINDOW + 7]) {
    const w = discoverWindows(head), end = x => x === 'latest' ? head : x;
    assert.equal(w[0][0], DISCOVER_FROM); assert.equal(w.at(-1)[1], 'latest', 'the last window ends at latest');
    w.forEach(([lo, hi], i) => { assert.ok(end(hi) - lo + 1 <= LOG_WINDOW + LAST_MIN); if (i) assert.equal(lo, w[i - 1][1] + 1, 'contiguous'); });
    if (w.length > 1) assert.ok(head - w.at(-1)[0] + 1 > LAST_MIN, `head ${head}: the last window starts more than LAST_MIN below the head, so a lagging node never sees it reversed`);
  }
  assert.equal(discoverWindows(B - 1).length, 1); assert.equal(discoverWindows(B).length, 2);
  assert.ok(LOG_WINDOW + LAST_MIN < 10_000_000);
});

test('a trade 14M blocks after the start is found: the search runs in windows the node accepts (it refused one wide query)', async () => {
  const sell = HX(1), buy = HX(2), swapAt = (tx, block) => ({address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(W)], tx, block});
  const n = nodeLike({logs: [swapAt(sell, DISCOVER_FROM + 200_000), swapAt(buy, HEAD - 1_000)], receipts: {[sell]: R.sell, [buy]: R.buy}});
  const acts = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 5, wallet: W, rpc: n.rpc});
  assert.equal(acts.discovery, 'read', 'the search answered');
  assert.deepEqual(acts.map(a => [a.tx, a.kind, a.verified]), [[sell, 'qhooks-trade', true], [buy, 'qhooks-trade', true]], 'one trade in each window, oldest first');
  assert.ok(n.spans.length && n.spans.every(([lo, hi]) => hi - lo + 1 <= 10_000_000), 'no query over the cap');
  assert.equal(new Set(n.spans.map(String)).size, 2, 'two windows from the start to the head');
});

test('a long board history over two windows: the newest are verified first, the rest waiting', async () => {
  const [board, b] = Object.entries(OUTSIDE_BOARDS)[0], at = (i, block) => ({address: board, topics: [b.accepted, pad('0x' + '0'.repeat(39) + '1'), pad(W)], tx: HX(100 + i), block});
  const old = Array.from({length: 5}, (_, i) => at(i, DISCOVER_FROM + 10 + i)), recent = Array.from({length: FOUND_PER_READ}, (_, i) => at(5 + i, HEAD - 100 + i));
  const n = nodeLike({logs: [...old, ...recent]});
  const acts = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 6, wallet: W, rpc: n.rpc});
  assert.equal(acts.discovery, 'read'); assert.equal(acts.waiting, 5);
  assert.deepEqual([...n.asked].sort(), recent.map(l => l.tx).sort(), 'the newest FOUND_PER_READ are the ones checked this read');
});

test('a window that does not answer: the search says so, and nothing from the other window is listed as complete', async () => {
  const sell = HX(3), n = nodeLike({logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(W)], tx: sell, block: HEAD - 5}], receipts: {[sell]: R.sell},
    down: lo => lo === DISCOVER_FROM});
  const acts = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 7, wallet: W, rpc: n.rpc});
  assert.equal(acts.discovery, 'unavailable'); assert.deepEqual([...acts], []);
});

test('years of windows: every batch the relay gets stays within its 40 calls after the OR lists are split', async () => {
  const head = DISCOVER_FROM + 20 * LOG_WINDOW + 3, sell = HX(4), n = nodeLike({head, logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(W)], tx: sell, block: head - 2}], receipts: {[sell]: R.sell}});
  const acts = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 8, wallet: W, rpc: n.rpc});
  assert.equal(acts.discovery, 'read'); assert.deepEqual(acts.map(a => a.tx), [sell]);
  assert.ok(n.batches.length > 2 && n.batches.every(k => k <= BATCH_CALLS), `batch sizes ${n.batches}`);
  assert.equal(new Set(n.spans.map(String)).size, discoverWindows(head).length, 'every window searched');
});

test('one deadline for the whole search: a slow head and slow logs together run out of time, and the search says so', async () => {
  const sell = HX(5), slow = calls => calls[0][0] === 'eth_getTransactionReceipt' ? 0 : 60;
  const n = nodeLike({logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(W)], tx: sell, block: HEAD - 2}], receipts: {[sell]: R.sell}, wait: slow});
  const t = Date.now(), acts = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 9, wallet: W, rpc: n.rpc, budgetMs: 100});
  assert.equal(acts.discovery, 'unavailable', 'each part alone fits the budget, the two together do not'); assert.deepEqual([...acts], []);
  assert.ok(Date.now() - t < 1000);
  const hung = nodeLike({wait: calls => calls[0][0] === 'eth_getLogs' ? Infinity : 0});
  const h = await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 10, wallet: W, rpc: hung.rpc, budgetMs: 50});
  assert.equal(h.discovery, 'unavailable', 'a log read that never answers ends at the deadline');
  const fine = nodeLike({logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(W)], tx: sell, block: HEAD - 2}], receipts: {[sell]: R.sell}, wait: slow});
  assert.equal((await walletActions({db: d1(new DatabaseSync(':memory:')), cat: 11, wallet: W, rpc: fine.rpc, budgetMs: 1000})).discovery, 'read');
});

test('the City wallet is labelled Jazz.Bot: fresh decodes, and stored or cached rows on output (12-17)', () => {
  assert.equal(LABELS[CITY], 'Jazz.Bot (City wallet)'); assert.equal(LABELS[CITY], CITY_LABEL);
  assert.equal(decodeAction(W, R.sell).referrals[0].referrerIs, 'Jazz.Bot (City wallet)');
  // a row written before the rename: its stored facts say the old name; the record shows the new one, nothing else changes
  const stored = {walletActions: {actions: [{tx: '0x' + 'a'.repeat(64), kind: 'qhooks-trade', note: 'Found on chain: a trade', verified: true,
    referrals: [{referrer: CITY, referrerIs: 'New Jazz City (City wallet)', credit: {raw: '1', amount: '0.000000000000000001', symbol: '$JAZZ'}}],
    payments: [{to: CITY, toIs: 'New Jazz City (City wallet)'}], approvals: [{spender: QH, spenderIs: 'qHooks (the payTo in qHooks\' published skill file)'}]}]},
    other: 'paid New Jazz City (City wallet) twice'};
  const shown = stableUnits(stored), a = shown.walletActions.actions[0];
  assert.equal(a.referrals[0].referrerIs, 'Jazz.Bot (City wallet)'); assert.equal(a.payments[0].toIs, 'Jazz.Bot (City wallet)');
  assert.equal(a.approvals[0].spenderIs, stored.walletActions.actions[0].approvals[0].spenderIs, 'other labels as written');
  assert.equal(a.referrals[0].referrer, CITY); assert.equal(a.tx, stored.walletActions.actions[0].tx);
  assert.equal(shown.other, 'paid New Jazz City (City wallet) twice', 'only an exact whole label is renamed');
  assert.doesNotMatch(JSON.stringify(shown.walletActions), /New Jazz City/);
});
