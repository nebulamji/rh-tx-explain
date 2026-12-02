// btc-buy.mjs: buy_btc, native Bitcoin bought on Robinhood Chain with ETH or USDG, sent through Relay to a Bitcoin address the
// holder names (Airport grid, KB 12-02 "buy anything incl Bitcoin"; shell's pin 2). A Cat has no Bitcoin wallet, so the plan
// names the holder's own address. Unsigned only: the trader signs on Robinhood Chain; Relay pays the Bitcoin out.
// Checked before the plan is returned:
//   - the Bitcoin address: mainnet segwit (bech32 / bech32m, BIP-173/350), shown in full, with the warning that Bitcoin
//     can't be checked like an EVM address (btc-address.mjs);
//   - the quote: exactly this input on Robinhood Chain, native BTC out on Bitcoin to exactly that address, a sats minimum
//     at or above MIN_SATS that honours the slippage, no app fee, impact under the refusal line;
//   - the order (relay-order.mjs): one input, refunds only to the trader on Robinhood Chain or that Bitcoin address, the
//     order id recomputed from the order shown, the deadline still open;
//   - the depository: Relay's published one on Robinhood Chain, by address and by its code hash (shell's pin 1);
//   - the steps: ETH is one deposit(trader, order id) for exactly the amount; USDG is an exact approval to the depository
//     (if needed) then depositErc20(trader, USDG, amount, order id).
import {checkOrder, checkImpact} from './relay-order.mjs';
import {checkDepository} from './jazz-anywhere.mjs';
import {btcAddress, BTC_HINT} from './btc-address.mjs';
import {parseUSDC} from './base-buy.mjs';

export const BTC_CHAIN = 8253038, BTC_CURRENCY = 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const DEPOSITORY = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
export const MIN_SATS = 1000n;   // below this a Bitcoin payment is mostly fees; ask for more
// Relay's depository on Robinhood Chain, its code hash read 12-02 from three nodes (official, drpc, publicnode).
export const RH_ORIGIN = {chainId: 4663, order: 'robinhood', name: 'Robinhood Chain', depositoryCodehash: '0xc8b9128d5bc2534ff2b2d7a45fd35a657ec345f5b9ad1d7a05b47b73d1ef4b07'};
const ZERO = '0x0000000000000000000000000000000000000000';
const RELAY = 'https://api.relay.link/quote';
const low = a => String(a || '').toLowerCase();
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const refuse = m => { throw new Error(m + '; refused'); };
const word = (d, i) => d.slice(10 + 64 * i, 74 + 64 * i);
const fmtSats = s => `${s.toLocaleString('en-US')} sats (${(Number(s) / 1e8).toFixed(8)} BTC)`;

function parseEth(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(\.\d{1,18})?$/.test(s)) throw new Error('eth must be an ETH amount like "0.01"');
  const [i, f = ''] = s.split('.'), wei = BigInt(i) * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
  if (wei < 5n * 10n ** 14n) throw new Error('eth must be at least 0.0005');
  if (wei > 2n * 10n ** 18n) throw new Error('eth is capped at 2 per plan');
  return wei;
}

