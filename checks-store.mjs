// The paid wallet-history checks read the box's transfer store (P0 reliability §1, the worker half; build-tickets/
// P0-reliability.md). poison-check, send-check and full-check used to read a wallet's history with 16 chain-wide log
// searches of 29,000 blocks plus 9M-block filtered windows. Since Alchemy's cap (12-19) the relay can't admit those as bulk
// reads, so every cold paid check timed out (P0-paid-checks-measurement-20261228.md). The store holds every ERC-20 Transfer
// with the ranges it has read; the relay serves it as the JSON-RPC method njc_transfers on the same keyed path (HMAC-signed
// to the store, never a node; njc-transfer-store api.mjs).
//
// With CHECKS_STORE = "on" a check reads, for one wallet and one chain head H:
// - one probe (limit 1) for the store tip; the tail is [min(tip, H) - STORE_OVERLAP + 1, H], and a store more than STORE_TAIL
//   (2,000) blocks behind refuses.
// - the store below the tail: one njc_transfers call per side ("from" = sent, "to" = received; a self-transfer is in both, as
//   in the two chain topic searches). Every block there must be covered, except up to holeMax() listed holes, which are read on
//   chain for this wallet; any other unread block refuses the read, and so does an unreachable, busy (a 429 after one short
//   retry) or odd store. A dirty address topic comes back raw (from_topic / to_topic), decoded as the chain path decodes it.
// - the chain for the tail only: topic searches of at most TAIL_CHUNK (100) blocks, at most 3 calls a request, through the
//   relay alone and patiently (relayRead). The tail re-reads the store's newest 64 blocks, so a reorg near the store tip never
//   reaches an answer: the store is never asked for a block of the tail.
// A refused read throws before any verdict: a paid check answers 503 and settles nothing (worker.mjs paid()), a free read is
// given back, and the unpaid 402 is not offered at all while coverage is missing (storePreflight). Off (the default), nothing
// here runs and every check reads the chain as before.
//
// The rows go back into the exact shape each check's chain search returned (an eth_getLogs log, per call, in chain order), so
// every check computes its answer with its own unchanged code: the same answer as the chain path on every read it finishes.
import {keyed} from './read-proxy.mjs';

export const STORE_ROUTES = Object.freeze(['poison-check', 'send-check', 'full-check']);
export const STORE_TAIL = 2000;        // the most blocks read on the chain at the head: a store further behind refuses
export const STORE_OVERLAP = 64;       // the tail starts this many blocks below the store tip (the follower's own overlap)
// The tail and every other chain read in store mode go in pieces the relay's fallback can serve when the official node is
// throttled (12-28 live: the official node answered 429 to 140-190 calls a minute under the site's load, and a 2,000-block
// tail search, which only it serves, was refused for 20 s): drpc's free plan takes log searches of at most 100 blocks and
// batches of at most 3 calls; publicnode refuses every log search ("archive").
export const TAIL_CHUNK = 100, SMALL_BATCH = 3, SMALL_PARALLEL = 2;
export const STORE_LIMIT = 50_000;     // rows per njc_transfers call (the store's maximum); more is over_limit, never cut
export const STORE_MAX_CALLS = 8;      // store calls per side and range: an over_limit range splits in halves up to this
export const STORE_ATTEMPT_MS = 4000, STORE_429_WAIT_MS = 1500, RELAY_WAIT_MAX_MS = 2000;
export const PREFLIGHT_TTL_MS = 15_000;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const H20 = /^0x[0-9a-f]{40}$/, H32 = /^0x[0-9a-f]{64}$/;
const hex = n => '0x' + BigInt(n).toString(16);
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const int = v => Number.isSafeInteger(v) && v >= 0;

