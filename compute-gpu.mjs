// GPUs on the Compute Desk, from a supplier the City can actually settle with (KB 12-10 via laptop: "revisit all of it, bring it
// into JAZZ… book a GPU through the supply that works… build the Desk so it profits"). The supplier is Texel: a whole NVIDIA GPU
// with SSH, rented over x402 v2 in USDG on Robinhood Chain by the buyer's own wallet (proved end to end 12-10 1:58 PM ET, tx
// 0x08eb8133…). The City never fronts a GPU and never holds the money:
//   1. plan: the City asks the supplier for the exact price of those minutes (its 402; nothing is paid), checks the terms, and
//      writes every authorization the buyer will sign, field by field (from, to, value, window, nonce):
//        - the supplier's price, to the supplier's credits contract (its 120-second window);
//        - the City's margin, at least 15% of the supplier's price (KB's floor), to the City wallet;
//        - 0.5% to JazzFeeFlow, which buys back and burns $JAZZ;
//        - when booked through a seated JazzCat, the Cat's markup to the Cat's own wallet.
//   2. claim: the buyer sends the signatures back. Each must be the payer's over exactly what was planned. The City's own parts
//      are checked with the facilitator (verify moves nothing) and the payer's USDG must cover the whole booking. Only then is
//      the supplier's signature relayed: the supplier starts the GPU and settles its own price (a busy GPU answers 503 and
//      nothing moves). Then the City settles its parts. If they don't settle, the GPU is ended at once: no City part, no GPU.
//   3. The instance id the supplier answers is the GPU's only key (SSH address, status, end). It goes back to the caller once;
//      the City keeps only its sha256. The fill goes on the exchange's ledger (njc_compute_fills) for the index and the seats.
// Members (a JazzCat holder, a JazzCat's own wallet, or 1,000,000 $JAZZ staked) book directly; anyone else through a seated Cat.
// Dark until GPU_ROUTE is on (worker var): plan and claim refuse while it is off; reads (the supply, a booking's state) answer.
import {authSigner, DOMAIN, TYPES} from './texel.mjs';
import {TEXEL, USDG} from './vendor/jazzcat/proof.js';
import {familyOf, membership, MEMBERS_ONLY, JAZZ_FEE_FLOW} from './compute-exchange.mjs';
import {seatFor} from './compute-seat.mjs';
import {FILLS_SQL} from './compute-job.mjs';
import {daySalt, clientHash, dayOf} from './telemetry.mjs';
import {queueSettle} from './settle-queue.mjs';

export const GPUS = `${TEXEL.api}/gpus`, INSTANCES = `${TEXEL.api}/instances`, SUPPLIER = TEXEL.credits;
export const CREDIT_USDG = 0.7;              // a supplier credit (1 of list) costs 0.70 USDG at its launch: the quote's estimate only;
                                            // every booking signs the supplier's own live 402, never this number
export const CITY_BPS = 1500n, CITY_MIN_MICRO = 5_000n;   // the City's margin: 15% of the supplier's price, at least 0.005 USDG
// To JazzFeeFlow (buyback and burn of $JAZZ): 0.5%, rounded up, and never under 0.001 USDG: the City's facilitator settles no USDG
// payment under that (its /supported: min 1000; a 0.00014 burn was refused "amount_under_minimum" at the house booking, 12-10).
export const BURN_BPS = 50n, BURN_MIN_MICRO = 1_000n, MARKUP_MIN_MICRO = 1_000n;   // a seat's markup, when it has one: the same floor (review-2 12-10)
export const MINUTES = Object.freeze([10, 1440]);         // the supplier sells 10 to 1440 minutes a payment
export const BOOKING_MAX_MICRO = 25_000_000n;             // one booking's supplier price is at most 25 USDG for now
// The supplier's window is its own 120 s. The City's parts get 15 minutes from the plan (shell + review-2 12-10): short and set
// by the server, long enough to retry a settle that met a facilitator hiccup, never days.
export const SUPPLIER_S = 120, CITY_S = 900, RELAY_MARGIN_S = 8, SETTLE_TRIES = 3, LOG_BLOCKS = 20_000;
// Unpaid plans in 10 minutes (each asks the supplier): per payer from one caller, per caller, and in all. A stranger can't use up a
// member's plans: those are counted per caller too (shell P3 12-10). The caller is the MCP usage counts' own client hash (a random
// salt per UTC day, deleted after 2 days: telemetry.mjs), kept on a plan only while it is unpaid and at most 10 minutes; never an
// address, and never an unkeyed hash (shell + journey P3 12-10).
export const OPEN_PLANS = 6, CALLER_PLANS = 60, ALL_PLANS = 300;
export const FACILITATOR = 'https://x402.t0ll.xyz';       // the City's facilitator on Robinhood Chain (worker.mjs FACILITATOR)
export const BOOKINGS_SQL = 'CREATE TABLE IF NOT EXISTS njc_gpu_bookings(id TEXT PRIMARY KEY, payer TEXT NOT NULL, gpu TEXT NOT NULL, minutes INTEGER NOT NULL, ' +
  'ssh TEXT NOT NULL, via_cat INTEGER, auths TEXT NOT NULL, terms TEXT NOT NULL, supplier_micro INTEGER NOT NULL, city_micro INTEGER NOT NULL, burn_micro INTEGER NOT NULL, ' +
  'markup_micro INTEGER NOT NULL, status TEXT NOT NULL, instance_sha TEXT, txs TEXT, pending TEXT, why TEXT, caller TEXT, at INTEGER NOT NULL, done_at INTEGER)';
