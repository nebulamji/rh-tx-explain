// $JAZZ burns, the season leaderboard and the flywheel, read from Robinhood Chain. Reads only.
//
// A burn is any $JAZZ Transfer to the dead address (0x…dEaD) or to the zero address (burn / burnFrom, which lowers total
// supply). Sources:
//   auction   — a JazzFeeFlow bid: the bidder's $JAZZ, burned in the same transaction that sold them the fee basket;
//   city-fees — JazzFeeFlow's burnHeld(): $JAZZ paid straight in as City fees (e.g. Cat Calls);
//   direct    — anything else (a wallet burning its own $JAZZ, City Jobs $JAZZ fees, …).
// Leaderboard (handoff 2f/2g, KB 11-26), recomputable by anyone from the same logs:
//   score = Σ burned × time weight × tier multiplier, over the season's burns;
//   time weight = 1 + 0.5 × (seasonEnd − t) / seasonLength  (early burns count up to 1.5×);
//   tier multiplier = Member 1.1, Partner 1.25, Elite 1.5, Prime 2.0, else 1.0; plus 0.1 if the wallet holds a JazzCat.
//   A wallet's tier = its $JAZZ holding plus its lifetime burned $JAZZ (same thresholds; KB 11-27: added, not compared).
//   A JazzCat's own wallet (ERC-6551) rolls up to the Cat's current holder. Project and infrastructure wallets are excluded.
//   Ranking only: prizes are rewards for using the City, never a payout for holding.
import {TIERS, tierOf} from './tiers.mjs';
import {PROJECT_WALLETS, INFRA_WALLETS} from './presale.mjs';
import {feeShares} from './jazz-fees.mjs';

export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const BULL = '0x30768b5482e5dd8a2487ce0be61e01fa03af37ff';
export const DEAD = '0x000000000000000000000000000000000000dead';
export const ZERO = '0x0000000000000000000000000000000000000000';
export const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2'; // JazzCats
export const PATRON_CARD = '0xcbf67a0d82397d89720f1389224b4c9e2a8be227'; // Jazz World Peace Radio Patron Card (11-26)
// NFTs whose ERC-6551 wallets roll up to the NFT's holder: a burn from a Cat's or a Patron Card's own wallet counts for its holder.
export const BOUND = {[GENESIS]: 'cat', [PATRON_CARD]: 'card'};
export const FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e'; // JazzFeeFlow (stakekit PR #9)
export const SEASON_POOL = '0x9b35a148b9441bd54c986c4b9e16dda1715c2933';
export const JOBS_POOL = '0xc13d826a266c798062fbdf9376761fbea42c3ad0';
export const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
export const ESCROW = '0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e';
export const OLD_SPLITTER = '0x6cf1456958a7853b4e9114e08b723745fcd857a2';
export const PONS_FACTORY = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e';
export const JAZZ_MINT_BLOCK = 119655290;
export const INITIAL_SUPPLY = 10n ** 27n; // 1,000,000,000 $JAZZ
export const POOL_BPS = 500n; // the season pool: 5% of the $JAZZ creator fees credited during the season
export const PRIZE_SPLIT = [50, 30, 20];
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const BUY_TOPIC = '0x486ab12aaa7ee074c346593dced7c8c032f78675a63f58c8cdea4b8b6671d5d6'; // JazzFeeFlow Buy(address,address,uint256,uint16)
const CREDIT = '0x5d104c62f50449fadfe6f4013c8f36588d32737f94b5ac9b83ddad33b3e1ffdf';
const WEI = 10n ** 18n;
export const PRIZES = 'Top burners this season win a 24K Gold Record from the Department of Jazz: limited, most of them 1 of 1s that will ever be made, with some of the 21st century\'s greatest jazz musicians. Plus show and festival tickets, JazzCats, and the rewards pool: 5% of this season\'s $JAZZ trading fees go to the top 3 on the leaderboard (#1 50%, #2 30%, #3 20%). Rewards for using the City, never a payout for holding.';
export const FORMULA = 'score = Σ burned × (1 + 0.5 × (seasonEnd − t) / seasonLength) × holder multiplier (hold 100K $JAZZ: 1.1, 1M: 1.25, 10M: 1.5, 30M: 2.0, else 1.0; +0.1 holding a JazzCat). The amount counted is the higher of what the wallet holds and its lifetime burned $JAZZ. A Cat\'s own wallet counts for its holder. Project and infrastructure wallets excluded.';

