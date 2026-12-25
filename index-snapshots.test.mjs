import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {indexRoute, usdgOf} from './index-snapshots.mjs';

const KEY = 'k'.repeat(40);
const kv = () => { const m = new Map(); return {m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }}; };
const sign = (name, body, ts, key = KEY) => createHmac('sha256', key).update(`${ts}|${name}|${createHash('sha256').update(body).digest('hex')}`).digest('hex');
const push = (env, name, obj, {ts = Math.floor(Date.now() / 1000), sig, now} = {}) => {
  const body = JSON.stringify(obj);
  return indexRoute(new Request(`https://w/index/${name}`, {method: 'POST', body, headers: {'x-index-ts': String(ts), 'x-index-sig': sig ?? sign(name, body, ts)}}), env, now ? {now} : {});
};
const get = (env, path, now) => indexRoute(new Request(`https://w/index/${path}`), env, now ? {now} : {});
const snap = (kind, at, extra = {}) => ({v: 1, kind, at, asOfBlock: 1, ...extra});

test('dark without INDEX_PUSH_KEY: every path is 404, nothing stored', async () => {
  const USAGE = kv();
  for (const env of [{USAGE}, {USAGE, INDEX_PUSH_KEY: 'short'}]) {
    assert.equal((await get(env, 'market-jazz')).status, 404);
    assert.equal((await push(env, 'market-jazz', snap('njc-market', new Date().toISOString()))).status, 404);
  }
  assert.equal(USAGE.m.size, 0);
});

test('a signed push is stored and served with its age; CORS on reads', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  const at = new Date(Date.now() - 5000).toISOString();
  const r = await push(env, 'market-jazz', snap('njc-market', at, {price: {usdg: 0.0000891}}));
  assert.equal(r.status, 200);
  const g = await get(env, 'market-jazz');
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('access-control-allow-origin'), '*');
  const body = await g.json();
  assert.equal(body.price.usdg, 0.0000891);
  assert.ok(body.ageMs >= 5000 && body.ageMs < 60_000);
  assert.equal((await indexRoute(new Request('https://w/index/market-jazz', {method: 'OPTIONS'}), env)).status, 204);
});

test('refused: bad signature, another name\'s signature, stale or future timestamp, wrong kind, not JSON, unknown name, older than stored', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, now = Math.floor(Date.now() / 1000), at = new Date().toISOString();
  assert.equal((await push(env, 'census', snap('njc-census', at), {sig: 'ab'.repeat(32)})).status, 403);
  const body = JSON.stringify(snap('njc-census', at));
  assert.equal((await push(env, 'census', snap('njc-census', at), {sig: sign('pulse', body, now)})).status, 403, 'a signature is bound to its name');
  assert.equal((await push(env, 'census', snap('njc-census', at), {ts: now - 400})).status, 403);
  assert.equal((await push(env, 'census', snap('njc-census', at), {ts: now + 400})).status, 403);
  assert.equal((await push(env, 'census', snap('njc-market', at))).status, 400);
  const nj = 'not json', ts = now;
  assert.equal((await indexRoute(new Request('https://w/index/census', {method: 'POST', body: nj, headers: {'x-index-ts': String(ts), 'x-index-sig': sign('census', nj, ts)}}), env)).status, 400);
  assert.equal((await push(env, 'agent-flow', {v: 1})).status, 404, 'agent flow is private and never served here');
  assert.equal((await push(env, 'census', snap('njc-census', at))).status, 200);
  assert.equal((await push(env, 'census', snap('njc-census', new Date(Date.parse(at) - 60_000).toISOString()))).status, 409, 'a replayed older push');
  assert.equal((await push(env, 'census', snap('njc-census', at))).status, 409, 'the same snapshot again');
});

