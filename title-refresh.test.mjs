// Title refresh: aggregate3 encodes and decodes, and a round re-reads the stalest agents and adds new ones up to the first gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeAggregate3, encodeAggregate3, refreshTitles} from './title-refresh.mjs';
const w = n => BigInt(n).toString(16).padStart(64, '0');

test('aggregate3: request layout and a decoded response', () => {
  const d = encodeAggregate3([['0x' + '1'.repeat(40), '0x6352211e' + w(7)], ['0x' + '2'.repeat(40), '0x00339509' + w(8)]]).slice(2);
  assert.equal(d.slice(0, 8), '82ad56cb');
  const words = d.slice(8).match(/.{64}/g);
  assert.equal(BigInt('0x' + words[1]), 2n); assert.equal(BigInt('0x' + words[2]), 64n); assert.equal(BigInt('0x' + words[3]), 64n + 192n);
  assert.equal(BigInt('0x' + words[7]), 36n);
  const tuple = (ok, data) => w(ok ? 1 : 0) + w(64) + w(data.length / 2) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
  const t = [tuple(true, w(5)), tuple(false, '')], heads = [w(64), w(64 + t[0].length / 2)];
  assert.deepEqual(decodeAggregate3('0x' + w(32) + w(2) + heads.join('') + t.join('')), [{ok: true, data: w(5)}, {ok: false, data: ''}]);
});

test('a round re-reads the stalest agents and adds new ids only up to the first missing one', async () => {
  const writes = [];
  const db = {prepare: sql => ({bind: (...a) => ({sql, a}), all: async () => ({results: [{id: 3}, {id: 1}]}), first: async () => ({m: 10})}),
    batch: async b => { writes.push(...b); }};
  const read = async ids => ids.map(id => id === 13 ? {id, missing: true} : {id, owner: '0xo', wallet: '0xw', separate: false, control: {root: '0xr', depth: 0, guarded: false}, eth: '1', usdg: '2', jazz: '0'});
  const r = await refreshTitles({QDB: db}, {read, now: 5});
  assert.deepEqual(writes.map(x => x.a[0]), [3, 1, 11, 12]);
  assert.deepEqual(r, {refreshed: 2, added: 2, highest: 12});
  assert.equal(writes[0].a.at(-1), 5);
});

test('chain of title: appends transfers since the cursor, classifies registrar handoffs, advances the cursor', async () => {
  const {appendTransfers, REGISTRARS} = await import('./title-refresh.mjs');
  const reg = [...REGISTRARS][0], pad = a => '0x' + a.slice(2).padStart(64, '0'), w = [];
  const db = {prepare: sql => ({bind: (...a) => ({sql, a}), first: async () => ({v: '100'})}), batch: async b => { w.push(...b); }};
  const logs = [
    {topics: ['0x', pad('0x' + '0'.repeat(40)), pad('0x' + '1'.repeat(40)), '0x' + (7).toString(16).padStart(64, '0')], blockNumber: '0x65', transactionHash: '0xa'},
    {topics: ['0x', pad(reg), pad('0x' + '2'.repeat(40)), '0x' + (7).toString(16).padStart(64, '0')], blockNumber: '0x66', transactionHash: '0xb'},
    {topics: ['0x', pad('0x' + '2'.repeat(40)), pad('0x' + '3'.repeat(40)), '0x' + (7).toString(16).padStart(64, '0')], blockNumber: '0x67', transactionHash: '0xc'}];
  const rpc = async m => m === 'eth_blockNumber' ? '0xc8' : logs;
  const r = await appendTransfers({QDB: db}, {rpc});
  assert.deepEqual(r, {from: 101, to: 200, added: 2, changesOfHands: 1});
  assert.deepEqual(w.slice(0, 2).map(x => x.a[5]), ['handoff', 'transfer']);
  assert.deepEqual(w.at(-1).a, ['200']);
});

test('chain of title: a mint recipient handing the agent on within a few blocks is a handoff, whoever the registrar is', async () => {
  const {appendTransfers} = await import('./title-refresh.mjs');
  const pad = a => '0x' + a.slice(2).padStart(64, '0'), id = '0x' + (9).toString(16).padStart(64, '0'), w = [];
  const db = {prepare: sql => ({bind: (...a) => ({sql, a}), first: async () => ({v: '100'})}), batch: async b => { w.push(...b); }};
  const f = '0x' + 'f'.repeat(40), u = '0x' + '4'.repeat(40), z = '0x' + '5'.repeat(40);
  const logs = [{topics: ['0x', pad('0x' + '0'.repeat(40)), pad(f), id], blockNumber: '0x65', transactionHash: '0x1'},
    {topics: ['0x', pad(f), pad(u), id], blockNumber: '0x67', transactionHash: '0x2'},
    {topics: ['0x', pad(u), pad(z), id], blockNumber: '0x90', transactionHash: '0x3'}];
  const r = await appendTransfers({QDB: db}, {rpc: async m => m === 'eth_blockNumber' ? '0xc8' : logs});
  assert.deepEqual(w.slice(0, 2).map(x => x.a[5]), ['handoff', 'transfer']);
  assert.equal(r.changesOfHands, 1);
});

