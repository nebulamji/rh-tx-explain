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

// The last good record (P0-2g): served only while the Cat's owner and Genesis ownership epoch read live are the ones it
// was stored with, and only for a day; never across a sale or a buyback (a buyback raises the epoch).
import {servableLastGood, sameHands, LAST_GOOD_MAX_MIN} from './worker.mjs';
test('last good: same owner and epoch within a day is served, labelled; any change, or older, is not', () => {
  const now = Date.parse('2026-11-28T02:00:00Z'), owner = '0x' + 'a'.repeat(40);
  const stored = {owner, epoch: '3', at: '2026-11-28T01:00:00Z', value: {schema: 'njc-cat-record/v1', paidWork: {rows: 2}}};
  const v = servableLastGood(stored, {owner: owner.toUpperCase().replace('0X', '0x'), epoch: '3'}, now);
  assert.equal(v.paidWork.rows, 2); assert.equal(v.lastGood.ageMinutes, 60); assert.equal(v.lastGood.ownershipEpoch, '3'); assert.match(v.lastGood.note, /not changed hands/);
  assert.equal(servableLastGood(stored, {owner, epoch: '4'}, now), null, 'a sale or buyback raises the epoch');
  assert.equal(servableLastGood(stored, {owner: '0x' + 'b'.repeat(40), epoch: '3'}, now), null, 'another owner');
  assert.equal(servableLastGood(stored, null, now), null, 'no live read, nothing served');
  assert.equal(servableLastGood(stored, {owner, epoch: '3'}, now + LAST_GOOD_MAX_MIN * 60000), null, 'older than a day');
  assert.equal(servableLastGood({...stored, at: 'junk'}, {owner, epoch: '3'}, now), null);
  assert.equal(servableLastGood(null, {owner, epoch: '3'}, now), null);
});

test('Codex #246: a record is stored only when owner and epoch before the read match those after it', () => {
  const a = {owner: '0x' + 'a'.repeat(40), epoch: '3'};
  assert.equal(sameHands(a, {...a, owner: a.owner.toUpperCase().replace('0X', '0x')}), true);
  assert.equal(sameHands(a, {...a, epoch: '4'}), false, 'sold (or bought back) during the read');
  assert.equal(sameHands(a, {owner: '0x' + 'b'.repeat(40), epoch: '3'}), false);
  assert.equal(sameHands(null, a), false, 'the before read failed');
  assert.equal(sameHands(a, null), false, 'the after read failed');
});

// Codex #246 (round 2): only a record whose every source answered in full may become the last good copy.
import {recordWhole} from './worker.mjs';
test('recordWhole: income partial sections, a missing source or an unread discovery keep a record out of last good', () => {
  const actions = Object.defineProperty([], 'discovery', {value: 'read'}), unread = Object.defineProperty([], 'discovery', {value: 'unavailable'});
  const ok = [[], {chainId: 4663}, [], [], {calls: 0}, actions, {crews: []}, [], {}];
  const t = {transfers: {}};
  assert.equal(recordWhole(ok, t), true);
  assert.equal(recordWhole(ok, null), false, 'no title');
  const set = (i, v) => { const r = [...ok]; r[i] = v; return r; };
  assert.equal(recordWhole(set(1, {chainId: 4663, partial: ['senders']}), t), false, 'income partial (unread senders)');
  assert.equal(recordWhole(set(1, {error: 'rpc'}), t), false);
  assert.equal(recordWhole(set(3, null), t), false, 'City Jobs receipts unread');
  assert.equal(recordWhole(set(5, unread), t), false, 'wallet discovery unread');
  assert.equal(recordWhole(set(5, null), t), false);
  assert.equal(recordWhole(set(6, {error: 'rpc'}), t), false, 'Rheilon unread');
  for (const i of [4, 7, 8]) assert.equal(recordWhole(set(i, null), t), false, `ledger ${i} unread`);
  assert.equal(recordWhole(set(4, null), t, false), true, 'no database bound: its ledgers are not expected');
  assert.equal(recordWhole(set(2, Object.defineProperty([], 'failed', {value: true})), t), false, 'the token_payments query failed (Codex #246)');
});

// The record route falls back to the last good copy when the live read fails, only with a live owner+epoch match.
import worker from './worker.mjs';
test('record route: a failed live read serves the epoch-checked last good copy, labelled; otherwise a 503', async () => {
  const owner = '0x' + 'ab'.repeat(20), w = h => '0x' + h.padStart(64, '0');
  const stored = {owner, epoch: '7', at: new Date(Date.now() - 30 * 60000).toISOString(), value: {schema: 'njc-cat-record/v1', cat: 4321, paidWork: {rows: 3}}};
  let epochOk = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    const b = String(o?.body || '');
    if (b.includes('957b389a') && epochOk) { const calls = JSON.parse(b); return Response.json(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: c.params[0].data.startsWith('0x6352211e') ? w(owner.slice(2)) : w('7')}))); }
    throw new Error('The operation was aborted due to timeout');
  };
  const env = {USAGE: {get: async (k, o) => (k === 'record:lastgood:v1:4321' ? stored : null), put: async () => {}}};
  try {
    const r = await worker.fetch(new Request('https://example.com/cat/4321/record'), env, {waitUntil: () => {}});
    assert.equal(r.status, 200); const j = await r.json();
    assert.equal(j.paidWork.rows, 3); assert.equal(j.lastGood.ownershipEpoch, '7'); assert.match(j.liveRead.error, /RPC|abort|timeout/i);
    epochOk = false;
    const r2 = await worker.fetch(new Request('https://example.com/cat/4321/record'), env, {waitUntil: () => {}});
    assert.equal(r2.status, 503, 'no live epoch read: nothing served, and a rate limit is not a missing Cat');
  } finally { globalThis.fetch = real; }
});

