// MCP usage telemetry (security audit 2026-11-27 step 5): daily aggregates, a hashed client id, no IP stored.
// The SQL runs for real: a D1-shaped adapter over Node's built-in SQLite, loaded with migrations/0008-mcp-usage.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from './worker.mjs';
import {clientKey, toolOf, classify, clientHash, record, purge, usageReport, bump, KEY_CAP, dayOf, withMcpTelemetry, isInternal, INTERNAL_HEADER, LIMITS, prevDay} from './telemetry.mjs';
import {referenceBrief} from './njc-brief.mjs';

const d1 = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./migrations/0008-mcp-usage.sql', import.meta.url), 'utf8'));
  const stmt = sql => ({bind: (...a) => ({
    first: async () => db.prepare(sql).get(...a) ?? null,
    run: async () => { const r = db.prepare(sql).run(...a); return {meta: {changes: r.changes}}; },
    all: async () => ({results: db.prepare(sql).all(...a)})})});
  // D1's batch: the statements run in one transaction, all or none.
  const batch = async stmts => { db.exec('BEGIN'); try { for (const st of stmts) await st.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
  return {raw: db, prepare: stmt, batch};
};
const dump = db => db.raw.prepare('SELECT day, metric, key, n FROM mcp_usage ORDER BY metric, key').all().map(r => ({...r}));

test('clientInfo is sanitized: odd or long names count as "other"', () => {
  assert.equal(clientKey({name: 'claude-code', version: '2.1.0'}), 'claude-code/2.1.0');
  assert.equal(clientKey({name: 'Cursor', version: 'weird version!'}), 'Cursor/?');
  assert.equal(clientKey({name: '<script>', version: '1'}), 'other');
  assert.equal(clientKey({name: 'x'.repeat(49), version: '1'}), 'other');
  assert.equal(clientKey(undefined), 'other');
});

test('run_tool is counted as its inner tool; unknown names as "unknown"', () => {
  const known = new Set(['cat_self', 'call_lookup']);
  assert.equal(toolOf({name: 'run_tool', arguments: {name: 'cat_self', arguments: {cat: 1}}}, {known}), 'cat_self');
  assert.equal(toolOf({name: 'callout_score'}, {known, aliases: {callout_score: 'call_lookup'}}), 'call_lookup');
  assert.equal(toolOf({name: 'rm -rf'}, {known}), 'unknown');
});

test('classify: initialize, free, paid, challenge, holder-free, tool error, rpc error, 5xx, batch', () => {
  const call = name => ({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name}});
  assert.deepEqual(classify({method: 'initialize', params: {clientInfo: {name: 'claude-code', version: '2.1.0'}}}, 200, {result: {}}),
    [['method', 'initialize'], ['init', 'claude-code/2.1.0']]);
  assert.deepEqual(classify(call('cat_self'), 200, {result: {content: []}}), [['method', 'tools/call'], ['tool', 'cat_self'], ['pay', 'free']]);
  assert.deepEqual(classify(call('poison_check'), 200, {result: {_meta: {'x402/payment-response': {tx: '0x1'}}}}), [['method', 'tools/call'], ['tool', 'poison_check'], ['pay', 'paid']]);
  assert.deepEqual(classify(call('poison_check'), 200, {result: {structuredContent: {paymentRequired: {}}}}), [['method', 'tools/call'], ['tool', 'poison_check'], ['pay', 'challenge']]);
  assert.deepEqual(classify(call('send_check'), 200, {result: {structuredContent: {payment: {paidWith: 'holder-guard'}}}}), [['method', 'tools/call'], ['tool', 'send_check'], ['pay', 'holder-free']]);
  assert.deepEqual(classify(call('cat_self'), 200, {result: {isError: true}}), [['method', 'tools/call'], ['tool', 'cat_self'], ['error', 'tool:cat_self']]);
  assert.deepEqual(classify({method: 'nope', id: 1}, 200, {error: {code: -32601}}), [['method', 'other'], ['error', 'rpc:-32601']]);
  assert.deepEqual(classify({method: 'ping', id: 1}, 503, null), [['method', 'ping'], ['error', 'http:5xx']]);
  assert.deepEqual(classify([{method: 'ping'}], 202, null), [['method', 'batch']]);
  assert.deepEqual(classify(null, 400, null), [['method', 'other'], ['error', 'rpc:-32700']]);
});

