// cat-decisions.mjs: "Watch your Cat trade, live" (KB via laptop 12:22 AM ET 12-02; event shape quant 12:23 AM ET).
// The City's runner writes each Cat's decisions (njc-cat-decision/v1: buy, sell, hold, skip, stop, target, with a one-line
// reason, the levels it watches and its thesis) to KV cat:decisions:<cat>, the newest 200. ChartsLive reads them back for the
// Cat's chart and decision feed. Every row is checked and rebuilt from its known fields before it can reach a page; a row
// that fails any check is dropped.
// Public, by rule:
//   - the stop loss and take profit lines are never in the public feed (shell 12:24 AM ET 12-02: a thin pool's stop level
//     tells anyone where to push the price); they are for the Cat's holder;
//   - a trade is a buy, a sell, or an exit at the stop or the target (review-2 12:41 AM ET 12-02); trade sizes appear only
//     on a trade (a trade on chain is public anyway), never on a hold or a skip;
//   - a live trade goes out only once it has landed (receipt.tradeTx): before that, at its mark, it would tell anyone the
//     Cat is about to trade (or exit) a thin pool (shell 12:35 AM ET 12-02). quant's runner writes it only then; this
//     holds it back too, in case another writer ever fills the key. Paper rows have no trade to front-run;
//   - text is the Cat's plain words: control, format and invisible characters are removed and lengths are capped, and a
//     page shows it as text, never as HTML.
// Read only: holds no keys, moves nothing, signs nothing.
export const SCHEMA = 'njc-cat-decision/v1';
export const ACTIONS = new Set(['buy', 'sell', 'hold', 'skip', 'stop', 'target']);
export const KEEP = 200;
const TRADES = new Set(['buy', 'sell', 'stop', 'target']);
const HASH = /^0x[0-9a-fA-F]{64}$/, ADDR = /^0x[0-9a-fA-F]{40}$/, SYM = /^\$?[A-Z0-9]{1,12}$/;
const AMT = /^\d[\d,]{0,24}(\.\d{1,18})? \$?[A-Z0-9]{1,12}$/, TID = /^[A-Za-z0-9._:-]{1,64}$/;
const FROM_2026 = 1_767_225_600;   // 2026-01-01T00:00:00Z

// Characters a reason or thesis never carries: every control, format (zero-width, direction, tag), private-use and
// unassigned code point, line and paragraph separators, plus the invisible letters and marks that other categories hold
// (combining grapheme joiner, Hangul fillers, Khmer and Mongolian invisibles, variation selectors).
const OTHER = /[\p{C}\p{Zl}\p{Zp}]/u;
const HIDDEN = new Set([0x034f, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x3164, 0xffa0]);
const hidden = p => HIDDEN.has(p) || (p >= 0x180b && p <= 0x180f) || (p >= 0xfe00 && p <= 0xfe0f) || (p >= 0xe0100 && p <= 0xe01ef);
export const plain = (s, max) => {
  if (typeof s !== 'string') return null;
  // whitespace (tabs and line breaks included) becomes a space first, so words never run together
  const kept = [...s.replace(/\s/g, ' ')].filter(c => !OTHER.test(c) && !hidden(c.codePointAt(0))).join('').replace(/ +/g, ' ').trim();
  return [...kept].slice(0, max).join('') || null;
};

const price = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e15 ? v : null);
const tx = v => (typeof v === 'string' && HASH.test(v) ? v.toLowerCase() : null);

