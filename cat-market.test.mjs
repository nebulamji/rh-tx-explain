// Cat markets (cat-market.mjs; tg/briefs/monday-router.md): per-tier pricing, payTo = payeeOf(cat), the fee settles only
// after the maker took the order, outside buyers never see holder data, the holder's signed fee, the media lane's
// refusals, retries and races. Real signatures (noble), the City's own signedBy (legs.mjs), sqlite for D1; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {payeeOf} from './cat-intel.mjs';
import {authDigest} from './texel.mjs';
import {feeFor, catQuote, catModels, feeText, setFee, mediaQuote, mediaOrder, mediaStatus, marketConfig, marketTables, marketRows, orderTotals,
  _resetTexel, TIER_KEEP_BPS, SPLIT, STALE_CLAIM_S} from './cat-market.mjs';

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

const MODELS = [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image'}, {id: 'chatterbox-turbo', kind: 'voice', priceUsd: 0.06, unit: '1,000 characters'},
  {id: 'wan-2-6-video', kind: 'video', priceUsd: 0.5, unit: '5 seconds', videoSeconds: [5, 10], videoAspectRatios: ['16:9', '9:16']}];
const CREDITS = '0x0F9Ca8534Fe3E2282d3E483861319381219445f0';
const required = amount => btoa(JSON.stringify({x402Version: 2, resource: {url: 'https://texel.run/api/v1/outputs'},
  accepts: [{scheme: 'exact', network: 'eip155:4663', amount, asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: CREDITS, maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}}]}));

// One world per test: the City's D1, AntSeed's market, Texel, the box's gateway, and an x402 that settles after work.
function world(t, {relay = 201, tiers = {}, holders = {}, cfg = {}, settle = 'ok', seated = {}, nonceTx = null, made = 'ready', privacy = [], paidAmount = null} = {}) {
  _resetTexel();
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  const db = d1(raw), relayed = [], charges = [], asked = [], logQueries = [];
  const fetcher = async (url, init = {}) => {
    url = String(url);
    if (url === 'https://texel.run/api/v1/models') return Response.json({data: MODELS});
    if (url.startsWith('https://texel.run/api/v1/outputs/') && url.endsWith('/file')) return made.file === 'missing' ? new Response('', {status: 404}) : new Response(new Uint8Array([0xff, 0xd8]), {status: 206});
    if (url.startsWith('https://texel.run/api/v1/outputs/') && !init.method) return Response.json({id: url.split('/').pop(), status: made.status ?? made});
    if (url === 'https://texel.run/api/v1/outputs' && init.method === 'POST') {
      const pay = init.headers['PAYMENT-SIGNATURE'];
      asked.push(JSON.parse(init.body));
      if (!pay) return new Response('{}', {status: 402, headers: {'payment-required': required('18900')}});
      relayed.push(JSON.parse(atob(pay)));
      if (relay === 'tx-no-output') return new Response('{}', {status: 200, headers: {'payment-response': btoa(JSON.stringify({success: true, transaction: '0x' + 'ab'.repeat(32)}))}});
      if (relay !== 201) return new Response('{}', {status: relay});
      return Response.json({id: 'img_abcdef12'}, {status: 201, headers: {'payment-response': btoa(JSON.stringify({success: true, transaction: '0x' + 'ab'.repeat(32)}))}});
    }
    throw new TypeError('offline: ' + url);
  };
  // x402Charge's shape: the 402 offer with no work; with work, verify (or a rejection before any work), the work, then
  // settle: ok, refused (a fresh 402 after the work ran) or unclear (it throws after the work ran).
  const mode = {settle}; made = {status: made};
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
  const deps = {db, fetcher, clock: () => NOW * 1000, config: marketConfig({ROUTER_HOUSE_CATS: '1', ROUTER_HOUSE_FEE_BPS: '2000', ...cfg}),
    control: async cat => control[cat] || {root: '0x' + '99'.repeat(20), fingerprint: FP}, isHouse: a => a === HOUSE.address,
    signedBy: (account, message, signature) => signedBy('rh', account, message, signature), tierOf: async a => ({level: tiers[a] ?? 0, verified: true}),
    isKey: async () => true, caller: '198.51.100.7', charge, seatFor: async cat => seated[cat] || null, privacyOf: async cat => ({on: privacy.includes(cat)}), renderWaitMs: 0,
    rpc: async (m, p) => {
      if (m === 'eth_blockNumber') return '0x100000';
      if (m === 'eth_getLogs') { logQueries.push(p[0]); return nonceTx ? [{transactionHash: nonceTx, removed: false}] : []; }
      if (m === 'eth_getTransactionReceipt') {
        // The maker's payment as USDG logs it: AuthorizationUsed(payer, nonce) then Transfer(payer → maker, amount).
        const o = raw.prepare('SELECT payer, nonce, cost_micro FROM njc_cat_market_orders ORDER BY at DESC LIMIT 1').get();
        if (!o) return null;
        const pad = a => '0x' + String(a).toLowerCase().slice(2).padStart(64, '0'), USDGL = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
        return {status: '0x1', logs: [{address: USDGL, topics: ['0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5', pad(o.payer), o.nonce]},
          {address: USDGL, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(o.payer), pad(CREDITS)], data: '0x' + BigInt(paidAmount ?? o.cost_micro).toString(16).padStart(64, '0')}]};
      }
      return null; }};
  return {raw, db, deps, relayed, charges, mode, made, asked, logQueries};
}
const secretsOf = () => [HOUSE.address, HOLDER.address, FP, FP2];
const noHolderData = (obj, what) => { const t = JSON.stringify(obj).toLowerCase(); for (const x of secretsOf()) assert.ok(!t.includes(x.toLowerCase()), `${what} shows holder data: ${x}`); };
const quoteOf = (w, extra = {}) => mediaQuote(1, {kind: 'image', prompt: 'a cat with a trumpet', payer: BUYER.address, ...extra}, w.deps);

test('per-tier pricing: the holder\'s fee is cut by the buyer\'s $JAZZ tier, never the cost', () => {
  assert.deepEqual(TIER_KEEP_BPS, [10_000, 7_500, 5_000, 2_500, 0]);
  assert.deepEqual([0, 1, 2, 3, 4].map(l => feeFor(1_000_000n, 2000, l).feeMicro), [200_000n, 150_000n, 100_000n, 50_000n, 0n], 'none 100%, Member 75%, Partner 50%, Elite 25%, Prime 0% of a 20% fee on 1 USDG');
  assert.equal(feeFor(100n, 2000, 0).feeMicro, 1_000n, 'at least 0.001 USDG an order before the cut');
  assert.equal(feeFor(100n, 2000, 1).feeMicro, 750n);
  assert.equal(feeFor(1_000_000n, 2000, 9).feeMicro, 0n, 'a level past Prime reads as Prime');
});

