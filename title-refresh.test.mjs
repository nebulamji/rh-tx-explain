// Title refresh: aggregate3 encodes and decodes, and a round re-reads the stalest agents and adds new ones up to the first gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {decodeAggregate3, encodeAggregate3, FULL_TITLES_PER_RUN, noteTitleRead, refreshFullTitles, refreshRequestedTitle, refreshTitles} from './title-refresh.mjs';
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

const NOW = 1_800_000_000_000, HOUR = 3_600_000, DAY = 24 * HOUR;
function fullTitlesDb(t) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE title_meta(k TEXT PRIMARY KEY, v TEXT); CREATE TABLE agent_titles(id INTEGER PRIMARY KEY, observed INTEGER, body TEXT)');
  const db = {prepare: sql => ({bind: (...a) => ({
    all: async () => ({results: sqlite.prepare(sql).all(...a)}),
    first: async () => sqlite.prepare(sql).get(...a),
    run: async () => ({meta: sqlite.prepare(sql).run(...a)}),
  })})};
  const put = (id, observed) => sqlite.prepare('INSERT OR REPLACE INTO agent_titles VALUES (?, ?, ?)').run(id, observed, '{}');
  return {db, put};
}
const titleResponse = (id, now, complete = true) => Response.json({schema: 'njc-agent-title/v1', chainId: 4663,
  agentId: id, complete, observedAt: new Date(now).toISOString()});

const refreshResponse = (url, now, {complete = true, status = complete ? 'stored' : 'incomplete', receiptId} = {}) => {
  const query = new URL(url).searchParams, id = Number(query.get('id'));
  return Response.json({schema: 'njc-agent-title/v1', chainId: 4663, agentId: id, complete,
    observedAt: new Date(now).toISOString(), ...(complete ? {} : {unavailable: ['allowances']}),
    refreshReceipt: {id: receiptId ?? query.get('refresh_id'), agentId: id, observed: now, status}},
  {status: status === 'stored' ? 200 : 503});
};

test('cron prioritizes seven-day demand, breaks ties oldest first, and fills spare slots from the backlog', async t => {
  const {db, put} = fullTitlesDb(t), calls = [];
  for (const [id, hours] of [[26026, 30], [11, 80], [12, 70], [13, 60], [14, 0], [15, 50], [16, 90]]) put(id, NOW - hours * HOUR);
  for (const id of [26026, 13, 14, 15]) await noteTitleRead(db, id, NOW - 7 * DAY);
  await noteTitleRead(db, 12, NOW - 7 * DAY - 1);
  await db.prepare('INSERT INTO title_meta VALUES (?,?)').bind('full_title_attempt:15', String(NOW - 10 * 60_000)).run();
  await db.prepare('INSERT INTO title_meta VALUES (?,?)').bind('full_title_attempt:16', String(NOW - HOUR)).run();
  const r = await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, pause: async () => {}, fetcher: async (url, init) => {
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'manual');
    const parsed = new URL(url), id = Number(parsed.searchParams.get('id'));
    calls.push(id);
    assert.equal(parsed.origin, 'https://newjazzcity.pages.dev');
    assert.equal(parsed.searchParams.get('fresh'), '1');
    if (id === 26026) put(id, NOW);
    return refreshResponse(url, NOW, {complete: id !== 11});
  }});
  assert.deepEqual(calls, [13, 26026, 11, 12]);
  assert.deepEqual(r, {attempted: 4, refreshed: 1, failures: {incomplete: 1, 'missing-allowances': 1, 'worker-write-unconfirmed': 2}});
});

test('full-title cron caps count and paces RPC load while prioritizing a recently read title', async t => {
  const {db, put} = fullTitlesDb(t);
  for (let id = 1; id <= FULL_TITLES_PER_RUN + 3; id++) put(id, NOW - DAY + id);
  await noteTitleRead(db, FULL_TITLES_PER_RUN + 3, NOW);
  const calls = [];
  let elapsed = 0;
  const r = await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW + elapsed, pause: async ms => {elapsed += ms;}, fetcher: async url => {
    const id = Number(new URL(url).searchParams.get('id'));
    calls.push(id);
    put(id, NOW + elapsed);
    return refreshResponse(url, NOW + elapsed);
  }});
  assert.equal(calls[0], FULL_TITLES_PER_RUN + 3);
  assert.equal(elapsed, (FULL_TITLES_PER_RUN - 1) * 15_000);
  assert.deepEqual(r, {attempted: FULL_TITLES_PER_RUN, refreshed: FULL_TITLES_PER_RUN});
});

