// The City settler's queue, the worker's half (demand 12-10; laptop: "we settle our own payments" while the partner facilitator's
// relayer has no gas). A City part the facilitator couldn't settle, for a payment already verified, is queued here; the box's
// settler (jobs/city-settler) submits the buyer's own signed authorization with house v2 paying the gas, after checking it all
// again itself (the payee, the signature, the window, the chain, and for a GPU part that its booking still owes it). The same
// table as the site's (functions/_lib/settle-queue.js) and the box's: one row per payer + nonce.
export const QUEUE_SQL = 'CREATE TABLE IF NOT EXISTS njc_settle_queue(id TEXT PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL, role TEXT, payer TEXT NOT NULL, ' +
  'pay_to TEXT NOT NULL, value TEXT NOT NULL, valid_after TEXT NOT NULL, valid_before INTEGER NOT NULL, nonce TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL, ' +
  'tx TEXT, why TEXT, gas TEXT, next_at INTEGER, at INTEGER NOT NULL, done_at INTEGER, UNIQUE(payer, nonce))';
const low = v => String(v ?? '').toLowerCase();

/** Queue one verified authorization for the box (idempotent on payer + nonce). Waits for nothing: the GPU's margin round reads the
 *  chain for it, as it does for one the facilitator settled. */
export async function queueSettle(db, {source, sourceId, role = null, authorization: a, signature, now = Date.now()}) {
  if (!db?.prepare) return {unqueued: true};
  await db.prepare(QUEUE_SQL).run();
  const r = await db.prepare('INSERT OR IGNORE INTO njc_settle_queue(id,source,source_id,role,payer,pay_to,value,valid_after,valid_before,nonce,signature,status,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind('sq_' + low(a.nonce).slice(2, 26) + low(a.from).slice(2, 10), source, String(sourceId), role, low(a.from), low(a.to), String(a.value), String(a.validAfter),
      Number(a.validBefore), low(a.nonce), String(signature), 'queued', Math.floor(now / 1000)).run();
  return {queued: (r?.meta?.changes ?? r?.changes) === 1};
}
