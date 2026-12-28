// P0 reliability §1, the worker half (checks-store.mjs): with CHECKS_STORE=on, poison-check, send-check and full-check read a
// wallet's transfers from the box's transfer store (njc_transfers on the relay) plus the chain's last STORE_TAIL blocks, and
// refuse the read (nothing charged) when any other block is unread or the store can't answer. Off (the default) they read
// the chain as before. Parity: on every fixture the store path can finish, its answer equals the chain path's.
// Synthetic chain, store and settlement only: no real signature, customer, funds or network call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setKeyed, keyedResting} from './read-proxy.mjs';
import {setChecksStoreEnv, storeCall, storeSource, logOf, preflightReset, STORE_TAIL, STORE_OVERLAP, TAIL_CHUNK, isStoreRefusal, storeReadMs} from './checks-store.mjs';
import {poisonCheck, sendCheck, readChain} from './poison.mjs';
import worker, {fullCheck, CHECK_DEADLINE_MS, CHECK_RECHECK_RESERVE_MS} from './worker.mjs';
import {RELEASE_ALL} from './check-hold.mjs';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import {QUEUE_SQL} from './settle-queue.mjs';

const RELAY = 'https://relay.test/t0ken-for-tests-only';
setKeyed({RPC_KEYED: RELAY});
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', HOUSE = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const H = 148_000_000, TIP = H - 300, TAIL_FROM = H - STORE_TAIL + 1;
const hex = n => '0x' + BigInt(n).toString(16);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const rnd = () => '0x' + randomBytes(20).toString('hex');
const rnd32 = () => '0x' + randomBytes(32).toString('hex');
const abiString = s => { const b = Buffer.from(s, 'utf8'); return '0x' + word(32).slice(2) + word(b.length).slice(2) + b.toString('hex').padEnd(Math.ceil(b.length / 32) * 64, '0'); };

// ---- the synthetic chain + store -------------------------------------------------------------------------------------
const liAt = new Map();
function xfer(token, from, to, amount, block, {li, tx = rnd32(), topics} = {}) {
  const i = li ?? (liAt.get(block) ?? 0); liAt.set(block, Math.max(i + 1, liAt.get(block) ?? 0));
  return {address: token, topics: topics || [TRANSFER, pad(from), pad(to)], data: word(amount), blockNumber: hex(block), blockHash: word(block),
    transactionHash: tx, transactionIndex: '0x0', logIndex: hex(i), removed: false};
}
const nft = (token, from, to, id, block) => ({...xfer(token, from, to, 0, block), topics: [TRANSFER, pad(from), pad(to), word(id)], data: '0x'});
const bn = l => Number(BigInt(l.blockNumber));
const order = (a, b) => bn(a) - bn(b) || Number(BigInt(a.logIndex) - BigInt(b.logIndex));
const sub = (from, to, cov) => { const out = []; let at = from; for (const [a, b] of [...cov].sort((x, y) => x[0] - y[0])) { if (b < at || a > to) continue; if (a > at) out.push([at, a - 1]); at = Math.max(at, b + 1); if (at > to) break; } if (at <= to) out.push([at, to]); return out; };
const inter = (from, to, cov) => cov.filter(([a, b]) => b >= from && a <= to).map(([a, b]) => [Math.max(a, from), Math.min(b, to)]);
function matches(f, l) {
  const b = bn(l); if (b < Number(BigInt(f.fromBlock)) || b > Number(BigInt(f.toBlock))) return false;
  if (f.address && ![].concat(f.address).map(x => x.toLowerCase()).includes(l.address.toLowerCase())) return false;
  for (const [i, t] of (f.topics || []).entries()) { if (t == null) continue; if (![].concat(t).map(x => x.toLowerCase()).includes(String(l.topics[i] || '').toLowerCase())) return false; }
  return true;
}
// the store's own row rule (njc-transfer-store 8e3867f): a Transfer of 3 topics and 32 bytes of data is a row with its amount;
// one of 2 or 3 topics with any other data (a malformed Transfer) is a row with amount null, its raw data (first 1 KB) and
// data_len; an address topic with anything in its top 12 bytes is that side's null with its raw topic in *_topic; a missing
// topic is null with no *_topic; no clean address, or 4 topics (ERC-721): no row. Holes come only from the fixture (unfinished
// reads).
const CLEAN = /^0x0{24}[0-9a-f]{40}$/, side = t => (CLEAN.test(t) ? '0x' + t.slice(26) : null);
const good = l => l.topics.length === 3 && /^0x[0-9a-f]{64}$/.test(l.data);
const rowOf = l => { const [, t1, t2] = l.topics, m = !good(l);
  return {block: bn(l), block_hash: l.blockHash, tx: l.transactionHash, tx_index: Number(BigInt(l.transactionIndex)), log_index: Number(BigInt(l.logIndex)),
    token: l.address.toLowerCase(), from: side(t1), to: t2 === undefined ? null : side(t2), amount: m ? null : BigInt(l.data).toString(),
    ...(m ? {data: l.data.slice(0, 2 + 2048), data_len: (l.data.length - 2) / 2} : {}),
    ...(side(t1) === null ? {from_topic: t1} : {}), ...(t2 !== undefined && side(t2) === null ? {to_topic: t2} : {})}; };
const storable = l => l.topics[0] === TRANSFER && (l.topics.length === 3 || l.topics.length === 2) && (CLEAN.test(l.topics[1]) || (l.topics.length === 3 && CLEAN.test(l.topics[2])));
const minus = (cov, holes) => cov.flatMap(([a, b]) => sub(a, b, holes.filter(h => h >= a && h <= b).map(h => [h, h])));

