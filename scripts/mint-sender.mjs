#!/usr/bin/env node
// Mint sender (KB 12-04, "hire a Cat to mint"). The buyer's browser signed one SeaDrop mintPublic per fresh wallet and the
// worker stored the signed transactions (mint-queue.mjs). This polls the worker for jobs opening within a minute and, for each:
//   - about a minute before: the 22 guarded timer scripts still carry their guard (logged if not); the fee is still there (the
//     payer's USDG balance, the authorizations not cancelled), or the job is aborted and the payer refused future jobs; every
//     wallet's nonce and balance and every signed mint simulated at the start; a wallet whose nonce is used, or whose mint would
//     revert, is dropped with its reason;
//   - 10 s before: writes the mint-open lock (/srv/njc/run/mint-open.lock, until 20 s after the open), so the box's other
//     RPC-heavy timers stay off the official node;
//   - about 8 s before: the job is still waiting (its payer can cancel until 15 s before) and the stage again (start, price, fee
//     recipient, one simulated mint); a moved stage aborts the job;
//   - at the open, by the chain's clock: every signed mint, JSON-RPC batches of 100, each batch to the official node, publicnode
//     and drpc at once (five kept-open connections each); accepted if any node took it; a batch every node refused is retried
//     once after 150 ms on the nodes that didn't answer 429;
//   - as soon as the sends return: each wallet's fee reason (charge for the buyer's own wallets and for mints sent; waive for what
//     the City failed to send), then each chunk of up to 50 wallets settled through the City's facilitator unless the City failed
//     one of its mints; a payment that can't be collected puts the payer on the refusal list; then reads the receipts and
//     reports minted or reverted.
// It never holds a key: it only ever has signed transactions and signed payment authorizations.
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
//   MINT_OPEN_LOCK      default /srv/njc/run/mint-open.lock
// No systemd unit or timer: run by hand until KB says otherwise.
import https from 'node:https';
import {readFileSync, appendFileSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {fireAll, SEND_NODES, pollReceipts, waitForStart, checkBeforeFire, checkWallets, prefireDecisions, paymentStillGood, feeReason, chunkDecisions, settlePayments, simulate, noSend, writeLock, clearLock,
  guardsMissing, GUARDED_SCRIPTS, MINT_OPEN_LOCK} from '../mint-sender.mjs';
import {decodeMintTx} from '../mint-queue.mjs';
import {readDrop, dropRefusal, inET, ethText} from '../mint-plan.mjs';

const RPC = new URL(process.env.RH_RPC || 'https://rpc.mainnet.chain.robinhood.com');
const WORKER = process.env.NJC_WORKER_URL || 'https://njc-tx-explain.departmentofjazz.workers.dev';
const LOG = process.env.MINT_SENDER_LOG || '/srv/njc/state/mint-sender.jsonl', LOCK = process.env.MINT_OPEN_LOCK || MINT_OPEN_LOCK;
// The official node refuses requests without a browser-like User-Agent.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const args = process.argv.slice(2), DRY = args.includes('--dry'), ONCE = args.includes('--once');
const jobFile = args.includes('--job') ? args[args.indexOf('--job') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const log = row => { const line = JSON.stringify({at: new Date().toISOString(), ...row}); console.log(line); if (!DRY) try { appendFileSync(LOG, line + '\n'); } catch {} };

// Five kept-open sockets per node: the mints go out on connections that are already open, with no handshake at the open. Reads
// (the stage, nonces, simulations, the clock, receipts) use RH_RPC; the mints go to every SEND_NODES node at once (fireAll).
const agentFor = () => new https.Agent({keepAlive: true, maxSockets: 5, keepAliveMsecs: 1000});
const agent = agentFor();
function postTo(url, agent, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(url, {method: 'POST', agent, timeout: 8000,
      headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'user-agent': UA}}, res => {
      let s = ''; res.setEncoding('utf8'); res.on('data', c => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch {} resolve({status: res.statusCode, json}); });
    });
    req.on('timeout', () => req.destroy(Error('timeout'))); req.on('error', reject); req.end(data);
  });
}
const postRaw = body => postTo(RPC, agent, body);
// --dry can never send: the transport itself refuses eth_sendRawTransaction.
const post = DRY ? noSend(postRaw) : postRaw;
const sendNodes = SEND_NODES.map(n => { const a = n.url === RPC.href.replace(/\/$/, '') ? agent : agentFor(), p = body => postTo(new URL(n.url), a, body);
  return {name: n.name, post: DRY ? noSend(p) : p, warm: () => Promise.all([0, 1, 2, 3, 4].map(() => p({jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: []}).catch(() => null)))}; });
const call = async batch => { const r = await post(batch); if (!Array.isArray(r.json)) throw Error(`RPC HTTP ${r.status}`); return r.json; };
const rpc = async calls => { const ans = await call(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})));
  const by = new Map(ans.map(a => [a.id, a])); return calls.map((_, id) => { const a = by.get(id);
    if (a?.error && !(a.error.code === 3 || /revert/i.test(a.error.message || ''))) throw Error('RPC: ' + String(a.error.message).slice(0, 120));
    return a && !a.error ? a.result : null; }); };
