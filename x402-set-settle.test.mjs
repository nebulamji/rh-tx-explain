// /x402/set settles before it plays (review 2026-11-28 #6, tg-4d): a sold set spends the SELLER's Orbio balance, so the
// buyer's payment must land before the set runs. Before this fix the set ran first and settled after, so a buyer whose
// authorization expired (or whose USDG moved) during the play got the set for nothing. Now:
// - settlement fails  -> no Orbio call at all, 402, nothing played;
// - settled, set ok   -> 200 with the payment tx, Orbio called only after the settle;
// - settled, set fails-> the buyer paid, so the answer carries a one-time credit that replays the same set free (no new
//                        payment), single use, bound to the cat/set/arguments it was bought for.
// Synthetic chain, facilitator and Orbio.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';

const word = n => BigInt(n).toString(16).padStart(64, '0'), HOLDER = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const BUYER = '0x' + 'b'.repeat(40);
const log = []; let settleOk = false, orbioFails = false;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (/\/verify$/.test(url)) { log.push('verify'); return Response.json({isValid: true, payer: BUYER}); }
  if (/\/settle$/.test(url)) { log.push('settle'); return Response.json(settleOk ? {success: true, transaction: '0x' + 'd'.repeat(64), payer: BUYER, network: 'robinhood'} : {success: false, errorReason: 'authorization expired'}); }
  if (/orbio\.so/.test(url)) {
    log.push('orbio');
    if (orbioFails) return new Response(JSON.stringify({error: {message: 'upstream down'}}), {status: 503});
    if (/models/.test(url)) return Response.json({data: [{id: 'anthropic/claude-haiku-5.5', pricing: {prompt: '0.000001', completion: '0.000005'}}]});
    return Response.json({id: 'x', choices: [{message: {content: 'A finished research note.'}}], usage: {prompt_tokens: 10, completion_tokens: 10, cost: 0.001}, result: {ok: true}, cost: 0.001});
  }
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)}
    : x.method === 'eth_getCode' ? '0x' : x.method !== 'eth_call' ? null
    : /^0x(6352211e|246a0021)/.test(x.params[0].data) ? '0x' + word(0).slice(0, 24) + HOLDER
    : x.params[0].data.startsWith('0x957b389a') ? '0x' + word(3)
    : '0x' + '0'.repeat(24) + HOLDER + '1'.repeat(64) + word(1) + word(1)});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const {OFFERS_SQL, CLAIMS_SQL} = await import('./orbio-sets.mjs');
const {GRANTS_SQL, seal} = await import('./orbio.mjs');
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }, first: async () => db.prepare(sql).get() ?? null, all: async () => ({results: db.prepare(sql).all()})}; }};
}
const sqlite = new DatabaseSync(':memory:');
const KEY = Buffer.alloc(32, 7).toString('base64');
const env = {QDB: d1(sqlite), ORBIO_CLIENT_ID: 'orbio_app_test', ORBIO_CLIENT_SECRET: 'shh', ORBIO_TOKEN_KEY: KEY, ORBIO_RUNTIME_SECRET: 'runtime-secret'};
const origin = 'https://fixture.example';
const now = () => Math.floor(Date.now() / 1000);
let nonce = 0; // each payment its own authorization (the payment ledger refuses a reused one)
const pay = () => btoa(JSON.stringify({x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature: '0x' + 'ab'.repeat(65),
  authorization: {from: BUYER, to: '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e', value: '500000', validAfter: '0', validBefore: String(now() + 600), nonce: '0x' + (++nonce).toString(16).padStart(64, '0')}}}));
const buy = (headers = {}, q = 'question=q') => worker.fetch(new Request(origin + '/x402/set?cat=7&set=research&' + q, {headers}), env, {});

test('setup: an offer and a live Orbio connection for Cat #7', async () => {
  const text = await (await worker.fetch(new Request(origin + '/cat/7/sets/offer?set=research&price=0.50'), env, {})).json();
  const fp = /urn:njc:control:(0x[0-9a-f]{64})/.exec(text.sign)[1];
  sqlite.exec(OFFERS_SQL); sqlite.exec(CLAIMS_SQL); sqlite.exec(GRANTS_SQL);
  sqlite.prepare("INSERT INTO njc_orbio_offers(cat,name,holder,fingerprint,epoch,price,at) VALUES (7,'research',?,?,'3',500000,?)").run('0x' + HOLDER, fp, now());
  sqlite.prepare("INSERT INTO njc_orbio_grants(cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at) VALUES (7,?,?,'3',NULL,'x',?,?,0,?)")
    .run('0x' + HOLDER, fp, await seal({access: 'tok', refresh: 'ref'}, KEY), now() + 3600, now());
  const r = await buy();
  assert.equal(r.status, 402);
});

