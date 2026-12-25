// The record writer for ANY Cat (plan 11-27 P1-8): a transaction goes on a Cat's record only when its receipt proves the
// Cat's own wallet acted or was paid by a pinned escrow; kind and place come from the receipt; one tx can be on two records.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {recordAction, walletActions, decodeAction, TOPICS, ESCROWS, QHOOKS_ROUTER, RECORD_ACTION_TOOL} from './wallet-actions.mjs';
import {PLACES, placeFor, checkPlace} from './places.mjs';

const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), STRANGER = '0x' + '5e'.repeat(20);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', BULL = '0x7ab58faae65efcf0037635382caa546eac233da6', QESC = '0x9b6e579dd876c364bf232d2958d7cc45937809bf';
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const transfer = (token, from, to, v) => ({address: token, topics: [TOPICS.transfer, pad(from), pad(to)], data: '0x' + word(v)});
const H = k => '0x' + k.repeat(64).slice(0, 64);
// Bull's own Released(id, payee) next to its payout Transfer, as in real v4 releases (e.g. 0xda2b5663…) and the v5 fork proof
const released = (bull, id, payee, v) => ({address: bull, topics: ['0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392', '0x' + word(id), pad(payee)], data: '0x' + word(v)});
const ATTACKER = '0x' + 'de'.repeat(20);
const RC = {
  bullRelease: {status: '0x1', to: BULL, blockNumber: '0x64', logs: [transfer(USDG, BULL, A, 2_000_000), released(BULL, 7, A, 2_000_000)]},
  dust: {status: '0x1', to: STRANGER, blockNumber: '0x65', logs: [transfer(USDG, STRANGER, A, 1)]},
  escrowPaysTwo: {status: '0x1', to: QESC, blockNumber: '0x66', logs: [transfer(USDG, QESC, A, 3_000_000), transfer(USDG, QESC, B, 1_000_000)]},
  reverted: {status: '0x0', to: BULL, blockNumber: '0x67', logs: [transfer(USDG, BULL, A, 2_000_000)]},
  trade: {status: '0x1', to: A, blockNumber: '0x68', logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(A), pad(USDG), pad('0x' + '0'.repeat(40))], data: '0x' + [1_000_000, 5n * 10n ** 14n, 0, 10n ** 12n].map(word).join('')}]},
  // Codex #235 P1: forged events. A contract anyone deploys emits a "Transfer from the Bull escrow" or a Cat "Approval".
  forgedRelease: {status: '0x1', to: ATTACKER, blockNumber: '0x69', logs: [transfer(ATTACKER, BULL, A, 2_000_000)]},
  forgedApproval: {status: '0x1', to: ATTACKER, blockNumber: '0x6a', logs: [{address: ATTACKER, topics: [TOPICS.approval, pad(A), pad(STRANGER)], data: '0x' + word(1)}]},
  realTokenWrongTarget: {status: '0x1', to: ATTACKER, blockNumber: '0x6b', logs: [transfer(USDG, BULL, A, 2_000_000), released(BULL, 7, A, 2_000_000)]},
  bullEthRelease: {status: '0x1', to: BULL, blockNumber: '0x6c', logs: [{address: BULL, topics: ['0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392', '0x' + word(9), pad(A)], data: '0x' + word(25n * 10n ** 14n)}]}};
const byTx = {[H('1')]: RC.bullRelease, [H('2')]: RC.dust, [H('3')]: RC.escrowPaysTwo, [H('4')]: RC.reverted, [H('5')]: RC.trade, [H('6')]: RC.forgedRelease, [H('7')]: RC.forgedApproval, [H('8')]: RC.realTokenWrongTarget, [H('a')]: RC.bullEthRelease};
function chain() { const calls = []; return {calls, rpc: async cs => cs.map(([m, p]) => { calls.push(m);
  if (m === 'eth_getTransactionReceipt') return byTx[p[0]] || null;
  if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (1_795_800_000 + Number(BigInt(p[0]))).toString(16)};
  if (m === 'eth_blockNumber') return '0x' + (138_000_000).toString(16);
  if (m === 'eth_getLogs') return []; return null; })}; }
const fresh = () => d1(new DatabaseSync(':memory:'));

