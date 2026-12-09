import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {orbioStatus, orbioConnect, orbioCallback, orbioConfirm, orbioDisconnect, orbioDisconnectText, orbioAsk, orbioTool, orbioBudget, orbioBudgetText, orbioCredit, orbioSweep, connectMessage, askMessage,
  disconnectMessage, seal, unseal, ORBIO, ORBIO_TOOLS, HOUSE_SOCIAL_TOOLS, HOLDER_SOCIAL_TOOLS, HOUSE_HOLDERS, SCOPE, DEFAULT_MODEL, MAX_TOKENS, postMessage, postDigest, QUOTES_SQL, orbioPrivacyText, orbioPrivacy} from './orbio.mjs';
import {budgetMessage, spendLedger, charged} from './orbio-budget.mjs';
import {PRIVATE_MODEL} from './cat-privacy.mjs';
import {EXCHANGE, USDG, CREDIT} from './orbio-credit.mjs';

const HOLDER = '0x' + 'a'.repeat(40), OTHER = '0x' + 'b'.repeat(40), FP1 = '0x' + '1'.repeat(64), FP2 = '0x' + '2'.repeat(64);
const KEY = Buffer.alloc(32, 7).toString('base64');
// D1's prepare/bind/first/run/all over a real SQLite.
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    const self = {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; return self; }};
}
let MODELS = {data: [
  {id: DEFAULT_MODEL, pricing: {prompt: '0.000002', completion: '0.00001'}, architecture: {output_modalities: ['text']}},
  {id: 'anthropic/claude-opus-x', pricing: {prompt: '0.00001', completion: '0.0001'}, architecture: {output_modalities: ['text']}},
  {id: 'anthropic/claude-tiered', pricing: {prompt: '0.000001', completion: '0.000005', overrides: [{min_prompt_tokens: 100000, prompt: '0.000004', completion: '0.00002'}]}, architecture: {output_modalities: ['text']}},
  {id: 'acme/image-only', pricing: {prompt: '0', completion: '0', image: '0.04'}, architecture: {output_modalities: ['image']}},
  // Orbio's own models list their parameters and refuse any other (orbio/deepseek-v4.1-flash-uncensored lists no max_cost).
  {id: 'orbio/own-flash', pricing: {prompt: '0.00000013', completion: '0.0000005'}, architecture: {output_modalities: ['text']}, supported_parameters: ['max_tokens', 'temperature', 'reasoning', 'include_reasoning']},
  {id: 'orbio/no-limit', pricing: {prompt: '0.00000013', completion: '0.0000005'}, architecture: {output_modalities: ['text']}, supported_parameters: ['temperature']}]};
// Orbio's endpoints, with knobs for each test: refresh refusals, chat and tool answers, the balance, the price list.
function fixture(t, {now = 1795600000, wallet = '0x' + 'C'.repeat(40)} = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const state = {fingerprint: FP1, owner: HOLDER, epoch: '3', guarded: true, clock: now * 1000, calls: [], issued: 0, wallet,
    refresh: null, models: true, scope: 'openid wallet balance inference tools', key: {available: '5000000', used: '1000', fee: 1000, status: 200},
    chat: {status: 200, echo: true, cost: undefined, header: undefined, error: null}, tool: {status: 200, body: null, header: undefined, throws: false}};
  const fetcher = async (url, init = {}) => {
    const u = String(url), body = init.body ? (/json/.test(init.headers?.['content-type'] || '') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))) : null;
    state.calls.push({url: u, auth: init.headers?.authorization, body});
    if (u === ORBIO.token) {
      if (body.grant_type === 'refresh_token' && state.refresh) return Response.json(state.refresh.error ? {error: state.refresh.error} : {}, {status: state.refresh.status});
      state.issued++; return Response.json({access_token: 'orbio_at_' + state.issued, refresh_token: 'orbio_rt_' + state.issued, expires_in: 3600, scope: state.scope}); }
    if (u === ORBIO.revoke) return new Response(null, {status: 200});
    if (u === ORBIO.userinfo) return Response.json({sub: state.sub ?? 'u1', ...(state.wallet ? {wallet_address: state.wallet} : {email: 'cat@example.com'})});
    if (u === ORBIO.models) return state.models ? Response.json(MODELS) : new Response('down', {status: 502});
    if (u === ORBIO.gateway + '/key') return state.key.status !== 200 ? new Response('no', {status: state.key.status})
      : Response.json({object: 'key', balance: {currency: 'USD', available: '5', used: '0.001', available_micro_usd: state.key.available, used_micro_usd: state.key.used}, app: {client_id: 'orbio_app_1', fee_bps: state.key.fee}});
    if (u === ORBIO.gateway + '/chat/completions') {
      if (state.chat.status !== 200) return Response.json({error: state.chat.error || {message: 'internal kaboom ' + init.headers.authorization, code: 'server_error'}}, {status: state.chat.status});
      if (state.chat.reply) return Response.json({model: body.model, choices: [{message: {content: state.chat.reply.content}}], usage: state.chat.reply.usage});
      return Response.json({model: body.model, choices: [{message: {content: state.chat.echo ? 'ok from ' + init.headers.authorization : 'ok'}}], usage: {total_tokens: 12, ...(state.chat.cost != null ? {cost: state.chat.cost} : {})}},
        {headers: state.chat.header ? {'x-orbio-cost': state.chat.header} : {}}); }
    if (u.startsWith(ORBIO.gateway + '/tools/')) {
      if (state.tool.throws) throw new TypeError('network down');
      const name = decodeURIComponent(u.slice((ORBIO.gateway + '/tools/').length));
      return Response.json(state.tool.body ?? {id: 'call_1', tool: name, status: 'completed', result: {ok: true}}, {status: state.tool.status, headers: state.tool.header ? {'x-orbio-cost': state.tool.header} : {}}); }
    return new Response('no', {status: 404});
  };
  const deps = {db: d1(db), fetcher, clock: () => state.clock, leaseWaitMs: 20,
    config: {clientId: 'orbio_app_1', clientSecret: 'shh', redirectUri: 'https://city.example/orbio/callback', tokenKey: KEY},
    facts: async () => ({owner: state.owner, epoch: state.epoch}), control: async () => ({fingerprint: state.fingerprint, guarded: state.guarded}),
    signedBy: async (account, message, signature) => signature === 'sig:' + account.toLowerCase() + ':' + message};
  const sign = (who, message) => 'sig:' + who.toLowerCase() + ':' + message;
  return {db, deps, state, sign, now};
}
// Calls that spend a balance (models and tools); /key, sign-in and refresh do not.
const spent = f => f.state.calls.filter(x => /\/chat\/completions$|\/tools\//.test(x.url));
const rows = f => { try { return f.db.prepare('SELECT * FROM njc_orbio_spend ORDER BY seq').all(); } catch { return []; } };
const asHolder = (f, extra = {}) => { const at = sec(f) - 5; return {...extra, at, signature: f.sign(f.state.owner, askMessage({cat: '7', holder: f.state.owner, at}))}; };
const sec = f => Math.floor(f.state.clock / 1000);
async function setBudget(f, q) {
  const text = await orbioBudgetText('7', q, f.deps);
  return orbioBudget('7', {...q, at: text.at, signature: f.sign(f.state.owner, text.sign)}, f.deps);
}
async function connected(f, who = HOLDER) {
  const at = f.now - 10, c = await orbioConnect('7', {at, signature: f.sign(who, connectMessage({cat: '7', fingerprint: FP1, holder: who, at}))}, f.deps);
  const state = new URL(c.authorizeUrl).searchParams.get('state');
  // An Orbio account that isn't the holder's own wallet is held until the browser that signed in confirms (review 11-28 #9):
  // the helper confirms it, the way that browser would (orbio-consent.test.mjs covers the refusals).
  return {c, done: await finish({code: 'code-1', state}, f.deps)};
}
// A finished sign-in, confirmed in the same browser when the Orbio account isn't the holder's own wallet.
async function finish(params, deps) {
  const cookie = 'test-browser-cookie-000001', first = await orbioCallback(params, deps, {cookie});
  return first.pending ? orbioConfirm({id: first.pending.id, cookie, accept: true}, deps) : first;
}

test('status offers the holder a connect text bound to the control fingerprint', async t => {
  const f = fixture(t), s = await orbioStatus('7', f.deps);
  assert.equal(s.connected, false);
  assert.equal(s.connect.sign, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at: f.now}));
  assert.match(s.connect.sign, /\n- urn:njc:control:0x1{64}/);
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
  assert.equal(spent(f).length, 0);
  const s = await orbioStatus('7', f.deps);
  assert.equal(s.connected, false); assert.equal(s.connect.sign, connectMessage({cat: '7', fingerprint: FP2, holder: OTHER, at: f.now}));
});

test('a sale and buy-back stays dead even if the fingerprint comes back the same', async t => {
  const f = fixture(t); await connected(f);
  f.state.epoch = '5';
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /Control of the Cat changed/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
  assert.equal(spent(f).length, 0);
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
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: {query: 'x'}}, f.deps, {runtime: true}), /not set up yet/);
  await assert.rejects(orbioCredit('7', {usd: '5'}, f.deps), /not set up yet/);
});

test('sealed tokens round-trip and fail under another key', async () => {
  const s = await seal({access: 'a', refresh: 'r'}, KEY);
  assert.deepEqual(await unseal(s, KEY), {access: 'a', refresh: 'r'});
  await assert.rejects(unseal(s, Buffer.alloc(32, 9).toString('base64')));
});

// ---- v2: refresh, spend control, tools, ledger, CREDIT, degrade (ORBIO-THESIS-v2 B1) ----

test('refresh: a session renews 5 minutes before it expires, saving the new single-use refresh token first', async t => {
  const f = fixture(t); await connected(f);
  f.state.clock += (3600 - 200) * 1000; // 200s left: inside the early window
  const r = await orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  const refreshes = f.state.calls.filter(x => x.url === ORBIO.token && x.body.grant_type === 'refresh_token');
  assert.equal(refreshes.length, 1); assert.equal(refreshes[0].body.refresh_token, 'orbio_rt_1');
  assert.equal(r.answer, 'ok from Bearer orbio_at_2');
  assert.deepEqual(await unseal(f.db.prepare('SELECT sealed FROM njc_orbio_grants WHERE cat=7').get().sealed, KEY), {access: 'orbio_at_2', refresh: 'orbio_rt_2'});
});

test('refresh: a final refusal (invalid_grant) ends the grant cleanly, revoked and deleted, and nothing is spent', async t => {
  const f = fixture(t); await connected(f);
  f.state.refresh = {status: 400, error: 'invalid_grant'}; f.state.clock += 3700 * 1000;
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), e => e.status === 401 && /Orbio ended this connection/.test(e.message));
  assert.ok(f.state.calls.some(x => x.url === ORBIO.revoke));
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
  assert.equal(spent(f).length, 0); assert.equal(rows(f).length, 0);
  assert.equal((await orbioStatus('7', f.deps)).connected, false);
});

test('refresh: an Orbio outage keeps the grant; the current token is used while it works, otherwise nothing is spent', async t => {
  const f = fixture(t); await connected(f);
  f.state.refresh = {status: 503};
  f.state.clock += (3600 - 100) * 1000; // still valid for 100s
  const r = await orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  assert.equal(r.answer, 'ok from Bearer orbio_at_1');
  assert.equal(f.db.prepare('SELECT lease FROM njc_orbio_grants WHERE cat=7').get().lease, 0);
  f.state.clock += 200 * 1000; // now expired
  const before = spent(f).length;
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), e => e.status === 503 && e.degraded && /could not renew/.test(e.message));
  assert.equal(spent(f).length, before);
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 1);
});