/** Seasons are quarterly. Season 1 runs from launch (2026-11-26) to 2027-02-28 23:59:59 UTC; then Mar–May, Jun–Aug, … */
export const SEASON1 = {n: 1, start: Date.UTC(2026, 10, 26), end: Date.UTC(2027, 1, 28, 23, 59, 59), startBlock: 123352381};
export function seasonAt(ms) {
  if (ms <= SEASON1.end) return SEASON1;
  let n = 2, y = 2027, m = 2; // March 2027
  for (;;) {
    const start = Date.UTC(y, m, 1), end = Date.UTC(y, m + 3, 1) - 1000;
    if (ms <= end) return {n, start, end, startBlock: null};
    n++; m += 3; if (m >= 12) { m -= 12; y++; }
  }
}
export const timeWeight = (t, s) => 1 + 0.5 * Math.min(1, Math.max(0, (s.end - t) / (s.end - s.start)));
export const TIER_MULT = {0: 1, 1: 1.1, 2: 1.25, 3: 1.5, 4: 2.0};
export const tierMultiplier = (level, holdsCat) => Math.round(((TIER_MULT[level] ?? 1) + (holdsCat ? 0.1 : 0)) * 100) / 100;
/** A wallet's tier: its holding plus its lifetime burned $JAZZ (base units, 18 decimals). Burning never lowers it. */
export function effectiveTier(balance, burned) {
  const h = BigInt(balance || 0), b = BigInt(burned || 0), t = tierOf(h + b);
  return {...t, by: !b ? 'holding' : !h ? 'burned' : 'holding + burned'};
}
export const EXCLUDED = new Set([...PROJECT_WALLETS, ...INFRA_WALLETS, FEE_FLOW, SEASON_POOL, JOBS_POOL, CITY, OLD_SPLITTER, DEAD, ZERO]);
const addr = t => '0x' + t.slice(26).toLowerCase();
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hex = n => '0x' + n.toString(16);
export const whole = (raw, d = 18) => { const s = BigInt(raw).toString().padStart(d + 1, '0'); const i = s.slice(0, -d), f = s.slice(-d).replace(/0+$/, ''); return f ? `${i}.${f.slice(0, 6)}` : i; };

/** Burn rows from raw logs. transfers: Transfer logs to DEAD/ZERO; buys: JazzFeeFlow Buy logs; times: block -> unix s. */
export function burnRows(transfers, buys, times) {
  const buyer = new Map(buys.map(l => [l.transactionHash, addr(l.topics[1])]));
  return transfers.map(l => {
    const from = addr(l.topics[1]), to = addr(l.topics[2]), block = Number(l.blockNumber), tx = l.transactionHash;
    const source = buyer.get(tx) === from ? 'auction' : from === FEE_FLOW ? 'city-fees' : 'direct';
    return {at: times.get(block) != null ? new Date(times.get(block) * 1000).toISOString() : null, t: times.get(block) ?? null, block, tx,
      logIndex: Number(l.logIndex), from, to, amount: BigInt(l.data).toString(), jazz: whole(BigInt(l.data)), source};
  }).sort((a, b) => b.block - a.block || b.logIndex - a.logIndex);
}