test('one Cat\'s record out of transparency-cats; a new push replaces the memo', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t0 = Date.now();
  await push(env, 'transparency-cats', snap('njc-transparency-cats', new Date(t0 - 2000).toISOString(), {records: [
    {cat: 1, at: new Date(t0 - 2000).toISOString(), wallet: {address: '0x1479be07e26976fd712db34f7bc1b8ac523f806e'}}, {cat: 586, at: new Date(t0 - 2000).toISOString()}]}));
  const r = await (await get(env, 'transparency/1')).json();
  assert.equal(r.wallet.address, '0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  assert.ok(r.ageMs >= 2000);
  assert.equal((await get(env, 'transparency/2')).status, 404);
  assert.equal((await get(env, 'transparency/5679')).status, 404);
  assert.equal((await get(env, 'transparency/01')).status, 404);
  await push(env, 'transparency-cats', snap('njc-transparency-cats', new Date(t0).toISOString(), {records: [{cat: 2, at: new Date(t0).toISOString()}]}));
  assert.equal((await get(env, 'transparency/2')).status, 200, 'the push cleared this isolate\'s memo');
});

test('a future-dated snapshot is refused (it would wedge the name); headers are checked before the body is read', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  assert.equal((await push(env, 'pulse', snap('njc-pulse', '2099-01-01T00:00:00Z'))).status, 400);
  assert.equal((await push(env, 'pulse', snap('njc-pulse', new Date().toISOString()))).status, 200, 'an honest push still lands');
  let read = false;
  const req = new Request('https://w/index/pulse', {method: 'POST', body: 'x', headers: {'x-index-ts': 'nope', 'x-index-sig': 'zz'}});
  const orig = req.text.bind(req); req.text = async () => { read = true; return orig(); };
  assert.equal((await indexRoute(req, env)).status, 403);
  assert.equal(read, false, 'the body was never read');
});

test('charts backfill: signed, only listed pools, stored at ChartsLive\'s own key, only forward', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, pool = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3';
  const v = (upTo, extra = {}) => ({v: 1, kind: 'njc-charts-backfill', at: new Date().toISOString(), pool, candles: {'1m': [[1, 1, 1, 1, 1, 1, 1]]}, trades: [], upToBlock: upTo, firstBlock: 122806638, ...extra});
  assert.equal((await push(env, 'charts-backfill/' + pool, v(127_000_000))).status, 200);
  assert.equal(JSON.parse(env.USAGE.m.get('charts:backfill:' + pool)).upToBlock, 127_000_000);
  assert.equal((await push(env, 'charts-backfill/' + pool, v(126_000_000))).status, 409, 'never backwards');
  assert.equal((await push(env, 'charts-backfill/0x' + '11'.repeat(32), {...v(127_000_001), pool: '0x' + '11'.repeat(32)})).status, 404, 'unlisted pool');
  assert.equal((await push(env, 'charts-backfill/' + pool, v(127_000_002, {pool: '0x' + '22'.repeat(32)}))).status, 400, 'body names another pool');
  assert.equal((await push(env, 'charts-backfill/' + pool, v(127_000_003, {at: '2099-01-01T00:00:00Z'}))).status, 400);
  const body = JSON.stringify(v(127_000_004)), ts = Math.floor(Date.now() / 1000);
  assert.equal((await indexRoute(new Request('https://w/index/charts-backfill/' + pool, {method: 'POST', body, headers: {'x-index-ts': String(ts), 'x-index-sig': sign('census', body, ts)}}), env)).status, 403, 'a signature for another name');
  assert.equal((await get(env, 'charts-backfill/' + pool)).status, 404, 'never served here');
});

// Season (KB P0-B): the box's public copy in; a guest top 10 with no wallet and a per-holder slice out; asOfBlock only forward.
const L = (n = 0) => ({paid_job: n, cat_call: 0, cat_call_right: 0, trade: 0, new_program: 0, day_active: 0, first_act: 0});
const HA = '0x' + 'a'.repeat(40), HB = '0x' + 'b'.repeat(40);
const season = (at, asOfBlock, extra = {}) => ({v: 1, kind: 'njc-season', at, asOfBlock, season: {name: 'Season 1', from: '2026-12-02T14:00:00Z', until: '2026-12-21T00:00:00Z'},
  board: [{holder: HA, cat: 586, total: 40, capped_total: 40, lanes: L(40)}, {holder: HB, cat: 12, total: 20, capped_total: 20, lanes: L(20)}],
  holders: {[HA]: {holder: HA, cat: 586, total: 40, capped_total: 40, lanes: L(40), acts: [{lane: 'paid_job', token_id: 586, points: 20, block_number: 5, block_time: at, tx: '0x1', note: null}]},
    [HB]: {holder: HB, cat: 12, total: 20, capped_total: 20, lanes: L(20), acts: []}}, ...extra});