export async function btcFromRobinhood(args = {}, {fetcher = globalThis.fetch, clock = () => Date.now(), rpc} = {}) {
  const trader = low(args.trader);
  if (!isAddr(trader)) throw new Error('trader (your wallet on Robinhood Chain that will sign) is required');
  const btc = btcAddress(args.btcAddress).address;   // throws a plain sentence for anything but a mainnet bc1 address
  const given = ['eth', 'usdg'].filter(k => args[k] != null);
  if (given.length !== 1) throw new Error('pass exactly one amount: eth or usdg (what you spend on Robinhood Chain)');
  const pay = given[0], amount = pay === 'eth' ? parseEth(args.eth) : parseUSDC(args.usdg), currency = pay === 'eth' ? ZERO : USDG;
  const slip = args.slippageBps == null ? 200 : Number(args.slippageBps);
  if (!Number.isInteger(slip) || slip < 10 || slip > 500) throw new Error('slippageBps must be 10-500');
  if (!rpc) throw new Error('no Robinhood Chain node configured');
  // the trader's own wallet: a contract can't be assumed to sign here, and refunds go back to it
  const code = await rpc('eth_getCode', [trader, 'latest']).catch(() => null);
  if (typeof code !== 'string') throw new Error('could not check your wallet on Robinhood Chain right now: ask again');
  if (code !== '0x' && !/^0xef0100[0-9a-fA-F]{40}$/.test(code)) throw new Error('trader is a contract on Robinhood Chain: buy Bitcoin from your own wallet');
  const depository = await checkDepository(RH_ORIGIN, {fetcher, rpc});

  const r = await fetcher(RELAY, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({user: trader, recipient: btc, originChainId: 4663, destinationChainId: BTC_CHAIN, originCurrency: currency, destinationCurrency: BTC_CURRENCY,
      amount: amount.toString(), tradeType: 'EXACT_INPUT', slippageTolerance: String(slip)})});
  const q = await r.json().catch(() => null);
  if (!r.ok || !q?.steps || !q?.details) throw new Error('Relay did not quote this route right now: ' + String(q?.message || r.status).slice(0, 160));
  const d = q.details, cin = d.currencyIn, cout = d.currencyOut;
  if (low(cin?.currency?.address) !== currency || Number(cin?.currency?.chainId) !== 4663 || String(cin?.amount) !== amount.toString()) refuse('Relay quoted a different input than asked');
  if (cout?.currency?.address !== BTC_CURRENCY || Number(cout?.currency?.chainId) !== BTC_CHAIN) refuse('Relay quoted a different output than native Bitcoin');
  if (low(d.recipient) !== btc) refuse('Relay quoted a different Bitcoin address than the one you gave');
  if (!/^\d+$/.test(String(cout.minimumAmount || '')) || BigInt(cout.minimumAmount) < MIN_SATS) refuse(`the minimum is under ${MIN_SATS} sats: spend a little more`);
  const app = q.fees?.app; if (app && (String(app.amount || '0') !== '0' || Number(app.amountUsd || 0) !== 0)) refuse('the quote carries an app fee');
  const imp = checkImpact(d);
  const {orderId, requestId, deadline} = checkOrder(q, {origin: 'robinhood', currency, amount, trader, recipient: btc, token: BTC_CURRENCY,
    minimum: cout.minimumAmount, expected: cout.amount, slip, now: clock(), dest: 'bitcoin'});

  if (q.steps.some(s => s.kind !== 'transaction' || (s.items || []).length !== 1)) refuse('a Relay step is not a single Robinhood Chain transaction');
  const txs = q.steps.flatMap(s => s.items.map(it => ({step: s.id, ...it.data})));
  if (!txs.length || txs.some(t => Number(t.chainId) !== 4663 || low(t.from) !== trader || !isAddr(t.to))) refuse('a Relay step is not a Robinhood Chain transaction from the trader');
  const dep = txs.at(-1), dd = low(dep.data);
  if (low(dep.to) !== depository.address) refuse('the deposit goes to a contract that is not the checked depository');
  if (pay === 'eth') {
    if (txs.length !== 1) refuse('an ETH payment is one deposit');
    if (String(dep.value) !== amount.toString()) refuse('the deposit is not for exactly this amount');
    if (!dd.startsWith('0x49290c1c') || dd.length !== 10 + 64 * 2) refuse('the deposit calldata is not Relay\'s deposit(depositor, id)');
    if ('0x' + word(dd, 0).slice(24) !== trader || !/^0{24}/.test(word(dd, 0))) refuse('the deposit names a different depositor');
    if ('0x' + word(dd, 1) !== orderId) refuse('the deposit is for a different order than the one quoted');
  } else {
    if (BigInt(dep.value || 0) !== 0n) refuse('the deposit carries ETH');
    if (!dd.startsWith('0xe8017952') || dd.length !== 10 + 64 * 4) refuse('the deposit calldata is not Relay\'s depositErc20(depositor, token, amount, id)');
    if ('0x' + word(dd, 0).slice(24) !== trader || '0x' + word(dd, 1).slice(24) !== USDG || BigInt('0x' + word(dd, 2)) !== amount || !/^0{24}/.test(word(dd, 0)) || !/^0{24}/.test(word(dd, 1))) refuse('the deposit is not this trader\'s USDG for exactly this amount');
    if ('0x' + word(dd, 3) !== orderId) refuse('the deposit is for a different order than the one quoted');
    if (txs.length > 2 || (txs.length === 2 && txs[0].step !== 'approve')) refuse('the plan has steps other than an approval and the deposit');
    for (const t of txs.slice(0, -1)) {
      const a = low(t.data);
      if (low(t.to) !== USDG || !a.startsWith('0x095ea7b3') || a.length !== 138) refuse('an extra step is not a USDG approval');
      if ('0x' + a.slice(34, 74) !== depository.address || BigInt('0x' + a.slice(74, 138)) !== amount) refuse('the approval is not for exactly this amount to the depository');
      if (BigInt(t.value || 0) !== 0n) refuse('the approval carries ETH');
    }
  }
  const sats = BigInt(cout.minimumAmount), expected = BigInt(cout.amount);
  const fee = Object.fromEntries(Object.entries(q.fees || {}).map(([k, v]) => [k, v?.amountUsd ?? null]));
  return {route: 'relay', from: 'robinhood', to: 'bitcoin', chainId: 4663,
    spend: {asset: pay === 'eth' ? 'ETH on Robinhood Chain' : 'USDG on Robinhood Chain', token: currency, amount: amount.toString(), formatted: cin.amountFormatted},
    receive: {asset: 'BTC', network: 'Bitcoin', address: btc, addressType: btcAddress(btc).type, minimumSats: sats.toString(), expectedSats: expected.toString(),
      minimum: fmtSats(sats), expected: fmtSats(expected)},
    slippageBps: slip, timeEstimateSeconds: d.timeEstimate ?? null, requestId, orderId, orderDeadline: new Date(deadline * 1000).toISOString(),
    depository, fees: {relayerUsd: fee.relayer ?? null, gasUsd: fee.gas ?? null, appUsd: fee.app ?? '0'}, ...imp,
    custody: 'None: New Jazz City never holds your funds or keys and sends nothing.', signed: false, broadcast: false, stepCount: txs.length,
    transactions: txs.map(t => ({name: t.step, chainId: 4663, to: low(t.to), data: t.data, value: String(t.value || '0')})),
    checks: ['the Bitcoin address is a valid mainnet bc1 address, shown in full', 'native BTC out to exactly that address, with a sats minimum inside your slippage',
      'the order id commits to the order shown; refunds only to you on Robinhood Chain or that Bitcoin address', 'the deposit goes to Relay\'s published depository on Robinhood Chain (address and code checked)',
      pay === 'eth' ? 'one deposit for exactly the amount' : 'an exact USDG approval to the depository, then its deposit for exactly the amount'],
    warning: BTC_HINT,
    note: `Unsigned. Sign ${txs.length === 1 ? 'the deposit' : 'each transaction, in order (approve, then deposit),'} on Robinhood Chain with the trader wallet. Relay pays the Bitcoin to ${btc} (usually within ${Math.max(1, Math.round((d.timeEstimate || 300) / 60))} minutes); if it cannot fill, Relay refunds on Robinhood Chain. A Bitcoin payment can't be reversed: check the address character by character.`};
}

