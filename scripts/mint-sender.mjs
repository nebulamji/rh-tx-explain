#!/usr/bin/env node
// Mint sender (KB 12-04, "hire a Cat to mint"). The buyer's browser signed one SeaDrop mintPublic per fresh wallet and the
// worker stored the signed transactions (mint-queue.mjs). This polls the worker for jobs opening within a minute, checks each
// stage again on chain (start, price, fee recipient, one simulated mint at the start; wallets still at nonce 0 and funded),
// syncs to the chain's clock, and fires every signed mint the moment the stage opens: JSON-RPC batches of 100 on five kept-open
// connections, a refused (429) batch retried once after 150 ms. Then it reads the receipts and reports minted or reverted to the
// worker. It never holds a key: it only ever has signed transactions.
//
// It runs on the box as /srv/njc/jobs/wire/mint-sender.mjs, a launcher that imports this file from the worker checkout.
// Usage:
//   node scripts/mint-sender.mjs [--once]                  poll the worker every 10 s (or once) and send due jobs at their open
//   node scripts/mint-sender.mjs --dry [--job job.json]    decode and simulate only (the job file, or the due jobs); never sends
// Env (none printed):
//   MINT_SENDER_SECRET  shared with the worker's /mint/jobs/due and /mint/jobs/report (Bearer); not created yet
//   NJC_WORKER_URL      default https://njc-tx-explain.departmentofjazz.workers.dev
//   RH_RPC              default https://rpc.mainnet.chain.robinhood.com
//   MINT_SENDER_LOG     default /srv/njc/state/mint-sender.jsonl (every send, hash and error)
// No systemd unit or timer: run by hand until KB says otherwise.
import https from 'node:https';
import {readFileSync, appendFileSync} from 'node:fs';
import {fireAll, pollReceipts, waitForStart, checkBeforeFire, sweep, simulate, noSend} from '../mint-sender.mjs';
import {decodeMintTx} from '../mint-queue.mjs';
import {readDrop, dropRefusal, inET, ethText} from '../mint-plan.mjs';

const RPC = new URL(process.env.RH_RPC || 'https://rpc.mainnet.chain.robinhood.com');
const WORKER = process.env.NJC_WORKER_URL || 'https://njc-tx-explain.departmentofjazz.workers.dev';
const LOG = process.env.MINT_SENDER_LOG || '/srv/njc/state/mint-sender.jsonl';
// The official node refuses requests without a browser-like User-Agent.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const args = process.argv.slice(2), DRY = args.includes('--dry'), ONCE = args.includes('--once');
const jobFile = args.includes('--job') ? args[args.indexOf('--job') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const log = row => { const line = JSON.stringify({at: new Date().toISOString(), ...row}); console.log(line); if (!DRY) try { appendFileSync(LOG, line + '\n'); } catch {} };

// Five kept-open sockets to the RPC: the mints go out on connections that are already open, with no handshake at the open.
const agent = new https.Agent({keepAlive: true, maxSockets: 5, keepAliveMsecs: 1000});
function postRaw(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(RPC, {method: 'POST', agent, timeout: 8000,
      headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'user-agent': UA}}, res => {
      let s = ''; res.setEncoding('utf8'); res.on('data', c => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch {} resolve({status: res.statusCode, json}); });
    });
    req.on('timeout', () => req.destroy(Error('timeout'))); req.on('error', reject); req.end(data);
  });
}
// --dry can never send: the transport itself refuses eth_sendRawTransaction.
const post = DRY ? noSend(postRaw) : postRaw;
const call = async batch => { const r = await post(batch); if (!Array.isArray(r.json)) throw Error(`RPC HTTP ${r.status}`); return r.json; };
const rpc = async calls => { const ans = await call(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})));
  const by = new Map(ans.map(a => [a.id, a])); return calls.map((_, id) => { const a = by.get(id);
    if (a?.error && !(a.error.code === 3 || /revert/i.test(a.error.message || ''))) throw Error('RPC: ' + String(a.error.message).slice(0, 120));
    return a && !a.error ? a.result : null; }); };
const latest = async () => { const [b] = await rpc([['eth_getBlockByNumber', ['latest', false]]]); return {timestamp: Number(BigInt(b.timestamp)), at: Date.now()}; };
const warm = () => Promise.all([0, 1, 2, 3, 4].map(() => latest().catch(() => null)));

async function worker(path, init = {}) {
  const secret = process.env.MINT_SENDER_SECRET;
  if (!secret) throw Error('MINT_SENDER_SECRET is not set');
  const r = await fetch(WORKER + path, {...init, headers: {...init.headers, authorization: 'Bearer ' + secret, 'content-type': 'application/json'}, signal: AbortSignal.timeout(15000)});
  if (!r.ok) throw Error(`worker ${path}: HTTP ${r.status}`);
  return r.json();
}
const report = (body) => DRY ? null : worker('/mint/jobs/report', {method: 'POST', body: JSON.stringify(body)}).catch(e => log({job: body.job, reportFailed: e.message}));

// --dry: decode every signed mint, read the stage, simulate each from its own wallet at the start (or now, if open).
async function dry(job) {
  const txs = job.txs.map(t => decodeMintTx(t.raw));
  const r = await readDrop(job.nftContract, {rpc, probe: txs[0].from});
  const no = dropRefusal(r, 1);
  const time = r.drop && r.now < r.drop.startTime ? r.drop.startTime : null;
  const sims = await simulate(txs, {call, time});
  console.log(JSON.stringify({dry: true, sent: 0, nftContract: job.nftContract, startTime: job.startTime, startsAt: inET(job.startTime),
    stage: r.drop ? {mintPriceEth: ethText(r.drop.mintPrice), startTime: r.drop.startTime, open: r.now >= r.drop.startTime, maxPerWallet: r.drop.maxPerWallet} : null,
    refusal: no, simulatedAt: time ? 'the stage start (block-time override)' : 'now',
    txs: txs.map((t, i) => ({from: t.from, hash: t.hash, chainId: Number(t.chainId), nonce: Number(t.nonce), to: t.to, valueWei: t.value.toString(),
      gas: t.gas.toString(), maxFeePerGas: t.maxFeePerGas.toString(), simulation: sims[i].ok ? 'ok' : (sims[i].unknown ? 'refused by the node: ' : 'reverts: ') + sims[i].reason}))}, null, 2));
}

