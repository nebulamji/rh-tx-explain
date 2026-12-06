// Book a compute result through the exchange (KB 12-04, the $JAZZ compute layer). v1: GPU hours on Latens (Vast.ai offers,
// the only ones Latens checks out). The buyer pays Latens directly, exactly what Latens quotes, and pays the exchange fee in
// the same go: USDG to JazzFeeFlow (which buys back and burns $JAZZ), or $JAZZ burned from the buyer's own wallet with
// JAZZ.burn (a real supply burn; $JAZZ has no permit, so it's a transaction the buyer sends). The City checks both on chain
// before it asks Latens for access, records the fill (venue, GPU, hours, price, fee, transactions) for the compute index,
// and never holds a key or the money. A fee transaction counts for one fill only.
import {claimBurn, releaseBurn, burnUse} from './burn-claims.mjs';
import {jazzForFee, jazzTrades, familyOf, membership, memberBurnMicro, akashGpus, MEMBERS_ONLY, JAZZ, JAZZ_FEE_FLOW, JAZZ_BUFFER_BPS} from './compute-exchange.mjs';
import {seatFor, outsiderCharges} from './compute-seat.mjs';

const EXECUTE = 'https://latens.trade/api/v1/agent/execute';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const AKASH_MAX_BOOKING_MICRO = 25_000_000n; // matches the box runner's AKASH_MAX_RENTAL_USD
const ADDR = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/, AKASH_OFFER = /^akash:([A-Z0-9 ]{2,12})$/, FILL_ID = /^cf_[0-9a-f]{24}$/;
const low = a => String(a).toLowerCase();
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const transfer = (from, to, amount, token) => ({chainId: 4663, from, to: token, value: '0', data: '0xa9059cbb' + low(to).slice(2).padStart(64, '0') + word(amount)});
const burn = (from, amount) => ({chainId: 4663, from, to: JAZZ, value: '0', data: '0x42966c68' + word(amount)}); // burn(uint256)

export const FILLS_SQL = 'CREATE TABLE IF NOT EXISTS njc_compute_fills(id TEXT PRIMARY KEY, kind TEXT NOT NULL, venue TEXT NOT NULL, provider TEXT, what TEXT, ' +
  'units REAL, price_micro INTEGER NOT NULL, fee_micro INTEGER NOT NULL, fee_asset TEXT NOT NULL, fee_amount TEXT NOT NULL, fee_tx TEXT NOT NULL UNIQUE, ' +
  'pay_tx TEXT NOT NULL, buyer TEXT NOT NULL, status TEXT NOT NULL, proof TEXT, at INTEGER NOT NULL)';

export const COMPUTE_JOB_TOOL = {name: 'compute_job', title: 'Compute Desk: book GPU hours at cost (members)',
  description: 'The Compute Desk is for JazzCat holders and $JAZZ stakers (1,000,000 staked): compute at cost. GPU hours on Latens (a Vast offer: you pay Latens) or on Akash (an akash:… offer: you pay the City Akash\'s live price and the City rents the GPU for you). action "plan": the price and two steps to send from your wallet: the payment, then a small $JAZZ burn (0.5% of the price, at least 0.005 USDG). action "claim": after both are on chain, the City checks them and gets your GPU. action "status": a fill\'s progress and, once ready, the SSH host and port (pass fill and payer). The City never holds your SSH key.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['plan', 'claim', 'status']},
    offerId: {type: 'string', description: 'an offer id from compute_quote: vast:… (Latens) or akash:… (Akash)'},
    fill: {type: 'string', description: 'status: the fill id a claim returned (cf_…)'},
    viaCat: {type: 'integer', description: 'not a member? book through a seated JazzCat (compute_seat "list"): you pay its markup to the Cat and 0.5% that buys back $JAZZ'},
    markupTx: {type: 'string', description: 'claim through a Cat: the transaction that paid its markup (if not the same as feeTx)'},
    hours: {type: 'integer', minimum: 1, maximum: 168},
    sshPublicKey: {type: 'string', description: 'the public SSH key that will log in to the GPU'},
    payer: {type: 'string', description: 'the Robinhood Chain wallet that pays'},
    gpu: {type: 'string', description: 'claim: the GPU the plan named (recorded with the fill for the compute index)'},
    quoteId: {type: 'string'}, paymentTx: {type: 'string'}, feeTx: {type: 'string'}}}};

