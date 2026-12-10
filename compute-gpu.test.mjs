// GPUs on the Compute Desk (compute-gpu.mjs): prepaid, margin floor, busy = no charge, no margin = no GPU. Offline: a fake
// supplier, facilitator and chain, real EIP-712 signatures from a throwaway key, and an in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {deskCharges, gpuTerms, planGpu, claimGpu, gpuInstance, gpuSupply, gpuMarginRound, INSTANCES, GPUS, SUPPLIER, FACILITATOR, OPEN_PLANS} from './compute-gpu.mjs';
import {authDigest} from './texel.mjs';
import {computeJob} from './compute-job.mjs';
import {gpuQuotes} from './compute-exchange.mjs';
import {gpuIndex} from './compute-index.mjs';

const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const PRIV = secp256k1.utils.randomPrivateKey(), PAYER = hex(keccak_256(secp256k1.getPublicKey(PRIV, false).slice(1)).slice(12));
const STRANGER_PRIV = secp256k1.utils.randomPrivateKey(), STRANGER = hex(keccak_256(secp256k1.getPublicKey(STRANGER_PRIV, false).slice(1)).slice(12));
const sign = (auth, priv = PRIV) => { const s = secp256k1.sign(authDigest(auth), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); };
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SSH = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const INS = 'ins_0af31a22-63a6-43fe-9eaa-c5d609a24367', T0 = 1_800_000_000_000;
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');

function d1() {
  const raw = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({bind: (...a) => stmt(sql, a), run: async () => { const r = raw.prepare(sql).run(...args); return {meta: {changes: r.changes}}; },
    first: async () => raw.prepare(sql).get(...args) ?? null, all: async () => ({results: raw.prepare(sql).all(...args)})});
  return {raw, prepare: sql => stmt(sql)};
}
// The chain: Cats held, the payer's USDG, and which authorizations are used.
function chain({cats = {[PAYER]: 1n}, usdg = 100_000_000n, used = new Set(), owners = {}, state = {}, logs = new Set(), canceled = new Set()} = {}) {
  if (state.usdg == null) state.usdg = usdg;
  return async (method, params) => {
    if (method === 'eth_blockNumber') return '0x100000';
    if (method === 'eth_getLogs') { const n = params[0].topics[2].slice(2).toLowerCase(), cancel = params[0].topics[0] === '0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81';
      return (cancel ? canceled : logs).has(n) ? [{transactionHash: '0x' + 'ef'.repeat(32)}] : []; }
    if (method !== 'eth_call') throw Error('unexpected ' + method);
    const {to, data} = params[0], arg = '0x' + data.slice(34, 74);
    if (to === JAZZCATS && data.startsWith('0x70a08231')) return word(cats[arg] ?? 0n);
    if (to === JAZZCATS && data.startsWith('0x6352211e')) return word(BigInt(owners[Number(BigInt('0x' + data.slice(10)))] || 0));
    if (to === USDG && data.startsWith('0x70a08231')) return word(state.usdg);
    if (to === USDG && data.startsWith('0xe94a0102')) return word(used.has(data.slice(74).toLowerCase()) ? 1 : 0);
    if (data.startsWith('0xfc0c546a')) return '0x';
    return word(0); // staked
  };
}
const GPUS_BODY = {open: ['rtx-2000-ada', 'rtx-4090', 'h100-pcie'], data: [{id: 'rtx-2000-ada', name: 'RTX 2000 Ada', vramGb: 16, rateCreditsPerHour: 0.24},
  {id: 'rtx-4090', name: 'RTX 4090', vramGb: 24, rateCreditsPerHour: 0.89}, {id: 'h100-pcie', name: 'H100 PCIe', vramGb: 80, rateCreditsPerHour: 2.89},
  {id: 'b200', name: 'B200', vramGb: 180, rateCreditsPerHour: 7.99}]};
