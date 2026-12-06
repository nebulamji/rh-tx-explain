// Cat markets (cat-market.mjs; tg/briefs/monday-router.md): per-tier pricing, payTo = payeeOf(cat), settlement only on
// success, outside callers get the model only, house-only fronting, daily caps, the holder's signed fee, the media lane.
// Real signatures (noble), the City's own signedBy (legs.mjs), sqlite standing in for D1, the real box poller
// (router-box.mjs) filling model-text orders against the same sqlite; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {payeeOf} from './cat-intel.mjs';
import {authDigest} from './texel.mjs';
import {tick} from './router-box.mjs';
import {feeFor, chatRequest, chatOrder, catQuote, catModels, feeText, setFee, mediaQuote, mediaOrder, mediaStatus, marketConfig, marketTables, marketRows, orderTotals,
  _resetSupply, _resetTexel, TIER_KEEP_BPS, SPLIT} from './cat-market.mjs';

globalThis.fetch = async u => { throw new TypeError('offline: ' + String(u)); };
const hex = b => '0x' + Buffer.from(b).toString('hex');
const keyOf = byte => Uint8Array.from(Buffer.alloc(32, byte));
const addrOf = priv => hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12));
const wallet = byte => { const priv = keyOf(byte); return {priv, address: addrOf(priv),
  signMessage: async message => { const s = secp256k1.sign(personalHash(message), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); },
  signAuth: auth => { const s = secp256k1.sign(authDigest(auth), priv); return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16); }}; };
const HOUSE = wallet(0x31), HOLDER = wallet(0x32), BUYER = wallet(0x33), RICH = wallet(0x34);
const FP = '0x' + 'a1'.repeat(32), FP2 = '0x' + 'b2'.repeat(32), NOW = 1_796_300_000;
function d1(raw) {
  return {prepare(sql) { const run = args => { const r = raw.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => raw.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: raw.prepare(sql).all(...args)})}),
      // D1 runs an unbound statement too: first/all read, run executes (DDL or not)
      run: async () => { if (/^\s*(CREATE|DROP|ALTER)/i.test(sql)) { raw.exec(sql); return {meta: {changes: 0}}; } return run([]); },
      first: async () => raw.prepare(sql).get() ?? null, all: async () => ({results: raw.prepare(sql).all()})}; }};
}
const boxD1 = raw => async (sql, params = []) => /^\s*SELECT/i.test(sql) ? {results: raw.prepare(sql).all(...params), changes: 0} : {results: [], changes: Number(raw.prepare(sql).run(...params).changes)};

const SELLERS = [{service: 'deepseek-v3', peerId: '0x' + 'a1'.repeat(20), inputUsdPerMillion: 0.5, outputUsdPerMillion: 2},
  {service: 'deepseek-v3', peerId: '0x' + 'b2'.repeat(20), inputUsdPerMillion: 0.3, outputUsdPerMillion: 1},
  {service: 'deepseek-v3', peerId: '0x' + 'c3'.repeat(20), inputUsdPerMillion: 0, outputUsdPerMillion: 0}, // a stake-gated free tier: never priced
  {service: 'big-model', peerId: '0x' + 'd4'.repeat(20), inputUsdPerMillion: 900, outputUsdPerMillion: 900}];
const MODELS = [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image'}, {id: 'chatterbox-turbo', kind: 'voice', priceUsd: 0.06, unit: '1,000 characters'}];
const CREDITS = '0x0F9Ca8534Fe3E2282d3E483861319381219445f0';
const required = amount => btoa(JSON.stringify({x402Version: 2, resource: {url: 'https://texel.run/api/v1/outputs'},
  accepts: [{scheme: 'exact', network: 'eip155:4663', amount, asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: CREDITS, maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}}]}));