// One open: every due job with the same start fires together, so the batches share the window instead of racing each other.
async function runGroup(startTime, jobs) {
  // About a minute before: each wallet's nonce and balance, so the seconds before the open stay quiet.
  const flags = new Map();
  for (const job of jobs) { try { for (const [h, f] of await sweep(job.txs.map(t => decodeMintTx(t.raw)), {rpc})) flags.set(h, f); } catch {} }
  // About 8 s before: the stage again (start, price, fee recipient, one simulated mint), retried until 3 s before if reads fail.
  await sleep(startTime * 1000 - 8000 - Date.now());
  const live = [];
  for (const job of jobs) {
    const pf = await checkBeforeFire(job, {rpc, call, until: startTime * 1000 - 3000});
    if (pf.abort) { log({job: job.id, aborted: pf.abort}); await report({job: job.id, status: 'aborted', note: pf.abort}); continue; }
    log({job: job.id, recheck: pf.rechecked ? 'ok' : 'could not read the chain; firing the mints checked when stored', ...(pf.why && !pf.rechecked ? {why: pf.why} : {}), ...(pf.warning ? {warning: pf.warning} : {}),
      txs: pf.txs.length, skipped: pf.txs.filter(t => flags.get(t.hash)?.skip).length, unfunded: pf.txs.filter(t => flags.get(t.hash) && !flags.get(t.hash).skip).length, startsAt: inET(startTime)});
    live.push({job, pf});
  }
  if (!live.length) return;
  for (const {job, pf} of live) await report({job: job.id, status: 'firing', ...(pf.warning ? {note: pf.warning} : {})});
  const sends = live.flatMap(({job, pf}) => pf.txs.map((t, i) => ({job: job.id, raw: job.txs[i].raw, hash: t.hash, skip: flags.get(t.hash)?.skip ? flags.get(t.hash).note : null})));
  const go = sends.filter(s => !s.skip);
  // The chain's clock; if it cannot be read at all, fire 2 s after the start by the box's clock (never earlier).
  const sync = await waitForStart({startTime, latest, warm}).catch(async e => { log({startTime, clock: e.message, fallback: 'box clock + 2 s'});
    await sleep(startTime * 1000 + 2000 - Date.now()); return {fireAt: startTime * 1000 + 2000, offsetMs: null}; });
  const fired = await fireAll(go.map(s => s.raw), {post});
  log({startTime, fired: go.length, ok: fired.filter(f => f.sent).length, offsetMs: sync.offsetMs, lateMs: Date.now() - sync.fireAt});
  fired.forEach((f, i) => log({job: go[i].job, hash: f.hash, sent: f.sent, ...(f.error ? {error: f.error} : {})}));
  const byHash = new Map(fired.map(f => [f.hash, f]));
  for (const {job} of live) {
    const mine = sends.filter(s => s.job === job.id);
    await report({job: job.id, status: 'sent', txs: mine.map(s => s.skip ? {hash: s.hash, status: 'skipped', error: s.skip}
      : byHash.get(s.hash).sent ? {hash: s.hash, status: 'sent'} : {hash: s.hash, status: 'failed', error: byHash.get(s.hash).error})});
  }
  const receipts = await pollReceipts(fired.filter(f => f.sent).map(f => f.hash), {post});
  for (const {job} of live) {
    const mine = sends.filter(s => s.job === job.id && receipts.has(s.hash)), rows = mine.map(s => ({hash: s.hash, ...receipts.get(s.hash)}));
    const n = k => rows.filter(x => x.status === k).length;
    log({job: job.id, minted: n('minted'), reverted: n('reverted'), pending: n('pending')});
    await report({job: job.id, status: 'done', note: `${n('minted')} minted, ${n('reverted')} reverted, ${n('pending')} pending`,
      txs: rows.map(x => ({hash: x.hash, status: x.status, ...(x.block ? {block: x.block} : {})}))});
  }
}

if (jobFile) {
  // A local job file: the POST /mint/jobs body ({nftContract, startTime, signedTxs}) or a due job ({..., txs: [{raw}]}).
  if (!DRY) throw Error('--job runs only with --dry; real sends come from the worker\'s due jobs');
  const j = JSON.parse(readFileSync(jobFile, 'utf8'));
  await dry({nftContract: String(j.nftContract).toLowerCase(), startTime: j.startTime, txs: j.txs || j.signedTxs.map(raw => ({raw}))});
} else {
  const started = new Set(), running = [];
  for (;;) {
    try {
      const due = await worker('/mint/jobs/due?within=60');
      const fresh = due.jobs.filter(j => !started.has(j.id));
      if (DRY) for (const j of fresh) { started.add(j.id); await dry(j); }
      else for (const [start, group] of Object.entries(Object.groupBy(fresh, j => j.startTime))) {
        group.forEach(j => started.add(j.id));
        running.push(runGroup(Number(start), group).catch(e => log({startTime: Number(start), error: e.message})));
      }
    } catch (e) { log({pollError: e.message}); }
    if (ONCE) break;
    await sleep(10_000);
  }
  await Promise.all(running);
}
agent.destroy(); // the kept-open sockets would otherwise hold the process open after a single run
