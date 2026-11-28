// One-time credits for sold sets (review 2026-11-28 #6). A sold set now plays only after the buyer's payment settles, so a
// set that fails AFTER that has been paid for. The buyer gets a credit: the same set, for the same Cat and the same
// arguments, played again free once, within 7 days. The credit id is random (128 bits) and returned only to the payer in
// the failed answer; it can't buy anything else. Redeeming is one atomic UPDATE, so a credit plays at most once, and a
// replay that fails again gives the credit back.

export const CREDITS_SQL = 'CREATE TABLE IF NOT EXISTS njc_set_credits (id TEXT PRIMARY KEY, cat INTEGER NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, payer TEXT, tx TEXT, at INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER, holder TEXT, fingerprint TEXT, epoch TEXT)';
export const CREDIT_TTL_S = 7 * 86400;
// The same CORS as the paid routes (worker.mjs H402): a browser buyer must be able to read its credit and its replay (Codex #253).
const H = {'content-type': 'application/json', 'cache-control': 'private, no-store', 'access-control-allow-origin': '*', 'vary': 'X-Set-Credit, X-Payment, Payment-Signature'};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: H});
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
// The arguments a set was bought with, as one canonical string (sorted keys), hashed.
async function argsKey(args) {
  const canon = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : Array.isArray(v) ? v.map(canon) : v);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canon(args ?? {}))))));
}
const ensure = async db => { await db.prepare(CREDITS_SQL).run(); for (const c of ['holder', 'fingerprint', 'epoch']) { try { await db.prepare(`ALTER TABLE njc_set_credits ADD COLUMN ${c} TEXT`).run(); } catch {} } };

// The answer to a set that failed after its payment settled: the error, the payment, and the credit.
// seller: who sold it (holder, control fingerprint, epoch): a replay runs only while that is still who holds the Cat (Codex #253).
export async function issueSetCredit(db, {cat, name, args, seller, payment, error}, now = Math.floor(Date.now() / 1000)) {
  const id = hex(crypto.getRandomValues(new Uint8Array(16)));
  let credit = null;
  try {
    await ensure(db);
    if (!seller?.holder || !seller?.fingerprint || seller?.epoch == null) throw Error('no seller');
    await db.prepare('INSERT INTO njc_set_credits (id, cat, name, args, payer, tx, at, expires, used, holder, fingerprint, epoch) VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?)')
      .bind(id, Number(cat), String(name), await argsKey(args), payment?.payer ?? null, payment?.tx ?? null, now, now + CREDIT_TTL_S,
        String(seller.holder).toLowerCase(), String(seller.fingerprint).toLowerCase(), String(seller.epoch)).run();
    credit = {id, expires: new Date((now + CREDIT_TTL_S) * 1000).toISOString(), use: 'Call the same URL again with the header X-SET-CREDIT: <id> to play this same set free, once.'};
  } catch {}
  return json({error: `The set failed after your payment settled (${String(error).slice(0, 200)}). ` +
    (credit ? 'Your payment holds a one-time credit for this same set: replay it with X-SET-CREDIT.' : 'Keep the payment tx: the City can check it against this sale.'),
    paid: true, payment, ...(credit ? {credit} : {})}, 502);
}

// Replay a set on a credit: same Cat, same set, same arguments, unused and unexpired; one atomic claim; the credit comes
// back if the replay fails too.
// argsFor(holder): the request's arguments checked for the holder the sale was made under (creditArgs). current(): who holds
// the Cat now {holder, fingerprint, epoch}. play(args): the set. No offer is needed: a paid credit outlives a withdrawn one.
export async function redeemSetCredit(db, id, {cat, name}, {argsFor, current, play}, now = Math.floor(Date.now() / 1000)) {
  if (!/^[0-9a-f]{32}$/.test(String(id || ''))) return json({error: 'X-SET-CREDIT is the 32-character id from a failed sale.', paid: false}, 400);
  try { await ensure(db); } catch { return json({error: 'Credits are unavailable right now. Nothing was played.', paid: false}, 503); }
  const row = await db.prepare('SELECT * FROM njc_set_credits WHERE id=?').bind(id).first();
  if (!row || row.used != null || row.expires < now) return json({error: 'No unused credit with that id (it was used, expired, or never issued). Nothing was played.', paid: false}, 409);
  let args; try { args = row.holder ? argsFor(row.holder) : null; } catch (e) { return json({error: String(e?.message || e), paid: false}, e?.status || 400); }
  if (row.cat !== Number(cat) || row.name !== String(name) || !args || row.args !== await argsKey(args))
    return json({error: 'This credit is for another set or other arguments: the same Cat, set and arguments it was bought for. Nothing was played.', paid: false}, 409);
  // The seller's Orbio balance plays the replay: only while the Cat is still held under the sale's control (Codex #253).
  let now2; try { now2 = await current(); } catch { return json({error: 'Control of the Cat could not be read just now. Nothing was played; the credit is still yours.', paid: false}, 503); }
  if (String(now2?.holder || '').toLowerCase() !== row.holder || String(now2?.fingerprint || '').toLowerCase() !== row.fingerprint || String(now2?.epoch) !== row.epoch)
    return json({error: 'The Cat has changed hands since this sale, so its new holder\'s balance can\'t replay it. Nothing was played. Keep the payment tx: it went to the Cat\'s own wallet.', paid: false, payment: {tx: row.tx}}, 409);
  const took = await db.prepare('UPDATE njc_set_credits SET used=? WHERE id=? AND used IS NULL').bind(now, id).run();
  if (!took?.meta?.changes) return json({error: 'This credit was just used. Nothing was played.', paid: false}, 409);
  let result;
  try { result = await play(args); }
  catch (e) {
    await db.prepare('UPDATE njc_set_credits SET used=NULL WHERE id=? AND used=?').bind(id, now).run().catch(() => {});
    return json({error: `The replay failed too (${String(e?.message || e).slice(0, 200)}); the credit is still yours.`, paid: true, credit: {id, expires: new Date(row.expires * 1000).toISOString()}}, 502);
  }
  return json({...result, payment: {paidWith: 'credit', credit: id, tx: row.tx, payer: row.payer}});
}
