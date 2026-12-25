// The box mint sender's core (KB 12-04, "hire a Cat to mint"); the commands are scripts/mint-sender.mjs (at the open) and
// scripts/mint-resim.mjs (every few minutes before it). Everything here runs over an injected transport, so the batching, the
// 429 retry, the clock sync, the wallet checks, the settlement and the receipt reads are tested with a fake RPC
// (mint-sender.test.mjs). Not imported by the worker.
//
// Measured from the box against the official RPC (12-04): five parallel JSON-RPC batches of 100 eth_sendRawTransaction each,
// 500 sends, took 373 ms; more requests in the same window are refused with 429. So the sender fires batches of 100 on kept-open
// connections (five sockets, warmed just before the open), retries a refused batch once after 150 ms, and stays quiet for the
// second before the open so the window is spent on the mints.
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {decodeMintTx, readMintPublic, mintTxProblem, settlementRequest, FACILITATOR_CEILING_MICRO, USDG, CHUNK_WALLETS, chunkOfPart} from './mint-queue.mjs';
import {readDrop, dropRefusal, inET} from './mint-plan.mjs';

export const BATCH = 100, RETRY_429_MS = 150;
const sleeper = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
export const chunk = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
export const txHash = raw => '0x' + bytesToHex(keccak_256(hexToBytes(String(raw).replace(/^0x/, ''))));
const hexq = v => '0x' + BigInt(v).toString(16);

// A transport for --dry: any eth_sendRawTransaction in a request is refused before it leaves the box.
export function noSend(post) {
  return body => (Array.isArray(body) ? body : [body]).some(x => x?.method === 'eth_sendRawTransaction')
    ? Promise.reject(Object.assign(Error('dry run: eth_sendRawTransaction is never sent'), {dry: true})) : post(body);
}

// The nodes a send goes to (KB 12-04): the official node and publicnode both reach the same sequencer, so the same signed
// transaction from several of them is harmless (one lands; the others answer "already known" or "nonce too low").
// drpc is left out: its free plan refuses any batch of more than 3, so it took 0 of 500 in every burst test (12-04).
export const SEND_NODES = [{name: 'official', url: 'https://rpc.mainnet.chain.robinhood.com'}, {name: 'publicnode', url: 'https://robinhood-rpc.publicnode.com'}];
const ACCEPTED = /already known|known transaction/i, NONCE_LOW = /nonce too low|nonce has already been used/i;