const counts = {};
function install(t, w) {
  const c = {http: 0, calls: 0, store: 0, bulk: 0, maxSpan: 0, maxBatch: 0, oneBlock: 0, methods: {}};
  Object.assign(counts, {now: c});
  const st = {covered: [[H - 30_000_000, TIP]], tip: TIP, mode: 'ok', stale: [], maxRows: Infinity, used429: 0, ...(w.store || {})};
  const chainLogs = [...w.logs].sort(order);
  const one = ({method, params}) => {
    c.calls++; c.methods[method] = (c.methods[method] || 0) + 1;
    if (method === 'eth_blockNumber') return hex(H);
    if (method === 'eth_getBlockByNumber') {
      if (params[0] === 'latest') return {number: hex(H), hash: word(H), timestamp: hex(Math.floor(Date.now() / 1000))};   // the seller read's freshness check
      const b = Number(BigInt(params[0])); return {number: hex(b), hash: word(b), timestamp: hex(Math.floor(b / 8))};   // 8 blocks a second
    }
    if (method === 'eth_getLogs') { const f = params[0], span = Number(BigInt(f.toBlock)) - Number(BigInt(f.fromBlock)) + 1; c.maxSpan = Math.max(c.maxSpan, span); if (span === 1) c.oneBlock++; return chainLogs.filter(l => matches(f, l)); }
    if (method === 'eth_getTransactionByHash') return {hash: params[0], from: (w.senders?.[params[0]] ?? w.me).toLowerCase()};
    if (method === 'eth_chainId') return '0x1237';
    if (method === 'eth_getCode') return '0x';
    if (method === 'eth_call') {
      const to = String(params[0].to).toLowerCase(), s = params[0].data.slice(0, 10);
      if (s === '0x95d89b41') return w.syms?.[to] ? abiString(w.syms[to]) : '0x';
      if (s === '0x70a08231') return word(5_000_000);
      if (s === '0x18160ddd' || s === '0x8da5cb5b') return '0x';
      if (s === '0xe94a0102') return word(0);
      return '0x' + '0'.repeat(24) + HOUSE;
    }
    return '0x1';
  };
  const storeAnswer = q => {
    c.store++;
    if (st.mode === 'down') return Response.json({jsonrpc: '2.0', id: 1, error: {code: -32603, message: 'transfer store unavailable'}}, {status: 503});
    if (st.mode === 'nomethod') return Response.json({jsonrpc: '2.0', id: 1, error: {code: -32601, message: 'method not allowed'}});
    if (st.mode === '429' || (st.mode === '429once' && !st.used429++)) return Response.json({jsonrpc: '2.0', id: 1, error: {code: -32005, message: 'rate limited'}}, {status: 429, headers: {'retry-after': '1'}});
    if (st.mode === 'throw') throw new TypeError('fetch failed');
    const me = q.address.toLowerCase(), from = q.fromBlock, to = q.toBlock, side = q.side || 'both', limit = q.limit ?? 20_000;
    // holes: the blocks the fixture names (unfinished reads)
    const holeList = [...new Set(st.holes || [])].sort((a, b) => a - b), cov = minus(st.covered, holeList);
    const covered = inter(from, to, cov), unread = sub(from, to, cov);
    const rows = [...chainLogs.filter(storable), ...st.stale].map(rowOf).filter(r => r.block >= from && r.block <= to && covered.some(([a, b]) => r.block >= a && r.block <= b)
      && (side === 'from' ? r.from === me : side === 'to' ? r.to === me : r.from === me || r.to === me)).sort((a, b) => a.block - b.block || a.log_index - b.log_index);
    const over = rows.length > Math.min(limit, st.maxRows);
    const holes = holeList.filter(b => b >= from && b <= to && st.covered.some(([a, z]) => b >= a && b <= z)).slice(0, 100).map(block => ({block, reason: 'odd'}));
    const result = {status: over ? 'over_limit' : unread.length ? 'unread' : 'ok', address: me, from_block: from, to_block: to, store_tip: st.tip, covered, unread, holes,
      count: over ? null : rows.length, rows: over ? [] : rows};
    if (st.mangle) st.mangle(result);
    return Response.json({jsonrpc: '2.0', id: 1, result});
  };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const u = String(input?.url || input);
    if (u.endsWith('/verify')) return Response.json({isValid: true});
    if (u.endsWith('/settle')) return Response.json({success: true, transaction: word(44)});
    if (u !== RELAY) return new Response('refused', {status: 503});
    c.http++;
    const body = JSON.parse(init.body);
    if (!Array.isArray(body) && body.method === 'njc_transfers') return storeAnswer(body.params[0]);
    const list = Array.isArray(body) ? body : [body];
    if (list.some(x => x.method === 'eth_getLogs')) {
      if (st.logs429) return Response.json({jsonrpc: '2.0', id: null, error: {code: -32005, message: 'rate limited (retry shortly)'}}, {status: 429, headers: {'retry-after': '1'}});
      const f = st.chainFaults?.shift(); if (f) return Response.json(f.json, {status: f.status, headers: f.headers || {}});
    }
    c.maxBatch = Math.max(c.maxBatch, list.length);
    if (list.length > 5 || list.some(x => x.method === 'eth_getLogs' && Number(BigInt(x.params[0].toBlock)) - Number(BigInt(x.params[0].fromBlock)) > 2000)) c.bulk++;
    const out = list.map(x => ({jsonrpc: '2.0', id: x.id, result: one(x)}));
    return Response.json(Array.isArray(body) ? out : out[0]);
  });
  return {c, st};
}

