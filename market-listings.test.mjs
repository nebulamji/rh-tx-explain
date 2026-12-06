// Burn to list (market-listings.mjs): the burn check (valid, wrong token, too small, stale, reused), the JazzCat holder
// exemption by ownerOf, name ownership across seasons, and a named market's order paid by two transfers (90% to the
// lister, 10% to JazzFeeFlow) checked on chain before the source sees it. sqlite for D1; a synthetic chain; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {authDigest} from './texel.mjs';
import {jazzForFee, microUsdgPerJazz, JAZZ, JAZZ_FEE_FLOW, JAZZ_BUFFER_BPS} from './compute-exchange.mjs';
import {listMessage, listMarket, listQuote, listingRows, listingTotals, namedQuote, namedOrder, shares, listConfig, LIST_DEFAULTS} from './market-listings.mjs';
import {marketConfig, _resetTexel} from './cat-market.mjs';

globalThis.fetch = async u => { throw new TypeError('offline: ' + String(u)); };
const hex = b => '0x' + Buffer.from(b).toString('hex');
const wallet = byte => { const priv = Uint8Array.from(Buffer.alloc(32, byte)); return {address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)),
  signMessage: async m => { const s = secp256k1.sign(personalHash(m), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); },
  signAuth: auth => { const s = secp256k1.sign(authDigest(auth), priv); return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16); }}; };
const LISTER = wallet(0x41), OTHER = wallet(0x42), BUYER = wallet(0x43), CATHOLDER = wallet(0x44);
const NOW = 1_796_300_000, USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x' + '0'.repeat(40);
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = v => BigInt(v).toString(16).padStart(64, '0'), pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
const SQRT = isqrt(40n * (1n << 192n) / 10n ** 18n), PRICE = microUsdgPerJazz(SQRT); // about 0.00004 USDG a $JAZZ
const NEED = jazzForFee(25_000_000n, [PRICE]).wei * 10_000n / JAZZ_BUFFER_BPS;
const tx = n => '0x' + n.toString(16).padStart(64, '0');
function d1(raw) {
  return {prepare(sql) { const run = args => { const r = raw.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => raw.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: raw.prepare(sql).all(...args)})}),
      run: async () => { if (/^\s*(CREATE|DROP|ALTER)/i.test(sql)) { raw.exec(sql); return {meta: {changes: 0}}; } return run([]); },
      first: async () => raw.prepare(sql).get() ?? null, all: async () => ({results: raw.prepare(sql).all()})}; }};
}
const log = (token, from, to, amount) => ({address: token, topics: [TRANSFER, pad(from), pad(to)], data: '0x' + word(amount)});
function world(t, {receipts = {}, blockAt = NOW - 60, owners = {}, relay = 201} = {}) {
  _resetTexel();
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  const relayed = [];
  const rpc = async (method, params) => {
    if (method === 'eth_getTransactionReceipt') { const r = receipts[params[0]]; return r ? {status: '0x1', blockNumber: '0x10', ...r} : null; }
    if (method === 'eth_getBlockByNumber') return {timestamp: '0x' + (typeof blockAt === 'function' ? blockAt(params[0]) : blockAt).toString(16)};
    if (method === 'eth_blockNumber') return '0x1000';
    if (method === 'eth_getLogs') throw Error('range too wide');
    if (method === 'eth_call') return '0x' + word(SQRT) + word(0).repeat(3); // StateView.getSlot0: the pool's price now and an hour ago
    throw Error('unexpected ' + method);
  };
  const fetcher = async (url, init = {}) => {
    if (url === 'https://texel.run/api/v1/models') return Response.json({data: [{id: 'seedream-4', kind: 'image', priceUsd: 0.027, unit: '1 image'}]});
    if (url === 'https://texel.run/api/v1/outputs') {
      if (!init.headers['PAYMENT-SIGNATURE']) return new Response('{}', {status: 402, headers: {'payment-required': btoa(JSON.stringify({x402Version: 2, resource: {url: 'https://texel.run/api/v1/outputs'},
        accepts: [{scheme: 'exact', network: 'eip155:4663', amount: '18900', asset: USDG, payTo: '0x0f9ca8534fe3e2282d3e483861319381219445f0', maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}}]}))}});
      relayed.push(1);
      return relay === 201 ? Response.json({id: 'img_named001'}, {status: 201}) : new Response('{}', {status: relay});
    }
    throw new TypeError('offline ' + url);
  };
  const deps = {db: d1(raw), rpc, fetcher, clock: () => NOW * 1000, listConfig: listConfig({ROUTER_LIST_USDG: '25', ROUTER_SEASON_DAYS: '90'}), config: marketConfig({}),
    signedBy: (a, m, s) => signedBy('rh', a, m, s), ownerOf: async cat => owners[cat] || '0x' + '99'.repeat(20), tierOf: async () => ({level: 0}), isKey: async () => true};
  return {raw, deps, relayed};
}
async function signedList(w, fields, by = LISTER) {
  const at = NOW - 10, feeBps = Math.round(fields.fee * 100);
  const sign = listMessage({name: fields.name, lister: fields.lister ?? by.address, feeBps, burnTx: fields.cat == null ? fields.burnTx : null, cat: fields.cat ?? null, at});
  return {lister: by.address, ...fields, at, signature: await by.signMessage(sign)};
}

