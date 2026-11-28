// jazz-anywhere.mjs: get official $JAZZ on Robinhood Chain from Base or Solana in ONE step, through Relay (relay.link).
// KB 11-28: "one step buy is good". Route survey 2026-11-28 (demand lane): Relay, LI.FI, deBridge, Across and Gas.zip all
// list chain 4663. Only Relay quotes Base/Solana straight into $JAZZ in one user action at Relay's own fee (5 USDC →
// ~50,855 $JAZZ, ~10,170 per dollar); LI.FI routes through Relay's depository plus its own fee; deBridge costs 5.22 USDC
// + 0.001 ETH for ~51,246 (~7,470 per dollar) in two Base transactions; Across and Gas.zip stop at USDG/ETH.
//
// One step, per origin (unsigned; the user's own wallet signs; New Jazz City never holds funds or keys):
//   base + usdc  one EIP-712 signature (USDC ReceiveWithAuthorization, EIP-3009) that the user's agent POSTs to Relay
//   base + eth   one Base transaction (a Relay depository deposit)
//   solana + usdc / sol   one Solana transaction (Relay's depository program)
// Every step is checked against the contracts Relay itself publishes (GET https://api.relay.link/chains, read
// 2026-11-28) before the plan is returned. What can't be checked or simulated here is said so in the plan.
import {JAZZ, FACTORY} from './jazz-buy.mjs';
import {BASE_USDC, parseUSDC} from './base-buy.mjs';
import {orderId as relayOrderId} from './relay-order.mjs';
import {getProgramDerivedAddress, getAddressEncoder} from '@solana/addresses';

export const RELAY_API = 'https://api.relay.link';
export const RELAY = {
  baseDepository: '0x4cd00e387622c35bddb9b4c962c136462338bc31',                  // Base: protocol.v2.depository
  baseApprovalProxies: new Set(['0xccc88a9d1b4ed6b0eaba998850414b24f1c315be',     // Base: contracts.v3.approvalProxy
    '0x5567954cd026cebfe486062cb75848e0f1c12e58']),                                // Base: contracts.approvalProxy / v3.2
  solChainId: 792703809,
  solProgram: '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2',                        // Solana: protocol.v2.depository
  solVault: '7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ',                          // Solana: protocol.v2.depositoryVault
  // The depository program's own accounts (Relay's RelayDepository IDL in @relay-protocol/settlement-sdk; PDAs derived
  // and checked 2026-11-28): relay_depository = PDA("relay_depository"), vault = PDA("vault"), the vault's USDC account.
  solDepository: 'Dodg2HifwU8rmaVVyMyUZDGTRbqAJTyVYxXPwcbNpBKc',
  solVaultUsdc: '4nvJ5zWdVspxJiNZzB127U6amPH98SFFkBx2JZrAduia',
};
const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', SYSTEM = '11111111111111111111111111111111';
const solAddr = getAddressEncoder();
async function ata(owner, mint) { return (await getProgramDerivedAddress({programAddress: ATA_PROGRAM, seeds: [solAddr.encode(owner), solAddr.encode(SPL_TOKEN), solAddr.encode(mint)]}))[0]; }
export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', SOL_NATIVE = '11111111111111111111111111111111';
const SOL_DEPOSIT = {usdc: '0b9c60da27a3b413', sol: '0d9e0ddf5fd51c06'};   // Relay depository instruction discriminators (deposit token / native)
const ETH_DEPOSIT_SELECTOR = '0x49290c1c';                                      // depository deposit(address depositor, bytes32 id), as quoted
const ZERO = '0x0000000000000000000000000000000000000000';
export const IMPACT_WARN_PCT = 10, IMPACT_REFUSE_PCT = 25;
const RECEIVE_TYPES = [['from', 'address'], ['to', 'address'], ['value', 'uint256'], ['validAfter', 'uint256'], ['validBefore', 'uint256'], ['nonce', 'bytes32']];

