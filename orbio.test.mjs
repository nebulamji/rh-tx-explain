import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {orbioStatus, orbioConnect, orbioCallback, orbioDisconnect, orbioAsk, connectMessage, askMessage, disconnectMessage, seal, unseal, ORBIO, DEFAULT_MODEL} from './orbio.mjs';

const HOLDER = '0x' + 'a'.repeat(40), OTHER = '0x' + 'b'.repeat(40), FP1 = '0x' + '1'.repeat(64), FP2 = '0x' + '2'.repeat(64);
const KEY = Buffer.alloc(32, 7).toString('base64');
// D1's prepare/bind/first/run/all over a real SQLite.
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    const self = {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; return self; }};
}
function fixture(t, {now = 1795600000} = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const state = {fingerprint: FP1, owner: HOLDER, epoch: '3', guarded: true, clock: now * 1000, calls: [], issued: 0};
  const fetcher = async (url, init = {}) => {
    const u = String(url), body = init.body ? (/json/.test(init.headers?.['content-type'] || '') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))) : null;
    state.calls.push({url: u, auth: init.headers?.authorization, body});
    if (u === ORBIO.token) { state.issued++; return Response.json({access_token: 'orbio_at_' + state.issued, refresh_token: 'orbio_rt_' + state.issued, expires_in: 3600, scope: 'openid wallet balance inference tools'}); }
    if (u === ORBIO.revoke) return new Response(null, {status: 200});
    if (u === ORBIO.userinfo) return Response.json({sub: 'u1', wallet_address: '0x' + 'C'.repeat(40)});
    if (u === ORBIO.gateway + '/chat/completions') return Response.json({model: body.model, choices: [{message: {content: 'ok from ' + init.headers.authorization}}], usage: {total_tokens: 12}});
    return new Response('no', {status: 404});
  };
  const deps = {db: d1(db), fetcher, clock: () => state.clock,
    config: {clientId: 'orbio_app_1', clientSecret: 'shh', redirectUri: 'https://city.example/orbio/callback', tokenKey: KEY},
    facts: async () => ({owner: state.owner, epoch: state.epoch}), control: async () => ({fingerprint: state.fingerprint, guarded: state.guarded}),
    signedBy: async (account, message, signature) => signature === 'sig:' + account.toLowerCase() + ':' + message};
  const sign = (who, message) => 'sig:' + who.toLowerCase() + ':' + message;
  return {db, deps, state, sign, now};
}
async function connected(f) {
  const at = f.now - 10, c = await orbioConnect('7', {at, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at}))}, f.deps);
  const state = new URL(c.authorizeUrl).searchParams.get('state');
  return {c, done: await orbioCallback({code: 'code-1', state}, f.deps)};
}

test('status offers the holder a connect text bound to the control fingerprint', async t => {
  const f = fixture(t), s = await orbioStatus('7', f.deps);
  assert.equal(s.connected, false);
  assert.equal(s.connect.sign, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at: f.now}));
  assert.match(s.connect.sign, /Control fingerprint: 0x1{64}/);
});

test('connect accepts only the current holder\'s fresh signature and returns a PKCE S256 authorize URL', async t => {
  const f = fixture(t), at = f.now - 10, msg = connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at});
  await assert.rejects(orbioConnect('7', {at, signature: f.sign(OTHER, msg)}, f.deps), /not the Cat's current holder/);
  await assert.rejects(orbioConnect('7', {at: f.now - 2000, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at: f.now - 2000}))}, f.deps), /within the last 15 minutes/);
  const c = await orbioConnect('7', {at, signature: f.sign(HOLDER, msg)}, f.deps), q = new URL(c.authorizeUrl).searchParams;
  assert.ok(c.authorizeUrl.startsWith(ORBIO.authorize + '?'));
  assert.equal(q.get('client_id'), 'orbio_app_1'); assert.equal(q.get('redirect_uri'), 'https://city.example/orbio/callback');
  assert.equal(q.get('code_challenge_method'), 'S256'); assert.ok(q.get('code_challenge').length >= 43); assert.ok(q.get('state').length >= 32);
});

test('callback exchanges the code with the client secret and verifier, keeps tokens sealed, and uses each state once', async t => {
  const f = fixture(t), {c, done} = await connected(f), state = new URL(c.authorizeUrl).searchParams.get('state');
  assert.equal(done.connected, true); assert.equal(done.orbioWallet, '0x' + 'c'.repeat(40));
  const ex = f.state.calls.find(x => x.url === ORBIO.token);
  assert.equal(ex.auth, 'Basic ' + btoa('orbio_app_1:shh')); assert.equal(ex.body.grant_type, 'authorization_code'); assert.ok(ex.body.code_verifier.length >= 43);
  const row = f.db.prepare('SELECT sealed FROM njc_orbio_grants WHERE cat=7').get();
  assert.ok(!row.sealed.includes('orbio_at_') && !row.sealed.includes('orbio_rt_'));
  assert.deepEqual(await unseal(row.sealed, KEY), {access: 'orbio_at_1', refresh: 'orbio_rt_1'});
  await assert.rejects(orbioCallback({code: 'code-1', state}, f.deps), /unknown or already used/);
});