test('the media quote: the payer pays the maker; the fee at the payer\'s tier goes to payeeOf(cat); no holder data', async t => {
  const w = world(t, {tiers: {[RICH.address]: 2}});
  const q = await quoteOf(w);
  assert.equal(q.payTo, payeeOf(1));
  assert.deepEqual(q.split, SPLIT.direct);
  assert.deepEqual([q.price.cost, q.price.fee, q.price.usdg], ['0.018900', '0.003780', '0.022680'], '20% of the maker\'s price');
  assert.equal(q.sign.typedData.message.from.toLowerCase(), BUYER.address);
  assert.equal(q.sign.typedData.message.to, CREDITS);
  noHolderData(q, 'the quote');
  const p = await quoteOf(w, {payer: RICH.address});
  assert.equal(p.price.fee, '0.001890', 'a Partner keeps half the fee');
  assert.equal(p.price.cost, '0.018900', 'the cost is never cut');
  const est = await catQuote(1, {kind: 'image'}, w.deps);
  assert.equal(est.payTo, payeeOf(1));
  noHolderData(est, 'the estimate');
  const models = await catModels(1, w.deps);
  noHolderData(models, 'the catalog');
});

// 12-29: Texel's model list answered 522 and cat_market said "model for image is one of: .": it read as if no models
// existed. A list that can't be read (522, timeout, unreadable, empty) is Texel being down: the estimate and the quote say
// so (503, retryable) and never check a model against an empty list; the catalog says why its media is missing. A good
// list still names its models for a wrong one, and a good request is unchanged.
test('Texel\'s model list down: "Texel (the maker) can\'t be reached", never "one of: ."; a good list is unchanged', async t => {
  const DOWN = 'Texel (the maker) can\'t be reached right now, so nothing was quoted. Try again shortly.';
  const reads = {522: async () => new Response('error code: 522', {status: 522}), timeout: async () => { throw new DOMException('timed out', 'TimeoutError'); },
    unreadable: async () => new Response('<html>', {status: 200}), empty: async () => Response.json({data: []})};
  const isDown = how => e => e.message === DOWN && e.status === 503 && e.code === 'texel_unavailable' || assert.fail(`${how}: ${e.message}`);
  for (const [how, read] of Object.entries(reads)) {
    const w = world(t), base = w.deps.fetcher;
    const deps = {...w.deps, fetcher: (url, init) => String(url) === 'https://texel.run/api/v1/models' ? read() : base(url, init)};
    for (const kind of ['image', 'video', 'voice']) {
      await assert.rejects(catQuote(1, {kind}, deps), isDown(`${how} estimate ${kind}`));
      await assert.rejects(catQuote(1, {kind, model: 'no-such-model'}, deps), isDown(`${how} estimate, unknown model`));
    }
    await assert.rejects(mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, deps), isDown(how + ' quote'));
    await assert.rejects(mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address, model: 'no-such-model'}, deps), isDown(how + ' quote, unknown model'));
    const listed = await catModels(1, deps);
    assert.equal(listed.njc.media, 'Texel (the maker) can\'t be reached right now, so its image, video and voice models aren\'t listed. Try again shortly.', how);
    assert.equal(listed.njc.mediaCode, 'texel_unavailable');
    assert.equal(w.asked.length, 0, how + ': Texel was asked for nothing');
  }
  const g = world(t);
  await assert.rejects(catQuote(1, {kind: 'image', model: 'no-such-model'}, g.deps), e => e.message === 'model for image is one of: seedream-4.' && e.status === 400);
  await assert.rejects(quoteOf(g, {model: 'no-such-model'}), e => e.message === 'model for image is one of: seedream-4.' && e.status === 400);
  const est = await catQuote(1, {kind: 'image'}, g.deps);
  assert.equal(est.model, 'seedream-4'); assert.equal(est.price.cost, '0.018900', 'a good estimate is unchanged');
  const q = await quoteOf(g);
  assert.equal(q.price.cost, '0.018900', 'a good quote is unchanged');
  assert.equal((await catModels(1, g.deps)).njc.media, undefined, 'a good list: no unavailable note');
  const onlyVideo = world(t), b2 = onlyVideo.deps.fetcher;
  const deps2 = {...onlyVideo.deps, fetcher: async (url, init) => String(url) === 'https://texel.run/api/v1/models' ? Response.json({data: [MODELS[2]]}) : b2(url, init)};
  await assert.rejects(catQuote(1, {kind: 'voice'}, deps2), e => e.message === 'Texel lists no voice models right now, so nothing was quoted. Try again shortly.' && e.status === 503);
});

test('a paid media order: nothing reaches the maker before the fee verifies; the fee settles after the maker accepts; the status shows no holder data', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  const signature = BUYER.signAuth(q.sign.typedData.message);
  await assert.rejects(mediaOrder(1, q.order, {signature: RICH.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true}), e => e.status === 401, 'another wallet\'s signature');
  const offer = await mediaOrder(1, q.order, {signature}, {...w.deps, paying: false});
  assert.equal(offer.response.status, 402);
  assert.deepEqual([w.charges[0].terms.payTo, w.charges[0].terms.micro, w.charges[0].terms.exactPayer], [payeeOf(1), 3780n, BUYER.address]);
  assert.equal(w.relayed.length, 0);
  const done = await mediaOrder(1, q.order, {signature}, {...w.deps, paying: true});
  assert.equal(w.relayed.length, 1);
  assert.equal(w.relayed[0].payload.authorization.from.toLowerCase(), BUYER.address);
  assert.equal(w.charges[1].settled, true);
  assert.deepEqual([done.body.status, done.body.output], ['filled', 'img_abcdef12']);
  noHolderData(done.body, 'the order status');
  assert.equal(w.raw.prepare('SELECT quote FROM njc_cat_market_orders').get().quote, null, 'the prompt is dropped once relayed');
  const tot = await orderTotals(w.db);
  assert.deepEqual([tot.ordersFilled, tot.usdgGross, tot.usdgToSellers, tot.usdgToBurnAuction, tot.usdgPaidToSources], [1, '0.003780', '0.003402', '0.000378', '0.018900']);
  assert.match(tot.scope, /images, video and voice/);
  const rows = await marketRows(w.deps);
  assert.deepEqual([rows[0].ordersFilled, rows[0].usdgGross, rows[0].usdgToSeller], [1, '0.003780', '0.003402']);
  noHolderData(rows, 'the board');
});

