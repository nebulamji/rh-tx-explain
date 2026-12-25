// The City indexer's snapshots at the edge (index lane, 12-02). The box (njc_index on njc-big) builds them and pushes each one
// signed; this route keeps the latest in KV and serves it to anyone, with its age. Viewers never reach the box or an RPC.
//   POST /index/<name>          signed push from the box: x-index-ts (unix s, ±5 min) and
//                               x-index-sig = hex HMAC-SHA256(INDEX_PUSH_KEY, ts + "|" + name + "|" + sha256hex(body))
//   GET  /index/<name>          the latest snapshot + ageMs; names: market-jazz, census, pulse, transparency, transparency-cats
//   GET  /index/transparency/N  one Cat's record, out of transparency-cats (one KV value for every Cat: one write per push)
//   GET  /index/season          the Season top 10 for anyone: rank, the scoring holder, a Cat they still hold, points, lanes.
//                               The holder is for labels and "mine" (shell 4:11: never by the Cat's current owner); pages
//                               show a label or "JazzCat #N", never the address (rule 10).
//   GET  /index/season/<0x…>    one holder's public Season slice (lanes, totals, acts with their public note)
//   GET  /index/usdg/<0x…>      one Cat or Cat-agent wallet's USDG in and out, the last 60 days (quant's income read)
//   book: the Book's Recorded logs for /cat/N/record, read in process by bookOf() only (never served whole)
// Dark until INDEX_PUSH_KEY (32+ characters) is set: every path answers 404. A push older than the stored one is refused, so a
// captured push can't be replayed over a newer snapshot. Read-only to everything but its own KV keys (USAGE, index:<name>).
// airport-prices: group-lab's box feeder (jc-jobs airport/prices.mjs), served shaped at GET /feeds/prices (feeds.mjs).
// feature-status: the site's feature registry check (group-lab S5, site scripts/feature-checks.mjs, every 15 minutes), read by
// the site's /api/public/features. Codes only: featureStatusOk refuses any field but live, code and checkedAt per feature.
const NAMES = new Set(['market-jazz', 'census', 'pulse', 'transparency', 'transparency-cats', 'season', 'usdg', 'airport-prices', 'book', 'token-jazz', 'feature-status']);
const KINDS = {'market-jazz': 'njc-market', census: 'njc-census', pulse: 'njc-pulse', transparency: 'njc-transparency', 'transparency-cats': 'njc-transparency-cats',
  season: 'njc-season', usdg: 'njc-usdg', 'airport-prices': 'njc-airport-prices', book: 'njc-book', 'token-jazz': 'njc-token',
  'feature-status': 'njc-feature-status'};
const SEASON_LANES = ['paid_job', 'cat_call', 'cat_call_right', 'trade', 'new_program', 'day_active', 'first_act'];
const ZERO_LANES = Object.fromEntries(SEASON_LANES.map(l => [l, 0]));
const pts = n => Number.isSafeInteger(n) && n >= 0;
// The Season snapshot (KB P0-B): the box's public copy only. It is refused if it carries a private field (why_zero, cluster),
// a board longer than 10, or an asOfBlock older than the stored one (shell A7: a replay can't roll points back).
// USDG in/out per wallet (kind njc-usdg): every row well-formed, so income.mjs can trust the shape and fall back on complete false.
const A40 = /^0x[0-9a-f]{40}$/, H64 = /^0x[0-9a-f]{64}$/, DEC = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;
export function usdgOk(v) {
  if (!Number.isSafeInteger(v?.asOfBlock) || !Number.isSafeInteger(v.fromBlock) || v.fromBlock > v.asOfBlock || !v.wallets || typeof v.wallets !== 'object' || Array.isArray(v.wallets)) return false;
  return Object.entries(v.wallets).every(([w, x]) => A40.test(w) && typeof x?.complete === 'boolean' && Array.isArray(x.rows) && x.rows.every(r =>
    (r.dir === 'in' || r.dir === 'out') && H64.test(r.tx) && Number.isSafeInteger(r.logIndex) && Number.isSafeInteger(r.block) && r.block >= v.fromBlock && r.block <= v.asOfBlock
    && (r.time === null || !isNaN(Date.parse(r.time))) && A40.test(r.from) && A40.test(r.to) && (r.txFrom === null || A40.test(r.txFrom)) && DEC.test(r.amount)
    && (r.dir === 'in' ? r.to === w : r.from === w)));
}

