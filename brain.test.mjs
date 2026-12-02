// The Cat Brain (brain.mjs) and the Moth pool (moth.mjs): the holder's signed setting and key, both bound to the Cat's control
// (a sale drops them); the key sealed, never shown or stored in the clear; every Moth turn reserved against the holder's signed
// daily cap and settled at what Moth charged; Moth's refusals said plainly and never its own text; the cron walk deletes keys
// whose Cat changed hands. Run: node --test brain.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {brainFor, brainStatus, setBrain, think, computeLog, brainMessage} from './brain.mjs';
import {MOTH, mothConnect, mothDisconnect, mothRead, mothChat, mothSweep, mothStatus, connectMessage, disconnectMessage, readMessage, keyDigest, reserveFor, BILL_FLOOR_TOKENS} from './moth.mjs';
import {spendToday} from './spend-ledger.mjs';

const HOLDER = '0x' + 'a'.repeat(40), BUYER = '0x' + 'b'.repeat(40), FP1 = '0x' + '1'.repeat(64), FP2 = '0x' + '2'.repeat(64);
const SEAL = {k1: Buffer.alloc(32, 9).toString('base64'), k2: Buffer.alloc(32, 4).toString('base64')};
const KEY = 'moth_' + 'Zq7'.repeat(10) + 'tail', KEY2 = 'moth_' + 'Xy9'.repeat(10) + 'zzzz';
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      first: async () => db.prepare(sql).get() ?? null, all: async () => ({results: db.prepare(sql).all()}), run: async () => run([]), sql}; },
    // D1's batch: one transaction, every statement or none.
    async batch(list) { db.exec('BEGIN'); try { const out = []; for (const q of list) out.push(await q.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }};
}
// Moth's API, with knobs: the key's status, the balance, the chat answer and its charge header, the price list.
function fixture(t, {now = 1796200000, cap = 5} = {}) {
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  raw.exec('CREATE TABLE cat_modes (cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, epoch TEXT NOT NULL, params TEXT NOT NULL, signature TEXT NOT NULL, updated INTEGER NOT NULL)');
  if (cap != null) raw.prepare('INSERT INTO cat_modes VALUES (?,?,?,?,?,?)').run(12, HOLDER, FP1, JSON.stringify({maxSpendUsdgPerDay: cap}), '0x', 0);
  const state = {owner: HOLDER, epoch: '3', fingerprint: FP1, guarded: true, clock: now * 1000, calls: [], keyStatus: 200, balance: '12.418306',
    chat: {status: 200, text: 'Thinking on Moth.', charged: '1800', reqId: 'req_ABCDEFGHIJKLMNOPQRST'}, models: true, throws: false};
  const fetcher = async (url, init = {}) => {
    const u = String(url), body = init.body ? JSON.parse(init.body) : null;
    state.calls.push({url: u, auth: init.headers?.authorization, body});
    if (state.throws) throw new TypeError('network down');
    if (u === MOTH.api + '/models') return state.models ? Response.json({object: 'list', data: [
      {id: 'claude-haiku-5.5', modality: 'chat', status: 'available', pricing: {input_usd_per_mtok: '0.045000', output_usd_per_mtok: '0.225000'}},
      {id: 'claude-sonnet-5.5', modality: 'chat', status: 'available', pricing: {input_usd_per_mtok: '1.350000', output_usd_per_mtok: '6.750000'}},
      {id: 'veo-3.1-fast', modality: 'video', status: 'available', pricing: {unit: 'second', unit_usd: '0.1'}}]}) : new Response('down', {status: 502});
    if (u === MOTH.api + '/usage') return state.keyStatus !== 200 ? Response.json({error: {message: 'bad key ' + init.headers?.authorization}}, {status: state.keyStatus})
      : Response.json({balance_usd: state.balance, requests: 9, spent_usd: '0.58', daily: [{date: '2026-12-01', requests: 9, spent_usd: '0.58'}], by_model: [{model: 'secret-model', requests: 9}]});
    if (u === MOTH.api + '/chat/completions') {
      if (state.chat.status !== 200) return Response.json({error: {message: 'moth says ' + init.headers?.authorization, type: 'insufficient_credit'}}, {status: state.chat.status});
      return Response.json({choices: state.chat.text == null ? [] : [{message: {content: state.chat.text}}], usage: {prompt_tokens: 40, completion_tokens: 12}},
        {headers: {...(state.chat.charged ? {'moth-charged-micros': state.chat.charged} : {}), 'moth-request-id': state.chat.reqId}});
    }
    return new Response('no', {status: 404});
  };
  const deps = {db: d1(raw), fetcher, clock: () => state.clock, config: {sealKeys: JSON.stringify({k1: SEAL.k1}), sealKid: 'k1'},
    facts: async () => ({owner: state.owner, epoch: state.epoch}), control: async () => ({fingerprint: state.fingerprint, guarded: state.guarded}),
    signedBy: async (account, message, signature) => signature === 'sig:' + account.toLowerCase() + ':' + message};
  const sign = (who, message) => 'sig:' + who.toLowerCase() + ':' + message;
  const at = () => Math.floor(state.clock / 1000);
  const connect = async (key = KEY, who = HOLDER) => {
    const t = at(), digest = await keyDigest(key);
    return mothConnect(12, {key, at: t, signature: sign(who, connectMessage({cat: 12, fingerprint: state.fingerprint, holder: who, at: t, digest}))}, deps);
  };
  const setPool = async (pool, model = null, who = HOLDER) => { const t = at();
    return setBrain(12, {pool, model, at: t, signature: sign(who, brainMessage({cat: 12, fingerprint: state.fingerprint, holder: who, at: t, pool, model}))}, deps); };
  // Everything the City stored or answered, as one string: the key must never be in it.
  const everything = () => JSON.stringify(raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(({name}) => raw.prepare(`SELECT * FROM ${name}`).all()));
  return {raw, deps, state, sign, at, connect, setPool, everything, tick: s => { state.clock += s * 1000; }};
}
const ask = [{role: 'user', content: 'What should I watch today?'}];

