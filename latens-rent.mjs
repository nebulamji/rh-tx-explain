// Rent a GPU for a JazzCat through Latens (KB 12-03: "ship some shit that makes money"). Latens's pay-per-use flow: ask for
// a GPU, get an exact USDG quote on Robinhood Chain, send that payment, then claim SSH access with the transaction hash.
// The City adds its route fee, the same as the Airport: 0.25% of the payment, 80% to the JazzCat that runs the rental and
// 20% to JazzFeeFlow, which burns $JAZZ. KB 12-03 ("what about $LTNS"): a rental can be paid in $LTNS, Latens's own coin,
// which takes 0.15% off Latens's fee; the route fee is then $LTNS too (JazzFeeFlow sells any coin it holds for $JAZZ to burn). A Cat renting from its own wallet pays no fee. The City checks the fee on chain
// before it claims access for the payer, and never holds a key or the money.
import {FEE_BPS, CAT_SHARE_BPS, JAZZ_FEE_FLOW} from './airport-fly.mjs';

const EXECUTE = 'https://latens.trade/api/v1/agent/execute', RENTALS = 'https://latens.trade/api/v1/agent/rentals/';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', LTNS = '0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9';
export const RENT_ASSETS = Object.freeze({USDG: {token: USDG, decimals: 6, symbol: 'USDG'}, LTNS: {token: LTNS, decimals: 18, symbol: '$LTNS'}});
const assetOf = a => { const x = RENT_ASSETS[String(a.asset || 'USDG').toUpperCase().replace(/^\$/, '')]; if (!x) throw fail('asset is USDG or LTNS'); return x; };
const amountText = (raw, decimals) => { const s = BigInt(raw).toString().padStart(decimals + 1, '0'); return (s.slice(0, -decimals) + '.' + s.slice(-decimals)).replace(/\.?0+$/, ''); };
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ADDR = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/;
const low = a => String(a).toLowerCase();
const fail = m => Object.assign(Error(m), {code: 400});
const send = (from, to, amount, token = USDG) => ({chainId: 4663, from, to: token, value: '0',
  data: '0xa9059cbb' + low(to).slice(2).padStart(64, '0') + BigInt(amount).toString(16).padStart(64, '0')});
export const feeSplit = amount => { const fee = BigInt(amount) * FEE_BPS / 10000n, cat = fee * CAT_SHARE_BPS / 10000n; return {fee, cat, burn: fee - cat}; };

export const GPU_RENT_TOOL = {name: 'gpu_rent', title: 'Rent a GPU for your Cat (Latens, paid in USDG or $LTNS on Robinhood Chain)',
  description: 'Rent a live GPU (from gpu_prices, Vast.ai offers) for your JazzCat\'s work, paid in USDG on Robinhood Chain. action "plan": the exact quote and the transfers to sign (Latens\'s price plus the City route fee: 0.25%, 80% to the Cat that runs it, 20% burns $JAZZ; none when the Cat pays from its own wallet). action "claim": after the transfers land, send the payment and fee transaction hashes to get SSH access. action "status": the rental\'s host, port and state. Nothing is sent for you.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['plan', 'claim', 'status']},
    asset: {type: 'string', enum: ['USDG', 'LTNS'], description: 'pay in USDG (default) or $LTNS, Latens\'s coin: 0.15% off Latens\'s fee'},
    offerId: {type: 'string', description: 'a Vast.ai offer id from gpu_prices, for example vast:dedicated_instance:62621650'},
    hours: {type: 'integer', minimum: 1, maximum: 168},
    sshPublicKey: {type: 'string', description: 'the public SSH key that will log in to the GPU'},
    payer: {type: 'string', description: 'the Robinhood Chain wallet that pays (yours or your Cat\'s)'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'the JazzCat that runs the rental and earns the route fee (default JazzCat #1)'},
    maxSpendUsd: {type: 'number'},
    quoteId: {type: 'string'}, paymentTx: {type: 'string'}, feeTx: {type: 'string'},
    rentalId: {type: 'string'}, token: {type: 'string', description: 'the rental access token from claim'}}}};

function specOf(a) {
  if (!/^vast:[a-z_]+:\d+$/.test(String(a.offerId || ''))) throw fail('offerId is a Vast.ai offer id from gpu_prices (provider vast)');
  if (!Number.isInteger(a.hours) || a.hours < 1 || a.hours > 168) throw fail('hours is 1 to 168');
  if (!/^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,}/.test(String(a.sshPublicKey || ''))) throw fail('sshPublicKey is the public key (ssh-ed25519 …) that will log in');
  if (!ADDR.test(String(a.payer || ''))) throw fail('payer is the Robinhood Chain wallet that pays');
  return {walletAddress: a.payer, offerId: a.offerId, durationHours: a.hours, paymentAsset: a.asset === 'LTNS' ? 'LTNS' : 'USDG', sshPublicKey: a.sshPublicKey,
    ...(Number(a.maxSpendUsd) > 0 ? {maxSpendUsd: Number(a.maxSpendUsd)} : {})};
}

