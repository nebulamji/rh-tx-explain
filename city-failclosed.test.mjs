// tg-4d deep review §9.10 and §9.8: a grant check that throws skips the Cat this round (never fails open), and a job whose
// city fee is still 'pending' is never delivered; a 'pending' left by a request that died can be taken over after a while.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {cityRound, DELIVERABLE_WHERE, GUARD_V3} from './city.mjs';
import {FEE_CLAIM_SQL, FEE_PENDING_STALE_MS} from './worker.mjs';
import {setKeyed, keyedResting} from './read-proxy.mjs';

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
test('Enter your Cat: a "guard" enrollment is read on the guard\'s resolver and ends when its grant is revoked on chain (Codex P1)', async () => {
  const holder = '0x' + '7'.repeat(40), fp = '0x' + '1'.repeat(64), hash = '0x' + 'ab'.repeat(32);
  const cats = () => [{cat: 7, holder, control: fp, expires: NOW / 1000 + 86400, checked: 0, grant_json: JSON.stringify({type: 'guard', hash})}];
  const w = v => BigInt(v).toString(16).padStart(64, '0');
  const control = '0x' + holder.slice(2).padStart(64, '0') + fp.slice(2) + w(0) + w(1); // root, fingerprint, depth, guarded
  for (const [revoked, expect] of [[1n, 'revoked'], [0n, null]]) {
    const seen = []; const real = globalThis.fetch;
    globalThis.fetch = async (u, init) => { const b = JSON.parse(init.body), reqs = Array.isArray(b) ? b : [b];
      const out = reqs.map(r => { const to = r.params?.[0]?.to?.toLowerCase(); seen.push(to);
        return {jsonrpc: '2.0', id: r.id, result: to === '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1' ? control : to === '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9' ? '0x' + w(revoked) : '0x'}; });
      return Response.json(Array.isArray(b) ? out : out[0]); };
    try {
      const db = fakeDb(cats());
      const r = await cityRound({QDB: db}, {run: {}, catWallet: async () => '0x' + 'c'.repeat(40), jazzOf: async () => '0x0', skillsOf: async () => new Set()});
      assert.ok(seen.includes("0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1") && !seen.includes('0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d'), 'control read on the guard\'s resolver only');
      assert.ok(seen.includes('0xd4fc2c3a3c5ab9a665a7de281587442b906852e9'), 'the guard was asked whether the grant is revoked');
      if (expect) { assert.ok(r.dropped.some(d => d.cat === 7 && d.why === 'revoked')); assert.equal(r.enrolled, 0); }
      else assert.equal(r.enrolled, 1, 'a live guard grant keeps the Cat in');
    } finally { globalThis.fetch = real; }
  }
});

test('a recent v2 enrollment needs live v2 control and revocation reads to participate', async t => {
  const guard = '0x7978A2F859fB10f3993a97Eeb1310e0cCC41bB49';
  const resolver = '0x72f131f6dBF783e8ff002D4a27Db15f6a9133f28';
  const holder = '0x' + '7'.repeat(40), fp = '0x' + '1'.repeat(64), hash = '0x' + 'ab'.repeat(32);
  const word = n => n.toString(16).padStart(64, '0');
  const control = '0x' + holder.slice(2).padStart(64, '0') + fp.slice(2) + word(0) + word(1);
  const grant = {type: 'guard', hash, guard, guardVersion: '2', resolver};
  const cat = {cat: 7, holder, control: fp, expires: NOW / 1000 + 86400, checked: NOW};
  const deps = {run: {}, catWallet: async () => '0x' + 'c'.repeat(40)};
  const cases = [
    {name: 'active', revoked: '0x' + word(0), enrolled: 1},
    {name: 'revoked', revoked: '0x' + word(1), dropped: 'revoked'},
    {name: 'invalid boolean', revoked: '0x' + word(2), skipped: true},
    {name: 'unavailable revocation', skipRpc: 'guard', skipped: true},
    {name: 'unavailable control', skipRpc: 'resolver', skipped: true, controlOnly: true},
    {name: 'malformed guard address', grants: {...grant, guard: {toLowerCase: 1}}, skipped: true, noRpc: true},
    {name: 'unreadable stored JSON', rawGrant: '{', skipped: true, noRpc: true},
    {name: 'wrong resolver metadata', grants: {...grant, resolver: guard}, skipped: true, noRpc: true},
    {name: 'missing hash on a legacy guard grant', grants: {type: 'guard'}, skipped: true, noRpc: true},
    {name: 'missing hash on a tagged v1 grant', grants: {type: 'guard', guardVersion: '1', guard: '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9', resolver: '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1'}, skipped: true, noRpc: true},
    {name: 'malformed guard version', grants: {...grant, guardVersion: {toString: null}}, skipped: true, noRpc: true},
    {name: 'unknown guard version', grants: {...grant, guardVersion: '3'}, skipped: true, noRpc: true},
    {name: 'changed control', control: control.replace(fp.slice(2), '2'.repeat(64)), dropped: 'changed hands', controlOnly: true},
  ];
  for (const c of cases) await t.test(c.name, async st => {
    const reads = [], signals = new Set();
    st.mock.method(globalThis, 'fetch', async (url, init) => {
      signals.add(init.signal);
      const request = JSON.parse(init.body);
      const {to, data} = request.params[0];
      const target = to.toLowerCase() === resolver.toLowerCase() ? 'resolver' : 'guard';
      reads.push([to.toLowerCase(), data.slice(0, 10)]);
      if (c.skipRpc === target) throw Error('fixture RPC unavailable');
      return Response.json({jsonrpc: '2.0', id: request.id, result: target === 'resolver' ? c.control ?? control : c.revoked});
    });
    const db = fakeDb([{...cat, grant_json: c.rawGrant ?? JSON.stringify(c.grants ?? grant)}]);
    const r = await cityRound({QDB: db, CITY_RPC: 'https://fixture.example'}, deps);
    assert.equal(r.enrolled, c.enrolled ?? 0);
    assert.deepEqual(r.dropped.map(x => x.why), c.dropped ? [c.dropped] : []);
    assert.equal(!!r.skipped?.length, !!c.skipped);
    assert.equal(db.updates.length, c.skipped ? 0 : 1);
    assert.equal(signals.size, c.noRpc ? 0 : 1, 'the grant reads share a deadline');
    assert.deepEqual(reads, c.noRpc ? [] : [[resolver.toLowerCase(), '0x8127a896'],
      ...(c.controlOnly ? [] : [[guard.toLowerCase(), '0x328a93e8']])]);
  });
});