/// Fires every raw in JSON-RPC batches of `size`, all at once. nodes: [{name, post}] with post(body) -> {status, json} (one HTTP
/// POST on that node's kept-open connections); a lone `post` is one node. Each batch goes to every node in parallel. A raw is
/// accepted if any node returned its hash or "already known"; a node's "nonce too low" for a raw another node accepted is that
/// same acceptance. A node's 429 or network error is not a failure while another node answered: a batch is retried, once after
/// retryMs, only when every node refused it, and on the nodes that didn't answer 429 (all of them if every node did). Each
/// raw's hash is computed here, so a lost answer can still be looked up. Returns, in order, {hash, sent, error?, nodes?}; the
/// array's `byNode` holds each node's count of accepted raws and refused batches.
export async function fireAll(raws, {post, nodes = post ? [{name: 'rpc', post}] : [], sleep = sleeper, size = BATCH, retryMs = RETRY_429_MS} = {}) {
  const items = raws.map((raw, i) => ({raw, i, hash: txHash(raw)})), out = new Array(items.length);
  const byNode = Object.fromEntries(nodes.map(n => [n.name, {accepted: 0, batches: 0, http429: 0, failed: 0}]));
  // A node refused a batch when it answered 429, any other HTTP error (drpc's free plan answers 400 to a batch of more than 3,
  // read 12-04), nothing at all, or something that isn't a list of answers. Only answered batches count.
  const refused = res => res.status === 429 || !(res.status >= 200 && res.status < 300) || !Array.isArray(res.json);
  const send = (n, body) => n.post(body).catch(e => ({status: 0, error: e})).then(res => { const st = byNode[n.name]; st.batches++;
    if (res.status === 429) st.http429++; else if (refused(res)) st.failed++; return res; });
  await Promise.all(chunk(items, size).map(async part => {
    const body = part.map(x => ({jsonrpc: '2.0', id: x.i, method: 'eth_sendRawTransaction', params: [x.raw]}));
    let answers = await Promise.all(nodes.map(n => send(n, body))), retried = false;
    if (answers.every(refused)) {
      retried = true; await sleep(retryMs);
      const again = nodes.map((n, k) => answers[k].status !== 429 ? k : -1).filter(k => k >= 0), targets = again.length ? again : nodes.map((_, k) => k);
      const next = await Promise.all(targets.map(k => send(nodes[k], body))); targets.forEach((k, j) => { answers[k] = next[j]; });
    }
    const maps = answers.map(res => new Map(!refused(res) ? res.json.map(x => [x?.id, x]) : []));
    for (const x of part) {
      const per = maps.map(m => m.get(x.i)), ok = per.map(r => !!r && (!r.error || ACCEPTED.test(String(r.error.message || ''))));
      ok.forEach((v, k) => { if (v) byNode[nodes[k].name].accepted++; });
      if (ok.some(Boolean)) { const known = per.every((r, k) => !ok[k] || r.error);
        out[x.i] = {hash: x.hash, sent: true, nodes: nodes.filter((_, k) => ok[k]).map(n => n.name), ...(known ? {note: 'already known'} : {}), ...(retried ? {retried} : {})}; continue; }
      // Not accepted anywhere: the node's own reason first (funds, nonce, gas), else how the batch failed.
      const own = per.find(r => r?.error && !NONCE_LOW.test(String(r.error.message || ''))) || per.find(r => r?.error);
      const http = answers.every(res => res.status === 429) ? 'rate limited (HTTP 429), also on the retry'
        : answers.find(res => res.error) ? 'network: ' + String(answers.find(res => res.error).error.message).slice(0, 120) : `no node answered for it (HTTP ${answers.map(res => res.status).join('/')})`;
      out[x.i] = {hash: x.hash, sent: false, error: own ? String(own.error.message || 'refused').slice(0, 200) : http};
    }
  }));
  out.byNode = byNode;
  return out;
}

/// Polls receipts in batches of `size` until each has one or `timeoutMs` passes: minted (status 1), reverted (0), or pending.
export async function pollReceipts(hashes, {post, sleep = sleeper, now = Date.now, everyMs = 500, timeoutMs = 60_000, size = BATCH} = {}) {
  const left = new Set(hashes), got = new Map(), until = now() + timeoutMs;
  for (;;) {
    for (const part of chunk([...left], size)) {
      const res = await post(part.map((h, id) => ({jsonrpc: '2.0', id, method: 'eth_getTransactionReceipt', params: [h]}))).catch(() => null);
      for (const r of Array.isArray(res?.json) ? res.json : []) {
        const h = part[r?.id], rc = r?.result;
        if (h && rc && /^0x[01]$/.test(rc.status || '')) { got.set(h, {status: rc.status === '0x1' ? 'minted' : 'reverted', block: Number(BigInt(rc.blockNumber)), gasUsed: BigInt(rc.gasUsed || 0).toString()}); left.delete(h); }
      }
    }
    if (!left.size || now() >= until) break;
    await sleep(everyMs);
  }
  for (const h of left) got.set(h, {status: 'pending'});
  return got;
}

// The chain's clock from its blocks. A block stamped T seconds existed before its answer reached us at local time t, so the
// chain's clock at t was at least T s: (chain − local) >= T·1000 − t. The largest bound over many samples is a lower bound on
// the offset, tightest just after a second ticks over (blocks come about every 101 ms). Firing when local + bound reaches the
// start means the chain's clock has certainly reached it: never early. Early is the costly side: SeaDrop reverts a mint before
// startTime, and a reverted mint still lands, spends gas and uses up the wallet's only signed nonce. Late is by about one
// block plus one sampling interval and the answer's travel time.
export const offsetBound = samples => samples.reduce((m, s) => Math.max(m, s.timestamp * 1000 - s.at), -Infinity);