export async function gpuRent(a = {}, {fetcher = fetch, catWallet, rpc} = {}) {
  if (a.action === 'status') {
    if (!/^[\w-]{4,80}$/.test(String(a.rentalId || '')) || !a.token) throw fail('rentalId and token come from claim');
    const r = await fetcher(RENTALS + encodeURIComponent(a.rentalId), {headers: {authorization: `Bearer ${a.token}`, accept: 'application/json'}});
    return {schema: 'njc-gpu-rent/v1', status: await r.json().catch(() => ({error: `Latens answered ${r.status}`}))};
  }
  const coin = assetOf(a), spec = specOf({...a, asset: coin === RENT_ASSETS.LTNS ? 'LTNS' : 'USDG'}), cat = Number.isInteger(a.cat) ? a.cat : 1;
  const runner = catWallet ? await catWallet(String(cat)).catch(() => null) : null;
  if (!ADDR.test(runner || '')) throw fail(`JazzCat #${cat} has no wallet yet; pick an activated Cat to run the rental`);
  const own = low(runner) === low(a.payer);
  if (a.action === 'plan') {
    const r = await fetcher(EXECUTE, {method: 'POST', headers: {'content-type': 'application/json', 'x-latens-wallet': a.payer, 'user-agent': 'NewJazzCity/1'}, body: JSON.stringify(spec)});
    const j = await r.json().catch(() => ({}));
    if (r.status !== 402) throw Error(j?.error?.message || j?.message || `Latens answered ${r.status}; refresh gpu_prices and pick an available Vast.ai offer`);
    const pay = (j.accepts || []).find(x => x.scheme === 'evm-transfer' && low(x.tokenAddress) === coin.token);
    if (!pay || !ADDR.test(pay.recipient) || !/^\d+$/.test(String(pay.maxAmountRequired))) throw Error(`Latens did not quote a ${coin.symbol} transfer`);
    const {fee, cat: catFee, burn} = own ? {fee: 0n, cat: 0n, burn: 0n} : feeSplit(pay.maxAmountRequired);
    const plan = [send(a.payer, pay.recipient, pay.maxAmountRequired, coin.token)];
    if (catFee > 0n) plan.push(send(a.payer, runner, catFee, coin.token));
    if (burn > 0n) plan.push(send(a.payer, JAZZ_FEE_FLOW, burn, coin.token));
    const q = j.quote || {};
    return {schema: 'njc-gpu-rent/v1', runBy: `JazzCat #${cat}`, quoteId: pay.quoteId, expiresAt: pay.expiresAt,
      gpu: `${q.gpuCount || ''}× ${q.gpuModel || ''}`.trim(), region: q.region, hours: q.durationHours, asset: coin.symbol,
      ...(coin === RENT_ASSETS.USDG ? {latensUsdg: pay.amountFormatted, routeFeeUsdg: (Number(fee) / 1e6).toFixed(6)} : {latensAmount: `${pay.amountFormatted} $LTNS`, routeFee: `${amountText(fee, 18)} $LTNS`}),
      ...(q.platformFeeBps != null ? {latensFee: `${(q.platformFeeBps / 100).toFixed(2)}% (level: ${q.holderTier || 'open'})`} : {}), plan,
      next: own ? 'Send the payment from the Cat\'s wallet, then call claim with quoteId and paymentTx.'
        : 'Send the payment first, then the route fee (one or two transfers), then call claim with quoteId, paymentTx and feeTx before the quote expires.'};
  }
  if (a.action === 'claim') {
    if (!a.quoteId || !HASH.test(String(a.paymentTx || ''))) throw fail('quoteId and paymentTx (the payment\'s transaction hash) are required');
    if (!own) {
      if (!HASH.test(String(a.feeTx || ''))) throw fail('feeTx: the transaction that paid the City route fee');
      if (!rpc) throw Error('the City could not check the route fee right now');
      // The fee must be on chain: the same coin from the payer to the Cat's wallet and to JazzFeeFlow, at least the plan's amounts.
      const pay = await rpc('eth_getTransactionReceipt', [a.paymentTx]), feeRc = a.feeTx === a.paymentTx ? pay : await rpc('eth_getTransactionReceipt', [a.feeTx]);
      const paid = (pay?.logs || []).filter(l => low(l.address) === coin.token && l.topics[0] === TRANSFER && low('0x' + l.topics[1].slice(26)) === low(a.payer))
        .reduce((s, l) => s + BigInt(l.data), 0n);
      const toCat = (feeRc?.logs || []).filter(l => low(l.address) === coin.token && l.topics[0] === TRANSFER && low('0x' + l.topics[1].slice(26)) === low(a.payer));
      const got = to => toCat.filter(l => low('0x' + l.topics[2].slice(26)) === low(to)).reduce((s, l) => s + BigInt(l.data), 0n);
      const need = feeSplit(paid);
      if (!(paid > 0n) || got(runner) + got(JAZZ_FEE_FLOW) < need.fee || got(runner) < need.cat) throw fail('the route fee is not on chain yet for that payment; send it and claim again');
    }
    const r = await fetcher(EXECUTE, {method: 'POST', headers: {'content-type': 'application/json', 'x-latens-wallet': a.payer,
      'x-payment': btoa(JSON.stringify({quoteId: a.quoteId, txHash: a.paymentTx})), 'user-agent': 'NewJazzCity/1'}, body: JSON.stringify(spec)});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return {schema: 'njc-gpu-rent/v1', claimed: false, error: j?.error?.message || j?.message || `Latens answered ${r.status}`};
    return {schema: 'njc-gpu-rent/v1', claimed: true, runBy: `JazzCat #${cat}`, rental: j,
      next: 'Keep the rental access token private. Poll with action "status" for the SSH host and port.'};
  }
  throw fail('action is plan, claim or status');
}
