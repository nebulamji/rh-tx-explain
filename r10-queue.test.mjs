// R10 queue: dark by default; a holder's requests are theirs alone; only vendor-API requests the owner signed, each with a
// fresh idempotency key; the box needs its HMAC signature, claims a request once, a dropped claim fails (never re-handed),
// an answer lands once; requests expire. sqlite stands in for D1; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHmac, createHash} from 'node:crypto';
import {r10Route, checkRequest, saltFor, putRequest, getRequest, claim, finish, TTL_S, LEASE_S, KEEP_S, LAPSED, allowedTarget, targetsOf, walletsOf, take, holderAllowed, LIMITS, setVault} from './r10-queue.mjs';

function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const fresh = t => { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); return {raw, db: d1(raw)}; };
const KEY = 'k'.repeat(40), A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), NOW = 1796200000;
const SPKI = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcGxzk3qP7TTnmkIKT4jsRFBnX9dPB1UHBnRv2V49KbxJZ5fKCITiRw5wTEM7Bc4MYyEKU0LAdt2RT14ZM7a0xg==';
const IDS = {quorumId: 'quorumaaaa01', vaultKey: {id: 'vaultkeyaa01', address: 'VK'}, tradingWallet: {id: 'tradingaaa01', address: 'TW'}, runnerPolicy: {id: 'policyaaaa01', rules: 0}};
const vreq = (over = {}) => ({method: 'POST', url: 'https://api.privy.io/v1/wallets/vaultkeyaa01/export', body: {encryption_type: 'HPKE', recipient_public_key: 'AAAA'}, idempotencyKey: 'ab'.repeat(16), signature: 'MEUCIQ==', ...over});
// a holder whose registration finished: the box answered their register-owner with these ids
async function registered(db, holder, cat, now = NOW) {
  const {id} = await putRequest(db, holder, cat, 'register-owner', {publicSpki: SPKI}, now);
  await claim(db, now); assert.equal(await finish(db, id, {ok: true, result: IDS}, now), true);
}

test('what a holder may queue', () => {
  assert.deepEqual(checkRequest('register-owner', {publicSpki: SPKI, extra: 1}).payload, {publicSpki: SPKI}, 'only the public key is kept');
  assert.throws(() => checkRequest('register-owner', {publicSpki: 'x'}), /SPKI/);
  assert.equal(checkRequest('vendor-request', vreq()).payload.url, 'https://api.privy.io/v1/wallets/vaultkeyaa01/export');
  for (const [over, re] of [[{url: 'https://evil.example/v1/wallets'}, /vendor API/], [{url: 'https://api.privy.io/v1/wallets?x=1'}, /vendor API/], [{url: 'https://api.privy.io/v2/x'}, /vendor API/],
    [{url: 'https://api.privy.io/v1/../admin'}, /vendor API/], [{method: 'DELETE'}, /method/], [{idempotencyKey: 'short'}, /idempotency/], [{idempotencyKey: undefined}, /idempotency/],
    [{signature: 'not base64!'}, /signature/], [{body: null}, /body/], [{body: [1]}, /body/]])
    assert.throws(() => checkRequest('vendor-request', vreq(over)), re, JSON.stringify(over));
  assert.throws(() => checkRequest('export-everything', {}), /kind/);
});

test('salts: one per holder, stable, never changed', async t => {
  const {db} = fresh(t);
  const s1 = await saltFor(db, A, NOW), s2 = await saltFor(db, A.toUpperCase().replace('0X', '0x'), NOW + 10), s3 = await saltFor(db, B, NOW);
  assert.match(s1, /^0x[0-9a-f]{64}$/); assert.equal(s1, s2); assert.notEqual(s1, s3);
});

