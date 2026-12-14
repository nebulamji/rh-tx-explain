// rheilon.mjs: Rheilon crews a Cat's wallet belongs to, for the Cat's record (KB 11-27 playbook: JazzCat #1 is a customer
// of the projects it works with, and what it does there lands on its record). Rheilon (rheilonfinance/rheilon-contracts,
// MIT) is a shared stock account for a crew of 2 to 10 on Robinhood Chain: members pool USDG, pitch trades in Robinhood Stock
// Tokens, vote, and can leave with their share at any time. Reads only.
// The factories' accountsOf lists founding members only (later joins are tracked by events), so membership walks every crew
// both factories made (v2 current, v1 still running) and asks each one isMember.
export const RHEILON = {
  factories: {v2: '0xAfb187494ebb15aD8CC51A1e350747AB8021Fa41', v1: '0x62306E1C55AE3CA8D6CE874c275eeB3C16c349A8'},
  usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  site: 'https://rheilon.com',
};
const MAX_CREWS = 200; // per factory; both are far below it (v2 had 1 crew on 2026-11-27)
const SEL = {accountCount: '0xe4af29fc', allAccounts: '0x6c3fda1d', isMember: '0xa230c524', sharesOf: '0xf5eb42dc', totalShares: '0x3a98ef39',
  open: '0xfcfff16f', seats: '0x9c5655d6', members: '0xbdd4d18d', proposalCount: '0xda35c664', getProposal: '0xc7f758a8', balanceOf: '0x70a08231'};
const KINDS = ['trade', 'add-member', 'set-rules', 'move-registry', 'set-joins'];
const word = v => BigInt(v).toString(16).padStart(64, '0');
const addr = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const call = (to, data) => ['eth_call', [{to, data}, 'latest']];
const words = hex => { const h = String(hex || '0x').slice(2); const out = []; for (let i = 0; i + 64 <= h.length; i += 64) out.push(BigInt('0x' + h.slice(i, i + 64))); return out; };
const asAddr = n => '0x' + n.toString(16).padStart(40, '0');
const need = (r, what) => { if (typeof r !== 'string' || !r.startsWith('0x')) throw new Error(`Rheilon read failed (${what})`); return r; };
// one checked answer per request, by index: a node that leaves an answer out of a batch fails the read (never "not a member")
const answers = async (rpc, calls, what) => { const got = await rpc(calls); return calls.map((_, i) => need(got?.[i], what)); };
const MAX_PITCHES = 50; // the newest ones: older pitches have run, been cancelled or expired (a pitch lives 3 days)

// The crew list (both factories' accountCount and allAccounts) is the same for every Cat. 12-14: the read's three round trips
// in a row took ~6 s of every Cat record (each ~1.5-2 s from the worker). A caller may pass `list` (newCrewList()), kept
// between reads (the worker keeps one per isolate): the list is reused for CREW_LIST_TTL_MS, and kept only when it came back
// whole, so a failed read is never kept as "no crews". A crew made in the last 10 minutes shows once the list is read again.
export const CREW_LIST_TTL_MS = 10 * 60_000;
export const newCrewList = () => ({at: 0, addrs: null});
// One deadline over the whole read (budgetMs): each rpc call has its own ~20 s budget in the worker and this read makes three
// or more in a row, so under a rate limit it had no ceiling. Past the deadline the read fails (the record says it wasn't read),
// never "no crews"; a list that arrives late is still kept for the next read.
export const RHEILON_BUDGET_MS = 8_000;

