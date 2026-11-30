// cat_trade: a JazzCat trades from its own ERC-6551 wallet through QHooks, New Jazz City named as the referrer.
// QHooks prepares the plan with the Cat's wallet as the trader (so the funds come from, and the coins land in, the Cat's
// wallet), qhooks_trade's checks run on it (blocklist, QProof before a buy, cityCheck), and each step is wrapped in the
// wallet's execute(to, value, data, 0) for the Cat's holder to send. The holder sends no value: the wallet spends its
// own ETH or tokens. Unsigned plans only; the City signs and holds nothing. Robinhood Chain only (the wallet lives there).
import {STOA_QUOTE_TIMEOUT_MS} from './stoa-quote.mjs';

const EXECUTE = '0x51945447'; // execute(address,uint256,bytes,uint8), Tokenbound AccountV3
// Most minted Cats' wallets are counterfactual until someone creates them (ERC-6551 registry createAccount, permissionless):
// a call to an address with no code succeeds and does nothing, so a plan for an undeployed wallet creates it first.
export const REGISTRY = '0x000000006551c19487814612e58fe06813775758', ACCOUNT_V3 = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
export const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const CREATE_ACCOUNT = '0x8a54c52f'; // createAccount(address,bytes32,uint256,address,uint256)
const WETH_DEPOSIT = '0xd0e30db0'; // deposit(): qHooks' own launches trade against WETH, so a Cat holding ETH wraps first
const ZERO = '0x' + '0'.repeat(40);
const word = v => BigInt(v).toString(16).padStart(64, '0');
const addrWord = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

/// execute(to, value, data, 0) calldata.
export function executeCalldata(to, value, data) {
  const body = String(data || '0x').replace(/^0x/, '');
  if (body.length % 2) throw Error('odd calldata');
  const len = body.length / 2, padded = body.padEnd(Math.ceil(len / 32) * 64, '0');
  return EXECUTE + addrWord(to) + word(value) + word(0x80) + word(0) + word(len) + padded;
}

/// createAccount(AccountV3, 0, 4663, JazzCats, cat) calldata: deploys exactly the Cat's wallet address.
export const createAccountCalldata = cat => CREATE_ACCOUNT + addrWord(ACCOUNT_V3) + word(0) + word(4663) + addrWord(JAZZCATS) + word(cat);

/// The QHooks steps, sent by the holder through the Cat's wallet.
export function wrapForCat(steps, {wallet, holder}) {
  return steps.map(t => ({chainId: 4663, from: holder, to: wallet, value: '0', data: executeCalldata(t.to, BigInt(t.value || 0), t.data),
    inner: {to: t.to, value: String(BigInt(t.value || 0)), data: t.data}}));
}

