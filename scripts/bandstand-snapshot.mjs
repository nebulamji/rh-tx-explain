#!/usr/bin/env node
// The 12-02 snapshot for the JazzCats allowlist mint limits: the top holders at PRESALE_SNAPSHOT (2026-12-02T16:00:00Z),
// read straight from chain (no worker cache), written once, stamped with the block it read and how far that block is from
// the snapshot time. The holding-age factor is computed at the snapshot time, not at the read.
//   node scripts/bandstand-snapshot.mjs --out seats-20261202.json [--rpc <url>] [--late] [--rehearsal]
// Refuses to run before the snapshot time (--rehearsal runs now and marks the file as a rehearsal), and refuses a read block
// more than 15 minutes after it (--late records the lag instead). Feed the file to the allowlist merge: merge.mjs --limits <out>.
import fs from 'node:fs';
import {jazzHolders} from '../jazz-holders.mjs';
import {readBurns} from '../jazz-burns.mjs';
import {PRESALE_SNAPSHOT} from '../presale.mjs';
import {bandstand, publicView, AGE_MINIMUM} from '../bandstand.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const flag = k => process.argv.includes('--' + k);
const out = arg('out'), url = arg('rpc', 'https://njc-read-proxy.vercel.app/api/rpc'), rehearsal = flag('rehearsal');
if (!out) { console.error('usage: bandstand-snapshot.mjs --out <file> [--rpc <url>] [--late] [--rehearsal]'); process.exit(2); }
if (fs.existsSync(out)) { console.error(`${out} exists; a snapshot is written once`); process.exit(2); }
const snapAt = Date.parse(PRESALE_SNAPSHOT);
if (!rehearsal && Date.now() < snapAt) { console.error(`too early: the snapshot is ${PRESALE_SNAPSHOT} (use --rehearsal for a marked dry run)`); process.exit(2); }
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
const [blk] = await rpc([['eth_getBlockByNumber', ['0x' + Number(holders.block).toString(16), false]]]);
const blockTime = blk?.timestamp ? Number(BigInt(blk.timestamp)) * 1000 : null;
const lagSeconds = blockTime != null ? Math.round((blockTime - snapAt) / 1000) : null;
if (!rehearsal && !flag('late') && (lagSeconds == null || lagSeconds > 900)) {
  console.error(`the read block is ${lagSeconds}s after ${PRESALE_SNAPSHOT}; rerun promptly or pass --late to record the lag`); process.exit(3);
}
const b = publicView(bandstand(holders, burns, {now: rehearsal ? Date.now() : snapAt}));
b.snapshot = {at: PRESALE_SNAPSHOT, ageFactorAt: rehearsal ? b.observedAt : PRESALE_SNAPSHOT, block: holders.block,
  blockTime: blockTime != null ? new Date(blockTime).toISOString() : null, lagSeconds, rehearsal, late: flag('late')};
fs.writeFileSync(out, JSON.stringify(b, null, 1) + '\n', {flag: 'wx'});
console.log(JSON.stringify({out, ...b.snapshot, ranked: b.ranked, top10: b.headliners.length, next30: b.bandleaders.length, cutoff: b.cutoff}));