// One wallet's world: real and planted counterparties at every depth the checks read (history, payees, ledger, income, tail).
function world(extra = {}) {
  const me = rnd(), PAYEE1 = '0xabc1' + randomBytes(16).toString('hex') + 'def9', LOOK1 = '0xabc1' + randomBytes(16).toString('hex') + 'def9';
  const PAYEE2 = rnd(), PAYEE3 = rnd(), PAYEE4 = rnd(), FAKE = rnd(), OTHER = rnd(), NFT = rnd(), ATTACKER = rnd(), TAILS = rnd();
  const spoof = rnd32(), T1 = rnd32(), T2 = rnd32(), T3 = rnd32(), B3 = H - 40_000;
  const logs = [
    xfer(USDG, me, PAYEE1, 1_000_000n, H - 5_000_000),                       // paid in USDG, outside the history window
    xfer(JAZZ, me, PAYEE2, 5n * 10n ** 18n, H - 100),                         // paid in $JAZZ in the tail (the store lags 300)
    xfer(USDG, me, PAYEE3, 2_000_000n, B3, {li: 3, tx: T1}), xfer(JAZZ, me, PAYEE3, 9n, B3, {li: 1, tx: T2}), xfer(USDG, me, PAYEE3, 3n, B3, {li: 5, tx: T3}),   // ties
    xfer(FAKE, me, LOOK1, 0n, H - 10_000, {tx: spoof}),                       // a fake "USDG" planting a lookalike of PAYEE1
    xfer(USDG, me, me, 7n, H - 150_000),                                      // a self-transfer: both searches return it
    nft(NFT, me, rnd(), 1, H - 50), nft(NFT, me, rnd(), 2, H - 60_000),       // ERC-721: four topics, never a row
    xfer(USDG, TAILS, me, 11n, H - 20), xfer(OTHER, rnd(), me, 1n, H - 1500), xfer(OTHER, rnd(), me, 2n, H - 2500),
    xfer(USDG, rnd(), me, 13n, H - 2000), xfer(USDG, rnd(), me, 17n, TAIL_FROM),   // both sides of the tail's first block
    xfer(USDG, me, PAYEE4, 4_000_000n, H - 12_000_000),                       // income only (past the ledger's 11.37M)
    xfer(USDG, rnd(), me, 50_000_000n, H - 20_000_000),                       // income only
    xfer(USDG, rnd(), me, 21n, H - 1_000_000), xfer(JAZZ, rnd(), me, 23n, H - 8_000_000),
    ...Array.from({length: 12}, (_, i) => xfer(i % 2 ? USDG : OTHER, rnd(), me, 100n + BigInt(i), H - 3_000 - i * 19_000)),   // every history window
    ...(extra.logs?.(me) || []),
  ];
  return {me, logs, PAYEE1, LOOK1, PAYEE2, PAYEE3, PAYEE4, senders: {[spoof]: ATTACKER, ...(extra.senders || {})},
    syms: {[USDG]: 'USDG', [JAZZ]: 'JAZZ', [FAKE]: 'USDG​', [OTHER]: 'WETH', [NFT]: 'CATS'}, store: extra.store};
}
const STORE_ENV = {};   // extra store-mode vars a test sets (and removes) for bothWays
const storeMode = on => setChecksStoreEnv(on ? {CHECKS_STORE: 'on', ...STORE_ENV} : {});
async function bothWays(t, w, run) {
  const {c, st} = install(t, w);
  storeMode(false); const before = {...c, methods: {...c.methods}};
  const chain = await run(); const chainCalls = {http: c.http - before.http, calls: c.calls - before.calls, store: c.store - before.store, bulk: c.bulk - before.bulk};
  storeMode(true); const mid = {...c, methods: {...c.methods}}; c.maxSpan = 0; c.maxBatch = 0;
  let store, error = null;
  try { store = await run(); } catch (e) { error = e; } finally { storeMode(false); }
  return {chain, store, error, st, c, chainCalls, storeCalls: {http: c.http - mid.http, calls: c.calls - mid.calls, store: c.store - mid.store, bulk: c.bulk - mid.bulk, maxSpan: c.maxSpan, maxBatch: c.maxBatch,
    getLogs: (c.methods.eth_getLogs || 0) - (mid.methods.eth_getLogs || 0), oneBlock: c.oneBlock - mid.oneBlock}};
}

// ---- the store client ----------------------------------------------------------------------------------------------
test('a store row converts to the exact log the chain returns for it', () => {
  const me = rnd(), l = xfer(USDG, me, rnd(), 123456789n, H - 7);
  assert.deepEqual(logOf(rowOf(l)), l);
});

test('flag off (the default): every check reads the chain as before; no store call is made', async t => {
  const w = world(), {c} = install(t, w);
  storeMode(false);
  const r = await poisonCheck(w.me);
  assert.equal(c.store, 0);
  assert.equal(c.methods.eth_getLogs, 16 + 4, 'the 16 history windows and the 4 wide payee windows (2 ranges x 2 tokens)');
  assert.ok(r.poisoned.length && r.lookalikes.length);
});

test('parity: poison-check, store + tail vs chain, on a wallet with planted poison, ties, a self-transfer and NFTs', async t => {
  const w = world(), r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.store, r.chain);
  // the fixture exercises what it should
  assert.ok(r.chain.poisoned.some(p => p.to === w.LOOK1.toLowerCase()) && r.chain.lookalikes.some(x => x.fake === w.LOOK1.toLowerCase()));
  assert.ok(r.chain.realCounterparties.includes(w.PAYEE2.toLowerCase()), 'a payee paid in the tail only');
  assert.equal(r.chain.transfers, 12 + 5 + 3 + 1 + 1 + 2, 'every history row (spread, near the tail, the ties, $JAZZ, the fake), the self-transfer twice');
  t.diagnostic(`poison-check calls: chain ${JSON.stringify(r.chainCalls)} | store ${JSON.stringify(r.storeCalls)}`);
  assert.equal(r.storeCalls.bulk, 0, 'no bulk read at the relay');
  assert.ok(r.storeCalls.maxSpan <= TAIL_CHUNK && r.storeCalls.maxBatch <= 3, 'pieces the relay\'s fallback (drpc free plan) can serve');
  assert.equal(r.storeCalls.getLogs, 8, 'the tail only (store tip - 63 to the head: 364 blocks), sent and received, in 100-block pieces');
  assert.equal(r.storeCalls.store, 4, 'the tip probe, history sent, history received, payees sent');
  assert.ok(r.chainCalls.bulk >= 5, 'the chain path is bulk at the relay');
});

test('parity: send-check verdicts KNOWN (store), KNOWN (tail), BLOCKED (lookalike), REVIEW/UNKNOWN, the tie\'s token and tx', async t => {
  const w = world();
  for (const to of [w.PAYEE1, w.PAYEE2, w.PAYEE3, w.LOOK1, w.PAYEE4, rnd()]) {
    const r = await bothWays(t, w, () => sendCheck(w.me, to));
    assert.equal(r.error, null, r.error?.message);
    assert.deepEqual(r.store, r.chain, to);
  }
  const {c} = install(t, w); storeMode(true);
  try {
    assert.equal((await sendCheck(w.me, w.PAYEE1)).verdict, 'KNOWN');
    assert.equal((await sendCheck(w.me, w.PAYEE2)).verdict, 'KNOWN');
    assert.equal((await sendCheck(w.me, w.LOOK1)).verdict, 'BLOCKED');
    const tie = await sendCheck(w.me, w.PAYEE3);
    assert.equal(tie.verdict, 'KNOWN'); assert.match(tie.why, /in USDG/, 'the wide path reads USDG before $JAZZ in a window');
    assert.equal((await sendCheck(w.me, w.PAYEE4)).verdict, 'UNKNOWN', 'paid 12M blocks ago: outside the 14-day payee window');
    assert.ok(c.store > 0);
  } finally { storeMode(false); }
});