test('the brain setting: signed by the current holder, newest wins, and a sale sends the Cat back to the City pool', async t => {
  const f = fixture(t);
  assert.deepEqual(await brainFor(12, f.deps), {pool: 'city', model: null, set: false});
  await assert.rejects(f.setPool('moth', 'claude-haiku-5.5', BUYER), /not the Cat's current holder/);
  await assert.rejects(f.setPool('gpu'), /pool is one of city, orbio, moth, own/);
  await assert.rejects(f.setPool('moth', ''), /needs a model id/);
  const r = await f.setPool('moth', 'claude-haiku-5.5');
  assert.equal(r.pool, 'moth'); assert.equal((await brainFor(12, f.deps)).pool, 'moth');
  // a replay of that same signature (same at) is refused
  const t0 = f.at(), sig = f.sign(HOLDER, brainMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: t0, pool: 'city', model: null}));
  await assert.rejects(setBrain(12, {pool: 'city', at: t0, signature: sig}, f.deps), /newer brain setting/);
  f.tick(5); await f.setPool('orbio', 'anthropic/claude-sonnet-5.5');
  assert.deepEqual(await brainFor(12, f.deps), {pool: 'orbio', model: 'anthropic/claude-sonnet-5.5', set: true, at: f.at()});
  // sold: the setting is gone and the Cat is on the City pool
  f.state.owner = BUYER; f.state.epoch = '4'; f.state.fingerprint = FP2;
  const b = await brainFor(12, f.deps);
  assert.equal(b.pool, 'city'); assert.equal(b.set, false); assert.match(b.note, /Control of JazzCat #12 changed/);
  assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM njc_cat_brain').get().n, 0);
  // control unreadable: refused, nothing changed
  f.deps.control = async () => { throw Error('rpc down'); };
  await assert.rejects(f.setPool('city'), /could not be read/);
});

test('connect: the current holder signs a text bound to the key\'s digest; the key is checked, sealed, and never stored or shown', async t => {
  const f = fixture(t);
  await assert.rejects(mothConnect(12, {key: 'sk-not-moth', at: f.at(), signature: 'x'}, f.deps), /not a Moth API key/);
  // a signature over another key's digest does not seat this key
  const t0 = f.at(), other = await keyDigest(KEY2);
  await assert.rejects(mothConnect(12, {key: KEY, at: t0, signature: f.sign(HOLDER, connectMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: t0, digest: other}))}, f.deps), /not the Cat's current holder/);
  await assert.rejects(f.connect(KEY, BUYER), /not the Cat's current holder/);
  f.state.keyStatus = 401;
  await assert.rejects(f.connect(), /did not accept that key/);
  f.state.keyStatus = 200;
  const r = await f.connect();
  assert.deepEqual(r, {schema: 'njc-cat-moth/v1', cat: 12, connected: true, keyEndsWith: 'tail', balanceUsd: '12.418306', note: r.note});
  assert.ok(!JSON.stringify(r).includes(KEY), 'never the key back');
  assert.ok(!JSON.stringify(r).includes('secret-model'), 'only the balance from the account read');
  const row = f.raw.prepare('SELECT * FROM njc_moth_keys').get();
  assert.equal(row.kid, 'k1'); assert.match(row.sealed, /^k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!f.everything().includes(KEY) && !f.everything().includes(KEY.slice(5, 20)), 'not in D1 in the clear, anywhere');
  // the same signed connect again (replay) is refused
  await assert.rejects(f.connect(), /newer Moth connection/);
  // public status: connected, never the key, its last 4 or the balance
  assert.deepEqual(await mothStatus(12, f.deps), {connected: true});
  const s = await brainStatus(12, {}, f.deps);
  assert.equal(s.moth.connected, true); assert.ok(!JSON.stringify(s).includes('tail') && !JSON.stringify(s).includes('12.41'));
  // the signer's own read
  f.tick(1); const t1 = f.at();
  const me = await mothRead(12, {at: t1, signature: f.sign(HOLDER, readMessage({cat: 12, holder: HOLDER, at: t1}))}, f.deps);
  assert.equal(me.keyEndsWith, 'tail'); assert.equal(me.balanceUsd, '12.418306');
  // no sealing secret: nothing runs
  await assert.rejects(mothConnect(12, {key: KEY, at: f.at(), signature: 'x'}, {...f.deps, config: {}}), /not set up yet/);
});

test('a key sealed under an older City key still opens after rotation; a key moved to another Cat does not open', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  f.deps.config = {sealKeys: {k1: SEAL.k1, k2: SEAL.k2}, sealKid: 'k2'};
  assert.equal((await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps)).text, 'Thinking on Moth.');
  assert.equal(f.state.calls.at(-1).auth, 'Bearer ' + KEY, 'the key is used only as the bearer to Moth');
  // the sealed key copied onto another Cat's row: its additional data no longer matches, so it can't be opened
  f.raw.prepare('INSERT INTO njc_moth_keys SELECT 13,holder,fingerprint,epoch,kid,sealed,last4,at FROM njc_moth_keys WHERE cat=12').run();
  f.raw.prepare('INSERT INTO cat_modes VALUES (?,?,?,?,?,?)').run(13, HOLDER, FP1, JSON.stringify({maxSpendUsdgPerDay: 5}), '0x', 0);
  const chats = () => f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length, before = chats();
  await assert.rejects(mothChat(13, {model: 'claude-haiku-5.5', messages: ask}, f.deps));
  assert.equal(chats(), before, 'Moth is never called with a key that does not open for this Cat');
  assert.equal((await spendToday(f.deps.db, 13, {holder: HOLDER, fingerprint: FP1}, f.at())).other, 0, 'and its reservation is released');
  // dropping the old City key strands nothing silently: it says so
  f.deps.config = {sealKeys: {k2: SEAL.k2}, sealKid: 'k2'};
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /no longer set up/);
});

