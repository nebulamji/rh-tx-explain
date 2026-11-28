// tg-4d deep review §9.10 and §9.8: a grant check that throws skips the Cat this round (never fails open), and a job whose
// city fee is still 'pending' is never delivered; a 'pending' left by a request that died can be taken over after a while.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {cityRound, DELIVERABLE_WHERE} from './city.mjs';
import {FEE_CLAIM_SQL, FEE_PENDING_STALE_MS} from './worker.mjs';

const NOW = Date.now();
function fakeDb(cats) {
  const db = {updates: [], prepare(sql) {
    const q = {args: [], bind(...a) { this.args = a; return this; },
      async all() { if (/FROM city_cats WHERE active=1/.test(sql)) return {results: cats}; return {results: []}; },
      async run() { if (/UPDATE city_cats/.test(sql)) db.updates.push(this.args); return {meta: {changes: 1}}; },
      async first() { return null; }};
    return q;
  }, async batch() { return []; }};
  return db;
}
test('§9.10: a grant re-check that throws (the chain did not answer) keeps the Cat out of this round', async () => {
  const cats = [{cat: 7, holder: '0x' + '7'.repeat(40), control: '0x' + '1'.repeat(64), expires: NOW / 1000 + 86400, checked: 0, grant_json: '{}'}];
  const real = globalThis.fetch; globalThis.fetch = async () => { throw new Error('connection reset'); };
  try {
    const r = await cityRound({QDB: fakeDb(cats)}, {run: {}, catWallet: async () => '0x' + 'c'.repeat(40), jazzOf: async () => '0x0', skillsOf: async () => new Set()});
    assert.equal(r.enrolled, 0, 'not in the round');
    assert.ok((r.skipped || []).some(s => s.cat === 7), 'named as skipped, still enrolled for next round');
  } finally { globalThis.fetch = real; }
});
test('§9.8: delivery never runs on a city fee that is still pending', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE city_jobs(id TEXT, status TEXT, escrow TEXT, fee REAL, fee_tx TEXT, taker_cat INTEGER, read TEXT)");
  db.exec("INSERT INTO city_jobs VALUES ('pending','awarded','x402',0.5,'pending',2,'ledger'), ('paid','awarded','x402',0.5,'0xabc',2,'ledger'), ('free','awarded','x402',NULL,NULL,2,'ledger'), ('unpaid','awarded','x402',0.5,NULL,2,'ledger'), ('funded','funded','bull',NULL,NULL,2,'ledger')");
  const ids = db.prepare(`SELECT id FROM city_jobs WHERE ${DELIVERABLE_WHERE} ORDER BY id`).all().map(r => r.id);
  assert.deepEqual(ids, ['free', 'funded', 'paid']);
});
test('§9.8: a pending fee claim left by a request that died is taken over after FEE_PENDING_STALE_MS, not before', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE city_jobs(id TEXT, fee_tx TEXT, updated INTEGER)");
  db.exec(`INSERT INTO city_jobs VALUES ('stale','pending',${NOW - FEE_PENDING_STALE_MS - 1000}), ('fresh','pending',${NOW - 60000}), ('none',NULL,${NOW}), ('paid','0xabc',${NOW - 99999999})`);
  const claim = id => db.prepare(FEE_CLAIM_SQL).run(NOW, id, NOW - FEE_PENDING_STALE_MS).changes;
  assert.equal(claim('stale'), 1); assert.equal(claim('fresh'), 0); assert.equal(claim('none'), 1); assert.equal(claim('paid'), 0);
});

// Codex #262: the age of 'pending' alone can't prove nothing was charged; the payment ledger decides.
import {feeSettlement} from './worker.mjs';
import {d1} from './test-d1.mjs';
import {X402_CLAIMS_SQL} from './x402-claim.mjs';
test('a stale pending fee is reconciled from the payment ledger: settled = paid (never charged twice), in flight = wait, none = take over', async () => {
  const raw = new DatabaseSync(':memory:'), db = d1(raw);
  assert.deepEqual(await feeSettlement(db, 'aaaaaaaaaaaa'), {state: 'none'}, 'no ledger table yet: nothing was ever charged');
  raw.exec(X402_CLAIMS_SQL);
  raw.prepare('INSERT INTO x402_claims (id, path, at, token, tx, valid_before) VALUES (?,?,?,?,?,?)').run('p1', '/x402/award/aaaaaaaaaaaa', NOW - 3600e3, 't', '0xfee', null);
  raw.prepare('INSERT INTO x402_claims (id, path, at, token, tx, valid_before) VALUES (?,?,?,?,?,?)').run('p2', '/x402/award/bbbbbbbbbbbb?x=1', NOW - 60e3, 't', null, Math.floor(NOW / 1000) + 600);
  raw.prepare('INSERT INTO x402_claims (id, path, at, token, tx, valid_before) VALUES (?,?,?,?,?,?)').run('p3', '/x402/award/cccccccccccc', NOW - 3600e3, 't', null, Math.floor(NOW / 1000) - 600);
  assert.deepEqual(await feeSettlement(db, 'aaaaaaaaaaaa', NOW), {state: 'paid', tx: '0xfee'}, 'settled by the request that died');
  assert.deepEqual(await feeSettlement(db, 'bbbbbbbbbbbb', NOW), {state: 'in-flight'});
  assert.deepEqual(await feeSettlement(db, 'cccccccccccc', NOW), {state: 'none'}, 'claimed, never settled, its authorization expired');
  assert.deepEqual(await feeSettlement(db, 'dddddddddddd', NOW), {state: 'none'});
  assert.deepEqual(await feeSettlement({prepare: () => ({bind: () => ({all: async () => { throw new Error('D1 down'); }})})}, 'aaaaaaaaaaaa'), {state: 'unknown'}, 'an unreadable ledger refuses');
});
