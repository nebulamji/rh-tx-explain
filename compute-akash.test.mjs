// Akash on the Compute Desk (compute-akash.mjs) and reserved GPU time (compute-reserve.mjs): prepaid, margin floor, no bid = no
// charge (the box settles only after a bid), the reservation opens only once paid. Offline: a fake Akash feed, facilitator and
// chain, real EIP-712 signatures from throwaway keys, an in-memory D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {planAkash, claimAkash, akashStatus, capFor, WINDOW_S, MIN_LEFT_S} from './compute-akash.mjs';
import {computeReserve, reserveRound, lockFor, premiumFor, etDay, addDays} from './compute-reserve.mjs';
import {computeJob} from './compute-job.mjs';
import {authDigest} from './texel.mjs';
import {FACILITATOR} from './compute-gpu.mjs';

const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const key = () => { const k = secp256k1.utils.randomPrivateKey(); return {k, a: hex(keccak_256(secp256k1.getPublicKey(k, false).slice(1)).slice(12))}; };
const ME = key(), STRANGER = key();
const sign = (auth, k = ME.k) => { const s = secp256k1.sign(authDigest(auth), k); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); };
const signAll = (plan, k = ME.k) => Object.fromEntries(plan.sign.map(x => [x.role, sign(x.typedData.message, k)]));
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SSH = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const T0 = Date.parse('2026-12-10T20:00:00Z'), word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
function d1() {
  const raw = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({bind: (...a) => stmt(sql, a), run: async () => { const r = raw.prepare(sql).run(...args); return {meta: {changes: r.changes}}; },
    first: async () => raw.prepare(sql).get(...args) ?? null, all: async () => ({results: raw.prepare(sql).all(...args)})});
  return {raw, prepare: sql => stmt(sql)};
}
function chain({cats = {[ME.a]: 1n}, usdg = 100_000_000n, used = new Set(), logs = new Set()} = {}) {
  return async (method, params) => {
    if (method === 'eth_blockNumber') return '0x100000';
    if (method === 'eth_getLogs') return logs.has(params[0].topics[2].slice(2).toLowerCase()) && params[0].topics[0].startsWith('0x98de') ? [{transactionHash: '0x' + 'ef'.repeat(32)}] : [];
    const {to, data} = params[0], arg = '0x' + data.slice(34, 74);
    if (to === JAZZCATS && data.startsWith('0x70a08231')) return word(cats[arg] ?? 0n);
    if (to === USDG && data.startsWith('0x70a08231')) return word(usdg);
    if (to === USDG && data.startsWith('0xe94a0102')) return word(used.has(data.slice(74).toLowerCase()) ? 1 : 0);
    return word(0);
  };
}
const json = (b, status = 200) => new Response(JSON.stringify(b), {status, headers: {'content-type': 'application/json'}});
function world({settle = {}, verify = true, h100 = 2.55, available = 9} = {}) {
  const log = [];
  const fetcher = async (url, o = {}) => {
    url = String(url); log.push({url, body: o.body});
    if (url.startsWith('https://console-api.akash.network')) return json({models: [{model: 'h100', ram: '80Gi', availability: {available}, price: {min: h100, med: h100 + 0.01}},
      {model: 'rtx4090', ram: '24Gi', availability: {available: 1}, price: {min: 0.34, med: 0.34}}]});
    if (url === FACILITATOR + '/verify') return json(verify === true ? {isValid: true} : {isValid: false, invalidReason: verify});
    if (url === FACILITATOR + '/settle') { const to = JSON.parse(o.body).paymentRequirements.payTo.toLowerCase(), s = settle[to] ?? 'ok';
      if (s === 'hiccup') throw Error('502'); return json(s === 'ok' ? {success: true, transaction: '0x' + 'ab'.repeat(32)} : {success: false, errorReason: s}); }
    throw Error('unexpected fetch ' + url);
  };
  return {fetcher, log};
}
const settles = w => w.log.filter(x => x.url === FACILITATOR + '/settle').length;
const base = {action: 'plan', offerId: 'akash:H100', hours: 2, sshPublicKey: SSH, payer: ME.a};
const deps = (o = {}) => ({fetcher: world().fetcher, rpc: chain(), db: d1(), city: CITY, open: true, clock: () => T0, ...o});