// One world per test: the City's D1, AntSeed's market, Texel, the box's gateway, and an x402 that settles after work.
function world(t, {gateway = 'ok', relay = 201, tiers = {}, holders = {}, cfg = {}, settle = 'ok', seated = {}, nonceTx = null} = {}) {
  _resetSupply(); _resetTexel();
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  const db = d1(raw), forwarded = [], relayed = [], charges = [];
  const fetcher = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith('https://antscan.co/')) return Response.json({offerings: SELLERS});
    if (url === 'https://texel.run/api/v1/models') return Response.json({data: MODELS});
    if (url === 'https://texel.run/api/v1/outputs' && init.method === 'POST') {
      const pay = init.headers['PAYMENT-SIGNATURE'];
      if (!pay) return new Response('{}', {status: 402, headers: {'payment-required': required('18900')}});
      relayed.push(JSON.parse(atob(pay)));
      if (relay !== 201) return new Response('{}', {status: relay});
      return Response.json({id: 'img_abcdef12'}, {status: 201, headers: {'payment-response': btoa(JSON.stringify({success: true, transaction: '0x' + 'ab'.repeat(32)}))}});
    }
    throw new TypeError('offline: ' + url);
  };
  const gw = async (url, init = {}) => {
    if (url.endsWith('/models')) return new Response('{}', {status: gateway === 'down' ? 503 : 200});
    forwarded.push({headers: init.headers, body: JSON.parse(init.body)});
    if (gateway === 'fail') return new Response('{}', {status: 502});
    return Response.json({id: 'up-1', choices: [{message: {content: 'Downbeat.'}, finish_reason: 'stop'}], usage: {prompt_tokens: 9, completion_tokens: 2, total_tokens: 11}});
  };
  const box = (beat = false) => tick({d1: boxD1(raw), key: 'test-key', fetcher: gw, now: NOW * 1000, beat});
  // x402Charge's shape: the 402 offer with no work; with work, verify (or a rejection before any work), the work, then
  // settle: ok, refused (a fresh 402 after the work ran) or unclear (it throws after the work ran).
  const mode = {settle};
  const charge = async (terms, work) => {
    const c = {terms, settled: false}; charges.push(c);
    if (!work || mode.settle === 'prework') return new Response(JSON.stringify({x402Version: 1, error: 'Payment required', accepts: [{payTo: terms.payTo, maxAmountRequired: String(terms.micro)}]}), {status: 402});
    let result; try { result = await work(); } catch (e) { return new Response(JSON.stringify({error: e.message, paid: false}), {status: 503}); }
    if (mode.settle === 'refuse') return new Response(JSON.stringify({x402Version: 1, error: 'The payment was refused.'}), {status: 402});
    if (mode.settle === 'unclear') throw Error('Settlement needs checking.');
    c.settled = true;
    return {st: {transaction: '0x' + 'ee'.repeat(32), payer: terms.exactPayer || BUYER.address}, paidTo: terms.payTo, network: 'robinhood', result};
  };
  const control = {1: {root: HOUSE.address, fingerprint: FP}, 7: {root: HOLDER.address, fingerprint: FP}, ...holders};
  const deps = {db, fetcher, clock: () => NOW * 1000, config: marketConfig({ROUTER_HOUSE_CATS: '1', ROUTER_HOUSE_FEE_BPS: '2000', ROUTER_CHAT: 'on', ...cfg}),
    control: async cat => control[cat] || {root: '0x' + '99'.repeat(20), fingerprint: FP}, isHouse: a => a === HOUSE.address,
    signedBy: (account, message, signature) => signedBy('rh', account, message, signature), tierOf: async a => ({level: tiers[a] ?? 0}),
    isKey: async () => true, charge, boxWaitMs: 2000, boxPollMs: 400, sleep: () => box(false), seatFor: async cat => seated[cat] || null,
    rpc: async (m, p) => m === 'eth_blockNumber' ? '0x100000' : m === 'eth_getLogs' ? (nonceTx ? [{transactionHash: nonceTx, removed: false}] : []) : null};
  return {raw, db, deps, forwarded, relayed, charges, box, mode};
}
const ask = (extra = {}) => ({model: 'deepseek-v3', messages: [{role: 'user', content: 'hello'}], max_tokens: 512, ...extra});