test('a request is its holder\'s alone, expires, runs once; a dropped claim fails and is never handed out again', async t => {
  const {db} = fresh(t);
  await registered(db, A, 586);
  const {id} = await putRequest(db, A, 586, 'vendor-request', vreq(), NOW);
  assert.equal((await getRequest(db, A, id, NOW)).status, 'queued');
  assert.equal(await getRequest(db, B, id, NOW), null, 'another wallet sees nothing');
  const c1 = await claim(db, NOW + 1);
  assert.equal(c1.length, 1); assert.equal(c1[0].payload.signature, 'MEUCIQ=='); assert.equal(c1[0].holder, A);
  assert.equal((await claim(db, NOW + 2)).length, 0, 'claimed once');
  assert.equal(await finish(db, id, {ok: true, result: {address: 'So1'}}, NOW + 3), true);
  assert.equal(await finish(db, id, {ok: false, error: 'again'}, NOW + 4), false, 'an answer lands once');
  assert.deepEqual((await getRequest(db, A, id, NOW + 5)).result, {address: 'So1'});
  // a claim whose box never answers: failed after the lease, never handed out again
  const {id: id2} = await putRequest(db, A, 587, 'register-owner', {publicSpki: SPKI}, NOW);
  assert.equal((await claim(db, NOW + 10)).length, 1);
  assert.equal((await claim(db, NOW + 10 + LEASE_S + 1)).length, 0);
  const r2 = await getRequest(db, A, id2, NOW + 10 + LEASE_S + 2);
  assert.equal(r2.status, 'lapsed'); assert.equal(r2.error, LAPSED, 'it may have happened: check, never "ask again" (shell P2-2)');
  assert.equal(await finish(db, id2, {ok: true, result: {quorumId: 'q', note: 'late'}}, NOW + 10 + LEASE_S + 3), true, 'a late answer still lands');
  assert.equal((await getRequest(db, A, id2, NOW + 10 + LEASE_S + 4)).status, 'done');
  // past its time, a queued request is expired and never claimed
  const {id: id3} = await putRequest(db, A, 588, 'register-owner', {publicSpki: SPKI}, NOW);
  assert.equal((await getRequest(db, A, id3, NOW + TTL_S + 1)).status, 'expired');
  assert.equal((await claim(db, NOW + TTL_S + 1)).length, 0);
});

