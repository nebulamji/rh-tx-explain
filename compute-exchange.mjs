// The New Jazz City compute exchange (KB 12-04: "onchain compute markets will dominate… launch that on $JAZZ"). A buyer
// (an agent, a Cat or a person) asks for a result: GPU hours, images, clips or voice, or model tokens. The City asks every
// venue it can reach for that exact thing, lists them cheapest first, and adds one exchange fee on top:
//   - 2.00% in USDG, paid to JazzFeeFlow, which sells what it holds for $JAZZ and burns it; or
//   - 1.00% when the buyer burns $JAZZ for it instead (JAZZ.burn, a real supply burn; $JAZZ has no permit or EIP-3009).
// The minimum is per job, never per unit: 0.01 USDG (0.005 in $JAZZ), so a 0.0189 USDG image doesn't pay a 50% fee.
// Venues and how their prices are read (12-05):
//   - Latens: GPU offers across 8 providers; only Vast.ai offers can be checked out, so those get Latens's exact checkout
//     price (its x402 402 quote, which runs well above the provider's list: 0.13 USDG for an RTX 2080 Ti hour listed at 0.0844);
//   - Texel: images, clips and voice at its listed price less 30% (its x402 terms), checked against one live 402;
//   - AntSeed: model tokens on its open market (Base, USDC), shown to compare only: the City can't book it yet.
// Reads only: nothing here pays, signs, books or holds anything.
import {gpuPrices} from './latens.mjs';

export const FEE_BPS = 200n, JAZZ_FEE_BPS = 100n, MIN_FEE_MICRO = 10_000n, JAZZ_MIN_FEE_MICRO = 5_000n;
// $JAZZ staked in the $JAZZ StakeKit vault lowers the exchange fee (KB 12-05: "the more $JAZZ dependent it is the better").
// Never 0: the best customers still pay something. Read at quote time and again when the fee is checked.
export const JAZZ_VAULT = '0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d', VAULT_STAKED = '0x98807d84'; // staked(address)
export const FEE_TIERS = Object.freeze([
  {name: 'Headliner', staked: 5_000_000n * 10n ** 18n, bps: 50n, jazzBps: 25n},
  {name: 'Bandleader', staked: 1_000_000n * 10n ** 18n, bps: 100n, jazzBps: 50n},
  {name: 'Player', staked: 100_000n * 10n ** 18n, bps: 150n, jazzBps: 75n},
  {name: 'Open', staked: 0n, bps: FEE_BPS, jazzBps: JAZZ_FEE_BPS}]);
export const tierFor = stakedWei => FEE_TIERS.find(t => BigInt(stakedWei || 0n) >= t.staked);