test('the client hash hides the IP and changes with the salt', async () => {
  const a = await clientHash('salt-a', '203.0.113.7', 'ua'), b = await clientHash('salt-b', '203.0.113.7', 'ua');
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
  assert.equal(a, await clientHash('salt-a', '203.0.113.7', 'ua')); // same day, same client: same hash
  assert.notEqual(a, await clientHash('salt-a', '203.0.113.8', 'ua'));
});

test('record: daily counts and distinct clients; no IP or User-Agent lands in any table', async () => {
  const db = d1(), day = '2026-11-27';
  await record(db, {day, ip: '203.0.113.7', ua: 'agent/1', events: [['method', 'initialize'], ['init', 'claude-code/2.1.0']]});
  await record(db, {day, ip: '203.0.113.7', ua: 'agent/1', events: [['method', 'tools/call'], ['tool', 'cat_self'], ['pay', 'free']]});
  await record(db, {day, ip: '198.51.100.9', ua: 'other/2', events: [['method', 'tools/call'], ['tool', 'cat_self'], ['pay', 'free']]});
  const rows = dump(db);
  assert.equal(rows.find(r => r.metric === 'clients').n, 2);
  assert.equal(rows.find(r => r.metric === 'tool' && r.key === 'cat_self').n, 2);
  assert.equal(rows.find(r => r.metric === 'init').key, 'claude-code/2.1.0');
  const everything = JSON.stringify([...rows, ...db.raw.prepare('SELECT * FROM mcp_clients').all(), ...db.raw.prepare('SELECT * FROM mcp_salt').all()]);
  for (const s of ['203.0.113.7', '198.51.100.9', 'agent/1', 'other/2']) assert(!everything.includes(s), `stored ${s}`);
});

test('each metric is capped at KEY_CAP distinct keys a day; the overflow counts as "other"', async () => {
  const db = d1(), day = '2026-11-27';
  for (let i = 0; i < KEY_CAP + 5; i++) await bump(db, day, 'init', 'client-' + i);
  await bump(db, day, 'init', 'client-0');
  const init = dump(db).filter(r => r.metric === 'init');
  assert.equal(init.length, KEY_CAP + 1); // KEY_CAP real keys + "other"
  assert.equal(init.find(r => r.key === 'other').n, 5);
  assert.equal(init.find(r => r.key === 'client-0').n, 2);
});

test('purge: client hashes and salts go after 2 days, aggregates after 400', async () => {
  const db = d1(), now = Date.parse('2026-11-27T12:00:00Z');
  for (const day of ['2025-10-01', '2026-11-20', '2026-11-27']) await record(db, {day, ip: '203.0.113.7', ua: 'a', events: [['method', 'ping']]});
  await purge(db, now);
  assert.deepEqual(db.raw.prepare('SELECT day FROM mcp_clients').all().map(r => r.day), ['2026-11-27']);
  assert.deepEqual(db.raw.prepare('SELECT day FROM mcp_salt').all().map(r => r.day), ['2026-11-27']);
  assert.deepEqual([...new Set(dump(db).map(r => r.day))].sort(), ['2026-11-20', '2026-11-27']);
});

test('usageReport groups by day and states its limits', async () => {
  const db = d1(), now = Date.parse('2026-11-27T12:00:00Z');
  await record(db, {day: dayOf(now), ip: '203.0.113.7', ua: 'a', events: [['method', 'initialize'], ['init', 'claude-code/2.1.0']]});
  const r = await usageReport(db, 30, now);
  assert.equal(r.days[0].day, '2026-11-27');
  assert.equal(r.days[0].clients, 1);
  assert.equal(r.days[0].init['claude-code/2.1.0'], 1);
  assert(r.limits.some(l => /IP/.test(l)));
});

