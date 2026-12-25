// One $JAZZ burn pays for one thing (Codex review b7479b4, P1): a burn receipt that qualifies a market listing could also
// qualify a Compute Desk member booking or a reservation. Every workflow that accepts a JAZZ.burn receipt claims it here
// first, in one shared table, so the same burn can't be counted by two of them. Burns those workflows took before this
// table existed are still in their own tables, so a new claim checks those too.
export const BURN_CLAIMS_SQL = 'CREATE TABLE IF NOT EXISTS njc_burn_claims(tx TEXT PRIMARY KEY, use TEXT NOT NULL, who TEXT NOT NULL, wei TEXT NOT NULL, usdg_micro INTEGER NOT NULL, at INTEGER NOT NULL)';
const missing = e => /no such table/i.test(e?.message || '');
const low = a => String(a || '').toLowerCase();

// Was this burn taken by a workflow before the shared table (compute fills and reservations)?
export async function burnTakenBefore(db, tx) {
  for (const q of ['SELECT 1 x FROM njc_compute_fills WHERE fee_tx=?', 'SELECT 1 x FROM njc_compute_reservations WHERE burn_tx=?']) {
    try { if (await db.prepare(q).bind(low(tx)).first()) return true; } catch (e) { if (!missing(e)) throw e; }
  }
  return false;
}
// Claim a burn for one use. true when this call took it; false when anything already had it.
export async function claimBurn(db, tx, use, {who = '', wei = '0', usdgMicro = 0, at = Math.floor(Date.now() / 1000)} = {}) {
  await db.prepare(BURN_CLAIMS_SQL).run();
  if (await burnTakenBefore(db, tx)) return false;
  const r = await db.prepare('INSERT OR IGNORE INTO njc_burn_claims(tx,use,who,wei,usdg_micro,at) VALUES (?,?,?,?,?,?)').bind(low(tx), use, low(who), String(wei), Number(usdgMicro), at).run();
  return Number(r?.meta?.changes ?? r?.changes ?? 0) === 1; // D1's meta.changes (node:sqlite fakes give changes)
}
// What a burn already paid for: the use that claimed it, 'compute_fill' or 'compute_reserve' for older takes, or null.
export async function burnUse(db, tx) {
  try { const r = await db.prepare('SELECT use FROM njc_burn_claims WHERE tx=?').bind(low(tx)).first(); if (r?.use) return r.use; } catch (e) { if (!missing(e)) throw e; }
  for (const [q, use] of [['SELECT 1 x FROM njc_compute_fills WHERE fee_tx=?', 'compute_fill'], ['SELECT 1 x FROM njc_compute_reservations WHERE burn_tx=?', 'compute_reserve']]) {
    try { if (await db.prepare(q).bind(low(tx)).first()) return use; } catch (e) { if (!missing(e)) throw e; }
  }
  return null;
}
// Claim a burn and write the row it pays for in one D1 batch (one transaction): an interrupted request can't leave a
// claim with no booking behind it (Codex a89e838). A plain INSERT, so a burn already claimed rolls the whole batch back.
// true when both went in; false when the burn was already used (by anything) or the row already existed.
export async function claimBurnWith(db, tx, use, {who = '', wei = '0', usdgMicro = 0, at = Math.floor(Date.now() / 1000)} = {}, row) {
  await db.prepare(BURN_CLAIMS_SQL).run();
  if (await burnTakenBefore(db, tx)) return false;
  const claim = db.prepare('INSERT INTO njc_burn_claims(tx,use,who,wei,usdg_micro,at) VALUES (?,?,?,?,?,?)').bind(low(tx), use, low(who), String(wei), Number(usdgMicro), at);
  try {
    if (typeof db.batch === 'function') await db.batch([claim, row]);
    else { await claim.run(); try { await row.run(); } catch (e) { await releaseBurn(db, tx, use); throw e; } }
  } catch (e) { if (/UNIQUE|constraint/i.test(String(e?.message || e))) return false; throw e; }
  return true;
}
// Give a claim back (only the use that took it can).
export async function releaseBurn(db, tx, use) {
  await db.prepare('DELETE FROM njc_burn_claims WHERE tx=? AND use=?').bind(low(tx), use).run().catch(() => null);
}
