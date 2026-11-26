// Bands: groups of 2–8 Cats that call coins together. A Cat's holder founds a band or joins one by signing; the band's
// record is its members' callouts from the book, counted only while the holder who joined is the one calling (a sale
// ends that Cat's part, with no chain read). The band board ranks bands exactly like the Cat board, beside the same
// book-wide baseline. Paper portfolios: a holder signs which bands and Cats their Cat follows; the answer lists every
// followed callout's 24 h score as a multiple, PAPER, never dollars. No pot, prize or fee share rides on a band.
import {board as catBoard, CALLOUTS_SQL, ISSUE_WINDOW_MS} from './callout-book.mjs';
export const BANDS_SCHEMA = 'njc-call-groups/v1', MAX_MEMBERS = 8, MIN_MEMBERS = 2, MAX_FOLLOWS = 20;
export const BANDS_SQL = [
  'CREATE TABLE IF NOT EXISTS njc_bands(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, founder_cat INTEGER NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS njc_band_members(band INTEGER NOT NULL, cat INTEGER NOT NULL UNIQUE, holder TEXT NOT NULL, joined_at INTEGER NOT NULL, sig TEXT NOT NULL, PRIMARY KEY(band, cat))',
  'CREATE TABLE IF NOT EXISTS njc_paper_follows(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, bands TEXT NOT NULL, cats TEXT NOT NULL, set_at INTEGER NOT NULL, sig TEXT NOT NULL)',
];
const RESERVED = /bandleader|headliner|player|member|new jazz city|department of jazz|official/i;

export function bandMessage({action, name, cat, nonce, issued, bands, cats}) {
  const what = action === 'follow' ? `follow bands: ${(bands || []).join(',') || '-'}\nfollow cats: ${(cats || []).join(',') || '-'}` : `${action}: ${name}`;
  return `New Jazz City call group v1\ncat: ${cat}\n${what}\nnonce: ${nonce}\nissued: ${issued}\nPaper trading: following is a record of results, never money.`;
}
async function ensure(db) { await db.prepare(CALLOUTS_SQL).run(); for (const q of BANDS_SQL) await db.prepare(q).run(); }