test('what a market sells: closed until the holder signs a fee; images, video and voice once open; GPU hours only while seated; never model text', async t => {
  const w = world(t);
  assert.equal((await catModels(7, w.deps)).njc.open, false);
  await assert.rejects(quoteOf(w).then(() => mediaQuote(7, {kind: 'image', prompt: 'x', payer: BUYER.address}, w.deps)), e => e.code === 'market_closed');
  const ft = await feeText(7, {fee: 15}, w.deps);
  assert.equal(ft.signWith, HOLDER.address);
  await setFee(7, {fee: 15, at: ft.at, signature: await HOLDER.signMessage(ft.sign)}, w.deps);
  const m = await catModels(7, w.deps);
  assert.deepEqual(m.njc.kinds, ['image', 'video', 'voice']);
  assert.ok(m.data.length && m.data.every(x => ['image', 'video', 'voice'].includes(x.kind)));
  assert.equal(m.njc.lanes[0].appliesTo, 'the fee only');
  const seated = await catModels(1, {...w.deps, seatFor: async cat => cat === 1 ? {cat: 1, markup_bps: 500} : null});
  assert.deepEqual(seated.njc.kinds, ['image', 'video', 'voice', 'gpu']);
  await assert.rejects(catQuote(1, {kind: 'chat'}, w.deps), e => e.status === 503 && e.code === 'no_live_source');
  const g = await catQuote(1, {kind: 'gpu'}, w.deps);
  assert.equal(g.seated, false);
});

test('the holder\'s fee: signed by the current holder, recent, in signed order, void once control changes; house Cats in config refuse it', async t => {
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
  const olderText = (await feeText(7, {fee: 25}, {...w.deps, clock: () => (NOW - 100) * 1000})).sign;
  const close = await feeText(7, {close: true}, w.deps);
  assert.equal((await setFee(7, {close: true, at: close.at, signature: await HOLDER.signMessage(close.sign)}, w.deps)).closed, true);
  assert.equal((await setFee(7, {fee: 25, at: NOW - 100, signature: await HOLDER.signMessage(olderText)}, w.deps)).applied, false, 'an older open can\'t revive a closed market');
  assert.equal((await catModels(7, w.deps)).njc.open, false);
  await assert.rejects(feeText(1, {fee: 5}, w.deps), e => e.status === 409, 'refused before any text to sign');
  const h = {at: NOW, sign: 'x'};
  await assert.rejects(setFee(1, {fee: 5, at: h.at, signature: await HOUSE.signMessage(h.sign)}, w.deps), e => e.status === 409);
});

test('put to work with the site\'s one signature: open at 10% until its end date, for that holder and control; a signed fee or a later close wins', async t => {
  const w = world(t); w.raw.exec('CREATE TABLE city_cats (cat INTEGER PRIMARY KEY, holder TEXT, control TEXT, grant_json TEXT, signature TEXT, expires INTEGER, active INTEGER, created INTEGER, checked INTEGER)');
  const put = (o = {}) => { const r = {holder: HOLDER.address, control: FP, grant: {type: 'mandate', market: 1000}, expires: NOW + 86_400, active: 1, created: (NOW - 60) * 1000, ...o};
    w.raw.prepare('INSERT OR REPLACE INTO city_cats VALUES (7,?,?,?,?,?,?,?,0)').run(r.holder, r.control, typeof r.grant === 'string' ? r.grant : JSON.stringify(r.grant), 'sig', r.expires, r.active, r.created); };
  const open = async (deps = w.deps) => { const n = (await catModels(7, deps)).njc; return n.open ? n.feePct : false; };
  assert.equal(await open(), false); put(); assert.equal(await open(), 10);
  const rows = await marketRows(w.deps); assert.ok(rows.some(r => r.cat === 7 && r.feePct === 10 && r.payTo === payeeOf(7)), 'on the board'); noHolderData(rows, 'the board');
  const q = await mediaQuote(7, {kind: 'image', prompt: 'x', payer: BUYER.address}, w.deps); assert.deepEqual([q.payTo, q.price.fee], [payeeOf(7), '0.001890'], '10% of the maker\'s price, to its payee');
  put({holder: '0x' + HOLDER.address.slice(2).toUpperCase()}); assert.equal(await open(), 10, 'whatever case the address is in');
  for (const [why, o] of [['another holder', {holder: BUYER.address}], ['another control', {control: FP2}], ['ended', {expires: NOW}], ['stopped', {active: 0}], ['jobs only', {grant: {type: 'mandate'}}], ['another rate', {grant: {type: 'mandate', market: 9_900}}], ['a guard grant', {grant: {type: 'guard', market: 1000}}], ['not JSON', {grant: 'x'}]]) { put(o); assert.equal(await open(), false, why); }
  put(); const sold = {...w.deps, control: async cat => cat === 7 ? {root: BUYER.address, fingerprint: FP2} : w.deps.control(cat)}; assert.equal(await open(sold), false, 'the Cat changed hands');
  const ft = await feeText(7, {fee: 25}, w.deps); await setFee(7, {fee: 25, at: ft.at, signature: await HOLDER.signMessage(ft.sign)}, w.deps); assert.equal(await open(), 25, 'the holder\'s own signed fee wins');
  const close = await feeText(7, {close: true}, w.deps); await setFee(7, {close: true, at: close.at, signature: await HOLDER.signMessage(close.sign)}, w.deps); assert.equal(await open(), false, 'closed after it was put to work: closed');
  put({created: (NOW + 5) * 1000}); assert.equal(await open(), 10, 'put to work again after that: open');
  w.raw.exec('DROP TABLE city_cats'); assert.equal(await open(), false, 'a read that fails opens nothing');
});

test('refusals: a maker that refuses leaves the fee unsettled; an expired quote relays nothing; a Prime pays no fee', async t => {
  const w = world(t, {relay: 402});
  const q = await quoteOf(w);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 503);
  assert.match(await r.response.text(), /refused the payment/);
  assert.equal(w.charges[0].settled, false);
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'failed');
  const late = world(t);
  const q2 = await quoteOf(late);
  await assert.rejects(mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...late.deps, paying: true, clock: () => (NOW + 200) * 1000}), e => e.status === 410);
  assert.equal(late.relayed.length, 0);
  const top = world(t, {tiers: {[BUYER.address]: 4}});
  const q3 = await quoteOf(top);
  assert.equal(q3.price.fee, '0.000000');
  const d3 = await mediaOrder(1, q3.order, {signature: BUYER.signAuth(q3.sign.typedData.message)}, {...top.deps, paying: false});
  assert.equal(d3.body.status, 'filled');
  assert.equal(top.charges.length, 0);
});