test('refresh: the cron sweep renews sessions that expire soon and ends a sold Cat\'s grant without waiting for a call', async t => {
  const f = fixture(t); await connected(f);
  assert.deepEqual(await orbioSweep(f.deps), {schema: 'njc-orbio-sweep/v1', checked: 0, renewed: 0, ended: 0, failed: 0});
  f.state.clock += (3600 - 600) * 1000;
  const s = await orbioSweep(f.deps);
  assert.equal(s.checked, 1); assert.equal(s.renewed, 1);
  assert.deepEqual(await unseal(f.db.prepare('SELECT sealed FROM njc_orbio_grants WHERE cat=7').get().sealed, KEY), {access: 'orbio_at_2', refresh: 'orbio_rt_2'});
  f.state.fingerprint = FP2; f.state.owner = OTHER; f.state.clock += 3300 * 1000;
  assert.equal((await orbioSweep(f.deps)).ended, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
});

test('max_cost: every Orbio call carries one as fixed six-decimal CREDIT, and a caller can only lower it', async t => {
  const f = fixture(t); await connected(f);
  const ask = await orbioAsk('7', {messages: [{role: 'user', content: 'price this job'}]}, f.deps, {runtime: true});
  const chat = spent(f).at(-1).body;
  assert.match(chat.max_cost, /^\d+\.\d{6}$/); assert.equal(chat.max_tokens, 1024);
  // 15 tokens at most for the prompt (2 micro-USD each) + 1024 answer tokens at 10: under the default $0.25 per call less the 10% fee
  assert.equal(chat.max_cost, '0.010270'); assert.equal(ask.spend.maxCost, '0.01027');
  assert.deepEqual(Object.keys(chat).sort(), ['max_cost', 'max_tokens', 'messages', 'model']);
  await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz', max_cost: '50'}}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.max_cost, '0.050000'); // the tool's cap, not the caller's 50
  await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz'}, max_cost: '0.004'}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.max_cost, '0.004000');
  await orbioTool('7', {name: 'media.image', arguments: {prompt: 'a cat'}}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.max_cost, '0.227272'); // $0.25 per call, of which 10% is the app fee
  // a pricey model gets max_tokens cut so the whole answer fits under the cap
  await orbioAsk('7', {model: 'anthropic/claude-opus-x', max_tokens: MAX_TOKENS, messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  const opus = spent(f).at(-1).body;
  assert.ok(opus.max_tokens < MAX_TOKENS && opus.max_tokens > 2000);
  assert.ok(Number(opus.max_cost) <= 0.227272 && Number(opus.max_cost) >= opus.max_tokens * 0.0001);
  assert.ok(spent(f).every(c => /^\d+\.\d{6}$/.test(c.body.max_cost)));
  // prices are taken at the model's highest tier
  await orbioAsk('7', {model: 'anthropic/claude-tiered', max_tokens: 100, messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.max_cost, '0.002036'); // 9 tokens at most for 'hi' at 4 + 100 at 20 micro-USD
  await assert.rejects(orbioAsk('7', {model: 'acme/image-only', messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /no per-token text price/);
});

test('budget: defaults are $1 a day, $10 a month and $0.25 a call; a spent day refuses before Orbio is called', async t => {
  const f = fixture(t); await connected(f);
  const s = await orbioStatus('7', f.deps);
  assert.equal(s.budget.source, 'default'); assert.equal(s.budget.daily, '1.00'); assert.equal(s.budget.monthly, '10.00'); assert.equal(s.budget.perCall, '0.25');
  for (let i = 0; i < 4; i++) await orbioTool('7', {name: 'media.image', arguments: {prompt: 'cat ' + i}}, f.deps, {runtime: true}); // no cost reported: each counts at its cap
  assert.equal(spent(f).length, 4);
  await assert.rejects(orbioTool('7', {name: 'chain.read', arguments: {method: 'eth_blockNumber', params: []}}, f.deps, {runtime: true}),
    e => e.status === 402 && e.degraded && /today's budget is spent \(\$1\.00 of \$1\.00; it resets at 00:00 UTC\)/.test(e.message) && /Nothing was called/.test(e.message));
  assert.equal(spent(f).length, 4); assert.equal(rows(f).length, 4);
});

test('budget: a spent month refuses on a new day', async t => {
  const f = fixture(t); await connected(f);
  await setBudget(f, {daily: '0.25', monthly: '0.5', perCall: '0.25'});
  await orbioTool('7', {name: 'media.image', arguments: {prompt: 'a'}}, f.deps, {runtime: true});
  f.state.clock += 86400 * 1000; await orbioTool('7', {name: 'media.image', arguments: {prompt: 'b'}}, f.deps, {runtime: true});
  f.state.clock += 86400 * 1000;
  await assert.rejects(orbioTool('7', {name: 'web.scrape', arguments: {url: 'https://example.com'}}, f.deps, {runtime: true}), /this month's budget is spent \(\$0\.50 of \$0\.50; it resets on the 1st, UTC\)/);
  assert.equal(spent(f).length, 2);
});

test('budget: parallel calls cannot pass it together; one reservation wins and the rest are refused', async t => {
  const f = fixture(t); await connected(f);
  await setBudget(f, {daily: '0.3', monthly: '1', perCall: '0.25'});
  const all = await Promise.allSettled([1, 2, 3, 4, 5].map(i => orbioTool('7', {name: 'media.image', arguments: {prompt: 'cat ' + i}}, f.deps, {runtime: true})));
  assert.equal(all.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(all.filter(r => r.status === 'rejected').every(r => r.reason.status === 402 && /budget/.test(r.reason.message)));
  assert.equal(spent(f).length, 1); assert.equal(rows(f).length, 1);
});

test('budget: the holder sets it by signature; a stranger, a replayed older text and amounts past the ceiling are refused', async t => {
  const f = fixture(t);
  const text = await orbioBudgetText('7', {daily: '2', monthly: '20', perCall: '0.5'}, f.deps);
  assert.equal(text.sign, budgetMessage({cat: '7', fingerprint: FP1, holder: HOLDER, daily: 2_000_000, monthly: 20_000_000, perCall: 500_000, at: text.at}));
  assert.match(text.sign, /up to \$2\.00 a UTC day, \$20\.00 a UTC month and \$0\.50 a call/);
  const q = {daily: '2', monthly: '20', perCall: '0.5', at: text.at};
  await assert.rejects(orbioBudget('7', {...q, signature: f.sign(OTHER, text.sign)}, f.deps), e => e.status === 401);
  await assert.rejects(orbioBudget('7', {...q, daily: '3', signature: f.sign(HOLDER, text.sign)}, f.deps), e => e.status === 401); // amounts are in the signed text
  const set = await orbioBudget('7', {...q, signature: f.sign(HOLDER, text.sign)}, f.deps);
  assert.equal(set.budget.source, 'holder'); assert.equal(set.budget.daily, '2.00');
  await assert.rejects(orbioBudget('7', {...q, signature: f.sign(HOLDER, text.sign)}, f.deps), /already set/);
  const old = {daily: '9', monthly: '20', perCall: '0.5', at: text.at - 30};
  await assert.rejects(orbioBudget('7', {...old, signature: f.sign(HOLDER, budgetMessage({cat: '7', fingerprint: FP1, holder: HOLDER, daily: 9e6, monthly: 20e6, perCall: 5e5, at: old.at}))}, f.deps), /already set/);
  await assert.rejects(orbioBudgetText('7', {daily: '1000'}, f.deps), /daily is from/);
  await assert.rejects(orbioBudgetText('7', {perCall: '3'}, f.deps), /perCall must be at most daily/);
  await assert.rejects(orbioBudgetText('7', {daily: '1e3'}, f.deps), /dollar amount/);
  await assert.rejects(orbioBudget('7', {...q, at: text.at - 2000, signature: 'x'}, f.deps), /within the last 15 minutes/);
});

test('budget: after a sale the buyer starts at the defaults and from zero, never the seller\'s settings', async t => {
  const f = fixture(t); await connected(f);
  await setBudget(f, {daily: '5', monthly: '50', perCall: '1'});
  await orbioTool('7', {name: 'media.image', arguments: {prompt: 'a'}}, f.deps, {runtime: true});
  assert.equal((await orbioStatus('7', f.deps)).budget.spent.today, '0.275'); // the image's own $0.25 cap, plus the 10% app fee
  f.state.owner = OTHER; f.state.fingerprint = FP2; f.state.epoch = '4';
  const s = await orbioStatus('7', f.deps);
  assert.equal(s.budget.source, 'default'); assert.equal(s.budget.daily, '1.00'); assert.equal(s.budget.spent.today, '0.00');
});

test('tools: only the allowlist runs, by Orbio\'s exact names; nothing else reaches Orbio or the ledger', async t => {
  const f = fixture(t); await connected(f);
  assert.deepEqual(Object.keys(ORBIO_TOOLS), ['web.search', 'web.scrape', 'social.x.posts', 'social.x.profile', 'social.x.lookup', 'chain.read', 'text.decide', 'media.image', 'media.status', 'media.video']);
  for (const name of ['social.post.delete', 'media.motion', 'media.character', 'web_search', 'workspace.create', 'toString', undefined])
    await assert.rejects(orbioTool('7', {name, arguments: {}}, f.deps, {runtime: true}), /not one of the Orbio tools a Cat may run/);
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: ['q']}, f.deps, {runtime: true}), /arguments is an object/);
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: {query: 'x'.repeat(40000)}}, f.deps, {runtime: true}), /bytes/);
  assert.equal(spent(f).length, 0); assert.equal(rows(f).length, 0);
  const r = await orbioTool('7', {name: 'chain.read', arguments: {method: 'eth_blockNumber', params: []}}, f.deps, {runtime: true});
  assert.equal(r.tool, 'chain.read'); assert.equal(spent(f).at(-1).url, ORBIO.gateway + '/tools/chain.read');
  // a stranger cannot run a tool on the holder's balance; the holder's signed ask text can
  await assert.rejects(orbioTool('7', {name: 'chain.read', arguments: {}}, f.deps), e => e.status === 401 && /Only the City's runtime or the Cat's current holder/.test(e.message));
  assert.equal((await orbioTool('7', {name: 'chain.read', arguments: {method: 'eth_blockNumber', params: []}, ...asHolder(f)}, f.deps)).tool, 'chain.read');
});

test('ledger: every call is a receipt; Orbio\'s cost when it says, the cap when it does not, zero when it refused, the cap on a timeout', async t => {
  const f = fixture(t); await connected(f);
  f.state.chat.cost = 0.0012;
  await orbioAsk('7', {messages: [{role: 'user', content: 'secret prompt words'}]}, f.deps, {runtime: true});
  f.state.tool.body = {id: 't1', status: 'completed', result: {}, cost: {credit: '0.0011', status: 'settled'}};
  await orbioTool('7', {name: 'web.search', arguments: {query: 'private query'}}, f.deps, {runtime: true});
  f.state.tool.body = null; f.state.tool.header = '0.000013';
  await orbioTool('7', {name: 'chain.read', arguments: {method: 'eth_blockNumber', params: []}}, f.deps, {runtime: true});
  f.state.tool.header = undefined; f.state.tool.status = 402; f.state.tool.body = {error: {code: 'ORB03', message: 'empty'}};
  await assert.rejects(orbioTool('7', {name: 'web.scrape', arguments: {url: 'https://example.com'}}, f.deps, {runtime: true}), e => e.status === 402 && /balance cannot cover/.test(e.message));
  f.state.tool = {status: 200, body: null, header: undefined, throws: true};
  await assert.rejects(orbioTool('7', {name: 'text.decide', arguments: {state: 'x', questions: {}}}, f.deps, {runtime: true}), e => e.status === 503 && /counted at that/.test(e.message));
  const r = rows(f);
  assert.deepEqual(r.map(x => [x.seq, x.cat, x.holder, x.kind, x.name, x.cost, x.ok, x.fee_bps, x.via]), [
    [1, 7, HOLDER, 'model', DEFAULT_MODEL, 1200, 1, 1000, 'runtime'], [2, 7, HOLDER, 'tool', 'web.search', 1100, 1, 1000, 'runtime'],
    [3, 7, HOLDER, 'tool', 'chain.read', 13, 1, 1000, 'runtime'], [4, 7, HOLDER, 'tool', 'web.scrape', 0, 0, 1000, 'runtime'], [5, 7, HOLDER, 'tool', 'text.decide', null, 0, 1000, 'runtime']]);
  assert.ok(r.every(x => x.max_cost > 0 && x.at === f.now));
  assert.ok(!JSON.stringify(r).includes('secret prompt') && !JSON.stringify(r).includes('private query')); // the ledger holds names, never prompts or arguments
  const l = await spendLedger(f.deps.db, '7');
  assert.equal(l.calls, 5); assert.equal(l.settled, 5); assert.match(l.head, /^0x[0-9a-f]{64}$/); assert.equal(l.receipts.at(-1).hash, l.head);
  assert.deepEqual(l.receipts.map(x => x.n), [1, 2, 3, 4, 5]);
  assert.equal(l.spentUsd, (charged(1200, 1000) + charged(1100, 1000) + charged(13, 1000) + 0 + charged(10_000, 1000)) / 1e6 + ''); // the timeout counts at text.decide's whole cap
  assert.equal(l.byKind.model.calls, 1); assert.equal(l.byKind.tool.calls, 4);
  assert.equal((await spendLedger(f.deps.db, '7')).head, l.head); // the same rows hash to the same head
});

test('CREDIT: built only for the holder\'s own wallet; another wallet or an email account builds nothing', async t => {
  const f = fixture(t); let reads = 0;
  f.deps.rpc = async () => { reads++; return []; }; f.deps.sendCheck = async () => { reads++; return {verdict: 'UNKNOWN'}; };
  await connected(f); // the fixture's Orbio account signs in with 0xccc…, not the holder
  await assert.rejects(orbioCredit('7', {usd: '10'}, f.deps), e => e.status === 409 && /different wallet than the Cat's holder/.test(e.message) && !e.message.includes('0x' + 'c'.repeat(40)));
  const g = fixture(t, {wallet: null}); g.deps.rpc = f.deps.rpc; g.deps.sendCheck = f.deps.sendCheck; await connected(g);
  await assert.rejects(orbioCredit('7', {usd: '10'}, g.deps), /signs in with email, not a wallet/);
  assert.equal(reads, 0);
  await assert.rejects(orbioCredit('8', {usd: '10'}, fixture(t).deps), /no Orbio connection/);
});

const W = n => BigInt(n).toString(16).padStart(64, '0');
function creditChain(f, {allowance = 3_000_000n, creditOut = 19_047_671n, usdgSpent = 10_000_000n, verdict = 'UNKNOWN'} = {}) {
  f.state.wallet = HOLDER; const seen = [];
  f.deps.sendCheck = async (from, to) => { seen.push(['send', from, to]); return {verdict, why: verdict === 'BLOCKED' ? 'Looks like a payee this wallet paid.' : 'never paid', poisonedHistory: []}; };
  f.deps.listed = () => null;
  f.deps.rpc = async calls => calls.map(([m, [p]]) => { seen.push([m, p?.to, p?.data?.slice(0, 10)]);
    if (m === 'eth_chainId') return '0x1237';
    if (p.data === '0x2f779805') return '0x' + W(64);
    if (p.data.startsWith('0x70a08231')) return '0x' + W(20_000_000);
    if (p.data.startsWith('0xdd62ed3e')) return '0x' + W(allowance);
    if (p.data.startsWith('0x578850c3')) return '0x' + [creditOut, usdgSpent, 0, 2, usdgSpent < 10_000_000n ? 1 : 0, 18_094_775, 952_384].map(W).join('');
    return null; });
  return seen;
}
test('CREDIT: send check first, an exact approval, buyAndActivate to the same wallet, never signed or sent', async t => {
  const f = fixture(t), seen = creditChain(f); await connected(f);
  const p = await orbioCredit('7', {usd: '10'}, f.deps);
  assert.deepEqual(seen[0], ['send', HOLDER, EXCHANGE]);
  assert.equal(p.holder, HOLDER); assert.equal(p.beneficiary, HOLDER); assert.deepEqual(p.contracts, {exchange: EXCHANGE, credit: CREDIT, usdg: USDG});
  assert.equal(p.execution, false); assert.equal(p.signed, false); assert.equal(p.broadcast, false); assert.equal(p.custody, false);
  assert.deepEqual(p.transactions.map(x => [x.to, x.data.slice(0, 10), x.from, x.chainId, x.value]), [[USDG, '0x095ea7b3', HOLDER, 4663, '0x0'], [USDG, '0x095ea7b3', HOLDER, 4663, '0x0'], [EXCHANGE, '0x6ebadb6e', HOLDER, 4663, '0x0']]);
  assert.equal(p.transactions[0].data, '0x095ea7b3' + EXCHANGE.slice(2).padStart(64, '0') + W(0)); // the earlier allowance is reset first
  assert.equal(p.transactions[1].data, '0x095ea7b3' + EXCHANGE.slice(2).padStart(64, '0') + W(10_000_000)); // then exactly the amount
  const min = 19_047_671n * 9900n / 10000n;
  assert.equal(p.transactions[2].data, '0x6ebadb6e' + W(10_000_000) + W(min) + HOLDER.slice(2).padStart(64, '0') + W(32));
  assert.equal(p.quote.minCreditOutAtoms, String(min)); assert.equal(p.quote.creditedAtoms, '18094775'); assert.equal(p.quote.partial, false); assert.equal(p.quote.stop, 'BudgetSpent');
  assert.ok(!/discount|save|return|yield|earn/i.test(JSON.stringify(p)));
  const q = fixture(t); creditChain(q, {allowance: 50_000_000n, usdgSpent: 4_000_000n, creditOut: 7_000_000n}); await connected(q);
  const part = await orbioCredit('7', {usd: '10', slippageBps: '50'}, q.deps);
  assert.equal(part.transactions.length, 1); assert.equal(part.quote.partial, true); assert.equal(part.quote.stop, 'LiquidityExhausted'); assert.equal(part.quote.slippageBps, 50);
  await assert.rejects(orbioCredit('7', {usd: '0.5'}, q.deps), /at least 1/);
  await assert.rejects(orbioCredit('7', {usd: '10', slippageBps: '900'}, q.deps), /slippageBps/);
});

test('CREDIT: a BLOCKED send check or a listed contract builds nothing', async t => {
  const f = fixture(t), seen = creditChain(f, {verdict: 'BLOCKED'}); await connected(f);
  await assert.rejects(orbioCredit('7', {usd: '10'}, f.deps), /Send check BLOCKED/);
  assert.ok(!seen.some(x => x[0] === 'eth_call'));
  f.deps.listed = a => a === EXCHANGE ? {kind: 'look-alike'} : null;
  await assert.rejects(orbioCredit('7', {usd: '10'}, f.deps), /blocklist/);
  f.deps.listed = () => null; f.deps.sendCheck = async () => { throw Error('rpc down'); };
  await assert.rejects(orbioCredit('7', {usd: '10'}, f.deps), e => e.status === 503 && /send check could not read/.test(e.message));
});

test('Rule G still holds: after a sale, ask, tool and CREDIT all refuse, the grant is revoked and nothing is spent', async t => {
  const f = fixture(t); creditChain(f); await connected(f);
  f.state.owner = OTHER; f.state.fingerprint = FP2; f.state.epoch = '4';
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: {query: 'x'}}, f.deps, {runtime: true}), e => e.status === 401 && /Control of the Cat changed/.test(e.message));
  assert.ok(f.state.calls.some(x => x.url === ORBIO.revoke));
  assert.equal(f.db.prepare('SELECT count(*) n FROM njc_orbio_grants').get().n, 0);
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /no Orbio connection/);
  await assert.rejects(orbioCredit('7', {usd: '10'}, f.deps), /no Orbio connection/);
  // the seller's old ask signature does not reach the buyer's Cat either
  const at = f.now - 5;
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: {}, at, signature: f.sign(HOLDER, askMessage({cat: '7', holder: HOLDER, at}))}, f.deps), e => e.status === 401);
  assert.equal(spent(f).length, 0); assert.equal(rows(f).length, 0);
});

