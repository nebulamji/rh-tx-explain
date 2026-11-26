// The Bandstand: ranked seats for $JAZZ holders, computed live from Robinhood Chain (KB 11-26). Seats are ranks, not
// thresholds: the top 10 wallets by score hold the First Chair seats and the next 30 the Front Line seats. Fall out of
// rank and the seat goes to whoever passed you.
//   score = $JAZZ held (wallet + staked in $JAZZ's StakeKit vault + lifetime burned) x (1 + min(days at or above 1,000,000, 30) / 30)
// "Days at or above 1,000,000" counts from the last time the wallet's balance (wallet + stake) reached 1M and stayed there.
// Project, infrastructure and pool wallets never take a seat (the burn board's exclusion list). Seats are per wallet: a
// JazzCat's own wallet is scored like any other wallet. Read-only: no signer, no claim, no payout.
// Naming (laptop Claude 19:56Z, binding): in public the seats are First Chair (top 10) and Front Line (next 30); the
// 30M Headliner and 10M Bandleader holder tiers keep their names. Internal ids stay headliner/bandleader (seat values,
// headliners[]/bandleaders[]) because readers depend on them; firstChair[]/frontLine[] are aliases of the same rows.
import {EXCLUDED, PONS_FACTORY} from './jazz-burns.mjs';
import {PRESALE_SNAPSHOT} from './presale.mjs';
import {JAZZ_STAKE_VAULT} from './jazz-holders.mjs';

// Our own wallets and contracts and the Pons trading infra that the burn board's list doesn't carry (KB spec: "and our own
// wallets"). Kept here, not in EXCLUDED, so the burn board's prizes don't move. None held a rank on 11-26 20:20Z.
export const OWN_AND_INFRA = new Set([
  '0x176eca89413a239a85cc02cb97cb8df9965037dd', // agent executor
  '0xf4ddab4ad61ab96ca6361326fde48a567da6f81f', // Cat Calls judge (Call Book v2 + v3)
  '0xca249d64bc49fb33182c46939816dc4bae0f8189', // Call Book v2
  '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca', // Call Book v3
  '0x5a493b2555fceea537d4674b27c050bbcfbd172f', // CatPayees
  '0x738032c133063da98b27982f601625712b2b7b2a', // CatPayees payee implementation
  '0xcbf67a0d82397d89720f1389224b4c9e2a8be227', // Patron Card
  '0x92475293e578c7d88651d160d2b0e45e04e4528b', // Pons trading router
  String(PONS_FACTORY).toLowerCase(), String(JAZZ_STAKE_VAULT).toLowerCase(),
]);
export const BANDSTAND_EXCLUDED = new Set([...EXCLUDED, ...OWN_AND_INFRA]);

export const SEATS = {headliner: 10, bandleader: 30};
export const SEAT_NAMES = {headliner: 'Top 10 holder', bandleader: 'Top 40 holder'};
const ALIAS = {headliner: 'firstChair', bandleader: 'frontLine'};
export const AGE_MINIMUM = 1_000_000, AGE_CAP_DAYS = 30;
// What a seat unlocks first: its mint limit on the JazzCats allowlist uploaded after the 12-02 snapshot.
export const MINT_LIMITS = {headliner: 10, bandleader: 7, presale: 5};
export const RULE = `score = $JAZZ held (wallet + staked + lifetime burned) x (1 + min(days at or above ${AGE_MINIMUM.toLocaleString('en-US')}, ${AGE_CAP_DAYS}) / ${AGE_CAP_DAYS}). The top ${SEATS.headliner} wallets by score are the top ${SEATS.headliner} holders; the next ${SEATS.bandleader} are holders ranked ${SEATS.headliner + 1} to ${SEATS.headliner + SEATS.bandleader}. Project, infrastructure and pool wallets are never ranked.`;
export const SNAPSHOT_RULE = `The ranks held at ${PRESALE_SNAPSHOT} (the JazzCats presale snapshot) set the mint limits on the allowlist uploaded to OpenSea: top ${SEATS.headliner} holders: ${MINT_LIMITS.headliner} per wallet; holders ranked ${SEATS.headliner + 1} to ${SEATS.headliner + SEATS.bandleader}: ${MINT_LIMITS.bandleader}; presale wallets: ${MINT_LIMITS.presale}. As on the presale list, a wallet that is a contract on Robinhood Chain (other than an EIP-7702 account) is left off the allowlist; its rank still stands.`;

const seatOf = rank => (rank <= SEATS.headliner ? 'headliner' : rank <= SEATS.headliner + SEATS.bandleader ? 'bandleader' : null);
const r2 = x => Math.round(x * 100) / 100;
const jazzOf = wei => Number(BigInt(wei) / 10n ** 14n) / 1e4;