test('a fee refused after the maker made the output: fee_due, output held back; a fee-only retry claims the order first, so two retries can\'t both settle', async t => {
  const w = world(t, {settle: 'refuse'});
  const q = await quoteOf(w);
  const signature = BUYER.signAuth(q.sign.typedData.message);
  const refused = (await mediaOrder(1, q.order, {signature}, {...w.deps, paying: true})).response;
  assert.equal(refused.status, 402);
  const rj = await refused.json();
  assert.deepEqual([rj.order, rj.status, rj.makerPayment.sent, rj.catFee.refused, rj.x402Version], [q.order, 'fee_due', true, true, 1], 'the challenge stays, and names the order and the maker payment');
  const st = await mediaStatus(1, q.order, w.deps);
  assert.deepEqual([st.status, st.output], ['fee_due', undefined]);
  // two fee-only retries race: the first claims the order inside its verified payment; the second's work finds it
  // claimed and throws, so its payment is never settled
  w.mode.settle = 'ok';
  const a = await mediaOrder(1, q.order, {}, {...w.deps, paying: true, charge: async (terms, work) => {
    const second = await w.deps.charge(terms, work); // the first payment claims and settles inside
    return second; }});
  assert.equal(a.body.status, 'filled');
  w.raw.prepare("UPDATE njc_cat_market_orders SET status='fee_due' WHERE id=?").run(q.order); // replay the race from fee_due
  let firstClaimed = false;
  const racing = {...w.deps, paying: true, charge: async (terms, work) => {
    if (!firstClaimed) { firstClaimed = true; w.raw.prepare("UPDATE njc_cat_market_orders SET status='fee_paying', claim='c_first' WHERE id=?").run(q.order); }
    return w.deps.charge(terms, work); }};
  const b = await mediaOrder(1, q.order, {}, racing);
  assert.equal(b.response.status, 503, 'the order was already claimed: this payment is not settled');
  assert.equal(w.charges.at(-1).settled, false);
  assert.equal(w.relayed.length, 1, 'the maker was asked once');
});

test('output is shown only once deliverable; a claim that stopped mid-way is reconciled on read', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  w.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_x', claim_at=?, output='img_abcdef12', settle_at=? WHERE id=?").run(NOW, NOW, q.order);
  assert.equal((await mediaStatus(1, q.order, w.deps)).output, undefined, 'paying: the fee may still fail');
  const later = {...w.deps, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000};
  const st = await mediaStatus(1, q.order, later);
  assert.deepEqual([st.status, st.output], ['check', 'img_abcdef12'], 'stopped after the fee went to settlement: checked by hand');
  // stopped while waiting on the render, before the fee went to settlement: the fee is due, the output held back
  const w3 = world(t);
  const q3 = await quoteOf(w3);
  w3.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_z', claim_at=?, output='img_abcdef12' WHERE id=?").run(NOW, q3.order);
  const st3 = await mediaStatus(1, q3.order, {...w3.deps, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000});
  assert.deepEqual([st3.status, st3.output], ['fee_due', undefined], 'never given away without the fee');
  const w2 = world(t, {nonceTx: '0x' + 'cd'.repeat(32)});
  const q2 = await quoteOf(w2);
  w2.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_y', claim_at=? WHERE id=?").run(NOW, q2.order);
  const st2 = await mediaStatus(1, q2.order, {...w2.deps, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000});
  assert.deepEqual([st2.status, st2.supplyTx], ['source_paid', '0x' + 'cd'.repeat(32)], 'stopped before an output: looked up by its nonce');
});

test('two requests on one quote: a rejection before any relay changes nothing, and never undoes the other request\'s relay', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  const charge = async () => { w.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_other' WHERE id=?").run(q.order);
    return new Response('{"error":"This payment is already in use"}', {status: 409}); };
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true, charge});
  assert.equal(r.response.status, 409);
  assert.deepEqual({...w.raw.prepare('SELECT status, claim FROM njc_cat_market_orders WHERE id=?').get(q.order)}, {status: 'paying', claim: 'c_other'});
  assert.equal(w.relayed.length, 0);
});

test('a maker that answers without an output is unknown, not refused; the status read finds the payment by its nonce', async t => {
  const w = world(t, {relay: 500, nonceTx: '0x' + 'cd'.repeat(32)});
  const q = await quoteOf(w);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 502);
  const j = await r.response.json();
  assert.deepEqual([j.error.code, j.order, j.paid], ['unconfirmed', q.order, 'unknown'], 'sent to the order, never told it was not paid');
  assert.equal(w.charges[0].settled, false);
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'unknown');
  const st = await mediaStatus(1, q.order, w.deps);
  assert.deepEqual([st.status, st.supplyTx], ['source_paid', '0x' + 'cd'.repeat(32)]);
});

test('a quote is bound to the holder it was quoted under; unpaid quotes are capped before the maker is asked, and swept', async t => {
  const w = world(t);
  const ft = await feeText(7, {fee: 10}, w.deps);
  await setFee(7, {fee: 10, at: ft.at, signature: await HOLDER.signMessage(ft.sign)}, w.deps);
  const q = await mediaQuote(7, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  const sold = {...w.deps, control: async cat => cat === 7 ? {root: RICH.address, fingerprint: FP2} : w.deps.control(cat)};
  const nt = await feeText(7, {fee: 50}, sold);
  await setFee(7, {fee: 50, at: nt.at, signature: await RICH.signMessage(nt.sign)}, sold);
  await assert.rejects(mediaOrder(7, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...sold, paying: true}), e => e.status === 409);
  assert.equal(w.relayed.length, 0);
  const posts = () => w.raw.prepare('SELECT COUNT(*) n FROM njc_cat_market_orders WHERE payer=?').get(BUYER.address).n;
  for (let i = posts(); i < 10; i++) await quoteOf(w, {prompt: 'a cat ' + i});
  await assert.rejects(quoteOf(w, {prompt: 'one more'}), e => e.status === 429);
  // the limit is the caller's, not the named payer's: another caller naming the same wallet still gets quotes
  const other = {...w.deps, caller: '203.0.113.9'};
  assert.ok((await mediaQuote(1, {kind: 'image', prompt: 'mine', payer: BUYER.address}, other)).order);
  await mediaQuote(1, {kind: 'image', prompt: 'later', payer: RICH.address}, {...w.deps, clock: () => (NOW + 700) * 1000});
  assert.equal(w.raw.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE status='expired' AND quote IS NULL").get().n, 11, 'eleven quotes older than 10 minutes swept, prompts dropped');
});

test('a fee still due after the maker\'s file window lapses: never collected for a file the buyer can no longer fetch', async t => {
  const w = world(t, {settle: 'refuse'});
  const q = await quoteOf(w);
  await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal((await mediaStatus(1, q.order, w.deps)).status, 'fee_due');
  w.mode.settle = 'ok';
  const late = {...w.deps, paying: true, clock: () => (NOW + 20 * 3600 + 1) * 1000};
  const after = await mediaOrder(1, q.order, {}, late);
  assert.deepEqual([after.body.status, after.body.output], ['lapsed', 'img_abcdef12'], 'the fee lapses and the output is released, not lost');
  assert.equal(w.charges.filter(c => c.settled).length, 0, 'no fee was collected');
  const st = await mediaStatus(1, q.order, late);
  assert.deepEqual([st.status, st.output], ['lapsed', 'img_abcdef12']);
});

test('the maker accepted but our bookkeeping failed: the buyer is sent to the order, never told "not paid"', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  // the D1 write that records the output fails after the maker took the order
  let tries = 0;
  const db = {...w.deps.db, prepare: sql => /SET supply_tx=\?, output=\?/.test(sql) ? {bind: () => ({run: async () => { tries++; throw Error('D1 write failed'); }})} : w.deps.db.prepare(sql)};
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, db, paying: true});
  assert.equal(r.response.status, 502);
  const j = await r.response.json();
  assert.equal(j.error.code, 'unconfirmed');
  assert.equal(tries, 3, 'the write is retried');
  assert.deepEqual([j.output, j.read], ['img_abcdef12', 'https://texel.run/api/v1/outputs/img_abcdef12'], 'the buyer keeps the output id the maker returned');
  assert.equal(w.relayed.length, 1);
  assert.equal(w.charges[0].settled, false, 'the fee was not settled');
});

