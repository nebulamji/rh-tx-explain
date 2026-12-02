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
import {BASE_USDC, parseUSDC, jazzBuyTwoStep} from './base-buy.mjs';
import {checkOrder, checkImpact, IMPACT_WARN_PCT, IMPACT_REFUSE_PCT} from './relay-order.mjs';
export {IMPACT_WARN_PCT, IMPACT_REFUSE_PCT};
import {getProgramDerivedAddress, getAddressEncoder} from '@solana/addresses';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';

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
const DOMAIN_TYPE = [{name: 'name', type: 'string'}, {name: 'version', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}];
const RECEIVE_TYPES = [['from', 'address'], ['to', 'address'], ['value', 'uint256'], ['validAfter', 'uint256'], ['validBefore', 'uint256'], ['nonce', 'bytes32']];

// One JSON-RPC call over a list of public nodes (errors carry the node's message, so a simulation failure is readable).
// A node that is busy or refusing (HTTP 429/5xx, a non-JSON page, or a JSON-RPC rate-limit or capacity error) is a
// node failure: the next node is tried, and the list gets one more round after a short pause. Only an answer about the
// call itself (a revert, bad params) is thrown at once. 11-30: Base eth_getCode from Cloudflare failed about 1 call in 5
// when a busy node's rate-limit error was taken as final and the second node was never asked.
const NODE_BUSY = /rate.?limit|request limit|quota|too many|capacity|compute units|busy|overload|temporarily unavailable|service unavailable|timed? ?out|try again|internal error|header not found|upstream|backend/i;
// specific transaction errors win over the busy words, so a simulation's own error is never retried on another node;
// explicit rate-limit codes win over both (a quota message can say "exceeds")
const CALL_LEVEL = /revert|out of gas|gas required|gas limit|intrinsic gas|gas too low|insufficient funds|insufficient balance|nonce too|invalid (?:argument|params|opcode|jump|sender|signature)|exceeds (?:balance|allowance|block gas)/i;
const RATE_CODES = [-32005, -32016, -32090];
// a request the node rejects as malformed (invalid params) is about the call, never node load: thrown at once
const CALL_CODES = [-32602];
// typed redaction (AGENTS.md): a node failure is told as a fixed category, HTTP status and JSON-RPC code, never the node's
// text, which can echo request fields such as wallet addresses. This goes to Worker logs and into a plan's simulation note.
const typed = e => `${e?.kind || (e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'network')}${e?.status ? ' HTTP ' + e.status : ''}${Number.isInteger(e?.code) ? ' code ' + e.code : ''}`;
export function jsonRpc(urls, {fetcher = globalThis.fetch, rounds = 2, pauseMs = 300, sleep = ms => new Promise(r => setTimeout(r, ms)), log = console.warn} = {}) {
  return async (method, params) => {
    let last; const start = Date.now();
    for (let round = 0; round < rounds; round++) {
      if (round) { if (Date.now() - start > 4000) break; await sleep(pauseMs); }   // a second round only after fast refusals, never after slow timeouts
      for (const u of urls) {
        try {
          const r = await fetcher(u, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(8000), body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
          const text = await r.text();
          let j; try { j = JSON.parse(text); } catch { j = null; }
          // a node refusing the request (auth, rate limit, gateway) is a node failure whatever its body says
          if ([401, 402, 403, 407, 429].includes(r.status) || r.status >= 500) throw Object.assign(new Error('node refused'), {kind: j ? 'refused' : 'refused, not JSON', status: r.status, code: j?.error?.code});
          if (j?.error) {
            const msg = String(j.error.message || 'rpc error').slice(0, 200);
            if (RATE_CODES.includes(j.error.code) || (!CALL_CODES.includes(j.error.code) && !CALL_LEVEL.test(msg) && (NODE_BUSY.test(msg) || j.error.code === -32603))) throw Object.assign(new Error('node busy'), {kind: 'busy', status: r.status, code: j.error.code});
            const e = new Error(msg); e.rpc = true; throw e;
          }
          if (!r.ok) throw Object.assign(new Error('node error'), {kind: j ? 'http' : 'http, not JSON', status: r.status});
          if (j?.result === undefined) throw Object.assign(new Error('no result'), {kind: j ? 'no result' : 'not JSON', status: r.status});
          return j.result;
        } catch (e) {
          if (e.rpc) throw e;
          last = typed(e);
          log?.(`jsonRpc ${method} ${new URL(u).host}: ${last}`);
        }
      }
    }
    throw new Error('RPC unavailable: ' + last);
  };
}
// Free public Base nodes, in order. From Cloudflare's shared egress each can answer 429 at times (11-30: publicnode and
// mainnet.base.org both did in one call), so four independent operators keep a wallet read from failing on two refusals.
// Probed from the box 11-30: all four answer eth_getCode in about 0.1 s. Keyed (own-quota) nodes need an account: KB's call.
export const BASE_RPCS = ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org', 'https://base-mainnet.public.blastapi.io'];
// Each origin chain has four independent free operators, like Base (demand's 12-03 AM read-back: Ethereum's two nodes
// were one 429 and one miss, so the depository read refused). Probed from the box 12-02: every node below answers
// eth_getCode for Relay's depository and an eth_call with a balance override; eth.merkle.io was left out (429 at once).
// The EVM chains Relay quotes straight into $JAZZ on Robinhood Chain in one step (Airport grid, 12-01:
// tg/drafts/AIRPORT-GRID-20261202.md, read live). order = Relay's protocol-v2 chain name in the order. usdc: the chain's USDC,
// only where it signs an EIP-3009 authorization (Binance-Peg USDC on BNB does not: native BNB only there, in one step).
// depositoryCodehash: keccak of Relay's depository code on that chain, read 12-01 from two nodes each (shell's pin 1:
// the address AND its code, re-checked at quote time against Relay's GET /chains and the chain itself).
export const EVM_ORIGINS = {
  base: {chainId: 8453, order: 'base', name: 'Base', native: 'eth', usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', rpcs: BASE_RPCS,
    depositoryCodehash: '0x77df38a47ee0c4453bc1bdc5f322712f0104ba1d97c4798dd49f16d4ed2e6256'},
  ethereum: {chainId: 1, order: 'ethereum', name: 'Ethereum', native: 'eth', usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth-mainnet.public.blastapi.io', 'https://1rpc.io/eth', 'https://eth.drpc.org'],
    depositoryCodehash: '0x27fed69438cf2a1e69f053e52d5ee6f9637963c44da6035fb9241063240c799e'},
  arbitrum: {chainId: 42161, order: 'arbitrum', name: 'Arbitrum', native: 'eth', usdc: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', rpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum-one.public.blastapi.io', 'https://1rpc.io/arb'],
    depositoryCodehash: '0x849d623d81c9334b401ae365455e32b0e248dc6af4e3a75b081b3d22114c24af'},
  bnb: {chainId: 56, order: 'bnb', name: 'BNB Chain', native: 'bnb', usdc: null, rpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-mainnet.public.blastapi.io', 'https://1rpc.io/bnb'],
    depositoryCodehash: '0xd3424b0a939bfc09770ae1c33b5e2c86ae295a4dde4c8d21f2aabf2d8674aeaf'},
  // Airport slice 2 (12-02): USDC in two transactions only (twoStep: an exact approval, then Relay's deposit). Their USDC
  // quotes come back as an approval plus a second step even with a permit asked, and native HYPE / Arc's native USDC go to
  // Relay's erc20Router, which waits for its own decoder (shell's grid pins). Three free operators each (the chain's own
  // node, publicnode, drpc); all three agreed on the depository code hash, read 12-02. Both USDCs: 6 decimals, read on chain.
  elysium: {chainId: 99901, order: 'elysium', name: 'Elysium', native: 'hype', usdc: '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65', twoStep: true,
    rpcs: ['https://rpc.elysium.kinetiq.xyz', 'https://elysium-rpc.publicnode.com', 'https://elysium.drpc.org'],
    depositoryCodehash: '0x55cb0d107426ad25378b07e24b7af7a03a6e10faca8e9eef07369d94a53019e3',
    gasNote: 'Gas on Elysium is paid in HYPE: keep a little HYPE in the trader wallet for the two transactions.',
    nativeNote: 'native HYPE is not open on this route yet'},
  arc: {chainId: 5042, order: 'arc', name: 'Arc', native: 'usdc', usdc: '0x3600000000000000000000000000000000000000', twoStep: true,
    rpcs: ['https://rpc.mainnet.arc.io', 'https://arc-rpc.publicnode.com', 'https://arc.drpc.org'],
    depositoryCodehash: '0xabe152a7865cfefc982178579bab758b25100d752497655aa84ed01af7f93d5c',
    // read 12-02: Arc's native balance (18 decimals) and its USDC token (6) are one balance, so gas comes out of the USDC
    gasNote: 'Gas on Arc is paid in USDC from the same balance: keep a little more USDC than the amount for the two transactions.',
    nativeNote: 'on Arc, USDC is also the gas coin; this route spends it through its token contract'},
};
const ORIGIN_OF_CHAIN = new Map(Object.values(EVM_ORIGINS).map(o => [o.chainId, o]));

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
  'ethereum:usdc': {chainId: 1, currency: EVM_ORIGINS.ethereum.usdc, asset: 'USDC on Ethereum', parse: v => parseUSDC(v), arg: 'usdc'},
  'ethereum:eth': {chainId: 1, currency: ZERO, asset: 'ETH on Ethereum', parse: v => parseUnits(v, 18, {min: 5n * 10n ** 14n, max: 2n * 10n ** 18n, name: 'eth'}), arg: 'eth'},
  'arbitrum:usdc': {chainId: 42161, currency: EVM_ORIGINS.arbitrum.usdc, asset: 'USDC on Arbitrum', parse: v => parseUSDC(v), arg: 'usdc'},
  'arbitrum:eth': {chainId: 42161, currency: ZERO, asset: 'ETH on Arbitrum', parse: v => parseUnits(v, 18, {min: 5n * 10n ** 14n, max: 2n * 10n ** 18n, name: 'eth'}), arg: 'eth'},
  'bnb:bnb': {chainId: 56, currency: ZERO, asset: 'BNB on BNB Chain', parse: v => parseUnits(v, 18, {min: 2n * 10n ** 15n, max: 5n * 10n ** 18n, name: 'bnb'}), arg: 'bnb'},
  'solana:usdc': {chainId: RELAY.solChainId, currency: SOL_USDC, asset: 'USDC on Solana', parse: v => parseUSDC(v), arg: 'usdc'},
  'solana:sol': {chainId: RELAY.solChainId, currency: SOL_NATIVE, asset: 'SOL', parse: v => parseUnits(v, 9, {min: 5_000_000n, max: 30_000_000_000n, name: 'sol'}), arg: 'sol'},
};

