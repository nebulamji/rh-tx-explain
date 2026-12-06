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
import {claimBurn, claimBurnWith} from './burn-claims.mjs';
import {catMarket} from './cat-market-tool.mjs';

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
// D1's batch is one transaction: statements in order, all or nothing.
function d1(raw) {
  return {batch: async stmts => { raw.exec('BEGIN'); try { const out = []; for (const st of stmts) out.push(await st.run()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
    prepare(sql) { const run = args => { const r = raw.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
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
    signedBy: (a, m, s) => signedBy('rh', a, m, s), ownerOf: async cat => owners[cat] || '0x' + '99'.repeat(20), tierOf: async () => ({level: 0}), isKey: async () => true, namedOn: true};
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
  assert.equal(ok.paidUntil, new Date((NOW + 90 * 86400) * 1000).toISOString());
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar-2', fee: 10, burnTx: tx(1)}), w.deps), e => e.status === 409 && /already paid/.test(e.message), 'reused');
  const stale = world(t, {receipts, blockAt: NOW - 2 * 86400});
  await assert.rejects(listMarket(await signedList(stale, {name: 'old-burn', fee: 10, burnTx: tx(4)}), stale.deps), /more than a day old/);
  // a second burn while listed adds a season
  const again = await listMarket(await signedList(w, {name: 'gpu-bar', fee: 12, burnTx: tx(4)}), w.deps);
  assert.equal(again.paidUntil, new Date((NOW + 180 * 86400) * 1000).toISOString());
  assert.deepEqual({...await listingTotals(w.deps.db)}.listingBurns, 2);
});

test('the listing is the lister\'s: signature required, the name stays theirs while listed, a fee change needs no burn', async t => {
  const w = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(2)]: {logs: [log(JAZZ, OTHER.address, ZERO, NEED)]}}});
  const forged = await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}, OTHER);
  await assert.rejects(listMarket({...forged, lister: LISTER.address}, w.deps), e => e.status === 401, 'only the burner can list with its burn');
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 5, burnTx: tx(2)}, OTHER), w.deps), e => e.status === 409);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_burn_claims').get().n, 1, 'the refused listing did not take its burn');
  const fee = await listMarket(await signedList(w, {name: 'gpu-bar', fee: 30}), w.deps);
  assert.equal(fee.changed, 'fee');
  await assert.rejects(listMarket(await signedList(w, {name: 'new-one', fee: 30}), w.deps), e => e.status === 402);
});

test('the holder exemption: a wallet holding a JazzCat lists free, checked by ownerOf, and its listing ends if the Cat leaves', async t => {
  const owners = {589: CATHOLDER.address};
  const w = world(t, {owners});
  const ok = await listMarket(await signedList(w, {name: 'cat-589-bar', fee: 15, cat: 589}, CATHOLDER), w.deps);
  assert.equal(ok.via, 'cat');
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_burn_claims').get().n, 0, 'no burn');
  // replaying the same signed request never stacks seasons: the free time is now + one season
  const req = await signedList(w, {name: 'cat-589-bar', fee: 15, cat: 589}, CATHOLDER);
  await listMarket(req, w.deps); await listMarket(req, w.deps);
  assert.equal(w.raw.prepare("SELECT free_until FROM njc_router_listings WHERE name='cat-589-bar'").get().free_until, NOW + 90 * 86400);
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
  assert.deepEqual([rows[0].usdgGross, rows[0].usdgToSeller, rows[0].usdgToBurnAuction], ['0.001890', '0.001701', '0.000189']);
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

test('two renewals at once each add a season; a burn and its extension are one transaction', async t => {
  const receipts = {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(2)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(3)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}};
  const w = world(t, {receipts});
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  const [a, b] = await Promise.all([listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(2)}), w.deps), listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(3)}), w.deps)]);
  assert.ok(a && b);
  assert.equal(w.raw.prepare("SELECT paid_until FROM njc_router_listings WHERE name='gpu-bar'").get().paid_until, NOW + 3 * 90 * 86400, 'three burns, three seasons');
  // a name held by another wallet: its burn is not claimed and nothing is written
  const other = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(9)]: {logs: [log(JAZZ, OTHER.address, ZERO, NEED)]}}});
  await listMarket(await signedList(other, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), other.deps);
  await assert.rejects(listMarket(await signedList(other, {name: 'gpu-bar', fee: 10, burnTx: tx(9)}, OTHER), other.deps), e => e.status === 409);
  assert.equal(other.raw.prepare('SELECT COUNT(*) n FROM njc_burn_claims WHERE tx=?').get(tx(9)).n, 0, 'the burn stays free for its owner');
});