test('the wrapper never changes the answer, records after it, and survives a broken DB', async () => {
  const db = d1(), jobs = [];
  const ctx = {waitUntil: p => jobs.push(p)};
  const body = {jsonrpc: '2.0', id: 7, method: 'initialize', params: {clientInfo: {name: 'test-client', version: '1.0'}}};
  const req = () => new Request('https://fixture.example/mcp', {method: 'POST', headers: {'cf-connecting-ip': '203.0.113.7', 'user-agent': 'ua'}, body: JSON.stringify(body)});
  const plain = await worker.fetch(req(), {}, {}).then(r => r.json());
  const wrapped = await worker.fetch(req(), {QDB: db}, ctx).then(r => r.json());
  assert.deepEqual(wrapped, plain);
  await Promise.all(jobs);
  assert.equal(dump(db).find(r => r.metric === 'init').key, 'test-client/1.0');
  const broken = {prepare: () => { throw new Error('db down'); }}, jobs2 = [];
  const r = await worker.fetch(req(), {QDB: broken}, {waitUntil: p => jobs2.push(p)});
  assert.equal(r.status, 200);
  await Promise.all(jobs2); // swallowed
});

test('non-MCP routes are not wrapped', async () => {
  let called = 0;
  const res = await withMcpTelemetry(new Request('https://fixture.example/airport'), {QDB: {prepare: () => { called++; }}}, {}, async () => new Response('ok'));
  assert.equal(await res.text(), 'ok');
  assert.equal(called, 0);
});

test('GET /usage fails closed unless USAGE_PUBLIC=1', async () => {
  const db = d1();
  assert.equal((await worker.fetch(new Request('https://fixture.example/usage'), {QDB: db}, {})).status, 404);
  const open = await worker.fetch(new Request('https://fixture.example/usage'), {QDB: db, USAGE_PUBLIC: '1'}, {});
  assert.equal(open.status, 200);
  assert(Array.isArray((await open.json()).days));
});

// laptop 11-28 (KB: MCP users first): first tool per client, returned (count only), our own traffic apart.
const get = (db, metric, key) => db.raw.prepare('SELECT n FROM mcp_usage WHERE day = ? AND metric = ? AND key = ?').get(...[db.day, metric, key])?.n ?? null;
const at = (db, day) => Object.assign(db, {day});
const call = (tool, extra = []) => [['method', 'tools/call'], ['tool', tool], ...extra];

test('first tool: counted once per client per day; the mark row holds no tool name', async () => {
  const db = at(d1(), '2026-11-29'), day = db.day;
  await record(db, {day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'initialize'], ['init', 'claude-code/2.1.0']]});
  await record(db, {day, ip: '203.0.113.7', ua: 'a/1', events: call('find_tool')});
  await record(db, {day, ip: '203.0.113.7', ua: 'a/1', events: call('cat_self')});
  await record(db, {day, ip: '198.51.100.9', ua: 'b/2', events: call('cat_self')});
  await record(db, {day, ip: '192.0.2.1', ua: 'c/3', events: [['method', 'tools/list']]});
  assert.equal(get(db, 'first_tool', 'find_tool'), 1); assert.equal(get(db, 'first_tool', 'cat_self'), 1, 'b only: a\'s cat_self was its second tool');
  assert.equal(get(db, 'clients', 'all'), 3, 'marks are not clients');
  const hids = db.raw.prepare('SELECT hid FROM mcp_clients WHERE day = ?').all(day).map(r => r.hid);
  assert.equal(hids.length, 5); assert.equal(hids.filter(h => h.endsWith('.tool')).length, 2);
  for (const h of hids) assert.match(h, /^[0-9a-f]{32}(\.tool)?$/, 'a hash or a hash mark, nothing else');
  // The next day the same client's first tool counts again (a new salt, a new hash).
  at(db, '2026-11-30'); await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: call('cat_self')});
  assert.equal(get(db, 'first_tool', 'cat_self'), 1);
});