export const BTC_TOOL = {name: 'buy_btc', title: 'Buy Bitcoin to your own Bitcoin address (unsigned plan)',
  description: 'Free. Plain connections get unsigned transactions. An unsigned plan to buy native Bitcoin with ETH or USDG on Robinhood Chain, paid by Relay to a Bitcoin address you name (a bc1 address: native segwit or taproot). The address is checked before any quote and shown in full; Bitcoin can\'t be checked like an EVM address, so confirm every character. Every step is checked: the input, the Bitcoin output to exactly your address with a sats minimum, the order Relay fills, and Relay\'s published depository on Robinhood Chain by address and code. Unsigned only: New Jazz City never holds funds or keys.',
  inputSchema: {type: 'object', properties: {
    trader: {type: 'string', description: 'your wallet on Robinhood Chain that will sign (an ordinary wallet, not a contract)'},
    btcAddress: {type: 'string', description: 'your Bitcoin address (bc1q… or bc1p…), where the BTC arrives'},
    eth: {type: 'string', description: 'ETH to spend on Robinhood Chain, e.g. "0.01" (0.0005-2)'},
    usdg: {type: 'string', description: 'or USDG to spend on Robinhood Chain, e.g. "20" (1-5000)'},
    slippageBps: {type: 'integer', description: '10-500, default 200'}}, required: ['trader', 'btcAddress'], additionalProperties: false}};
