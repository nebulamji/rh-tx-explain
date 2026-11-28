// tg-4d deep review §9.11: a holder's free read (or free guard read) that fails or comes back incomplete is given back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {refundHolderRead} from './holder-entitlement.mjs';
import {refundGuardRead} from './holder-guard.mjs';
test('a refund gives back exactly one free read for that wallet and day, never below zero', async () => {
  const raw = new DatabaseSync(':memory:'), db = d1(raw);
  raw.exec('CREATE TABLE njc_holder_read_quota (wallet TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (wallet, day))');
  raw.exec("INSERT INTO njc_holder_read_quota VALUES ('0xabc', '2026-11-28', 3), ('guard:0xabc', '2026-11-28', 1), ('0xabc', '2026-11-27', 5)");
  await refundHolderRead({QDB: db}, '0xabc', '2026-11-28');
  await refundGuardRead({QDB: db}, '0xabc', '2026-11-28');
  await refundGuardRead({QDB: db}, '0xabc', '2026-11-28'); // already 0: stays 0
  const rows = Object.fromEntries(raw.prepare('SELECT wallet || \'|\' || day AS k, used FROM njc_holder_read_quota').all().map(r => [r.k, r.used]));
  assert.deepEqual(rows, {'0xabc|2026-11-28': 2, '0xabc|2026-11-27': 5}); // the guard row at 1 is deleted (CHECK used >= 1), never left at 0
});