test('a Moth turn: reserved against the signed daily cap first, settled at what Moth charged, one receipt row; think() routes it', async t => {
  const f = fixture(t, {cap: 1});
  await f.connect(); await f.setPool('moth', 'claude-sonnet-5.5');
  const r = await think(12, {messages: ask, maxTokens: 512, purpose: 'talk'}, f.deps);
  assert.equal(r.handled, true); assert.equal(r.pool, 'moth'); assert.equal(r.text, 'Thinking on Moth.'); assert.equal(r.cost, 1800);
  assert.equal(r.reserved, reserveFor({inUsd: 1.35, outUsd: 6.75}, ask, 512));
  assert.ok(r.reserved >= BILL_FLOOR_TOKENS * 6.75, 'at least the reasoning floor');
  const sent = f.state.calls.find(c => c.url.endsWith('/chat/completions')).body;
  assert.equal(sent.max_tokens, 512); assert.equal(sent.stream, false); assert.equal(sent.model, 'claude-sonnet-5.5');
  const today = await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at());
  assert.equal(today.other, 1800, 'settled at the charge');
  const log = await computeLog(12, f.deps);
  assert.equal(log.length, 1); assert.equal(log[0].pool, 'moth'); assert.equal(log[0].cost, 1800); assert.equal(log[0].ok, 1); assert.equal(log[0].prompt_tokens, 40);
  // no charge header: counted at the reservation
  f.state.chat.charged = null;
  const r2 = await mothChat(12, {model: 'claude-sonnet-5.5', messages: ask, maxTokens: 512}, f.deps);
  assert.equal(r2.cost, null);
  assert.equal((await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other, 1800 + r2.reserved);
  // another pool: not handled here (the caller keeps its own path)
  f.tick(5); await f.setPool('city');
  assert.deepEqual(await think(12, {messages: ask}, f.deps), {pool: 'city', model: null, handled: false});
});

test('the cap is the bound: no signed cap, no Moth call; a turn that would pass the cap is refused before Moth is called', async t => {
  const none = fixture(t, {cap: null});
  await none.connect();
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, none.deps), /no signed daily cap/);
  assert.ok(!none.state.calls.some(c => c.url.endsWith('/chat/completions')));
  const f = fixture(t, {cap: 0.05});
  await f.connect();
  await assert.rejects(mothChat(12, {model: 'claude-sonnet-5.5', messages: ask, maxTokens: 4096}, f.deps), /daily cap is \$0\.05/);
  assert.ok(!f.state.calls.some(c => c.url.endsWith('/chat/completions')), 'Moth never called');
  // an unlisted or non-chat model: refused, nothing spent
  await assert.rejects(mothChat(12, {model: 'veo-3.1-fast', messages: ask}, f.deps), /not a chat model/);
  f.state.models = false;
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.6', messages: ask}, f.deps), /could not be read/);
});

test('Moth\'s refusals: nothing charged, said plainly, never Moth\'s own text or the key; a 401 deletes the key', async t => {
  const f = fixture(t);
  await f.connect();
  for (const [status, re] of [[402, /cannot cover this call/], [403, /may not use that model/], [429, /rate-limiting/], [529, /busy or down/], [400, /as written/]]) {
    f.state.chat.status = status;
    const e = await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps).catch(x => x);
    assert.match(e.message, re); assert.equal(e.status, status === 529 ? 503 : status);
    assert.ok(!e.message.includes(KEY) && !e.message.includes('moth says'), 'never the key or Moth\'s text');
  }
  assert.equal((await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other, 0, 'every refusal released');
  // a dropped connection: it may have run, so it is counted at the reservation
  f.state.chat.status = 200; f.state.throws = true;
  const e = await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps).catch(x => x);
  assert.match(e.message, /If it ran, it cost at most/); f.state.throws = false;
  assert.ok((await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other > 0);
  // revoked or expired at Moth: deleted here
  f.state.chat.status = 401;
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /no longer accepts this Cat's key/);
  assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
  assert.ok(!f.everything().includes(KEY));
});

test('a sale: the key is deleted at the next use or by the cron walk; disconnect deletes it and says to revoke it at Moth', async t => {
  const f = fixture(t);
  await f.connect();
  f.state.owner = BUYER; f.state.epoch = '4'; f.state.fingerprint = FP2;
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /changed since its holder connected/);
  assert.ok(!f.state.calls.some(c => c.url.endsWith('/chat/completions')), 'the buyer\'s Cat never spends the seller\'s key');
  assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
  // the cron walk: every row, a few at a time, with a cursor
  const g = fixture(t);
  await g.connect(); // makes the tables and the first row (Cat #12)
  for (const cat of [13, 14]) {
    g.raw.prepare('INSERT INTO njc_moth_keys(cat,holder,fingerprint,epoch,kid,sealed,last4,at) VALUES (?,?,?,?,?,?,?,?)')
      .run(cat, HOLDER, FP1, '3', 'k1', 'k1.x.y' + cat, 'tail', 1);
  }
  g.state.fingerprint = FP2;
  const s1 = await mothSweep(g.deps, {limit: 2}), s2 = await mothSweep(g.deps, {limit: 2});
  assert.equal(s1.checked + s2.checked, 3); assert.equal(s1.ended + s2.ended, 3);
  assert.equal(g.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
  // disconnect
  const h = fixture(t);
  await h.connect(); h.tick(2);
  const t2 = h.at();
  await assert.rejects(mothDisconnect(12, {at: t2, signature: h.sign(BUYER, disconnectMessage({cat: 12, holder: BUYER, at: t2}))}, h.deps), /not the Cat's current holder/);
  const d = await mothDisconnect(12, {at: t2, signature: h.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: t2}))}, h.deps);
  assert.equal(d.deleted, true); assert.match(d.next, /Revoke the key in Moth Console/);
  assert.equal(h.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
});

