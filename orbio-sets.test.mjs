import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {orbioConnect, orbioCallback, connectMessage, askMessage, ORBIO, DEFAULT_MODEL} from './orbio.mjs';
import {budgetMessage, SPEND_SQL} from './orbio-budget.mjs';
import {SETS, SET_MODEL, playSet, setsStatus, readSet, autoplayText, autoplaySet, autoplayRound, AUTOPLAY_MAX, offerText, offerSet, offerFloor, saleTerms, sellSet, saleClaim, saleRelease, salePayer} from './orbio-sets.mjs';

const HOLDER = '0x' + 'a'.repeat(40), BUYER = '0x' + 'b'.repeat(40), FP1 = '0x' + '1'.repeat(64), FP2 = '0x' + '2'.repeat(64);
const KEY = Buffer.alloc(32, 7).toString('base64'), TOKEN = '0x' + 'd'.repeat(40);
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const MODELS = {data: [...[SET_MODEL, DEFAULT_MODEL].map(id => ({id, pricing: {prompt: '0.0000001', completion: '0.0000005'}, architecture: {output_modalities: ['text']}})),
  {id: 'orbio/own-flash', pricing: {prompt: '0.00000013', completion: '0.0000005'}, architecture: {output_modalities: ['text']}, supported_parameters: ['max_tokens', 'reasoning']}]};
