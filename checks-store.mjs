// The paid wallet-history checks read the box's transfer store (P0 reliability §1, the worker half; build-tickets/
// P0-reliability.md). poison-check, send-check and full-check used to read a wallet's history with 16 chain-wide log
// searches of 29,000 blocks plus 9M-block filtered windows. Since Alchemy's cap (12-19) the relay can't admit those as bulk
// reads, so every cold paid check timed out (P0-paid-checks-measurement-20261228.md). The store holds every ERC-20 Transfer
// with the ranges it has read; the relay serves it as the JSON-RPC method njc_transfers on the same keyed path (HMAC-signed
// to the store, never a node; njc-transfer-store api.mjs).
//
// With CHECKS_STORE = "on" a check reads, for one wallet and one chain head H:
// - the store for [from, H - STORE_TAIL]: one njc_transfers call per side ("from" = sent, "to" = received; a self-transfer is
//   in both, as in the two chain topic searches). Every block there must be covered: any unread block (a gap, a hole, a store
//   that lags more than the tail) refuses the read, and so does an unreachable, busy (a 429 after one short retry) or odd store.
// - the chain for the tail [H - STORE_TAIL + 1, H] only: two topic searches of at most 2,000 blocks in one batch (small at the
//   relay: isBulk is a batch over 5 calls or a span over 2,000). The tail re-reads the store's newest blocks, so a reorg near
//   the store tip never reaches an answer: the store is never asked for a block of the tail.
// A refused read throws before any verdict: a paid check answers 503 and settles nothing (worker.mjs paid()), a free read is
// given back, and the unpaid 402 is not offered at all while coverage is missing (storePreflight). Off (the default), nothing
// here runs and every check reads the chain as before.
//
// The rows go back into the exact shape each check's chain search returned (an eth_getLogs log, per call, in chain order), so
// every check computes its answer with its own unchanged code: the same answer as the chain path on every read it finishes.
import {keyed} from './read-proxy.mjs';

export const STORE_ROUTES = Object.freeze(['poison-check', 'send-check', 'full-check']);
export const STORE_TAIL = 2000;        // blocks read on the chain at the head (the relay's small-read bound)
export const STORE_LIMIT = 50_000;     // rows per njc_transfers call (the store's maximum); more is over_limit, never cut
export const STORE_MAX_CALLS = 8;      // store calls per side and range: an over_limit range splits in halves up to this
export const STORE_ATTEMPT_MS = 4000, STORE_429_WAIT_MS = 1500, SMALL_BATCH = 5, SMALL_PARALLEL = 4;
export const PREFLIGHT_TTL_MS = 15_000;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const H20 = /^0x[0-9a-f]{40}$/, H32 = /^0x[0-9a-f]{64}$/;
const hex = n => '0x' + BigInt(n).toString(16);
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const int = v => Number.isSafeInteger(v) && v >= 0;

// The switch, set per request (worker.mjs setGlobals), like check-hold.mjs.
let ON = false;
export function setChecksStoreEnv(env) { ON = env?.CHECKS_STORE === 'on'; }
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
  tail: 'the newest blocks could not be read from the chain',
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
  for (const x of r.rows) {
    if (!x || !int(x.block) || x.block < q.fromBlock || x.block > q.toBlock || !H32.test(x.block_hash) || !H32.test(x.tx) || !int(x.tx_index)
      || !int(x.log_index) || !H20.test(x.token) || !H20.test(x.from) || !H20.test(x.to) || typeof x.amount !== 'string' || !/^\d{1,78}$/.test(x.amount)) bad();
    if (q.side === 'from' ? x.from !== me : q.side === 'to' ? x.to !== me : x.from !== me && x.to !== me) bad();
  }
  return r;
}

// A store row as the eth_getLogs log the chain returns for it.
export function logOf(x) {
  return {address: x.token, topics: [TRANSFER, pad(x.from), pad(x.to)], data: '0x' + BigInt(x.amount).toString(16).padStart(64, '0'),
    blockNumber: hex(x.block), blockHash: x.block_hash, transactionHash: x.tx, transactionIndex: hex(x.tx_index), logIndex: hex(x.log_index), removed: false};
}
const blockOf = l => Number(BigInt(l.blockNumber));
const chainOrder = (a, b) => blockOf(a) - blockOf(b) || Number(BigInt(a.logIndex) - BigInt(b.logIndex));