const required = (url, amount, over = {}) => btoa(JSON.stringify({x402Version: 2, resource: {url, description: 'Minutes of a GPU', mimeType: 'application/json'},
  accepts: [{scheme: 'exact', network: 'eip155:4663', amount: String(amount), asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: '0x0F9Ca8534Fe3E2282d3E483861319381219445f0', maxTimeoutSeconds: 120, extra: {name: 'Global Dollar', version: '1'}, ...over}]}));
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...headers}});
// The supplier and the facilitator. start: what a paid POST /instances answers; settle: the facilitator's settle per payTo.
function world({start = 'ok', settle = {}, verify = true, used, onSettle} = {}) {
  const log = [];
  const fetcher = async (url, o = {}) => {
    url = String(url); const paid = o.headers?.['PAYMENT-SIGNATURE'];
    log.push({url, method: o.method || 'GET', paid: !!paid, body: o.body});
    if (url === GPUS) return json(GPUS_BODY);
    if (url.startsWith('https://console-api.akash.network')) return json({models: []});
    if (url === FACILITATOR + '/verify') return json(verify === true ? {isValid: true} : {isValid: false, invalidReason: verify});
    if (url === FACILITATOR + '/settle') {
      const to = JSON.parse(o.body).paymentRequirements.payTo.toLowerCase(), s = typeof settle[to] === 'function' ? settle[to]() : settle[to] ?? 'ok';
      onSettle?.(to, s);
      if (s === 'ok') return json({success: true, transaction: '0x' + 'ab'.repeat(32)});
      if (s === 'hiccup') throw Error('facilitator 502');
      return json({success: false, errorReason: s});
    }
    if (url === INSTANCES && o.method === 'POST' && !paid) { const b = JSON.parse(o.body); const rate = GPUS_BODY.data.find(g => g.id === b.gpu).rateCreditsPerHour;
      return new Response('{}', {status: 402, headers: {'payment-required': required(INSTANCES, Math.round(rate * 0.7 * b.minutes / 60 * 1e6))}}); }
    if (url === INSTANCES && paid) {
      const p = JSON.parse(atob(paid)); if (used) used.add(p.payload.authorization.nonce.slice(2).toLowerCase());
      if (start === 'busy') { used?.delete(p.payload.authorization.nonce.slice(2).toLowerCase()); return json({error: {message: 'busy'}}, 503); }
      if (start === 'lost') throw Error('socket hang up');
      return json({id: INS, gpu: 'rtx-4090', status: 'starting', ssh: null, jupyter: {port: 8888, token: 'secret-jupyter-token'}}, 201, {'payment-response': btoa(JSON.stringify({success: true, transaction: '0x' + 'cd'.repeat(32)}))});
    }
    if (url === `${INSTANCES}/${INS}/minutes` && o.method === 'POST' && !paid) return new Response('{}', {status: 402, headers: {'payment-required': required(url, Math.round(0.89 * 0.7 * JSON.parse(o.body).minutes / 60 * 1e6))}});
    if (url === `${INSTANCES}/${INS}/minutes` && paid) return json({id: INS, status: 'running', creditsLastSeconds: 3600});
    if (url === `${INSTANCES}/${INS}/terminate`) return json({id: INS, status: 'ended'});
    if (url === `${INSTANCES}/${INS}`) return json({id: INS, gpu: 'rtx-4090', status: 'running', rateMicrosPerHour: 890000, ssh: {user: 'root', host: '213.173.99.23', port: 31033}, jupyter: {port: 8888, token: 'secret-jupyter-token'}, creditsLastSeconds: 1500, diskGb: 50});
    throw Error('unexpected fetch ' + url);
  };
  return {fetcher, log};
}
const base = {action: 'plan', offerId: 'gpu:rtx-4090', minutes: 30, sshPublicKey: SSH, payer: PAYER};
const signAll = (plan, priv = PRIV) => Object.fromEntries(plan.sign.map(x => [x.role, sign(x.typedData.message, priv)]));

test('the Desk charges: at least 15% to the City, 0.5% to the $JAZZ buyback, a seat\'s markup on top', () => {
  assert.deepEqual(deskCharges(1_000_000n, 1000), {supplier: 1_000_000n, city: 150_000n, burn: 5_000n, markup: 100_000n, total: 1_255_000n});
  const small = deskCharges(28_000n);
  assert.equal(small.city, 5_000n, 'never under 0.005 USDG'); assert.equal(small.burn, 1_000n, 'the facilitator\'s 0.001 USDG floor (its /supported min 1000): 0.5% of 0.028 is 0.00014, refused at the house booking'); assert.equal(small.markup, 0n);
  assert.equal(deskCharges(311_500n).city, 46_725n, '15% of the RTX 4090 half hour, rounded up');
  // a 10-minute RTX 2000 Ada through a 1% seat: every part at or over the facilitator's 0.001 USDG minimum (review-2 12-10)
  const seat1 = deskCharges(28_000n, 100);
  assert.deepEqual(seat1, {supplier: 28_000n, city: 5_000n, burn: 1_000n, markup: 1_000n, total: 35_000n});
  for (const k of ['city', 'burn', 'markup']) assert.ok(seat1[k] >= 1_000n, `${k} meets the facilitator's minimum`);
  assert.equal(deskCharges(28_000n, 0).markup, 0n, 'no seat, no markup part');
});

