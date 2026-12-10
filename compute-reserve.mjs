// Reserved GPU time on Akash (KB 12-10, checklist step 9: "compute futures (reserve) per your design: prepay-only, margin floor").
// A member reserves GPU hours for a day 1 to 14 days ahead at today's price plus a premium, and pays in full now:
//   - the lock an hour: today's lease cap (the lowest live Akash ask plus 5%) plus 10% (1 to 7 days ahead) or 15% (8 to 14 days);
//   - the buyer pays the lock for the hours, the City's margin (at least 15% of it) and 0.5% to the $JAZZ buyback, with signatures
//     only; the claim settles the City's part first, and the reservation opens only once it is paid (prepay-only);
//   - on the day (or within 3 days after) the buyer calls "deliver" with an SSH key, and the box rents the GPU on Akash at that
//     day's price out of the City's ACT: if it rose, the City covers it; if it fell, the City keeps it. Delivery only: the City
//     never pays out a price difference in cash. The reservation is "Reserve" on screen, never a "future" to trade.
//   - the City backs open reservations up to a cap (RESERVE_CAP_USDG, default 100): the ACT set aside for them, apart from the
//     spot bookings' buffer. A reservation not delivered in its window expires: its payment was the price of the hold.
//   - a day with no Akash bid at or under the box's cap leaves the fill refund-due: the City owes the payment back, and KB is told.
import {authSigner, DOMAIN, TYPES} from './texel.mjs';
import {USDG} from './vendor/jazzcat/proof.js';
import {akashGpus, familyOf, membership, MEMBERS_ONLY, JAZZ_FEE_FLOW} from './compute-exchange.mjs';
import {deskCharges, verifyPart, settlePart, chainCheck} from './compute-gpu.mjs';
import {FILLS_SQL} from './compute-job.mjs';
import {capFor} from './compute-akash.mjs';

export const LEAD_DAYS = [1, 14], WINDOW_DAYS = 3, HOURS = [1, 24], PAY_S = 600, RELAY_MARGIN_S = 8;
export const PREMIUM = Object.freeze([[7, 1000n], [14, 1500n]]);  // [up to N days ahead, premium in basis points]
export const DEFAULT_CAP_MICRO = 100_000_000n, RESERVE_MAX_MICRO = 20_000_000n, DELIVER_HEADROOM = 1.1;
export const RESERVE_SQL = 'CREATE TABLE IF NOT EXISTS njc_gpu_reservations(id TEXT PRIMARY KEY, buyer TEXT NOT NULL, family TEXT NOT NULL, hours INTEGER NOT NULL, ' +
  'lock_micro_per_hour INTEGER NOT NULL, cost_micro INTEGER NOT NULL, city_micro INTEGER NOT NULL, burn_micro INTEGER NOT NULL, deliver_on TEXT NOT NULL, auths TEXT NOT NULL, ' +
  'sigs TEXT, txs TEXT, status TEXT NOT NULL, fill TEXT, spot_micro_per_hour INTEGER, why TEXT, at INTEGER NOT NULL, done_at INTEGER)';
const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130}$/, DAY = /^\d{4}-\d{2}-\d{2}$/, RES_ID = /^rv_[0-9a-f]{24}$/;
const SSH = /^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}( [\w.@+-]{1,64})?$/;
const low = a => String(a ?? '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const nonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const typedOf = auth => ({domain: DOMAIN, types: TYPES, primaryType: 'TransferWithAuthorization', message: auth});

// Today's date in Eastern Time, and day arithmetic on YYYY-MM-DD.
export const etDay = ms => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(ms));
export const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86_400_000);
export const premiumFor = lead => (PREMIUM.find(([d]) => lead <= d) || [null, null])[1];
/** The lock an hour for a live ask and a lead: today's lease cap plus the premium, in micro-USDG. */
export const lockFor = (askUsd, lead) => { const p = premiumFor(lead); if (p == null) throw fail('deliverOn is 1 to 14 days ahead'); const c = capFor(askUsd); return (c * (10_000n + p) + 9_999n) / 10_000n; };