test('the routes: dark by default; the holder gate; the box signature', async t => {
  const {db} = fresh(t);
  const env = {R10: 'on', R10_BOX_KEY: KEY, R10_HOLDERS: '*', QDB: db};
  const deps = who => ({holderOf: async () => who, controlOf: async cat => ({root: cat === 586 ? A : B}), now: () => NOW * 1000});
  const call = (e, path, {method = 'GET', body, who = A, headers = {}} = {}) => r10Route(new Request('https://w.example' + path, {method, headers, ...(body === undefined ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)})}), e, new URL('https://w.example' + path), deps(who));
  for (const e of [{}, {R10: 'on', QDB: db}, {R10: 'on', R10_BOX_KEY: 'short', QDB: db}, {R10: 'off', R10_BOX_KEY: KEY, QDB: db}])
    assert.equal((await call(e, '/r10/salt')).status, 404, 'dark: ' + JSON.stringify(Object.keys(e)));
  assert.equal((await call(env, '/r10/salt', {who: null})).status, 401);
  assert.match((await (await call(env, '/r10/salt')).json()).salt, /^0x[0-9a-f]{64}$/);
  assert.equal((await call(env, '/r10/request', {method: 'POST', body: {cat: 587, kind: 'register-owner', payload: {publicSpki: SPKI}}})).status, 403, 'not the Cat\'s holder');
  assert.equal((await call(env, '/r10/request', {method: 'POST', body: {cat: 586, kind: 'vendor-request', payload: vreq({url: 'https://evil.example/x'})}})).status, 400);
  assert.equal((await call(env, '/r10/request', {method: 'POST', body: {cat: 586, kind: 'vendor-request', payload: vreq()}})).status, 400, 'nothing before the registration');
  await registered(db, A, 586);
  const put = await (await call(env, '/r10/request', {method: 'POST', body: {cat: 586, kind: 'vendor-request', payload: vreq()}})).json();
  assert.equal((await call(env, '/r10/request/' + put.id, {who: B})).status, 404, 'another holder');
  // the box
  const sign = (path, body, ts = NOW, key = KEY) => ({'x-r10-ts': String(ts), 'x-r10-sig': createHmac('sha256', key).update(`${ts}|${path}|${createHash('sha256').update(body).digest('hex')}`).digest('hex')});
  assert.equal((await call(env, '/r10/box/claim', {method: 'POST', body: '{}'})).status, 403, 'unsigned');
  assert.equal((await call(env, '/r10/box/claim', {method: 'POST', body: '{}', headers: sign('/r10/box/claim', '{}', NOW, 'x'.repeat(40))})).status, 403, 'wrong key');
  assert.equal((await call(env, '/r10/box/claim', {method: 'POST', body: '{}', headers: sign('/r10/box/claim', '{}', NOW - 301)})).status, 403, 'stale');
  assert.equal((await call(env, '/r10/box/claim', {method: 'POST', body: '{}', headers: sign('/r10/box/result', '{}')})).status, 403, 'signed for another path');
  const claimed = await (await call(env, '/r10/box/claim', {method: 'POST', body: '{}', headers: sign('/r10/box/claim', '{}')})).json();
  assert.equal(claimed.requests.length, 1); assert.equal(claimed.requests[0].id, put.id);
  assert.deepEqual(claimed.requests[0].targets, {vaultKey: 'vaultkeyaa01', trading: 'tradingaaa01', policy: 'policyaaaa01'}, 'the box gets the targets to re-check');
  const res = JSON.stringify({id: put.id, ok: false, error: 'The vendor refused: policy.'});
  assert.equal((await call(env, '/r10/box/result', {method: 'POST', body: res, headers: sign('/r10/box/result', JSON.stringify({id: put.id, ok: true}))})).status, 403, 'the signature covers the body');
  assert.deepEqual(await (await call(env, '/r10/box/result', {method: 'POST', body: res, headers: sign('/r10/box/result', res)})).json(), {ok: true});
  const seen = await (await call(env, '/r10/request/' + put.id)).json();
  assert.equal(seen.status, 'failed'); assert.equal(seen.error, 'The vendor refused: policy.');
});

test('review-2 P2-1: only the holder\'s own R10 operations, by exact path, on their own ids (no confused deputy)', async t => {
  const {db} = fresh(t);
  const V = 'https://api.privy.io/v1/';
  await assert.rejects(putRequest(db, A, 586, 'vendor-request', vreq(), NOW), /Only your own/, 'nothing before the registration');
  await registered(db, A, 586);
  assert.deepEqual(await targetsOf(db, A, 586), {vaultKey: 'vaultkeyaa01', trading: 'tradingaaa01', policy: 'policyaaaa01'});
  for (const [method, url] of [['POST', V + 'wallets/vaultkeyaa01/rpc'], ['POST', V + 'wallets/tradingaaa01/rpc'], ['POST', V + 'wallets/vaultkeyaa01/export'],
    ['PATCH', V + 'wallets/tradingaaa01'], ['PATCH', V + 'policies/policyaaaa01'], ['GET', V + 'wallets/vaultkeyaa01'], ['GET', V + 'policies/policyaaaa01']])
    assert.ok((await putRequest(db, A, 586, 'vendor-request', vreq({method, url, ...(method === 'GET' ? {body: undefined} : {})}), NOW)).id, method + ' ' + url);
  for (const [method, url] of [['GET', V + 'wallets'], ['POST', V + 'wallets'], ['GET', V + 'users'], ['POST', V + 'users'], ['POST', V + 'wallets/otherwallet01/rpc'],
    ['POST', V + 'wallets/otherwallet01/export'], ['GET', V + 'apps/x/settings'], ['POST', V + 'apps/x/settings'], ['PATCH', V + 'wallets/vaultkeyaa01'], ['PATCH', V + 'policies/otherpolicy01'],
    ['POST', V + 'key_quorums'], ['POST', V + 'policies'], ['GET', V + 'wallets/tradingaaa01/rpc']])
    await assert.rejects(putRequest(db, A, 586, 'vendor-request', vreq({method, url, ...(method === 'GET' ? {body: undefined} : {})}), NOW), /Only your own/, method + ' ' + url);
  await assert.rejects(putRequest(db, B, 586, 'vendor-request', vreq(), NOW), /Only your own/, 'another holder has no targets on this Cat');
  assert.equal(allowedTarget('POST', V + 'wallets/vaultkeyaa01/export', null), false);
});
test('one registration per holder and Cat: refused while one is on its way, and once it has finished', async t => {
  const {db} = fresh(t);
  await putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW);
  await assert.rejects(putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW + 1), /already on its way/);
  assert.ok((await putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW + TTL_S + 5)).id, 'a stale queued one leaves the slot');
  await claim(db, NOW + TTL_S + 6);
  await assert.rejects(putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW + TTL_S + 7), /already on its way/, 'a claimed one holds it');
  const [r] = (await db.prepare("SELECT id FROM njc_r10_requests WHERE status='claimed'").bind().all()).results;
  await finish(db, r.id, {ok: true, result: IDS}, NOW + TTL_S + 8);
  await assert.rejects(putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW + TTL_S + 9), /already has its Solana wallets/);
  assert.ok((await putRequest(db, A, 587, 'register-owner', {publicSpki: SPKI}, NOW)).id, 'another Cat is its own registration');
});