test('returned: a client of yesterday counts once today; only the count is kept; measured says the day was checked', async () => {
  const db = at(d1(), '2026-11-29');
  await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'ping']]});
  await record(db, {day: db.day, ip: '198.51.100.9', ua: 'b/2', events: [['method', 'ping']]});
  at(db, '2026-11-30');
  for (let i = 0; i < 3; i++) await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'ping']]}); // came back, 3 calls
  await record(db, {day: db.day, ip: '198.51.100.9', ua: 'b/3', events: [['method', 'ping']]}); // new User-Agent: a new client
  await record(db, {day: db.day, ip: '192.0.2.1', ua: 'c/1', events: [['method', 'ping']]});
  assert.equal(get(db, 'clients', 'all'), 3); assert.equal(get(db, 'clients', 'returned'), 1, 'once, not per call');
  assert.equal(get(db, 'measured', 'clients'), 3, 'every client of the day was checked');
  const r = await usageReport(db, 30, Date.parse('2026-11-30T12:00:00Z'));
  assert.equal(r.days.find(d => d.day === '2026-11-30').returned, 1); assert.equal(r.days.find(d => d.day === '2026-11-29').returned, 0, 'checked, none yesterday');
  const everything = JSON.stringify([...dump(db), ...db.raw.prepare('SELECT * FROM mcp_clients').all(), ...db.raw.prepare('SELECT * FROM mcp_salt').all()]);
  for (const x of ['203.0.113.7', '198.51.100.9', '192.0.2.1', 'a/1', 'b/2', 'b/3', 'c/1']) assert(!everything.includes(x), `stored ${x}`);
});

test('returned: yesterday\'s salt is read, never created; a day without the check reads "not measured", not zero', async () => {
  const db = at(d1(), '2026-12-05');
  await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'ping']]});
  assert.deepEqual(db.raw.prepare('SELECT day FROM mcp_salt').all().map(r => r.day), ['2026-12-05'], 'no salt made for 12-04');
  assert.equal(get(db, 'clients', 'returned'), null); assert.equal(get(db, 'measured', 'clients'), 1, 'checked: none could return');
  assert.equal(prevDay('2026-12-01'), '2026-11-30'); assert.equal(prevDay('2027-01-01'), '2026-12-31');
  // A day recorded before the check existed (clients only, no measured row): the report says null, not 0.
  db.raw.prepare("INSERT INTO mcp_usage (day, metric, key, n) VALUES ('2026-11-28', 'clients', 'all', 201)").run();
  const r = await usageReport(db, 30, Date.parse('2026-12-05T12:00:00Z'));
  assert.equal(r.days.find(d => d.day === '2026-11-28').returned, null);
});

test('a failed returned or first-tool step never costs the base counts', async () => {
  // Yesterday's salt can't be read: the client and its tool still count, first_tool too; measured is not bumped (not checked).
  const db = at(d1(), '2026-12-06'), real = db.prepare.bind(db);
  const down = {bind: () => ({first: async () => { throw Error('down'); }, run: async () => { throw Error('down'); }})};
  const noPrev = {...db, prepare: sql => sql === 'SELECT salt FROM mcp_salt WHERE day = ?1' ? {bind: d => d === db.day ? real(sql).bind(d) : down.bind()} : real(sql)};
  await record(noPrev, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: call('cat_self')});
  assert.equal(get(db, 'clients', 'all'), 1); assert.equal(get(db, 'tool', 'cat_self'), 1); assert.equal(get(db, 'measured', 'clients'), null);
  assert.equal(get(db, 'first_tool', 'cat_self'), 1, 'the first tool still counted');
  // The mark can't be written: the base counts still land.
  const db2 = at(d1(), '2026-12-06'), real2 = db2.prepare.bind(db2);
  const noMark = {...db2, prepare: sql => sql.startsWith('INSERT OR IGNORE INTO mcp_clients') ? {bind: (d, h) => String(h).endsWith('.tool') ? down.bind() : real2(sql).bind(d, h)} : real2(sql)};
  await record(noMark, {day: db2.day, ip: '203.0.113.8', ua: 'b/1', events: call('cat_self')});
  assert.equal(get(db2, 'clients', 'all'), 1); assert.equal(get(db2, 'tool', 'cat_self'), 1); assert.equal(get(db2, 'first_tool', 'cat_self'), null);
});

