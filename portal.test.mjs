import test from 'node:test';
import assert from 'node:assert/strict';
import {portalStatus, portalWalk, portalEnter, residentName, RUNS_ON} from './portal.mjs';

const CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', HOLDER = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb';
const facts = {cat: '1', rhWallet: CAT1, owner: HOLDER, agentId: 26026};
const reply = (status, body) => ({status, json: async () => body});
// Fake San Verano: records every request, answers per op.
function city({resident = null, challenge = 'c-123', register = {status: 201, body: {ok: true, resident: {name: 'JazzCat 1', page: 'https://www.grift.world/r/1', status: 'active'}}}, down = false} = {}) {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({url, method: init.method, body: init.body ? JSON.parse(init.body) : null});
    if (down) return reply(500, {ok: false, reason: 'the city could not take that request'});
    if (init.method === 'GET') return resident ? reply(200, {ok: true, ...resident}) : reply(404, {ok: false, status: 'unknown'});
    const b = JSON.parse(init.body);
    if (b.op === 'challenge') return reply(200, {ok: true, challenge, expiresAt: '2026-11-25T03:00:00Z', terms: {startCash: 200}});
    return reply(register.status, register.body);
  };
  return {fetcher, seen};
}

test('status reads the resident keyed to the Cat wallet and offers the walk when none lives there', async () => {
  const {fetcher, seen} = city();
  const r = await portalStatus({facts, fetcher});
  assert.equal(r.resident, null);
  assert.equal(r.worldAnswered, true);
  assert.equal(r.next.step, 'walk');
  assert.match(seen[0].url, /op=resident&key=0x1479be07e26976fd712db34f7bc1b8ac523f806e$/);
});

test('status shows the Cat as walked when its wallet is an active resident', async () => {
  const {fetcher} = city({resident: {name: 'JazzCat 1', page: 'https://www.grift.world/r/1', status: 'active', since: '2026-11-25'}});
  const r = await portalStatus({facts, fetcher});
  assert.equal(r.resident.status, 'active');
  assert.equal(r.next, null);
});

test('a world that cannot answer is reported, not read as empty', async () => {
  const {fetcher} = city({down: true});
  const r = await portalStatus({facts, fetcher});
  assert.equal(r.worldAnswered, false);
  assert.match(r.worldNote, /could not take that request/);
});

test('walk builds this Cat\'s registration from a fresh challenge, keyed to the Cat wallet', async () => {
  const {fetcher, seen} = city();
  const w = await portalWalk({facts, fetcher, now: 1795575000000});
  assert.deepEqual(seen[0].body, {op: 'challenge', key: CAT1, alg: 'eip191'});
  assert.deepEqual(JSON.parse(w.msg), {v: 1, op: 'register', key: CAT1, ts: 1795575000000, challenge: 'c-123', name: residentName(1), runsOn: RUNS_ON});
  assert.equal(w.signer, HOLDER);
});

test('enter relays only a registration the Cat wallet signed', async () => {
  const {fetcher, seen} = city();
  const {msg} = await portalWalk({facts, fetcher, now: 1795575000000});
  const checked = [];
  const signedBy = async (chain, account, m, sig) => { checked.push({chain, account, m, sig}); return sig === '0xgood'; };
  await assert.rejects(portalEnter({facts, msg, sig: '0xbad', fetcher, signedBy}), /does not speak for JazzCat #1/);
  const r = await portalEnter({facts, msg, sig: '0xgood', fetcher, signedBy});
  assert.equal(r.walked, true);
  assert.equal(r.resident.name, 'JazzCat 1');
  assert.equal(checked.at(-1).account, CAT1);
  assert.deepEqual(seen.at(-1).body, {msg, sig: '0xgood', alg: 'eip191'});
});

test('enter refuses text that is not this Cat\'s own registration', async () => {
  const {fetcher} = city();
  const signedBy = async () => true;
  const base = {v: 1, op: 'register', key: CAT1, ts: 1, challenge: 'c', name: 'JazzCat 1', runsOn: RUNS_ON};
  for (const bad of [{...base, key: HOLDER}, {...base, name: 'Someone Else'}, {...base, op: 'policy'}, {...base, runsOn: 'elsewhere'}, {...base, extra: 1}])
    await assert.rejects(portalEnter({facts, msg: JSON.stringify(bad), sig: '0xgood', fetcher, signedBy}), /not JazzCat #1's registration/);
  await assert.rejects(portalEnter({facts, msg: 'not json', sig: '0xgood', fetcher, signedBy}), /exact text/);
});

test('enter surfaces a refusal from the world', async () => {
  const {fetcher} = city({register: {status: 409, body: {ok: false, reason: 'a registered key'}}});
  const {msg} = await portalWalk({facts, fetcher, now: 5});
  await assert.rejects(portalEnter({facts, msg, sig: '0xgood', fetcher, signedBy: async () => true}), /refused \(409\): a registered key/);
});