test('shell P3-1: the owner signature is not kept after the claim; rows are purged after a day; the box can claim one at a time', async t => {
  const {raw, db} = fresh(t);
  await registered(db, A, 586);
  const {id} = await putRequest(db, A, 586, 'vendor-request', vreq(), NOW);
  const [c] = await claim(db, NOW + 1, 1);
  assert.equal(c.payload.signature, 'MEUCIQ==', 'the box gets it once');
  assert.ok(!JSON.parse(raw.prepare('SELECT payload FROM njc_r10_requests WHERE id=?').get(id).payload).signature, 'and the row no longer holds it');
  await putRequest(db, A, 586, 'vendor-request', vreq(), NOW); await putRequest(db, A, 586, 'vendor-request', vreq(), NOW);
  assert.equal((await claim(db, NOW + 2, 1)).length, 1, 'limit 1');
  await claim(db, NOW + KEEP_S + 10);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM njc_r10_requests').get().n, 0, 'everything older than a day is gone');
  assert.ok(await targetsOf(db, A, 586), 'the holder\'s own targets stay');
});

test('CORS: only the site\'s own origin, only on the holder routes; never on the box routes', async t => {
  const {db} = fresh(t);
  const env = {R10: 'on', R10_BOX_KEY: KEY, R10_HOLDERS: '*', QDB: db}, deps = {holderOf: async () => A, controlOf: async () => ({root: A}), now: () => NOW * 1000};
  const call = (path, {method = 'GET', origin} = {}) => r10Route(new Request('https://w.example' + path, {method, headers: origin ? {origin} : {}}), env, new URL('https://w.example' + path), deps);
  const pre = await call('/r10/salt', {method: 'OPTIONS', origin: 'https://newjazzcity.pages.dev'});
  assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), 'https://newjazzcity.pages.dev'); assert.match(pre.headers.get('access-control-allow-headers'), /x-jazz-holder/);
  assert.equal((await call('/r10/salt', {method: 'OPTIONS', origin: 'https://evil.example'})).status, 403);
  const ok = await call('/r10/salt', {origin: 'https://newjazzcity.pages.dev'});
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('access-control-allow-origin'), 'https://newjazzcity.pages.dev');
  assert.equal((await call('/r10/salt', {origin: 'https://evil.example'})).headers.get('access-control-allow-origin'), null);
  assert.equal((await call('/r10/box/claim', {method: 'OPTIONS', origin: 'https://newjazzcity.pages.dev'})).headers.get('access-control-allow-origin'), null, 'the box routes never get CORS');
});

