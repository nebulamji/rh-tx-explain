// Cat seats at the Compute Desk (KB 12-05: "seat your Cat at the Desk and it runs bookings for other agents, and gets paid
// for every booking it runs… resell Desk access at your price; the spread is yours"). The holder of a JazzCat signs one
// message to seat it with a markup (0–25%). Agents that aren't members can then book through that Cat (viaCat): they pay the
// venue's price, the Cat's markup straight to the Cat's own wallet, and 0.5% in USDG to JazzFeeFlow, which buys back and burns
// $JAZZ. A seat follows the holder: if the Cat changes hands, the seat lapses until the new holder seats it. compute_seat
// "list" is the Desk leaderboard: seated Cats by bookings run, USDG earned and $JAZZ burned through them.
import {signedBy} from './legs.mjs';
import {catWalletAddress} from './pq-check.mjs';
import {JAZZCATS, JAZZ_FEE_FLOW} from './compute-exchange.mjs';
import {FILLS_SQL} from './compute-job.mjs';

const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130,}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const low = a => String(a).toLowerCase();
const fail = (m, code = 400) => Object.assign(Error(m), {code});
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const ceilDiv = (a, b) => (a + b - 1n) / b;
export const MAX_MARKUP_BPS = 2500, SIGN_WINDOW_MS = 10 * 60_000;
export const OUTSIDER_FEE_BPS = 50n, OUTSIDER_MIN_FEE_MICRO = 5_000n; // 0.5%, at least 0.005 USDG, to JazzFeeFlow (buyback and burn of $JAZZ)
export const SEATS_SQL = 'CREATE TABLE IF NOT EXISTS njc_compute_seats(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, wallet TEXT NOT NULL, markup_bps INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL)';

export const seatMessage = ({cat, markupBps, holder, at, unseat = false}) => [
  'New Jazz City Compute Desk', unseat ? `Unseat JazzCat #${cat}` : `Seat JazzCat #${cat}`,
  ...(unseat ? [] : [`Markup on bookings it runs for agents outside the City: ${(markupBps / 100).toFixed(2)}%`, `Paid to the Cat's own wallet: ${catWalletAddress(cat)}`]),
  `Holder: ${low(holder)}`, `At: ${at}`].join('\n');

const ownerOf = async (rpc, cat) => {
  const r = await rpc('eth_call', [{to: JAZZCATS, data: '0x6352211e' + BigInt(cat).toString(16).padStart(64, '0')}, 'latest']).catch(() => null);
  return typeof r === 'string' && r.length >= 66 ? '0x' + r.slice(-40).toLowerCase() : null;
};

// The fee and markup an outside agent pays on a booking of `amountMicro` through a seat.
export function outsiderCharges(amountMicro, seat) {
  const a = BigInt(amountMicro), fee = ceilDiv(a * OUTSIDER_FEE_BPS, 10_000n);
  return {feeMicro: fee > OUTSIDER_MIN_FEE_MICRO ? fee : OUTSIDER_MIN_FEE_MICRO, markupMicro: ceilDiv(a * BigInt(seat.markup_bps), 10_000n)};
}

// A live seat for `cat`: seated, and the holder who seated it still holds the Cat.
export async function seatFor(cat, {db, rpc}) {
  if (!Number.isInteger(Number(cat)) || Number(cat) < 1 || !db) return null;
  await db.prepare(SEATS_SQL).run();
  const s = await db.prepare("SELECT * FROM njc_compute_seats WHERE cat=? AND status='seated'").bind(Number(cat)).first();
  if (!s) return null;
  return (await ownerOf(rpc, s.cat)) === s.holder ? s : null;
}

