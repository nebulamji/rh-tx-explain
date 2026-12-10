// Book compute through the exchange (KB 12-04, the $JAZZ compute layer; 12-10: rebuilt on supply the City can settle with).
//   - GPUs by the minute (compute-gpu.mjs): prepaid from the buyer's own wallet over x402 in USDG on Robinhood Chain: the
//     supplier's price, the City's margin (at least 15%), 0.5% to the $JAZZ buyback, and a seated Cat's markup.
//   - Akash (compute-akash.mjs; closed until AKASH_ROUTE is on): the buyer signs every part; the box deploys, takes a bid at or
//     under the cap, and only then settles and leases. No bid, no charge.
// Latens is a competitor the City keeps out (KB 12-10): its offers are refused. The City never holds a key; a fee transaction
// or a booking counts for one fill only.
import {planGpu, claimGpu, gpuInstance} from './compute-gpu.mjs';
import {planAkash, claimAkash, akashStatus} from './compute-akash.mjs';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ADDR = /^0x[0-9a-fA-F]{40}$/, AKASH_OFFER = /^akash:([A-Z0-9 ]{2,14})$/, FILL_ID = /^cf_[0-9a-f]{24}$/;
const low = a => String(a).toLowerCase();
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);

export const FILLS_SQL = 'CREATE TABLE IF NOT EXISTS njc_compute_fills(id TEXT PRIMARY KEY, kind TEXT NOT NULL, venue TEXT NOT NULL, provider TEXT, what TEXT, ' +
  'units REAL, price_micro INTEGER NOT NULL, fee_micro INTEGER NOT NULL, fee_asset TEXT NOT NULL, fee_amount TEXT NOT NULL, fee_tx TEXT NOT NULL UNIQUE, ' +
  'pay_tx TEXT NOT NULL, buyer TEXT NOT NULL, status TEXT NOT NULL, proof TEXT, at INTEGER NOT NULL)';

export const COMPUTE_JOB_TOOL = {name: 'compute_job', title: 'Compute Desk: book a GPU (JazzCat holders, $JAZZ stakers, or through a seated Cat)',
  description: 'Book a whole NVIDIA GPU with SSH, by the minute, from compute_quote\'s gpu:… offers. Prepaid from your own wallet in USDG on Robinhood Chain, with signatures only (no gas): the supplier\'s price, the City\'s ' +
    'margin (at least 15%), 0.5% that buys back and burns $JAZZ, and a seated Cat\'s markup when you book through one. ' +
    'For JazzCat holders, JazzCat wallets and 1,000,000 $JAZZ stakers; anyone else books through a seated JazzCat (viaCat, compute_seat "list"). ' +
    'action "plan" (offerId gpu:…, minutes 10 to 1440, sshPublicKey, payer): the price and the typedData to sign. "claim" (booking, signatures): the GPU starts, then the payments settle; a busy GPU charges nothing. ' +
    '"instance" (instance): its state, minutes left and the SSH address once it runs. "plan" with instance and minutes, then "claim": more minutes, from the wallet that rented it. "end" (instance): ends it. The instance id is the only key to the GPU: keep it private. ' +
    'Akash offers (akash:…, by the hour, 1 to 24): "plan" (offerId, hours, sshPublicKey, payer) then "claim" (booking, signatures); the City then finds the GPU at or under the plan\'s cap and only then settles your payment and starts it: no GPU, no charge. "status" (booking, payer) reads an Akash booking, or (fill, payer) a delivered reservation.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['plan', 'claim', 'instance', 'end', 'status']},
    offerId: {type: 'string', description: 'an offer id from compute_quote: gpu:… (a GPU by the minute) or akash:… (Akash, when open)'},
    minutes: {type: 'integer', minimum: 10, maximum: 1440, description: 'gpu:… offers: how many minutes to prepay (10 to 1440)'},
    booking: {type: 'string', description: 'claim / status: the booking id the plan returned (gb_… for gpu:…, ak_… for akash:…)'},
    signatures: {type: 'object', additionalProperties: {type: 'string'}, description: 'claim: {role: signature} for every typedData the plan returned (gpu:… supplier, city, burn; akash:… city, burn; and markup when through a Cat)'},
    instance: {type: 'string', description: 'instance / end: the instance id the claim returned (ins_…); plan + claim with it (and minutes) add minutes to that GPU'},
    fill: {type: 'string', description: 'status: a delivered reservation\'s fill id (cf_…, from compute_reserve "deliver")'},
    viaCat: {type: 'integer', description: 'not a member? book through a seated JazzCat (compute_seat "list"): its markup goes to the Cat'},
    hours: {type: 'integer', minimum: 1, maximum: 24, description: 'akash:… offers: hours (1 to 24)'},
    sshPublicKey: {type: 'string', description: 'the public SSH key that will log in to the GPU'},
    payer: {type: 'string', description: 'the Robinhood Chain wallet that pays'}}}};