test('the listing price: 25 USDG of $JAZZ at the live price (plus 5% in the quote), one burn step from the lister\'s wallet', async t => {
  const w = world(t);
  const q = await listQuote(w.deps, {lister: LISTER.address});
  assert.equal(q.price.usdg, '25.000000');
  assert.equal(q.price.seasonDays, 90);
  assert.equal(q.step.to, JAZZ);
  assert.equal(q.step.data.slice(0, 10), '0x42966c68', 'JAZZ.burn(uint256)');
  assert.equal(BigInt('0x' + q.step.data.slice(10)), jazzForFee(25_000_000n, [PRICE]).wei);
  assert.deepEqual(LIST_DEFAULTS, {listMicro: 25_000_000n, seasonDays: 90});
});

test('the burn check: valid lists for a season; wrong token, too small, stale and reused are refused', async t => {
  const receipts = {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(2)]: {logs: [log('0x' + '77'.repeat(20), LISTER.address, ZERO, NEED * 10n)]},
    [tx(3)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED - 1n)]}, [tx(4)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]},
    [tx(5)]: {logs: [log(JAZZ, OTHER.address, ZERO, NEED)]}};
  const w = world(t, {receipts});
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(2)}), w.deps), /No \$JAZZ/, 'wrong token');
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(3)}), w.deps), /a listing needs at least/, 'too small');
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(5)}), w.deps), /No \$JAZZ/, 'someone else\'s burn');
  const ok = await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  assert.equal(ok.via, 'burn');
  assert.equal(ok.ends, new Date((NOW + 90 * 86400) * 1000).toISOString());
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar-2', fee: 10, burnTx: tx(1)}), w.deps), e => e.status === 409 && /already paid/.test(e.message), 'reused');
  const stale = world(t, {receipts, blockAt: NOW - 2 * 86400});
  await assert.rejects(listMarket(await signedList(stale, {name: 'old-burn', fee: 10, burnTx: tx(4)}), stale.deps), /more than a day old/);
  // a second burn while listed adds a season
  const again = await listMarket(await signedList(w, {name: 'gpu-bar', fee: 12, burnTx: tx(4)}), w.deps);
  assert.equal(again.ends, new Date((NOW + 180 * 86400) * 1000).toISOString());
  assert.deepEqual({...await listingTotals(w.deps.db)}.listingBurns, 2);
});

test('the listing is the lister\'s: signature required, the name stays theirs while listed, a fee change needs no burn', async t => {
  const w = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(2)]: {logs: [log(JAZZ, OTHER.address, ZERO, NEED)]}}});
  const forged = await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}, OTHER);
  await assert.rejects(listMarket({...forged, lister: LISTER.address}, w.deps), e => e.status === 401, 'only the burner can list with its burn');
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 5, burnTx: tx(2)}, OTHER), w.deps), e => e.status === 409);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_router_listing_burns').get().n, 1, 'the refused listing gave its burn back');
  const fee = await listMarket(await signedList(w, {name: 'gpu-bar', fee: 30}), w.deps);
  assert.equal(fee.changed, 'fee');
  await assert.rejects(listMarket(await signedList(w, {name: 'new-one', fee: 30}), w.deps), e => e.status === 402);
});