/// latest() -> {timestamp (s), at (local ms when the answer arrived)}; warm() -> the same from five parallel reads, which opens
/// the five sockets the mints go out on. Samples from syncMs before the open until quietMs before it, then sleeps to the start.
export async function waitForStart({startTime, latest, warm, now = Date.now, sleep = sleeper, sampleMs = 100, syncMs = 4000, quietMs = 1000, marginMs = 0}) {
  const samples = [], take = async () => { try { samples.push(await latest()); } catch {} };
  for (let i = 0; i < 5 && !samples.length; i++) { await take(); if (!samples.length) await sleep(200); }
  if (!samples.length) throw Error('Could not read the chain\'s clock.');
  const fireAt = () => startTime * 1000 - offsetBound(samples) + marginMs;
  await sleep(fireAt() - syncMs - now());
  while (now() < fireAt() - quietMs) { await take(); await sleep(Math.min(sampleMs, fireAt() - quietMs - now())); }
  if (warm) { try { samples.push(...(await warm()).filter(Boolean)); } catch {} }
  // A timer can wake a millisecond before its time (seen live, 12-04): sleep again until the fire time has truly passed.
  for (const at = fireAt(); now() < at;) await sleep(Math.max(1, at - now()));
  return {firedAt: now(), fireAt: fireAt(), offsetMs: offsetBound(samples), samples: samples.length};
}

// SeaDrop's errors by selector, for a readable reason when a simulated mint reverts.
const REVERTS = {'0x13da22f2': 'NotActive (the stage is not open at that time)', '0x0d35e921': 'IncorrectPayment', '0xedc01273': 'MintQuantityExceedsMaxMintedPerWallet',
  '0xe12d2314': 'MintQuantityExceedsMaxSupply', '0xb98dabea': 'MintQuantityExceedsMaxTokenSupplyForStage', '0xf477d26f': 'FeeRecipientNotAllowed',
  '0x5136e8d5': 'FeeRecipientCannotBeZeroAddress', '0x3f009769': 'CreatorPayoutAddressCannotBeZeroAddress', '0x1fe7da08': 'PayerNotAllowed', '0x198441cb': 'MintQuantityCannotBeZero'};
export const revertReason = e => { const d = String(e?.data ?? '').slice(0, 10).toLowerCase(); return REVERTS[d] || String(e?.message || 'reverted').slice(0, 160); };

/// Decodes each signed mint and simulates it with eth_call from its own wallet: a balance override (value + gas × max fee), and
/// the block time set to the stage start when it hasn't opened. Never sends. call(batch) -> raw JSON-RPC answers.
/// ok: true, or ok: false with the revert's reason; unknown: true when the node gave no verdict (an error that is not a revert).
export async function simulate(txs, {call, time}) {
  const out = [];
  for (const part of chunk(txs, BATCH)) {
    const answers = await call(part.map((t, id) => ({jsonrpc: '2.0', id, method: 'eth_call', params: [
      {from: t.from, to: t.to, data: t.data, value: hexq(t.value), gas: hexq(t.gas)}, 'latest',
      {[t.from]: {balance: hexq(t.value + t.gas * t.maxFeePerGas)}}, ...(time ? [{time: hexq(time)}] : [])]})));
    const byId = new Map((Array.isArray(answers) ? answers : []).map(a => [a?.id, a]));
    part.forEach((t, id) => { const a = byId.get(id), e = a?.error, reverted = e && (e.code === 3 || /revert/i.test(String(e.message || '')));
      out.push(a && !e ? {from: t.from, hash: t.hash, ok: true} : reverted ? {from: t.from, hash: t.hash, ok: false, reason: revertReason(e)}
        : {from: t.from, hash: t.hash, ok: false, unknown: true, reason: e ? String(e.message || e.code).slice(0, 120) : 'no answer'}); });
  }
  return out;
}

