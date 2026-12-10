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
  const {db} = fresh(t), c = await claimFor(db, payload(), header(), PATH); assert.ok(c.ok); await noteTry(db, T, PATH, NOW); assert.equal(await ask(db, {rpc: async () => []}), null, 'not settled yet: no report'); await c.settled(TX);
  assert.deepEqual(await ask(db), {tx: TX}); assert.deepEqual(await ask(db), {tx: TX}, 'and again');
});
test('handed over again: the chain took it but the settlement\'s answer never came back', async t => {
  const {db, raw} = fresh(t), c = await claimFor(db, payload(), header(), PATH); await noteTry(db, T, PATH, NOW); await c.release();
  assert.equal(await ask(db, {rpc: chain({used: false})}), null, 'not taken: no report'); assert.deepEqual(await ask(db, {rpc: chain()}), {tx: TX});
  assert.equal(raw.prepare('SELECT tx FROM x402_claims').get().tx, TX, 'spent: it can\'t buy anything else now'); assert.equal((await claimFor(db, payload(), header(), '/other')).ok, false); assert.deepEqual(await ask(db), {tx: TX}, 'from here on without the chain');
});
test('never for anyone else: another secret, no secret, another report, a payment noted after it was public, one that paid someone else', async t => {
  const {db} = fresh(t), c = await claimFor(db, payload(), header(), PATH); await noteTry(db, T, PATH, NOW); await c.settled(TX);
  assert.equal(await ask(db, {t: tryOf(header(), 'cd'.repeat(32))}), null, 'everything else in a payment can be read off the chain'); assert.equal(await ask(db, {t: null}), null); assert.equal(await ask(db, {path: PATH + 'x'}), null); assert.equal(await ask(db, {now: NOW + 3 * 86_400_000}), null, 'two days');
  await noteTry(db, tryOf(header(), 'cd'.repeat(32)), PATH, NOW + 1); assert.equal(await ask(db, {t: tryOf(header(), 'cd'.repeat(32))}), null, 'the first secret stands');
  const b = fresh(t); await noteTry(b.db, T, PATH, NOW);   // noted, never claimed here: only the chain can say
  for (const [o, why] of [[{at: NOW / 1000 - 3600}, 'taken an hour before it was sent here'], [{to: EVIL}, 'paid someone else'], [{value: 49999n}, 'another amount'], [{token: EVIL}, 'a fake USDG'], [{status: '0x0'}, 'it failed'], [{logs: 2}, 'two of them'], [{used: false}, 'never taken']]) assert.equal(await ask(b.db, {rpc: chain(o)}), null, why);
  assert.equal(await ask(b.db, {rpc: async () => { throw Error('down'); }}), null, 'a failed read is never a yes'); assert.equal(await ask(b.db, {payTo: EVIL, rpc: chain()}), null);
  const d = fresh(t); await claimFor(d.db, payload(), header(), '/x402/other').then(x => x.settled(TX)); await noteTry(d.db, T, PATH, NOW); assert.equal(await ask(d.db, {rpc: chain()}), null, 'it bought something else');
  assert.equal(await paidAgain(null, T, PATH, {payTo: PAYEE, rpc: none}), null); const e = new DatabaseSync(':memory:'); assert.equal(await paidAgain(d1(e), T, PATH, {payTo: PAYEE, rpc: none}), null, 'no table yet');
});
test('noting it never stops a payment, and the route asks in the right order', async () => {
  await noteTry({prepare() { throw Error('d1'); }}, T, PATH); await noteTry(null, T, PATH); await noteTry({}, null, PATH);
  const w = fs.readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'), i = w.indexOf('const again = await paidAgain('), j = w.indexOf("() => noteTry(env.QDB, t, path)"); assert.ok(i > 0 && j > i, 'asked before any charge; noted only as the charge\'s work, after the payment is verified');
  assert.match(w, /if \(work\) \{ try \{ result = await work\(claim/, 'the work runs after verify and the claim, before settle');
});
