// The Orbio connect link is no longer a bearer link (review 2026-11-28 #9, tg-4d). Before: whoever finished Orbio sign-in
// on a holder's authorizeUrl bound THEIR Orbio account to that Cat, so a holder could send the link to someone else and
// spend that person's balance. Now:
// - the Orbio account's wallet is the Cat's holder -> connected, as before;
// - any other account (another wallet, an email or Google login) -> PENDING: nothing is connected until that same browser
//   confirms on a page that says plainly whose Cat its balance would pay for (a cookie set by the callback; a same-site
//   POST), and Cancel revokes Orbio's tokens;
// - house Cats (the City's own Orbio account) connect as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {orbioConnect, orbioCallback, orbioConfirm, connectMessage, ORBIO} from './orbio.mjs';

const HOLDER = '0x' + 'a'.repeat(40), VICTIM = '0x' + 'c'.repeat(40), FP = '0x' + '1'.repeat(64), KEY = Buffer.alloc(32, 7).toString('base64');
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
function fixture(t, {owner = HOLDER, wallet = VICTIM, email = false} = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const now = 1795600000, calls = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url); calls.push(u);
    if (u === ORBIO.token) return Response.json({access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid wallet balance inference tools'});
    if (u === ORBIO.userinfo) return Response.json({sub: 'u-victim', ...(email ? {email: 'v@example.com'} : {wallet_address: wallet})});
    if (u === ORBIO.revoke) return new Response(null, {status: 200});
    if (u === ORBIO.gateway + '/key') return Response.json({object: 'key', balance: {available_micro_usd: '1000000', used_micro_usd: '0'}, app: {fee_bps: 1000}});
    return new Response('no', {status: 404});
  };
  const deps = {db: d1(db), fetcher, clock: () => now * 1000, leaseWaitMs: 20,
    config: {clientId: 'app', clientSecret: 'shh', redirectUri: 'https://city.example/orbio/callback', tokenKey: KEY},
    facts: async () => ({owner, epoch: '3'}), control: async () => ({fingerprint: FP, guarded: true}),
    signedBy: async (account, message, signature) => signature === 'sig:' + account.toLowerCase() + ':' + message};
  const start = async () => { const at = now - 10, c = await orbioConnect('7', {at, signature: 'sig:' + owner.toLowerCase() + ':' + connectMessage({cat: '7', fingerprint: FP, holder: owner, at})}, deps);
    return new URL(c.authorizeUrl).searchParams.get('state'); };
  const grant = () => { try { return db.prepare('SELECT * FROM njc_orbio_grants WHERE cat=7').get() ?? null; } catch { return null; } };
  return {db, deps, start, grant, calls};
}

