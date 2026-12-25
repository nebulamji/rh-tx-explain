import test from 'node:test';
import assert from 'node:assert/strict';
import {rheilonCrewsOf, rheilonSection, RHEILON} from './rheilon.mjs';
import {catRecord} from './cat-record.mjs';

const CAT = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', CREW = '0xf4251d5d1668c082053aaed0abf39b96e32f470e', OTHER = '0x00000000000000000000000000000000000000aa';
const w = n => BigInt(n).toString(16).padStart(64, '0'), a = x => x.slice(2).padStart(64, '0');
// a fake chain: v2 has CREW and OTHER, v1 none; the Cat is in CREW only, with one live trade pitch and one executed one
function chain({member = true, proposals = 2, now = 1795800000, liveId = 0} = {}) {
  return async calls => calls.map(([m, [{to, data}]]) => {
    const t = to.toLowerCase(), sel = data.slice(0, 10);
    if (t === RHEILON.factories.v2.toLowerCase() && sel === '0xe4af29fc') return '0x' + w(2);
    if (t === RHEILON.factories.v1.toLowerCase() && sel === '0xe4af29fc') return '0x' + w(0);
    if (sel === '0x6c3fda1d') return '0x' + a(BigInt('0x' + data.slice(10)) === 0n ? CREW : OTHER);
    if (sel === '0xa230c524') return '0x' + w(t === CREW && member ? 1 : 0);
    if (sel === '0xf5eb42dc') return '0x' + w(4990000000000n);
    if (sel === '0x3a98ef39') return '0x' + w(14990000000000n);
    if (sel === '0xfcfff16f') return '0x' + w(1);
    if (sel === '0x9c5655d6') return '0x' + w(10);
    if (sel === '0xbdd4d18d') return '0x' + w(32) + w(2) + a(OTHER) + a(CAT);
    if (sel === '0x70a08231') return '0x' + w(14990000);
    if (sel === '0xda35c664') return '0x' + w(proposals);
    if (sel === '0xc7f758a8') { const id = Number(BigInt('0x' + data.slice(10)));
      return '0x' + w(32) + w(0) + a(OTHER) + w(now - 100) + w(now + 3 * 86400) + w(id === liveId ? now - 50 : 0) + w(id !== liveId ? 1 : 0) + w(0) + w(288) + w(320) + w(0) + w(0); }
    return null;
  });
}

test('finds the crew the Cat joined (not only founding members), its share and live pitches', async () => {
  const {crews} = await rheilonCrewsOf(CAT, {rpc: chain(), now: 1795800000});
  assert.equal(crews.length, 1);
  const c = crews[0];
  assert.equal(c.crew, CREW); assert.equal(c.version, 'v2'); assert.equal(c.open, true); assert.equal(c.seats, 10); assert.equal(c.members, 2);
  assert.equal(c.shareBps, 3328); assert.equal(c.crewUsdg, 14.99); assert.equal(c.pitches, 2);
  assert.deepEqual(c.live.map(p => [p.id, p.kind, p.readyAt]), [[0, 'trade', 1795800000 - 50]]); // the executed pitch is not live
});

test('a wallet in no crew reads as zero crews', async () => {
  assert.deepEqual(await rheilonCrewsOf(CAT, {rpc: chain({member: false})}), {crews: []});
});

test('a missing answer fails the read instead of reading as "not a member"', async () => {
  const rpc = async calls => calls.map(([, [{data}]]) => data.startsWith('0xa230c524') ? null : '0x' + w(1));
  await assert.rejects(rheilonCrewsOf(CAT, {rpc}), /Rheilon read failed \(isMember\)/);
});

test('record: the section is there when read, says not read on error, and is absent when not asked', async () => {
  const base = {cat: 1, wallet: CAT, rows: [], income: {payers: []}, title: null};
  const read = await rheilonCrewsOf(CAT, {rpc: chain(), now: 1795800000});
  const r = catRecord({...base, rheilon: read});
  assert.equal(r.rheilon.crews, 1); assert.equal(r.rheilon.rows[0].crew, CREW); assert.equal(r.rheilon.rows[0].catUsdg, 4.99);
  for (const k of ['members', 'crewUsdg', 'shareBps', 'seats']) assert.equal(k in r.rheilon.rows[0], false, k + ' stays off the public record'); assert.deepEqual(Object.keys(r.rheilon.rows[0].live[0]), ['id', 'kind', 'readyAt', 'expiresAt']);
  assert.deepEqual(catRecord({...base, rheilon: {error: 'RPC unavailable'}}).rheilon, {error: 'RPC unavailable'});
  assert.equal('rheilon' in catRecord(base), false);
  assert.deepEqual(rheilonSection(null), {error: 'not read'});
});

test('a crew with more than 50 pitches: the newest 50 are read, and the count is the real one', async () => {
  const {crews} = await rheilonCrewsOf(CAT, {rpc: chain({proposals: 80, liveId: 75}), now: 1795800000});
  assert.equal(crews[0].pitches, 80);
  assert.deepEqual(crews[0].live.map(p => p.id), [75]);
});

test('a node that leaves an answer out of a batch fails the read', async () => {
  const full = chain();
  const rpc = async calls => { const got = await full(calls); return calls.some(([, [{data}]]) => data.startsWith('0xa230c524')) ? got.slice(0, 1) : got; };
  await assert.rejects(rheilonCrewsOf(CAT, {rpc}), /Rheilon read failed \(isMember\)/);
});

// 12-14: one deadline for the whole read, since each rpc call has its own ~20 s budget in the worker and the read makes three
// or more in a row; past it the read fails (never "no crews") and sends nothing more.
test('one deadline for the whole read: a slow node fails it in time, never as no crews, and no batch goes out late', async () => {
  const good = chain(), sent = []; let t0 = 0;
  const slow = async calls => { sent.push([Date.now() - t0, calls[0][1][0].data.slice(0, 10)]); await new Promise(r => setTimeout(r, 40)); return good(calls); };
  t0 = Date.now();
  await assert.rejects(rheilonCrewsOf(CAT, {rpc: slow, budgetMs: 60}), /no answer in time/);
  assert.ok(Date.now() - t0 < 500); await new Promise(r => setTimeout(r, 300));
  assert.ok(sent.length <= 2 && sent.every(([at]) => at < 60), `batches sent: ${JSON.stringify(sent)}`);
  assert.equal((await rheilonCrewsOf(CAT, {rpc: slow, now: 1795800000, budgetMs: 2000})).crews.length, 1, 'in time, the same answer');
  assert.deepEqual(await rheilonCrewsOf(CAT, {rpc: good, now: 1795800000}), await rheilonCrewsOf(CAT, {rpc: good, now: 1795800000, budgetMs: 5000}));
});
