#!/usr/bin/env node
// Score a callout from the command line, straight from Robinhood Chain's public RPC.
//   node scripts/callout-score.mjs <token> <ISO time | block> [caller ...]
import {scoreCallout} from '../callouts.mjs';
const RPC = process.env.RPC || 'https://rpc.mainnet.chain.robinhood.com';
let id = 0;
export const rpc = async calls => {
  for (let i = 0; ; i++) {
    const ids = calls.map(() => ++id);
    try {
      const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(calls.map(([method, params], k) => ({jsonrpc: '2.0', id: ids[k], method, params})))});
      if (r.status === 429 && i < 10) { await new Promise(s => setTimeout(s, 1500 * (i + 1))); continue; }
      const j = await r.json(), by = new Map((Array.isArray(j) ? j : []).map(x => [x.id, x]));
      return ids.map(k => { const x = by.get(k); return x && !x.error ? x.result : null; });
    } catch (e) { if (i < 6) { await new Promise(s => setTimeout(s, 1000 * (i + 1))); continue; } throw e; }
  }
};
const [token, when, ...callers] = process.argv.slice(2);
if (token) {
  const args = /^\d+$/.test(when || '') ? {token, block: Number(when), callers} : {token, at: when, callers};
  console.log(JSON.stringify(await scoreCallout(args, {rpc}), null, 1));
}