test('a Bull release into the Cat wallet is written: kind and place from the receipt, the facts stored', async () => {
  const db = fresh(), c = chain();
  const r = await recordAction({db, cat: 7, wallet: A, tx: H('1'), rpc: c.rpc});
  assert.equal(r.recorded, true); assert.equal(r.kind, 'escrow-release'); assert.equal(r.place, 'bull-square'); assert.equal(r.block, 100);
  assert.equal(r.facts.received[0].amount, '2'); assert.equal(r.facts.received[0].fromIs, ESCROWS[BULL]);
  const again = await recordAction({db, cat: 7, wallet: A, tx: H('1').toUpperCase().replace('0X', '0x'), rpc: c.rpc});
  assert.equal(again.recorded, false); assert.equal(again.already, true);
  c.calls.length = 0;
  const acts = await walletActions({db, cat: 7, wallet: A, rpc: c.rpc});
  assert.equal(acts.length, 1); assert.equal(acts[0].verified, true); assert.equal(acts[0].verifiedWhen, 'written'); assert.equal(acts[0].place, 'bull-square');
  assert.ok(c.calls.length && c.calls.every(m => m === 'eth_getLogs' || m === 'eth_blockNumber'), 'a row verified when written is not re-fetched on every read (only the head and the on-chain searches run)');
});
test('dust from a stranger, a reverted tx and a bad hash are refused, and nothing is written', async () => {
  const db = fresh(), c = chain();
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H('2'), rpc: c.rpc}), e => e.status === 422 && /Nothing was written/.test(e.message));
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H('4'), rpc: c.rpc}), e => e.status === 422);
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: '0x1234', rpc: c.rpc}), e => e.status === 400);
  await assert.rejects(recordAction({db, cat: 0, wallet: A, tx: H('1'), rpc: c.rpc}), e => e.status === 400);
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H('9'), rpc: c.rpc}), e => e.status === 404, 'no receipt yet');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM njc_cat_actions').first(); assert.equal(n.n, 0);
});
test('one transaction on two Cats: the qHooks escrow pays Cat A and Cat B in one release; each record gets its own row', async () => {
  const db = fresh(), c = chain();
  const a = await recordAction({db, cat: 7, wallet: A, tx: H('3'), rpc: c.rpc}), b = await recordAction({db, cat: 8, wallet: B, tx: H('3'), rpc: c.rpc});
  assert.equal(a.kind, 'escrow-release'); assert.equal(a.place, 'city-jobs'); assert.equal(b.kind, 'escrow-release'); assert.equal(b.facts.received[0].amount, '1');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM njc_cat_actions WHERE tx=?').bind(H('3')).first(); assert.equal(n.n, 2);
});
test('Codex #235: forged events prove nothing; a real payout counts only from a pinned token, from the escrow that was called', async () => {
  const db = fresh(), c = chain();
  for (const k of ['6', '7']) await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H(k), rpc: c.rpc}), e => e.status === 422, 'forged ' + k);
  // Codex #235 r4: the real USDG Transfer out of Bull, released through some other contract (a Safe, a Cat wallet), is a real payout
  const viaCaller = await recordAction({db, cat: 7, wallet: A, tx: H('8'), rpc: c.rpc}); assert.equal(viaCaller.kind, 'escrow-release');
  assert.deepEqual(decodeAction(A, RC.forgedApproval).approvals, []); assert.deepEqual(decodeAction(A, RC.forgedRelease).received, []);
  assert.deepEqual(decodeAction(A, {...RC.trade, to: ATTACKER}).trades, [], 'a router Swap naming the Cat counts only when the Cat wallet sent the transaction');
  const eth = await recordAction({db, cat: 7, wallet: A, tx: H('a'), rpc: c.rpc});
  assert.equal(eth.kind, 'escrow-release'); assert.equal(eth.facts.received[0].bullAgreement, '9'); assert.equal(eth.place, 'bull-square', 'a Bull ETH release: Released(id, payee) from Bull itself');
  assert.equal(decodeAction(A, RC.bullRelease).received.length, 1, 'a USDG release is counted once (Transfer, not also Released)');
});
test('place: a City place or a desk id; anything else is refused; the caller never sets kind or a note', async () => {
  assert.equal(checkPlace('Market-Desk'), 'market-desk'); assert.equal(checkPlace('city-jobs'), 'city-jobs'); assert.equal(checkPlace(''), null);
  assert.throws(() => checkPlace('my house'), e => e.status === 400);
  assert.ok(PLACES.has('bull-square') && PLACES.has('bull'), 'the plan\'s places and the desks are one list');
  const db = fresh(), c = chain();
  const r = await recordAction({db, cat: 7, wallet: A, tx: H('5'), place: 'call-book', kind: 'income', note: '<script>', rpc: c.rpc});
  assert.equal(r.kind, 'qhooks-trade'); assert.equal(r.place, 'call-book');
  const row = await db.prepare('SELECT note, via FROM njc_cat_actions WHERE tx=?').bind(H('5')).first(); assert.equal(row.note, null); assert.equal(row.via, 'verified');
  assert.equal(RECORD_ACTION_TOOL.inputSchema.additionalProperties, false); assert.deepEqual(Object.keys(RECORD_ACTION_TOOL.inputSchema.properties).sort(), ['cat', 'place', 'tx']);
  assert.equal(placeFor(decodeAction(A, RC.trade)), 'market-desk');
});
test('migration 0010 keeps every existing row and makes (tx, cat) the key; reads work before and after it', async () => {
  const raw = new DatabaseSync(':memory:'), db = d1(raw);
  raw.exec('CREATE TABLE njc_cat_actions (tx TEXT PRIMARY KEY, cat INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT, at INTEGER NOT NULL)');
  raw.prepare('INSERT INTO njc_cat_actions VALUES (?,?,?,?,?)').run(H('1'), 7, 'qhooks-trade', 'house note', 1);
  const before = await walletActions({db, cat: 7, wallet: A, rpc: chain().rpc});
  assert.equal(before.length, 1); assert.equal(before[0].verified, true, 'old schema: the select falls back and the receipt is read');
  await assert.rejects(recordAction({db, cat: 8, wallet: A, tx: H('1'), rpc: chain().rpc}), e => e.status === 503, 'writes say the table needs the migration');
  raw.exec(readFileSync(new URL('./migrations/0010-cat-actions-any-cat.sql', import.meta.url), 'utf8'));
  const row = raw.prepare('SELECT * FROM njc_cat_actions WHERE tx=?').get(H('1')); assert.equal(row.note, 'house note'); assert.equal(row.via, 'house');
  const r = await recordAction({db, cat: 8, wallet: A, tx: H('1'), rpc: chain().rpc}); assert.equal(r.recorded, true, 'the same tx on a second Cat after the rebuild');
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM njc_cat_actions').get().n, 2);
});
test('Codex #235 r3: a Cat held by a Safe (or by another Cat) trades through its holder; the holder chain counts, a stranger never', async () => {
  const SAFE = '0x' + 'a5'.repeat(20), CATB = '0x' + 'cb'.repeat(20), X = '0x' + 'e0'.repeat(20);
  const swapLog = {address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(A), pad(USDG), pad('0x' + '0'.repeat(40))], data: '0x' + [1_000_000, 5n * 10n ** 14n, 0, 10n ** 12n].map(word).join('')};
  const viaSafe = {status: '0x1', to: SAFE, blockNumber: '0x70', logs: [swapLog]}, viaCatB = {status: '0x1', to: CATB, blockNumber: '0x71', logs: [swapLog]}, viaStranger = {status: '0x1', to: STRANGER, blockNumber: '0x72', logs: [swapLog]};
  const owners = {[A]: SAFE}, nested = {[A]: CATB, [CATB]: X};
  const rpcWith = (rcs, own) => async cs => cs.map(([m, p]) => m === 'eth_getTransactionReceipt' ? rcs[p[0]] || null : m === 'eth_getBlockByNumber' ? {timestamp: '0x6b000000'}
    : m === 'eth_call' && p[0].data === '0x8da5cb5b' ? (own[p[0].to] ? '0x' + '0'.repeat(24) + own[p[0].to].slice(2) : null) : m === 'eth_getLogs' ? [] : null);
  const db = fresh();
  const s = await recordAction({db, cat: 7, wallet: A, tx: H('b'), rpc: rpcWith({[H('b')]: viaSafe}, owners)}); assert.equal(s.kind, 'qhooks-trade', 'held by a Safe');
  const n = await recordAction({db, cat: 7, wallet: A, tx: H('c'), rpc: rpcWith({[H('c')]: viaCatB}, nested)}); assert.equal(n.kind, 'qhooks-trade', 'held by another Cat');
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H('d'), rpc: rpcWith({[H('d')]: viaStranger}, owners)}), e => e.status === 422, 'a stranger sent it');
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: H('e'), rpc: rpcWith({[H('e')]: viaSafe}, {})}), e => e.status === 422, 'an owner that cannot be read adds nothing');
});

