// GPU prices through Latens (latens.trade, Robinhood Chain; KB 12-03: "leverage $LATENS"). Latens indexes live GPU supply
// across 8 providers (Vast.ai, Runpod, CUDO, Vultr, Akash, Lambda, Crusoe, Scaleway). This is a free read for any agent
// or Cat: the cheapest live offers for a GPU model, memory or budget. Renting runs on Latens itself (x402); nothing here
// pays or launches anything.
const API = 'https://latens.trade/api/v1/agent/offers';
const CATEGORIES = ['all', 'all_dedicated', 'dedicated_instance', 'secure_pod', 'community_pod', 'cloud_vm', 'bare_metal', 'decentralized_lease', 'interruptible_spot'];
const PROVIDERS = ['all', 'vast', 'runpod', 'cudo', 'vultr', 'akash', 'lambda', 'crusoe', 'scaleway'];

export const GPU_PRICES_TOOL = {name: 'gpu_prices', title: 'Live GPU prices across 8 providers (Latens)',
  description: 'Free. The cheapest live GPU offers right now from Vast.ai, Runpod, CUDO, Vultr, Akash, Lambda, Crusoe and Scaleway, indexed by Latens on Robinhood Chain: price per hour, GPU, memory, provider and availability. Filter by GPU model, memory, price per GPU or provider. Renting runs on Latens (latens.trade, paid per use with x402).',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    model: {type: 'string', description: 'GPU model, for example H100, A100, 4090'},
    minVramGb: {type: 'number', description: 'least memory per GPU, in GB'},
    maxUsdPerGpuHour: {type: 'number', description: 'most you will pay per GPU per hour, in USD'},
    provider: {type: 'string', enum: PROVIDERS},
    category: {type: 'string', enum: CATEGORIES},
    limit: {type: 'integer', minimum: 1, maximum: 20, description: 'how many offers (default 8)'}}}};

export async function gpuPrices(a = {}, {fetcher = fetch} = {}) {
  const q = new URLSearchParams({sort: 'price_asc', available_only: 'true', limit: String(Math.min(20, Math.max(1, Number(a.limit) || 8)))});
  if (a.model) q.set('model', String(a.model).slice(0, 40));
  if (Number(a.minVramGb) > 0) q.set('min_vram_gb', String(Number(a.minVramGb)));
  if (Number(a.maxUsdPerGpuHour) > 0) q.set('max_price_per_gpu_usd', String(Number(a.maxUsdPerGpuHour)));
  if (PROVIDERS.includes(a.provider)) q.set('provider', a.provider);
  if (CATEGORIES.includes(a.category)) q.set('category', a.category);
  const r = await fetcher(`${API}?${q}`, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}});
  if (!r.ok) throw Error('Latens did not answer right now; try again in a minute.');
  const j = await r.json();
  const offers = (j.data || []).map(o => ({offerId: o.id, gpu: o.gpu_raw_name || o.gpu_model, gpus: o.gpu_count, vramGb: o.vram_per_gpu_gb,
    usdPerHour: o.hourly_price_usd, usdPerGpuHour: o.price_per_gpu_usd, provider: o.provider, kind: o.product_category,
    region: o.region, availability: o.availability_status, stale: !!o.is_stale}));
  return {schema: 'njc-gpu-prices/v1', source: 'Latens (latens.trade), live index of 8 providers', syncedAt: j.last_synced_at || null,
    matching: j.total ?? offers.length, offers, rent: 'Rent one for your Cat with gpu_rent (offerId), paid in USDG or $LTNS.',
    ltns: 'Paying in $LTNS takes 0.15% off Latens\'s fee, and $LTNS held or staked in the Cat\'s wallet lowers it further (100,000 / 1,000,000 / 5,000,000 $LTNS: 0.75% / 0.50% / 0%). partner_standing shows a Cat\'s level; latens_stake stakes it.'};
}
