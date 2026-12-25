// A paid report handed over again (box-catpage 12-09): the same payment, path and secret, once the payment was really taken; and
// nobody else, ever. sqlite stands in for D1; the chain is a stub. Run: node --test paid-again.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tryOf, noteTry, paidAgain, USDG, AUTH_USED, TRANSFER} from './paid-again.mjs';
import {claimFor, X402_CLAIMS_SQL} from './x402-claim.mjs';

const A = '0x' + 'a1'.repeat(20), PAYEE = '0x' + 'c3'.repeat(20), EVIL = '0x' + 'ee'.repeat(20), NONCE = '0x' + '7b'.repeat(32), KEY = 'ab'.repeat(32), PATH = '/x402/datanet/crowd-589?path=crowd-summary.json', TX = '0x' + 'f0'.repeat(32), NOW = 1796860000000;
const pad = a => '0x' + a.slice(2).padStart(64, '0');
const payload = (o = {}, net = 'robinhood') => ({x402Version: 1, scheme: 'exact', network: net, payload: {signature: '0x' + '11'.repeat(65), authorization: {from: A, to: PAYEE, value: '50000', validAfter: '0', validBefore: String(NOW / 1000 + 300), nonce: NONCE, ...o}}});
const header = (o, net) => btoa(JSON.stringify(payload(o, net)));
function d1(db) { return {prepare(sql) { const run = a => ({meta: {changes: Number(db.prepare(sql).run(...a).changes)}}); return {bind: (...a) => ({first: async () => db.prepare(sql).get(...a) ?? null, run: async () => run(a)}), run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }}; }
const fresh = t => { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); raw.exec(X402_CLAIMS_SQL); return {raw, db: d1(raw)}; };
const none = async () => { throw Error('the chain must not be asked'); };
// the chain: the authorization used in TX, USDG moved from A to the payee, in a block after NOW
const chain = (o = {}) => { const c = {used: true, status: '0x1', to: PAYEE, value: 50000n, token: USDG, at: NOW / 1000 + 20, logs: 1, ...o};
  return async calls => calls.map(([m, p]) => m === 'eth_blockNumber' ? '0x8000000' : m === 'eth_getLogs' ? (assert.deepEqual(p[0].topics, [AUTH_USED, pad(A), NONCE]), assert.equal(p[0].address, USDG), c.used ? Array.from({length: c.logs}, () => ({transactionHash: TX, blockNumber: '0x7ffff00'})) : [])
    : m === 'eth_getTransactionReceipt' ? {status: c.status, logs: [{address: c.token, topics: [TRANSFER, pad(A), pad(c.to)], data: '0x' + c.value.toString(16).padStart(64, '0')}]} : m === 'eth_getBlockByNumber' ? {timestamp: '0x' + c.at.toString(16)} : null); };
const T = tryOf(header(), KEY), ask = (db, o = {}) => paidAgain(db, 't' in o ? o.t : T, o.path ?? PATH, {payTo: o.payTo ?? PAYEE, rpc: o.rpc ?? none, now: o.now ?? NOW + 60_000});