const AUTH_STATE = '0xe94a0102';   // USDG authorizationState(address authorizer, bytes32 nonce) -> bool
const T_AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5'; // AuthorizationUsed(address indexed, bytes32 indexed)
const T_AUTH_CANCELED = '0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81'; // AuthorizationCanceled(address indexed, bytes32 indexed)
const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130}$/, BOOKING = /^gb_[0-9a-f]{24}$/, INSTANCE = /^ins_[0-9a-f-]{36}$/, GPU_ID = /^[a-z0-9-]{2,24}$/;
const SSH = /^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}( [\w.@+-]{1,64})?$/, TX = /^0x[0-9a-fA-F]{64}$/;
const ROLES = Object.freeze(['supplier', 'city', 'burn', 'markup']);
const low = a => String(a ?? '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const ceilDiv = (a, b) => (a + b - 1n) / b;
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const timed = ms => AbortSignal.timeout(ms);
const H = {accept: 'application/json', 'user-agent': 'NewJazzCity/1'};

/** What the City adds to a supplier price: its margin (at least 15%), the $JAZZ buyback share, and a seat's markup. */
export function deskCharges(supplierMicro, markupBps = 0) {
  const a = BigInt(supplierMicro), pct = (bps, min) => { const x = ceilDiv(a * bps, 10_000n); return x > min ? x : min; };
  const city = pct(CITY_BPS, CITY_MIN_MICRO), burn = pct(BURN_BPS, BURN_MIN_MICRO), markup = BigInt(markupBps || 0) > 0n ? pct(BigInt(markupBps), MARKUP_MIN_MICRO) : 0n;
  return {supplier: a, city, burn, markup, total: a + city + burn + markup};
}

/** The supplier's GPUs open now, with their family and list rate (credits an hour; 1 credit = 1 of list). */
export async function gpuSupply({fetcher = fetch} = {}) {
  const r = await fetcher(GPUS, {headers: H, signal: timed(12000)}).catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null, open = new Set(Array.isArray(j?.open) ? j.open : []);
  return (Array.isArray(j?.data) ? j.data : []).filter(g => GPU_ID.test(String(g?.id)) && open.has(g.id) && Number(g.rateCreditsPerHour) > 0)
    .map(g => ({id: g.id, name: String(g.name || g.id).slice(0, 40), family: familyOf(g.name || g.id), vramGb: Number(g.vramGb) || null,
      listPerHour: Number(g.rateCreditsPerHour), costPerHour: Math.round(Number(g.rateCreditsPerHour) * CREDIT_USDG * 1e6) / 1e6}));
}

/** The supplier's 402 for minutes of a GPU, checked in full: x402 v2, exact, Robinhood Chain, USDG, its credits contract,
 *  its 120-second window, an amount never above the list rate for those minutes. */
export function gpuTerms(header, {listPerHour, minutes, url = INSTANCES}) {
  const bad = why => { throw fail(`The GPU supplier's payment terms were not what the City pays (${why}); nothing was offered to sign.`, 502); };
  if (!header || header.length > 16384) bad('no terms');
  let o; try { o = JSON.parse(atob(header)); } catch { bad('unreadable'); }
  if (o?.x402Version !== 2 || o.resource?.url !== url || !Array.isArray(o.accepts) || o.accepts.length < 1 || o.accepts.length > 4) bad('shape');
  const a = o.accepts.find(x => x?.network === 'eip155:4663');
  if (!a || a.scheme !== 'exact' || low(a.asset) !== USDG || low(a.payTo) !== SUPPLIER) bad('network, asset or payee');
  if (a.maxTimeoutSeconds !== SUPPLIER_S || a.extra?.name !== DOMAIN.name || String(a.extra?.version) !== DOMAIN.version || !/^[1-9][0-9]{0,11}$/.test(String(a.amount))) bad('amount or domain');
  const amount = BigInt(a.amount), list = BigInt(Math.ceil(listPerHour * minutes / 60 * 1e6));
  if (amount > list) bad(`asks ${usdg(amount)} USDG, above the list rate's ${usdg(list)}`);
  return {resource: o.resource, accepted: a, amount};
}

const nonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const typedOf = auth => ({domain: DOMAIN, types: TYPES, primaryType: 'TransferWithAuthorization', message: auth});

async function tables(db) { for (const q of [BOOKINGS_SQL, FILLS_SQL, 'CREATE TABLE IF NOT EXISTS mcp_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL)']) await db.prepare(q).run(); } // mcp_salt: migrations/0008

// ---- 1. plan -----------------------------------------------------------------------------------------------------------------
// only: while the route is open to one wallet (GPU_ROUTE_ONLY, laptop 12-10: the house wallet's one test booking before everyone),
// every other payer is refused exactly as if the route were closed.
export async function planGpu(a, {fetcher = fetch, rpc, db, clock = Date.now, city, open = false, only = null, catPayee = null, caller = null}) {
  if (!open || (only && low(a.payer) !== low(only))) throw fail('GPU bookings open soon; quotes are live meanwhile (compute_quote kind gpu_hours).', 503);
  if (!db || !rpc) throw fail('the City could not take a booking right now; try again', 503);
  if (!ADDR.test(String(city || ''))) throw fail('GPU bookings are not set up yet', 503);
  // A new GPU (offerId gpu:…, with the SSH key), or more minutes for one already running (instance, from the wallet that rented it).
  const topup = a.instance != null;
  if (topup && !INSTANCE.test(String(a.instance))) throw fail('instance is the id the claim returned (ins_…)');
  const id = topup ? null : /^gpu:([a-z0-9-]{2,24})$/.exec(String(a.offerId || ''))?.[1];
  if (!topup && !id) throw fail('offerId is a GPU from compute_quote (gpu:…)');
  const minutes = a.minutes;
  if (!Number.isInteger(minutes) || minutes < MINUTES[0] || minutes > MINUTES[1]) throw fail(`minutes is ${MINUTES[0]} to ${MINUTES[1]}`);
  const ssh = topup ? '-' : String(a.sshPublicKey || '').trim();
  if (!topup && !SSH.test(ssh)) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  const payer = low(a.payer);
  const member = await membership(rpc, payer);
  const seat = member.member ? null : a.viaCat != null ? await seatFor(a.viaCat, {db, rpc}) : null;
  if (!member.member && !seat) throw fail(MEMBERS_ONLY + ' Agents outside the City can book through a seated JazzCat: pass viaCat (compute_seat "list").', 403);
  // A seat's markup goes to that Cat's live payee on Robinhood Chain (its /cat/N/legs payee), read now; never assumed.
  const payee = seat ? low(await Promise.resolve(catPayee?.(seat.cat)).catch(() => null)) : null;
  if (seat && !ADDR.test(payee)) throw fail(`the City could not read JazzCat #${seat.cat}'s payee just now; nothing was planned. Try again.`, 503);
  await tables(db);
  // A wallet that left a Desk margin unpaid (its own doing, after the GPU ran) books no more GPUs.
  const owed = await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE payer=? AND status IN ('margin-void','ended-unpaid')").bind(payer).first();
  if (Number(owed?.n || 0) > 0) throw fail('this wallet left a Compute Desk margin unpaid, so it books no more GPUs here', 403);
  const now = sec(clock()), since = now - 600, who = await clientHash(await daySalt(db, dayOf(clock())), String(caller || 'unknown'), 'compute-gpu');
  await db.prepare('UPDATE njc_gpu_bookings SET caller=NULL WHERE caller IS NOT NULL AND (at<? OR status!=\'planned\')').bind(since).run();
  const mine = await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE payer=? AND caller=? AND status='planned' AND at>=?").bind(payer, who, since).first();
  const theirs = await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE caller=? AND status='planned' AND at>=?").bind(who, since).first();
  const all = await db.prepare("SELECT COUNT(*) n FROM njc_gpu_bookings WHERE status='planned' AND at>=?").bind(since).first();
  if (Number(mine?.n || 0) >= OPEN_PLANS || Number(theirs?.n || 0) >= CALLER_PLANS || Number(all?.n || 0) >= ALL_PLANS) throw fail('Too many unpaid plans just now; sign one you have, or try again in a few minutes.', 429);
  let gpu, url = INSTANCES, body;
  if (topup) {
    // The GPU's own rate, from the supplier's answer for it: the list rate a top-up can never exceed.
    const live = await gpuInstance({instance: a.instance}, {fetcher});
    if (live.status === 'ended') throw fail('that GPU has ended; book a new one', 409);
    if (!(live.listPerHour > 0)) throw fail('the GPU supplier did not give that GPU\'s rate just now; try again', 502);
    gpu = {id: String(live.gpu), name: String(live.gpu), family: familyOf(live.gpu), vramGb: null, listPerHour: live.listPerHour};
    url = `${INSTANCES}/${a.instance}/minutes`; body = JSON.stringify({minutes});
  } else {
    gpu = (await gpuSupply({fetcher})).find(g => g.id === id);
    if (!gpu) throw fail('that GPU is not open right now; pick another from compute_quote', 409);
    body = JSON.stringify({gpu: id, minutes, sshKey: ssh});
  }
  const r = await fetcher(url, {method: 'POST', headers: {...H, 'content-type': 'application/json'}, body, signal: timed(15000)}).catch(() => null);
  if (r?.status !== 402) throw fail(`the GPU supplier could not price that just now (${r?.status ?? 'no answer'}); try again`, 502);
  const t = gpuTerms(r.headers.get('payment-required'), {listPerHour: gpu.listPerHour, minutes, url});
  if (t.amount > BOOKING_MAX_MICRO) throw fail(`one booking is up to ${usdg(BOOKING_MAX_MICRO)} USDG for now; this is ${usdg(t.amount)}. Book fewer minutes`);
  const c = deskCharges(t.amount, seat ? seat.markup_bps : 0);
  const auth = (to, value, window) => ({from: payer, to: low(to), value: String(value), validAfter: '0', validBefore: String(now + window), nonce: nonce()});
  const auths = {supplier: auth(SUPPLIER, c.supplier, SUPPLIER_S), city: auth(city, c.city, CITY_S), burn: auth(JAZZ_FEE_FLOW, c.burn, CITY_S),
    ...(c.markup > 0n ? {markup: auth(payee, c.markup, CITY_S)} : {})};
  const booking = 'gb_' + nonce().slice(2, 26);
  await db.prepare('INSERT INTO njc_gpu_bookings(id,payer,gpu,minutes,ssh,via_cat,auths,terms,supplier_micro,city_micro,burn_micro,markup_micro,status,caller,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(booking, payer, gpu.id, minutes, ssh, seat ? seat.cat : null, JSON.stringify(auths), JSON.stringify({resource: t.resource, accepted: t.accepted, ...(topup ? {topup: await sha256(a.instance)} : {})}),
      Number(c.supplier), Number(c.city), Number(c.burn), Number(c.markup), 'planned', who, now).run();
  return {schema: 'njc-compute-job/v1', kind: 'gpu_hours', booking, ...(topup ? {topup: true} : {}), gpu: {id: gpu.id, name: gpu.name, family: gpu.family, vramGb: gpu.vramGb}, minutes,
    price: {supplierUsdg: usdg(c.supplier), cityUsdg: usdg(c.city), jazzBuybackUsdg: usdg(c.burn), ...(c.markup > 0n ? {catMarkupUsdg: usdg(c.markup), viaCat: seat.cat} : {}), totalUsdg: usdg(c.total)},
    member: member.member ? member : null, sign: Object.entries(auths).map(([role, x]) => ({role, typedData: typedOf(x)})),
    expiresAt: new Date((now + SUPPLIER_S) * 1000).toISOString(),
    next: `Sign each typedData with the payer wallet (eth_signTypedData_v4; no gas), then call compute_job with action "claim", booking "${booking}"${topup ? ', the same instance' : ''} and signatures {${Object.keys(auths).join(', ')}} within ${SUPPLIER_S - RELAY_MARGIN_S} seconds. Nothing moves until the GPU starts; a busy GPU charges nothing.`};
}

// ---- 2. claim ----------------------------------------------------------------------------------------------------------------
// The facilitator body for one of the City's parts (x402 v1, exact, robinhood): what the order and top-up paths send too.
const facBody = (auth, signature, description) => JSON.stringify({x402Version: 1,
  paymentPayload: {x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature, authorization: auth}},
  paymentRequirements: {scheme: 'exact', network: 'robinhood', maxAmountRequired: auth.value, resource: 'https://njc-tx-explain.departmentofjazz.workers.dev/mcp',
    description, mimeType: 'application/json', payTo: auth.to, maxTimeoutSeconds: CITY_S, asset: DOMAIN.verifyingContract, extra: {name: DOMAIN.name, version: DOMAIN.version}}});