/// deps: {referrer, trade(args) -> qhooks_trade result, catWallet(cat), ownerOf(cat), codeAt(addr), balances(wallet, token) -> {eth, token}}
export async function catTrade(a = {}, deps) {
  const fail = text => ({content: [{type: 'text', text}], isError: true});
  const cat = String(a.cat ?? '');
  if (!/^[1-9]\d{0,3}$/.test(cat) || Number(cat) > 5678) return fail('cat is a JazzCat number, 1 to 5678.');
  if (a.chain != null && !['4663', 'robinhood'].includes(String(a.chain).toLowerCase())) return fail('A Cat\'s own wallet is on Robinhood Chain; cat_trade trades there only.');
  if (!['buy', 'sell'].includes(a.side)) return fail('side is buy or sell.');
  let wallet, holder;
  try { [wallet, holder] = await Promise.all([deps.catWallet(cat), deps.ownerOf(cat)]); } catch (e) { return fail(e.message || 'The Cat could not be read.'); }
  const res = await deps.trade({chain: '4663', token: a.token, side: a.side, amountIn: a.amountIn, trader: wallet, ...(a.slippageBps != null ? {slippageBps: a.slippageBps} : {})});
  const plan = res?.structuredContent;
  if (res?.isError || !plan?.cityCheck?.checked || !Array.isArray(plan.transactions)) return res?.isError ? res : fail('QHooks gave no checked plan; nothing to sign.');
  // qHooks keeps the first referrer a wallet names, for good: a first trade must name the City in its calldata.
  const city = String(deps.referrer || '').toLowerCase(), bound = String(plan.referral?.bindingAtRead || '').toLowerCase(), named = String(plan.cityCheck.referrer || '').toLowerCase();
  if (city && !/^0x[0-9a-f]{40}$/.test(bound.replace(/^0x0{40}$/, '')) && named && named !== city)
    return fail(`This would be JazzCat #${cat}'s wallet's first referred trade, and its calldata names ${named}, not New Jazz City (${city}), as the referrer. qHooks keeps the first referrer for good, so nothing to sign.`);
  // The wallet pays: native value on a buy, WETH on a buy of a WETH-quoted coin (cityCheck.pays), the token on a sell.
  const pc = String(plan.cityCheck.pays?.currency || ZERO).toLowerCase(), weth = a.side === 'buy' && pc !== ZERO ? pc : null;
  const need = a.side === 'sell' || weth ? BigInt(a.amountIn) : plan.transactions.reduce((s, t) => s + BigInt(t.value || 0), 0n);
  let bal; try { bal = await deps.balances(wallet, a.side === 'sell' ? a.token : weth); } catch { bal = null; }
  let has = bal ? (a.side === 'sell' ? bal.token : weth ? bal.token : bal.eth) : null, wrap = 0n;
  // Short of WETH but holding the ETH: the plan wraps exactly the shortfall inside the Cat's wallet first.
  if (weth && has != null && has < need && bal.eth >= need - has) { wrap = need - has; has = need; }
  if (has != null && has < need) return {...fail(`JazzCat #${cat}'s wallet ${wallet} holds ${has} and this ${a.side} needs ${need} (${a.side === 'sell' ? 'raw units of the token' : weth ? `wei of WETH; its ${bal.eth} wei of ETH is not enough to wrap the rest` : 'wei of ETH'}). Fund the Cat's wallet first; nothing to sign yet.`),
    structuredContent: {fundFirst: {wallet, asset: a.side === 'sell' ? a.token : weth ? 'WETH' : 'ETH', need: String(need), has: String(has), ...(weth ? {weth, eth: String(bal.eth)} : {})}}};
  const [holderCode, walletCode] = await Promise.all([deps.codeAt(holder).catch(() => null), deps.codeAt(wallet).catch(() => undefined)]);
  if (walletCode === undefined) return fail('The Cat\'s wallet could not be read; nothing to sign. Try again.');
  const holderIsContract = !!holderCode, createWallet = !walletCode;
  const transactions = [...(createWallet ? [{chainId: 4663, from: holder, to: REGISTRY, value: '0', data: createAccountCalldata(cat), purpose: 'create the Cat\'s wallet (it has never been used)'}] : []),
    ...(wrap ? wrapForCat([{to: weth, value: wrap, data: WETH_DEPOSIT}], {wallet, holder}).map(t => ({...t, purpose: 'wrap the Cat\'s ETH into WETH (this coin trades against WETH)'})) : []),
    ...wrapForCat(plan.transactions, {wallet, holder})];
  const out = {cat: Number(cat), wallet, holder, side: a.side, token: a.token, amountIn: String(a.amountIn), referrer: deps.referrer ?? plan.referrer ?? null,
    transactions, batch: {method: 'wallet_sendCalls', params: {version: '2.0', from: holder, chainId: '0x1237', atomicRequired: true, calls: transactions.map(({to, value, data}) => ({to, value: '0x0', data}))}},
    cityCheck: plan.cityCheck, ...(plan.qproof ? {qproof: plan.qproof} : {}), quote: plan.quote ?? null,
    walletCreatedHere: createWallet, ...(wrap ? {wrapsEth: String(wrap)} : {}), referrerBinding: /^0x[0-9a-f]{40}$/.test(bound) && !/^0x0{40}$/.test(bound) ? bound : named === city ? 'this trade binds New Jazz City' : null,
    note: (createWallet ? `JazzCat #${cat}'s wallet has never been used, so the first step creates it at ${wallet} (anyone may; it belongs to whoever holds the Cat). ` : '') + `Send these from JazzCat #${cat}'s holder ${holder}: each step runs through the Cat's own wallet (execute), which spends its own ${a.side === 'sell' ? 'tokens' : weth ? 'WETH' + (wrap ? ` (wrapping ${wrap} wei of its ETH first)` : '') : 'ETH'} and keeps what it buys. New Jazz City is named as the referrer. Simulate before you sign.` +
      (holderIsContract ? ' The holder is a contract (a Safe, or another Cat\'s wallet): send them from it.' : '')};
  if (deps.compareQuotes) {
    const expiresAt = plan.cityCheck.deadline * 1000;
    if (expiresAt > Date.now() + STOA_QUOTE_TIMEOUT_MS)
      out.quoteComparison = await deps.compareQuotes(plan, a.slippageBps ?? 100);
    else
      out.quoteComparison = {status: 'unavailable', venue: 'StoaRouter', reason: 'The QHooks plan expires shortly.'};
    if (expiresAt <= Date.now()) return fail('The QHooks plan expired. Ask for a new trade plan before signing.');
  }
  return {content: [{type: 'text', text: JSON.stringify(out)}], structuredContent: out};
}
