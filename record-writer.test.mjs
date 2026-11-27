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
const RC = {
  bullRelease: {status: '0x1', blockNumber: '0x64', logs: [transfer(USDG, BULL, A, 2_000_000)]},
  dust: {status: '0x1', blockNumber: '0x65', logs: [transfer(USDG, STRANGER, A, 1)]},
  catPaysCat: {status: '0x1', blockNumber: '0x66', logs: [transfer(USDG, B, QESC, 3_000_000), transfer(USDG, QESC, A, 3_000_000)]},
  reverted: {status: '0x0', blockNumber: '0x67', logs: [transfer(USDG, BULL, A, 2_000_000)]},
  trade: {status: '0x1', blockNumber: '0x68', logs: [{address: QHOOKS_ROUTER, topics: [TOPICS.swap, pad(A), pad(USDG), pad('0x' + '0'.repeat(40))], data: '0x' + [1_000_000, 5n * 10n ** 14n, 0, 10n ** 12n].map(word).join('')}]}};
const byTx = {[H('1')]: RC.bullRelease, [H('2')]: RC.dust, [H('3')]: RC.catPaysCat, [H('4')]: RC.reverted, [H('5')]: RC.trade};
function chain() { const calls = []; return {calls, rpc: async cs => cs.map(([m, p]) => { calls.push(m);
  if (m === 'eth_getTransactionReceipt') return byTx[p[0]] || null;
  if (m === 'eth_getBlockByNumber') return {timestamp: '0x' + (1_795_800_000 + Number(BigInt(p[0]))).toString(16)};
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
  assert.deepEqual(c.calls, ['eth_getLogs'], 'a row verified when written is not re-fetched on every read');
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
test('one transaction on two Cats: Cat B pays into escrow, the escrow pays Cat A; each record gets its own row', async () => {
  const db = fresh(), c = chain();
  const a = await recordAction({db, cat: 7, wallet: A, tx: H('3'), rpc: c.rpc}), b = await recordAction({db, cat: 8, wallet: B, tx: H('3'), rpc: c.rpc});
  assert.equal(a.kind, 'escrow-release'); assert.equal(a.place, 'city-jobs'); assert.equal(b.kind, 'payment'); assert.equal(b.place, 'bank-of-music');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM njc_cat_actions WHERE tx=?').bind(H('3')).first(); assert.equal(n.n, 2);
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
