#!/usr/bin/env node
// The Bandstand snapshot for the JazzCats allowlist (run at 2026-12-02T16:00:00Z, the presale snapshot): reads the seats
// straight from chain (no worker cache), writes the same njc-bandstand/v1 JSON /jazz/bandstand serves, with the block it
// read at. Feed the file to the allowlist merge: node merge.mjs ... --limits <out>.
//   node scripts/bandstand-snapshot.mjs --out seats-20261202.json [--rpc <url>]
import fs from 'node:fs';
import {jazzHolders} from '../jazz-holders.mjs';
import {readBurns} from '../jazz-burns.mjs';
import {bandstand, publicView, AGE_MINIMUM} from '../bandstand.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const out = arg('out'), url = arg('rpc', 'https://njc-read-proxy.vercel.app/api/rpc');
if (!out) { console.error('usage: bandstand-snapshot.mjs --out <file> [--rpc <url>]'); process.exit(2); }
if (fs.existsSync(out)) { console.error(`${out} exists; a snapshot is written once`); process.exit(2); }
const rpc = async calls => {
  for (let i = 0; i < 8; i++) {
    try {
      const r = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))});
      const j = await r.json();
      if (Array.isArray(j)) { const o = []; for (const x of j) o[x.id] = x.error ? null : x.result; return o; }
    } catch {}
    await new Promise(r => setTimeout(r, 700 * (i + 1)));
  }
  throw Error('rpc did not answer');
};
const [holders, burns] = await Promise.all([jazzHolders({rpc, minimum: AGE_MINIMUM}), readBurns({rpc, logRpc: rpc})]);
const b = publicView(bandstand(holders, burns));
fs.writeFileSync(out, JSON.stringify(b, null, 1) + '\n', {flag: 'wx'});
console.log(JSON.stringify({out, observedAt: b.observedAt, block: b.block, ranked: b.ranked, headliners: b.headliners.length, bandleaders: b.bandleaders.length, cutoff: b.cutoff}));
