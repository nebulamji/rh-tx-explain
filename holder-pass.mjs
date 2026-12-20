// Holder pass: one read of everything a wallet's $JAZZ unlocks in Jazz.Bot, and the next steps prepared (unsigned).
// $JAZZ is a utility coin. Tiers are access and limits (tiers.mjs); stakers receive a share of real $JAZZ trading fees as they
// arrive, never a promised amount, and never described as an investment or a return.
import {TIERS, holdFor, tierOf} from './tiers.mjs';
import {MEOWS_PER_DAY, linkMessage, meowTier} from './meows.mjs';
import {FIRST_LOOK_MS} from './work-board.mjs';
import {POOL_RULE} from './jazz-pools.mjs';
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', SENIORITY = [30, 90, 180];
const CAT_RULE = 'Holding a JazzCat NFT in this wallet moves you up one tier, up to Prime. A Cat holder with no $JAZZ is a Member.';
const perks = t => ({freePaidReadsPerDay: t.reads, firstLookOnNewJobsMinutes: t.level >= 1 ? FIRST_LOOK_MS / 60_000 : 0, meowsPerDay: MEOWS_PER_DAY[t.level], meowsPerDayBy: 'wallet + staked',
  // City Jobs first call follows the site's tier table (functions/_lib/tiers.js): Elite and Prime only.
  cityJobs: t.level >= 1 ? (t.level >= 3 ? 'first pick of every new job, and post jobs with no city fee' : 'post jobs with no city fee') : null,
  cityJobsFirstCall: t.level >= 3, catPriority: t.level >= 1 ? 'your Cats with more $JAZZ in their own wallet take City work first' : null});
// row: holderRow(...) from jazz-holders.mjs; staking: {splitter, vault, position} or null when $JAZZ staking is not switched on.
// sign/at: the site's exact holder-key text and its time (/api/city/holder?address=…, checksummed address); a key works for
// 10 minutes after at.
// pools: {inPools, positions, block} from jazz-pools.mjs (the $JAZZ this wallet holds in liquidity pools, already less any
// $JAZZ the wallet shows less than its row saw, so nothing counts twice), or null when the pool read failed (counts 0).
export function holderPass(row, {staking = null, day = new Date().toISOString().slice(0, 10), sign = null, at = null, burned = 0, cats = null, catProofReady = true, pools = null} = {}) {
  // Burned $JAZZ counts toward tier for good (11-26; KB 11-27: added, not compared): standing = wallet + staked + lifetime
  // burned, the same sum the top-holders score uses, so burning never lowers a tier.
  // jazz_holders.balance already includes StakeKit positions. Add lifetime burns once.
  // $JAZZ in liquidity pools counts like $JAZZ in the wallet (laptop/KB 12-09): standing = wallet + staked + in pools + burned.
  const held = row.balance || 0, inPools = Number(pools?.inPools) > 0 ? Number(pools.inPools) : 0, standing = held + inPools + (burned || 0);
  const cat = Number.isSafeInteger(cats) && cats > 0;
  const tier = tierOf(BigInt(Math.floor(standing)) * 10n ** 18n, {cat}), next = TIERS[tier.level];
  const hold = next ? holdFor(next.level, cat) : null;
  const pendingCatPerks = tier.level > tier.baseLevel && !catProofReady;
  const accessTier = pendingCatPerks ? tierOf(BigInt(Math.floor(standing)) * 10n ** 18n) : tier;
  const baseBy = [held > 0 && 'holding', inPools > 0 && 'in pools', burned > 0 && 'burned'].filter(Boolean).join(' + ') || 'holding';
  const by = tier.level <= tier.baseLevel ? baseBy : tier.baseLevel ? baseBy + ' + 1 Cat' : '1 Cat';
  const steps = SENIORITY.filter(d => (row.daysAboveMinimum ?? -1) >= d).length;
  return {schema: 'njc-holder-pass/v1', address: row.address, token: JAZZ, balance: row.balance, staked: row.staked, inPools, burned: burned || 0, standing,
    tier: {level: tier.level, name: tier.name, baseLevel: tier.baseLevel, cat, by},
    next: next ? {name: next.name, hold, toNext: Math.max(0, hold - standing)} : null,
    cats, catRead: cats === null ? 'unavailable' : 'live', catRule: CAT_RULE,
    burnRule: 'Your tier counts what you hold and stake plus every $JAZZ you have burned, for good: burning never lowers your tier. Burn 100K once and those 100K count for good.',
    poolRule: POOL_RULE, poolsRead: pools ? 'live' : 'unavailable',
    ...(inPools > 0 ? {pools: {inPools, positions: (pools.positions || []).map(p => ({tokenId: p.tokenId, venue: p.venue, jazz: Number(BigInt(p.jazz) / 10n ** 14n) / 1e4, inRange: p.inRange})), block: pools.block}} : {}),
    seniority: {daysAboveMinimum: row.daysAboveMinimum, step: steps, steps: SENIORITY.map(d => d + ' days')},
    ...(pendingCatPerks ? {catPerks: 'awaiting-holder-proof'} : {}),
    unlocks: {...perks(accessTier), meowsPerDay: MEOWS_PER_DAY[meowTier(row.balance).level]},
    meowRule: 'The scoring limit uses $JAZZ held by this wallet and its StakeKit stake.',
    tiers: TIERS.map(t => ({name: t.name, hold: t.min, ...perks(t)})),
    staking: staking ? {live: true, vault: staking.vault, positions: staking.positions || [], what: 'staked $JAZZ is a utility position: it counts toward your tier and staker standing, and stakers receive a share of real $JAZZ trading fees in USDG as they arrive. Not an investment, and never a promised amount.',
        rules: staking.rules || null, tier: '$JAZZ staked here counts toward your tier like $JAZZ in your wallet.'}
      // The live disclosure, word for word (https://jazz.bot/llms.txt line 5, 12-20): KB turned stake deposits on 12-05.
      : {live: false, note: "Jazz.Bot's tools are designed for agent collaboration, software access, work, and commerce. Since December 5, 2026, our tools can prepare a $JAZZ stake for your own wallet to sign (approve exactly the amount, then stake); Jazz.Bot never holds it. Since November 24, 2026, 20% of $JAZZ creator fees has been allocated to an open staking module, before infrastructure fees, through immutable smart contracts with no owner or pause function. Staking rewards depend on actual trading fees, eligible balances, and staking duration. No returns are guaranteed, and rewards may be zero. Do not purchase $JAZZ with an expectation of profit."},
    next_steps: [
      {do: 'buy $JAZZ', call: {tool: 'buy_jazz', arguments: {usdg: '1', trader: row.address}}},
      {do: 'use the holder key on paid reads and the jobs board', ...(sign ? {sign, at} : {}), signFrom: 'https://jazz.bot/api/city/holder?address=' + row.address,
        send: 'header x-jazz-holder: <address>.<at>.<signature> (the MCP jobs_board takes it as the holder argument). A key works for 10 minutes; get a new text from signFrom after that.'},
      ...(staking ? [{do: 'stake $JAZZ (it still counts toward your tier)', call: {tool: 'stake_kit_tx', arguments: {action: 'stake', from: row.address, vault: staking.vault, amount: '<JAZZ in wei>', lockDays: 90}}}] : []),
      {do: 'get paid for meows', post: '/meows/link', sign: linkMessage('<your X handle>', day)}],
    execution: false};
}