// One stored decision, checked and rebuilt for the public feed; null if it isn't this Cat's well-formed row.
export function decisionRow(x, cat, {now = Date.now()} = {}) {
  if (!x || typeof x !== 'object' || x.schema !== SCHEMA || x.cat !== cat) return null;
  if (!Number.isSafeInteger(x.seq) || x.seq < 0 || !ACTIONS.has(x.action)) return null;
  if (!Number.isSafeInteger(x.ts) || x.ts < FROM_2026 || x.ts * 1000 > now + 5 * 60_000) return null;
  const m = x.market && typeof x.market === 'object' ? x.market : {};
  if (m.chain !== 'robinhood') return null;
  const sym = v => (typeof v === 'string' && (SYM.test(v) || ADDR.test(v)) ? (ADDR.test(v) ? v.toLowerCase() : v) : null);
  const pool = typeof m.pool === 'string' && (ADDR.test(m.pool) || HASH.test(m.pool)) ? m.pool.toLowerCase() : null;
  const traded = TRADES.has(x.action);
  const r = traded && x.receipt && typeof x.receipt === 'object' ? {markTx: tx(x.receipt.markTx), tradeTx: tx(x.receipt.tradeTx)} : null;
  if (traded && x.paper !== true && !r?.tradeTx) return null;   // held back until the trade lands
  const amount = v => (typeof v === 'string' && AMT.test(v) ? v : null);
  const lv = x.levels && typeof x.levels === 'object' ? x.levels : {};
  const ma = (Array.isArray(lv.ma) ? lv.ma : []).slice(0, 5)
    .map(a => ({len: Number.isInteger(a?.len) && a.len >= 1 && a.len <= 1000 ? a.len : null, value: price(a?.value)})).filter(a => a.len && a.value);
  const th = x.thesis && typeof x.thesis === 'object' ? {text: plain(x.thesis.text, 400), changesMind: plain(x.thesis.changesMind, 400)} : null;
  return {schema: SCHEMA, cat, ts: x.ts, seq: x.seq, action: x.action,
    market: {chain: 'robinhood', pool, base: sym(m.base), quote: sym(m.quote)},
    ...(traded ? {amountIn: amount(x.amountIn), minOut: amount(x.minOut)} : {}),
    reason: plain(x.reason, 200),
    levels: {ma, support: price(lv.support), resistance: price(lv.resistance)},   // stop loss and take profit: never public
    thesisId: typeof x.thesisId === 'string' && TID.test(x.thesisId) ? x.thesisId : null,
    thesis: th && (th.text || th.changesMind) ? th : null,
    receipt: r && (r.markTx || r.tradeTx) ? r : null,
    paper: x.paper === true};
}

// A stored log (the runner's {events: [...]}, or a bare list) to checked rows: by seq, each seq once (the first stored
// wins), the newest KEEP.
export function decisionLog(v, cat, opts) {
  const list = Array.isArray(v) ? v : Array.isArray(v?.events) ? v.events : [];
  const rows = list.slice(-2 * KEEP).map(x => decisionRow(x, cat, opts)).filter(Boolean).sort((a, b) => a.seq - b.seq);
  const out = []; let last = -1;
  for (const r of rows) if (r.seq > last) { out.push(r); last = r.seq; }
  return out.slice(-KEEP);
}

export async function decisionsRead(env, cat, opts) {
  const v = env?.USAGE ? await env.USAGE.get(`cat:decisions:${cat}`, 'json').catch(() => null) : null;
  return decisionLog(v, cat, opts);
}

export const decisionsOpen = env => env?.CAT_DECISIONS === 'on';

// GET /charts/cat/<n>/decisions[?since=<seq>][&limit=]: with since, the next rows after it in seq order and `next` to ask
// for after them; without, the newest rows (oldest first). 50 by default, 200 at most.
export function decisionsPage(rows, q) {
  const want = Math.trunc(Number(q.get('limit'))), limit = want >= 1 ? Math.min(KEEP, want) : 50;
  const since = q.has('since') ? Math.max(-1, Math.trunc(Number(q.get('since'))) || 0) : null;
  const items = since === null ? rows.slice(-limit) : rows.filter(r => r.seq > since).slice(0, limit);
  return {items, next: items.at(-1)?.seq ?? since ?? null,
    note: 'The Cat\'s own decisions, in its plain words: every buy, sell, hold and skip with its reason. Its stop and target lines are shown to its holder. Paper rows are marked. Not financial advice.'};
}
