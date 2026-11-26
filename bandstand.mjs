// The Bandstand: ranked seats for $JAZZ holders, computed live from Robinhood Chain (KB 11-26). Seats are ranks, not
// thresholds: the top 10 wallets by score hold the Headliner seats and the next 30 the Bandleader seats. Fall out of rank
// and the seat goes to whoever passed you.
//   score = $JAZZ held (wallet + staked in $JAZZ's StakeKit vault + lifetime burned) x (1 + min(days at or above 1,000,000, 30) / 30)
// "Days at or above 1,000,000" counts from the last time the wallet's balance (wallet + stake) reached 1M and stayed there.
// Project, infrastructure and pool wallets never take a seat (the burn board's exclusion list). Seats are per wallet: a
// JazzCat's own wallet is scored like any other wallet. Read-only: no signer, no claim, no payout.
import {EXCLUDED} from './jazz-burns.mjs';
import {PRESALE_SNAPSHOT} from './presale.mjs';

export const SEATS = {headliner: 10, bandleader: 30};
export const AGE_MINIMUM = 1_000_000, AGE_CAP_DAYS = 30;
// What a seat unlocks first: its mint limit on the JazzCats allowlist uploaded after the 12-02 snapshot.
export const MINT_LIMITS = {headliner: 10, bandleader: 7, presale: 5};
export const RULE = `score = $JAZZ held (wallet + staked + lifetime burned) x (1 + min(days at or above ${AGE_MINIMUM.toLocaleString('en-US')}, ${AGE_CAP_DAYS}) / ${AGE_CAP_DAYS}). Top ${SEATS.headliner} wallets: Headliner seats. Next ${SEATS.bandleader}: Bandleader seats. Project, infrastructure and pool wallets never take a seat.`;
export const SNAPSHOT_RULE = `The seats held at ${PRESALE_SNAPSHOT} (the JazzCats presale snapshot) set the mint limits on the allowlist uploaded to OpenSea: Headliner ${MINT_LIMITS.headliner} per wallet, Bandleader ${MINT_LIMITS.bandleader}, presale-qualified ${MINT_LIMITS.presale}. As on the presale list, a wallet that is a contract on Robinhood Chain (other than an EIP-7702 account) is left off the allowlist; its seat still stands.`;

const seatOf = rank => (rank <= SEATS.headliner ? 'headliner' : rank <= SEATS.headliner + SEATS.bandleader ? 'bandleader' : null);
const r2 = x => Math.round(x * 100) / 100;
const jazzOf = wei => Number(BigInt(wei) / 10n ** 14n) / 1e4;

