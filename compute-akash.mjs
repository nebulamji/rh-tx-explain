// GPUs on Akash through the Compute Desk (KB 12-10, his checklist step 9: "open the Akash route: GPU bookings… per your design
// (prepay-only, margin floor)"). The City rents the GPU on Akash from its own wallet and hands the buyer SSH; the buyer pays in
// USDG on Robinhood Chain with signatures only. The order is the one that keeps both "no lease before the buyer's payment
// settles" and "no bid, no charge" without a refund (demand 12-10, advisor):
//   1. plan: the lowest live Akash ask for that GPU, plus 5% headroom, is the lease's price cap; the buyer pays that cap for the
//      hours (the City never pays a provider more than it was paid), the City's margin (at least 15% of it), 0.5% to the $JAZZ
//      buyback, and a seated Cat's markup when booked through one. Every authorization is written by the City, field by field.
//   2. claim: every signature is the payer's over exactly the plan, the payer's USDG covers the whole sum, and the facilitator
//      verifies each part. Nothing settles. The order waits for the box ("authorized").
//   3. the box (compute-fulfill, its own head): deploys from the Desk's ACT buffer, takes a bid at or under the cap, and only then
//      settles the buyer's parts (the City's first) and leases. No bid, a window too short, or a refused settle: the deployment
//      closes and nothing is charged. A failure after the settle (the lease, the manifest, SSH) is refund-due, and KB is told.
// Dark until AKASH_ROUTE is on (worker var). Reads (an order's state) answer always.
import {authSigner, DOMAIN, TYPES} from './texel.mjs';
import {USDG} from './vendor/jazzcat/proof.js';
import {akashGpus, familyOf, membership, MEMBERS_ONLY, JAZZ_FEE_FLOW} from './compute-exchange.mjs';
import {seatFor} from './compute-seat.mjs';
import {deskCharges, verifyPart, BOOKINGS_SQL} from './compute-gpu.mjs';
import {daySalt, clientHash, dayOf} from './telemetry.mjs';

export const HEADROOM_BPS = 500n;          // the lease cap: the lowest live ask plus 5% (a bid at or under it)
export const HOURS = Object.freeze([1, 24]);
export const ORDER_MAX_MICRO = 25_000_000n; // the box rents up to 25 USD a booking (AKASH_MAX_RENTAL_USD)
// The parts' window: long enough for the box to take the order (a run a minute), wait for a bid and settle; the box refuses to
// deploy with less than MIN_LEFT_S left, so a part is never settled near its end.
export const WINDOW_S = 1800, MIN_LEFT_S = 480, RELAY_MARGIN_S = 8;
export const OPEN_PLANS = 6, CALLER_PLANS = 60, ALL_PLANS = 300;
export const ORDERS_SQL = 'CREATE TABLE IF NOT EXISTS njc_akash_orders(id TEXT PRIMARY KEY, payer TEXT NOT NULL, family TEXT NOT NULL, hours INTEGER NOT NULL, ssh TEXT NOT NULL, ' +
  'via_cat INTEGER, cap_micro_per_hour INTEGER NOT NULL, auths TEXT NOT NULL, sigs TEXT, cost_micro INTEGER NOT NULL, city_micro INTEGER NOT NULL, burn_micro INTEGER NOT NULL, ' +
  'markup_micro INTEGER NOT NULL, status TEXT NOT NULL, dseq TEXT, provider TEXT, ssh_host TEXT, ssh_port INTEGER, txs TEXT, why TEXT, caller TEXT, at INTEGER NOT NULL, done_at INTEGER, ends_at INTEGER)';
