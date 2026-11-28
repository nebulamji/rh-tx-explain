// The City round's dues (plan PLAN-2026-11-27-CATS-ENTER-THE-CITY, P3-13; KB 11-27): a Cat takes new work in New Jazz
// City's 10-minute round only while its Cat Calls ON days are paid, at $0.25 a day in $JAZZ. The holder (or the Cat's own
// wallet) sends the $JAZZ to JazzFeeFlow, whose permissionless burnHeld() burns it, and claims the days with the
// transaction (newjazzcity-site functions/_lib/calls-on.js: /api/calls/on). Days are prepaid and run out one a day; they
// stay with the Cat. Work a Cat already took is still delivered after its days run out, so no poster is left waiting.
// This module only reads what calls-on.js wrote (D1 njc-quest: cat_calls_on, cat_calls_on_pay). It sends, signs and moves
// nothing, and the house pays no one's dues.
export const USD_PER_DAY = 0.25, RULE = 'Cat Calls ON: $0.25 a day in $JAZZ, sent to JazzFeeFlow and burned';
const E18 = 10n ** 18n;
const missing = e => /no such table/i.test(e?.message || '');
const whole = wei => Number(BigInt(wei) / E18) + Number(BigInt(wei) % E18) / 1e18;

// The Cats among these whose days are paid at nowS (unix seconds). A missing table means nobody has paid yet.
export async function duesPaid(db, cats, nowS) {
  const ids = [...new Set(cats.map(Number).filter(Number.isInteger))];
  if (!ids.length) return new Set();
  try {
    const rows = (await db.prepare(`SELECT cat FROM cat_calls_on WHERE paid_until > ? AND cat IN (${ids.map(() => '?').join(',')})`).bind(nowS, ...ids).all()).results || [];
    return new Set(rows.map(r => Number(r.cat)));
  } catch (e) { if (missing(e)) return new Set(); throw e; }
}

// One Cat's dues for its record: paid until, days bought, $JAZZ paid in, and every payment with its transaction.
export async function catDues(db, cat, nowS = Math.floor(Date.now() / 1000)) {
  try {
    const row = await db.prepare('SELECT paid_until, days_total, jazz_total FROM cat_calls_on WHERE cat=?').bind(Number(cat)).first();
    const pays = (await db.prepare('SELECT tx, payer, jazz, usd_cents, days, block, at FROM cat_calls_on_pay WHERE cat=? ORDER BY at DESC LIMIT 50').bind(Number(cat)).all()).results || [];
    return {paid: (row?.paid_until ?? 0) > nowS, paidUntil: row ? new Date(row.paid_until * 1000).toISOString() : null,
      daysLeft: row ? Math.max(0, Math.ceil((row.paid_until - nowS) / 86400)) : 0, daysBought: row?.days_total ?? 0,
      jazzPaid: row ? whole(row.jazz_total) : 0,
      payments: pays.map(p => ({tx: p.tx, payer: p.payer, jazz: whole(p.jazz), usd: p.usd_cents / 100, days: p.days, block: p.block, at: new Date(p.at * 1000).toISOString()}))};
  } catch (e) { if (missing(e)) return {paid: false, paidUntil: null, daysLeft: 0, daysBought: 0, jazzPaid: 0, payments: []}; throw e; }
}

// All dues, for the City's revenue read: Cats paid now, days bought, $JAZZ and USD paid into JazzFeeFlow.
export async function duesTotals(db, nowS = Math.floor(Date.now() / 1000)) {
  try {
    const t = await db.prepare('SELECT COUNT(*) payments, COUNT(DISTINCT cat) cats, COALESCE(SUM(days),0) days, COALESCE(SUM(usd_cents),0) cents FROM cat_calls_on_pay').bind().first();
    const jazz = ((await db.prepare('SELECT jazz FROM cat_calls_on_pay').bind().all()).results || []).reduce((s, r) => s + BigInt(r.jazz), 0n);
    const on = await db.prepare('SELECT COUNT(*) n FROM cat_calls_on WHERE paid_until > ?').bind(nowS).first();
    return {catsPaidNow: Number(on?.n || 0), catsEver: Number(t?.cats || 0), payments: Number(t?.payments || 0), daysBought: Number(t?.days || 0),
      usd: Number(t?.cents || 0) / 100, jazzPaid: whole(jazz)};
  } catch (e) { if (missing(e)) return {catsPaidNow: 0, catsEver: 0, payments: 0, daysBought: 0, usd: 0, jazzPaid: 0}; throw e; }
}