async function tables(db) { for (const q of [RESERVE_SQL, FILLS_SQL]) await db.prepare(q).run(); }
async function openBook(db) {
  const r = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(cost_micro),0) AS total FROM njc_gpu_reservations WHERE status IN ('paying','open','delivering')").first();
  return {open: Number(r?.n || 0), totalMicro: BigInt(r?.total || 0)};
}
function terms(a, clock) {
  const family = String(a.gpu || '').toUpperCase().replace(/^RTX(?=\d)/, 'RTX ');
  if (!/^[A-Z0-9 ]{2,14}$/.test(family) || familyOf(family) !== family) throw fail('gpu is a GPU family from compute_quote, e.g. H100 or RTX 4090');
  if (!Number.isInteger(a.hours) || a.hours < HOURS[0] || a.hours > HOURS[1]) throw fail(`hours is ${HOURS[0]} to ${HOURS[1]}`);
  if (!DAY.test(String(a.deliverOn || ''))) throw fail('deliverOn is the day you want the GPU, YYYY-MM-DD (Eastern Time)');
  const lead = daysBetween(etDay(clock()), a.deliverOn);
  if (lead < LEAD_DAYS[0] || lead > LEAD_DAYS[1]) throw fail(`deliverOn is ${LEAD_DAYS[0]} to ${LEAD_DAYS[1]} days from today (Eastern Time)`);
  return {family, hours: a.hours, deliverOn: a.deliverOn, lead};
}
const spotAsk = async (family, fetcher) => (await akashGpus({fetcher}).catch(() => [])).filter(m => m.family === family).sort((x, y) => x.min - y.min)[0] || null;

