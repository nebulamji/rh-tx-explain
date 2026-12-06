// Reserved compute v0 (KB 12-05: "compute futures… the full stack"). A member locks GPU hours for a later day at today's
// Desk price plus 3%: the lowest live Akash ask for that GPU family × 1.03. They pay the City now (USDG on Robinhood Chain)
// and burn the member $JAZZ. On the day (or within 3 days after), they call "deliver" with an SSH key and the City rents the
// GPU on Akash at whatever it costs then: if the price rose, the City covers the difference; if it fell, the City keeps it.
// The City backs every open reservation, capped in total (default 100 USDG) so it never owes more than it can deliver.
// A reservation not delivered within its window expires and the payment stays with the City (it was the price of the lock).
import {claimBurnWith, burnUse} from './burn-claims.mjs';
import {jazzForFee, jazzTrades, membership, memberBurnMicro, akashGpus, MEMBERS_ONLY, JAZZ, JAZZ_BUFFER_BPS} from './compute-exchange.mjs';
import {moved, FILLS_SQL} from './compute-job.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const ADDR = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/, DAY = /^\d{4}-\d{2}-\d{2}$/, RES_ID = /^cr_[0-9a-f]{24}$/;
const low = a => String(a).toLowerCase();
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const transfer = (from, to, amount) => ({chainId: 4663, from, to: USDG, value: '0', data: '0xa9059cbb' + low(to).slice(2).padStart(64, '0') + word(amount)});
const burn = (from, amount) => ({chainId: 4663, from, to: JAZZ, value: '0', data: '0x42966c68' + word(amount)});

export const PREMIUM_BPS = 300n, LEAD_DAYS = [1, 14], WINDOW_DAYS = 3, DEFAULT_CAP_MICRO = 100_000_000n;
// One reservation is up to 20 USDG: the box rents up to 25 USDG per booking, and delivery may cost up to 10% more than the lock.
export const RESERVE_MAX_MICRO = 20_000_000n;
export const RESERVE_SQL = 'CREATE TABLE IF NOT EXISTS njc_compute_reservations(id TEXT PRIMARY KEY, buyer TEXT NOT NULL, family TEXT NOT NULL, hours INTEGER NOT NULL, ' +
  'locked_micro_per_hour INTEGER NOT NULL, paid_micro INTEGER NOT NULL, deliver_on TEXT NOT NULL, pay_tx TEXT NOT NULL UNIQUE, burn_tx TEXT NOT NULL UNIQUE, burned TEXT NOT NULL, ' +
  'status TEXT NOT NULL, fill TEXT, spot_micro_per_hour INTEGER, at INTEGER NOT NULL)';

// Today's date in Eastern Time, and day arithmetic on YYYY-MM-DD.
export const etDay = ms => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(ms));
export const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86_400_000);

async function spotAsk(family, fetcher) {
  return (await akashGpus({fetcher})).filter(m => m.family === family).sort((x, y) => x.min - y.min)[0] || null;
}
// The lock per hour: today's Desk price (lowest live Akash ask) plus 3%, in micro-USDG.
export const lockFor = askUsd => BigInt(Math.ceil(askUsd * 1e6)) * (10_000n + PREMIUM_BPS) / 10_000n;

async function openBook(db) {
  await db.prepare(RESERVE_SQL).run();
  const r = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(paid_micro),0) AS total FROM njc_compute_reservations WHERE status IN ('open','delivering')").first();
  return {open: Number(r?.n || 0), totalMicro: BigInt(r?.total || 0)};
}

function terms(a, clock) {
  const family = String(a.gpu || '').toUpperCase().replace(/^RTX(?=\d)/, 'RTX ');
  if (!/^[A-Z0-9 ]{2,12}$/.test(family)) throw fail('gpu is a GPU family from compute_quote, e.g. H100 or RTX 4090');
  if (!Number.isInteger(a.hours) || a.hours < 1 || a.hours > 24) throw fail('hours is 1 to 24');
  if (!DAY.test(String(a.deliverOn || ''))) throw fail('deliverOn is the day you want the GPU, YYYY-MM-DD (Eastern Time)');
  const lead = daysBetween(etDay(clock()), a.deliverOn);
  if (lead < LEAD_DAYS[0] || lead > LEAD_DAYS[1]) throw fail(`deliverOn is ${LEAD_DAYS[0]} to ${LEAD_DAYS[1]} days from today (Eastern Time)`);
  return {family, hours: a.hours, deliverOn: a.deliverOn};
}