test('output ids follow the existing maker contract (short ids like img_abc are real outputs)', async t => {
  const w = world(t);
  w.deps.fetcher = (orig => async (url, init = {}) => url === 'https://texel.run/api/v1/outputs' && init.headers?.['PAYMENT-SIGNATURE']
    ? Response.json({id: 'img_abc'}, {status: 201}) : orig(url, init))(w.deps.fetcher);
  const q = await quoteOf(w);
  const d = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.deepEqual([d.body.status, d.body.output], ['filled', 'img_abc']);
});

test('a fee that is due is collected only for an output the maker finished: still making it is a retry, a failed render is never charged', async t => {
  const w = world(t, {settle: 'refuse'});
  const q = await quoteOf(w);
  await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  w.mode.settle = 'ok';
  w.made.status = 'rendering';
  const still = (await mediaOrder(1, q.order, {}, {...w.deps, paying: true})).response;
  const sj = await still.json();
  assert.deepEqual([still.status, sj.order, sj.status, sj.makerPayment.sent, sj.catFee.paid], [202, q.order, 'fee_due', true, false], 'the retry says the same: this order, maker paid, fee outstanding');
  w.made.status = 'failed';
  const gone = (await mediaOrder(1, q.order, {}, {...w.deps, paying: true})).response;
  assert.deepEqual([gone.status, (await gone.json()).status], [200, 'render_failed']);
  assert.equal(w.charges.filter(c => c.settled).length, 0);
  assert.equal((await mediaStatus(1, q.order, w.deps)).status, 'render_failed');
});

test('a Cat in privacy mode: the buyer\'s prompt is redacted before it reaches the maker or storage; a key is refused; an unreadable setting sends nothing', async t => {
  const w = world(t, {privacy: [1]});
  const q = await quoteOf(w, {prompt: 'a cat poster for jazz@example.com'});
  assert.equal(q.prompt, 'a cat poster for [EMAIL_1]');
  assert.equal(w.asked[0].prompt, 'a cat poster for [EMAIL_1]', 'the maker never saw the address');
  assert.ok(!w.raw.prepare('SELECT quote FROM njc_cat_market_orders').get().quote.includes('example.com'), 'nor was it stored');
  await assert.rejects(quoteOf(w, {prompt: 'private key: 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'}), e => e.status === 400 && /private key/.test(e.message));
  await assert.rejects(quoteOf(w, {prompt: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'}), e => e.status === 400);
  assert.equal(w.asked.length, 1, 'a prompt with a key never leaves the City');
  const blind = world(t);
  await assert.rejects(quoteOf(blind, {}).then(() => mediaQuote(1, {kind: 'image', prompt: 'x', payer: BUYER.address}, {...blind.deps, privacyOf: async () => { throw Error('D1 down'); }})), e => e.status === 503);
  assert.equal(blind.asked.length, 1, 'only the first (readable) quote reached the maker');
  const off = world(t);
  const q2 = await quoteOf(off, {prompt: 'a cat poster for jazz@example.com'});
  assert.equal(q2.prompt, undefined, 'privacy off: the prompt goes as written');
  assert.equal(off.asked[0].prompt, 'a cat poster for jazz@example.com');
});

test('the MCP buy instructions follow the order\'s own fee: with no fee, the POST is the purchase, not a price check', async t => {
  const {catMarket} = await import('./cat-market-tool.mjs');
  const top = world(t, {tiers: {[BUYER.address]: 4}});
  const q = await quoteOf(top);
  const free = await catMarket({action: 'buy', cat: 1, order: q.order, signature: BUYER.signAuth(q.sign.typedData.message)}, top.deps);
  assert.equal(free.fee, '0.000000');
  assert.match(free.pay, /is the purchase/);
  const w = world(t);
  const q2 = await quoteOf(w);
  const paid = await catMarket({action: 'buy', cat: 1, order: q2.order, signature: BUYER.signAuth(q2.sign.typedData.message)}, w.deps);
  assert.match(paid.pay, /answers 402/);
});

test('the prompt is the only free text that reaches the maker: other fields are the maker\'s own values or numbers', async t => {
  const w = world(t, {privacy: [1]});
  await assert.rejects(quoteOf(w, {aspectRatio: 'call me at jazz@example.com'}), /takes no aspectRatio/);
  await assert.rejects(mediaQuote(1, {kind: 'video', prompt: 'a cat', payer: BUYER.address, aspectRatio: 'jazz@example.com'}, w.deps), /one of 16:9, 9:16/);
  await assert.rejects(quoteOf(w, {width: '1024px'}), /whole number/);
  assert.equal(w.asked.length, 0, 'nothing reached the maker');
  const ok = await mediaQuote(1, {kind: 'video', prompt: 'a cat', payer: BUYER.address, aspectRatio: '16:9'}, w.deps);
  assert.equal(ok.kind, 'video');
  assert.deepEqual(Object.keys(w.asked[0]).sort(), ['aspectRatio', 'model', 'prompt']);
});

test('a fresh order\'s fee settles only for a finished output: still rendering waits as fee_due (not charged), a failed render is never charged', async t => {
  const w = world(t, {made: 'rendering'});
  const q = await quoteOf(w);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 202);
  const j = await r.response.json();
  assert.deepEqual([j.status, j.makerPayment.sent, j.makerPayment.tx, j.catFee.paid, w.charges[0].settled], ['fee_due', true, '0x' + 'ab'.repeat(32), false, false]);
  assert.equal(j.paid, undefined, 'never a bare "not paid" once the maker was paid');
  assert.equal(w.relayed.length, 1);
  w.made.status = 'ready';
  const done = await mediaOrder(1, q.order, {}, {...w.deps, paying: true});
  assert.deepEqual([done.body.status, done.body.output, w.charges.at(-1).settled, w.relayed.length], ['filled', 'img_abcdef12', true, 1]);
  const f = world(t, {made: 'failed'});
  const q2 = await quoteOf(f);
  const r2 = await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...f.deps, paying: true});
  const j2 = await r2.response.json();
  assert.deepEqual([r2.response.status, j2.status, j2.makerPayment.sent, j2.catFee.paid, f.charges[0].settled], [200, 'render_failed', true, false, false]);
  assert.equal((await mediaStatus(1, q2.order, f.deps)).status, 'render_failed');
});