test('the supplier\'s terms are checked in full before anything is offered to sign', () => {
  const t = gpuTerms(required(INSTANCES, 311_500), {listPerHour: 0.89, minutes: 30});
  assert.equal(t.amount, 311_500n);
  assert.throws(() => gpuTerms(required('https://texel.run/api/v1/outputs', 311_500), {listPerHour: 0.89, minutes: 30}), /shape/);
  assert.throws(() => gpuTerms(required(INSTANCES, 311_500, {payTo: '0x' + '11'.repeat(20)}), {listPerHour: 0.89, minutes: 30}), /payee/);
  assert.throws(() => gpuTerms(required(INSTANCES, 311_500, {maxTimeoutSeconds: 3600}), {listPerHour: 0.89, minutes: 30}), /amount or domain/);
  assert.throws(() => gpuTerms(required(INSTANCES, 445_001), {listPerHour: 0.89, minutes: 30}), /above the list rate/);
  assert.throws(() => gpuTerms(required(INSTANCES, 311_500, {network: 'eip155:8453'}), {listPerHour: 0.89, minutes: 30}), /network/);
  assert.throws(() => gpuTerms(null, {listPerHour: 0.89, minutes: 30}), /no terms/);
});

test('plan: dark until the route opens; members only, or through a seated Cat', async () => {
  const w = world(), db = d1();
  await assert.rejects(planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: false}), /open soon/);
  assert.equal(w.log.length, 0, 'nothing asked while dark');
  await assert.rejects(planGpu({...base, payer: STRANGER}, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true}), e => e.code === 403);
  await assert.rejects(planGpu({...base, minutes: 5}, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true}), /minutes is 10 to 1440/);
  await assert.rejects(planGpu({...base, sshPublicKey: 'not a key'}, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true}), /sshPublicKey/);
  await assert.rejects(planGpu({...base, offerId: 'gpu:b200'}, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true}), /not open/);
});

test('one wallet only (GPU_ROUTE_ONLY): every other payer is refused as if closed, the one wallet plans; compute_job passes it', async () => {
  const w = world(), db = d1(), rpc = chain({cats: {[PAYER]: 1n, [STRANGER]: 1n}});
  await assert.rejects(planGpu({...base, payer: STRANGER}, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, only: PAYER, clock: () => T0}), /open soon/);
  assert.equal(w.log.length, 0, 'nothing asked for anyone else');
  assert.ok((await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, only: PAYER.toUpperCase().replace('0X', '0x'), clock: () => T0})).booking, 'the one wallet, any case');
  await assert.rejects(computeJob({...base, payer: STRANGER}, {fetcher: w.fetcher, rpc, db, city: CITY, gpuOpen: true, gpuOnly: PAYER, clock: () => T0}), /open soon/);
  assert.ok((await computeJob(base, {fetcher: w.fetcher, rpc, db, city: CITY, gpuOpen: true, gpuOnly: PAYER, clock: () => T0})).booking);
});

test('plan: every authorization written by the City, field by field, from the supplier\'s own price', async () => {
  const w = world(), db = d1();
  const p = await planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => T0});
  assert.deepEqual(p.sign.map(x => x.role), ['supplier', 'city', 'burn']);
  const m = Object.fromEntries(p.sign.map(x => [x.role, x.typedData.message]));
  assert.equal(m.supplier.to, SUPPLIER); assert.equal(m.supplier.value, '311500'); assert.equal(m.supplier.validBefore, String(T0 / 1000 + 120));
  assert.equal(m.city.to, CITY); assert.equal(m.city.value, '46725'); assert.equal(m.burn.to, FEE_FLOW); assert.equal(m.burn.value, '1558');
  assert.equal(m.city.validBefore, String(T0 / 1000 + 900), 'the City\'s parts: 15 minutes, set by the server');
  for (const x of Object.values(m)) { assert.equal(x.from, PAYER); assert.equal(x.validAfter, '0'); assert.match(x.nonce, /^0x[0-9a-f]{64}$/); }
  assert.equal(new Set(Object.values(m).map(x => x.nonce)).size, 3, 'a nonce each');
  assert.equal(p.price.totalUsdg, '0.359783'); assert.equal(p.sign[0].typedData.domain.chainId, 4663);
  assert.equal(w.log.filter(x => x.paid).length, 0, 'planning pays nothing');
  // unpaid plans are capped per payer
  for (let i = 1; i < OPEN_PLANS; i++) await planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => T0});
  await assert.rejects(planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => T0}), e => e.code === 429);
  // a stranger who filled this member's plans from its own address doesn't block the member's own
  const other = await planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => T0, caller: '203.0.113.9'});
  assert.ok(other.booking, 'counted per caller');
  // the caller is kept keyed (the day's random salt), never as the address or an unkeyed hash, and only while the plan is unpaid
  const row = await db.prepare('SELECT caller FROM njc_gpu_bookings WHERE id=?').bind(other.booking).first(), {createHash} = await import('node:crypto');
  assert.match(row.caller, /^[0-9a-f]{32}$/); assert.notEqual(row.caller, createHash('sha256').update('gpu-caller:203.0.113.9').digest('hex'));
  assert.equal(JSON.stringify(await db.prepare('SELECT * FROM njc_gpu_bookings').all()).includes('203.0.113.9'), false, 'no address stored');
  await planGpu(base, {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => T0 + 601_000, caller: '198.51.100.7'});
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE caller IS NOT NULL AND at<?").bind(T0 / 1000 + 1).first()).n, 0, 'gone after 10 minutes');
});

