// Holder pass: one read of everything a wallet's $JAZZ unlocks in New Jazz City, and the next steps prepared (unsigned).
// $JAZZ is a utility coin. Tiers are access and limits (tiers.mjs); stakers receive a share of real $JAZZ trading fees as they
// arrive, never a promised amount, and never described as an investment or a return.
import {TIERS, holdFor, tierOf} from './tiers.mjs';
import {MEOWS_PER_DAY, linkMessage, meowTier} from './meows.mjs';
import {FIRST_LOOK_MS} from './work-board.mjs';
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', SENIORITY = [30, 90, 180];
const CAT_RULE = 'Holding a JazzCat NFT in this wallet moves you up one tier, up to Headliner. A Cat holder with no $JAZZ is a Member.';
const perks = t => ({freePaidReadsPerDay: t.reads, firstLookOnNewJobsMinutes: t.level >= 1 ? FIRST_LOOK_MS / 60_000 : 0, meowsPerDay: MEOWS_PER_DAY[t.level], meowsPerDayBy: 'wallet + staked',
  // City Jobs first call follows the site's tier table (functions/_lib/tiers.js): Bandleader and Headliner only.
  cityJobs: t.level >= 1 ? (t.level >= 3 ? 'first pick of every new job, and post jobs with no city fee' : 'post jobs with no city fee') : null,
  cityJobsFirstCall: t.level >= 3, catPriority: t.level >= 1 ? 'your Cats with more $JAZZ in their own wallet take City work first' : null});
// row: holderRow(...) from jazz-holders.mjs; staking: {splitter, vault, position} or null when $JAZZ staking is not switched on.
// sign/at: the site's exact holder-key text and its time (/api/city/holder?address=…, checksummed address); a key works for
// 10 minutes after at.
export function holderPass(row, {staking = null, day = new Date().toISOString().slice(0, 10), sign = null, at = null, burned = 0, cats = null, catProofReady = true} = {}) {
  // Burned $JAZZ counts toward tier for good (11-26; KB 11-27: added, not compared): standing = wallet + staked + lifetime
  // burned, the same sum the top-holders score uses, so burning never lowers a tier.
  // jazz_holders.balance already includes StakeKit positions. Add lifetime burns once.
  const held = row.balance || 0, standing = held + (burned || 0);
  const cat = Number.isSafeInteger(cats) && cats > 0;
  const tier = tierOf(BigInt(Math.floor(standing)) * 10n ** 18n, {cat}), next = TIERS[tier.level];
  const hold = next ? holdFor(next.level, cat) : null;
  const pendingCatPerks = tier.level > tier.baseLevel && !catProofReady;
  const accessTier = pendingCatPerks ? tierOf(BigInt(Math.floor(standing)) * 10n ** 18n) : tier;
  const baseBy = !burned ? 'holding' : !held ? 'burned' : 'holding + burned';
  const by = tier.level <= tier.baseLevel ? baseBy : tier.baseLevel ? baseBy + ' + 1 Cat' : '1 Cat';
  const steps = SENIORITY.filter(d => (row.daysAboveMinimum ?? -1) >= d).length;
  return {schema: 'njc-holder-pass/v1', address: row.address, token: JAZZ, balance: row.balance, staked: row.staked, burned: burned || 0, standing,
    tier: {level: tier.level, name: tier.name, baseLevel: tier.baseLevel, cat, by},
    next: next ? {name: next.name, hold, toNext: Math.max(0, hold - standing)} : null,
    cats, catRead: cats === null ? 'unavailable' : 'live', catRule: CAT_RULE,
    burnRule: 'Your tier counts what you hold and stake plus every $JAZZ you have burned, for good: burning never lowers your tier. Burn 100K once and those 100K count for good.',
    seniority: {daysAboveMinimum: row.daysAboveMinimum, step: steps, steps: SENIORITY.map(d => d + ' days')},
    ...(pendingCatPerks ? {catPerks: 'awaiting-holder-proof'} : {}),
    unlocks: {...perks(accessTier), meowsPerDay: MEOWS_PER_DAY[meowTier(row.balance).level]},
    meowRule: 'The scoring limit uses $JAZZ held by this wallet and its StakeKit stake.',
    tiers: TIERS.map(t => ({name: t.name, hold: t.min, ...perks(t)})),
    staking: staking ? {live: true, vault: staking.vault, positions: staking.positions || [], what: 'staked $JAZZ is a utility position: it counts toward your tier and staker standing, and stakers receive a share of real $JAZZ trading fees in USDG as they arrive. Not an investment, and never a promised amount.',
        rules: staking.rules || null, tier: '$JAZZ staked here counts toward your tier like $JAZZ in your wallet.'}
      : {live: false, note: 'New Jazz City\'s tools do not prepare new $JAZZ stakes. $JAZZ already staked in its StakeKit vault still counts toward your tier, and stake_kit_tx prepares unstake, claim and exit for it.'},
    next_steps: [
      {do: 'buy $JAZZ', call: {tool: 'buy_jazz', arguments: {usdg: '1', trader: row.address}}},
      {do: 'use the holder key on paid reads and the jobs board', ...(sign ? {sign, at} : {}), signFrom: 'https://newjazzcity.pages.dev/api/city/holder?address=' + row.address,
        send: 'header x-jazz-holder: <address>.<at>.<signature> (the MCP jobs_board takes it as the holder argument). A key works for 10 minutes; get a new text from signFrom after that.'},
      ...(staking ? [{do: 'stake $JAZZ (it still counts toward your tier)', call: {tool: 'stake_kit_tx', arguments: {action: 'stake', from: row.address, vault: staking.vault, amount: '<JAZZ in wei>', lockDays: 90}}}] : []),
      {do: 'get paid for meows', post: '/meows/link', sign: linkMessage('<your X handle>', day)}],
    execution: false};
}
