// One x402 payment buys one answer. The facilitator settles an EIP-3009 authorization once on chain, yet it answers every
// concurrent /settle of the same authorization with the same transaction, so one payment sent to several URLs at once (or
// to one URL several times) bought several answers: one 0.25 payment, three credit certificates (QA 2026-11-26, D1).
// The worker now claims each payment itself, atomically in QDB, after the facilitator verifies it and before any work or
// settlement. A read or a settlement that fails releases the claim, so the same signed payment can be retried and a failed
// read is still never charged. A claim is keyed to what the payer signed, never to the header bytes:
//   EVM (Robinhood Chain USDG, Base USDC): network family + authorization.from + authorization.nonce (EIP-3009)
//   Solana: sha256 of the transaction message (the bytes the payer signed, without the signature slots)
//   anything else: sha256 of the header (it cannot verify, but it is never answered twice either)
import {sha256} from '@noble/hashes/sha2';
import {bytesToHex} from '@noble/hashes/utils';

export const X402_CLAIMS_SQL = 'CREATE TABLE IF NOT EXISTS x402_claims (id TEXT PRIMARY KEY, path TEXT NOT NULL, at INTEGER NOT NULL, token TEXT NOT NULL, tx TEXT, valid_before INTEGER)';
// Takeover of an unsettled claim (HEY retest note): an EVM authorization is taken over only after its validBefore has passed,
// so a read that runs long can never be answered twice while the payment could still settle. A claim with no validBefore
// (Solana, whose signed transaction expires with its blockhash within minutes, or a claim from before this column) is taken
// over when it is this old.
export const STALE_MS = 10 * 60 * 1000;

const family = net => { const n = String(net ?? '').toLowerCase();
  return n === 'base' || n === 'eip155:8453' ? 'base' : n === 'eip155:42161' ? 'arbitrum' : n === 'solana' || n.startsWith('solana:') ? 'solana' : 'robinhood'; };
const hash = bytes => bytesToHex(sha256(bytes));
function solanaMessage(b64) { // wire format: shortvec signature count, 64 bytes per signature, then the signed message
  const tx = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  let count = 0, i = 0, b; do { b = tx[i]; count |= (b & 0x7f) << (7 * i); i++; } while (b & 0x80 && i < 3);
  const msg = tx.slice(i + 64 * count);
  return msg.length ? msg : null;
}

// HEY retest note: an EVM payment must carry exactly what EIP-3009 signs, checked before any facilitator sees it, so one
// authorization can never be claimed under two spellings (a short nonce used to fall back to a hash of the header).
export function payloadShapeError(payload) {
  // A Solana payment is the signed transaction: it must carry one (tg-4d review §9.1). The facilitator verifies it;
  // its EVM-style fields, if any, are never read.
  if (family(payload?.accepted?.network ?? payload?.network) === 'solana') {
    const p = payload?.payload, t = typeof p === 'string' ? p : p?.transaction;
    return typeof t === 'string' && t ? null : 'Bad payment: a Solana payment must carry its signed transaction.';
  }
  const a = payload?.payload?.authorization;
  if (!a || typeof a !== 'object') return 'Bad payment: no EIP-3009 authorization.';
  if (!/^0x[0-9a-fA-F]{40}$/.test(a.from || '')) return 'Bad payment: authorization.from must be a full 0x address.';
  if (!/^0x[0-9a-fA-F]{64}$/.test(a.nonce || '')) return 'Bad payment: authorization.nonce must be exactly 32 bytes (0x and 64 hex characters).';
  if (!/^\d{1,15}$/.test(String(a.validBefore ?? ''))) return 'Bad payment: authorization.validBefore must be whole seconds.';
  return null;
}
// Only an EVM authorization has a validBefore; a decoy one on a Solana payload must not shorten the claim's takeover window.
const validBeforeOf = payload => { if (family(payload?.accepted?.network ?? payload?.network) === 'solana') return null;
  const v = payload?.payload?.authorization?.validBefore; return /^\d{1,15}$/.test(String(v ?? '')) ? Number(v) : null; };