// One JSON-RPC call over a list of public nodes (errors carry the node's message, so a simulation failure is readable).
export function jsonRpc(urls, {fetcher = globalThis.fetch} = {}) {
  return async (method, params) => {
    let last;
    for (const u of urls) {
      try {
        const r = await fetcher(u, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(8000), body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
        const j = await r.json();
        if (j?.error) { const e = new Error(String(j.error.message || 'rpc error').slice(0, 200)); e.rpc = true; throw e; }
        if (j?.result === undefined) throw new Error('no result');
        return j.result;
      } catch (e) { if (e.rpc) throw e; last = e; }
    }
    throw new Error('RPC unavailable: ' + String(last?.message || last).slice(0, 120));
  };
}
export const BASE_RPCS = ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'];

const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const isSol = a => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a || '');
const low = a => String(a || '').toLowerCase();
const refuse = m => { throw new Error(m + '; refused'); };
// The route answered, but not as one step (Relay's choice, or a contract wallet): the caller may fall back to two steps.
const notOneStep = m => Object.assign(new Error(m), {code: 'NOT_ONE_STEP'});

export function parseUnits(v, decimals, {min, max, name}) {
  const s = String(v ?? '').trim(), re = new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`);
  if (!re.test(s)) throw new Error(`${name} must be an amount like "0.01" (up to ${decimals} decimals)`);
  const [i, f = ''] = s.split('.'), units = BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals));
  if (units < min) throw new Error(`${name} is below the minimum for one plan`);
  if (units > max) throw new Error(`${name} is above the cap for one plan`);
  return units;
}
const PAY = {
  'base:usdc': {chainId: 8453, currency: BASE_USDC, asset: 'USDC on Base', parse: v => parseUSDC(v), arg: 'usdc'},
  'base:eth': {chainId: 8453, currency: ZERO, asset: 'ETH on Base', parse: v => parseUnits(v, 18, {min: 5n * 10n ** 14n, max: 2n * 10n ** 18n, name: 'eth'}), arg: 'eth'},
  'solana:usdc': {chainId: RELAY.solChainId, currency: SOL_USDC, asset: 'USDC on Solana', parse: v => parseUSDC(v), arg: 'usdc'},
  'solana:sol': {chainId: RELAY.solChainId, currency: SOL_NATIVE, asset: 'SOL', parse: v => parseUnits(v, 9, {min: 5_000_000n, max: 30_000_000_000n, name: 'sol'}), arg: 'sol'},
};

// The 3.3% is read live: the creator tax on every $JAZZ trade, from $JAZZ's Pons record (record[8], in bps).
export async function creatorTaxBps(rpc) {
  const r = await rpc('eth_call', [{to: FACTORY, data: '0x3cf28b5a' + JAZZ.slice(2).padStart(64, '0')}, 'latest']);
  const w = i => (r || '').slice(2 + 64 * i, 2 + 64 * (i + 1));
  if (low('0x' + w(0).slice(24)) !== JAZZ) throw new Error('the $JAZZ Pons record did not answer');
  return Number(BigInt('0x' + w(8)));
}

function checkCommon(q, {pay, amount, recipient, trader, slip, now}) {
  const d = q?.details; if (!q?.steps || !d) refuse('Relay returned no quote');
  const cin = d.currencyIn, cout = d.currencyOut, curIn = String(cin?.currency?.address || '');
  const sameIn = pay.chainId === RELAY.solChainId ? curIn === pay.currency : low(curIn) === low(pay.currency);
  if (!sameIn || Number(cin?.currency?.chainId) !== pay.chainId || String(cin?.amount) !== amount.toString()) refuse('Relay quoted a different input than asked');
  if (low(cout?.currency?.address) !== JAZZ || Number(cout?.currency?.chainId) !== 4663) refuse('Relay quoted a different output than official $JAZZ on Robinhood Chain');
  if (low(d.recipient) !== recipient) refuse('Relay quoted a different recipient');
  if (!/^\d+$/.test(String(cout.minimumAmount || '')) || BigInt(cout.minimumAmount) <= 0n) refuse('Relay gave no minimum output');
  const app = q.fees?.app; if (app && (String(app.amount || '0') !== '0' || Number(app.amountUsd || 0) !== 0)) refuse('the quote carries an app fee');
  // The order Relay will fill (protocol.v2.orderData) must be the one shown: one input of exactly this payment, refunds
  // only to the trader (origin) or the recipient (Robinhood Chain), one output of $JAZZ at the recipient with the same
  // minimum, no extra calls and no extra fee legs. The step must carry this order (and this request) id.
  const v2 = q.protocol?.v2, od = v2?.orderData, orderId = low(v2?.orderId), requestId = low(q.requestId);
  if (!/^0x[0-9a-f]{64}$/.test(orderId) || !/^0x[0-9a-f]{64}$/.test(requestId) || !od) refuse('Relay returned no order id');
  if (low(q.steps[0]?.requestId) !== requestId) refuse('the step is for a different request than the one quoted');
  const origin = pay.chainId === RELAY.solChainId ? 'solana' : 'base', same = (a, b) => origin === 'solana' ? a === b : low(a) === low(b);
  const inp = od.inputs || [], pmt = inp[0]?.payment || {};
  if (inp.length !== 1 || pmt.chainId !== origin || !same(pmt.currency, pay.currency) || String(pmt.amount) !== amount.toString()) refuse('the order\'s payment is not exactly this input');
  for (const r of inp[0].refunds || []) if (!(r.chainId === origin && same(r.recipient, trader)) && !(r.chainId === 'robinhood' && low(r.recipient) === recipient)) refuse('the order refunds to someone else');
  const out = od.output || {}, op = out.payments || [];
  if (out.chainId !== 'robinhood' || op.length !== 1 || low(op[0].recipient) !== recipient || low(op[0].currency) !== JAZZ || String(op[0].minimumAmount) !== String(cout.minimumAmount)) refuse('the order\'s output is not the $JAZZ shown');
  if ((out.calls || []).length || (od.fees || []).length) refuse('the order carries extra calls or fee legs');
  // The order id must commit to exactly these terms: recomputed as Relay's SDK does (EIP-712 hashStruct of the order).
  let committed = null; try { committed = relayOrderId(od); } catch {}
  if (committed !== orderId) refuse('the order id does not commit to the order shown');
  if (String(op[0].expectedAmount) !== String(cout.amount)) refuse('the order\'s expected output is not the amount shown');
  // The minimum must honour the slippage asked for (within integer rounding), and the order must still be open.
  if (BigInt(cout.minimumAmount) * 10000n < BigInt(cout.amount) * BigInt(10000 - slip) - 10000n) refuse(`the minimum is below your ${slip} bps slippage`);
  const deadline = Number(out.deadline);
  if (!Number.isSafeInteger(deadline) || deadline <= Math.floor(now / 1000) + 60) refuse('the order has expired (or expires within a minute): ask again');
  const impact = Number(d.totalImpact?.percent);
  if (Number.isFinite(impact) && -impact > IMPACT_REFUSE_PCT) refuse(`price impact is ${-impact}% (over ${IMPACT_REFUSE_PCT}%): try a smaller amount`);
  return {d, cin, cout, impact: Number.isFinite(impact) ? impact : null, orderId, requestId, deadline};
}

// base + usdc: one EIP-3009 ReceiveWithAuthorization for exactly the amount, to Relay's approval proxy.
function checkPermit(step, {trader, amount, now, requestId}) {
  if (step.kind !== 'signature' || (step.items || []).length !== 1) throw notOneStep('Relay answered this USDC route without a single signature right now');
  const it = step.items[0], sign = it.data?.sign, post = it.data?.post;
  if (sign?.signatureKind !== 'eip712') refuse('the signature is not EIP-712 typed data');
  const dom = sign.domain || {};
  if (dom.name !== 'USD Coin' || String(dom.version) !== '2' || Number(dom.chainId) !== 8453 || low(dom.verifyingContract) !== BASE_USDC) refuse('the typed data is not for USDC on Base');
  if (sign.primaryType !== 'ReceiveWithAuthorization') refuse('the signature is not a ReceiveWithAuthorization');
  const types = sign.types?.ReceiveWithAuthorization || [];
  if (types.length !== RECEIVE_TYPES.length || types.some((t, i) => t.name !== RECEIVE_TYPES[i][0] || t.type !== RECEIVE_TYPES[i][1])) refuse('the authorization fields are not the standard EIP-3009 ones');
  if (Object.keys(sign.types).some(k => k !== 'ReceiveWithAuthorization' && k !== 'EIP712Domain')) refuse('the typed data carries extra types');
  const v = sign.value || {};
  if (low(v.from) !== trader) refuse('the authorization is not from the trader');
  if (!RELAY.baseApprovalProxies.has(low(v.to))) refuse('the authorization pays an address that is not one of Relay\'s published Base approval proxies');
  if (String(v.value) !== amount.toString()) refuse('the authorization is not for exactly this amount');
  if (!/^0x[0-9a-fA-F]{64}$/.test(v.nonce || '')) refuse('the authorization nonce is not 32 bytes');
  const after = Number(v.validAfter), before = Number(v.validBefore), t = Math.floor(now / 1000);
  if (!(after <= t) || !(before > t) || before - t > 3600) refuse('the authorization window is not open now and short (at most 1 hour)');
  if (post?.method !== 'POST' || post?.endpoint !== '/execute/permits' || post?.body?.kind !== 'eip3009' || !/^0x[0-9a-fA-F]{64}$/.test(post?.body?.requestId || '')) refuse('the submit step is not Relay\'s permit endpoint');
  if (low(post.body.requestId) !== requestId) refuse('the submit step is for a different request than the one quoted');
  const status = `${RELAY_API}/intents/status?requestId=${requestId}`;
  return {kind: 'signature', chainId: 8453,
    sign: {domain: dom, types: sign.types, primaryType: sign.primaryType, message: v},
    submit: {method: 'POST', url: `${RELAY_API}${post.endpoint}?signature=<your 0x signature>`, body: post.body,
      how: 'Sign the typed data with the trader wallet (eth_signTypedData_v4), then POST the body to this URL with your signature as the signature query parameter. Your own agent sends it; New Jazz City does not.'},
    status, expiresAt: new Date(before * 1000).toISOString(),
    checks: ['typed data is USDC on Base (USD Coin v2, chain 8453)', 'ReceiveWithAuthorization (only the named recipient contract can use it)', 'from the trader',
      `pays ${low(v.to)}, one of Relay's published Base approval proxies`, 'exactly the amount', `valid until ${new Date(before * 1000).toISOString()}`, 'submit endpoint is Relay\'s /execute/permits, for the quoted request']};
}