test('the status texts: what the holder signs to set the pool and to connect a key (by its digest, never the key)', async t => {
  const f = fixture(t);
  const digest = await keyDigest(KEY);
  const s = await brainStatus(12, {pool: 'moth', model: 'claude-haiku-5.5', mothDigest: digest, mothRead: '1'}, f.deps);
  assert.equal(s.pool, 'city'); assert.equal(s.set, false); assert.equal(s.moth.connected, false);
  assert.equal(s.sign.set.text, brainMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: s.sign.set.at, pool: 'moth', model: 'claude-haiku-5.5'}));
  assert.equal(s.sign.mothConnect.text, connectMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: s.sign.mothConnect.at, digest}));
  assert.match(s.sign.mothConnect.text, /It never moves tokens\./); assert.match(s.how, /Never paste a key in chat/);
  assert.match(s.sign.set.text, /JazzCat #12 thinks on my own Moth key \(claude-haiku-5\.5\)/);
});

// Review 3558216: its P1, P2 and P3s, each as a test.
test('P1-1: the reservation bounds the prompt at its UTF-8 bytes and the output at min_output_tokens; a charge above it pauses the Cat', async t => {
  const f = fixture(t, {cap: 5});
  await f.connect();
  const cjk = [{role: 'user', content: '漢字'.repeat(3000)}]; // 6,000 characters, 18,000 UTF-8 bytes
  const p = {inUsd: 15, outUsd: 75, minOut: null};
  assert.ok(reserveFor(p, cjk, 512) >= Math.ceil((18000 + 8) * 15 + BILL_FLOOR_TOKENS * 75), 'one token per UTF-8 byte in (a strict bound), the floor out');
  assert.ok(reserveFor({...p, minOut: 20000}, ask, 512) >= 20000 * 75, 'a published min_output_tokens above the floor');
  // Moth charges more than the reservation: recorded as over-cap, and the Cat's next Moth turn waits for the new day.
  f.state.chat.charged = '9000000';
  const r = await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps);
  assert.equal(r.overCap, true);
  assert.equal(f.raw.prepare('SELECT over FROM njc_compute_ledger').get().over, 1);
  const i = f.state.calls.findIndex(c => c.url.endsWith('/chat/completions'));
  assert.ok(f.state.calls.slice(i).some(c => c.url.endsWith('/models')), 'the price list is read again right after the over-cap charge (review 58bea1e P3-2)');
  { const n = f.state.calls.filter(c => c.url.endsWith('/models')).length; await mothPrice('claude-haiku-5.5', f.deps);
    assert.equal(f.state.calls.filter(c => c.url.endsWith('/models')).length, n, 'the fresh list is cached: the next read uses it (review f3e57e7 P3-2)'); }
  const models = () => f.state.calls.filter(c => c.url.endsWith('/models')).length, before = models();
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /cost more than the City reserved for it today/);
  f.tick(86400);
  f.state.chat.charged = '1800';
  assert.equal((await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps)).text, 'Thinking on Moth.', 'a new day');
  assert.ok(models() > before, 'the price list was read again after the over-cap charge');
});

test('P2-1: newest signature wins across connect and disconnect: an old disconnect never removes a newer key; an old connect never re-seats one', async t => {
  const f = fixture(t);
  await f.connect(KEY); f.tick(10);
  const td = f.at(), sd = f.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: td}));
  assert.equal((await mothDisconnect(12, {at: td, signature: sd}, f.deps)).deleted, true);
  f.tick(60); await f.connect(KEY2);
  f.tick(120);
  await assert.rejects(mothDisconnect(12, {at: td, signature: sd}, f.deps), /newer Moth connect or disconnect/);
  assert.equal(f.raw.prepare('SELECT last4 FROM njc_moth_keys').get().last4, 'zzzz', 'the newer key stays');
  // a connect signed before a disconnect can't come back after it
  const g = fixture(t);
  const t0 = g.at(), digest = await keyDigest(KEY), body = {key: KEY, at: t0, signature: g.sign(HOLDER, connectMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: t0, digest}))};
  await mothConnect(12, body, g.deps); g.tick(30);
  const t1 = g.at();
  await mothDisconnect(12, {at: t1, signature: g.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: t1}))}, g.deps);
  g.tick(60);
  await assert.rejects(mothConnect(12, body, g.deps), /newer Moth/);
  assert.equal(g.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
});

test('P3s: model ids per pool; the log shows only the current holder; no database or a bad seal secret answers 503 before Moth is called', async t => {
  const f = fixture(t);
  await assert.rejects(f.setPool('moth', 'anthropic/claude-sonnet-5.5'), /needs a model id/, 'a slash is an Orbio id');
  await assert.rejects(f.setPool('moth', 'x'), /needs a model id/);
  await assert.rejects(f.setPool('orbio', 'claude-sonnet-5.5'), /needs a model id/, 'Orbio ids have a provider');
  assert.equal((await brainStatus(12, {pool: 'moth', model: 'anthropic/claude-sonnet-5.5'}, f.deps)).sign, undefined, 'no text for an id it would refuse');
  // the log after a sale
  await f.connect();
  await mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps);
  assert.equal((await computeLog(12, f.deps)).length, 1);
  f.state.owner = BUYER; f.state.epoch = '4'; f.state.fingerprint = FP2;
  assert.equal((await computeLog(12, f.deps)).length, 0, 'the seller\'s turns are not the buyer\'s');
  // no database
  await assert.rejects(brainStatus(12, {}, {...f.deps, db: undefined}), e => e.status === 503);
  // a malformed seal secret: 503, and the key never goes to Moth
  const g = fixture(t);
  g.deps.config = {sealKeys: {k1: '!!!!'}, sealKid: 'k1'};
  const e = await g.connect().catch(x => x);
  assert.equal(e.status, 503); assert.ok(!g.state.calls.length, 'nothing sent to Moth');
  // the disconnect text
  const s = await brainStatus(12, {mothDisconnect: '1'}, f.deps);
  assert.match(s.sign.mothDisconnect.text, /stop JazzCat #12 thinking on my Moth key/);
});

