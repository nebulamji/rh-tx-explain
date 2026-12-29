// P0 reliability 12-27 (tg/drafts/build-tickets/P0-reliability.md section 2): poison-check, send-check and full-check are held.
// Held, each answers "temporarily unavailable" before any payment request or signature on every surface: the /x402 route, the
// MCP tool (list and call, with or without a payment in _meta), Raeto, the buy page, A2A and the discovery documents.
// halt-check stays on sale and still settles. A payment claimed before the hold still collects its answer.
// Synthetic chain and settlement only: no real signature, customer, funds or network call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import {QUEUE_SQL} from './settle-queue.mjs';
import worker, {PAID_TOOLS} from './worker.mjs';
import {isHeld, heldRoutes, HOLD_VARS, RELEASE_ALL, setHoldEnv} from './check-hold.mjs';

const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', HOUSE = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', TX = '0x' + '44'.repeat(32), O = 'https://hold.example';
const account = key(731), payer = addressOf(account), word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const HELD = {'poison-check': 'address=' + payer, 'send-check': `from=${payer}&to=0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e`, 'full-check': 'address=' + payer};
const TOOL = {'poison-check': 'poison_check', 'send-check': 'send_check', 'full-check': 'full_check'};
function proof(n, amount = '900000') {
  const accepted = {network: 'eip155:4663', scheme: 'exact', amount, payTo: CITY, asset: USDG};
  const authorization = {from: payer, to: CITY, value: amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240), nonce: word(n)};
  return {x402Version: 2, accepted, payload: {authorization, signature: signAuth(account, authorization)}};
}
// The chain and the facilitators, counted. Every eth_call answers a funded payer, an unused nonce and the house holding Cat #1.
function stub(t) {
  const seen = {rpc: 0, verify: 0, settle: 0, other: 0};
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const u = String(input?.url || input);
    if (u.endsWith('/verify')) { seen.verify++; return Response.json({isValid: true, payer}); }
    if (u.endsWith('/settle')) { seen.settle++; return Response.json({success: true, transaction: TX, payer}); }
    if (u.includes('nyse.com')) { seen.other++; return Response.json({results: {tradeHalts: []}}); }
    if (u.includes('nasdaqtrader.com')) { seen.other++; return new Response('<rss><channel></channel></rss>'); }
    if (u.includes('harmonicagent')) { seen.other++; return Response.json({rows: []}); }
    let body = null; try { body = JSON.parse(init.body); } catch {}
    if (!Array.isArray(body)) { seen.other++; return new Response('{}', {status: 404}); }
    seen.rpc++;
    return Response.json(body.map(({id, method, params}) => {
      let result;
      if (method === 'eth_getBlockByNumber') result = {number: '0x100', hash: word(99), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
      else if (method === 'eth_chainId') result = '0x1237';
      else if (method === 'eth_getCode') result = '0x';
      else if (method === 'eth_blockNumber') result = '0x100';
      else if (method === 'eth_getLogs') result = [];
      else if (method === 'eth_call') { const s = params[0].data.slice(0, 10); result = s === '0xe94a0102' ? word(0) : s === '0x70a08231' ? word(5000000) : s === '0x18160ddd' ? '0x' : '0x' + '0'.repeat(24) + HOUSE; }
      else result = '0x1';
      return {jsonrpc: '2.0', id, result};
    }));
  });
  return seen;
}
const store = () => { const sqlite = new DatabaseSync(':memory:'); sqlite.exec(QUEUE_SQL); return {sqlite, QDB: d1(sqlite)}; };
const count = (sqlite, table) => sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table) ? sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n : 0;
const mcp = (env, params, path = '/mcp') => worker.fetch(new Request(O + path, {method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({jsonrpc: '2.0', id: 1, ...params})}), env, {waitUntil() {}}).then(r => r.json());