/** holders: jazzHolders({minimum: 1_000_000}) (balance includes the StakeKit stake); burns: readBurns() rows. */
export function bandstand(holders, burns, {now = Date.now(), excluded = BANDSTAND_EXCLUDED} = {}) {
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
  const out = r => ({rank: r.rank, seat: r.seat, seatName: r.seat ? SEAT_NAMES[r.seat] : null, address: r.address, score: r2(r.score), held: r.held, staked: r.staked, burned: r.burned, daysAt1M: r.daysAt1M, factor: r.factor});
  const first = rows.filter(r => r.seat === 'headliner').map(out), front = rows.filter(r => r.seat === 'bandleader').map(out);
  const cutoff = {headliner: first.at(-1)?.score ?? null, bandleader: front.at(-1)?.score ?? null};
  const bySeat = [...first, ...front].map(r => ({address: r.address, seat: r.seat, seatName: r.seatName, limit: MINT_LIMITS[r.seat]}));
  return {schema: 'njc-bandstand/v1', observedAt: new Date(now).toISOString(), block: holders?.block ?? null, chainId: 4663, token: '0x1f243c6638a6becd787f326b240227687a3835bc',
    rule: RULE, seatNames: SEAT_NAMES,
    seats: {firstChair: SEATS.headliner, frontLine: SEATS.bandleader, headliner: SEATS.headliner, bandleader: SEATS.bandleader}, ranked: rows.length,
    cutoff: {firstChair: cutoff.headliner, frontLine: cutoff.bandleader, ...cutoff},
    firstChair: first, frontLine: front, headliners: first, bandleaders: front,
    next: rows.slice(SEATS.headliner + SEATS.bandleader, SEATS.headliner + SEATS.bandleader + 10).map(out),
    mintLimits: {firstChair: MINT_LIMITS.headliner, frontLine: MINT_LIMITS.bandleader, ...MINT_LIMITS, snapshotAt: PRESALE_SNAPSHOT, rule: SNAPSHOT_RULE, bySeat},
    unlocks: {now: `Mint limits on the JazzCats allowlist from the ${PRESALE_SNAPSHOT.slice(0, 10)} snapshot: top ${SEATS.headliner} holders: ${MINT_LIMITS.headliner} per wallet; holders ranked ${SEATS.headliner + 1} to ${SEATS.headliner + SEATS.bandleader}: ${MINT_LIMITS.bandleader}.`,
      later: 'More privileges for top holders are announced when they ship; each lasts only while the wallet keeps its rank.'},
    note: 'Top holder ranks are read from chain: they bring first pick and allocations, never a payout. Separate from access by amount held (hold 100K, 1M, 10M or 30M $JAZZ).',
    fields: 'headliners[]/bandleaders[] are the same rows as firstChair[]/frontLine[]; seat is the internal id (headliner = top 10 holders, bandleader = holders ranked 11 to 40), seatName the public name.',
    _rows: rows};
}

/** One wallet: its rank, seat, score and the gap to the next seat up (in score, and in $JAZZ at its current age factor). */
export function bandstandRow(b, address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw Error('address must be a 0x address.');
  const base = {schema: 'njc-bandstand-wallet/v1', observedAt: b.observedAt, block: b.block, address: a, rule: b.rule, mintLimits: {rule: b.mintLimits.rule}};
  if (BANDSTAND_EXCLUDED.has(a)) return {...base, status: 'excluded', note: 'Project, infrastructure and pool wallets are never ranked.'};
  const rows = b._rows, me = rows.find(r => r.address === a);
  const lastOf = seat => rows.filter(r => r.seat === seat).at(-1) || null;
  const gapTo = {};
  const put = (seat, score, jazz) => { gapTo[seat] = gapTo[ALIAS[seat]] = {seatName: SEAT_NAMES[seat], score: r2(score), jazz}; };
  if (!me) {
    const bl = lastOf('bandleader');
    put('bandleader', bl ? bl.score : 0, bl ? Math.ceil(bl.score) + 1 : 1);
    return {...base, status: 'unranked', rank: null, seat: null, seatName: null, score: 0, gapTo, note: 'No $JAZZ held, staked or burned by this wallet.'};
  }
  const hl = lastOf('headliner'), bl = lastOf('bandleader');
  const gap = target => Math.max(0, target.score - me.score);
  if (me.seat !== 'headliner' && hl) put('headliner', gap(hl), Math.ceil(gap(hl) / me.factor) + 1);
  if (!me.seat && bl) put('bandleader', gap(bl), Math.ceil(gap(bl) / me.factor) + 1);
  const below = rows[me.rank] || null;
  return {...base, status: me.seat ? 'seated' : 'ranked', rank: me.rank, seat: me.seat, seatName: me.seat ? SEAT_NAMES[me.seat] : null,
    score: r2(me.score), held: me.held, staked: me.staked, burned: me.burned, daysAt1M: me.daysAt1M, factor: me.factor,
    mintLimit: me.seat ? MINT_LIMITS[me.seat] : null, gapTo,
    ...(me.seat && below ? {leadOverNext: r2(me.score - below.score)} : {}),
    note: me.seat ? `A ${SEAT_NAMES[me.seat].toLowerCase()} now, for as long as the rank holds; mint limits follow the ranks at ${PRESALE_SNAPSHOT}.` : 'Gap in $JAZZ assumes your current holding-age factor.'};
}

export const BANDSTAND_TOOL = {name: 'bandstand', title: 'Top $JAZZ holders: the top 10 and holders ranked 11 to 40',
  description: `Free. The top ${SEATS.headliner + SEATS.bandleader} $JAZZ holders, ranked live from Robinhood Chain. ${RULE} With address: that wallet's rank, whether it is a top 10 or top 40 holder, its score and the gap to the next group up. Top holders get first pick and allocations (now: the JazzCats allowlist mint limit, top ${SEATS.headliner} holders: ${MINT_LIMITS.headliner} per wallet; holders ranked ${SEATS.headliner + 1} to ${SEATS.headliner + SEATS.bandleader}: ${MINT_LIMITS.bandleader}); never a payout. Separate from access by amount held.`,
  inputSchema: {type: 'object', properties: {address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'}}, additionalProperties: false}};
export const publicView = b => { const {_rows, ...rest} = b; return rest; };
