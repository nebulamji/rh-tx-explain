// Airport flights out of Robinhood Chain (laptop 12-03): USDG or ETH on Robinhood Chain to ZEC, NEAR, BTC, SOL and the
// other chains NEAR Intents serves, through its public 1Click API. Reads and unsigned plans only: the City never holds a
// key, never sends, and never takes custody. A quote is free; a live quote returns the one-time deposit address and the
// single transfer the sending wallet signs. Arc (Circle's chain, id 5042) is read directly: native USDC balance.
const ONECLICK = 'https://1click.chaindefuser.com/v0';
const ARC_RPC = 'https://rpc.mainnet.arc.io';
const FROM = Object.freeze({
  USDG: {assetId: 'nep141:hood-0x5fc5360d0400a0fd4f2af552add042d716f1d168.omft.near', token: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6},
  ETH: {assetId: 'nep141:hood.omft.near', token: null, decimals: 18},
});
const ADDR = /^0x[0-9a-fA-F]{40}$/;
// The route fee (KB 12-03: "the NFTs are the agents that do it"): 0.25% of what you send. 80% goes to the JazzCat that runs
// the flight, into its own wallet; 20% goes to JazzFeeFlow, which burns $JAZZ. A Cat flying from its own wallet pays none.
export const FEE_BPS = 25n, CAT_SHARE_BPS = 8000n;
export const JAZZ_FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';

export const AIRPORT_FLY_TOOL = {name: 'airport_fly',
  title: 'Fly out of Robinhood Chain: swap USDG or ETH into ZEC, NEAR, BTC, SOL and more',
  description: 'Free quote. Swap USDG or ETH on Robinhood Chain into a coin on another chain (for example ZEC on Zcash, NEAR on NEAR, BTC on Bitcoin, SOL on Solana), delivered to the address you name, through NEAR Intents. Leave "live" off for a price. With live: true you get a one-time deposit address and the one transfer your wallet (or your Cat\'s wallet) signs; if the swap cannot fill, the coins go back to refundTo on Robinhood Chain. Nothing is sent for you. ZEC goes to a transparent address (t1… or t3…). A JazzCat runs every flight and earns its route fee (0.25%: 80% to the Cat\'s own wallet, 20% burns $JAZZ). Call with list: true to see every coin and chain you can fly to.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    list: {type: 'boolean', description: 'true: list the coins and chains you can fly to'},
    from: {type: 'string', enum: ['USDG', 'ETH'], description: 'what you send on Robinhood Chain (default USDG)'},
    to: {type: 'string', description: 'the coin you want, for example ZEC, NEAR, BTC, SOL, USDC'},
    chain: {type: 'string', description: 'its chain, for example zec, near, btc, sol, base, arb (default: the coin\'s home chain)'},
    amount: {type: 'string', description: 'how much you send, in whole units, for example "25" USDG'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'the JazzCat that runs the flight and earns its route fee (default JazzCat #1)'},
    recipient: {type: 'string', description: 'the address on the destination chain that receives the coin'},
    refundTo: {type: 'string', description: 'the Robinhood Chain wallet that sends and gets any refund (your wallet or your Cat\'s wallet)'},
    live: {type: 'boolean', description: 'true: get the deposit address and the transfer to sign (valid about 1 hour)'}}}};