test('plan through a seated Cat: its markup to the Cat\'s own wallet; a lapsed seat refuses the claim', async () => {
  const w = world(), db = d1();
  await db.prepare('CREATE TABLE IF NOT EXISTS njc_compute_seats(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, wallet TEXT NOT NULL, markup_bps INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL)').run();
  const holder = '0x' + '77'.repeat(20), catWallet = '0x' + '88'.repeat(20);
  await db.prepare("INSERT INTO njc_compute_seats VALUES (589, ?, ?, 1000, 'seated', 1)").bind(holder, catWallet).run();
  const rpc = chain({cats: {}, owners: {589: holder}}), catPayee = async cat => (cat === 589 ? catWallet : null);
  await assert.rejects(planGpu({...base, payer: STRANGER, viaCat: 589}, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0}), /payee/, 'no payee read, no plan');
  const p = await planGpu({...base, payer: STRANGER, viaCat: 589}, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0, catPayee});
  const mk = p.sign.find(x => x.role === 'markup').typedData.message;
  assert.equal(mk.to, catWallet); assert.equal(mk.value, '31150'); assert.equal(p.price.viaCat, 589);
  const sigs = signAll(p, STRANGER_PRIV);
  await assert.rejects(claimGpu({booking: p.booking, signatures: sigs}, {fetcher: w.fetcher, rpc: chain({cats: {}, owners: {589: '0x' + '99'.repeat(20)}}), db, open: true, clock: () => T0 + 5000, catPayee}), /seat lapsed/);
  await assert.rejects(claimGpu({booking: p.booking, signatures: sigs}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, catPayee: async () => '0x' + '55'.repeat(20)}), /payee changed/);
  const ok = await claimGpu({booking: p.booking, signatures: sigs}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, catPayee});
  assert.equal(ok.paid.catMarkupUsdg, '0.031150');
  const fill = await db.prepare('SELECT proof FROM njc_compute_fills').first();
  assert.equal(JSON.parse(fill.proof).viaCat, 589, 'the seat leaderboard sees the booking'); assert.equal(JSON.parse(fill.proof).markupMicro, 31150);
});

test('claim: only the payer\'s signatures over exactly the plan; inside the window; the whole sum payable; nothing moves before', async () => {
  const w = world(), db = d1(), rpc = chain();
  const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  const sigs = signAll(p), at = () => T0 + 5000;
  await assert.rejects(claimGpu({booking: p.booking, signatures: {...sigs, city: sign(p.sign[1].typedData.message, STRANGER_PRIV)}}, {fetcher: w.fetcher, rpc, db, open: true, clock: at}), e => e.code === 401);
  const tampered = {...p.sign[1].typedData.message, value: '1'};
  await assert.rejects(claimGpu({booking: p.booking, signatures: {...sigs, city: sign(tampered)}}, {fetcher: w.fetcher, rpc, db, open: true, clock: at}), e => e.code === 401, 'a signature over other terms is not the plan');
  await assert.rejects(claimGpu({booking: p.booking, signatures: {supplier: sigs.supplier}}, {fetcher: w.fetcher, rpc, db, open: true, clock: at}), /signatures.city is missing/);
  await assert.rejects(claimGpu({booking: p.booking, signatures: sigs}, {fetcher: w.fetcher, rpc: chain({usdg: 300_000n}), db, open: true, clock: at}), e => e.code === 402);
  await assert.rejects(claimGpu({booking: p.booking, signatures: sigs}, {fetcher: world({verify: 'invalid_signature'}).fetcher, rpc, db, open: true, clock: at}), /did not check out/);
  assert.equal(w.log.filter(x => x.paid).length, 0, 'the supplier was never paid by a refused claim');
  await assert.rejects(claimGpu({booking: p.booking, signatures: sigs}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 115_000}), e => e.code === 410);
  assert.equal((await db.prepare('SELECT status FROM njc_gpu_bookings WHERE id=?').bind(p.booking).first()).status, 'expired');
});