test('per-tier pricing: the holder\'s fee is cut by the buyer\'s $JAZZ tier, never the cost', () => {
  assert.deepEqual(TIER_KEEP_BPS, [10_000, 7_500, 5_000, 2_500, 0]);
  const fees = [0, 1, 2, 3, 4].map(l => feeFor(1_000_000n, 2000, l).feeMicro);
  assert.deepEqual(fees, [200_000n, 150_000n, 100_000n, 50_000n, 0n], 'none 100%, Member 75%, Player 50%, Bandleader 25%, Headliner 0% of a 20% fee on 1 USDG');
  assert.equal(feeFor(100n, 2000, 0).feeMicro, 1_000n, 'at least 0.001 USDG an order before the cut');
  assert.equal(feeFor(100n, 2000, 1).feeMicro, 750n);
  assert.equal(feeFor(1_000_000n, 2000, 9).feeMicro, 0n, 'a level past Headliner reads as Headliner');
});

test('the chat request: the model only (tools and tool roles never pass, no stream, input and output capped)', () => {
  const {req, inputTokens} = chatRequest(ask({tools: [{type: 'function', function: {name: 'x'}}], tool_choice: 'auto', user: 'holder-pref', temperature: 0.2}));
  assert.deepEqual(Object.keys(req).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  assert.equal(inputTokens, 5 + 8 + 16, 'input priced at its UTF-8 bytes, plus framing and the template margin');
  // an upper bound for any byte-level tokenizer: 100 CJK characters are 300 bytes, not 34 "tokens" (characters / 3)
  assert.equal(chatRequest(ask({messages: [{role: 'user', content: '漢'.repeat(100)}]})).inputTokens, 300 + 8 + 16);
  assert.throws(() => chatRequest(ask({messages: [{role: 'user', content: '漢'.repeat(8001)}]})), e => e.status === 413, '24,003 bytes');
  assert.throws(() => chatRequest(ask({messages: [{role: 'tool', content: 'x'}]})), /system, user or assistant/);
  assert.throws(() => chatRequest(ask({stream: true})), /stream/);
  assert.throws(() => chatRequest(ask({max_tokens: 4096})), /max_tokens/);
  assert.throws(() => chatRequest(ask({messages: [{role: 'user', content: 'x'.repeat(24_001)}]})), e => e.status === 413);
  assert.throws(() => chatRequest(ask({messages: [{role: 'user', content: [{type: 'image_url', image_url: {url: 'x'}}]}]})), /text only/);
});

test('a house Cat\'s 402: payTo is payeeOf(cat), the price is the cheapest live seller at max_tokens plus the fee at the payer\'s tier, bound to that payer', async t => {
  const w = world(t, {tiers: {[RICH.address]: 2}});
  await marketTables(w.db); await w.box(true);
  const none = await chatOrder(1, ask(), null, {...w.deps, paying: false});
  assert.equal(none.response.status, 402);
  const c0 = w.charges[0].terms;
  assert.equal(c0.payTo, payeeOf(1));
  assert.equal(c0.micro, 521n + 1000n, 'seller b2: 0.3 x 29 in + 1 x 512 out = 520.7, so 521 micro; 20% fee is under the 0.001 floor');
  assert.equal(c0.exactPayer, null, 'no payer declared: full fee, nothing to bind');
  await chatOrder(1, ask(), RICH.address, {...w.deps, paying: false});
  const c1 = w.charges[1].terms;
  assert.equal(c1.micro, 521n + 500n, 'a Player keeps half the fee; the cost is unchanged');
  assert.equal(c1.exactPayer, RICH.address, 'the tiered price binds to the payer');
  assert.match(c1.description, /90% of it to the Cat's wallet/);
  assert.match(c1.description, /input priced at its byte count/);
  assert.equal(w.forwarded.length, 0, 'nothing reaches a seller before payment');
});

test('a paid order: the box fills it, the payment settles after the answer, the order is recorded, and the buyer sees no holder data', async t => {
  const w = world(t);
  await marketTables(w.db); await w.box(true);
  const out = await chatOrder(1, ask({tools: [{type: 'function', function: {name: 'cat_self'}}]}), BUYER.address, {...w.deps, paying: true});
  assert.equal(out.body.choices[0].message.content, 'Downbeat.');
  assert.equal(w.charges[0].settled, true);
  assert.equal(out.charged.paidTo, payeeOf(1));
  // what reached the seller: exactly the caller's message, the pinned cheapest seller, nothing else
  assert.equal(w.forwarded.length, 1);
  assert.equal(w.forwarded[0].headers['x-antseed-pin-peer'], 'b2'.repeat(20));
  assert.deepEqual(w.forwarded[0].body.messages, [{role: 'user', content: 'hello'}]);
  assert.equal(w.forwarded[0].body.tools, undefined);
  const text = JSON.stringify(out.body);
  for (const secret of [HOUSE.address, FP, 'holder']) assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), 'no holder data in the answer: ' + secret);
  const row = w.raw.prepare('SELECT status, lane, cost_micro, price_micro, pay_tx FROM njc_cat_market_orders').get();
  assert.deepEqual({...row}, {status: 'filled', lane: 'fronted', cost_micro: 521, price_micro: 1521, pay_tx: '0x' + 'ee'.repeat(32)});
  assert.equal(out.body.njc.settlement, 'settled');
  const job = w.raw.prepare('SELECT status, request, answer FROM njc_router_box_jobs').get();
  assert.deepEqual({...job}, {status: 'done', request: null, answer: null}, 'the prompt and the answer are deleted once read');
  const tot = await orderTotals(w.db);
  assert.deepEqual([tot.ordersFilled, tot.usdgGross, tot.usdgToSellers, tot.usdgToBurnAuction, tot.usdgPaidToSources], [1, '0.001521', '0.001369', '0.000152', '0.000000']);
  assert.match(tot.scope, /text, images, video and voice/);
});

