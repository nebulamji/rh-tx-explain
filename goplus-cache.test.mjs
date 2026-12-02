import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {goplusRoute, goplusKv, trimRow, FRESH_MS, MAX_ROWS, PER_CALLER_WANTS, WANT_TTL} from './goplus-cache.mjs';
import {goplusGate} from './goplus-gate.mjs';

const KEY = 'k'.repeat(40);
const QHOOKS = '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195';
// Workers KV, in memory: list() in UTF-8 byte order with metadata, as the real one
const kv = () => {
  const m = new Map(), meta = new Map();
  return {m,
    get: async (k, o) => { const v = m.get(k) ?? null; return v != null && o?.type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v, o) => { m.set(k, v); if (o) { m.set('__ttl:' + k, o.expirationTtl); if (o.metadata) meta.set(k, o.metadata); } },
    delete: async k => { m.delete(k); meta.delete(k); },
    list: async ({prefix, limit}) => ({list_complete: true, keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit).map(name => ({name, metadata: meta.get(name)}))})};
};
const sign = (name, body, ts, key = KEY) => createHmac('sha256', key).update(`${ts}|${name}|${createHash('sha256').update(body).digest('hex')}`).digest('hex');
const now = () => Date.now();
const push = (env, obj, {ts = Math.floor(now() / 1000), sig, name = 'goplus-push'} = {}) => {
  const body = JSON.stringify(obj);
  return goplusRoute(new Request('https://w/goplus/push', {method: 'POST', body, headers: {'x-index-ts': String(ts), 'x-index-sig': sig ?? sign(name, body, ts)}}), env);
};
const wanted = (env, {ts = Math.floor(now() / 1000), sig} = {}) =>
  goplusRoute(new Request('https://w/goplus/wanted', {headers: {'x-index-ts': String(ts), 'x-index-sig': sig ?? sign('goplus-wanted', '', ts)}}), env);
// GoPlus' real answer shape (cut): $QHOOKS on Robinhood Chain, read from the box 12-02
const GOOD = {token_symbol: 'QHOOKS', is_honeypot: '0', buy_tax: '0', sell_tax: '0', transfer_tax: '0', is_open_source: '1', cannot_sell_all: '0',
  holders: [{address: '0x1111111111111111111111111111111111111111', is_contract: 0, is_locked: 0, tag: 'x', percent: '0.1'}], owner_address: '0xabc', lp_holders: [{a: 1}]};
const rowOf = (row, checkedAt = new Date().toISOString(), token = QHOOKS, chainId = 4663) => ({chainId, token, checkedAt, row});

test('dark without INDEX_PUSH_KEY: 404 everywhere, nothing stored', async () => {
  const USAGE = kv();
  for (const env of [{USAGE}, {USAGE, INDEX_PUSH_KEY: 'short'}]) {
    assert.equal((await push(env, {v: 1, kind: 'njc-goplus', at: new Date().toISOString(), rows: [rowOf(GOOD)]})).status, 404);
    assert.equal((await wanted(env)).status, 404);
  }
  assert.equal(USAGE.m.size, 0);
});

test('a signed push stores the trimmed row; a forged or other-name signature is refused', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  const p = {v: 1, kind: 'njc-goplus', at: new Date().toISOString(), rows: [rowOf(GOOD)]};
  assert.equal((await push(env, p, {sig: 'ab'.repeat(32)})).status, 403);
  assert.equal((await push(env, p, {name: 'goplus-wanted'})).status, 403, "a signature for another route doesn't cross");
  assert.equal((await push(env, p, {ts: Math.floor(now() / 1000) - 600})).status, 403, 'outside the 5-minute window');
  const r = await push(env, p);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).stored, 1);
  const v = JSON.parse(env.USAGE.m.get(`goplus:4663:${QHOOKS}`));
  assert.equal(v.row.is_honeypot, '0');
  assert.equal(v.row.owner_address, undefined, 'only the fields the gate reads');
  assert.equal(v.row.lp_holders, undefined);
  assert.deepEqual(v.row.holders, [{address: '0x1111111111111111111111111111111111111111', is_contract: 0, is_locked: 0}]);
  assert.equal(env.USAGE.m.get(`__ttl:goplus:4663:${QHOOKS}`), 86400);
});

