// The verified text lane (phala-lane.mjs + cat-market.mjs textOrder; tg/briefs/phala-text-lane.md): dark without the key or
// a fresh attestation pass; a valid answer settles only after its signed receipt checks out; tampered, stale and unverified
// receipts never settle; the daily caps (City-wide and per Cat) are reserved inside the verified work; privacy mode refuses;
// every order is bound to its payer. A mock host signs receipts with a test Ed25519 key in the keyset's format
// (jobs/phala/attest.mjs writes njc_phala_keyset). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ed25519} from '@noble/curves/ed25519';
import {d1} from './test-d1.mjs';
import {payeeOf} from './cat-intel.mjs';
import {catModels, catQuote, marketConfig, marketRows, orderTotals, textOrder, textStatus, SPLIT} from './cat-market.mjs';
import {phalaConfig, jcsBytes, sha256Hex, checkReceipt, femtoOf, costMicroOf, _resetPhala, KEYSET_FRESH_S} from './phala-lane.mjs';

globalThis.fetch = async u => { throw new TypeError('offline: ' + String(u)); };
const NOW = 1_796_760_000, API = 'https://inference.phala.com/v1';
const HOUSE = '0x' + '31'.repeat(20), BUYER = '0x' + '33'.repeat(20), OTHER = '0x' + '44'.repeat(20), CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const FP = '0x' + 'a1'.repeat(32), KEY_ID = 'dstack-kms-receipt-ed25519-v1';
const DIGEST = 'sha256:' + 'd9'.repeat(32), OLD_DIGEST = 'sha256:' + 'fe'.repeat(32);
const SIGNER = ed25519.utils.randomPrivateKey(), FORGER = ed25519.utils.randomPrivateKey();
const hex = b => Buffer.from(b).toString('hex');
const sha = async b => 'sha256:' + await sha256Hex(typeof b === 'string' ? new TextEncoder().encode(b) : b);
const MODEL = 'qwen/qwen4-35b-a3b';
const MODELS = [
  {id: MODEL, input_modalities: ['text'], output_modalities: ['text'], context_length: 1048576, max_output_length: 65536, is_tee: true,
    pricing: {prompt: '0.00000006', completion: '0.00000036', input_cache_read: '0.000000003'}},
  {id: 'phala/qwen4-35b-a3b-uncensored', input_modalities: ['text'], output_modalities: ['text'], context_length: 1048576, is_tee: true, pricing: {prompt: '0.00000006', completion: '0.00000036'}},
  {id: 'openai/whisper-large-v3', input_modalities: ['audio'], output_modalities: ['text'], is_tee: true, pricing: {prompt: '0', completion: '0', audio_transcription: '0.0001'}},
  {id: 'black-forest-labs/flux.2-klein-4b', input_modalities: ['text'], output_modalities: ['image'], is_tee: true, pricing: {prompt: '0', completion: '0', image_generation: '0.015'}}];
const ASK = {model: 'verified/' + MODEL, messages: [{role: 'user', content: 'hello'}], max_tokens: 100};
// 'hello' = 5 bytes + 8 framing + 16 margin = 29 tokens in; 100 out: 29 x 0.06 + 100 x 0.36 micro = 37.74 -> 38 micro.
// The fee is 20% of that, at least 0.001 USDG: 1000 micro. The price is 1038 micro.
const COST = 38n, FEE = 1_000n, PRICE = 1_038n;

