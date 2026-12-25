// Which accepts entries a standard x402 client sees, and in what order (demand lane, 2026-11-28).
//
// v1 body: Coinbase's reference client (x402-fetch / x402-axios, typescript/packages/legacy) parses EVERY entry of the
// 402 body's accepts with PaymentRequirementsSchema, whose network is a fixed enum (legacy/x402/src/types/shared/
// network.ts). 'robinhood' and 'eip155:4663' are not in it, so one such entry throws and the client never reaches the
// Base entry it could pay. The body's accepts now carries only entries that enum knows, when there are any; the
// Robinhood Chain entries move beside it as acceptsRobinhood (and stay in the v2 PAYMENT-REQUIRED header). A read that
// only takes Robinhood Chain keeps them in accepts, as before.
//
// v2 header: the reference client filters to the networks it registered, then takes the first. A client registered
// for every EVM chain (eip155:*) that holds Base USDC used to sign for Robinhood Chain USDG first and was refused
// insufficient_funds. Base now comes first, then Robinhood Chain, then Solana. Clients that pick Robinhood Chain by name
// (ours: jobs/jc-jobs/x402-pay.mjs, the /buy page) are not affected by the order.
// Decision recorded in /srv/njc/tg/drafts/paid-demand/DEMAND.md §5, agreed by laptop 2026-11-28; reverting it is the RANK table below.

export const LEGACY_V1_NETWORKS = new Set(['abstract', 'abstract-testnet', 'base-sepolia', 'base', 'avalanche-fuji', 'avalanche', 'iotex',
  'solana-devnet', 'solana', 'sei', 'sei-testnet', 'polygon', 'polygon-amoy', 'peaq', 'story', 'educhain', 'skale-base-sepolia']);

// laptop 11-28: Base first for standard clients, and the body says plainly that Robinhood Chain USDG is still accepted
// (and, where the read takes tokens, the X-PAY-TOKEN path). tokenPay: true only for paid() reads, which serve X-PAY-TOKEN.
export const ROBINHOOD_USDG = 'USDG on Robinhood Chain is still accepted: sign an entry from acceptsRobinhood (x402 v1) or the eip155:4663 entry in the PAYMENT-REQUIRED header (x402 v2). accepts lists Base and Solana first because standard x402 clients reject network names they do not know.';
export const ROBINHOOD_ANY_COIN = 'Or pay in a coin on Robinhood Chain or Base whose pool is deep enough: call this URL again with the header X-PAY-TOKEN: <chain>:<token address> for a pinned quote.';
export function bodyAccepts(list, {tokenPay = false, baseTokens = true} = {}) {
  const all = (list || []).filter(Boolean);
  const std = all.filter(a => LEGACY_V1_NETWORKS.has(a.network)), rest = all.filter(a => !LEGACY_V1_NETWORKS.has(a.network));
  if (!std.length || !rest.length) return {accepts: all};
  return {accepts: std.sort((a, b) => rank(a.network) - rank(b.network)), acceptsRobinhood: rest,
    robinhoodChain: {usdg: ROBINHOOD_USDG, ...(tokenPay ? {anyCoin: baseTokens ? ROBINHOOD_ANY_COIN : ROBINHOOD_ANY_COIN.replace(' or Base', '')} : {})}};
}

const RANK = {'eip155:8453': 0, base: 0, 'eip155:4663': 1, robinhood: 1};
const rank = n => RANK[n] ?? (String(n).startsWith('solana') ? 2 : 3);
export const v2Order = list => (list || []).filter(Boolean).map((a, i) => [a, i]).sort((x, y) => rank(x[0].network) - rank(y[0].network) || x[1] - y[1]).map(x => x[0]);