test('rows: older over newer, stale, future, unknown chain, bad token are skipped; too many rows refused', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY}, at = new Date().toISOString();
  const t0 = new Date(now() - 60e3).toISOString(), t1 = new Date(now() - 30e3).toISOString();
  await push(env, {v: 1, kind: 'njc-goplus', at, rows: [rowOf(GOOD, t1)]});
  const r = await (await push(env, {v: 1, kind: 'njc-goplus', at, rows: [
    rowOf({...GOOD, is_honeypot: '1'}, t0), // older than the stored one: a replay can't flip it
    rowOf(GOOD, new Date(now() - FRESH_MS - 1000).toISOString(), '0x' + '2'.repeat(40)),
    rowOf(GOOD, new Date(now() + 3600e3).toISOString(), '0x' + '3'.repeat(40)),
    rowOf(GOOD, at, '0x' + '4'.repeat(40), 999),
    rowOf(GOOD, at, 'not-a-token'),
  ]})).json();
  assert.equal(r.stored, 0);
  assert.equal(r.skipped.length, 5);
  assert.equal(JSON.parse(env.USAGE.m.get(`goplus:4663:${QHOOKS}`)).row.is_honeypot, '0');
  const many = {v: 1, kind: 'njc-goplus', at, rows: Array.from({length: MAX_ROWS + 1}, () => rowOf(GOOD))};
  assert.equal((await push(env, many)).status, 400);
  assert.equal((await push(env, {v: 2, kind: 'njc-goplus', at, rows: []})).status, 400);
});

test('wanted: a gate miss is listed for the box (signed read only), and a push clears it', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  const cache = goplusKv(env.USAGE, {secret: KEY, caller: 'c1'});
  const g = await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache, fetcher: async () => new Response('busy', {status: 429})});
  assert.equal(g.gate, 'refuse');
  assert.match(g.goplus.why, /being checked now/);
  assert.equal(g.goplus.direct, '429', "the worker's own call is on the record");
  assert.equal((await wanted(env, {sig: 'cd'.repeat(32)})).status, 403);
  assert.deepEqual((await (await wanted(env)).json()).wanted.map(w => [w.chainId, w.token]), [[4663, QHOOKS]]);
  assert.equal(env.USAGE.m.get(`__ttl:goplus-want:4663:${QHOOKS}`), WANT_TTL, 'a waiting want is kept an hour');
  let puts = 0;
  const counted = {...env.USAGE, put: async (k, v, o) => { puts++; return env.USAGE.put(k, v, o); }};
  await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(counted, {secret: KEY, caller: 'c1'}), fetcher: async () => new Response('busy', {status: 429})});
  assert.equal(puts, 0, 'a token already wanted is not written again (shell P3-1)');
  await push(env, {v: 1, kind: 'njc-goplus', at: new Date().toISOString(), rows: [rowOf(GOOD)]});
  assert.deepEqual((await (await wanted(env)).json()).wanted, []);
});

test('the gate: a fresh cached row passes without calling GoPlus; a stale one is not used', async () => {
  const USAGE = kv();
  let calls = 0;
  const fetcher = async () => { calls++; return new Response('no', {status: 403}); };
  USAGE.m.set(`goplus:4663:${QHOOKS}`, JSON.stringify({checkedAt: new Date(now() - 60e3).toISOString(), row: trimRow(GOOD)}));
  const g = await goplusGate({chainId: 4663, token: QHOOKS.toUpperCase().replace('0X', '0x'), side: 'buy'}, {cache: goplusKv(USAGE, {secret: KEY}), fetcher});
  assert.equal(g.gate, 'pass');
  assert.equal(calls, 0, 'no vendor call from the worker');
  assert.equal(g.goplus.donors.length, 1, "the round trip's donors come from the cached holders");
  USAGE.m.set(`goplus:4663:${QHOOKS}`, JSON.stringify({checkedAt: new Date(now() - FRESH_MS - 60e3).toISOString(), row: trimRow(GOOD)}));
  const s = await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(USAGE, {secret: KEY}), fetcher});
  assert.equal(s.gate, 'refuse', 'a 30+ minute old answer is not used');
  assert.equal(calls, 1);
});

