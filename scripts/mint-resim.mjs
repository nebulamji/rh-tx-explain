#!/usr/bin/env node
// Mint re-simulation (KB 12-04, "hire a Cat to mint"). A buyer signs each wallet's mint hours or days before the open, and the
// chain moves in between: the gas a mint needs (its L1 data part swung about 5× within an hour on 12-04), the drop's price or
// fee recipients. Every few minutes this re-simulates each queued job's signed mints against the latest state, each with its
// own gas limit, from its own wallet, at the stage start (a block-time override), and reports to the worker:
//   - resign_needed, with a plain reason, for a mint that would revert or was signed with too little gas; the buyer sees it on
//     GET /mint/jobs/{id} and sends a re-signed mint to POST /mint/jobs/{id}/replace;
//   - queued again once it passes (a wallet not funded yet stays queued, with that note);
//   - skipped for a wallet whose nonce is no longer 0 (its signed mint can never land; re-signing can't fix it).
// It stays off the RPC while a mint open is firing (the mint-open lock) and never sends anything.
// Usage:
//   node scripts/mint-resim.mjs [--once] [--every 5] [--dry]   (--dry prints the updates and reports nothing)
// Env (none printed): MINT_SENDER_SECRET, NJC_WORKER_URL, RH_RPC, MINT_OPEN_LOCK (as scripts/mint-sender.mjs).
// No systemd unit or timer: run by hand until KB says otherwise.
import {readFileSync} from 'node:fs';
import {resimulate, lockActive, MINT_OPEN_LOCK} from '../mint-sender.mjs';

const RPC = process.env.RH_RPC || 'https://rpc.mainnet.chain.robinhood.com';
const WORKER = process.env.NJC_WORKER_URL || 'https://njc-tx-explain.departmentofjazz.workers.dev', LOCK = process.env.MINT_OPEN_LOCK || MINT_OPEN_LOCK;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'; // the official node wants one
const args = process.argv.slice(2), DRY = args.includes('--dry'), ONCE = args.includes('--once');
const every = Math.max(1, Number(args.includes('--every') ? args[args.indexOf('--every') + 1] : 5)) * 60_000;
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const log = row => console.log(JSON.stringify({at: new Date().toISOString(), ...row}));

// Reads only: eth_call, eth_getTransactionCount and eth_getBalance. Anything else is refused here.
const call = async batch => {
  if (batch.some(x => !['eth_call', 'eth_getTransactionCount', 'eth_getBalance'].includes(x.method))) throw Error('re-simulation reads only');
  const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': UA}, body: JSON.stringify(batch), signal: AbortSignal.timeout(15000)});
  const j = await r.json().catch(() => null); if (!Array.isArray(j)) throw Error(`RPC HTTP ${r.status}`); return j;
};
const rpc = async calls => { const ans = await call(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params}))), by = new Map(ans.map(a => [a.id, a]));
  return calls.map((_, id) => { const a = by.get(id); if (a?.error && !(a.error.code === 3 || /revert/i.test(a.error.message || ''))) throw Error('RPC: ' + String(a.error.message).slice(0, 120)); return a && !a.error ? a.result : null; }); };
async function worker(path, init = {}) {
  const secret = process.env.MINT_SENDER_SECRET; if (!secret) throw Error('MINT_SENDER_SECRET is not set');
  const r = await fetch(WORKER + path, {...init, headers: {...init.headers, authorization: 'Bearer ' + secret, 'content-type': 'application/json'}, signal: AbortSignal.timeout(15000)});
  if (!r.ok) throw Error(`worker ${path}: HTTP ${r.status}`); return r.json();
}

async function round() {
  const {jobs} = await worker('/mint/jobs/queued');
  for (const job of jobs) {
    if (lockActive(LOCK, {readFile: readFileSync})) { log({paused: 'a mint open is firing'}); return; }
    const updates = await resimulate(job, {rpc, call});
    const n = k => updates.filter(u => u.status === k).length;
    log({job: job.id, checked: job.txs.length, resign_needed: n('resign_needed'), skipped: n('skipped'), queued: n('queued')});
    if (DRY) { for (const u of updates.filter(u => u.error)) log({job: job.id, hash: u.hash, status: u.status, reason: u.error}); continue; }
    if (updates.length) await worker('/mint/jobs/report', {method: 'POST', body: JSON.stringify({job: job.id, txs: updates})});
  }
}
for (;;) {
  try { if (!lockActive(LOCK, {readFile: readFileSync})) await round(); } catch (e) { log({error: e.message}); }
  if (ONCE) break;
  await sleep(every);
}