/** holders: jazzHolders({minimum: 1_000_000}) (balance includes the StakeKit stake); burns: readBurns() rows. */
export function bandstand(holders, burns, {now = Date.now(), excluded = EXCLUDED} = {}) {
  const burned = new Map();
  for (const b of burns?.rows || []) burned.set(b.from, (burned.get(b.from) || 0n) + BigInt(b.amount));
  const byAddr = new Map((holders?.rows || []).map(h => [h.address, h]));
  const wallets = [...new Set([...byAddr.keys(), ...burned.keys()])].filter(a => !excluded.has(a));
  const rows = wallets.map(address => {
    const h = byAddr.get(address), held = h ? h.balance : 0, staked = h ? h.staked : 0, burnt = jazzOf(burned.get(address) || 0n);
    const since = h && h.aboveMinimum && h.aboveMinimumSince ? Date.parse(h.aboveMinimumSince) : null;
    const days = since != null ? Math.max(0, (now - since) / 86400e3) : 0, factor = 1 + Math.min(days, AGE_CAP_DAYS) / AGE_CAP_DAYS;
    return {address, score: (held + burnt) * factor, held, staked, burned: burnt, daysAt1M: Math.floor(days * 10) / 10, aboveSince: h?.aboveMinimumSince ?? null, factor: Math.round(factor * 1000) / 1000};
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score || (a.address < b.address ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; r.seat = seatOf(r.rank); });
  const seated = rows.filter(r => r.seat);
  const out = r => ({rank: r.rank, seat: r.seat, address: r.address, score: r2(r.score), held: r.held, staked: r.staked, burned: r.burned, daysAt1M: r.daysAt1M, factor: r.factor});
  return {schema: 'njc-bandstand/v1', observedAt: new Date(now).toISOString(), block: holders?.block ?? null, chainId: 4663, token: '0x1f243c6638a6becd787f326b240227687a3835bc',
    rule: RULE, seats: {headliner: SEATS.headliner, bandleader: SEATS.bandleader}, ranked: rows.length,
    cutoff: {headliner: seated.filter(r => r.seat === 'headliner').at(-1) ? r2(seated.filter(r => r.seat === 'headliner').at(-1).score) : null,
      bandleader: seated.filter(r => r.seat === 'bandleader').at(-1) ? r2(seated.filter(r => r.seat === 'bandleader').at(-1).score) : null},
    headliners: seated.filter(r => r.seat === 'headliner').map(out), bandleaders: seated.filter(r => r.seat === 'bandleader').map(out),
    next: rows.slice(SEATS.headliner + SEATS.bandleader, SEATS.headliner + SEATS.bandleader + 10).map(out),
    mintLimits: {...MINT_LIMITS, snapshotAt: PRESALE_SNAPSHOT, rule: SNAPSHOT_RULE,
      bySeat: seated.map(r => ({address: r.address, seat: r.seat, limit: MINT_LIMITS[r.seat]}))},
    unlocks: {now: `Mint limits on the JazzCats allowlist from the ${PRESALE_SNAPSHOT.slice(0, 10)} snapshot: Headliner ${MINT_LIMITS.headliner}, Bandleader ${MINT_LIMITS.bandleader}.`,
      later: 'More seat privileges are announced when they ship; a seat is held only while its rank is.'},
    note: 'Seats are a rank among holders, read from chain: first claim and allocation, never a payout.',
    _rows: rows};
}

/** One wallet: its rank, seat, score and the gap to the next seat up (in score, and in $JAZZ at its current age factor). */
export function bandstandRow(b, address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw Error('address must be a 0x address.');
  const base = {schema: 'njc-bandstand-wallet/v1', observedAt: b.observedAt, block: b.block, address: a, rule: b.rule, mintLimits: {rule: b.mintLimits.rule}};
  if (EXCLUDED.has(a)) return {...base, status: 'excluded', note: 'Project, infrastructure and pool wallets never take a seat.'};
  const rows = b._rows, me = rows.find(r => r.address === a);
  const lastOf = seat => rows.filter(r => r.seat === seat).at(-1) || null;
  const gap = (target, mine) => target == null ? null : Math.max(0, target - mine);
  const toJazz = (score, factor) => score == null ? null : Math.ceil(score / factor);
  if (!me) {
    const bl = lastOf('bandleader');
    return {...base, status: 'unranked', rank: null, seat: null, score: 0,
      gapTo: {bandleader: bl ? {score: r2(bl.score), jazz: Math.ceil(bl.score) + 1} : {score: 0, jazz: 1}},
      note: 'No $JAZZ held, staked or burned by this wallet.'};
  }
  const hl = lastOf('headliner'), bl = lastOf('bandleader');
  const gapTo = {};
  if (me.seat !== 'headliner' && hl) { const g = gap(hl.score, me.score); gapTo.headliner = {score: r2(g), jazz: toJazz(g, me.factor) + 1}; }
  if (!me.seat && bl) { const g = gap(bl.score, me.score); gapTo.bandleader = {score: r2(g), jazz: toJazz(g, me.factor) + 1}; }
  const below = rows[me.rank] || null;
  return {...base, status: me.seat ? 'seated' : 'ranked', rank: me.rank, seat: me.seat, score: r2(me.score), held: me.held, staked: me.staked, burned: me.burned,
    daysAt1M: me.daysAt1M, factor: me.factor, mintLimit: me.seat ? MINT_LIMITS[me.seat] : null, gapTo,
    ...(me.seat && below ? {leadOverNext: r2(me.score - below.score)} : {}),
    note: me.seat ? `Seated now. The seat holds while the rank does; mint limits follow the seats at ${PRESALE_SNAPSHOT}.` : 'Gap in $JAZZ assumes your current holding-age factor.'};
}

export const BANDSTAND_TOOL = {name: 'bandstand', title: 'The Bandstand: ranked $JAZZ seats (Headliner, Bandleader)',
  description: `Free. Ranked seats read live from Robinhood Chain: the top ${SEATS.headliner} wallets by score hold the Headliner seats, the next ${SEATS.bandleader} the Bandleader seats. ${RULE} With address: that wallet's rank, seat, score and the gap to the next seat. Seats unlock first claims and allocations (now: the JazzCats allowlist mint limit, Headliner ${MINT_LIMITS.headliner}, Bandleader ${MINT_LIMITS.bandleader}); never a payout.`,
  inputSchema: {type: 'object', properties: {address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'}}, additionalProperties: false}};
export const publicView = b => { const {_rows, ...rest} = b; return rest; };