// 12-01 (quant): GET /cat/N/record?budget=<ms> takes cat_self's budgeted read. A cold site title takes 11-18 s, and the
// plain route waits for it (Talk gives the record about 10 s, so it answered "my record didn't load in time").
test('record route ?budget: the answer comes without the slow title (reputation pending); no budget still waits for it', async () => {
  const {recordBudgetOf} = await import('./worker.mjs');
  assert.equal(recordBudgetOf(null), 0); assert.equal(recordBudgetOf(''), 0); assert.equal(recordBudgetOf('abc'), 0);
  assert.equal(recordBudgetOf('8000'), 8000); assert.equal(recordBudgetOf('5'), 1000); assert.equal(recordBudgetOf('999999'), 20000);
  const real = globalThis.fetch, hadCaches = 'caches' in globalThis, TITLE_MS = 4000;
  if (!hadCaches) globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};   // the Workers edge cache, empty
  globalThis.fetch = async (u, o) => {
    if (String(u).includes('/api/public/title')) { await new Promise(r => setTimeout(r, TITLE_MS)); return Response.json({transfers: {agent: {reviews: 1}}}); }
    const b = String(o?.body || '');
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('no', {status: 404});
    const one = c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getLogs' ? [] : '0x' + '0'.repeat(63) + '1'});
    const j = JSON.parse(b); return Response.json(Array.isArray(j) ? j.map(one) : one(j));
  };
  try {
    const n = 4000 + Math.floor(Math.random() * 1000);   // a Cat no other test has cached
    let t = Date.now();
    const fast = await worker.fetch(new Request(`https://example.com/cat/${n}/record?budget=1500`), {}, {waitUntil: () => {}});
    const fastMs = Date.now() - t, fj = await fast.json();
    assert.equal(fast.status, 200, JSON.stringify(fj).slice(0, 200));
    assert.ok(fastMs < TITLE_MS - 500, `budgeted answer in ${fastMs} ms, before the ${TITLE_MS} ms title`);
    assert.ok((fj.pending || []).length > 0, 'it says what is still pending');
    t = Date.now();
    const slow = await worker.fetch(new Request(`https://example.com/cat/${n + 1}/record`), {}, {waitUntil: () => {}});
    await slow.json();
    assert.ok(Date.now() - t >= TITLE_MS - 100, 'the plain route still waits for the whole record');
  } finally { globalThis.fetch = real; if (!hadCaches) delete globalThis.caches; }
});

// Review f496cdd: the budget covers the whole answer (a slow side read is left out and named), <= 0 is off, a degraded
// record is never cached.
test('record route ?budget: a slow side read (the paper book) is cut at the budget and named in pending', async () => {
  const {recordBudgetOf} = await import('./worker.mjs');
  for (const v of ['0', '-5', ' ', null, '']) assert.equal(recordBudgetOf(v), 0, `${JSON.stringify(v)} is off`);
  const real = globalThis.fetch, hadCaches = 'caches' in globalThis;
  if (!hadCaches) globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
  globalThis.fetch = async (u, o) => {
    if (String(u).includes('/api/public/title')) { await new Promise(r => setTimeout(r, 4000)); return Response.json({}); }
    const b = String(o?.body || '');
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('no', {status: 404});
    const one = c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getLogs' ? [] : '0x' + '0'.repeat(63) + '1'});
    const j = JSON.parse(b); return Response.json(Array.isArray(j) ? j.map(one) : one(j));
  };
  const env = {USAGE: {get: async k => { if (String(k).startsWith('autoportfolio:cat:')) { await new Promise(r => setTimeout(r, 4000)); return null; } return null; }, put: async () => {}}};
  try {
    const n = 4000 + Math.floor(Math.random() * 1000), t = Date.now();
    const r = await worker.fetch(new Request(`https://example.com/cat/${n}/record?budget=1500`), env, {waitUntil: () => {}});
    const ms = Date.now() - t, j = await r.json();
    assert.ok(ms < 3500, `answered in ${ms} ms, not after the 4 s paper read`);
    assert.ok([200, 202].includes(r.status), String(r.status));
    assert.ok((j.pending || []).includes('autoportfolio'), JSON.stringify(j.pending));
  } finally { globalThis.fetch = real; if (!hadCaches) delete globalThis.caches; }
});
