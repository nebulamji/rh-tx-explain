import {siweText, NEVER} from './siwe-text.mjs';
import {combinedCondition} from './spend-ledger.mjs';
// Spend control for Sign in with Orbio (orbio.mjs). KB 11-25: "we don't want someone burning 50,000 credits on one call."
// Every Orbio call a Cat makes is capped twice: by max_cost, which Orbio enforces before it runs anything, and by its
// holder's own budget (daily, monthly and per call, in USD, signed like connect), which the City enforces before it
// calls. A call reserves its whole cap in one conditional statement, so parallel calls can never pass the budget
// together; the reservation then settles to what Orbio says the call cost, or stays at the cap when Orbio does not say.
// Amounts are integer micro-USD (1 CREDIT = $1 of Orbio usage = 1,000,000). The app's fee is charged on top of what
// Orbio charges, so a budget counts it. A budget binds to the holder, the control fingerprint and the ownership epoch,
// and spend is summed per holder: after a sale the buyer starts at the defaults and from zero, never the seller's.

export const MICRO = 1_000_000, BPS = 10_000;
export const APP_FEE_BPS = 1000; // the City's Orbio app was registered at 10% (11-25); used only when Orbio's own read of the rate is missing
export const DEFAULT_BUDGET = Object.freeze({daily: 1_000_000, monthly: 10_000_000, perCall: 250_000});
export const BUDGET_CEILING = Object.freeze({daily: 250_000_000, monthly: 2_500_000_000, perCall: 5_000_000});
export const BUDGET_WINDOW_S = 900;
// Schemas, also in migrations/0005-orbio-spend.sql. seq orders a Cat's receipts; at alone is not unique.
export const SPEND_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_spend(seq INTEGER PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, at INTEGER NOT NULL,
 kind TEXT NOT NULL, name TEXT NOT NULL, max_cost INTEGER NOT NULL, cost INTEGER, ok INTEGER, fee_bps INTEGER NOT NULL, via TEXT NOT NULL)`;
export const SPEND_INDEX_SQL = 'CREATE INDEX IF NOT EXISTS njc_orbio_spend_cat ON njc_orbio_spend(cat, holder, at)';
export const BUDGETS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_budgets(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, daily INTEGER NOT NULL, monthly INTEGER NOT NULL, per_call INTEGER NOT NULL, at INTEGER NOT NULL)`;
export const BALANCE_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_balance(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, available INTEGER,
 used INTEGER, fee_bps INTEGER, at INTEGER NOT NULL)`;

const lower = a => String(a || '').toLowerCase();
const missing = e => /no such table/i.test(e?.message || '');
// What a row counts against a budget: Orbio's cost when it said, else the whole cap, plus the app fee, rounded up.
export const charged = (micro, feeBps) => Math.floor((Number(micro) * (BPS + Number(feeBps)) + BPS - 1) / BPS);
const CHARGED_SQL = '(COALESCE(cost,max_cost)*(10000+fee_bps)+9999)/10000';
// $1.00, $0.25, $0.000013: at least two decimals, never exponent notation.
export function usd(micro) {
  const n = Math.max(0, Math.round(Number(micro) || 0)), f = String(n % MICRO).padStart(6, '0').replace(/0+$/, '');
  return Math.floor(n / MICRO) + '.' + f.padEnd(2, '0');
}
// max_cost as Orbio takes it: CREDIT, a fixed six-decimal string.
export const credit = micro => Math.floor(micro / MICRO) + '.' + String(micro % MICRO).padStart(6, '0');
export function parseUsd(v, what) {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^\d{1,7}(\.\d{1,6})?$/.test(s)) throw Error(what + ' is a dollar amount such as 1 or 0.25 (at most six decimals).');
  const [w, f = ''] = s.split('.'); return Number(w) * MICRO + Number(f.padEnd(6, '0'));
}
export const dayStart = s => s - (s % 86400);
export function monthStart(s, next = 0) { const d = new Date(s * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + next, 1) / 1000; }

export const budgetMessage = ({cat, fingerprint, holder, daily, monthly, perCall, at}) => siweText({address: holder, at, ttl: BUDGET_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} may spend from my own Orbio balance up to $${usd(daily)} a UTC day, $${usd(monthly)} a UTC month and $${usd(perCall)} a call, New Jazz City's Orbio app fee included.${NEVER}`,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`]});

// The holder's budget while the holder, fingerprint and epoch it was signed under still hold; otherwise the defaults.
export async function loadBudget(db, cat, {holder, fingerprint, epoch}) {
  let row = null;
  try { row = await db.prepare('SELECT holder,fingerprint,epoch,daily,monthly,per_call,at FROM njc_orbio_budgets WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (!missing(e)) throw e; }
  if (row && row.holder === lower(holder) && row.fingerprint === lower(fingerprint) && String(row.epoch) === String(epoch))
    return {daily: row.daily, monthly: row.monthly, perCall: row.per_call, source: 'holder', at: row.at};
  return {...DEFAULT_BUDGET, source: 'default', at: null};
}
async function spentSince(db, cat, holder, since) {
  try { const r = await db.prepare(`SELECT COALESCE(SUM(${CHARGED_SQL}),0) n FROM njc_orbio_spend WHERE cat=? AND holder=? AND at>=?`).bind(Number(cat), lower(holder), since).first(); return Number(r?.n || 0); }
  catch (e) { if (missing(e)) return 0; throw e; }
}
// The budget and what is left of it now, in micro-USD.
export async function budgetNow(db, cat, ctl, now) {
  const b = await loadBudget(db, cat, ctl), d = dayStart(now), m = monthStart(now);
  const [today, month] = await Promise.all([spentSince(db, cat, ctl.holder, d), spentSince(db, cat, ctl.holder, m)]);
  return {...b, today, month, left: Math.max(0, Math.min(b.perCall, b.daily - today, b.monthly - month)), dayEnds: d + 86400, monthEnds: monthStart(now, 1)};
}
export const budgetView = (b, cat) => ({source: b.source, daily: usd(b.daily), monthly: usd(b.monthly), perCall: usd(b.perCall), includesAppFee: true,
  spent: {today: usd(b.today), thisMonth: usd(b.month)}, left: {today: usd(Math.max(0, b.daily - b.today)), thisMonth: usd(Math.max(0, b.monthly - b.month)), nextCall: usd(b.left)},
  resets: {day: new Date(b.dayEnds * 1000).toISOString(), month: new Date(b.monthEnds * 1000).toISOString(), timezone: 'UTC'},
  set: `GET /cat/${cat}/orbio/budget?daily=1&monthly=10&perCall=0.25 for the text the holder signs; POST it back with {daily, monthly, perCall, at, signature} within 15 minutes.`});
// Why a call was refused, in the holder's terms.
export function budgetRefusal(cat, b) {
  const why = b.today >= b.daily ? `today's budget is spent ($${usd(b.today)} of $${usd(b.daily)}; it resets at 00:00 UTC)`
    : b.month >= b.monthly ? `this month's budget is spent ($${usd(b.month)} of $${usd(b.monthly)}; it resets on the 1st, UTC)`
    : `this call's cap would pass what is left ($${usd(b.left)} for the next call)`;
  return Object.assign(Error(`JazzCat #${cat}'s Orbio budget: ${why}. Nothing was called or spent. Its holder sets the budget at /cat/${cat}/orbio/budget.`), {status: 402, degraded: true});
}

