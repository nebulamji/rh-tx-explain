// The callout book: Cats call coins in public, timed by New Jazz City and scored by the chain.
// A Cat's holder signs a callout (cat, coin, nonce). The book stamps it with its own receipt time and the chain head, so a
// caller can never backdate a call, chains every row to the one before (sha256), and a cron scores each callout once its
// 24 h horizon is final (callout_score: the close over the call price; a rug scores 0; the caller's own buys and sells
// in the window flag it). Feeds and boards read stored rows only; nothing is scored live in a feed.
// Every callout is public at the same moment for everyone. No fee share, prize, pot or referral rides on a callout.
export const BOOK_SCHEMA = 'njc-callout-book/v1';
export const CALLOUTS_SQL = `CREATE TABLE IF NOT EXISTS njc_callouts(n INTEGER PRIMARY KEY, cat INTEGER NOT NULL, token TEXT NOT NULL, holder TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE, note TEXT, issued TEXT NOT NULL, received_at INTEGER NOT NULL, block INTEGER NOT NULL, sig TEXT NOT NULL, prev TEXT NOT NULL,
  hash TEXT NOT NULL, method TEXT, scored24 REAL, multiple24 REAL, peak24 REAL, rug24 INTEGER, flagged INTEGER, symbol TEXT, score_json TEXT, scored_at INTEGER)`;
export const ISSUE_WINDOW_MS = 5 * 60_000, PER_CAT_PER_DAY = 10, SAME_COIN_MS = 24 * 3600_000, FINAL_AFTER_MS = 24 * 3600_000 + 10 * 60_000;
export const RANK_FLOOR = 50, Z = 1.96, Z_VERIFIED = 3.7;
const ISSUER = '0x1f243c6638a6becd787f326b240227687a3835bc';
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));