test('P3s: a reply with a charge header but no text is counted at the header; an undocumented 503 is kept at the reservation', async t => {
  const f = fixture(t);
  await f.connect();
  f.state.chat.text = null; f.state.chat.charged = '1500'; // under this call's reservation (about 2,040)
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /answered without a reply/);
  assert.equal((await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other, 1500);
  f.state.chat.text = 'ok'; f.state.chat.status = 503;
  const before = (await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other;
  await assert.rejects(mothChat(12, {model: 'claude-haiku-5.5', messages: ask}, f.deps), /answered without a reply/);
  assert.ok((await spendToday(f.deps.db, 12, {holder: HOLDER, fingerprint: FP1}, f.at())).other > before, 'kept at the reservation');
});

test('review c1c8b84: a disconnect between a connect\'s claim and its save never leaves the older key; the disconnect says what it did', async t => {
  const f = fixture(t);
  await f.connect(KEY); f.tick(5);
  // a connect signed at t1, a disconnect signed later at t2 lands first: the connect is refused and no key stays
  const t1 = f.at(), digest = await keyDigest(KEY2);
  const body = {key: KEY2, at: t1, signature: f.sign(HOLDER, connectMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: t1, digest}))};
  f.tick(3); const t2 = f.at();
  const d = await mothDisconnect(12, {at: t2, signature: f.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: t2}))}, f.deps);
  assert.match(d.next, /^The City deleted its sealed copy\./);
  await assert.rejects(mothConnect(12, body, f.deps), /newer Moth/);
  assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0);
  f.tick(3); const t3 = f.at();
  const again = await mothDisconnect(12, {at: t3, signature: f.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: t3}))}, f.deps);
  assert.equal(again.deleted, false); assert.match(again.next, /^The City held no key for this Cat\./);
  await assert.rejects(setBrain(12, {pool: 'orbio', model: 'acme~x/model', at: f.at(), signature: 'x'}, f.deps), /needs a model id/, 'no ~ in a signed text');
});

test('review fa731d9 P3-T1: a connect and a disconnect signed at the same second never both win', async t => {
  const f = fixture(t);
  await f.connect(KEY); f.tick(5);
  const t1 = f.at(), digest = await keyDigest(KEY2);
  const conn = {key: KEY2, at: t1, signature: f.sign(HOLDER, connectMessage({cat: 12, fingerprint: FP1, holder: HOLDER, at: t1, digest}))};
  const disc = {at: t1, signature: f.sign(HOLDER, disconnectMessage({cat: 12, holder: HOLDER, at: t1}))};
  assert.equal((await mothDisconnect(12, disc, f.deps)).deleted, true);
  await assert.rejects(mothConnect(12, conn, f.deps), /newer Moth/);
  assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM njc_moth_keys').get().n, 0, 'no key held after the disconnect');
});

// POST /cat/N/brain/think (shell 12:19 AM ET: ruling (c), floor (b)).
import {brainThink, liveSignIn} from './brain.mjs';
test('brainThink: runtime only; the moth pool for the signed holder only; one Moth call per (holder, Talk id), ever', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const body = {id: 'msg-0001-abcd', messages: ask, maxTokens: 256};
  await assert.rejects(brainThink(12, body, f.deps, {runtime: false}), e => e.status === 404);
  await assert.rejects(brainThink(12, {...body, id: 'x'}, f.deps, {runtime: true}), /Talk message id/);
  await assert.rejects(brainThink(12, body, f.deps, {runtime: true, session: null}), e => e.status === 401, 'a session store bound but no live sign-in');
  await assert.rejects(brainThink(12, body, f.deps, {runtime: true, session: {holder: BUYER, fingerprint: FP1}}), e => e.status === 401);
  const chats = () => f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length;
  const r = await brainThink(12, body, f.deps, {runtime: true, session: {holder: HOLDER, fingerprint: FP1}});
  assert.equal(r.handled, true); assert.equal(r.text, 'Thinking on Moth.'); assert.equal(r.cost, 1800);
  const again = await brainThink(12, body, f.deps, {runtime: true, session: {holder: HOLDER, fingerprint: FP1}});
  assert.equal(again.duplicate, true); assert.equal(again.text, 'Thinking on Moth.'); assert.equal(chats(), 1, 'never a second Moth call');
  // a refusal that ran nothing frees the id; one that may have run keeps it
  f.state.chat.status = 402;
  const b2 = {...body, id: 'msg-0002-abcd'};
  await assert.rejects(brainThink(12, b2, f.deps, {runtime: true}), /cannot cover/);
  f.state.chat.status = 200;
  assert.equal((await brainThink(12, b2, f.deps, {runtime: true})).text, 'Thinking on Moth.', 'freed after a refusal that ran nothing');
  f.state.throws = true;
  const b3 = {...body, id: 'msg-0003-abcd'};
  await assert.rejects(brainThink(12, b3, f.deps, {runtime: true}), /If it ran/);
  f.state.throws = false;
  await assert.rejects(brainThink(12, b3, f.deps, {runtime: true}), e => e.status === 409, 'a call that may have run is never made twice');
  // not the moth pool: handed back
  f.tick(5); await f.setPool('city');
  assert.deepEqual(await brainThink(12, {...body, id: 'msg-0004-abcd'}, f.deps, {runtime: true}), {handled: false, pool: 'city'});
});