export async function computeReserve(a = {}, {fetcher = fetch, rpc, db, clock = Date.now, city = null, open = false, capMicro = DEFAULT_CAP_MICRO, wait} = {}) {
  if (a.action === 'status') return reservationStatus(a, db);
  if (!open || !ADDR.test(String(city || ''))) throw fail('Reserving GPU time opens with the Desk\'s Akash route; read compute_quote meanwhile', 503);
  if (!db) throw fail('the City could not read its reservations right now; try again', 503);
  await tables(db);
  if (a.action === 'deliver') return deliver(a, {fetcher, db, clock});
  if (a.action === 'claim') return claim(a, {fetcher, rpc, db, clock, wait, capMicro});
  const t = terms(a, clock), ask = await spotAsk(t.family, fetcher);
  if (!ask) throw fail(`no free ${t.family} on Akash right now to price a reservation from; try another GPU`, 409);
  const lock = lockFor(ask.min, t.lead), cost = lock * BigInt(t.hours), c = deskCharges(cost), book = await openBook(db), left = capMicro - book.totalMicro;
  const quote = {gpu: t.family, hours: t.hours, deliverOn: t.deliverOn, window: `${t.deliverOn} to ${addDays(t.deliverOn, WINDOW_DAYS - 1)} (Eastern Time)`,
    askNow: ask.min, lockedPerHour: usdg(lock), premium: `${Number(premiumFor(t.lead)) / 100}%`,
    price: {gpuUsdg: usdg(c.supplier), cityUsdg: usdg(c.city), jazzBuybackUsdg: usdg(c.burn), totalUsdg: usdg(c.total)}, cityBacking: {openReservations: book.open, capLeftUsdg: usdg(left > 0n ? left : 0n)}};
  if (a.action === 'quote') return {schema: 'njc-compute-reserve/v2', ...quote,
    how: 'Reserve GPU hours for a later day at today\'s price plus a premium (10% up to 7 days ahead, 15% to 14), paid in full now. On the day the City rents it for you at that day\'s price: if it rose, the City covers it. Members only (a JazzCat, or 1,000,000 $JAZZ staked).'};
  if (a.action !== 'plan') throw fail('action is quote, plan, claim, deliver or status');
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  const payer = low(a.payer), member = await membership(rpc, payer);
  if (!member.member) throw fail(MEMBERS_ONLY, 403);
  if (cost > RESERVE_MAX_MICRO) throw fail(`one reservation is up to ${usdg(RESERVE_MAX_MICRO)} USDG of GPU time for now; this is ${usdg(cost)}. Reserve fewer hours`);
  if (cost > left) throw fail(`the City backs up to ${usdg(capMicro)} USDG of open reservations; ${usdg(left > 0n ? left : 0n)} is left. Reserve fewer hours or try later`, 409);
  const now = sec(clock()), auth = (to, value) => ({from: payer, to: low(to), value: String(value), validAfter: '0', validBefore: String(now + PAY_S), nonce: nonce()});
  const auths = {city: auth(city, c.supplier + c.city), burn: auth(JAZZ_FEE_FLOW, c.burn)}, id = 'rv_' + nonce().slice(2, 26);
  await db.prepare('INSERT INTO njc_gpu_reservations(id,buyer,family,hours,lock_micro_per_hour,cost_micro,city_micro,burn_micro,deliver_on,auths,status,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, payer, t.family, t.hours, Number(lock), Number(c.supplier), Number(c.city), Number(c.burn), t.deliverOn, JSON.stringify(auths), 'planned', now).run();
  return {schema: 'njc-compute-reserve/v2', reservation: id, ...quote, member, sign: Object.entries(auths).map(([role, x]) => ({role, typedData: typedOf(x)})),
    expiresAt: new Date((now + PAY_S) * 1000).toISOString(),
    next: `Sign both typedData with the payer wallet (eth_signTypedData_v4; no gas), then call compute_reserve with action "claim", reservation "${id}" and signatures {city, burn} within ${PAY_S / 60} minutes. It opens once the City's part is paid.`};
}

// Paid in full now: the City's part settles first, and the reservation opens only on it; the buyback after.
async function claim(a, {fetcher, rpc, db, clock, wait, capMicro}) {
  if (!RES_ID.test(String(a.reservation || ''))) throw fail('reservation is the id the plan returned (rv_…)');
  if (!rpc) throw fail('the City could not check the payment right now; try again', 503);
  const r = await db.prepare('SELECT * FROM njc_gpu_reservations WHERE id=?').bind(a.reservation).first();
  if (!r) throw fail('no such reservation', 404);
  if (r.status !== 'planned') throw fail(`this reservation is ${r.status}`, 409);
  const auths = JSON.parse(r.auths), now = sec(clock()), sigs = a.signatures && typeof a.signatures === 'object' ? a.signatures : {};
  if (now > Number(auths.city.validBefore) - RELAY_MARGIN_S) {
    await db.prepare("UPDATE njc_gpu_reservations SET status='expired', done_at=? WHERE id=? AND status='planned'").bind(now, r.id).run();
    throw fail('this plan expired before it was signed and sent back; nothing was paid. Plan again.', 410);
  }
  for (const k of Object.keys(sigs)) if (!auths[k]) throw fail(`signatures.${k} is not part of this plan`);
  for (const role of ['city', 'burn']) {
    if (!SIG.test(String(sigs[role] || ''))) throw fail(`signatures.${role} is missing; sign both typedData the plan returned`);
    if (authSigner(auths[role], sigs[role]) !== r.buyer) throw fail(`signatures.${role} is not ${r.buyer}'s over this plan's ${role} part. Nothing was sent.`, 401);
  }
  const total = BigInt(auths.city.value) + BigInt(auths.burn.value);
  const bal = await rpc('eth_call', [{to: USDG, data: '0x70a08231' + r.buyer.slice(2).padStart(64, '0')}, 'latest']).catch(() => null);
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(String(bal))) throw fail('the City could not read your USDG just now; nothing was sent. Try again.', 503);
  if (BigInt(bal) < total) throw fail(`the payer holds ${usdg(BigInt(bal))} USDG; this reservation is ${usdg(total)}. Nothing was sent.`, 402);
  for (const role of ['city', 'burn']) if (!(await verifyPart(auths[role], sigs[role], fetcher))) throw fail(`the ${role} part did not check out; nothing was sent.`, 402);
  // the book still has room at claim (a plan doesn't hold any): it is taken in the same statement that takes the reservation, so two
  // claims can't both take the last of it
  const took = await db.prepare("UPDATE njc_gpu_reservations SET status='paying', sigs=? WHERE id=? AND status='planned' AND " +
    "(SELECT COALESCE(SUM(cost_micro),0) FROM njc_gpu_reservations WHERE status IN ('paying','open','delivering')) + cost_micro <= ?").bind(JSON.stringify(sigs), r.id, Number(capMicro)).run();
  if ((took?.meta?.changes ?? took?.changes) !== 1) {
    const now2 = await db.prepare('SELECT status FROM njc_gpu_reservations WHERE id=?').bind(r.id).first();
    throw fail(now2?.status === 'planned' ? 'the City\'s backing for reservations is full right now; nothing was sent. Try later or reserve fewer hours' : 'this reservation is already being claimed', 409);
  }
  const txs = {}, notes = [], s = await settlePart(auths.city, sigs.city, {fetcher, rpc, ...(wait ? {wait} : {})});
  const set = (status, extra = {}) => db.prepare('UPDATE njc_gpu_reservations SET status=?, txs=?, why=?, sigs=?, done_at=? WHERE id=?')
    .bind(status, JSON.stringify(txs), extra.why ?? null, extra.keepSigs ? JSON.stringify(sigs) : null, sec(clock()), r.id).run();
  if (s.void) { await set('void', {why: `the City's part: ${s.void}`}); throw fail(`Your payment didn't go through (${s.void}), so nothing was reserved.`, 402); }
  if (s.unknown) { await set('paying', {why: `the City's part: ${s.unknown}`, keepSigs: true});
    return {schema: 'njc-compute-reserve/v2', reservation: r.id, status: 'paying', next: 'Your payment is being confirmed. Read it with compute_reserve action "status"; it opens once paid, or lapses with nothing charged.'}; }
  txs.city = s.tx;
  const b = await settlePart(auths.burn, sigs.burn, {fetcher, rpc, ...(wait ? {wait} : {})});
  if (b.paid) txs.burn = b.tx; else notes.push(`burn: ${b.void || b.unknown}`);
  await set('open', {why: notes.join('; ') || null, keepSigs: !!b.unknown});
  return {schema: 'njc-compute-reserve/v2', reserved: true, reservation: r.id, gpu: r.family, hours: r.hours, deliverOn: r.deliver_on, paidUsdg: usdg(BigInt(auths.city.value) + (b.paid ? BigInt(auths.burn.value) : 0n)),
    lockedPerHour: usdg(r.lock_micro_per_hour), window: `${r.deliver_on} to ${addDays(r.deliver_on, WINDOW_DAYS - 1)} (Eastern Time)`, txs,
    next: `On ${r.deliver_on} (Eastern Time), call compute_reserve with action "deliver", this reservation, your payer wallet and the public SSH key that will log in.`};
}