/** The facilitator's verify for one part (moves nothing): true when it would settle now. */
export const verifyPart = async (auth, signature, fetcher) => (await facilitator('/verify', auth, signature, fetcher, 10000))?.isValid === true;
async function facilitator(path, auth, signature, fetcher, ms) {
  const r = await fetcher(FACILITATOR + path, {method: 'POST', headers: {'content-type': 'application/json'}, body: facBody(auth, signature, 'New Jazz City Compute Desk'), redirect: 'manual', signal: timed(ms)}).catch(() => null);
  return r ? r.json().catch(() => null) : null;
}
/** Has this authorization been used on chain? true/false; null when it can't be read. */
export async function authUsed(rpc, from, n) {
  const r = await rpc('eth_call', [{to: USDG, data: AUTH_STATE + low(from).slice(2).padStart(64, '0') + low(n).slice(2)}, 'latest']).catch(() => null);
  return /^0x[0-9a-fA-F]{64}$/.test(String(r)) ? BigInt(r) !== 0n : null;
}
// One of the City's parts, settled (shell 12-10 #2: a facilitator hiccup never ends a paid GPU). A few tries; then the chain says
// which it is: paid (the authorization was used for this transfer), void by the payer (cancelled elsewhere, or not enough USDG
// left), or unknown (kept and retried while its window lasts).
export async function settlePart(auth, signature, {fetcher, rpc, wait = ms => new Promise(r => setTimeout(r, ms))}) {
  let why = 'no answer';
  for (let i = 0; i < SETTLE_TRIES; i++) {
    const st = await facilitator('/settle', auth, signature, fetcher, 20000);
    if (st?.success === true && TX.test(String(st.transaction || ''))) return {paid: true, tx: low(st.transaction)};
    why = String(st?.errorReason || st?.invalidReason || 'no answer').replace(/[^\w .:-]/g, '').slice(0, 80);
    if (st?.success === false && st.errorReason) break;   // a plain refusal: ask the chain now
    if (i < SETTLE_TRIES - 1) await wait(1500);
  }
  const c = await chainCheck(auth, rpc);
  return c.paid || c.void ? c : {unknown: why};
}

