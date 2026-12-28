// A short payer gets a 402 that says what to do. Actual Worker handler, synthetic facilitator and chain reads.
// No real signature, customer, funds, network call or payment is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isShortReason, shortfallOf, shortNext, units} from './payment-shortfall.mjs';

test('which facilitator reasons mean "short": Toll and PayAI spellings, nothing else', () => {
  for (const r of ['insufficient_funds', 'invalid_exact_evm_insufficient_balance', 'Insufficient balance']) assert.ok(isShortReason(r), r);
  for (const r of ['invalid_exact_evm_payload_signature', 'Payment not valid', 'expired', '', null]) assert.ok(!isShortReason(r), String(r));
});

test('shortfall numbers, the other rails and the next step', () => {
  const rails = [{family: 'robinhood', v1: {network: 'robinhood', maxAmountRequired: '900000', payTo: '0xCITY', asset: '0xUSDG'}, v2: {network: 'eip155:4663', amount: '900000', payTo: '0xCITY', asset: '0xUSDG'}},
    {family: 'base', v1: {network: 'base', maxAmountRequired: '900000', payTo: '0xCITY', asset: '0xUSDC'}, v2: {network: 'eip155:8453', amount: '900000', payTo: '0xCITY', asset: '0xUSDC'}}, null];
  rails[0].v1Field = 'acceptsRobinhood';
  const sf = shortfallOf({reason: 'insufficient_funds', tried: 'eip155:4663', payer: '0xW', needMicro: '900000', haveMicro: '250000', rails});
  assert.deepEqual([sf.chain, sf.asset, sf.need, sf.have, sf.short], ['Robinhood Chain', 'USDG', '0.90', '0.25', '0.65']);
  assert.equal(sf.text, 'Your wallet 0xW holds 0.25 USDG on Robinhood Chain; this read costs 0.90 USDG (short 0.65).');
  assert.deepEqual(sf.otherRails.map(r => [r.chain, r.asset, r.amount, r.network, r.v1Network, r.payTo]), [['Base', 'USDC', '0.90', 'eip155:8453', 'base', '0xCITY']]);
  // Codex 11-28: the holder option is the route's own (walls.mjs), never a generic 'holders read free'.
  const wall = {options: [{do: 'Pay once', how: 'x402'}, {do: 'Hold 100,000 $JAZZ (Member)', how: '20 free paid reads a day'}], link: 'https://city/get?need=read'};
  const n = shortNext(sf, {origin: 'https://o', holder: wall});
  assert.equal(n.wall, 'short'); assert.match(n.why, /short 0\.65.*Nothing was charged/);
  assert.match(n.options[0].do, /Pay on Base instead/); assert.match(n.options[0].how, /body's accepts \(x402 v1\), the PAYMENT-REQUIRED header \(x402 v2\), or structuredContent\.accepts over MCP/);
  assert.match(n.options[1].how, /https:\/\/o\/airport/); assert.match(n.options[2].do, /Member/); assert.equal(n.options.length, 3); assert.equal(n.link, wall.link);
  // The Robinhood Chain rail, offered when the short payment was on Base, points at acceptsRobinhood (Codex 11-28).
  const fromBase = shortfallOf({reason: 'insufficient_funds', tried: 'eip155:8453', payer: '0xW', needMicro: '900000', haveMicro: '0', rails});
  assert.match(fromBase.otherRails[0].where, /the body's acceptsRobinhood \(x402 v1\)/);
  // An unreadable balance is said plainly; a v1 "robinhood" payment is the same rail as eip155:4663.
  const unk = shortfallOf({reason: 'insufficient_funds', tried: 'robinhood', payer: '0xW', needMicro: '10000', rails});
  assert.equal(unk.have, null); assert.equal(unk.short, null); assert.match(unk.text, /could not be read/); assert.equal(unk.otherRails.length, 1);
  // Codex 11-28: no top-up without a deficit. Unknown balance → check it; enough balance → sign again or switch rails.
  const unkNext = shortNext(unk, {});
  assert.ok(unkNext.options.some(o => /^Check that 0xW holds 0\.01 USDG on Robinhood Chain/.test(o.do))); assert.ok(!unkNext.options.some(o => /^Add /.test(o.do)));
  const enough = shortfallOf({reason: 'insufficient_funds', tried: 'robinhood', payer: '0xW', needMicro: '10000', haveMicro: '50000', rails});
  const enoughNext = shortNext(enough, {});
  assert.equal(enough.short, '0.00'); assert.ok(enoughNext.options.some(o => o.do === 'Sign the same entry again' && /0\.05 USDG/.test(o.how))); assert.ok(!enoughNext.options.some(o => /^Add /.test(o.do)));
  assert.equal(units('10000'), '0.01'); assert.equal(units('0'), '0.00'); assert.equal(units('1234567'), '1.234567');
  assert.equal(shortNext(sf, {}).options.length, 2, 'no route wall, no holder option');
});

// ---- the real worker ----
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', A = '0x' + '1'.repeat(40);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
let reason = 'insufficient_funds', balance = {[USDG]: '0x' + '0'.repeat(64), [BASE_USDC]: '0x' + (10000).toString(16).padStart(64, '0')}, balanceFails = false, settled = 0, verified = 0, settleShort = false;
const answer = x => {
  const p = x.params?.[0];
  if (x.method === 'eth_call' && String(p?.data || '').startsWith('0x70a08231') && balance[String(p.to).toLowerCase()] != null) {
    if (balanceFails) throw Error('node down');
    return {jsonrpc: '2.0', id: x.id, result: balance[String(p.to).toLowerCase()]};
  }
  return {jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' : x.method === 'eth_blockNumber' ? '0x10' : null};
};
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; return Response.json(settleShort ? {isValid: true} : {isValid: false, invalidReason: reason}); }
  if (url.endsWith('/settle')) { settled++; return Response.json(settleShort ? {success: false, errorReason: reason} : {success: true, transaction: '0x' + '2'.repeat(64), payer: A}); }
  if (!String(init?.body || '').includes('jsonrpc')) throw new TypeError('offline: ' + url);
  const body = JSON.parse(init.body);
  try { return Response.json(Array.isArray(body) ? body.map(answer) : answer(body)); } catch { return new Response('down', {status: 503}); }
};
const {default: worker} = await import('./worker.mjs');
let n = 0;
const pay = network => Buffer.from(JSON.stringify({x402Version: network.includes(':') ? 2 : 1, network, ...(network.includes(':') ? {accepted: {scheme: 'exact', network}} : {}),
  payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, to: CITY, value: '900000', validAfter: '0', validBefore: '9999999999', nonce: '0x' + (n++).toString(16).padStart(64, 'e')}}})).toString('base64');