function specOf(a) {
  if (!/^vast:[a-z_]+:\d+$/.test(String(a.offerId || '')) && !AKASH_OFFER.test(String(a.offerId || ''))) throw fail('offerId is an offer id from compute_quote (vast:… or akash:…)');
  if (!Number.isInteger(a.hours) || a.hours < 1 || a.hours > 168) throw fail('hours is 1 to 168');
  if (!/^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}/.test(String(a.sshPublicKey || ''))) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  return {walletAddress: a.payer, offerId: a.offerId, durationHours: a.hours, paymentAsset: 'USDG', sshPublicKey: a.sshPublicKey};
}
const latens = (spec, fetcher, payment) => fetcher(EXECUTE, {method: 'POST', signal: AbortSignal.timeout(30000),
  headers: {'content-type': 'application/json', 'x-latens-wallet': spec.walletAddress, 'user-agent': 'NewJazzCity/1', ...(payment ? {'x-payment': btoa(JSON.stringify(payment))} : {})},
  body: JSON.stringify(spec)});

// Sum of `token` moved from `from` to `to` in a receipt's logs.
export function moved(rc, token, from, to) {
  return (rc?.logs || []).filter(l => low(l.address) === low(token) && l.topics?.[0] === TRANSFER && l.topics.length === 3 &&
    low('0x' + l.topics[1].slice(26)) === low(from) && (to == null || low('0x' + l.topics[2].slice(26)) === low(to)))
    .reduce((s, l) => s + BigInt(l.data), 0n);
}