test('parity: full-check of a wallet (poison, 30-day income, 14-day ledger) from one head and one tail', async t => {
  const w = world(), r = await bothWays(t, w, () => fullCheck(w.me));
  assert.equal(r.error, null, r.error?.message);
  const strip = x => { const y = structuredClone(x); delete y.checkedAt; delete y.reads.incomeRead.read; return y; };
  assert.equal(r.chain.complete, true, JSON.stringify(r.chain.failedReads));
  assert.equal(r.store.complete, true, JSON.stringify(r.store.failedReads));
  assert.deepEqual(strip(r.store), strip(r.chain));
  assert.deepEqual(r.store.reads.incomeRead.read, {from: 'store', asOfBlock: H, ageMs: 0}, 'the one intended difference: where the income rows came from');
  assert.ok(r.chain.reads.incomeRead.payers.some(p => p.usdg === 50), 'the fixture reaches the income window');
  assert.ok(r.chain.reads.usdgLedger14d.transfers > 0);
  t.diagnostic(`full-check calls: chain ${JSON.stringify(r.chainCalls)} | store ${JSON.stringify(r.storeCalls)}`);
  assert.equal(r.storeCalls.store, 8, 'the tip probe, then poison 3, ledger 2, income 2');
});

test('tail with new transfers: rows above the store tip come from the chain (the store is never asked for the tail)', async t => {
  const w = world({store: {tip: H - 1900, covered: [[H - 30_000_000, H - 1900]]}});
  const r = await bothWays(t, w, () => sendCheck(w.me, w.PAYEE2));
  assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain); assert.equal(r.store.verdict, 'KNOWN');
});

test('reorg overlap: a store row in its newest 64 blocks that the chain no longer has never reaches an answer', async t => {
  const w = world(), ghost = rnd();
  w.store = {stale: [xfer(USDG, w.me, ghost, 9_999n, TIP - 10, {li: 40})], covered: [[H - 30_000_000, TIP]]};
  for (const run of [() => poisonCheck(w.me), () => sendCheck(w.me, ghost)]) {
    const r = await bothWays(t, w, run);
    assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain);
  }
  install(t, w); storeMode(true);
  try { assert.equal((await sendCheck(w.me, ghost)).verdict, 'UNKNOWN'); } finally { storeMode(false); }
});

test('over_limit splits the range in halves and still matches; a wallet too busy for the call cap refuses', async t => {
  const w = world({store: {maxRows: 10}});
  const r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain);
  assert.ok(r.storeCalls.store > 3, 'split calls');
  const busy = world({store: {maxRows: 0}}), b = await bothWays(t, busy, () => poisonCheck(busy.me));
  assert.equal(b.error?.storeRefusal, 'busy_wallet');
});

test('the payee window\'s stepping branch (9,000+ rows, the PAYEE_MAX cut) matches the chain path', async t => {
  const many = me => Array.from({length: 9_100}, (_, i) => xfer(i % 3 ? USDG : JAZZ, me, rnd(), 1n + BigInt(i), H - 3_000 - i * 1_000));
  const w = world({logs: many}), r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(r.error, null, r.error?.message);
  assert.equal(r.chain.payeeWindow.complete, false, 'cut by PAYEE_MAX'); assert.ok(r.chain.payeeWindow.fromBlock > H - 9_676_800);
  assert.deepEqual(r.store, r.chain);
});