test('one burn pays for one thing across the City: a listing burn can\'t pay a Compute Desk booking, and a booked burn can\'t list', async t => {
  const receipts = {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}, [tx(2)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}};
  const w = world(t, {receipts});
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  assert.equal(await claimBurn(w.deps.db, tx(1), 'compute_fill:cf_x', {who: LISTER.address}), false, 'listing first: the booking is refused');
  assert.equal(await claimBurn(w.deps.db, tx(2), 'compute_fill:cf_y', {who: LISTER.address}), true);
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar-2', fee: 10, burnTx: tx(2)}), w.deps), /already paid for something else/, 'booking first: the listing is refused');
  // a burn a fill took before the shared claims existed counts too
  const legacy = world(t, {receipts: {[tx(5)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}}});
  legacy.raw.exec('CREATE TABLE njc_compute_fills(id TEXT PRIMARY KEY, fee_tx TEXT UNIQUE)');
  legacy.raw.prepare('INSERT INTO njc_compute_fills(id, fee_tx) VALUES (?,?)').run('cf_old', tx(5));
  await assert.rejects(listMarket(await signedList(legacy, {name: 'gpu-bar', fee: 10, burnTx: tx(5)}), legacy.deps), /already paid for something else/);
});

test('a burn claim and the booking it pays for go in together: a booking that fails leaves the burn free', async t => {
  const w = world(t);
  const db = w.deps.db;
  w.raw.exec('CREATE TABLE njc_compute_fills(id TEXT PRIMARY KEY, fee_tx TEXT UNIQUE)');
  w.raw.prepare('INSERT INTO njc_compute_fills(id, fee_tx) VALUES (?,?)').run('cf_taken', '0xother');
  const failing = db.prepare('INSERT INTO njc_compute_fills(id, fee_tx) VALUES (?,?)').bind('cf_taken', tx(7)); // duplicate id: the insert fails
  assert.equal(await claimBurnWith(db, tx(7), 'compute_fill:cf_taken', {who: LISTER.address}, failing), false);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_burn_claims WHERE tx=?').get(tx(7)).n, 0, 'rolled back with the booking');
  const ok = db.prepare('INSERT INTO njc_compute_fills(id, fee_tx) VALUES (?,?)').bind('cf_new', tx(7));
  assert.equal(await claimBurnWith(db, tx(7), 'compute_fill:cf_new', {who: LISTER.address}, ok), true);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_burn_claims WHERE tx=?').get(tx(7)).n, 1);
});