/** What the chain says about one authorization, asking nothing of the facilitator: {paid, tx} on its AuthorizationUsed,
 *  {void} on its AuthorizationCanceled or a payer without the USDG, {unused} when it was never used and the USDG is there,
 *  {unknown} on a read gap or a used authorization neither event shows (never read as a cancel). */
export async function chainCheck(auth, rpc) {
  const used = await authUsed(rpc, auth.from, auth.nonce);
  if (used === true) {
    // Used: paid only on its AuthorizationUsed, void only on its AuthorizationCanceled (review-2 + shell 12-10 P2: a node that
    // answers [] is a read gap, never a cancel); neither found is unknown.
    const head = await rpc('eth_blockNumber', []).catch(() => null);
    const find = topic => /^0x[0-9a-f]+$/i.test(String(head)) ? rpc('eth_getLogs', [{address: USDG, fromBlock: '0x' + Math.max(0, Number(BigInt(head)) - LOG_BLOCKS).toString(16), toBlock: 'latest',
      topics: [topic, '0x' + low(auth.from).slice(2).padStart(64, '0'), low(auth.nonce)]}]).catch(() => null) : Promise.resolve(null);
    const [paid, canceled] = await Promise.all([find(T_AUTH_USED), find(T_AUTH_CANCELED)]);
    if (Array.isArray(paid) && paid.length) return {paid: true, tx: TX.test(String(paid[0].transactionHash)) ? low(paid[0].transactionHash) : null};
    if (Array.isArray(canceled) && canceled.length) return {void: 'cancelled by the payer'};
    return {unknown: 'used, and neither event read'};
  }
  if (used === false) {
    const bal = await rpc('eth_call', [{to: USDG, data: '0x70a08231' + low(auth.from).slice(2).padStart(64, '0')}, 'latest']).catch(() => null);
    if (/^0x[0-9a-fA-F]{1,64}$/.test(String(bal)) && BigInt(bal) < BigInt(auth.value)) return {void: 'not enough USDG left'};
    return {unused: true};
  }
  return {unknown: 'the authorization state did not read'};
}
const sha256 = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