// The id is chosen by network family, never by which fields the payer sent (tg-4d review §9.1): a Solana payment is always
// its signed message (an EVM-style authorization on it is ignored, so a decoy can't make each copy a new payment), and
// an EVM payment is always its EIP-3009 authorization.
export function paymentId(payload, header) {
  const p = payload?.payload, a = p?.authorization, net = family(payload?.accepted?.network ?? payload?.network);
  if (net === 'solana') {
    if (typeof p?.transaction === 'string' && p.transaction) { try { const m = solanaMessage(p.transaction); if (m) return `${net}:msg:${hash(m)}`; } catch {} }
    return 'header:' + hash(new TextEncoder().encode(String(header)));
  }
  if (a && /^0x[0-9a-fA-F]{40}$/.test(a.from || '') && /^0x[0-9a-fA-F]{64}$/.test(a.nonce || ''))
    return `${net}:${a.from.toLowerCase()}:${a.nonce.toLowerCase()}`;
  return 'header:' + hash(new TextEncoder().encode(String(header)));
}

const made = new WeakSet();
const table = async db => { if (!made.has(db)) { await db.prepare(X402_CLAIMS_SQL).run();
  try { await db.prepare('ALTER TABLE x402_claims ADD COLUMN valid_before INTEGER').run(); } catch {} // older ledgers; fails harmlessly once it exists
  // the route's own terms for this payment (demand 12-10, the City settler checks a tool's payment against them: review-2 + shell P3)
  for (const c of ['pay_to TEXT', 'value TEXT']) { try { await db.prepare(`ALTER TABLE x402_claims ADD COLUMN ${c}`).run(); } catch {} }
  made.add(db); } };
const newToken = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

// Returns the claim's token, or null when another request holds (or already spent) this payment.
export async function claimPayment(db, id, path, now = Date.now(), validBefore = null, terms = null) {
  await table(db);
  const token = newToken(), payTo = terms?.payTo ? String(terms.payTo).toLowerCase() : null, value = terms?.value != null ? String(terms.value) : null;
  const r = await db.prepare('INSERT OR IGNORE INTO x402_claims (id, path, at, token, valid_before, pay_to, value) VALUES (?,?,?,?,?,?,?)').bind(id, path, now, token, validBefore, payTo, value).run();
  if (r?.meta?.changes) return token;
  const t = await db.prepare('UPDATE x402_claims SET path=?, at=?, token=?, pay_to=?, value=? WHERE id=? AND tx IS NULL AND ((valid_before IS NOT NULL AND valid_before * 1000 < ?) OR (valid_before IS NULL AND at < ?))')
    .bind(path, now, token, payTo, value, id, now, now - STALE_MS).run();
  return t?.meta?.changes ? token : null;
}
export const releasePayment = (db, id, token) => db.prepare('DELETE FROM x402_claims WHERE id=? AND token=? AND tx IS NULL').bind(id, token).run().catch(() => null);
export const settledPayment = (db, id, token, tx) => db.prepare('UPDATE x402_claims SET tx=? WHERE id=? AND token=?').bind(String(tx || 'settled'), id, token).run().catch(() => null);

// The worker's one entry: {ok: true, release(), settled(tx)} or {ok: false, status, error} to answer with the route's offer.
export async function claimFor(db, payload, header, path, terms = null) {
  if (!db?.prepare) return {ok: false, status: 503, error: 'Payments are unavailable here (no payment ledger). Nothing was charged.'};
  const shape = payloadShapeError(payload); if (shape) return {ok: false, status: 402, error: shape};
  const id = paymentId(payload, header);
  let token; try { token = await claimPayment(db, id, path, Date.now(), validBeforeOf(payload), terms); }
  catch { return {ok: false, status: 503, error: 'The payment could not be recorded. Nothing was charged; try again.'}; }
  if (!token) return {ok: false, status: 409, error: 'This payment is already in use or was spent on another answer. One payment buys one answer; sign a new payment.'};
  return {ok: true, id, token, release: () => releasePayment(db, id, token), settled: tx => settledPayment(db, id, token, tx)};
}