test('our own traffic is counted apart: by header, or by an IP in TELEMETRY_INTERNAL_IPS; outside counts stay outside', async () => {
  const req = h => new Request('https://fixture.example/mcp', {method: 'POST', headers: h});
  assert.equal(INTERNAL_HEADER, 'x-njc-internal');
  assert.equal(isInternal(req({'x-njc-internal': '1'}), {}), true); assert.equal(isInternal(req({'x-njc-internal': 'yes'}), {}), false);
  assert.equal(isInternal(req({'cf-connecting-ip': '198.51.100.20'}), {TELEMETRY_INTERNAL_IPS: '203.0.113.1, 198.51.100.20'}), true);
  assert.equal(isInternal(req({'cf-connecting-ip': '198.51.100.21'}), {TELEMETRY_INTERNAL_IPS: '203.0.113.1,198.51.100.20'}), false);
  assert.equal(isInternal(req({'cf-connecting-ip': '2001:DB8::1'}), {TELEMETRY_INTERNAL_IPS: '2001:db8::1'}), true);
  assert.equal(isInternal(req({}), {TELEMETRY_INTERNAL_IPS: ''}), false); assert.equal(isInternal(req({'cf-connecting-ip': ''}), {}), false);
  const db = at(d1(), dayOf()), jobs = [], ctx = {waitUntil: p => jobs.push(p)}; // the wrapper records under today's date
  const body = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {clientInfo: {name: 'probe', version: '1'}}});
  const send = h => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json', ...h}, body}), {QDB: db, TELEMETRY_INTERNAL_IPS: '198.51.100.20'}, ctx);
  await send({'cf-connecting-ip': '198.51.100.20', 'user-agent': 'box'}); await send({'cf-connecting-ip': '203.0.113.9', 'user-agent': 'ours', 'x-njc-internal': '1'});
  await send({'cf-connecting-ip': '192.0.2.50', 'user-agent': 'outside'});
  await Promise.all(jobs);
  assert.equal(get(db, 'clients', 'all'), 1, 'one outside client'); assert.equal(get(db, 'int:clients', 'all'), 2, 'two of ours');
  assert.equal(get(db, 'init', 'probe/1'), 1); assert.equal(get(db, 'int:init', 'probe/1'), 2);
  assert.equal(get(db, 'measured', 'clients'), 1); assert.equal(get(db, 'int:measured', 'clients'), 2);
});

test('purge still clears hashes, marks and salts after 2 days', async () => {
  const db = at(d1(), '2026-11-20'), now = Date.parse('2026-11-27T12:00:00Z');
  await record(db, {day: '2026-11-20', ip: '203.0.113.7', ua: 'a', events: call('cat_self')});
  await record(db, {day: '2026-11-27', ip: '203.0.113.7', ua: 'a', events: call('cat_self')});
  await purge(db, now);
  assert.deepEqual(db.raw.prepare('SELECT day, COUNT(*) AS n FROM mcp_clients GROUP BY day').all().map(r => ({...r})), [{day: '2026-11-27', n: 2}]);
  assert.deepEqual(db.raw.prepare('SELECT day FROM mcp_salt').all().map(r => r.day), ['2026-11-27']);
});

test('the privacy note says exactly what is stored, in the brief and in /usage\'s limits', () => {
  const text = referenceBrief('https://fixture.example'), note = text.slice(text.indexOf('## Usage counts'));
  assert.ok(text.includes('## Usage counts'), 'the brief has the note');
  for (const s of ['daily (UTC) totals only', 'No IP address, User-Agent or wallet is stored', "hash of the day's random salt, its IP and its User-Agent",
    'whether the caller has called a tool', "hashed with the previous day's salt", 'only the number of matches is kept', 'the current UTC date and the previous two', "New Jazz City's own traffic is counted apart"])
    assert.ok(note.includes(s), `the note says: ${s}`);
  assert.doesNotMatch(note, /x-njc-internal|TELEMETRY_INTERNAL_IPS/, 'how ours is marked is not published');
  assert.doesNotMatch(LIMITS.join(' '), /nothing can be linked/i); assert.ok(LIMITS.some(l => /previous day's salt/.test(l) && /only the number of matches/.test(l)));
  const src = readFileSync(new URL('./telemetry.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /nothing can be linked back to an IP or across days/, 'the old line is gone');
});

test('Codex review: ours and outside are tracked apart (same IP and User-Agent both ways count once in each; an internal day never makes an outside return)', async () => {
  const db = at(d1(), '2026-12-01');
  await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: call('cat_self'), internal: true});
  await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: call('find_tool')});
  assert.equal(get(db, 'int:clients', 'all'), 1); assert.equal(get(db, 'clients', 'all'), 1, 'the outside client is not swallowed by ours');
  assert.equal(get(db, 'int:first_tool', 'cat_self'), 1); assert.equal(get(db, 'first_tool', 'find_tool'), 1, 'each cohort has its own first tool');
  at(db, '2026-12-02');
  await record(db, {day: db.day, ip: '198.51.100.9', ua: 'b/1', events: [['method', 'ping']], internal: true}); // yesterday: ours only
  at(db, '2026-12-03');
  await record(db, {day: db.day, ip: '198.51.100.9', ua: 'b/1', events: [['method', 'ping']]});
  assert.equal(get(db, 'clients', 'returned'), null, 'ours yesterday is not an outside return'); assert.equal(get(db, 'measured', 'clients'), 1);
});