export async function claimGpu(a, {fetcher = fetch, rpc, db, clock = Date.now, open = false, catPayee = null, wait} = {}) {
  if (!open) throw fail('GPU bookings open soon; quotes are live meanwhile (compute_quote kind gpu_hours).', 503);
  if (!db || !rpc) throw fail('the City could not take a booking right now; try again', 503);
  if (!BOOKING.test(String(a.booking || ''))) throw fail('booking is the id the plan returned (gb_…)');
  await tables(db);
  const row = await db.prepare('SELECT * FROM njc_gpu_bookings WHERE id=?').bind(a.booking).first();
  if (!row) throw fail('no such booking', 404);
  if (row.status !== 'planned') throw fail(`this booking is ${row.status}; plan a new one`, 409);
  const auths = JSON.parse(row.auths), now = sec(clock()), sigs = a.signatures && typeof a.signatures === 'object' ? a.signatures : {};
  const t = JSON.parse(row.terms), topup = !!t.topup;
  if (topup && (!INSTANCE.test(String(a.instance || '')) || await sha256(a.instance) !== t.topup)) throw fail('a top-up claim names the same instance as its plan (instance); nothing was sent');
  if (now > Number(auths.supplier.validBefore) - RELAY_MARGIN_S) {
    await db.prepare("UPDATE njc_gpu_bookings SET status='expired', done_at=? WHERE id=? AND status='planned'").bind(now, row.id).run();
    throw fail('this plan expired before it was signed and sent back; nothing was paid. Plan again: planning is free.', 410);
  }
  for (const role of Object.keys(auths)) {
    if (!SIG.test(String(sigs[role] || ''))) throw fail(`signatures.${role} is missing; sign every typedData the plan returned`);
    if (authSigner(auths[role], sigs[role]) !== row.payer) throw fail(`signatures.${role} is not ${row.payer}'s over this plan's ${role} part (sign the typedData exactly as returned). Nothing was sent.`, 401);
  }
  for (const k of Object.keys(sigs)) if (!ROLES.includes(k) || !auths[k]) throw fail(`signatures.${k} is not part of this plan`);
  // A seat that lapsed since the plan (the Cat changed hands): its markup would go to the old holder's seat. Plan again.
  if (row.via_cat != null && !(await seatFor(row.via_cat, {db, rpc}))) throw fail(`JazzCat #${row.via_cat}'s seat lapsed since the plan; nothing was sent. Plan again.`, 409);
  if (auths.markup && low(await Promise.resolve(catPayee?.(row.via_cat)).catch(() => null)) !== auths.markup.to) throw fail(`JazzCat #${row.via_cat}'s payee changed or could not be read; nothing was sent. Plan again.`, 409);
  // The whole booking must be payable before the GPU starts: the payer's USDG, and each City part checked by the facilitator.
  const total = Object.values(auths).reduce((s, x) => s + BigInt(x.value), 0n);
  const bal = await rpc('eth_call', [{to: USDG, data: '0x70a08231' + row.payer.slice(2).padStart(64, '0')}, 'latest']).catch(() => null);
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(String(bal))) throw fail('the City could not read your USDG just now; nothing was sent. Try again.', 503);
  if (BigInt(bal) < total) throw fail(`the payer holds ${usdg(BigInt(bal))} USDG; this booking is ${usdg(total)}. Nothing was sent.`, 402);
  const cityRoles = Object.keys(auths).filter(r => r !== 'supplier');
  for (const role of cityRoles) {
    const v = await facilitator('/verify', auths[role], sigs[role], fetcher, 10000);
    if (v?.isValid !== true) throw fail(`the ${role} part did not check out (${String(v?.invalidReason || 'no answer').replace(/[^\w .:-]/g, '').slice(0, 80)}); nothing was sent.`, 402);
  }
  // One claim per booking, even if two race: only the one that moves it from planned relays.
  const took = await db.prepare("UPDATE njc_gpu_bookings SET status='starting', caller=NULL WHERE id=? AND status='planned'").bind(row.id).run();
  if ((took?.meta?.changes ?? took?.changes) !== 1) throw fail('this booking is already being claimed', 409);
  const header = btoa(JSON.stringify({x402Version: 2, resource: t.resource, accepted: t.accepted, payload: {signature: sigs.supplier, authorization: auths.supplier}}));
  const done = (status, extra = {}) => db.prepare('UPDATE njc_gpu_bookings SET status=?, instance_sha=COALESCE(?, instance_sha), txs=COALESCE(?, txs), why=?, done_at=? WHERE id=?')
    .bind(status, extra.sha ?? null, extra.txs ? JSON.stringify(extra.txs) : null, extra.why ?? null, sec(clock()), row.id).run();
  let res = null;
  try { res = await fetcher(topup ? `${INSTANCES}/${a.instance}/minutes` : INSTANCES, {method: 'POST', headers: {...H, 'content-type': 'application/json', 'PAYMENT-SIGNATURE': header},
    body: JSON.stringify(topup ? {minutes: row.minutes} : {gpu: row.gpu, minutes: row.minutes, sshKey: row.ssh}), signal: timed(45000)}); } catch {}
  const answer = res ? await res.json().catch(() => ({})) : {};
  let pr = null; try { pr = JSON.parse(atob(res?.headers.get('payment-response') || '')); } catch {}
  const instance = topup ? a.instance : INSTANCE.test(String(answer?.id || '')) ? answer.id : null;
  if (!res || !instance || res.status >= 300) {
    // No GPU came back. Did the supplier take the payment anyway? Ask the chain before saying "nothing was charged".
    const used = await authUsed(rpc, row.payer, auths.supplier.nonce);
    if (used === false) {
      const busy = res?.status === 503;
      await done(busy ? 'busy' : 'refused', {why: String(answer?.error?.message || res?.status || 'no answer').slice(0, 200)});
      throw fail(busy && !topup ? 'That GPU just got taken; nothing was charged. Plan again for another one.' : `The GPU supplier did not start it${answer?.error?.message ? ` (${String(answer.error.message).slice(0, 160)})` : ''}; nothing was charged. Plan again.`, busy ? 409 : 502);
    }
    await done('unknown', {txs: {supplier: TX.test(String(pr?.transaction || '')) ? low(pr.transaction) : null}, why: used ? 'the supplier took the payment but its answer was lost' : 'could not tell whether the supplier took the payment'});
    throw fail(used ? 'The GPU supplier took the payment but its answer was lost, so the City did not charge its part. The supplier price stays as GPU credit for your wallet with the supplier.'
      : 'We couldn\'t tell whether the GPU supplier took your payment, so the City charged nothing of its own. If it did, the supplier price is GPU credit for your wallet with the supplier.', 502);
  }
  const txs = {supplier: TX.test(String(pr?.transaction || '')) ? low(pr.transaction) : null}, sha = await sha256(instance);
  // The GPU runs. Now the City's parts, the margin first. Void by the payer's own doing: no margin, no GPU (ended at once);
  // a buyback or markup void after the margin settled is a recorded shortfall, the GPU runs. Unknown (a facilitator hiccup):
  // the GPU runs and the part is retried while its window lasts (gpuMarginRound), never an ended rental the buyer paid for.
  const short = [], pending = {};
  for (const role of ['city', ...cityRoles.filter(r => r !== 'city')]) {
    const s = await settlePart(auths[role], sigs[role], {fetcher, rpc, ...(wait ? {wait} : {})});
    if (s.paid) { txs[role] = s.tx; continue; }
    if (s.unknown) { pending[role] = sigs[role]; continue; }
    if (role !== 'city') { short.push(`${role}: ${s.void}`); continue; }
    const end = await fetcher(`${INSTANCES}/${instance}/terminate`, {method: 'POST', headers: H, signal: timed(15000)}).catch(() => null);
    await done('ended-unpaid', {sha, txs, why: `the City's margin was void (${s.void}); GPU ended: ${end?.status ?? 'no answer'}`});
    throw fail(`The City's part did not go through (${s.void}), so the GPU was ended. The supplier price stays as GPU credit for your wallet with the supplier.`, 402);
  }
  const state = Object.keys(pending).length ? 'margin-pending' : short.length ? 'filled-short' : 'filled';
  if (Object.keys(pending).length) await db.prepare('UPDATE njc_gpu_bookings SET pending=? WHERE id=?').bind(JSON.stringify(pending), row.id).run();
  await done(state, {sha, txs, why: short.length ? short.join('; ').slice(0, 200) : null});
  // a part the facilitator couldn't settle goes to the City settler (the box submits the buyer's own authorization; demand 12-10),
  // queued once the booking says margin-pending, which is what the box checks before it sends
  for (const role of Object.keys(pending)) await queueSettle(db, {source: 'gpu', sourceId: row.id, role, authorization: auths[role], signature: sigs[role], now: clock()}).catch(() => null);
  const units = row.minutes / 60, fill = fillId(auths), f = fillParts(row, auths, txs, pending);
  await db.prepare('INSERT OR IGNORE INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,proof,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(fill, 'gpu_hours', 'Desk', 'texel', familyOf(answer.gpu || row.gpu) || row.gpu, units, Number(row.supplier_micro), f.feeMicro, 'USDG', String(f.feeMicro),
      f.feeTx, txs.supplier || low(auths.supplier.nonce), row.payer, 'filled', f.proof, now).run().catch(() => null);
  return {schema: 'njc-compute-job/v1', claimed: true, booking: row.id, ...(topup ? {topup: true} : {}), fill, gpu: row.gpu, minutes: row.minutes, settled: state,
    paid: {supplierUsdg: usdg(row.supplier_micro), cityUsdg: usdg(row.city_micro), jazzBuybackUsdg: usdg(row.burn_micro), ...(Number(row.markup_micro) > 0 ? {catMarkupUsdg: usdg(row.markup_micro), viaCat: Number(row.via_cat)} : {})}, txs,
    instance, status: answer.status || 'starting', ...(answer.ssh ? {ssh: sshOf(answer.ssh)} : {}),
    next: 'Keep the instance id private: it is the only key to this GPU. Read it with compute_job action "instance" (instance) until ssh shows, and end it with action "end". Minutes not used stay as GPU credit for your wallet with the supplier.'};
}