test('settlement only on success: a seller that fails, or a box that never answers, charges nothing and frees the day\'s cap', async t => {
  const w = world(t, {gateway: 'fail'});
  await marketTables(w.db);
  w.raw.prepare("INSERT INTO njc_router_box(name,at,info) VALUES ('antseed',?,'{}')").run(NOW);
  const r = await chatOrder(1, ask(), BUYER.address, {...w.deps, paying: true});
  assert.equal(r.response.status, 503);
  assert.equal(w.charges[0].settled, false);
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'spent', 'the box asked the seller: it counts against the caps');
  const slow = world(t);
  await marketTables(slow.db);
  slow.raw.prepare("INSERT INTO njc_router_box(name,at,info) VALUES ('antseed',?,'{}')").run(NOW);
  const r2 = await chatOrder(1, ask(), BUYER.address, {...slow.deps, paying: true, sleep: async () => {}, boxWaitMs: 800});
  assert.equal(r2.response.status, 503);
  assert.match(await r2.response.text(), /did not answer in time/);
  assert.equal(slow.charges[0].settled, false);
  assert.equal(slow.raw.prepare('SELECT status FROM njc_router_box_jobs').get().status, 'expired', 'the box never takes an order the buyer was not charged for');
  assert.equal(slow.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'failed', 'never taken by the box: nothing spent, the reservation goes back');
});

test('model text is dark until ROUTER_CHAT is on and the box has checked in; it never offers a 402 it can\'t fill', async t => {
  const off = world(t, {cfg: {ROUTER_CHAT: ''}});
  await marketTables(off.db); await off.box(true);
  await assert.rejects(chatOrder(1, ask(), null, {...off.deps, paying: false}), e => e.status === 503 && e.code === 'no_live_source');
  const stale = world(t);
  await marketTables(stale.db);
  stale.raw.prepare("INSERT INTO njc_router_box(name,at,info) VALUES ('antseed',?,'{}')").run(NOW - 600);
  await assert.rejects(chatOrder(1, ask(), null, {...stale.deps, paying: false}), e => e.code === 'no_live_source');
  const down = world(t, {gateway: 'down'});
  await marketTables(down.db); await down.box(true);
  await assert.rejects(chatOrder(1, ask(), null, {...down.deps, paying: false}), e => e.code === 'no_live_source', 'a gateway that does not answer never checks in');
  assert.equal(off.charges.length + stale.charges.length + down.charges.length, 0);
});

