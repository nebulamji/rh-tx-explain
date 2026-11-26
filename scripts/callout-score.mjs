#!/usr/bin/env node
// Score a callout from the command line, straight from Robinhood Chain's public RPC.
//   node scripts/callout-score.mjs <token> <ISO time | block> [caller ...]
import {scoreCallout} from '../callouts.mjs';
const RPC = process.env.RPC || 'https://rpc.mainnet.chain.robinhood.com';
let id = 0;
const rpc = async calls => {
  for (let i = 0; ; i++) {
    const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(calls.map(([method, params]) => ({jsonrpc: '2.0', id: ++id, method, params})))});
    if (r.status === 429 && i < 8) { await new Promise(s => setTimeout(s, 800 * (i + 1))); continue; }
    const j = await r.json(); const by = new Map(j.map(x => [x.id, x]));
    return calls.map((_, k) => { const x = by.get(id - calls.length + 1 + k); return x && !x.error ? x.result : null; });
  }
};
const [token, when, ...callers] = process.argv.slice(2);
const args = /^\d+$/.test(when || '') ? {token, block: Number(when), callers} : {token, at: when, callers};
console.log(JSON.stringify(await scoreCallout(args, {rpc}), null, 1));