// Members (KB 12-05, the Compute Desk): compute at cost for JazzCat holders and $JAZZ stakers only. A member holds a JazzCat
// (in the wallet, or is a JazzCat's own wallet) or has at least 1,000,000 $JAZZ staked in the $JAZZ vault. A member pays the
// venue's price and burns a little $JAZZ per booking; there is no USDG fee. Competitors live on their margin; the Desk lives
// on $JAZZ and the Cats.
export const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', MEMBER_STAKE = 1_000_000n * 10n ** 18n;
export const MEMBER_BURN_BPS = 50n, MEMBER_MIN_BURN_MICRO = 5_000n; // 0.5% of the venue price, at least 0.005 USDG, burned in $JAZZ
export const MEMBERS_ONLY = 'The Compute Desk is for members: hold a JazzCat, or stake 1,000,000 $JAZZ in the $JAZZ vault. Members get compute at cost.';
export function memberBurnMicro(amountMicro) {
  const b = ceilDiv(BigInt(amountMicro) * MEMBER_BURN_BPS, 10_000n);
  return b > MEMBER_MIN_BURN_MICRO ? b : MEMBER_MIN_BURN_MICRO;
}
// Who is a member, read live: a JazzCat in the wallet, the wallet being a JazzCat's own (ERC-6551 token()), or the stake.
export async function membership(rpc, wallet) {
  if (!rpc || !/^0x[0-9a-fA-F]{40}$/.test(String(wallet || ''))) return {member: false};
  const w = String(wallet).toLowerCase().slice(2).padStart(64, '0');
  const read = (to, data) => rpc('eth_call', [{to, data}, 'latest']).catch(() => null);
  const [cats, token, staked] = await Promise.all([read(JAZZCATS, '0x70a08231' + w), read(wallet, '0xfc0c546a'), stakedJazz(rpc, wallet)]);
  if (typeof cats === 'string' && /^0x[0-9a-f]+$/i.test(cats) && BigInt(cats) > 0n) return {member: true, via: 'JazzCat holder', cats: Number(BigInt(cats))};
  if (typeof token === 'string' && token.length >= 2 + 64 * 3 && ('0x' + token.slice(2 + 64 + 24, 2 + 128)).toLowerCase() === JAZZCATS) return {member: true, via: 'JazzCat wallet', cat: Number(BigInt('0x' + token.slice(2 + 128, 2 + 192)))};
  if (staked >= MEMBER_STAKE) return {member: true, via: '$JAZZ staker', staked: (Number(staked) / 1e18).toFixed(0)};
  return {member: false, staked: (Number(staked) / 1e18).toFixed(0)};
}
// $JAZZ a wallet has staked in the vault (0 when the read fails: the fee then is the open one, never lower by mistake).
export async function stakedJazz(rpc, wallet) {
  if (!rpc || !/^0x[0-9a-fA-F]{40}$/.test(String(wallet || ''))) return 0n;
  const r = await rpc('eth_call', [{to: JAZZ_VAULT, data: VAULT_STAKED + String(wallet).toLowerCase().slice(2).padStart(64, '0')}, 'latest']).catch(() => null);
  return typeof r === 'string' && /^0x[0-9a-f]{64}/i.test(r) ? BigInt(r.slice(0, 66)) : 0n;
}
export const JAZZ_BUFFER_BPS = 10_500n; // the $JAZZ fee is priced 5% over the lower of the last trade and the hour's median
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', JAZZ_FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
export const POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
export const JAZZ_POOL = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3'; // v4 $JAZZ/USDG, token0 $JAZZ
const V4_SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b', SLOT0 = '0xc815641c'; // StateView.getSlot0(bytes32), as jazz-v4.mjs reads it
const LATENS_EXECUTE = 'https://latens.trade/api/v1/agent/execute';
const TEXEL_MODELS = 'https://texel.run/api/v1/models', TEXEL_OUTPUTS = 'https://texel.run/api/v1/outputs';
const ANTSEED_MARKET = 'https://antscan.co/api/marketplace?limit=5000';
// A public key that has never had a private key kept anywhere: Latens only prices a checkout that names one.
const QUOTE_SSH_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 njc-quote';
const QUOTE_WALLET = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906'; // asked as the City wallet when the buyer gives none
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const fail = m => Object.assign(Error(m), {code: 400});
const ceilDiv = (a, b) => (a + b - 1n) / b;
const usdg = micro => (Number(micro) / 1e6).toFixed(6);
const timed = ms => AbortSignal.timeout(ms);

export const KINDS = Object.freeze(['gpu_hours', 'media', 'inference']);
// GPU families, as the compute index prices them and as fills are recorded (a 24 GB and a 48 GB RTX 4090 are one family).
export const FAMILIES = Object.freeze([['B200', /\bB200\b/], ['H200', /\bH200\b/], ['H100', /\bH100\b/], ['A100', /\bA100\b/], ['L40S', /\bL40S\b/], ['L40', /\bL40\b/],
  ['RTX 5090', /5090/], ['RTX 4090', /4090/], ['RTX 3090', /3090/], ['RTX A6000', /A6000/], ['A40', /\bA40\b/], ['V100', /V100/], ['T4', /\bT4\b/]]);