test('degrade: Orbio down, busy, over the cap or out of balance gives a plain message, never the provider\'s text', async t => {
  const f = fixture(t); await connected(f);
  const ask = () => orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  f.state.chat.status = 500;
  await assert.rejects(ask(), e => e.status === 503 && e.degraded && /Orbio is unavailable/.test(e.message) && !/kaboom|orbio_at_/.test(e.message));
  f.state.chat.status = 503; await assert.rejects(ask(), e => e.charged === 0 && /nothing was charged/.test(e.message));
  f.state.chat.status = 429; await assert.rejects(ask(), e => e.status === 429 && /busy/.test(e.message));
  f.state.chat.status = 402; f.state.chat.error = {code: 'insufficient_budget', message: 'quote 0.5 above max_cost'};
  await assert.rejects(ask(), e => e.status === 402 && /cost more than its cap/.test(e.message) && e.orbioCode === 'insufficient_budget' && !/quote 0\.5/.test(e.message));
  f.state.chat.error = {code: 'insufficient_quota', message: 'empty'}; await assert.rejects(ask(), /balance cannot cover/);
  f.state.chat.status = 400; f.state.chat.error = {code: 'invalid_request', param: 'max_cost', message: 'unknown field'};
  await assert.rejects(ask(), e => e.status === 502 && /did not accept the call's max_cost/.test(e.message));
  assert.deepEqual(rows(f).map(r => [r.ok, r.cost]), [[0, null], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]]);
  // an empty balance (read from /key) refuses before the call
  f.state.chat = {status: 200, echo: false}; f.state.key.available = '0'; f.state.clock += 61 * 1000;
  const before = spent(f).length;
  await assert.rejects(ask(), e => e.status === 402 && /balance cannot cover/.test(e.message)); assert.equal(spent(f).length, before);
  // the price list down on a cold start: nothing is called
  const g = fixture(t); g.state.models = false; await connected(g);
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, g.deps, {runtime: true}), e => e.status === 503 && /price list could not be read/.test(e.message));
  assert.equal(spent(g).length, 0);
});

test('no route ever returns or throws a token or the app secret', async t => {
  const f = fixture(t); f.state.chat.echo = false; creditChain(f); const out = [];
  const grab = async p => { try { out.push(JSON.stringify(await p)); } catch (e) { out.push(e.message, JSON.stringify(e)); } };
  await grab(orbioStatus('7', f.deps)); await connected(f).then(r => out.push(JSON.stringify(r)));
  await grab(orbioStatus('7', f.deps)); await grab(orbioBudgetText('7', {}, f.deps)); await grab(setBudget(f, {daily: '2'}));
  await grab(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}));
  await grab(orbioTool('7', {name: 'web.search', arguments: {query: 'x'}}, f.deps, {runtime: true}));
  await grab(orbioCredit('7', {usd: '10'}, f.deps)); await grab(orbioAsk('7', {messages: []}, f.deps));
  f.state.chat.status = 500; await grab(orbioAsk('7', {messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}));
  f.state.refresh = {status: 400, error: 'invalid_grant'}; f.state.clock += 3700 * 1000;
  await grab(orbioTool('7', {name: 'web.search', arguments: {query: 'x'}}, f.deps, {runtime: true}));
  await grab(spendLedger(f.deps.db, '7'));
  assert.ok(out.length >= 12);
  for (const o of out) assert.ok(!/orbio_at_|orbio_rt_|shh|Basic /.test(o), o.slice(0, 200));
});

test('the public status shows the budget, the tools and the last balance, and never calls Orbio itself', async t => {
  const f = fixture(t);
  const before = await orbioStatus('7', f.deps);
  assert.equal(before.connected, false); assert.equal(before.budget.source, 'default'); assert.deepEqual(before.tools, Object.keys(ORBIO_TOOLS));
  assert.match(before.calls.credit, /\/cat\/7\/orbio\/credit\?usd=/); assert.equal(before.balance, undefined);
  await connected(f); f.state.calls.length = 0;
  const s = await orbioStatus('7', f.deps);
  assert.equal(f.state.calls.length, 0);
  assert.equal(s.connected, true); assert.equal(s.balance.available, '5.00'); assert.equal(s.balance.appFeeBps, 1000);
  assert.equal(s.ask.sign, askMessage({cat: '7', holder: HOLDER, at: f.now}));
  assert.ok(!JSON.stringify(s).includes('0x' + 'c'.repeat(40))); // the holder's Orbio wallet stays private
  f.state.clock += 3700 * 1000; f.state.calls.length = 0; await orbioStatus('7', f.deps);
  assert.equal(f.state.calls.length, 0); // an expired session is not renewed by a public read
});

const HOUSE = HOUSE_HOLDERS[0];
const reply = (extra = {}) => ({text: 'Your JazzCat #7, drawn back by JazzCat #1.', platforms: ['twitter'], reply_to: '2126116520992371005', media: ['https://v3.fal.media/files/cat.png'], ...extra});