// On the day: the box rents at that day's price, whatever it costs; the City covers a rise.
async function deliver(a, {fetcher, db, clock}) {
  if (!RES_ID.test(String(a.reservation || '')) || !ADDR.test(String(a.payer || ''))) throw fail('deliver needs reservation (rv_…) and payer');
  if (!SSH.test(String(a.sshPublicKey || '').trim())) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  const r = await db.prepare('SELECT * FROM njc_gpu_reservations WHERE id=?').bind(a.reservation).first();
  if (!r || r.buyer !== low(a.payer)) throw fail('no such reservation for this payer', 404);
  if (r.status !== 'open') throw fail(`this reservation is ${r.status}`, 409);
  const today = etDay(clock()), last = addDays(r.deliver_on, WINDOW_DAYS - 1);
  if (today < r.deliver_on) throw fail(`this reservation delivers from ${r.deliver_on} (Eastern Time)`, 409);
  if (today > last) { await db.prepare("UPDATE njc_gpu_reservations SET status='expired' WHERE id=? AND status='open'").bind(r.id).run(); throw fail(`this reservation's window ended ${last}`, 410); }
  const ask = await spotAsk(r.family, fetcher), spot = ask ? Number(capFor(ask.min)) : null;
  const capUsdPerHour = Math.round(Math.max(r.lock_micro_per_hour, spot || 0) * DELIVER_HEADROOM) / 1e6;
  const txs = JSON.parse(r.txs || '{}'), fill = 'cf_' + low(JSON.parse(r.auths).city.nonce).slice(2, 26), now = sec(clock());
  const took = await db.prepare("UPDATE njc_gpu_reservations SET status='delivering', fill=?, spot_micro_per_hour=? WHERE id=? AND status='open'").bind(fill, spot, r.id).run();
  if ((took?.meta?.changes ?? took?.changes) === 0) throw fail('this reservation is already delivering', 409);
  await db.prepare('INSERT INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,proof,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(fill, 'gpu_hours', 'Akash', 'akash', r.family, r.hours, r.cost_micro, r.burn_micro, 'USDG', String(r.burn_micro), txs.burn || ('res:' + r.id), txs.city || ('res:' + r.id), r.buyer, 'paid',
      JSON.stringify({order: {ssh: String(a.sshPublicKey).trim(), gpu: r.family, hours: r.hours, capUsdPerHour}, reservation: r.id, cityMicro: r.city_micro}), now).run();
  return {schema: 'njc-compute-reserve/v2', delivering: true, reservation: r.id, fill, gpu: r.family, hours: r.hours, lockedPerHour: usdg(r.lock_micro_per_hour),
    priceToday: spot == null ? null : usdg(spot), ...(spot != null && spot > r.lock_micro_per_hour ? {cityCovers: usdg((spot - r.lock_micro_per_hour) * r.hours)} : {}),
    next: 'The City is renting your GPU on Akash now. In a few minutes call compute_job with action "status", this fill and your payer wallet for the SSH address.'};
}