/// The stage as it is just before the open. A creator can move the start or change the price after a job was stored, and then
/// every signed mint would revert together, so the job is aborted: {abort}. A read that fails throws instead (checkBeforeFire
/// retries it), because a failed read is not a reason to give up the mint.
/// job: {nftContract, startTime, txs: [{raw}]}; rpc(calls) -> results (null for a revert); call(batch) -> raw answers.
export async function recheck(job, {rpc, call}) {
  let txs; try { txs = job.txs.map(t => decodeMintTx(t.raw)); } catch (e) { return {abort: 'a signed transaction no longer decodes: ' + e.message}; }
  const r = await readDrop(job.nftContract, {rpc, probe: txs[0].from});
  if (r.now == null) throw Error('the chain head did not answer');
  const maxQ = txs.reduce((m, t) => Math.max(m, Number(readMintPublic(t.data)?.quantity ?? 1n)), 1);
  const no = dropRefusal(r, maxQ); if (no) return {abort: `${no.code}: ${no.error}`};
  if (r.drop.startTime !== job.startTime) return {abort: `the stage start moved to ${r.drop.startTime} (${inET(r.drop.startTime)})`};
  for (const t of txs) { const p = mintTxProblem(t, job.nftContract, {...r, baseFee: null}); if (p) return {abort: `${p[0]}: ${p[1]}`}; }
  const [first] = await simulate([txs[0]], {call, time: r.now < r.drop.startTime ? r.drop.startTime : null});
  // The node refusing the signed gas limit is a verdict for now, not for the open: the L1 data part of gas moves both ways, and a
  // refused mint is never charged. It fires anyway, with the warning in the job's report so the buyer can sign again.
  if (first.unknown && /intrinsic gas too low|out of gas/i.test(first.reason)) return {txs, drop: r.drop, warning: 'the node says the signed gas limit is under the gas this mint needs right now (' + first.reason + '); firing anyway: sign again with more gas'};
  if (first.unknown) throw Error('the simulated mint got no verdict: ' + first.reason);
  if (!first.ok) return {abort: 'a simulated mint at the start reverts: ' + first.reason};
  return {txs, drop: r.drop};
}

/// recheck, retried every retryMs while reads fail, until `until` (local ms; a few seconds before the open). Aborts only on a
/// check that really failed. If the chain could not be read in time it still fires: the signed mints were checked when the job
/// was stored, and not firing is a certain miss. Returns {abort} or {txs, rechecked, why?}.
export async function checkBeforeFire(job, {rpc, call, until, now = Date.now, sleep = sleeper, retryMs = 400}) {
  let why = 'no attempt';
  for (let i = 0; i === 0 || now() < until; i++) {
    try { const r = await recheck(job, {rpc, call}); return r.abort ? r : {...r, rechecked: true}; }
    catch (e) { why = String(e?.message || e).slice(0, 160); }
    if (now() + retryMs >= until) break;
    await sleep(retryMs);
  }
  try { return {txs: job.txs.map(t => decodeMintTx(t.raw)), rechecked: false, why}; } catch (e) { return {abort: 'a signed transaction no longer decodes: ' + e.message}; }
}

/// Each wallet as it stands: its nonce on chain (eth_call ignores nonces, so it is read on its own), its balance, and its signed
/// mint simulated with its own gas limit from its own wallet (a balance override, and the block time set to the stage start
/// when it hasn't opened). Batches of 50 wallets (100 calls) and 100 simulations a request, the sizes measured on the official
/// node. A failed read leaves those wallets 'unknown'. Returns Map hash -> {kind, reason}, kind one of:
///   ok, used (nonce no longer 0: it can never land), unfunded (needs ETH), gas (signed with too little gas for now),
///   revert (the mint itself would revert), unknown (the node gave no verdict).
export async function checkWallets(txs, {rpc, call, time, size = 50}) {
  const out = new Map(txs.map(t => [t.hash, {kind: 'unknown', reason: 'not read'}]));
  for (const part of chunk(txs, size)) {
    let got; try { got = await rpc(part.flatMap(t => [['eth_getTransactionCount', [t.from, 'latest']], ['eth_getBalance', [t.from, 'latest']]])); } catch { continue; }
    part.forEach((t, k) => { const nonce = got[2 * k], bal = got[2 * k + 1], need = t.value + t.gas * t.maxFeePerGas;
      if (nonce != null && BigInt(nonce) !== 0n) out.set(t.hash, {kind: 'used', reason: 'This wallet already sent another transaction, so its signed mint can never land. Use a fresh wallet.'});
      else if (bal != null && BigInt(bal) < need) out.set(t.hash, {kind: 'unfunded', reason: `Not funded yet: it needs ${Number(need) / 1e18} ETH (the mint price plus its gas cap) before the open.`, needWei: need.toString()});
      else if (nonce != null && bal != null) out.set(t.hash, {kind: 'ok'}); });
  }
  const sims = await simulate(txs, {call, time}).catch(() => []);
  sims.forEach((r, i) => { const t = txs[i], was = out.get(t.hash);
    if (was.kind === 'used') return;
    // Too little gas shows two ways (read live 12-04): "intrinsic gas too low" is refused by the node before inclusion, at no
    // cost; "out of gas" (or a bare revert) would land, fail and spend the wallet's gas and its only nonce.
    const v = r.ok ? null : /intrinsic gas too low/i.test(r.reason || '') ? {kind: 'gas', reason: 'Signed with too little gas for the network\'s current data cost. Plan again and sign this mint again with the new gas limit.'}
      : /out of gas/i.test(r.reason || '') ? {kind: 'revert', reason: 'Signed with too little gas: it would run out of gas and fail on chain. Plan again and sign this mint again with the new gas limit.'}
      : r.unknown ? {kind: 'unknown', reason: r.reason} : {kind: 'revert', reason: plainRevert(r.reason)};
    if (v) out.set(t.hash, v.kind === 'unknown' && was.kind !== 'unknown' ? was : v); });
  return out;
}
const plainRevert = reason => /IncorrectPayment/.test(reason) ? 'The mint price changed. Plan again and sign this mint again at the new price.'
  : /MaxMintedPerWallet/.test(reason) ? 'This wallet can\'t mint that many: it already minted here or the per-wallet limit dropped. Use a fresh wallet or a smaller quantity.'
  : /MaxSupply|MaxTokenSupplyForStage/.test(reason) ? 'The collection would be minted out before this mint.'
  : /FeeRecipient/.test(reason) ? 'The drop changed its allowed fee recipients. Plan again and sign this mint again.'
  : /NotActive/.test(reason) ? 'The stage is not open at its start time any more (the drop changed). Plan again.'
  : /^execution reverted$|^reverted$/i.test(String(reason)) ? 'The mint would fail on chain without a reason (most often too little gas). Plan again and sign this mint again.'
  : 'The mint would revert: ' + String(reason).slice(0, 120);