export async function computeReserve(a = {}, {fetcher = fetch, rpc, db, clock = Date.now, city = null, open = false, capMicro = DEFAULT_CAP_MICRO} = {}) {
  if (a.action === 'status') return reservationStatus(a, db);
  if (!open || !ADDR.test(String(city || ''))) throw fail('Reserved compute opens with the Desk\'s Akash route; read compute_quote meanwhile', 503);
  if (!db) throw fail('the City could not read its reservations right now; try again', 503);
  if (a.action === 'deliver') return deliver(a, {fetcher, db, clock});
  const t = terms(a, clock);
  const ask = await spotAsk(t.family, fetcher);
  if (!ask) throw fail(`no free ${t.family} on Akash right now to price a lock from; try another GPU`, 409);
  const lock = lockFor(ask.min), total = lock * BigInt(t.hours), book = await openBook(db), left = capMicro - book.totalMicro;
  const quote = {gpu: t.family, hours: t.hours, deliverOn: t.deliverOn, deskPriceNow: usdg(BigInt(Math.ceil(ask.min * 1e6))), lockedPerHour: usdg(lock), totalUsdg: usdg(total),
    window: `${t.deliverOn} to ${addDays(t.deliverOn, WINDOW_DAYS - 1)} (Eastern Time)`, cityBacking: {openReservations: book.open, capLeftUsdg: usdg(left > 0n ? left : 0n)}};
  if (a.action === 'quote') return {schema: 'njc-compute-reserve/v1', ...quote,
    how: 'Lock today\'s Desk price plus 3% for a later day. If the price rises before then, the City covers the difference; if it falls, the City keeps it. Members only (a JazzCat, or 1,000,000 $JAZZ staked).'};
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  const member = await membership(rpc, a.payer);
  if (!member.member) throw fail(MEMBERS_ONLY, 403);
  if (total > RESERVE_MAX_MICRO) throw fail(`one reservation is up to ${usdg(RESERVE_MAX_MICRO)} USDG for now; this is ${usdg(total)}. Reserve fewer hours`);
  if (total > left) throw fail(`the City backs up to ${usdg(capMicro)} USDG of open reservations; ${usdg(left > 0n ? left : 0n)} is left. Reserve fewer hours or try later`, 409);
  if (a.action === 'plan') {
    const burnMicro = memberBurnMicro(total), priced = jazzForFee(burnMicro, await jazzTrades(rpc));
    return {schema: 'njc-compute-reserve/v1', ...quote, payTo: city, member,
      fee: {asset: '$JAZZ', burn: (Number(priced.wei) / 1e18).toFixed(4), usdg: usdg(burnMicro), how: 'JAZZ.burn from your wallet: 0.5% of the price (at least 0.005 USDG).'},
      steps: [transfer(a.payer, city, total), burn(a.payer, priced.wei)],
      next: 'Send both steps from the payer wallet, then call compute_reserve with action "claim", the same gpu, hours, deliverOn and payer, plus paymentTx and feeTx.'};
  }
  if (a.action === 'claim') {
    if (!HASH.test(String(a.paymentTx || '')) || !HASH.test(String(a.feeTx || '')) || a.paymentTx === a.feeTx) throw fail('paymentTx and feeTx (two transactions) are required');
    if (!rpc) throw fail('the City could not check the payment right now; try again', 503);
    const [payRc, feeRc] = [await rpc('eth_getTransactionReceipt', [a.paymentTx]), await rpc('eth_getTransactionReceipt', [a.feeTx])];
    if (payRc?.status !== '0x1' || feeRc?.status !== '0x1') throw fail('the payment or the burn is not confirmed on chain yet; wait a moment and claim again', 409);
    const paid = moved(payRc, USDG, a.payer, city);
    // What was paid sets the lock, as long as it covers the lock now within 5% (the price can move between plan and claim).
    if (paid * 100n < total * 95n) throw fail(`paid ${usdg(paid)} USDG to the City; ${t.hours} h of ${t.family} locks at ${usdg(total)} now`);
    const burned = moved(feeRc, JAZZ, a.payer, ZERO), need = jazzForFee(memberBurnMicro(paid), await jazzTrades(rpc)).wei * 10_000n / JAZZ_BUFFER_BPS;
    if (burned < need) throw fail(`the $JAZZ burn is ${(Number(burned) / 1e18).toFixed(4)} $JAZZ; this reservation needs at least ${(Number(need) / 1e18).toFixed(4)}`);
    const id = 'cr_' + low(a.paymentTx).slice(2, 26);
    // One burn pays for one thing (burn-claims.mjs): claimed across the City before the reservation is written.
    // The burn's claim and the reservation go in together (burn-claims.mjs claimBurnWith): one transaction.
    const reservation = db.prepare('INSERT INTO njc_compute_reservations(id,buyer,family,hours,locked_micro_per_hour,paid_micro,deliver_on,pay_tx,burn_tx,burned,status,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, low(a.payer), t.family, t.hours, Number(paid / BigInt(t.hours)), Number(paid), t.deliverOn, low(a.paymentTx), low(a.feeTx), burned.toString(), 'open', Math.floor(clock() / 1000));
    if (!await claimBurnWith(db, a.feeTx, 'compute_reserve:' + id, {who: a.payer, wei: burned.toString(), usdgMicro: Number(memberBurnMicro(paid)), at: Math.floor(clock() / 1000)}, reservation)) {
      const use = String(await burnUse(db, a.feeTx));
      throw fail(use.startsWith('compute_reserve') || use === 'null' ? 'that payment or burn already holds a reservation' : 'that burn already paid for something else in the City', 409);
    }
    return {schema: 'njc-compute-reserve/v1', reserved: true, reservation: id, gpu: t.family, hours: t.hours, deliverOn: t.deliverOn, paidUsdg: usdg(paid), lockedPerHour: usdg(paid / BigInt(t.hours)),
      window: quote.window, next: `On ${t.deliverOn} (Eastern Time), call compute_reserve with action "deliver", this reservation, your payer wallet and the public SSH key that will log in.`};
  }
  throw fail('action is quote, plan, claim, deliver or status');
}

// On the day: the City rents at today's price (the box runner, compute-fulfill, takes the fill) whatever it costs.
async function deliver(a, {fetcher, db, clock}) {
  if (!RES_ID.test(String(a.reservation || '')) || !ADDR.test(String(a.payer || ''))) throw fail('deliver needs reservation (cr_…) and payer');
  if (!/^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}/.test(String(a.sshPublicKey || ''))) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  await db.prepare(RESERVE_SQL).run();
  const r = await db.prepare('SELECT * FROM njc_compute_reservations WHERE id=?').bind(a.reservation).first();
  if (!r || r.buyer !== low(a.payer)) throw fail('no such reservation for this payer', 404);
  if (r.status !== 'open') throw fail(`this reservation is ${r.status}`, 409);
  const today = etDay(clock()), last = addDays(r.deliver_on, WINDOW_DAYS - 1);
  if (today < r.deliver_on) throw fail(`this reservation delivers from ${r.deliver_on} (Eastern Time)`, 409);
  if (today > last) {
    await db.prepare("UPDATE njc_compute_reservations SET status='expired' WHERE id=? AND status='open'").bind(r.id).run();
    throw fail(`this reservation's window ended ${last}`, 410);
  }
  const ask = await spotAsk(r.family, fetcher), spot = ask ? Math.ceil(ask.min * 1e6) : null;
  // The City pays today's price, so the cap the box rents with is the higher of the lock and today's ask (plus 10% headroom).
  const cap = Math.max(r.locked_micro_per_hour, spot || 0) * 1.1 / 1e6;
  const fill = 'cf_' + r.burn_tx.slice(2, 26), now = Math.floor(clock() / 1000);
  await db.prepare(FILLS_SQL).run();
  const took = await db.prepare("UPDATE njc_compute_reservations SET status='delivering', fill=?, spot_micro_per_hour=? WHERE id=? AND status='open'").bind(fill, spot, r.id).run();
  if ((took?.meta?.changes ?? took?.changes) === 0) throw fail('this reservation is already delivering', 409);
  await db.prepare('INSERT INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,proof,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(fill, 'gpu_hours', 'Akash', 'akash', r.family, r.hours, r.paid_micro, Number(memberBurnMicro(BigInt(r.paid_micro))), 'JAZZ', r.burned, r.burn_tx, r.pay_tx, r.buyer, 'paid',
      JSON.stringify({order: {ssh: a.sshPublicKey, gpu: r.family, hours: r.hours, capUsdPerHour: Math.round(cap * 1e6) / 1e6}, reservation: r.id}), now).run();
  return {schema: 'njc-compute-reserve/v1', delivering: true, reservation: r.id, fill, gpu: r.family, hours: r.hours, lockedPerHour: usdg(r.locked_micro_per_hour),
    priceToday: spot == null ? null : usdg(spot), ...(spot != null && spot > r.locked_micro_per_hour ? {youSave: usdg((spot - r.locked_micro_per_hour) * r.hours)} : {}),
    next: 'The City is renting your GPU on Akash now. In a few minutes call compute_job with action "status", this fill and your payer wallet for the SSH host and port.'};
}