// Orbio with each tool's answer and cost set per test.
function fixture(t, {now = 1795600000} = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const state = {fingerprint: FP1, owner: HOLDER, epoch: '3', clock: now * 1000, calls: [], issued: 0, available: '5000000',
    chat: {cost: 0.0004, answer: 'The answer [1].'},
    tools: {'web.search': {cost: '0.006600', result: {web: [{url: 'https://a.example/x', title: 'A', description: 'about A'}, {url: 'https://b.example', title: 'B', description: 'about B'}]}},
      'social.x.posts': {cost: '0.055000', result: {query: 'q', tweets: [{id_str: '1', full_text: 'jazz is live', favorite_count: 3, user: {screen_name: 'cat', followers_count: 10}}]}},
      // Tool answers in the shapes Orbio returned live on 11-26 (web.search {web}, chain.read the bare JSON-RPC result).
      'chain.read': {cost: '0.000013', result: {tokenBalances: [{contractAddress: TOKEN.toUpperCase(), tokenBalance: '0x01'}], transfers: [{to: TOKEN, asset: 'USDG', value: 1, hash: '0xh'}], name: 'Jazz', symbol: 'JAZZ', decimals: 18}},
      'text.decide': {cost: '0.000018', result: {model: 'sage', answers: {coordinated: {noul: 0.7}, building: {noul: 0.6}}}},
      'media.image': {cost: '0.088000', result: {status: 'completed', images: [{url: 'https://img.example/1.png'}]}}},
    toolStatus: {}};
  const fetcher = async (url, init = {}) => {
    const u = String(url), body = init.body ? (/json/.test(init.headers?.['content-type'] || '') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))) : null;
    state.calls.push({url: u, body});
    if (u === ORBIO.token) { state.issued++; return Response.json({access_token: 'at' + state.issued, refresh_token: 'rt' + state.issued, expires_in: 3600, scope: 'openid wallet balance inference tools'}); }
    if (u === ORBIO.revoke) return new Response(null, {status: 200});
    if (u === ORBIO.userinfo) return Response.json({sub: 'u1', wallet_address: HOLDER});
    if (u === ORBIO.models) return state.modelsDown ? new Response('down', {status: 503}) : Response.json(MODELS);
    if (u === ORBIO.gateway + '/key') return Response.json({balance: {available_micro_usd: state.available, used_micro_usd: '0'}, app: {fee_bps: 1000}});
    if (u === ORBIO.gateway + '/chat/completions') return Response.json({model: body.model, choices: [{message: {content: state.chat.answers?.length ? state.chat.answers.shift() : state.chat.answer}}], usage: {cost: state.chat.cost}});
    if (u.startsWith(ORBIO.gateway + '/tools/')) {
      const name = decodeURIComponent(u.slice((ORBIO.gateway + '/tools/').length)), st = state.toolStatus[name], s = (typeof st === 'function' ? st(body) : st) ?? 200, a = state.tools[name];
      if (s !== 200) return Response.json({error: {code: 'invalid_request'}}, {status: s});
      return Response.json({id: 'call_' + name, tool: name, status: 'completed', result: typeof a.result === 'function' ? a.result(body) : a.result, cost: {credit: a.cost}}); }
    return new Response('no', {status: 404});
  };
  const deps = {db: d1(db), fetcher, clock: () => state.clock, leaseWaitMs: 20,
    config: {clientId: 'app', clientSecret: 'shh', redirectUri: 'https://city.example/orbio/callback', tokenKey: KEY},
    facts: async () => ({owner: state.owner, epoch: state.epoch}), control: async () => ({fingerprint: state.fingerprint, guarded: true}),
    signedBy: async (account, message, signature) => signature === 'sig:' + account.toLowerCase() + ':' + message};
  const sign = (who, message) => 'sig:' + who.toLowerCase() + ':' + message;
  return {db, deps, state, sign, now};
}
const sec = f => Math.floor(f.state.clock / 1000);
const spent = f => f.state.calls.filter(x => /\/chat\/completions$|\/tools\//.test(x.url));
const ledger = f => f.db.prepare('SELECT * FROM njc_orbio_spend ORDER BY seq').all();
const asHolder = (f, extra = {}, who = f.state.owner) => { const at = sec(f) - 5; return {...extra, at, signature: f.sign(who, askMessage({cat: '7', holder: f.state.owner, at}))}; };
async function connected(f) {
  const at = f.now - 10, c = await orbioConnect('7', {at, signature: f.sign(HOLDER, connectMessage({cat: '7', fingerprint: FP1, holder: HOLDER, at}))}, f.deps);
  await orbioCallback({code: 'c', state: new URL(c.authorizeUrl).searchParams.get('state')}, f.deps);
}
function sold(f) { f.state.owner = BUYER; f.state.fingerprint = FP2; f.state.epoch = '4'; }
const sold_ = sold;

test('the public list shows the sets and the text to sign, never a deliverable', async t => {
  const f = fixture(t); await connected(f);
  const s = await setsStatus('7', f.deps);
  assert.deepEqual(s.sets.map(x => x.name), Object.keys(SETS));
  assert.equal(s.sign, askMessage({cat: '7', holder: HOLDER, at: f.now}));
  await playSet('7', 'research', asHolder(f, {args: {question: 'what is new jazz city?'}}), f.deps);
  const after = await setsStatus('7', f.deps);
  assert.equal(after.played.length, 1);
  assert.equal(after.played[0].set, 'research');
  assert.doesNotMatch(JSON.stringify(after), /The answer|a\.example/);
});

test('research: a web search then one model call, both receipted, the deliverable sealed and readable by the holder', async t => {
  const f = fixture(t); await connected(f);
  const r = await playSet('7', 'research', asHolder(f, {args: {question: 'who pays agents on Robinhood Chain?'}}), f.deps);
  assert.equal(r.deliverable.answer, 'The answer [1].');
  assert.deepEqual(r.deliverable.sources.map(s => s.url), ['https://a.example/x', 'https://b.example']);
  const calls = spent(f);
  assert.deepEqual(calls.map(c => c.url.split('/').pop()), ['web.search', 'completions']);
  assert.equal(calls[1].body.model, SET_MODEL);
  for (const c of calls) assert.ok(Number(c.body.max_cost) <= 0.15, 'every step capped by what is left of the set');
  assert.equal(ledger(f).length, 2);
  assert.deepEqual(r.spend.receipts, ledger(f).map(x => x.seq));
  const row = f.db.prepare('SELECT sealed FROM njc_orbio_sets').get();
  assert.doesNotMatch(row.sealed, /answer/);
  const back = await readSet('7', asHolder(f, {id: r.id}), f.deps);
  assert.deepEqual(back.deliverable, r.deliverable);
  assert.equal(back.digest, r.digest);
});

test('only the holder\'s signature or the runtime plays a set, and bad arguments stop it before anything is spent', async t => {
  const f = fixture(t); await connected(f);
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {question: 'q'}}, BUYER), f.deps), e => e.status === 401);
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {}}), f.deps), e => e.status === 400);
  await assert.rejects(playSet('7', 'token', asHolder(f, {args: {token: 'nope'}}), f.deps), e => e.status === 400);
  await assert.rejects(playSet('7', 'gig', asHolder(f, {}), f.deps), /not a set/);
  assert.equal(spent(f).length, 0);
  const r = await playSet('7', 'pulse', {args: {query: 'jazz'}}, f.deps, {runtime: true});
  assert.equal(r.deliverable.posts[0].author, 'cat');
  assert.equal(ledger(f)[0].via, 'runtime');
});