// base + eth: one deposit transaction to Relay's Base depository, from the trader, for exactly the amount.
function checkEthDeposit(step, {trader, amount, orderId}) {
  if (step.kind !== 'transaction' || (step.items || []).length !== 1) refuse('the one-step quote is not a single transaction');
  const t = step.items[0].data || {};
  if (Number(t.chainId) !== 8453 || low(t.from) !== trader) refuse('the transaction is not on Base from the trader');
  if (low(t.to) !== RELAY.baseDepository) refuse('the deposit goes to an address that is not Relay\'s published Base depository');
  if (String(t.value) !== amount.toString()) refuse('the deposit is not for exactly this amount');
  const data = String(t.data || '');
  if (!data.startsWith(ETH_DEPOSIT_SELECTOR) || data.length !== 10 + 128) refuse('the deposit calldata is not Relay\'s deposit(depositor, id)');
  if (low('0x' + data.slice(34, 74)) !== trader) refuse('the deposit names a different depositor');
  if (low('0x' + data.slice(74, 138)) !== orderId) refuse('the deposit is for a different order than the one quoted');
  return {kind: 'transaction', chainId: 8453, transaction: {chainId: 8453, from: trader, to: low(t.to), data, value: String(t.value)},
    checks: ['on Base from the trader', 'to Relay\'s published Base depository', 'value is exactly the amount', 'calldata is deposit(trader, the quoted order id)']};
}

