// The $JAZZ holder tiers (KB 11-24): fixed amounts, whole tokens. Perks are access and limits, never a payout.
// The site keeps the same table in functions/_lib/tiers.js; change both together.
export const TIERS = [
  {level: 1, name: 'Member', min: 100_000, reads: 20},
  {level: 2, name: 'Player', min: 1_000_000, reads: 100},
  {level: 3, name: 'Bandleader', min: 10_000_000, reads: 1000},
  {level: 4, name: 'Headliner', min: 30_000_000, reads: 1000},
];
const WEI = 10n ** 18n;
const NONE = {level: 0, name: 'none', min: 0, reads: 0};

// balance is in base units. Cat ownership can add at most one tier.
export function tierOf(balance, {cat = false} = {}) {
  let b; try { b = BigInt(balance); } catch { b = 0n; }
  let base = NONE;
  for (const tier of TIERS) if (b >= BigInt(tier.min) * WEI) base = tier;
  const level = Math.min(TIERS.length, base.level + (cat ? 1 : 0));
  return {...(TIERS[level - 1] ?? NONE), baseLevel: base.level, cat: !!cat};
}

export function holdFor(level, cat = false) {
  return TIERS[level - (cat ? 2 : 1)]?.min ?? 0;
}