test('claim: the GPU starts, then the City settles its margin first; the key goes back once and only its hash is kept', async () => {
  const used = new Set(), w = world({used}), db = d1(), rpc = chain({used});
  const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  const r = await claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000});
  assert.equal(r.claimed, true); assert.equal(r.instance, INS); assert.equal(r.txs.supplier, '0x' + 'cd'.repeat(32));
  assert.equal(JSON.stringify(r).includes('secret-jupyter-token'), false, 'the Jupyter token is never passed on');
  const order = w.log.filter(x => x.url === FACILITATOR + '/settle').map(x => JSON.parse(x.body).paymentRequirements.payTo.toLowerCase());
  assert.deepEqual(order, [CITY, FEE_FLOW], 'the margin settles first, then the buyback');
  const start = w.log.findIndex(x => x.paid), firstSettle = w.log.findIndex(x => x.url === FACILITATOR + '/settle');
  assert.ok(start >= 0 && start < firstSettle, 'nothing of the City\'s settles before the GPU starts');
  const row = await db.prepare('SELECT * FROM njc_gpu_bookings WHERE id=?').bind(p.booking).first();
  assert.equal(row.status, 'filled'); assert.match(row.instance_sha, /^0x[0-9a-f]{64}$/); assert.equal(JSON.stringify(row).includes(INS), false, 'the key is never stored');
  const fill = await db.prepare('SELECT * FROM njc_compute_fills').first();
  assert.equal(fill.what, 'RTX 4090'); assert.equal(fill.price_micro, 311_500); assert.equal(fill.fee_micro, 1558); assert.equal(fill.units, 0.5);
  await assert.rejects(claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 6000}), e => e.code === 409, 'one claim per booking');
  assert.equal((await db.prepare('SELECT caller FROM njc_gpu_bookings WHERE id=?').bind(p.booking).first()).caller, null, 'a claimed plan keeps no caller');
});

test('claim: a busy GPU charges nothing; a lost answer after the supplier took it charges no City part', async () => {
  for (const [start, status, re] of [['busy', 'busy', /just got taken; nothing was charged/], ['lost', 'unknown', /answer was lost/], ['unread', 'unknown', /couldn't tell/]]) {
    const used = new Set(), w = world({start: start === 'unread' ? 'lost' : start, used}), db = d1(), rpc0 = chain({used});
    let reads = 0; const rpc = start !== 'unread' ? rpc0 : async (m, p) => (m === 'eth_call' && p[0].data.startsWith('0xe94a0102') && ++reads > 0 ? (() => { throw Error('node down'); })() : rpc0(m, p));
    if (start === 'lost') { const f = w.fetcher; w.fetcher = async (u, o) => { if (String(u) === INSTANCES && o?.headers?.['PAYMENT-SIGNATURE']) used.add(JSON.parse(atob(o.headers['PAYMENT-SIGNATURE'])).payload.authorization.nonce.slice(2).toLowerCase()); return f(u, o); }; }
    const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
    await assert.rejects(claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000}), re);
    assert.equal(w.log.filter(x => x.url === FACILITATOR + '/settle').length, 0, `${start}: no City part settles`);
    assert.equal((await db.prepare('SELECT status FROM njc_gpu_bookings WHERE id=?').bind(p.booking).first()).status, status);
    assert.equal(await db.prepare('SELECT * FROM njc_compute_fills').first().catch(() => null), null);
  }
});

test('claim: no margin, no GPU, but only when the chain says the payer voided it; a hiccup keeps the GPU and retries', async () => {
  // void by the payer: the wallet emptied after the GPU started -> the GPU is ended, nothing else settles, and the wallet books no more
  let state = {}, w = world({settle: {[CITY]: 'insufficient_funds'}}), db = d1(), rpc = chain({state});
  let p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  const drain = w.fetcher; w.fetcher = async (u, o) => { const r = await drain(u, o); if (String(u) === INSTANCES && o?.headers?.['PAYMENT-SIGNATURE']) state.usdg = 1000n; return r; };
  await assert.rejects(claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, wait: async () => {}}), /GPU was ended/);
  assert.ok(w.log.some(x => x.url === `${INSTANCES}/${INS}/terminate`), 'the GPU is ended');
  assert.equal(w.log.filter(x => x.url === FACILITATOR + '/settle').length, 1, 'a plain refusal is asked once, then the chain; nothing after the margin');
  assert.equal((await db.prepare('SELECT status FROM njc_gpu_bookings').first()).status, 'ended-unpaid');
  await assert.rejects(planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0 + 9000}), /margin unpaid/, 'a wallet emptied mid-claim books no more');
  // a facilitator hiccup with the USDG still there: the GPU keeps running, the margin is retried in its window
  state = {}; w = world({settle: {[CITY]: 'hiccup'}}); db = d1(); rpc = chain({state});
  p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  const r = await claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, wait: async () => {}});
  assert.equal(r.claimed, true); assert.equal(r.settled, 'margin-pending'); assert.equal(w.log.some(x => x.url.endsWith('/terminate')), false, 'never ended on an unknown');
  assert.equal(w.log.filter(x => x.url === FACILITATOR + '/settle' && JSON.parse(x.body).paymentRequirements.payTo.toLowerCase() === CITY).length, 3, 'tried three times');
  assert.ok(await db.prepare('SELECT * FROM njc_compute_fills').first(), 'the GPU ran, so the fill is on the ledger');
  // the next round settles it
  const ok = world();
  assert.deepEqual(await gpuMarginRound({db, rpc, fetcher: ok.fetcher, clock: () => T0 + 60_000}), [{booking: p.booking, state: 'filled'}]);
  assert.equal((await db.prepare('SELECT pending FROM njc_gpu_bookings').first()).pending, null);
});