// solana: one transaction of Relay's depository program, its accounts checked by position against Relay's IDL
// (deposit_native: depository, sender, depositor, vault, system; deposit_token: depository, sender, depositor, vault, mint,
// sender token account, vault token account, token program, associated token program, system), signer and writable flags
// exact, the trader both sender and depositor, data = discriminator + amount (u64 LE) + the quoted order id.
async function checkSolDeposit(step, {trader, amount, payKey, orderId}) {
  if (step.kind !== 'transaction' || (step.items || []).length !== 1) refuse('the one-step quote is not a single Solana transaction');
  const data = step.items[0].data || {}, ins = data.instructions;
  if (!Array.isArray(ins) || ins.length !== 1) refuse('the Solana step is not exactly one Relay deposit instruction');
  // Only Relay's depository: a compute-budget (priority fee) instruction is never passed through; the trader pays it, so the wallet sets it.
  if (ins[0].programId !== RELAY.solProgram) refuse('an instruction calls a program other than Relay\'s depository (priority fees are your wallet\'s to set)');
  const want = payKey === 'usdc'
    ? [[RELAY.solDepository, 0, 0], [trader, 1, 1], [trader, 0, 0], [RELAY.solVault, 0, 0], [SOL_USDC, 0, 0], [await ata(trader, SOL_USDC), 0, 1], [RELAY.solVaultUsdc, 0, 1], [SPL_TOKEN, 0, 0], [ATA_PROGRAM, 0, 0], [SYSTEM, 0, 0]]
    : [[RELAY.solDepository, 0, 0], [trader, 1, 1], [trader, 0, 0], [RELAY.solVault, 0, 1], [SYSTEM, 0, 0]];
  const keys = ins[0].keys || [];
  if (keys.length !== want.length || keys.some((k, i) => k.pubkey !== want[i][0] || !!k.isSigner !== !!want[i][1] || !!k.isWritable !== !!want[i][2])) refuse('the deposit accounts are not Relay\'s layout for this deposit (depository, your wallet, vault, token accounts)');
  const raw = /^[0-9a-f]+$/i.test(ins[0].data || '') ? ins[0].data.toLowerCase() : '';
  if (raw.length !== 96 || raw.slice(0, 16) !== SOL_DEPOSIT[payKey]) refuse('the deposit instruction is not Relay\'s deposit for this asset');
  const le = BigInt('0x' + raw.slice(16, 32).match(/../g).reverse().join(''));
  if (le !== amount) refuse('the deposit instruction is not for exactly this amount');
  if ('0x' + raw.slice(32, 96) !== orderId) refuse('the deposit instruction is for a different order than the one quoted');
  return {kind: 'solanaTransaction', chainId: RELAY.solChainId, feePayer: trader, instructions: ins, addressLookupTableAddresses: data.addressLookupTableAddresses || [],
    how: 'Build one versioned transaction from this instruction and the lookup tables, with the trader as fee payer and a fresh blockhash (your wallet sets any priority fee); sign and send it from the trader wallet.',
    checks: ['only Relay\'s depository program (no priority-fee instruction)', 'accounts in Relay\'s layout: its depository, your wallet as sender and depositor, its vault' + (payKey === 'usdc' ? ', your USDC account, its USDC account' : ''),
      `deposit instruction for ${payKey === 'usdc' ? 'USDC' : 'native SOL'}`, 'amount in the instruction is exactly the amount', 'order id in the instruction is the quoted order']};
}