// The feature registry's status (site features.js publicFeatures reads it): schema njc-feature-status/v1, at most 200
// features by snake_case id, each exactly {live, checkedAt} plus a failure code when not live. Nothing else is stored, so a
// raw reason (a provider's or a tool's name) can't reach the public read even if the box sent one.
export const FEATURE_CODES = new Set(['missing', 'timeout', 'unreachable', 'refused', 'error', 'unexpected', 'unpriced']);
const FEATURE_ID = /^[a-z][a-z0-9_]{2,47}$/, HEAD_KEYS = new Set(['v', 'kind', 'at', 'schema', 'checkedAt', 'live', 'total', 'features']);
export function featureStatusOk(v) {
  if (!v || Object.keys(v).some(k => !HEAD_KEYS.has(k)) || v.schema !== 'njc-feature-status/v1' || isNaN(Date.parse(v.checkedAt))) return false;
  if (!v.features || typeof v.features !== 'object' || Array.isArray(v.features)) return false;
  const rows = Object.entries(v.features);
  if (rows.length > 200 || !Number.isSafeInteger(v.live) || !Number.isSafeInteger(v.total) || v.total !== rows.length) return false;
  if (v.live !== rows.filter(([, r]) => r?.live === true).length) return false;
  return rows.every(([id, r]) => FEATURE_ID.test(id) && r && typeof r === 'object' && !Array.isArray(r) && typeof r.live === 'boolean'
    && !isNaN(Date.parse(r.checkedAt)) && (r.live ? Object.keys(r).length === 2 : Object.keys(r).length === 3 && FEATURE_CODES.has(r.code)));
}

// One wallet's USDG rows, in process (quant 5:21: income.mjs reads this from /cat/N/record, never a self-fetch). The same object
// GET /index/usdg/<wallet> returns, or null when nothing is published (or the route is dark, or the address isn't one).
export async function usdgOf(env, wallet, now = Date.now()) {
  if (!open(env) || !/^0x[0-9a-fA-F]{40}$/.test(String(wallet ?? ''))) return null;
  const v = await read(env, 'usdg', now);
  if (!v) return null;
  const w = wallet.toLowerCase(), x = v.wallets[w];
  return {v: 1, kind: 'njc-usdg', at: v.at, ageMs: Math.max(0, now - Date.parse(v.at)), fromBlock: v.fromBlock, asOfBlock: v.asOfBlock, days: v.days ?? 60,
    wallet: w, listed: !!x, complete: x?.complete ?? false, rows: x?.rows ?? []};
}

// The Book (quant 12-02 8:48): both ReceiptBook contracts' Recorded logs in the worker's own cache shapes ({logs}, {logs,
// upTo}; keepLog's fields). Refused unless every log is well-formed, carries the Book's event, and the box's completeness rules
// hold: v1 has every seq 1..242, v2's seqs run 1..n with no gap.
const BOOK_RECORDED_TOPIC = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', BOOK_V1_ROWS = 242;
const HEXQ = /^0x[0-9a-f]+$/;
const bookLogOk = l => l && typeof l === 'object' && /^0x[0-9a-f]*$/.test(l.data ?? '') && Array.isArray(l.topics) && l.topics.length >= 2 && l.topics.length <= 4
  && l.topics.every(t => /^0x[0-9a-f]{64}$/.test(t)) && l.topics[0] === BOOK_RECORDED_TOPIC && /^0x[0-9a-f]{64}$/.test(l.transactionHash ?? '')
  && HEXQ.test(l.blockNumber ?? '') && HEXQ.test(l.logIndex ?? '');