test('an outside holder\'s Cat is never fronted: its signed fee opens images, clips and voice, not model text', async t => {
  const w = world(t);
  await marketTables(w.db); await w.box(true);
  await assert.rejects(chatOrder(7, ask(), null, {...w.deps, paying: false}), e => e.code === 'market_closed', 'closed until the holder signs a fee');
  const text = await feeText(7, {fee: 15}, w.deps);
  assert.equal(text.signWith, HOLDER.address);
  await setFee(7, {fee: 15, at: text.at, signature: await HOLDER.signMessage(text.sign)}, w.deps);
  await assert.rejects(chatOrder(7, ask(), null, {...w.deps, paying: false}), e => e.code === 'no_live_source');
  const models = await catModels(7, w.deps);
  assert.deepEqual(models.njc.kinds, ['image', 'video', 'voice'], 'no GPU hours: the Cat is not seated');
  assert.ok(models.data.every(m => m.kind !== 'chat'));
  assert.deepEqual(models.njc.lanes.find(l => l.kinds.includes('image')).appliesTo, SPLIT.direct.appliesTo);
  const house = await catModels(1, {...w.deps, seatFor: async cat => cat === 1 ? {cat: 1, markup_bps: 500} : null});
  assert.deepEqual(house.njc.kinds, ['chat', 'image', 'video', 'voice', 'gpu'], 'seated: GPU hours too');
  assert.equal(house.njc.lanes[0].appliesTo, 'the whole price (cost + fee)');
  assert.ok(!JSON.stringify(house).includes(HOUSE.address) && !JSON.stringify(models).includes(HOLDER.address), 'the catalog shows no holder');
  // with outside fronting turned on by config, the outside Cat's cap is the smaller of the two
  const on = world(t, {cfg: {ROUTER_OUTSIDE_FRONT_USDG: '0.5'}});
  await marketTables(on.db); await on.box(true);
  const t2 = await feeText(7, {fee: 15}, on.deps);
  await setFee(7, {fee: 15, at: t2.at, signature: await HOLDER.signMessage(t2.sign)}, on.deps);
  assert.equal((await chatOrder(7, ask(), null, {...on.deps, paying: false})).response.status, 402);
});

test('the holder\'s fee: signed by the current holder, recent, and void once control changes', async t => {
  const w = world(t);
  const text = await feeText(7, {fee: 20}, w.deps);
  await assert.rejects(setFee(7, {fee: 20, at: text.at, signature: await BUYER.signMessage(text.sign)}, w.deps), e => e.status === 401);
  await assert.rejects(setFee(7, {fee: 20, at: text.at - 1000, signature: await HOLDER.signMessage(text.sign)}, w.deps), /within the last 15 minutes/);
  await assert.rejects(setFee(7, {fee: 20, at: text.at, signature: await HOLDER.signMessage(text.sign.replace('20.00%', '2.00%'))}, w.deps), e => e.status === 401);
  await assert.rejects(feeText(7, {fee: 0.5}, w.deps), /1 to 100/);
  await setFee(7, {fee: 20, at: text.at, signature: await HOLDER.signMessage(text.sign)}, w.deps);
  assert.equal((await catModels(7, w.deps)).njc.feePct, 20);
  const sold = {...w.deps, control: async cat => cat === 7 ? {root: BUYER.address, fingerprint: FP2} : w.deps.control(cat)};
  assert.equal((await catModels(7, sold)).njc.open, false, 'the Cat changed hands: its market closes');
  // opens and closes apply in signed order: an older open can't revive a market its holder closed later
  const older = {fee: 25, at: NOW - 100}, olderText = (await feeText(7, {fee: 25}, {...w.deps, clock: () => older.at * 1000})).sign;
  const close = await feeText(7, {close: true}, w.deps);
  assert.equal((await setFee(7, {close: true, at: close.at, signature: await HOLDER.signMessage(close.sign)}, w.deps)).closed, true);
  assert.equal((await catModels(7, w.deps)).njc.open, false);
  const stale = await setFee(7, {...older, signature: await HOLDER.signMessage(olderText)}, w.deps);
  assert.equal(stale.applied, false);
  assert.equal((await catModels(7, w.deps)).njc.open, false, 'still closed');
  // a house Cat in config sells at the configured fee: a signed change would not take effect, so it is refused
  const h = await feeText(1, {fee: 5}, w.deps);
  await assert.rejects(setFee(1, {fee: 5, at: h.at, signature: await HOUSE.signMessage(h.sign)}, w.deps), e => e.status === 409);
});

