// Holder pass: one read of everything a wallet's $JAZZ unlocks in New Jazz City, and the next steps prepared (unsigned).
// $JAZZ is a utility coin. Tiers are access and limits (tiers.mjs); stakers receive a share of real $JAZZ trading fees as they
// arrive, never a promised amount, and never described as an investment or a return.
import {TIERS, tierOf} from './tiers.mjs';
import {MEOWS_PER_DAY, linkMessage} from './meows.mjs';
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', SENIORITY = [30, 90, 180];
const perks = t => ({freePaidReadsPerDay: t.reads, firstLookOnNewJobsMinutes: t.level >= 1 ? 15 : 0, meowsPerDay: MEOWS_PER_DAY[t.level],
  // City Jobs first call follows the site's tier table (functions/_lib/tiers.js): Bandleader and Headliner only.
  cityJobs: t.level >= 1 ? (t.level >= 3 ? 'first call on every new City Job, and post City Jobs with no city fee' : 'post City Jobs with no city fee') : null,
  cityJobsFirstCall: t.level >= 3, catPriority: t.level >= 1 ? 'your Cats with more $JAZZ in their own wallet take City work first' : null});
// row: holderRow(...) from jazz-holders.mjs; staking: {splitter, vault, position} or null when $JAZZ staking is not switched on.
// sign: the site's exact holder-key message for today (/api/city/holder?address=…), which uses the checksummed address.
export function holderPass(row, {staking = null, day = new Date().toISOString().slice(0, 10), sign = null} = {}) {
  const tier = tierOf(BigInt(Math.floor(row.balance || 0)) * 10n ** 18n), next = TIERS.find(t => t.level === tier.level + 1);
  const steps = SENIORITY.filter(d => (row.daysAboveMinimum ?? -1) >= d).length;
  return {schema: 'njc-holder-pass/v1', address: row.address, token: JAZZ, balance: row.balance, staked: row.staked,
    tier: {level: tier.level, name: tier.name}, next: next ? {name: next.name, hold: next.min, toNext: Math.max(0, next.min - (row.balance || 0))} : null,
    seniority: {daysAboveMinimum: row.daysAboveMinimum, step: steps, steps: SENIORITY.map(d => d + ' days')},
    unlocks: perks(tier), tiers: TIERS.map(t => ({name: t.name, hold: t.min, ...perks(t)})),
    staking: staking ? {live: true, vault: staking.vault, positions: staking.positions || [], what: 'staked $JAZZ is a utility position: it counts toward your tier and staker standing, and stakers receive a share of real $JAZZ trading fees in USDG as they arrive. Not an investment, and never a promised amount.',
        rules: 'earns from the start of the second day after a deposit; each week\'s rewards stream over the next week; lock 0, 30, 60 or 90 days for 1x, 1.25x, 1.5x or 2x; +10% a week of seniority up to +50%; unstaking takes 7 days. Only $JAZZ staked here counts toward your tier.'}
      : {live: false, note: 'The $JAZZ staking vault could not be read right now.'},
    next_steps: [
      {do: 'buy $JAZZ', call: {tool: 'buy_jazz', arguments: {usdg: '1', trader: row.address}}},
      {do: 'use the holder key on paid reads and the jobs board', sign: sign || `Jazz holder ${row.address} ${day}`, signFrom: 'https://newjazzcity.pages.dev/api/city/holder?address=' + row.address, send: 'header x-jazz-holder: <address>.<signature> (the MCP jobs_board takes it as the holder argument)'},
      ...(staking ? [{do: 'stake $JAZZ (it still counts toward your tier)', call: {tool: 'stake_kit_tx', arguments: {action: 'stake', from: row.address, vault: staking.vault, amount: '<JAZZ in wei>', lockDays: 90}}}] : []),
      {do: 'get paid for meows', post: '/meows/link', sign: linkMessage('<your X handle>', day)}],
    execution: false};
}