// ---- refusals: nothing read, nothing charged --------------------------------------------------------------------------
const refuses = async (t, w, kind) => {
  const r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.ok(r.chain.verdict, 'the chain path answers');
  assert.ok(isStoreRefusal(r.error), String(r.error?.message)); assert.equal(r.error.storeRefusal, kind);
  assert.match(r.error.message, /nothing was charged/);
  return r;
};
test('unread: a gap below the tail (the backfill not there yet) refuses', async t => {
  await refuses(t, world({store: {covered: [[H - 4_000_000, TIP]]}}), 'unread');
  await refuses(t, world({store: {covered: [[H - 30_000_000, H - 5_100_000], [H - 4_900_000, TIP]]}}), 'unread');
});
test('unread: a store that lags more than the tail refuses', async t => {
  await refuses(t, world({store: {tip: H - 2500, covered: [[H - 30_000_000, H - 2500]]}}), 'unread');
});
test('store down (503), no store method (-32601), unreachable, busy (429 twice), malformed: each refuses', async t => {
  await refuses(t, world({store: {mode: 'down'}}), 'unavailable');
  await refuses(t, world({store: {mode: 'nomethod'}}), 'unavailable');
  await refuses(t, world({store: {mode: 'throw'}}), 'unreachable');
  await refuses(t, world({store: {mode: '429'}}), 'busy');
  await refuses(t, world({store: {mangle: r => { if (r.rows[0]) r.rows[0].block = r.to_block + 1; }}}), 'malformed');
  await refuses(t, world({store: {mangle: r => { r.from_block += 1; }}}), 'malformed');
  await refuses(t, world({store: {mangle: r => { if (r.rows[0]) [r.rows[0].from, r.rows[0].to] = [r.rows[0].to, r.rows[0].from]; }}}), 'malformed');
});
test('429 once: waited out (its retry-after) and the answer matches', async t => {
  const w = world({store: {mode: '429once'}}), r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain);
});
test('a store failure never rests the relay for the chain readers', async t => {
  const w = world({store: {mode: 'down'}}); install(t, w); storeMode(true);
  try { await assert.rejects(poisonCheck(w.me), e => e.storeRefusal === 'unavailable'); } finally { storeMode(false); }
  assert.equal(keyedResting(RELAY), false);
  assert.deepEqual(await readChain([['eth_blockNumber', []]]), [hex(H)]);
});
test('no relay configured: refuses (never a guess)', async t => {
  setKeyed({RPC_KEYED: ''});
  try { await assert.rejects(storeCall({address: rnd(), fromBlock: 1, toBlock: 2, side: 'from'}), e => e.storeRefusal === 'unconfigured'); }
  finally { setKeyed({RPC_KEYED: RELAY}); }
});
test('the source never asks the store for a block of the tail', async t => {
  const w = world(), seen = [];
  install(t, w);
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (u, init) => { const b = JSON.parse(init.body); if (b.method === 'njc_transfers') seen.push(b.params[0]); return real(u, init); });
  const src = storeSource({address: w.me, head: H});
  await Promise.all([src.sent(H - 300_000), src.received(H - 300_000)]);
  assert.equal(seen.length, 3);
  assert.deepEqual({...seen[0], address: null}, {address: null, fromBlock: H - STORE_TAIL + 1, toBlock: H, side: 'from', limit: 1}, 'the tip probe: coverage only');
  for (const q of seen.slice(1)) assert.equal(q.toBlock, TIP - STORE_OVERLAP, 'the store answers up to the tail; the tail starts 64 blocks below its tip');
});
// the relay passing on a fallback node's refusal, as it does when the official node is throttled (12-28 live)
const DRPC = {jsonrpc: '2.0', id: 1, error: {code: 35, message: 'ranges over 100 blocks are not supported on free plan'}};
const ARCHIVE = {jsonrpc: '2.0', error: {code: -32602, message: 'Archive requests require a personal token.'}, id: 1};
test('the tail and the small reads wait out a busy relay (429, a fallback\'s refusal) and answer; the relay is never rested', async t => {
  const w = world(), {st} = install(t, w);
  st.chainFaults = [{status: 429, json: {jsonrpc: '2.0', id: null, error: {code: -32005, message: 'rate limited (retry shortly)'}}, headers: {'retry-after': '1'}},
    {status: 400, json: DRPC}, {status: 403, json: ARCHIVE}, {status: 200, json: [{jsonrpc: '2.0', id: 0, error: {code: -32005, message: 'limit'}}]}];
  storeMode(true);
  let r; try { r = await poisonCheck(w.me); } finally { storeMode(false); }
  assert.equal(st.chainFaults.length, 0, 'every fault was met');
  assert.equal(keyedResting(RELAY), false);
  storeMode(false); assert.deepEqual(r, await poisonCheck(w.me));
});
test('a relay that never lets the tail through refuses at the read\'s deadline (never a guess), and is not rested', async t => {
  const w = world(), {st} = install(t, w);
  st.logs429 = true;
  const src = storeSource({address: w.me, head: H, until: Date.now() + 1500});
  await assert.rejects(src.sent(H - 300_000), e => e.storeRefusal === 'chain');
  assert.equal(keyedResting(RELAY), false);
});
// Store review P1 (7b9b8ae): a Transfer with a dirty address topic (anything in its top 12 bytes). The chain path decodes the dirty
// topic's low 20 bytes as the counterparty; the store keeps the row for its clean side with the dirty side null and its raw
// topic in from_topic / to_topic, and the store path must decode it the same way. The same chain logs feed both paths (the
// store's rows come from them by the store's rule above): every answer must match, lures included.
const dirty = a => '0x' + 'ff'.repeat(12) + a.slice(2).toLowerCase();
function dirtyWorld() {
  const SPAM = rnd(), FAKE2 = rnd(), ATTACKER2 = rnd(), T2 = rnd32(), look = () => '0xabc1' + randomBytes(16).toString('hex') + 'def9';   // PAYEE1's ends
  const L = [look(), look(), look(), look()];
  const lure = (token, from, to, b, li, tx = rnd32()) => { const l = xfer(token, rnd(), rnd(), 1n, b, {li, tx}); l.topics = [TRANSFER, from, to]; return l; };
  const w = world({logs: me => [
    lure(SPAM, dirty(L[0]), pad(me), H - 70_000, 60),             // incoming lure: dirty from copies a real payee's ends
    lure(FAKE2, pad(me), dirty(L[1]), H - 80_000, 61, T2),        // fake-USDG "sent by this wallet" to a dirty lookalike
    lure(SPAM, pad(me), dirty(L[2]), H - 90_000, 62),             // outgoing lure
    lure(SPAM, dirty(L[3]), pad(me), H - 50, 63),                 // in the chain tail
    lure(SPAM, dirty(me), pad(me), H - 100_000, 64),              // a dirty topic whose low bytes are the wallet itself
    lure(SPAM, dirty(rnd()), dirty(me), H - 110_000, 65),         // both sides dirty: the chain's exact search never returns it
  ]});
  w.senders[T2] = ATTACKER2; w.syms[SPAM] = 'SPAM'; w.syms[FAKE2] = 'USDG​';
  return {w, L};
}
test('dirty address topics: the same chain logs through the chain path and the store path give the same answers (lures kept)', async t => {
  const {w, L} = dirtyWorld();
  const p = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(p.error, null, p.error?.message);
  assert.deepEqual(p.store, p.chain);
  for (const k of [0, 2, 3]) assert.ok(p.chain.lookalikes.some(x => x.fake === L[k]), `lure ${k} is a lookalike on the chain path`);
  assert.ok(p.chain.poisoned.some(x => x.to === L[1]), 'the fake-USDG lure is a poisoned transfer');
  for (const to of [L[1], L[0], L[2], w.PAYEE1, rnd()]) {
    const r = await bothWays(t, w, () => sendCheck(w.me, to));
    assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain, to);
    if (to === L[1]) assert.equal(r.chain.verdict, 'BLOCKED');
  }
  const f = await bothWays(t, w, () => fullCheck(w.me));
  const strip = x => { const y = structuredClone(x); delete y.checkedAt; delete y.reads.incomeRead.read; return y; };
  assert.equal(f.store.complete, true); assert.deepEqual(strip(f.store), strip(f.chain));
});
test('a dirty side without its raw topic (a store from before from_topic / to_topic) refuses; so does a null on the wallet\'s own side', async t => {
  const noTopic = r => { for (const x of r.rows) { delete x.from_topic; delete x.to_topic; } };
  await refuses(t, {...dirtyWorld().w, store: {mangle: noTopic}}, 'malformed');
  const own = r => { const x = r.rows[0]; if (x) { if (x.from === r.address) x.from = null; else x.to = null; } };
  await refuses(t, world({store: {mangle: own}}), 'malformed');
  const cleanTopic = r => { for (const x of r.rows) { if (x.to === null) x.to_topic = pad(rnd()); if (x.from === null) x.from_topic = pad(rnd()); } };
  await refuses(t, {...dirtyWorld().w, store: {mangle: cleanTopic}}, 'malformed');
});