const read = network => worker.fetch(new Request('https://fixture.example/x402/income-read?agent=26063', {headers: {'x-payment': pay(network)}}), {CITY_WALLET: CITY}, {});

test('real worker: short on Robinhood Chain → the facilitator code, the shortfall read from chain, Base and Solana offered', async () => {
  reason = 'insufficient_funds'; balanceFails = false; settled = verified = 0;
  for (const net of ['robinhood', 'eip155:4663']) {
    const r = await read(net); assert.equal(r.status, 402); const j = await r.json();
    assert.equal(j.error, 'insufficient_funds', 'the facilitator code is kept for clients that match on it');
    assert.deepEqual([j.shortfall.chain, j.shortfall.asset, j.shortfall.payer, j.shortfall.need, j.shortfall.have, j.shortfall.short], ['Robinhood Chain', 'USDG', A, '0.90', '0.00', '0.90']);
    assert.deepEqual(j.shortfall.otherRails.map(x => x.network).sort(), ['eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']);
    assert.ok(j.shortfall.otherRails.every(x => x.amount === '0.90' && x.payTo));
    assert.equal(j.next.wall, 'short'); assert.match(j.next.why, /short 0\.90/);
    // income-read's holder perk is the Member tier (walls.mjs), not any holder; the other rails say where they sit.
    assert.ok(j.next.options.some(o => /Member/.test(o.do)), JSON.stringify(j.next.options)); assert.ok(!j.next.options.some(o => /JazzCat and \$JAZZ holders read free/.test(o.how || '')));
    assert.ok(j.shortfall.otherRails.every(x => /x402 v1.*PAYMENT-REQUIRED header/.test(x.where)));
    assert.ok([...j.accepts, ...(j.acceptsRobinhood || [])].length >= 3, 'the full accepts list is still there to sign from'); // acceptsRobinhood: demand/x402-standard-clients
  }
  assert.equal(settled, 0);
});

