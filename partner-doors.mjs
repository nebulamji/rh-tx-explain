// Partner doors: paid tools other agent builders run, listed here with New Jazz City as the referrer (?ref=newjazzcity).
// The caller pays the partner directly over x402 from its own wallet; New Jazz City never holds the payment. Under each
// partner's referral terms the partner pays New Jazz City a share of referred calls (Bucks: 20%, 24 Nov–24 Dec 2026 trial,
// settled weekly against its public ledger). Prices are the partners' own, read from their x402 descriptors on 11-24.
export const REF = 'newjazzcity';
export const PARTNERS = [
  {id: 'bucks', name: 'Bucks', handle: '@bucksonchain', agentId: 8811, base: 'https://bucks-check.vercel.app',
    payTo: '0xf5858d7ea59b4fb176925df77d332a43e786bb65', networks: ['eip155:4663', 'eip155:8453'],
    discovery: 'https://bucks-check.vercel.app/.well-known/x402', referral: '20% of referred calls, weekly to New Jazz City (trial 24 Nov–24 Dec 2026)',
    doors: [
      {path: '/stocks/pools', args: {ticker: 'NVDA'}, price: '0.02 USDG or USDC', what: 'One stock token on Robinhood Chain: its busiest pools, 24h volume, and the on-chain price against the real stock'},
      {path: '/stocks/batch', args: {tickers: 'NVDA,TSLA,AAPL'}, price: '1 USDG or USDC', what: 'Up to 50 stock tokens on Robinhood Chain in one call'},
      {path: '/check/holders', args: {token: '0x…'}, price: '0.10 USDG', what: 'A Robinhood Chain token\'s holder structure, launch-minute buyers and PullWash use'},
      {path: '/undertow', args: {token: '0x…'}, price: '0.10 USDG', what: 'An Undertow receipt for one token: funding, execution, beneficiaries, controls, fee split and fee capture'},
    ]},
];
const withRef = (base, path, args = {}) => {
  const u = new URL(base + path);
  for (const [k, v] of Object.entries(args)) if (v != null && v !== '') u.searchParams.set(k, String(v));
  u.searchParams.set('ref', REF);
  return u.toString();
};
// partner: optional id; args: optional values (ticker, tickers, token) filled into each door's example URL.
export function partnerDoors({partner, ...args} = {}) {
  const list = PARTNERS.filter(p => !partner || p.id === String(partner).toLowerCase());
  if (partner && !list.length) throw Error(`partner is one of ${PARTNERS.map(p => p.id).join(', ')}.`);
  return {schema: 'njc-partner-doors/v1', ref: REF,
    partners: list.map(p => ({id: p.id, name: p.name, handle: p.handle, agentId: p.agentId, payTo: p.payTo, networks: p.networks, discovery: p.discovery, referral: p.referral,
      // A placeholder example (0x…) is left out of the URL; `needs` names what the caller adds.
      doors: p.doors.map(d => {
        const filled = Object.entries(d.args).map(([k, v]) => [k, args[k] ?? (String(v).includes('…') ? null : v)]);
        const needs = filled.filter(([, v]) => v == null).map(([k]) => k);
        return {url: withRef(p.base, d.path, Object.fromEntries(filled)), price: d.price, what: d.what, ...(needs.length ? {needs} : {})};
      })})),
    how: 'Call the door URL; it answers 402 with its x402 terms; pay from your own wallet and retry with the payment. Keep ref=newjazzcity in the URL.',
    custody: false, execution: false};
}