test('the margin round: a window that passed is the City\'s loss; void only on the payer\'s own cancel, never on an empty read', async () => {
  const state = {}, logs = new Set(), used = new Set(), canceled = new Set(), db = d1(), rpc = chain({state, used, logs, canceled});
  let w = world({settle: {[CITY]: 'hiccup'}});
  const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  await claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, wait: async () => {}});
  const n = p.sign[1].typedData.message.nonce.slice(2);
  // used on chain, but the node finds neither event (a lagging or range-limited node): unknown, kept and retried, never void
  used.add(n);
  assert.deepEqual(await gpuMarginRound({db, rpc, fetcher: world({settle: {[CITY]: 'authorization_used'}}).fetcher, clock: () => T0 + 60_000}), [{booking: p.booking, state: 'margin-pending'}]);
  // the payer cancelled the City's authorization elsewhere: its AuthorizationCanceled is the only proof of a void
  canceled.add(n);
  assert.deepEqual(await gpuMarginRound({db, rpc, fetcher: world({settle: {[CITY]: 'authorization_used'}}).fetcher, clock: () => T0 + 70_000}), [{booking: p.booking, state: 'margin-void'}]);
  await assert.rejects(planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0 + 80_000}), /margin unpaid/);
  // used with its AuthorizationUsed: paid (the facilitator's answer was lost)
  const db2 = d1(), used2 = new Set(), logs2 = new Set(), rpc2 = chain({used: used2, logs: logs2});
  w = world({settle: {[CITY]: 'hiccup'}});
  const p2 = await planGpu(base, {fetcher: w.fetcher, rpc: rpc2, db: db2, city: CITY, open: true, clock: () => T0});
  await claimGpu({booking: p2.booking, signatures: signAll(p2)}, {fetcher: w.fetcher, rpc: rpc2, db: db2, open: true, clock: () => T0 + 5000, wait: async () => {}});
  const n2 = p2.sign[1].typedData.message.nonce.slice(2); used2.add(n2); logs2.add(n2);
  assert.deepEqual(await gpuMarginRound({db: db2, rpc: rpc2, fetcher: world({settle: {[CITY]: 'hiccup'}}).fetcher, clock: () => T0 + 60_000}), [{booking: p2.booking, state: 'filled'}]);
  // a window that passed after the City's part landed unseen: the chain's AuthorizationUsed makes it filled (review-2 P3)
  { const used4 = new Set(), logs4 = new Set(), db4 = d1(), rpc4 = chain({used: used4, logs: logs4});
    const p4 = await planGpu(base, {fetcher: w.fetcher, rpc: rpc4, db: db4, city: CITY, open: true, clock: () => T0});
    await claimGpu({booking: p4.booking, signatures: signAll(p4)}, {fetcher: w.fetcher, rpc: rpc4, db: db4, open: true, clock: () => T0 + 5000, wait: async () => {}});
    const n4 = p4.sign[1].typedData.message.nonce.slice(2); used4.add(n4); logs4.add(n4);
    assert.deepEqual(await gpuMarginRound({db: db4, rpc: rpc4, fetcher: world().fetcher, clock: () => T0 + 901_000}), [{booking: p4.booking, state: 'filled'}]); }
  // a window that passed unsettled: never charged later
  const db3 = d1(), rpc3 = chain();
  const p3 = await planGpu(base, {fetcher: w.fetcher, rpc: rpc3, db: db3, city: CITY, open: true, clock: () => T0});
  await claimGpu({booking: p3.booking, signatures: signAll(p3)}, {fetcher: w.fetcher, rpc: rpc3, db: db3, open: true, clock: () => T0 + 5000, wait: async () => {}});
  const late = world();
  assert.deepEqual(await gpuMarginRound({db: db3, rpc: rpc3, fetcher: late.fetcher, clock: () => T0 + 901_000}), [{booking: p3.booking, state: 'filled-short'}]);
  assert.equal(late.log.filter(x => x.url === FACILITATOR + '/settle').length, 0, 'nothing settles after its window');
});