test('the lease cap: the lowest live ask plus 5%; the reservation lock: the cap plus 10% (to 7 days) or 15% (to 14)', () => {
  assert.equal(capFor(2.55), 2_677_500n); assert.equal(capFor(0.34), 357_000n);
  assert.equal(premiumFor(1), 1000n); assert.equal(premiumFor(7), 1000n); assert.equal(premiumFor(8), 1500n); assert.equal(premiumFor(14), 1500n); assert.equal(premiumFor(15), null);
  assert.equal(lockFor(2.55, 3), 2_945_250n); assert.equal(lockFor(2.55, 10), 3_079_125n);
  assert.equal(etDay(Date.parse('2026-12-11T03:00:00Z')), '2026-12-10'); assert.equal(addDays('2026-12-30', 3), '2027-01-02');
});

test('Akash plan: dark until the route opens; members, or through a seated Cat; the City writes every part', async () => {
  await assert.rejects(planAkash(base, deps({open: false})), /Akash route opens/);
  await assert.rejects(planAkash({...base, payer: STRANGER.a}, deps()), e => e.code === 403);
  await assert.rejects(planAkash({...base, hours: 30}, deps()), /hours is 1 to 24/);
  await assert.rejects(planAkash({...base, offerId: 'akash:TPU'}, deps()), /Akash GPU/);
  await assert.rejects(planAkash({...base, hours: 10}, deps()), /up to 25\.000000 USDG of GPU time/);
  await assert.rejects(planAkash(base, deps({fetcher: world({available: 0}).fetcher})), /no free H100/);
  const p = await planAkash(base, deps());
  assert.deepEqual(p.sign.map(x => x.role), ['city', 'burn'], 'the City\'s part (GPU time + margin) and the buyback');
  const m = Object.fromEntries(p.sign.map(x => [x.role, x.typedData.message]));
  assert.equal(m.city.to, CITY); assert.equal(m.city.value, String(5_355_000 + 803_250), 'the cap for 2 hours plus 15%'); assert.equal(m.burn.to, FEE_FLOW); assert.equal(m.burn.value, '26775');
  for (const x of Object.values(m)) { assert.equal(x.from, ME.a); assert.equal(x.validAfter, '0'); assert.equal(x.validBefore, String(T0 / 1000 + WINDOW_S)); }
  assert.equal(p.price.leaseCapPerHour, '2.677500'); assert.equal(p.price.totalUsdg, '6.185025');
});

test('Akash claim: checked and authorized, never settled; the box settles only after a bid', async () => {
  const w = world(), db = d1(), rpc = chain(), d = {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0};
  const p = await planAkash(base, d), sigs = signAll(p);
  await assert.rejects(claimAkash({booking: p.booking, signatures: {...sigs, city: sign(p.sign[0].typedData.message, STRANGER.k)}}, {...d, clock: () => T0 + 5000}), e => e.code === 401);
  await assert.rejects(claimAkash({booking: p.booking, signatures: sigs}, {...d, rpc: chain({usdg: 1_000_000n}), clock: () => T0 + 5000}), e => e.code === 402);
  await assert.rejects(claimAkash({booking: p.booking, signatures: sigs}, {...d, fetcher: world({verify: 'invalid_signature'}).fetcher, clock: () => T0 + 5000}), /did not check out/);
  const r = await claimAkash({booking: p.booking, signatures: sigs}, {...d, clock: () => T0 + 5000});
  assert.equal(r.status, 'authorized'); assert.equal(r.charged, false); assert.equal(settles(w), 0, 'nothing settles at claim');
  const row = await db.prepare('SELECT status, sigs, caller FROM njc_akash_orders WHERE id=?').bind(p.booking).first();
  assert.equal(row.status, 'authorized'); assert.deepEqual(Object.keys(JSON.parse(row.sigs)), ['city', 'burn']); assert.equal(row.caller, null);
  await assert.rejects(claimAkash({booking: p.booking, signatures: sigs}, {...d, clock: () => T0 + 6000}), e => e.code === 409, 'one claim per booking');
  // too close to the end for the box to find a GPU: refused, nothing charged
  const p2 = await planAkash(base, d);
  await assert.rejects(claimAkash({booking: p2.booking, signatures: signAll(p2)}, {...d, clock: () => T0 + (WINDOW_S - MIN_LEFT_S + 1) * 1000}), e => e.code === 410);
  // status, for the payer only
  const s = await akashStatus({booking: p.booking, payer: ME.a}, {db});
  assert.equal(s.status, 'authorized'); assert.match(s.words, /nothing charged yet/);
  await assert.rejects(akashStatus({booking: p.booking, payer: STRANGER.a}, {db}), /no such booking/);
});