export const ARC_READ_TOOL = {name: 'arc_balance',
  title: 'Read a wallet on Arc, Circle\'s chain: its USDC',
  description: 'Free. The native USDC balance of an address on Arc (chain id 5042), read from the chain.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['address'], properties: {address: {type: 'string', description: '0x… address'}}}};

const fmt = (atoms, decimals) => { const s = atoms.toString().padStart(decimals + 1, '0'); return (s.slice(0, -decimals) + '.' + s.slice(-decimals)).replace(/\.?0+$/, ''); };
const toAtoms = (amount, decimals) => {
  const s = String(amount ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw Error('amount must be a positive number, for example "25"');
  const [i, f = ''] = s.split('.');
  if (f.length > decimals) throw Error(`amount has more than ${decimals} decimals`);
  const atoms = BigInt(i + f.padEnd(decimals, '0'));
  if (atoms <= 0n) throw Error('amount must be above zero');
  return atoms;
};

export async function flyTokens({fetcher = fetch} = {}) {
  const r = await fetcher(`${ONECLICK}/tokens`, {headers: {accept: 'application/json'}});
  if (!r.ok) throw Error('the flight board did not answer; try again in a minute');
  return r.json();
}

export async function airportFly(a = {}, {fetcher = fetch, now = () => Date.now(), catWallet = null} = {}) {
  const tokens = await flyTokens({fetcher});
  if (a.list) {
    const by = {};
    for (const t of tokens) if (t.blockchain !== 'hood') (by[t.blockchain] ||= []).push(t.symbol);
    return {schema: 'njc-airport-fly-list/v1', from: 'Robinhood Chain: USDG or ETH', destinations: by, note: 'Coins you can fly to, by chain, through NEAR Intents.'};
  }
  const from = FROM[String(a.from || 'USDG').toUpperCase()];
  if (!from) throw Error('from must be USDG or ETH');
  const sym = String(a.to || '').toUpperCase(), chain = a.chain ? String(a.chain).toLowerCase() : null;
  const dest = tokens.filter(t => t.symbol?.toUpperCase() === sym && t.blockchain !== 'hood' && (!chain || t.blockchain === chain))
    .sort((x, y) => (x.blockchain === sym.toLowerCase() ? -1 : 0) - (y.blockchain === sym.toLowerCase() ? -1 : 0))[0];
  if (!dest) throw Error(`${sym || 'that coin'}${chain ? ' on ' + chain : ''} is not on the flight board; call with list: true`);
  if (!ADDR.test(String(a.refundTo || ''))) throw Error('refundTo must be your Robinhood Chain wallet (0x…), the one that sends');
  const recipient = String(a.recipient || '').trim();
  if (!recipient) throw Error(`recipient: the ${sym} address on ${dest.blockchain} that receives it`);
  if (dest.blockchain === 'zec' && !/^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(recipient)) throw Error('ZEC goes to a transparent Zcash address (t1… or t3…)');
  const total = toAtoms(a.amount, from.decimals);
  const cat = Number.isInteger(a.cat) ? a.cat : 1;
  const runner = catWallet ? await catWallet(String(cat)).catch(() => null) : null;
  if (!runner || !ADDR.test(runner)) throw Error(`JazzCat #${cat} has no wallet yet; pick an activated Cat to run the flight`);
  const own = runner.toLowerCase() === String(a.refundTo).toLowerCase();
  const fee = own ? 0n : total * FEE_BPS / 10000n, catFee = fee * CAT_SHARE_BPS / 10000n, burnFee = fee - catFee;
  const atoms = total - fee;
  const live = a.live === true;
  const body = {dry: !live, swapType: 'EXACT_INPUT', slippageTolerance: 100, originAsset: from.assetId, depositType: 'ORIGIN_CHAIN',
    destinationAsset: dest.assetId, amount: atoms.toString(), refundTo: a.refundTo, refundType: 'ORIGIN_CHAIN', recipient,
    recipientType: 'DESTINATION_CHAIN', deadline: new Date(now() + 60 * 60 * 1000).toISOString()};
  const r = await fetcher(`${ONECLICK}/quote`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.quote) throw Error('no route for that flight right now' + (j?.message ? `: ${String(j.message).slice(0, 160)}` : ''));
  const q = j.quote;
  const out = {schema: 'njc-airport-fly/v1', from: `${a.amount} ${String(a.from || 'USDG').toUpperCase()} on Robinhood Chain`,
    to: `${q.amountOutFormatted} ${sym} on ${dest.blockchain}`, minimumOut: q.minAmountOut, recipient, refundTo: a.refundTo,
    seconds: q.timeEstimate, route: 'NEAR Intents', runBy: `JazzCat #${cat}`,
    fee: own ? 'none (the Cat is flying from its own wallet)' : `${fmt(fee, from.decimals)} ${String(a.from || 'USDG').toUpperCase()} (0.25%): ${fmt(catFee, from.decimals)} to JazzCat #${cat}'s wallet, ${fmt(burnFee, from.decimals)} to the City's fee flow, which burns $JAZZ`};
  if (!live) return {...out, next: 'Call again with live: true to get the deposit address and the one transfer to sign.'};
  const dep = q.depositAddress;
  if (!ADDR.test(String(dep || ''))) throw Error('the flight did not return a Robinhood Chain deposit address; nothing to sign');
  const send = (to, amt) => from.token
    ? {chainId: 4663, from: a.refundTo, to: from.token, value: '0', data: '0xa9059cbb' + to.slice(2).toLowerCase().padStart(64, '0') + amt.toString(16).padStart(64, '0')}
    : {chainId: 4663, from: a.refundTo, to, value: '0x' + amt.toString(16), data: '0x'};
  const plan = [send(dep, atoms)];
  if (catFee > 0n) plan.push(send(runner, catFee));
  if (burnFee > 0n) plan.push(send(JAZZ_FEE_FLOW, burnFee));
  return {...out, depositAddress: dep, signBy: q.deadline || body.deadline, plan,
    status: `${ONECLICK}/status?depositAddress=${dep}`,
    note: 'Sign these transfers from refundTo: the flight first, then the route fee. If the swap cannot fill by the deadline, the coins go back to refundTo.'};
}

export async function arcBalance({address} = {}, {fetcher = fetch} = {}) {
  if (!ADDR.test(String(address || ''))) throw Error('address must be 0x… (40 hex)');
  const r = await fetcher(ARC_RPC, {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest']})});
  const j = await r.json().catch(() => null);
  if (!j?.result) throw Error('Arc did not answer; try again in a minute');
  const wei = BigInt(j.result);
  return {schema: 'njc-arc-balance/v1', chain: 'Arc (5042)', address, usdc: (Number(wei / 10n ** 12n) / 1e6).toFixed(6), source: 'eth_getBalance on Arc: native USDC, 18 decimals'};
}