test('a sale during sign-in connects nothing', async t => {
  const f = fixture(t), at = f.now - 10;
  const c = await orbioConnect('7', {at, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at}))}, f.deps);
  f.state.fingerprint = FP2;
  await assert.rejects(orbioCallback({code: 'x', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps), /changed during sign-in/);
  assert.equal(f.state.calls.filter(x => x.url === ORBIO.token).length, 0);
});

test('the runtime asks on the holder\'s balance; anyone else needs the holder\'s fresh ask signature', async t => {
  const f = fixture(t); await connected(f);
  const messages = [{role: 'user', content: 'price this job'}];
  await assert.rejects(orbioAsk('7', {messages}, f.deps), /Only the City's runtime or the Cat's current holder/);
  const r = await orbioAsk('7', {messages}, f.deps, {runtime: true});
  assert.equal(r.answer, 'ok from Bearer orbio_at_1'); assert.equal(r.model, DEFAULT_MODEL);
  const at = f.now - 5, h = await orbioAsk('7', {messages, at, signature: f.sign(HOLDER, askMessage({cat: '7', holder: HOLDER, at}))}, f.deps);
  assert.equal(h.answer, 'ok from Bearer orbio_at_1');
});

test('Rule G: once control of the Cat changes, the connection is revoked at Orbio and deleted, and nothing is spent', async t => {
  const f = fixture(t); await connected(f);
  f.state.fingerprint = FP2; f.state.owner = OTHER;
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /Control of the Cat changed/);
  const rv = f.state.calls.find(x => x.url === ORBIO.revoke);
  assert.equal(rv.body.token, 'orbio_rt_1'); assert.equal(rv.body.token_type_hint, 'refresh_token');
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
  assert.equal(f.state.calls.filter(x => x.url.startsWith(ORBIO.gateway)).length, 0);
  const s = await orbioStatus('7', f.deps);
  assert.equal(s.connected, false); assert.equal(s.connect.sign, connectMessage({cat: '7', fingerprint: FP2, holder: OTHER, at: f.now}));
});

test('a sale and buy-back stays dead even if the fingerprint comes back the same', async t => {
  const f = fixture(t); await connected(f);
  f.state.epoch = '5';
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /Control of the Cat changed/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
  assert.equal(f.state.calls.filter(x => x.url.startsWith(ORBIO.gateway)).length, 0);
});

test('connect is refused on an unguarded ownership path', async t => {
  const f = fixture(t), at = f.now - 10; f.state.guarded = false;
  await assert.rejects(orbioConnect('7', {at, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at}))}, f.deps), /not guarded/);
});

test('an unreadable control fingerprint refuses the call but keeps the connection', async t => {
  const f = fixture(t); await connected(f);
  f.deps.control = async () => { throw Error('rpc down'); };
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /could not be read just now; nothing was spent/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 1);
});

test('an expired session refreshes once under the lease, saving the new single-use refresh token', async t => {
  const f = fixture(t); await connected(f);
  f.state.clock += 3700 * 1000;
  const messages = [{role: 'user', content: 'hi'}];
  const results = await Promise.allSettled([orbioAsk('7', {messages}, f.deps, {runtime: true}), orbioAsk('7', {messages}, f.deps, {runtime: true})]);
  const refreshes = f.state.calls.filter(x => x.url === ORBIO.token && x.body.grant_type === 'refresh_token');
  assert.equal(refreshes.length, 1); assert.equal(refreshes[0].body.refresh_token, 'orbio_rt_1');
  assert.ok(results.some(r => r.status === 'fulfilled' && r.value.answer === 'ok from Bearer orbio_at_2'));
  assert.deepEqual(await unseal(f.db.prepare('SELECT sealed FROM njc_orbio_grants WHERE cat=7').get().sealed, KEY), {access: 'orbio_at_2', refresh: 'orbio_rt_2'});
});

test('disconnect needs the holder\'s signature and revokes', async t => {
  const f = fixture(t); await connected(f);
  const at = f.now - 5;
  await assert.rejects(orbioDisconnect('7', {at, signature: f.sign(OTHER, disconnectMessage({cat: '7', holder: HOLDER, at}))}, f.deps), /not the Cat's current holder/);
  const r = await orbioDisconnect('7', {at, signature: f.sign(HOLDER, disconnectMessage({cat: '7', holder: HOLDER, at}))}, f.deps);
  assert.equal(r.ended, true); assert.ok(f.state.calls.some(x => x.url === ORBIO.revoke));
});

test('nothing runs before the City\'s Orbio app is configured', async t => {
  const f = fixture(t); f.deps.config = {};
  await assert.rejects(orbioConnect('7', {at: f.now, signature: 'x'}, f.deps), /not set up yet/);
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /not set up yet/);
});

test('sealed tokens round-trip and fail under another key', async () => {
  const s = await seal({access: 'a', refresh: 'r'}, KEY);
  assert.deepEqual(await unseal(s, KEY), {access: 'a', refresh: 'r'});
  await assert.rejects(unseal(s, Buffer.alloc(32, 9).toString('base64')));
});