test('liveSignIn: the raw Talk bearer, hashed here, must be a live wallet sign-in of the Cat\'s holder now', async t => {
  const f = fixture(t);
  const token = 'jc_' + 'ab'.repeat(32), hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(x => x.toString(16).padStart(2, '0')).join('');
  const kv = new Map(), store = {get: async k => kv.get(k) ?? null};
  kv.set(`sess:${hash}`, JSON.stringify({holder: HOLDER, cats: {12: FP1}, via: 'sign-in', expiresAt: Date.now() + 60_000}));
  assert.deepEqual(await liveSignIn(store, `Bearer ${token}`, 12, f.deps), {holder: HOLDER, fingerprint: FP1});
  assert.equal(await liveSignIn(store, `Bearer ${hash}`, 12, f.deps), null, 'a hash is never proof');
  assert.equal(await liveSignIn(store, `Bearer ${token}`, 13, f.deps), null, 'not a Cat in this sign-in');
  kv.set(`sess:${hash}`, JSON.stringify({holder: HOLDER, cats: {12: FP1}, via: 'pairing', expiresAt: Date.now() + 60_000}));
  assert.equal(await liveSignIn(store, `Bearer ${token}`, 12, f.deps), null, 'a pairing is not the holder\'s sign-in');
  kv.set(`sess:${hash}`, JSON.stringify({holder: HOLDER, cats: {12: FP1}, via: 'sign-in', expiresAt: Date.now() - 1}));
  assert.equal(await liveSignIn(store, `Bearer ${token}`, 12, f.deps), null, 'expired');
  kv.set(`sess:${hash}`, JSON.stringify({holder: HOLDER, cats: {12: FP1}, via: 'sign-in', expiresAt: Date.now() + 60_000}));
  f.state.owner = BUYER; f.state.fingerprint = FP2;
  assert.equal(await liveSignIn(store, `Bearer ${token}`, 12, f.deps), null, 'sold');
});

// Review 48e0cca P3-1 and P1-1 (worker side): one control read per turn, the site's deadline, whether a failed turn ran, and
// only the City's own sentences in a route's error.
import {turnDeps, brainError, BUDGET_MIN_MS} from './brain.mjs';
import {MIN_CALL_MS} from './moth.mjs';
test('one turn reads control once: brainThink, brainFor and liveMoth share it', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  let facts = 0, control = 0;
  const base = {...f.deps, facts: async c => { facts++; return f.deps.facts(c); }, control: async c => { control++; return f.deps.control(c); }};
  const r = await brainThink(12, {id: 'msg-1000-abcd', messages: ask, maxTokens: 256}, turnDeps(base), {runtime: true});
  assert.equal(r.handled, true); assert.equal(facts, 1); assert.equal(control, 1);
  facts = 0; control = 0;
  await brainThink(12, {id: 'msg-1001-abcd', messages: ask, maxTokens: 256}, base, {runtime: true});
  assert.ok(facts > 1, 'without turnDeps each step reads again (the old cost)');
});

test('the deadline: a turn that can\'t finish in the site\'s budget is refused before anything is reserved or called; a usual budget answers', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const chats = () => f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length;
  assert.ok(BUDGET_MIN_MS < MIN_CALL_MS);
  const body = {id: 'msg-2000-abcd', messages: ask, maxTokens: 256, budgetMs: 1};
  await assert.rejects(brainThink(12, body, f.deps, {runtime: true}), e => e.status === 503 && /wasn't time left/.test(e.message) && e.ran === 'no' && e.plain === true);
  assert.equal(chats(), 0); assert.equal((await f.deps.db.prepare('SELECT COUNT(*) AS n FROM njc_compute_ledger').first()).n, 0, 'nothing reserved');
  assert.equal((await brainThink(12, {...body, budgetMs: 85_000}, f.deps, {runtime: true})).text, 'Thinking on Moth.', 'the id was freed and a usual budget answers');
});

test('ran: a refusal before Moth says no; a failure after Moth ran says maybe and keeps the claim', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  f.state.chat.status = 402;
  await assert.rejects(brainThink(12, {id: 'msg-3000-abcd', messages: ask}, f.deps, {runtime: true}), e => e.ran === 'no' && e.plain === true);
  f.state.chat.status = 200;
  const db = f.deps.db, broken = {...db, prepare: sql => (/SET state='done'/.test(sql) ? {bind: () => ({run: async () => { throw Error('D1_ERROR: Network connection lost.'); }})} : db.prepare(sql))};
  await assert.rejects(brainThink(12, {id: 'msg-3001-abcd', messages: ask}, {...f.deps, db: broken}, {runtime: true}), e => e.ran === 'maybe' && e.status == null && e.plain !== true);
  await assert.rejects(brainThink(12, {id: 'msg-3001-abcd', messages: ask}, f.deps, {runtime: true}), e => e.status === 409, 'a turn that may have run is never made twice');
  await assert.rejects(brainThink(12, {id: 'x'}, f.deps, {runtime: true}), e => e.ran === 'no');
});