test('the switch: every check held by default, each released only by its own HOLD_ var reading exactly "off"', () => {
  assert.deepEqual(heldRoutes({}), ['poison-check', 'send-check', 'full-check']);
  assert.deepEqual(heldRoutes(null), ['poison-check', 'send-check', 'full-check']);
  for (const [route, v] of Object.entries(HOLD_VARS)) {
    assert.equal(isHeld(route, {[v]: 'off'}), false, route);
    for (const other of Object.keys(HOLD_VARS).filter(r => r !== route)) assert.equal(isHeld(other, {[v]: 'off'}), true, `${v} releases only ${route}`);
    for (const almost of ['OFF', 'Off', ' off', 'false', '0', 'on', '']) assert.equal(isHeld(route, {[v]: almost}), true, `${v}=${JSON.stringify(almost)} stays held`);
  }
  for (const route of ['halt-check', 'ledger', 'money-trail', 'income-read']) assert.equal(isHeld(route, {}), false, route + ' is never held here');
  assert.deepEqual(heldRoutes(RELEASE_ALL), []);
});

test('HTTP: each held check answers 503 before any offer, read, verify, claim or settlement, whatever the request carries', async t => {
  const seen = stub(t), {sqlite, QDB} = store(), env = {CITY_WALLET: CITY, QDB};
  let n = 1;
  for (const [route, q] of Object.entries(HELD)) {
    const variants = [['no headers', {}], ['bare route', null], ['a signed v2 payment', {'payment-signature': btoa(JSON.stringify(proof(n++)))}],
      ['a signed x-payment', {'x-payment': btoa(JSON.stringify(proof(n++)))}], ['a holder key', {'x-jazz-holder': payer + '.1.0x' + 'ab'.repeat(65)}],
      ['an any-coin quote ask', {'x-pay-token': 'robinhood:0x1f243c6638a6becd787f326b240227687a3835bc'}]];
    for (const [what, headers] of variants) {
      const res = await worker.fetch(new Request(`${O}/x402/${route}` + (headers === null ? '' : '?' + q), {headers: headers || {}}), env, {waitUntil() {}});
      assert.equal(res.status, 503, `${route} with ${what}`);
      assert.equal(res.headers.get('retry-after'), '3600'); assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('payment-required'), null, `${route} with ${what}: no offer`);
      assert.equal(res.headers.get('payment-response'), null);
      const j = await res.json();
      assert.equal(j.held, true); assert.equal(j.check, route); assert.equal(j.error, 'temporarily unavailable'); assert.equal(j.paid, false);
      assert.equal(j.accepts, undefined); assert.equal(j.alternatives, undefined);
      assert.match(j.reason, /temporarily unavailable.*no payment is asked and nothing is charged/i);
      if (headers?.['payment-signature'] || headers?.['x-payment']) assert.match(j.note, /This request charged nothing: the payment it carried was not verified, claimed or settled/);
    }
  }
  assert.deepEqual(seen, {rpc: 0, verify: 0, settle: 0, other: 0}, 'a held check touches no chain, facilitator or feed');
  assert.equal(count(sqlite, 'x402_claims'), 0); assert.equal(count(sqlite, 'njc_settle_queue'), 0);
});