test('settlement fails: nothing is played on the seller\'s Orbio balance', async () => {
  log.length = 0; settleOk = false; orbioFails = false;
  const r = await buy({'x-payment': pay()});
  assert.notEqual(r.status, 200);
  assert.ok(log.includes('settle'), 'settlement was attempted: ' + log.join(','));
  assert.equal(log.filter(x => x === 'orbio').length, 0, 'no Orbio call before a settled payment: ' + log.join(','));
});

test('settled, then played: Orbio only after the settle, and the payment is on the answer', async () => {
  log.length = 0; settleOk = true; orbioFails = false;
  const r = await buy({'x-payment': pay()});
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j).slice(0, 300));
  assert.equal(j.payment.tx, '0x' + 'd'.repeat(64));
  const s = log.indexOf('settle'), o = log.indexOf('orbio');
  assert.ok(s >= 0 && o > s, 'settle before the first Orbio call: ' + log.join(','));
});

test('settled, but the set fails: a one-time credit replays it free, for that set only', async () => {
  log.length = 0; settleOk = true; orbioFails = true;
  const r = await buy({'x-payment': pay()});
  const j = await r.json();
  assert.notEqual(r.status, 200);
  assert.equal(j.paid, true); assert.match(j.credit?.id || '', /^[0-9a-f]{32}$/); assert.match(j.error, /credit/i);
  assert.equal(r.headers.get('access-control-allow-origin'), '*', 'a browser buyer can read its credit');
  // another set or other arguments: refused
  const other = await buy({'x-set-credit': j.credit.id}, 'question=something+else');
  assert.equal(other.status, 409);
  // the same set: played free, no new payment, no settle
  log.length = 0; orbioFails = false;
  const again = await buy({'x-set-credit': j.credit.id});
  const k = await again.json();
  assert.equal(again.status, 200, JSON.stringify(k).slice(0, 300)); assert.equal(k.payment.paidWith, 'credit');
  assert.equal(again.headers.get('access-control-allow-origin'), '*', 'and its replay');
  assert.ok(!log.includes('verify') && !log.includes('settle'));
  // single use
  const twice = await buy({'x-set-credit': j.credit.id});
  assert.equal(twice.status, 409);
});

// Codex #253: a credit outlives a withdrawn offer, and replays only while the Cat is held under the sale's control.
test('credits: a withdrawn offer doesn\'t void a paid credit; a sale of the Cat does', async () => {
  log.length = 0; settleOk = true; orbioFails = true;
  const j = await (await buy({'x-payment': pay()})).json();
  assert.match(j.credit?.id || '', /^[0-9a-f]{32}$/);
  sqlite.exec("DELETE FROM njc_orbio_offers WHERE cat=7");
  orbioFails = false;
  const again = await buy({'x-set-credit': j.credit.id});
  assert.equal(again.status, 200, 'replayed without a live offer');
  // the next credit, then the Cat changes hands: the row's seller no longer matches
  const text = await (await worker.fetch(new Request(origin + '/cat/7/sets/offer?set=research&price=0.50'), env, {})).json();
  const fp = /urn:njc:control:(0x[0-9a-f]{64})/.exec(text.sign)[1];
  sqlite.prepare("INSERT INTO njc_orbio_offers(cat,name,holder,fingerprint,epoch,price,at) VALUES (7,'research',?,?,'3',500000,?)").run('0x' + HOLDER, fp, now());
  orbioFails = true;
  const k = await (await buy({'x-payment': pay()})).json();
  sqlite.prepare("UPDATE njc_set_credits SET epoch='2' WHERE id=?").run(k.credit.id); // as if the sale was made under an earlier ownership
  orbioFails = false; log.length = 0;
  const sold = await buy({'x-set-credit': k.credit.id});
  assert.equal(sold.status, 409); assert.match((await sold.json()).error, /changed hands/);
  assert.equal(log.filter(x => x === 'orbio').length, 0, 'nothing played on the new holder\'s balance');
});
