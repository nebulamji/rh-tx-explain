// A payment the facilitator refused because the payer's wallet is short (journey, STATUS 2026-11-28 14:41Z: a fresh
// wallet's correctly signed riff payment got only 'insufficient_funds' on Robinhood Chain via Toll, and
// 'invalid_exact_evm_insufficient_balance' on Base via PayAI, with the generic "Pay once" wall).
// The 402's `error` stays the facilitator's code (clients match on it). Beside it the payer now gets:
//   shortfall  which wallet, on which chain, in which asset: what this read costs, what the wallet holds (read now, or
//              null when the read failed), how much it is short
//   otherRails the other rails this same read accepts, with their exact terms (the same entries as accepts)
//   next       what to do: pay on a rail the wallet holds, top the wallet up (the airport board for arriving from another
//              chain), or read free as a holder
// No balance read is trusted for anything but this message: the facilitator's verify still decides every payment.

export const isShortReason = r => /insufficient[_ ]?(funds|balance)/i.test(String(r || ''));

const FAMILY = n => { const s = String(n ?? '').toLowerCase();
  return s === 'base' || s === 'eip155:8453' ? 'base' : s === 'eip155:42161' ? 'arbitrum' : s === 'solana' || s.startsWith('solana:') ? 'solana' : 'robinhood'; };
const LABEL = {robinhood: 'Robinhood Chain', base: 'Base', arbitrum: 'Arbitrum', solana: 'Solana'};
const ASSET = {robinhood: 'USDG', base: 'USDC', arbitrum: 'USDC', solana: 'USDC'};
export const units = micro => micro == null ? null : (Number(BigInt(micro)) / 1e6).toFixed(6).replace(/0{1,4}$/, '');

// rails: [{family, v1, v2}] for each rail the read offers; tried: the network the payer signed for.
export function shortfallOf({reason, tried, payer, needMicro, haveMicro = null, rails = []}) {
  const fam = FAMILY(tried), need = BigInt(needMicro), have = haveMicro == null ? null : BigInt(haveMicro);
  const short = have == null ? null : have >= need ? 0n : need - have;
  const otherRails = rails.filter(r => r && r.family !== fam).map(r => ({chain: LABEL[r.family], asset: ASSET[r.family],
    amount: units(r.v1?.maxAmountRequired ?? r.v2?.amount), payTo: (r.v2 || r.v1).payTo, network: r.v2?.network ?? r.v1?.network, v1Network: r.v1?.network,
    token: (r.v2 || r.v1).asset, where: whereOf(r)}));
  const text = `Your wallet ${payer || '(unknown)'} ${have == null ? 'could not be read' : `holds ${units(have)} ${ASSET[fam]}`} on ${LABEL[fam]}; this read costs ${units(need)} ${ASSET[fam]}`
    + (short ? ` (short ${units(short)})` : '') + '.';
  return {reason: String(reason), chain: LABEL[fam], network: String(tried), asset: ASSET[fam], payer: payer || null,
    need: units(need), have: units(have), short: short == null ? null : units(short), text, otherRails};
}

// Where a rail's entry sits in this answer, per transport (Codex 11-28): the body's v1 list (accepts, or acceptsRobinhood
// when standard-client entries lead it), the v2 PAYMENT-REQUIRED header, and over MCP structuredContent.accepts.
export function whereOf(r) {
  const v1 = r?.v1Field || 'accepts';
  return (r?.v1 ? `the body's ${v1} (x402 v1), ` : '') + 'the PAYMENT-REQUIRED header (x402 v2), or structuredContent.accepts over MCP';
}

// The `next` for a short payment, in the walls.mjs shape ({wall, why, options, link, then, say}). holder: the route's own
// paid wall (walls.mjs nextFor('paid', …)), whose holder options already say which holders read this route free (Codex 11-28).
export function shortNext(sf, {origin = '', holder = null} = {}) {
  const options = [];
  if (sf.otherRails.length) options.push({do: `Pay on ${sf.otherRails.map(r => r.chain).join(' or ')} instead`,
    how: sf.otherRails.map(r => `Sign the ${r.chain} entry (${r.amount} ${r.asset} to ${r.payTo}) from ${r.where}`).join('; or ') + ', with a wallet that holds it, and call again.'});
  // A top-up only when the balance read shows a deficit (Codex 11-28): an unreadable balance asks for a check, and a wallet
  // that already holds enough is told to sign again (the facilitator may have read an older balance) or switch rails.
  const who = sf.payer || 'your wallet', airport = `Arriving from Base, Solana or another chain: the airport board (${origin ? origin + '/airport' : 'airport tool'}) says what works from each.`;
  if (sf.have == null) options.push({do: `Check that ${who} holds ${sf.need} ${sf.asset} on ${sf.chain}`,
    how: `Its balance could not be read just now. If it is short, add the difference${sf.chain === 'Robinhood Chain' ? ' (' + airport + ')' : ''}, then sign the same entry again.`});
  else if (Number(sf.short) > 0) options.push({do: `Add ${sf.short} ${sf.asset} on ${sf.chain} to ${who}`,
    how: sf.chain === 'Robinhood Chain' ? `${airport} Then sign the same entry again.` : 'Then sign the same entry again.'});
  else options.push({do: 'Sign the same entry again', how: `${who} now holds ${sf.have} ${sf.asset} on ${sf.chain}, enough for this read: the facilitator may have read an older balance. Sign a fresh authorization, or pay on another rail.`});
  for (const o of holder?.options || []) if (!/^Pay once/i.test(o.do || '')) options.push(o);
  return {wall: 'short', why: sf.text + ' Nothing was charged.', options, link: holder?.link ?? null,
    then: sf.otherRails.length ? {retry: 'the same call, with a payment on one of the other rails'} : {retry: 'the same call, once the wallet holds the amount'},
    say: 'Nothing was charged: the payment never settled.'};
}