test('holder social: a holder\'s plain connect never asks for the social scope, and the City runtime never posts for a holder\'s Cat', async t => {
  const f = fixture(t), c = await orbioConnect('7', {at: f.now - 10, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at: f.now - 10}))}, f.deps);
  assert.equal(new URL(c.authorizeUrl).searchParams.get('scope'), SCOPE); assert.ok(!SCOPE.includes('social'));
  await finish({code: 'c', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  for (const name of Object.keys(HOUSE_SOCIAL_TOOLS))
    await assert.rejects(orbioTool('7', {name, arguments: name === 'social.post' ? reply() : {}}, f.deps, {runtime: true}), e => e.status === 403 && /never posts for a holder's Cat/.test(e.message));
  assert.equal(spent(f).length, 0); assert.equal(rows(f).length, 0);
  assert.deepEqual((await orbioStatus('7', f.deps)).tools, Object.keys(ORBIO_TOOLS));
});

test('house social: a house Cat asks for social too; a connection made without it refuses before Orbio is called', async t => {
  const f = fixture(t); f.state.owner = HOUSE;
  const {c} = await connected(f, HOUSE);
  assert.equal(new URL(c.authorizeUrl).searchParams.get('scope'), SCOPE + ' social');
  await assert.rejects(orbioTool('7', {name: 'social.accounts', arguments: {}}, f.deps, {runtime: true}), e => e.status === 409 && /without the social scope/.test(e.message));
  assert.equal(spent(f).length, 0);
  assert.deepEqual((await orbioStatus('7', f.deps)).tools, [...Object.keys(ORBIO_TOOLS), 'social.accounts', 'social.post']);
});

test('house social: replies only, to a named X post, no link, quote, poll or thread; capped at 0.05 CREDIT', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social'; await connected(f, HOUSE);
  const bad = [
    [reply({reply_to: undefined}), /only replies/], [reply({reply_to: 'https://evil.example/status/1'}), /only replies/],
    [reply({platforms: ['twitter', 'instagram']}), /X only/], [reply({platforms: ['linkedin']}), /X only/],
    [reply({quote: '1'}), /quote is not allowed/], [reply({poll: {options: ['a', 'b']}}), /poll is not allowed/], [reply({thread: ['more']}), /thread is not allowed/],
    [reply({allow_links: true}), /allow_links is not allowed/], [reply({text: 'mint at newjazzcity.pages.dev'}), /never posts a link/],
    [reply({text: 'see https://x.com/a'}), /never posts a link/],
    [reply({text: 'art at example.uk'}), /never posts a link/], [reply({text: 'gm example.art'}), /never posts a link/], [reply({text: 'sub.domain.co.jp yo'}), /never posts a link/], [reply({text: 'x'.repeat(281)}), /1-280/], [reply({text: ' '}), /1-280/],
    [reply({media: ['javascript:alert(1)']}), /media is up to 4/], [reply({media: Array(5).fill('https://a.b/c.png')}), /media is up to 4/],
    [reply({media: [{url: 'https://v3.fal.media/files/a.mp4', type: 'video'}, {url: 'https://v3.fal.media/files/b.mp4', type: 'video'}]}), /one video/],
    [reply({media: [{url: 'https://v3.fal.media/files/a.mp4', type: 'video'}, 'https://v3.fal.media/files/cat.png']}), /one video/],
    [reply({media: [{url: 'http://v3.fal.media/files/a.mp4', type: 'video'}]}), /one video/], [reply({media: [{url: 'data:video/mp4;base64,AAAA', type: 'video'}]}), /one video/],
    [reply({media: [{url: 'https://v3.fal.media/files/a.mp4', type: 'video', extra: 1}]}), /one video/], [reply({media: [{url: 'https://v3.fal.media/files/a.mp4', type: 'gif'}]}), /one video/]];
  for (const [args, why] of bad) await assert.rejects(orbioTool('7', {name: 'social.post', arguments: args}, f.deps, {runtime: true}), why);
  assert.equal(spent(f).length, 0); assert.equal(rows(f).length, 0);
  for (const text of ['Your JazzCat #7, drawn back by JazzCat #1. 0.05 of a vibe, e.g. this.', 'gm @catfan: $JAZZ city art']) {
    assert.equal((await orbioTool('7', {name: 'social.post', arguments: reply({text})}, f.deps, {runtime: true})).tool, 'social.post');
    f.state.clock += 301 * 1000; } // one @JAZZCAT1_NFA clock: posts >= 5 min apart
  const v = await orbioTool('7', {name: 'social.post', arguments: reply({media: [{url: 'https://v3.fal.media/files/a.mp4', type: 'video'}]})}, f.deps, {runtime: true});
  assert.equal(v.tool, 'social.post'); assert.deepEqual(spent(f).at(-1).body.media, [{url: 'https://v3.fal.media/files/a.mp4', type: 'video'}]);
  f.state.clock += 301 * 1000;
  const r = await orbioTool('7', {name: 'social.post', arguments: reply()}, f.deps, {runtime: true});
  assert.equal(r.tool, 'social.post');
  const sent = spent(f).at(-1); assert.equal(sent.url, ORBIO.gateway + '/tools/social.post');
  assert.equal(sent.body.reply_to, '2126116520992371005'); assert.deepEqual(sent.body.platforms, ['twitter']); assert.ok(Number(sent.body.max_cost) <= 0.05);
  assert.equal((await orbioTool('7', {name: 'social.accounts', arguments: {}}, f.deps, {runtime: true})).tool, 'social.accounts');
});

// House Cat #1 quotes (laptop/KB 11-27): only Cat #1, a quote or a reply (never both), paced 20 a day and 10 minutes apart,
// never the same post twice; a failed Orbio call gives its slot back.
test('house quotes: Cat #1 may quote a post, paced 20 in 24 hours and 10 minutes apart, never the same post twice', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps); // the pacing, not the budget, is under test
  const quote = (id, extra = {}) => ({text: 'Agents paying agents, live on Robinhood Chain.', platforms: ['twitter'], quote: id, ...extra});
  for (const [args, why] of [[quote('2126116520992371005', {reply_to: '2126116520992371005'}), /reply_to is not allowed/], [quote('https://evil.example/status/1'), /quote is the id/],
    [quote('2126116520992371005', {text: 'gm @JAZZCATSOL'}), /not ours any more/], [quote('2126116520992371005', {poll: {options: ['a', 'b']}}), /poll is not allowed/],
    [quote('2126116520992371005', {platforms: ['twitter', 'linkedin']}), /X only/]])
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: args}, f.deps, {runtime: true}), why);
  assert.equal(spent(f).length, 0);
  const r = await orbioTool('1', {name: 'social.post', arguments: quote('https://x.com/someone/status/2126116520992371005')}, f.deps, {runtime: true});
  assert.equal(r.tool, 'social.post'); assert.equal(spent(f).at(-1).body.quote, 'https://x.com/someone/status/2126116520992371005');
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992371006')}, f.deps, {runtime: true}), e => e.status === 429 && /10 minutes apart/.test(e.message));
  f.state.clock += 601 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992371005')}, f.deps, {runtime: true}), e => e.status === 409 && /already quoted/.test(e.message));
  // Orbio's refusal (4xx) gives the slot back: the next quote may go at once
  f.state.tool.status = 400; f.state.tool.body = {error: {code: 'BAD', message: 'refused'}};
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992371007')}, f.deps, {runtime: true}));
  f.state.tool.status = 200; f.state.tool.body = null;
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992371007')}, f.deps, {runtime: true})).tool, 'social.post');
  for (let i = 0; i < 23; i++) { f.state.clock += 601 * 1000; await orbioTool('1', {name: 'social.post', arguments: quote('21261165209923720' + String(i).padStart(2, '0'))}, f.deps, {runtime: true}); }
  f.state.clock += 601 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992373000')}, f.deps, {runtime: true}), e => e.status === 429 && /25 quotes and URL posts in 24 hours/.test(e.message));
  f.state.clock += 86400 * 1000;
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992373000')}, f.deps, {runtime: true})).tool, 'social.post');
  // Codex #220: a bad max_cost refuses before any slot is taken; a post Orbio published keeps its slot even if our bookkeeping fails
  f.state.clock += 86400 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374000'), max_cost: 'abc'}, f.deps, {runtime: true}), /max_cost/);
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374000')}, f.deps, {runtime: true})).tool, 'social.post');
  f.state.clock += 601 * 1000;
  const db = f.deps.db, realPrepare = db.prepare.bind(db);
  db.prepare = q => /^UPDATE njc_orbio_spend SET ok/.test(q) ? {bind: () => ({run: async () => { throw Error('d1 down'); }})} : realPrepare(q);
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374001')}, f.deps, {runtime: true}), /d1 down/);
  db.prepare = realPrepare;
  assert.equal(spent(f).at(-1).body.quote, '2126116520992374001', 'Orbio published it');
  f.state.clock += 601 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374001')}, f.deps, {runtime: true}), /already quoted/, 'published, so never again');
  // Codex #220: a lost answer (network) or a 5xx may hide a published post, so the slot stays
  for (const [k, v] of [['throws', true], ['status', 503]]) {
    f.state.clock += 601 * 1000; const qid = k === 'throws' ? '2126116520992374002' : '2126116520992374003';
    f.state.tool[k] = v;
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote(qid)}, f.deps, {runtime: true}));
    f.state.tool.throws = false; f.state.tool.status = 200; f.state.clock += 601 * 1000;
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote(qid)}, f.deps, {runtime: true}), /already quoted/, `${k}: uncertain, so the slot stays`);
  }
  // a quote X refused (Orbio: 200, status failed, no post id) gives its slot back, so the post isn't marked as quoted
  f.state.clock += 601 * 1000;
  f.state.tool.body = {id: 'call_q', tool: 'social.post', status: 'completed', result: {post_id: 'p1', status: 'failed', platforms: [{platform: 'twitter', status: 'failed',
    errorCategory: 'platform_rejected', errorMessage: 'X (Twitter) blocked this quote-repost. X only allows quoting your own posts or posts where you are mentioned or part of the conversation thread.'}]}};
  const refused = await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374100')}, f.deps, {runtime: true});
  assert.equal(refused.result.status, 'failed'); assert.match(refused.result.platforms[0].errorMessage, /only allows quoting/);
  f.state.tool.body = null;
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992374100')}, f.deps, {runtime: true})).tool, 'social.post',
    'not marked as quoted, and no 10-minute wait: nothing went out');
  // the cold-touch URL post (laptop 11-27): one x.com status link + an @mention of that author and no one else, no other link or media.
  // Any other own post is a plain own post now (KB 7:2x 11-30; its own test below), so only these are refused here:
  f.state.clock += 86400 * 1000;
  const own = (text, extra = {}) => ({text, platforms: ['twitter'], ...extra});
  const U = 'https://x.com/HorizonPulseAPI/status/2124564152534372835';
  for (const [args, why] of [[own(`@HorizonPulseAPI see newjazzcity.pages.dev ${U}`), /Put links at the end/], [own(`look ${U}?s=20 @HorizonPulseAPI`), /Put links at the end/],
    [own(`@HorizonPulseAPI ${U}`, {poll: {options: ['a', 'b']}}), /own post is text and media/], [own(`@JAZZCATSOL ${U}`), /not ours any more/]])
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: args}, f.deps, {runtime: true}), why);
  assert.equal(spent(f).filter(c => /status\/2124564152534372835/.test(c.body?.text || '')).length, 0, 'nothing refused reached Orbio');
  const urlPost = await orbioTool('1', {name: 'social.post', arguments: own(`@horizonpulseapi a store would want both answers. ${U}`)}, f.deps, {runtime: true});
  assert.equal(urlPost.tool, 'social.post'); assert.equal(spent(f).at(-1).body.allow_links, true, 'X\'s link rate, set by the worker');
  assert.ok(Number(spent(f).at(-1).body.max_cost) > 0.2 && Number(spent(f).at(-1).body.max_cost) <= 0.3);
  f.state.clock += 601 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2124564152534372835')}, f.deps, {runtime: true}), /already quoted that post/, 'one touch per post, quote or URL');
  // other house Cats still only reply, with no own posts
  // replies stay as they were for Cat #1, and other house Cats still only reply
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: reply()}, f.deps, {runtime: true})).tool, 'social.post');
});

test('media.video: any Cat may make a video, capped at 2.60 CREDIT a call (a caller\'s max_cost caps it lower), with data URL references up to 1.5 MB', async t => {
  const f = fixture(t); await connected(f); f.state.tool.header = '1.690000';
  await setBudget(f, {daily: 10, monthly: 50, perCall: 5});
  const png = 'data:image/jpeg;base64,' + 'A'.repeat(40000);
  const r = await orbioTool('7', {name: 'media.video', arguments: {prompt: 'the cat from @Image1 plays a slow blues', duration: 5, resolution: '720p', quality: 'fast', images: [png]}, max_cost: '1.75'}, f.deps, {runtime: true});
  assert.equal(r.tool, 'media.video'); const sent = spent(f).at(-1);
  assert.equal(sent.url, ORBIO.gateway + '/tools/media.video'); assert.equal(Number(sent.body.max_cost), 1.75); assert.equal(sent.body.images[0], png);
  await orbioTool('7', {name: 'media.video', arguments: {prompt: 'x'}}, f.deps, {runtime: true});
  assert.equal(Number(spent(f).at(-1).body.max_cost), 2.6);
  assert.equal(ORBIO_TOOLS['media.video'], 2_600_000);
  await assert.rejects(orbioTool('7', {name: 'media.video', arguments: {prompt: 'x', images: ['data:image/png;base64,' + 'A'.repeat(1600000)]}}, f.deps, {runtime: true}), /bytes/);
});

test('media.image takes reference images as data URLs up to 1.5 MB; other tools stay at 32 KB', async t => {
  const f = fixture(t); await connected(f);
  const png = 'data:image/png;base64,' + 'A'.repeat(200000);
  assert.equal((await orbioTool('7', {name: 'media.image', arguments: {prompt: 'the cat, as a poster', images: [png]}}, f.deps, {runtime: true})).tool, 'media.image');
  await assert.rejects(orbioTool('7', {name: 'media.image', arguments: {prompt: 'x', images: ['data:image/png;base64,' + 'A'.repeat(1600000)]}}, f.deps, {runtime: true}), /bytes/);
  await assert.rejects(orbioTool('7', {name: 'web.scrape', arguments: {url: png}}, f.deps, {runtime: true}), /bytes/);
});

