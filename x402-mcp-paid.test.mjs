// The MCP in-band payment path end to end on the actual Worker, with a synthetic facilitator (as paid-success.test.mjs).
// The City path uses a test key, in-memory queue and synthetic receipt. All network calls are stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {key, addressOf, signAuth} from './mint-fixture.mjs';
import {QUEUE_SQL} from './settle-queue.mjs';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', A = addressOf(key(526)), TX = '0x' + '2'.repeat(64);
let verify = true, settled = 0, ownerChanged = false, flipAfterCalls = 0, ethCalls = 0, failAfterCalls = 0, changeDuringWork = false;
globalThis.fetch = async (input, init) => {
  const url = String(input), body = JSON.parse(init.body);
  if (url.endsWith('/verify')) return Response.json({isValid: verify, invalidReason: 'synthetic denial'});
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: A}); }
  assert(Array.isArray(body));
  // changeDuringWork: the holder changes while the read is out, 200 ms into its log search. The read starts beside paid()'s terms
  // (MiraiFi 12-27), so a flip at the search's start would land before paid() reads its terms.
  if (changeDuringWork && body.some(x => x.method === 'eth_getLogs')) { await new Promise(r => setTimeout(r, 200)); ownerChanged = true; }
  // The holder flips after the first chain read when a test asks for it: the MCP lookup sees house v2, paid() sees an outside holder.
  const owner = ownerChanged ? '3'.repeat(40) : 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
  if (body.some(x => x.method === 'eth_call' && x.params[0].data.startsWith('0x6352211e')) && flipAfterCalls && ++ethCalls >= flipAfterCalls) ownerChanged = true;
  if (body.some(x => x.method === 'eth_call') && failAfterCalls && ++ethCalls > failAfterCalls) return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'node down'}})));
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' && x.params[0].data.startsWith('0xe94a0102') ? '0x'+'0'.repeat(64) :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + owner : x.method === 'eth_getCode' ? '0x' :
    x.method === 'eth_blockNumber' ? '0x10' : x.method === 'eth_getLogs' ? [] : null})));
};
const sqlite = new DatabaseSync(':memory:');
sqlite.function('count_settle', () => ++settled);
sqlite.exec(QUEUE_SQL);
sqlite.exec(`CREATE TRIGGER box AFTER INSERT ON njc_settle_queue BEGIN
  SELECT count_settle(); UPDATE njc_settle_queue SET status='settled', tx='${TX}' WHERE id=NEW.id; END`);
const ENV = {CITY_WALLET: CITY, QDB: d1(sqlite)};
let n = 0;
function payment(network) {
  if (network === 'eip155:4663') {
    const accepted = {scheme: 'exact', network, asset: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', payTo: CITY, amount: '900000'};
    const authorization = {from: A, to: CITY, value: accepted.amount, validAfter: '0', validBefore: String(Math.floor(Date.now()/1000)+240), nonce: '0x'+(++n).toString(16).padStart(64, '0')};
    return {x402Version: 2, accepted, payload: {authorization, signature: signAuth(key(526), authorization)}};
  }
  return {x402Version: network.includes(':') ? 2 : 1, network, ...(network.includes(':') ? {accepted: {scheme: 'exact', network}} : {}),
  payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, validBefore: '9999999999', nonce: '0x' + (n++).toString(16).padStart(64, 'e')}}};
}
const call = meta => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({jsonrpc: '2.0', id: 9, method: 'tools/call', params: {name: 'poison_check', arguments: {address: A}, _meta: meta}})}), ENV, {}).then(r => r.json()).then(j => j.result);

for (const [network, caip] of [['robinhood', 'eip155:4663'], ['eip155:4663', 'eip155:4663'], ['eip155:8453', 'eip155:8453']])
  test(`MCP in-band payment (${network}): the answer carries a spec SettlementResponse`, async () => {
    verify = true; settled = 0;
    const r = await call({'x402/payment': payment(network)});
    assert.notEqual(r.isError, true, JSON.stringify(r).slice(0, 300)); assert.equal(settled, 1);
    const st = r._meta['x402/payment-response'];
    assert.equal(st.success, true); assert.equal(st.transaction, TX); assert.equal(st.payer, A); assert.equal(st.network, caip);
    assert.equal(r.structuredContent.payment.tx, TX, 'the read keeps its own payment record');
  });