test('compute_job routes Akash to the new flow; the old payment-transaction claim is gone', async () => {
  const d = deps();
  assert.equal((await computeJob(base, {...d, akashOpen: true})).venue, 'Akash');
  await assert.rejects(computeJob(base, {...d, akashOpen: false}), /Akash route opens/);
  await assert.rejects(computeJob({action: 'claim', offerId: 'akash:H100', hours: 1, sshPublicKey: SSH, payer: ME.a, paymentTx: '0x' + '1'.repeat(64), feeTx: '0x' + '2'.repeat(64)}, {...d, akashOpen: true}), /action is plan, claim/);
});

test('reserve: priced at the lock, paid in full at claim (the City\'s part first), opened only once paid; the book is capped', async () => {
  const w = world(), db = d1(), rpc = chain(), now = Date.parse('2026-12-05T17:00:00Z');
  const d = {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => now};
  const r0 = {gpu: 'H100', hours: 2, deliverOn: '2026-12-08', payer: ME.a};
  await assert.rejects(computeReserve({...r0, action: 'quote'}, {...d, open: false}), /opens with the Desk's Akash route/);
  const q = await computeReserve({...r0, action: 'quote'}, d);
  assert.equal(q.lockedPerHour, '2.945250'); assert.equal(q.premium, '10%'); assert.equal(q.price.gpuUsdg, '5.890500'); assert.equal(q.price.totalUsdg, '6.803528');
  await assert.rejects(computeReserve({...r0, payer: STRANGER.a, action: 'plan'}, d), /for members/);
  await assert.rejects(computeReserve({...r0, hours: 8, action: 'plan'}, d), /up to 20\.000000 USDG/);
  const p = await computeReserve({...r0, action: 'plan'}, d);
  assert.deepEqual(p.sign.map(x => x.role), ['city', 'burn']); assert.equal(p.sign[0].typedData.message.to, CITY); assert.equal(p.sign[0].typedData.message.value, String(5_890_500 + 883_575));
  const c = await computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000});
  assert.equal(c.reserved, true); assert.equal(settles(w), 2);
  assert.equal(JSON.parse(w.log.filter(x => x.url === FACILITATOR + '/settle')[0].body).paymentRequirements.payTo.toLowerCase(), CITY, 'the City\'s part settles first');
  assert.equal((await computeReserve({action: 'status', reservation: p.reservation, payer: ME.a}, d)).status, 'open');
  // the book: a second reservation past the cap is refused at plan, and at claim when another took the room meanwhile
  const small = {...d, capMicro: 8_000_000n};
  await assert.rejects(computeReserve({...r0, action: 'plan'}, small), /backs up to 8\.000000 USDG/);
  const db2 = d1(), d2 = {...d, db: db2, capMicro: 7_000_000n};
  const a1 = await computeReserve({...r0, action: 'plan'}, d2), a2 = await computeReserve({...r0, action: 'plan'}, d2);
  await computeReserve({action: 'claim', reservation: a1.reservation, signatures: signAll(a1)}, {...d2, clock: () => now + 5000});
  await assert.rejects(computeReserve({action: 'claim', reservation: a2.reservation, signatures: signAll(a2)}, {...d2, clock: () => now + 6000}), /backing for reservations is full/);
});