async function reservationStatus(a, db) {
  if (!RES_ID.test(String(a.reservation || '')) || !ADDR.test(String(a.payer || ''))) throw fail('status needs reservation (cr_…) and payer');
  if (!db) throw fail('the City could not read its reservations right now; try again', 503);
  await db.prepare(RESERVE_SQL).run();
  const r = await db.prepare('SELECT * FROM njc_compute_reservations WHERE id=?').bind(a.reservation).first();
  if (!r || r.buyer !== low(a.payer)) throw fail('no such reservation for this payer', 404);
  return {schema: 'njc-compute-reserve/v1', reservation: r.id, gpu: r.family, hours: r.hours, deliverOn: r.deliver_on, window: `${r.deliver_on} to ${addDays(r.deliver_on, WINDOW_DAYS - 1)} (Eastern Time)`,
    lockedPerHour: usdg(r.locked_micro_per_hour), paidUsdg: usdg(r.paid_micro), status: r.status, ...(r.fill ? {fill: r.fill} : {}), ...(r.spot_micro_per_hour != null ? {priceOnDelivery: usdg(r.spot_micro_per_hour)} : {})};
}

export const COMPUTE_RESERVE_TOOL = {name: 'compute_reserve', title: 'Compute Desk: reserve GPU hours for a later day at today\'s price (members)',
  description: 'Reserved compute: lock GPU hours (Akash) for a day 1 to 14 days ahead at today\'s Desk price plus 3%. If the price rises before then, the City covers the difference; if it falls, the City keeps it. Members only (a JazzCat, or 1,000,000 $JAZZ staked). action "quote" (free): the lock and how much the City still backs. "plan": the payment to the City and a small $JAZZ burn to send from your wallet. "claim": after both are on chain. "deliver": on the day (window: 3 days), with your public SSH key; then read SSH from compute_job "status". "status": a reservation. A reservation not delivered in its window expires; the payment was the price of the lock.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['quote', 'plan', 'claim', 'deliver', 'status']},
    gpu: {type: 'string', description: 'GPU family, e.g. H100, A100, RTX 4090'}, hours: {type: 'integer', minimum: 1, maximum: 24},
    deliverOn: {type: 'string', description: 'the day you want the GPU, YYYY-MM-DD, Eastern Time (1 to 14 days ahead)'},
    payer: {type: 'string', description: 'the Robinhood Chain wallet that pays'}, paymentTx: {type: 'string'}, feeTx: {type: 'string'},
    reservation: {type: 'string', description: 'deliver/status: the reservation id a claim returned (cr_…)'}, sshPublicKey: {type: 'string'}}}};