test('brainError: the City\'s own sentences as written; a code or D1 error never leaves the worker; 404 stays 404', () => {
  const own = Object.assign(Error('That message is already being answered.'), {status: 409, plain: true, ran: 'no'});
  assert.deepEqual(brainError(own, {think: true}), {status: 409, plain: true, body: {error: own.message, custody: false, plain: true, ran: 'no'}});
  const d1 = Object.assign(Error('D1_ERROR: Network connection lost.'), {ran: 'maybe'});
  const r = brainError(d1, {think: true});
  assert.equal(r.status, 500); assert.equal(r.body.plain, false); assert.equal(r.body.ran, 'maybe'); assert.doesNotMatch(r.body.error, /D1|Network/);
  assert.equal(brainError(Object.assign(Error('Not available.'), {status: 404, plain: true})).status, 404);
  assert.equal(brainError(Object.assign(Error('x'), {status: 418, plain: true})).status, 400);
  assert.equal(brainError(Object.assign(Error('boom'), {status: 503})).body.error, 'The City could not finish this just now. Try again.', 'a status without plain is not the City\'s sentence');
  assert.equal(brainError(own).body.ran, undefined, 'ran only on /think');
  assert.equal(brainError(Object.assign(Error('D1 said 400'), {status: 400})).status, 500, 'a status without plain is never passed on (review 5ad7d01 P3-3)');
});

// Review 5ad7d01 P3-1..P3-4.
test('the budget counts from when the route took the request; too little left is refused before the claim', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const chats = () => f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length;
  const body = {id: 'msg-4000-abcd', messages: ask, budgetMs: 80_000};
  await assert.rejects(brainThink(12, body, f.deps, {runtime: true, started: f.state.clock - 70_000}), e => /wasn't time left/.test(e.message) && e.ran === 'no');
  assert.equal(chats(), 0);
  assert.equal(await f.deps.db.prepare('SELECT COUNT(*) AS n FROM njc_brain_think').first().then(r => r.n).catch(() => 0), 0, 'no claim was made');
  assert.equal((await brainThink(12, body, f.deps, {runtime: true, started: f.state.clock})).text, 'Thinking on Moth.');
});

test('the call\'s cap is read right before the call: slow writes that eat the budget refuse it and release the reservation', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const db = f.deps.db, slow = {...db, prepare: sql => { const q = db.prepare(sql); if (!/INSERT INTO njc_compute_ledger/.test(sql)) return q;
    return {...q, bind: (...a) => { const b = q.bind(...a); return {...b, run: async () => { f.state.clock += 70_000; return b.run(); }}; }}; }};
  await assert.rejects(brainThink(12, {id: 'msg-5000-abcd', messages: ask, budgetMs: 80_000}, {...f.deps, db: slow}, {runtime: true}), e => /wasn't time left/.test(e.message) && e.ran === 'no');
  assert.equal(f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length, 0);
  const row = await db.prepare('SELECT ok, cost FROM njc_compute_ledger ORDER BY seq DESC LIMIT 1').first();
  assert.equal(row.ok, 0); assert.equal(row.cost, 0, 'the reservation is released, nothing counted');
});

test('a statused error that isn\'t the City\'s own sentence never frees the claim (review 5ad7d01 P3-3)', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const db = f.deps.db, broken = {...db, prepare: sql => (/SET state='done'/.test(sql) ? {bind: () => ({run: async () => { throw Object.assign(Error('D1 says no'), {status: 400}); }})} : db.prepare(sql))};
  await assert.rejects(brainThink(12, {id: 'msg-6000-abcd', messages: ask}, {...f.deps, db: broken}, {runtime: true}), e => e.ran === 'maybe');
  await assert.rejects(brainThink(12, {id: 'msg-6000-abcd', messages: ask}, f.deps, {runtime: true}), e => e.status === 409, 'never a second Moth call');
});

// Review 9cd83d2 P3-1: tests that pin each fix (mutations w1, w3, w5, w7, w8), and P3-2 (no stale price after an over-cap turn).
import {mothPrice} from './moth.mjs';
const chatCount = f => f.state.calls.filter(c => c.url.endsWith('/chat/completions')).length;

test('w3: a statused error that isn\'t the City\'s own, thrown after Moth charged, keeps the claim (one Moth call, ever)', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const db = f.deps.db, broken = {...db, prepare: sql => { const q = db.prepare(sql); if (!/^UPDATE njc_compute_ledger/.test(sql)) return q;
    return {...q, bind: () => ({run: async () => { throw Object.assign(Error('boom'), {status: 503}); }})}; }};
  await assert.rejects(brainThink(12, {id: 'msg-7000-abcd', messages: ask}, {...f.deps, db: broken}, {runtime: true}), e => e.ran === 'maybe' && e.plain !== true);
  await assert.rejects(brainThink(12, {id: 'msg-7000-abcd', messages: ask}, f.deps, {runtime: true}), e => e.status === 409);
  assert.equal(chatCount(f), 1, 'exactly one Moth call');
});

test('w1: too little time is refused before the claim is even inserted', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  let claims = 0;
  const db = f.deps.db, spy = {...db, prepare: sql => { const q = db.prepare(sql); if (!/INSERT OR IGNORE INTO njc_brain_think/.test(sql)) return q;
    return {...q, bind: (...a) => { const b = q.bind(...a); return {...b, run: async () => { claims++; return b.run(); }}; }}; }};
  await assert.rejects(brainThink(12, {id: 'msg-7100-abcd', messages: ask, budgetMs: 80_000}, {...f.deps, db: spy}, {runtime: true, started: f.state.clock - 70_000}), /wasn't time left/);
  assert.equal(claims, 0); assert.equal(chatCount(f), 0);
});

test('w5: a key read failing with a raw (non-City) error is never shown as the Moth status note', async t => {
  const f = fixture(t);
  await f.connect();
  const db = f.deps.db, broken = {...db, prepare: sql => (/FROM njc_moth_keys/.test(sql) ? {bind: () => ({first: async () => { throw Object.assign(Error('D1 raw text'), {status: 503}); }})} : db.prepare(sql))};
  const {mothStatus} = await import('./moth.mjs');
  await assert.rejects(mothStatus(12, {...f.deps, db: broken}), /D1 raw text/);
  const s = await brainStatus(12, {}, {...f.deps, db: broken});
  assert.deepEqual(s.moth, {connected: null}); assert.ok(!JSON.stringify(s).includes('D1 raw text'));
});