export function bookOk(v) {
  if (!Array.isArray(v?.v1?.logs) || !Array.isArray(v?.v2?.logs) || !Number.isSafeInteger(v.v2.upTo) || v.v2.upTo <= 0) return false;
  // quant 9:02 (their reviewer's P2): upToAt is block upTo's own time. A book whose data trails its push by more than 2 min is
  // refused, so a stalled follow can't pass as fresh; bookOf passes v2 (with upToAt) through for the reader's own age check.
  const upAt = Date.parse(v.v2.upToAt ?? ''), at = Date.parse(v.at ?? '');
  if (isNaN(upAt) || isNaN(at) || at - upAt > 120_000 || upAt - at > SKEW * 1000) return false;
  if (!v.v1.logs.every(bookLogOk) || !v.v2.logs.every(bookLogOk)) return false;
  const seq = l => parseInt(l.topics[1], 16);
  if (v.v2.logs.some(l => parseInt(l.blockNumber, 16) > v.v2.upTo)) return false;
  // review-2 9:59 P3: a repeated seq is refused, not counted once: the record maps every log to a row (bookRowsOf, no dedupe).
  // v1 rows past 242 stay out of the check (the worker ignores them); within 1..242 each seq appears exactly once.
  const q1 = v.v1.logs.map(seq).filter(q => q <= BOOK_V1_ROWS).sort((a, b) => a - b), q2 = v.v2.logs.map(seq).sort((a, b) => a - b);
  return q1.length === BOOK_V1_ROWS && q1.every((x, i) => x === i + 1) && q2.every((x, i) => x === i + 1);
}
// In process, for /cat/N/record (quant): {v1, v2, at, ageMs}, or null when dark or nothing is published. The caller decides how
// fresh is fresh enough (quant: ≤ 5 min, else its own tail read).
export async function bookOf(env, now = Date.now()) {
  if (!open(env)) return null;
  const v = await read(env, 'book', now);
  return v ? {v1: v.v1, v2: v.v2, at: v.at, ageMs: Math.max(0, now - Date.parse(v.at))} : null;
}

export function seasonOk(v) {
  if (!Number.isSafeInteger(v?.asOfBlock) || v.asOfBlock <= 0 || !v.season || typeof v.season.name !== 'string') return false;
  if (!Array.isArray(v.board) || v.board.length > 10 || !v.holders || typeof v.holders !== 'object' || Array.isArray(v.holders)) return false;
  if (/"(why_zero|cluster)"\s*:/.test(JSON.stringify(v))) return false;
  if (v.lanesOn != null && !(Array.isArray(v.lanesOn) && v.lanesOn.every(l => SEASON_LANES.includes(l)) && new Set(v.lanesOn).size === v.lanesOn.length)) return false;
  const lanesOk = l => l && SEASON_LANES.every(k => pts(l[k]));
  if (!v.board.every(p => /^0x[0-9a-f]{40}$/.test(p.holder) && pts(p.capped_total) && lanesOk(p.lanes) && (p.cat == null || (Number.isSafeInteger(p.cat) && p.cat >= 0 && p.cat <= 5678)))) return false;
  for (let i = 1; i < v.board.length; i++) if (v.board[i - 1].capped_total < v.board[i].capped_total) return false;
  return Object.entries(v.holders).every(([h, x]) => /^0x[0-9a-f]{40}$/.test(h) && x?.holder === h && pts(x.capped_total) && lanesOk(x.lanes) && Array.isArray(x.acts));
}
const MAX_BODY = 4 * 1024 * 1024, SKEW = 300, MEMO_MS = 30_000;
// The $JAZZ token page (claude-6 12-02 9:55; the box's token.mjs, kind njc-token): who traded in 24 h, and what each $JAZZ holder
// is, read from its code on the box (a person's wallet, a Cat's wallet, a smart wallet, a Safe; or a pool, locker, vault, curve,
// burn or other contract). Refused unless every field has its shape: no ownBuys (box only), no profit field, ≤ 50 trader rows.
export const TOKEN_JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const TOKEN_KINDS = new Set(['wallet', 'cat', 'smart-wallet', 'safe', 'pool', 'locker', 'vault', 'curve', 'burn', 'contract']);
export const TOKEN_RANKABLE = new Set(['wallet', 'cat', 'smart-wallet', 'safe']);
const fin = x => typeof x === 'number' && Number.isFinite(x), nonneg = x => fin(x) && x >= 0, cnt = x => Number.isSafeInteger(x) && x >= 0;
export function tokenOk(v) {
  if (v?.token !== TOKEN_JAZZ || !Number.isSafeInteger(v.asOfBlock) || v.asOfBlock <= 0 || 'ownBuys' in v) return false;
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(v.supply?.total ?? '') || !(Number(v.supply.total) > 0)) return false;
  const h = v.holders, t = v.traders;
  if (!h || !h.kinds || typeof h.kinds !== 'object' || Array.isArray(h.kinds) || !Array.isArray(h.ours)) return false;
  const ks = Object.entries(h.kinds);
  if (ks.length > 20000 || !ks.every(([a, k]) => A40.test(a) && (k === null || TOKEN_KINDS.has(k)))) return false;
  if (!h.ours.every(a => A40.test(a) && a in h.kinds) || h.unclassified !== ks.filter(([, k]) => k === null).length || h.complete !== (h.unclassified === 0)) return false;
  if (!t || t.window?.hours !== 24 || t.window?.toBlock !== v.asOfBlock || !Array.isArray(t.rows) || t.rows.length > 50) return false;
  if (!['txs', 'wallets', 'attributed', 'protocol', 'unattributed'].every(k => cnt(t[k]))) return false;
  return t.rows.every(r => r && A40.test(r.address) && typeof r.ours === 'boolean' && cnt(r.buys) && cnt(r.sells) && fin(r.netJazz)
    && ['boughtUsdg', 'soldUsdg', 'volumeUsdg', 'boughtJazz', 'soldJazz'].every(k => nonneg(r[k])) && (r.lastTx === null || H64.test(r.lastTx))
    && !Object.keys(r).some(k => /profit|pnl|return/i.test(k)));
}
// GET /index/token/<$JAZZ>/holders: the City's one holder list (/jazz/holders: stake counted as held; the curve, vaults, zero and
// burn addresses left out), each row with its kind from the index, its share of supply, whether it ranks, and ours. Rank is among
// rankable rows only; the rest are counted in leftOut by kind, so a page can say what it leaves out.
function tokenHolders(v, r, limit) {
  const supply = Number(v.supply.total), ours = new Set(v.holders.ours);
  const rows = r.rows.map(x => {
    const a = String(x.address).toLowerCase(), kind = v.holders.kinds[a] ?? null, bal = Number(x.balance);
    return {address: a, balance: bal, staked: Number(x.staked ?? 0), share: Math.round((bal / supply) * 1e8) / 1e8, kind, rankable: TOKEN_RANKABLE.has(kind), ours: ours.has(a)};
  }).sort((a, b) => b.balance - a.balance || (a.address < b.address ? -1 : 1));
  let n = 0; const leftOut = {};
  for (const x of rows) { if (x.rankable) x.rank = ++n; else { x.rank = null; const k = x.kind ?? 'unclassified'; leftOut[k] = (leftOut[k] ?? 0) + 1; } }
  return {count: rows.length, rankable: n, leftOut, complete: rows.every(x => x.kind !== null), rows: rows.slice(0, limit)};
}

