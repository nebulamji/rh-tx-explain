// The New Jazz City compute index (KB 12-04: the $JAZZ compute layer). One price per unit of compute, recomputable by anyone:
//   - a GPU-hour per GPU family, from the live supply the Desk can settle with (12-10: Latens is a competitor the City keeps out):
//     the Desk's GPU supplier at its live rate and Akash's live asks. Each supplier's median is one vote, the index is the median
//     of the votes (outliers outside 0.25×–4× of a supplier's own median dropped first);
//   - an image, a video clip or a voice line, from Texel's models at their x402 price (listed less 30%);
//   - a million tokens per model family, from AntSeed's priced sellers (free, stake-gated sellers left out).
// Every unit says where its price came from. Until the exchange has at least FILLS_MIN settled fills for a unit in the past
// 24 hours, the price is a LIST price (what venues ask) and is labelled so; once it does, it is the median of what buyers
// actually paid through the exchange (njc_compute_fills). Reads only.
import {FILLS_SQL} from './compute-job.mjs';
import {FAMILIES, akashGpus} from './compute-exchange.mjs';
import {gpuSupply} from './compute-gpu.mjs';
import {TEXEL_DOWN, TEXEL_DOWN_CODE} from './texel.mjs';

export const FILLS_MIN = 5;
const TEXEL_MODELS = 'https://texel.run/api/v1/models';
const ANTSEED_MARKET = 'https://antscan.co/api/marketplace?limit=5000';
const MODEL_FAMILIES = ['deepseek', 'kimi', 'glm', 'qwen', 'llama', 'gpt', 'claude', 'gemini', 'mistral'];
const timed = ms => AbortSignal.timeout(ms);
const round6 = x => (x == null ? null : Math.round(x * 1e6) / 1e6);

export const median = xs => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// One vote per provider: drop a provider's offers outside 0.25×–4× of its own median, take its median, then the median of votes.
export function providerIndex(rows) {
  const by = new Map();
  for (const r of rows) { if (!(r.price > 0)) continue; (by.get(r.provider) || by.set(r.provider, []).get(r.provider)).push(r.price); }
  const votes = [...by.entries()].map(([provider, ps]) => { const m = median(ps); return [provider, median(ps.filter(p => p >= m / 4 && p <= m * 4))]; });
  return {index: median(votes.map(v => v[1])), providers: Object.fromEntries(votes), offers: rows.length,
    min: Math.min(...rows.map(r => r.price)), max: Math.max(...rows.map(r => r.price))};
}

export async function gpuIndex({fetcher = fetch, gpuOpen = false} = {}) {
  const rows = [];
  // The Desk's GPU supplier: its live rate (what it charges, before the City's margin), one vote per family.
  for (const g of await gpuSupply({fetcher}).catch(() => [])) if (g.family) rows.push({fam: g.family, provider: 'desk', price: g.costPerHour, bookable: gpuOpen});
  // Akash is one more supplier's vote per GPU family: its median live ask.
  for (const m of await akashGpus({fetcher}).catch(() => [])) rows.push({fam: m.family, provider: 'akash', price: m.med, bookable: false});
  const out = {};
  for (const [fam] of FAMILIES) { const rs = rows.filter(r => r.fam === fam); if (rs.length) out[fam] = {unit: 'USD per GPU-hour', ...providerIndex(rs), bookable: rs.filter(r => r.bookable).length}; }
  return out;
}

export async function mediaIndex({fetcher = fetch} = {}) {
  const r = await fetcher(TEXEL_MODELS, {signal: timed(12000)}).catch(() => null);
  const models = r?.ok ? ((await r.json().catch(() => ({}))).data || []) : [];
  // An unread or empty list is Texel being down (12-29): computeIndex says the media prices are missing, never "no media".
  if (!Array.isArray(models) || !models.length) throw Object.assign(Error(TEXEL_DOWN), {code: TEXEL_DOWN_CODE, status: 503});
  const out = {};
  // Texel prices models in different units (1 image, 1 megapixel, 5 seconds…): one index per kind and unit, never mixed.
  for (const kind of ['image', 'video', 'voice']) {
    const ps = models.filter(m => m.kind === kind && m.listed !== false && Number(m.priceUsd) > 0).map(m => ({model: m.id, unit: m.unit, price: round6(Number(m.priceUsd) * 0.7)}));
    for (const unit of new Set(ps.map(p => p.unit))) {
      const us = ps.filter(p => p.unit === unit).sort((a, b) => a.price - b.price);
      out[`${kind} (${unit})`] = {unit: `USD per ${unit}`, index: round6(median(us.map(p => p.price))), cheapest: us[0], models: us.length};
    }
  }
  return out;
}