/// The pre-fire decision, made when the job is fetched (about a minute before the open): wallets whose mint can never land
/// (nonce used) or would revert and spend gas are dropped, with the reason; a mint the node would refuse for gas, or a wallet
/// not funded yet, is still sent (a refusal costs nothing, and the gas or the funding may change before the open).
/// Returns Map hash -> {skip, status?, reason}.
export function prefireDecisions(verdicts) {
  const out = new Map();
  for (const [h, v] of verdicts) {
    if (v.kind === 'used') out.set(h, {skip: true, kind: v.kind, status: 'skipped', reason: v.reason});
    else if (v.kind === 'revert') out.set(h, {skip: true, kind: v.kind, status: 'failed', reason: 'Not sent: ' + v.reason});
    else if (v.kind === 'gas' || v.kind === 'unfunded') out.set(h, {skip: false, kind: v.kind, reason: v.reason});
  }
  return out;
}

/// The re-simulation's updates for one queued job: resign_needed (with the plain reason) for a mint that would revert or was
/// signed with too little gas; queued again once it passes; skipped for a wallet whose nonce is used; a wallet not funded yet
/// stays queued with that note. A wallet the node gave no verdict on is left as it is.
/// job: {nftContract, startTime, txs: [{raw, hash, status}]}; returns [{hash, status, error}] for the worker's report.
export async function resimulate(job, {rpc, call, now = Date.now}) {
  const live = job.txs.filter(t => t.status !== 'skipped').map(t => { try { return decodeMintTx(t.raw); } catch { return null; } }).filter(Boolean);
  if (!live.length) return [];
  const time = Math.floor(now() / 1000) < job.startTime ? job.startTime : null;
  const verdicts = await checkWallets(live, {rpc, call, time});
  // Only rows whose status or reason changed are reported: a round over 50 jobs of 500 mints must not rewrite 25,000 rows.
  const now0 = new Map(job.txs.map(t => [t.hash, {status: t.status, error: t.error ?? null}])), updates = [];
  for (const t of live) { const v = verdicts.get(t.hash);
    if (v.kind === 'unknown') continue;
    const u = v.kind === 'used' ? {hash: t.hash, status: 'skipped', error: v.reason} : v.kind === 'gas' || v.kind === 'revert' ? {hash: t.hash, status: 'resign_needed', error: v.reason}
      : {hash: t.hash, status: 'queued', error: v.kind === 'unfunded' ? v.reason : null};
    const was = now0.get(t.hash);
    if (!was || was.status !== u.status || was.error !== u.error) updates.push(u); }
  return updates;
}