// 12-28 (approval-scans-kill, cut d): the cron's fresh=1 reads (each one a full allowance scan on the site) go only to titles
// stored over an hour ago, or still old because the last refresh came back with an unread part. A title stored under an hour
// ago is never read again by the cron, even one a reader just asked for.
test('full-title cron sends fresh=1 only for titles over an hour old or left old by an unread part', async t => {
  const {db, put} = fullTitlesDb(t), calls = [];
  put(1, NOW - 59 * 60_000); put(2, NOW - 61 * 60_000); put(3, NOW - 60_000); put(4, NOW - 3 * HOUR);
  await noteTitleRead(db, 1, NOW); await noteTitleRead(db, 3, NOW);
  await db.prepare('INSERT INTO title_meta VALUES (?,?)').bind('full_title_attempt:4', String(NOW - 31 * 60_000)).run();   // came back incomplete
  const r = await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, pause: async () => {}, fetcher: async url => {
    const query = new URL(url).searchParams, id = Number(query.get('id'));
    calls.push(id);
    assert.equal(query.get('fresh'), '1', 'the cron reads are fresh reads');
    put(id, NOW);
    return refreshResponse(url, NOW);
  }});
  assert.deepEqual(calls, [2, 4], 'never the titles stored under an hour ago (1, 3)');
  assert.deepEqual(r, {attempted: 2, refreshed: 2});
});

test('a requested old title starts one fresh read, while fresh titles and overlapping requests do not', async t => {
  const {db, put} = fullTitlesDb(t);
  put(1, NOW - DAY - 1); put(2, NOW - DAY);
  let requests = 0;
  const fetcher = async (url, init) => {
    requests++;
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'manual');
    assert.equal(new URL(url).searchParams.has('refresh_id'), false);
    return titleResponse(1, NOW);
  };
  const results = await Promise.all([1, 1, 2].map(id => refreshRequestedTitle(db, id, undefined, {now: NOW, fetcher})));
  assert.equal(requests, 1);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results[0].agentId, 1);
});

test('MCP agent_title, market_entry and a warm cat_self record demand and refresh old full titles', async t => {
  const {default: worker} = await import('./worker.mjs');
  const {db} = fullTitlesDb(t);
  const now = Date.now(), wallet = '0x' + '1'.repeat(40), refreshes = [];
  let unboundLookups = 0;
  for (const id of [26026, 501, 502]) {
    const body = await titleResponse(id, now - 2 * DAY).json();
    await db.prepare('INSERT INTO agent_titles VALUES (?,?,?)').bind(id, now - 2 * DAY, JSON.stringify(body)).run();
  }
  const realFetch = globalThis.fetch, previousCaches = globalThis.caches;
  globalThis.caches = {default: {match: async key => String(key.url ?? key).includes('record') ?
    Response.json({wallet, reputation: {agent: new URL(key.url).pathname.endsWith('/1') ? 26026 : null}, paidWork: {rows: 0}, anchors: {rows: 0}, inKind: [], tokenPaid: {rows: 0},
      compute: {error: 'not read'}}) : key instanceof Request ?
    Response.json({holder: wallet, ownershipEpoch: '9', legs: [{network: 'rh', account: wallet}]}) : null,
  }};
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/public/title' && url.searchParams.get('cat') === '171') {
      unboundLookups++;
      return Response.json({transfers: {agent: null}});
    }
    if (url.pathname === '/api/public/agent') {
      const id = Number(url.searchParams.get('id'));
      if (id === 503) return titleResponse(id, Date.now());
      assert.equal(url.searchParams.get('fresh'), '1');
      refreshes.push(id);
      return titleResponse(id, Date.now());
    }
    if (/rpc|thirdweb/.test(url.hostname) && init?.body) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body)) return Response.json(body.map(q => ({id: q.id, jsonrpc: '2.0',
        result: '0x' + (q.params?.[0]?.data?.startsWith('0x6352211e') ? wallet.slice(2) : '9').padStart(64, '0')})));
    }
    return Response.json({}, {status: 503});
  };
  t.after(() => {globalThis.fetch = realFetch; globalThis.caches = previousCaches;});
  for (const [name, args, id] of [['agent_title', {id: 501}, 501], ['market_entry', {id: 502}, 502], ['cat_self', {cat: 1}, 26026]]) {
    const jobs = [];
    const response = await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST',
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}), {QDB: db}, {waitUntil: p => jobs.push(p)});
    const {result} = await response.json();
    assert.ok(!result.isError, JSON.stringify(result));
    await Promise.allSettled(jobs);
    assert.ok(Number((await db.prepare('SELECT v FROM title_meta WHERE k=?').bind('full_title_read:' + id).first())?.v) >= now, name);
  }
  for (let i = 0; i < 2; i++) {
    const jobs = [];
    await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST',
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'cat_self', arguments: {cat: 171}}})}),
      {QDB: db}, {waitUntil: p => jobs.push(p)});
    await Promise.allSettled(jobs);
  }
  assert.equal(unboundLookups, 1);
  assert.deepEqual(refreshes, [501, 502, 26026]);
  const jobs = [];
  const entry = await worker.fetch(new Request('https://fixture.example/entry?id=503'), {QDB: db}, {waitUntil: p => jobs.push(p)});
  assert.equal(entry.status, 200);
  await Promise.allSettled(jobs);
  assert.equal(await db.prepare('SELECT v FROM title_meta WHERE k=?').bind('full_title_read:503').first(), undefined);
});

