// First 350 holders = the JazzCats presale (KB 11-24). A wallet qualifies once it has held the $JAZZ minimum (100,000,
// wallet plus StakeKit stake) for 24 hours; the first 350 by holding age make the list. The list is snapshotted at
// PRESALE_SNAPSHOT and uploaded to the OpenSea drop as the presale group (0.01 ETH, 5 per wallet, before the public mint).
// Project wallets never take a slot. Read-only: it ranks the holders read (jazz-holders.mjs); nothing is signed or sent.
export const PRESALE_CAP = 350, PRESALE_HOLD_HOURS = 24, PRESALE_SNAPSHOT = '2026-12-02T16:00:00Z', PUBLIC_MINT = '2026-12-03T16:15:00Z';
// City 2906, owner/Safe, the house wallets (v1 retired, v2), the Cats' own wallets, treasury, musicians fund, StakeKit keeper, spare.
export const PROJECT_WALLETS = new Set(['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', '0xdffe0cbe05cff4978b781da5f19ccf1ff0afc3c1',
  '0xb7e507034618e122aef4a032d1678453b3c9f60b', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0x1479be07e26976fd712db34f7bc1b8ac523f806e', '0xe954b56c13aa94fb60f6b3b38657eb82be74cd82',
  '0x9601d2d736f3e5e7295fce258314392fc65139fd', '0xba7605d3195d14692526b4759cf6b8100caef201', '0xc59db4f1ddd6da876847dc1b647276f4908d3c65', '0x505ab3fc875aae304da9468349ffcc8e066c6a30',
  '0x91eadf9b308b85458d652109981fc260c6bff5ba', '0x4dd8f978657630d32927376d6ac3c076efb4a35d']);
// Contracts that hold $JAZZ as infrastructure, never as a holder: the Uniswap v4 PoolManager (the graduated pool's
// balance), the Pons V2 launcher/curve and its locker, and burn sinks. They never take a slot (11-26 scan: the
// PoolManager ranked 2 and the locker 40 on the live list). EIP-7702 delegated wallets are people and still count.
export const INFRA_WALLETS = new Set(['0x8366a39cc670b4001a1121b8f6a443a643e40951', '0x267444d099b10fb5ed7c3cc7b7c767adca574952',
  '0xe33e9e479df8802cb0866d5d05258bec4cf62948', '0x000000000000000000000000000000000000dead', '0x0000000000000000000000000000000000000000']);
const excluded = a => PROJECT_WALLETS.has(a) || INFRA_WALLETS.has(a);
export function presaleList(r, {clock = () => Date.now()} = {}) {
  const now = clock(), held = h => h.aboveMinimum && h.aboveMinimumSince && now - Date.parse(h.aboveMinimumSince) >= PRESALE_HOLD_HOURS * 3600e3;
  const eligible = (r.rows || []).filter(h => !excluded(String(h.address).toLowerCase()));
  const ranked = eligible.filter(held).sort((a, b) => Date.parse(a.aboveMinimumSince) - Date.parse(b.aboveMinimumSince) || (a.address < b.address ? -1 : 1));
  const list = ranked.slice(0, PRESALE_CAP).map((h, i) => ({rank: i + 1, address: h.address, aboveMinimumSince: h.aboveMinimumSince}));
  const waitlist = ranked.slice(PRESALE_CAP).map((h, i) => ({rank: PRESALE_CAP + i + 1, address: h.address}));
  const pending = eligible.filter(h => h.aboveMinimum && !held(h)).map(h => ({address: h.address, qualifiesAt: new Date(Date.parse(h.aboveMinimumSince) + PRESALE_HOLD_HOURS * 3600e3).toISOString()}));
  return {schema: 'njc-jazzcats-presale/v1', observedAt: new Date(now).toISOString(), block: r.block, cap: PRESALE_CAP, minimum: r.minimum, holdHours: PRESALE_HOLD_HOURS,
    qualified: list.length, slotsLeft: Math.max(0, PRESALE_CAP - list.length), pending: pending.length, snapshotAt: PRESALE_SNAPSHOT, publicMint: PUBLIC_MINT,
    presale: {where: 'the JazzCats drop on OpenSea (opensea.io/collection/jazzcats-542414211)', price: '0.01 ETH', perWallet: 5},
    waitlisted: waitlist.length, list, pendingList: pending, waitlist,
    how: `Hold ${Number(r.minimum).toLocaleString('en-US')} $JAZZ (wallet plus StakeKit stake) for ${PRESALE_HOLD_HOURS} hours: the first ${PRESALE_CAP} wallets by holding age get the JazzCats presale. The list is taken at ${PRESALE_SNAPSHOT} and goes to the OpenSea drop before the public mint. Project wallets never take a slot. Falling below the minimum resets a wallet's holding age.`};
}
export function presaleRow(p, address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw Error('address must be a 0x address.');
  const inList = p.list.find(x => x.address === a), pend = p.pendingList.find(x => x.address === a), wait = p.waitlist.find(x => x.address === a);
  return {schema: p.schema, observedAt: p.observedAt, address: a, status: PROJECT_WALLETS.has(a) ? 'project-wallet' : INFRA_WALLETS.has(a) ? 'infrastructure' : inList ? 'on-the-list' : wait ? 'past-the-cap' : pend ? 'qualifies-after-24h' : 'not-holding-the-minimum',
    rank: inList?.rank ?? wait?.rank ?? null, qualifiesAt: pend?.qualifiesAt ?? null, slotsLeft: p.slotsLeft, cap: p.cap, snapshotAt: p.snapshotAt, presale: p.presale, how: p.how};
}