test('a stale legacy grant sits out when v2 has used the check budget', async t => {
  const holder = '0x' + '7'.repeat(40), fp = '0x' + '1'.repeat(64), hash = '0x' + 'ab'.repeat(32);
  const guard = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49', resolver = '0x72f131f6dbf783e8ff002d4a27db15f6a9133f28';
  const control = '0x' + holder.slice(2).padStart(64, '0') + fp.slice(2) + '0'.repeat(127) + '1';
  const v2 = JSON.stringify({type: 'guard', hash, guard, guardVersion: '2', resolver});
  const row = n => ({cat: n, holder, control: fp, expires: NOW / 1000 + 86400, checked: 0, grant_json: v2});
  const rows = [...Array.from({length: 40}, (_, i) => row(i + 1)), {...row(41), grant_json: '{}'}];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const {id, params} = JSON.parse(init.body);
    assert.ok([guard, resolver].includes(params[0].to), 'the budget prevents another on-chain check');
    return Response.json({jsonrpc: '2.0', id, result: params[0].to === resolver ? control : '0x' + '0'.repeat(64)});
  });
  const report = await cityRound({QDB: fakeDb(rows), CITY_RPC: 'https://fixture.example'},
    {run: {}, catWallet: async () => '0x' + 'c'.repeat(40)});
  assert.equal(report.enrolled, 40);
  assert.deepEqual(report.skipped, [{cat: 41, why: 'grant check deferred to next round'}]);
});