// Review 12-28 P1: any X-PAYMENT-TX header used to pass the hold (an unpaid GET got the full offer; a signed payment plus the
// junk header was claimed and queued). Now no header passes: no 402, no quote, no claim, no queue row.
test('review P1: X-PAYMENT-TX and X-PAY-TOKEN never pass a held check, alone or with a signed payment', async t => {
  const seen = stub(t), {sqlite, QDB} = store(), env = {CITY_WALLET: CITY, QDB};
  const tx = 'robinhood:0x' + 'ab'.repeat(32);
  let n = 800;
  for (const [route, q] of Object.entries(HELD)) {
    for (const [what, headers] of [['junk x-payment-tx', {'x-payment-tx': 'x'}], ['a tx-shaped x-payment-tx and sig', {'x-payment-tx': tx, 'x-payment-sig': '0x' + 'cd'.repeat(65)}],
      ['a signed v2 payment + junk x-payment-tx', {'payment-signature': btoa(JSON.stringify(proof(n++))), 'x-payment-tx': 'x'}],
      ['a signed x-payment + junk x-payment-tx', {'x-payment': btoa(JSON.stringify(proof(n++))), 'x-payment-tx': 'x'}],
      ['x-pay-token + junk x-payment-tx', {'x-pay-token': 'robinhood:0x1f243c6638a6becd787f326b240227687a3835bc', 'x-payment-tx': 'x'}],
      ['x-pay-token + a quote', {'x-pay-token': 'robinhood:0x1f243c6638a6becd787f326b240227687a3835bc', 'x-payment-tx': tx, 'x-payment-quote': 'q', 'x-payment-sig': '0x' + 'cd'.repeat(65)}]]) {
      const res = await worker.fetch(new Request(`${O}/x402/${route}?${q}`, {headers}), env, {waitUntil() {}});
      assert.equal(res.status, 503, `${route} with ${what}`); assert.equal(res.headers.get('payment-required'), null, `${route} with ${what}: no offer`);
      const j = await res.json(); assert.equal(j.held, true, `${route} with ${what}`); assert.equal(j.alternatives, undefined); assert.equal(j.accepts, undefined);
    }
  }
  assert.deepEqual(seen, {rpc: 0, verify: 0, settle: 0, other: 0}, 'no chain read, verify, settle or price feed');
  assert.equal(count(sqlite, 'x402_claims'), 0); assert.equal(count(sqlite, 'njc_settle_queue'), 0); assert.equal(count(sqlite, 'token_payments'), 0);
  // over MCP the same: a payment in _meta never gets past the hold
  const m = (await mcp(env, {method: 'tools/call', params: {name: 'poison_check', arguments: {address: payer}, _meta: {'x402/payment': proof(n++)}}})).result;
  assert.equal(m.structuredContent.held, true); assert.equal(count(sqlite, 'njc_settle_queue'), 0);
  // halt-check is not held: the same junk header doesn't stop its offer
  const halt = await worker.fetch(new Request(O + '/x402/halt-check?symbol=AAPL', {headers: {'x-payment-tx': 'x'}}), env, {waitUntil() {}});
  assert.notEqual((await halt.clone().json().catch(() => ({}))).held, true); assert.notEqual(halt.status, 503);
  const haltOffer = await worker.fetch(new Request(O + '/x402/halt-check?symbol=AAPL'), env, {waitUntil() {}});
  assert.equal(haltOffer.status, 402); assert.ok(haltOffer.headers.get('payment-required'));
});

test('halt-check stays on sale: its 402 still comes, and a signed City payment settles in the stubbed path', async t => {
  const seen = stub(t), {sqlite, QDB} = store(), env = {CITY_WALLET: CITY, QDB};
  // the box's settler, inside SQLite: it settles a queued row whose open claim has the exact terms
  sqlite.exec(`CREATE TRIGGER confirmed AFTER INSERT ON njc_settle_queue WHEN EXISTS (
    SELECT 1 FROM x402_claims WHERE id='robinhood:'||NEW.payer||':'||NEW.nonce AND pay_to=NEW.pay_to AND value=NEW.value AND tx IS NULL)
    BEGIN UPDATE njc_settle_queue SET status='settled', tx='${TX}' WHERE id=NEW.id; END`);
  const url = O + '/x402/halt-check?symbol=AAPL';
  const offer = await worker.fetch(new Request(url), env, {waitUntil() {}});
  assert.equal(offer.status, 402);
  const v2 = JSON.parse(atob(offer.headers.get('payment-required'))), rh = v2.accepts.find(a => a.network === 'eip155:4663');
  assert.equal(rh.amount, '250000'); assert.equal(rh.payTo, CITY);
  const p = proof(500, '250000'); p.accepted = rh;
  const paid = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(p))}}), env, {waitUntil() {}});
  const j = await paid.json();
  assert.equal(paid.status, 200, JSON.stringify(j).slice(0, 300));
  assert.equal(j.symbol, 'AAPL'); assert.equal(j.payment.tx, TX);
  assert.equal(JSON.parse(atob(paid.headers.get('payment-response'))).transaction, TX);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM njc_settle_queue WHERE status='settled' AND source_id='/x402/halt-check'").get().n, 1);
  assert.equal(seen.settle, 0, 'the City check settles through the queue, not a facilitator');
});