// One entry point for found / join / leave / follow, each signed by the Cat's current holder.
export async function bandAction(args, {db, now = Date.now(), holderOf, signedBy}) {
  const action = String(args?.action || ''), cat = Number(args?.cat), nonce = String(args?.nonce || '');
  if (!['start', 'found', 'join', 'leave', 'follow'].includes(action)) throw Error('action must be start, join, leave or follow');
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Error('cat must be a JazzCat number (1–5678)');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) throw Error('nonce: 8–64 letters, digits, - or _');
  const name = action === 'follow' ? null : String(args?.name || '').trim();
  if (action !== 'follow' && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{2,23}$/.test(name)) throw Error('name: 3–24 letters, digits, spaces, . _ -');
  if ((action === 'found' || action === 'start') && RESERVED.test(name)) throw Error('that name is reserved');
  const bands = action === 'follow' ? [...new Set((args.bands || []).map(Number))] : null, cats = action === 'follow' ? [...new Set((args.cats || []).map(Number))] : null;
  if (action === 'follow' && (bands.length + cats.length > MAX_FOLLOWS || [...bands, ...cats].some(x => !Number.isInteger(x) || x < 1) || cats.includes(cat))) throw Error(`follow: up to ${MAX_FOLLOWS} band ids and Cat numbers, not the Cat itself`);
  const issued = String(args.issued || new Date(now).toISOString()), message = bandMessage({action, name, cat, nonce, issued, bands, cats});
  if (!args.signature) return {schema: BANDS_SCHEMA, signed: false, sign: {message, by: 'the Cat\'s current holder (personal_sign)'}, then: 'Call again with the same fields, issued and the signature.'};
  const t = Date.parse(issued);
  if (!Number.isFinite(t) || Math.abs(now - t) > ISSUE_WINDOW_MS) throw Error('issued must be within 5 minutes of now; prepare a fresh message');
  const holder = String(await holderOf(cat)).toLowerCase();
  if (!(await signedBy(holder, message, String(args.signature)))) throw Error('the signature is not from the Cat\'s current holder');
  await ensure(db);
  const sig = String(args.signature);
  if (action === 'found' || action === 'start') {
    if (await db.prepare('SELECT band FROM njc_band_members WHERE cat=?').bind(cat).first()) throw Error('this Cat is already in a call group; leave it first');
    const ins = await db.prepare('INSERT OR IGNORE INTO njc_bands (name, founder_cat, created_at) VALUES (?,?,?)').bind(name, cat, now).run();
    if (!ins?.meta?.changes) throw Error('that call group name is taken');
    const b = await db.prepare('SELECT id FROM njc_bands WHERE name=?').bind(name).first();
    await db.prepare('INSERT INTO njc_band_members (band, cat, holder, joined_at, sig) VALUES (?,?,?,?,?)').bind(b.id, cat, holder, now, sig).run();
    return {schema: BANDS_SCHEMA, signed: true, band: {id: b.id, name, founderCat: cat}, note: `A call group ranks once it has ${MIN_MEMBERS} members.`};
  }
  if (action === 'join') {
    const b = await db.prepare('SELECT id FROM njc_bands WHERE name=?').bind(name).first();
    if (!b) throw Error('no call group by that name');
    if (await db.prepare('SELECT band FROM njc_band_members WHERE cat=?').bind(cat).first()) throw Error('this Cat is already in a call group; leave it first');
    const n = await db.prepare('SELECT COUNT(*) AS c FROM njc_band_members WHERE band=?').bind(b.id).first();
    if ((n?.c || 0) >= MAX_MEMBERS) throw Error(`a call group has at most ${MAX_MEMBERS} Cats`);
    await db.prepare('INSERT INTO njc_band_members (band, cat, holder, joined_at, sig) VALUES (?,?,?,?,?)').bind(b.id, cat, holder, now, sig).run();
    return {schema: BANDS_SCHEMA, signed: true, joined: {band: b.id, name, cat}};
  }
  if (action === 'leave') {
    const b = await db.prepare('SELECT id FROM njc_bands WHERE name=?').bind(name).first();
    const r = b ? await db.prepare('DELETE FROM njc_band_members WHERE band=? AND cat=?').bind(b.id, cat).run() : null;
    if (!r?.meta?.changes) throw Error('this Cat is not in that call group');
    return {schema: BANDS_SCHEMA, signed: true, left: {band: b.id, name, cat}};
  }
  await db.prepare('INSERT INTO njc_paper_follows (cat, holder, bands, cats, set_at, sig) VALUES (?,?,?,?,?,?) ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder, bands=excluded.bands, cats=excluded.cats, set_at=excluded.set_at, sig=excluded.sig')
    .bind(cat, holder, JSON.stringify(bands), JSON.stringify(cats), now, sig).run();
  return {schema: BANDS_SCHEMA, signed: true, paper: {cat, bands, cats}, note: 'Paper trading: every call this Cat follows from now on is listed with its 24 hour result. Nothing is bought or sold.'};
}

// A member's callouts count for the band only from its join, and only while the holder who joined is the one calling.
const memberRows = (rows, m) => rows.filter(r => r.cat === m.cat && r.holder === m.holder && r.received_at >= m.joined_at);

