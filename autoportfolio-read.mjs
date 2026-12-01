// Paper autoportfolio on the Cat record and in the City feed (CAT-PLAN Lane 4; quant's runner, jc-jobs autoportfolio/).
// The box runner writes each Cat's paper book and hash-chained receipts to this worker's KV (autoportfolio:cat:<n>) and the
// City's latest paper fills (autoportfolio:events). This reads them back for the public record and feed. Read only: paper
// trades move nothing, and every row says so.
//
// Public = results and records, never rules (KB 11-25, binding: a Cat's strategy is never public). So the public rows carry
// when, which Cat, what kind (a paper fill or a refusal) and the receipt's hash chain: never the coin, the side, the size or
// the reason, and never the positions. The holder's own detailed view comes through the holder-gated MCP.
export const PAPER_LABEL = 'Paper trades: nothing was sent. Not financial advice.';
export const GUARD_RESOLVER = '0x72f131f6dbf783e8ff002d4a27db15f6a9133f28', GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';   // the resolver the runner reads
const HEX64 = /^[0-9a-f]{64}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);
const lower = a => String(a || '').toLowerCase();

// The Cat's control now, from the same resolver the runner binds its eras to (guard v2's): {root, fingerprint}.
export async function guardControlOf(n, rpc) {
  const [r] = await rpc([['eth_call', [{to: GUARD_RESOLVER, data: '0x8127a896' + GENESIS.slice(2).padStart(64, '0') + BigInt(n).toString(16).padStart(64, '0')}, 'latest']]]);
  if (typeof r !== 'string' || r.length < 2 + 64 * 2) throw Error('no control read');
  return {root: ('0x' + r.slice(26, 66)).toLowerCase(), fingerprint: ('0x' + r.slice(66, 130)).toLowerCase()};
}

// One receipt, as the public sees it: when, which Cat, what kind, and its place in the hash chain.
export function paperRow(x) {
  if (!x || typeof x !== 'object' || !ISO.test(String(x.at))) return null;
  return {at: String(x.at), kind: x.kind === 'paper-fill' ? 'paper-fill' : 'refused', cat: num(x.cat),
    hash: HEX64.test(String(x.hash)) ? String(x.hash) : null, prev: HEX64.test(String(x.prev)) ? String(x.prev) : null};
}

// The Cat record's paper part: only while the book belongs to the Cat's controller right now (holder and control era read
// live, from the runner's resolver), and only the receipts of that era: from the first receipt stamped with it (anything
// before is not provably this holder's). A failed read, a mismatch or an unstamped book shows nothing.
export async function paperRecord(env, n, {controlOf} = {}) {
  if (!controlOf) return null;
  const v = env?.USAGE ? await env.USAGE.get('autoportfolio:cat:' + n, 'json').catch(() => null) : null;
  if (!v || Number(v.cat) !== Number(n) || v.paper !== true || !v.book?.epoch || !v.book?.holder) return null;
  const c = await controlOf(Number(n)).catch(() => null);
  if (!c || lower(c.root) !== lower(v.book.holder) || lower(c.fingerprint) !== lower(v.book.epoch)) return null;
  const all = Array.isArray(v.receipts) ? v.receipts : [], era = lower(v.book.epoch);
  const from = all.findIndex(r => lower(r?.epoch) === era);
  const mine = from < 0 ? [] : all.slice(from).filter(r => !r?.epoch || lower(r.epoch) === era);
  const rows = mine.map(paperRow).filter(Boolean);
  return {paper: true, label: PAPER_LABEL, fills: rows.filter(r => r.kind === 'paper-fill').length, refusals: rows.filter(r => r.kind === 'refused').length,
    lastAt: rows.at(-1)?.at ?? null, recent: rows.slice(-20).reverse()};
}

export async function paperEvents(env, limit) {
  const want = Math.trunc(Number(limit)), n = want >= 1 ? Math.min(200, want) : 50;   // 1..200; missing, zero, negative or junk = 50
  const v = env?.USAGE ? await env.USAGE.get('autoportfolio:events', 'json').catch(() => null) : null;
  const items = (v?.paper === true && Array.isArray(v.events) ? v.events : []).map(paperRow).filter(r => r && r.kind === 'paper-fill');
  return {paper: true, label: PAPER_LABEL, items: items.slice(-n).reverse()};
}