test('a zero-fee order is filled when the maker takes it; the render wait is bounded by one deadline, reads included', async t => {
  const top = world(t, {tiers: {[BUYER.address]: 4}, made: 'rendering'});
  const q = await quoteOf(top);
  const d = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...top.deps, paying: true});
  assert.deepEqual([d.body.status, d.body.output, top.charges.length], ['filled', 'img_abcdef12', 0]);
  const {waitMade, RENDER_WAIT_MS} = await import('./cat-market.mjs');
  let now = NOW * 1000, reads = 0;
  const slow = {clock: () => now, sleep: async ms => { now += ms; }, renderPollMs: 2500,
    fetcher: async (url, init) => { reads++; now += 8000; return Response.json({id: 'img_x', status: 'rendering'}); }};
  assert.equal(await waitMade('img_x', slow), 'pending');
  assert.ok(now - NOW * 1000 <= RENDER_WAIT_MS + 8000, 'the wait ends within one read of its deadline');
  assert.ok(reads <= 3, `reads stop at the deadline (${reads})`);
});

test('only a complete, fresh standing read is a tier: an incomplete one is priced without a cut and says so', async t => {
  const w = world(t);
  const q = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, {...w.deps, tierOf: async () => ({level: 4, verified: false})});
  assert.deepEqual([q.tier.level, q.price.fee], [0, '0.003780']);
  assert.match(q.tier.by, /could not be fully read/);
  const q2 = await mediaQuote(1, {kind: 'image', prompt: 'a cat', payer: BUYER.address}, {...w.deps, tierOf: async () => { throw Error('down'); }});
  assert.equal(q2.tier.level, 0);
});

test('stale-claim recovery moves only the claim it read, and a refused fee leaves no settlement marker behind', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  w.raw.prepare("UPDATE njc_cat_market_orders SET status='fee_paying', claim='c_old', claim_at=?, output='img_abcdef12' WHERE id=?").run(NOW, q.order);
  // a reader holding the old claim, while a newer fee-only attempt has since claimed the order
  const db = {...w.deps.db, prepare: sql => {
    const st = w.deps.db.prepare(sql);
    if (!/^UPDATE njc_cat_market_orders SET status=\?, quote=NULL/.test(sql)) return st;
    return {bind: (...args) => ({run: async () => { w.raw.prepare("UPDATE njc_cat_market_orders SET claim='c_new', claim_at=?, settle_at=? WHERE id=?").run(NOW + 300, NOW + 300, q.order); return st.bind(...args).run(); }})};
  }};
  const st = await mediaStatus(1, q.order, {...w.deps, db, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000});
  assert.equal(st.status, 'fee_paying', 'the newer attempt is left alone');
  assert.equal(w.raw.prepare('SELECT claim FROM njc_cat_market_orders').get().claim, 'c_new');
  const r = world(t, {settle: 'refuse'});
  const q2 = await quoteOf(r);
  await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...r.deps, paying: true});
  assert.deepEqual({...r.raw.prepare('SELECT status, settle_at FROM njc_cat_market_orders').get()}, {status: 'fee_due', settle_at: null});
});

test('privacy mode switched on after the quote: the quoted prompt is never relayed; an unreadable setting relays nothing', async t => {
  const w = world(t);
  const q = await quoteOf(w, {prompt: 'a poster for jazz@example.com'});
  const signature = BUYER.signAuth(q.sign.typedData.message);
  await assert.rejects(mediaOrder(1, q.order, {signature}, {...w.deps, paying: true, privacyOf: async () => ({on: true})}), e => e.status === 409 && /privacy mode/.test(e.message));
  await assert.rejects(mediaOrder(1, q.order, {signature}, {...w.deps, paying: true, privacyOf: async () => { throw Error('down'); }}), e => e.status === 503);
  assert.equal(w.relayed.length, 0);
  assert.equal(w.charges.length, 0);
  // quoted under privacy, still private: it goes (the stored prompt is the redacted one)
  const p = world(t, {privacy: [1]});
  const q2 = await quoteOf(p, {prompt: 'a poster for jazz@example.com'});
  const d = await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...p.deps, paying: true});
  assert.equal(d.body.status, 'filled');
  assert.equal(p.relayed.length, 1);
});

test('the tier from the City\'s reads: holdings and the wallet\'s own burns at one block; any missing read is unverified', async () => {
  const {tierFromReads, walletBurnsAt} = await import('./cat-market.mjs');
  const who = BUYER.address, M = 10n ** 18n;
  const holders = {stale: false, block: 130_000_000, address: who, balance: 600_000};
  assert.deepEqual(tierFromReads(holders, 500_000n * M, '0'), {level: 2, name: 'Partner', verified: true}, '600K held + 500K burned = 1.1M');
  assert.equal(tierFromReads(holders, 500_000n * M, '1').level, 3, 'a Cat adds a tier');
  assert.equal(tierFromReads({...holders, stale: true}, 0n, '0').verified, false);
  assert.equal(tierFromReads(holders, null, '0').verified, false);
  assert.equal(tierFromReads(holders, 0n, null).verified, false);
  // the burns read: every window from the mint block through the snapshot block, the wallet's own transfers to zero
  const seen = [];
  const rpc = async calls => calls.map(([m, [f]]) => { seen.push(f); return [{data: '0x' + (100n * M).toString(16), removed: false}]; });
  const total = await walletBurnsAt(rpc, who, 130_000_000);
  assert.equal(seen.length, 2, 'mint block 119,655,290 to 130,000,000 in 9M windows');
  assert.equal(seen.at(-1).toBlock, '0x' + (130_000_000).toString(16));
  assert.equal(seen[0].topics[1], '0x' + who.slice(2).padStart(64, '0'));
  assert.deepEqual(seen[0].topics[2], ['0x' + '0'.repeat(64), '0x' + '0'.repeat(24) + '000000000000000000000000000000000000dead'], 'to the zero address or to dead');
  assert.equal(total, 200n * M);
  assert.equal(await walletBurnsAt(async calls => calls.map((c, i) => i ? null : []), who, 130_000_000), null, 'a window that fails: no total');
});