test('reserve: a refused payment opens nothing; an unknown one waits and is settled or voided by the round', async () => {
  const now = Date.parse('2026-12-05T17:00:00Z'), r0 = {gpu: 'H100', hours: 2, deliverOn: '2026-12-08', payer: ME.a};
  let w = world({settle: {[CITY]: 'insufficient_funds'}}), db = d1();
  let d = {fetcher: w.fetcher, rpc: chain({usdg: 100_000_000n}), db, city: CITY, open: true, clock: () => now, wait: async () => {}};
  let p = await computeReserve({...r0, action: 'plan'}, d);
  // refused and the USDG is gone by then (a void): nothing opens
  d.rpc = (() => { const c = chain({usdg: 100_000_000n}), c2 = chain({usdg: 0n}); let n = 0; return async (m, pr) => (m === 'eth_call' && pr[0].data.startsWith('0x70a08231') && pr[0].to === USDG && ++n > 1 ? c2(m, pr) : c(m, pr)); })();
  await assert.rejects(computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000}), /nothing was reserved/);
  assert.equal((await computeReserve({action: 'status', reservation: p.reservation, payer: ME.a}, d)).status, 'void');
  // a hiccup: paying, then the round settles it
  w = world({settle: {[CITY]: 'hiccup'}}); db = d1(); d = {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => now, wait: async () => {}};
  p = await computeReserve({...r0, action: 'plan'}, d);
  const c = await computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000});
  assert.equal(c.status, 'paying');
  assert.deepEqual(await reserveRound({db, rpc: chain(), fetcher: world().fetcher, clock: () => now + 60_000}), [{reservation: p.reservation, state: 'open'}]);
  assert.equal((await computeReserve({action: 'status', reservation: p.reservation, payer: ME.a}, d)).status, 'open');
  // a hiccup that outlives its window: lapsed, never charged later
  db = d1(); d = {...d, db}; p = await computeReserve({...r0, action: 'plan'}, d);
  await computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000});
  const late = world();
  assert.deepEqual(await reserveRound({db, rpc: chain(), fetcher: late.fetcher, clock: () => now + 601_000}), [{reservation: p.reservation, state: 'lapsed'}]);
  assert.equal(settles(late), 0);
});

test('reserve: delivered on the day at the day\'s price; the City covers a rise; the box rents it from a paid fill', async () => {
  const w = world(), db = d1(), now = Date.parse('2026-12-05T17:00:00Z'), r0 = {gpu: 'H100', hours: 2, deliverOn: '2026-12-08', payer: ME.a};
  const d = {fetcher: w.fetcher, rpc: chain(), db, city: CITY, open: true, clock: () => now};
  const p = await computeReserve({...r0, action: 'plan'}, d);
  await computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000});
  await assert.rejects(computeReserve({action: 'deliver', reservation: p.reservation, payer: ME.a, sshPublicKey: SSH}, d), /delivers from 2026-12-08/);
  const day = {...d, fetcher: world({h100: 3.2}).fetcher, clock: () => Date.parse('2026-12-08T15:00:00Z')};
  const r = await computeReserve({action: 'deliver', reservation: p.reservation, payer: ME.a, sshPublicKey: SSH}, day);
  assert.equal(r.delivering, true); assert.equal(r.priceToday, '3.360000'); assert.equal(r.cityCovers, '0.829500', 'the rise over the lock, for 2 hours');
  const fill = await db.prepare('SELECT * FROM njc_compute_fills WHERE id=?').bind(r.fill).first();
  assert.equal(fill.status, 'paid'); assert.equal(fill.venue, 'Akash'); assert.equal(JSON.parse(fill.proof).order.capUsdPerHour, 3.696, 'the box rents at up to the day\'s cap plus 10%');
  await assert.rejects(computeReserve({action: 'deliver', reservation: p.reservation, payer: ME.a, sshPublicKey: SSH}, day), /is delivering/);
  const lateDay = {...d, clock: () => Date.parse('2026-12-11T15:00:00Z')};
  const p2 = await computeReserve({...r0, action: 'plan'}, d);
  await computeReserve({action: 'claim', reservation: p2.reservation, signatures: signAll(p2)}, {...d, clock: () => now + 5000});
  await assert.rejects(computeReserve({action: 'deliver', reservation: p2.reservation, payer: ME.a, sshPublicKey: SSH}, lateDay), /window ended 2026-12-10/);
  assert.equal((await computeReserve({action: 'status', reservation: p2.reservation, payer: ME.a}, d)).status, 'expired');
});