test('season: anyone gets rank, scoring holder, Cat and points (no acts, no slices); a holder gets their slice; an unknown holder gets zeros', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await get(env, 'season')).status, 404);
  assert.equal((await push(env, 'season', season(at, 100))).status, 200);
  const top = await (await get(env, 'season')).json();
  assert.deepEqual(top.top.map(p => [p.rank, p.holder, p.cat, p.capped_total]), [[1, HA, 586, 40], [2, HB, 12, 20]]);
  assert.equal(top.asOfBlock, 100);
  assert.ok(!JSON.stringify(top).includes('"holders"') && !JSON.stringify(top).includes('"acts"'), 'the top 10 carries no slices');
  const me = await (await get(env, 'season/' + HA.toUpperCase().replace('0X', '0x'))).json();
  assert.deepEqual([me.holder, me.capped_total, me.acts.length], [HA, 40, 1]);
  const none = await (await get(env, 'season/0x' + '1'.repeat(40))).json();
  assert.deepEqual([none.capped_total, none.acts, none.lanes.paid_job], [0, [], 0]);
  assert.equal((await get(env, 'season/0x123')).status, 404);
});

test('season push refused: a private field, a board over 10 or out of order, a bad holder slice, an older asOfBlock (A7)', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t = s => new Date(Date.now() - s * 1000).toISOString();
  const bad = [
    season(t(50), 10, {holders: {[HA]: {holder: HA, total: 0, capped_total: 0, lanes: L(), acts: [{lane: 'trade', points: 0, why_zero: 'churn'}]}}}),
    season(t(50), 10, {holders: {[HA]: {holder: HA, cluster: HB, total: 0, capped_total: 0, lanes: L(), acts: []}}}),
    season(t(50), 10, {board: Array.from({length: 11}, () => ({holder: HA, cat: 1, total: 1, capped_total: 1, lanes: L(1)}))}),
    season(t(50), 10, {board: [{holder: HB, cat: 1, total: 1, capped_total: 1, lanes: L(1)}, {holder: HA, cat: 2, total: 9, capped_total: 9, lanes: L(9)}]}),
    season(t(50), 10, {holders: {[HA]: {holder: HB, total: 0, capped_total: 0, lanes: L(), acts: []}}}),
    season(t(50), 0),
  ];
  for (const b of bad) assert.equal((await push(env, 'season', b)).status, 400, JSON.stringify(b).slice(0, 120));
  assert.equal((await push(env, 'season', season(t(40), 200))).status, 200);
  assert.equal((await push(env, 'season', season(t(30), 200))).status, 200, 'same asOfBlock, newer at: a correction after the close lands');
  assert.equal((await push(env, 'season', season(t(25), 200))).status, 200);
  assert.equal((await push(env, 'season', season(t(26), 200))).status, 409, 'an older at is still refused');
  assert.equal((await push(env, 'season', season(t(20), 150))).status, 409, 'an older asOfBlock is refused (A7)');
  assert.equal((await push(env, 'season', season(t(10), 201))).status, 200);
});

// USDG in/out per wallet (quant's income read): one signed push, read one wallet at a time.
const UW = '0x' + 'c'.repeat(40), UP = '0x' + 'b'.repeat(40);
const usdgSnap = (at, asOfBlock, rows = [{dir: 'in', tx: '0x' + 'ab'.repeat(32), logIndex: 3, block: 90, time: '2026-11-30T00:00:00.000Z', from: UP, to: UW, txFrom: UP, amount: '2.5'}]) =>
  ({v: 1, kind: 'njc-usdg', at, fromBlock: 10, asOfBlock, days: 60, wallets: {[UW]: {complete: true, rows}}});