test('someone else\'s Orbio account finishing the holder\'s link: pending, nothing connected', async t => {
  const f = fixture(t), state = await f.start();
  const r = await orbioCallback({code: 'c1', state}, f.deps, {cookie: 'browser-one-cookie-000001'});
  assert.equal(r.connected, false); assert.ok(r.pending?.id, 'pending, not connected');
  assert.equal(f.grant(), null, 'no grant row: the victim\'s balance is not bound');
  assert.match(r.pending.warning, /JazzCat #7/); assert.match(r.pending.warning, new RegExp(HOLDER));
});

test('the same browser confirms: connected; another browser (or a reused id) cannot', async t => {
  const f = fixture(t), state = await f.start();
  const r = await orbioCallback({code: 'c1', state}, f.deps, {cookie: 'browser-one-cookie-000001'});
  await assert.rejects(orbioConfirm({id: r.pending.id, cookie: 'browser-two-cookie-000002', accept: true}, f.deps), /browser that signed in/);
  assert.equal(f.grant(), null);
  const ok = await orbioConfirm({id: r.pending.id, cookie: 'browser-one-cookie-000001', accept: true}, f.deps);
  assert.equal(ok.connected, true); assert.equal(f.grant().wallet, VICTIM.toLowerCase());
  await assert.rejects(orbioConfirm({id: r.pending.id, cookie: 'browser-one-cookie-000001', accept: true}, f.deps), /unknown|already/);
});

test('cancel: nothing connected and Orbio\'s tokens are revoked', async t => {
  const f = fixture(t, {email: true}), state = await f.start();
  const r = await orbioCallback({code: 'c1', state}, f.deps, {cookie: 'browser-bee-cookie-000003'});
  assert.ok(r.pending?.id, 'an email or Google login is pending too');
  const n = f.calls.filter(u => u === ORBIO.revoke).length;
  const no = await orbioConfirm({id: r.pending.id, cookie: 'browser-bee-cookie-000003', accept: false}, f.deps);
  assert.equal(no.connected, false); assert.equal(f.grant(), null);
  assert.equal(f.calls.filter(u => u === ORBIO.revoke).length, n + 1, 'revoked at Orbio');
});

test('the holder\'s own Orbio account (same wallet) connects directly; so does a house Cat', async t => {
  const f = fixture(t, {wallet: HOLDER}), state = await f.start();
  const r = await orbioCallback({code: 'c1', state}, f.deps, {cookie: 'browser-bee-cookie-000003'});
  assert.equal(r.connected, true); assert.ok(f.grant());
  const h = fixture(t, {owner: '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', wallet: '0xc9b8060762c4143e83b114aaa0dbdbc8c93931b8'}), s2 = await h.start();
  assert.equal((await orbioCallback({code: 'c1', state: s2}, h.deps, {cookie: 'browser-bee-cookie-000003'})).connected, true, 'house Cats: the City\'s own account');
});

// Through the real worker: the callback answers the confirm page with this browser's cookie; the confirm POST needs that
// cookie and refuses another origin; with them it connects.
test('worker: /orbio/callback sets the browser cookie and shows whose Cat; /orbio/confirm needs that cookie', async () => {
  const {DatabaseSync: DB} = await import('node:sqlite');
  const word = n => BigInt(n).toString(16).padStart(64, '0'), H = '2222222222222222222222222222222222222222';
  globalThis.fetch = async (input, init) => {
    const u = String(input?.url ?? input);
    if (u === ORBIO.token) return Response.json({access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid wallet balance inference tools'});
    if (u === ORBIO.userinfo) return Response.json({sub: 'u-v', wallet_address: VICTIM});
    if (u === ORBIO.revoke || u === ORBIO.gateway + '/key') return Response.json({object: 'key', balance: {available_micro_usd: '1', used_micro_usd: '0'}, app: {fee_bps: 1000}});
    if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
    const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getCode' ? '0x' : x.method !== 'eth_call' ? null
      : /^0x(6352211e|246a0021)/.test(x.params[0].data) ? '0x' + word(0).slice(0, 24) + H : x.params[0].data.startsWith('0x957b389a') ? '0x' + word(3)
      : '0x' + '0'.repeat(24) + H + '1'.repeat(64) + word(1) + word(1)});
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
  const {default: worker} = await import('./worker.mjs');
  const db = new DB(':memory:');
  const env = {QDB: d1(db), ORBIO_CLIENT_ID: 'app', ORBIO_CLIENT_SECRET: 'shh', ORBIO_TOKEN_KEY: KEY, ORBIO_RUNTIME_SECRET: 'rt-secret'};
  const origin = 'https://fixture.example';
  // a started sign-in for Cat #7, as the connect route stores it
  const {STATES_SQL} = await import('./orbio.mjs'); db.exec(STATES_SQL); try { db.exec('ALTER TABLE njc_orbio_states ADD COLUMN scope TEXT'); } catch {}
  const st = await (await worker.fetch(new Request(origin + '/cat/7/orbio'), env, {})).json();
  const fp = /urn:njc:control:(0x[0-9a-f]{64})/.exec(st.connect.sign)[1];
  db.prepare("INSERT INTO njc_orbio_states(state,cat,holder,fingerprint,epoch,verifier,exp,scope) VALUES ('s1',7,?,?,'3','v'.repeat(48),?,NULL)".replace("'v'.repeat(48)", "'" + 'v'.repeat(48) + "'")).run('0x' + H, fp.toLowerCase(), Math.floor(Date.now() / 1000) + 600);
  const cb = await worker.fetch(new Request(origin + '/orbio/callback?code=c&state=s1'), env, {});
  const html = await cb.text(), set = cb.headers.get('set-cookie') || '';
  assert.match(html, /One more step/); assert.match(html, /JazzCat #7/); assert.match(html, /someone sent you this link, cancel/);
  assert.match(set, /njc_orbio_browser=[0-9a-f]{48}; Path=\/orbio; Max-Age=600; HttpOnly; Secure; SameSite=Lax/);
  const cookie = set.split(';')[0], id = /name="id" value="([^"]+)"/.exec(html)[1];
  const post = (headers, choice = 'confirm') => worker.fetch(new Request(origin + '/orbio/confirm', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', ...headers},
    body: new URLSearchParams({id, choice}).toString()}), env, {}).then(r => r.text());
  assert.match(await post({}), /Not connected[\s\S]*browser that signed in/, 'no cookie: refused');
  assert.match(await post({cookie, origin: 'https://evil.example'}), /Not connected/, 'another origin: refused');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='njc_orbio_grants'").get().n ? db.prepare('SELECT COUNT(*) n FROM njc_orbio_grants').get().n : 0, 0);
  { const done = await post({cookie, origin}); assert.match(done, /runs on your Orbio balance/);
    // design B (KB 12-09): the way back is the app, never an old page (qvault)
    assert.match(done, /<a href="https:\/\/newjazzcity\.pages\.dev\/app\/">Back to JazzCat #7 in the app<\/a>/); assert.doesNotMatch(done, /\/orbio\/\?cat=/); }
  assert.match(await post({cookie, origin: 'https://evil.example'}), /<a href="https:\/\/newjazzcity\.pages\.dev\/app\/">Back to the app<\/a>/, 'a refusal page with no Cat links to the app too');
  assert.equal(db.prepare('SELECT wallet FROM njc_orbio_grants WHERE cat=7').get().wallet, VICTIM.toLowerCase());
});

test('cancelling a pending reconnect of the already-connected account does not revoke it (Codex #253)', async t => {
  const f = fixture(t, {email: true}), s1 = await f.start();
  const first = await orbioCallback({code: 'c1', state: s1}, f.deps, {cookie: 'browser-one-cookie-000001'});
  await orbioConfirm({id: first.pending.id, cookie: 'browser-one-cookie-000001', accept: true}, f.deps);
  assert.ok(f.grant(), 'connected with the email account');
  const s2 = await f.start(), again = await orbioCallback({code: 'c2', state: s2}, f.deps, {cookie: 'browser-one-cookie-000001'});
  const n = f.calls.filter(u => u === ORBIO.revoke).length;
  await orbioConfirm({id: again.pending.id, cookie: 'browser-one-cookie-000001', accept: false}, f.deps);
  assert.equal(f.calls.filter(u => u === ORBIO.revoke).length, n, 'same account (sub): no revoke');
  assert.ok(f.grant(), 'the working connection stays');
});