test('Akash through a seated Cat: the markup to the Cat\'s live payee, re-read at claim; still nothing settles at claim', async () => {
  const w = world(), db = d1(), holder = '0x' + '77'.repeat(20), payee = '0x' + '88'.repeat(20);
  await db.prepare('CREATE TABLE IF NOT EXISTS njc_compute_seats(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, wallet TEXT NOT NULL, markup_bps INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL)').run();
  await db.prepare("INSERT INTO njc_compute_seats VALUES (589, ?, ?, 1000, 'seated', 1)").bind(holder, payee).run();
  const base589 = (rpc0) => async (m, p) => (m === 'eth_call' && p[0].data.startsWith('0x6352211e') ? word(BigInt(holder)) : rpc0(m, p));
  const rpc = base589(chain({cats: {}})), catPayee = async cat => (cat === 589 ? payee : null);
  const d = {fetcher: w.fetcher, rpc, db, city: CITY, open: true, clock: () => T0, catPayee};
  const p = await planAkash({...base, payer: STRANGER.a, viaCat: 589}, d);
  const mk = p.sign.find(x => x.role === 'markup').typedData.message;
  assert.equal(mk.to, payee); assert.equal(mk.value, '535500', '10% of the GPU time');
  const sigs = signAll(p, STRANGER.k);
  await assert.rejects(claimAkash({booking: p.booking, signatures: sigs}, {...d, clock: () => T0 + 5000, catPayee: async () => '0x' + '55'.repeat(20)}), /payee changed/);
  const r = await claimAkash({booking: p.booking, signatures: sigs}, {...d, clock: () => T0 + 5000});
  assert.equal(r.status, 'authorized'); assert.equal(settles(w), 0);
  assert.deepEqual(Object.keys(JSON.parse((await db.prepare('SELECT sigs FROM njc_akash_orders WHERE id=?').bind(p.booking).first()).sigs)), ['city', 'burn', 'markup']);
});

test('reserve: at window end the chain decides: a payment that landed opens it; a read gap keeps it paying and says so (review-2 + shell P2)', async () => {
  const now = Date.parse('2026-12-05T17:00:00Z'), r0 = {gpu: 'H100', hours: 2, deliverOn: '2026-12-08', payer: ME.a};
  const w = world({settle: {[CITY]: 'hiccup'}}), db = d1(), used = new Set(), logs = new Set();
  const d = {fetcher: w.fetcher, rpc: chain({used, logs}), db, city: CITY, open: true, clock: () => now, wait: async () => {}};
  const p = await computeReserve({...r0, action: 'plan'}, d);
  await computeReserve({action: 'claim', reservation: p.reservation, signatures: signAll(p)}, {...d, clock: () => now + 5000});
  // the facilitator's answer was lost but the payment landed: past the window, the chain's AuthorizationUsed opens it
  const n = p.sign[0].typedData.message.nonce.slice(2); used.add(n); logs.add(n);
  const late = world();
  assert.deepEqual(await reserveRound({db, rpc: chain({used, logs}), fetcher: late.fetcher, clock: () => now + 601_000}), [{reservation: p.reservation, state: 'open'}]);
  assert.equal(settles(late), 0, 'nothing is settled after the window'); assert.equal((await computeReserve({action: 'status', reservation: p.reservation, payer: ME.a}, d)).status, 'open');
  // a read gap at window end: it stays paying, and the row says why (the box alerts KB), never a silent lapse
  const db2 = d1(), d2 = {...d, db: db2, rpc: chain()};
  const p2 = await computeReserve({...r0, action: 'plan'}, d2);
  await computeReserve({action: 'claim', reservation: p2.reservation, signatures: signAll(p2)}, {...d2, clock: () => now + 5000});
  const gap = async (m, pr) => { if (m === 'eth_call' && pr[0].data.startsWith('0xe94a0102')) throw Error('node down'); return chain()(m, pr); };
  assert.deepEqual(await reserveRound({db: db2, rpc: gap, fetcher: world().fetcher, clock: () => now + 601_000}), [{reservation: p2.reservation, state: 'paying', unread: true}]);
  assert.match((await db2.prepare('SELECT why FROM njc_gpu_reservations WHERE id=?').bind(p2.reservation).first()).why, /window passed; the chain did not read/);
});
