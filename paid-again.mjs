// A paid report handed over again (box-catpage 12-09; shell's P2 on the app's "Buy from a Cat"). One signed USDG payment buys one
// report, but its answer can be lost on the way: the buyer paid and got nothing. The app sends a secret of its own with the payment
// (x-retry-key: 32 random bytes, never on chain, kept in that browser). Once the facilitator has verified the payment, and before
// it settles, the worker notes payment → path, hash of that secret, and the version of the report being sold. The same payment, path
// and secret then get that same version again (never a later one: review-2 P2, an hourly report is sold by the hour), free, if the payment was really taken: this worker settled it, or the chain shows it (a settlement whose answer never came back).
// The secret is what makes it theirs: everything else in a settled payment (its signature too) can be read off the chain by anyone.
import {sha256} from '@noble/hashes/sha2';
import {bytesToHex} from '@noble/hashes/utils';
import {paymentId} from './x402-claim.mjs';

export const TRIES_SQL = 'CREATE TABLE IF NOT EXISTS njc_paid_tries (id TEXT PRIMARY KEY, path TEXT NOT NULL, key_hash TEXT NOT NULL, version TEXT NOT NULL, at INTEGER NOT NULL)';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5',
  TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const BACK = 2_000_000, HOLD_MS = 2 * 86_400_000;   // about two and a half days of blocks: past that, or two days after it was first sent, it isn't looked for
const low = v => String(v ?? '').toLowerCase(), word = a => '0x' + low(a).slice(2).padStart(64, '0'), hashOf = key => bytesToHex(sha256(new TextEncoder().encode('njc-retry:' + key)));

/** The versions of one report the app's buyers were sold in the last two days, newest first: kept past the usual three, so a lost
 *  answer can still be handed over (shell P3, 7:32 PM ET: a fast one lives about twelve minutes). */
export async function soldVersions(db, net, now = Date.now()) {
  if (!/^[a-z0-9-]{3,40}$/.test(String(net ?? ''))) return [];
  try { return ((await db.prepare('SELECT version, MAX(at) AS last FROM njc_paid_tries WHERE path LIKE ? AND at > ? GROUP BY version ORDER BY last DESC LIMIT 60').bind(`/x402/datanet/${net}?%`, now - HOLD_MS).all()).results ?? []).map(r => r.version); }
  catch { return []; }   // no table yet: nothing sold this way
}
/** The payment and secret a request carries: {id, key, from, nonce, value}, or null (no secret, or not a Robinhood Chain payment). */
export function tryOf(header, key) {
  if (!/^[0-9a-f]{64}$/.test(String(key ?? '')) || typeof header !== 'string' || header.length > 8192) return null;
  let p; try { p = JSON.parse(atob(header)); } catch { return null; }
  const a = p?.payload?.authorization, net = low(p?.accepted?.network ?? p?.network), id = a && ['robinhood', 'eip155:4663'].includes(net) ? paymentId(p, header) : '';
  return /^robinhood:0x[0-9a-f]{40}:0x[0-9a-f]{64}$/.test(id) && /^[1-9]\d{0,14}$/.test(String(a.value)) ? {id, key, from: low(a.from), nonce: low(a.nonce), value: String(a.value)} : null;
}
/** Noted each time the payment is verified, before it is settled: the version is the one being sold this time (an attempt that
 *  didn't settle sold nothing). The first secret stands. Never stops a payment. */
export async function noteTry(db, t, path, version, now = Date.now()) {
  if (!t || !db?.prepare || typeof version !== 'string' || !version) return;
  try { await db.prepare(TRIES_SQL).run(); await db.prepare('INSERT INTO njc_paid_tries (id, path, key_hash, version, at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version WHERE njc_paid_tries.path=excluded.path AND njc_paid_tries.key_hash=excluded.key_hash').bind(t.id, path, hashOf(t.key), version, now).run(); } catch {}
}
/** {tx, version}: the transaction that paid for this path and the version it bought, when this is the same payment, path and secret, and it was really taken; else null.
 *  rpc([[method, params], …]) → results. A read that fails is null: the request then goes on as any other payment. */
export async function paidAgain(db, t, path, {payTo, rpc, now = Date.now()}) {
  if (!t || !db?.prepare) return null;
  try {
    const row = await db.prepare('SELECT path, key_hash, version, at FROM njc_paid_tries WHERE id=?').bind(t.id).first();
    if (!row || row.path !== path || row.key_hash !== hashOf(t.key) || now - Number(row.at) > HOLD_MS) return null;
    const claim = await db.prepare('SELECT path, tx FROM x402_claims WHERE id=?').bind(t.id).first();
    if (claim && claim.path !== path) return null;                       // it bought something else
    if (claim?.tx) return {tx: /^0x[0-9a-f]{64}$/i.test(claim.tx) ? claim.tx : null, version: row.version};
    // not settled here: did the chain take it all the same (the facilitator's answer was lost)?
    const [head] = await rpc([['eth_blockNumber', []]]), from = '0x' + Math.max(0, Number(BigInt(head)) - BACK).toString(16);
    const [logs] = await rpc([['eth_getLogs', [{address: USDG, topics: [AUTH_USED, word(t.from), t.nonce], fromBlock: from, toBlock: head}]]]), tx = Array.isArray(logs) && logs.length === 1 ? logs[0].transactionHash : null;
    if (!/^0x[0-9a-f]{64}$/i.test(tx || '')) return null;
    const [rc, block] = await rpc([['eth_getTransactionReceipt', [tx]], ['eth_getBlockByNumber', [logs[0].blockNumber, false]]]);
    if (rc?.status !== '0x1' || Number(BigInt(block?.timestamp ?? 0)) * 1000 < Number(row.at) - 15_000) return null;   // taken before this buyer ever sent it: not theirs to claim
    const paid = rc.logs.some(l => low(l.address) === USDG && l.topics?.[0] === TRANSFER && low(l.topics[1]) === word(t.from) && low(l.topics[2]) === word(payTo) && BigInt(l.data) === BigInt(t.value));
    if (!paid) return null;
    await db.prepare('INSERT INTO x402_claims (id, path, at, token, tx) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tx=excluded.tx WHERE x402_claims.tx IS NULL AND x402_claims.path=excluded.path').bind(t.id, path, now, 'again', tx).run();
    return {tx, version: row.version};
  } catch { return null; }
}