test('real worker: short on Base (PayAI spelling) reads the Base USDC balance and offers Robinhood Chain', async () => {
  reason = 'invalid_exact_evm_insufficient_balance'; balanceFails = false;
  const j = await (await read('eip155:8453')).json();
  assert.equal(j.error, 'invalid_exact_evm_insufficient_balance');
  assert.deepEqual([j.shortfall.chain, j.shortfall.asset, j.shortfall.have, j.shortfall.short], ['Base', 'USDC', '0.01', '0.89']);
  assert.ok(j.shortfall.otherRails.some(x => x.network === 'eip155:4663' && x.v1Network === 'robinhood' && /acceptsRobinhood/.test(x.where)));
});

test('Codex 11-28: an empty or malformed balanceOf answer is unreadable (have null), never a confirmed zero', async () => {
  reason = 'insufficient_funds'; balanceFails = false;
  for (const bad of ['0x', '0x0', '0x' + '1'.repeat(63)]) {
    const keep = balance[USDG]; balance[USDG] = bad;
    const j = await (await read('robinhood')).json(); balance[USDG] = keep;
    assert.equal(j.shortfall.have, null, bad); assert.ok(j.next.options.some(o => /^Check that/.test(o.do)) && !j.next.options.some(o => /^Add /.test(o.do)), bad);
  }
});

test('real worker: an unreadable balance still answers (have null), and other refusals are unchanged', async () => {
  reason = 'insufficient_funds'; balanceFails = true;
  const j = await (await read('robinhood')).json();
  assert.equal(j.shortfall.have, null); assert.match(j.shortfall.text, /could not be read/); assert.equal(j.next.wall, 'short');
  assert.ok(j.next.options.some(o => /^Check that/.test(o.do)) && !j.next.options.some(o => /^Add /.test(o.do)), JSON.stringify(j.next.options));
  reason = 'invalid_exact_evm_payload_signature'; balanceFails = false;
  const k = await (await read('robinhood')).json();
  assert.equal(k.error, 'invalid_exact_evm_payload_signature'); assert.equal(k.shortfall, undefined); assert.equal(k.next.wall, 'paid');
});

test('Codex 11-28: a wallet that passes verify but is short at settle (the balance moved during the read) gets the shortfall too', async () => {
  const {DatabaseSync} = await import('node:sqlite'); const {d1} = await import('./test-d1.mjs');
  reason = 'insufficient_funds'; balanceFails = false; settleShort = true; settled = verified = 0;
  const env = {HOLD_POISON_CHECK: 'off', CITY_WALLET: CITY, QDB: d1(new DatabaseSync(':memory:'))}; // a released poison check (check-hold.mjs)
  const r = await worker.fetch(new Request('https://fixture.example/x402/poison-check?address=' + A, {headers: {'x-payment': pay('robinhood')}}), env, {});
  settleShort = false;
  assert.equal(r.status, 402); const j = await r.json();
  assert.equal(settled, 1, 'settle was tried once and refused');
  assert.equal(j.error, 'insufficient_funds'); assert.equal(j.shortfall?.chain, 'Robinhood Chain', JSON.stringify(j).slice(0, 300)); assert.equal(j.next.wall, 'short');
});

test('Arbitrum shortfalls and alternatives describe USDC and v2', () => {
  const arb = {family: 'arbitrum', v2: {network: 'eip155:42161', amount: '900000', payTo: 'receiver', asset: 'USDC address'}};
  const fromArb = shortfallOf({reason: 'insufficient_funds', tried: 'eip155:42161', needMicro: '900000'});
  assert.equal(fromArb.chain, 'Arbitrum');
  assert.equal(fromArb.asset, 'USDC');
  const fromRh = shortfallOf({reason: 'insufficient_funds', tried: 'eip155:4663', needMicro: '900000', rails: [arb]});
  assert.equal(fromRh.otherRails[0].chain, 'Arbitrum');
  assert.doesNotMatch(fromRh.otherRails[0].where, /x402 v1/);
});