test('an explicit stale title can still read Pages if D1 cannot write the claim', async () => {
  const db = {prepare: () => ({bind: () => ({run: async () => {throw Error('D1 unavailable');}})})};
  let fetched = 0;
  const fetcher = async () => { fetched++; return titleResponse(1, NOW); };
  await assert.rejects(refreshRequestedTitle(db, 1, undefined, {now: NOW, fetcher}), /D1 unavailable/);
  assert.equal((await refreshRequestedTitle(db, 1, undefined, {now: NOW, fetcher, allowWithoutClaim: true})).agentId, 1);
  assert.equal(fetched, 1);
});

test('a cron round rejects HTTP 200 replays and confirms only a matching receipt and primary write', async t => {
  const {db, put} = fullTitlesDb(t);
  for (const id of [1, 2, 3, 4]) put(id, NOW - DAY);
  const primaryReads = [];
  db.withSession = mode => {
    assert.equal(mode, 'first-primary');
    return {prepare: sql => ({bind: id => ({first: async () => {
      primaryReads.push(id);
      return db.prepare(sql).bind(id).first();
    }})})};
  };
  const r = await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, pause: async () => {}, fetcher: async url => {
    const id = Number(new URL(url).searchParams.get('id'));
    if (id === 1) return titleResponse(id, NOW);
    if (id === 2) return refreshResponse(url, NOW, {receiptId: 'replayed-receipt'});
    if (id === 3) return refreshResponse(url, NOW, {status: 'store-unconfirmed'});
    put(id, NOW);
    return refreshResponse(url, NOW);
  }});
  assert.deepEqual(primaryReads, [4]);
  assert.deepEqual(r, {attempted: 4, refreshed: 1, failures: {'receipt-missing-or-mismatched': 2, 'pages-write-unconfirmed': 1}});
});

test('cron uses the Workers-supported redirect mode and refuses 3xx without following', async t => {
  const {db, put} = fullTitlesDb(t);
  put(7, NOW - DAY);
  let calls = 0;
  const fetcher = async (url, options) => {
    calls++;
    if (!['follow', 'manual'].includes(options.redirect))
      throw new TypeError('Invalid redirect value, must be one of "follow" or "manual"');
    assert.equal(options.redirect, 'manual');
    return new Response(null, {status: 302, headers: {location: 'https://example.invalid/redirect'}});
  };
  assert.deepEqual(await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, fetcher}),
    {attempted: 1, refreshed: 0, failures: {redirected: 1}});
  assert.equal(calls, 1);
});

test('cron puts exception names and safe messages in the refresh-error bucket', async t => {
  const {db, put} = fullTitlesDb(t);
  put(7, NOW - DAY);
  const fetcher = async () => {
    throw new TypeError('Invalid redirect value; token=private-example at https://user:pw@example.com/?s=private');
  };
  assert.deepEqual(await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, fetcher}), {
    attempted: 1, refreshed: 0,
    failures: {'invalid-redirect-option': 1, 'refresh-error': 1},
    failureDetails: {'refresh-error': [{
      stage: 'fetch', name: 'TypeError', message: 'Invalid redirect value. Workers accepts follow or manual.',
    }]},
  });
});

test('a malformed title response does not leak quoted response text into cron logs', async t => {
  const {db, put} = fullTitlesDb(t);
  put(7, NOW - DAY);
  const fetcher = async () => new Response('{"token":"sensitive-value",broken}', {headers: {'content-type': 'application/json'}});
  const result = await refreshFullTitles({QDB: db}, {now: NOW, clock: () => NOW, fetcher});
  assert.deepEqual(result.failureDetails, {'refresh-error': [{
    stage: 'response', name: 'SyntaxError', message: 'Title response was not valid JSON.',
  }]});
  assert.doesNotMatch(JSON.stringify(result), /sensitive-value/);
});
