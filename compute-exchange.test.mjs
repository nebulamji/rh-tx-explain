import test from 'node:test';
import assert from 'node:assert/strict';
import {exchangeFee, microUsdgPerJazz, jazzForFee, jazzTrades, gpuQuotes, akashQuotes, akashGpus, mediaQuotes, inferenceQuotes, computeQuote, MIN_FEE_MICRO, JAZZ_MIN_FEE_MICRO} from './compute-exchange.mjs';

const json = (body, status = 200, headers = {}) => ({ok: status < 300, status, json: async () => body, headers: {get: k => headers[k.toLowerCase()] ?? null}});

test('the fee is 2% in USDG or 1% in $JAZZ, rounded up, with a per-job minimum', () => {
  const pick = f => ({usdgMicro: f.usdgMicro, jazzUsdgMicro: f.jazzUsdgMicro});
  assert.deepEqual(pick(exchangeFee(130000n)), {usdgMicro: 10000n, jazzUsdgMicro: 5000n}, '0.13 USDG pays the minimum: 0.01 / 0.005');
  assert.deepEqual(pick(exchangeFee(10_000_000n)), {usdgMicro: 200_000n, jazzUsdgMicro: 100_000n}, '10 USDG pays 0.20 / 0.10');
  assert.equal(exchangeFee(10_000_000n).tier.name, 'Open');
  assert.equal(exchangeFee(1_000_001n).usdgMicro, 20_001n, 'rounded up, never down');
  assert.equal(exchangeFee(0n).usdgMicro, MIN_FEE_MICRO);
  assert.equal(exchangeFee(0n).jazzUsdgMicro, JAZZ_MIN_FEE_MICRO);
  assert.throws(() => exchangeFee(-1n), /negative/);
});

test('$JAZZ price from a v4 sqrtPrice, and the fee priced at the lower of the last trade and the median, plus 5%', () => {
  const sqrtFor100 = (1n << 96n) / 100_000_000n; // raw price 1e-16 USDG-raw per $JAZZ-wei = 100 micro-USDG per $JAZZ
  const p = microUsdgPerJazz(sqrtFor100);
  assert.ok(p >= 99n && p <= 100n, `about 100 micro-USDG per $JAZZ, got ${p}`);
  const a = jazzForFee(10_000n, [40n, 30n, 50n]); // median 40, last 50: the lower is 40
  assert.equal(a.microUsdgPerJazz, 40n);
  assert.equal(a.wei, (10_000n * 10n ** 18n * 10_500n + 40n * 10_000n - 1n) / (40n * 10_000n), '0.01 USDG / 40 micro × 1.05 = 262.5 $JAZZ');
  assert.equal(jazzForFee(10_000n, [40n, 30n, 20n]).microUsdgPerJazz, 20n, 'a last trade under the median prices it');
  assert.throws(() => jazzForFee(10_000n, []), /no \$JAZZ trade/);
});

