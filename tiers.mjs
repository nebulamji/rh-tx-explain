// The $JAZZ holder tiers (KB 11-24): fixed amounts, whole tokens. Perks are access and limits, never a payout.
// The site keeps the same table in functions/_lib/tiers.js; change both together.
export const TIERS = [
  {level: 1, name: 'Member', min: 100_000, reads: 20},
  {level: 2, name: 'Partner', min: 1_000_000, reads: 100},
  {level: 3, name: 'Elite', min: 10_000_000, reads: 1000},
  {level: 4, name: 'Prime', min: 30_000_000, reads: 1000},
];
// Renamed 12-20 (KB 12-16: no music terms in public copy). Back-compat alias map, never shown: stored rows (season and burn
// boards, KV) and a site that still answers with the names before the rename read through tierName / tierByName. The site
// keeps the same map (functions/_lib/tiers.js).
export const OLD_TIER_NAMES = Object.freeze({Player: 'Partner', Bandleader: 'Elite', Headliner: 'Prime'});
// any tier name, current or pre-rename, any case -> the current name; anything else ('none', '', unknown) comes back as is.
export function tierName(n) {
  const s = String(n ?? ''), k = s.toLowerCase(), t = TIERS.find(x => x.name.toLowerCase() === k);
  if (t) return t.name;
  const old = Object.keys(OLD_TIER_NAMES).find(x => x.toLowerCase() === k);
  return old ? OLD_TIER_NAMES[old] : s;
}
export const tierByName = n => TIERS.find(t => t.name === tierName(n)) || null;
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
