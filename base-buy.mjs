// base-buy.mjs: buy official $JAZZ on Robinhood Chain with USDC on Base, in one flow, through Relay (relay.link).
// KB 11-27: "can't they pay for $JAZZ in base??". Unsigned plan only: the buyer signs two Base transactions (an exact USDC
// approval and Relay's deposit); Relay fills the order and $JAZZ lands at the recipient on chain 4663. We never sign or
// hold funds. Every step is checked before the plan is returned:
//   - every transaction is on Base (8453) and from the trader;
//   - the approval is on Base USDC, for exactly the amount, to the same contract the deposit goes to;
//   - that contract is Relay's Base depository (pinned; also labeled as Relay in the usage ledger's address book);
//   - the quote's output is official $JAZZ on 4663, to the recipient asked for, with a minimum amount.
import {JAZZ} from './jazz-buy.mjs';
import {checkOrder, checkImpact} from './relay-order.mjs';
export const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const RELAY_DEPOSITORS = new Set(['0x4cd00e387622c35bddb9b4c962c136462338bc31']);
const RELAY = 'https://api.relay.link/quote';
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const low = a => String(a || '').toLowerCase();
export function parseUSDC(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error('usdc must be a USDC amount like "5" or "12.5" (up to 6 decimals)');
  const [i, f = ''] = s.split('.'), units = BigInt(i) * 1_000_000n + BigInt((f + '000000').slice(0, 6));
  if (units < 1_000_000n) throw new Error('usdc must be at least 1');
  if (units > 5_000_000_000n) throw new Error('usdc is capped at 5000 per plan');
  return units;
}
// The two-transaction USDC path, per origin chain: Base (KB 11-27), and since Airport slice 2 (12-02) Elysium and Arc, whose
// USDC quotes come back as an approval plus a second step even when a one-signature permit is asked for. o: {chainId,
// order (Relay's protocol-v2 chain name), name, usdc, note (gas, said in the plan)}. jazz-anywhere.mjs adds the
// depository's code check for Elysium and Arc; Base keeps its own path unchanged.
export const BASE_TWO_STEP = {chainId: 8453, order: 'base', name: 'Base', usdc: BASE_USDC};
export async function jazzBuyFromBase(args = {}, deps = {}) {
  return jazzBuyTwoStep(args, {...deps, o: BASE_TWO_STEP});
}
export async function jazzBuyTwoStep(args = {}, {fetcher = globalThis.fetch, clock = () => Date.now(), o = BASE_TWO_STEP} = {}) {
  const USDC = low(o.usdc), CHAIN = o.chainId, NAME = o.name;
  const trader = low(args.trader), recipient = low(args.recipient || args.trader);
  if (!isAddr(trader)) throw new Error(`trader (the ${NAME} wallet that will sign) is required`);
  if (!isAddr(recipient)) throw new Error('recipient must be an address');
  if (/^0x0{40}$/.test(recipient)) throw new Error('recipient cannot be the zero address: pass your own 0x wallet on Robinhood Chain');
  const amount = parseUSDC(args.usdc);
  const slip = args.slippageBps == null ? 200 : Number(args.slippageBps);
  if (!Number.isInteger(slip) || slip < 10 || slip > 500) throw new Error('slippageBps must be 10-500');
  const r = await fetcher(RELAY, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({user: trader, recipient, originChainId: CHAIN, destinationChainId: 4663, originCurrency: USDC, destinationCurrency: JAZZ,
      amount: amount.toString(), tradeType: 'EXACT_INPUT', slippageTolerance: String(slip)})});
  const q = await r.json().catch(() => null);
  if (!r.ok || !q?.steps || !q?.details) throw new Error('Relay did not quote this route right now: ' + String(q?.message || r.status).slice(0, 160));
  const d = q.details, cin = d.currencyIn, cout = d.currencyOut;
  if (low(cin?.currency?.address) !== USDC || Number(cin?.currency?.chainId) !== CHAIN || String(cin?.amount) !== amount.toString()) throw new Error('Relay quoted a different input than asked; refused');
  if (low(cout?.currency?.address) !== JAZZ || Number(cout?.currency?.chainId) !== 4663) throw new Error('Relay quoted a different output token than official $JAZZ on chain 4663; refused');
  if (low(d.recipient) !== recipient) throw new Error('Relay quoted a different recipient; refused');
  if (!/^\d+$/.test(String(cout.minimumAmount || '')) || BigInt(cout.minimumAmount) <= 0n) throw new Error('Relay gave no minimum output; refused');
  const app = q.fees?.app; if (app && (String(app.amount || '0') !== '0' || Number(app.amountUsd || 0) !== 0)) throw new Error('the quote carries an app fee; refused');
  // The order Relay fills must be the one shown, its id must commit to it (relay-order.mjs), and the deposit must carry that id.
  const imp = checkImpact(d);
  const {orderId, requestId, deadline} = checkOrder(q, {origin: o.order, currency: USDC, amount, trader, recipient, token: JAZZ, minimum: cout.minimumAmount, expected: cout.amount, slip, now: clock()});
  if (q.steps.some(s => s.kind !== 'transaction' || (s.items || []).length !== 1)) throw new Error(`a Relay step is not a single ${NAME} transaction; refused`);
  const txs = q.steps.flatMap(s => (s.items || []).map(it => ({step: s.id, ...it.data})));
  if (!txs.length || txs.some(t => Number(t.chainId) !== CHAIN || low(t.from) !== trader || !isAddr(t.to))) throw new Error(`a Relay step is not a ${NAME} transaction from the trader; refused`);
  // The last transaction is the deposit: depositErc20(depositor, token, amount, id) to Relay's depository, no native coin.
  const deposit = txs.at(-1), dd = String(deposit.data || '').toLowerCase(), word = i => dd.slice(10 + 64 * i, 74 + 64 * i);
  if (!RELAY_DEPOSITORS.has(low(deposit.to))) throw new Error('the deposit goes to an unknown contract; refused');
  if (!dd.startsWith('0xe8017952') || dd.length !== 10 + 64 * 4) throw new Error('the deposit calldata is not Relay\'s depositErc20(depositor, token, amount, id); refused');
  if ('0x' + word(0).slice(24) !== trader || '0x' + word(1).slice(24) !== USDC || BigInt('0x' + word(2)) !== amount || !/^0{24}/.test(word(0)) || !/^0{24}/.test(word(1))) throw new Error('the deposit is not this trader\'s USDC for exactly this amount; refused');
  if ('0x' + word(3) !== orderId) throw new Error('the deposit is for a different order than the one quoted; refused');
  if (BigInt(deposit.value || 0) !== 0n) throw new Error(CHAIN === 8453 ? 'the deposit carries ETH; refused' : 'the deposit carries a native coin; refused');
  if (txs.length > 2 || (txs.length === 2 && txs[0].step !== 'approve')) throw new Error('the plan has steps other than an approval and the deposit; refused');
  for (const t of txs.filter(t => t !== deposit)) {
    // Anything before the deposit must be the exact USDC approval to the depository.
    const data = String(t.data || '');
    if (low(t.to) !== USDC || !data.startsWith('0x095ea7b3') || data.length !== 138) throw new Error('an extra step is not a USDC approval; refused');
    const spender = '0x' + data.slice(34, 74), approved = BigInt('0x' + data.slice(74, 138));
    if (low(spender) !== low(deposit.to) || approved !== amount) throw new Error('the approval is not for exactly this amount to the deposit contract; refused');
    if (BigInt(t.value || 0) !== 0n) throw new Error(CHAIN === 8453 ? 'the approval carries ETH; refused' : 'the approval carries a native coin; refused');
  }
  const fee = Object.fromEntries(Object.entries(q.fees || {}).map(([k, v]) => [k, v?.amountUsd ?? null]));
  return {route: 'relay', from: o.order, chainId: CHAIN, spend: {asset: 'USDC', amount: amount.toString(), formatted: cin.amountFormatted},
    receive: {asset: '$JAZZ', chainId: 4663, token: JAZZ, recipient, expected: cout.amount, expectedFormatted: cout.amountFormatted, minimum: cout.minimumAmount},
    slippageBps: slip, timeEstimateSeconds: d.timeEstimate ?? null, feesUsd: fee, requestId, orderId, orderDeadline: new Date(deadline * 1000).toISOString(),
    fees: {relayerUsd: fee.relayer ?? null, gasUsd: fee.gas ?? null, appUsd: fee.app ?? '0'}, ...imp,
    custody: 'None: New Jazz City never holds your funds or keys and sends nothing.', signed: false, broadcast: false,
    oneStep: txs.length === 1, stepCount: txs.length,
    transactions: txs.map(t => ({name: t.step, chainId: CHAIN, to: t.to, data: t.data, value: String(t.value || '0')})),
    note: (txs.length === 1 ? `Unsigned. Sign the deposit on ${NAME} with the trader wallet (your USDC allowance already covers it).` : `Unsigned. Sign each transaction on ${NAME} with the trader wallet, in order (approve, then deposit).`) + ` Relay fills the order and $JAZZ arrives at the recipient on Robinhood Chain (chain 4663), usually within seconds. If it cannot fill, Relay refunds on ${NAME}.` + (o.note ? ' ' + o.note : '') + ' Check every step in your wallet before signing.'};
}
