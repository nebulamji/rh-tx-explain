// Granted signers on JazzCat wallets, read from the City's database (KB 12-04, pq-perm-d1). Tokenbound AccountV3 emits
// PermissionUpdated(owner, caller, bool) with no indexed field, so finding a wallet's grants takes eth_getLogs over the wallet's
// whole life, and wide log reads from Cloudflare are the known failure: they made wallet_pq_check fail about half of first calls
// after ~20 s. So the box reads them (scripts/perm-sweep.mjs, run by the approvals sweep every 10 minutes) and records every
// PermissionUpdated a Cat wallet emitted, plus how far it has read; the worker takes the candidates from here and confirms each
// still-granted one with one cheap eth_call, permissions(owner, caller) on the wallet (pq-check.mjs confirmGrants). The worker
// never reads logs for this.
export const PERMISSION_UPDATED = '0x394777a58092892d136a90c4bb7e4350c72ac50fba6a0208128677f36527dcf5'; // PermissionUpdated(address,address,bool)
export const CAT_WALLETS_FROM = 115_000_000; // no JazzCat wallet existed before this block (the first was created at 115,882,228)
// migrations/0027-cat-permissions.sql, the same statements
export const PERM_SQL = [
  `CREATE TABLE IF NOT EXISTS njc_cat_permissions (wallet TEXT NOT NULL, cat INTEGER NOT NULL, owner TEXT NOT NULL, caller TEXT NOT NULL,
    granted INTEGER NOT NULL, block INTEGER NOT NULL, log_index INTEGER NOT NULL, tx TEXT NOT NULL, PRIMARY KEY (wallet, tx, log_index))`,
  'CREATE INDEX IF NOT EXISTS njc_cat_permissions_wallet ON njc_cat_permissions(wallet, block, log_index)',
  `CREATE TABLE IF NOT EXISTS njc_cat_permission_sweep (wallet TEXT PRIMARY KEY, cat INTEGER NOT NULL, through_block INTEGER NOT NULL)`];
import {GRANTS_UNREAD} from './pq-check.mjs';
export {GRANTS_UNREAD};
export const GRANTS_NOT_SWEPT = 'Granted signers: not read for this wallet. The City reads every JazzCat wallet\'s grants every 10 minutes; a wallet made in the last few minutes, or one that isn\'t a JazzCat\'s, isn\'t read.';

const lower = a => String(a ?? '').toLowerCase(), addrOf = w => '0x' + String(w).slice(24).toLowerCase();

/// The PermissionUpdated rows in `logs` emitted by a known Cat wallet. wallets: {address: {cat}}. Each log's data is three words
/// (owner, caller, granted); anything else is skipped.
export function permissionRows(logs, wallets) {
  const out = [];
  for (const l of logs || []) {
    const wallet = lower(l.address), w = wallets[wallet];
    if (!w || lower(l.topics?.[0]) !== PERMISSION_UPDATED) continue;
    const d = String(l.data || '').replace(/^0x/, '').match(/.{64}/g) || [];
    if (d.length !== 3 || !/^0{24}/.test(d[0]) || !/^0{24}/.test(d[1])) continue;
    out.push({wallet, cat: Number(w.cat), owner: addrOf(d[0]), caller: addrOf(d[1]), granted: BigInt('0x' + d[2]) === 0n ? 0 : 1,
      block: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex ?? 0)), tx: lower(l.transactionHash)});
  }
  return out;
}

const q = v => v == null ? 'NULL' : typeof v === 'number' ? String(Math.trunc(v)) : `'${String(v).replace(/'/g, "''")}'`;
/// The sweep's SQL (wrangler d1 execute --file): each event inserted once; each newly read wallet added with the block read up
/// to; then every wallet's through_block moved to `through`.
export function permissionSql(rows, {added = [], through}) {
  return [...rows.map(r => `INSERT OR IGNORE INTO njc_cat_permissions (wallet, cat, owner, caller, granted, block, log_index, tx) VALUES (${[r.wallet, r.cat, r.owner, r.caller, r.granted, r.block, r.logIndex, r.tx].map(q).join(', ')})`),
    ...added.map(w => `INSERT INTO njc_cat_permission_sweep (wallet, cat, through_block) VALUES (${q(lower(w.wallet))}, ${q(Number(w.cat))}, ${q(through)}) ON CONFLICT(wallet) DO UPDATE SET through_block=excluded.through_block`),
    ...(Number.isSafeInteger(through) ? [`UPDATE njc_cat_permission_sweep SET through_block=${q(through)} WHERE through_block<${q(through)}`] : [])];
}

/// The worker's read: a swept wallet's candidates (per owner and caller, the latest event, kept when it granted) and the block
/// the sweep has read up to. {unread} when the wallet isn't swept or the table can't be read: never "no grants" on a guess.
export async function permissionCandidates(db, wallet) {
  if (!db?.prepare) return {unread: GRANTS_UNREAD};
  let swept, rows;
  try {
    swept = await db.prepare('SELECT through_block FROM njc_cat_permission_sweep WHERE wallet=?').bind(lower(wallet)).first();
    if (!swept) return {unread: GRANTS_NOT_SWEPT};
    rows = (await db.prepare('SELECT owner, caller, granted, block, log_index FROM njc_cat_permissions WHERE wallet=? ORDER BY block, log_index').bind(lower(wallet)).all()).results || [];
  } catch { return {unread: GRANTS_UNREAD}; }
  const latest = new Map();
  for (const r of rows) latest.set(r.owner + ':' + r.caller, Number(r.granted) === 1);
  return {through: Number(swept.through_block), candidates: [...latest].filter(([, on]) => on).map(([k]) => { const [owner, caller] = k.split(':'); return {owner, caller}; })};
}