// Review P2: a malformed Transfer log from any contract makes its block a store-wide hole. Up to HOLE_MAX hole blocks in a side's
// range are read on chain for this wallet (exact topic search, one block a call) and merged; more refuses.
test('holes: up to 20 hole blocks are read on chain for this wallet and every answer matches (a malformed log nearby too)', async t => {
  const PAYEE5 = rnd(), oddLog = me => { const l = xfer(USDG, rnd(), me, 1n, H - 120_000, {li: 80}); l.data = '0x' + '00'.repeat(63) + '07' + '00'.repeat(1); return l; };
  const w = world({logs: me => [xfer(USDG, me, PAYEE5, 3_000_000n, H - 6_000_000, {li: 81}), oddLog(me)], store: {holes: [H - 6_000_000, H - 7_000_001, H - 150_000]}});
  for (const run of [() => poisonCheck(w.me), () => sendCheck(w.me, PAYEE5), () => fullCheck(w.me)]) {
    const r = await bothWays(t, w, run);
    assert.equal(r.error, null, r.error?.message);
    const strip = x => { const y = structuredClone(x); delete y.checkedAt; if (y.reads) delete y.reads.incomeRead.read; return y; };
    assert.deepEqual(strip(r.store), strip(r.chain));
  }
  install(t, w); storeMode(true);
  try { assert.equal((await sendCheck(w.me, PAYEE5)).verdict, 'KNOWN', 'the payment in a hole block came from the chain'); } finally { storeMode(false); }
});
test('holes: each (side, block) is read on chain once per check, shared by all its ranges and legs', async t => {
  // 3 hole blocks (the default cap): 2 in the history window (in every range), 1 only in the payee window and wider (the sent
  // side's wider ranges, and the full check's received ledger and income ranges)
  const holes = [H - 6_000_000, H - 150_000, H - 120_000];
  for (const [run, want, perRange] of [[me => poisonCheck(me), 2 + 3, 7], [me => fullCheck(me), 3 + 3, 19]]) {
    const w = world({store: {holes}});
    const r = await bothWays(t, w, () => run(w.me));
    assert.equal(r.error, null, r.error?.message);
    assert.equal(r.storeCalls.oneBlock, want, `one read per (side, block): ${r.storeCalls.oneBlock} (per range it was ${perRange})`);
  }
});
test('holes: more than the cap (CHECKS_STORE_HOLE_MAX, default 3) refuses unpaid, before any offer; the cap is configurable', async t => {
  const four = [H - 6_000_000, H - 150_000, H - 120_000, H - 100_000];
  await refuses(t, world({store: {holes: four}}), 'unread');
  await refuses(t, world({store: {holes: Array.from({length: 21}, (_, i) => H - 100_000 - i * 7)}}), 'unread');
  await refuses(t, world({store: {mangle: r => { if (r.unread.length) r.holes = []; }, holes: [H - 100_000]}}), 'unread');
  // the unpaid offer: refused before any payment is asked
  const w = world({store: {holes: four}}); install(t, w); const {QDB} = db();
  preflightReset();
  const env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  const off = await get(`/x402/send-check?from=${w.me}&to=${w.PAYEE1}`, env), j = await off.json();
  assert.equal(off.status, 503); assert.equal(j.why, 'unread'); assert.equal(off.headers.get('payment-required'), null);
  preflightReset();
  assert.equal((await get(`/x402/send-check?from=${w.me}&to=${w.PAYEE1}`, {...env, CHECKS_STORE_HOLE_MAX: '4'})).status, 402, 'a cap of 4 offers it');
  // and the read itself, with the cap raised
  STORE_ENV.CHECKS_STORE_HOLE_MAX = '4';
  try { const r = await bothWays(t, w, () => poisonCheck(w.me)); assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain); }
  finally { delete STORE_ENV.CHECKS_STORE_HOLE_MAX; }
});