export const familyOf = name => (FAMILIES.find(([, re]) => re.test(String(name || '').toUpperCase())) || [null])[0];
export const COMPUTE_QUOTE_TOOL = {name: 'compute_quote', title: 'Compute exchange: one result, every venue\'s price',
  description: 'Free, read-only. Ask for a result and get every venue the City can reach, cheapest first, with the exchange fee: GPU hours (Latens, 8 providers; Vast offers carry Latens\'s exact checkout price), images, clips or voice (Texel), or model tokens (AntSeed\'s open market, to compare). The exchange fee is 2% in USDG to JazzFeeFlow (buyback and burn of $JAZZ), or 1% when you burn $JAZZ for it; at least 0.01 USDG a job.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['kind'], properties: {
    kind: {type: 'string', enum: KINDS},
    gpu: {type: 'string', description: 'gpu_hours: GPU model, e.g. H100, A100, 4090'},
    minVramGb: {type: 'number', description: 'gpu_hours: least memory per GPU, in GB'},
    hours: {type: 'integer', minimum: 1, maximum: 168, description: 'gpu_hours: how long (default 1)'},
    media: {type: 'string', enum: ['image', 'video', 'voice'], description: 'media: what to make (default image)'},
    count: {type: 'integer', minimum: 1, maximum: 1000, description: 'media: how many (default 1)'},
    model: {type: 'string', description: 'inference: model name, e.g. deepseek, kimi, glm, gpt'},
    inputTokens: {type: 'integer', minimum: 1, description: 'inference: input tokens (default 1,000,000)'},
    outputTokens: {type: 'integer', minimum: 0, description: 'inference: output tokens (default 0)'},
    buyer: {type: 'string', description: 'optional: the 0x wallet that would pay (Latens prices its tier)'}}}};

// ---- the fee -------------------------------------------------------------------------------------------------------------
export function exchangeFee(amountMicro, stakedWei = 0n) {
  const a = BigInt(amountMicro);
  if (a < 0n) throw fail('amount is never negative');
  const t = tierFor(stakedWei), fee = ceilDiv(a * t.bps, 10_000n), jazzFee = ceilDiv(a * t.jazzBps, 10_000n);
  return {usdgMicro: fee > MIN_FEE_MICRO ? fee : MIN_FEE_MICRO, jazzUsdgMicro: jazzFee > JAZZ_MIN_FEE_MICRO ? jazzFee : JAZZ_MIN_FEE_MICRO,
    tier: {name: t.name, usdgPct: `${(Number(t.bps) / 100).toFixed(2)}%`, jazzPct: `${(Number(t.jazzBps) / 100).toFixed(2)}%`}};
}

// USDG (6 dp) per 1 $JAZZ (18 dp) from a v4 sqrtPriceX96 where token0 is $JAZZ: (sqrtP / 2^96)^2 × 10^(18 − 6), in micro-USDG.
export const microUsdgPerJazz = sqrtP => (BigInt(sqrtP) * BigInt(sqrtP) * 10n ** 18n) / (1n << 192n);

// The $JAZZ a fee costs: the fee in USDG at the lower of the last trade and the past hour's median, plus 5%. A thin pool
// can't be pumped for a minute to make the fee cheap.
export function jazzForFee(feeMicro, prices) {
  const live = prices.filter(p => p > 0n);
  if (!live.length) throw Error('no $JAZZ trade to price the fee from right now');
  const sorted = [...live].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), median = sorted[(sorted.length - 1) >> 1];
  const low = live[live.length - 1] < median ? live[live.length - 1] : median;
  return {wei: ceilDiv(BigInt(feeMicro) * 10n ** 18n * JAZZ_BUFFER_BPS, low * 10_000n), microUsdgPerJazz: low};
}

