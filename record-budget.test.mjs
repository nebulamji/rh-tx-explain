// slime P0-2g: a cold cat_self waited 8.7 s on the site's title read (11-14 s cold), which feeds only the reputation.
// budgetedRecord answers once every other source is in, waiting for the title only until titleWaitMs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetedRecord} from './worker.mjs';
const after = (ms, v) => new Promise(r => setTimeout(() => r(v), ms));
const parts = ({restMs, titleMs}) => {
  const rest = after(restMs, ['rows']), title = after(titleMs, {transfers: {agent: {reviews: 3}}});
  const build = (r, t) => ({rows: r[0], reputation: t ? t.transfers.agent : null});
  return Promise.resolve({rest, title, build, full: Promise.all([rest, title]).then(([r, t]) => build(r, t))});
};
test('a slow title: the answer comes when the rest is in, with reputation pending', async () => {
  const t0 = Date.now(), v = await budgetedRecord(parts({restMs: 20, titleMs: 2000}), 1500, {titleWaitMs: 150});
  assert.ok(Date.now() - t0 < 600, 'did not wait for the title');
  assert.deepEqual(v, {rows: 'rows', reputation: null, pending: ['reputation']});
});
test('a title inside the wait: the whole record, nothing pending', async () => {
  const v = await budgetedRecord(parts({restMs: 20, titleMs: 60}), 1500, {titleWaitMs: 300});
  assert.deepEqual(v, {rows: 'rows', reputation: {reviews: 3}});
});
test('the rest slower than the wait: the title gets until the rest is in (no extra wait)', async () => {
  const v = await budgetedRecord(parts({restMs: 300, titleMs: 2000}), 1500, {titleWaitMs: 100});
  assert.deepEqual(v.pending, ['reputation']); assert.equal(v.rows, 'rows');
});
test('the rest past the budget: the record is pending, nothing guessed', async () => {
  const v = await budgetedRecord(parts({restMs: 800, titleMs: 50}), 200, {titleWaitMs: 100});
  assert.deepEqual(v, {pending: ['record'], partial: true});
});
test('a failed source still fails the read (the caller answers the error)', async () => {
  const rest = Promise.reject(new Error('rows unreadable')); rest.catch(() => {});
  const p = Promise.resolve({rest, title: after(10, null), build: () => ({}), full: rest});
  await assert.rejects(budgetedRecord(p, 500), /rows unreadable/);
});