test('usdg: one wallet\'s rows; an unlisted wallet answers listed false; the whole blob is not served; bad rows refused', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await get(env, 'usdg/' + UW)).status, 404);
  assert.equal((await push(env, 'usdg', usdgSnap(at, 100))).status, 200);
  const one = await (await get(env, 'usdg/' + UW.toUpperCase().replace('0X', '0x'))).json();
  assert.deepEqual([one.wallet, one.listed, one.complete, one.rows.length, one.rows[0].amount, one.asOfBlock], [UW, true, true, 1, '2.5', 100]);
  const none = await (await get(env, 'usdg/0x' + '1'.repeat(40))).json();
  assert.deepEqual([none.listed, none.complete, none.rows], [false, false, []]);
  assert.equal((await get(env, 'usdg')).status, 404, 'no full dump');
  const t = s => new Date(Date.now() - s * 1000).toISOString(), r0 = usdgSnap(t(1), 100).wallets[UW].rows[0];
  for (const rows of [[{...r0, dir: 'sideways'}], [{...r0, amount: '1e6'}], [{...r0, amount: '0.0000001'}], [{...r0, to: UP}], [{...r0, block: 102}], [{...r0, txFrom: 'nope'}]])
    assert.equal((await push(env, 'usdg', usdgSnap(t(0.5), 101, rows))).status, 400, JSON.stringify(rows[0]).slice(0, 80));
});

test('season lanesOn: carried to the public read; only known lanes, no repeats', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t = s => new Date(Date.now() - s * 1000).toISOString();
  assert.equal((await push(env, 'season', season(t(9), 300, {lanesOn: ['paid_job', 'bribe']}))).status, 400);
  assert.equal((await push(env, 'season', season(t(8), 300, {lanesOn: ['paid_job', 'paid_job']}))).status, 400);
  assert.equal((await push(env, 'season', season(t(7), 300, {lanesOn: ['paid_job', 'cat_call', 'first_act']}))).status, 200);
  assert.deepEqual((await (await get(env, 'season')).json()).lanesOn, ['paid_job', 'cat_call', 'first_act']);
  assert.equal((await push(env, 'season', season(t(6), 301))).status, 200, 'an older box without lanesOn still pushes');
  assert.deepEqual((await (await get(env, 'season')).json()).lanesOn, []);
});

test('usdgOf: the GET object in process; null when dark, unpublished or not an address', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date(Date.now() - 1000).toISOString();
  // the per-isolate memo (30 s) still holds the previous test's snapshot: read past it, as a new isolate would
  assert.equal(await usdgOf(env, UW, Date.now() + 60_000), null, 'nothing published');
  assert.equal(await usdgOf({USAGE: kv()}, UW), null, 'dark without the key');
  assert.equal((await push(env, 'usdg', usdgSnap(at, 100))).status, 200);
  const r = await usdgOf(env, UW.toUpperCase().replace('0X', '0x'));
  const {ageMs: _a, ...mine} = r, {ageMs: _b, ...served} = await (await get(env, 'usdg/' + UW)).json();
  assert.deepEqual(mine, served, 'the same object the route serves (ageMs aside: read a moment apart)');
  assert.equal(await usdgOf(env, 'nope'), null);
  assert.deepEqual([(await usdgOf(env, '0x' + '1'.repeat(40))).listed], [false]);
});