// Base ETH deposit, simulated with eth_call and a balance override (nothing is sent; no wallet of ours is used).
async function simulateEth(tx, baseRpc) {
  if (!baseRpc) return {ran: false, why: 'no Base RPC here'};
  const balance = '0x' + (BigInt(tx.value) + 10n ** 16n).toString(16);
  try { await baseRpc('eth_call', [{from: tx.from, to: tx.to, data: tx.data, value: '0x' + BigInt(tx.value).toString(16)}, 'latest', {[tx.from]: {balance}}]); return {ran: true, ok: true, how: 'eth_call on Base with the trader\'s balance overridden'}; }
  catch (e) { return {ran: true, ok: false, error: String(e.message || e).slice(0, 160)}; }
}

// A Base smart wallet's address may not exist (or be controlled) on Robinhood Chain, and it may not sign EIP-3009; an
// EIP-7702 delegated EOA (code 0xef0100…) is still an EOA. Used by the one-step and the two-step (steps 2) Base paths.
export async function baseWalletCheck({trader, recipient, payKey = 'usdc'}, baseRpc) {
  const code = await baseRpc('eth_getCode', [trader, 'latest']).catch(() => null);
  if (typeof code !== 'string' && !recipient) throw new Error('could not check your Base wallet type right now: pass recipient, your 0x wallet on Robinhood Chain, or ask again');
  const contract = typeof code === 'string' && code !== '0x' && !/^0xef0100[0-9a-fA-F]{40}$/.test(code);
  if (contract && !recipient) throw new Error('your Base wallet is a contract: pass recipient, your 0x wallet on Robinhood Chain, explicitly');
  if (contract && payKey === 'usdc') throw notOneStep('your Base wallet is a contract, which may not sign a USDC authorization: pay eth, or ask for steps 2 (approve + deposit)');
  return {contract};
}