// One side's rows over [from, to], all of it covered: an over_limit range splits in halves (bounded); anything unread refuses.
export async function storeRange(address, from, to, side, opts = {}) {
  const out = [], todo = [[from, to]];
  let calls = 0;
  while (todo.length) {
    const [a, b] = todo.shift();
    if (++calls > STORE_MAX_CALLS) throw storeRefusal('busy_wallet');
    const r = await storeCall({address, fromBlock: a, toBlock: b, side, limit: STORE_LIMIT}, opts);
    if (r.unread.length || (Array.isArray(r.holes) && r.holes.length)) throw storeRefusal('unread');
    if (r.status === 'over_limit') {
      if (b - a < 1000) throw storeRefusal('busy_wallet');
      const m = a + Math.floor((b - a) / 2); todo.unshift([a, m], [m + 1, b]); continue;
    }
    out.push(...r.rows);
  }
  return out.map(logOf).sort(chainOrder);
}

// Small chain batches (at most SMALL_BATCH calls each, SMALL_PARALLEL at a time) for the reads that stay on the chain in store
// mode (symbols, senders, a balance): small reads at the relay, never bulk. Same calls, same answers, in the same order.
export async function readSmall(rpc, calls, until = 0) {
  const parts = []; for (let i = 0; i < calls.length; i += SMALL_BATCH) parts.push(calls.slice(i, i + SMALL_BATCH));
  const out = new Array(parts.length);
  let next = 0;
  const lane = async () => { while (next < parts.length) { const k = next++; out[k] = await rpc(parts[k], until); } };
  await Promise.all(Array.from({length: Math.min(SMALL_PARALLEL, parts.length)}, lane));
  return out.flat();
}

// A check's history source: one wallet, one head. sent(from) / received(from): every Transfer log of that side in [from, head],
// in chain order, as eth_getLogs logs (store below the tail, chain in the tail). Each (side, from) is read once per source.
export function storeSource({address, head, until = 0, rpc, url, fetcher, stats = {}}) {
  if (!H20.test(String(address).toLowerCase())) throw new Error('address (0x…) is required.');
  const me = String(address).toLowerCase(), H = Number(head);
  if (!int(H)) throw storeRefusal('tail');
  const tailFrom = Math.max(0, H - STORE_TAIL + 1), opts = {url, until, fetcher, stats};
  let tail = null;
  const tailLogs = () => tail ??= (async () => {
    const range = {fromBlock: hex(tailFrom), toBlock: hex(H)};
    stats.tail = (stats.tail || 0) + 1;
    let got;
    try { got = await rpc([['eth_getLogs', [{...range, topics: [TRANSFER, pad(me)]}]], ['eth_getLogs', [{...range, topics: [TRANSFER, null, pad(me)]}]]], until); }
    catch { throw storeRefusal('tail'); }
    if (!Array.isArray(got) || got.length !== 2 || !got.every(Array.isArray)) throw storeRefusal('tail');
    return got.map(logs => logs.filter(l => { const b = blockOf(l); return b >= tailFrom && b <= H; }).sort(chainOrder));
  })();
  const memo = new Map();
  const side = (s, from) => {
    from = Math.max(0, Number(from));
    const k = s + ':' + from;
    if (!memo.has(k)) memo.set(k, (async () => {
      const [stored, t] = await Promise.all([from <= tailFrom - 1 ? storeRange(me, from, tailFrom - 1, s, opts) : [], tailLogs()]);
      return [...stored, ...t[s === 'from' ? 0 : 1].filter(l => blockOf(l) >= from)];
    })());
    return memo.get(k);
  };
  return {me, head: H, tailFrom, stats, sent: from => side('from', from), received: from => side('to', from)};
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
      if (r.unread.length || (Array.isArray(r.holes) && r.holes.length)) kind = 'unread';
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