// The Book (quant 8:48): whole books only, read in process, never served whole.
import {bookOf} from './index-snapshots.mjs';
const BT = '0xbb9cdf5ef8abf299ead3bf12616f79df4289c01d584304606963869555ea20cf', sq = n => '0x' + n.toString(16).padStart(64, '0');
const blog = (n, block = 100) => ({data: '0x' + '00'.repeat(32), topics: [BT, sq(n), sq(1), sq(2)], transactionHash: '0x' + 'ab'.repeat(32), blockNumber: '0x' + block.toString(16), logIndex: '0x0'});
const bookSnap = (at, {v1 = Array.from({length: 242}, (_, i) => blog(i + 1)), v2 = [blog(1), blog(2)], upTo = 500, upToAt = at} = {}) => ({v: 1, kind: 'njc-book', at, asOfBlock: upTo, v1: {logs: v1}, v2: {logs: v2, upTo, upToAt}});
test('book: a whole book is stored and read in process (bookOf); a gap, a short v1, a foreign event or a row past upTo is refused; never served whole', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t = s => new Date(Date.now() - s * 1000).toISOString();
  assert.equal(await bookOf(env, Date.now() + 60_000), null);
  assert.equal(await bookOf({USAGE: kv()}), null, 'dark without the key');
  for (const bad of [{v2: [blog(1), blog(3)]}, {v1: Array.from({length: 241}, (_, i) => blog(i + 1))}, {v2: [{...blog(1), topics: ['0x' + '1'.repeat(64), sq(1)]}]}, {v2: [blog(1, 600)]}])
    assert.equal((await push(env, 'book', bookSnap(t(9), bad))).status, 400, JSON.stringify(Object.keys(bad)));
  assert.equal((await push(env, 'book', bookSnap(t(5)))).status, 200);
  const b = await bookOf(env, Date.now() + 31_000);
  assert.deepEqual([b.v1.logs.length, b.v2.logs.length, b.v2.upTo], [242, 2, 500]);
  assert.ok(b.ageMs >= 5000);
  assert.equal((await get(env, 'book')).status, 404, 'never served whole');
});
test('book (review-2 9:59 P3): a repeated seq is refused in either book, since the record maps every log to a row; v1 rows past 242 stay ignored', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t = s => new Date(Date.now() - s * 1000).toISOString();
  const v1 = Array.from({length: 242}, (_, i) => blog(i + 1));
  for (const [bad, why] of [[{v2: [blog(1), blog(2), blog(2)]}, 'v2 seq 2 twice'], [{v2: [blog(1), blog(1)]}, 'v2 seq 1 twice'],
    [{v1: [...v1, blog(7)]}, 'v1 seq 7 twice'], [{v1: [...v1.slice(1), blog(0), blog(2)]}, 'v1 seq 0 for a missing 1'],
    [{v1: [...v1.slice(0, 241), blog(241)]}, 'v1 seq 241 twice for a missing 242']])
    assert.equal((await push(env, 'book', bookSnap(t(9), bad))).status, 400, why);
  assert.equal((await push(env, 'book', bookSnap(t(5), {v1: [...v1, blog(243), blog(300)]}))).status, 200, 'v1 rows past 242 are still ignored, as the worker does');
  assert.equal((await push(env, 'book', bookSnap(t(4), {v2: []}))).status, 200, 'an empty v2 is whole');
});

test('book upToAt (quant 9:02): required; a book whose data trails its push by more than 2 min, or runs ahead of it, is refused; bookOf passes it through', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date(Date.now() - 5000).toISOString(), ago = s => new Date(Date.parse(at) - s * 1000).toISOString();
  assert.equal((await push(env, 'book', bookSnap(at, {upToAt: null}))).status, 400, 'no upToAt');
  assert.equal((await push(env, 'book', bookSnap(at, {upToAt: ago(86400)}))).status, 400, 'a day-old book pushed a minute ago');
  assert.equal((await push(env, 'book', bookSnap(at, {upToAt: ago(121)}))).status, 400);
  assert.equal((await push(env, 'book', bookSnap(at, {upToAt: new Date(Date.parse(at) + 600_000).toISOString()}))).status, 400, 'ahead of its push');
  assert.equal((await push(env, 'book', bookSnap(at, {upToAt: ago(30)}))).status, 200);
  assert.equal((await bookOf(env, Date.now() + 31_000)).v2.upToAt, ago(30));
});