test('Bull v5 (11-30): its USDG and ETH releases into the Cat wallet count like v4\'s; the same event from elsewhere does not', () => {
  const V5 = '0x68ea365b103f98392b1e5be9f38d4ad47b5178ed', RELEASED = '0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392';
  const usdg = decodeAction(A, {status: '0x1', to: V5, blockNumber: '0x70', logs: [transfer(USDG, V5, A, 3_000_000), released(V5, 3, A, 3_000_000)]});
  assert.equal(usdg.received.length, 1); assert.equal(usdg.received[0].from, V5); assert.equal(usdg.received[0].fromIs, ESCROWS[BULL]); assert.equal(usdg.received[0].amount, '3');
  const eth = decodeAction(A, {status: '0x1', to: V5, blockNumber: '0x71', logs: [{address: V5, topics: [RELEASED, '0x' + word(4), pad(A)], data: '0x' + word(10n ** 15n)}]});
  assert.equal(eth.received.length, 1); assert.equal(eth.received[0].bullAgreement, '4'); assert.equal(eth.received[0].from, V5);
  assert.deepEqual(decodeAction(A, {status: '0x1', to: ATTACKER, blockNumber: '0x72', logs: [{address: ATTACKER, topics: [RELEASED, '0x' + word(4), pad(A)], data: '0x' + word(10n ** 15n)}]}).received, []);
  // a v5 release whose send failed: Released plus Owed (the payee claims later) is a credit, not pay
  const OWED = '0x7db67ca0eaf1eb1df6356349ae960f6d765d6ac9107e8ba57035a12bab0d5290';
  assert.deepEqual(decodeAction(A, {status: '0x1', to: V5, blockNumber: '0x73', logs: [{address: V5, topics: [OWED, pad(A), pad('0x' + '0'.repeat(40))], data: '0x' + word(10n ** 15n)},
    {address: V5, topics: [RELEASED, '0x' + word(5), pad(A)], data: '0x' + word(10n ** 15n)}]}).received, []);
});