test('w7: the Moth call is capped at what is left after the reserve writes (deadline - now - 1 s)', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  const seq = [], orig = AbortSignal.timeout;
  AbortSignal.timeout = ms => { seq.push(['timeout', ms]); return orig.call(AbortSignal, ms); };
  t.after(() => { AbortSignal.timeout = orig; });
  const db = f.deps.db, slow = {...db, prepare: sql => { const q = db.prepare(sql); if (!/INSERT INTO njc_compute_ledger/.test(sql)) return q;
    return {...q, bind: (...a) => { const b = q.bind(...a); return {...b, run: async () => { f.state.clock += 5_000; return b.run(); }}; }}; }};
  const fetcher = async (url, init) => { seq.push(['fetch', String(url)]); return f.deps.fetcher(url, init); };
  const r = await brainThink(12, {id: 'msg-7200-abcd', messages: ask, budgetMs: 20_000}, {...f.deps, db: slow, fetcher}, {runtime: true});
  assert.equal(r.text, 'Thinking on Moth.');
  const i = seq.findIndex(([k, v]) => k === 'fetch' && v.endsWith('/chat/completions'));
  const cap = seq.slice(0, i).filter(([k]) => k === 'timeout').at(-1)?.[1];
  assert.equal(cap, 14_000, 'budget 20 s, 5 s spent in the writes: 15 s left, minus the 1 s margin');
});

test('w8 + P3-2: an over-cap answer near the deadline skips the fresh price read and drops the cached price', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  f.state.chat.charged = '99999999'; // far above any reservation: an over-cap answer
  const fetcher = async (url, init) => { if (String(url).endsWith('/chat/completions')) f.state.clock += 15_000; return f.deps.fetcher(url, init); };
  const deps = {...f.deps, fetcher};
  await brainThink(12, {id: 'msg-7300-abcd', messages: ask, budgetMs: 20_000}, deps, {runtime: true});
  const models = () => f.state.calls.filter(c => c.url.endsWith('/models')).length;
  const afterChat = f.state.calls.slice(f.state.calls.findIndex(c => c.url.endsWith('/chat/completions'))).filter(c => c.url.endsWith('/models')).length;
  assert.equal(afterChat, 0, 'about 5 s left: no fresh read inside the turn');
  const before = models();
  await mothPrice('claude-haiku-5.5', deps);
  assert.equal(models(), before + 1, 'the cached price was dropped: the next read goes to Moth');
});

// Review 58bea1e P3-1b/c and P3-2: drop first (a failed fresh read keeps nothing), a read in flight during a drop is not cached,
// and the no-reply over-cap path drops too.
import {dropPrices} from './moth.mjs';
test('a failed fresh read after an over-cap answer keeps no stale list: the next read goes to Moth', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  f.state.chat.charged = '99999999';
  const fetcher = async (url, init) => { const r = await f.deps.fetcher(url, init); if (String(url).endsWith('/chat/completions')) f.state.models = false; return r; };
  const deps = {...f.deps, fetcher};
  await brainThink(12, {id: 'msg-8000-abcd', messages: ask}, deps, {runtime: true});
  f.state.models = true;
  const models = () => f.state.calls.filter(c => c.url.endsWith('/models')).length, before = models();
  await mothPrice('claude-haiku-5.5', deps);
  assert.equal(models(), before + 1, 'the failed refresh left no cached list behind');
});

test('a price read in flight when the list is dropped is used but never put back into the cache', async t => {
  const f = fixture(t);
  let release;
  const gate = new Promise(r => { release = r; });
  const fetcher = async (url, init) => { if (String(url).endsWith('/models')) await gate; return f.deps.fetcher(url, init); };
  const deps = {...f.deps, fetcher};
  const inFlight = mothPrice('claude-haiku-5.5', deps);
  dropPrices(fetcher);
  release();
  assert.ok((await inFlight)?.outUsd > 0, 'the caller still gets its price');
  const models = () => f.state.calls.filter(c => c.url.endsWith('/models')).length, before = models();
  await mothPrice('claude-haiku-5.5', deps);
  assert.equal(models(), before + 1, 'not cached: the next read goes to Moth');
  await mothPrice('claude-haiku-5.5', deps);
  assert.equal(models(), before + 1, 'a read started after the drop is cached (review f3e57e7 P3-2)');
});

test('the no-reply over-cap path near the deadline drops the cached price too', async t => {
  const f = fixture(t);
  await f.connect(); await f.setPool('moth', 'claude-haiku-5.5');
  f.state.chat.charged = '99999999'; f.state.chat.text = null; // Moth billed far above the reservation and sent no reply
  const fetcher = async (url, init) => { if (String(url).endsWith('/chat/completions')) f.state.clock += 15_000; return f.deps.fetcher(url, init); };
  const deps = {...f.deps, fetcher};
  await assert.rejects(brainThink(12, {id: 'msg-8100-abcd', messages: ask, budgetMs: 20_000}, deps, {runtime: true}), /If it ran/);
  const afterChat = f.state.calls.slice(f.state.calls.findIndex(c => c.url.endsWith('/chat/completions'))).filter(c => c.url.endsWith('/models')).length;
  assert.equal(afterChat, 0, 'about 5 s left: no fresh read inside the turn');
  const models = () => f.state.calls.filter(c => c.url.endsWith('/models')).length, before = models();
  await mothPrice('claude-haiku-5.5', deps);
  assert.equal(models(), before + 1, 'dropped: the next read goes to Moth');
});