test('MCP: held tools say temporarily unavailable in the list; a call answers it without building a payment, paid in _meta or not', async t => {
  const seen = stub(t), {sqlite, QDB} = store(), env = {CITY_WALLET: CITY, QDB};
  const list = (await mcp(env, {method: 'tools/list'}, '/mcp?full=1')).result.tools;
  for (const name of Object.values(TOOL)) {
    const tool = list.find(x => x.name === name);
    assert.ok(tool, name + ' still listed by name'); assert.match(tool.description, /^Temporarily unavailable: /, name);
    assert.doesNotMatch(tool.description, /USDG over x402|0\.90|2\.70/, name + ' names no price');
  }
  assert.doesNotMatch(list.find(x => x.name === 'halt_check').description, /Temporarily unavailable/);
  assert.match(list.find(x => x.name === 'halt_check').description, /^Paid, 0\.25 USDG on Robinhood Chain, or 0\.25 USDC on Base or Solana, over x402:/);
  const everyday = (await mcp(env, {method: 'tools/list'})).result.tools;
  assert.match(everyday.find(x => x.name === 'send_check').description, /^Temporarily unavailable: .*free contract-evidence form/);
  let n = 600;
  for (const [route, q] of Object.entries(HELD)) {
    const args = Object.fromEntries(new URLSearchParams(q));
    for (const [what, params] of [['plain', {name: TOOL[route], arguments: args}], ['run_tool', {name: 'run_tool', arguments: {name: TOOL[route], arguments: args}}],
      ['a payment in _meta', {name: TOOL[route], arguments: args, _meta: {'x402/payment': proof(n++)}}]]) {
      const r = (await mcp(env, {method: 'tools/call', params})).result;
      assert.equal(r.isError, true, `${route} ${what}`); assert.equal(r.structuredContent.held, true, `${route} ${what}`);
      assert.equal(r.structuredContent.x402Version, undefined); assert.equal(r.structuredContent.accepts, undefined);
      assert.equal(r._meta?.['x402/payment-required'], undefined, `${route} ${what}: no challenge`);
      assert.equal(r._meta?.['x402/payment-response'], undefined);
      assert.doesNotMatch(JSON.stringify(r), /"accepts"|payTo|maxAmountRequired/, `${route} ${what}: nothing to sign`);
    }
  }
  assert.deepEqual(seen, {rpc: 0, verify: 0, settle: 0, other: 0});
  assert.equal(count(sqlite, 'x402_claims'), 0); assert.equal(count(sqlite, 'njc_settle_queue'), 0);
  // released, the same call is a payment challenge again
  const back = (await mcp({...env, HOLD_POISON_CHECK: 'off'}, {method: 'tools/call', params: {name: 'poison_check', arguments: {address: payer}}})).result;
  assert.equal(back.isError, true); assert.equal(back.structuredContent.x402Version, 2); assert.ok(back.structuredContent.accepts.length);
});

test('a payment claimed and queued before the hold still collects its answer once held; nothing new is verified or settled', async t => {
  const seen = stub(t), {sqlite, QDB} = store(), url = `${O}/x402/poison-check?address=${payer}`;
  const p = proof(700);
  const first = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(p))}}), {...RELEASE_ALL, CITY_WALLET: CITY, QDB}, {waitUntil() {}});
  const a = await first.json();
  assert.equal(first.status, 200, JSON.stringify(a).slice(0, 300)); assert.equal(a.payment.settlement, 'pending');
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM njc_settle_queue WHERE status='queued'").get().n, 1);
  const before = {...seen};
  const again = await worker.fetch(new Request(url, {headers: {'payment-signature': btoa(JSON.stringify(p))}}), {CITY_WALLET: CITY, QDB}, {waitUntil() {}});
  const b = await again.json();
  assert.equal(again.status, 200); assert.equal(b.verdict, a.verdict); assert.equal(b.payment.settlement, 'pending');
  assert.equal(seen.verify, before.verify); assert.equal(seen.settle, before.settle);
  assert.equal(count(sqlite, 'njc_settle_queue'), 1, 'no second settlement row');
  // over MCP too
  const m = (await mcp({CITY_WALLET: CITY, QDB}, {method: 'tools/call', params: {name: 'poison_check', arguments: {address: payer}, _meta: {'x402/payment': p}}})).result;
  assert.notEqual(m.isError, true, JSON.stringify(m).slice(0, 300)); assert.equal(m.structuredContent.verdict, a.verdict);
  // a new request can't reach that path (review 12-28): a fresh payment, with or without a token header, gets the held answer,
  // and no claim or queue row is written for it; only the row queued before the hold answers
  const claims = count(sqlite, 'x402_claims'), verifies = seen.verify;
  for (const headers of [{'payment-signature': btoa(JSON.stringify(proof(701)))}, {'payment-signature': btoa(JSON.stringify(proof(702))), 'x-payment-tx': 'x'},
    {'x-payment': btoa(JSON.stringify(proof(703)))}]) {
    const fresh = await worker.fetch(new Request(url, {headers}), {CITY_WALLET: CITY, QDB}, {waitUntil() {}});
    assert.equal(fresh.status, 503); assert.equal((await fresh.json()).held, true);
  }
  assert.equal(count(sqlite, 'njc_settle_queue'), 1); assert.equal(count(sqlite, 'x402_claims'), claims); assert.equal(seen.verify, verifies);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM njc_settle_queue WHERE nonce IN (?, ?, ?)").get(word(701), word(702), word(703)).n, 0);
});

