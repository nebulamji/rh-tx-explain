// P1-6 (KB plan "Cats enter the City"): one daily spend ledger per Cat, enforced on the server across every kind of spend
// the City makes for a Cat. Orbio compute stays in njc_orbio_spend (its own signed budget still applies); everything else a
// Cat spends goes in njc_cat_spend: City Jobs it funds, trades, gas the station pays and bills, paid reads.
// The cap is the holder's own signed maxSpendUsdgPerDay (newjazzcity.pages.dev/api/city/modes, table cat_modes in this same
// D1), bound to the Cat's control fingerprint: a sale or buyback voids it and the next holder starts with none.
// No signed cap: Orbio keeps only its own budget, and nothing else may spend for the Cat at all.
// A reservation holds only if, in the same statement, today's total across both tables plus it stays within the cap, so
// parallel spends of any kind can never pass the cap together. Amounts are integer micro-USD (1 USDG = 1,000,000).
// Days are UTC, like the Orbio budget's.

// compute: a Cat's thinking on a pool the City reserves for itself (brain.mjs: the holder's Moth key), beside Orbio's own table.
export const KINDS = ['job', 'trade', 'gas', 'read', 'compute'];
export const LEDGER_SQL = `CREATE TABLE IF NOT EXISTS njc_cat_spend(seq INTEGER PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
 fingerprint TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, micro INTEGER NOT NULL, ok INTEGER)`;
export const LEDGER_INDEX_SQL = 'CREATE INDEX IF NOT EXISTS njc_cat_spend_cat ON njc_cat_spend(cat, holder, at)';
const ORBIO_CHARGED = '(COALESCE(cost,max_cost)*(10000+fee_bps)+9999)/10000'; // as orbio-budget.mjs counts a row
const lower = a => String(a || '').toLowerCase();
export const dayStart = s => s - (s % 86400);
const MICRO = 1_000_000;
const usd = m => m == null ? null : (Math.round(m) / MICRO).toFixed(Math.round(m) % 10000 ? 6 : 2);

// Today's spend in one place, as SQL fragments over (cat, holder, since): Orbio (reserved or settled; a refused call that
// cost nothing counts 0) and the rest (reserved or done; a released reservation is gone).
const ORBIO_SUM = `(SELECT COALESCE(SUM(${ORBIO_CHARGED}),0) FROM njc_orbio_spend WHERE cat=? AND holder=? AND at>=?)`;
const OTHER_SUM = `(SELECT COALESCE(SUM(micro),0) FROM njc_cat_spend WHERE cat=? AND holder=? AND at>=? AND (ok IS NULL OR ok=1))`;
export const sumArgs = (cat, holder, now) => [Number(cat), lower(holder), dayStart(now)];

async function ensure(db) {
  await db.prepare(LEDGER_SQL).run(); await db.prepare(LEDGER_INDEX_SQL).run();
  // The Orbio table may not exist yet on a fresh database; the sums read it.
  await db.prepare(`CREATE TABLE IF NOT EXISTS njc_orbio_spend(seq INTEGER PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, at INTEGER NOT NULL,
 kind TEXT NOT NULL, name TEXT NOT NULL, max_cost INTEGER NOT NULL, cost INTEGER, ok INTEGER, fee_bps INTEGER NOT NULL, via TEXT NOT NULL)`).run();
}

// The holder's signed daily cap in micro-USD, or null when there is none for the Cat's current control.
// ctl: {holder, fingerprint} (the Cat's control now).
// Fails closed: only a missing table (no modes were ever set on this database) reads as no cap. Any other storage error
// throws, so a spend is refused rather than let through without its cap.
export async function capFor(db, cat, ctl) {
  let row = null;
  try { row = await db.prepare('SELECT holder, epoch, params FROM cat_modes WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (/no such table/i.test(String(e?.message || e))) return null; throw Object.assign(Error('The Cat\'s daily cap could not be read just now, so nothing is spent. Try again.'), {status: 503, plain: true}); }
  if (!row || lower(row.holder) !== lower(ctl.holder) || lower(row.epoch) !== lower(ctl.fingerprint)) return null;
  let p = null; try { p = JSON.parse(row.params); } catch { throw Object.assign(Error('The Cat\'s signed modes could not be read, so nothing is spent.'), {status: 503, plain: true}); }
  const n = Number(p?.maxSpendUsdgPerDay);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * MICRO) : null;
}

