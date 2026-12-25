// The Book's row grammar: one meaning for each field of ReceiptBook's `record(buyer, amount, token, chainId, payTx, workHash,
// label)` (v1 0x1fa9…5213 rows 1-242, ReceiptBookV2 0x9a0d…9faa after), for every writer (the box's pay-watch, xchain-book,
// verdict-book, checkup-sweep, rushr-caller) and every reader (/book, /cat/N/record). No contract change: the contract has one
// party field, and this fixes what goes in it. Before (rb-outside-payer 12-25), V2's `buyer` named the payer on one row, the
// payee on two (Cat #1, and Bucks for 180,200 $JAZZ written as if USDG), a job's poster on three and an escrow contract on one,
// and no V2 row came from an outside x402 payer.
//
//   settlement  amount > 0. buyer = the PAYER: the wallet whose funds moved, the `from` of the token Transfer in payTx. For an
//               x402 payment (EIP-3009 transferWithAuthorization) that is the authorization's `from`, never the transaction's
//               sender (a facilitator or the City settler relays it). token = the asset moved, amount = its raw units,
//               payTx = that transfer's transaction on chainId, and the label ends " · from 0x<payer> to 0x<payee>" (the
//               receiver: the contract has no field for it).
//   anchor      amount = 0 and buyer = 0x0: a published root, sweep, grade, escrow release or system row. Nothing settled in
//               it. token, when set, is its subject (the graded coin, the released asset), never a payment.
//
// Reading judges the fields a row carries. A row that fits neither shape was written before this rule (a City Job row naming
// its taker or poster, an amount with token 0x0): legacy, never a settlement. A settlement whose buyer is an escrow or desk
// contract is a release: the funder is not on the row, so it names no payer. Our own wallets are never an outside payer.
import {PROJECT_WALLETS, INFRA_WALLETS} from './presale.mjs';
import {CITY_RELATED} from './relay-check.mjs';
import {CITY_PAYEES} from './settle-queue.mjs';
import {OURS as DEEDS_OURS} from './city-deeds.mjs';
import {LAB} from './lab.mjs';
import {ESCROWS} from './wallet-actions.mjs';

export const ZERO = '0x0000000000000000000000000000000000000000', ZERO32 = '0x' + '0'.repeat(64);
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';   // AuthorizationUsed(authorizer, nonce), EIP-3009
const low = v => String(v ?? '').toLowerCase(), ADDR = /^0x[0-9a-f]{40}$/, HASH = /^0x[0-9a-f]{64}$/;
const word = t => '0x' + low(t).slice(26);

// Every wallet New Jazz City holds or runs, from the lists the worker already keeps: presale's project and infrastructure
// wallets, the relay check's City-related wallets, the settler's City payees, the deeds auction's OURS (the site's ours.js) and
// the Lab runner. A payment from any of them is the City paying itself, never outside pay.
export const OUR_WALLETS = Object.freeze(new Set([...PROJECT_WALLETS, ...INFRA_WALLETS, ...CITY_RELATED, ...CITY_PAYEES, ...DEEDS_OURS, LAB.runner].map(low)));
export const isOurs = a => OUR_WALLETS.has(low(a));
// Escrow and desk contracts pass a funder's money on: a transfer from one names no payer. The Bull and qHooks escrows
// (wallet-actions ESCROWS) and BatchDesk (an outside buyer's desk; its releases paid Cat #1 20 rows in v1).
export const BATCH_DESK = '0xdce6db1f24137f85b3f70f52bb41666f8911e952';
export const PASS_THROUGH = Object.freeze(new Set([...Object.keys(ESCROWS), BATCH_DESK].map(low)));

const TAG = / · from (0x[0-9a-fA-F]{40}) to (0x[0-9a-fA-F]{40})$/;
export const partiesTag = (payer, payee) => ` · from ${low(payer)} to ${low(payee)}`;
const hash32 = (v, what) => { const h = low(v); if (!HASH.test(h)) throw Error(`${what} must be a 32-byte hash`); return h; };