/// The fee, per wallet (KB 12-04): charge for what the buyer's own wallets did, waive for what the City failed to do.
///   CHARGE: sent (accepted by the node; a mint that then reverts on chain was still sent); the wallet's nonce already used; the
///           wallet unfunded or swept; another transaction from it pending.
///   WAIVE:  the City failed it: never sent (dropped before the open as a mint that would revert, or the send failed after the
///           429 retry or on the network), refused for "intrinsic gas too low" (the queue refuses any mint signed under the plan's
///           gas limit, so at the open that is the network moving), the network fee rising past the signed cap, or any other refusal.
/// drop: the pre-fire decision for it (or null); send: fireAll's result (or null when not sent); preSkipped: the re-simulation had
/// already found its nonce used. Returns 'charge: <why>' or 'waive: <why>'.
export function feeReason({drop = null, send = null, preSkipped = false} = {}) {
  if (preSkipped || drop?.kind === 'used' || /already sent another transaction/.test(drop?.reason || '')) return 'charge: the wallet had already sent another transaction (its nonce was used)';
  if (drop) return 'waive: not sent: ' + String(drop.reason || 'the mint would have reverted').replace(/^Not sent: /, '').slice(0, 150);
  if (!send) return 'waive: never sent';
  if (send.sent) return 'charge: sent';
  const e = String(send.error || '');
  if (/insufficient funds|insufficient balance/i.test(e)) return 'charge: the wallet was not funded at the open';
  if (/nonce too low|nonce has already been used|invalid nonce/i.test(e)) return 'charge: the wallet had already sent another transaction (its nonce was used)';
  if (/underpriced|already in (the )?(mempool|pool)|replacement transaction/i.test(e)) return 'charge: another transaction from the wallet was pending';
  if (/intrinsic gas too low/i.test(e)) return 'waive: the network\'s gas moved past the checked limit at the open';
  if (/429|network:|timeout|HTTP \d|no answer|dry run/i.test(e)) return 'waive: the send failed after the retry';
  if (/max fee per gas less than block base fee|fee cap/i.test(e)) return 'waive: the network fee rose past the signed cap';
  return 'waive: the node refused it: ' + e.slice(0, 120);
}

/// Per chunk of up to 50 wallets (in the job's order): settle when none of its wallets has a waive reason, otherwise waive the
/// chunk. fees: the job's per-wallet fee reasons, by index; payment: the stored authorizations [{part, authorization, ...}], a
/// chunk's being those with chunkOfPart(part) = its index (a re-signed chunk can hold a carried one and a top-up).
/// Returns, per authorization, [{part, chunk, settle, reason?}].
export function chunkDecisions(fees, payment, {chunkWallets = CHUNK_WALLETS} = {}) {
  return (payment || []).map(p => {
    const chunk = chunkOfPart(p.part), mine = fees.slice(chunk * chunkWallets, (chunk + 1) * chunkWallets), waived = mine.filter(f => String(f).startsWith('waive:'));
    if (!mine.length) return {part: p.part, chunk, settle: false, reason: 'the chunk has no mints'};
    return waived.length ? {part: p.part, chunk, settle: false, reason: `${waived.length} of ${mine.length} mints in wallets ${chunk * chunkWallets + 1}-${chunk * chunkWallets + mine.length} were the City's to send and weren't (${waived[0].slice(7, 90)})`}
      : {part: p.part, chunk, settle: true};
  });
}

/// The job's payment, still good about a minute before the open: the payer still holds the fee in USDG and no authorization was
/// cancelled or used (authorizationState). A buyer who withdraws the fee before the open (cancelAuthorization, or moving the
/// USDG) would get the mints for nothing, so such a job is aborted instead. One read. A read that fails says nothing (ok).
/// payment: [{authorization, signature}]; returns {ok: true} or {ok: false, reason}.
export async function paymentStillGood(payment, {rpc}) {
  if (!payment?.length) return {ok: false, reason: 'the job has no payment'};
  const payer = String(payment[0].authorization.from).toLowerCase(), aw = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const total = payment.reduce((s, p) => s + BigInt(p.authorization.value), 0n);
  let got; try { got = await rpc([['eth_call', [{to: USDG, data: '0x70a08231' + aw(payer)}, 'latest']],
    ...payment.map(p => ['eth_call', [{to: USDG, data: '0xe94a0102' + aw(payer) + String(p.authorization.nonce).toLowerCase().slice(2)}, 'latest']])]); } catch { return {ok: true, unread: true}; }
  if (typeof got[0] === 'string' && got[0].length > 2 && BigInt(got[0]) < total) return {ok: false, reason: `the paying wallet no longer holds the fee (${Number(BigInt(got[0])) / 1e6} of ${Number(total) / 1e6} USDG)`};
  if (got.slice(1).some(x => typeof x === 'string' && x.length > 2 && BigInt(x) !== 0n)) return {ok: false, reason: 'the fee authorization was cancelled or used before the open'};
  return {ok: true};
}