test('the gate: a cached honeypot is still a refusal; a direct answer is cached; sells never read it', async () => {
  const USAGE = kv();
  USAGE.m.set(`goplus:4663:${QHOOKS}`, JSON.stringify({checkedAt: new Date().toISOString(), row: trimRow({...GOOD, is_honeypot: '1'})}));
  assert.equal((await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(USAGE, {secret: KEY})})).gate, 'refuse');
  const U2 = kv();
  const answer = {code: 1, message: 'OK', result: {[QHOOKS]: GOOD}};
  const g = await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(U2, {secret: KEY}), fetcher: async () => new Response(JSON.stringify(answer), {status: 200})});
  assert.equal(g.gate, 'pass');
  assert.equal(JSON.parse(U2.m.get(`goplus:4663:${QHOOKS}`)).row.is_honeypot, '0', 'what the worker read is cached for the next buy');
  let calls = 0;
  assert.equal((await goplusGate({chainId: 4663, token: QHOOKS, side: 'sell'}, {cache: goplusKv(kv(), {secret: KEY}), fetcher: async () => { calls++; }})).gate, 'pass');
  assert.equal(calls, 0);
});

test('review-2 P2: wants are listed oldest first, a none push clears them, and the gate then answers unknown without re-wanting', async () => {
  const env = {USAGE: kv(), INDEX_PUSH_KEY: KEY};
  let t = 1_000_000_000_000;
  const cache = goplusKv(env.USAGE, {now: () => t, secret: KEY, caller: 'c1'});
  const fail = async () => new Response('busy', {status: 429});
  await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache, fetcher: fail}); // the real want, first
  const junk = Array.from({length: 30}, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  for (const [i, j] of junk.entries()) { t += 1000; await goplusGate({chainId: 1, token: j, side: 'buy'}, {cache: goplusKv(env.USAGE, {now: () => t, secret: KEY, caller: 'j' + Math.floor(i / 10)}), fetcher: fail}); }
  const w = (await (await wanted(env)).json()).wanted;
  assert.equal(w.length, 31, 'every want is listed (not cut by key order)');
  assert.ok(w[0].at <= w.at(-1).at, 'oldest first');
  assert.equal(w[0].token, QHOOKS, 'the real want, made first, is served first: later junk never outranks it');
  const r = await (await push(env, {v: 1, kind: 'njc-goplus', at: new Date().toISOString(), rows: [], none: junk.map(token => ({chainId: 1, token}))})).json();
  assert.equal(r.unknown, 30);
  assert.equal((await (await wanted(env)).json()).wanted.length, 1, 'the junk wants are cleared');
  let calls = 0;
  const g = await goplusGate({chainId: 1, token: junk[0], side: 'buy'}, {cache, fetcher: async () => { calls++; return fail(); }});
  assert.equal(g.gate, 'refuse');
  assert.match(g.goplus.why, /no record of this token/);
  assert.equal(calls, 0, 'no vendor call and no new want for a token the box just found unknown');
  assert.equal((await (await wanted(env)).json()).wanted.length, 1);
});

test('review-2 P2/P3: at most MAX_NEW_WANTS new wants per 15 minutes in all, under the service rate', async () => {
  const {MAX_NEW_WANTS} = await import('./goplus-cache.mjs');
  const USAGE = kv();
  for (let i = 0; i < MAX_NEW_WANTS + 25; i++) await goplusKv(USAGE, {now: () => 5e12, secret: KEY, caller: 'c' + Math.floor(i / 5)}).want(1, '0x' + (i + 1).toString(16).padStart(40, '0'));
  assert.equal([...USAGE.m.keys()].filter(k => k.startsWith('goplus-want:')).length, MAX_NEW_WANTS);
  assert.ok(MAX_NEW_WANTS <= 112, 'under what the box serves in a window (15 a run, every 2 minutes)');
});