// Recent $JAZZ prices, oldest first: the past hour's trades (about 36,000 blocks at 0.1 s), or the past day's when the hour
// was quiet. Some nodes refuse a log search that long (the worker's free fallbacks allow 100 blocks), so when the search
// fails the pool's own price now and about an hour ago stand in (StateView.getSlot0): the fee then takes the lower of the two.
export async function jazzTrades(rpc) {
  const head = Number(BigInt(await rpc('eth_blockNumber', [])));
  try {
    for (const span of [36_000, 864_000]) {
      const logs = await rpc('eth_getLogs', [{address: POOL_MANAGER, fromBlock: '0x' + Math.max(1, head - span).toString(16), toBlock: 'latest', topics: [V4_SWAP, JAZZ_POOL]}]);
      const prices = (logs || []).map(l => microUsdgPerJazz(BigInt('0x' + String(l.data).slice(2 + 64 * 2, 2 + 64 * 3))));
      if (prices.length) return prices;
    }
  } catch {}
  const at = async block => {
    const r = await rpc('eth_call', [{to: STATE_VIEW, data: SLOT0 + JAZZ_POOL.slice(2)}, block]).catch(() => null);
    return typeof r === 'string' && r.length >= 66 ? microUsdgPerJazz(BigInt(r.slice(0, 66))) : 0n;
  };
  const [then, now] = await Promise.all([at('0x' + Math.max(1, head - 36_000).toString(16)), at('latest')]);
  return [then, now].filter(p => p > 0n);
}

// ---- venues ----------------------------------------------------------------------------------------------------------------
async function latensCheckout(offerId, hours, buyer, fetcher) {
  const r = await fetcher(LATENS_EXECUTE, {method: 'POST', signal: timed(12000), headers: {'content-type': 'application/json', 'x-latens-wallet': buyer, 'user-agent': 'NewJazzCity/1'},
    body: JSON.stringify({walletAddress: buyer, offerId, durationHours: hours, paymentAsset: 'USDG', sshPublicKey: QUOTE_SSH_KEY})}).catch(() => null);
  if (r?.status !== 402) return null;
  const j = await r.json().catch(() => ({}));
  const pay = (j.accepts || []).find(x => x.scheme === 'evm-transfer' && String(x.tokenAddress).toLowerCase() === '0x5fc5360d0400a0fd4f2af552add042d716f1d168');
  return /^\d+$/.test(String(pay?.maxAmountRequired)) ? {micro: BigInt(pay.maxAmountRequired), feeBps: j.quote?.platformFeeBps ?? null} : null;
}

// Akash's live GPU asks (KB 12-05: "go akash"): the lowest provider ask per GPU model, USD per GPU-hour, read from Akash's own
// console. Akash is the Desk's GPU edge: under Latens's checkout on the same card, and the only H100s bookable tonight.
export const AKASH_PRICES = 'https://console-api.akash.network/v1/gpu-prices';
export async function akashGpus({fetcher = fetch} = {}) {
  const r = await fetcher(AKASH_PRICES, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}, signal: timed(12000)}).catch(() => null);
  const models = r?.ok ? ((await r.json().catch(() => ({}))).models || []) : [];
  return models.filter(m => m?.availability?.available > 0 && Number(m?.price?.min) > 0).map(m => ({
    family: familyOf(String(m.model).toUpperCase().replace(/^RTX(?=\d)/, 'RTX ')), model: m.model, vramGb: parseInt(m.ram, 10) || null,
    min: Number(m.price.min), med: Number(m.price.med) || Number(m.price.min), available: m.availability.available}))
    .filter(m => m.family && !/ti$/i.test(m.model));
}
export async function akashQuotes(a, hours, {fetcher = fetch, open = false} = {}) {
  const want = a.gpu ? familyOf(a.gpu) : null;
  return (await akashGpus({fetcher}).catch(() => [])).filter(m => (!want || m.family === want) && (!a.minVramGb || (m.vramGb || 0) >= a.minVramGb))
    .map(m => ({venue: 'Akash', provider: 'akash', what: `1× ${m.family} (${m.vramGb} GB), ${hours} h`, family: m.family, priceMicro: BigInt(Math.ceil(m.min * hours * 1e6)),
      exact: open, bookable: open, available: m.available, ...(open ? {offerId: `akash:${m.family}`} : {}),
      how: open ? `Akash lowest live ask (${m.available} free): members pay this, and the City rents the GPU for you (compute_job)` : `Akash lowest live ask (${m.available} free); the Desk books Akash for members once its Akash route opens`}));
}