test('Codex review: the first tool goes to the call that arrived first, not the one that finished first', async () => {
  const db = at(d1(), dayOf()), jobs = [], ctx = {waitUntil: p => jobs.push(p)};
  const callReq = name => new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'a/1'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {}}})});
  let release; const slow = new Promise(r => { release = r; });
  const handler = async req => { const {params} = await req.json(); if (params.name === 'cat_self') await slow;
    return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: {content: []}}), {headers: {'content-type': 'application/json'}}); };
  const first = withMcpTelemetry(callReq('cat_self'), {QDB: db}, ctx, handler);
  await new Promise(r => setTimeout(r, 20));
  await withMcpTelemetry(callReq('find_tool'), {QDB: db}, ctx, handler); await Promise.all(jobs); // the second call finishes first
  release(); await first; await Promise.all(jobs);
  assert.equal(get(db, 'first_tool', 'cat_self'), 1, 'the first call to arrive'); assert.equal(get(db, 'first_tool', 'find_tool'), null);
  assert.equal(get(db, 'tool', 'cat_self'), 1); assert.equal(get(db, 'tool', 'find_tool'), 1);
});

test('Codex review: a return is written with its check in one statement', async () => {
  const db = at(d1(), '2026-12-10'), seenSql = [], real = db.prepare.bind(db);
  await record(db, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'ping']]});
  at(db, '2026-12-11');
  const spy = {...db, prepare: sql => { seenSql.push(sql); return real(sql); }};
  await record(spy, {day: db.day, ip: '203.0.113.7', ua: 'a/1', events: [['method', 'ping']]});
  const both = seenSql.filter(q => /'clients', 1\), \(\?1, \?3, 'returned', 1\)/.test(q));
  assert.equal(both.length, 1, 'measured and returned in one INSERT'); assert.equal(get(db, 'clients', 'returned'), 1); assert.equal(get(db, 'measured', 'clients'), 1);
});

test('Codex review round 2: a tool call without an id (dropped with 202) claims nothing; /usage shows returned only at full coverage', async () => {
  const db = at(d1(), dayOf()), jobs = [], ctx = {waitUntil: p => jobs.push(p)};
  const send = body => withMcpTelemetry(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'a/1'}, body: JSON.stringify(body)}),
    {QDB: db}, ctx, async () => new Response(null, {status: 202}));
  await send({jsonrpc: '2.0', method: 'tools/call', params: {name: 'cat_self', arguments: {}}}); await Promise.all(jobs);
  assert.equal(get(db, 'first_tool', 'cat_self'), null, 'a notification is not a first tool');
  const db2 = d1(), day = '2026-12-12';
  for (const [k, n] of [['clients', 'all', 5], ['measured', 'clients', 3], ['clients', 'returned', 0]].map(([m, key, v]) => [[m, key], v]))
    db2.raw.prepare('INSERT INTO mcp_usage (day, metric, key, n) VALUES (?, ?, ?, ?)').run(day, k[0], k[1], n);
  const d = (await usageReport(db2, 30, Date.parse('2026-12-12T12:00:00Z'))).days[0];
  assert.equal(d.measured, 3); assert.equal(d.returned, null, '3 of 5 checked: not a measured zero'); assert.equal(typeof d.measured, 'number');
});