/// Settles chunks through the City's facilitator, the same /verify then /settle the worker's x402Charge makes, at once (the
/// payer can't move the USDG or cancel the authorization while the receipts are awaited). A failure the payer caused (the balance
/// short, the authorization used or cancelled) is marked refuse: the payer is refused future jobs. fetcher(url, init) -> Response.
/// Returns [{part, status: settled|failed, tx?, error?, refuse?}].
const PAYER_CAUSED = /insufficient|balance|nonce|used|cancel/i;
export async function settlePayments(job, payment, {fetcher = fetch, timeoutMs = 15000} = {}) {
  const out = [];
  for (const p of payment || []) {
    if (BigInt(p.authorization.value) > BigInt(FACILITATOR_CEILING_MICRO)) {
      out.push({part: p.part, status: 'failed', error: `over the facilitator's ${FACILITATOR_CEILING_MICRO / 1e6} USDG ceiling: only the direct transferWithAuthorization path (a funded relayer, not wired) can settle it`}); continue; }
    const req = settlementRequest(p, {job});
    const call = (url) => fetcher(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(req.body), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)})
      .then(r => r.json()).catch(e => ({error: String(e?.message || e), network: true}));
    const v = await call(req.verify);
    if (v?.isValid !== true) { const why = String(v?.invalidReason || v?.error || 'not valid'); out.push({part: p.part, status: 'failed', error: 'verify: ' + why.slice(0, 160), ...(!v?.network && PAYER_CAUSED.test(why) ? {refuse: true} : {})}); continue; }
    const st = await call(req.settle);
    if (st?.success === true && /^0x[0-9a-f]{64}$/i.test(st.transaction || '')) { out.push({part: p.part, status: 'settled', tx: st.transaction}); continue; }
    const why = String(st?.errorReason || st?.error || 'not settled');
    out.push({part: p.part, status: 'failed', error: 'settle: ' + why.slice(0, 160), ...(!st?.network && PAYER_CAUSED.test(why) ? {refuse: true} : {})});
  }
  return out;
}

// The 22 timer scripts that carry the mint-open guard (installed 12-04 by scripts/mint-lock-guard.mjs). Most sit in the shared
// jc-jobs repo, which could be reset; the sender checks before each open that each still has its guard line, and logs any that lost it.
export const GUARDED_SCRIPTS = ['/srv/njc/jobs/wire/record-sweep.mjs', '/srv/njc/jobs/wire/approvals-sweep.mjs', '/srv/njc/jobs/wire/wire-records.mjs',
  '/srv/njc/jobs/base-watch/watch.mjs', '/srv/njc/jobs/jc-jobs/cat1/tg-market/score.mjs', '/srv/njc/jobs/jc-jobs/city-economy-push.mjs',
  '/srv/njc/jobs/jc-jobs/create/create-watch.mjs', '/srv/njc/jobs/ops-bot/refill.sh', '/srv/njc/jobs/releases/group-lab/0541e08ea348318c5a22385948f44614d89d98b7/goplus/feed.mjs',
  '/srv/njc/jobs/jc-jobs/group-lab/runner.mjs', '/srv/njc/jobs/signals/jazz-buys.mjs', '/srv/njc/jobs/jc-jobs/judge-watch/judge-watch.mjs',
  '/srv/njc/jobs/jc-jobs/judged-fri/judged-job.mjs', '/srv/njc/jobs/jc-jobs/optimistic-keeper/keeper.mjs', '/srv/njc/jobs/jc-jobs/cat1/p28-budget.mjs',
  '/srv/njc/jobs/jc-jobs/guard/poison-watch.mjs', '/srv/njc/jobs/jc-jobs/flywheel/pons-route.mjs', '/srv/njc/jobs/jc-jobs/relay/entry-watch.mjs',
  '/srv/njc/jobs/jc-jobs/xart/xart-watch.mjs', '/srv/njc/jobs/jc-jobs/calls-ranking/read-chain.mjs', '/srv/njc/jobs/jc-jobs/cat1/autoportfolio/publish-book.mjs',
  '/srv/njc/jobs/jc-jobs/market-watch/market_watch.py'];
