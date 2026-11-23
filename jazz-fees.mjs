// $JAZZ creator fees, read from Robinhood Chain: what trading on the Pons V2 curve has paid New Jazz City.
// Read-only. Sources are USDG Transfer logs: curve → fee escrow (the 3.3% creator tax, per trade),
// escrow → City wallet (claims), anyone → curve (buys), curve → anyone else (sells). No signer, claim, swap or allocation happens here.
// Pons sweeps the tax to the escrow in batches, so tax transfers are fewer than trades; trades are buys plus sells.
export const JAZZ_CURVE = '0xedc210ba50ac7ed9939646e98152898f1f865a6f';
export const PONS_FEE_ESCROW = '0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const CREATOR_TAX_BPS = 330;
export const FIRST_FEE_BLOCK = 120815897; // first curve → escrow transfer (2026-11-22)
export const JAZZ_MINT_BLOCK = 119655290; // $JAZZ minted to the curve, first buy (2026-11-21 05:52 UTC)
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// The escrow's credit event: topics [sig, recipient, ?, curve], data word 0 = USDG. Each sweep credits the creator and Pons's protocol share.
export const ESCROW_CREDIT = '0x5d104c62f50449fadfe6f4013c8f36588d32737f94b5ac9b83ddad33b3e1ffdf';
const WINDOW = 9_000_000n;
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hx = n => '0x' + n.toString(16);
const usd = atoms => Number(atoms) / 1e6;
const sum = logs => logs.reduce((s, l) => s + BigInt(l.data), 0n);

// rpc(calls) -> results in order (null on failure). city = the configured City wallet (creator-fee recipient).
export async function jazzFees({rpc, city, quote, clock = () => Date.now()}) {
  if (!/^0x[0-9a-f]{40}$/i.test(city || '')) throw Error('City wallet not configured.');
  const [head] = await rpc([['eth_blockNumber', []]]);
  if (typeof head !== 'string') throw Error('Robinhood Chain unavailable.');
  const latest = BigInt(head), filters = {fromCurve: [pad(JAZZ_CURVE)], claims: [pad(PONS_FEE_ESCROW), pad(city)], buys: [null, pad(JAZZ_CURVE)]};
  const out = {fromCurve: [], claims: [], buys: []}, credits = [];
  for (let from = BigInt(JAZZ_MINT_BLOCK); from <= latest; from += WINDOW) {
    const to = from + WINDOW - 1n < latest ? from + WINDOW - 1n : latest, keys = Object.keys(filters);
    const r = await rpc([...keys.map(k => ['eth_getLogs', [{address: USDG, fromBlock: hx(from), toBlock: hx(to), topics: [TRANSFER, ...filters[k]]}]]),
      ['eth_getLogs', [{address: PONS_FEE_ESCROW, fromBlock: hx(from), toBlock: hx(to), topics: [ESCROW_CREDIT, pad(city), null, pad(JAZZ_CURVE)]}]]]);
    if (!r.every(Array.isArray)) throw Error('Fee history could not be read right now.');
    keys.forEach((k, i) => out[k].push(...r[i])); credits.push(...r[keys.length]);
  }
  const balance = who => ['eth_call', [{to: USDG, data: '0x70a08231' + pad(who).slice(2)}, 'latest']];
  const [curveUsdg] = await rpc([balance(JAZZ_CURVE)]);
  const toEscrow = l => l.topics[2] === pad(PONS_FEE_ESCROW), tax = out.fromCurve.filter(toEscrow), sells = out.fromCurve.filter(l => !toEscrow(l));
  const taxed = sum(tax), accrued = credits.reduce((s, l) => s + BigInt(l.data.slice(0, 66)), 0n), claimed = sum(out.claims), buys = out.buys.filter(l => l.topics[1] !== pad(PONS_FEE_ESCROW));
  let price = null;
  if (quote) { try { const q = await quote(); if (q?.tokensOut) { const per = Number(BigInt(q.tokensOut) / 10n ** 12n) / 1e6;
    price = {jazzPerUsdg: per, usdgPerJazz: per ? 1 / per : null, impliedFdvUsdg: per ? Math.round(1e9 / per) : null, source: 'native Pons V2 curve quote for 1 USDG, after base fee and creator tax; FDV assumes the 1,000,000,000 supply'}; } } catch {} }
  return {schema: 'njc-jazz-fees/v1', observedAt: new Date(clock()).toISOString(), chainId: 4663,
    token: JAZZ, curveContract: JAZZ_CURVE, feeEscrow: PONS_FEE_ESCROW, recipient: city.toLowerCase(), creatorTaxBps: CREATOR_TAX_BPS,
    creatorTax: {accruedUsdg: usd(accrued), taxToEscrowUsdg: usd(taxed), ponsShareUsdg: usd(taxed > accrued ? taxed - accrued : 0n), sweeps: tax.length, claimedToCityUsdg: usd(claimed), claims: out.claims.map(l => ({tx: l.transactionHash, block: Number(BigInt(l.blockNumber)), usdg: usd(BigInt(l.data))})),
      unclaimedUsdg: usd(accrued > claimed ? accrued - claimed : 0n), note: 'Accrued is what the Pons fee escrow credited to the City for the $JAZZ curve (its credit events). taxToEscrow is all creator tax the curve swept to the escrow, including Pons\'s protocol share. Pons sweeps in batches, so sweeps are not trades. Unclaimed is accrued less claims to the City.'},
    curve: {trades: buys.length + sells.length, buys: buys.length, sells: sells.length, buysUsdg: usd(sum(buys)), sellsUsdg: usd(sum(sells)), reserveUsdg: typeof curveUsdg === 'string' ? usd(BigInt(curveUsdg)) : null, ...(price ? {price} : {})},
    window: {fromBlock: JAZZ_MINT_BLOCK, toBlock: Number(latest)},
    independentlyVerified: false, execution: false, spendingAuthority: false,
    scope: 'Creator tax and curve buys on Robinhood Chain only. Not profit, not a holder distribution, and not a claim on any fee.'};
}