test('the daily caps: fronted cost per Cat and City-wide, refused before any 402', async t => {
  const w = world(t, {cfg: {ROUTER_CAT_DAILY_USDG: '0.001', ROUTER_CITY_DAILY_USDG: '20'}});
  await marketTables(w.db); await w.box(true);
  await chatOrder(1, ask(), null, {...w.deps, paying: true});
  await assert.rejects(chatOrder(1, ask(), null, {...w.deps, paying: false}), e => e.status === 429 && e.code === 'daily_cap');
  assert.equal(w.charges.length, 1);
  assert.equal(marketConfig({}).catDailyMicro, 5_000_000n);
  assert.equal(marketConfig({}).cityDailyMicro, 20_000_000n);
  assert.equal(marketConfig({}).outsideFrontMicro, 0n);
  assert.equal(marketConfig({}).chatOn, false);
});

test('the quote: chat priced live, media estimated, GPU through the Desk; the 90/10 is stated for each lane', async t => {
  const w = world(t, {tiers: {[RICH.address]: 4}});
  await marketTables(w.db); await w.box(true);
  const q = await catQuote(1, {kind: 'chat', model: 'deepseek-v3', max_tokens: 512, input_tokens: 5, payer: RICH.address}, w.deps);
  assert.equal(q.price.cost, '0.000521');
  assert.equal(q.price.fee, '0.000000', 'Headliner: the cost only');
  assert.equal(q.payTo, payeeOf(1));
  assert.deepEqual(q.split, SPLIT.fronted);
  const m = await catQuote(1, {kind: 'image'}, w.deps);
  assert.equal(m.price.cost, '0.018900');
  assert.deepEqual(m.split, SPLIT.direct);
  const g = await catQuote(1, {kind: 'gpu'}, {...w.deps, seatFor: async () => null});
  assert.equal(g.seated, false);
  await assert.rejects(catQuote(1, {kind: 'chat', model: 'gpt-nope'}, w.deps), e => e.status === 404);
});