/** Season leaderboard from burn rows. who: wallet -> {owner (after Cat roll-up), level, holdsCat, cat?}. */
export function leaderboard(rows, season, who, {limit = 100} = {}) {
  const by = new Map();
  for (const r of rows) {
    if (r.t == null || r.t * 1000 < season.start || r.t * 1000 > season.end || r.source === 'city-fees') continue;
    const w = who.get(r.from) || {owner: r.from};
    const owner = w.owner || r.from;
    if (EXCLUDED.has(owner) || EXCLUDED.has(r.from)) continue;
    const e = by.get(owner) || {wallet: owner, burned: 0n, burns: 0, weighted: 0, cats: new Set(), cards: new Set()};
    e.burned += BigInt(r.amount); e.burns++;
    e.weighted += Number(BigInt(r.amount) / 10n ** 12n) / 1e6 * timeWeight(r.t * 1000, season);
    if (w.cat) e.cats.add(w.cat);
    if (w.card) e.cards.add(w.card);
    by.set(owner, e);
  }
  const out = [...by.values()].map(e => {
    const w = who.get(e.wallet) || {}, mult = tierMultiplier(w.level || 0, w.holdsCat || e.cats.size > 0);
    return {wallet: e.wallet, burned: whole(e.burned), burnedRaw: e.burned.toString(), burns: e.burns, tier: TIERS.find(t => t.level === w.level)?.name || 'none',
      tierBy: w.tierBy || null, holdsCat: !!(w.holdsCat || e.cats.size), viaCats: [...e.cats], viaCards: [...e.cards], multiplier: mult, score: Math.round(e.weighted * mult * 1e6) / 1e6};
  }).sort((a, b) => b.score - a.score || (BigInt(b.burnedRaw) > BigInt(a.burnedRaw) ? 1 : -1));
  return out.slice(0, limit).map((e, i) => ({rank: i + 1, ...e}));
}