export async function jazzFromAnywhere(args = {}, {fetcher = globalThis.fetch, baseRpc = null, rhRpc = null, clock = () => Date.now()} = {}) {
  const from = String(args.from || ''), payKey = String(args.pay || (args.eth != null ? 'eth' : args.sol != null ? 'sol' : 'usdc')).toLowerCase();
  const pay = PAY[`${from}:${payKey}`]; if (!pay) throw new Error('from must be "base" (pay usdc or eth) or "solana" (pay usdc or sol)');
  const traderRaw = String(args.trader || '').trim(), trader = from === 'solana' ? traderRaw : low(traderRaw);
  if (from === 'solana' ? !isSol(trader) : !isAddr(trader)) throw new Error(from === 'solana' ? 'trader (your Solana wallet, base58) is required' : 'trader (the Base wallet that will sign) is required');
  let recipient = low(args.recipient || (from === 'base' ? trader : ''));
  if (!isAddr(recipient)) throw new Error(from === 'solana' ? 'recipient (your 0x wallet on Robinhood Chain, where $JAZZ arrives) is required' : 'recipient must be a 0x address');
  if (from === 'base' && baseRpc) await baseWalletCheck({trader, recipient: args.recipient, payKey}, baseRpc);

  const given = ['usdc', 'eth', 'sol', 'usdg'].filter(k => args[k] != null);
  if (given.length !== 1 || given[0] !== pay.arg) throw new Error(`pass exactly one amount: ${pay.arg} (what you spend ${from === 'solana' ? 'on Solana' : 'on Base'})`);
  const amount = pay.parse(args[pay.arg]);
  const slip = args.slippageBps == null ? 200 : Number(args.slippageBps);
  if (!Number.isInteger(slip) || slip < 10 || slip > 500) throw new Error('slippageBps must be 10-500');
  const body = {user: trader, recipient, originChainId: pay.chainId, destinationChainId: 4663, originCurrency: pay.currency, destinationCurrency: JAZZ,
    amount: amount.toString(), tradeType: 'EXACT_INPUT', slippageTolerance: String(slip), ...(from === 'base' && payKey === 'usdc' ? {usePermit: true} : {})};
  const r = await fetcher(RELAY_API + '/quote', {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(15000), body: JSON.stringify(body)});
  const q = await r.json().catch(() => null);
  if (!r.ok) throw new Error('Relay did not quote this route right now: ' + String(q?.message || r.status).slice(0, 160));
  if (q?.steps?.length !== 1) throw notOneStep(`Relay returned ${q?.steps?.length ?? 0} steps for this route right now, not one`);
  const now = clock(), step = q.steps[0];
  const {d, cin, cout, impact, orderId, requestId, deadline} = checkCommon(q, {pay, amount, recipient, trader, slip, now});
  const one = from === 'solana' ? await checkSolDeposit(step, {trader, amount, payKey, orderId}) : payKey === 'eth' ? checkEthDeposit(step, {trader, amount, orderId}) : checkPermit(step, {trader, amount, now, requestId});
  const simulation = one.kind === 'transaction' ? await simulateEth(one.transaction, baseRpc)
    : {ran: false, why: one.kind === 'signature' ? 'Relay submits the authorization after you sign; nothing to simulate before it' : 'Solana simulation needs a funded account and a fresh blockhash: your wallet simulates before it signs'};
  let tax = null; if (rhRpc) tax = await creatorTaxBps(rhRpc).catch(() => null);
  const taxText = `${tax != null ? `${tax / 100}% creator tax on every $JAZZ trade (read live from $JAZZ's launch record)` : 'The $JAZZ creator tax on every trade (3.3% at launch; the live read failed)'}: Relay's solver pays it when it buys on the $JAZZ pool, so it is already inside the expected and minimum amounts below. Where it goes: jazz_fees.`;
  const usd = k => q.fees?.[k]?.amountUsd ?? null;
  return {schema: 'njc-jazz-anywhere-plan/v1', route: 'relay', from, pay: payKey, oneStep: true, stepCount: 1,
    spend: {asset: pay.asset, chainId: pay.chainId, amount: amount.toString(), formatted: cin.amountFormatted},
    receive: {asset: '$JAZZ', chainId: 4663, token: JAZZ, recipient, expected: cout.amount, expectedFormatted: cout.amountFormatted, minimum: cout.minimumAmount},
    fees: {relayerUsd: usd('relayer'), gasUsd: usd('gas'), appUsd: usd('app') ?? '0', creatorTaxBps: tax, creatorTax: taxText},
    priceImpactPct: impact, ...(impact != null && -impact > IMPACT_WARN_PCT ? {impactWarning: `Price impact is ${-impact}%: a smaller amount loses less.`} : {}),
    slippageBps: slip, timeEstimateSeconds: d.timeEstimate ?? null, requestId, orderId, status: `${RELAY_API}/intents/status?requestId=${requestId}`,
    orderDeadline: new Date(deadline * 1000).toISOString(),
    expiresAt: one.expiresAt && Date.parse(one.expiresAt) < deadline * 1000 ? one.expiresAt : new Date(deadline * 1000).toISOString(),
    step: one, ...(one.kind === 'transaction' ? {transactions: [one.transaction]} : {}), simulation,
    notChecked: ['the fill on Robinhood Chain (Relay\'s solver delivers it; the minimum is the floor you are owed)',
      ...(one.kind === 'signature' ? ['which order Relay funds with your authorization: it moves exactly this USDC to Relay\'s proxy (only that proxy can use it), and Relay ties it to the quoted request; the order shown is checked, but the link from request to order is Relay\'s. For an order bound on chain to your own transaction, pay eth or ask for steps 2'] : [])],
    custody: 'None: New Jazz City never holds your funds or keys and sends nothing. Your wallet signs one step; Relay fills it and $JAZZ arrives at the recipient on Robinhood Chain.',
    execution: false, signed: false, broadcast: false,
    warning: 'Unsigned plan. Check the amount, the recipient and the minimum in your wallet before you sign; prices move, so ask again if it expired.'};
}
