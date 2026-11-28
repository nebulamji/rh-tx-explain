// The 402 that Coinbase's reference x402 clients can parse and pay. Actual Worker handler, offline chain reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LEGACY_V1_NETWORKS, bodyAccepts, v2Order, ROBINHOOD_USDG, ROBINHOOD_ANY_COIN} from './x402-order.mjs';

// x402-fetch (legacy) at coinbase/x402 typescript/packages/legacy/x402-fetch/src/index.ts:73:
//   accepts.map(x => PaymentRequirementsSchema.parse(x))  (legacy/x402/src/types/verify/x402Specs.ts:72)
// then selectPaymentRequirements (legacy/x402/src/client/selectPaymentRequirements.ts): the first USDC entry, else the first.
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
function legacyParse(accepts) {
  return accepts.map(x => {
    if (x.scheme !== 'exact') throw Error('scheme');
    if (!LEGACY_V1_NETWORKS.has(x.network)) throw Error('ZodError: invalid enum value ' + x.network);
    if (!/^\d+$/.test(x.maxAmountRequired)) throw Error('maxAmountRequired');
    new URL(x.resource);
    for (const k of ['description', 'mimeType', 'payTo', 'asset']) if (typeof x[k] !== 'string') throw Error(k);
    if (!Number.isInteger(x.maxTimeoutSeconds)) throw Error('maxTimeoutSeconds');
    return x;
  });
}
const legacySelect = reqs => reqs.find(r => [BASE_USDC.toLowerCase(), SOL_USDC.toLowerCase()].includes(String(r.asset).toLowerCase())) || reqs[0];
// @x402/core x402Client.selectPaymentRequirements: filter to registered networks (wildcards allowed), take the first.
const v2Select = (accepts, registered) => accepts.find(a => registered.some(p => p.endsWith(':*') ? a.network.startsWith(p.slice(0, -1)) : a.network === p)) || null;
// Our own payer (jobs/jc-jobs/x402-pay.mjs, after its fallback): Robinhood Chain by name, from either body list.
const byName = j => [...(j.acceptsRobinhood || []), ...(j.accepts || [])].find(a => a.scheme === 'exact' && /4663|robinhood/i.test(String(a.network)));