/** Read everything from chain. rpc(calls) = batched JSON-RPC ([method, params][] -> results[]); logRpc the same for 10M-block log windows. */
export async function readBurns({rpc: rpcRaw, logRpc = rpcRaw, fetcher = globalThis.fetch, now = Date.now(), flywheel = null, lock = null, bullRef = CITY}) {
  const rpc = async calls => calls.length ? rpcRaw(calls) : []; // an empty JSON-RPC batch is an error on most nodes
  const [headHex] = await rpc([['eth_blockNumber', []]]);
  const head = Number(headHex), windows = [];
  for (let b = JAZZ_MINT_BLOCK; b <= head; b += 9_000_000) windows.push([b, Math.min(head, b + 8_999_999)]);
  // The last window ends at 'latest': the head above comes from a public node, which can run ahead of the log node.
  const logs = async filter => (await logRpc(windows.map(([a, z], i) => ['eth_getLogs', [{...filter, fromBlock: hex(a), toBlock: i === windows.length - 1 ? 'latest' : hex(z)}]]))).flatMap(x => x || []);
  const [toDead, toZero, buys] = await Promise.all([
    logs({address: JAZZ, topics: [TRANSFER, null, pad(DEAD)]}),
    logs({address: JAZZ, topics: [TRANSFER, null, pad(ZERO)]}),
    logs({address: FEE_FLOW, topics: [BUY_TOPIC]})]);
  const transfers = [...toDead, ...toZero];
  const blocks = [...new Set(transfers.map(l => Number(l.blockNumber)))].sort((a, b) => b - a).slice(0, 2000);
  const times = new Map();
  for (let i = 0; i < blocks.length; i += 200) {
    const res = await rpc(blocks.slice(i, i + 200).map(b => ['eth_getBlockByNumber', [hex(b), false]]));
    res.forEach((r, k) => r && times.set(blocks[i + k], Number(r.timestamp)));
  }
  const rows = burnRows(transfers, buys, times);
  const season = seasonAt(now);

  // Who each burner is: roll-up (an ERC-6551 account of a JazzCat or a Patron Card counts for its holder), tier, JazzCat held.
  const lifetime = new Map();
  for (const r of rows) lifetime.set(r.from, (lifetime.get(r.from) || 0n) + BigInt(r.amount));
  const wallets = [...lifetime.keys()].filter(w => !EXCLUDED.has(w)).slice(0, 500);
  const tokenOf = await rpc(wallets.map(w => ['eth_call', [{to: w, data: '0xfc0c546a'}, 'latest']])); // ERC-6551 token()
  const boundOf = new Map(); // wallet -> {kind: 'cat' | 'card', contract, id}
  wallets.forEach((w, i) => {
    const h = tokenOf[i];
    if (!h || h.length !== 2 + 64 * 3) return;
    const contract = addr('0x' + h.slice(66, 130));
    if (BOUND[contract]) boundOf.set(w, {kind: BOUND[contract], contract, id: Number(BigInt('0x' + h.slice(130, 194)))});
  });
  const bound = [...boundOf.entries()];
  const owners = bound.length ? await rpc(bound.map(([, b]) => ['eth_call', [{to: b.contract, data: '0x6352211e' + b.id.toString(16).padStart(64, '0')}, 'latest']])) : [];
  const ownerOf = new Map(bound.map(([w], i) => [w, owners[i] ? addr(owners[i]) : w]));
  const people = [...new Set(wallets.map(w => ownerOf.get(w) || w))];
  const [bals, catBals] = await Promise.all([
    rpc(people.map(p => ['eth_call', [{to: JAZZ, data: '0x70a08231' + pad(p).slice(2)}, 'latest']])),
    rpc(people.map(p => ['eth_call', [{to: GENESIS, data: '0x70a08231' + pad(p).slice(2)}, 'latest']]))]);
  const burnedByPerson = new Map();
  for (const [w, v] of lifetime) { const p = ownerOf.get(w) || w; burnedByPerson.set(p, (burnedByPerson.get(p) || 0n) + v); }
  const who = new Map();
  people.forEach((p, i) => {
    const t = effectiveTier(bals[i] ? BigInt(bals[i]) : 0n, burnedByPerson.get(p) || 0n);
    who.set(p, {owner: p, level: t.level, tierBy: t.level ? t.by : null, holdsCat: catBals[i] ? BigInt(catBals[i]) > 0n : false});
  });
  for (const [w, b] of boundOf) who.set(w, {...who.get(ownerOf.get(w)), owner: ownerOf.get(w), ...(b.kind === 'cat' ? {cat: b.id} : {card: b.id})});
  const leaders = leaderboard(rows, season, who);

  // Supply, the season pool (5% of creator fees credited since the season started), the flywheel legs.
  const read = (to, data) => ['eth_call', [{to, data}, 'latest']];
  // Both pools' holdings (USDG and $JAZZ) and the $JAZZ/USDG pool's spot price, for the $JAZZ holdings' current value.
  const PM = '0x8366a39cc670b4001a1121b8f6a443a643e40951', JAZZ_POOL_SLOT = '0xcb95408f0b445da4f8cb6c5660208d1f67763e4c49c9c0aa5985d51c1d032c07';
  const [jobsUsdg, jobsJazz, seasonJazz, slot0] = await rpc([read(USDG, '0x70a08231' + pad(JOBS_POOL).slice(2)), read(JAZZ, '0x70a08231' + pad(JOBS_POOL).slice(2)),
    read(JAZZ, '0x70a08231' + pad(SEASON_POOL).slice(2)), read(PM, '0x1e2eaeaf' + JAZZ_POOL_SLOT.slice(2))]);
  const sp = slot0 && slot0 !== '0x' ? BigInt(slot0) & ((1n << 160n) - 1n) : 0n;
  const jazzUsd = raw => sp ? usdOf(BigInt(raw || '0x0') * sp * sp / (2n ** 192n)) : null; // raw $JAZZ -> raw USDG at spot
  const usdOf = n => whole(n, 6);
  const [supplyHex, deadHex, poolUsdg, poolEth, flowUsdg, flowBull, flowBurned, flowAuctions, flowPrice, flowSlot0, recipientRaw, payeeRaw] = await rpc([
    read(JAZZ, '0x18160ddd'), read(JAZZ, '0x70a08231' + pad(DEAD).slice(2)), read(USDG, '0x70a08231' + pad(SEASON_POOL).slice(2)), ['eth_getBalance', [SEASON_POOL, 'latest']],
    read(USDG, '0x70a08231' + pad(FEE_FLOW).slice(2)), read(BULL, '0x70a08231' + pad(FEE_FLOW).slice(2)), read(FEE_FLOW, '0xd89135cd'), read(FEE_FLOW, '0x85aa6103'),
    read(FEE_FLOW, '0x98d5fdca'), read(FEE_FLOW, '0xc9ae5e0c'), read(PONS_FACTORY, '0x3cf28b5a' + pad(JAZZ).slice(2)), read(OLD_SPLITTER, '0xae90b213')]);
  const supply = supplyHex ? BigInt(supplyHex) : null, deadBal = deadHex ? BigInt(deadHex) : 0n;
  const burnedTotal = supply != null ? INITIAL_SUPPLY - supply + deadBal : null;
  const seasonStartBlock = season.startBlock ?? SEASON1.startBlock;
  // Windows under the official RPC's 10M-block limit, the last ending at 'latest' (a season spans ~20M blocks).
  const seasonWins = []; for (let b = seasonStartBlock; b <= head; b += 9_000_000) seasonWins.push([b, b + 8_999_999 >= head ? 'latest' : hex(b + 8_999_999)]);
  const creditFrom = async r => (await logRpc(seasonWins.map(([a, z]) => ['eth_getLogs', [{address: ESCROW, fromBlock: hex(a), toBlock: z, topics: [CREDIT, pad(r), pad(USDG)]}]]))).flatMap(x => x || []);
  const recipients = [OLD_SPLITTER, ...(flywheel ? [flywheel.toLowerCase()] : [])];
  const credits = (await Promise.all(recipients.map(creditFrom))).flat();
  const credited = credits.reduce((s, l) => s + BigInt('0x' + l.data.slice(2, 66)), 0n);
  const accrued = credited * POOL_BPS / 10_000n;
  const inWallet = poolUsdg ? BigInt(poolUsdg) : 0n;
  const weekAgo = now / 1000 - 7 * 86400, week = rows.filter(r => r.t != null && r.t >= weekAgo).reduce((s, r) => s + BigInt(r.amount), 0n);
  const seasonBurned = rows.filter(r => r.t != null && r.t * 1000 >= season.start && r.t * 1000 <= season.end).reduce((s, r) => s + BigInt(r.amount), 0n);
  let bull = null;
  try { const b = await fetcher('https://www.bull.family/api/partner?ref=' + bullRef, {headers: {accept: 'application/json'}}); if (b.ok) bull = await b.json(); } catch {}
  const usd = n => whole(n, 6);
  return {
    schema: 'njc-jazz-burns/v1', observedAt: new Date(now).toISOString(), block: head, token: JAZZ,
    totalBurned: burnedTotal != null ? whole(burnedTotal) : null, totalBurnedRaw: burnedTotal?.toString() ?? null,
    supply: supply != null ? {total: whole(supply), burnedToDead: whole(deadBal), burnedFromSupply: whole(INITIAL_SUPPLY - supply), circulating: whole(supply - deadBal)} : null,
    burnRate7d: whole(week), burns: rows.length,
    season: {n: season.n, start: new Date(season.start).toISOString(), end: new Date(season.end).toISOString(), burned: whole(seasonBurned),
      pool: {usd: usd(inWallet), inWalletUsdg: usd(inWallet), accruedUsdg: usd(accrued), awaitingTransferUsdg: usd(accrued > inWallet ? accrued - inWallet : 0n), creditedUsdg: usd(credited), credits: credits.length,
        inWalletEth: poolEth ? whole(BigInt(poolEth)) : '0', wallet: SEASON_POOL, split: PRIZE_SPLIT,
        how: 'usd is what the rewards pool wallet holds now, read from chain. accruedUsdg is 5% of the $JAZZ creator fees credited to Jazz.Bot since the season started (creator fee escrow credits); awaitingTransferUsdg is the part not yet sent to the wallet (weekly). Nothing leaves the pool until season end.',
        txs: [...new Set(credits.map(l => l.transactionHash))].slice(-50)},
      prizes: PRIZES, formula: FORMULA},
    leaders: leaders.slice(0, 100),
    rows: rows.slice(0, 500),
    flywheel: {feeFlow: {address: FEE_FLOW, burned: flowBurned ? whole(BigInt(flowBurned)) : null, auctions: flowAuctions ? Number(BigInt(flowAuctions)) : null,
        price: flowPrice ? whole(BigInt(flowPrice)) : null, epoch: flowSlot0 ? Number(BigInt(flowSlot0.slice(0, 66))) : null,
        basket: {usdg: flowUsdg ? usd(BigInt(flowUsdg)) : '0', bull: flowBull ? whole(BigInt(flowBull)) : '0'},
        how: 'Buyback & burn: fees buy back and burn $JAZZ. The fee basket goes to whoever pays its falling $JAZZ price, and that $JAZZ is burned in the same transaction (call buy() on the contract at feeFlow.address).'},
      // who each $JAZZ creator fee pays now (the live splitter's payee); null when it could not be read
      creatorFee: feeShares(payeeRaw && payeeRaw.length >= 66 ? addr('0x' + payeeRaw.slice(2, 66)) : null, {city: CITY}),
      splitter: flywheel ? {address: flywheel, legs: {city: '80%', cityJobsPool: '6%', feeFlowBurn: '5%', seasonPool: '5%', lockedLiquidity: '2%', gas: '2% (JazzGasForwarder 0xf1c125d79CC03140659AB1b91cF40738C8ba8158 to the gas station; $JAZZ\'s gas share goes to buyback & burn)'},
        recipient: recipientRaw && recipientRaw.length >= 2 + 64 * 4 ? addr('0x' + recipientRaw.slice(2 + 64 * 3, 2 + 64 * 4)) : null} : null,
      lock: lock ? {address: lock} : null,
      jobsPool: JOBS_POOL,
      pools: {
        jobs: {wallet: JOBS_POOL, usdg: whole(BigInt(jobsUsdg || '0x0'), 6), jazz: whole(BigInt(jobsJazz || '0x0')), jazzValueUsd: jazzUsd(jobsJazz)},
        season: {wallet: SEASON_POOL, usdg: whole(BigInt(poolUsdg || '0x0'), 6), jazz: whole(BigInt(seasonJazz || '0x0')), jazzValueUsd: jazzUsd(seasonJazz)},
        how: 'What each pool wallet holds now, read from chain; a $JAZZ holding\'s value is at the $JAZZ/USDG pool\'s price this block, never a projection.'},
      bull: bull ? {ref: bullRef, deals: bull.deals ?? null, volumeUsd: bull.volumeUsd ?? null, feesUsd: bull.feesUsd ?? null, owedUsd: bull.owedUsd ?? null,
        how: BULL_HOW} : null},
    note: BURNS_NOTE};
}

