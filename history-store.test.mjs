// P0 12-28: the shared history store (poison.mjs) and its D1 side (history-store.mjs). A kept read serves the next read of that
// wallet, which asks only for the blocks since and gives the verdict a full read would; a store that fails never fails a read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {poisonCheck, sendCheck, setHistoryStore, STORE_DELTA_MAX, STORE_MS} from './poison.mjs';
import {d1HistoryStore, HISTORY_KEEP_MS} from './history-store.mjs';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0'), pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const ABC = '0x' + word(32).slice(2) + word(3).slice(2) + '414243'.padEnd(64, '0');
let wallets = 0x9100;
const freshWallet = () => '0x' + (wallets++).toString(16).padStart(40, '0');
const PAYEE = '0x' + '6d'.repeat(20), PLANTER = '0x' + '7d'.repeat(20);

// A chain whose head can move. logs: every log on it; a search answers the ones in its range that match its filter.
function chain(t, {head = 1_000_000}) {
  const c = {head, logs: [], searches: [], txFrom: {}};
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    if (!init.body) return new Response('not found', {status: 404});
    const calls = JSON.parse(init.body), list = Array.isArray(calls) ? calls : [calls];
    const out = list.map(({id, method, params}) => {
      let result = null;
      if (method === 'eth_blockNumber') result = '0x' + c.head.toString(16);
      else if (method === 'eth_getBlockByNumber') result = {number: params[0], hash: word(1), timestamp: '0x' + Math.floor(Date.now() / 1000 - (c.head - Number(BigInt(params[0]))) / 10).toString(16)};
      else if (method === 'eth_getLogs') {
        const f = params[0], from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock)); c.searches.push({from, to, f});
        const addrs = f.address ? [].concat(f.address).map(a => a.toLowerCase()) : null;
        result = c.logs.filter(l => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to && (!addrs || addrs.includes(l.address.toLowerCase())) &&
          f.topics.every((x, i) => x == null || String(x).toLowerCase() === String(l.topics[i]).toLowerCase()); });
      }
      else if (method === 'eth_getTransactionByHash') result = c.txFrom[params[0]] ? {hash: params[0], from: c.txFrom[params[0]]} : null;
      else if (method === 'eth_call') result = params[0].data === '0x95d89b41' ? ABC : '0x';
      return {jsonrpc: '2.0', id, result};
    });
    return Response.json(Array.isArray(calls) ? out : out[0]);
  });
  c.pay = (from, to, block, token = USDG) => c.logs.push({address: token, topics: [TRANSFER, pad(from), pad(to)], data: word(1_000_000), blockNumber: '0x' + block.toString(16), transactionHash: word(block * 7 + c.logs.length), logIndex: '0x0'});
  return c;
}
const memoryStore = () => { const rows = new Map(); return {rows, get: async w => rows.get(w) ? JSON.parse(rows.get(w).body) : null, put: async (w, toBlock, body) => { rows.set(w, {toBlock, body}); }}; };

test('a kept read serves the next one: only the blocks since are read, and the verdict is a full read\'s', async t => {
  const c = chain(t, {head: 1_000_000}), me = freshWallet(), store = memoryStore();
  c.pay(me, PAYEE, 999_000);
  setHistoryStore(store);
  try {
    const first = await sendCheck(me, PAYEE);
    assert.equal(first.verdict, 'KNOWN');
    assert.ok(store.rows.has(me), 'the whole read was kept');
    const full = c.searches.length;
    assert.ok(full >= 16, 'a first read searches every window: ' + full);
    c.head += 500; c.pay(me, '0x' + '6e'.repeat(20), 1_000_300);
    c.searches.length = 0;
    const next = await sendCheck(me, '0x' + '6e'.repeat(20));
    assert.equal(next.verdict, 'KNOWN', 'a payment in the new blocks is seen');
    assert.ok(c.searches.length > 0 && c.searches.every(s => s.from === 1_000_001 && s.to === 1_000_500), JSON.stringify(c.searches.map(s => [s.from, s.to])));
    assert.equal(c.searches.length, 4, 'both sides of the wallet and its payments in each payee token');
    // the same history as a full read of the same chain (a full read here keeps its payees in memory for 5 minutes, so it is
    // compared on the window it reads itself)
    const updated = await poisonCheck(me);
    setHistoryStore(null);
    const whole = await poisonCheck(me);
    assert.equal(updated.transfers, whole.transfers);
    assert.deepEqual(updated.window, whole.window);
    assert.deepEqual(updated.flags, whole.flags);
  } finally { setHistoryStore(null); }
});

