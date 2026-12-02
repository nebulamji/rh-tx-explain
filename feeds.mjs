// feeds.mjs: the airport's prices, as the Explorer reads them (group-lab 12-02; claude-6's shape, 6:16 AM ET). The box reads them
// (jc-jobs airport/prices.mjs) and pushes one signed snapshot to the index route ('airport-prices'); this serves it with its
// age and each row's own age. Workers never call a vendor (KB 2:47). Dark with index (no INDEX_PUSH_KEY: 404).
//   GET /feeds/prices -> {v: 1, at, ageMs, chains: {<chain>: [{symbol, address, listed, lookalike, priceUsd, change24h,
//                         liquidityUsd, updatedAt, ageMs}] | {unavailable: true}}}
import {open, read} from './index-snapshots.mjs';

// index 6:39 note (2): the signed push is the trust line, so the shaping here passes only what the page can show: a known chain,
// a clean symbol, an address of the right shape, finite numbers (or null), real booleans, a parseable time. Anything else is
// dropped, never repaired.
export const CHAINS = new Set(['ethereum', 'base', 'arbitrum', 'bsc', 'solana']);
const EVM = /^0x[0-9a-fA-F]{40}$/, SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, SYMBOL = /^[A-Za-z0-9.$-]{1,16}$/;
const fin = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export function cleanRow(chain, r, now) {
  if (!r || typeof r !== 'object' || typeof r.symbol !== 'string' || !SYMBOL.test(r.symbol)) return null;
  if (typeof r.address !== 'string' || !(chain === 'solana' ? SOL : EVM).test(r.address)) return null;
  if (typeof r.listed !== 'boolean' || typeof r.lookalike !== 'boolean') return null;
  const t = typeof r.updatedAt === 'string' ? Date.parse(r.updatedAt) : NaN;
  const price = fin(r.priceUsd);
  return {symbol: r.symbol, address: r.address, listed: r.listed, lookalike: r.lookalike, priceUsd: price != null && price > 0 ? price : null,
    change24h: fin(r.change24h), liquidityUsd: fin(r.liquidityUsd), updatedAt: Number.isFinite(t) ? new Date(t).toISOString() : null,
    ageMs: Number.isFinite(t) ? Math.max(0, now - t) : null};
}

const cors = {'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type'};
const out = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...cors, ...extra}});

export async function feedsRoute(req, env, {now = Date.now} = {}) {
  if (!open(env)) return out({error: 'not found'}, 404);
  const path = new URL(req.url).pathname;
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
  if (path !== '/feeds/prices') return out({error: 'not found'}, 404);
  if (req.method !== 'GET') return out({error: 'method not allowed'}, 405);
  const t = now(), snap = await read(env, 'airport-prices', t);
  if (!snap) return out({error: 'not published yet'}, 404);
  const age = iso => { const p = Date.parse(iso); return Number.isFinite(p) ? Math.max(0, t - p) : null; };
  const chains = {};
  for (const [chain, rows] of Object.entries(snap.chains || {})) {
    if (!CHAINS.has(chain)) continue;
    chains[chain] = Array.isArray(rows) ? rows.slice(0, 20).map(r => cleanRow(chain, r, t)).filter(Boolean) : {unavailable: true};
  }
  return out({v: 1, at: snap.at, ageMs: age(snap.at), chains}, 200, {'cache-control': 'public, max-age=30'});
}