test('the holder exemption: a wallet holding a JazzCat lists free, checked by ownerOf, and its listing ends if the Cat leaves', async t => {
  const owners = {589: CATHOLDER.address};
  const w = world(t, {owners});
  const ok = await listMarket(await signedList(w, {name: 'cat-589-bar', fee: 15, cat: 589}, CATHOLDER), w.deps);
  assert.equal(ok.via, 'cat');
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_router_listing_burns').get().n, 0, 'no burn');
  await assert.rejects(listMarket(await signedList(w, {name: 'not-mine', fee: 15, cat: 589}, LISTER), w.deps), e => e.status === 403);
  assert.equal((await listingRows(w.deps)).length, 1);
  owners[589] = LISTER.address;
  assert.equal((await listingRows(w.deps)).length, 0, 'the Cat changed hands: the free listing is off the board');
});

test('a named market\'s order: the fee is two transfers (90% lister, 10% JazzFeeFlow), checked on chain, used once, given back if the source refuses', async t => {
  assert.deepEqual(shares(3780n), {city: 378n, lister: 3402n});
  const sh = shares(1890n);
  const receipts = {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]},
    [tx(10)]: {logs: [log(USDG, BUYER.address, LISTER.address, sh.lister)]}, [tx(11)]: {logs: [log(USDG, BUYER.address, JAZZ_FEE_FLOW, sh.city)]},
    [tx(12)]: {logs: [log(USDG, BUYER.address, LISTER.address, sh.lister - 1n), log(USDG, BUYER.address, JAZZ_FEE_FLOW, sh.city)]}};
  const w = world(t, {receipts});
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  const q = await namedQuote('gpu-bar', {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  assert.equal(q.price.fee, '0.001890');
  assert.deepEqual(q.feeSteps.map(s => s.to), [USDG, USDG]);
  assert.equal(q.feeSteps[0].data.slice(34, 74), LISTER.address.slice(2));
  assert.equal(q.feeSteps[1].data.slice(34, 74), JAZZ_FEE_FLOW.slice(2));
  assert.equal(q.split.appliesTo, 'the fee only');
  const signature = BUYER.signAuth(q.sign.typedData.message);
  await assert.rejects(namedOrder('gpu-bar', q.order, {signature, feeTxs: [tx(12)]}, w.deps), /needs 0.001701/, 'short to the lister');
  await assert.rejects(namedOrder('gpu-bar', q.order, {signature, feeTxs: [tx(10)]}, w.deps), /JazzFeeFlow/, 'missing the City\'s 10%');
  assert.equal(w.relayed.length, 0);
  const done = await namedOrder('gpu-bar', q.order, {signature, feeTxs: [tx(10), tx(11)]}, w.deps);
  assert.equal(done.body.status, 'filled');
  assert.equal(w.relayed.length, 1);
  const q2 = await namedQuote('gpu-bar', {kind: 'image', prompt: 'another', payer: BUYER.address}, w.deps);
  await assert.rejects(namedOrder('gpu-bar', q2.order, {signature: BUYER.signAuth(q2.sign.typedData.message), feeTxs: [tx(10), tx(11)]}, w.deps), e => e.status === 409, 'a fee pays once');
  const rows = await listingRows(w.deps);
  assert.equal(rows[0].ordersFilled, 1);
  assert.equal(rows[0].usdgEarned, '0.001890');
  // the source refuses: the fee transactions are free for a new quote
  const r = world(t, {receipts, relay: 500});
  await listMarket(await signedList(r, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), r.deps);
  const q3 = await namedQuote('gpu-bar', {kind: 'image', prompt: 'a cat', payer: BUYER.address}, r.deps);
  await assert.rejects(namedOrder('gpu-bar', q3.order, {signature: BUYER.signAuth(q3.sign.typedData.message), feeTxs: [tx(10), tx(11)]}, r.deps), e => e.status === 502);
  assert.equal(r.raw.prepare('SELECT COUNT(*) n FROM njc_router_fee_claims').get().n, 0);
  // and a fee sent more than 30 minutes ago doesn't count
  const old = world(t, {receipts, blockAt: b => b === '0x10' ? NOW - 3600 : NOW});
  await listMarket(await signedList(old, {name: 'gpu-bar', fee: 10, cat: null, burnTx: tx(1)}), {...old.deps, rpc: async (m, p) => m === 'eth_getBlockByNumber' ? {timestamp: '0x' + (NOW - 60).toString(16)} : old.deps.rpc(m, p)});
  const q4 = await namedQuote('gpu-bar', {kind: 'image', prompt: 'a cat', payer: BUYER.address}, old.deps);
  await assert.rejects(namedOrder('gpu-bar', q4.order, {signature: BUYER.signAuth(q4.sign.typedData.message), feeTxs: [tx(10), tx(11)]}, old.deps), /30 minutes/);
});
