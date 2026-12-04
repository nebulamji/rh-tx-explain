// What Cat activity earns New Jazz City (plan PLAN-2026-11-27-CATS-ENTER-THE-CITY, P3; KB 11-27). Read-only, plus one
// house-only write: recording a verified settlement. No holder pays anyone for holding, and nothing here pays out.
//
// P3-12, the Orbio app fee. Orbio adds the City app's fee on top of what it charges a holder for every call a Cat makes
// through the City's Orbio app ("Sign in with Orbio"; the fee was set to 10% on the app's Orbio page, 11-25). Orbio pays it
// to the app's developer in USDG on Robinhood Chain: earnings show on the app's page and can be claimed from $10 (Orbio
// reviews a claim and pays it within 24 hours; orbio.so/developers/docs, "Your app fee"). Settled means that USDG reaches
// JazzFeeFlow, the ownerless buyback & burn contract: it sells its fee basket for $JAZZ at auction and burns the $JAZZ.
// Orbio's rule: an account pays no fee through its own app, so Cats run on the City's own Orbio account (the house Cats)
// earn none; the fee comes from holders' own Orbio accounts. Earned here is our estimate from our own call receipts
// (Orbio's reported cost x the fee rate Orbio reported); the app's Orbio page is the authority.
import {HOUSE_HOLDERS} from './orbio.mjs';
import {APP_FEE_BPS, BPS, MICRO, usd} from './orbio-budget.mjs';
import {FEE_FLOW} from './jazz-burns.mjs';
import {duesTotals, RULE as DUES_RULE} from './city-dues.mjs';
import {mintCityFees, CAT_PART_MICRO, CITY_PART_MICRO} from './mint-queue.mjs';