// One world per test: D1 with the attested keyset, the mock host, and an x402 charge that verifies, runs the work, then settles.
function world(t, {key = 'test-key', cap, catCap, keysetAge = 60, privacy = 'off', settle = 'ok', host = {}, tiers = {}} = {}) {
  _resetPhala();
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  const db = d1(raw);
  db.batch = async stmts => { raw.exec('BEGIN'); try { for (const s of stmts) await s.run(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } };
  raw.exec('CREATE TABLE njc_phala_keyset(digest TEXT PRIMARY KEY, keys TEXT NOT NULL, not_after INTEGER NOT NULL, compose TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL)');
  const keys = JSON.stringify([{key_id: KEY_ID, public_key: hex(ed25519.getPublicKey(SIGNER))}]);
  raw.prepare('INSERT INTO njc_phala_keyset VALUES (?,?,?,?,?,?)').run(DIGEST, keys, NOW + 30 * 86400, 'c0', NOW - 7200, NOW - keysetAge);
  const log = [], sent = [], charges = [];
  const evidence = new TextEncoder().encode('upstream quote bytes');
  const session = {api_version: 'aci/1', established_at: NOW - 3600, expires_at: NOW + 3600, evidence: {digest: null, data: 'data:application/octet-stream;base64,' + Buffer.from(evidence).toString('base64')}};
  const state = {models: MODELS, host};
  const fetcher = async (url, init = {}) => {
    url = String(url);
    if (url === API + '/models') return Response.json({data: state.models});
    if (url === API + '/chat/completions' && init.method === 'POST') {
      log.push('host');
      sent.push({auth: init.headers.authorization, type: init.headers['content-type'], body: init.body});
      if (state.host.status) return new Response('{"error":"busy"}', {status: state.host.status});
      const answer = JSON.stringify({id: 'chatcmpl-h1', object: 'chat.completion', model: MODEL, provider: 'host-internal',
        choices: [{index: 0, message: {role: 'assistant', content: 'Hi there.'}, finish_reason: 'stop'}], usage: {prompt_tokens: 12, completion_tokens: 4, total_tokens: 16}});
      session.evidence.digest = await sha(evidence);
      const sid = state.host.badSession ? 'ab'.repeat(32) : await sha256Hex(jcsBytes(session));
      const receipt = {api_version: 'aci/1', receipt_id: 'r-1', chat_id: 'chatcmpl-h1', model: MODEL, workload_keyset_digest: state.host.digest || DIGEST,
        endpoint: '/v1/chat/completions', method: 'POST', served_at: NOW - 1, key_id: KEY_ID,
        event_log: [{type: 'request.received', body_hash: await sha(init.body)},
          {type: 'upstream.verified', result: state.host.unverified ? 'unverified' : 'verified', required: true, session_id: sid},
          {type: 'response.returned', body_hash: await sha(state.host.tamper ? answer.replace('Hi', 'Yo') : answer)}]};
      receipt.signature = hex(ed25519.sign(jcsBytes(receipt), state.host.forge ? FORGER : SIGNER));
      state.receipt = receipt; state.session = session;
      return new Response(state.host.tamperAfter ? answer.replace('Hi', 'Yo') : answer, {status: 200, headers: {'content-type': 'application/json', 'x-receipt-id': 'r-1'}});
    }
    if (url === API + '/aci/receipts/r-1') { log.push('receipt'); assert.equal(init.headers.authorization, 'Bearer test-key', 'the receipt is read with the City key'); return Response.json(state.receipt); }
    if (url.startsWith(API + '/aci/sessions/')) { log.push('session'); assert.equal(init.headers.authorization, undefined, 'the session record is public'); return Response.json(state.session); }
    throw new TypeError('offline: ' + url);
  };
  const mode = {settle};
  // x402Charge's shape: the 402 offer with no work; with work, the work, then settle (ok, refused, unclear).
  const charge = async (terms, work) => {
    const c = {terms, settled: false}; charges.push(c);
    if (!work) return new Response(JSON.stringify({x402Version: 1, error: 'Payment required', accepts: [{payTo: terms.payTo, maxAmountRequired: String(terms.micro)}]}), {status: 402});
    if (mode.beforeWork) await mode.beforeWork();
    log.push('work');
    let result; try { result = await work(); } catch (e) { return new Response(JSON.stringify({error: e.message, paid: false}), {status: 503}); }
    if (mode.settle === 'refuse') return new Response(JSON.stringify({x402Version: 1, error: 'The payment was refused.'}), {status: 402});
    if (mode.settle === 'unclear') throw Error('Settlement needs checking.');
    log.push('settle'); c.settled = true;
    return {st: {transaction: '0x' + 'ee'.repeat(32), payer: terms.exactPayer}, paidTo: terms.payTo, network: 'robinhood', result};
  };
  const env = {PHALA_API_KEY: key, ...(cap != null ? {PHALA_DAILY_CAP_USDC: cap} : {}), ...(catCap != null ? {ROUTER_CAT_DAILY_USDG: catCap} : {})};
  const deps = {db, fetcher, clock: () => NOW * 1000, config: marketConfig({ROUTER_HOUSE_CATS: '1', ROUTER_HOUSE_FEE_BPS: '2000'}),
    control: async () => ({root: HOUSE, fingerprint: FP}), isHouse: a => a === HOUSE, tierOf: async a => ({level: tiers[a] ?? 0, verified: true}),
    seatFor: async () => null, privacyOf: async () => { if (privacy === 'unreadable') throw Error('D1 down'); return {on: privacy === 'on'}; },
    charge, phala: phalaConfig(env), cityPayTo: CITY, sleep: async () => {}};
  return {raw, db, deps, log, sent, charges, mode, state};
}
const pay = (w, body = ASK, payer = BUYER) => textOrder(1, body, payer, {...w.deps, paying: true});
const row = (w, sql = 'SELECT * FROM njc_cat_market_orders') => w.raw.prepare(sql).get();

test('pricing is exact: per-token decimal strings, rounded up to whole micro-USDG', () => {
  assert.equal(femtoOf('0.00000006'), 60_000_000n);
  assert.equal(femtoOf('0.000000003'), 3_000_000n);
  assert.equal(femtoOf('1e-7'), null, 'only plain decimals');
  assert.equal(costMicroOf({inFemto: femtoOf('0.00000006'), outFemto: femtoOf('0.00000036')}, 29, 100), COST);
  assert.equal(costMicroOf({inFemto: 1n, outFemto: 1n}, 1, 1), 1n, 'at least 1 micro');
});

test('no key: the lane is dark: no verified/* listed, no chat kind, a chat order or estimate is refused, never offered a payment', async t => {
  const w = world(t, {key: ''});
  const m = await catModels(1, w.deps);
  assert.ok(!m.data.some(x => String(x.id).startsWith('verified/')), 'no verified text listed');
  assert.ok(!m.njc.kinds.includes('chat'));
  assert.deepEqual(m.njc.lanes.map(l => l.lane), ['direct']);
  await assert.rejects(catQuote(1, {kind: 'chat'}, w.deps), e => e.code === 'no_live_source');
  await assert.rejects(textOrder(1, ASK, BUYER, w.deps), e => e.code === 'no_live_source' && e.status === 503);
  await assert.rejects(pay(w), e => e.code === 'no_live_source');
  assert.equal(w.charges.length, 0);
  assert.equal(w.sent.length, 0, 'nothing reached the host');
  assert.equal(JSON.stringify(phalaConfig({PHALA_API_KEY: 'sk-secret'}), (k, v) => typeof v === 'bigint' ? String(v) : v).includes('sk-secret'), false, 'the key never serializes');
});

test('a stale attestation (last pass 30 minutes ago or more) or a missing keyset darkens the lane too', async t => {
  for (const age of [KEYSET_FRESH_S, KEYSET_FRESH_S + 600]) {
    const w = world(t, {keysetAge: age});
    assert.ok(!(await catModels(1, w.deps)).data.some(x => String(x.id).startsWith('verified/')), `${age} s old`);
    await assert.rejects(pay(w), e => e.code === 'no_live_source');
    assert.equal(w.charges.length, 0);
  }
  const w = world(t);
  w.raw.exec('DROP TABLE njc_phala_keyset');
  await assert.rejects(pay(w), e => e.code === 'no_live_source');
});

test('live: the Cat lists only the host\'s text models, never under the host\'s name; the 402 is to the City at cost + fee, bound to the payer', async t => {
  const w = world(t);
  const m = await catModels(1, w.deps);
  assert.deepEqual(m.data.filter(x => x.kind === 'chat').map(x => x.id), ['verified/' + MODEL], 'text in and out only; the host\'s own variants left out');
  assert.ok(m.njc.kinds.includes('chat'));
  assert.deepEqual(m.njc.lanes[0], {kinds: ['chat'], ...SPLIT.verified});
  assert.doesNotMatch(JSON.stringify(m), /phala/i);
  const offer = await textOrder(1, ASK, BUYER, {...w.deps, paying: false});
  assert.equal(offer.response.status, 402);
  const [c] = w.charges;
  assert.deepEqual([c.terms.payTo, c.terms.micro, c.terms.exactPayer], [CITY, PRICE, BUYER]);
  assert.doesNotMatch(c.terms.description, /phala/i);
  assert.match(c.terms.description, /attested model host/);
  assert.equal(w.sent.length, 0, 'the offer asks nothing of the host');
  const est = await catQuote(1, {kind: 'chat', payer: BUYER}, w.deps);
  assert.equal(est.payTo, CITY);
  assert.deepEqual(est.models.map(x => x.model), ['verified/' + MODEL]);
  assert.deepEqual([est.models[0].input, est.models[0].output], ['0.060000', '0.360000'], 'USDG per million tokens');
});

test('a paid order: the host is asked with the City key after the payment verifies; it settles only after the receipt checks out; the fee is owed to the Cat\'s payee', async t => {
  const w = world(t);
  const out = await pay(w);
  assert.deepEqual(w.log, ['work', 'host', 'receipt', 'session', 'settle'], 'settle comes last, after the checked receipt');
  assert.equal(w.sent[0].auth, 'Bearer test-key');
  assert.equal(w.sent[0].type, 'application/json');
  const asked = JSON.parse(new TextDecoder().decode(w.sent[0].body));
  assert.deepEqual(asked, {model: MODEL, messages: [{role: 'user', content: 'hello'}], max_tokens: 100, stream: false}, 'the model only: no tools, no holder data');
  assert.equal(out.body.choices[0].message.content, 'Hi there.');
  assert.equal(out.body.model, 'verified/' + MODEL);
  assert.equal(out.body.provider, undefined, 'the host\'s own fields are not passed on');
  assert.equal(out.body.njc.settlement, 'settled');
  assert.equal(out.body.njc.verified.receipt, 'r-1');
  assert.equal(out.body.njc.verified.keyset, DIGEST);
  const o = row(w);
  assert.deepEqual([o.status, o.lane, o.kind, o.payer, o.cost_micro, o.fee_micro, o.price_micro, o.pay_tx], ['filled', 'verified', 'chat', BUYER, 38, 1000, 1038, '0x' + 'ee'.repeat(32)]);
  const p = row(w, 'SELECT * FROM njc_cat_market_payouts');
  assert.deepEqual([p.order_id, p.cat, p.payee, p.fee_micro, p.status, p.out_tx], [o.id, 1, payeeOf(1), 1000, 'owed', null], 'owed to CatPayees (90/10), paid by a signed payout later');
  const totals = await orderTotals(w.db);
  assert.deepEqual([totals.ordersFilled, totals.usdgGross, totals.usdgFeesOwedByCity, totals.usdgPaidToSources], [1, '0.001000', '0.001000', '0.000038']);
  const st = await textStatus(1, o.id, w.deps);
  assert.deepEqual([st.status, st.charged], ['filled', 'yes']);
  const board = await marketRows(w.deps);
  assert.deepEqual(board[0].lanes.map(l => l.lane), ['verified', 'direct']);
});

test('a Headliner pays the cost only: no fee, so nothing is owed to the payee', async t => {
  const w = world(t, {tiers: {[BUYER]: 4}});
  await pay(w);
  assert.equal(w.charges[0].terms.micro, COST);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_cat_market_payouts').get().n, 0);
});

test('a tampered or forged receipt, unverified serving or a session that doesn\'t check out: never settles; the order stays counted', async t => {
  for (const host of [{tamper: true}, {tamperAfter: true}, {forge: true}, {unverified: true}, {badSession: true}]) {
    const w = world(t, {host});
    const r = await pay(w);
    assert.equal(r.response.status, 503, JSON.stringify(host));
    assert.match((await r.response.json()).error, /signed receipt did not check out/);
    assert.ok(!w.log.includes('settle'), `${JSON.stringify(host)}: no settlement`);
    assert.equal(row(w).status, 'spent', 'the host was asked: counted against the caps');
    assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_cat_market_payouts').get().n, 0);
  }
});

test('a receipt bound to a keyset whose last pass is stale is refused, even while another keyset is fresh', async t => {
  const w = world(t, {host: {digest: OLD_DIGEST}});
  w.raw.prepare('INSERT INTO njc_phala_keyset VALUES (?,?,?,?,?,?)').run(OLD_DIGEST, w.raw.prepare('SELECT keys FROM njc_phala_keyset').get().keys, NOW + 86400, 'c0', NOW - 90000, NOW - KEYSET_FRESH_S - 1);
  const r = await pay(w);
  assert.equal(r.response.status, 503);
  assert.match((await r.response.json()).error, /keyset stale/);
  assert.ok(!w.log.includes('settle'));
});

test('the receipt check itself: each field it binds', async t => {
  const w = world(t);
  await pay(w);
  const base = {receipt: w.state.receipt, keyset: w.raw.prepare('SELECT * FROM njc_phala_keyset').get(), session: w.state.session, sent: w.sent[0].body,
    got: new TextEncoder().encode(JSON.stringify({id: 'chatcmpl-h1', object: 'chat.completion', model: MODEL, provider: 'host-internal',
      choices: [{index: 0, message: {role: 'assistant', content: 'Hi there.'}, finish_reason: 'stop'}], usage: {prompt_tokens: 12, completion_tokens: 4, total_tokens: 16}})), now: NOW};
  assert.equal((await checkReceipt(base)).ok, true);
  const resign = r => { const {signature, ...u} = r; return {...u, signature: hex(ed25519.sign(jcsBytes(u), SIGNER))}; };
  const cases = {
    'request hash': {sent: new TextEncoder().encode('{"model":"other"}')},
    'response hash': {got: new TextEncoder().encode('{}')},
    signature: {receipt: {...w.state.receipt, served_at: NOW - 2}},
    'served_at': {receipt: resign({...w.state.receipt, served_at: NOW - 3600})},
    endpoint: {receipt: resign({...w.state.receipt, endpoint: '/v1/embeddings'})},
    api_version: {receipt: resign({...w.state.receipt, api_version: 'aci/2'})},
    'keyset digest': {keyset: {...base.keyset, digest: OLD_DIGEST}},
    'keyset stale': {now: NOW + KEYSET_FRESH_S},
    'receipt key': {keyset: {...base.keyset, keys: JSON.stringify([{key_id: 'other', public_key: '00'.repeat(32)}])}},
    session: {session: {...w.state.session, expires_at: NOW - 10}},
  };
  for (const [why, change] of Object.entries(cases)) assert.equal((await checkReceipt({...base, ...change})).why, why, why);
});

test('the City-wide daily cap (PHALA_DAILY_CAP_USDC, default 2) and the per-Cat cap refuse before any payment', async t => {
  assert.equal(phalaConfig({PHALA_API_KEY: 'k'}).capMicro, 2_000_000n);
  const w = world(t, {cap: '0.00005'});
  await pay(w);
  await assert.rejects(pay(w), e => e.status === 429 && e.code === 'daily_cap', '38 + 38 micro is over a 50 micro cap');
  assert.equal(w.charges.length, 1);
  const c = world(t, {catCap: '0.00003'});
  await assert.rejects(textOrder(1, ASK, BUYER, c.deps), e => e.code === 'daily_cap');
});

test('the day\'s budget is reserved inside the verified work: an order that loses the race is refused before the host is asked', async t => {
  const w = world(t, {cap: '0.00005'});
  // Another order takes the budget between this request's quote and its payment's verification.
  w.mode.beforeWork = async () => w.raw.prepare("INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,cost_micro,fee_micro,price_micro,tier,status,day,at) VALUES ('mo_other',1,'cat:1','chat','verified',40,0,40,0,'filled',?,?)")
    .run(new Date(NOW * 1000).toISOString().slice(0, 10), NOW);
  const r = await pay(w);
  assert.equal(r.response.status, 503);
  assert.match((await r.response.json()).error, /sold all the model text/);
  assert.equal(w.sent.length, 0, 'the host was not asked');
  assert.ok(!w.log.includes('settle'));
});

test('privacy mode refuses model text (and doesn\'t list it); an unreadable setting refuses too', async t => {
  for (const privacy of ['on', 'unreadable']) {
    const w = world(t, {privacy});
    await assert.rejects(pay(w), e => e.status === 403 && e.code === 'privacy_mode', privacy);
    await assert.rejects(catQuote(1, {kind: 'chat'}, w.deps), e => e.code === 'privacy_mode');
    assert.ok(!(await catModels(1, w.deps)).njc.kinds.includes('chat'), `${privacy}: not listed`);
    assert.equal(w.charges.length, 0);
  }
});

test('every order names its payer (X-PAYER), so its settlement is strict', async t => {
  const w = world(t);
  await assert.rejects(textOrder(1, ASK, null, {...w.deps, paying: false}), e => e.status === 400 && e.code === 'payer_required');
  await assert.rejects(pay(w, ASK, ''), e => e.code === 'payer_required');
  await assert.rejects(pay(w, ASK, 'not-a-wallet'), e => e.status === 400);
  assert.equal(w.charges.length, 0);
});

test('the fill re-reads the live rate and never pays the host above the quoted price', async t => {
  const w = world(t);
  w.mode.beforeWork = async () => { w.state.models = [{...MODELS[0], pricing: {prompt: '0.00000006', completion: '0.00000072'}}]; };
  const r = await pay(w);
  assert.equal(r.response.status, 503);
  assert.match((await r.response.json()).error, /live price/);
  assert.equal(w.sent.length, 0, 'the host was not asked');
  assert.equal(row(w).status, 'unasked', 'its reservation is given back');
  const used = w.raw.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE status IN ('filling','filled','check','spent')").get().n;
  assert.equal(used, 0);
});

test('a host error is never settled; the order stays counted (the host may have billed it)', async t => {
  const w = world(t, {host: {status: 500}});
  const r = await pay(w);
  assert.equal(r.response.status, 503);
  assert.ok(!w.log.includes('settle'));
  assert.equal(row(w).status, 'spent');
});

test('a payment refused after the answer was made: not charged, counted, and the payer is refused for the rest of the day', async t => {
  const w = world(t, {settle: 'refuse'});
  const r = await pay(w);
  assert.equal(r.response.status, 402);
  assert.equal(row(w).status, 'spent');
  w.mode.settle = 'ok';
  await assert.rejects(pay(w), e => e.code === 'payer_unsettled');
  await pay(w, ASK, OTHER);
  assert.equal(w.raw.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE status='filled'").get().n, 1, 'another wallet still buys');
});

test('an unclear settlement: the buyer gets the answer it signed for, marked unconfirmed; the order is kept for checking', async t => {
  const w = world(t, {settle: 'unclear'});
  const out = await pay(w);
  assert.equal(out.body.choices[0].message.content, 'Hi there.');
  assert.match(out.body.njc.settlement, /^unconfirmed/);
  const o = row(w);
  assert.equal(o.status, 'check');
  const st = await textStatus(1, o.id, w.deps);
  assert.equal(st.charged, 'unknown');
  await assert.rejects(textStatus(2, o.id, w.deps), e => e.status === 404, 'another Cat\'s address does not read it');
});

test('the request: the model only, text only, bounded', async t => {
  const w = world(t);
  for (const [body, re] of [[{...ASK, model: MODEL}, /verified/], [{...ASK, model: 'verified/phala/qwen4-35b-a3b-uncensored'}, /verified/], [{...ASK, tools: [{type: 'function'}]}, /Tools/],
    [{...ASK, stream: true}, /stream/], [{...ASK, max_tokens: 4096}, /max_tokens/], [{...ASK, messages: [{role: 'tool', content: 'x'}]}, /role/],
    [{...ASK, messages: [{role: 'user', content: [{type: 'image_url', image_url: {url: 'x'}}]}]}, /text only/]]) {
    await assert.rejects(textOrder(1, body, BUYER, w.deps), e => e.status >= 400 && re.test(e.message), JSON.stringify(body).slice(0, 80));
  }
  assert.equal(w.charges.length, 0);
});