const cors = {'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type'};
const out = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...cors, ...extra}});
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => /^[0-9a-f]{64}$/.test(s) ? Uint8Array.from(s.match(/../g), h => parseInt(h, 16)) : null;
const memo = new Map(); // per isolate: name -> {at, value} (KV on workers.dev has no edge cache for us to lean on)

export const open = env => !!(env.USAGE && typeof env.INDEX_PUSH_KEY === 'string' && env.INDEX_PUSH_KEY.length >= 32);

export async function read(env, name, now) {
  const m = memo.get(name);
  if (m && now - m.at < MEMO_MS) return m.value;
  const raw = await env.USAGE.get('index:' + name);
  const value = raw ? JSON.parse(raw) : null;
  memo.set(name, {at: now, value});
  return value;
}
const aged = (snap, now) => ({...snap, ageMs: Math.max(0, now - Date.parse(snap.at))});

export async function verifyPush(env, name, ts, sig, body, now = Date.now()) {
  const t = Number(ts), mac = unhex(String(sig || '').toLowerCase());
  if (!Number.isInteger(t) || Math.abs(now / 1000 - t) > SKEW || !mac) return false;
  const enc = new TextEncoder();
  const digest = hex(await crypto.subtle.digest('SHA-256', enc.encode(body)));
  const key = await crypto.subtle.importKey('raw', enc.encode(env.INDEX_PUSH_KEY), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, mac, enc.encode(`${t}|${name}|${digest}`)); // constant time
}

// ChartsLive's cold-start history (quant's foldSwaps, option (a), 12-02): the box folds a pool's indexed swaps and pushes the
// value here, signed like every snapshot; it is stored at the key ChartsLive's load1 reads (charts:backfill:<pool>), so the
// box needs no Cloudflare token. Only pools ChartsLive lists as backfillable (BACKFILL_POOLS) are taken. Never served here.
export const BACKFILL_POOLS = new Set(['0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3']);   // the $JAZZ v4 pool