test('the media lane: the buyer pays the source from its own wallet, and only the fee goes to the Cat\'s payee, after the source accepts', async t => {
  const w = world(t);
  await marketTables(w.db);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat with a trumpet', payer: BUYER.address}, w.deps);
  assert.equal(q.sign.typedData.message.from.toLowerCase(), BUYER.address);
  assert.equal(q.sign.typedData.message.to, CREDITS);
  assert.equal(q.price.cost, '0.018900');
  assert.equal(q.price.fee, '0.003780', '20% of the source cost');
  assert.equal(q.payTo, payeeOf(1));
  const signature = BUYER.signAuth(q.sign.typedData.message);
  // a signature by anyone else is refused before anything moves
  await assert.rejects(mediaOrder(1, q.order, {signature: RICH.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true}), e => e.status === 401);
  const offer = await mediaOrder(1, q.order, {signature}, {...w.deps, paying: false});
  assert.equal(offer.response.status, 402);
  assert.deepEqual([w.charges[0].terms.payTo, w.charges[0].terms.micro, w.charges[0].terms.exactPayer], [payeeOf(1), 3780n, BUYER.address]);
  assert.equal(w.relayed.length, 0, 'nothing is relayed to the source before the fee verifies');
  const done = await mediaOrder(1, q.order, {signature}, {...w.deps, paying: true});
  assert.equal(w.relayed.length, 1);
  assert.equal(w.relayed[0].payload.authorization.from.toLowerCase(), BUYER.address);
  assert.equal(w.charges[1].settled, true);
  assert.equal(done.body.status, 'filled');
  assert.equal(done.body.output, 'img_abcdef12');
  const tot = await orderTotals(w.db);
  assert.deepEqual([tot.ordersFilled, tot.usdgGross, tot.usdgToSellers, tot.usdgToBurnAuction, tot.usdgPaidToSources], [1, '0.003780', '0.003402', '0.000378', '0.018900']);
  assert.equal(w.raw.prepare('SELECT quote FROM njc_cat_market_orders').get().quote, null, 'the prompt is dropped once relayed');
  const rows = await marketRows(w.deps);
  assert.equal(rows[0].ordersFilled, 1);
  assert.equal(rows[0].usdgGross, '0.003780');
  assert.equal(rows[0].usdgToSeller, '0.003402');
});

test('the media lane, refused: a source that won\'t take the order leaves the fee unsettled; an expired quote relays nothing', async t => {
  const w = world(t, {relay: 402});
  await marketTables(w.db);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 503);
  assert.match(await r.response.text(), /refused the payment/);
  assert.equal(w.charges[0].settled, false);
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'failed', 'a 402 from the source is a refusal: nothing settled');
  const late = world(t);
  await marketTables(late.db);
  const q2 = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, late.deps);
  await assert.rejects(mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...late.deps, paying: true, clock: () => (NOW + 200) * 1000}), e => e.status === 410);
  assert.equal(late.relayed.length, 0);
  // a Headliner pays no fee: the order goes straight to the source, nothing is charged to the Cat's payee
  const top = world(t, {tiers: {[BUYER.address]: 4}});
  await marketTables(top.db);
  const q3 = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, top.deps);
  assert.equal(q3.price.fee, '0.000000');
  const d3 = await mediaOrder(1, q3.order, {signature: BUYER.signAuth(q3.sign.typedData.message)}, {...top.deps, paying: false});
  assert.equal(d3.body.status, 'filled');
  assert.equal(top.charges.length, 0);
});

test('the caps keep what the City spent: a buyer\'s settlement refused after the box answered still counts, and refuses the next order', async t => {
  const w = world(t, {settle: 'refuse', cfg: {ROUTER_CAT_DAILY_USDG: '0.0006'}});
  await marketTables(w.db); await w.box(true);
  const r = await chatOrder(1, ask(), BUYER.address, {...w.deps, paying: true});
  assert.equal(r.response.status, 402);
  assert.equal(w.forwarded.length, 1, 'the seller was asked');
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'spent');
  await assert.rejects(chatOrder(1, ask(), BUYER.address, {...w.deps, paying: false}), e => e.code === 'daily_cap', 'the spent order still holds the cap');
});

test('an unclear settlement after the answer: the buyer gets the answer marked unconfirmed, the order is kept for checking', async t => {
  const w = world(t, {settle: 'unclear'});
  await marketTables(w.db); await w.box(true);
  const r = await chatOrder(1, ask(), BUYER.address, {...w.deps, paying: true});
  assert.equal(r.body.choices[0].message.content, 'Downbeat.');
  assert.match(r.body.njc.settlement, /^unconfirmed/);
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'check');
});

