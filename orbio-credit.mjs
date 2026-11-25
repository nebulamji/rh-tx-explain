// Buy CREDIT for your own Orbio balance: Orbio's order book on Robinhood Chain (Exchange.buyAndActivate), built as unsigned
// transactions for the Cat holder's own wallet. New Jazz City never signs, sends or holds anything. Activation burns
// the CREDIT into the Orbio balance of the wallet it names, so the plan names the holder's wallet, and orbio.mjs builds
// it only when the Orbio account connected to the Cat signs in with that same wallet (Orbio email accounts and wallet
// accounts are separate). The send check and the City blocklist run first; a BLOCKED verdict builds nothing.
// Contracts from orbio.so/protocol/agents.md (read 2026-11-25); selectors are keccak-256 of the ABI signatures.
import {parseUSDG} from './jazz-buy.mjs';
export const EXCHANGE = '0x6951ffd32630b05e06f50062aea801625a58ebc0', CREDIT = '0xe33322da1380e61e5ae5dfb21e7f62924c73004c',
  USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SEL = {buyAndActivate: '0x6ebadb6e', getActivationQuote: '0x578850c3', MAX_FILLS: '0x2f779805', approve: '0x095ea7b3', allowance: '0xdd62ed3e', balanceOf: '0x70a08231'};
const FILLS = 32n, BPS = 10000n, STOP = ['BudgetSpent', 'LiquidityExhausted', 'UnitUnaffordable', 'WorkLimit'];
const word = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.slice(2).toLowerCase().padStart(64, '0');
const isAddr = a => typeof a === 'string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a);
function words(h, n) { if (typeof h !== 'string' || !new RegExp('^0x[0-9a-fA-F]{' + n * 64 + ',}$').test(h)) throw Error('Robinhood Chain did not answer the Exchange read.'); return Array.from({length: n}, (_, i) => BigInt('0x' + h.slice(2 + i * 64, 66 + i * 64))); }

// deps: {rpc(calls) -> results, sendCheck(from, to) -> {verdict, why, poisonedHistory}, listed(address) -> entry|null}
export async function creditPlan({cat, holder, usd, slippageBps = 100}, deps) {
  holder = String(holder || '').toLowerCase(); if (!isAddr(holder)) throw Error('The holder\'s wallet could not be read.');
  const usdgIn = parseUSDG(String(usd ?? ''));
  if (usdgIn < 1_000_000n) throw Error('usd is at least 1 (USDG, up to 1000).');
  const slip = Number(slippageBps); if (!Number.isSafeInteger(slip) || slip < 0 || slip > 500) throw Error('slippageBps is an integer from 0 to 500.');
  for (const a of [EXCHANGE, CREDIT, USDG]) if (deps.listed?.(a)) throw Error('An Orbio contract is on the City blocklist (' + a + '); nothing was built.');
  let check; try { check = await deps.sendCheck(holder, EXCHANGE); } catch { throw Object.assign(Error('The send check could not read the holder\'s history just now, so nothing was built. Try again.'), {status: 503}); }
  if (check?.verdict === 'BLOCKED') throw Error('Send check BLOCKED the Orbio Exchange (' + EXCHANGE + ') for this wallet: ' + check.why + ' Nothing was built.');
  const r1 = await deps.rpc([['eth_chainId', []], ['eth_call', [{to: EXCHANGE, data: SEL.MAX_FILLS}, 'latest']],
    ['eth_call', [{to: USDG, data: SEL.balanceOf + aw(holder)}, 'latest']], ['eth_call', [{to: USDG, data: SEL.allowance + aw(holder) + aw(EXCHANGE)}, 'latest']]]);
  if (!r1?.[0] || BigInt(r1[0]) !== 4663n) throw Error('Robinhood Chain did not answer as chain 4663.');
  const [maxFills] = words(r1[1], 1), [balance] = words(r1[2], 1), [allowance] = words(r1[3], 1), fills = maxFills < FILLS ? maxFills : FILLS;
  if (!fills) throw Error('The Orbio Exchange reports no fills allowed right now.');
  const [q] = await deps.rpc([['eth_call', [{to: EXCHANGE, data: SEL.getActivationQuote + word(usdgIn) + word(fills)}, 'latest']]]);
  const [creditOut, usdgSpent, feeAtoms, filled, reason, credited, activationFee] = words(q, 7);
  if (!creditOut) throw Error('The Orbio order book has no CREDIT for ' + usd + ' USDG right now (' + (STOP[Number(reason)] || 'no fill') + '). Nothing was built.');
  const minCreditOut = creditOut * (BPS - BigInt(slip)) / BPS;
  const tx = (to, data, purpose) => ({chainId: 4663, from: holder, to, data, value: '0x0', purpose});
  const transactions = [];
  if (allowance < usdgIn) {
    if (allowance > 0n) transactions.push(tx(USDG, SEL.approve + aw(EXCHANGE) + word(0), 'Reset the earlier USDG allowance to the Orbio Exchange to zero'));
    transactions.push(tx(USDG, SEL.approve + aw(EXCHANGE) + word(usdgIn), 'Approve exactly ' + usd + ' USDG to the Orbio Exchange'));
  }
  transactions.push(tx(EXCHANGE, SEL.buyAndActivate + word(usdgIn) + word(minCreditOut) + aw(holder) + word(fills),
    'Buy CREDIT on Orbio\'s order book and activate it to this same wallet\'s Orbio balance'));
  return {schema: 'njc-cat-orbio-credit/v1', cat: Number(cat), chainId: 4663, holder, beneficiary: holder,
    contracts: {exchange: EXCHANGE, credit: CREDIT, usdg: USDG},
    quote: {usdgInAtoms: usdgIn.toString(), usdgSpentAtoms: usdgSpent.toString(), bookFeeAtoms: feeAtoms.toString(), creditOutAtoms: creditOut.toString(),
      minCreditOutAtoms: minCreditOut.toString(), creditedAtoms: credited.toString(), activationFeeAtoms: activationFee.toString(), fills: Number(filled), maxFills: Number(fills),
      stop: STOP[Number(reason)] ?? String(reason), partial: usdgSpent < usdgIn, slippageBps: slip, decimals: 6,
      note: 'creditedAtoms is the Orbio balance the activation adds (1 CREDIT is $1 of Orbio usage); the activation fee is kept from the CREDIT bought. A quote does not reserve the book.'},
    funding: {usdgBalanceAtoms: balance.toString(), allowanceAtoms: allowance.toString(), hasBalance: balance >= usdgIn, gasChecked: false},
    checks: {sendCheck: {to: EXCHANGE, verdict: check?.verdict ?? null, why: check?.why ?? null, poisonedHistory: check?.poisonedHistory ?? null}, blocklist: 'none of the Exchange, CREDIT or USDG contracts is listed'},
    transactions, execution: false, signed: false, broadcast: false, custody: false,
    warning: 'Unsigned preparation only: the holder\'s own wallet signs and sends, on chain 4663. Read it again right before signing, check gas and simulate each step; the book can move. Activated CREDIT becomes Orbio usage balance: it cannot be transferred or turned back into tokens, and it is not an investment.'};
}