export async function indexRoute(req, env, {now = Date.now, jazzHolders} = {}) {
  if (!open(env)) return out({error: 'not found'}, 404);
  const url = new URL(req.url), rest = url.pathname.slice('/index/'.length);
  const bf = /^charts-backfill\/(0x[0-9a-f]{64})$/.exec(rest);
  if (bf) return chartsBackfill(req, env, bf[1], now);
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
  const cat = /^transparency\/([1-9][0-9]{0,3})$/.exec(rest);
  if (cat && req.method === 'GET') {
    const n = Number(cat[1]);
    if (n > 5678) return out({error: 'no such Cat'}, 404);
    const all = await read(env, 'transparency-cats', now());
    const rec = all?.records?.find(r => r.cat === n);
    if (!rec) return out({error: all ? 'no record for this Cat yet' : 'not published yet'}, 404);
    return out(aged(rec, now()), 200, {'cache-control': 'public, max-age=30'});
  }
  const sh = /^season\/(0x[0-9a-fA-F]{40})$/.exec(rest);
  if ((rest === 'season' || sh) && req.method === 'GET') {
    const v = await read(env, 'season', now());
    if (!v) return out({error: 'not published yet'}, 404);
    const head = {v: 1, kind: 'njc-season', at: v.at, ageMs: Math.max(0, now() - Date.parse(v.at)), asOfBlock: v.asOfBlock, season: v.season, lanesOn: v.lanesOn ?? []};
    if (sh) {
      const h = sh[1].toLowerCase(), x = v.holders[h];
      return out({...head, holder: h, total: x?.total ?? 0, capped_total: x?.capped_total ?? 0, lanes: x?.lanes ?? ZERO_LANES, acts: x?.acts ?? []}, 200, {'cache-control': 'public, max-age=30'});
    }
    return out({...head, top: v.board.map((p, i) => ({rank: i + 1, holder: p.holder, cat: p.cat ?? null, capped_total: p.capped_total, lanes: p.lanes}))}, 200, {'cache-control': 'public, max-age=30'});
  }
  const uw = /^usdg\/(0x[0-9a-fA-F]{40})$/.exec(rest);
  if (uw && req.method === 'GET') {
    const r = await usdgOf(env, uw[1], now());
    return r ? out(r, 200, {'cache-control': 'public, max-age=30'}) : out({error: 'not published yet'}, 404);
  }
  if (rest === 'usdg' && req.method === 'GET') return out({error: 'read one wallet: /index/usdg/<0x…>'}, 404);
  const tk = /^token\/(0x[0-9a-fA-F]{40})\/(holders|traders)$/.exec(rest);
  if (tk && req.method === 'GET') {
    if (tk[1].toLowerCase() !== TOKEN_JAZZ) return out({error: 'only $JAZZ is indexed for now'}, 404);
    const v = await read(env, 'token-jazz', now());
    if (!v) return out({error: 'not published yet'}, 404);
    const head = {v: 1, token: TOKEN_JAZZ, symbol: '$JAZZ', at: v.at, ageMs: Math.max(0, now() - Date.parse(v.at)), asOfBlock: v.asOfBlock};
    if (tk[2] === 'traders') return out({...head, kind: 'njc-token-traders', ...v.traders}, 200, {'cache-control': 'public, max-age=30'});
    const r = jazzHolders ? await jazzHolders().catch(() => null) : null;
    if (!Array.isArray(r?.rows)) return out({error: 'the holder list could not be read right now. Try again in a minute.'}, 503);
    const lim = Number(url.searchParams.get('limit') ?? 100), limit = Number.isSafeInteger(lim) && lim >= 1 ? Math.min(lim, 500) : 100;
    return out({...head, kind: 'njc-token-holders', supply: v.supply.total, holdersBlock: r.block ?? null, holdersAgeSeconds: r.ageSeconds ?? null, stale: !!r.stale,
      ...tokenHolders(v, r, limit), rankableKinds: [...TOKEN_RANKABLE],
      note: 'rows are /jazz/holders (stake counted as held). kind is read from each address\'s code on the box; rank counts rankable rows only (people\'s wallets, Cat wallets, smart wallets, Safes). share = balance / total supply.'},
      200, {'cache-control': 'public, max-age=30'});
  }
  if (rest === 'book' && req.method === 'GET') return out({error: 'not found'}, 404);   // read in process (bookOf), never served whole
  if (!NAMES.has(rest)) return out({error: 'not found'}, 404);
  if (req.method === 'GET') {
    const snap = await read(env, rest, now());
    return snap ? out(aged(snap, now()), 200, {'cache-control': 'public, max-age=30'}) : out({error: 'not published yet'}, 404);
  }
  if (req.method !== 'POST') return out({error: 'method not allowed'}, 405);
  // Headers first (shell P3-2): no body is read for a push that can't be ours.
  const ts = req.headers.get('x-index-ts'), sig = req.headers.get('x-index-sig');
  if (!/^[0-9]{9,11}$/.test(ts || '') || !/^[0-9a-f]{64}$/i.test(sig || '') || Math.abs(now() / 1000 - Number(ts)) > SKEW) return out({error: 'bad signature'}, 403);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return out({error: 'too large'}, 413);
  const body = await req.text();
  if (body.length > MAX_BODY) return out({error: 'too large'}, 413);
  if (!await verifyPush(env, rest, ts, sig, body, now())) return out({error: 'bad signature'}, 403);
  let snap;
  try { snap = JSON.parse(body); } catch { return out({error: 'not JSON'}, 400); }
  if (snap?.v !== 1 || snap.kind !== KINDS[rest] || isNaN(Date.parse(snap.at))) return out({error: 'not a ' + KINDS[rest] + ' v1 snapshot'}, 400);
  // A future-dated snapshot would wedge this name: every honest push after it would read as older (review-2/shell P3-1).
  if (Date.parse(snap.at) > now() + SKEW * 1000) return out({error: 'at is in the future'}, 400);
  if (rest === 'season' && !seasonOk(snap)) return out({error: 'not a public njc-season v1 snapshot'}, 400);
  if (rest === 'usdg' && !usdgOk(snap)) return out({error: 'not an njc-usdg v1 snapshot'}, 400);
  if (rest === 'book' && !bookOk(snap)) return out({error: 'not a whole njc-book v1 snapshot'}, 400);
  if (rest === 'token-jazz' && !tokenOk(snap)) return out({error: 'not a public njc-token v1 snapshot'}, 400);
  if (rest === 'feature-status' && !featureStatusOk(snap)) return out({error: 'not an njc-feature-status v1 snapshot'}, 400);
  const prev = await env.USAGE.get('index:' + rest);
  if (prev) {
    const p = JSON.parse(prev);
    if (Date.parse(p.at) >= Date.parse(snap.at)) return out({error: 'older than the stored snapshot', storedAt: p.at}, 409);
    // older asOfBlock refused (A7); an equal one passes when at is newer: after the close the block freezes, and a correction
    // from the pre-payout review must still land
    if (rest === 'season' && Number(p.asOfBlock) > snap.asOfBlock) return out({error: 'asOfBlock older than the stored snapshot', storedAsOf: p.asOfBlock}, 409);
  }
  await env.USAGE.put('index:' + rest, body);
  memo.delete(rest);
  return out({stored: rest, at: snap.at});
}