// rpc(calls) answers [[method, params], ...] with one result per call, as the worker's rpcBatch does.
export async function rheilonCrewsOf(wallet, {rpc, now = Math.floor(Date.now() / 1000), list = null, budgetMs = 0, clock = Date.now} = {}) {
  const read = crewsRead(wallet, {rpc, now, list, clock});
  if (!budgetMs) return read;
  read.catch(() => {}); // answered by the race below; a late failure is never left unhandled
  let t; const late = new Promise((_, no) => { t = setTimeout(() => no(new Error('Rheilon read failed (no answer in time)')), budgetMs); });
  try { return await Promise.race([read, late]); } finally { clearTimeout(t); }
}
async function crewsRead(wallet, {rpc, now, list, clock}) {
  let addrs = list?.addrs && clock() - list.at < CREW_LIST_TTL_MS ? list.addrs : null;
  if (!addrs) {
    const facs = Object.entries(RHEILON.factories);
    const counts = await answers(rpc, facs.map(([, f]) => call(f, SEL.accountCount)), 'accountCount');
    const idx = facs.flatMap(([v, f], i) => { const n = Math.min(Number(BigInt(counts[i])), MAX_CREWS); return Array.from({length: n}, (_, k) => ({v, f, k})); });
    addrs = idx.length ? (await answers(rpc, idx.map(x => call(x.f, SEL.allAccounts + word(x.k))), 'allAccounts')).map((r, i) => ({version: idx[i].v, crew: asAddr(words(r)[0])})) : [];
    if (list) { list.addrs = addrs; list.at = clock(); }
  }
  if (!addrs.length) return {crews: []};
  const member = await answers(rpc, addrs.map(x => call(x.crew, SEL.isMember + addr(wallet))), 'isMember');
  const mine = addrs.filter((_, i) => words(member[i])[0] === 1n);
  const crews = [];
  for (const c of mine) {
    const [shares, total, open, seats, members, usdg, pc] = await answers(rpc, [call(c.crew, SEL.sharesOf + addr(wallet)), call(c.crew, SEL.totalShares), call(c.crew, SEL.open), call(c.crew, SEL.seats),
      call(c.crew, SEL.members), call(RHEILON.usdg, SEL.balanceOf + addr(c.crew)), call(c.crew, SEL.proposalCount)], 'crew');
    const n = Number(BigInt(pc)), first = Math.max(0, n - MAX_PITCHES), ids = Array.from({length: n - first}, (_, k) => first + k);
    const props = ids.length ? await answers(rpc, ids.map(i => call(c.crew, SEL.getProposal + word(i))), 'getProposal') : [];
    const pitches = props.map((r, k) => { const w = words(r).slice(1); // word 0 is the tuple's offset
      return {id: ids[k], kind: KINDS[Number(w[0])] || String(w[0]), proposer: asAddr(w[1]), createdAt: Number(w[2]), expiresAt: Number(w[3]), readyAt: Number(w[4]) || null, executed: w[5] === 1n, cancelled: w[6] === 1n}; });
    const s = BigInt(shares), t = BigInt(total), u = BigInt(usdg);
    crews.push({crew: c.crew, version: c.version, open: words(open)[0] === 1n, seats: Number(BigInt(seats)),
      members: Number(words(members)[1] ?? 0n), shareBps: t ? Number(s * 10000n / t) : 0, crewUsdg: Number(u) / 1e6, catUsdg: t ? Number(u * s / t) / 1e6 : 0,
      pitches: n, live: pitches.filter(p => !p.executed && !p.cancelled && p.expiresAt > now)});
  }
  return {crews};
}

// The record's section: what the Cat is part of on Rheilon. Its USDG there is the Cat's own money in a crew it can leave.
export function rheilonSection(read) {
  if (!read) return {error: 'not read'};
  if (read.error) return {error: read.error};
  return {source: `Rheilon crews this Cat's wallet is a member of (${RHEILON.site}; both factories, read on chain)`, crews: read.crews.length,
    // the Cat's own part only: a crew's member count and total size are the crew's business, not the Cat's record
    rows: read.crews.map(c => ({crew: c.crew, version: c.version, open: c.open, catUsdg: c.catUsdg, pitches: c.pitches,
      live: c.live.map(({id, kind, readyAt, expiresAt}) => ({id, kind, readyAt, expiresAt}))})),
    catUsdgNote: 'catUsdg is the Cat\'s share of the USDG the crew holds; stock tokens a crew holds are paid out in kind on leaving and are not valued here.',
    note: 'A member can leave with its share at any time (deposits wait one hour). JazzCat #1 never proposes or signs a crew trade: Cat trades go through qHooks only, so it leaves a crew if a trade is pitched.'};
}