// The switch, set per request (worker.mjs setGlobals), like check-hold.mjs.
let ON = false;
// The hole cap and the read budget (re-review 1733a11 P3: on the live relay 6 one-block reads drew 20 429s and refused after
// 20 s, while a 2-call tail took 1.2 s; about 2-3 one-block reads fit the paid deadline). CHECKS_STORE_HOLE_MAX (0-20, default
// 3) caps the blocks read on chain per check (holes and cut malformed rows); beyond it the read refuses unpaid.
// The read budget: one for every chain read of a store-mode check (head, block times, tail, hole blocks, symbols, senders),
// derived from the paid deadline (re-review 8dd0cfb P3): the paid read's own cut-off (worker.mjs CHECK_DEADLINE_MS minus
// CHECK_RECHECK_RESERVE_MS, 6.5 s) less READ_MARGIN_MS, so the store path's reads stop and refuse (unpaid) before that cut-off
// instead of relying on it. worker.mjs passes its deadline in (setChecksStoreEnv's second argument); CHECKS_STORE_READ_MS may
// only lower it (2 s at least).
export const HOLE_MAX_DEFAULT = 3, READ_MARGIN_MS = 500, READ_MS_DEFAULT = 8000 - 1500 - READ_MARGIN_MS;
let HOLE_CAP = HOLE_MAX_DEFAULT, READ_MS = READ_MS_DEFAULT;
const envInt = (v, lo, hi, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
export function setChecksStoreEnv(env, {readDeadlineMs = null} = {}) {
  ON = env?.CHECKS_STORE === 'on';
  HOLE_CAP = envInt(env?.CHECKS_STORE_HOLE_MAX, 0, 20, HOLE_MAX_DEFAULT);
  const derived = Number.isInteger(readDeadlineMs) && readDeadlineMs - READ_MARGIN_MS >= 2000 ? readDeadlineMs - READ_MARGIN_MS : READ_MS_DEFAULT;
  READ_MS = envInt(env?.CHECKS_STORE_READ_MS, 2000, derived, derived);
}
export const holeMax = () => HOLE_CAP;
export const storeReadMs = () => READ_MS;
export const storeReadUntil = () => Date.now() + READ_MS;
export const checksStoreOn = () => ON;

// A refusal: the read did not happen, so nothing may be charged. `storeRefusal` names why (tests, logs); the text is for people.
const WHY = {
  unconfigured: 'the transfer store is not connected',
  unreachable: 'the transfer store is unreachable',
  busy: 'the transfer store is busy',
  unavailable: 'the transfer store is unavailable',
  malformed: 'the transfer store gave an answer that cannot be used',
  unread: 'the transfer store has not read every block of this window yet',
  busy_wallet: 'this wallet has too many transfers for one read',
  timeout: 'the read ran out of time',
  chain: 'the chain read did not get through in time',
  legacy: 'the transfer store still holds blocks of this window from an older release',
};
export function storeRefusal(kind) {
  return Object.assign(new Error(`This wallet's history could not be read right now (${WHY[kind] || kind}); nothing was charged. Ask again later.`), {storeRefusal: kind});
}
export const isStoreRefusal = e => !!e?.storeRefusal;

// One njc_transfers call through the relay (keyed()[0], the City's relay, as feesRpc uses it). A single JSON-RPC object: the
// relay never takes store methods in a batch. Its failures never rest the relay for the chain readers (no keyedFailed).
export async function storeCall(params, {url = keyed()[0], until = 0, fetcher = fetch, stats = null} = {}) {
  if (!url) throw storeRefusal('unconfigured');
  const body = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'njc_transfers', params: [params]});
  for (let i = 0, busy = 0, lost = 0; ; i++) {
    const left = until ? until - Date.now() : STORE_ATTEMPT_MS;
    if (left <= 100) throw storeRefusal('timeout');
    let r;
    if (stats) stats.store = (stats.store || 0) + 1;
    try { r = await fetcher(url, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-tx-explain/1'}, body, signal: AbortSignal.timeout(Math.min(STORE_ATTEMPT_MS, left))}); }
    catch { if (++lost < 2) continue; throw storeRefusal('unreachable'); }
    if (r.status === 429) {
      await r.body?.cancel?.().catch(() => {});
      const ra = 1000 * (Number(r.headers.get('retry-after')) || 1);
      if (++busy < 2 && ra <= STORE_429_WAIT_MS && (!until || Date.now() + ra + 200 < until)) { await new Promise(res => setTimeout(res, ra)); continue; }
      throw storeRefusal('busy');
    }
    const j = await r.json().catch(() => null);
    if (r.status !== 200 || !j || typeof j !== 'object' || j.error || !j.result) throw storeRefusal('unavailable');
    return checkAnswer(j.result, params);
  }
}

// The store's answer, checked field by field before any of it is used: a malformed answer refuses the read.
function checkAnswer(r, q) {
  const bad = () => { throw storeRefusal('malformed'); };
  const pairs = v => Array.isArray(v) && v.every(p => Array.isArray(p) && p.length === 2 && int(p[0]) && int(p[1]) && p[0] <= p[1]);
  if (!r || typeof r !== 'object' || !['ok', 'unread', 'over_limit'].includes(r.status)) bad();
  if (r.from_block !== q.fromBlock || r.to_block !== q.toBlock || !pairs(r.covered) || !pairs(r.unread)) bad();
  if (r.store_tip !== null && !int(r.store_tip)) bad();
  if ((r.status === 'ok') !== (r.unread.length === 0) && r.status !== 'over_limit') bad();
  if (!Array.isArray(r.rows) || (r.status === 'over_limit' && r.rows.length)) bad();
  const me = q.address.toLowerCase();
  // A dirty address topic (anything in its top 12 bytes): the store keeps the Transfer for its clean side, stores the dirty side
  // as null and gives its raw topic in from_topic / to_topic. A row reaches this wallet only through its clean side, which must be
  // the wallet; the other side is an address, or null with its raw dirty topic. A null without its topic (a store from before
  // that field) refuses the read: the check can't decode it as the chain path does.
  // A malformed Transfer (store 8e3867f: odd data length or topic count) is a row with amount null, its raw data (the first
  // 1 KB) and data_len; a side null WITHOUT its topic means the log has no such topic (only `to` can be missing: a 2-topic log).
  const other = (v, t, malformed, missingOk) => (v === null ? (t === undefined ? malformed && missingOk : DIRTY.test(String(t))) : H20.test(v));
  for (const x of r.rows) {
    if (!x || !int(x.block) || x.block < q.fromBlock || x.block > q.toBlock || !H32.test(x.block_hash) || !H32.test(x.tx) || !int(x.tx_index)
      || !int(x.log_index) || !H20.test(x.token)) bad();
    const malformed = x.amount === null;
    if (malformed) {
      if (typeof x.data !== 'string' || !/^0x(?:[0-9a-f]{2})*$/.test(x.data) || !int(x.data_len) || (x.data.length - 2) / 2 !== Math.min(x.data_len, DATA_MAX)) bad();
    } else if (typeof x.amount !== 'string' || !/^\d{1,78}$/.test(x.amount)) bad();
    const ok = q.side === 'from' ? x.from === me && other(x.to, x.to_topic, malformed, true) : q.side === 'to' ? x.to === me && other(x.from, x.from_topic, malformed, false)
      : (x.from === me && other(x.to, x.to_topic, malformed, true)) || (x.to === me && other(x.from, x.from_topic, malformed, false));
    if (!ok) bad();
  }
  if (r.holes !== undefined && (!Array.isArray(r.holes) || r.holes.some(h => !int(h?.block) || h.block < q.fromBlock || h.block > q.toBlock))) bad();
  if (r.legacy_ranges !== undefined && (!Array.isArray(r.legacy_ranges) || !r.legacy_ranges.every(p => Array.isArray(p) && p.length === 2 && int(p[0]) && int(p[1]) && p[0] <= p[1]))) bad();
  return r;
}
const DIRTY = /^0x(?!0{24})[0-9a-f]{64}$/, DATA_MAX = 1024;
// Blocks written by store releases before 890b695 (dirty sides stored as low-20-byte addresses) come back in legacy_ranges until
// re-read: the store path is not used for a window that has any (they are unread too; this is the belt to that brace).
function noLegacy(r) {
  if (!r.legacy_ranges?.length) return;
  console.log(JSON.stringify({event: 'checks_store_legacy', ranges: r.legacy_ranges.length, first: r.legacy_ranges[0]}));
  throw storeRefusal('legacy');
}

// A store row as the eth_getLogs log the chain returns for it. A dirty side gets its raw topic back, so poison.mjs decodes it
// (its low 20 bytes) exactly as it decodes the chain's log: the same counterparty, lookalike and lure as the chain path. A
// malformed Transfer gets its raw data and its own topic count back, never a number made from it: every check then treats it
// exactly as it treats that log from the chain (poison.mjs keeps only 3-topic logs and reads their data; a 2-topic one is skipped).
export function logOf(x) {
  const t1 = x.from === null ? x.from_topic : pad(x.from), t2 = x.to === null ? x.to_topic : pad(x.to);
  return {address: x.token, topics: t2 === undefined ? [TRANSFER, t1] : [TRANSFER, t1, t2], data: x.amount === null ? x.data : '0x' + BigInt(x.amount).toString(16).padStart(64, '0'),
    blockNumber: hex(x.block), blockHash: x.block_hash, transactionHash: x.tx, transactionIndex: hex(x.tx_index), logIndex: hex(x.log_index), removed: false};
}
// Holes: blocks the store holds unread (since 8e3867f only from unfinished reads, store-wide; a malformed Transfer is a row).
// Up to holeMax() of them in a check are read on chain for this wallet (the same exact topic search as the tail, one block a
// call, once per check) and merged like the tail; more, or any unread block that isn't a listed hole, refuses.
function holeBlocks(r) {
  const listed = new Set((r.holes || []).map(h => h.block)), out = [];
  for (const [a, b] of r.unread) {
    if (b - a + 1 > holeMax()) throw storeRefusal('unread');
    for (let k = a; k <= b; k++) { if (!listed.has(k)) throw storeRefusal('unread'); out.push(k); }
  }
  return out;
}
async function holeLogs(me, blocks, side, {read, until} = {}) {
  if (!read) throw storeRefusal('unread');
  const topics = side === 'from' ? [TRANSFER, pad(me)] : [TRANSFER, null, pad(me)];
  let got;
  try { got = await read(blocks.map(b => ['eth_getLogs', [{fromBlock: hex(b), toBlock: hex(b), topics}]]), until); } catch (e) { throw e?.storeRefusal ? e : storeRefusal('chain'); }
  if (!Array.isArray(got) || got.length !== blocks.length || !got.every(Array.isArray)) throw storeRefusal('chain');
  return got.flatMap((logs, i) => logs.filter(l => blockOf(l) === blocks[i]));
}
const blockOf = l => Number(BigInt(l.blockNumber));
const chainOrder = (a, b) => blockOf(a) - blockOf(b) || Number(BigInt(a.logIndex) - BigInt(b.logIndex));

// A malformed 3-topic Transfer whose data the store cut (data_len over 1 KB): the chain path reads its whole data (poison.mjs
// amount(), ledger, income), so its block is read on chain like a hole (re-review 1733a11 P2: refusing it let one cheap long
// log make a targeted wallet's checks refuse for weeks). A cut 2-topic one is never read and stays a row.
const cut = x => x.amount === null && x.data_len > DATA_MAX && !(x.to === null && x.to_topic === undefined);
// One side's rows over [from, to]: an over_limit range splits in halves (bounded); hole blocks and blocks with a cut malformed
// row are read on chain (opts.holeRead, else opts.read), at most holeMax() of them; any other unread block refuses.
export async function storeRange(address, from, to, side, opts = {}) {
  const out = [], todo = [[from, to]], holes = new Set();
  let calls = 0;
  while (todo.length) {
    const [a, b] = todo.shift();
    if (++calls > STORE_MAX_CALLS) throw storeRefusal('busy_wallet');
    const r = await storeCall({address, fromBlock: a, toBlock: b, side, limit: STORE_LIMIT}, opts);
    noLegacy(r);
    for (const k of holeBlocks(r)) holes.add(k);
    for (const x of r.rows) if (cut(x)) holes.add(x.block);
    if (holes.size > holeMax()) throw storeRefusal('unread');
    if (r.status === 'over_limit') {
      if (b - a < 1000) throw storeRefusal('busy_wallet');
      const m = a + Math.floor((b - a) / 2); todo.unshift([a, m], [m + 1, b]); continue;
    }
    out.push(...r.rows);
  }
  // a block read on chain is the chain's logs only: none of the store's rows for it
  const logs = out.filter(x => !holes.has(x.block)).map(logOf);
  // opts.holeRead (storeSource): each (side, block) read once per check and shared by all its ranges, at most holeMax() blocks
  const blocks = [...holes].sort((x, y) => x - y);
  if (blocks.length) logs.push(...await (opts.holeRead ? opts.holeRead(side, blocks) : holeLogs(String(address).toLowerCase(), blocks, side, opts)));
  return logs.sort(chainOrder);
}

// The chain reads of store mode, through the relay only (keyed()[0]), patiently: a 429, a fallback node's refusal the relay
// passes on (drpc's range limit, publicnode's "archive"), a per-call error or a dropped answer is asked again after its
// Retry-After (300 ms doubling to 2 s), until `until`; then the read refuses ('chain'). It never rests the relay
// (keyedFailed) and never turns to the free nodes directly, which refuse Cloudflare: one busy minute must not bench the relay
// for the isolate. A Retry-After over 5 s (a daily cap) refuses at once. Only an execution revert is a call's answer (null).
export async function relayRead(calls, until = 0, {url = keyed()[0], fetcher = fetch, stats = null} = {}) {
  if (!calls.length) return [];
  if (!url) throw storeRefusal('unconfigured');
  const body = JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params}))), end = until || Date.now() + 10_000;
  for (let wait = 300; ; wait = Math.min(RELAY_WAIT_MAX_MS, wait * 2)) {
    const left = end - Date.now();
    if (left <= 150) throw storeRefusal('chain');
    if (stats) stats.chain = (stats.chain || 0) + 1;
    let r = null;
    try { r = await fetcher(url, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-tx-explain/1'}, body, signal: AbortSignal.timeout(Math.min(6000, left))}); } catch {}
    if (r) {
      const ra = 1000 * (Number(r.headers.get('retry-after')) || 0);
      if (ra > 5000) { await r.body?.cancel?.().catch(() => {}); throw storeRefusal('chain'); }
      const j = await r.json().catch(() => null), out = answers(j, calls.length);
      if (r.status === 200 && out) return out;
      wait = Math.max(wait, Math.min(Math.max(ra, r.status === 429 ? 1000 : 0), RELAY_WAIT_MAX_MS));   // a 429 waits at least 1 s
    }
    await new Promise(res => setTimeout(res, Math.max(0, Math.min(wait, end - Date.now() - 150))));
  }
}
function answers(j, n) {
  if (!Array.isArray(j) || j.length !== n) return null;
  const out = new Array(n), seen = new Set();
  for (const x of j) {
    if (!Number.isInteger(x?.id) || x.id < 0 || x.id >= n || seen.has(x.id)) return null;
    seen.add(x.id);
    if (x.error) { if (x.error.code === 3 || /revert/i.test(String(x.error.message || ''))) out[x.id] = null; else return null; }
    else out[x.id] = x.result;
  }
  return out;
}
export const smallRelay = (calls, until) => readSmall(relayRead, calls, until);

// Small chain batches (at most SMALL_BATCH calls each, SMALL_PARALLEL at a time) for the reads that stay on the chain in store
// mode (the head, block times, symbols, senders, a balance): small reads at the relay, never bulk. Same calls, same answers,
// in the same order.
export async function readSmall(rpc, calls, until = 0) {
  const parts = []; for (let i = 0; i < calls.length; i += SMALL_BATCH) parts.push(calls.slice(i, i + SMALL_BATCH));
  const out = new Array(parts.length);
  let next = 0;
  const lane = async () => { while (next < parts.length) { const k = next++; out[k] = await rpc(parts[k], until); } };
  await Promise.all(Array.from({length: Math.min(SMALL_PARALLEL, parts.length)}, lane));
  return out.flat();
}

// A check's history source: one wallet, one head H. sent(from) / received(from): every Transfer log of that side in
// [from, H], in chain order, as eth_getLogs logs. One probe (limit 1) reads the store tip first: the tail is
// [min(tip, H) - STORE_OVERLAP + 1, H] (usually a few hundred blocks), read on the chain in TAIL_CHUNK pieces; the store answers
// below it, every block covered. A store more than STORE_TAIL behind refuses. Each (side, from) is read once per source.
// read(calls, until): the chain reader (relayRead in small batches; tests may pass another).
export function storeSource({address, head, until = 0, url, fetcher, read = (calls, u) => readSmall((c, v) => relayRead(c, v, {url, fetcher}), calls, u), stats = {}}) {
  if (!H20.test(String(address).toLowerCase())) throw new Error('address (0x…) is required.');
  const me = String(address).toLowerCase(), H = Number(head);
  if (!int(H)) throw storeRefusal('chain');
  // Hole blocks, once per check (re-review fc48056 P2: 20 holes were 60 one-block reads in a poison check, 120 in a full check;
  // 12 took 17.7 s on the live relay): one read per (side, block), the missing ones of a range in one batched read, shared by
  // every range and leg of this source, all inside the source's one budget (until); more than holeMax() distinct blocks in the
  // whole check refuses.
  const holeCache = new Map(), holeSeen = new Set();
  const holeRead = (s, blocks) => {
    for (const b of blocks) holeSeen.add(b);
    if (holeSeen.size > holeMax()) return Promise.reject(storeRefusal('unread'));
    const missing = blocks.filter(b => !holeCache.has(s + ':' + b));
    if (missing.length) {
      stats.holeReads = (stats.holeReads || 0) + missing.length;
      const got = holeLogs(me, missing, s, opts);
      for (const b of missing) holeCache.set(s + ':' + b, got.then(logs => logs.filter(l => blockOf(l) === b)));
    }
    return Promise.all(blocks.map(b => holeCache.get(s + ':' + b))).then(x => x.flat());
  };
  const opts = {url, until, fetcher, stats, read, holeRead}, floor = Math.max(0, H - STORE_TAIL + 1);
  let start = null, tail = null;
  const tailFrom = () => start ??= storeCall({address: me, fromBlock: floor, toBlock: H, side: 'from', limit: 1}, opts).then(r => {
    if (!int(r.store_tip) || r.store_tip < floor - 1) throw storeRefusal('unread');
    return Math.max(0, Math.min(r.store_tip, H) - STORE_OVERLAP + 1);   // the full overlap, even when the store lags near the limit
  });
  const tailLogs = () => tail ??= tailFrom().then(async t0 => {
    stats.tail = (stats.tail || 0) + 1;
    const calls = [];
    for (let f = t0; f <= H; f += TAIL_CHUNK) {
      const range = {fromBlock: hex(f), toBlock: hex(Math.min(H, f + TAIL_CHUNK - 1))};
      calls.push(['eth_getLogs', [{...range, topics: [TRANSFER, pad(me)]}]], ['eth_getLogs', [{...range, topics: [TRANSFER, null, pad(me)]}]]);
    }
    let got;
    try { got = await read(calls, until); } catch (e) { throw e?.storeRefusal ? e : storeRefusal('chain'); }
    if (!Array.isArray(got) || got.length !== calls.length || !got.every(Array.isArray)) throw storeRefusal('chain');
    const pick = k => got.filter((_, i) => i % 2 === k).flat().filter(l => { const b = blockOf(l); return b >= t0 && b <= H; }).sort(chainOrder);
    return [pick(0), pick(1)];
  });
  const memo = new Map();
  const side = (s, from) => {
    from = Math.max(0, Number(from));
    const k = s + ':' + from;
    if (!memo.has(k)) memo.set(k, tailFrom().then(async t0 => {
      const [stored, t] = await Promise.all([from <= t0 - 1 ? storeRange(me, from, t0 - 1, s, opts) : [], tailLogs()]);
      return [...stored, ...t[s === 'from' ? 0 : 1].filter(l => blockOf(l) >= from)];
    }));
    return memo.get(k);
  };
  return {me, head: H, until, stats, tailFrom, sent: from => side('from', from), received: from => side('to', from)};
}

// The logs of one call's range (and token), in the order given (chain order).
export const inRange = (logs, from, to, token = null) => {
  const f = Number(from), t = Number(to), k = token && token.toLowerCase();
  return logs.filter(l => { const b = blockOf(l); return b >= f && b <= t && (!k || String(l.address).toLowerCase() === k); });
};

// Before an unpaid offer: is every block the check would read covered? Coverage is the store's, not a wallet's, so one probe
// (limit 1: coverage only) answers for every wallet for PREFLIGHT_TTL_MS in this isolate. null = offer as usual; otherwise
// the refusal kind, and the route answers 503 "temporarily unavailable" with no offer.
// window(): {address, from, head} for this check (the head and its first block, read only when the probe isn't fresh).
const PRE = new Map();
export async function storePreflight(key, window, {url, fetcher, now = Date.now()} = {}) {
  const hit = PRE.get(key);
  if (hit && now - hit.at < PREFLIGHT_TTL_MS) return hit.kind;
  let kind = null;
  try {
    const until = now + 4000, {address, from, head} = await window(until), to = Math.max(0, Number(head) - STORE_TAIL);
    if (Number(from) <= to) {
      const r = await storeCall({address: String(address).toLowerCase(), fromBlock: Number(from), toBlock: to, side: 'from', limit: 1}, {url, fetcher, until});
      noLegacy(r);
      if (holeBlocks(r).length > holeMax()) kind = 'unread';   // throws 'unread' for any unread block that isn't a listed hole
    }
  } catch (e) { kind = e?.storeRefusal || 'unavailable'; }
  if (PRE.size > 50) PRE.clear();
  PRE.set(key, {at: now, kind});
  return kind;
}
export const preflightReset = () => PRE.clear();

const NAMES = {'poison-check': 'The poison check', 'send-check': 'The send check', 'full-check': 'The full check'};
export function storeUnavailableBody(route, kind) {
  return {check: route, available: false, error: 'temporarily unavailable', paid: false, retryAfterSeconds: 60, why: kind,
    reason: `${NAMES[route] || 'This check'} is temporarily unavailable: its wallet-history read can't finish right now (${WHY[kind] || kind}). No payment is asked and nothing is charged. Ask again in a minute.`};
}
export function storeUnavailableResponse(route, kind) {
  return new Response(JSON.stringify(storeUnavailableBody(route, kind)), {status: 503, headers: {'content-type': 'application/json',
    'retry-after': '60', 'cache-control': 'no-store', 'access-control-allow-origin': '*'}});
}
export const storeUnavailableMcp = (route, kind) => { const j = storeUnavailableBody(route, kind); return {isError: true, structuredContent: j, content: [{type: 'text', text: JSON.stringify(j)}]}; };