async function reservationStatus(a, db) {
  if (!RES_ID.test(String(a.reservation || '')) || !ADDR.test(String(a.payer || ''))) throw fail('status needs reservation (rv_…) and payer');
  if (!db) throw fail('the City could not read its reservations right now; try again', 503);
  await tables(db);
  const r = await db.prepare('SELECT * FROM njc_gpu_reservations WHERE id=?').bind(a.reservation).first();
  if (!r || r.buyer !== low(a.payer)) throw fail('no such reservation for this payer', 404);
  return {schema: 'njc-compute-reserve/v2', reservation: r.id, gpu: r.family, hours: r.hours, deliverOn: r.deliver_on, window: `${r.deliver_on} to ${addDays(r.deliver_on, WINDOW_DAYS - 1)} (Eastern Time)`,
    lockedPerHour: usdg(r.lock_micro_per_hour), status: r.status, ...(r.fill ? {fill: r.fill} : {}), ...(r.spot_micro_per_hour != null ? {priceOnDelivery: usdg(r.spot_micro_per_hour)} : {})};
}

/** A claim whose City part was unknown: settled or voided while its window lasts, each round (never a charge after it). */
export async function reserveRound({db, rpc, fetcher = fetch, clock = Date.now, limit = 5} = {}) {
  if (!db || !rpc) return [];
  await tables(db);
  const rows = (await db.prepare("SELECT * FROM njc_gpu_reservations WHERE (status='paying' AND sigs IS NOT NULL) OR (status='open' AND sigs IS NOT NULL) ORDER BY at LIMIT ?").bind(limit).all()).results || [];
  const out = [];
  for (const r of rows) {
    const auths = JSON.parse(r.auths), sigs = JSON.parse(r.sigs), txs = JSON.parse(r.txs || '{}'), now = sec(clock());
    const role = r.status === 'paying' ? 'city' : 'burn';
    if (now >= Number(auths[role].validBefore)) {
      // Its window passed. Before calling it lapsed, the chain says whether the payment landed after all (review-2 + shell P2
      // 12-10): paid opens it; never used, or cancelled, lapses it; a read gap keeps it paying and says so (the box alerts KB).
      const c = await chainCheck(auths[role], rpc);
      if (c.unknown) { await db.prepare('UPDATE njc_gpu_reservations SET why=? WHERE id=?').bind(`${role}: window passed; the chain did not read (${c.unknown})`, r.id).run(); out.push({reservation: r.id, state: r.status, unread: true}); continue; }
      if (role === 'city' && c.paid) {
        txs.city = c.tx;
        await db.prepare("UPDATE njc_gpu_reservations SET status='open', txs=?, sigs=NULL, why=?, done_at=? WHERE id=?").bind(JSON.stringify(txs), 'the City\'s part landed after its window was read unknown; the buyback was not sent', now, r.id).run();
        out.push({reservation: r.id, state: 'open'}); continue;
      }
      if (role === 'burn' && c.paid) txs.burn = c.tx;
      await db.prepare('UPDATE njc_gpu_reservations SET status=?, txs=?, sigs=NULL, why=?, done_at=? WHERE id=?')
        .bind(r.status === 'paying' ? 'lapsed' : 'open', JSON.stringify(txs), c.paid ? null : `${role}: window passed unsettled`, now, r.id).run();
      out.push({reservation: r.id, state: r.status === 'paying' ? 'lapsed' : 'open'}); continue;
    }
    const s = await settlePart(auths[role], sigs[role], {fetcher, rpc, wait: async () => {}});
    if (s.unknown) { out.push({reservation: r.id, state: r.status}); continue; }
    if (role === 'city') {
      if (s.void) { await db.prepare("UPDATE njc_gpu_reservations SET status='void', sigs=NULL, why=?, done_at=? WHERE id=?").bind(`the City's part: ${s.void}`, now, r.id).run(); out.push({reservation: r.id, state: 'void'}); continue; }
      txs.city = s.tx;
      const b = await settlePart(auths.burn, sigs.burn, {fetcher, rpc, wait: async () => {}});
      if (b.paid) txs.burn = b.tx;
      await db.prepare('UPDATE njc_gpu_reservations SET status=\'open\', txs=?, sigs=?, why=?, done_at=? WHERE id=?')
        .bind(JSON.stringify(txs), b.unknown ? JSON.stringify(sigs) : null, b.void ? `burn: ${b.void}` : null, now, r.id).run();
      out.push({reservation: r.id, state: 'open'}); continue;
    }
    if (s.paid) txs.burn = s.tx;
    await db.prepare('UPDATE njc_gpu_reservations SET txs=?, sigs=NULL, why=? WHERE id=?').bind(JSON.stringify(txs), s.void ? `burn: ${s.void}` : null, r.id).run();
    out.push({reservation: r.id, state: 'open'});
  }
  return out;
}