// Store 8e3867f: a malformed Transfer (odd data length or topic count) is a row with amount null and its raw data; the check must
// treat it exactly as the chain path treats that log, and never turn a null amount into a number.
const malformedLogs = (me, {big = false} = {}) => {
  const SPAM = '0x' + '5a'.repeat(20), log = (token, topics, data, b, li) => { const l = xfer(token, rnd(), rnd(), 0n, b, {li}); l.topics = topics; l.data = data; return l; };
  return [
    log(SPAM, [TRANSFER, pad(rnd()), pad(me)], '0x' + '00'.repeat(31) + '09' + 'ab', H - 60_000, 90),           // 33 bytes, received
    log(SPAM, [TRANSFER, pad(me), pad(rnd())], '0x', H - 61_000, 91),                                            // no data, sent
    log(SPAM, [TRANSFER, pad(me)], '0x' + '00'.repeat(31) + '05', H - 62_000, 92),                               // 2 topics (no to)
    log(SPAM, [TRANSFER, pad(me), dirty(rnd())], '0x' + '11'.repeat(40), H - 63_000, 93),                        // 40 bytes, dirty to
    log(USDG, [TRANSFER, pad(rnd()), pad(me)], '0x' + '00'.repeat(32) + '01', H - 64_000, 94),                  // a 33-byte "USDG" in
    log(SPAM, [TRANSFER, pad(rnd()), pad(me)], '0x' + '00'.repeat(31) + '03' + 'cd', H - 40, 95),               // in the chain tail
    log(SPAM, [TRANSFER, pad(me)], '0x' + 'ee'.repeat(1500), H - 65_000, 96),                                   // 2 topics, data cut: never read
    ...(big ? [log(SPAM, [TRANSFER, pad(rnd()), pad(me)], '0x' + 'ee'.repeat(1500), H - 66_000, 97)] : []),     // 3 topics, data cut
  ];
};
test('malformed transfers: the same chain logs give the same poison, send and full answers on both paths; a null amount is never a number', async t => {
  const w = world({logs: me => malformedLogs(me)});
  const fresh = rnd();
  for (const run of [() => poisonCheck(w.me), () => sendCheck(w.me, w.PAYEE1), () => sendCheck(w.me, fresh), () => fullCheck(w.me)]) {
    const r = await bothWays(t, w, run);
    assert.equal(r.error, null, r.error?.message);
    const strip = x => { const y = structuredClone(x); delete y.checkedAt; if (y.reads) delete y.reads.incomeRead.read; return y; };
    assert.deepEqual(strip(r.store), strip(r.chain));
  }
  // the store really answered them as malformed rows, and logOf rebuilt the chain's log from the raw data, not from a number
  const row = rowOf(malformedLogs(w.me)[1]);
  assert.equal(row.amount, null); assert.equal(row.data, '0x');
  assert.deepEqual(logOf(row).data, '0x'); assert.equal(logOf(rowOf(malformedLogs(w.me)[2])).topics.length, 2);
});
test('malformed transfers: a 3-topic one whose data the store cut (data_len > 1 KB) is read on chain in one block read and matches', async t => {
  for (const [run, n] of [[me => poisonCheck(me), 1], [me => fullCheck(me), 1]]) {
    const w = world({logs: me => malformedLogs(me, {big: true})});
    const r = await bothWays(t, w, () => run(w.me));
    assert.equal(r.error, null, r.error?.message);
    const strip = x => { const y = structuredClone(x); delete y.checkedAt; if (y.reads) delete y.reads.incomeRead.read; return y; };
    assert.deepEqual(strip(r.store), strip(r.chain));
    assert.equal(r.storeCalls.oneBlock, n, 'that block, received side, once');
    if (r.chain.verdict) assert.match(r.chain.verdict, /poisoned|no poisoning/);
  }
  // it counts toward the cap: with 3 holes as well, the read refuses unpaid
  await refuses(t, world({logs: me => malformedLogs(me, {big: true}), store: {holes: [H - 6_000_000, H - 150_000, H - 120_000]}}), 'unread');
});
test('malformed transfers: odd fields refuse', async t => {
  await refuses(t, world({logs: me => malformedLogs(me), store: {mangle: r => { for (const x of r.rows) if (x.amount === null) delete x.data; }}}), 'malformed');
  await refuses(t, world({logs: me => malformedLogs(me), store: {mangle: r => { for (const x of r.rows) if (x.amount === null) x.data_len += 1; }}}), 'malformed');
  // a missing topic is only possible for a malformed row's `to`
  await refuses(t, world({store: {mangle: r => { for (const x of r.rows) if (x.to !== r.address) { x.to = null; delete x.to_topic; } }}}), 'malformed');
});
test('legacy_ranges in the window: the store path refuses unpaid (and the unpaid offer is not made)', async t => {
  const legacy = r => { r.legacy_ranges = [[H - 5_000_000, H - 4_999_000]]; };
  await refuses(t, world({store: {mangle: legacy}}), 'legacy');
  const w = world({store: {mangle: legacy}}); install(t, w); const {QDB} = db();
  preflightReset();
  const r = await get(`/x402/poison-check?address=${w.me}`, {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'}), j = await r.json();
  assert.equal(r.status, 503); assert.equal(j.why, 'legacy'); assert.equal(r.headers.get('payment-required'), null);
});
test('reorg overlap stays 64 blocks when the store lags near the 2,000-block limit', async t => {
  const tip = H - 1990, w = world({store: {tip, covered: [[H - 30_000_000, tip]]}}), seen = [];
  install(t, w);
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (u, init) => { const b = JSON.parse(init.body); if (b.method === 'njc_transfers') seen.push(b.params[0]); return real(u, init); });
  const src = storeSource({address: w.me, head: H});
  await src.sent(H - 300_000);
  assert.equal(seen[1].toBlock, tip - STORE_OVERLAP);
  const r = await bothWays(t, w, () => poisonCheck(w.me));
  assert.equal(r.error, null, r.error?.message); assert.deepEqual(r.store, r.chain);
});

// ---- the paid path: flag off unchanged, holds still first, the unpaid offer gated on coverage, a refused read never charged
const account = key(733), payer = addressOf(account);
function proof(n, amount = '900000') {
  const accepted = {network: 'eip155:4663', scheme: 'exact', amount, payTo: CITY, asset: USDG};
  const authorization = {from: payer, to: CITY, value: amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240), nonce: word(n)};
  return {x402Version: 2, accepted, payload: {authorization, signature: signAuth(account, authorization)}};
}
const db = () => { const sqlite = new DatabaseSync(':memory:'); sqlite.exec(QUEUE_SQL); return {sqlite, QDB: d1(sqlite)}; };
const rows = (sqlite, table) => sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table) ? sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n : 0;
const O = 'https://store.example', ctx = {waitUntil() {}};
const get = (path, env, headers = {}) => worker.fetch(new Request(O + path, {headers}), env, ctx);