test('the holder reads their Cat Solana wallets again after the request is purged; the Cat\'s current holder only', async t => {
  const {db} = fresh(t);
  const VKA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', TWA = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const {id} = await putRequest(db, A, 586, 'register-owner', {publicSpki: SPKI}, NOW);
  await claim(db, NOW);
  await finish(db, id, {ok: true, result: {...IDS, vaultKey: {id: 'vaultkeyaa01', address: VKA}, tradingWallet: {id: 'tradingaaa01', address: TWA}}}, NOW + 2);
  await claim(db, NOW + KEEP_S + 10); // purges the request row
  assert.equal(await getRequest(db, A, id, NOW + KEEP_S + 10), null, 'the request itself is gone');
  assert.deepEqual(await walletsOf(db, A, 586), {cat: 586, vaultKey: {id: 'vaultkeyaa01', address: VKA}, tradingWallet: {id: 'tradingaaa01', address: TWA}, runnerPolicy: {id: 'policyaaaa01'}, vaultMultisig: null, created: NOW + 2});
  const env = {R10: 'on', R10_BOX_KEY: KEY, R10_HOLDERS: '*', QDB: db};
  const get = (path, holder, root) => r10Route(new Request('https://w.example' + path, {headers: {origin: 'https://newjazzcity.pages.dev'}}), env, new URL('https://w.example' + path), {holderOf: async () => holder, controlOf: async () => (root ? {root} : null), now: () => (NOW + KEEP_S + 20) * 1000});
  const ok = await get('/r10/wallets?cat=586', A, A);
  assert.equal(ok.status, 200); assert.equal((await ok.json()).vaultKey.address, VKA); assert.equal(ok.headers.get('access-control-allow-origin'), 'https://newjazzcity.pages.dev');
  assert.equal((await get('/r10/wallets?cat=586', A, B)).status, 403, 'sold: only the Cat\'s current holder');
  assert.equal((await get('/r10/wallets?cat=586', B, B)).status, 404, 'the new holder has none yet (they are the old holder\'s)');
  assert.equal((await get('/r10/wallets?cat=586', A, null)).status, 503, 'holder unreadable: refuse');
  assert.equal((await get('/r10/wallets?cat=0', A, A)).status, 400);
  assert.equal((await get('/r10/wallets?cat=586', null, A)).status, 401);
  // an address that isn't a Solana address is not kept
  const {db: db2} = fresh(t);
  const r2 = await putRequest(db2, A, 587, 'register-owner', {publicSpki: SPKI}, NOW); await claim(db2, NOW);
  await finish(db2, r2.id, {ok: true, result: {...IDS, vaultKey: {id: 'vaultkeyaa01', address: '<img src=x>'}}}, NOW + 1);
  assert.equal((await walletsOf(db2, A, 587)).vaultKey.address, null);
});

test('canary: only the holders in R10_HOLDERS (unset = nobody, "*" = every holder); box routes unaffected', async t => {
  const {db} = fresh(t);
  assert.equal(holderAllowed({}, A), false, 'unset: fail closed'); assert.equal(holderAllowed({R10_HOLDERS: ' '}, A), false);
  assert.equal(holderAllowed({R10_HOLDERS: '*'}, B), true);
  assert.equal(holderAllowed({R10_HOLDERS: ` ${A.toUpperCase().replace('0X', '0x')} , 0x${'cc'.repeat(20)}`}, A), true, 'listed, any case');
  assert.equal(holderAllowed({R10_HOLDERS: A}, B), false);
  const deps = {holderOf: async req => req.headers.get('x-who'), controlOf: async () => ({root: B}), now: () => NOW * 1000};
  const call = (env, who) => r10Route(new Request('https://w.example/r10/salt', {headers: {'x-who': who}}), env, new URL('https://w.example/r10/salt'), deps);
  const env = {R10: 'on', R10_BOX_KEY: KEY, QDB: db, R10_HOLDERS: A};
  assert.equal((await call(env, A)).status, 200); assert.equal((await call(env, B)).status, 403);
  assert.match((await (await call(env, B)).json()).error, /not open for your wallet yet/);
  assert.equal((await call({...env, R10_HOLDERS: undefined}, A)).status, 403, 'no list, nobody');
  const body = '{"limit":1}', box = await r10Route(new Request('https://w.example/r10/box/claim', {method: 'POST', body, headers: {'x-r10-ts': String(NOW), 'x-r10-sig': createHmac('sha256', KEY).update(`${NOW}|/r10/box/claim|${createHash('sha256').update(body).digest('hex')}`).digest('hex')}}), {...env, R10_HOLDERS: undefined}, new URL('https://w.example/r10/box/claim'), deps);
  assert.equal(box.status, 200, 'the box still claims');
});