// The $JAZZ token page (claude-6 12-02 9:55): the box's njc-token snapshot, its traders route, and /jazz/holders joined with kinds.
const JZ = '0x1f243c6638a6becd787f326b240227687a3835bc', PM = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
const H1 = '0x' + '1'.repeat(40), H2 = '0x' + '2'.repeat(40), LK = '0x267444d099b10fb5ed7c3cc7b7c767adca574952', CW = '0x' + 'c'.repeat(40), NEW = '0x' + 'e'.repeat(40);
const trow = (address, o = {}) => ({address, ours: false, buys: 1, sells: 0, boughtUsdg: 10, soldUsdg: 0, volumeUsdg: 10, boughtJazz: 100, soldJazz: 0, netJazz: 100, lastTx: '0x' + 'ab'.repeat(32), ...o});
const tokenSnap = (at, o = {}) => ({v: 1, kind: 'njc-token', token: JZ, symbol: '$JAZZ', at, asOfBlock: 500,
  supply: {total: '1000000000', checkedAgainstChain: {totalSupply: true, balanceOfTop: 20, block: 500}},
  holders: {count: 5, kinds: {[PM]: 'pool', [H1]: 'wallet', [H2]: 'smart-wallet', [LK]: 'locker', [CW]: 'cat'}, tally: {}, unclassified: 0, complete: true, rankable: ['wallet'], ours: [H2], note: ''},
  traders: {window: {hours: 24, toBlock: 500}, rows: [trow(H1), trow(H2, {ours: true, buys: 0, sells: 2, netJazz: -5})], wallets: 2, txs: 4, attributed: 3, protocol: 1, unattributed: 0, note: ''}, ...o});
const holdersList = {block: 499, ageSeconds: 40, stale: false, rows: [
  {address: PM, balance: 150000000, staked: 0}, {address: LK, balance: 80000000, staked: 0}, {address: H1, balance: 30000000, staked: 0},
  {address: H2, balance: 6000000, staked: 1000}, {address: CW, balance: 44000, staked: 0}, {address: NEW, balance: 200000, staked: 0}]};
const getWith = (env, path, deps = {}) => indexRoute(new Request(`https://w/index/${path}`), env, deps);

test('token-jazz: a well-formed public snapshot is stored; ownBuys, a profit field, a bad kind or a broken count is refused', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, t = s => new Date(Date.now() - s * 1000).toISOString();
  const s = tokenSnap(t(60));
  for (const [bad, why] of [
    [{...s, ownBuys: [H2]}, 'ownBuys is box only'],
    [{...s, traders: {...s.traders, rows: [trow(H1, {pnlUsdg: 3})]}}, 'a profit field'],
    [{...s, holders: {...s.holders, kinds: {...s.holders.kinds, [H1]: 'person'}}}, 'an unknown kind'],
    [{...s, holders: {...s.holders, ours: [NEW]}}, 'ours outside the holders'],
    [{...s, holders: {...s.holders, unclassified: 1}}, 'the unclassified count disagrees'],
    [{...s, traders: {...s.traders, window: {hours: 24, toBlock: 499}}}, 'a window off asOfBlock'],
    [{...s, traders: {...s.traders, rows: Array.from({length: 51}, () => trow(H1))}}, 'more than 50 rows'],
    [{...s, token: '0x' + '9'.repeat(40)}, 'another token'],
    [{...s, supply: {total: '0'}}, 'no supply'],
    [{...s, traders: {...s.traders, rows: [trow('0xABC')]}}, 'a bad address']])
    assert.equal((await push(env, 'token-jazz', bad)).status, 400, why);
  assert.equal((await push(env, 'token-jazz', s)).status, 200);
});