export function resolveBudget(q, cur) {
  const pick = (k, label) => q?.[k] == null || q[k] === '' ? cur[k] : parseUsd(q[k], label);
  const b = {daily: pick('daily', 'daily'), monthly: pick('monthly', 'monthly'), perCall: pick('perCall', 'perCall')};
  for (const k of ['daily', 'monthly', 'perCall']) if (b[k] < 1000 || b[k] > BUDGET_CEILING[k]) throw Error(`${k} is from $0.001 to $${usd(BUDGET_CEILING[k])}.`);
  if (b.perCall > b.daily || b.daily > b.monthly) throw Error('perCall must be at most daily, and daily at most monthly.');
  return b;
}
export async function saveBudget(db, cat, ctl, b, at) {
  await db.prepare(BUDGETS_SQL).run();
  // Only a newer signature replaces a budget, so a replayed older text cannot put back a higher one.
  const r = await db.prepare(`INSERT INTO njc_orbio_budgets(cat,holder,fingerprint,epoch,daily,monthly,per_call,at) VALUES (?,?,?,?,?,?,?,?)
   ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,epoch=excluded.epoch,daily=excluded.daily,monthly=excluded.monthly,per_call=excluded.per_call,at=excluded.at
   WHERE njc_orbio_budgets.holder<>excluded.holder OR njc_orbio_budgets.fingerprint<>excluded.fingerprint OR njc_orbio_budgets.epoch<>excluded.epoch OR njc_orbio_budgets.at<excluded.at`)
    .bind(Number(cat), lower(ctl.holder), lower(ctl.fingerprint), String(ctl.epoch), b.daily, b.monthly, b.perCall, at).run();
  if (!r?.meta?.changes) throw Error('A budget signed at the same time or later is already set; sign a fresh text from GET /cat/' + cat + '/orbio/budget.');
}