/** record() args for a settlement row, in the contract's order. Refuses anything that would break the rule. */
export function settlementRecord({payer, payee, token, amount, chainId, payTx, workHash = ZERO32, what = 'payment'}) {
  const p = low(payer), to = low(payee), t = low(token);
  if (!ADDR.test(p) || p === ZERO) throw Error('settlement: payer must be the wallet whose funds moved');
  if (PASS_THROUGH.has(p)) throw Error('settlement: an escrow or desk contract is not a payer (write its release as an anchor)');
  if (!ADDR.test(to) || to === ZERO) throw Error('settlement: payee must be the receiver');
  if (!ADDR.test(t) || t === ZERO) throw Error('settlement: token must be the asset moved');
  const raw = BigInt(amount);
  if (raw <= 0n) throw Error('settlement: amount must be the raw units moved');
  const tx = hash32(payTx, 'settlement: payTx');
  if (tx === ZERO32) throw Error('settlement: payTx must be the transfer\'s transaction');
  const id = BigInt(chainId);
  if (id <= 0n) throw Error('settlement: chainId must be the chain the transfer settled on');
  const head = String(what).replace(TAG, '').trim() || 'payment';
  return [p, raw, t, id, tx, hash32(workHash, 'settlement: workHash'), head + partiesTag(p, to)];
}

/** record() args for an anchor row: nothing settled in it (buyer 0x0, amount 0). subject, when set, is what it is about. */
export function anchorRecord({chainId, id, workHash = ZERO32, label, subject = ZERO}) {
  const s = low(subject), text = String(label ?? '').trim();
  if (!ADDR.test(s)) throw Error('anchor: subject must be an address (0x0 for none)');
  if (!text) throw Error('anchor: a label is required');
  if (TAG.test(text)) throw Error('anchor: the label must not name a payer and payee (that is a settlement)');
  const c = BigInt(chainId);
  if (c <= 0n) throw Error('anchor: chainId is required');
  return [ZERO, 0n, s, c, hash32(id, 'anchor: id'), hash32(workHash, 'anchor: workHash'), text];
}

/** The payments one transaction made to our receivers, as its receipt shows them: each Transfer of `token` to a receiver,
 *  with its payer (the Transfer's from, never the transaction's sender) and whether an EIP-3009 authorization by that payer
 *  in the same transaction settled it (x402). Each comes back with one of: book (settlement args), anchor (an escrow or desk
 *  release, recorded without a payer) or hold (why it is not booked). x402Only: only authorized transfers are payments (a
 *  City payee such as 2906 also takes fees, sweeps and refunds). label(p) gives the row's text before the parties tag. */
export function paymentsIn(receipt, {receivers, token = USDG, chainId = 4663, x402Only = false, label = () => 'payment'} = {}) {
  if (receipt?.status !== '0x1' || !HASH.test(low(receipt.transactionHash))) return [];
  const to = new Set([...(receivers || [])].map(low)), tok = low(token), logs = receipt.logs || [], tx = low(receipt.transactionHash);
  const auth = new Map();   // authorizer -> authorizations used in this transaction (one per transfer it settled)
  for (const l of logs) if (low(l.address) === tok && low(l.topics?.[0]) === AUTH_USED && l.topics.length === 3) { const a = word(l.topics[1]); auth.set(a, (auth.get(a) || 0) + 1); }
  const out = [];
  for (const l of logs) {
    if (low(l.address) !== tok || low(l.topics?.[0]) !== TRANSFER || l.topics.length !== 3) continue;
    const payer = word(l.topics[1]), payee = word(l.topics[2]), value = BigInt(l.data || '0x0');
    if (!to.has(payee) || value <= 0n) continue;
    const x402 = (auth.get(payer) || 0) > 0;
    if (x402) auth.set(payer, auth.get(payer) - 1);
    const p = {payer, payee, value, token: tok, chainId, payTx: tx, logIndex: Number(BigInt(l.logIndex ?? '0x0')), x402};
    if (isOurs(payer)) out.push({...p, hold: 'our own wallet'});
    else if (PASS_THROUGH.has(payer)) out.push({...p, anchor: anchorRecord({chainId, id: tx, subject: tok, label: `escrow release: ${value} raw units of ${tok} from ${payer} to ${payee} (the funder is not on this row)`})});
    else if (x402Only && !x402) out.push({...p, hold: 'not an x402 settlement: no authorization by the payer in this transaction'});
    else out.push({...p, book: settlementRecord({payer, payee, token: tok, amount: value, chainId, payTx: tx, what: label(p)})});
  }
  return out;
}