export async function spendToday(db, cat, ctl, now) {
  await ensure(db);
  const a = sumArgs(cat, ctl.holder, now);
  const r = await db.prepare(`SELECT ${ORBIO_SUM} AS orbio, ${OTHER_SUM} AS other`).bind(...a, ...a).first();
  const cap = await capFor(db, cat, ctl), orbio = Number(r?.orbio || 0), other = Number(r?.other || 0);
  return {cap, orbio, other, total: orbio + other, left: cap == null ? null : Math.max(0, cap - orbio - other), day: new Date(dayStart(now) * 1000).toISOString().slice(0, 10)};
}
export const spendView = t => ({day: t.day, cap: usd(t.cap), spent: {orbio: usd(t.orbio), other: usd(t.other), total: usd(t.total)}, left: usd(t.left),
  rule: t.cap == null ? 'No daily cap is signed for this Cat: only its Orbio budget applies, and nothing else may spend for it.'
    : 'The holder\'s signed daily cap covers every spend the City makes for this Cat (Orbio, compute on Moth, jobs, trades, gas, reads), enforced before each one.'});

// Reserve a spend. Holds only if a signed cap exists and today's total (both tables) plus micro stays within it, in one
// statement. Returns {seq} or {refused: why}.
export async function reserveSpend(db, {cat, ctl, kind, ref, micro, now}) {
  if (!KINDS.includes(kind)) throw Error('kind is one of ' + KINDS.join(', '));
  const m = Math.round(Number(micro));
  if (!Number.isSafeInteger(m) || m <= 0) throw Error('micro is a positive whole number of micro-USD');
  await ensure(db);
  const cap = await capFor(db, cat, ctl);
  if (cap == null) return {refused: `JazzCat #${cat} has no signed daily cap, so the City spends nothing for it beyond its Orbio budget.`};
  const a = sumArgs(cat, ctl.holder, now);
  const r = await db.prepare(`INSERT INTO njc_cat_spend(cat,holder,fingerprint,at,kind,ref,micro,ok) SELECT ?,?,?,?,?,?,?,NULL WHERE ${ORBIO_SUM} + ${OTHER_SUM} + ? <= ?`)
    .bind(Number(cat), lower(ctl.holder), lower(ctl.fingerprint), now, kind, String(ref).slice(0, 200), m, ...a, ...a, m, cap).run();
  if (r?.meta?.changes === 1) return {seq: Number(r.meta.last_row_id)};
  const t = await spendToday(db, cat, ctl, now);
  return {refused: `JazzCat #${cat}'s daily cap is $${usd(cap)}; $${usd(t.total)} is spent today, so $${usd(m)} more would pass it.`};
}
// ok: the spend happened (micro: what it really cost, if less). Not ok: it didn't, and the reservation stops counting.
export const settleSpend = (db, seq, {ok, micro = null}) =>
  db.prepare('UPDATE njc_cat_spend SET ok=?, micro=COALESCE(?, micro) WHERE seq=?').bind(ok ? 1 : 0, micro == null ? null : Math.max(0, Math.round(micro)), seq).run();

// For orbio-budget.mjs reserve(): the extra condition that keeps an Orbio call inside the combined cap, and its binds.
export const combinedCondition = (cat, holder, now, charge, cap) => ({sql: ` AND ${ORBIO_SUM} + ${OTHER_SUM} + ? <= ?`, binds: [...sumArgs(cat, holder, now), ...sumArgs(cat, holder, now), charge, cap]});