test('discovery and docs: held checks leave every list of things for sale and are named as temporarily unavailable', async t => {
  stub(t);
  const env = {CITY_WALLET: CITY}, ctx = {waitUntil() {}}, get = p => worker.fetch(new Request(O + p), env, ctx);
  const llms = await (await get('/llms.txt')).text();
  assert.match(llms, /Temporarily unavailable \(not on sale, no payment asked\): poison_check, send_check, full_check\./);
  for (const route of Object.keys(HELD)) assert.ok(!llms.includes(`${O}/x402/${route}?`), route + ' not linked as a paid read');
  assert.ok(llms.includes(`${O}/x402/halt-check?symbol={symbol}`));
  assert.match(llms, /send_check and poison_check are temporarily unavailable/);
  assert.doesNotMatch(llms, /charge for an unavailable-history verdict/);
  const api = await (await get('/openapi.json')).json();
  for (const route of Object.keys(HELD)) assert.equal(api.paths[`/x402/${route}`], undefined, route);
  assert.ok(api.paths['/x402/halt-check']); assert.deepEqual(api.info['x-held'].map(h => h.route).sort(), Object.keys(HELD).sort());
  const card = await (await get('/.well-known/agent-card.json')).json();
  assert.ok(!card.skills.some(s => Object.values(TOOL).includes(s.id))); assert.ok(card.skills.some(s => s.id === 'halt_check'));
  assert.equal(card.held.length, 3);
  const cat1 = await (await get('/agents/cat1.json')).json(), njc = await (await get('/agents/njc.json')).json();
  for (const c of [cat1, njc]) { assert.ok(!c.services.some(s => /poison-check|send-check|full-check/.test(s.endpoint)));
    assert.doesNotMatch(c.description, /full check|poison check/); assert.ok(c.services.some(s => /halt-check/.test(s.endpoint))); }
  const root = await (await get('/')).json(); assert.match(root.paid.price, /full check temporarily unavailable/);
  const brief = (await mcp(env, {method: 'initialize', params: {protocolVersion: '2025-06-18'}})).result.instructions;
  assert.match(brief, /payee safety check is temporarily unavailable/); assert.doesNotMatch(brief, /run the City’s payee safety check/);
  const a2a = await (await worker.fetch(new Request(O + '/a2a', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'message/send', params: {message: {role: 'user', kind: 'message', messageId: 'm', parts: [{kind: 'text', text: 'hello'}]}}})}), env, ctx)).json();
  const said = JSON.stringify(a2a); for (const route of Object.keys(HELD)) assert.ok(!said.includes(`/x402/${route}`), 'a2a ' + route); assert.ok(said.includes('/x402/halt-check'));
  // and every one of them lists the checks again once released
  const wk = await (await worker.fetch(new Request(O + '/.well-known/x402'), {...env, ...RELEASE_ALL}, ctx)).json();
  assert.equal(wk.resources.length, PAID_TOOLS.length); assert.deepEqual(wk.held, []);
  const llms2 = await (await worker.fetch(new Request(O + '/llms.txt'), {...env, ...RELEASE_ALL}, ctx)).text();
  assert.ok(llms2.includes(`${O}/x402/poison-check?address={address}`)); assert.doesNotMatch(llms2, /Temporarily unavailable \(not on sale/);
  setHoldEnv(null);
});
