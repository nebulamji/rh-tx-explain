// 12-14 (laptop: "bound income next (pending, not slow)"): the 30-day chain income read inside a Cat's record has a deadline; past
// it the record answers with income pending instead of waiting (it was 23.6-36.1 s on Cats 294, 327, 359).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {incomeWithin, INCOME_LATE, RECORD_INCOME_MS} from './worker.mjs';

test('income within its deadline: a slow read is pending, a read in time passes, a failure still fails', async () => {
  const slow = new Promise(r => setTimeout(() => r({payers: [{usdg: 1}]}), 3000)), t = Date.now();
  assert.deepEqual(await incomeWithin(slow, 30), {error: INCOME_LATE, pending: true}); assert.ok(Date.now() - t < 1000, 'answered at the deadline, not when the read ends (the read takes 200 ms; generous for a loaded box)');
  assert.deepEqual(await incomeWithin(Promise.resolve({payers: []}), 30), {payers: []});
  await assert.rejects(incomeWithin(Promise.reject(Error('rpc')), 30), /rpc/);
  assert.ok(RECORD_INCOME_MS >= 5000 && RECORD_INCOME_MS <= 10000, 'inside the shop budget with the other parts');
});

test('the record reads income through the deadline, marks it pending, and a pending income is never a whole record', () => {
  const src = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /const incomeReal = czTx\.then\(relatedTx => incomeRead\(/, 'one income read: receipts, then the scan');
  assert.match(src, /timed\('income', incomeWithin\(incomeReal\)\)/, 'the answer waits for it only up to the deadline (receipts included)');
  assert.match(src, /const late = full\.then\(async v => \{ if \(!v\?\.pending\?\.includes\?\.\('income'\)\) return v;[\s\S]{0,200}r2\[1\] = real; return finish\(r2, title\);/, 'a late income finishes the record with it');
  // fast-record 12-28: the keep step is keepWhole, shared by the budgeted read, the plain read and the background refresh
  assert.match(src, /async function keepWhole\(n, parts, kv, beforeP, storedP\) \{\s*const v = await parts\.then\(x => x\.late \|\| x\.full\);/, 'the whole record (with the late income) is what gets cached and kept');
  assert.equal((src.match(/ctx\?\.waitUntil\?\.\(keepWhole\(n, parts, kv, beforeP, storedP\)/g) || []).length, 2, 'the budgeted and the plain read both keep it');
  assert.match(src, /pending: \['reputation', \.\.\.\(rest\?\.\[1\]\?\.pending \? \['income'\] : \[\]\)\]/, 'a late title keeps income listed');
  assert.match(src, /if \(income\?\.pending\) value\.pending = \[\.\.\.new Set\(.*'income'\]\)\];/, 'pending: income on the record');
  assert.match(src, /if \(!title \|\| !Array\.isArray\(rows\) \|\| !income \|\| income\.error/, 'recordWhole: an income with an error (pending) is not whole');
});
