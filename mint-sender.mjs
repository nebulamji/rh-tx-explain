// The box mint sender's core (KB 12-04, "hire a Cat to mint"); the command is /srv/njc/jobs/wire/mint-sender.mjs. Everything
// here runs over an injected transport, so the batching, the 429 retry, the clock sync and the receipt reads are tested with a
// fake RPC (mint-sender.test.mjs). Not imported by the worker.
//
// Measured from the box against the official RPC (12-04): five parallel JSON-RPC batches of 100 eth_sendRawTransaction each,
// 500 sends, took 373 ms; more requests in the same window are refused with 429. So the sender fires batches of 100 on kept-open
// connections (five sockets, warmed just before the open), retries a refused batch once after 150 ms, and stays quiet for the
// second before the open so the window is spent on the mints.
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {decodeMintTx, readMintPublic, mintTxProblem} from './mint-queue.mjs';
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

/// post(body) -> {status, json}: one HTTP POST of a JSON-RPC batch. Fires every raw in batches of `size`, all at once (the
/// transport's five sockets carry them), retrying a batch refused with 429 once after 150 ms. Each raw's hash is computed here,
/// so a lost answer can still be looked up. Returns, in order: {hash, sent, error?}.
export async function fireAll(raws, {post, sleep = sleeper, size = BATCH, retryMs = RETRY_429_MS} = {}) {
  const items = raws.map((raw, i) => ({raw, i, hash: txHash(raw)})), out = new Array(items.length);
  const send = body => post(body).catch(e => ({status: 0, error: e}));
  await Promise.all(chunk(items, size).map(async part => {
    const body = part.map(x => ({jsonrpc: '2.0', id: x.i, method: 'eth_sendRawTransaction', params: [x.raw]}));
    let res = await send(body), retried = false;
    if (res.status === 429) { retried = true; await sleep(retryMs); res = await send(body); }
    const byId = new Map(Array.isArray(res.json) ? res.json.map(x => [x?.id, x]) : []);
    for (const x of part) {
      const r = byId.get(x.i), msg = String(r?.error?.message || '');
      if (r && !r.error) out[x.i] = {hash: x.hash, sent: true, ...(retried ? {retried} : {})};
      // The node has it already (a resend, or another sender): it is in, the same as sent.
      else if (r && /already known|known transaction/i.test(msg)) out[x.i] = {hash: x.hash, sent: true, note: 'already known'};
      else out[x.i] = {hash: x.hash, sent: false, error: r ? msg.slice(0, 200) || 'refused' : res.status === 429 ? 'rate limited (HTTP 429), also on the retry'
        : res.error ? 'network: ' + String(res.error.message).slice(0, 120) : `HTTP ${res.status} with no answer for it`};
    }
  }));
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
  await take();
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
export async function simulate(txs, {call, time}) {
  const out = [];
  for (const part of chunk(txs, BATCH)) {
    const answers = await call(part.map((t, id) => ({jsonrpc: '2.0', id, method: 'eth_call', params: [
      {from: t.from, to: t.to, data: t.data, value: hexq(t.value), gas: hexq(t.gas)}, 'latest',
      {[t.from]: {balance: hexq(t.value + t.gas * t.maxFeePerGas)}}, ...(time ? [{time: hexq(time)}] : [])]})));
    const byId = new Map((answers || []).map(a => [a?.id, a]));
    part.forEach((t, id) => { const a = byId.get(id); out.push(a && !a.error ? {from: t.from, hash: t.hash, ok: true} : {from: t.from, hash: t.hash, ok: false, reason: a ? revertReason(a.error) : 'no answer'}); });
  }
  return out;
}

/// The check before firing: the stage as it is now. A creator can move the start or the price after a job was stored, and then
/// every signed mint would revert together, so the job is aborted instead. Also each wallet's nonce (still 0?) and balance.
/// job: {nftContract, startTime, txs: [{raw}]}; rpc(calls) -> results (null for a revert); call(batch) -> raw answers.
export async function preflight(job, {rpc, call}) {
  let txs; try { txs = job.txs.map(t => decodeMintTx(t.raw)); } catch (e) { return {abort: 'a signed transaction no longer decodes: ' + e.message}; }
  const r = await readDrop(job.nftContract, {rpc, probe: txs[0].from});
  const maxQ = txs.reduce((m, t) => Math.max(m, Number(readMintPublic(t.data)?.quantity ?? 1n)), 1);
  const no = dropRefusal(r, maxQ); if (no) return {abort: `${no.code}: ${no.error}`};
  if (r.drop.startTime !== job.startTime) return {abort: `the stage start moved to ${r.drop.startTime} (${inET(r.drop.startTime)})`};
  for (const t of txs) { const p = mintTxProblem(t, job.nftContract, {...r, baseFee: null}); if (p) return {abort: `${p[0]}: ${p[1]}`}; }
  const [first] = await simulate([txs[0]], {call, time: r.now < r.drop.startTime ? r.drop.startTime : null});
  if (!first.ok) return {abort: 'a simulated mint at the start reverts: ' + first.reason};
  const skip = new Map();
  for (const part of chunk(txs, BATCH)) {
    const got = await rpc(part.flatMap(t => [['eth_getTransactionCount', [t.from, 'latest']], ['eth_getBalance', [t.from, 'latest']]]));
    part.forEach((t, k) => { const nonce = got[2 * k], bal = got[2 * k + 1];
      if (nonce != null && BigInt(nonce) !== 0n) skip.set(t.hash, 'the wallet already used its nonce 0');
      else if (bal != null && BigInt(bal) < t.value + t.gas * t.maxFeePerGas) skip.set(t.hash, 'the wallet is not funded'); });
  }
  return {txs, skip, drop: r.drop, baseFee: r.baseFee};
}