const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130}$/, ORDER = /^ak_[0-9a-f]{24}$/, FAMILY = /^[A-Z0-9 ]{2,14}$/;
const SSH = /^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}( [\w.@+-]{1,64})?$/;
const ROLES = Object.freeze(['city', 'burn', 'markup']);
const low = a => String(a ?? '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const ceilDiv = (a, b) => (a + b - 1n) / b;
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const nonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const typedOf = auth => ({domain: DOMAIN, types: TYPES, primaryType: 'TransferWithAuthorization', message: auth});
async function tables(db) { for (const q of [ORDERS_SQL, BOOKINGS_SQL, 'CREATE TABLE IF NOT EXISTS mcp_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL)']) await db.prepare(q).run(); } // bookings: the owed-margin check

/** The lease cap an hour for a live ask (USD an hour): the ask plus 5%, in micro-USD (1 ACT = 1 USD), rounded up. */
export const capFor = askUsd => ceilDiv(BigInt(Math.ceil(Number(askUsd) * 1e6)) * (10_000n + HEADROOM_BPS), 10_000n);

// ---- 1. plan -----------------------------------------------------------------------------------------------------------------
export async function planAkash(a, {fetcher = fetch, rpc, db, clock = Date.now, city, open = false, catPayee = null, caller = null}) {
  if (!open) throw fail('Akash bookings open when the Desk\'s Akash route opens; book a gpu:… offer meanwhile', 503);
  if (!db || !rpc) throw fail('the City could not take a booking right now; try again', 503);
  if (!ADDR.test(String(city || ''))) throw fail('Akash bookings are not set up yet', 503);
  const family = /^akash:([A-Z0-9 ]{2,14})$/.exec(String(a.offerId || ''))?.[1];
  if (!family || !FAMILY.test(family) || familyOf(family) !== family) throw fail('offerId is an Akash GPU from compute_quote (akash:…)');
  const hours = a.hours;
  if (!Number.isInteger(hours) || hours < HOURS[0] || hours > HOURS[1]) throw fail(`hours is ${HOURS[0]} to ${HOURS[1]}`);
  const ssh = String(a.sshPublicKey || '').trim();
  if (!SSH.test(ssh)) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  const payer = low(a.payer), member = await membership(rpc, payer);
  const seat = member.member ? null : a.viaCat != null ? await seatFor(a.viaCat, {db, rpc}) : null;
  if (!member.member && !seat) throw fail(MEMBERS_ONLY + ' Agents outside the City can book through a seated JazzCat: pass viaCat (compute_seat "list").', 403);
  const payee = seat ? low(await Promise.resolve(catPayee?.(seat.cat)).catch(() => null)) : null;
  if (seat && !ADDR.test(payee)) throw fail(`the City could not read JazzCat #${seat.cat}'s payee just now; nothing was planned. Try again.`, 503);
  await tables(db);
  const owed = await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE payer=? AND status IN ('margin-void','ended-unpaid')").bind(payer).first();
  if (Number(owed?.n || 0) > 0) throw fail('this wallet left a Compute Desk margin unpaid, so it books no more GPUs here', 403);
  const now = sec(clock()), since = now - 600, who = await clientHash(await daySalt(db, dayOf(clock())), String(caller || 'unknown'), 'compute-akash');
  await db.prepare('UPDATE njc_akash_orders SET caller=NULL WHERE caller IS NOT NULL AND (at<? OR status!=\'planned\')').bind(since).run();
  const n = async (sql, ...b) => Number((await db.prepare(sql).bind(...b).first())?.n || 0);
  if (await n("SELECT COUNT(*) n FROM njc_akash_orders WHERE payer=? AND caller=? AND status='planned' AND at>=?", payer, who, since) >= OPEN_PLANS
    || await n("SELECT COUNT(*) n FROM njc_akash_orders WHERE caller=? AND status='planned' AND at>=?", who, since) >= CALLER_PLANS
    || await n("SELECT COUNT(*) n FROM njc_akash_orders WHERE status='planned' AND at>=?", since) >= ALL_PLANS) throw fail('Too many unpaid plans just now; sign one you have, or try again in a few minutes.', 429);
  const ask = (await akashGpus({fetcher}).catch(() => [])).filter(m => m.family === family).sort((x, y) => x.min - y.min)[0];
  if (!ask) throw fail(`no free ${family} on Akash right now; pick another GPU from compute_quote`, 409);
  const cap = capFor(ask.min), cost = cap * BigInt(hours);
  if (cost > ORDER_MAX_MICRO) throw fail(`one Akash booking is up to ${usdg(ORDER_MAX_MICRO)} USDG of GPU time for now; this is ${usdg(cost)}. Book fewer hours`);
  const c = deskCharges(cost, seat ? seat.markup_bps : 0);
  // The City's part is the GPU time (the cap for the hours, which the City pays the provider out of its ACT) and its margin.
  const auth = (to, value) => ({from: payer, to: low(to), value: String(value), validAfter: '0', validBefore: String(now + WINDOW_S), nonce: nonce()});
  const auths = {city: auth(city, c.supplier + c.city), burn: auth(JAZZ_FEE_FLOW, c.burn), ...(c.markup > 0n ? {markup: auth(payee, c.markup)} : {})};
  const id = 'ak_' + nonce().slice(2, 26);
  await db.prepare('INSERT INTO njc_akash_orders(id,payer,family,hours,ssh,via_cat,cap_micro_per_hour,auths,cost_micro,city_micro,burn_micro,markup_micro,status,caller,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, payer, family, hours, ssh, seat ? seat.cat : null, Number(cap), JSON.stringify(auths), Number(c.supplier), Number(c.city), Number(c.burn), Number(c.markup), 'planned', who, now).run();
  return {schema: 'njc-compute-job/v1', kind: 'gpu_hours', venue: 'Akash', booking: id, gpu: {family, vramGb: ask.vramGb, available: ask.available}, hours,
    price: {gpuUsdg: usdg(c.supplier), cityUsdg: usdg(c.city), jazzBuybackUsdg: usdg(c.burn), ...(c.markup > 0n ? {catMarkupUsdg: usdg(c.markup), viaCat: seat.cat} : {}), totalUsdg: usdg(c.total),
      leaseCapPerHour: usdg(cap), askNow: ask.min},
    member: member.member ? member : null, sign: Object.entries(auths).map(([role, x]) => ({role, typedData: typedOf(x)})), expiresAt: new Date((now + WINDOW_S) * 1000).toISOString(),
    next: `Sign each typedData with the payer wallet (eth_signTypedData_v4; no gas), then call compute_job with action "claim" and booking "${id}" and signatures {${Object.keys(auths).join(', ')}} within ${(WINDOW_S - MIN_LEFT_S) / 60} minutes. Nothing is charged until the City has a GPU for you at or under the cap; if none comes, nothing is charged.`};
}

// ---- 2. claim: checked and authorized, not settled ---------------------------------------------------------------------------
export async function claimAkash(a, {fetcher = fetch, rpc, db, clock = Date.now, open = false, catPayee = null}) {
  if (!open) throw fail('Akash bookings open when the Desk\'s Akash route opens', 503);
  if (!db || !rpc) throw fail('the City could not take a booking right now; try again', 503);
  if (!ORDER.test(String(a.booking || ''))) throw fail('booking is the id the plan returned (ak_…)');
  await tables(db);
  const row = await db.prepare('SELECT * FROM njc_akash_orders WHERE id=?').bind(a.booking).first();
  if (!row) throw fail('no such booking', 404);
  if (row.status !== 'planned') throw fail(`this booking is ${row.status}; plan a new one`, 409);
  const auths = JSON.parse(row.auths), now = sec(clock()), sigs = a.signatures && typeof a.signatures === 'object' ? a.signatures : {};
  if (now > Number(auths.city.validBefore) - MIN_LEFT_S) {
    await db.prepare("UPDATE njc_akash_orders SET status='expired', done_at=? WHERE id=? AND status='planned'").bind(now, row.id).run();
    throw fail('this plan is too close to its end for the City to find a GPU in time; nothing was paid. Plan again: planning is free.', 410);
  }
  for (const k of Object.keys(sigs)) if (!ROLES.includes(k) || !auths[k]) throw fail(`signatures.${k} is not part of this plan`);
  for (const role of Object.keys(auths)) {
    if (!SIG.test(String(sigs[role] || ''))) throw fail(`signatures.${role} is missing; sign every typedData the plan returned`);
    if (authSigner(auths[role], sigs[role]) !== row.payer) throw fail(`signatures.${role} is not ${row.payer}'s over this plan's ${role} part (sign the typedData exactly as returned). Nothing was sent.`, 401);
  }
  if (row.via_cat != null && !(await seatFor(row.via_cat, {db, rpc}))) throw fail(`JazzCat #${row.via_cat}'s seat lapsed since the plan; nothing was sent. Plan again.`, 409);
  if (auths.markup && low(await Promise.resolve(catPayee?.(row.via_cat)).catch(() => null)) !== auths.markup.to) throw fail(`JazzCat #${row.via_cat}'s payee changed or could not be read; nothing was sent. Plan again.`, 409);
  const total = Object.values(auths).reduce((s, x) => s + BigInt(x.value), 0n);
  const bal = await rpc('eth_call', [{to: USDG, data: '0x70a08231' + row.payer.slice(2).padStart(64, '0')}, 'latest']).catch(() => null);
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(String(bal))) throw fail('the City could not read your USDG just now; nothing was sent. Try again.', 503);
  if (BigInt(bal) < total) throw fail(`the payer holds ${usdg(BigInt(bal))} USDG; this booking is ${usdg(total)}. Nothing was sent.`, 402);
  for (const role of Object.keys(auths)) if (!(await verifyPart(auths[role], sigs[role], fetcher))) throw fail(`the ${role} part did not check out; nothing was sent.`, 402);
  const took = await db.prepare("UPDATE njc_akash_orders SET status='authorized', sigs=?, caller=NULL WHERE id=? AND status='planned'").bind(JSON.stringify(sigs), row.id).run();
  if ((took?.meta?.changes ?? took?.changes) !== 1) throw fail('this booking is already being claimed', 409);
  return {schema: 'njc-compute-job/v1', venue: 'Akash', booking: row.id, status: 'authorized', charged: false,
    next: `The City is finding your ${row.family} now. Nothing is charged unless it gets one at or under ${usdg(row.cap_micro_per_hour)} USDG an hour; then your payment settles and the GPU starts. Read it with compute_job action "status", booking "${row.id}" and payer.`};
}

// ---- 3. an order's state, for the wallet that pays --------------------------------------------------------------------------
const WORDS = Object.freeze({planned: 'planned, not signed', authorized: 'signed; the City is finding your GPU (nothing charged yet)', deploying: 'the City is taking a GPU for you (nothing charged yet)',
  settled: 'paid; the GPU is starting', leased: 'paid; the GPU is starting', filled: 'running', ended: 'ended', 'no-bid': 'no GPU at or under the price came in time: nothing was charged',
  expired: 'its time ran out before a GPU came: nothing was charged', refused: 'your payment didn\'t go through, so no GPU was taken: nothing was charged',
  'refund-due': 'paid, and the GPU did not start: the City owes you a refund', 'filled-short': 'running'});
export async function akashStatus(a, {db}) {
  if (!ORDER.test(String(a.booking || '')) || !ADDR.test(String(a.payer || ''))) throw fail('status needs booking (ak_…) and payer');
  if (!db) throw fail('the City could not read bookings right now; try again', 503);
  await tables(db);
  const r = await db.prepare('SELECT id,payer,family,hours,status,ssh_host,ssh_port,ends_at,cost_micro,city_micro,burn_micro,markup_micro FROM njc_akash_orders WHERE id=?').bind(a.booking).first();
  if (!r || r.payer !== low(a.payer)) throw fail('no such booking for this payer', 404);
  return {schema: 'njc-compute-job/v1', venue: 'Akash', booking: r.id, gpu: r.family, hours: r.hours, status: r.status, words: WORDS[r.status] || r.status,
    ...(['filled', 'filled-short'].includes(r.status) && r.ssh_host ? {ssh: {host: r.ssh_host, port: r.ssh_port, user: 'root', command: `ssh -p ${r.ssh_port} root@${r.ssh_host}`}, endsAt: new Date(r.ends_at * 1000).toISOString()} : {})};
}