test('the City settler (demand 12-10): the facilitator\'s relayer out of gas queues each City part, once the booking is margin-pending; the box\'s settle is read as paid; the fill shows paid amounts only', async () => {
  const used = new Set(), logs = new Set(), db = d1(), rpc = chain({used, logs});
  const w = world({settle: {[CITY]: 'relayer_low_balance', [FEE_FLOW]: 'relayer_low_balance'}});
  const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  let seen = null;   // what the box would read when it takes a row: the booking's state at the time the row exists
  const real = db.prepare; db.prepare = sql => { if (/INSERT OR IGNORE INTO njc_settle_queue/.test(sql) && !seen) seen = db.raw.prepare('SELECT status FROM njc_gpu_bookings').get().status; return real(sql); };
  const r = await claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, wait: async () => {}});
  db.prepare = real;
  assert.equal(r.settled, 'margin-pending'); assert.equal(seen, 'margin-pending', 'queued only after the booking says margin-pending');
  const q = db.raw.prepare('SELECT * FROM njc_settle_queue ORDER BY role').all(), m = Object.fromEntries(p.sign.map(x => [x.role, x.typedData.message]));
  assert.deepEqual(q.map(x => [x.source, x.source_id, x.role, x.status]), [['gpu', p.booking, 'burn', 'queued'], ['gpu', p.booking, 'city', 'queued']]);
  for (const x of q) assert.deepEqual([x.payer, x.pay_to, x.value, x.valid_after, x.valid_before, x.nonce, x.signature],
    [m[x.role].from, m[x.role].to, m[x.role].value, m[x.role].validAfter, Number(m[x.role].validBefore), m[x.role].nonce, signAll(p)[x.role]], `${x.role}: exactly the signed authorization`);
  let f = db.raw.prepare('SELECT fee_micro, fee_amount, proof FROM njc_compute_fills').get(), pr = JSON.parse(f.proof);
  assert.deepEqual([f.fee_micro, f.fee_amount, pr.cityMicro, pr.pending], [0, '0', 0, ['city', 'burn']], 'nothing of the City\'s counted before it is paid');
  // the next round (the facilitator still out of gas): queued again only idempotently, still pending
  assert.deepEqual(await gpuMarginRound({db, rpc, fetcher: w.fetcher, clock: () => T0 + 60_000}), [{booking: p.booking, state: 'margin-pending'}]);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM njc_settle_queue').get().n, 2);
  // the box settles both: the chain shows each AuthorizationUsed; the round reads them as paid and the fill follows
  for (const role of ['city', 'burn']) { used.add(m[role].nonce.slice(2)); logs.add(m[role].nonce.slice(2)); }
  assert.deepEqual(await gpuMarginRound({db, rpc, fetcher: w.fetcher, clock: () => T0 + 120_000}), [{booking: p.booking, state: 'filled'}]);
  f = db.raw.prepare('SELECT fee_micro, fee_amount, fee_tx, proof FROM njc_compute_fills').get(); pr = JSON.parse(f.proof);
  assert.deepEqual([f.fee_micro, f.fee_amount, f.fee_tx, pr.cityMicro, pr.pending], [Number(m.burn.value), m.burn.value, '0x' + 'ef'.repeat(32), Number(m.city.value), undefined]);
});

test('claim: a buyback the payer voided after the margin settled keeps the GPU and records the shortfall', async () => {
  const state = {}, db = d1(), rpc = chain({state});
  const w = world({settle: {[FEE_FLOW]: 'insufficient_funds'}, onSettle: to => { if (to === CITY) state.usdg = 0n; }});
  const p = await planGpu(base, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  const r = await claimGpu({booking: p.booking, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000, wait: async () => {}});
  assert.equal(r.claimed, true); assert.equal(r.settled, 'filled-short'); assert.equal(w.log.some(x => x.url.endsWith('/terminate')), false);
  assert.match((await db.prepare('SELECT why FROM njc_gpu_bookings').first()).why, /burn: not enough USDG left/);
});

test('top-ups: more minutes for a running GPU, the same charges, the same instance as the plan', async () => {
  const w = world(), db = d1(), rpc = chain();
  const p = await planGpu({action: 'plan', instance: INS, minutes: 60, payer: PAYER}, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0});
  assert.equal(p.topup, true); assert.equal(p.sign[0].typedData.message.value, '623000'); assert.equal(p.sign[1].typedData.message.value, '93450');
  await assert.rejects(claimGpu({booking: p.booking, instance: 'ins_00000000-0000-0000-0000-000000000000', signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000}), /same instance/);
  const r = await claimGpu({booking: p.booking, instance: INS, signatures: signAll(p)}, {fetcher: w.fetcher, rpc, db, open: true, clock: () => T0 + 5000});
  assert.equal(r.topup, true); assert.ok(w.log.some(x => x.url === `${INSTANCES}/${INS}/minutes` && x.paid));
});