// POST /index/charts-backfill/<pool>: {v: 1, kind: 'njc-charts-backfill', at, pool, candles, trades, upToBlock, firstBlock}.
async function chartsBackfill(req, env, pool, now) {
  if (req.method !== 'POST' || !BACKFILL_POOLS.has(pool)) return out({error: 'not found'}, 404);
  const name = 'charts-backfill/' + pool, ts = req.headers.get('x-index-ts'), sig = req.headers.get('x-index-sig');
  if (!/^[0-9]{9,11}$/.test(ts || '') || !/^[0-9a-f]{64}$/i.test(sig || '') || Math.abs(now() / 1000 - Number(ts)) > SKEW) return out({error: 'bad signature'}, 403);
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return out({error: 'too large'}, 413);
  const body = await req.text();
  if (body.length > MAX_BODY) return out({error: 'too large'}, 413);
  if (!await verifyPush(env, name, ts, sig, body, now())) return out({error: 'bad signature'}, 403);
  let v;
  try { v = JSON.parse(body); } catch { return out({error: 'not JSON'}, 400); }
  const ok = v?.v === 1 && v.kind === 'njc-charts-backfill' && v.pool === pool && !isNaN(Date.parse(v.at)) && Date.parse(v.at) <= now() + SKEW * 1000
    && v.candles && typeof v.candles === 'object' && !Array.isArray(v.candles) && Array.isArray(v.trades)
    && Number.isSafeInteger(v.upToBlock) && v.upToBlock > 0 && (v.firstBlock == null || (Number.isSafeInteger(v.firstBlock) && v.firstBlock <= v.upToBlock));
  if (!ok) return out({error: 'not an njc-charts-backfill v1 value for this pool'}, 400);
  const prev = await env.USAGE.get('charts:backfill:' + pool);
  if (prev) { try { const p = JSON.parse(prev); if (Number.isSafeInteger(p.upToBlock) && p.upToBlock >= v.upToBlock) return out({error: 'not newer than the stored backfill', storedUpTo: p.upToBlock}, 409); } catch {} }
  await env.USAGE.put('charts:backfill:' + pool, body);
  return out({stored: 'charts:backfill:' + pool, upToBlock: v.upToBlock});
}