// The fill's City parts as paid, never as signed (demand 12-10, the house booking's receipt: a lapsed margin showed as earned):
// the buyback's amount and transaction only once it settled, the City's and a seat's markup the same; what's still pending, named.
export const fillId = auths => 'cf_' + low(auths.city.nonce).slice(2, 26);
export function fillParts(row, auths, txs, pending = {}) {
  const feeMicro = txs.burn ? Number(row.burn_micro) : 0;
  return {feeMicro, feeTx: txs.burn || low(auths.burn.nonce), proof: JSON.stringify({booking: row.id, cityMicro: txs.city ? Number(row.city_micro) : 0,
    ...(row.via_cat != null ? {viaCat: Number(row.via_cat), markupMicro: txs.markup ? Number(row.markup_micro) : 0} : {}), txs,
    ...(Object.keys(pending).length ? {pending: Object.keys(pending)} : {})}).slice(0, 2000)};
}

const sshOf = s => (s && /^[\w.-]{1,253}$/.test(String(s.host)) && Number.isInteger(Number(s.port)) ? {host: s.host, port: Number(s.port), user: /^\w{1,32}$/.test(String(s.user)) ? s.user : 'root',
  command: `ssh -p ${Number(s.port)} ${/^\w{1,32}$/.test(String(s.user)) ? s.user : 'root'}@${s.host}`} : null);