test('the GPU by its key: state, SSH, minutes left; never the Jupyter token; compute_job routes it all', async () => {
  const w = world();
  const s = await gpuInstance({instance: INS}, {fetcher: w.fetcher});
  assert.deepEqual(s.ssh, {host: '213.173.99.23', port: 31033, user: 'root', command: 'ssh -p 31033 root@213.173.99.23'});
  assert.equal(s.minutesLeft, 25); assert.equal(s.listPerHour, 0.89); assert.equal(JSON.stringify(s).includes('secret'), false);
  await assert.rejects(gpuInstance({instance: '../gpus'}, {fetcher: w.fetcher}), /instance is the id/);
  assert.equal((await computeJob({action: 'end', instance: INS}, {fetcher: w.fetcher})).status, 'ended');
  await assert.rejects(computeJob({action: 'plan', offerId: 'vast:x:1', hours: 1, sshPublicKey: SSH, payer: PAYER}, {fetcher: w.fetcher}), e => e.code === 410, 'Latens offers are closed');
  await assert.rejects(computeJob(base, {fetcher: w.fetcher, rpc: chain(), db: d1(), city: CITY}), /open soon/, 'dark unless gpuOpen');
});

test('quotes and the index read the Desk\'s supply and Akash, never Latens', async () => {
  const asked = [], w = world(), fetcher = async (u, o) => { asked.push(String(u)); return w.fetcher(u, o); };
  const supply = await gpuSupply({fetcher});
  assert.deepEqual(supply.map(g => g.id), ['rtx-2000-ada', 'rtx-4090', 'h100-pcie'], 'only GPUs open now');
  const q = await gpuQuotes({gpu: 'H100', hours: 2}, {fetcher, gpuOpen: true});
  assert.equal(q.length, 1); assert.equal(q[0].offerId, 'gpu:h100-pcie'); assert.equal(q[0].bookable, true);
  assert.equal(q[0].charges.supplier, 4_046_000n); assert.equal(q[0].priceMicro, 4_046_000n + 606_900n + 20_230n);
  const idx = await gpuIndex({fetcher, gpuOpen: false});
  assert.equal(idx.H100.index, 2.023); assert.equal(idx.H100.bookable, 0); assert.deepEqual(Object.keys(idx.H100.providers), ['desk']);
  assert.equal(asked.some(u => /latens/.test(u)), false, 'Latens is never asked');
});

test('the worker\'s route switch: off, on, one wallet only (listed as not bookable), and a malformed one closes it', async () => {
  const {gpuRoute} = await import('./worker.mjs'), H = '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB';
  assert.deepEqual(gpuRoute({GPU_ROUTE: 'off'}), {open: false, only: null, listed: false});
  assert.deepEqual(gpuRoute({GPU_ROUTE: 'on'}), {open: true, only: null, listed: true});
  assert.deepEqual(gpuRoute({GPU_ROUTE: 'on', GPU_ROUTE_ONLY: H}), {open: true, only: H.toLowerCase(), listed: false});
  assert.deepEqual(gpuRoute({GPU_ROUTE: 'on', GPU_ROUTE_ONLY: 'house'}), {open: false, only: null, listed: false});
  assert.deepEqual(gpuRoute({}), {open: false, only: null, listed: false});
  const toml = (await import('node:fs')).readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /^GPU_ROUTE = "on"$/m); assert.match(toml, new RegExp(`^GPU_ROUTE_ONLY = "${H}"$`, 'm'), 'this head opens it to the house wallet only');
});

test('a 10-minute booking through a 1% seat: the markup part meets the facilitator\'s 0.001 USDG minimum, like every part', async () => {
  const w = world(), db = d1();
  await db.prepare('CREATE TABLE IF NOT EXISTS njc_compute_seats(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, wallet TEXT NOT NULL, markup_bps INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL)').run();
  const holder = '0x' + '77'.repeat(20), payee = '0x' + '88'.repeat(20);
  await db.prepare("INSERT INTO njc_compute_seats VALUES (589, ?, ?, 100, 'seated', 1)").bind(holder, payee).run();
  const rpc = chain({cats: {}, owners: {589: holder}});
  const p = await planGpu({...base, offerId: 'gpu:rtx-2000-ada', minutes: 10, payer: STRANGER, viaCat: 589}, {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0, catPayee: async () => payee});
  const m = Object.fromEntries(p.sign.map(x => [x.role, x.typedData.message.value]));
  assert.deepEqual(m, {supplier: '28000', city: '5000', burn: '1000', markup: '1000'});
  assert.equal(p.price.totalUsdg, '0.035000');
});