test('reconnect: the same Orbio account (same sub or same wallet) replaces the session without revoking it; any other account\'s is revoked', async t => {
  const f = fixture(t); await connected(f);
  const revokes = () => f.state.calls.filter(x => x.url === ORBIO.revoke).length;
  await connected(f); assert.equal(revokes(), 0);
  assert.deepEqual(await unseal(f.db.prepare('SELECT sealed FROM njc_orbio_grants WHERE cat=7').get().sealed, KEY), {access: 'orbio_at_2', refresh: 'orbio_rt_2'});
  assert.equal((await orbioTool('7', {name: 'chain.read', arguments: {}}, f.deps, {runtime: true})).tool, 'chain.read');
  f.state.sub = 'u2'; f.state.wallet = '0x' + 'D'.repeat(40); await connected(f); assert.equal(revokes(), 1); // another wallet account
  assert.equal(f.state.calls.filter(x => x.url === ORBIO.revoke).at(-1).body.token, 'orbio_rt_2');
  f.state.sub = 'u3'; f.state.wallet = null; await connected(f); assert.equal(revokes(), 2);            // another (email) account
  await connected(f); assert.equal(revokes(), 2);                                                       // the same email account
  f.state.sub = 'u4'; await connected(f); assert.equal(revokes(), 3);                                   // a different email account
  assert.equal(f.db.prepare('SELECT sub FROM njc_orbio_grants WHERE cat=7').get().sub, 'u4');
});

test('reconnect: a grant table from before sub gets the column at the next sign-in, and the old grant keeps working until then', async t => {
  const f = fixture(t);
  f.db.exec(`CREATE TABLE njc_orbio_grants(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, wallet TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`);
  await connected(f);
  assert.ok(f.db.prepare('PRAGMA table_info(njc_orbio_grants)').all().some(c => c.name === 'sub'));
  assert.equal((await orbioTool('7', {name: 'chain.read', arguments: {}}, f.deps, {runtime: true})).tool, 'chain.read');
  await connected(f); assert.equal(f.state.calls.filter(x => x.url === ORBIO.revoke).length, 0);
});

test('reconnect: production today, a grant in a table without sub, same Orbio wallet: no revoke, and sub is saved', async t => {
  const f = fixture(t);
  f.db.exec(`CREATE TABLE njc_orbio_grants(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, wallet TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`);
  f.db.prepare('INSERT INTO njc_orbio_grants VALUES (7,?,?,?,?,?,?,?,0,?)').run(HOLDER, FP1.toLowerCase(), '3', ('0x' + 'C'.repeat(40)).toLowerCase(), SCOPE,
    await seal({access: 'old_at', refresh: 'old_rt'}, KEY), f.now + 3000, f.now - 100);
  assert.equal((await orbioTool('7', {name: 'chain.read', arguments: {}}, f.deps, {runtime: true})).tool, 'chain.read'); // the old grant works before the column exists
  await connected(f);
  assert.equal(f.state.calls.filter(x => x.url === ORBIO.revoke).length, 0);
  assert.equal(f.db.prepare('SELECT sub FROM njc_orbio_grants WHERE cat=7').get().sub, 'u1');
});

// A holder's Cat on the holder's own accounts: opt in at connect, then one signature per exact post.
async function connectedSocial(f) {
  const at = f.now - 10, sign = f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at, social: true}));
  const c = await orbioConnect('7', {at, signature: sign, social: true}, f.deps);
  f.state.scope = new URL(c.authorizeUrl).searchParams.get('scope');
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  return c;
}
const post = (extra = {}) => ({text: 'JazzCat #7 played its set tonight.', platforms: ['twitter', 'linkedin'], media: ['https://v3.fal.media/files/cat.png'], ...extra});
const signedPost = async (f, args, {at = sec(f) - 5, who = HOLDER} = {}) => ({name: 'social.post', arguments: args, at,
  signature: f.sign(who, postMessage({cat: '7', holder: HOLDER, at, digest: await postDigest(args)}))});

test('holder social: the holder opts in by signing the social connect text; a plain signature cannot ask for social', async t => {
  const f = fixture(t), s0 = await orbioStatus('7', f.deps);
  assert.equal(s0.connectWithSocial.sign, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at: f.now, social: true}));
  assert.match(s0.connectWithSocial.sign, /post to the social accounts I connect on Orbio, each post only when I sign that post/);
  assert.notEqual(s0.connect.sign, s0.connectWithSocial.sign);
  const at = f.now - 10, plain = f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at}));
  await assert.rejects(orbioConnect('7', {at, signature: plain, social: true}, f.deps), /social connect text/);
  const socialSig = f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at, social: true}));
  await assert.rejects(orbioConnect('7', {at, signature: socialSig}, f.deps), /not the Cat's current holder/);
  const c = await connectedSocial(f);
  assert.equal(new URL(c.authorizeUrl).searchParams.get('scope'), SCOPE + ' social');
  const s1 = await orbioStatus('7', f.deps);
  assert.equal(s1.scope, SCOPE + ' social'); assert.equal(s1.connectWithSocial, undefined);
  assert.deepEqual(s1.tools, [...Object.keys(ORBIO_TOOLS), 'social.accounts', 'social.post']);
  // a holder connected the plain way is offered the social text, to sign in again with the same account
  const g = fixture(t); await connected(g);
  const s2 = await orbioStatus('7', g.deps);
  assert.match(s2.connectWithSocial.how, /again with the same account/); assert.deepEqual(s2.tools, Object.keys(ORBIO_TOOLS));
  // a house Cat signs the plain text and is never offered the holder line
  const h = fixture(t); h.state.owner = HOUSE_HOLDERS[0];
  assert.equal((await orbioStatus('7', h.deps)).connectWithSocial, undefined);
});

test('holder social: a post runs only with the holder\'s signature over that exact post, once; the refusal hands back the text', async t => {
  const f = fixture(t); await connectedSocial(f);
  const args = post();
  // no signature (or the ask text's): told exactly what to sign, nothing reaches Orbio
  const e1 = await orbioTool('7', {name: 'social.post', arguments: args}, f.deps).catch(e => e);
  assert.equal(e1.status, 401); assert.equal(e1.digest, await postDigest(args));
  assert.equal(e1.sign, postMessage({cat: '7', holder: HOLDER, at: f.now, digest: e1.digest})); assert.ok(e1.message.endsWith(e1.sign));
  await assert.rejects(orbioTool('7', {name: 'social.post', arguments: args, ...asHolder(f)}, f.deps), e => e.status === 401);
  // signed for other arguments (tampered text), or by someone else: refused
  await assert.rejects(orbioTool('7', {...(await signedPost(f, post({text: 'something else'}))), arguments: args}, f.deps), e => e.status === 401);
  await assert.rejects(orbioTool('7', await signedPost(f, args, {who: OTHER}), f.deps), e => e.status === 401);
  // too old
  await assert.rejects(orbioTool('7', await signedPost(f, args, {at: sec(f) - 601}), f.deps), e => e.status === 401);
  assert.equal(spent(f).length, 0);
  // the key order of the arguments does not change what was signed
  const req = await signedPost(f, args);
  const ok = await orbioTool('7', {...req, arguments: {media: args.media, platforms: args.platforms, text: args.text}}, f.deps);
  assert.equal(ok.tool, 'social.post'); assert.equal(spent(f).length, 1);
  const body = spent(f).at(-1).body;
  assert.deepEqual(Object.keys(body).sort(), ['max_cost', 'media', 'platforms', 'text']); assert.equal(body.allow_links, undefined);
  assert.equal(body.max_cost, '0.227272'); // the holder's $0.25 per call less the 10% fee, under the 0.25 post cap
  assert.equal(rows(f).at(-1).via, 'holder');
  // the same signed post again: refused, still one post
  await assert.rejects(orbioTool('7', req, f.deps), e => e.status === 409 && /already used/.test(e.message));
  assert.equal(spent(f).length, 1);
  // social.accounts takes the ordinary ask signature
  await orbioTool('7', {name: 'social.accounts', arguments: {}, ...asHolder(f)}, f.deps);
  assert.equal(spent(f).length, 2);
  // the runtime: never, for either tool
  for (const name of Object.keys(HOLDER_SOCIAL_TOOLS))
    await assert.rejects(orbioTool('7', {name, arguments: name === 'social.post' ? args : {}}, f.deps, {runtime: true}), e => e.status === 403);
  await assert.rejects(orbioTool('7', {...(await signedPost(f, args, {at: sec(f) - 4})), }, f.deps, {runtime: 'talk'}), e => e.status === 403);
  assert.equal(spent(f).length, 2);
});

test('holder social: what a holder\'s Cat may post: no link anywhere, no allow_links, named platforms, short thread', async t => {
  const f = fixture(t); await connectedSocial(f); f.state.tool.header = '0.018700';
  const bad = [
    [post({allow_links: true}), /allow_links is not allowed/], [post({text: 'see jazz.example'}), /never posts a link/],
    [post({thread: ['more', 'https://x.example/a']}), /never posts a link/], [post({poll: {options: ['yes', 'go to evil.example']}}), /never posts a link/],
    [post({thread: ['1', '2', '3', '4', '5']}), /up to 4/], [post({platforms: []}), /platforms/], [post({platforms: ['twitter', 'twitter']}), /platforms/],
    [post({platforms: ['Twitter']}), /platforms/], [post({text: ''}), /1-3000/], [post({reply_to: 'https://evil.example/status/1'}), /reply_to/],
    [post({poll: {options: ['only one']}}), /poll/], [post({media: ['http://plain.example/a.png']}), /media/], [post({media: [{url: 'https://a.example/v', type: 'audio'}]}), /media/],
  ];
  for (const [args, re] of bad) await assert.rejects(orbioTool('7', await signedPost(f, args), f.deps), e => e.status === 400 && re.test(e.message), JSON.stringify(args));
  assert.equal(spent(f).length, 0);
  // a reply, a quote, a short thread and a poll are fine
  for (const args of [post({reply_to: '2126116520992371005'}), post({quote: '2126116520992371005', media: undefined}), post({thread: ['and then', 'the end']}),
    post({media: undefined, platforms: ['twitter'], poll: {options: ['bebop', 'hard bop'], duration_minutes: 60}}), post({media: [{url: 'https://a.example/v', type: 'video'}]})])
    await orbioTool('7', await signedPost(f, JSON.parse(JSON.stringify(args))), f.deps);
  assert.equal(spent(f).length, 5);
});

test('holder social: a connection made without the social scope refuses a signed post before Orbio is called', async t => {
  const f = fixture(t); await connected(f);
  await assert.rejects(orbioTool('7', await signedPost(f, post()), f.deps), e => e.status === 409 && /connectWithSocial/.test(e.message));
  assert.equal(spent(f).length, 0);
});

test('holder social: a signed post is spent once even when an expired token makes the call go out twice', async t => {
  const f = fixture(t); await connectedSocial(f);
  let first = true; const orig = f.deps.fetcher;
  f.deps.fetcher = async (url, init) => { if (first && String(url).startsWith(ORBIO.gateway + '/tools/')) { first = false; f.state.calls.push({url: String(url), body: JSON.parse(init.body)}); return new Response('{}', {status: 401}); } return orig(url, init); };
  const r = await orbioTool('7', await signedPost(f, post()), f.deps);
  assert.equal(r.tool, 'social.post'); assert.equal(spent(f).length, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM njc_orbio_posts').get().n, 1);
});

test('holder social: a plain connect never saves social, even if the sign-in URL was changed to ask for it (Codex #195)', async t => {
  const f = fixture(t); f.state.scope = SCOPE + ' social'; // Orbio grants what the edited URL asked for
  await connected(f);
  const g = f.db.prepare('SELECT scope FROM njc_orbio_grants WHERE cat=7').get();
  assert.equal(g.scope, SCOPE);
  await assert.rejects(orbioTool('7', {name: 'social.accounts', arguments: {}, ...asHolder(f)}, f.deps), e => e.status === 409);
  await assert.rejects(orbioTool('7', await signedPost(f, post()), f.deps), e => e.status === 409);
  assert.deepEqual((await orbioStatus('7', f.deps)).tools, Object.keys(ORBIO_TOOLS));
  assert.equal(spent(f).length, 0);
  // and the social opt-in keeps exactly what Orbio granted of what it asked
  const h = fixture(t), at = h.now - 10;
  const c = await orbioConnect('7', {at, social: true, signature: h.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at, social: true}))}, h.deps);
  h.state.scope = SCOPE; // Orbio granted less than was asked
  await finish({code: 'c', state: new URL(c.authorizeUrl).searchParams.get('state')}, h.deps);
  assert.equal(h.db.prepare('SELECT scope FROM njc_orbio_grants WHERE cat=7').get().scope, SCOPE);
});