/// The guarded scripts that no longer carry the guard line (or can't be read). readFile(path, 'utf8') -> text.
export function guardsMissing(files, {readFile}) { return files.filter(f => { try { return !readFile(f, 'utf8').includes(LOCK_GUARD_MARK); } catch { return true; } }); }

// The mint-open lock: from 10 s before an open to 20 s after it, the box's other RPC-heavy timers stay off the official node so
// its request window is spent on the mints. The lock holds {until}; a lock past its until is ignored, so a sender that dies
// can't freeze the box's timers. Written to a temp file then renamed, so a timer never reads half a lock.
export const MINT_OPEN_LOCK = '/srv/njc/run/mint-open.lock';
export function lockActive(path, {readFile, now = Date.now}) { try { return JSON.parse(readFile(path, 'utf8')).until > now(); } catch { return false; } }
export function writeLock(path, {until, startTime}, {writeFile, rename}) { const tmp = path + '.' + process.pid + '.tmp'; writeFile(tmp, JSON.stringify({until, startTime, pid: process.pid})); rename(tmp, path); }
export function clearLock(path, {until}, {readFile, unlink}) { try { if (JSON.parse(readFile(path, 'utf8')).until === until) unlink(path); } catch {} }

// The guard the box's RPC-heavy timer scripts carry at their top (scripts/mint-lock-guard.mjs installs it): run as a timer's
// own script with a live mint-open lock, it exits quietly without touching the RPC; an expired or unreadable lock is ignored.
// It acts only when its file is the script being run (Node's main module, Python's __main__), never when another module or a
// test imports it. MINT_OPEN_LOCK moves the lock (tests). One per language; the mark makes installing idempotent.
export const LOCK_GUARD_MARK = 'mint-open lock (mint sender, 12-04)';
export const LOCK_GUARDS = {
  js: `try { const {readFileSync: mlr, realpathSync: mlp} = await import('node:fs'), {pathToFileURL: mlu} = await import('node:url'); if (mlu(mlp(process.argv[1])).href === import.meta.url && JSON.parse(mlr(process.env.MINT_OPEN_LOCK || '${MINT_OPEN_LOCK}', 'utf8')).until > Date.now()) process.exit(0); } catch {} // ${LOCK_GUARD_MARK}: a mint open is firing, stay off the RPC`,
  py: [`# ${LOCK_GUARD_MARK}: a mint open is firing, stay off the RPC`, 'try:', '    import json as _mlj, os as _mlo, time as _mlt',
    `    if __name__ == "__main__" and _mlj.load(open(_mlo.environ.get("MINT_OPEN_LOCK", "${MINT_OPEN_LOCK}")))["until"] > _mlt.time() * 1000: raise SystemExit(0)`,
    'except (OSError, ValueError, KeyError, TypeError): pass'].join('\n'),
  sh: `/usr/bin/node -e 'try{process.exit(JSON.parse(require("fs").readFileSync(process.env.MINT_OPEN_LOCK||"${MINT_OPEN_LOCK}","utf8")).until>Date.now()?0:1)}catch{process.exit(1)}' 2>/dev/null && exit 0 # ${LOCK_GUARD_MARK}: a mint open is firing, stay off the RPC`,
};
/// The script `src` with the guard for `lang` (js, py, sh) put after its shebang (and Python's encoding or __future__ lines), or
/// null when it already has one.
export function withGuard(src, lang) {
  if (src.includes(LOCK_GUARD_MARK)) return null;
  const lines = src.split('\n'); let at = 0;
  if (lines[0]?.startsWith('#!')) at = 1;
  if (lang === 'py') while (at < lines.length && /^#.*coding[:=]|^from __future__ import/.test(lines[at])) at++;
  return [...lines.slice(0, at), LOCK_GUARDS[lang], ...lines.slice(at)].join('\n');
}