const latest = async () => { const [b] = await rpc([['eth_getBlockByNumber', ['latest', false]]]); return {timestamp: Number(BigInt(b.timestamp)), at: Date.now()}; };
// Warming opens every send node's five sockets; the clock samples come from RH_RPC's.
const warm = async () => { const [own] = await Promise.all([Promise.all([0, 1, 2, 3, 4].map(() => latest().catch(() => null))), ...sendNodes.filter(n => n.name !== 'official').map(n => n.warm())]); return own; };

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
  const sims = await simulate(txs, {call, time}), verdicts = await checkWallets(txs, {rpc, call, time});
  console.log(JSON.stringify({dry: true, sent: 0, nftContract: job.nftContract, startTime: job.startTime, startsAt: inET(job.startTime),
    stage: r.drop ? {mintPriceEth: ethText(r.drop.mintPrice), startTime: r.drop.startTime, open: r.now >= r.drop.startTime, maxPerWallet: r.drop.maxPerWallet} : null,
    refusal: no, simulatedAt: time ? 'the stage start (block-time override)' : 'now',
    txs: txs.map((t, i) => ({from: t.from, hash: t.hash, chainId: Number(t.chainId), nonce: Number(t.nonce), to: t.to, valueWei: t.value.toString(),
      gas: t.gas.toString(), maxFeePerGas: t.maxFeePerGas.toString(), simulation: sims[i].ok ? 'ok' : (sims[i].unknown ? 'refused by the node: ' : 'reverts: ') + sims[i].reason,
      wallet: verdicts.get(t.hash).kind, ...(verdicts.get(t.hash).reason ? {reason: verdicts.get(t.hash).reason} : {}),
      prefire: prefireDecisions(new Map([[t.hash, verdicts.get(t.hash)]])).get(t.hash)?.skip ? 'dropped' : 'sent'}))}, null, 2));
}