test('holder social: a sign-in started before the scope column existed still completes, asking only scopeFor(holder)', async t => {
  const f = fixture(t);
  f.db.exec(`CREATE TABLE njc_orbio_states(state TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, verifier TEXT NOT NULL, exp INTEGER NOT NULL)`);
  f.db.prepare('INSERT INTO njc_orbio_states VALUES (?,?,?,?,?,?,?)').run('old-state', 7, HOLDER, FP1, '3', 'v'.repeat(64), f.now + 300);
  f.state.scope = SCOPE + ' social';
  await finish({code: 'c', state: 'old-state'}, f.deps);
  assert.equal(f.db.prepare('SELECT scope FROM njc_orbio_grants WHERE cat=7').get().scope, SCOPE);
  // the next connect adds the column, and a social opt-in then saves social
  const c = await connectedSocial(f);
  assert.equal(f.db.prepare('SELECT scope FROM njc_orbio_grants WHERE cat=7').get().scope, SCOPE + ' social');
  assert.ok(c.authorizeUrl);
});

test('app fee: the rate Orbio reports is the rate counted, 0 on the app owner\'s own account; only a missing read counts 10%', async t => {
  // Orbio: "Your own account pays no fee through your own app" (fee_bps 0). JazzCat #1 runs on the app owner's account.
  const f = fixture(t); f.state.key.fee = 0; await connected(f);
  f.state.tool.header = '0.010000';
  const a = await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz'}}, f.deps, {runtime: true});
  assert.equal(a.spend.appFeeBps, 0); assert.equal(a.spend.cost, '0.01'); assert.equal(a.spend.charged, '0.01');
  assert.equal(spent(f).at(-1).body.max_cost, '0.050000'); // the tool's whole cap: no fee taken out of the room
  assert.equal(rows(f).at(-1).fee_bps, 0);
  assert.equal((await orbioStatus('7', f.deps)).budget.spent.today, '0.01');
  // an outside holder's account: Orbio reports the app's 10%, counted on top
  const g = fixture(t); await connected(g); g.state.tool.header = '0.010000';
  const b = await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz'}}, g.deps, {runtime: true});
  assert.equal(b.spend.appFeeBps, 1000); assert.equal(b.spend.charged, '0.011');
  // the rate could not be read (no fee_bps, or out of range): the registered 10% is counted, never less
  for (const fee of [null, -5, 20000]) {
    const h = fixture(t); h.state.key.fee = fee; await connected(h); h.state.tool.header = '0.010000';
    const c = await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz'}}, h.deps, {runtime: true});
    assert.equal(c.spend.appFeeBps, 1000, String(fee)); assert.equal(c.spend.charged, '0.011');
  }
  const k = fixture(t); k.state.key.status = 503; await connected(k); k.state.tool.header = '0.010000';
  const d = await orbioTool('7', {name: 'web.search', arguments: {query: 'jazz'}}, k.deps, {runtime: true});
  assert.equal(d.spend.appFeeBps, 1000);
});

