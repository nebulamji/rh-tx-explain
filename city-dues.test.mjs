// The City round's dues (city-dues.mjs, plan P3-13): read from what calls-on.js writes (cat_calls_on, cat_calls_on_pay),
// on the Cat's record and in the City's revenue read. In-memory D1; no chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {duesPaid, catDues, duesTotals} from './city-dues.mjs';
import {catRevenue} from './cat-revenue.mjs';
import {catRecord} from './cat-record.mjs';

function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
// The same tables newjazzcity-site functions/_lib/calls-on.js creates.
const SCHEMA = ['CREATE TABLE cat_calls_on_pay (tx TEXT PRIMARY KEY, cat INTEGER NOT NULL, payer TEXT NOT NULL, jazz TEXT NOT NULL, usd_cents INTEGER NOT NULL, days INTEGER NOT NULL, block INTEGER NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE cat_calls_on (cat INTEGER PRIMARY KEY, paid_until INTEGER NOT NULL, days_total INTEGER NOT NULL, jazz_total TEXT NOT NULL, updated INTEGER NOT NULL)'];
const NOW = 1795800000, E18 = 10n ** 18n;
function seeded() {
  const sqlite = new DatabaseSync(':memory:'); for (const q of SCHEMA) sqlite.exec(q);
  const pay = (tx, cat, jazz, cents, days, at) => sqlite.prepare('INSERT INTO cat_calls_on_pay VALUES (?,?,?,?,?,?,?,?)').run(tx, cat, '0x' + 'a'.repeat(40), (jazz * E18).toString(), cents, days, 100, at);
  pay('0x' + '1'.repeat(64), 7, 500n, 750, 30, NOW - 86400); pay('0x' + '2'.repeat(64), 8, 100n, 25, 1, NOW - 5 * 86400);
  sqlite.prepare('INSERT INTO cat_calls_on VALUES (?,?,?,?,?)').run(7, NOW + 29 * 86400, 30, (500n * E18).toString(), NOW - 86400);
  sqlite.prepare('INSERT INTO cat_calls_on VALUES (?,?,?,?,?)').run(8, NOW - 4 * 86400, 1, (100n * E18).toString(), NOW - 5 * 86400);
  return d1(sqlite);
}

test('who is paid now; no table yet means nobody', async () => {
  const db = seeded();
  assert.deepEqual([...await duesPaid(db, [7, 8, 9], NOW)], [7]);
  assert.deepEqual([...await duesPaid(d1(new DatabaseSync(':memory:')), [7], NOW)], []);
  assert.deepEqual([...await duesPaid(db, [], NOW)], []);
});

test('a Cat\'s dues for its record, with every payment', async () => {
  const d = await catDues(seeded(), 7, NOW);
  assert.equal(d.paid, true); assert.equal(d.daysLeft, 29); assert.equal(d.daysBought, 30); assert.equal(d.jazzPaid, 500);
  assert.deepEqual(d.payments.map(p => [p.days, p.usd, p.jazz]), [[30, 7.5, 500]]);
  const lapsed = await catDues(seeded(), 8, NOW); assert.equal(lapsed.paid, false); assert.equal(lapsed.daysLeft, 0);
  const none = await catDues(d1(new DatabaseSync(':memory:')), 7, NOW); assert.deepEqual(none, {paid: false, paidUntil: null, daysLeft: 0, daysBought: 0, jazzPaid: 0, payments: []});
  const rec = catRecord({cat: 7, wallet: '0x' + 'c'.repeat(40), rows: [], income: {}, title: null, dues: d});
  assert.equal(rec.dues.paid, true); assert.match(rec.dues.source, /takes new work in the round only while its days are paid/);
  assert.equal(catRecord({cat: 7, wallet: '0x' + 'c'.repeat(40), rows: [], income: {}, title: null}).dues, undefined, 'no section unless read');
  assert.deepEqual(catRecord({cat: 7, wallet: '0x' + 'c'.repeat(40), rows: [], income: {}, title: null, dues: null}).dues, {error: 'not read'});
});

test('the City revenue read carries the round\'s dues', async () => {
  const db = seeded();
  assert.deepEqual(await duesTotals(db, NOW), {catsPaidNow: 1, catsEver: 2, payments: 2, daysBought: 31, usd: 7.75, jazzPaid: 600});
  const r = await catRevenue(db, {now: NOW * 1000});
  assert.equal(r.roundDues.catsPaidNow, 1); assert.equal(r.roundDues.usd, '7.75'); assert.equal(r.roundDues.jazzPaid, 600);
  assert.match(r.roundDues.flow, /burnHeld\(\) burns it/); assert.match(r.roundDues.flow, /The house pays no one's dues/);
  assert.deepEqual((await catRevenue(d1(new DatabaseSync(':memory:')), {now: NOW * 1000})).roundDues.payments, 0);
});