// 12-27: the old how ("the BULL lands … burns $JAZZ") was false: Timotheia's fee is 0% and JazzFeeFlow got 0 BULL.
// A stored copy (lastgood:burns) can be weeks old, so currentCopy() puts this text on every served copy as well.
export const BULL_HOW = 'Timotheia (formerly Bull) charges no fee on deals now (network gas only), and no $JAZZ is burned from these deals. deals, volumeUsd, feesUsd and owedUsd are Timotheia\'s own partner numbers for our ref (owed means not paid); what JazzFeeFlow actually holds is feeFlow.basket.';
export const BURNS_NOTE = 'Burns, supply and fees read from Robinhood Chain at this block; Timotheia (formerly Bull) partner stats from its API (bull.family). Copy is a mechanism, never a promise: no price, no returns.';
// A served burns read, stored or fresh, always carries today's words; the numbers are left as read.
export function currentCopy(r) {
  if (!r || typeof r !== 'object') return r;
  const fw = r.flywheel && typeof r.flywheel === 'object' ? r.flywheel : null;
  return {...r, note: BURNS_NOTE, ...(fw ? {flywheel: {...fw, ...(fw.bull && typeof fw.bull === 'object' ? {bull: {...fw.bull, how: BULL_HOW}} : {})}} : {})};
}

