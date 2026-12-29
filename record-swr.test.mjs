// P0 reliability §5 (12-28, fast-record): /cat/N/record answers from the last whole record (stale-while-revalidate),
// labelled with its age, while one refresh runs; nothing that isn't whole is kept as whole; the title bridge accepts the
// site's labelled stale answers and passes the label on. Chain, site and KV are faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {recordFreshness, titleUsable, recordWhole, keepWholeForTests, recordRefreshReset, siteTitleForTests, titleCacheReset, sharedKvForTests,
  RECORD_SWR_MIN, RECORD_REFRESH_MIN} from './worker.mjs';
import {titleReport} from './title-report.mjs';

const OWNER = '0x' + 'ab'.repeat(20), w = h => '0x' + String(h).replace(/^0x/, '').padStart(64, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kvOf = (entries = {}) => { const m = new Map(Object.entries(entries)), puts = [];
  return {m, puts, get: async (k, o) => { const v = m.get(k); if (v == null) return null; return (o === 'json' || o?.type === 'json') ? (typeof v === 'string' ? JSON.parse(v) : v) : v; },
    put: async (k, v) => { puts.push(k); m.set(k, v); }}; };
// The chain answers at once (owner, epoch 7, the Cat's wallet, empty logs); the site's title and the City Jobs receipts
// hang when asked to (a cold read still running), else answer at once.
function stub({hangTitle = false, hangJobs = false, epoch = '7', titleAt = () => new Date().toISOString(), agent = null} = {}) {
  const real = globalThis.fetch, s = {jobs: 0, titles: 0, epoch};
  globalThis.fetch = async (u, o) => {
    const url = String(u?.url ?? u);
    if (url.includes('/api/public/title')) { s.titles++; if (hangTitle) return new Promise(() => {}); return Response.json({cat: 1, observedAt: titleAt(), transfers: {agent}, unread: []}); }
    if (url.includes('/api/jobs/receipts')) { s.jobs++; if (hangJobs) return new Promise(() => {}); return Response.json({receipts: [], audits: []}); }
    const b = String(o?.body || '');
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('{}', {status: 404});
    const one = c => {
      const d = c.params?.[0]?.data || '';
      const result = c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getLogs' ? [] : d.startsWith('0x6352211e') ? w(OWNER) : d.startsWith('0x957b389a') ? w(BigInt(s.epoch).toString(16))
        : d.startsWith('0x246a0021') ? w('c4'.repeat(20)) : '0x' + '0'.repeat(63) + '1';
      return {jsonrpc: '2.0', id: c.id, result};
    };
    const j = JSON.parse(b); return Response.json(Array.isArray(j) ? j.map(one) : one(j));
  };
  s.restore = () => { globalThis.fetch = real; };
  return s;
}
const stored = (n, minutesOld, owner = OWNER) => { const at = new Date(Date.now() - minutesOld * 60000).toISOString();
  return {at, kv: kvOf({['record:lastgood:v1:' + n]: {owner, epoch: '7', at, value: {schema: 'njc-cat-record/v1', cat: n, observedAt: at, paidWork: {rows: 3}}}})}; };
const read = (n, env, kept = []) => worker.fetch(new Request(`https://example.com/cat/${n}/record`), env, {waitUntil: p => kept.push(p)});
test.afterEach(() => { recordRefreshReset(); sharedKvForTests(null); titleCacheReset(); });

test('the age label: as of <time ET>, <age> old; stale past RECORD_REFRESH_MIN; the last whole copy\'s time when it answered', () => {
  const t = Date.parse('2026-12-28T21:22:32Z');
  const f = recordFreshness({observedAt: '2026-12-28T21:22:32.000Z'}, t + 412_000);
  assert.deepEqual(f, {asOf: '2026-12-28T21:22:32.000Z', asOfEt: '4:22 PM ET', ageSeconds: 412, stale: true, note: 'As of 4:22 PM ET, 7 min old.'});
  assert.equal(recordFreshness({observedAt: '2026-12-28T21:22:32Z'}, t + 40_000).stale, false);
  assert.equal(recordFreshness({observedAt: '2026-12-28T21:22:32Z'}, t + RECORD_REFRESH_MIN * 60000 + 1000).stale, true);
  const lg = recordFreshness({observedAt: '2026-12-28T21:30:00Z', lastGood: {observedAt: '2026-12-28T21:22:32Z', refreshing: true}}, t + 60_000);
  assert.equal(lg.asOf, '2026-12-28T21:22:32.000Z'); assert.equal(lg.refreshing, true);
  assert.match(recordFreshness({observedAt: '2026-12-28T21:22:32Z', pending: ['income']}, t).note, /Still being read: income\.$/);
  assert.equal(recordFreshness({error: 'x'}), null);
  // the reputation comes from the title, which can be older than the record: said when over 2 minutes older, never hidden
  const rep = recordFreshness({observedAt: '2026-12-28T21:22:32Z', reputation: {asOf: '2026-12-28T21:17:32Z'}}, t);
  assert.equal(rep.reputationAsOf, '2026-12-28T21:17:32.000Z'); assert.match(rep.note, /^As of 4:22 PM ET, 0 s old\. Its reputation is from the title as of 4:17 PM ET, 5 min old\.$/);
  const near = recordFreshness({observedAt: '2026-12-28T21:22:32Z', reputation: {asOf: '2026-12-28T21:21:32Z'}}, t);
  assert.equal(near.reputationAsOf, undefined); assert.equal(near.note, 'As of 4:22 PM ET, 0 s old.');
  assert.equal(recordFreshness({observedAt: '2026-12-28T21:22:32Z'}, t - 5000).ageSeconds, 0, 'never a negative age');
});

test('plain route: a whole record 5 min old, same hands, answers under 3 s, labelled, while exactly one refresh runs', async () => {
  const n = 4401, {at, kv} = stored(n, 5), s = stub({hangTitle: true, hangJobs: true});
  try {
    const t0 = Date.now(), r = await read(n, {USAGE: kv}), ms = Date.now() - t0, j = await r.json();
    assert.equal(r.status, 200); assert.ok(ms < 3000, `answered in ${ms} ms`); console.log(`stale record (5 min old) answered in ${ms} ms while its refresh hangs`);
    assert.equal(j.paidWork.rows, 3, 'the kept whole record'); assert.equal(j.lastGood.observedAt, at); assert.equal(j.lastGood.refreshing, true);
    assert.match(j.lastGood.note, /5 min old\. The Cat has not changed hands since .* A new read is running/);
    assert.equal(j.freshness.asOf, at); assert.equal(j.freshness.stale, true); assert.equal(j.freshness.refreshing, true);
    assert.ok(j.freshness.ageSeconds >= 299 && j.freshness.ageSeconds <= 310, String(j.freshness.ageSeconds)); assert.match(j.freshness.note, /^As of \d{1,2}:\d\d (AM|PM) ET, 5 min old\.$/);
    await sleep(50); assert.equal(s.jobs, 1, 'one refresh read started (it is still running)');
    for (let i = 0; i < 6; i++) { const t1 = Date.now(), x = await (await read(n, {USAGE: kv})).json(); assert.ok(Date.now() - t1 < 3000); assert.equal(x.lastGood.refreshing, true); assert.equal(x.paidWork.rows, 3); }
    await sleep(50); assert.equal(s.jobs, 1, 'six more askers while it runs: still one refresh');
  } finally { s.restore(); }
});

test('plain route: a copy under RECORD_REFRESH_MIN old answers with no new read; one past RECORD_SWR_MIN, or after a sale, is not served', async () => {
  let s = stub({hangTitle: true, hangJobs: true});
  try {
    const n = 4402, {kv} = stored(n, 1), j = await (await read(n, {USAGE: kv})).json();
    assert.equal(j.paidWork.rows, 3); assert.equal(j.lastGood.refreshing, false); assert.match(j.lastGood.note, /no new read was started/); assert.equal(j.freshness.stale, false);
    await sleep(50); assert.equal(s.jobs, 0, 'a copy a minute old starts no read');
  } finally { s.restore(); }
  s = stub();   // the live read answers at once
  try {
    const n = 4403, {kv} = stored(n, RECORD_SWR_MIN + 2), j = await (await read(n, {USAGE: kv})).json();
    assert.notEqual(j.lastGood?.refreshing, true, 'too old to answer from'); assert.ok(s.jobs >= 1, 'a live read ran'); assert.notEqual(j.paidWork?.rows, 3);
    assert.ok(j.freshness.ageSeconds <= 5, 'the live read is labelled as just read');
    const m = 4404, other = stored(m, 3, '0x' + 'cd'.repeat(20)), k = await (await read(m, {USAGE: other.kv})).json();
    assert.equal(k.lastGood, undefined, 'the Cat changed hands since the copy: never served'); assert.notEqual(k.paidWork?.rows, 3);
  } finally { s.restore(); }
  s = stub({epoch: '8'});
  try {
    const n = 4405, {kv} = stored(n, 3), j = await (await read(n, {USAGE: kv})).json();
    assert.equal(j.lastGood, undefined, 'a new ownership epoch (sold and bought back): never served');
  } finally { s.restore(); }
});

test('keepWhole: only a whole record, read in the same hands before and after, becomes the last whole copy', async () => {
  const s = stub(), n = 4406, key = 'record:lastgood:v1:' + n, same = {owner: OWNER, epoch: '7'};
  const rec = (props = {}, whole = true) => Object.defineProperty({schema: 'njc-cat-record/v1', cat: n, observedAt: new Date().toISOString(), ...props}, 'whole', {value: whole});
  const parts = v => Promise.resolve({full: Promise.resolve(v), late: Promise.resolve(v)});
  try {
    let kv = kvOf(); await keepWholeForTests(n, parts(rec()), kv, Promise.resolve(same), Promise.resolve(null));
    assert.equal(JSON.parse(kv.m.get(key)).value.cat, n, 'whole, same hands: kept'); assert.equal(JSON.parse(kv.m.get(key)).epoch, '7');
    for (const [why, v, before] of [['not whole', rec({}, false), same], ['income still pending', rec({pending: ['income']}), same], ['music unread', rec({musicUnavailable: 'x'}), same],
      ['hands changed during the read', rec(), {owner: OWNER, epoch: '6'}], ['no read before', rec(), null]]) {
      kv = kvOf(); await keepWholeForTests(n, parts(v), kv, Promise.resolve(before), Promise.resolve(null)); assert.equal(kv.m.has(key), false, why);
    }
    const young = {owner: OWNER, epoch: '7', at: new Date(Date.now() - 60_000).toISOString(), value: {}}, old = {...young, at: new Date(Date.now() - 3 * 60_000).toISOString()};
    kv = kvOf(); await keepWholeForTests(n, parts(rec()), kv, Promise.resolve(same), Promise.resolve(young)); assert.equal(kv.puts.length, 0, 'a copy under 2 minutes old is not rewritten');
    kv = kvOf(); await keepWholeForTests(n, parts(rec()), kv, Promise.resolve(same), Promise.resolve(old)); assert.equal(kv.puts.length, 1, 'one 3 minutes old is');
  } finally { s.restore(); }
});

test('a title whose agent parts were unread never makes a record whole; its other unread parts (coins, allowances) are not the record\'s', () => {
  const ok = [['rows'], {chainId: 4663}, [], {receipts: []}, {}, {discovery: 'read'}, {}, {}, {}];
  assert.equal(recordWhole(ok, {transfers: {}}), true, 'a title from an older site (no unread list): as before');
  assert.equal(recordWhole(ok, {transfers: {}, unread: []}), true);
  assert.equal(recordWhole(ok, {transfers: {}, unread: ['income', 'openAllowances', 'control']}), true, 'coins and allowances are not read by the record');
  for (const k of ['agentOwner', 'agentBinding', 'credit']) assert.equal(recordWhole(ok, {transfers: {}, unread: ['income', k]}), false, k);
  assert.equal(titleUsable(null), false); assert.equal(titleUsable({unread: 'agentOwner'}), true, 'a malformed list is treated as no list');
});

test('the site title is kept from when the site read it, never from when it was fetched', async () => {
  const kv = kvOf(); sharedKvForTests(kv);
  let s = stub({titleAt: () => new Date(Date.now() - 5 * 60_000).toISOString()});
  try { await siteTitleForTests(4407); titleCacheReset(); await siteTitleForTests(4407); assert.equal(s.titles, 2, 'a title read 5 min ago is not kept as fresh'); }
  finally { s.restore(); }
  s = stub(); titleCacheReset();
  try { await siteTitleForTests(4408); titleCacheReset(); await siteTitleForTests(4408); assert.equal(s.titles, 1, 'a title read just now is kept'); }
  finally { s.restore(); }
});

test('a live record whose title the site served 5 min old says so: reputation.asOf and the freshness note', async () => {
  const s = stub({titleAt: () => new Date(Date.now() - 5 * 60_000).toISOString(), agent: {erc8004Agent: 26026, reviews: {count: 1}}});
  try {
    const j = await (await read(4410, {USAGE: kvOf()})).json();
    assert.equal(j.reputation.agent, 26026); assert.ok(Date.now() - Date.parse(j.reputation.asOf) >= 299_000, j.reputation.asOf);
    assert.ok(j.freshness.ageSeconds <= 5, 'the record itself was just read'); assert.equal(j.freshness.reputationAsOf, j.reputation.asOf);
    assert.match(j.freshness.note, /Its reputation is from the title as of \d{1,2}:\d\d (AM|PM) ET, 5 min old\./);
  } finally { s.restore(); }
});

test('query noise neither skips the kept copy nor makes KV keys: the record key is the Cat number from the path', async () => {
  const n = 4411, {kv} = stored(n, 1), s = stub({hangTitle: true, hangJobs: true});
  try {
    const before = [...kv.m.keys()].filter(k => k.startsWith('record:')).sort();
    for (const q of ['?t=123&cat=9', '?budget=', '?budget=abc&x=1', '?cat=4412', '?fresh=1&n=2']) {
      const r = await worker.fetch(new Request(`https://example.com/cat/${n}/record${q}`), {USAGE: kv}, {waitUntil: () => {}}), j = await r.json();
      assert.equal(r.status, 200, q); assert.equal(j.cat, n, q); assert.equal(j.paidWork.rows, 3, `${q}: the kept copy`); assert.equal(j.lastGood.refreshing, false, q);
    }
    assert.deepEqual([...kv.m.keys()].filter(k => k.startsWith('record:')).sort(), before, 'no new record keys'); assert.equal(s.jobs, 0, 'no read started');
  } finally { s.restore(); }
});

test('"No JazzCat" only when ownerOf reverts; a failed or empty owner read is a 503 to retry (Retry-After, never kept)', async () => {
  const real = globalThis.fetch;
  const chain = mode => { globalThis.fetch = async (u, o) => {
    const url = String(u?.url ?? u), b = String(o?.body || '');
    if (url.includes('/api/public/title')) return new Response(JSON.stringify({error: "Couldn't read the Cat's owner just now. Try again in a minute.", retry: true}), {status: 503, headers: {'retry-after': '60'}});
    if (!b.startsWith('[') && !b.startsWith('{')) return new Response('{}', {status: 404});
    const j = JSON.parse(b), one = c => { const d = c.params?.[0]?.data || '';
      if (d.startsWith('0x6352211e')) return mode === 'revert' ? {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted', data: '0xdf2d9b42'}}
        : mode === 'empty' ? {jsonrpc: '2.0', id: c.id, result: '0x'} : {jsonrpc: '2.0', id: c.id, error: {code: -32005, message: 'rate limited'}};
      return {jsonrpc: '2.0', id: c.id, result: w('c4'.repeat(20))}; };
    return Response.json(Array.isArray(j) ? j.map(one) : one(j)); }; };
  try {
    chain('revert');
    let r = await read(4413, {USAGE: kvOf()}), j = await r.json();
    assert.equal(r.status, 404); assert.match(j.error, /^No (JazzCat #4413|such JazzCat)/);
    for (const [n, mode] of [[4414, 'busy'], [4415, 'empty']]) {
      chain(mode); const kv = kvOf();
      r = await read(n, {USAGE: kv}); j = await r.json();
      assert.equal(r.status, 503, mode); assert.equal(r.headers.get('retry-after'), '60', mode); assert.equal(r.headers.get('cache-control'), 'no-store', mode);
      assert.doesNotMatch(JSON.stringify(j), /No JazzCat|not minted|No such JazzCat/, mode); assert.equal(j.retry, 'Try again in a minute.', mode);
      assert.equal([...kv.m.keys()].filter(k => k.startsWith('record:')).length, 0, `${mode}: nothing kept`);
    }
    // the site's own 503 for an unread owner reaches the title bridge as "unavailable", never as "not minted"
    await assert.rejects(titleReport({id: 589}, {cache: null}), e => e.status === 503 && !/minted/i.test(e.message));
  } finally { globalThis.fetch = real; }
});

test('review of 85a9eac: a revert without the no-such-token reason, and any failed read, is a 503 on /cat/N/record, /cat/N and /agents/cat/N', async () => {
  const real = globalThis.fetch;
  const chain = mode => { globalThis.fetch = async (u, o) => {
    const url = String(u?.url ?? u), b = String(o?.body || '');
    if (url.includes('/api/public/title') || !(b.startsWith('[') || b.startsWith('{'))) return new Response('{}', {status: 404});
    const j = JSON.parse(b), one = c => { const d = c.params?.[0]?.data || '';
      if (d.startsWith('0x6352211e')) return mode === 'nonexistent' ? {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted', data: '0xdf2d9b42'}}
        : mode === 'bare-revert' ? {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'execution reverted'}} : {jsonrpc: '2.0', id: c.id, error: {code: -32005, message: 'rate limited'}};
      return {jsonrpc: '2.0', id: c.id, result: w('c4'.repeat(20))}; };
    return Response.json(Array.isArray(j) ? j.map(one) : one(j)); }; };
  try {
    let n = 4420;
    for (const path of ['/record', '', '']) {
      const agents = n === 4422, at = c => agents ? `https://example.com/agents/cat/${c}` : `https://example.com/cat/${c}${path}`;
      chain('nonexistent'); let r = await worker.fetch(new Request(at(n)), {USAGE: kvOf()}, {waitUntil: () => {}});
      assert.equal(r.status, 404, `${at(n)}: the chain's own no-such-token answer`); assert.match((await r.json()).error, /^No (JazzCat #|such JazzCat)/);
      for (const mode of ['bare-revert', 'busy']) {
        n += 100; chain(mode); r = await worker.fetch(new Request(at(n)), {USAGE: kvOf()}, {waitUntil: () => {}});
        const body = await r.text();
        assert.equal(r.status, 503, `${at(n)} ${mode}`); assert.equal(r.headers.get('retry-after'), '60', `${at(n)} ${mode}`); assert.doesNotMatch(body, /No JazzCat|not minted|No such JazzCat/, `${at(n)} ${mode}`);
      }
      n = n - 200 + 1;
    }
    chain('bare-revert'); const {nonexistentToken} = await import('./worker.mjs');
    assert.equal(await nonexistentToken(4431), null, 'a bare revert is not proof'); chain('nonexistent'); assert.equal(await nonexistentToken(4431), true);
  } finally { globalThis.fetch = real; }
});

test('review of 85a9eac: a record answer over 2 min old shows its open approvals as not current; cat_self carries the age', async () => {
  const s = stub({hangTitle: true, hangJobs: true});
  try {
    const approvals = {open: 2, setBeforeThisHolder: 1, approvals: [{token: 'USDG', spender: '0x' + '5e'.repeat(20)}]};
    const at = new Date(Date.now() - 5 * 60_000).toISOString(), n = 4440;
    const kv = kvOf({['record:lastgood:v1:' + n]: {owner: OWNER, epoch: '7', at, value: {schema: 'njc-cat-record/v1', cat: n, observedAt: at, paidWork: {rows: 3, usdgReported: 0},
      anchors: {rows: 0}, inKind: [], tokenPaid: {rows: 0}, chain: {usdg: 0}, compute: {calls: 0}, openApprovals: approvals}}});
    const j = await (await read(n, {USAGE: kv})).json();
    assert.equal(j.openApprovals.current, false); assert.equal(j.openApprovals.open, undefined, 'no count that reads as live'); assert.deepEqual(j.openApprovals.lastRead, approvals);
    assert.match(j.openApprovals.note, new RegExp(`^Not current: read as of .* ET, 5 min old\\. Read /cat/${n}/approvals for a live check`));
    const young = new Date(Date.now() - 30_000).toISOString(), m = 4441;
    const kv2 = kvOf({['record:lastgood:v1:' + m]: {owner: OWNER, epoch: '7', at: young, value: {schema: 'njc-cat-record/v1', cat: m, observedAt: young, paidWork: {rows: 3}, openApprovals: approvals}}});
    assert.deepEqual((await (await read(m, {USAGE: kv2})).json()).openApprovals, approvals, 'under 2 minutes: as read');
    // cat_self (/cat/N/self): its record says how old it is (the Workers edge cache, empty, as on workers.dev)
    const hadCaches = 'caches' in globalThis; if (!hadCaches) globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
    let selfRes, self;
    try { selfRes = await worker.fetch(new Request(`https://example.com/cat/${n}/self`), {USAGE: kv}, {waitUntil: () => {}}); self = await selfRes.json(); }
    finally { if (!hadCaches) delete globalThis.caches; }
    assert.ok(self.record?.freshness, selfRes.status + ' ' + JSON.stringify(self).slice(0, 600)); assert.equal(self.record.freshness.asOf, at); assert.equal(self.record.freshness.stale, true);
  } finally { s.restore(); }
});

test('review of 923094b: the MCP record resource states its age and shows old open approvals as not current', async () => {
  const s = stub({hangTitle: true, hangJobs: true}), hadCaches = 'caches' in globalThis;
  if (!hadCaches) globalThis.caches = {default: {match: async () => undefined, put: async () => {}}};
  try {
    const approvals = {open: 2, approvals: [{token: 'USDG', spender: '0x' + '5e'.repeat(20)}]};
    const resource = async (n, minutesOld) => {
      const at = new Date(Date.now() - minutesOld * 60_000).toISOString();
      const kv = kvOf({['record:lastgood:v1:' + n]: {owner: OWNER, epoch: '7', at, value: {schema: 'njc-cat-record/v1', cat: n, observedAt: at, paidWork: {rows: 3}, openApprovals: approvals}}});
      const r = await worker.fetch(new Request('https://example.com/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'resources/read', params: {uri: `njc://cat/${n}/record`}})}), {USAGE: kv}, {waitUntil: () => {}});
      const j = await r.json(); return {at, rec: JSON.parse(j.result.contents[0].text)};
    };
    const old = await resource(4460, 5);
    assert.equal(old.rec.paidWork.rows, 3, 'the last good copy answered'); assert.equal(old.rec.freshness.asOf, old.at); assert.equal(old.rec.freshness.stale, true);
    assert.ok(old.rec.freshness.ageSeconds >= 299, 'age computed when served'); assert.match(old.rec.freshness.note, /5 min old/);
    assert.equal(old.rec.openApprovals.current, false); assert.equal(old.rec.openApprovals.open, undefined); assert.deepEqual(old.rec.openApprovals.lastRead, approvals);
    assert.match(old.rec.openApprovals.note, /^Not current: read as of .* ET, 5 min old\./);
    const young = await resource(4461, 0.5);
    assert.deepEqual(young.rec.openApprovals, approvals, 'under 2 minutes: as read'); assert.equal(young.rec.freshness.stale, false);
  } finally { s.restore(); if (!hadCaches) delete globalThis.caches; }
});

test('the worker\'s title readers ask the site with stale=ok (they keep and show its read time)', async () => {
  const seen = [], real = globalThis.fetch;
  globalThis.fetch = async u => { seen.push(String(u?.url ?? u)); return Response.json({cat: 1, observedAt: new Date().toISOString(), transfers: {agent: null}, unread: []}); };
  try {
    sharedKvForTests(kvOf()); titleCacheReset(); await siteTitleForTests(4450);
    await titleReport({id: 7}, {cache: null}).catch(() => {});
    assert.ok(seen.some(x => /\/api\/public\/title\?cat=4450&stale=ok$/.test(x)), seen.join()); assert.ok(seen.some(x => /\/api\/public\/title\?cat=7&stale=ok$/.test(x)), seen.join());
  } finally { globalThis.fetch = real; }
});

test('title bridge: the site\'s labelled stale complete answer (up to 10 min) is passed on with its label; unlabelled stays 2 min', async () => {
  const now = 1_800_000_000_000, base = {cat: 1, chainId: 4663, collection: '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', liens: [], transfers: {agent: null}, clear: true, complete: true};
  const mk = (ageMs, labelled, extra = {}) => { const o = new Date(now - ageMs).toISOString();
    return {...base, observedAt: o, ...(labelled ? {freshness: {asOf: o, stale: ageMs > 120000, refreshing: true, note: 'As of 3:12 PM ET, 5 min old. A new read is running.'}} : {}), ...extra}; };
  const ask = d => titleReport({id: 1}, {fetcher: async () => Response.json(d), clock: () => now, cache: null});
  const r = await ask(mk(300_000, true));
  assert.equal(r.observedAt, new Date(now - 300_000).toISOString(), 'the source\'s read time, not the bridge\'s clock');
  assert.equal(r.freshness.ageSeconds, 300); assert.equal(r.freshness.stale, true); assert.equal(r.freshness.refreshing, true); assert.match(r.freshness.note, /5 min old/);
  const fresh = await ask(mk(30_000, false)); assert.equal(fresh.freshness.stale, false); assert.equal(fresh.freshness.ageSeconds, 30);
  for (const [why, d] of [['unlabelled, 5 min', mk(300_000, false)], ['labelled but incomplete', mk(300_000, true, {complete: false})], ['labelled, 11 min', mk(660_000, true)],
    ['a label for another time', {...mk(300_000, true), freshness: {asOf: new Date(now).toISOString()}}]]) await assert.rejects(ask(d), /unavailable/, why);
});