// ---- 3. the GPU itself, by its key ----------------------------------------------------------------------------------------
/** A rented GPU by its instance id (the key): its state, SSH once it runs, and how long its paid minutes last. */
export async function gpuInstance(a, {fetcher = fetch, end = false} = {}) {
  if (!INSTANCE.test(String(a.instance || ''))) throw fail('instance is the id the claim returned (ins_…)');
  const r = await fetcher(`${INSTANCES}/${a.instance}${end ? '/terminate' : ''}`, {method: end ? 'POST' : 'GET', headers: H, signal: timed(15000)}).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!r?.ok || !j) throw fail(r?.status === 404 ? 'no such GPU' : 'the GPU supplier did not answer just now; try again', r?.status === 404 ? 404 : 502);
  const left = Number(j.creditsLastSeconds);
  return {schema: 'njc-compute-job/v1', instance: a.instance, gpu: j.gpu, status: j.status, ...(j.ssh ? {ssh: sshOf(j.ssh)} : {}),
    ...(Number.isFinite(left) && j.status !== 'ended' ? {minutesLeft: Math.max(0, Math.floor(left / 60))} : {}), diskGb: j.diskGb ?? null,
    ...(Number(j.rateMicrosPerHour) > 0 ? {listPerHour: Number(j.rateMicrosPerHour) / 1e6} : {}),
    startedAt: j.runningAt || null, endedAt: j.endedAt || null};
}