/** What a Book row is, from the fields it carries: {kind, payer, payee, outside}. kind is settlement, anchor, release or legacy;
 *  outside is true only for a settlement whose payer is not ours, null for a release (its funder is not on the row). */
export function readRow(r) {
  const has = k => r?.[k] != null, buyer = low(r?.buyer), tag = String(r?.label ?? '').match(TAG);
  const amount = typeof r?.amount === 'bigint' ? r.amount > 0n : Number(r?.amount) > 0;
  const legacy = why => ({kind: 'legacy', payer: null, payee: null, outside: false, why});
  if (!amount) {
    if (!has('buyer') || buyer === ZERO) return {kind: 'anchor', payer: null, payee: null, outside: false};
    return legacy('no amount, but a party named: written before the rule (a City Job row naming its poster or taker)');
  }
  if (has('buyer') && (buyer === ZERO || !ADDR.test(buyer))) return legacy('an amount without a payer');
  if (has('token') && low(r.token) === ZERO) return legacy('an amount without an asset: written before the rule (a City Job row naming its taker, its pay as if USDG)');
  if (tag && has('buyer') && low(tag[1]) !== buyer) return legacy('the label names a different payer');
  const payee = tag ? low(tag[2]) : null;
  if (PASS_THROUGH.has(buyer)) return {kind: 'release', payer: null, via: buyer, payee, outside: null, why: 'an escrow or desk contract released it; the funder is not on the row'};
  return {kind: 'settlement', payer: has('buyer') ? buyer : null, payee, outside: !isOurs(buyer)};
}

const JOB_OR_BURN = /^City Job |^burn: /;
/** A row that is pay from someone else: a settlement from an outside payer, or an escrow or desk release. City Job and burn
 *  rows are read from their own sources (the jobs receipts, the burns), never counted here. */
export function outsidePay(r) {
  if (JOB_OR_BURN.test(String(r?.label ?? ''))) return false;
  const k = readRow(r);
  return (k.kind === 'settlement' && k.outside) || k.kind === 'release';
}

/** The Book's totals, by the rule: payers are settlement payers only (never an anchor's 0x0 or a legacy row's payee), and
 *  USDG settled sums only USDG rows (amount as the reader holds it, in USDG). */
export function bookSummary(rows) {
  const read = rows.map(r => ({r, k: readRow(r)})), settled = read.filter(({k}) => k.kind === 'settlement' || k.kind === 'release');
  const usdg = settled.filter(({r}) => low(r.token) === USDG).reduce((a, {r}) => a + Number(r.amount), 0);
  const payers = new Set(read.filter(({k}) => k.kind === 'settlement').map(({k}) => k.payer));
  const outside = new Set(read.filter(({k}) => k.kind === 'settlement' && k.outside).map(({k}) => k.payer));
  const kinds = {}; for (const {k} of read) kinds[k.kind] = (kinds[k.kind] || 0) + 1;
  return {usdgSettled: Math.round(usdg * 1e6) / 1e6, payers: payers.size, outsidePayers: outside.size, kinds};
}