export const COMPUTE_RESERVE_TOOL = {name: 'compute_reserve', title: 'Compute Desk: reserve GPU hours for a later day at today\'s price (members)',
  description: 'Reserve GPU hours on Akash for a day 1 to 14 days ahead at today\'s price plus a premium (10% up to 7 days ahead, 15% to 14), paid in full now from your wallet in USDG on Robinhood Chain with two signatures (no gas): the GPU time, the City\'s margin (at least 15%) and 0.5% that buys back and burns $JAZZ. On the day the City rents it for you at that day\'s price: if it rose, the City covers it. Members only (a JazzCat, or 1,000,000 $JAZZ staked). action "quote" (free): the price and how much the City still backs. "plan": what to sign. "claim" (reservation, signatures): it opens once paid. "deliver": on the day (window: 3 days), with your public SSH key; then read SSH from compute_job "status" (fill, payer). "status": a reservation. Not delivered in its window: it expires, and the payment was the price of the hold.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['quote', 'plan', 'claim', 'deliver', 'status']},
    gpu: {type: 'string', description: 'GPU family, e.g. H100, A100, RTX 4090'}, hours: {type: 'integer', minimum: 1, maximum: 24},
    deliverOn: {type: 'string', description: 'the day you want the GPU, YYYY-MM-DD, Eastern Time (1 to 14 days ahead)'},
    payer: {type: 'string', description: 'the Robinhood Chain wallet that pays'},
    signatures: {type: 'object', additionalProperties: {type: 'string'}, description: 'claim: {city, burn} signatures of the plan\'s typedData'},
    reservation: {type: 'string', description: 'claim/deliver/status: the reservation id the plan returned (rv_…)'}, sshPublicKey: {type: 'string'}}}};