test('MCP in-band payment refused by the facilitator: a fresh v2 PaymentRequired with the reason, nothing settled', async () => {
  verify = false; settled = 0;
  const r = await call({'x402/payment': payment('eip155:8453')});
  assert.equal(r.isError, true); assert.equal(settled, 0);
  const sc = r.structuredContent;
  assert.equal(sc.x402Version, 2); assert.equal(sc.error, 'synthetic denial'); assert.ok(Array.isArray(sc.accepts) && sc.accepts.length >= 2);
  assert.deepEqual(JSON.parse(r.content[0].text), sc);
  assert.equal(r._meta['x402/payment-response'], undefined);
});

test('Codex 11-28: a refused in-band payment offers the terms paid() checked, not the earlier MCP lookup (the Cat changed hands in between)', async () => {
  // Flip after the second ownerOf lookup, independent of guard and other RPC batches.
  verify = false; settled = 0; ownerChanged = false; ethCalls = 0; flipAfterCalls = 2;
  const r = await call({'x402/payment': payment('eip155:4663')});
  flipAfterCalls = 0; const flipped = ownerChanged; ownerChanged = false;
  assert.ok(flipped, 'the owner flipped between the two lookups');
  assert.equal(r.isError, true); assert.equal(settled, 0);
  const sc = r.structuredContent;
  // paid() saw an outside holder of Cat #1: Robinhood Chain pays Cat #1's own wallet, Base the holder, and no house Solana rail.
  assert.equal(sc.accepts.find(a => a.network === 'eip155:4663').payTo.toLowerCase(), '0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  assert.equal(sc.accepts.find(a => a.network === 'eip155:8453').payTo, '0x' + '3'.repeat(40));
  assert.ok(!sc.accepts.some(a => a.network.startsWith('solana')), JSON.stringify(sc.accepts));
  assert.equal(sc.paymentRequired.payTo.toLowerCase(), '0x1479be07e26976fd712db34f7bc1b8ac523f806e');
  assert.deepEqual(JSON.parse(r.content[0].text), sc);
});

test('paymentRequiredFromHeader: decodes the base64 v2 header, null for anything else', async () => {
  const {paymentRequiredFromHeader} = await import('./x402-mcp.mjs');
  const o = {x402Version: 2, error: 'e', resource: {url: 'u'}, accepts: [{network: 'eip155:8453'}]};
  assert.deepEqual(paymentRequiredFromHeader(Buffer.from(JSON.stringify(o)).toString('base64')), o);
  for (const bad of [null, '', 'not-base64!!', Buffer.from('{"accepts":[]}').toString('base64'), Buffer.from('[1]').toString('base64')]) assert.equal(paymentRequiredFromHeader(bad), null, String(bad));
});

test('Codex 11-28: the seller changed during the read (409) is a plain tool error, not a challenge naming the stale receiver', async () => {
  // paid()'s 409 carries a PAYMENT-REQUIRED header built from the terms before the change; it must not become an MCP challenge.
  // a whole read (not the shared history store's copy, which this fixed head leaves with no blocks to read) does log searches
  try { sqlite.exec('DELETE FROM njc_history_reads'); } catch {}
  verify = true; settled = 0; ownerChanged = false; ethCalls = 0; flipAfterCalls = 0; failAfterCalls = 0; changeDuringWork = true;
  const r = await call({'x402/payment': payment('eip155:4663')});
  changeDuringWork = false; const flipped = ownerChanged; ownerChanged = false;
  assert.ok(flipped, 'ownership changed during the work');
  assert.equal(r.isError, true); assert.equal(settled, 0, 'nothing settles to the old receiver');
  assert.equal(r.structuredContent?.x402Version, undefined, JSON.stringify(r).slice(0, 400));
  assert.match(r.structuredContent.error, /receiver changed/i); assert.equal(r.structuredContent.accepts, undefined); assert.match(r.structuredContent.retry, /without a payment/);
  assert.equal(r._meta?.['x402/payment-required'], undefined);
});

test('Codex 11-28: a reused authorization (claim 409) is not told "nothing was charged"', async () => {
  verify = true; settled = 0; ownerChanged = false; changeDuringWork = false; flipAfterCalls = 0; failAfterCalls = 0;
  const pay = payment('eip155:4663');
  const first = await call({'x402/payment': pay});
  assert.notEqual(first.isError, true); assert.equal(settled, 1);
  const again = await call({'x402/payment': pay});
  assert.equal(again.isError, true); assert.equal(settled, 1, 'the same authorization never settles twice');
  assert.equal(again.structuredContent.x402Version, undefined); assert.equal(again.structuredContent.retry, undefined, JSON.stringify(again.structuredContent));
  assert.doesNotMatch(JSON.stringify(again), /Nothing was charged/);
});

test('dark per-Cat terms use current signed bindings and stop an Arbitrum payment after a sale', async () => {
  const {saveLeg} = await import('./legs.mjs');
  const {SOLANA, EVM} = await import('./chains.mjs');
  const {paymentRequiredFromHeader} = await import('./x402-mcp.mjs');
  const holder = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb';
  const base = '0x' + 'b'.repeat(40), arb = '0x' + 'a'.repeat(40);
  const sol = 'BifYmwXuP9jBY4YZSACwcNAhcNabKcxzgkMxCUJZq8gL';
  const mint = SOLANA.usd.mint;
  const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const qdb = d1(new DatabaseSync(':memory:'));
  qdb.withSession = mode => {
    assert.equal(mode, 'first-primary');
    let queries = 0;
    return {prepare(sql) {
      assert.equal(++queries, 1, 'each binding read must reach the primary');
      return qdb.prepare(sql);
    }};
  };
  const scope = {cat: 1, epoch: BigInt(holder).toString(), holder, at: 1, agent_id: null, message: 'fixture', holder_sig: 'fixture', account_sig: 'fixture'};
  for (const [chain, account] of [['base', base], ['arb', arb], ['solana', sol]])
    await saveLeg(qdb, {...scope, chain, account});
  const request = (flags, pay) => worker.fetch(new Request('https://fixture.example/x402/income-read?agent=26063&cat=1',
    {headers: pay ? {'payment-signature': Buffer.from(JSON.stringify(pay)).toString('base64')} : {}}),
  {...ENV, QDB: qdb, ...flags}, {});
  const active = {CAT_BOUND_PAYMENT_RAILS: '1', CAT_BOUND_ARBITRUM_PAYAI_VERIFIED: '1'};
  const normalFetch = globalThis.fetch;
  let v = 0, solReads = 0, v2Body, flip = false, sale = false, ataReady = true, sellDuringSolRecheck = false, rebindDuringOwnerRead = false;
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(init.body), target = String(input);
    if (body.method === 'getAccountInfo') {
      solReads++;
      if (sellDuringSolRecheck && v === 2) ownerChanged = sale = true;
      return Response.json({result: {value: ataReady ? {owner: tokenProgram,
        data: {parsed: {info: {owner: sol, mint, state: 'initialized'}}}} : null}});
    }
    if (target.endsWith('/verify')) { v++; v2Body = body; if (flip) ownerChanged = sale = true; }
    if (sale && Array.isArray(body)) ownerChanged = true;
    if (rebindDuringOwnerRead && v === 3 && Array.isArray(body) &&
        body.some(call => call.params?.[0]?.data?.startsWith('0x957b389a'))) {
      // Allow a parallel D1 lookup to finish before the bind commits.
      await new Promise(resolve => setImmediate(resolve));
      await saveLeg(qdb, {...scope, chain: 'arb', account: base, at: 2});
      rebindDuringOwnerRead = false;
    }
    return normalFetch(input, init);
  };
  verify = true; settled = 0; ownerChanged = false;
  try {
    const dark = paymentRequiredFromHeader((await request({})).headers.get('payment-required'));
    assert.equal(dark.accepts.find(x => x.network === 'eip155:8453').payTo, CITY);
    assert.equal(dark.accepts.some(x => x.network === 'eip155:42161'), false);

    const baseAndSol = await request({...active, CAT_BOUND_ARBITRUM_PAYAI_VERIFIED: '0'});
    assert.equal(paymentRequiredFromHeader(baseAndSol.headers.get('payment-required')).accepts.some(x => x.network === 'eip155:42161'), false);

    const response = await request(active);
    const terms = paymentRequiredFromHeader(response.headers.get('payment-required')).accepts;
    const expected = [['eip155:8453', base, EVM.base.usd.address], ['eip155:42161', arb, EVM.arb.usd.address], [SOLANA.caip2, sol, mint]];
    for (const [network, payTo, asset] of expected) {
      const rail = terms.find(x => x.network === network);
      assert.equal(rail.payTo, payTo);
      assert.equal(rail.asset.toLowerCase(), asset.toLowerCase());
    }
    const offer = await response.json();
    assert.equal(offer.accepts.some(x => x.network === 'eip155:42161'), false);
    assert(offer.alternatives.every(x => x.chain !== 'base' && !x.chains?.includes('base')));
    const dbDown = await request({...active, QDB: null});
    const fallback = paymentRequiredFromHeader(dbDown.headers.get('payment-required')).accepts;
    assert.deepEqual(fallback.map(x => x.network), ['eip155:4663']);
    const mcp = await worker.fetch(new Request('https://fixture.example/mcp?cat=1', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1,
        method: 'tools/call', params: {name: 'poison_check', arguments: {address: A}}})}), {...ENV, QDB: qdb, ...active}, {});
    const mcpTerms = (await mcp.json()).result.structuredContent.accepts;
    assert.deepEqual(mcpTerms.map(({network, payTo, asset}) => [network, payTo, asset]),
      terms.map(({network, payTo, asset}) => [network, payTo, asset]));

    ataReady = false;
    assert.equal(paymentRequiredFromHeader((await request(active)).headers.get('payment-required')).accepts.some(x => x.network === SOLANA.caip2), false);

    const arbTerms = terms.find(x => x.network === 'eip155:42161');
    const pay = payment(arbTerms.network);
    pay.payload.authorization.to = base;
    pay.payload.authorization.value = arbTerms.amount;
    assert.equal((await request(active, pay)).status, 402);
    assert.equal(v, 0);
    pay.payload.authorization.to = arb;
    flip = true;
    ataReady = true;
    const beforeArb = solReads;
    assert.equal((await request(active, pay)).status, 409);
    assert.equal(solReads - beforeArb, 0, 'Arbitrum retries never wait for Solana');
    assert.deepEqual(v2Body.paymentRequirements, arbTerms);
    assert.equal(v, 1);
    assert.equal(settled, 0);
    const stale = paymentRequiredFromHeader((await request(active)).headers.get('payment-required')).accepts;
    assert.deepEqual(stale.map(x => x.network), ['eip155:4663']);

    ownerChanged = sale = flip = false;
    sellDuringSolRecheck = true;
    const solTerms = terms.find(x => x.network === SOLANA.caip2);
    const solPay = {x402Version: 2, accepted: solTerms, payload: {transaction: Buffer.from([0, 1, 2]).toString('base64')}};
    assert.equal((await request(active, solPay)).status, 409);
    assert.equal(v, 2);
    assert.equal(settled, 0, 'a sale during the Solana account read blocks settlement');

    ownerChanged = sale = sellDuringSolRecheck = false;
    rebindDuringOwnerRead = true;
    assert.equal((await request(active, pay)).status, 409);
    assert.equal(rebindDuringOwnerRead, false, 'the binding changed during the owner/epoch read');
    assert.equal(v, 3);
    assert.equal(settled, 0, 'a concurrent rebind blocks settlement to the old account');
  } finally {
    ownerChanged = false;
    globalThis.fetch = normalFetch;
  }
});
