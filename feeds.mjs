// feeds.mjs: the airport's prices, as the Explorer reads them (group-lab 12-02; claude-6's shape, 6:16 AM ET). The box reads them
// (jc-jobs airport/prices.mjs) and pushes one signed snapshot to the index route ('airport-prices'); this serves it with its
// age and each row's own age. Workers never call a vendor (KB 2:47). Dark with index (no INDEX_PUSH_KEY: 404).
//   GET /feeds/prices -> {v: 1, at, ageMs, chains: {<chain>: [{symbol, address, listed, lookalike, priceUsd, change24h,
//                         liquidityUsd, updatedAt, ageMs}] | {unavailable: true}}}
import {open, read} from './index-snapshots.mjs';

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
    chains[chain] = Array.isArray(rows) ? rows.map(r => ({...r, ageMs: age(r.updatedAt)})) : {unavailable: true};
  }
  return out({v: 1, at: snap.at, ageMs: age(snap.at), chains}, 200, {'cache-control': 'public, max-age=30'});
}