// Sum of `token` moved from `from` to `to` in a receipt's logs.
export function moved(rc, token, from, to) {
  return (rc?.logs || []).filter(l => low(l.address) === low(token) && l.topics?.[0] === TRANSFER && l.topics.length === 3 &&
    low('0x' + l.topics[1].slice(26)) === low(from) && (to == null || low('0x' + l.topics[2].slice(26)) === low(to)))
    .reduce((s, l) => s + BigInt(l.data), 0n);
}

export async function computeJob(a = {}, {fetcher = fetch, rpc, db, clock = Date.now, city = null, akashOpen = false, gpuOpen = false, gpuOnly = null, catPayee = null, wait, caller = null} = {}) {
  if (a.action === 'status') return fillStatus(a, db);
  // GPUs by the minute (compute-gpu.mjs, KB 12-10): plan, claim, and the GPU itself by its key.
  if (a.action === 'instance' || a.action === 'end') return gpuInstance(a, {fetcher, end: a.action === 'end'});
  if (a.action === 'plan' && (/^gpu:/.test(String(a.offerId || '')) || a.instance != null)) return planGpu(a, {fetcher, rpc, db, clock, city, open: gpuOpen, only: gpuOnly, catPayee, caller});
  if (a.action === 'claim' && /^gb_/.test(String(a.booking ?? ''))) return claimGpu(a, {fetcher, rpc, db, clock, open: gpuOpen, catPayee, wait});
  // Akash (compute-akash.mjs, KB 12-10 step 9): the buyer signs, the box finds the GPU and only then settles.
  if (a.action === 'plan' && AKASH_OFFER.test(String(a.offerId || ''))) return planAkash(a, {fetcher, rpc, db, clock, city, open: akashOpen, catPayee, caller});
  if (a.action === 'claim' && /^ak_/.test(String(a.booking ?? ''))) return claimAkash(a, {fetcher, rpc, db, clock, open: akashOpen, catPayee});
  if (a.action === 'status' && a.booking != null) return akashStatus(a, {db});
  if (a.action === 'claim' && a.booking != null) throw fail('booking is the id a plan returned (gb_… or ak_…)');
  // Latens is a competitor the City keeps out (KB 12-10): its offers are no longer booked.
  if (/^vast:/.test(String(a.offerId || ''))) throw fail('That venue is closed on the Compute Desk. Book a gpu:… offer from compute_quote.', 410);
  throw fail('action is plan, claim, instance, end or status; offerId is a gpu:… or akash:… offer from compute_quote');
}

// A fill's progress, for the wallet that paid: paid (waiting for the City), renting, filled (SSH ready), refund-due, ended.
async function fillStatus(a, db) {
  if (!FILL_ID.test(String(a.fill || '')) || !ADDR.test(String(a.payer || ''))) throw fail('status needs fill (cf_…) and payer');
  if (!db) throw fail('the City could not read fills right now; try again', 503);
  await db.prepare(FILLS_SQL).run();
  const r = await db.prepare('SELECT id,venue,what,units,price_micro,buyer,status,proof,at FROM njc_compute_fills WHERE id=?').bind(a.fill).first();
  if (!r || r.buyer !== low(a.payer)) throw fail('no such fill for this payer', 404);
  let p = {}; try { p = JSON.parse(r.proof || '{}'); } catch {}
  const res = p.result || {};
  return {schema: 'njc-compute-job/v1', fill: r.id, venue: r.venue, gpu: r.what, hours: r.units, paidUsdg: usdg(r.price_micro), status: r.status,
    ...(r.status === 'filled' && res.ssh ? {ssh: {host: res.ssh.host, port: res.ssh.port, user: res.user || 'root', command: `ssh -p ${res.ssh.port} ${res.user || 'root'}@${res.ssh.host}`}, endsAt: res.endsAt} : {}),
    ...(r.status === 'refund-due' ? {note: 'No GPU was rented at the price you paid; the City refunds the payment to the payer wallet.'} : {}),
  };
}

// Recorded fills, newest first: the ground truth the compute index is priced from.
export async function computeFills(db, {limit = 50} = {}) {
  await db.prepare(FILLS_SQL).run();
  const rows = (await db.prepare("SELECT id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,status,at FROM njc_compute_fills ORDER BY at DESC LIMIT ?").bind(Math.min(200, Math.max(1, limit))).all()).results || [];
  return {schema: 'njc-compute-fills/v1', fills: rows.map(r => ({...r, priceUsdg: usdg(r.price_micro), feeUsdg: usdg(r.fee_micro), at: new Date(r.at * 1000).toISOString()}))};
}