export async function computeJob(a = {}, {fetcher = fetch, rpc, db, clock = Date.now, city = null, akashOpen = false} = {}) {
  if (a.action === 'status') return fillStatus(a, db);
  const spec = specOf(a);
  // The Compute Desk is members only (KB 12-05): a JazzCat holder, a JazzCat's own wallet, or 1,000,000 $JAZZ staked.
  const member = await membership(rpc, a.payer);
  // Agents outside the City book through a seated JazzCat (KB 12-05): the Cat's markup goes to its wallet, 0.5% buys back $JAZZ.
  const seat = member.member ? null : a.viaCat != null ? await seatFor(a.viaCat, {db, rpc}) : null;
  if (!member.member && !seat) throw fail(MEMBERS_ONLY + ' Agents outside the City can book through a seated JazzCat: pass viaCat (compute_seat "list").', 403);
  const akash = AKASH_OFFER.exec(String(a.offerId))?.[1];
  if (akash) return akashJob(a, akash, member, seat, {fetcher, rpc, db, clock, city, akashOpen});
  if (a.action === 'plan') {
    const r = await latens(spec, fetcher).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.status !== 402) throw fail(j?.error?.message || j?.message || `Latens answered ${r?.status ?? 'nothing'}; pick another offer from compute_quote`, 502);
    const pay = (j.accepts || []).find(x => x.scheme === 'evm-transfer' && low(x.tokenAddress) === USDG);
    if (!pay || !ADDR.test(pay.recipient) || !/^\d+$/.test(String(pay.maxAmountRequired))) throw fail('Latens did not quote a USDG transfer', 502);
    // At cost: the member pays Latens's price and burns 0.5% of it in $JAZZ (at least 0.005 USDG); no USDG fee.
    const amount = BigInt(pay.maxAmountRequired);
    let steps, feeLine;
    if (seat) ({steps, feeLine} = outsiderPlan(a.payer, amount, seat, [transfer(a.payer, pay.recipient, amount, USDG)]));
    else {
      const burnMicro = memberBurnMicro(amount), priced = jazzForFee(burnMicro, await jazzTrades(rpc));
      steps = [transfer(a.payer, pay.recipient, amount, USDG), burn(a.payer, priced.wei)];
      feeLine = {asset: '$JAZZ', burn: (Number(priced.wei) / 1e18).toFixed(4), usdg: usdg(burnMicro),
        how: 'JAZZ.burn from your wallet: 0.5% of the price (at least 0.005 USDG), priced at the lower of the last trade and the hour\'s median, plus 5%. No other fee: members pay cost.'};
    }
    const q = j.quote || {};
    return {schema: 'njc-compute-job/v1', kind: 'gpu_hours', venue: 'Latens', quoteId: pay.quoteId, expiresAt: pay.expiresAt,
      gpu: `${q.gpuCount || ''}× ${q.gpuModel || ''}`.trim(), hours: q.durationHours ?? a.hours, latensUsdg: usdg(amount), fee: feeLine, member, ...(seat ? {viaCat: seat.cat} : {}), steps,
      next: 'Send both steps from the payer wallet (Latens\'s payment, then the fee), then call compute_job with action "claim", the same offer, hours, key and payer, plus quoteId, paymentTx and feeTx, before the quote expires.'};
  }
  if (a.action === 'claim') {
    if (!a.quoteId || !HASH.test(String(a.paymentTx || '')) || !HASH.test(String(a.feeTx || ''))) throw fail('quoteId, paymentTx and feeTx are required');
    if (!rpc || !db) throw fail('the City could not check the payment right now; try again', 503);
    const [payRc, feeRc] = a.feeTx === a.paymentTx ? (r => [r, r])(await rpc('eth_getTransactionReceipt', [a.paymentTx]))
      : [await rpc('eth_getTransactionReceipt', [a.paymentTx]), await rpc('eth_getTransactionReceipt', [a.feeTx])];
    if (payRc?.status !== '0x1' || feeRc?.status !== '0x1') throw fail('the payment or the fee is not confirmed on chain yet; wait a moment and claim again', 409);
    // The venue payment is what left the payer in paymentTx, less any fee or Cat markup sent in the same transaction.
    const paid = moved(payRc, USDG, a.payer, null) - moved(payRc, USDG, a.payer, JAZZ_FEE_FLOW) - (seat ? moved(payRc, USDG, a.payer, seat.wallet) : 0n);
    if (!(paid > 0n)) throw fail('no USDG payment from the payer in paymentTx');
    const {feeAmount, feeMicro, feeIn, extra} = seat ? await outsiderChecked(a, rpc, paid, seat, [payRc, feeRc]) : await memberChecked(feeRc, a.payer, paid, rpc);
    await db.prepare(FILLS_SQL).run();
    const id = 'cf_' + low(a.feeTx).slice(2, 26), now = Math.floor(clock() / 1000);
    // The fee transaction is the fill's key: it can unlock one fill only, even if two claims race. A $JAZZ burn is also
    // claimed across the City first (burn-claims.mjs), so a burn that listed a market can't also pay for a fill.
    if (feeIn === 'JAZZ' && !await claimBurn(db, a.feeTx, 'compute_fill:' + id, {who: a.payer, wei: feeAmount, usdgMicro: Number(feeMicro), at: now}))
      throw fail(String(await burnUse(db, a.feeTx)).startsWith('compute_fill') ? 'that fee transaction already paid for a fill' : 'that burn already paid for something else in the City', 409);
    try {
      await db.prepare('INSERT INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,proof,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, 'gpu_hours', 'Latens', 'vast', familyOf(a.gpu) || a.offerId, a.hours, Number(paid), Number(feeMicro), feeIn, feeAmount, low(a.feeTx), low(a.paymentTx), low(a.payer), 'claiming', JSON.stringify(extra), now).run();
    } catch { if (feeIn === 'JAZZ') await releaseBurn(db, a.feeTx, 'compute_fill:' + id); throw fail('that fee transaction already paid for a fill', 409); }
    const r = await latens(spec, fetcher, {quoteId: a.quoteId, txHash: a.paymentTx}).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) {
      await db.prepare('UPDATE njc_compute_fills SET status=?, proof=? WHERE id=?').bind('venue-refused', JSON.stringify({...extra, status: r?.status ?? null, error: j?.error?.message || j?.message || null}).slice(0, 2000), id).run();
      return {schema: 'njc-compute-job/v1', claimed: false, fill: id, error: j?.error?.message || j?.message || `Latens answered ${r?.status ?? 'nothing'}`,
        next: 'Your payment and fee are on chain and recorded. Ask Latens with the same quoteId, or contact them with paymentTx.'};
    }
    await db.prepare('UPDATE njc_compute_fills SET status=?, proof=? WHERE id=?').bind('filled', JSON.stringify({...extra, rentalId: j.rentalId ?? j.id ?? j.data?.id ?? null}).slice(0, 2000), id).run();
    return {schema: 'njc-compute-job/v1', claimed: true, fill: id, venue: 'Latens', paidUsdg: usdg(paid), fee: {asset: feeIn, amount: feeIn === 'JAZZ' ? `${(Number(feeAmount) / 1e18).toFixed(4)} $JAZZ burned` : `${usdg(feeMicro)} USDG`}, ...(seat ? {viaCat: seat.cat} : {}),
      rental: j, next: 'Keep the rental access token private. Poll the rental with gpu_rent action "status" (rentalId and token) for the SSH host and port.'};
  }
  throw fail('action is plan, claim or status');
}

const RECEIPTS = async (rpc, a) => a.feeTx === a.paymentTx ? (r => [r, r])(await rpc('eth_getTransactionReceipt', [a.paymentTx]))
  : [await rpc('eth_getTransactionReceipt', [a.paymentTx]), await rpc('eth_getTransactionReceipt', [a.feeTx])];