test('review-2 P3-1: boolean flags are kept (as "1"), so a cached row refuses like the direct one', async () => {
  const flags = ['cannot_sell_all', 'cannot_buy', 'owner_change_balance', 'can_take_back_ownership', 'hidden_owner', 'selfdestruct', 'is_airdrop_scam'];
  for (const f of flags) {
    const r = trimRow({...GOOD, [f]: true});
    assert.equal(r[f], '1', f);
    const USAGE = kv();
    USAGE.m.set(`goplus:4663:${QHOOKS}`, JSON.stringify({checkedAt: new Date().toISOString(), row: r}));
    assert.equal((await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(USAGE, {secret: KEY})})).gate, 'refuse', f);
  }
  assert.equal(trimRow({...GOOD, is_honeypot: false}).is_honeypot, '0');
  assert.equal(trimRow({...GOOD, fake_token: {value: 1}}).fake_token.value, '1');
});

test('review-2 P3-3: a cached answer says its age in the safety line', async () => {
  const USAGE = kv();
  USAGE.m.set(`goplus:4663:${QHOOKS}`, JSON.stringify({checkedAt: new Date().toISOString(), row: trimRow(GOOD)}));
  const g = await goplusGate({chainId: 4663, token: QHOOKS, side: 'buy'}, {cache: goplusKv(USAGE, {secret: KEY})});
  assert.match(g.goplus.source, /checked by GoPlus in the last 30 minutes/);
});

test('review-2 5:28 P2: each caller has its own want budget; the caller is stored only as a hash', async () => {
  const USAGE = kv();
  const a = goplusKv(USAGE, {now: () => 6e12, caller: '203.0.113.7', secret: KEY}), b = goplusKv(USAGE, {now: () => 6e12, caller: '198.51.100.9', secret: KEY});
  for (let i = 0; i < 50; i++) await a.want(4663, '0x' + (i + 1).toString(16).padStart(40, '0'));
  await b.want(4663, QHOOKS);
  const wants = [...USAGE.m.keys()].filter(k => k.startsWith('goplus-want:'));
  assert.equal(wants.length, PER_CALLER_WANTS + 1, 'caller A got its 10; caller B still got its want in');
  assert.ok(wants.includes(`goplus-want:4663:${QHOOKS}`));
  assert.ok(![...USAGE.m.keys(), ...USAGE.m.values()].some(x => String(x).includes('203.0.113.7')), 'no raw address stored');
});

test('no push secret, no wants: the cache is dark, and the caller key is an HMAC (not a reversible hash)', async () => {
  const USAGE = kv();
  await goplusKv(USAGE).want(4663, QHOOKS);
  await goplusKv(USAGE, {secret: 'short'}).want(4663, QHOOKS);
  assert.equal(USAGE.m.size, 0);
  const U2 = kv();
  await goplusKv(U2, {caller: '203.0.113.7', secret: KEY}).want(4663, QHOOKS);
  const ck = [...U2.m.keys()].find(k => k.startsWith('goplus-want-c:')).split(':')[1];
  const plain = createHash('sha256').update('goplus-caller:203.0.113.7').digest('hex').slice(0, 24);
  assert.notEqual(ck, plain);
  assert.equal(ck, createHmac('sha256', KEY).update('goplus-caller|203.0.113.7').digest('hex').slice(0, 24));
});

test('review-2 5:56 P2: a path with no caller records no want (fail closed), so it can\'t be an unbudgeted door', async () => {
  const USAGE = kv();
  for (let i = 0; i < 50; i++) await goplusKv(USAGE, {secret: KEY}).want(4663, '0x' + (i + 1).toString(16).padStart(40, '0'));
  await goplusKv(USAGE, {secret: KEY, caller: ''}).want(4663, QHOOKS);
  assert.equal([...USAGE.m.keys()].filter(k => k.startsWith('goplus-want')).length, 0);
});

test('review-2 5:56 P2: every public path into qhooksTrade passes the caller (worker.mjs read as text)', async () => {
  const fs = await import('node:fs');
  const w = fs.readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  const lines = w.split('\n').filter(l => l.includes('qhooksTrade(') && !l.includes('async function qhooksTrade(') && !l.trim().startsWith('//'));
  assert.ok(lines.length >= 3);
  for (const l of lines) assert.match(l, /caller/, l.trim().slice(0, 140));
  for (const c of w.match(/catTradeDeps\([^)]*\)/g)) assert.match(c, /cf-connecting-ip|caller = null/, c);
});