// The 3.3% is read live: the creator tax on every $JAZZ trade, from $JAZZ's Pons record (record[8], in bps).
export async function creatorTaxBps(rpc) {
  const r = await rpc('eth_call', [{to: FACTORY, data: '0x3cf28b5a' + JAZZ.slice(2).padStart(64, '0')}, 'latest']);
  const w = i => (r || '').slice(2 + 64 * i, 2 + 64 * (i + 1));
  if (low('0x' + w(0).slice(24)) !== JAZZ) throw new Error('the $JAZZ launch record did not answer');
  return Number(BigInt('0x' + w(8)));
}

// The creator tax, read live and named on every plan (one step or two); a failed read says so.
export async function creatorTaxNote(rhRpc) {
  let tax = null; if (rhRpc) tax = await creatorTaxBps(rhRpc).catch(() => null);
  return {creatorTaxBps: tax, creatorTax: `${tax != null ? `${tax / 100}% creator tax on every $JAZZ trade (read live from $JAZZ's launch record)` : 'The $JAZZ creator tax on every trade (3.3% at launch; the live read failed)'}: Relay's solver pays it when it buys on the $JAZZ pool, so it is already inside the expected and minimum amounts. Where it goes: jazz_fees.`};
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
  const origin = pay.chainId === RELAY.solChainId ? 'solana' : ORIGIN_OF_CHAIN.get(pay.chainId)?.order;
  if (!origin) refuse('an origin chain this route does not know');
  const {orderId, requestId, deadline} = checkOrder(q, {origin, currency: pay.currency, amount, trader, recipient, token: JAZZ, minimum: cout.minimumAmount, expected: cout.amount, slip, now});
  const imp = checkImpact(d);
  return {d, cin, cout, imp, orderId, requestId, deadline};
}

// base + usdc: one EIP-3009 ReceiveWithAuthorization for exactly the amount, to Relay's approval proxy.
function checkPermit(step, {trader, amount, now, requestId, o = EVM_ORIGINS.base}) {
  if (step.kind !== 'signature' || (step.items || []).length !== 1) throw notOneStep('Relay answered this USDC route without a single signature right now');
  const it = step.items[0], sign = it.data?.sign, post = it.data?.post;
  if (sign?.signatureKind !== 'eip712') refuse('the signature is not EIP-712 typed data');
  const dom = sign.domain || {};
  if (!o.usdc || dom.name !== 'USD Coin' || String(dom.version) !== '2' || Number(dom.chainId) !== o.chainId || low(dom.verifyingContract) !== o.usdc) refuse(`the typed data is not for USDC on ${o.name}`);
  if (Object.keys(dom).sort().join() !== 'chainId,name,verifyingContract,version') refuse(`the typed data domain has fields USDC on ${o.name} does not use`);
  // If Relay sends a domain type, it must be the standard one USDC's DOMAIN_SEPARATOR is built from.
  if (sign.types?.EIP712Domain && JSON.stringify(sign.types.EIP712Domain) !== JSON.stringify(DOMAIN_TYPE)) refuse('the typed data domain type is not the standard one');
  if (sign.primaryType !== 'ReceiveWithAuthorization') refuse('the signature is not a ReceiveWithAuthorization');
  const types = sign.types?.ReceiveWithAuthorization || [];
  if (types.length !== RECEIVE_TYPES.length || types.some((t, i) => t.name !== RECEIVE_TYPES[i][0] || t.type !== RECEIVE_TYPES[i][1])) refuse('the authorization fields are not the standard EIP-3009 ones');
  if (Object.keys(sign.types).some(k => k !== 'ReceiveWithAuthorization' && k !== 'EIP712Domain')) refuse('the typed data carries extra types');
  const v = sign.value || {};
  if (low(v.from) !== trader) refuse('the authorization is not from the trader');
  if (!RELAY.baseApprovalProxies.has(low(v.to))) refuse(`the authorization pays an address that is not one of Relay's published approval proxies (the same on ${o.name} as on Base, GET /chains 12-01)`);
  if (String(v.value) !== amount.toString()) refuse('the authorization is not for exactly this amount');
  if (!/^0x[0-9a-fA-F]{64}$/.test(v.nonce || '')) refuse('the authorization nonce is not 32 bytes');
  const after = Number(v.validAfter), before = Number(v.validBefore), t = Math.floor(now / 1000);
  if (!(after <= t) || !(before > t) || before - t > 3600) refuse('the authorization window is not open now and short (at most 1 hour)');
  if (post?.method !== 'POST' || post?.endpoint !== '/execute/permits' || post?.body?.kind !== 'eip3009' || !/^0x[0-9a-fA-F]{64}$/.test(post?.body?.requestId || '')) refuse('the submit step is not Relay\'s permit endpoint');
  if (low(post.body.requestId) !== requestId) refuse('the submit step is for a different request than the one quoted');
  const status = `${RELAY_API}/intents/status?requestId=${requestId}`;
  return {kind: 'signature', chainId: o.chainId,
    // The full eth_signTypedData_v4 payload: the standard domain type included (Relay omits it; wallets need it), and
    // the domain exactly as USDC on Base defines it (checked against its DOMAIN_SEPARATOR, 2026-11-28).
    sign: {domain: {name: dom.name, version: String(dom.version), chainId: o.chainId, verifyingContract: o.usdc},
      types: {EIP712Domain: DOMAIN_TYPE, ReceiveWithAuthorization: sign.types.ReceiveWithAuthorization}, primaryType: sign.primaryType, message: v},
    submit: {method: 'POST', url: `${RELAY_API}${post.endpoint}?signature=<your 0x signature>`, body: post.body,
      how: 'Sign the typed data with the trader wallet (eth_signTypedData_v4), then POST the body to this URL with your signature as the signature query parameter. Your own agent sends it; New Jazz City does not.'},
    status, expiresAt: new Date(before * 1000).toISOString(),
    checks: [`typed data is USDC on ${o.name} (USD Coin v2, chain ${o.chainId})`, 'ReceiveWithAuthorization (only the named recipient contract can use it)', 'from the trader',
      `pays ${low(v.to)}, one of Relay's published approval proxies`, 'exactly the amount', `valid until ${new Date(before * 1000).toISOString()}`, 'submit endpoint is Relay\'s /execute/permits, for the quoted request']};
}

// base + eth: one deposit transaction to Relay's Base depository, from the trader, for exactly the amount.
function checkEthDeposit(step, {trader, amount, orderId, o = EVM_ORIGINS.base}) {
  if (step.kind !== 'transaction' || (step.items || []).length !== 1) refuse('the one-step quote is not a single transaction');
  const t = step.items[0].data || {};
  if (Number(t.chainId) !== o.chainId || low(t.from) !== trader) refuse(`the transaction is not on ${o.name} from the trader`);
  if (low(t.to) !== RELAY.baseDepository) refuse(`the deposit goes to an address that is not Relay's published depository on ${o.name}`);
  if (String(t.value) !== amount.toString()) refuse('the deposit is not for exactly this amount');
  const data = String(t.data || '');
  if (!data.startsWith(ETH_DEPOSIT_SELECTOR) || data.length !== 10 + 128) refuse('the deposit calldata is not Relay\'s deposit(depositor, id)');
  if (low('0x' + data.slice(34, 74)) !== trader) refuse('the deposit names a different depositor');
  if (low('0x' + data.slice(74, 138)) !== orderId) refuse('the deposit is for a different order than the one quoted');
  return {kind: 'transaction', chainId: o.chainId, transaction: {chainId: o.chainId, from: trader, to: low(t.to), data, value: String(t.value)},
    checks: [`on ${o.name} from the trader`, `to Relay's published depository on ${o.name} (address and code checked)`, 'value is exactly the amount', 'calldata is deposit(trader, the quoted order id)']};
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

// shell's pin 1 (12-01): the depository is Relay's on this chain by address (Relay's own GET /chains, now) AND by code
// (keccak of its code on that chain equals the hash pinned in EVM_ORIGINS). Either mismatch refuses; a read that fails refuses.
export async function checkDepository(o, {fetcher = globalThis.fetch, rpc}) {
  const r = await fetcher(RELAY_API + '/chains', {signal: AbortSignal.timeout(15000)}).catch(() => null), j = r?.ok ? await r.json().catch(() => null) : null;
  const c = (j?.chains || []).find(x => Number(x.id) === o.chainId);
  if (!c) refuse(`could not read Relay's published contracts for ${o.name} right now`);
  if (low(c.protocol?.v2?.depository) !== RELAY.baseDepository) refuse(`Relay's published depository on ${o.name} is not the pinned one`);
  const code = await rpc('eth_getCode', [RELAY.baseDepository, 'latest']).catch(() => null);
  if (typeof code !== 'string' || code.length < 4) refuse(`could not read the depository's code on ${o.name}`);
  const h = '0x' + bytesToHex(keccak_256(hexToBytes(code.slice(2))));
  if (h !== o.depositoryCodehash) refuse(`the depository's code on ${o.name} is not the pinned code`);
  return {address: RELAY.baseDepository, codehash: h};
}

// Elysium and Arc (Airport slice 2, 12-02): USDC in two transactions, an exact approval to Relay's depository and then its
// deposit for the quoted order. base-buy.mjs checks every step (the same checks as Base's two-step path); here the wallet
// type is checked first (a contract wallet names its Robinhood Chain recipient), and the depository by address against
// Relay's published list and by its code on that chain (shell's pin 1), before the plan is returned.
export async function jazzTwoStepFrom(args = {}, {fetcher = globalThis.fetch, clock = () => Date.now(), rpc} = {}) {
  const o = EVM_ORIGINS[String(args.from || '')];
  if (!o?.twoStep) throw new Error('from must be "elysium" or "arc" for this route');
  const given = ['usdc', 'eth', 'sol', 'usdg', 'bnb', 'hype'].filter(k => args[k] != null);
  if (given.length !== 1 || given[0] !== 'usdc') throw new Error(`from ${o.name}, pay usdc (USDC on ${o.name}, the token ${o.usdc}): ${o.nativeNote}`);
  const trader = low(args.trader);
  if (!isAddr(trader)) throw new Error(`trader (the ${o.name} wallet that will sign) is required`);
  if (!rpc) throw new Error(`no ${o.name} node configured`);
  await baseWalletCheck({trader, recipient: args.recipient, payKey: 'eth', o}, rpc);
  const depository = await checkDepository(o, {fetcher, rpc});
  const {from, ...rest} = args;
  const plan = await jazzBuyTwoStep(rest, {fetcher, clock, o: {chainId: o.chainId, order: o.order, name: o.name, usdc: o.usdc, note: o.gasNote}});
  if (low(plan.transactions.at(-1)?.to) !== depository.address) refuse('the deposit is not the checked depository');
  return {...plan, depository};
}

// Base ETH deposit, simulated with eth_call and a balance override (nothing is sent; no wallet of ours is used).
async function simulateEth(tx, baseRpc) {
  if (!baseRpc) return {ran: false, why: 'no origin-chain RPC here'};
  const balance = '0x' + (BigInt(tx.value) + 10n ** 16n).toString(16);
  try { await baseRpc('eth_call', [{from: tx.from, to: tx.to, data: tx.data, value: '0x' + BigInt(tx.value).toString(16)}, 'latest', {[tx.from]: {balance}}]); return {ran: true, ok: true, how: 'eth_call on the origin chain with the trader\'s balance overridden'}; }
  catch (e) { return {ran: true, ok: false, error: String(e.message || e).slice(0, 160)}; }
}

// A Base smart wallet's address may not exist (or be controlled) on Robinhood Chain, and it may not sign EIP-3009; an
// EIP-7702 delegated EOA (code 0xef0100…) is still an EOA. Used by the one-step and the two-step (steps 2) Base paths.
export async function baseWalletCheck({trader, recipient, payKey = 'usdc', o = EVM_ORIGINS.base}, baseRpc) {
  const code = await baseRpc('eth_getCode', [trader, 'latest']).catch(() => null);
  if (typeof code !== 'string' && !recipient) throw new Error(`could not check your ${o.name} wallet type right now: pass recipient, your 0x wallet on Robinhood Chain, or ask again`);
  const contract = typeof code === 'string' && code !== '0x' && !/^0xef0100[0-9a-fA-F]{40}$/.test(code);
  if (contract && !recipient) throw new Error(`your ${o.name} wallet is a contract: pass recipient, your 0x wallet on Robinhood Chain, explicitly`);
  if (contract && payKey === 'usdc') throw notOneStep(o.chainId === 8453 ? 'your Base wallet is a contract, which may not sign a USDC authorization: pay eth, or ask for steps 2 (approve + deposit)' : `your ${o.name} wallet is a contract, which may not sign a USDC authorization: pay ${o.native} instead`);
  return {contract};
}

export async function jazzFromAnywhere(args = {}, {fetcher = globalThis.fetch, baseRpc = null, rhRpc = null, clock = () => Date.now()} = {}) {
  const from = String(args.from || ''), payKey = String(args.pay || (args.eth != null ? 'eth' : args.sol != null ? 'sol' : 'usdc')).toLowerCase();
  const payKey2 = args.bnb != null ? 'bnb' : payKey, pay = PAY[`${from}:${payKey2}`], o = EVM_ORIGINS[from] || null;
  if (!pay) throw new Error(from === 'bnb' && payKey2 === 'usdc' ? 'from bnb, pay bnb: USDC on BNB Chain has no one-step authorization (it needs an approval and a second signature), so the one-step route is BNB only' : 'from must be "base", "ethereum" or "arbitrum" (pay usdc or eth), "bnb" (pay bnb) or "solana" (pay usdc or sol)');
  const traderRaw = String(args.trader || '').trim(), trader = from === 'solana' ? traderRaw : low(traderRaw);
  if (from === 'solana' ? !isSol(trader) : !isAddr(trader)) throw new Error(from === 'solana' ? 'trader (your Solana wallet, base58) is required' : `trader (the ${o.name} wallet that will sign) is required`);
  let recipient = low(args.recipient || (o ? trader : ''));
  if (!isAddr(recipient)) throw new Error(from === 'solana' ? 'recipient (your 0x wallet on Robinhood Chain, where $JAZZ arrives) is required' : 'recipient must be a 0x address');
  if (/^0x0{40}$/.test(recipient)) throw new Error('recipient cannot be the zero address: pass your own 0x wallet on Robinhood Chain');
  const given = ['usdc', 'eth', 'sol', 'usdg', 'bnb'].filter(k => args[k] != null);
  if (given.length !== 1 || given[0] !== pay.arg) throw new Error(`pass exactly one amount: ${pay.arg} (what you spend ${from === 'solana' ? 'on Solana' : 'on ' + o.name})`);
  const amount = pay.parse(args[pay.arg]);
  if (o && baseRpc) await baseWalletCheck({trader, recipient: args.recipient, payKey: payKey2 === 'usdc' ? 'usdc' : 'eth', o}, baseRpc);
  const slip = args.slippageBps == null ? 200 : Number(args.slippageBps);
  if (!Number.isInteger(slip) || slip < 10 || slip > 500) throw new Error('slippageBps must be 10-500');
  const body = {user: trader, recipient, originChainId: pay.chainId, destinationChainId: 4663, originCurrency: pay.currency, destinationCurrency: JAZZ,
    amount: amount.toString(), tradeType: 'EXACT_INPUT', slippageTolerance: String(slip), ...(o && payKey2 === 'usdc' ? {usePermit: true} : {})};
  const r = await fetcher(RELAY_API + '/quote', {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(15000), body: JSON.stringify(body)});
  const q = await r.json().catch(() => null);
  if (!r.ok) throw new Error('Relay did not quote this route right now: ' + String(q?.message || r.status).slice(0, 160));
  if (q?.steps?.length !== 1) throw notOneStep(`Relay returned ${q?.steps?.length ?? 0} steps for this route right now, not one`);
  const now = clock(), step = q.steps[0];
  const {d, cin, cout, imp, orderId, requestId, deadline} = checkCommon(q, {pay, amount, recipient, trader, slip, now});
  const one = from === 'solana' ? await checkSolDeposit(step, {trader, amount, payKey, orderId}) : payKey2 !== 'usdc' ? checkEthDeposit(step, {trader, amount, orderId, o}) : checkPermit(step, {trader, amount, now, requestId, o});
  // shell's pin 1: the depository a native deposit goes to is Relay's by address (GET /chains, now) and by code (pinned hash)
  const depository = one.kind === 'transaction' && o ? await checkDepository(o, {fetcher, rpc: baseRpc}) : null;
  const simulation = one.kind === 'transaction' ? await simulateEth(one.transaction, baseRpc)
    : {ran: false, why: one.kind === 'signature' ? 'Relay submits the authorization after you sign; nothing to simulate before it' : 'Solana simulation needs a funded account and a fresh blockhash: your wallet simulates before it signs'};
  const {creatorTaxBps: tax, creatorTax: taxText} = await creatorTaxNote(rhRpc);
  const usd = k => q.fees?.[k]?.amountUsd ?? null;
  return {schema: 'njc-jazz-anywhere-plan/v1', route: 'relay', from, pay: payKey2, oneStep: true, stepCount: 1, ...(depository ? {depository} : {}),
    spend: {asset: pay.asset, chainId: pay.chainId, amount: amount.toString(), formatted: cin.amountFormatted},
    receive: {asset: '$JAZZ', chainId: 4663, token: JAZZ, recipient, expected: cout.amount, expectedFormatted: cout.amountFormatted, minimum: cout.minimumAmount},
    fees: {relayerUsd: usd('relayer'), gasUsd: usd('gas'), appUsd: usd('app') ?? '0', creatorTaxBps: tax, creatorTax: taxText},
    ...imp,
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