test('GPU hours: list prices across providers, Latens checkout for the cheapest Vast offers', async () => {
  const offers = {data: [
    {id: 'vast:dedicated_instance:1', gpu_raw_name: 'RTX 4090', gpu_count: 1, vram_per_gpu_gb: 24, hourly_price_usd: 0.30, price_per_gpu_usd: 0.30, provider: 'vast', availability_status: 'available'},
    {id: 'runpod:secure_pod:2', gpu_raw_name: 'RTX 4090', gpu_count: 1, vram_per_gpu_gb: 24, hourly_price_usd: 0.25, price_per_gpu_usd: 0.25, provider: 'runpod', availability_status: 'available'}]};
  const seen = [];
  const fetcher = async (url, o = {}) => {
    seen.push(url);
    if (String(url).includes('/agent/offers')) return json(offers);
    if (String(url).includes('/agent/execute')) return json({accepts: [{scheme: 'evm-transfer', tokenAddress: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', maxAmountRequired: '930000'}], quote: {platformFeeBps: 100}}, 402);
    return json({}, 404);
  };
  const lines = await gpuQuotes({gpu: '4090', hours: 2}, {fetcher});
  const vast = lines.find(l => l.provider === 'vast'), runpod = lines.find(l => l.provider === 'runpod');
  assert.equal(vast.priceMicro, 930_000n); assert.equal(vast.exact, true); assert.equal(vast.latensFee, '1.00%');
  assert.equal(runpod.priceMicro, 500_000n); assert.equal(runpod.bookable, false); assert.equal(runpod.exact, false);
  assert.equal(seen.filter(u => String(u).includes('/agent/execute')).length, 1, 'only bookable offers are priced at checkout');
  await assert.rejects(() => gpuQuotes({hours: 200}, {fetcher}), /hours is 1 to 168/);
});

test('media: Texel listed price less 30%, and a live 402 wins when it disagrees', async () => {
  const models = {data: [{id: 'p-image', kind: 'image', model: 'P-Image', unit: '1 image', priceUsd: 0.005, listed: true},
    {id: 'seedream-4', kind: 'image', model: 'Seedream 4', unit: '1 image', priceUsd: 0.027, listed: true},
    {id: 'wan', kind: 'video', model: 'WAN', unit: '5 s', priceUsd: 0.5, listed: true}]};
  const req = btoa(JSON.stringify({x402Version: 2, accepts: [{network: 'eip155:8453', amount: '9'}, {network: 'eip155:4663', amount: '3600'}]}));
  const fetcher = async url => String(url).endsWith('/models') ? json(models) : json({}, 402, {'payment-required': req});
  const lines = await mediaQuotes({media: 'image', count: 10}, {fetcher});
  assert.equal(lines.length, 2, 'images only');
  assert.equal(lines[0].model, 'p-image'); assert.equal(lines[0].priceMicro, 36_000n, '10 × the live 3,600'); assert.equal(lines[0].exact, true);
  assert.equal(lines[1].priceMicro, 189_000n, '10 × 0.027 × 0.7');
});

test('inference: AntSeed sellers for the model, cheapest first, never bookable', async () => {
  const fetcher = async () => json({offerings: [
    {service: 'deepseek-v4.1-flash', sellerName: 'a', inputUsdPerMillion: 0.061, outputUsdPerMillion: 0.368},
    {service: 'deepseek-v4.1-flash', sellerName: 'b', inputUsdPerMillion: 0.0038, outputUsdPerMillion: 0.4},
    {service: 'kimi-k3', sellerName: 'c', inputUsdPerMillion: 1.59, outputUsdPerMillion: 9.09}]});
  const lines = await inferenceQuotes({model: 'deepseek', inputTokens: 1_000_000, outputTokens: 100_000}, {fetcher});
  assert.equal(lines.length, 2);
  assert.equal(lines[0].provider, 'b'); assert.equal(lines[0].priceMicro, 43_800n, '0.0038 + 0.04 USD');
  assert.equal(lines.every(l => l.bookable === false), true);
  const free = async () => json({offerings: [{service: 'deepseek-free', sellerName: 'f', inputUsdPerMillion: 0, outputUsdPerMillion: 0}]});
  assert.equal((await inferenceQuotes({model: 'deepseek'}, {fetcher: free})).length, 0, 'a free, stake-gated seller is not a price');
  await assert.rejects(() => inferenceQuotes({}, {fetcher}), /model names the model/);
});

test('the quote: bookable and exact first, the fee on every line, the $JAZZ fee from recent trades', async () => {
  const models = {data: [{id: 'p-image', kind: 'image', model: 'P-Image', unit: '1 image', priceUsd: 0.005, listed: true}]};
  const req = btoa(JSON.stringify({x402Version: 2, accepts: [{network: 'eip155:4663', amount: '3500'}]}));
  const fetcher = async url => String(url).endsWith('/models') ? json(models) : json({}, 402, {'payment-required': req});
  const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  const sqrt40 = isqrt(40n * (1n << 192n) / 10n ** 18n); // 40 micro-USDG per $JAZZ
  const word = n => n.toString(16).padStart(64, '0');
  const rpc = async (m) => m === 'eth_blockNumber' ? '0x1000000' : [{data: '0x' + word(1n) + word(2n) + word(sqrt40) + word(0n) + word(0n) + word(0n)}];
  const q = await computeQuote({kind: 'media', media: 'image', count: 1}, {fetcher, rpc});
  assert.equal(q.quotes[0].priceUsdg, '0.003500');
  assert.equal(q.quotes[0].memberBurn.usdg, '0.005000', 'members burn 0.5%, at least 0.005 USDG in $JAZZ');
  assert.ok(Number(q.quotes[0].memberBurn.jazz) > 100, '0.005 USDG at about 40 micro per $JAZZ × 1.05 ≈ 131 $JAZZ');
  assert.equal(q.quotes[0].totalUsdg, '0.003500', 'members pay the venue price: at cost');
  assert.equal(q.cheapestBookable.venue, 'Texel');
  await assert.rejects(() => computeQuote({kind: 'nope'}, {fetcher}), /kind is/);
});

test('the $JAZZ price falls back to the pool price now and an hour ago when a node refuses the long log search', async () => {
  const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  const slot = micro => '0x' + (isqrt(micro * (1n << 192n) / 10n ** 18n) + 1n).toString(16).padStart(64, '0') + '0'.repeat(64 * 3);
  const calls = [];
  const rpc = async (m, p) => { calls.push(m); if (m === 'eth_blockNumber') return '0x100000'; if (m === 'eth_getLogs') throw Error('ranges over 100 blocks are not supported on free plan');
    return p[1] === 'latest' ? slot(50n) : slot(30n); };
  const prices = await jazzTrades(rpc);
  assert.deepEqual(prices.map(Number), [30, 50], 'an hour ago, then now');
  assert.equal(jazzForFee(5_000n, prices).microUsdgPerJazz, 30n, 'the fee takes the lower');
});

test('$JAZZ staked lowers the fee by level, never to 0, and a failed read is the open level', async () => {
  const {tierFor, stakedJazz} = await import('./compute-exchange.mjs');
  const J = n => BigInt(n) * 10n ** 18n;
  assert.deepEqual([exchangeFee(10_000_000n, 0n).usdgMicro, exchangeFee(10_000_000n, J(100_000)).usdgMicro, exchangeFee(10_000_000n, J(1_000_000)).usdgMicro, exchangeFee(10_000_000n, J(5_000_000)).usdgMicro],
    [200_000n, 150_000n, 100_000n, 50_000n], '10 USDG at 2 / 1.5 / 1 / 0.5%');
  assert.equal(exchangeFee(10_000_000n, J(5_000_000)).jazzUsdgMicro, 25_000n, '0.25% when burning $JAZZ at the top level');
  assert.equal(tierFor(J(99_999)).name, 'Open'); assert.equal(tierFor(J(100_000)).name, 'Player'); assert.equal(tierFor(J(50_000_000)).name, 'Headliner');
  assert.equal(exchangeFee(100_000n, J(5_000_000)).usdgMicro, 10_000n, 'the 0.01 USDG minimum still holds');
  const rpc = async (m, p) => '0x' + J(1_000_000).toString(16).padStart(64, '0');
  assert.equal(await stakedJazz(rpc, '0x1111111111111111111111111111111111111111'), J(1_000_000));
  assert.equal(await stakedJazz(async () => { throw Error('down'); }, '0x1111111111111111111111111111111111111111'), 0n);
  assert.equal(await stakedJazz(rpc, 'not-a-wallet'), 0n);
});

test('Akash: the lowest live ask per GPU family, free GPUs only, not bookable until the route opens', async () => {
  const body = {models: [
    {model: 'h100', ram: '80Gi', availability: {available: 1}, price: {min: 2.55, med: 2.56}},
    {model: 'rtx4090', ram: '24Gi', availability: {available: 1}, price: {min: 0.34, med: 0.34}},
    {model: 'rtx3090ti', ram: '24Gi', availability: {available: 3}, price: {min: 0.2, med: 0.2}},
    {model: 'a100', ram: '80Gi', availability: {available: 0}, price: {min: 1.07, med: 1.49}},
    {model: 'b300', ram: '288Gi', availability: {available: 2}, price: {min: 9, med: 9}}]};
  const fetcher = async u => ({ok: true, json: async () => (String(u).includes('akash') ? body : {})});
  const all = await akashGpus({fetcher});
  assert.deepEqual(all.map(m => m.family), ['H100', 'RTX 4090'], 'no Ti variants, nothing sold out, nothing outside the families');
  const q = await akashQuotes({gpu: '4090'}, 2, {fetcher});
  assert.equal(q.length, 1); assert.equal(q[0].priceMicro, 680000n); assert.equal(q[0].bookable, false); assert.equal(q[0].venue, 'Akash');
  assert.equal((await akashQuotes({gpu: 'H100', minVramGb: 96}, 1, {fetcher})).length, 0);
  assert.deepEqual(await akashQuotes({}, 1, {fetcher: async () => { throw Error('down'); }}), [], 'Akash down never breaks a quote');
  const open = await akashQuotes({gpu: 'H100'}, 1, {fetcher, open: true});
  assert.equal(open[0].bookable, true); assert.equal(open[0].offerId, 'akash:H100'); assert.equal(open[0].exact, true);
});