test('a media fee refused after the source made the output: fee_due, the output held back, and a fee-only retry finishes it without asking the source again', async t => {
  const w = world(t, {settle: 'refuse'});
  await marketTables(w.db);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  const signature = BUYER.signAuth(q.sign.typedData.message);
  const r = await mediaOrder(1, q.order, {signature}, {...w.deps, paying: true});
  assert.equal(r.response.status, 402);
  assert.equal(w.relayed.length, 1);
  const st = await mediaStatus(1, q.order, w.deps);
  assert.equal(st.status, 'fee_due');
  assert.equal(st.output, undefined, 'the output is held back until the fee is paid');
  w.mode.settle = 'ok';
  const done = await mediaOrder(1, q.order, {}, {...w.deps, paying: true});
  assert.equal(done.body.status, 'filled');
  assert.equal(done.body.output, 'img_abcdef12');
  assert.equal(w.relayed.length, 1, 'the source was not asked twice');
  assert.deepEqual([w.charges.at(-1).terms.payTo, w.charges.at(-1).terms.micro, w.charges.at(-1).terms.exactPayer], [payeeOf(1), 3780n, BUYER.address]);
});

test('two requests on one quote: a rejection before any relay changes nothing, and never undoes the other request\'s relay', async t => {
  const w = world(t);
  await marketTables(w.db);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  // This request read the order as quoted; while its payment was being verified, the other request claimed it. Then this
  // request's payment was rejected before any work ran.
  const charge = async () => { w.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_other' WHERE id=?").run(q.order);
    return new Response('{"error":"This payment is already in use"}', {status: 409}); };
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true, charge});
  assert.equal(r.response.status, 409);
  assert.deepEqual({...w.raw.prepare('SELECT status, claim FROM njc_cat_market_orders WHERE id=?').get(q.order)}, {status: 'paying', claim: 'c_other'});
  assert.equal(w.relayed.length, 0);
});

test('a source that answers without an output is unknown, not refused; the status read finds the payment by its nonce', async t => {
  const w = world(t, {relay: 500, nonceTx: '0x' + 'cd'.repeat(32)});
  await marketTables(w.db);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 503);
  assert.match(await r.response.text(), /may still have settled/);
  assert.equal(w.charges[0].settled, false, 'the fee is not charged');
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'unknown');
  const st = await mediaStatus(1, q.order, w.deps);
  assert.deepEqual([st.status, st.supplyTx], ['source_paid', '0x' + 'cd'.repeat(32)]);
});

test('a media quote is bound to the holder it was quoted under; quotes are capped before the source is asked, and swept', async t => {
  const w = world(t);
  await marketTables(w.db);
  const ft = await feeText(7, {fee: 10}, w.deps);
  await setFee(7, {fee: 10, at: ft.at, signature: await HOLDER.signMessage(ft.sign)}, w.deps);
  const q = await mediaQuote(7, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  // the Cat sells; its new holder opens a market of their own before the old quote expires
  const sold = {...w.deps, control: async cat => cat === 7 ? {root: RICH.address, fingerprint: FP2} : w.deps.control(cat)};
  const nt = await feeText(7, {fee: 50}, sold);
  await setFee(7, {fee: 50, at: nt.at, signature: await RICH.signMessage(nt.sign)}, sold);
  await assert.rejects(mediaOrder(7, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...sold, paying: true}), e => e.status === 409);
  assert.equal(w.relayed.length, 0);
  const posts = () => w.raw.prepare('SELECT COUNT(*) n FROM njc_cat_market_orders WHERE payer=?').get(BUYER.address).n;
  for (let i = posts(); i < 10; i++) await mediaQuote(1, {kind: 'image', prompt: 'a cat ' + i, payer: BUYER.address}, w.deps);
  await assert.rejects(mediaQuote(1, {kind: 'image', prompt: 'one more', payer: BUYER.address}, w.deps), e => e.status === 429);
  await mediaQuote(1, {kind: 'image', prompt: 'later', payer: RICH.address}, {...w.deps, clock: () => (NOW + 700) * 1000});
  assert.equal(w.raw.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE status='expired' AND quote IS NULL").get().n, 10, 'ten quotes older than 10 minutes swept, prompts dropped');
});