export async function tokenIndex({fetcher = fetch} = {}) {
  const r = await fetcher(ANTSEED_MARKET, {signal: timed(15000)}).catch(() => null);
  const offers = r?.ok ? ((await r.json().catch(() => ({}))).offerings || []) : [];
  const out = {};
  for (const fam of MODEL_FAMILIES) {
    const os = offers.filter(o => String(o.service || '').toLowerCase().includes(fam) && (Number(o.inputUsdPerMillion) > 0 || Number(o.outputUsdPerMillion) > 0));
    if (os.length) out[fam] = {unit: 'USD per million tokens', input: round6(median(os.map(o => Number(o.inputUsdPerMillion)))), output: round6(median(os.map(o => Number(o.outputUsdPerMillion)))),
      cheapestInput: Math.min(...os.map(o => Number(o.inputUsdPerMillion)).filter(x => x > 0)), sellers: new Set(os.map(o => o.peerId || o.sellerName)).size};
  }
  return out;
}

// Settled fills in the past day, per kind: the exchange's own ground truth.
export async function fillsByKind(db, now = Date.now()) {
  if (!db) return {};
  await db.prepare(FILLS_SQL).run();
  const rows = (await db.prepare("SELECT kind, what, units, price_micro FROM njc_compute_fills WHERE status='filled' AND at>=?").bind(Math.floor(now / 1000) - 86400).all()).results || [];
  const out = {};
  for (const r of rows) ((out[r.kind] ||= {})[r.what] ||= []).push(Number(r.price_micro) / 1e6 / Math.max(1, Number(r.units) || 1));
  return out;
}

export async function computeIndex({fetcher = fetch, db, now = Date.now(), gpuOpen = false} = {}) {
  let mediaDown = false;
  const [gpu, media, tokens, fills] = await Promise.all([gpuIndex({fetcher, gpuOpen}).catch(() => ({})), mediaIndex({fetcher}).catch(() => { mediaDown = true; return {}; }),
    tokenIndex({fetcher}).catch(() => ({})), fillsByKind(db, now).catch(() => ({}))]);
  const gpuFills = fills.gpu_hours || {};
  return {schema: 'njc-compute-index/v1', name: 'JAZZ Index', at: new Date(now).toISOString(),
    method: 'GPU: one vote per supplier (the Desk\'s GPU supplier at its live rate, and Akash\'s live asks; its median, outliers outside 0.25×–4× dropped), index = median of votes. Media: Texel models at their x402 price. Tokens: AntSeed priced sellers. Each unit is a LIST price until the exchange has at least 5 settled fills for it in 24 hours; then it is the median of what buyers paid.',
    gpuHour: Object.fromEntries(Object.entries(gpu).map(([k, v]) => { const f = gpuFills[k] || [];
      return [k, f.length >= FILLS_MIN ? {...v, listIndex: v.index, index: median(f), source: 'fills (what buyers paid through the exchange, 24h)', fills24h: f.length}
        : {...v, source: 'list (the Desk\'s GPU supplier, plus Akash)', fills24h: f.length}]; })),
    media: Object.fromEntries(Object.entries(media).map(([k, v]) => [k, {...v, source: 'list (Texel x402)', fills24h: 0}])),
    ...(mediaDown ? {mediaUnavailable: 'Texel (the maker) can\'t be reached right now, so this index has no image, clip or voice prices. Try again shortly.', mediaCode: TEXEL_DOWN_CODE} : {}),
    tokens: Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, {...v, source: 'list (AntSeed open market, to compare)'}]))};
}

export const COMPUTE_INDEX_TOOL = {name: 'compute_index', title: 'The JAZZ Index: the price of a GPU-hour, an image and a million tokens',
  description: 'Free, read-only. The JAZZ Index: one price per unit of compute, with where it came from: a GPU-hour per GPU family (the Desk\'s GPU supplier at its live rate plus Akash\'s live asks, one vote per supplier), an image, clip or voice line (Texel at its x402 price), and a million tokens per model family (AntSeed priced sellers). Each is labelled LIST until the Jazz.Bot compute exchange has 5 settled fills for it in 24 hours; then it is what buyers actually paid.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {}}};