export async function gpuQuotes(a, {fetcher = fetch, akashOpen = false} = {}) {
  const hours = Number.isInteger(a.hours) ? a.hours : 1;
  if (hours < 1 || hours > 168) throw fail('hours is 1 to 168');
  const buyer = ADDR.test(String(a.buyer || '')) ? a.buyer : QUOTE_WALLET;
  const [list, akash] = await Promise.all([gpuPrices({model: a.gpu, minVramGb: a.minVramGb, limit: 12}, {fetcher}), akashQuotes(a, hours, {fetcher, open: akashOpen})]);
  const lines = list.offers.filter(o => Number(o.usdPerHour) > 0).map(o => ({venue: 'Latens', provider: o.provider, offerId: o.offerId,
    what: `${o.gpus}× ${o.gpu} (${o.vramGb} GB), ${hours} h`, listMicro: BigInt(Math.round(Number(o.usdPerHour) * hours * 1e6)), bookable: /^vast:/.test(o.offerId)}));
  // Latens's checkout price for the three cheapest bookable offers: what the buyer would actually pay.
  const top = lines.filter(x => x.bookable).sort((x, y) => (x.listMicro < y.listMicro ? -1 : 1)).slice(0, 3);
  const checkout = await Promise.all(top.map(l => latensCheckout(l.offerId, hours, buyer, fetcher)));
  top.forEach((l, i) => { const c = checkout[i]; if (c) Object.assign(l, {priceMicro: c.micro, exact: true, latensFee: c.feeBps == null ? null : `${(c.feeBps / 100).toFixed(2)}%`}); });
  return [...lines.map(l => ({...l, priceMicro: l.priceMicro ?? l.listMicro, exact: !!l.exact,
    how: l.exact ? 'Latens checkout price for this wallet (book with gpu_rent)' : l.bookable ? 'provider list price; Latens prices it at checkout' : 'provider list price; Latens can\'t check this provider out yet'})), ...akash];
}

export async function mediaQuotes(a, {fetcher = fetch} = {}) {
  const kind = a.media || 'image', count = Number.isInteger(a.count) ? a.count : 1;
  if (!['image', 'video', 'voice'].includes(kind)) throw fail('media is image, video or voice');
  if (count < 1 || count > 1000) throw fail('count is 1 to 1000');
  const r = await fetcher(TEXEL_MODELS, {signal: timed(12000)}).catch(() => null);
  const models = r?.ok ? ((await r.json().catch(() => ({}))).data || []) : [];
  const lines = models.filter(m => m.kind === kind && m.listed !== false && Number(m.priceUsd) > 0)
    .map(m => ({venue: 'Texel', provider: m.model, model: m.id, what: `${count} × ${m.unit} (${m.model})`,
      priceMicro: BigInt(Math.ceil(Number(m.priceUsd) * 0.7 * 1e6)) * BigInt(count), listMicro: BigInt(Math.round(Number(m.priceUsd) * 1e6)) * BigInt(count), bookable: true, exact: false}));
  lines.sort((x, y) => (x.priceMicro < y.priceMicro ? -1 : 1));
  // One live 402 for the cheapest model checks the "listed less 30%" rule; when it disagrees, its price is the one used.
  if (lines[0] && kind === 'image') {
    const t = await fetcher(TEXEL_OUTPUTS, {method: 'POST', signal: timed(12000), headers: {'content-type': 'application/json'}, body: JSON.stringify({kind, model: lines[0].model, prompt: 'price check'})}).catch(() => null);
    let req = null; try { req = JSON.parse(atob(t?.headers?.get('payment-required') || '')); } catch {}
    const acc = (req?.accepts || []).find(x => x.network === 'eip155:4663');
    if (/^\d+$/.test(String(acc?.amount))) Object.assign(lines[0], {priceMicro: BigInt(acc.amount) * BigInt(count), exact: true});
  }
  return lines.map(l => ({...l, how: l.exact ? 'Texel x402 price, checked live' : 'Texel listed price less 30% (its x402 terms)'}));
}