test('requests to the maker never follow a redirect: the prompt and the signed payment go to the checked host only', async t => {
  const w = world(t);
  const seen = [];
  // every request that carries the prompt or a payment, and the order record reads (the public file byte-check carries neither)
  w.deps.fetcher = (orig => async (url, init = {}) => { if (String(url).startsWith('https://texel.run/api/v1/outputs') && !String(url).endsWith('/file')) seen.push(init.redirect); return orig(url, init); })(w.deps.fetcher);
  const q = await quoteOf(w);
  await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.ok(seen.length >= 3 && seen.every(r => r === 'manual'), JSON.stringify(seen));
});

test('a redirect from the maker on the paid request is a non-answer: unknown, the fee not charged', async t => {
  const w = world(t, {relay: 307});
  const q = await quoteOf(w);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal((await r.response.json()).error.code, 'unconfirmed');
  assert.deepEqual([w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, w.charges[0].settled], ['unknown', false]);
});

test('an unknown maker payment is settled from chain: a hash the maker named is checked against the order; otherwise the nonce from the relay block', async t => {
  const w = world(t, {relay: 'tx-no-output'});
  const q = await quoteOf(w);
  await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(w.raw.prepare('SELECT status FROM njc_cat_market_orders').get().status, 'unknown');
  const st = await mediaStatus(1, q.order, w.deps);
  assert.deepEqual([st.status, st.supplyTx], ['source_paid', '0x' + 'ab'.repeat(32)], 'the named hash pays exactly this authorization');
  const wrong = world(t, {relay: 'tx-no-output', paidAmount: 1});
  const q2 = await quoteOf(wrong);
  await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...wrong.deps, paying: true});
  assert.equal((await mediaStatus(1, q2.order, wrong.deps)).status, 'unknown', 'a hash that paid a different amount is not this order\'s payment');
  const n = world(t, {relay: 500, nonceTx: '0x' + 'cd'.repeat(32)});
  const q3 = await quoteOf(n);
  await mediaOrder(1, q3.order, {signature: BUYER.signAuth(q3.sign.typedData.message)}, {...n.deps, paying: true});
  assert.equal((await mediaStatus(1, q3.order, n.deps)).status, 'source_paid');
  assert.equal(n.logQueries.at(-1).fromBlock, '0x' + (0x100000 - 200).toString(16), 'searched from the relay block, not just the latest blocks');
});

test('an expired quote another request already claimed answers with the order as it stands, never "nothing was paid"', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  // this request read it as quoted; the other request claimed it just before this one could expire it
  const db = {...w.deps.db, prepare: sql => {
    const st = w.deps.db.prepare(sql);
    if (!/SET status='expired', quote=NULL, done_at=\? WHERE id=\? AND status='quoted'/.test(sql)) return st;
    return {bind: (...args) => ({run: async () => { w.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_first', claim_at=? WHERE id=?").run(NOW + 115, q.order); return st.bind(...args).run(); }})};
  }};
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, db, paying: true, clock: () => (NOW + 115) * 1000});
  assert.equal(r.body.status, 'paying');
  assert.equal(w.relayed.length, 0);
});

test('ready means the file itself can be fetched: a ready record whose file is missing leaves the fee uncollected', async t => {
  const w = world(t);
  w.made.file = 'missing';
  const q = await quoteOf(w);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(r.response.status, 202);
  assert.deepEqual([(await r.response.json()).status, w.charges[0].settled], ['fee_due', false]);
  assert.equal((await mediaOrder(1, q.order, {}, {...w.deps, paying: true})).response.status, 202, 'a fee-only retry waits for the file too');
  w.made.file = 'ok';
  const done = await mediaOrder(1, q.order, {}, {...w.deps, paying: true});
  assert.deepEqual([done.body.status, w.charges.at(-1).settled], ['filled', true]);
});

test('settlement and stale-claim recovery fence each other: a request whose claim was recovered can\'t settle a fee', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  // the paying request is slow: while it waits on the render, its claim goes stale and a status read recovers it
  let recovered = false;
  w.deps.fetcher = (orig => async (url, init = {}) => {
    if (!recovered && String(url).startsWith('https://texel.run/api/v1/outputs/') && !String(url).endsWith('/file')) {
      recovered = true;
      await mediaStatus(1, q.order, {...w.deps, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000});
    }
    return orig(url, init);
  })(w.deps.fetcher);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  assert.equal(w.charges[0].settled, false, 'its payment was released, never charged');
  assert.ok(r.response);
  const row = w.raw.prepare('SELECT status, claim, settle_at FROM njc_cat_market_orders').get();
  assert.deepEqual({...row}, {status: 'fee_due', claim: null, settle_at: null}, 'the order waits for one fee-only payment');
});