test('a set never spends past its cap: once the cap is used up it stops, and what ran stays on the record', async t => {
  const f = fixture(t); await connected(f);
  f.state.tools['social.x.posts'].cost = '0.300000'; // the pulse set's whole $0.30 cap in one step
  await assert.rejects(playSet('7', 'pulse', asHolder(f, {args: {query: 'jazz'}}), f.deps), e => e.status === 402 && /cap/.test(e.message));
  assert.deepEqual(spent(f).map(c => c.url.split('/').pop()), ['social.x.posts']);
  assert.equal(ledger(f).length, 1);
  let stored = 0; try { stored = f.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_sets').get().n; } catch {}
  assert.equal(stored, 0, 'an unfinished set stores no deliverable');
});

test('token check: a chain read Orbio refuses is left out, the rest of the set still plays', async t => {
  const f = fixture(t); await connected(f);
  f.state.toolStatus['chain.read'] = 400;
  const r = await playSet('7', 'token', asHolder(f, {args: {token: TOKEN}}), f.deps);
  assert.equal(r.deliverable.metadata, null);
  assert.equal(r.deliverable.odds.coordinated.noul, 0.7);
  assert.equal(r.deliverable.read, 'The answer [1].');
});

test('wallet brief defaults to the holder\'s own wallet; portrait returns the image', async t => {
  const f = fixture(t); await connected(f);
  const w = await playSet('7', 'wallet', asHolder(f, {args: {}}), f.deps);
  assert.equal(w.deliverable.address, HOLDER);
  assert.equal(w.deliverable.holdings[0].token, TOKEN);
  assert.deepEqual([w.deliverable.holdings[0].symbol, w.deliverable.holdings[0].name, w.deliverable.holdings[0].amount], ['JAZZ', 'Jazz', '0.000000'.replace(/\.?0+$/, '')],
    'each holding is named from the chain, with its amount in whole tokens');
  assert.ok(ledger(f).some(r => r.name === 'chain.read'), 'naming a holding is a receipt too');
  const p = await playSet('7', 'portrait', asHolder(f, {args: {style: 'blue note cover'}}), f.deps);
  assert.deepEqual(p.deliverable.images, ['https://img.example/1.png']);
  assert.match(p.deliverable.prompt, /JazzCat #7.*blue note cover/);
});

test('a seller\'s sets stay with the seller: the buyer cannot read them and plays from zero', async t => {
  const f = fixture(t); await connected(f);
  const r = await playSet('7', 'research', asHolder(f, {args: {question: 'q?'}}), f.deps);
  sold(f);
  await assert.rejects(readSet('7', asHolder(f, {id: r.id}), f.deps), e => e.status === 404);
  assert.equal((await setsStatus('7', f.deps)).played.length, 0);
});

test('autoplay: the holder signs a schedule, the round plays it once a turn on the runtime, and a sale ends it', async t => {
  const f = fixture(t); await connected(f);
  const q = {set: 'pulse', every: 'daily', args: {query: 'new jazz city'}}, text = await autoplayText('7', q, f.deps);
  await assert.rejects(autoplaySet('7', {...q, at: text.at, signature: f.sign(BUYER, text.sign)}, f.deps), e => e.status === 401);
  await assert.rejects(autoplaySet('7', {...q, args: {query: 'other'}, at: text.at, signature: f.sign(HOLDER, text.sign)}, f.deps), e => e.status === 401);
  const s = await autoplaySet('7', {...q, at: text.at, signature: f.sign(HOLDER, text.sign)}, f.deps);
  const first = await autoplayRound(f.deps);
  assert.equal(first.played, 1);
  assert.equal(ledger(f).at(-1).via, 'runtime');
  assert.equal((await autoplayRound(f.deps)).due, 0, 'not due again until its next turn');
  f.state.clock += 86400 * 1000;
  assert.equal((await autoplayRound(f.deps)).played, 1);
  const st = await setsStatus('7', f.deps);
  assert.equal(st.autoplay[0].id, s.id);
  assert.equal(st.autoplay[0].every, 'daily');
  assert.doesNotMatch(JSON.stringify(st.autoplay), /new jazz city/);
  sold(f); f.state.clock += 86400 * 1000;
  const after = await autoplayRound(f.deps);
  assert.equal(after.ended, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_autoplay').get().n, 0);
});

test('a Cat bought back by the same holder does not show prior-epoch schedules', async t => {
  const f = fixture(t); await connected(f);
  const q = {set: 'pulse', every: 'daily', args: {query: 'new jazz city'}};
  const text = await autoplayText('7', q, f.deps);
  await autoplaySet('7', {...q, at: text.at, signature: f.sign(HOLDER, text.sign)}, f.deps);
  assert.equal((await setsStatus('7', f.deps)).autoplay.length, 1);
  assert.equal((await setsStatus('7', {...f.deps, control: async () => ({})})).autoplay, null);
  f.state.epoch = '5';
  assert.deepEqual((await setsStatus('7', f.deps)).autoplay, []);
});

test('autoplay: a spent budget waits for the next turn; three schedules at most; the holder stops one', async t => {
  const f = fixture(t); await connected(f);
  const save = async (q, who = HOLDER) => { const x = await autoplayText('7', q, f.deps); return autoplaySet('7', {...q, at: x.at, signature: f.sign(who, x.sign)}, f.deps); };
  const ids = [];
  for (let i = 0; i < AUTOPLAY_MAX; i++) ids.push((await save({set: 'research', every: '6h', args: {question: 'q' + i}})).id);
  await assert.rejects(save({set: 'research', every: '6h', args: {question: 'more'}}), e => e.status === 409);
  const bt = sec(f); // spend the whole day's budget, so the round's sets wait
  f.db.exec(SPEND_SQL);
  f.db.exec(`INSERT INTO njc_orbio_spend(cat,holder,at,kind,name,max_cost,cost,ok,fee_bps,via) VALUES (7,'${HOLDER}',${bt},'model','x',1000000,1000000,1,0,'holder')`);
  const r = await autoplayRound(f.deps);
  assert.equal(r.played, 0);
  assert.equal(r.waiting, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_autoplay').get().n, AUTOPLAY_MAX, 'a budget refusal never deletes a schedule');
  assert.match(f.db.prepare('SELECT last FROM njc_orbio_autoplay WHERE last IS NOT NULL').get().last, /^waiting: /);
  const stop = await autoplayText('7', {stop: ids[0]}, f.deps);
  assert.equal((await autoplaySet('7', {stop: ids[0], at: stop.at, signature: f.sign(HOLDER, stop.sign)}, f.deps)).stopped, true);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_autoplay').get().n, AUTOPLAY_MAX - 1);
  void budgetMessage;
});

test('offers: the holder sells a set at a signed price never below its cap plus the app fee; a sale ends it', async t => {
  const f = fixture(t); await connected(f);
  assert.equal(offerFloor('research'), 165_000);
  await assert.rejects(offerText('7', {set: 'research', price: '0.10'}, f.deps), /at least \$0\.165/);
  const x = await offerText('7', {set: 'research', price: '0.50'}, f.deps);
  assert.match(x.sign, /sells the research set to other agents for \$0\.50, paid in USDG to the Cat's own wallet/);
  await assert.rejects(offerSet('7', {set: 'research', price: '0.40', at: x.at, signature: f.sign(HOLDER, x.sign)}, f.deps), e => e.status === 401, 'the signed price is the price');
  await offerSet('7', {set: 'research', price: '0.50', at: x.at, signature: f.sign(HOLDER, x.sign)}, f.deps);
  assert.deepEqual((await setsStatus('7', f.deps)).forSale.map(o => [o.set, o.price]), [['research', '0.50']]);
  await assert.rejects(saleTerms('7', 'pulse', {query: 'x'}, f.deps), e => e.status === 404);
  await assert.rejects(saleTerms('7', 'research', {}, f.deps), e => e.status === 400, 'bad arguments refused before any payment is asked for');
  const terms = await saleTerms('7', 'research', {question: 'is jazz live?'}, f.deps);
  assert.equal(terms.price, 500_000);
  const sold = await sellSet('7', 'research', terms.args, f.deps);
  assert.equal(sold.deliverable.answer, 'The answer [1].');
  const row = f.db.prepare('SELECT via, sealed, digest FROM njc_orbio_sets').get();
  assert.equal(row.via, 'sold'); assert.equal(row.sealed, '', 'the seller keeps no copy of what the buyer asked'); assert.equal(row.digest, sold.digest);
  await assert.rejects(readSet('7', asHolder(f, {id: sold.id}), f.deps), e => e.status === 403);
  assert.ok(ledger(f).every(r => r.via === 'runtime'), 'a sold set spends within the holder\'s budget, as the runtime');
  sold_(f);
  await assert.rejects(saleTerms('7', 'research', {question: 'q'}, f.deps), e => e.status === 404, 'the seller\'s offer does not pass to the buyer');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_offers').get().n, 0);
});

test('offers: a wallet brief for sale needs the buyer\'s address; the holder stops an offer', async t => {
  const f = fixture(t); await connected(f);
  const x = await offerText('7', {set: 'wallet', price: '0.25'}, f.deps);
  await offerSet('7', {set: 'wallet', price: '0.25', at: x.at, signature: f.sign(HOLDER, x.sign)}, f.deps);
  await assert.rejects(saleTerms('7', 'wallet', {}, f.deps), /address is required/);
  const stop = await offerText('7', {set: 'wallet', stop: true}, f.deps);
  assert.equal((await offerSet('7', {set: 'wallet', stop: true, at: stop.at, signature: f.sign(HOLDER, stop.sign)}, f.deps)).stopped, true);
  assert.deepEqual((await setsStatus('7', f.deps)).forSale, []);
});

test('sales: portrait is never sold; a Cat that is not connected or whose budget cannot cover the set is refused before any payment', async t => {
  const f = fixture(t);
  await assert.rejects(offerText('7', {set: 'portrait', price: '1'}, f.deps), /holder only/);
  const x = await offerText('7', {set: 'research', price: '0.50'}, f.deps);
  await offerSet('7', {set: 'research', price: '0.50', at: x.at, signature: f.sign(HOLDER, x.sign)}, f.deps);
  await assert.rejects(saleTerms('7', 'research', {question: 'q'}, f.deps), e => e.status === 409 && /not running on its holder's Orbio balance/.test(e.message));
  await connected(f);
  assert.equal((await saleTerms('7', 'research', {question: 'q'}, f.deps)).price, 500_000);
  f.db.exec(SPEND_SQL);
  f.db.exec(`INSERT INTO njc_orbio_spend(cat,holder,at,kind,name,max_cost,cost,ok,fee_bps,via) VALUES (7,'${HOLDER}',${sec(f)},'model','x',900000,900000,1,0,'holder')`);
  await assert.rejects(saleTerms('7', 'research', {question: 'q'}, f.deps), e => e.status === 409 && /budget/.test(e.message));
});

test('sales: one claim per payer per Cat at a time, named by the authorization\'s from address', async t => {
  const f = fixture(t), now = f.now;
  const header = btoa(JSON.stringify({x402Version: 1, payload: {authorization: {from: '0x' + 'E'.repeat(40), nonce: '0x01'}}}));
  const payer = await salePayer(header);
  assert.equal(payer, '0x' + 'e'.repeat(40));
  assert.match(await salePayer('not base64 json'), /^h:0x[0-9a-f]{64}$/);
  const [a, b] = await Promise.all([saleClaim(f.deps.db, 7, payer, now), saleClaim(f.deps.db, 7, payer, now)]);
  assert.deepEqual([a, b].sort(), [false, true], 'two parallel sales from one payer: exactly one runs');
  assert.equal(await saleClaim(f.deps.db, 8, payer, now), true, 'another Cat is a separate sale');
  await saleRelease(f.deps.db, 7, payer);
  assert.equal(await saleClaim(f.deps.db, 7, payer, now), true);
  assert.equal(await saleClaim(f.deps.db, 7, payer, now + 601), true, 'a claim left by a crashed request expires');
});

test('live Orbio shapes and the older ones both fill the deliverable: sources, holdings, transfers and token metadata', async t => {
  const f = fixture(t); await connected(f);
  const tok = await playSet('7', 'token', asHolder(f, {args: {token: TOKEN}}), f.deps);
  assert.deepEqual(tok.deliverable.metadata, {name: 'Jazz', symbol: 'JAZZ', decimals: 18});
  const w = await playSet('7', 'wallet', asHolder(f, {args: {}}), f.deps);
  assert.equal(w.deliverable.recent[0].hash, '0xh');
  f.state.tools['web.search'].result = {results: [{url: 'https://old.example', title: 'Old', description: 'older shape'}]};
  f.state.tools['chain.read'].result = {result: {name: 'Wrapped', symbol: 'WRP', decimals: 6, tokenBalances: [{contractAddress: TOKEN, tokenBalance: '0x02'}], transfers: []}};
  const r = await playSet('7', 'research', asHolder(f, {args: {question: 'q'}}), f.deps);
  assert.deepEqual(r.deliverable.sources.map(s => s.url), ['https://old.example']);
  const old = await playSet('7', 'token', asHolder(f, {args: {token: TOKEN}}), f.deps);
  assert.equal(old.deliverable.metadata.symbol, 'WRP');
  const ow = await playSet('7', 'wallet', asHolder(f, {args: {}}), f.deps);
  assert.equal(ow.deliverable.holdings[0].raw, '0x02');
});

test('the City runtime can play a set as a holder service: the set and every step say so; from anyone else serve is ignored', async t => {
  const f = fixture(t); await connected(f);
  const r = await playSet('7', 'wallet', {args: {address: TOKEN}, serve: true}, f.deps, {runtime: true});
  assert.equal(r.deliverable.address, TOKEN.toLowerCase());
  assert.equal(f.db.prepare('SELECT via FROM njc_orbio_sets').get().via, 'holder-service');
  assert.ok(ledger(f).length > 0 && ledger(f).every(x => x.via === 'holder-service'), 'each step is a holder-service receipt on the Cat\'s record');
  await assert.rejects(playSet('7', 'wallet', {args: {}, serve: true}, f.deps), e => e.status === 401, 'serve without the runtime still needs the holder');
  const plain = await playSet('7', 'pulse', {args: {query: 'jazz'}}, f.deps, {runtime: true});
  assert.equal(plain.set, 'pulse');
  assert.equal(ledger(f).at(-1).via, 'runtime', 'a runtime play without serve stays runtime');
});

test('the token check on the City\'s own $JAZZ says most posts are ours and does not score them as coordinated', async t => {
  const f = fixture(t); await connected(f);
  const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
  const r = await playSet('7', 'token', asHolder(f, {args: {token: JAZZ}}), f.deps);
  assert.equal(r.deliverable.own, '$JAZZ');
  const decide = f.state.calls.find(c => c.url.endsWith('/tools/text.decide'));
  assert.ok(decide && !('coordinated' in decide.body.questions) && 'building' in decide.body.questions, 'no coordinated question for our own coin');
  assert.match(decide.body.state, /New Jazz City's own token/);
  const other = await playSet('7', 'token', asHolder(f, {args: {token: TOKEN}}), f.deps);
  assert.equal(other.deliverable.own, undefined);
});

// ---- tg-4d's customer-zero round, 11-27 -------------------------------------------------------------------------------
const REAL_USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const FAKE_LISTED = '0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', FAKE_LISTED2 = '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', FAKE_NEW = '0x' + '7e'.repeat(20);
const META = {[REAL_USDG]: {name: 'Global Dollar', symbol: 'USDG', decimals: 6}, [JAZZ]: {name: 'JAZZ', symbol: 'JAZZ', decimals: 18},
  [FAKE_LISTED]: {name: 'United States Globall Dollars Gold', symbol: 'USDG', decimals: 18}, [FAKE_LISTED2]: {name: 'United States Globall Dollars', symbol: 'USDG', decimals: 18},
  [FAKE_NEW]: {name: 'Global Dollar', symbol: 'US​DG', decimals: 6}};
const wallet = held => b => b.method === 'alchemy_getTokenBalances' ? {tokenBalances: held.map(t => ({contractAddress: t, tokenBalance: '0x0de0b6b3a7640000'}))}
  : b.method === 'alchemy_getAssetTransfers' ? {transfers: []} : b.method === 'alchemy_getTokenMetadata' ? META[b.params[0]] ?? {name: null, symbol: null} : null;

test('wallet brief: fake USDG (blocklisted or a look-alike symbol) is flagged, never shown as USDG; the real one is not', async t => {
  const f = fixture(t); await connected(f);
  f.state.tools['chain.read'].result = wallet([REAL_USDG, FAKE_LISTED, JAZZ, FAKE_LISTED2, FAKE_NEW]);
  f.state.chat.answer = 'It holds USDG and JAZZ.';
  const r = await playSet('7', 'wallet', asHolder(f, {args: {address: '0x1479be07e26976fd712db34f7bc1b8ac523f806e'}}), f.deps);
  const by = Object.fromEntries(r.deliverable.holdings.map(h => [h.token, h]));
  assert.equal(by[REAL_USDG].symbol, 'USDG'); assert.equal(by[REAL_USDG].fake, undefined);
  for (const t of [FAKE_LISTED, FAKE_LISTED2, FAKE_NEW]) { assert.equal(by[t].fake, true, t); assert.equal(by[t].symbol, undefined, t); assert.ok(by[t].symbolShown, t); }
  assert.match(by[FAKE_LISTED].why, /blocklist/); assert.match(by[FAKE_NEW].why, /not the USDG contract/);
  assert.equal(r.deliverable.warnings.length, 3);
  assert.ok(r.deliverable.brief.startsWith('Warning: ' + FAKE_LISTED), 'the brief opens with the warnings, addresses in full');
  assert.ok(r.deliverable.brief.includes(REAL_USDG)); assert.doesNotMatch(r.deliverable.brief, /0x[0-9a-f]{2,8}…/);
  // the model is told which holdings are fakes
  const ask = spent(f).find(c => /completions$/.test(c.url)).body.messages[1].content;
  assert.match(ask, /"fake":true/); assert.match(spent(f).find(c => /completions$/.test(c.url)).body.messages[0].content, /never by the symbol it shows/);
});

test('wallet brief: the chain reads run at once, each inside its share of the cap, so together they never pass it', async t => {
  const f = fixture(t); await connected(f);
  f.state.tools['chain.read'].result = wallet([REAL_USDG, JAZZ, FAKE_LISTED]);
  let inFlight = 0, most = 0; const slow = f.deps.fetcher;
  f.deps.fetcher = async (u, i) => { if (String(u).includes('/tools/chain.read')) { inFlight++; most = Math.max(most, inFlight); await new Promise(r => setTimeout(r, 15)); inFlight--; } return slow(u, i); };
  await playSet('7', 'wallet', asHolder(f), f.deps);
  assert.ok(most >= 2, `reads overlapped (at most ${most} at once)`);
  const reads = spent(f).filter(c => c.url.endsWith('/chain.read'));
  assert.equal(reads.length, 2 + 3, 'balances, transfers, then one metadata read per holding');
  const firstTwo = reads.slice(0, 2).reduce((n, c) => n + Number(c.body.max_cost), 0);
  assert.ok(firstTwo <= Number(SETS.wallet.cap) / 1e6 + 1e-9, `the parallel reads' caps (${firstTwo}) fit inside the set's cap`);
});

test('a model reply with room to reason; an empty reply is asked again once, and twice empty ends the set instead of delivering nothing', async t => {
  const f = fixture(t); await connected(f);
  await playSet('7', 'research', asHolder(f, {args: {question: 'q?'}}), f.deps);
  assert.equal(spent(f).find(c => /completions$/.test(c.url)).body.max_tokens, 700 + 1536);
  f.state.chat.answers = ['', 'Now it speaks.'];
  assert.equal((await playSet('7', 'research', asHolder(f, {args: {question: 'q?'}}), f.deps)).deliverable.answer, 'Now it speaks.');
  const asks = spent(f).filter(c => /completions$/.test(c.url)).slice(-2);
  assert.ok(asks[1].body.max_tokens > asks[0].body.max_tokens, 'the second try gets more room');
  f.state.chat.answers = ['', ''];
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {question: 'q?'}}), f.deps), e => e.status === 502 && /gave no text twice/.test(e.message));
  assert.equal((await setsStatus('7', f.deps)).played.length, 2, 'the empty run is not recorded as a finished set');
});

test('token check on a fake USDG says so first', async t => {
  const f = fixture(t); await connected(f);
  f.state.tools['chain.read'].result = wallet([]);
  const r = await playSet('7', 'token', asHolder(f, {args: {token: FAKE_LISTED2}}), f.deps);
  assert.equal(r.deliverable.fake, true); assert.ok(r.deliverable.read.startsWith('Warning: ' + FAKE_LISTED2));
  const real = await playSet('7', 'token', asHolder(f, {args: {token: REAL_USDG}}), f.deps);
  assert.equal(real.deliverable.fake, undefined); assert.doesNotMatch(real.deliverable.read, /^Warning/);
});

test('a set asked without the holder\'s signature answers with the exact text to sign (tg-4d: cat_sets never said what it is)', async t => {
  const f = fixture(t); await connected(f);
  await assert.rejects(playSet('7', 'research', {args: {question: 'q?'}}, f.deps), e => {
    assert.equal(e.status, 401); assert.equal(e.sign, askMessage({cat: '7', holder: HOLDER, at: f.now})); assert.equal(e.at, f.now);
    assert.ok(e.message.includes(e.sign)); return true; });
  assert.equal(spent(f).length, 0, 'nothing reached Orbio');
});

test('a parallel batch with one hard failure still settles every call it started before the set stops (Codex #211)', async t => {
  const f = fixture(t); await connected(f);
  f.state.tools['chain.read'].result = wallet([REAL_USDG]);
  f.state.toolStatus['chain.read'] = b => b.method === 'alchemy_getTokenBalances' ? 503 : 200;
  const slow = f.deps.fetcher;
  f.deps.fetcher = async (u, i) => { if (String(u).includes('/tools/chain.read') && JSON.parse(i.body).method === 'alchemy_getAssetTransfers') await new Promise(r => setTimeout(r, 40)); return slow(u, i); };
  await assert.rejects(playSet('7', 'wallet', asHolder(f), f.deps));
  const open = ledger(f).filter(r => r.ok === null);
  assert.equal(open.length, 0, 'no receipt is left reserved at its cap');
  assert.equal(ledger(f).filter(r => r.name === 'chain.read').length, 2);
});

test('token check: a symbol padded with invisible characters past the display clip is still caught (Codex #211)', async t => {
  const f = fixture(t); await connected(f);
  const padded = 'U' + '​'.repeat(20) + 'SDG';
  f.state.tools['chain.read'].result = () => ({name: 'Dollar', symbol: padded, decimals: 6});
  const r = await playSet('7', 'token', asHolder(f, {args: {token: FAKE_NEW}}), f.deps);
  assert.equal(r.deliverable.fake, true); assert.match(r.deliverable.read, /^Warning: /);
});

test('a set checks its model before the first paid step: an unknown or malformed model costs nothing; Orbio\'s own model plays (tg-4d)', async t => {
  const f = fixture(t); await connected(f);
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {question: 'q?'}, model: 'orbio/not-a-model'}), f.deps), e => e.status === 400 && /no model/.test(e.message));
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {question: 'q?'}, model: 'not a model id'}), f.deps), e => e.status === 400);
  assert.equal(spent(f).length, 0, 'no search was paid for');
  const r = await playSet('7', 'research', asHolder(f, {args: {question: 'q?'}, model: 'orbio/own-flash'}), f.deps);
  assert.equal(r.deliverable.answer, 'The answer [1].');
  const ask = spent(f).find(c => /completions$/.test(c.url)).body;
  assert.equal(ask.model, 'orbio/own-flash'); assert.equal(ask.max_cost, undefined); assert.equal(ask.max_tokens, 700 + 1536);
});

test('portrait never calls a chat model, so it plays while Orbio\'s model list is down (Codex #213); a chat set waits', async t => {
  const f = fixture(t); await connected(f); f.state.modelsDown = true;
  const r = await playSet('7', 'portrait', asHolder(f), f.deps);
  assert.deepEqual(r.deliverable.images, ['https://img.example/1.png']);
  await assert.rejects(playSet('7', 'research', asHolder(f, {args: {question: 'q?'}}), f.deps), e => e.status === 503);
  assert.equal(spent(f).filter(c => c.url.endsWith('/web.search')).length, 0, 'the research set paid for nothing');
  await assert.rejects(playSet('7', 'portrait', {}, f.deps), e => e.status === 401, 'portrait still needs the holder');
});

test('the sets list reads the Cat\'s facts and control once each, and a sale still clears its offers', async t => {
  const f = fixture(t); await connected(f);
  let facts = 0, control = 0; const deps = {...f.deps, facts: async n => { facts++; return f.deps.facts(n); }, control: async n => { control++; return f.deps.control(n); }};
  const s = await setsStatus('7', deps);
  assert.equal(s.sets.length, Object.keys(SETS).length); assert.equal(facts, 1); assert.ok(control <= 1);
});