test('limits on POST /r10/request (KB rule 2): per holder a day, per Cat a day, per IP an hour; atomic; no raw IP stored; purged', async t => {
  const {raw, db} = fresh(t);
  const env = {R10: 'on', R10_BOX_KEY: KEY, QDB: db, R10_HOLDERS: '*'};
  let who = A, root = A, ip = '203.0.113.7', clock = NOW;
  const deps = {holderOf: async () => who, controlOf: async () => ({root}), now: () => clock * 1000};
  const put = (cat = 586) => r10Route(new Request('https://w.example/r10/request', {method: 'POST', headers: {'cf-connecting-ip': ip}, body: JSON.stringify({cat, kind: 'register-owner', payload: {publicSpki: SPKI}})}), env, new URL('https://w.example/r10/request'), deps);
  // per holder: 30 a day across their Cats (each answer is 200 or a 400 from putRequest; the 31st is 429 before it)
  let last; for (let i = 0; i < LIMITS.holderDay; i++) { ip = '203.0.113.' + (i % 50); last = await put(586 + (i % 3)); assert.notEqual(last.status, 429, 'within the limit ' + i); }
  assert.equal((await put(590)).status, 429, 'the holder\'s 31st today');
  clock += 86400; assert.notEqual((await put(590)).status, 429, 'a new day');
  // per Cat: another holder on the same Cat shares the Cat's 30
  const {db: db2} = fresh(t); env.QDB = db2; clock = NOW;
  for (let i = 0; i < LIMITS.catDay; i++) { who = '0x' + (i + 10).toString(16).padStart(40, '0'); root = who; ip = '198.51.100.' + i; assert.notEqual((await put(700)).status, 429); }
  who = B; root = B; assert.equal((await put(700)).status, 429, 'the Cat\'s 31st today');
  // per IP: 60 an hour from one IP across holders and Cats
  const {raw: raw3, db: db3} = fresh(t); env.QDB = db3; ip = '192.0.2.1';
  for (let i = 0; i < LIMITS.ipHour; i++) { who = '0x' + (i + 100).toString(16).padStart(40, '0'); root = who; assert.notEqual((await put(800 + i)).status, 429); }
  who = B; root = B; assert.equal((await put(900)).status, 429, 'the IP\'s 61st this hour');
  assert.ok(!raw3.prepare('SELECT k FROM njc_r10_rate').all().some(r => r.k.includes('192.0.2.1')), 'no raw IP in the table');
  assert.ok(raw3.prepare('SELECT k FROM njc_r10_rate').all().some(r => /^ip:[0-9a-f]{32}$/.test(r.k)));
  const {createHash: ch, createHmac: hm} = await import('node:crypto');
  const ipRows = raw3.prepare("SELECT k FROM njc_r10_rate WHERE k LIKE 'ip:%'").all().map(r => r.k);
  assert.ok(!ipRows.includes('ip:' + ch('sha256').update('192.0.2.1').digest('hex').slice(0, 32)), 'not a plain hash of the IP (shell P3: brute-forced in minutes)');
  assert.ok(ipRows.includes('ip:' + hm('sha256', 'r10-ip|' + KEY).update('192.0.2.1').digest('hex').slice(0, 32)), 'an HMAC keyed by the worker secret');
  // atomic: two racing takes for the last place, one wins
  const {db: db4} = fresh(t); await claim(db4, NOW);
  for (let i = 0; i < 29; i++) await take(db4, 'h:x', 1, 30);
  assert.deepEqual((await Promise.all([take(db4, 'h:x', 1, 30), take(db4, 'h:x', 1, 30)])).sort(), [false, true]);
  // purged: day windows older than 2 days, hour windows older than 48 hours
  await claim(db3, NOW + 3 * 86400);
  assert.equal(raw3.prepare('SELECT COUNT(*) AS n FROM njc_r10_rate').get().n, 0);
  void raw;
});