test('a key or recovery phrase in a prompt never leaves the City, privacy mode or not', async t => {
  const w = world(t);
  await assert.rejects(quoteOf(w, {prompt: 'private key: 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'}), e => e.status === 400);
  await assert.rejects(quoteOf(w, {prompt: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'}), e => e.status === 400);
  assert.equal(w.asked.length, 0);
  assert.equal(w.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='njc_cat_market_orders'").get().n ? w.raw.prepare('SELECT COUNT(*) n FROM njc_cat_market_orders').get().n : 0, 0, 'nothing stored');
  const ok = await quoteOf(w, {prompt: 'a poster for jazz@example.com'});
  assert.equal(w.asked[0].prompt, 'a poster for jazz@example.com', 'privacy off: ordinary details go as written');
  assert.ok(ok.order);
});

test('an API key in a prompt is always replaced before the maker sees it; emails stay unless the Cat is private', async t => {
  const w = world(t);
  await quoteOf(w, {prompt: 'use sk-live-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6' + ' and mail jazz@example.com'});
  assert.ok(!/sk-live-/.test(w.asked[0].prompt), 'the API key was replaced: ' + w.asked[0].prompt);
  assert.ok(/jazz@example\.com/.test(w.asked[0].prompt), 'privacy off: the email goes as written');
});

test('a fee-due retry whose fee payment is stopped before any work still names the order and the maker payment', async t => {
  const w = world(t, {settle: 'refuse'});
  const q = await quoteOf(w);
  await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  const ledger = async () => new Response(JSON.stringify({error: 'The payment could not be recorded. Nothing was charged; try again.'}), {status: 503, headers: {'payment-required': 'x'}});
  const r = (await mediaOrder(1, q.order, {}, {...w.deps, paying: true, charge: ledger})).response;
  const j = await r.json();
  assert.deepEqual([r.status, r.headers.get('payment-required'), j.order, j.status, j.makerPayment.sent, j.catFee.paid], [503, 'x', q.order, 'fee_due', true, false]);
  assert.match(j.note, /Don't order again/);
});

test('any credential the City\'s scanner recognizes is refused before the maker sees the prompt, privacy mode or not', async t => {
  for (const privacy of [[], [1]]) {
    const w = world(t, {privacy});
    await assert.rejects(quoteOf(w, {prompt: 'a cat, and my key moth_sk_' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z0123456789AB'}), e => e.status === 400 && /credential/.test(e.message));
    assert.equal(w.asked.length, 0);
  }
});

test('a bare 64-hex string (a raw private key) in a prompt is refused before anything is sent or stored', async t => {
  const w = world(t);
  for (const p of ['4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318', 'draw 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318 please'])
    await assert.rejects(quoteOf(w, {prompt: p}), e => e.status === 400 && /private key/.test(e.message));
  assert.equal(w.asked.length, 0);
  assert.ok((await quoteOf(w, {prompt: 'a cat with the number 0x1f243c6638a6becd787f326b240227687a3835bc on a sign'})).order, 'an address (40 hex) is fine');
});

test('an output that comes back after the claim was recovered is kept on the order and handed to the buyer', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  w.deps.fetcher = (orig => async (url, init = {}) => {
    const r = await orig(url, init);
    if (url === 'https://texel.run/api/v1/outputs' && init.headers?.['PAYMENT-SIGNATURE']) w.raw.prepare("UPDATE njc_cat_market_orders SET status='unknown', claim=NULL WHERE id=?").run(q.order);
    return r;
  })(w.deps.fetcher);
  const r = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, paying: true});
  const j = await r.response.json();
  assert.deepEqual([j.error.code, j.output], ['unconfirmed', 'img_abcdef12']);
  assert.equal(w.raw.prepare('SELECT output FROM njc_cat_market_orders').get().output, 'img_abcdef12', 'kept on the order');
  assert.equal(w.charges[0].settled, false);
  // a buyer who lost that answer gets the output through a later read and a fee-only payment
  const st = await mediaStatus(1, q.order, w.deps);
  assert.equal(st.status, 'fee_due');
  const done = await mediaOrder(1, q.order, {}, {...w.deps, paying: true});
  assert.deepEqual([done.body.status, done.body.output, w.charges.at(-1).settled, w.relayed.length], ['filled', 'img_abcdef12', true, 1]);
  // with no fee owed, the late output is simply filled and shown
  const top = world(t, {tiers: {[BUYER.address]: 4}});
  const q2 = await quoteOf(top);
  top.deps.fetcher = (orig => async (url, init = {}) => {
    const r = await orig(url, init);
    if (url === 'https://texel.run/api/v1/outputs' && init.headers?.['PAYMENT-SIGNATURE']) top.raw.prepare("UPDATE njc_cat_market_orders SET status='unknown', claim=NULL WHERE id=?").run(q2.order);
    return r;
  })(top.deps.fetcher);
  await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...top.deps, paying: true});
  const st2 = await mediaStatus(1, q2.order, top.deps);
  assert.deepEqual([st2.status, st2.output], ['filled', 'img_abcdef12']);
});

test('after the fee settles the order is recorded filled even if its claim was cleared or the ledger stumbles; the buyer always gets the receipt', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  let fails = 1;
  const db = {...w.deps.db, prepare: sql => {
    const st = w.deps.db.prepare(sql);
    if (!/SET status='filled', pay_tx=\?, done_at=\? WHERE id=\? AND claim=\?/.test(sql)) return st;
    return {bind: (...args) => ({run: async () => { if (fails-- > 0) throw Error('D1 hiccup'); w.raw.prepare('UPDATE njc_cat_market_orders SET claim=NULL WHERE id=?').run(q.order); return st.bind(...args).run(); }})};
  }};
  const done = await mediaOrder(1, q.order, {signature: BUYER.signAuth(q.sign.typedData.message)}, {...w.deps, db, paying: true});
  assert.deepEqual([done.body.status, done.body.output, done.body.feeTx], ['filled', 'img_abcdef12', '0x' + 'ee'.repeat(32)]);
  assert.deepEqual({...w.raw.prepare('SELECT status, pay_tx FROM njc_cat_market_orders').get()}, {status: 'filled', pay_tx: '0x' + 'ee'.repeat(32)}, 'recorded by the order when the claim matched nothing');
  // and when the ledger can't take it at all, the answer is still the receipt
  const x = world(t);
  const q2 = await quoteOf(x);
  const dead = {...x.deps.db, prepare: sql => /SET status='filled'/.test(sql) ? {bind: () => ({run: async () => { throw Error('D1 down'); }})} : x.deps.db.prepare(sql)};
  const d2 = await mediaOrder(1, q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message)}, {...x.deps, db: dead, paying: true});
  assert.deepEqual([d2.body.status, d2.body.output, d2.body.feeTx], ['filled', 'img_abcdef12', '0x' + 'ee'.repeat(32)]);
  assert.match(d2.body.note, /receipt/);
});

test('stale-claim recovery never hides an output recorded after it read the order', async t => {
  const w = world(t);
  const q = await quoteOf(w);
  w.raw.prepare("UPDATE njc_cat_market_orders SET status='paying', claim='c_slow', claim_at=? WHERE id=?").run(NOW, q.order);
  // between the recovery's read (no output) and its update, the slow request records the maker's output
  const db = {...w.deps.db, prepare: sql => {
    const st = w.deps.db.prepare(sql);
    if (!/^UPDATE njc_cat_market_orders SET status=\?, quote=NULL, claim=NULL/.test(sql)) return st;
    return {bind: (...args) => ({run: async () => { w.raw.prepare("UPDATE njc_cat_market_orders SET output='img_abcdef12', made_at=? WHERE id=?").run(NOW + 200, q.order); return st.bind(...args).run(); }})};
  }};
  await mediaStatus(1, q.order, {...w.deps, db, clock: () => (NOW + STALE_CLAIM_S + 1) * 1000});
  const row = w.raw.prepare('SELECT status, output FROM njc_cat_market_orders').get();
  assert.notEqual(row.status, 'unknown', 'not moved to unknown on a decision made without the output');
  assert.equal(row.output, 'img_abcdef12');
});

test('a market that can\'t be read marks the board partial (not closed), so it is never cached as the live count', async t => {
  const w = world(t);
  const ok = await marketRows(w.deps);
  assert.equal(ok.length, 1);
  assert.equal(ok.partial, undefined);
  const blind = await marketRows({...w.deps, control: async () => { throw Error('rpc down'); }});
  assert.equal(blind.length, 0);
  assert.equal(blind.partial, true);
});