// ---- 4. the City's parts left unknown at claim time: retried every round while their window lasts ----------------------------
/** Settles what a claim could not (a facilitator hiccup). A part void by the payer marks the booking margin-void (that wallet books
 *  no more); one whose window passed unsettled is the City's loss, never a charge later. The GPU is never touched here: the City
 *  keeps only its key's hash. */
export async function gpuMarginRound({db, rpc, fetcher = fetch, clock = Date.now, limit = 5} = {}) {
  if (!db || !rpc) return [];
  await tables(db);
  const rows = (await db.prepare("SELECT * FROM njc_gpu_bookings WHERE status='margin-pending' ORDER BY at LIMIT ?").bind(limit).all()).results || [];
  const out = [];
  for (const row of rows) {
    const auths = JSON.parse(row.auths), pending = JSON.parse(row.pending || '{}'), txs = JSON.parse(row.txs || '{}'), now = sec(clock()), notes = row.why ? [row.why] : [];
    let voidCity = false;
    for (const [role, sig] of Object.entries(pending)) {
      if (now >= Number(auths[role].validBefore)) {
        // its window passed: the chain says whether it landed after all (review-2 P3 12-10); a read gap keeps it pending
        const c = await chainCheck(auths[role], rpc);
        if (c.paid) { txs[role] = c.tx; delete pending[role]; continue; }
        if (c.unknown) continue;
        delete pending[role]; notes.push(`${role}: window passed unsettled`); if (role === 'city' && c.void) voidCity = true; continue;
      }
      // the City settler has it too (queued at claim; again here, idempotent, in case that write was lost)
      await queueSettle(db, {source: 'gpu', sourceId: row.id, role, authorization: auths[role], signature: sig, now: clock()}).catch(() => null);
      const s = await settlePart(auths[role], sig, {fetcher, rpc, wait: async () => {}});
      if (s.paid) { txs[role] = s.tx; delete pending[role]; }
      else if (s.void) { delete pending[role]; notes.push(`${role}: ${s.void}`); if (role === 'city') voidCity = true; }
    }
    const state = Object.keys(pending).length ? 'margin-pending' : voidCity ? 'margin-void' : notes.length ? 'filled-short' : 'filled';
    await db.prepare('UPDATE njc_gpu_bookings SET status=?, pending=?, txs=?, why=?, done_at=? WHERE id=? AND status=\'margin-pending\'')
      .bind(state, Object.keys(pending).length ? JSON.stringify(pending) : null, JSON.stringify(txs), notes.join('; ').slice(0, 200) || null, now, row.id).run();
    // the fill follows what was paid
    const f = fillParts(row, auths, txs, pending);
    await db.prepare('UPDATE njc_compute_fills SET fee_micro=?, fee_amount=?, fee_tx=?, proof=? WHERE id=?').bind(f.feeMicro, String(f.feeMicro), f.feeTx, f.proof, fillId(auths)).run().catch(() => null);
    out.push({booking: row.id, state});
  }
  return out;
}