test('tryOf: a Robinhood Chain USDG payment with a 32-byte secret, or nothing', () => {
  assert.deepEqual(T, {id: `robinhood:${A}:${NONCE}`, key: KEY, from: A, nonce: NONCE, value: '50000'}); assert.ok(tryOf(header({}, 'eip155:4663'), KEY));
  for (const [h, k] of [[header(), ''], [header(), null], [header(), 'x'.repeat(64)], [header(), KEY + 'a'], [null, KEY], ['%%%', KEY], [btoa('null'), KEY], [btoa('[]'), KEY], [header({}, 'base'), KEY], [header({}, 'solana'), KEY], [header({nonce: '0x1'}), KEY], [header({from: 'x'}), KEY], [header({value: '-1'}), KEY], [header({value: '0'}), KEY], ['a'.repeat(9000), KEY]]) assert.equal(tryOf(h, k), null, String(h).slice(0, 30) + ' ' + k);
});
test('handed over again: the worker settled it (its answer was lost)', async t => {
  const {db} = fresh(t), c = await claimFor(db, payload(), header(), PATH); assert.ok(c.ok); await noteTry(db, T, PATH, 'v1', NOW); assert.equal(await ask(db, {rpc: async () => []}), null, 'not settled yet: no report'); await c.settled(TX);
  assert.deepEqual(await ask(db), {tx: TX, version: 'v1'}); assert.deepEqual(await ask(db), {tx: TX, version: 'v1'}, 'and again');
});
test('handed over again: the chain took it but the settlement\'s answer never came back', async t => {
  const {db, raw} = fresh(t), c = await claimFor(db, payload(), header(), PATH); await noteTry(db, T, PATH, 'v1', NOW); await c.release();
  assert.equal(await ask(db, {rpc: chain({used: false})}), null, 'not taken: no report'); assert.deepEqual(await ask(db, {rpc: chain()}), {tx: TX, version: 'v1'});
  assert.equal(raw.prepare('SELECT tx FROM x402_claims').get().tx, TX, 'spent: it can\'t buy anything else now'); assert.equal((await claimFor(db, payload(), header(), '/other')).ok, false); assert.deepEqual(await ask(db), {tx: TX, version: 'v1'}, 'from here on without the chain');
});
test('never for anyone else: another secret, no secret, another report, a payment noted after it was public, one that paid someone else', async t => {
  const {db} = fresh(t), c = await claimFor(db, payload(), header(), PATH); await noteTry(db, T, PATH, 'v1', NOW); await c.settled(TX);
  assert.equal(await ask(db, {t: tryOf(header(), 'cd'.repeat(32))}), null, 'everything else in a payment can be read off the chain'); assert.equal(await ask(db, {t: null}), null); assert.equal(await ask(db, {path: PATH + 'x'}), null); assert.equal(await ask(db, {now: NOW + 3 * 86_400_000}), null, 'two days');
  await noteTry(db, tryOf(header(), 'cd'.repeat(32)), PATH, 'v9', NOW + 1); assert.deepEqual(await ask(db), {tx: TX, version: 'v1'}, 'nor change what it bought'); assert.equal(await ask(db, {t: tryOf(header(), 'cd'.repeat(32))}), null, 'the first secret stands');
  const b = fresh(t); await noteTry(b.db, T, PATH, 'v1', NOW);   // noted, never claimed here: only the chain can say
  for (const [o, why] of [[{at: NOW / 1000 - 3600}, 'taken an hour before it was sent here'], [{to: EVIL}, 'paid someone else'], [{value: 49999n}, 'another amount'], [{token: EVIL}, 'a fake USDG'], [{status: '0x0'}, 'it failed'], [{logs: 2}, 'two of them'], [{used: false}, 'never taken']]) assert.equal(await ask(b.db, {rpc: chain(o)}), null, why);
  assert.equal(await ask(b.db, {rpc: async () => { throw Error('down'); }}), null, 'a failed read is never a yes'); assert.equal(await ask(b.db, {payTo: EVIL, rpc: chain()}), null);
  const d = fresh(t); await claimFor(d.db, payload(), header(), '/x402/other').then(x => x.settled(TX)); await noteTry(d.db, T, PATH, 'v1', NOW); assert.equal(await ask(d.db, {rpc: chain()}), null, 'it bought something else');
  assert.equal(await paidAgain(null, T, PATH, {payTo: PAYEE, rpc: none}), null); const e = new DatabaseSync(':memory:'); assert.equal(await paidAgain(d1(e), T, PATH, {payTo: PAYEE, rpc: none}), null, 'no table yet');
});
test('noting it never stops a payment, and the route asks in the right order', async () => {
  await noteTry({prepare() { throw Error('d1'); }}, T, PATH, 'v1'); await noteTry(null, T, PATH, 'v1'); await noteTry({}, null, PATH, 'v1');
  const w = fs.readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'), d = fs.readFileSync(new URL('./datanets.mjs', import.meta.url), 'utf8'); assert.match(w, /paidFor: async \(\{payTo\}\) => \{ const a = await paidAgain\(env\.QDB, retry, at/); assert.match(w, /x402Charge\(req, url, \{micro, payTo, description, robinhoodOnly: true\}, \{\}, \(\) => noteTry\(env\.QDB, retry, at, version\)\)/, 'noted only as the charge\'s work, after the payment is verified'); assert.ok(d.indexOf('await paidFor({payTo})') < d.indexOf('await charge({micro') && d.indexOf('await paidFor({payTo})') > 0, 'asked before any charge');
  assert.match(w, /if \(work\) \{ try \{ result = await work\(claim/, 'the work runs after verify and the claim, before settle');
});

// review-2's P2 (7:20 PM ET): one payment, one version of an hourly report; never the next one.
test('the version it bought, again and again while it is kept; never a later one, and never after it is gone', async t => {
  const {publishNet, parsePublish, publishMessage, pushSnapshot, paidRead, ensureTables, PUSH_SQL} = await import('./datanets.mjs');
  const {raw, db: plain} = fresh(t), db = {...plain, prepare: sql => { const q = plain.prepare(sql); return {...q, bind: (...a) => ({...q.bind(...a), all: async () => ({results: raw.prepare(sql).all(...a)})}), all: async () => ({results: raw.prepare(sql).all()}), first: async () => raw.prepare(sql).get() ?? null}; }, batch: async l => { for (const x of l) await x.run(); }};
  await ensureTables(db); await db.prepare(PUSH_SQL).run();
  raw.prepare("INSERT INTO njc_datanets(id,cat,kind,source,commit_sha,title,about,micro,holder_micro,holders_only,holder,fingerprint,signature,signed_at,pulled,updated) VALUES ('crowd-589',589,'push','upload','v1','Crowd','x',50000,50000,0,'h','f','s',1,0,1)").run();
  const {createHash} = await import('node:crypto'), put = (v, at) => { const b = Buffer.from(JSON.stringify({report: v})), sha = createHash('sha256').update(b).digest('hex'); raw.prepare('INSERT OR REPLACE INTO njc_datanet_files VALUES (?,?,?,?,?,?)').run('crowd-589', v, 'd.json', b.length, sha, b); raw.prepare("INSERT OR REPLACE INTO njc_datanet_manifests VALUES (?,?,?,'clean',1,NULL,?)").run('crowd-589', v, JSON.stringify([{path: 'd.json', size: b.length, sha256: sha}]), at); raw.prepare("UPDATE njc_datanets SET commit_sha=? WHERE id='crowd-589'").run(v); };
  put('v1', 100); let paidV = null, charges = 0; const read = (before = null) => paidRead({db, id: 'crowd-589', path: 'd.json', paying: true, holderOf: async () => null, paidFor: async () => before, charge: async x => { charges++; paidV = x.version; return {st: {payer: A, transaction: TX}, network: 'robinhood', paidTo: PAYEE}; }});
  const first = await read(); assert.equal(first.status, 200, JSON.stringify(first)); assert.equal(JSON.parse(first.body.content).report, paidV); const before = {tx: TX, payer: A, version: paidV}, gaveFirst = first.body.content;
  for (let h = 2; h <= 30; h++) { put('v' + h, 100 + h); const r = await read(before); assert.equal(r.status, 200); assert.equal(r.body.content, gaveFirst, 'hour ' + h); assert.equal(r.body.receipt.tx, TX); }
  assert.equal(charges, 1); assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM njc_datanet_reads').get().n, 1, 'one sale');
  raw.prepare('DELETE FROM njc_datanet_manifests WHERE commit_sha=?').run(paidV); const gone = await read(before); assert.equal(gone.status, 410); assert.ok(!gone.body); put('v31', 200); raw.prepare("INSERT OR REPLACE INTO njc_datanet_manifests SELECT net, ?, files, 'blocked', 1, 'x', at FROM njc_datanet_manifests WHERE commit_sha='v31'").run(paidV); assert.equal((await read(before)).status, 410, 'one taken down since is never handed over'); assert.equal(charges, 1, 'and never charged for');
  assert.equal((await read()).status, 200); assert.equal(charges, 2, 'a new payment buys the new one');
});
test('an attempt that didn\'t settle sold nothing: the version is the one last tried with the same secret', async t => {
  const {db} = fresh(t); await noteTry(db, T, PATH, 'v1', NOW); await noteTry(db, T, PATH, 'v2', NOW + 1); await noteTry(db, T, '/other', 'v3', NOW + 2); await noteTry(db, tryOf(header(), 'cd'.repeat(32)), PATH, 'v4', NOW + 3); await noteTry(db, T, PATH, null, NOW + 4);
  const c = await claimFor(db, payload(), header(), PATH); await c.settled(TX); assert.deepEqual(await ask(db), {tx: TX, version: 'v2'});
});

test('a version that was sold is kept two days, past the usual three; the rest still go', async t => {
  const {soldVersions} = await import('./paid-again.mjs'), {db, raw} = fresh(t), all = {...db, prepare: sql => ({...db.prepare(sql), bind: (...a) => ({...db.prepare(sql).bind(...a), all: async () => ({results: raw.prepare(sql).all(...a)})})})};
  assert.deepEqual(await soldVersions(all, 'crowd-589', NOW), [], 'no table yet');
  const n = i => tryOf(header({nonce: '0x' + String(i).padStart(64, '0')}), KEY), P = '/x402/datanet/crowd-589?path=d.json'; await noteTry(all, n(1), P, 'v1', NOW); await noteTry(all, n(2), P, 'v2', NOW + 5); await noteTry(all, n(3), P, 'v2', NOW + 9); await noteTry(all, n(4), '/x402/datanet/crowd-5890?path=d.json', 'other', NOW); await noteTry(all, n(5), P, 'old', NOW - 3 * 86_400_000);
  assert.deepEqual(await soldVersions(all, 'crowd-589', NOW + 60_000), ['v2', 'v1']); assert.deepEqual(await soldVersions(all, 'crowd-589', NOW + 3 * 86_400_000), []); for (const bad of ['%', "x' OR '1'='1", '', null, 'a_b']) assert.deepEqual(await soldVersions(all, bad, NOW), []);
  const d = fs.readFileSync(new URL('./datanets.mjs', import.meta.url), 'utf8'), k = d.indexOf('for (const v of await soldVersions(db, row.id'); assert.ok(k > d.indexOf('const keep = ((await') && k < d.indexOf('DELETE FROM ${t} WHERE net=? AND commit_sha NOT IN'), 'before anything is cleared');
});