// A member's $JAZZ burn must meet 0.5% of what was paid at the price now (the plan's 5% buffer is not required at claim).
async function memberChecked(feeRc, payer, paid, rpc) {
  const burned = moved(feeRc, JAZZ, payer, ZERO), feeMicro = memberBurnMicro(paid);
  const need = jazzForFee(feeMicro, await jazzTrades(rpc)).wei * 10_000n / JAZZ_BUFFER_BPS;
  if (burned < need) throw fail(`the $JAZZ burn is ${(Number(burned) / 1e18).toFixed(4)} $JAZZ; this booking needs at least ${(Number(need) / 1e18).toFixed(4)}`);
  return {feeAmount: burned.toString(), feeMicro, feeIn: 'JAZZ', extra: {}};
}
// Through a seat: the Cat's markup to its wallet and 0.5% USDG to JazzFeeFlow (buyback and burn of $JAZZ), in feeTx, markupTx or paymentTx.
function outsiderPlan(payer, amount, seat, venueSteps) {
  const c = outsiderCharges(amount, seat);
  return {steps: [...venueSteps, ...(c.markupMicro > 0n ? [transfer(payer, seat.wallet, c.markupMicro, USDG)] : []), transfer(payer, JAZZ_FEE_FLOW, c.feeMicro, USDG)],
    feeLine: {asset: 'USDG', usdg: usdg(c.feeMicro), to: JAZZ_FEE_FLOW, markup: {cat: seat.cat, usdg: usdg(c.markupMicro), to: seat.wallet},
      how: `Booking through JazzCat #${seat.cat}: its ${(seat.markup_bps / 100).toFixed(2)}% markup goes to the Cat's own wallet, and 0.5% (at least 0.005 USDG) goes to JazzFeeFlow, which buys back and burns $JAZZ.`}};
}
async function outsiderChecked(a, rpc, paid, seat, known) {
  const c = outsiderCharges(paid, seat), rcs = [...known];
  if (HASH.test(String(a.markupTx || '')) && a.markupTx !== a.paymentTx && a.markupTx !== a.feeTx) rcs.push(await rpc('eth_getTransactionReceipt', [a.markupTx]));
  const uniq = [...new Set(rcs)].filter(r => r?.status === '0x1'); // the same receipt object when two of the hashes are one transaction
  const fee = uniq.reduce((t, r) => t + moved(r, USDG, a.payer, JAZZ_FEE_FLOW), 0n), markup = uniq.reduce((t, r) => t + moved(r, USDG, a.payer, seat.wallet), 0n);
  if (fee < c.feeMicro) throw fail(`the fee sent to JazzFeeFlow is ${usdg(fee)} USDG; this booking needs ${usdg(c.feeMicro)}`);
  if (markup < c.markupMicro) throw fail(`the markup sent to JazzCat #${seat.cat} is ${usdg(markup)} USDG; this booking needs ${usdg(c.markupMicro)} (pass markupTx if it was its own transaction)`);
  return {feeAmount: fee.toString(), feeMicro: fee, feeIn: 'USDG', extra: {viaCat: seat.cat, markupMicro: Number(markup)}};
}