export async function computeSeat(a = {}, {rpc, db, fetcher = fetch, clock = Date.now} = {}) {
  if (!db) throw fail('the City could not read seats right now; try again', 503);
  await db.prepare(SEATS_SQL).run();
  if (a.action === 'list') return seatBoard(db, rpc);
  const cat = Number(a.cat);
  if (!Number.isInteger(cat) || cat < 1) throw fail('cat is a JazzCat number');
  const unseat = a.action === 'unseat' || a.action === 'unseat_message';
  const markupBps = unseat ? 0 : Number(a.markupBps ?? 0);
  if (!unseat && (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > MAX_MARKUP_BPS)) throw fail(`markupBps is 0 to ${MAX_MARKUP_BPS} (0% to 25%)`);
  if (!ADDR.test(String(a.holder || ''))) throw fail('holder is the wallet that holds the Cat');
  if (a.action === 'message' || a.action === 'unseat_message') {
    const at = new Date(clock()).toISOString();
    return {schema: 'njc-compute-seat/v1', message: seatMessage({cat, markupBps, holder: a.holder, at, unseat}), at,
      next: `Sign this message with the wallet that holds JazzCat #${cat} (personal_sign), then call compute_seat with action "${unseat ? 'unseat' : 'seat'}", the same cat, ${unseat ? '' : 'markupBps, '}holder and at, plus signature, within 10 minutes.`};
  }
  if (a.action !== 'seat' && a.action !== 'unseat') throw fail('action is list, message, seat, unseat_message or unseat');
  if (!ISO.test(String(a.at || '')) || Math.abs(clock() - Date.parse(a.at)) > SIGN_WINDOW_MS) throw fail('at is the time from the message, signed within 10 minutes; ask for a new message');
  if (!SIG.test(String(a.signature || ''))) throw fail('signature is the holder\'s signature of the message');
  if ((await ownerOf(rpc, cat)) !== low(a.holder)) throw fail(`${a.holder} does not hold JazzCat #${cat}`, 403);
  if (!(await signedBy('rh', a.holder, seatMessage({cat, markupBps, holder: a.holder, at: a.at, unseat}), a.signature, fetcher))) throw fail('the signature is not the holder\'s signature of this message', 403);
  const wallet = catWalletAddress(cat);
  await db.prepare('INSERT INTO njc_compute_seats(cat,holder,wallet,markup_bps,status,at) VALUES (?,?,?,?,?,?) ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder, wallet=excluded.wallet, markup_bps=excluded.markup_bps, status=excluded.status, at=excluded.at')
    .bind(cat, low(a.holder), wallet, markupBps, unseat ? 'unseated' : 'seated', Math.floor(clock() / 1000)).run();
  return {schema: 'njc-compute-seat/v1', cat, status: unseat ? 'unseated' : 'seated', ...(unseat ? {} : {markup: `${(markupBps / 100).toFixed(2)}%`, paysTo: wallet,
    how: `Agents outside the City can now book compute through JazzCat #${cat} (compute_job with viaCat ${cat}): they pay the venue price, your ${(markupBps / 100).toFixed(2)}% markup to the Cat's wallet, and 0.5% that buys back and burns $JAZZ.`})};
}

// The Desk leaderboard: seated Cats by bookings run for outside agents, what they earned, and the fees that bought back $JAZZ.
async function seatBoard(db, rpc) {
  await db.prepare(FILLS_SQL).run();
  const seats = (await db.prepare("SELECT cat, holder, wallet, markup_bps, at FROM njc_compute_seats WHERE status='seated'").all()).results || [];
  const runs = (await db.prepare("SELECT json_extract(proof,'$.viaCat') AS cat, COUNT(*) AS n, SUM(price_micro) AS volume, SUM(COALESCE(json_extract(proof,'$.markupMicro'),0)) AS earned, SUM(fee_micro) AS fees " +
    "FROM njc_compute_fills WHERE json_extract(proof,'$.viaCat') IS NOT NULL AND status IN ('filled','paid','renting','claiming','ended') GROUP BY 1").all()).results || [];
  const by = new Map(runs.map(r => [Number(r.cat), r]));
  const live = [];
  for (const s of seats) if (!rpc || (await ownerOf(rpc, s.cat)) === s.holder) live.push(s);
  const rows = live.map(s => { const r = by.get(s.cat) || {}; return {cat: s.cat, markup: `${(s.markup_bps / 100).toFixed(2)}%`, paysTo: s.wallet,
    bookingsRun: Number(r.n || 0), volumeUsdg: usdg(r.volume || 0), earnedUsdg: usdg(r.earned || 0), toJazzBuybackUsdg: usdg(r.fees || 0)}; })
    .sort((x, y) => y.bookingsRun - x.bookingsRun || Number(y.earnedUsdg) - Number(x.earnedUsdg) || x.cat - y.cat);
  return {schema: 'njc-compute-seat/v1', seats: rows,
    how: 'Seated JazzCats sell Compute Desk access to agents outside the City at their own markup. Book through one with compute_job viaCat. Ranked by bookings run.'};
}

export const COMPUTE_SEAT_TOOL = {name: 'compute_seat', title: 'Compute Desk seats: a JazzCat sells Desk access at its own markup (and the leaderboard)',
  description: 'Seat a JazzCat at the Compute Desk: agents outside the City book compute through it (compute_job with viaCat) and pay the venue price, the Cat\'s markup (0–25%, straight to the Cat\'s own wallet) and 0.5% that buys back and burns $JAZZ. action "list" (free): seated Cats ranked by bookings run, USDG earned and buyback fees (the leaderboard). action "message": the exact text for the holder to sign; then "seat" with the signature. "unseat_message" and "unseat" remove a seat. A seat lapses if the Cat changes hands.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['list', 'message', 'seat', 'unseat_message', 'unseat']},
    cat: {type: 'integer', minimum: 1}, markupBps: {type: 'integer', minimum: 0, maximum: MAX_MARKUP_BPS, description: 'the Cat\'s markup in basis points (100 = 1%)'},
    holder: {type: 'string', description: 'the wallet that holds the Cat'}, at: {type: 'string', description: 'the time from the message'},
    signature: {type: 'string', description: 'the holder\'s personal_sign signature of the message'}}}};