test('paid path, flag off: the unpaid 402 is unchanged and makes no store call; held checks stay held whatever the flag', async t => {
  const w = world(), {c} = install(t, w), {QDB} = db();
  preflightReset();
  const offer = await get(`/x402/poison-check?address=${w.me}`, {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY});
  assert.equal(offer.status, 402, await offer.clone().text().then(x => x.slice(0, 300))); assert.equal(c.store, 0);
  for (const env of [{CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY}, {CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'}]) {
    for (const path of [`/x402/poison-check?address=${w.me}`, `/x402/send-check?from=${w.me}&to=${w.PAYEE1}`, `/x402/full-check?address=${w.me}`]) {
      const r = await get(path, env); assert.equal(r.status, 503); assert.equal((await r.json()).held, true, path);
    }
  }
  assert.equal(c.store, 0, 'a held check reads nothing, flag on or off');
});

test('paid path, flag on: covered → 402, then the signed read answers from the store and queues one settlement', async t => {
  const w = world(), {c} = install(t, w), {sqlite, QDB} = db(), env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  preflightReset();
  const path = `/x402/poison-check?address=${w.me}`;
  const offer = await get(path, env);
  assert.equal(offer.status, 402, await offer.clone().text().then(x => x.slice(0, 200)));
  assert.ok(c.store >= 1, 'the preflight probed coverage');
  const rh = JSON.parse(atob(offer.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
  const p = proof(901); p.accepted = rh;
  const paid = await get(path, env, {'payment-signature': btoa(JSON.stringify(p))}), j = await paid.json();
  assert.equal(paid.status, 200, JSON.stringify(j).slice(0, 300));
  storeMode(false); const chainAnswer = await poisonCheck(w.me);
  const {payment, ...answer} = j; assert.deepEqual(answer, chainAnswer);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM njc_settle_queue WHERE status='queued'").get().n, 1);
});

test('paid path, flag on: unread → no offer (503 temporarily unavailable), and a signed call is refused unpaid: no claim, no settlement', async t => {
  const w = world({store: {covered: [[H - 4_000_000, TIP]]}}), {c} = install(t, w), {sqlite, QDB} = db(), env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  preflightReset();
  for (const path of [`/x402/poison-check?address=${w.me}`, `/x402/send-check?from=${w.me}&to=${w.PAYEE1}`, `/x402/full-check?address=${w.me}`]) {
    preflightReset();
    const r = await get(path, env), j = await r.json();
    assert.equal(r.status, 503, path); assert.equal(r.headers.get('payment-required'), null, 'no offer to sign');
    assert.equal(j.available, false); assert.equal(j.paid, false); assert.equal(j.why, 'unread'); assert.match(j.reason, /nothing is charged/);
  }
  // halt-check is not store-backed: still offered
  assert.equal((await get('/x402/halt-check?symbol=AAPL', env)).status, 402);
  // the signed path (a signature made before the store fell behind): refused before any claim or settlement
  const p = proof(902);
  const paid = await get(`/x402/poison-check?address=${w.me}`, env, {'payment-signature': btoa(JSON.stringify(p))}), j = await paid.json();
  assert.equal(paid.status, 503, JSON.stringify(j).slice(0, 300)); assert.equal(j.paid, false); assert.match(j.note, /Nothing was charged/);
  assert.equal(rows(sqlite, 'njc_settle_queue'), 0, 'no settlement queued');
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM x402_claims WHERE tx IS NOT NULL").get()?.n ?? 0, 0);
  assert.ok(c.store > 0);
});

test('paid path, flag on: the store fails between a covered offer and the signed read (send, full): 503, nothing queued, never PENDING', async t => {
  for (const [path, price, n] of [['send-check', '900000', 911], ['full-check', '2700000', 912]]) {
    const w = world(), {st} = install(t, w), {sqlite, QDB} = db(), env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
    preflightReset();
    const url = path === 'send-check' ? `/x402/send-check?from=${w.me}&to=${w.PAYEE1}` : `/x402/full-check?address=${w.me}`;
    const offer = await get(url, env);
    assert.equal(offer.status, 402, path);
    const rh = JSON.parse(atob(offer.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
    assert.equal(rh.amount, price);
    st.mode = 'down';
    const p = proof(n, price); p.accepted = rh;
    const paid = await get(url, env, {'payment-signature': btoa(JSON.stringify(p))}), j = await paid.json();
    assert.equal(paid.status, 503, path + ' ' + JSON.stringify(j).slice(0, 300)); assert.equal(j.paid, false);
    assert.doesNotMatch(JSON.stringify(j), /PENDING/);
    assert.equal(rows(sqlite, 'njc_settle_queue'), 0, path + ': no settlement queued');
  }
});

test('Raeto, flag on: unread → 503 temporarily unavailable before any Raeto payment call', async t => {
  const w = world({store: {covered: [[H - 4_000_000, TIP]]}}); install(t, w); const {QDB} = db();
  preflightReset();
  const raeto = []; const inner = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (u, init) => { if (String(u?.url || u).includes('raeto')) raeto.push(String(u)); return inner(u, init); });
  const env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on', RAETO_KEY: 'test-key-not-real'};
  for (const name of ['poison_check', 'full_check']) {
    const r = await worker.fetch(new Request(O + '/raeto/' + name, {method: 'POST', headers: {'content-type': 'application/json', 'x-raeto-receipt': 'r'}, body: JSON.stringify({address: w.me})}), env, ctx);
    const j = await r.json();
    assert.equal(r.status, 503, name); assert.equal(j.available, false); assert.equal(j.why, 'unread');
  }
  assert.deepEqual(raeto, [], 'no Raeto verify or capture call');
});

// Re-review 8dd0cfb P3: the store path's read budget comes from the paid deadline, so a read whose chain calls are held stops
// and refuses on its own before the paid cut-off (it does not rely on that cut-off), and nothing is charged.
test('paid path, flag on: reads held past the budget stop before the paid cut-off and answer 503 unpaid', async t => {
  assert.equal(storeReadMs(), CHECK_DEADLINE_MS - CHECK_RECHECK_RESERVE_MS - 500, 'the budget is the paid read cut-off less 500 ms');
  const w = world(), {st, c} = install(t, w), {sqlite, QDB} = db(), env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  preflightReset();
  const url = `/x402/poison-check?address=${w.me}`, offer = await get(url, env);
  assert.equal(offer.status, 402);
  const rh = JSON.parse(atob(offer.headers.get('payment-required'))).accepts.find(a => a.network === 'eip155:4663');
  st.logs429 = true;   // from here the relay holds every log search (429), so the tail never arrives
  const times = [], inner = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (u, init) => { if (String(u?.url || u) === RELAY) times.push(Date.now()); return inner(u, init); });
  const p = proof(921); p.accepted = rh;
  const t0 = Date.now(), paid = await get(url, env, {'payment-signature': btoa(JSON.stringify(p))}), ms = Date.now() - t0, j = await paid.json();
  assert.equal(paid.status, 503); assert.equal(j.paid, false);
  assert.equal(j.error, 'Wallet history unavailable.', 'the store read refused on its own budget (not the paid timeout, "Read timed out")');
  assert.ok(ms < CHECK_DEADLINE_MS - CHECK_RECHECK_RESERVE_MS, `answered in ${ms} ms, before the paid read cut-off`);
  await new Promise(r => setTimeout(r, 1200));
  assert.ok(times.every(x => x <= t0 + storeReadMs() + 400), 'no chain read after the budget');
  assert.equal(rows(sqlite, 'njc_settle_queue'), 0, 'nothing queued or charged');
  assert.ok(c.store > 0);
});

test('MCP, flag on: unread → the tool answers temporarily unavailable with no challenge', async t => {
  const w = world({store: {covered: [[H - 4_000_000, TIP]]}}); install(t, w); const {QDB} = db();
  preflightReset();
  const env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  const m = await worker.fetch(new Request(O + '/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'poison_check', arguments: {address: w.me}}})}), env, ctx).then(r => r.json());
  assert.equal(m.result.isError, true); assert.equal(m.result.structuredContent.available, false); assert.equal(m.result.structuredContent.why, 'unread');
  assert.equal(m.result.structuredContent.accepts, undefined); assert.equal(m.result._meta?.['x402/payment-required'], undefined);
});
test('MCP, flag on: covered → the usual challenge', async t => {
  const w = world(); install(t, w); const {QDB} = db();
  preflightReset();
  const env = {...RELEASE_ALL, CITY_WALLET: CITY, QDB, RPC_KEYED: RELAY, CHECKS_STORE: 'on'};
  const m = await worker.fetch(new Request(O + '/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'send_check', arguments: {from: w.me, to: w.PAYEE1}}})}), env, ctx).then(r => r.json());
  assert.ok(Array.isArray(m.result.structuredContent.accepts) && m.result.structuredContent.accepts.length, JSON.stringify(m.result).slice(0, 300));
});