test('shell 12-01 (review-2 P3-1): a Bull transfer into the Cat wallet is pay only next to Bull\'s own Released to it or a Claimed; a refund never is', async () => {
  const V5 = '0x68ea365b103f98392b1e5be9f38d4ad47b5178ed', CLAIMED = '0xf7a40077ff7a04c7e61f6f26fb13774259ddf1b6bce9ecf26a8276cdd3992683';
  for (const bull of [BULL, V5]) {
    const refund = {status: '0x1', to: bull, blockNumber: '0x80', logs: [transfer(USDG, bull, A, 2_000_000)]};
    assert.deepEqual(decodeAction(A, refund).received, [], `${bull}: a refund of the Cat's own expired deal (no Released) is not pay`);
    const toOther = {status: '0x1', to: bull, blockNumber: '0x81', logs: [transfer(USDG, bull, A, 2_000_000), released(bull, 8, B, 2_000_000)]};
    assert.deepEqual(decodeAction(A, toOther).received, [], 'a Released to another payee proves nothing for this wallet');
    const two = {status: '0x1', to: STRANGER, blockNumber: '0x82', logs: [transfer(USDG, bull, A, 2_000_000), released(bull, 9, A, 2_000_000), transfer(USDG, bull, A, 5_000_000)]};
    assert.equal(decodeAction(A, two).received.length, 1, 'one release in the tx counts one transfer, not a refund riding along');
    // Claimed(address indexed asset, address indexed to, uint256 amount), Bull v5's ABI
    const claimed = {status: '0x1', to: bull, blockNumber: '0x83', logs: [transfer(USDG, bull, A, 1_000_000), {address: bull, topics: [CLAIMED, pad(USDG), pad(A)], data: '0x' + word(1_000_000)}]};
    assert.equal(decodeAction(A, claimed).received.length, 1, 'an owed payout claimed by this wallet is pay');
    const claimedByOther = {status: '0x1', to: STRANGER, blockNumber: '0x86', logs: [transfer(USDG, bull, A, 1_000_000), {address: bull, topics: [CLAIMED, pad(USDG), pad(B)], data: '0x' + word(1_000_000)}]};
    assert.deepEqual(decodeAction(A, claimedByOther).received, [], 'another wallet\'s claim in the same tx does not make a refund count (shell P3)');
    const forgedClaim = {status: '0x1', to: ATTACKER, blockNumber: '0x84', logs: [transfer(USDG, bull, A, 1_000_000), {address: ATTACKER, topics: [CLAIMED, pad(USDG), pad(A)], data: '0x' + word(1_000_000)}]};
    assert.deepEqual(decodeAction(A, forgedClaim).received, [], 'a Claimed from anyone but Bull proves nothing');
  }
  // the QHooks escrow keeps its own rule (unchanged): its transfer alone is the payout
  assert.equal(decodeAction(A, RC.escrowPaysTwo).received.length, 1);
  // through the writer: a refund is refused, nothing written
  const db = fresh(), refundTx = H('f'), rpc = async cs => cs.map(([m, p]) => m === 'eth_getTransactionReceipt' && p[0] === refundTx ? {status: '0x1', to: V5, blockNumber: '0x85', logs: [transfer(USDG, V5, A, 2_000_000)]}
    : m === 'eth_getBlockByNumber' ? {timestamp: '0x6b0a3e00'} : m === 'eth_getLogs' ? [] : null);
  await assert.rejects(recordAction({db, cat: 7, wallet: A, tx: refundTx, rpc}), e => e.status === 422, 'a refund is not written as pay');
});