test('the vault pointer (part 2): the holder\'s own, a Solana address, after their wallets exist; the current holder only; never trusted by the page', async t => {
  const {db} = fresh(t);
  const MS = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  await assert.rejects(setVault(db, A, 586, MS), /Make your Cat Solana wallet first/);
  await registered(db, A, 586);
  await assert.rejects(setVault(db, A, 586, '<img src=x>'), /not a Solana address/);
  assert.deepEqual(await setVault(db, A, 586, MS), {cat: 586, vaultMultisig: MS});
  assert.equal((await walletsOf(db, A, 586)).vaultMultisig, MS);
  await assert.rejects(setVault(db, B, 586, MS), /Make your Cat Solana wallet first/, 'another holder has no row to point');
  const env = {R10: 'on', R10_BOX_KEY: KEY, QDB: db, R10_HOLDERS: '*'};
  const post = (who, root, body) => r10Route(new Request('https://w.example/r10/vault', {method: 'POST', body: JSON.stringify(body)}), env, new URL('https://w.example/r10/vault'), {holderOf: async () => who, controlOf: async () => ({root}), now: () => NOW * 1000});
  assert.equal((await post(A, A, {cat: 586, multisig: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'})).status, 200, 'replaced by the current holder');
  assert.equal((await walletsOf(db, A, 586)).vaultMultisig, '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM');
  assert.equal((await post(A, B, {cat: 586, multisig: MS})).status, 403, 'sold: not theirs to point any more');
  assert.equal((await post(A, A, {cat: 586, multisig: 'x'})).status, 400);
  assert.equal((await post(null, A, {cat: 586, multisig: MS})).status, 401);
});

test('the box\'s holder list (part 3b): HMAC only, only holders with a vault pointer, no signatures or payloads', async t => {
  const {db} = fresh(t);
  await registered(db, A, 586); await registered(db, B, 587);
  await setVault(db, A, 586, '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  const env = {R10: 'on', R10_BOX_KEY: KEY, R10_HOLDERS: '*', QDB: db};
  const box = (body, key = KEY) => { const ts = String(NOW), sig = createHmac('sha256', key).update(`${ts}|/r10/box/holders|${createHash('sha256').update(body).digest('hex')}`).digest('hex');
    return r10Route(new Request('https://w.example/r10/box/holders', {method: 'POST', body, headers: {'x-r10-ts': ts, 'x-r10-sig': sig}}), env, new URL('https://w.example/r10/box/holders'), {holderOf: async () => A, controlOf: async () => ({root: A}), now: () => NOW * 1000}); };
  const r = await box('{}');
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).holders, [{holder: A, cat: 586, trading: {id: 'tradingaaa01', address: null}, policy: 'policyaaaa01', multisig: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', created: NOW}]);
  assert.equal((await box('{}', 'x'.repeat(40))).status, 403, 'only the box');
  const holderGet = await r10Route(new Request('https://w.example/r10/box/holders', {headers: {origin: 'https://newjazzcity.pages.dev'}}), env, new URL('https://w.example/r10/box/holders'), {holderOf: async () => A, controlOf: async () => ({root: A}), now: () => NOW * 1000});
  assert.equal(holderGet.status, 405, 'a holder can\'t list holders'); assert.equal(holderGet.headers.get('access-control-allow-origin'), null);
});