export async function bandsRead(db, {band} = {}) {
  await ensure(db);
  const {results: bands = []} = await db.prepare('SELECT * FROM njc_bands').all();
  const {results: members = []} = await db.prepare('SELECT * FROM njc_band_members').all();
  const {results: rows = []} = await db.prepare('SELECT * FROM njc_callouts').all();
  const scored = rows.filter(r => r.scored_at);
  const summary = bands.map(b => {
    const ms = members.filter(m => m.band === b.id), mine = ms.flatMap(m => memberRows(scored, m));
    const s = catBoard(mine.map(r => ({...r, cat: b.id})), {}).cats[0] || {final: 0, hits: 0, flagged: 0, hitRate: null, lowerBound: 0, verified: false, median24: null, ranked: false};
    return {band: b.id, name: b.name, founderCat: b.founder_cat, cats: ms.map(m => m.cat), members: ms.length, ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'cat')), ranked: s.ranked && ms.length >= MIN_MEMBERS};
  }).sort((x, y) => (y.ranked - x.ranked) || (y.lowerBound - x.lowerBound) || (y.final - x.final));
  const all = catBoard(scored, {});
  if (band != null) {
    const b = summary.find(x => x.band === Number(band) || x.name.toLowerCase() === String(band).toLowerCase());
    if (!b) throw Error('no such call group');
    const ms = members.filter(m => m.band === b.band), list = ms.flatMap(m => memberRows(rows, m)).sort((x, y) => y.n - x.n).slice(0, 100);
    return {schema: BANDS_SCHEMA, band: b, baselineMedian24: all.baselineMedian24, callouts: list.map(r => ({n: r.n, cat: r.cat, coin: r.token, symbol: r.symbol, at: new Date(r.received_at).toISOString(), score24: r.scored_at ? {scored: r.scored24, flagged: !!r.flagged, rug: !!r.rug24} : null}))};
  }
  return {schema: BANDS_SCHEMA, baselineMedian24: all.baselineMedian24, groups: summary, bands: summary, how: 'A call group\'s record is its Cats\' calls from when each joined, while the same holder is calling. Wins, ranking and the verified bar work like the Cat leaderboard. A public record, not advice.'};
}

// PAPER: the followed callouts since the follow was set, with their 24 h scores as multiples. Never dollars.
export async function paperRead(db, {cat}) {
  await ensure(db);
  const f = await db.prepare('SELECT * FROM njc_paper_follows WHERE cat=?').bind(Number(cat)).first();
  if (!f) return {schema: BANDS_SCHEMA + '#paper', mode: 'PAPER', cat: Number(cat), follows: null, note: 'No paper trading set for this Cat. Its holder sets it with call_group {action:"follow"}.'};
  const bands = JSON.parse(f.bands), cats = JSON.parse(f.cats);
  const {results: members = []} = bands.length ? await db.prepare(`SELECT * FROM njc_band_members WHERE band IN (${bands.map(() => '?').join(',')})`).bind(...bands).all() : {results: []};
  const {results: rows = []} = await db.prepare('SELECT * FROM njc_callouts WHERE received_at>=?').bind(f.set_at).all();
  const picked = new Map();
  for (const r of rows) if (cats.includes(r.cat) || members.some(m => m.cat === r.cat && m.holder === r.holder && r.received_at >= m.joined_at)) picked.set(r.n, r);
  const list = [...picked.values()].sort((a, b) => a.n - b.n), fin = list.filter(r => r.scored_at), mult = fin.map(r => (r.flagged || r.scored24 == null ? 0 : r.scored24));
  const mean = mult.length ? Math.round(mult.reduce((a, b) => a + b, 0) / mult.length * 10_000) / 10_000 : null;
  return {schema: BANDS_SCHEMA + '#paper', mode: 'PAPER', cat: Number(cat), follows: {bands, cats, since: new Date(f.set_at).toISOString()}, positions: list.length, final: fin.length, meanMultiple24: mean,
    positionsList: list.slice(-100).map(r => ({n: r.n, cat: r.cat, coin: r.token, symbol: r.symbol, at: new Date(r.received_at).toISOString(), multiple24: r.scored_at ? (r.flagged || r.scored24 == null ? 0 : r.scored24) : null})),
    how: 'Paper trading: an equal-size paper position at each followed call\'s call price, closed at its 24 hour result (a rug, or a call whose caller traded the coin, counts 0). Results as multiples only; nothing is bought, sold or promised.'};
}

// The public dataset: every callout and its stored 24 h score, one JSON object per line, oldest first.
export async function datasetJsonl(db) {
  await ensure(db);
  const {results = []} = await db.prepare('SELECT n, cat, token, symbol, received_at, block, hash, prev, method, scored24, multiple24, peak24, rug24, flagged, scored_at FROM njc_callouts ORDER BY n').all();
  return results.map(r => JSON.stringify({n: r.n, cat: r.cat, coin: r.token, symbol: r.symbol, at: new Date(r.received_at).toISOString(), block: r.block, hash: r.hash, prev: r.prev,
    score24: r.scored_at ? {method: r.method, scored: r.scored24, multiple: r.multiple24, peak: r.peak24, rug: !!r.rug24, flagged: !!r.flagged} : null})).join('\n') + (results.length ? '\n' : '');
}
