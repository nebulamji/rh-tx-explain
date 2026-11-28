// Codex #272: the quota table's migration says CHECK (used >= 1), so a refund from 1 to 0 was rejected and silently
// swallowed: a holder's FIRST free read of the day (and the first free guard read) was never given back (§9.11, #266).
// Refunds now delete the row at 1 and decrement above 1. Tested on the real migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {refundHolderRead} from './holder-entitlement.mjs';
import {refundGuardRead} from './holder-guard.mjs';
const db = () => { const raw = new DatabaseSync(':memory:'); raw.exec(readFileSync(new URL('./migrations/0001-holder-read-quota.sql', import.meta.url), 'utf8')); return raw; };
const used = (raw, k) => raw.prepare('SELECT used FROM njc_holder_read_quota WHERE wallet = ? AND day = ?').get(k, 'd')?.used ?? 0;
test('a refund at used = 1 removes the row (the CHECK forbids 0); above 1 it decrements; never below zero', async () => {
  const raw = db(), env = {QDB: d1(raw)};
  raw.exec("INSERT INTO njc_holder_read_quota VALUES ('0xabc', 'd', 1), ('guard:0xabc', 'd', 3)");
  await refundHolderRead(env, '0xABC', 'd'); assert.equal(used(raw, '0xabc'), 0, 'the first free read of the day is given back');
  await refundHolderRead(env, '0xabc', 'd'); assert.equal(used(raw, '0xabc'), 0, 'nothing to give back stays nothing');
  await refundGuardRead(env, '0xabc', 'd'); assert.equal(used(raw, 'guard:0xabc'), 2);
  await refundGuardRead(env, '0xabc', 'd'); await refundGuardRead(env, '0xabc', 'd'); assert.equal(used(raw, 'guard:0xabc'), 0);
  raw.exec("INSERT INTO njc_holder_read_quota VALUES ('0xabc', 'd', 1)"); // the next read of the day can be taken again
  assert.equal(used(raw, '0xabc'), 1);
});
