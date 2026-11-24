// The $JAZZ holder tiers (KB 11-24): fixed amounts, whole tokens. Perks are access and limits, never a payout.
// The site keeps the same table in functions/_lib/tiers.js; change both together.
export const TIERS = [
  {level: 1, name: 'Member', min: 100_000, reads: 20},
  {level: 2, name: 'Player', min: 1_000_000, reads: 100},
  {level: 3, name: 'Bandleader', min: 10_000_000, reads: 1000},
  {level: 4, name: 'Headliner', min: 30_000_000, reads: 1000},
];
const WEI = 10n ** 18n;
// balance in base units (18 decimals) -> the highest tier it reaches, or level 0.
export function tierOf(balance) {
  let b; try { b = BigInt(balance); } catch { return {level: 0, name: 'none', min: 0, reads: 0}; }
  let t = {level: 0, name: 'none', min: 0, reads: 0};
  for (const x of TIERS) if (b >= BigInt(x.min) * WEI) t = x;
  return t;
}
