// P1-6: one daily spend ledger per Cat across Orbio and every other spend, capped by the holder's signed
// maxSpendUsdgPerDay (bound to the Cat's control), enforced in one statement.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {capFor, spendToday, reserveSpend, settleSpend, spendView, dayStart} from './spend-ledger.mjs';
import {reserve} from './orbio-budget.mjs';

const HOLDER = '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB', FP = '0x' + 'd7'.repeat(32), ctl = {holder: HOLDER, fingerprint: FP};
const NOW = 1795820000;
function fresh({cap = 5, holder = HOLDER, epoch = FP} = {}) {
  const db = d1(new DatabaseSync(':memory:'));
  return db.prepare('CREATE TABLE cat_modes (cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, epoch TEXT NOT NULL, params TEXT NOT NULL, signature TEXT NOT NULL, updated INTEGER NOT NULL)').run()
    .then(() => cap == null ? null : db.prepare('INSERT INTO cat_modes VALUES (?,?,?,?,?,?)').bind(1, holder, epoch, JSON.stringify({work: ['qa'], maxSpendUsdgPerDay: cap}), '0x', 0).run())
    .then(() => db);
}
const budget = {daily: 8_000_000, monthly: 40_000_000, perCall: 5_000_000};

test('the cap is the holder\'s signed one, for the Cat\'s current control only; a sale (another holder or fingerprint) voids it', async () => {
  assert.equal(await capFor(await fresh(), 1, ctl), 5_000_000);
  assert.equal(await capFor(await fresh(), 1, {holder: HOLDER.toLowerCase(), fingerprint: FP.toUpperCase().replace('0X', '0x')}), 5_000_000, 'case does not matter');
  assert.equal(await capFor(await fresh({holder: '0x' + '1'.repeat(40)}), 1, ctl), null, 'another holder signed it');
  assert.equal(await capFor(await fresh({epoch: '0x' + 'aa'.repeat(32)}), 1, ctl), null, 'signed under an earlier control');
  assert.equal(await capFor(await fresh({cap: null}), 1, ctl), null, 'no modes, no cap');
  assert.equal(await capFor(await fresh(), 2, ctl), null, 'another Cat');
});

test('no signed cap: nothing but Orbio may spend', async () => {
  const r = await reserveSpend(await fresh({cap: null}), {cat: 1, ctl, kind: 'gas', ref: 'tx', micro: 1, now: NOW});
  assert.match(r.refused, /no signed daily cap/);
});

test('every kind sums with Orbio against one cap; settle and release; the day resets at 00:00 UTC', async () => {
  const db = await fresh({cap: 5});
  // $3.30 of Orbio today (cost 3,000,000 at a 10% fee).
  const o = await reserve(db, {cat: 1, holder: HOLDER, kind: 'ask', name: 'm', maxCost: 3_000_000, feeBps: 1000, via: 'holder', now: NOW, budget});
  assert.ok(o);
  const a = await reserveSpend(db, {cat: 1, ctl, kind: 'job', ref: 'job:abc', micro: 1_000_000, now: NOW});
  assert.ok(a.seq, 'a $1 job fits ($4.30 of $5)');
  const b = await reserveSpend(db, {cat: 1, ctl, kind: 'trade', ref: 'trade:x', micro: 1_000_000, now: NOW});
  assert.match(b.refused, /daily cap is \$5\.00; \$4\.30 is spent today/);
  await settleSpend(db, a.seq, {ok: false});
  const c = await reserveSpend(db, {cat: 1, ctl, kind: 'trade', ref: 'trade:x', micro: 1_000_000, now: NOW});
  assert.ok(c.seq, 'a released spend stops counting');
  await settleSpend(db, c.seq, {ok: true, micro: 400_000});
  const t = await spendToday(db, 1, ctl, NOW);
  assert.deepEqual({orbio: t.orbio, other: t.other, total: t.total, left: t.left}, {orbio: 3_300_000, other: 400_000, total: 3_700_000, left: 1_300_000});
  assert.equal(spendView(t).cap, '5.00'); assert.equal(spendView(t).spent.total, '3.70');
  const tomorrow = dayStart(NOW) + 86400 + 5;
  assert.equal((await spendToday(db, 1, ctl, tomorrow)).total, 0);
  // Spend under another holder (after a sale) never counts against the new one, and vice versa.
  assert.equal((await spendToday(db, 1, {holder: '0x' + '2'.repeat(40), fingerprint: FP}, NOW)).total, 0);
});

test('parallel spends can never pass the cap together', async () => {
  const db = await fresh({cap: 2});
  const rs = await Promise.all(Array.from({length: 6}, (_, i) => reserveSpend(db, {cat: 1, ctl, kind: 'gas', ref: 'g' + i, micro: 500_000, now: NOW})));
  assert.equal(rs.filter(r => r.seq).length, 4); assert.equal(rs.filter(r => r.refused).length, 2);
  assert.equal((await spendToday(db, 1, ctl, NOW)).total, 2_000_000);
});

test('an Orbio call inside its own budget is still refused by the combined cap', async () => {
  const db = await fresh({cap: 1});
  await reserveSpend(db, {cat: 1, ctl, kind: 'job', ref: 'j', micro: 900_000, now: NOW});
  const withCap = await reserve(db, {cat: 1, holder: HOLDER, kind: 'ask', name: 'm', maxCost: 200_000, feeBps: 0, via: 'holder', now: NOW, budget, cap: 1_000_000});
  assert.equal(withCap, null, '$0.90 + $0.20 passes the $1 cap');
  const fits = await reserve(db, {cat: 1, holder: HOLDER, kind: 'ask', name: 'm', maxCost: 100_000, feeBps: 0, via: 'holder', now: NOW, budget, cap: 1_000_000});
  assert.ok(fits, '$0.10 fits');
  const noCap = await reserve(db, {cat: 1, holder: HOLDER, kind: 'ask', name: 'm', maxCost: 200_000, feeBps: 0, via: 'holder', now: NOW, budget});
  assert.ok(noCap, 'without a cap Orbio keeps only its own budget, as before');
});

test('bad input is refused', async () => {
  const db = await fresh();
  await assert.rejects(reserveSpend(db, {cat: 1, ctl, kind: 'yield', ref: 'x', micro: 1, now: NOW}), /kind is one of/);
  await assert.rejects(reserveSpend(db, {cat: 1, ctl, kind: 'gas', ref: 'x', micro: 0, now: NOW}), /positive/);
});

test('review round 1: a failed cap lookup fails closed; only a missing table reads as no cap', async () => {
  const broken = {prepare: sql => ({bind: () => ({first: async () => { throw Error('D1_ERROR: network connection lost'); }, run: async () => ({}), all: async () => ({results: []})}),
    run: async () => ({}), first: async () => { throw Error('D1_ERROR: network connection lost'); }})};
  await assert.rejects(capFor(broken, 1, ctl), e => e.status === 503 && /could not be read/.test(e.message));
  const empty = d1(new DatabaseSync(':memory:'));
  assert.equal(await capFor(empty, 1, ctl), null, 'no cat_modes table yet: no cap');
  const bad = await fresh(); await bad.prepare("UPDATE cat_modes SET params='{not json' WHERE cat=1").run();
  await assert.rejects(capFor(bad, 1, ctl), e => e.status === 503);
});