test('a bound agent (held by the ERC-8217 adapter) reads the bound token\'s own wallet, not the adapter', async () => {
  const {readCore} = await import('./title-refresh.mjs');
  const BINDER = '000000009d62675362a58911e3f32fecf46f5e18', CAT = 'b3d33af2ce8ce0792942b487e2213ac665dd83e2', TBA = '1479be07e26976fd712db34f7bc1b8ac523f806e';
  const tuple = (ok, data) => w(ok ? 1 : 0) + w(64) + w(data.length / 2) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
  const answer = (to, sel) => sel === '6352211e' ? tuple(true, BINDER.padStart(64, '0')) : sel === '00339509' ? tuple(true, BINDER.padStart(64, '0'))
    : sel === '3cfd6383' ? tuple(true, w(9) + w(1) + w(0) + w(1)) : sel === '4d69ebc2' ? tuple(true, w(0) + CAT.padStart(64, '0') + w(1))
    : sel === 'e0fa88e1' ? tuple(false, '') : sel === '246a0021' ? tuple(true, TBA.padStart(64, '0')) : tuple(true, w(42));
  const call = async (_, data) => {
    const h = data.slice(10), at = i => h.slice(i * 64, i * 64 + 64), n = Number(BigInt('0x' + at(1))), out = [];
    for (let i = 0; i < n; i++) { const p = 2 + Number(BigInt('0x' + at(2 + i))) / 32; out.push(answer('0x' + at(p).slice(24), at(p + 4).slice(0, 8))); }
    let off = n * 32; const heads = out.map(t => { const x = w(off); off += t.length / 2; return x; });
    return '0x' + w(32) + w(n) + heads.join('') + out.join('');
  };
  const [r] = await readCore([26026], call);
  assert.equal(r.wallet, '0x' + TBA); assert.equal(r.separate, true); assert.deepEqual(r.bound, {collection: '0x' + CAT, tokenId: '1'});
  assert.equal(r.control.guarded, true); assert.equal(r.usdg, '42');
  // An ERC-1155 binding (standard 1) has no token wallet: the row keeps the adapter as its wallet.
  const [s] = await readCore([26026], async (to, data) => data.includes('4d69ebc2')
    ? call(to, data).then(h => h.replace(w(0) + CAT.padStart(64, '0'), w(1) + CAT.padStart(64, '0'))) : call(to, data));
  assert.equal(s.wallet, '0x' + BINDER); assert.equal(s.bound, undefined);
});

test('price at transfer: ETH the transaction sent, and USDG paid by its sender or the new holder only', async () => {
  const {moneyIn, priceTransfers} = await import('./title-refresh.mjs');
  const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
  const pad = a => '0x' + a.slice(2).padStart(64, '0'), amt = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const buyer = '0x' + 'b'.repeat(40), holder = '0x' + 'c'.repeat(40), seller = '0x' + 'd'.repeat(40), other = '0x' + 'e'.repeat(40);
  const rc = {logs: [
    {address: USDG, topics: [T, pad(buyer), pad(seller)], data: amt(9_900_000)}, {address: USDG, topics: [T, pad(buyer), pad(other)], data: amt(100_000)},
    {address: USDG, topics: [T, pad(other), pad(seller)], data: amt(5_000_000)}, // a third party's leg is not the price
    {address: '0x' + '1'.repeat(40), topics: [T, pad(buyer), pad(seller)], data: amt(7)}]}; // another token
  assert.deepEqual(moneyIn({from: buyer, value: '0x10'}, rc, holder), {ethWei: '16', usdgPaid: '10000000'});
  assert.deepEqual(moneyIn({from: other, value: '0x0'}, {logs: [{address: USDG, topics: [T, pad(holder), pad(seller)], data: amt(4_000_000)}]}, holder), {ethWei: '0', usdgPaid: '4000000'});
  const ran = [];
  const db = {prepare: sql => ({all: async () => ({results: [{tx: '0xa', holder}, {tx: '0xb', holder}]}), bind: (...a) => ({run: async () => ran.push(a)})})};
  const rpc = async (m, [h]) => h === '0xb' ? null : m === 'eth_getTransactionByHash' ? {from: buyer, value: '0x0'} : rc;
  assert.deepEqual(await priceTransfers({QDB: db}, {rpc}), {read: 2, priced: 1}); // 0xb unreadable: left for the next round
  assert.deepEqual(ran, [['0', '10000000', '0xa']]);
});

test('the full title cron refreshes due snapshots separately from registry core rows', async () => {
  const {refreshFullTitles, FULL_TITLE_MAX_AGE_MS} = await import('./title-refresh.mjs');
  const now = 1_800_000_000_000, calls = [], attempts = [], source = new Map();
  const db = {prepare: sql => ({bind: (...values) => ({
    all: async () => {
      assert.match(sql, /agent_titles/);
      assert.match(sql, /full_title_attempt/);
      assert.equal(values[0], now - FULL_TITLE_MAX_AGE_MS);
      return {results: [{id: 26026}, {id: 26063}]};
    },
    run: async () => { assert.match(sql, /title_meta/); attempts.push(values); },
    first: async () => ({observed: source.get(values[0]) ?? 0}),
  })})};
  const r = await refreshFullTitles({QDB: db}, {now, fetcher: async url => {
    const parsed = new URL(url), id = Number(parsed.searchParams.get('id'));
    calls.push(id);
    assert.equal(parsed.origin, 'https://newjazzcity.pages.dev');
    assert.equal(parsed.searchParams.get('fresh'), '1');
    if (id === 26026) source.set(id, now);
    return Response.json({schema: 'njc-agent-title/v1', agentId: id, complete: id === 26026, observedAt: new Date(now).toISOString()});
  }});
  assert.deepEqual(calls.sort(), [26026, 26063]);
  assert.equal(attempts.length, 2);
  assert.deepEqual(r, {attempted: 2, refreshed: 1});
});
