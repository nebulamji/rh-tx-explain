// Paper autoportfolio on the Cat record and in the City feed (CAT-PLAN Lane 4; quant's runner, jc-jobs autoportfolio/).
// The box runner writes each Cat's paper book and hash-chained receipts to this worker's KV (autoportfolio:cat:<n>) and the
// City's latest paper fills (autoportfolio:events). This reads them back, shaped for the record and the feed. Read only:
// paper trades move nothing, and every row says so.
export const PAPER_LABEL = 'Paper trades: nothing was sent. Not financial advice.';
const ADDR = /^0x[0-9a-f]{40}$/;
const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);

// One receipt, shaped for a holder: when, what, how much, and why (a fill's reason, or the rule that refused it).
export function paperRow(x) {
  if (!x || typeof x !== 'object') return null;
  const token = String(x.fill?.token ?? x.intent?.token ?? '').toLowerCase();
  return {at: typeof x.at === 'string' ? x.at : null, kind: x.kind === 'paper-fill' ? 'paper-fill' : 'refused', cat: num(x.cat),
    side: ['buy', 'sell'].includes(x.fill?.side ?? x.intent?.side) ? (x.fill?.side ?? x.intent?.side) : null, token: ADDR.test(token) ? token : null,
    usdg: num(x.fill?.usdg), why: String(x.kind === 'paper-fill' ? x.intent?.reason ?? '' : x.why ?? '').slice(0, 200) || null,
    hash: /^[0-9a-f]{64}$/.test(String(x.hash)) ? x.hash : null, prev: /^[0-9a-f]{64}$/.test(String(x.prev)) ? x.prev : null};
}

export async function paperRecord(env, n) {
  const v = env?.USAGE ? await env.USAGE.get('autoportfolio:cat:' + n, 'json').catch(() => null) : null;
  if (!v || Number(v.cat) !== Number(n) || v.paper !== true) return null;
  const positions = Object.fromEntries(Object.entries(v.book?.positions || {}).filter(([a]) => ADDR.test(a))
    .map(([a, p]) => [a, {amount: num(p?.amount), costUsdg: num(p?.cost)}]));
  // Only the current holder's era: on a sale the record resets for the buyer, so receipts stamped with an earlier control
  // era (and everything before them) are not this holder's.
  const all = Array.isArray(v.receipts) ? v.receipts : [], era = v.book?.epoch;
  let from = 0;
  if (era) for (let i = all.length - 1; i >= 0; i--) if (all[i]?.epoch && all[i].epoch !== era) { from = i + 1; break; }
  return {paper: true, label: PAPER_LABEL, positions, realizedUsdg: num(v.book?.realizedUsdg) ?? 0,
    recent: all.slice(from).slice(-20).map(paperRow).filter(Boolean).reverse()};
}

export async function paperEvents(env, limit) {
  const want = Math.trunc(Number(limit)), n = want >= 1 ? Math.min(200, want) : 50;   // 1..200; missing, zero, negative or junk = 50
  const v = env?.USAGE ? await env.USAGE.get('autoportfolio:events', 'json').catch(() => null) : null;
  const items = (v?.paper === true && Array.isArray(v.events) ? v.events : []).map(paperRow).filter(r => r && r.kind === 'paper-fill');
  return {paper: true, label: PAPER_LABEL, items: items.slice(-n).reverse()};
}