const chats = f => f.state.calls.filter(c => c.url === ORBIO.gateway + '/chat/completions');
test('Orbio\'s own models get only the parameters they list (no max_cost: tg-4d\'s unsupported_parameter); the cap holds on our side', async t => {
  const f = fixture(t); await connected(f); f.state.chat.cost = 0.0001;
  const r = await orbioAsk('7', {model: 'orbio/own-flash', max_tokens: 500, max_cost: '0.01', messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  const sent = chats(f).at(-1).body;
  assert.deepEqual(Object.keys(sent).sort(), ['max_tokens', 'messages', 'model']); assert.equal(sent.max_tokens, 500);
  assert.equal(r.maxTokens, 500); assert.ok(Number(r.spend.maxCost) <= 0.01, 'the reservation stays inside the cap');
  // a cap too small for the asked tokens cuts max_tokens down, as for any model
  await orbioAsk('7', {model: 'orbio/own-flash', max_tokens: 4000, max_cost: '0.000300', messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  assert.ok(chats(f).at(-1).body.max_tokens < 4000 && chats(f).at(-1).body.max_tokens * 0.5 <= 300, 'max_tokens fits the cap');
  // other models keep Orbio's max_cost too
  await orbioAsk('7', {messages: [{role: 'user', content: 'hi'}], max_cost: '0.05'}, f.deps, {runtime: true});
  assert.ok('max_cost' in chats(f).at(-1).body);
});

test('a model with no token limit is refused before anything is reserved or called', async t => {
  const f = fixture(t); await connected(f); const before = chats(f).length;
  await assert.rejects(orbioAsk('7', {model: 'orbio/no-limit', messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), e => e.status === 400 && /no token limit/.test(e.message));
  assert.equal(chats(f).length, before); assert.equal(rows(f).length, 0);
});

test('a reply that went all to reasoning says so', async t => {
  const f = fixture(t); await connected(f);
  f.state.chat.reply = {content: '', usage: {cost: 0.0001, completion_tokens: 200, completion_tokens_details: {reasoning_tokens: 199}}};
  const r = await orbioAsk('7', {model: 'orbio/own-flash', max_tokens: 200, messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  assert.equal(r.answer, ''); assert.match(r.note, /199 of its 200 tokens reasoning/);
});

test('a call that cannot carry max_cost counts a token per byte of prompt, so dense text cannot push it past the cap (Codex #213)', async t => {
  const f = fixture(t); await connected(f);
  const dense = Array.from({length: 4000}, (_, i) => String.fromCharCode(33 + (i * 7919) % 94)).join(''); // high-entropy ASCII
  // at 0.13 micro-USD a token, 4,000 bytes is up to ~0.00053 USD of prompt: a 0.0004 cap leaves no room, so nothing runs
  await assert.rejects(orbioAsk('7', {model: 'orbio/own-flash', max_tokens: 100, max_cost: '0.0004', messages: [{role: 'user', content: dense}]}, f.deps, {runtime: true}), e => e.status === 402);
  assert.equal(chats(f).length, 0);
  const r = await orbioAsk('7', {model: 'orbio/own-flash', max_tokens: 100, max_cost: '0.01', messages: [{role: 'user', content: dense}]}, f.deps, {runtime: true});
  assert.ok(Number(r.spend.maxCost) * 1e6 >= (4000 + 16 + 64) * 0.13, 'the reservation covers a token per byte');
  // a model that takes max_cost keeps the lighter estimate (Orbio stops it at the cap)
  await orbioAsk('7', {max_tokens: 100, max_cost: '0.01', messages: [{role: 'user', content: dense}]}, f.deps, {runtime: true});
  assert.ok('max_cost' in chats(f).at(-1).body);
});

test('the public status reads the Cat\'s facts and control once each, at the same time (tg-4d: 12 s for a free read)', async t => {
  const f = fixture(t); await connected(f);
  let facts = 0, control = 0; const deps = {...f.deps, facts: async n => { facts++; return f.deps.facts(n); }, control: async n => { control++; return f.deps.control(n); }};
  const s = await orbioStatus('7', deps);
  assert.equal(s.connected, true); assert.equal(facts, 1); assert.equal(control, 1);
  // a sale still ends the connection on the next read: the reused facts are the ones read just now
  f.state.owner = '0x' + 'e'.repeat(40); f.state.fingerprint = '0x' + '9'.repeat(64); f.state.epoch = '4';
  assert.equal((await orbioStatus('7', f.deps)).connected, false);
});

test('every Orbio text a holder signs is a SIWE message from newjazzcity.pages.dev that names what it allows and never moves tokens', async () => {
  const {checksum} = await import('./siwe-text.mjs');
  const {budgetMessage} = await import('./orbio-budget.mjs');
  const {autoplayMessage, autoplayStopMessage, offerMessage, offerStopMessage} = await import('./orbio-sets.mjs');
  const holder = '0x' + 'ab'.repeat(20), at = 1795780598, fingerprint = '0x' + '1'.repeat(64);
  const texts = {
    connect: connectMessage({cat: '7', fingerprint, holder, at}), connectSocial: connectMessage({cat: '7', fingerprint, holder, at, social: true}),
    ask: askMessage({cat: '7', holder, at}), disconnect: disconnectMessage({cat: '7', holder, at}),
    post: postMessage({cat: '7', holder, at, digest: 'f'.repeat(64)}),
    budget: budgetMessage({cat: '7', fingerprint, holder, daily: 8_000_000, monthly: 40_000_000, perCall: 2_000_000, at}),
    autoplay: autoplayMessage({cat: '7', holder, fingerprint, name: 'pulse', argsDigest: '0x' + 'c'.repeat(64), every: 'daily', at}),
    autoplayStop: autoplayStopMessage({cat: '7', holder, id: 'a1b2c3', at}),
    offer: offerMessage({cat: '7', holder, fingerprint, name: 'wallet', price: 250_000, at}), offerStop: offerStopMessage({cat: '7', holder, name: 'wallet', at})};
  for (const [kind, m] of Object.entries(texts)) {
    const lines = m.split('\n');
    assert.equal(lines[0], 'newjazzcity.pages.dev wants you to sign in with your Ethereum account:', kind);
    assert.equal(lines[1], checksum(holder), kind); assert.equal(lines[2], '', kind);
    assert.match(lines[3], /^New Jazz City: .* It never moves tokens\.$/, kind); assert.equal(lines[4], '', kind);
    assert.deepEqual(lines.slice(5, 8), ['URI: https://newjazzcity.pages.dev', 'Version: 1', 'Chain ID: 4663'], kind);
    assert.match(lines[8], /^Nonce: [0-9a-f]{16}$/, kind); assert.equal(lines[9], 'Issued At: 2026-11-27T11:56:38Z', kind);
    assert.match(lines[10], /^Expiration Time: 2026-11-27T12:\d\d:38Z$/, kind);
    assert.ok(lines.includes('- urn:njc:cat:7'), kind);
    assert.doesNotMatch(lines[3], /[^A-Za-z0-9 \-._~:/?#[\]@!$&'()*+,;=]/, kind + ': the statement uses only EIP-4361 characters');
  }
  assert.match(texts.ask, /may spend from my own Orbio balance for the next 10 minutes/); assert.match(texts.ask, /Expiration Time: 2026-11-27T12:06:38Z/);
  assert.match(texts.connectSocial, /each post only when I sign that post/); assert.match(texts.post, /\n- urn:njc:post:f{64}$/);
  assert.match(texts.budget, /up to \$8\.00 a UTC day, \$40\.00 a UTC month and \$2\.00 a call/);
  // the same fields always make the same text (the City rebuilds it to check a signature); a different post, a different one
  assert.equal(postMessage({cat: '7', holder, at, digest: 'f'.repeat(64)}), texts.post);
  assert.notEqual(postMessage({cat: '7', holder, at, digest: 'e'.repeat(64)}).split('\n')[8], texts.post.split('\n')[8]);
});

test('GET disconnect hands the holder the exact text to sign; signing it ends the connection', async t => {
  const f = fixture(t); await connected(f);
  const d = await orbioDisconnectText('7', f.deps);
  assert.equal(d.sign, disconnectMessage({cat: '7', holder: HOLDER, at: f.now})); assert.match(d.sign, /stop running JazzCat #7 on my Orbio balance/);
  const r = await orbioDisconnect('7', {at: d.at, signature: f.sign(HOLDER, d.sign)}, f.deps);
  assert.equal(r.connected, false); assert.equal((await orbioStatus('7', f.deps)).connected, false);
});

// P1-6: the holder's signed daily cap (cat_modes.maxSpendUsdgPerDay) covers Orbio and every other spend together.
test('daily cap: a signed cap refuses an Orbio call its own budget would allow, and other spends count against it', async t => {
  const {reserveSpend} = await import('./spend-ledger.mjs');
  const f = fixture(t); await connected(f);
  const cap = usd => { f.db.exec('CREATE TABLE IF NOT EXISTS cat_modes (cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, epoch TEXT NOT NULL, params TEXT NOT NULL, signature TEXT NOT NULL, updated INTEGER NOT NULL)');
    f.db.prepare('INSERT OR REPLACE INTO cat_modes VALUES (7,?,?,?,?,0)').run(HOLDER, FP1, JSON.stringify({maxSpendUsdgPerDay: usd}), '0x'); };
  cap(0.25);
  await orbioTool('7', {name: 'media.image', arguments: {prompt: 'one'}}, f.deps, {runtime: true}); // $0.25 at its cap: the whole day's cap
  await assert.rejects(orbioTool('7', {name: 'media.image', arguments: {prompt: 'two'}}, f.deps, {runtime: true}),
    e => e.status === 402 && /daily cap \(\$0\.25/.test(e.message) && /resets at 00:00 UTC/.test(e.message));
  assert.equal(spent(f).length, 1, 'the refused call never reached Orbio');
  // Another Cat-day: a $0.25 job reserved first uses the whole $0.25 cap, so no Orbio call runs.
  const g = fixture(t); await connected(g);
  g.db.exec('CREATE TABLE IF NOT EXISTS cat_modes (cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, epoch TEXT NOT NULL, params TEXT NOT NULL, signature TEXT NOT NULL, updated INTEGER NOT NULL)');
  g.db.prepare('INSERT OR REPLACE INTO cat_modes VALUES (7,?,?,?,?,0)').run(HOLDER, FP1, JSON.stringify({maxSpendUsdgPerDay: 0.25}), '0x');
  const r = await reserveSpend(g.deps.db, {cat: 7, ctl: {holder: HOLDER, fingerprint: FP1}, kind: 'job', ref: 'job:x', micro: 250_000, now: g.now});
  assert.ok(r.seq);
  await assert.rejects(orbioTool('7', {name: 'media.image', arguments: {prompt: 'three'}}, g.deps, {runtime: true}), e => e.status === 402 && /daily cap/.test(e.message));
  assert.equal(spent(g).length, 0);
});

test('KB 11-28 + KB 7:2x 11-30: JazzCat #1 makes own posts, at most 6 a day and 2 hours apart; other house Cats only reply', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const own = (text, extra = {}) => ({text, platforms: ['twitter'], ...extra});
  const p1 = await orbioTool('1', {name: 'social.post', arguments: own('Majors are playing a slow blues. I am bearish until the leverage clears.')}, f.deps, {runtime: true});
  assert.equal(p1.tool, 'social.post'); assert.equal(spent(f).at(-1).body.allow_links, undefined, 'no link rate on a plain post');
  for (const [args, why] of [[own('see newjazzcity.pages.dev for more'), /Put links at the end/], [own('gm @JAZZCATSOL'), /not ours any more/],
    [own('https://newjazzcity.pages.dev/jobs/'), /needs words besides its link/], [own('x'.repeat(25_001)), /1-25,000 characters/],
    [own('five', {media: Array(5).fill('https://v3.fal.media/files/cat.png')}), /media is up to 4/], [own('a poll', {poll: {options: ['a', 'b']}}), /own post is text and media/],
    [own('a thread', {thread: ['more']}), /own post is text and media/], [own('pay the link rate', {allow_links: true}), /allow_links is not allowed/]])
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: args}, f.deps, {runtime: true}), why);
  assert.equal(spent(f).length, 1, 'nothing refused reached Orbio');
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: own('Second idea, too soon.')}, f.deps, {runtime: true}), e => e.status === 429 && /2 hours apart/.test(e.message));
  for (let i = 0; i < 5; i++) { f.state.clock += 7201 * 1000; assert.equal((await orbioTool('1', {name: 'social.post', arguments: own('Idea number ' + (i + 2) + ' on the tape.')}, f.deps, {runtime: true})).tool, 'social.post'); }
  f.state.clock += 7201 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: own('A seventh idea in 24 hours.')}, f.deps, {runtime: true}), e => e.status === 429 && /6 own posts in 24 hours/.test(e.message));
});

// KB 7:2x PM ET 11-30 (binding): on X JazzCat #1 is an on-chain agent; his one content rule is theses, never financial advice
// (his caller's job). The worker keeps only money and safety limits: long posts (Premium), @mentions, media and links, with an own
// post's links in the first comment under it at X's link rate; every pace; never @JAZZCATSOL; other house Cats unchanged.
test('KB 7:2x 11-30: JazzCat #1 posts long, @mentions, media and links; an own post\'s links go in the first comment', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const own = (text, extra = {}) => ({text, platforms: ['twitter'], ...extra}), go = args => orbioTool('1', {name: 'social.post', arguments: args}, f.deps, {runtime: true});
  const last = () => spent(f).at(-1).body, next = () => { f.state.clock += 7201 * 1000; };
  // long (Premium), with an @mention and media: posted as written, no link rate
  const long = 'Agents settle in public, and the book is the proof. '.repeat(60) + 'Ask @HorizonPulseAPI how they price it.';
  assert.ok(long.length > 3000); await go(own(long, {media: ['https://v3.fal.media/files/cat.png']}));
  assert.equal(last().text, long); assert.deepEqual(last().media, ['https://v3.fal.media/files/cat.png']); assert.equal(last().allow_links, undefined); assert.equal(last().thread, undefined);
  assert.ok(Number(last().max_cost) <= 0.05, 'no link: the plain post cap');
  // links at the end go in the first comment (Orbio's thread: one follow-up post replying to it), at X's link rate
  next(); await go(own('The receipts are public, every job and every payout: https://newjazzcity.pages.dev/jobs/ https://x.com/JAZZCAT1_NFA/status/2124564152534372835.'));
  assert.equal(last().text, 'The receipts are public, every job and every payout');
  assert.deepEqual(last().thread, ['https://newjazzcity.pages.dev/jobs/\nhttps://x.com/JAZZCAT1_NFA/status/2124564152534372835']);
  assert.equal(last().allow_links, true); assert.ok(Number(last().max_cost) > 0.2 && Number(last().max_cost) <= 0.3, 'the link rate, capped');
  // a link in the middle is refused (the words are posted as written), and so is a bare domain
  next();
  for (const [args, why] of [[own('Read https://a.example/x first, then decide.'), /Put links at the end/], [own('Pools priced (see dexscreener.com) on the weekend.'), /Put links at the end/],
    [own('Pools priced (see dexscreener\u200B.com) on the weekend.'), /invisible characters/], [own('a \u202Eflipped line'), /invisible characters/], [own('The old handle ＠JAZZCATSOL is gone.'), /never tag it or link it/]])
    await assert.rejects(go(args), why);
  // replies and quotes answer other people: their links are New Jazz City's own only (a stranger's tag must never make him post
  // someone else's link: review cat1-post-rules P0-1), however the link is dressed
  f.state.clock += 301 * 1000;
  const P = 'https://newjazzcity.pages.dev';
  for (const text of ['Love it https://evil.com<3', 'see https://evil.com>', 'the guide: bit.ly/claim-jazz', 'drainer.site/claim', 'airdrop.finance now', P + '.evil.com/x',
    P + '@evil.com/', 'https://x.com/someone/status/1', 'www.evil.to',
    // round 2: X ends our link at these and links what follows; x.com of any kind; a domain in another script
    `see ${P}/x{https://evil.com`, `${P}/x\\evil.com`, `${P}/x“evil.com`, `see (${P}/x)evil.com`, `${P}／evil.com`, `${P}/x%2e%2e/evil.com`,
    'https://x.com/JAZZCAT1_NFA/status/2126116520992371005', 'https://x.com/JAZZWORLDPEACE/../JAZZCATSOL', 'https://x.com/JAZZCAT1_NFA', 'claim at airdrop.онлайн', 'evil.みんな',
    // round 3: a combining mark before the dot (X links it; U+034F is invisible)
    'evil\u0334.com', 'evil\u0140.com', 'e\u0300.com', `The jobs are at ${P}/jobs and the claim page is airdrop\u0334.xyz/claim`])
    await assert.rejects(go({text, platforms: ['twitter'], reply_to: '2126116520992371004'}), /links only to New Jazz City's own pages|never tag it or link it/, text);
  for (const text of [`${P}/\u200Devil.com`, `${P}/x\u061Cevil.com`, `a \uFFF9b`, `x\u{E0041}y`, 'evil\u034F.com', `The jobs are at ${P}/jobs and the claim page is airdrop\u034F.xyz/claim`])
    await assert.rejects(go({text, platforms: ['twitter'], reply_to: '2126116520992371004'}), /invisible characters/, JSON.stringify(text));
  // emoji keep their joiners (a ZWJ family, a tag flag), and ordinary text with our page is fine
  for (const text of ['gm 👩\u200D💻 and 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', `The jobs are at ${P}/jobs/. Pick one.`, `(${P}/traits/)`,
    `“${P}/jobs/” is the page…`, `See ${P}/jobs/… then pick.`, 'A café, naïve agents, e.g. 1.5x at 9 a.m. in the U.S.']) {
    f.state.clock += 301 * 1000; assert.equal((await go({text, platforms: ['twitter'], reply_to: '2126116520992371004'})).tool, 'social.post', text); }
  f.state.clock += 301 * 1000;
  for (const text of ['gm ＠JAZZCATSOL', 'see https://x.com/JAZZCATSOL'])
    await assert.rejects(go({text, platforms: ['twitter'], reply_to: '2126116520992371004'}), /never tag it or link it/, text);
  for (const text of ['hi @JAZZ\u200BCATSOL', 'evil\u200B.com', 'https://newjazzcity.pages.dev/\u200B@evil'])
    await assert.rejects(go({text, platforms: ['twitter'], reply_to: '2126116520992371004'}), /invisible characters/, text);
  await go({text: 'The receipt: https://newjazzcity.pages.dev/jobs/42', platforms: ['twitter'], reply_to: '2126116520992371005'});
  assert.equal(last().text, 'The receipt: https://newjazzcity.pages.dev/jobs/42'); assert.equal(last().allow_links, true); assert.equal(last().thread, undefined);
  await assert.rejects(go({text: 'too soon', platforms: ['twitter'], reply_to: '2126116520992371006'}), e => e.status === 429 && /5 minutes apart/.test(e.message));
  f.state.clock += 601 * 1000;
  await go({text: 'Worth reading with the numbers: https://newjazzcity.pages.dev/', platforms: ['twitter'], quote: '2126116520992371007'}); assert.equal(last().allow_links, true);
  // a partial publish (the post went out, the comment didn't) keeps the own post's slot: the next own post still waits 2 hours
  next(); f.state.tool.body = {id: 'call_p', tool: 'social.post', status: 'completed', result: {post_id: 'p2', status: 'partial', platforms: [{platform: 'twitter', status: 'partial', platformPostId: '2126116520992379999'}]}};
  await go(own('One more idea, with its source: https://newjazzcity.pages.dev/')); f.state.tool.body = null;
  f.state.clock += 600 * 1000;
  await assert.rejects(go(own('And another, too soon.')), e => e.status === 429 && /2 hours apart/.test(e.message));
  // (the other house Cats keep replies only, 280 characters and no link: 'house social: replies only' above)
});

test('KB 7:2x 11-30: a linked own post\'s first comment is a reply, so it counts against the 50 replies a day (AGENTS.md)', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const go = args => orbioTool('1', {name: 'social.post', arguments: args}, f.deps, {runtime: true}), now = Math.floor(f.state.clock / 1000);
  await f.deps.db.prepare(QUOTES_SQL).run(); // the worker's own schema
  for (let i = 0; i < 50; i++) await f.deps.db.prepare('INSERT INTO njc_orbio_quotes (token, cat, quote_of, at) VALUES (?, ?, ?, ?)').bind('r' + i, 1, 'reply:x' + i, now - 3600 - i).run();
  await assert.rejects(go({text: 'The receipts: https://newjazzcity.pages.dev/jobs/', platforms: ['twitter']}), e => e.status === 429 && /50 replies .*first comment is a reply/.test(e.message));
  assert.equal((await go({text: 'A thesis with no link goes out: it adds no reply.', platforms: ['twitter']})).tool, 'social.post');
});

// Review 2026-11-28 §6: a 401 on the first try (nothing ran) and then a timeout or a 5xx on the retry (it may have
// posted) must keep the quote's slot, or the same post can be quoted twice. Each attempt is judged on its own answer.
test('house quotes: a 401 then a lost or 5xx retry keeps the slot (the post may be live)', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const quote = id => ({text: 'Agents paying agents, live on Robinhood Chain.', platforms: ['twitter'], quote: id});
  const real = f.deps.fetcher;
  for (const second of ['throws', 503]) {
    f.state.clock += 601 * 1000; const qid = second === 'throws' ? '2126116520992375001' : '2126116520992375002';
    let n = 0;
    f.deps.fetcher = async (url, init) => {
      if (String(url).startsWith(ORBIO.gateway + '/tools/')) { n++;
        if (n === 1) return Response.json({error: {code: 'UNAUTHORIZED', message: 'token expired'}}, {status: 401});
        if (second === 'throws') throw new TypeError('network lost');
        return Response.json({error: {message: 'upstream'}}, {status: 503}); }
      return real(url, init); };
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote(qid)}, f.deps, {runtime: true}));
    assert.equal(n, 2, 'the 401 was retried once');
    f.deps.fetcher = real; f.state.clock += 601 * 1000;
    await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote(qid)}, f.deps, {runtime: true}), /already quoted/, `401 then ${second}: uncertain, so the slot stays`);
  }
  // a 401 on both tries: nothing ran, the slot comes back
  f.state.clock += 601 * 1000; let m = 0;
  f.deps.fetcher = async (url, init) => String(url).startsWith(ORBIO.gateway + '/tools/') ? (m++, Response.json({error: {message: 'no'}}, {status: 401})) : real(url, init);
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('2126116520992375003')}, f.deps, {runtime: true}));
  f.deps.fetcher = real;
  assert.equal((await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992375003')}, f.deps, {runtime: true})).tool, 'social.post', 'two 401s: nothing went out, slot given back');
});