// Reserve a call's whole cap, in one statement that holds only if the day and the month still have room.
// cap (micro-USD, optional): the holder's signed daily cap across every kind of spend (spend-ledger.mjs), checked in the
// same statement.
export async function reserve(db, {cat, holder, kind, name, maxCost, feeBps, via, now, budget, cap = null}) {
  await db.prepare(SPEND_SQL).run(); await db.prepare(SPEND_INDEX_SQL).run();
  const c = charged(maxCost, feeBps), h = lower(holder);
  if (c > budget.perCall) return null;
  const sum = `(SELECT COALESCE(SUM(${CHARGED_SQL}),0) FROM njc_orbio_spend WHERE cat=? AND holder=? AND at>=?)`;
  const extra = cap == null ? {sql: '', binds: []} : combinedCondition(cat, h, now, c, cap);
  const r = await db.prepare(`INSERT INTO njc_orbio_spend(cat,holder,at,kind,name,max_cost,cost,ok,fee_bps,via) SELECT ?,?,?,?,?,?,NULL,NULL,?,? WHERE ${sum} + ? <= ? AND ${sum} + ? <= ?${extra.sql}`)
    .bind(Number(cat), h, now, kind, name, maxCost, feeBps, via, Number(cat), h, dayStart(now), c, budget.daily, Number(cat), h, monthStart(now), c, budget.monthly, ...extra.binds).run();
  return r?.meta?.changes === 1 ? Number(r.meta.last_row_id) : null;
}
// ok 1: done, at Orbio's cost (null: Orbio did not say, so the cap stays charged). ok 0 with cost 0: Orbio refused
// before running anything. ok 0 with cost null: unknown (a timeout), so the cap stays charged.
export const settle = (db, seq, {ok, cost}) => db.prepare('UPDATE njc_orbio_spend SET ok=?,cost=? WHERE seq=?').bind(ok ? 1 : 0, cost == null ? null : Math.max(0, Math.round(cost)), seq).run();
// Nothing reached Orbio (the session could not be renewed): the reservation is withdrawn.
export const release = (db, seq) => db.prepare('DELETE FROM njc_orbio_spend WHERE seq=? AND ok IS NULL').bind(seq).run();

// The last balance Orbio reported for a Cat's connection (read when the Cat calls Orbio, never by a public page).
export async function saveBalance(db, cat, holder, {available, used, feeBps}, at) {
  await db.prepare(BALANCE_SQL).run();
  await db.prepare(`INSERT INTO njc_orbio_balance(cat,holder,available,used,fee_bps,at) VALUES (?,?,?,?,?,?)
   ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,available=excluded.available,used=excluded.used,fee_bps=excluded.fee_bps,at=excluded.at`)
    .bind(Number(cat), lower(holder), available ?? null, used ?? null, feeBps ?? null, at).run();
}
export async function loadBalance(db, cat, holder) {
  try { const r = await db.prepare('SELECT holder,available,used,fee_bps,at FROM njc_orbio_balance WHERE cat=?').bind(Number(cat)).first(); return r && r.holder === lower(holder) ? r : null; }
  catch (e) { if (missing(e)) return null; throw e; }
}

const sha256 = async s => '0x' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
// The ledger's rule line (shown in a Cat's record under compute.rule).
export const SPEND_RULE = 'Each call is charged at what Orbio said it cost, or at its whole cap (max_cost) when Orbio did not say, plus Jazz.Bot\'s Orbio app fee. Each settled row is hashed with the one before (sha256 over seq-ordered fields).';
// A Cat's compute receipts, in order: each settled row hashed with the one before into one head, like the Book. A row
// still running is listed apart and joins the chain once it settles.
export async function spendLedger(db, cat, {limit = 50} = {}) {
  let rows = [];
  try { rows = (await db.prepare('SELECT seq,cat,holder,at,kind,name,max_cost,cost,ok,fee_bps,via FROM njc_orbio_spend WHERE cat=? ORDER BY seq').bind(Number(cat)).all()).results || []; }
  catch (e) { if (!missing(e)) throw e; }
  let head = '0x' + '0'.repeat(64), n = 0, spent = 0;
  const receipts = [], pending = [], byKind = {model: {calls: 0, usd: 0}, tool: {calls: 0, usd: 0}};
  for (const r of rows) {
    const c = charged(r.cost ?? r.max_cost, r.fee_bps), at = new Date(r.at * 1000).toISOString();
    spent += c; if (byKind[r.kind]) { byKind[r.kind].calls++; byKind[r.kind].usd += c; }
    const row = {kind: r.kind, name: r.name, at, holder: r.holder, maxCost: usd(r.max_cost), cost: r.cost == null ? null : usd(r.cost), charged: usd(c), feeBps: r.fee_bps,
      ok: r.ok == null ? null : !!r.ok, via: r.via};
    if (r.ok == null) { pending.push({seq: r.seq, ...row}); continue; }
    head = await sha256([head, ++n, r.cat, r.holder, r.at, r.kind, r.name, r.max_cost, r.cost ?? '', r.ok, r.fee_bps, r.via].join('|'));
    receipts.push({n, seq: r.seq, ...row, hash: head});
  }
  return {calls: rows.length, settled: n, spentUsd: usd(spent), byKind: {model: {calls: byKind.model.calls, usd: usd(byKind.model.usd)}, tool: {calls: byKind.tool.calls, usd: usd(byKind.tool.usd)}},
    head, receipts: receipts.slice(-limit), pending,
    rule: SPEND_RULE};
}