test('a named quote is honored while valid even if the listing lapses; an unread fee block is a retry, never "send it again"', async t => {
  const sh = shares(1890n);
  const receipts = {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]},
    [tx(10)]: {logs: [log(USDG, BUYER.address, LISTER.address, sh.lister)]}, [tx(11)]: {logs: [log(USDG, BUYER.address, JAZZ_FEE_FLOW, sh.city)]}};
  const w = world(t, {receipts});
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  const q = await namedQuote('gpu-bar', {kind: 'image', prompt: 'a cat', payer: BUYER.address}, w.deps);
  const signature = BUYER.signAuth(q.sign.typedData.message);
  // the block times can't be read: retryable, and nothing is claimed
  const blind = {...w.deps, rpc: async (m, p) => m === 'eth_getBlockByNumber' ? null : w.deps.rpc(m, p)};
  await assert.rejects(namedOrder('gpu-bar', q.order, {signature, feeTxs: [tx(10), tx(11)]}, blind), e => e.status === 503 && /send the same request again/.test(e.message));
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM njc_router_fee_claims').get().n, 0);
  // the listing lapses after the quote: the buyer followed the quote, so it is honored, paid to the lister it named
  w.raw.prepare("UPDATE njc_router_listings SET paid_until=? WHERE name='gpu-bar'").run(NOW - 1);
  const done = await namedOrder('gpu-bar', q.order, {signature, feeTxs: [tx(10), tx(11)]}, w.deps);
  assert.equal(done.body.status, 'filled');
});

test('the MCP list flow: a burn step only for a valid, free (or own) name; a held name or an unreadable one is refused before any burn', async t => {
  const w = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}}});
  await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps);
  await assert.rejects(catMarket({action: 'list', name: 'gpu-bar', lister: OTHER.address, fee: 10}, w.deps), e => e.status === 409, 'held by another wallet');
  await assert.rejects(catMarket({action: 'list', name: 'No Spaces', lister: OTHER.address, fee: 10}, w.deps), /a-z, 0-9 and dashes/);
  const broken = {...w.deps, db: {...w.deps.db, prepare: sql => /FROM njc_router_listings WHERE name=\?/.test(sql) ? {bind: () => ({first: async () => { throw Error('D1 down'); }})} : w.deps.db.prepare(sql)}};
  await assert.rejects(catMarket({action: 'list', name: 'free-name', lister: OTHER.address, fee: 10}, broken), e => e.status === 503);
  const free = await catMarket({action: 'list', name: 'free-name', lister: OTHER.address, fee: 10}, w.deps);
  assert.equal(free.burn.step.to, JAZZ);
  assert.equal(free.sign, undefined, 'no text to sign before the burn');
  const own = await catMarket({action: 'list', name: 'gpu-bar', lister: LISTER.address, fee: 12}, w.deps);
  assert.ok(own.sign && /fee change only/.test(own.sign), 'the lister\'s own name: a fee change, no burn');
  const read = await catMarket({action: 'list', lister: OTHER.address}, w.deps);
  assert.equal(read.list.step, undefined, 'a read never carries a wallet-specific transaction');
});

test('markets of your own are dark until ROUTER_NAMED_MARKETS is on: no listing, burn, quote or order is taken', async t => {
  const w = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}}});
  const off = {...w.deps, namedOn: false};
  await assert.rejects(listQuote(off), e => e.status === 503 && e.code === 'not_open');
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), off), e => e.code === 'not_open');
  await assert.rejects(namedQuote('gpu-bar', {kind: 'image', prompt: 'x', payer: BUYER.address}, off), e => e.code === 'not_open');
  assert.deepEqual(await listingRows(off), []);
  await assert.rejects(catMarket({action: 'list', name: 'gpu-bar', lister: LISTER.address, fee: 10}, off), e => e.code === 'not_open');
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM sqlite_master WHERE name=?').get('njc_receipt_claims').n + w.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='njc_burn_claims'").get().n, 0, 'nothing was claimed or created');
});

test('an unreadable burn block time is a retry with the same burn, never "too old"', async t => {
  const w = world(t, {receipts: {[tx(1)]: {logs: [log(JAZZ, LISTER.address, ZERO, NEED)]}}});
  const blind = {...w.deps, rpc: async (m, p) => m === 'eth_getBlockByNumber' ? null : w.deps.rpc(m, p)};
  await assert.rejects(listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), blind), e => e.status === 503 && /same burnTx again/.test(e.message));
  assert.equal((await listMarket(await signedList(w, {name: 'gpu-bar', fee: 10, burnTx: tx(1)}), w.deps)).via, 'burn', 'the same burn lists once the time reads');
});