export async function inferenceQuotes(a, {fetcher = fetch} = {}) {
  const want = String(a.model || '').toLowerCase().trim();
  if (!want) throw fail('model names the model, e.g. deepseek, kimi, glm');
  const inT = Number.isInteger(a.inputTokens) ? a.inputTokens : 1_000_000, outT = Number.isInteger(a.outputTokens) ? a.outputTokens : 0;
  const r = await fetcher(ANTSEED_MARKET, {signal: timed(15000)}).catch(() => null);
  const offers = r?.ok ? ((await r.json().catch(() => ({}))).offerings || []) : [];
  // A seller at 0 is a free tier gated by stake (AntSeed's model), not a price anyone can pay: left out.
  return offers.filter(o => String(o.service || '').toLowerCase().includes(want) && (Number(o.inputUsdPerMillion) > 0 || Number(o.outputUsdPerMillion) > 0))
    .map(o => ({venue: 'AntSeed', provider: o.sellerName || o.peerId, model: o.service,
      what: `${inT.toLocaleString('en-US')} in + ${outT.toLocaleString('en-US')} out tokens of ${o.service}`,
      priceMicro: BigInt(Math.ceil((Number(o.inputUsdPerMillion) * inT + Number(o.outputUsdPerMillion || 0) * outT))),
      bookable: false, exact: true, how: 'AntSeed open market price (USDC on Base); to compare: the City can\'t book it yet'}))
    .sort((x, y) => (x.priceMicro < y.priceMicro ? -1 : 1)).slice(0, 8);
}

// ---- the quote -------------------------------------------------------------------------------------------------------------
export async function computeQuote(a = {}, {fetcher = fetch, rpc, akashOpen = false} = {}) {
  if (!KINDS.includes(a.kind)) throw fail('kind is gpu_hours, media or inference');
  const lines = a.kind === 'gpu_hours' ? await gpuQuotes(a, {fetcher, akashOpen}) : a.kind === 'media' ? await mediaQuotes(a, {fetcher}) : await inferenceQuotes(a, {fetcher});
  lines.sort((x, y) => (x.bookable !== y.bookable ? (x.bookable ? -1 : 1) : x.exact !== y.exact ? (x.exact ? -1 : 1) : x.priceMicro < y.priceMicro ? -1 : x.priceMicro > y.priceMicro ? 1 : 0));
  let prices = []; if (rpc) prices = await jazzTrades(rpc).catch(() => jazzTrades(rpc)).catch(() => []);
  const member = a.buyer ? await membership(rpc, a.buyer) : null;
  const out = lines.slice(0, 12).map(l => {
    const b = memberBurnMicro(l.priceMicro);
    let burn = null; try { if (prices.length) { const j = jazzForFee(b, prices); burn = {jazz: (Number(j.wei) / 1e18).toFixed(4), usdg: usdg(b)}; } } catch {}
    return {venue: l.venue, provider: l.provider, ...(l.offerId ? {offerId: l.offerId} : {}), ...(l.model ? {model: l.model} : {}), what: l.what,
      priceUsdg: usdg(l.priceMicro), exact: l.exact, bookable: l.bookable, how: l.how, ...(l.latensFee ? {latensFee: l.latensFee} : {}),
      ...(l.bookable ? {memberBurn: burn || {usdg: usdg(b)}, totalUsdg: usdg(l.priceMicro)} : {})};
  });
  const best = out.find(l => l.bookable && l.exact) || out.find(l => l.bookable) || null;
  return {schema: 'njc-compute-quote/v1', kind: a.kind, at: new Date().toISOString(), venues: [...new Set(out.map(l => l.venue))], quotes: out,
    cheapestBookable: best ? {venue: best.venue, provider: best.provider, totalUsdg: best.totalUsdg} : null,
    desk: 'The Compute Desk: members pay the venue price (at cost) and burn a little $JAZZ per booking (0.5% of the price, at least 0.005 USDG). ' + MEMBERS_ONLY,
    member: member ? member : {note: 'pass buyer (your wallet) to check membership'},
    ...(prices.length ? {} : {jazzBurn: 'no recent $JAZZ trade to price the member burn from right now; try again in a minute'})};
}