export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const ORBIO_CLAIM_MIN = 10 * MICRO; // Orbio pays a claim from $10 of earnings
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'];
export const CLAIMS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_fee_claims(tx TEXT PRIMARY KEY, usdg INTEGER NOT NULL, payer TEXT NOT NULL,
 block INTEGER NOT NULL, at INTEGER NOT NULL)`;
const missing = e => /no such table/i.test(e?.message || '');
const house = HOUSE_HOLDERS.map(a => `'${a}'`).join(',');
const addr = topic => '0x' + String(topic).slice(26).toLowerCase();

// The fee our receipts say holders' calls carried: Orbio's reported cost x the rate Orbio reported for that person (the
// configured rate only where Orbio's read was missing), rounded down per call. House accounts excluded (Orbio charges them 0).
export async function orbioFeeEarned(db) {
  try {
    const r = await db.prepare(`SELECT COUNT(*) calls, COUNT(DISTINCT holder) holders, COALESCE(SUM(cost * fee_bps / ${BPS}), 0) fee
      FROM njc_orbio_spend WHERE cost IS NOT NULL AND fee_bps > 0 AND lower(holder) NOT IN (${house})`).bind().first();
    return {micro: Number(r?.fee || 0), calls: Number(r?.calls || 0), holders: Number(r?.holders || 0)};
  } catch (e) { if (missing(e)) return {micro: 0, calls: 0, holders: 0}; throw e; }
}
export async function orbioFeeClaims(db) {
  try { return (await db.prepare('SELECT tx, usdg, payer, block, at FROM njc_orbio_fee_claims ORDER BY block DESC').bind().all()).results || []; }
  catch (e) { if (missing(e)) return []; throw e; }
}

async function receipt(tx, fetcher = fetch) {
  for (const url of RPCS) {
    try {
      const r = await fetcher(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [tx]})});
      const j = await r.json().catch(() => null);
      if (j && 'result' in j) return j.result;
    } catch {}
  }
  throw Object.assign(Error('The chain did not answer. Try again in a minute.'), {status: 503});
}

// Record one settlement: a Robinhood Chain transaction that moved USDG into JazzFeeFlow (Orbio's payout of a claim made
// to JazzFeeFlow, or a forward of a claim that landed elsewhere). The house runtime posts it after KB's claim; the chain
// is the proof. Idempotent per transaction.
export async function recordOrbioClaim(db, tx, {fetcher = fetch, now = Date.now()} = {}) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(tx || ''))) throw Object.assign(Error('tx: the claim\'s transaction hash, 0x + 64 hex.'), {status: 400});
  const r = await receipt(tx.toLowerCase(), fetcher);
  if (!r) throw Object.assign(Error('No such transaction on Robinhood Chain (yet).'), {status: 404});
  if (r.status !== '0x1') throw Object.assign(Error('That transaction failed on chain.'), {status: 400});
  const moves = (r.logs || []).filter(l => String(l.address).toLowerCase() === USDG && l.topics?.[0] === TRANSFER && addr(l.topics[2]) === FEE_FLOW.toLowerCase());
  if (!moves.length) throw Object.assign(Error(`That transaction moved no USDG into JazzFeeFlow (${FEE_FLOW}).`), {status: 400});
  const usdg = moves.reduce((s, l) => s + BigInt(l.data), 0n);
  if (usdg <= 0n || usdg > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(Error('Unexpected USDG amount.'), {status: 400});
  await db.prepare(CLAIMS_SQL).run();
  const ins = await db.prepare('INSERT OR IGNORE INTO njc_orbio_fee_claims(tx, usdg, payer, block, at) VALUES(?,?,?,?,?)')
    .bind(tx.toLowerCase(), Number(usdg), addr(moves[0].topics[1]), parseInt(r.blockNumber, 16), Math.floor(now / 1000)).run();
  return {ok: true, tx: tx.toLowerCase(), usdg: usd(Number(usdg)), to: FEE_FLOW, already: Number(ins?.meta?.changes || 0) === 0};
}

export async function orbioFeeView(db) {
  const [earned, claims] = await Promise.all([orbioFeeEarned(db), orbioFeeClaims(db)]);
  const settled = claims.reduce((s, c) => s + Number(c.usdg), 0), open = Math.max(0, earned.micro - settled);
  return {
    what: 'New Jazz City\'s Orbio app fee: added by Orbio on top of what it charges a holder for each call their Cat makes through the City\'s Orbio app.',
    feeBps: APP_FEE_BPS, fee: `${APP_FEE_BPS / 100}%`,
    earned: {usdg: usd(earned.micro), calls: earned.calls, holders: earned.holders, basis: 'estimate from New Jazz City\'s own call receipts (Orbio\'s reported cost x the rate Orbio reported); the app\'s Orbio page is the authority'},
    settled: {usdg: usd(settled), to: FEE_FLOW, toName: 'JazzFeeFlow (buyback & burn)', claims: claims.map(c => ({tx: c.tx, usdg: usd(Number(c.usdg)), from: c.payer, block: c.block}))},
    unclaimed: {usdg: usd(open), claimableFrom: usd(ORBIO_CLAIM_MIN), ready: open >= ORBIO_CLAIM_MIN},
    houseCats: 'The house Cats run on the City\'s own Orbio account, which pays no fee through its own app (Orbio\'s rule), so they earn none of this.',
    flow: 'Orbio pays the fee in USDG on Robinhood Chain when claimed; it is claimed to JazzFeeFlow, which sells its fee basket for $JAZZ at auction and burns the $JAZZ. Burns start once the first auction runs.'};
}

// P3-13: the City round's dues (city-dues.mjs). A Cat takes new work in the round only while its Cat Calls ON days are paid.
export async function duesView(db, nowS) {
  const t = await duesTotals(db, nowS);
  return {what: 'The City round\'s dues: a Cat takes new work in New Jazz City\'s round only while its Cat Calls ON days are paid.', rule: DUES_RULE,
    catsPaidNow: t.catsPaidNow, catsEver: t.catsEver, payments: t.payments, daysBought: t.daysBought, usd: t.usd.toFixed(2), jazzPaid: t.jazzPaid, to: FEE_FLOW,
    flow: 'Paid in $JAZZ straight to JazzFeeFlow, whose burnHeld() burns it (anyone can call it; the flywheel keeper does). The house pays no one\'s dues.'};
}

// City 20 (KB 12-04): the City's part of the mint fee ("Hire a Cat to mint", mint-queue.mjs): 0.40 USDG of each wallet's 2 USDG,
// settled at the open straight into JazzFeeFlow. The other 1.60 is the hired Cat's job pay, shown on its record.
export async function mintFeeView(db) {
  const f = await mintCityFees(db);
  return {what: 'New Jazz City\'s part of the mint fee: when a holder hires a Cat to mint, each wallet pays 2 USDG, 0.40 of it to JazzFeeFlow.',
    perWallet: {city: (CITY_PART_MICRO / 1e6).toFixed(2), cat: (CAT_PART_MICRO / 1e6).toFixed(2)},
    settled: {usdg: f.usdg, wallets: f.wallets, jobs: f.jobs, to: FEE_FLOW, toName: 'JazzFeeFlow (buyback & burn)', payments: f.payments},
    flow: 'Settled at the open, when the mints are sent, straight into JazzFeeFlow, which sells its fee basket for $JAZZ at auction and burns the $JAZZ. The other 1.60 USDG a wallet is the hired Cat\'s job pay, on its record. A mint the City failed to send is not charged.'};
}

export async function catRevenue(db, {now = Date.now()} = {}) {
  return {schema: 'njc-cat-revenue/v1', observedAt: new Date(now).toISOString(),
    note: 'What Cat activity earns New Jazz City. Revenue for the City, never a payout to holders.',
    orbioAppFee: await orbioFeeView(db), roundDues: await duesView(db, Math.floor(now / 1000)), mintJobs: await mintFeeView(db)};
}