test('helpers: the body keeps only names the legacy enum knows; Robinhood Chain moves aside; v2 is Base first', () => {
  const rh = {network: 'robinhood'}, rh2 = {network: 'eip155:4663'}, base = {network: 'base'}, sol = {network: 'solana'};
  assert.deepEqual(bodyAccepts([rh, rh2, base, sol]), {accepts: [base, sol], acceptsRobinhood: [rh, rh2], robinhoodChain: {usdg: ROBINHOOD_USDG}});
  assert.equal(bodyAccepts([rh, base], {tokenPay: true}).robinhoodChain.anyCoin, ROBINHOOD_ANY_COIN, 'the X-PAY-TOKEN line only where the read takes tokens');
  assert.match(ROBINHOOD_USDG, /still accepted.*acceptsRobinhood.*eip155:4663/); assert.match(ROBINHOOD_ANY_COIN, /X-PAY-TOKEN: <chain>:<token address>/);
  assert.deepEqual(bodyAccepts([rh, rh2]), {accepts: [rh, rh2]}, 'a Robinhood-only read keeps its entries in accepts');
  assert.deepEqual(bodyAccepts([sol, base]), {accepts: [sol, base]});
  assert.deepEqual(bodyAccepts([rh, sol, null, base]).accepts, [base, sol], 'Base first among the standard entries');
  const v2 = v2Order([{network: 'eip155:4663'}, null, {network: 'eip155:8453'}, {network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'}]);
  assert.deepEqual(v2.map(a => a.network), ['eip155:8453', 'eip155:4663', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']);
  assert.throws(() => legacyParse([{scheme: 'exact', network: 'robinhood'}]), /invalid enum value robinhood/, 'the deployed body (accepts[0] = robinhood) fails the reference parse');
});

// ---- the real worker (house Cat #1, held by house v2; chain reads mocked as in worker-roundtrip.test.mjs) ----
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', origin = 'https://fixture.example';
globalThis.fetch = async (input, init) => {
  if (!String(init?.body || '').includes('jsonrpc')) throw new TypeError('offline: ' + String(input));
  const calls = JSON.parse(init.body), many = Array.isArray(calls);
  const answer = x => ({jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' : null});
  return Response.json(many ? calls.map(answer) : answer(calls));
};
const {default: worker} = await import('./worker.mjs');
const env = {CITY_WALLET: CITY, CERT_KEY: '11'.repeat(32)}; // a dummy test-only key: credit certificates answer 503 without one
const get = async path => { const r = await worker.fetch(new Request(origin + path), env, {});
  return {status: r.status, body: await r.json(), v2: JSON.parse(Buffer.from(r.headers.get('payment-required'), 'base64').toString())}; };

for (const path of ['/x402/income-read?agent=26063', '/x402/riff?token=0x1f243c6638a6becd787f326b240227687a3835bc', '/x402/credit-certificate?cat=1'])
  test(`real worker ${path.split('?')[0]}: the reference v1 client parses the body and picks Base; v2 picks Base; ours still finds Robinhood Chain`, async () => {
    const {status, body, v2} = await get(path);
    assert.equal(status, 402);
    const parsed = legacyParse(body.accepts); // throws on any entry the reference client can't parse
    const pick = legacySelect(parsed);
    assert.equal(pick.network, 'base'); assert.equal(pick.payTo.toLowerCase(), CITY); assert.equal(pick.asset, BASE_USDC);
    assert.ok(body.acceptsRobinhood.some(a => a.network === 'robinhood') && body.acceptsRobinhood.some(a => a.network === 'eip155:4663'));
    assert.ok(body.acceptsRobinhood.every(a => a.payTo.toLowerCase() === CITY));
    // v2: Base first; a wildcard EVM client picks Base, a Solana client Solana, a Robinhood-only client Robinhood Chain.
    assert.equal(v2.accepts[0].network, 'eip155:8453');
    assert.equal(v2Select(v2.accepts, ['eip155:*']).network, 'eip155:8453');
    assert.equal(v2Select(v2.accepts, ['eip155:4663']).network, 'eip155:4663');
    if (!path.includes('credit-certificate')) assert.match(v2Select(v2.accepts, ['solana:*']).network, /^solana:/);
    // laptop 11-28: the body says Robinhood Chain USDG is still accepted; the X-PAY-TOKEN line only on paid() reads (they serve it).
    assert.equal(body.robinhoodChain.usdg, ROBINHOOD_USDG);
    assert.equal(body.robinhoodChain.anyCoin, path.includes('credit-certificate') ? undefined : ROBINHOOD_ANY_COIN);
    // Our payer and the /buy page pick Robinhood Chain by name, from acceptsRobinhood.
    assert.equal(byName(body).network, 'robinhood'); assert.equal(byName(body).payTo.toLowerCase(), CITY);
  });

test('real worker: the MCP challenge lists the same v2 terms in the same order as the header', async () => {
  const {v2} = await get('/x402/income-read?agent=26063');
  const r = (await (await worker.fetch(new Request(origin + '/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'income_read', arguments: {agent: '26063'}}})}), env, {})).json()).result;
  assert.deepEqual(r.structuredContent.accepts.map(a => [a.network, a.payTo, a.amount]), v2.accepts.map(a => [a.network, a.payTo, a.amount]));
  // _meta keeps the full legacy v1 list, Robinhood Chain included, for existing MCP clients (Codex 11-28)
  assert.deepEqual(r._meta['x402/payment-required'].accepts, r.structuredContent.acceptsV1);
  assert.ok(r._meta['x402/payment-required'].accepts.some(a => a.network === 'robinhood'));
});

test('real worker: the X-PAY-TOKEN path is still served on a paid read (any-coin quote branch, not the USDG challenge)', async () => {
  const r = await worker.fetch(new Request(origin + '/x402/riff?token=0x1f243c6638a6becd787f326b240227687a3835bc', {headers: {'x-pay-token': 'robinhood:0x1f243c6638a6becd787f326b240227687a3835bc'}}), env, {});
  assert.equal(r.status, 402); const j = await r.json();
  // Offline, the coin's own reads fail, so the any-coin branch answers with its own refusal: proof the header is routed there.
  assert.equal(j.paid, false); assert.equal(j.accepts, undefined); assert.match(j.error, /offline|price|pool|ERC-20/i);
});

test('the /buy page finds the Robinhood Chain entry in acceptsRobinhood', () => {
  const src = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /\[\.\.\.\(j0\.acceptsRobinhood\|\|\[\]\),\.\.\.\(j0\.accepts\|\|\[\]\)\]\.find\(a=>a\.network==='robinhood'\)/);
});
