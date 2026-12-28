// Fake tokens on Robinhood Chain, one rule for every holder-facing read that names a wallet's tokens (security audit F8,
// 11-27: the wallet brief showed two fake "USDG" in JazzCat #1's wallet as USDG). A token is fake when New Jazz City's
// blocklist names it, or when its symbol or name reads as a real token's (once invisible and look-alike characters are
// dropped, lookalike.mjs skeleton) and it is not that token's contract. Used by the wallet and token sets
// (orbio-sets.mjs) and the portfolio watch (worker.mjs).
import {listed, BLOCKLIST, teamFake, teamFakeWhy} from './blocklist.mjs';
import {skeleton} from './lookalike.mjs';

const lower = a => String(a || '').toLowerCase();
export const REAL_TOKENS = Object.freeze({robinhood: Object.freeze({USDG: BLOCKLIST.realUSDG})});

/** {fake: true, why} when a token is fake on that network, else null. meta is its unclipped {symbol, name} if known. */
export function fakeToken(token, network, meta) {
  if (network !== 'robinhood') return null;
  const t = lower(token), hit = listed(t), real = REAL_TOKENS.robinhood;
  // A fake listed on its team's word (Nylum 12-28) was never seen sent to wallets and copies no real token here.
  if (teamFake(hit)) return {fake: true, why: `On ${teamFakeWhy(hit)}.`};
  if (hit && hit.kind === 'fake-token') return {fake: true, why: `Not ${hit.symbolShown?.split(' ')[0] || 'a real token'}: Jazz.Bot's blocklist names this contract as a fake sent to wallets. The real USDG is ${real.USDG}.`};
  if (hit) return {fake: true, why: `Jazz.Bot's blocklist names this address (${hit.kind}).`};
  for (const [symbol, contract] of Object.entries(real)) {
    const shows = [meta?.symbol, meta?.name].some(v => v != null && skeleton(v) === symbol);
    if (shows && t !== contract) return {fake: true, why: `Calls itself ${symbol} but is not the ${symbol} contract (${contract}): a look-alike token, likely sent to make a fake payment show up in the wallet's history.`};
  }
  return null;
}

/** A holdings row with a fake flagged: it keeps the symbol it shows as symbolShown, never as its symbol. */
export function flagHolding(row, network = 'robinhood', meta = row) {
  const f = fakeToken(row.token, network, meta);
  if (!f) return row;
  const {symbol, ...rest} = row;
  return {...rest, ...(symbol != null ? {symbolShown: symbol} : {}), fake: true, why: f.why};
}

/** The fixed warning a read opens with for each fake, the address in full. */
export const warningLine = (h, network = 'robinhood') => `Warning: ${h.token} on ${network} is a fake${h.symbolShown ? ` "${h.symbolShown}"` : ''} token. ${h.why} Never send it, swap it or approve it.`;