test('GET /index/token/<$JAZZ>/traders and /holders; any other token is 404; holders join /jazz/holders with kinds, rank and share', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, later = () => Date.now() + 31_000;
  assert.equal((await getWith(env, `token/${JZ}/traders`, {now: later})).status, 404, 'not published yet');
  assert.equal((await push(env, 'token-jazz', tokenSnap(new Date(Date.now() - 5000).toISOString()))).status, 200);
  assert.equal((await getWith(env, `token/0x${'9'.repeat(40)}/traders`, {now: later})).status, 404);
  const tr = await (await getWith(env, `token/${JZ.toUpperCase().replace('0X', '0x')}/traders`, {now: later})).json();
  assert.equal(tr.kind, 'njc-token-traders');
  assert.deepEqual([tr.asOfBlock, tr.rows.length, tr.rows[1].ours, tr.attributed, tr.protocol], [500, 2, true, 3, 1]);
  assert.equal((await getWith(env, `token/${JZ}/holders`, {now: later})).status, 503, 'no holder list to join');
  assert.equal((await getWith(env, `token/${JZ}/holders`, {now: later, jazzHolders: async () => { throw Error('rpc'); }})).status, 503);
  const h = await (await getWith(env, `token/${JZ}/holders`, {now: later, jazzHolders: async () => holdersList})).json();
  assert.equal(h.kind, 'njc-token-holders');
  assert.deepEqual(h.rows.map(r => [r.address, r.kind, r.rank]), [[PM, 'pool', null], [LK, 'locker', null], [H1, 'wallet', 1], [H2, 'smart-wallet', 2], [NEW, null, null], [CW, 'cat', 3]]);
  assert.deepEqual(h.leftOut, {pool: 1, locker: 1, unclassified: 1});
  assert.deepEqual([h.count, h.rankable, h.complete, h.holdersBlock, h.asOfBlock], [6, 3, false, 499, 500], 'a holder newer than the kinds is unclassified');
  assert.equal(h.rows[2].share, 0.03);
  assert.equal(h.rows[3].ours, true);
  const two = await (await getWith(env, `token/${JZ}/holders?limit=2`, {now: later, jazzHolders: async () => holdersList})).json();
  assert.deepEqual([two.rows.length, two.count], [2, 6]);
  assert.equal((await getWith(env, 'token-jazz', {now: later})).status, 200, 'the whole snapshot is public too');
});

test('feature-status (group-lab S5): codes only, stored and served; reasons, extra fields and bad counts refused', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date(Date.now() - 1000).toISOString();
  const fs = (features, extra = {}) => ({v: 1, kind: 'njc-feature-status', at, schema: 'njc-feature-status/v1', checkedAt: at,
    live: Object.values(features).filter(r => r.live).length, total: Object.keys(features).length, features, ...extra});
  const good = {buy_jazz: {live: true, checkedAt: at}, cat_calls: {live: false, code: 'timeout', checkedAt: at}};
  // refused: a raw reason, an unknown code, a code on a live row, a missing time, a bad id, wrong counts, an extra head field
  for (const [why, body] of [
    ['raw reason', fs({...good, cat_upoch: {live: false, code: 'error', reason: 'Rate limit exceeded at allnodes', checkedAt: at}})],
    ['unknown code', fs({cat_upoch: {live: false, code: 'allnodes', checkedAt: at}})],
    ['code on a live row', fs({buy_jazz: {live: true, code: 'error', checkedAt: at}})],
    ['no time', fs({buy_jazz: {live: true}})],
    ['bad id', fs({'Buy-Jazz': {live: true, checkedAt: at}})],
    ['wrong live count', {...fs(good), live: 2}],
    ['wrong total', {...fs(good), total: 3}],
    ['extra head field', fs(good, {note: 'Orbio said no'})],
    ['other schema', fs(good, {schema: 'njc-feature-status/v2'})],
    ['too many', fs(Object.fromEntries(Array.from({length: 201}, (_, i) => [`f_${i}x`, {live: true, checkedAt: at}])))],
  ]) assert.equal((await push(env, 'feature-status', body)).status, 400, why);
  assert.equal(env.USAGE.m.size, 0, 'nothing refused was stored');
  const r = await push(env, 'feature-status', fs(good));
  assert.equal(r.status, 200);
  const g = await get(env, 'feature-status');
  assert.equal(g.status, 200);
  const j = await g.json();
  assert.equal(j.kind, 'njc-feature-status');
  assert.deepEqual(j.features, good);
  assert.ok(j.ageMs >= 0);
  // unsigned or wrongly signed pushes never land
  assert.equal((await push(env, 'feature-status', fs(good), {sig: 'f'.repeat(64)})).status, 403);
});