test('CityBridge v3: a v3-tagged grant is unreadable until GUARD_V3 is set, then reads control and revoked() on the v3 guard', async t => {
  const v3 = '0x' + 'a3'.repeat(20), v2 = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49', resolver = '0x72f131f6dbf783e8ff002d4a27db15f6a9133f28';
  const holder = '0x' + '7'.repeat(40), fp = '0x' + '1'.repeat(64), hash = '0x' + 'ab'.repeat(32);
  const word = n => n.toString(16).padStart(64, '0');
  const control = '0x' + holder.slice(2).padStart(64, '0') + fp.slice(2) + word(0) + word(1);
  const row = g => ({cat: 7, holder, control: fp, expires: NOW / 1000 + 86400, checked: NOW, grant_json: JSON.stringify(g)});
  const grant = {type: 'guard', hash, guard: v3, guardVersion: '2', resolver};
  const deps = {run: {}, catWallet: async () => '0x' + 'c'.repeat(40)};
  assert.equal(GUARD_V3.guard, '0x961c29b9157ad0c32fc7bc7adc2a88ee819fe3c4', 'the v3 guard as deployed 12-01 (from the receipt)');
  const real = GUARD_V3.guard; GUARD_V3.guard = null; // the unset case first
  let reads = [], revoked = word(0);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const {id, params} = JSON.parse(init.body);
    reads.push(params[0].to.toLowerCase());
    return Response.json({jsonrpc: '2.0', id, result: params[0].to.toLowerCase() === resolver ? control : '0x' + revoked});
  });
  const round = g => cityRound({QDB: fakeDb([row(g)]), CITY_RPC: 'https://fixture.example'}, deps);
  let r = await round(grant);
  assert.equal(r.enrolled, 0);
  assert.ok(r.skipped?.some(s => s.why === 'grant metadata unreadable'), 'unset: a v3 grant is unreadable, nothing read');
  assert.deepEqual(reads, []);
  GUARD_V3.guard = v3;
  try {
    r = await round(grant);
    assert.equal(r.enrolled, 1, 'set: the v3 grant participates');
    assert.deepEqual(reads, [resolver, v3], 'control on v1.2 B, revoked() on the v3 guard (live every round, checked or not)');
    reads = []; revoked = word(1);
    r = await round(grant);
    assert.deepEqual(r.dropped.map(x => x.why), ['revoked'], 'revoked on the v3 guard ends it');
    assert.deepEqual(reads, [resolver, v3]);
    reads = []; revoked = word(0);
    r = await round({...grant, guard: v2});
    assert.deepEqual(reads, [resolver, v2], 'a v2 grant still reads the v2 guard');
    reads = [];
    r = await round({...grant, guard: '0x' + 'a4'.repeat(20)});
    assert.equal(r.enrolled, 0, 'any other version-2 guard stays unreadable');
    assert.deepEqual(reads, []);
  } finally { GUARD_V3.guard = real; }
});

// 12-17 (laptop diagnosis, build-tickets/city-rounds-chain-errors.md): the round's grant reads ask the City's keyed node
// (RPC_KEYED) first, like the worker's other readers; the free nodes are the fallback, and the key never reaches the report.
const KEY_URL = 'https://rh-mainnet.example-provider.test/v2/SECRETKEY123';
const keyedCat = () => ({cat: 7, holder: '0x' + '7'.repeat(40), control: '0x' + '1'.repeat(64), expires: NOW / 1000 + 86400, checked: 0, grant_json: '{}'});
// controlOf(genesis, 7): root = holder, fingerprint = control, depth 0, guarded
const CONTROL_OK = '0x' + '0'.repeat(24) + '7'.repeat(40) + '1'.repeat(64) + '0'.repeat(64) + '0'.repeat(63) + '1';
const keyedDeps = {run: {}, catWallet: async () => '0x' + 'c'.repeat(40), jazzOf: async () => '0x0', skillsOf: async () => new Set()};
const ok = () => new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: CONTROL_OK}));
test('round: the keyed node is asked first and its answer keeps the Cat in', async () => {
  const real = globalThis.fetch, hosts = [];
  globalThis.fetch = async u => { hosts.push(u === KEY_URL ? 'keyed' : new URL(u).host); return ok(); };
  setKeyed({RPC_KEYED: KEY_URL});
  try {
    const r = await cityRound({QDB: fakeDb([keyedCat()])}, keyedDeps);
    assert.equal(r.enrolled, 1); assert.deepEqual(r.errors, []); assert.deepEqual(hosts, ['keyed']);
  } finally { globalThis.fetch = real; setKeyed({}); }
});
test('round: a busy keyed node (429) moves on to the free nodes and rests', async () => {
  const real = globalThis.fetch, hosts = [];
  globalThis.fetch = async u => { hosts.push(u === KEY_URL ? 'keyed' : new URL(u).host); return u === KEY_URL ? new Response('busy', {status: 429}) : ok(); };
  setKeyed({RPC_KEYED: KEY_URL});
  try {
    const r = await cityRound({QDB: fakeDb([keyedCat()])}, keyedDeps);
    assert.equal(r.enrolled, 1); assert.deepEqual(hosts, ['keyed', 'rpc.mainnet.chain.robinhood.com']);
    assert.ok(keyedResting(KEY_URL), 'the keyed node rests');
  } finally { globalThis.fetch = real; setKeyed({}); }
});
test('round: no node answers: the Cat sits the round out (fail closed) and the report never names the keyed node', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async u => { throw new Error('connect failed to ' + u); };
  setKeyed({RPC_KEYED: KEY_URL});
  try {
    const r = await cityRound({QDB: fakeDb([keyedCat()])}, keyedDeps);
    assert.equal(r.enrolled, 0); assert.ok((r.skipped || []).some(s => s.cat === 7));
    assert.ok(!JSON.stringify(r).includes('SECRETKEY123'), JSON.stringify(r));
  } finally { globalThis.fetch = real; setKeyed({}); }
});