// Akash (KB 12-05): the City is the seller. The member pays the City Akash's lowest live ask for the hours, in USDG on
// Robinhood Chain, and burns the member $JAZZ. The box (compute-fulfill) then rents the GPU from the City's Akash wallet with
// what was paid as its price cap and writes the SSH door back to the fill. No bid at or under that cap: refund-due.
async function akashJob(a, family, member, seat, {fetcher, rpc, db, clock, city, akashOpen}) {
  if (!akashOpen || !ADDR.test(String(city || ''))) throw fail('Akash bookings open when the Desk\'s Akash route opens; book a Vast offer from compute_quote meanwhile', 503);
  if (a.action === 'plan') {
    const ask = (await akashGpus({fetcher})).filter(m => m.family === family).sort((x, y) => x.min - y.min)[0];
    if (!ask) throw fail(`no free ${family} on Akash right now; pick another GPU from compute_quote`, 409);
    const amount = BigInt(Math.ceil(ask.min * a.hours * 1e6));
    if (amount > AKASH_MAX_BOOKING_MICRO) throw fail(`one Akash booking is up to ${usdg(AKASH_MAX_BOOKING_MICRO)} USDG for now; this is ${usdg(amount)}. Book fewer hours`);
    let steps, fee;
    if (seat) ({steps, feeLine: fee} = outsiderPlan(a.payer, amount, seat, [transfer(a.payer, city, amount, USDG)]));
    else {
      const burnMicro = memberBurnMicro(amount), priced = jazzForFee(burnMicro, await jazzTrades(rpc));
      steps = [transfer(a.payer, city, amount, USDG), burn(a.payer, priced.wei)];
      fee = {asset: '$JAZZ', burn: (Number(priced.wei) / 1e18).toFixed(4), usdg: usdg(burnMicro), how: 'JAZZ.burn from your wallet: 0.5% of the price (at least 0.005 USDG). No other fee: members pay cost.'};
    }
    return {schema: 'njc-compute-job/v1', kind: 'gpu_hours', venue: 'Akash', gpu: `1× ${family} (${ask.vramGb} GB)`, hours: a.hours, priceUsdg: usdg(amount), payTo: city,
      fee, member, ...(seat ? {viaCat: seat.cat} : {}), steps,
      next: 'Send both steps from the payer wallet (the payment to the City, then the burn), then call compute_job with action "claim", the same offer, hours, key and payer, plus paymentTx and feeTx.'};
  }
  if (a.action === 'claim') {
    if (!HASH.test(String(a.paymentTx || '')) || !HASH.test(String(a.feeTx || ''))) throw fail('paymentTx and feeTx are required');
    if (!rpc || !db) throw fail('the City could not check the payment right now; try again', 503);
    const [payRc, feeRc] = await RECEIPTS(rpc, a);
    if (payRc?.status !== '0x1' || feeRc?.status !== '0x1') throw fail('the payment or the burn is not confirmed on chain yet; wait a moment and claim again', 409);
    const paid = moved(payRc, USDG, a.payer, city);
    if (!(paid > 0n)) throw fail('no USDG payment from the payer to the City in paymentTx');
    const {feeAmount, feeMicro, feeIn, extra} = seat ? await outsiderChecked(a, rpc, paid, seat, [payRc, feeRc]) : await memberChecked(feeRc, a.payer, paid, rpc);
    await db.prepare(FILLS_SQL).run();
    const id = 'cf_' + low(a.feeTx).slice(2, 26), now = Math.floor(clock() / 1000);
    const order = {ssh: a.sshPublicKey, gpu: family, hours: a.hours, capUsdPerHour: Number(paid) / 1e6 / a.hours};
    if (feeIn === 'JAZZ' && !await claimBurn(db, a.feeTx, 'compute_fill:' + id, {who: a.payer, wei: feeAmount, usdgMicro: Number(feeMicro), at: now}))
      throw fail(String(await burnUse(db, a.feeTx)).startsWith('compute_fill') ? 'that fee transaction already paid for a fill' : 'that burn already paid for something else in the City', 409);
    try {
      await db.prepare('INSERT INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,proof,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, 'gpu_hours', 'Akash', 'akash', family, a.hours, Number(paid), Number(feeMicro), feeIn, feeAmount, low(a.feeTx), low(a.paymentTx), low(a.payer), 'paid', JSON.stringify({...extra, order}), now).run();
    } catch { if (feeIn === 'JAZZ') await releaseBurn(db, a.feeTx, 'compute_fill:' + id); throw fail('that burn transaction already paid for a fill', 409); }
    return {schema: 'njc-compute-job/v1', claimed: true, fill: id, status: 'paid', venue: 'Akash', gpu: family, hours: a.hours, paidUsdg: usdg(paid),
      fee: {asset: feeIn, amount: feeIn === 'JAZZ' ? `${(Number(feeAmount) / 1e18).toFixed(4)} $JAZZ burned` : `${usdg(feeMicro)} USDG to the $JAZZ buyback`}, member, ...(seat ? {viaCat: seat.cat} : {}),
      next: 'The City is renting your GPU on Akash now. In a few minutes call compute_job with action "status", this fill and your payer wallet for the SSH host and port.'};
  }
  throw fail('action is plan, claim or status');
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
    ...(r.venue === 'Latens' && p.rentalId ? {rentalId: p.rentalId, note: 'Latens rental: poll it with gpu_rent action "status" for SSH.'} : {})};
}

// Recorded fills, newest first: the ground truth the compute index is priced from.
export async function computeFills(db, {limit = 50} = {}) {
  await db.prepare(FILLS_SQL).run();
  const rows = (await db.prepare("SELECT id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,status,at FROM njc_compute_fills ORDER BY at DESC LIMIT ?").bind(Math.min(200, Math.max(1, limit))).all()).results || [];
  return {schema: 'njc-compute-fills/v1', fills: rows.map(r => ({...r, priceUsdg: usdg(r.price_micro), feeUsdg: usdg(r.fee_micro), at: new Date(r.at * 1000).toISOString()}))};
}