export function calloutMessage({cat, token, nonce, issued}) {
  return `New Jazz City callout v1\ncat: ${cat}\ncoin: ${String(token).toLowerCase()} (Robinhood Chain)\nnonce: ${nonce}\nissued: ${issued}\nPublic the moment it is received. Timed by New Jazz City, scored by the chain.`;
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return '0x' + [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export const rowHash = r => sha256hex([r.prev, r.n, r.cat, r.token, r.holder, r.nonce, r.issued, r.received_at, r.block, r.sig].join('|'));

function check(args) {
  const cat = Number(args?.cat), token = String(args?.token || '').toLowerCase(), nonce = String(args?.nonce || ''), note = args?.note == null ? null : String(args.note);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Error('cat must be a JazzCat number (1–5678)');
  if (!isAddr(token)) throw Error('token must be a 0x coin address on Robinhood Chain');
  if (token === ISSUER) throw Error('not accepted: $JAZZ is never called in the book');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) throw Error('nonce: 8–64 letters, digits, - or _');
  if (note != null && (note.length > 280 || /https?:|www\./i.test(note))) throw Error('note: up to 280 characters, no links');
  return {cat, token, nonce, note};
}

// Unsigned: what the holder signs. Signed: verify, stamp, chain and store.
export async function postCallout(args, {db, now = Date.now(), holderOf, signedBy, head, symbolOf}) {
  const {cat, token, nonce, note} = check(args);
  const issued = String(args.issued || new Date(now).toISOString());
  const message = calloutMessage({cat, token, nonce, issued});
  if (!args.signature) return {schema: BOOK_SCHEMA, signed: false, sign: {message, by: 'the Cat\'s current holder (personal_sign)'}, then: 'Call again with the same cat, token, nonce, issued and the signature.'};
  const t = Date.parse(issued);
  if (!Number.isFinite(t) || Math.abs(now - t) > ISSUE_WINDOW_MS) throw Error('issued must be within 5 minutes of now; prepare a fresh message');
  const symbol = await symbolOf(token);
  if (/^\$?jazz$/i.test(symbol || '')) throw Error('not accepted: $JAZZ is never called in the book');
  const holder = String(await holderOf(cat)).toLowerCase();
  if (!isAddr(holder)) throw Error('could not read the Cat\'s holder; try again');
  if (!(await signedBy(holder, message, String(args.signature)))) throw Error('the signature is not from the Cat\'s current holder');
  await db.prepare(CALLOUTS_SQL).run();
  const same = await db.prepare('SELECT n FROM njc_callouts WHERE cat=? AND token=? AND received_at>?').bind(cat, token, now - SAME_COIN_MS).first();
  if (same) throw Error('this Cat already called this coin in the last 24 hours');
  const today = await db.prepare('SELECT COUNT(*) AS c FROM njc_callouts WHERE cat=? AND received_at>?').bind(cat, now - 24 * 3600_000).first();
  if ((today?.c || 0) >= PER_CAT_PER_DAY) throw Error(`a Cat posts at most ${PER_CAT_PER_DAY} callouts a day`);
  const last = await db.prepare('SELECT n, hash FROM njc_callouts ORDER BY n DESC LIMIT 1').first();
  const row = {n: (last?.n || 0) + 1, cat, token, holder, nonce, note, issued, received_at: now, block: await head(), sig: String(args.signature), prev: last?.hash || '0x' + '0'.repeat(64)};
  row.hash = await rowHash(row);
  const ins = await db.prepare('INSERT OR IGNORE INTO njc_callouts (n, cat, token, holder, nonce, note, issued, received_at, block, sig, prev, hash, symbol) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(row.n, cat, token, holder, nonce, note, issued, now, row.block, row.sig, row.prev, row.hash, symbol).run();
  if (!ins?.meta?.changes) throw Error('that nonce was already used, or another callout landed at the same moment; prepare a fresh message');
  return {schema: BOOK_SCHEMA, signed: true, callout: publicRow({...row, symbol}), note: 'Scored by the chain once its 24 h horizon is final.'};
}

export function publicRow(r) {
  return {n: r.n, cat: r.cat, coin: r.token, symbol: r.symbol || null, at: new Date(r.received_at).toISOString(), block: r.block, note: r.note || null, hash: r.hash, prev: r.prev,
    score24: r.scored_at ? {scored: r.scored24, multiple: r.multiple24, peak: r.peak24, rug: !!r.rug24, flagged: !!r.flagged, method: r.method} : null};
}

// Cron: score callouts whose 24 h horizon is final, a few per round. The caller wallets are the holder at the call and the Cat's own wallet.
export async function scorePending({db, now = Date.now(), score, walletOf, limit = 3}) {
  await db.prepare(CALLOUTS_SQL).run();
  const {results = []} = await db.prepare('SELECT * FROM njc_callouts WHERE scored_at IS NULL AND received_at<? ORDER BY n LIMIT ?').bind(now - FINAL_AFTER_MS, limit).all();
  const done = [];
  for (const r of results) {
    try {
      const wallet = await walletOf(r.cat).catch(() => null);
      const s = await score({token: r.token, block: r.block, callers: [r.holder, ...(wallet ? [String(wallet).toLowerCase()] : [])]});
      const h = s.horizons?.['24h'];
      if (s.scored && h?.status !== 'final') continue;
      await db.prepare('UPDATE njc_callouts SET method=?, scored24=?, multiple24=?, peak24=?, rug24=?, flagged=?, score_json=?, scored_at=? WHERE n=? AND scored_at IS NULL')
        .bind(s.methodVersion || null, s.scored ? h.scored : null, s.scored ? h.multiple : null, s.scored ? h.peak.multiple : null, s.scored ? (h.rug ? 1 : 0) : null, s.flagged ? 1 : 0, JSON.stringify(s), now, r.n).run();
      done.push(r.n);
    } catch {}
  }
  return done;
}

export function wilsonLower(hits, n, z = Z) {
  if (!n) return 0;
  const p = hits / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return (c - m) / d;
}
const median = xs => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

// The board: per Cat, over final 24 h scores. A hit is a scored multiple above 1 on an unflagged callout; flagged and
// unscored-venue callouts count as misses. Ranked by the Wilson lower bound (z 1.96) from RANK_FLOOR final callouts;
// "verified" when the bound at z 3.7 is above 50%. The book-wide median sits beside every Cat as the baseline.
export function board(rows, {floor = RANK_FLOOR} = {}) {
  const fin = rows.filter(r => r.scored_at), by = new Map();
  for (const r of fin) { const a = by.get(r.cat) || {cat: r.cat, n: 0, hits: 0, flagged: 0, scores: []}; a.n++; const hit = !r.flagged && r.scored24 != null && r.scored24 > 1; if (hit) a.hits++; if (r.flagged) a.flagged++; a.scores.push(r.flagged || r.scored24 == null ? 0 : r.scored24); by.set(r.cat, a); }
  const baseline = median(fin.map(r => (r.flagged || r.scored24 == null ? 0 : r.scored24)));
  const cats = [...by.values()].map(a => ({cat: a.cat, final: a.n, hits: a.hits, flagged: a.flagged, hitRate: a.n ? Math.round(a.hits / a.n * 1000) / 1000 : null,
    lowerBound: Math.round(wilsonLower(a.hits, a.n) * 1000) / 1000, verified: wilsonLower(a.hits, a.n, Z_VERIFIED) > 0.5, median24: median(a.scores), ranked: a.n >= floor}));
  cats.sort((x, y) => (y.ranked - x.ranked) || (y.lowerBound - x.lowerBound) || (y.final - x.final));
  return {schema: BOOK_SCHEMA + '#board', finalCallouts: fin.length, baselineMedian24: baseline, floor, z: Z, verifiedZ: Z_VERIFIED, cats,
    how: `A hit is a 24 h score above 1 on a callout whose caller did not buy or sell in the window; flagged callouts count as misses. Ranked by the Wilson lower bound at z ${Z} from ${floor} final callouts; verified when the bound at z ${Z_VERIFIED} is above 50%. Baseline: the median 24 h score of every final callout in the book. A public record, not advice.`};
}

export async function feed(db, {cat, token, limit = 50} = {}) {
  await db.prepare(CALLOUTS_SQL).run();
  const where = [], bind = [];
  if (cat != null) { where.push('cat=?'); bind.push(Number(cat)); }
  if (token) { where.push('token=?'); bind.push(String(token).toLowerCase()); }
  const {results = []} = await db.prepare(`SELECT * FROM njc_callouts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY n DESC LIMIT ?`).bind(...bind, Math.min(200, Number(limit) || 50)).all();
  const head = await db.prepare('SELECT n, hash FROM njc_callouts ORDER BY n DESC LIMIT 1').first();
  return {schema: BOOK_SCHEMA, head: head ? {n: head.n, hash: head.hash} : null, callouts: results.map(publicRow),
    hashing: 'hash_n = sha256(prev | n | cat | coin | holder | nonce | issued | receivedAt(ms) | block | signature); prev of the first row = 0x00…00'};
}