// One open: every due job with the same start fires together, so the batches share the window instead of racing each other.
async function runGroup(startTime, jobs) {
  // The guards: the box's RPC-heavy timers must still carry their mint-open guard line (jc-jobs is shared and could be reset).
  const lost = guardsMissing(GUARDED_SCRIPTS, {readFile: readFileSync});
  log(lost.length ? {guards: `${GUARDED_SCRIPTS.length - lost.length} of ${GUARDED_SCRIPTS.length} carry the mint-open guard`, lost} : {guards: `all ${GUARDED_SCRIPTS.length} carry the mint-open guard`});
  // About a minute before: the fee first (a payment withdrawn before the open means the job is not sent), then the pre-fire
  // simulation: every wallet's nonce and balance and every signed mint simulated at the start;
  // a used nonce or a reverting mint is dropped with its reason now, while the seconds before the open stay quiet.
  const drop = new Map(), withdrawn = new Set();
  for (const job of jobs) {
    job.all = job.txs; // every mint of the job, by its index, for the fee chunks
    const pay = await paymentStillGood(job.payment, {rpc});
    if (!pay.ok) { withdrawn.add(job.id); log({job: job.id, aborted: 'payment withdrawn: ' + pay.reason});
      await report({job: job.id, status: 'aborted', note: 'not sent: ' + pay.reason, payment: (job.payment || []).map(p => ({part: p.part, status: 'void', error: 'withdrawn before the open: ' + pay.reason}))}); continue; }
    job.txs = job.txs.filter(t => t.status !== 'skipped'); // wallets the re-simulation already found used (charged, never sent)
    try { const txs = job.txs.map(t => decodeMintTx(t.raw)), decisions = prefireDecisions(await checkWallets(txs, {rpc, call, time: startTime}));
      for (const [h, d] of decisions) drop.set(h, d);
      log({job: job.id, prefire: txs.length, dropped: [...decisions.values()].filter(d => d.skip).length}); }
    catch (e) { log({job: job.id, prefire: 'could not run', why: e.message}); }
  }
  jobs = jobs.filter(j => !withdrawn.has(j.id));
  if (!jobs.length) return;
  // 10 s before: the lock, so the box's other RPC-heavy timers stay off the official node until 20 s after the open.
  const lock = {until: startTime * 1000 + 20_000, startTime};
  await sleep(startTime * 1000 - 10_000 - Date.now());
  try { writeLock(LOCK, lock, {writeFile: writeFileSync, rename: renameSync}); } catch (e) { log({lock: 'not written', why: e.message}); }
  // About 8 s before: still waiting (not cancelled by its payer: cancelling closes 15 s before), and the stage again (start, price,
  // fee recipient, one simulated mint), retried until 3 s before if reads fail.
  await sleep(startTime * 1000 - 8000 - Date.now());
  const live = [];
  for (const job of jobs) {
    const now = await fetch(`${WORKER}/mint/jobs/${job.id}`, {signal: AbortSignal.timeout(4000)}).then(r => r.ok ? r.json() : null).catch(() => null);
    if (now && !['queued', 'resign_needed'].includes(now.status)) { log({job: job.id, skipped: `the job is ${now.status}`}); continue; }
    const pf = await checkBeforeFire(job, {rpc, call, until: startTime * 1000 - 3000});
    if (pf.abort) { log({job: job.id, aborted: pf.abort}); await report({job: job.id, status: 'aborted', note: pf.abort, payment: (job.payment || []).map(p => ({part: p.part, status: 'waived', error: 'the job was not sent: ' + pf.abort}))}); continue; }
    log({job: job.id, recheck: pf.rechecked ? 'ok' : 'could not read the chain; firing the mints checked when stored', ...(pf.why && !pf.rechecked ? {why: pf.why} : {}), ...(pf.warning ? {warning: pf.warning} : {}),
      txs: pf.txs.length, dropped: pf.txs.filter(t => drop.get(t.hash)?.skip).length, startsAt: inET(startTime)});
    live.push({job, pf});
  }
  // The firing report must apply (the job still queued, so never a cancelled or replaced one) before a job is sent and settled.
  // If the worker can't be reached the mints still go out (not sending is a certain miss), but its fee is not settled: settling
  // waits for a job the worker confirmed.
  const confirmed = new Set();
  for (const {job, pf} of [...live]) {
    const r = await report({job: job.id, status: 'firing', ...(pf.warning ? {note: pf.warning} : {})});
    if (r?.applied === false) { log({job: job.id, skipped: 'the worker would not move it to firing (cancelled or replaced)'}); live.splice(live.findIndex(x => x.job.id === job.id), 1); }
    else if (r?.applied === true) confirmed.add(job.id);
    else log({job: job.id, firing: 'the worker could not confirm the job; its mints go out, its fee is held'});
  }
  if (live.length) {
    const sends = live.flatMap(({job, pf}) => pf.txs.map((t, k) => ({job: job.id, raw: job.txs[k].raw, hash: t.hash, i: job.txs[k].i, drop: drop.get(t.hash)?.skip ? drop.get(t.hash) : null})));
    const go = sends.filter(s => !s.drop);
    // The chain's clock; if it cannot be read at all, fire 2 s after the start by the box's clock (never earlier).
    const sync = await waitForStart({startTime, latest, warm}).catch(async e => { log({startTime, clock: e.message, fallback: 'box clock + 2 s'});
      await sleep(startTime * 1000 + 2000 - Date.now()); return {fireAt: startTime * 1000 + 2000, offsetMs: null}; });
    const fired = await fireAll(go.map(s => s.raw), {nodes: sendNodes});
    log({startTime, fired: go.length, ok: fired.filter(f => f.sent).length, byNode: fired.byNode, offsetMs: sync.offsetMs, lateMs: Date.now() - sync.fireAt});
    fired.forEach((f, k) => log({job: go[k].job, hash: f.hash, sent: f.sent, ...(f.error ? {error: f.error} : {})}));
    const byHash = new Map(fired.map(f => [f.hash, f]));
    for (const {job} of live) {
      // The fee, at once (before the receipts, so the payer can't pull the USDG or cancel in between): each wallet's reason, then
      // each chunk of up to 50 wallets settled unless the City failed one of its mints.
      const fees = job.all.map(t => { const s = sends.find(x => x.job === job.id && x.i === t.i);
        return feeReason({preSkipped: t.status === 'skipped', drop: s?.drop || null, send: s && !s.drop ? byHash.get(s.hash) : null}); });
      const decisions = chunkDecisions(fees, job.payment), hold = !confirmed.has(job.id);
      const settled = hold ? [] : await settlePayments(job.id, (job.payment || []).filter(p => decisions.find(d => d.part === p.part)?.settle));
      const payment = hold ? [] : decisions.map(d => d.settle ? settled.find(x => x.part === d.part) : {part: d.part, status: 'waived', error: d.reason});
      log({job: job.id, payment});
      const mine = sends.filter(s => s.job === job.id);
      await report({job: job.id, status: 'sent', payment, txs: job.all.map(t => { const s = mine.find(x => x.i === t.i), fee = fees[job.all.indexOf(t)];
        if (!s) return {hash: t.hash, status: 'skipped', error: t.error || 'the wallet had already sent another transaction', fee};
        if (s.drop) return {hash: s.hash, status: s.drop.status, error: s.drop.reason, fee};
        const f = byHash.get(s.hash); return f.sent ? {hash: s.hash, status: 'sent', fee} : {hash: s.hash, status: 'failed', error: f.error, fee}; })});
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
  // The lock lasts until 20 s after the open, then goes (only if it is still this open's lock).
  await sleep(lock.until - Date.now());
  clearLock(LOCK, lock, {readFile: readFileSync, unlink: unlinkSync});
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