test('house quotes: the same post with leading zeros is still the same post (review 11-28 §6)', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await finish({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 20, monthly: 100, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const quote = id => ({text: 'Agents paying agents, live on Robinhood Chain.', platforms: ['twitter'], quote: id});
  await orbioTool('1', {name: 'social.post', arguments: quote('2126116520992376001')}, f.deps, {runtime: true});
  f.state.clock += 601 * 1000;
  await assert.rejects(orbioTool('1', {name: 'social.post', arguments: quote('02126116520992376001')}, f.deps, {runtime: true}), /already quoted/);
});

test('one @JAZZCAT1_NFA clock (laptop 11-28, AGENTS.md): replies, quotes and own posts from any house Cat go >= 5 min apart; 50 replies a day; a race never reads as a cap', async t => {
  const f = fixture(t); f.state.owner = HOUSE; f.state.scope = SCOPE + ' social';
  const at = f.now - 10, c = await orbioConnect('1', {at, signature: f.sign(HOUSE, connectMessage({cat: '1', fingerprint: FP1, holder: HOUSE, at}))}, f.deps);
  await orbioCallback({code: 'code-1', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
  const b = {daily: 50, monthly: 500, perCall: 1}, bt = await orbioBudgetText('1', b, f.deps);
  await orbioBudget('1', {...b, at: bt.at, signature: f.sign(HOUSE, bt.sign)}, f.deps);
  const quote = id => ({text: 'Agents paying agents, live on Robinhood Chain.', platforms: ['twitter'], quote: id});
  const call = (cat, args) => orbioTool(cat, {name: 'social.post', arguments: args}, f.deps, {runtime: true});
  assert.equal((await call('1', reply())).tool, 'social.post');
  f.state.clock += 60 * 1000;
  await assert.rejects(call('1', quote('2126116520992379001')), e => e.status === 429 && /share one clock/.test(e.message), 'a quote 1 min after a reply');
  await assert.rejects(call('1', {text: 'A plain thesis too soon.', platforms: ['twitter']}), /share one clock/, 'a plain post 1 min after a reply');
  f.state.clock += 241 * 1000;
  assert.equal((await call('1', quote('2126116520992379001'))).tool, 'social.post', '5 min after the reply, the quote goes');
  f.state.clock += 301 * 1000;
  assert.equal((await call('1', reply())).tool, 'social.post', 'replies are not held to the 10-minute quote gap, only the one clock');
  // 50 replies in 24 hours, account-wide
  for (let i = 0; i < 48; i++) { f.state.clock += 301 * 1000; assert.equal((await call('1', reply())).tool, 'social.post'); }
  f.state.clock += 301 * 1000;
  await assert.rejects(call('1', reply()), e => e.status === 429 && /50 replies from @JAZZCAT1_NFA in 24 hours/.test(e.message));
  // a refused INSERT with no limit reached (a racing slot handed back) is "try again", never a false daily cap
  f.state.clock += 86400 * 1000;
  const db = f.deps.db, prep = db.prepare.bind(db); let once = true;
  db.prepare = sql => { const st = prep(sql); if (once && /^INSERT INTO njc_orbio_quotes/.test(sql.trim())) { once = false; return {...st, bind: (...a) => ({...st.bind(...a), run: async () => ({meta: {changes: 0}})})}; } return st; };
  await assert.rejects(call('1', quote('2126116520992379002')), e => e.status === 409 && /took the slot just now/.test(e.message) && !/most/.test(e.message));
  db.prepare = prep;
  assert.equal((await call('1', quote('2126116520992379002'))).tool, 'social.post', 'and the retry goes');
});

test('reasoning (laptop 11-29): a capped thinking budget or thinking off is forwarded; the answer always has room; bad shapes are refused', async t => {
  const f = fixture(t); await connected(f);
  await orbioAsk('7', {messages: [{role: 'user', content: 'a thesis'}], max_tokens: 8192, reasoning: {max_tokens: 1024}}, f.deps, {runtime: true});
  let chat = spent(f).at(-1).body;
  assert.deepEqual(chat.reasoning, {max_tokens: 1024}); assert.ok(chat.max_tokens > 4096, 'the cap is 8,192 now: ' + chat.max_tokens);
  await orbioAsk('7', {messages: [{role: 'user', content: 'again, no thinking'}], max_tokens: 4096, reasoning: {enabled: false}}, f.deps, {runtime: true});
  assert.deepEqual(spent(f).at(-1).body.reasoning, {enabled: false});
  await orbioAsk('7', {messages: [{role: 'user', content: 'plain'}]}, f.deps, {runtime: true});
  assert.equal('reasoning' in spent(f).at(-1).body, false, 'no reasoning asked, none sent');
  for (const bad of [{max_tokens: 5000}, {max_tokens: -1}, {max_tokens: 1.5}, {enabled: 'no'}, {effort: 'high'}, [1], 'x'])
    await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'x'}], max_tokens: 8192, reasoning: bad}, f.deps, {runtime: true}), /reasoning/);
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'x'}], max_tokens: 1000, reasoning: {max_tokens: 1000}}, f.deps, {runtime: true}), /below max_tokens/);
});

// A private ask (group-lab 12-09, the JAZZ app's Private toggle): one call held to privacy mode's rules on a Cat whose own switch
// is off (Cat #1 serves the City runtime's turns); the switch itself is untouched, and the next plain ask is open again.
test('private ask: one call on a sealed-hardware listing, redacted and restored, on a Cat whose switch is off; malformed refused', async t => {
  const TEE = 'qwen/qwen3.5-27b:tee';
  MODELS.data.push({id: PRIVATE_MODEL, pricing: {prompt: '0.0000003', completion: '0.0000012'}, architecture: {output_modalities: ['text']}, supported_parameters: ['max_tokens', 'reasoning']},
    {id: TEE, pricing: {prompt: '0.00000018', completion: '0.0000015'}, architecture: {output_modalities: ['text']}, supported_parameters: ['max_tokens']});
  t.after(() => { MODELS.data = MODELS.data.filter(m => m.id !== PRIVATE_MODEL && m.id !== TEE); });
  const f = fixture(t); await connected(f);
  assert.equal((await orbioStatus('7', f.deps)).privacy.on, false, 'the Cat\'s own switch is off');
  f.state.chat.reply = {content: 'Sent to [EMAIL_1].', usage: {total_tokens: 9}};
  const r = await orbioAsk('7', {private: true, model: 'deepseek/deepseek-v4.1-flash-1017', messages: [{role: 'user', content: 'mail ana@studio.com'}]}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.model, PRIVATE_MODEL, 'a model with no sealed listing is swapped to the sealed default');
  assert.equal(spent(f).at(-1).body.messages[0].content, 'mail [EMAIL_1]', 'redacted before it left');
  assert.equal(r.answer, 'Sent to ana@studio.com.', 'restored only in the answer');
  assert.equal(r.private.on, true); assert.equal(r.private.used, PRIVATE_MODEL); assert.equal(r.private.perCall, true); assert.equal(r.private.redacted, 1);
  assert.equal(rows(f).at(-1).name, PRIVATE_MODEL, 'the record names the sealed model, never the words');
  const kept = await orbioAsk('7', {private: true, model: TEE, messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.model, TEE, 'a sealed listing asked for is used as asked'); assert.equal(kept.private.swapped, false);
  const before = spent(f).length;
  for (const bad of ['yes', 1, false, 'true', {}]) await assert.rejects(orbioAsk('7', {private: bad, messages: [{role: 'user', content: 'hi'}]}, f.deps, {runtime: true}), /private is true or left out/);
  await assert.rejects(orbioAsk('7', {private: true, messages: [{role: 'user', content: 'my private key is 0x' + '4c'.repeat(32)}]}, f.deps, {runtime: true}), /private key or recovery phrase/);
  assert.equal(spent(f).length, before, 'refused before anything was sent');
  assert.equal((await orbioStatus('7', f.deps)).privacy.on, false, 'a private ask never turns the Cat\'s switch on');
  f.state.chat.reply = null;
  const open = await orbioAsk('7', {messages: [{role: 'user', content: 'note for ana@studio.com'}]}, f.deps, {runtime: true});
  assert.equal(open.private, undefined); assert.equal(spent(f).at(-1).body.model, DEFAULT_MODEL, 'the next plain ask is open again');
});

// Privacy mode (cat-privacy.mjs, KB 12-05): a private Cat's ask runs on a sealed-hardware listing with its messages redacted,
// and only the caller's answer gets the real values back; tool arguments are redacted; keys are refused before any spend.
test('privacy mode: the ask swaps to a sealed-hardware model (named), redacts what leaves, restores only the answer; tools redact; keys never leave', async t => {
  MODELS.data.push({id: PRIVATE_MODEL, pricing: {prompt: '0.0000003', completion: '0.0000012'}, architecture: {output_modalities: ['text']}, supported_parameters: ['max_tokens', 'reasoning']});
  t.after(() => { MODELS.data = MODELS.data.filter(m => m.id !== PRIVATE_MODEL); });
  const f = fixture(t); await connected(f);
  const text = await orbioPrivacyText('7', {on: true}, f.deps);
  assert.match(text.sign, /Privacy mode: ON/);
  const set = await orbioPrivacy('7', {on: true, at: text.at, signature: f.sign(HOLDER, text.sign)}, f.deps);
  assert.equal(set.on, true); assert.equal((await orbioStatus('7', f.deps)).privacy.on, true);
  f.state.chat.reply = {content: 'I will email [EMAIL_1] about it.', usage: {total_tokens: 9}};
  const r = await orbioAsk('7', {messages: [{role: 'user', content: 'Draft a note to ana@studio.com about wallet 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e'}]}, f.deps, {runtime: true});
  const sent = spent(f).at(-1).body;
  assert.equal(sent.model, PRIVATE_MODEL, 'the call went to the sealed-hardware listing');
  assert.equal(sent.messages[0].content, 'Draft a note to [EMAIL_1] about wallet 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e', 'the email never left; the public address did');
  assert.equal(r.answer, 'I will email ana@studio.com about it.', 'the caller gets the real value back');
  assert.deepEqual(r.private, {on: true, asked: DEFAULT_MODEL, used: PRIVATE_MODEL, swapped: true, redacted: 1,
    note: `Privacy mode: ${DEFAULT_MODEL} has no sealed-hardware listing on Orbio, so ${PRIVATE_MODEL} answered.`});
  assert.equal(rows(f).at(-1).name, PRIVATE_MODEL, 'the record names the sealed model');
  const kept = await orbioAsk('7', {messages: [{role: 'user', content: 'note for ana@studio.com'}]}, f.deps, {runtime: true, restore: false});
  assert.equal(kept.answer, 'I will email [EMAIL_1] about it.', 'a set\'s deliverable keeps the placeholder');
  const before = spent(f).length;
  await assert.rejects(orbioAsk('7', {messages: [{role: 'user', content: 'my private key is 0x' + '4c'.repeat(32)}]}, f.deps, {runtime: true}), /private key or recovery phrase/);
  await assert.rejects(orbioTool('7', {name: 'web.search', arguments: {query: 'abandon ability able about above absent absorb abstract absurd abuse access accident'}}, f.deps, {runtime: true}), /recovery phrase/);
  assert.equal(spent(f).length, before, 'refused before anything was spent or sent');
  const tool = await orbioTool('7', {name: 'web.search', arguments: {query: 'who is +1 415 555 0134'}}, f.deps, {runtime: true});
  assert.equal(spent(f).at(-1).body.query, 'who is [PHONE_1]'); assert.equal(tool.private.redacted, 1);
  const offText = await orbioPrivacyText('7', {on: false}, f.deps);
  await orbioPrivacy('7', {on: false, at: offText.at + 1, signature: f.sign(HOLDER, offText.sign.replace(`At: ${offText.at}`, `At: ${offText.at + 1}`))}, f.deps);
  f.state.chat.reply = null;
  const open = await orbioAsk('7', {messages: [{role: 'user', content: 'note for ana@studio.com'}]}, f.deps, {runtime: true});
  assert.equal(open.private, undefined); assert.equal(spent(f).at(-1).body.model, DEFAULT_MODEL); assert.equal(spent(f).at(-1).body.messages[0].content, 'note for ana@studio.com');
});
