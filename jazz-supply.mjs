// $JAZZ supply for listing sites (CoinGecko, CoinMarketCap; KB 11-28): total, burned, circulating and max, read live from
// Robinhood Chain at one block. Free and public: GET /jazz/supply (JSON) and the plain-number /jazz/supply/total and
// /jazz/supply/circulating (text/plain, 18-decimal adjusted).
//
// Facts this rests on (read from chain 11-28):
//   - $JAZZ has no mint function and no owner; its only mint is 1,000,000,000 $JAZZ at block 119,655,290 (to the Pons launch
//     curve). So the max supply is fixed at 1,000,000,000.
//   - A burn is a Transfer to the zero address (burn / burnFrom, which lowers totalSupply; JazzFeeFlow burns this way and
//     counts it in totalBurned) or to the dead address 0x…dEaD (which doesn't lower totalSupply, so it is subtracted here).
//   - Circulating = totalSupply − the dead address's balance − balances provably out of circulation on chain. The only
//     candidates are contracts that can hold supply unsold or locked: the Pons launch curve (unsold supply) and the
//     JazzLiquidityLock. Each is read live; a zero balance subtracts nothing, and the method says so. The method names only
//     the addresses it reads (no claim about any other). Staked $JAZZ (the open staking vault) is withdrawable at any time,
//     and City wallets can spend theirs, so both count as circulating.
import {JAZZ, DEAD, FEE_FLOW, INITIAL_SUPPLY, JAZZ_MINT_BLOCK} from './jazz-burns.mjs';

export const PONS_CURVE = '0xedc210ba50ac7ed9939646e98152898f1f865a6f'; // $JAZZ's Pons launch curve (received the only mint)
export const LIQUIDITY_LOCK = '0x63f78d8609bab6b1d1584407684dd7ac8554ddbb'; // JazzLiquidityLock (11-26); the worker passes env.LIQUIDITY_LOCK
const SEL = {totalSupply: '0x18160ddd', balanceOf: '0x70a08231', totalBurned: '0xd89135cd'};
const pad = a => a.toLowerCase().slice(2).padStart(64, '0');
const at = (to, data, block) => ['eth_call', [{to, data}, block]];

/** A raw 18-decimal amount as a plain decimal string: no exponent, no trailing zeros, no rounding. */
export function units(raw) {
  const n = BigInt(raw), neg = n < 0n, a = neg ? -n : n;
  const whole = a / 10n ** 18n, frac = (a % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

/**
 * Read the supply. `rpc(calls)` is the worker's batch reader: an array of JSON-RPC [method, params] in, results out (null
 * for a failed read). Any failed read throws: listing sites must never get a wrong number.
 */
export async function jazzSupply({rpc, lock: lockAddr = LIQUIDITY_LOCK, clock = () => Date.now()}) {
  const LOCK = String(lockAddr || LIQUIDITY_LOCK).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(LOCK)) throw Error('The liquidity lock address is not an address, so no supply was reported.');
  const [head] = await rpc([['eth_blockNumber', []]]);
  if (!head) throw Error('Robinhood Chain did not answer, so no supply was read. Try again.');
  const block = head;
  const reads = await rpc([
    at(JAZZ, SEL.totalSupply, block), at(JAZZ, SEL.balanceOf + pad(DEAD), block),
    at(JAZZ, SEL.balanceOf + pad(PONS_CURVE), block), at(JAZZ, SEL.balanceOf + pad(LOCK), block),
    at(FEE_FLOW, SEL.totalBurned, block)]);
  if (reads.some(r => typeof r !== 'string' || !/^0x[0-9a-fA-F]*$/.test(r) || r === '0x')) throw Error('A supply read failed, so no supply was reported. Try again.');
  const [total, dead, curve, lock, viaFeeFlow] = reads.map(r => BigInt(r));
  if (total > INITIAL_SUPPLY || total <= 0n) throw Error('totalSupply read out of range, so no supply was reported.');
  const burnedToZero = INITIAL_SUPPLY - total; // burn / burnFrom: lowers totalSupply
  // a snapshot that can't be true is refused, never served or cached (Codex 11-28): the excluded balances can't exceed the
  // supply, and JazzFeeFlow can't have burned more than all the burns to the zero address
  if (dead + curve + lock > total) throw Error('The supply reads don\'t add up (excluded balances exceed total supply), so no supply was reported.');
  if (viaFeeFlow > burnedToZero) throw Error('The supply reads don\'t add up (JazzFeeFlow burns exceed all burns), so no supply was reported.');
  const burned = burnedToZero + dead;
  const excluded = [];
  if (curve > 0n) excluded.push({address: PONS_CURVE, what: 'unsold supply held by the Pons launch curve', amount: units(curve)});
  if (lock > 0n) excluded.push({address: LOCK, what: 'held by the JazzLiquidityLock', amount: units(lock)});
  const circulating = total - dead - curve - lock;
  return {
    schema: 'njc-jazz-supply/v1', token: JAZZ, chain: 'Robinhood Chain', chainId: 4663, decimals: 18,
    totalSupply: units(total), burned: units(burned), circulatingSupply: units(circulating), maxSupply: units(INITIAL_SUPPLY),
    burnedDetail: {toZeroAddress: units(burnedToZero), toDeadAddress: units(dead), byJazzFeeFlow: units(viaFeeFlow)},
    method: {
      totalSupply: '$JAZZ totalSupply() at asOfBlock: burns to the zero address are already subtracted.',
      burned: 'Every $JAZZ burn: the 1,000,000,000 minted minus totalSupply (Transfers to the zero address; JazzFeeFlow\'s burns are counted in its totalBurned, shown in burnedDetail), plus the balance of the dead address 0x000000000000000000000000000000000000dEaD.',
      circulatingSupply: 'totalSupply minus the dead address\'s balance minus balances provably out of circulation on chain. Checked live at asOfBlock: the Pons launch curve (unsold supply) and the JazzLiquidityLock.'
        + (excluded.length ? ' Subtracted: ' + excluded.map(x => `${x.amount} ${x.what}`).join('; ') + '.' : ' Both hold none, so nothing else is subtracted.')
        + ' No other address is treated as locked: only the addresses in `checked` are read. Staked $JAZZ is withdrawable at any time and wallet balances are spendable, so both count as circulating.',
      checked: {ponsCurve: PONS_CURVE, liquidityLock: LOCK},
      maxSupply: `Fixed: the contract has no mint function and no owner; its only mint was 1,000,000,000 $JAZZ at block ${JAZZ_MINT_BLOCK}.`,
      excluded,
    },
    observedAt: new Date(clock()).toISOString(), asOfBlock: Number(BigInt(block)),
    source: 'Read live from Robinhood Chain (chain id 4663). Free and public; cached about a minute.',
  };
}