test('poisoning in the new blocks is found by the update', async t => {
  const c = chain(t, {head: 2_000_000}), me = freshWallet(), store = memoryStore();
  c.pay(me, PAYEE, 1_999_000);
  setHistoryStore(store);
  try {
    assert.equal((await poisonCheck(me)).verdict, 'no poisoning seen in this window');
    c.head += 300;
    c.pay(me, PAYEE, 2_000_200, '0x' + '5b'.repeat(20));   // a fake token "sent by this wallet", from a transaction it never sent
    c.txFrom[c.logs.at(-1).transactionHash] = PLANTER;
    const r = await poisonCheck(me);
    assert.match(r.verdict, /^poisoned/);
    assert.equal(r.poisoned.length, 1);
    assert.match(r.poisoned[0].why.join(' '), new RegExp(PLANTER));
  } finally { setHistoryStore(null); }
});

test('a kept read too far behind, a failing store, or a slow one: a full read, never an error', async t => {
  const c = chain(t, {head: 3_000_000}), me = freshWallet(), store = memoryStore();
  setHistoryStore(store);
  try {
    await poisonCheck(me);
    c.head += Number(STORE_DELTA_MAX) + 1; c.searches.length = 0;
    await poisonCheck(me);
    assert.ok(c.searches.length >= 16, 'more than STORE_DELTA_MAX behind: a whole read');
    for (const broken of [{get: async () => { throw Error('d1 down'); }, put: async () => { throw Error('d1 down'); }},
      {get: () => new Promise(r => setTimeout(() => r(null), STORE_MS + 500)), put: async () => {}}]) {
      setHistoryStore(broken); c.searches.length = 0;
      const t0 = Date.now(), r = await poisonCheck(me);
      assert.equal(r.verdict, 'no poisoning seen in this window');
      assert.ok(c.searches.length >= 16);
      assert.ok(Date.now() - t0 < STORE_MS + 400, 'a slow store is not waited for');
    }
  } finally { setHistoryStore(null); }
});

test('d1HistoryStore: one row per wallet, never moved back to an older block, expired rows unread', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  let now = 1_000_000_000;
  const s = d1HistoryStore(db, {now: () => now, sweep: () => true});
  assert.equal(await s.get('0xabc'), null);
  await s.put('0xABC', 100, JSON.stringify({toBlock: '100'}));
  await s.put('0xabc', 90, JSON.stringify({toBlock: '90'}));
  assert.deepEqual(await s.get('0xabc'), {toBlock: '100'}, 'an older read never replaces a newer one');
  await s.put('0xabc', 120, JSON.stringify({toBlock: '120'}));
  assert.deepEqual(await s.get('0xAbc'), {toBlock: '120'});
  now += HISTORY_KEEP_MS + 1;
  assert.equal(await s.get('0xabc'), null, 'expired');
  await s.put('0xdef', 5, '{}');   // the sweep removes the expired row
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM njc_history_reads').get().n, 1);
  assert.equal(d1HistoryStore(null), null);
});

test('one whole read at a time across isolates: a reader that finds a fresh mark waits for that read, then reads only the blocks since', async t => {
  const c = chain(t, {head: 4_000_000}), me = freshWallet(), sqlite = new DatabaseSync(':memory:'), store = d1HistoryStore(d1(sqlite));
  setHistoryStore(store);
  try {
    await store.mark(me);   // another isolate's whole read of this wallet is under way
    const waiting = poisonCheck(me);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(c.searches.length, 0, 'no second whole read while the first is marked');
    // the other isolate's read lands (here: a whole read by a reader that ignores the mark)
    setHistoryStore({get: store.get, put: store.put});
    await poisonCheck(me);
    setHistoryStore(store);
    const whole = c.searches.length;
    assert.ok(whole >= 16);
    const r = await waiting;
    assert.equal(r.verdict, 'no poisoning seen in this window');
    assert.equal(c.searches.length, whole, 'the waiting reader used the landed read (no blocks since on this fixed head)');
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM njc_history_marks').get().n, 0, 'the landed read cleared the mark');
  } finally { setHistoryStore(null); }
});

test('a whole read that fails takes its mark back', async t => {
  const c = chain(t, {head: 5_000_000}), me = freshWallet(), sqlite = new DatabaseSync(':memory:'), store = d1HistoryStore(d1(sqlite));
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const list = [].concat(JSON.parse(init.body || '[]'));
    if (list.some(x => x.method === 'eth_getLogs')) return new Response('down', {status: 503});
    return Response.json(list.map(({id}) => ({jsonrpc: '2.0', id, result: '0x' + c.head.toString(16)})));
  });
  setHistoryStore(store);
  try {
    await assert.rejects(poisonCheck(me));
    assert.equal(await store.reading(me), false, 'no mark left to hold the next reader');
  } finally { setHistoryStore(null); }
});
