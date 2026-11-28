import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentRequiredV2, railsText, mcpChallenge, syncChallengeText, settlementOf, isChallenge} from './x402-mcp.mjs';
import {classify} from './telemetry.mjs';

// What @x402/mcp's client does with a tool result (coinbase/x402 typescript/packages/mcp/src/client/x402MCPClient.ts,
// extractPaymentRequiredFromResult + extractPaymentRequiredFromObject; encoding.ts isPaymentRequiredStructure): only an
// isError result, then structuredContent, then content[0].text as JSON, each needing x402Version and an accepts array.
function specClientExtract(result) {
  if (!result.isError) return null;
  const pr = o => o && typeof o === 'object' && 'x402Version' in o && 'accepts' in o && Array.isArray(o.accepts) ? o : null;
  if (result.structuredContent && pr(result.structuredContent)) return result.structuredContent;
  const first = result.content?.[0]; if (!first || first.type !== 'text') return null;
  try { return pr(JSON.parse(first.text)); } catch { return null; }
}
// encoding.ts isSettleResponseStructure: a settlement needs `success`.
const specSettlement = r => r?._meta?.['x402/payment-response'] && 'success' in r._meta['x402/payment-response'] ? r._meta['x402/payment-response'] : null;

const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const origin = 'https://fixture.example';
const addr = x => x?.toLowerCase();

test('helpers: PaymentRequired v2, the challenge result, plain rails, settlement', () => {
  const accepts = [{scheme: 'exact', network: 'eip155:4663', amount: '10000', asset: '0xA', payTo: '0xP', maxTimeoutSeconds: 300},
    {scheme: 'exact', network: 'eip155:8453', amount: '10000', asset: '0xB', payTo: '0xP', maxTimeoutSeconds: 300}, null];
  const pr = paymentRequiredV2({resource: {url: 'u'}, accepts});
  assert.equal(pr.x402Version, 2); assert.equal(pr.error, 'Payment required'); assert.equal(pr.accepts.length, 2);
  assert.equal(railsText(pr.accepts), 'USDG on Robinhood Chain or USDC on Base');
  assert.equal(railsText([...pr.accepts, {network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'}]), 'USDG on Robinhood Chain, USDC on Base or USDC on Solana');
  const r = mcpChallenge(pr, {extra: {paymentRequired: {url: 'u'}, x402Version: 1, accepts: ['v1']}, prose: 'Pay this.'});
  assert.equal(r.isError, true); assert.equal(r.structuredContent.x402Version, 2, 'spec fields win over extras');
  assert.deepEqual(r.structuredContent.accepts, pr.accepts);
  assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent); assert.equal(r.content[1].text, 'Pay this.');
  assert.ok(isChallenge(r)); assert.deepEqual(specClientExtract(r), r.structuredContent);
  // A wrapper's late field is copied into content[0].
  const late = syncChallengeText({...r, structuredContent: {...r.structuredContent, next: {wall: 'paid'}}});
  assert.equal(JSON.parse(late.content[0].text).next.wall, 'paid'); assert.equal(late.content[1].text, 'Pay this.');
  // Results that aren't challenges are untouched.
  const plain = {content: [{type: 'text', text: 'hi'}], structuredContent: {a: 1}};
  assert.equal(syncChallengeText(plain), plain);
  const st = settlementOf({tx: '0xT', payer: '0xW', paidTo: '0xP', network: 'base', cat: 1});
  assert.deepEqual([st.success, st.transaction, st.network, st.payer, st.paidTo], [true, '0xT', 'eip155:8453', '0xW', '0xP']);
  assert.equal(settlementOf({paidWith: 'holder-guard'}), null);
});

test('the shape the worker answered with before (deployed d6d54d4) is invisible to a spec client', () => {
  const before = {content: [{type: 'text', text: 'Paid read, 0.01 USDG on Robinhood to the quoted settlement address 0x…'}],
    structuredContent: {paymentRequired: {url: 'u'}, accepts: [{scheme: 'exact', network: 'robinhood'}]}, _meta: {'x402/payment-required': {x402Version: 1}}};
  assert.equal(specClientExtract(before), null);
  assert.equal(specSettlement({_meta: {'x402/payment-response': {tx: '0xT', payer: '0xW', network: 'robinhood'}}}), null);
});

test('telemetry: a spec challenge counts as a challenge, not a tool error; a refused in-band payment counts apart', () => {
  const call = (name, meta) => ({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {}, ...(meta ? {_meta: meta} : {})}});
  const ch = {result: {isError: true, structuredContent: {x402Version: 2, accepts: [], paymentRequired: {}}, _meta: {'x402/payment-required': {x402Version: 1}}}};
  assert.deepEqual(classify(call('riff'), 200, ch), [['method', 'tools/call'], ['tool', 'riff'], ['pay', 'challenge']]);
  assert.deepEqual(classify(call('riff', {'x402/payment': {x402Version: 2}}), 200, ch), [['method', 'tools/call'], ['tool', 'riff'], ['pay', 'payment-failed']]);
  // The spec shape alone (no City extras) is still a challenge.
  assert.deepEqual(classify(call('riff'), 200, {result: {isError: true, structuredContent: {x402Version: 2, accepts: []}}}), [['method', 'tools/call'], ['tool', 'riff'], ['pay', 'challenge']]);
  // A real tool error is still an error.
  assert.deepEqual(classify(call('riff'), 200, {result: {isError: true, content: [{type: 'text', text: 'boom'}]}}), [['method', 'tools/call'], ['tool', 'riff'], ['error', 'tool:riff']]);
  assert.deepEqual(classify(call('riff'), 200, {result: {structuredContent: {}, _meta: {'x402/payment-response': {success: true}}}}), [['method', 'tools/call'], ['tool', 'riff'], ['pay', 'paid']]);
});

// ---- the real worker, offline (chain reads mocked as in worker-roundtrip.test.mjs: house Cat #1, held by house v2) ----
globalThis.fetch = async (input, init) => {
  if (!String(init?.body || '').includes('jsonrpc')) throw new TypeError('offline: ' + String(input));
  const calls = JSON.parse(init.body); const many = Array.isArray(calls);
  const answer = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' : null});
  return Response.json(many ? calls.map(answer) : answer(calls));
};
const {default: worker} = await import('./worker.mjs');
const env = {CITY_WALLET: CITY};
const mcp = params => worker.fetch(new Request(origin + '/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/call', params})}), env, {}).then(r => r.json()).then(j => j.result);

test('real worker: an MCP paid tool answers with the x402 MCP transport shape a spec client can pay', async () => {
  for (const params of [{name: 'income_read', arguments: {agent: '26063'}}, {name: 'run_tool', arguments: {name: 'income_read', arguments: {agent: '26063'}}}]) {
    const r = await mcp(params), sc = r.structuredContent;
    assert.equal(r.isError, true, params.name);
    const pr = specClientExtract(r);
    assert.ok(pr, 'a spec client finds the payment requirement: ' + params.name);
    assert.equal(pr.x402Version, 2); assert.equal(pr.error, 'Payment required');
    assert.equal(pr.resource.url, origin + '/x402/income-read?agent=26063'); assert.equal(pr.resource.mimeType, 'application/json');
    for (const a of pr.accepts) {
      assert.equal(a.scheme, 'exact'); assert.match(a.network, /^(eip155:\d+|solana:[A-Za-z0-9]+)$/);
      assert.match(a.amount, /^\d+$/); assert.ok(a.asset && a.payTo && Number.isInteger(a.maxTimeoutSeconds), JSON.stringify(a));
      assert.equal(a.maxAmountRequired, undefined, 'v2 entries carry amount, not maxAmountRequired');
    }
    assert.deepEqual(pr.accepts.map(a => a.network).sort(), ['eip155:4663', 'eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']);
    assert.equal(addr(pr.accepts.find(a => a.network === 'eip155:4663').payTo), CITY);
    // content[0] is the same data as structuredContent, including what the wrappers added (next).
    assert.deepEqual(JSON.parse(r.content[0].text), sc); assert.equal(sc.next?.wall, 'paid');
    for (const rail of ['USDG on Robinhood Chain', 'USDC on Base', 'USDC on Solana']) assert.ok(r.content[1].text.includes(rail), rail);
    assert.doesNotMatch(r.content[1].text, /on Robinhood to/);
    // The City's fields stay: the summary, the v1 list (also in _meta for v1 clients), the MCP catalog extension.
    assert.equal(addr(sc.paymentRequired.payTo), CITY); assert.equal(sc.paymentRequired.url, pr.resource.url);
    assert.ok(sc.acceptsV1.some(a => a.network === 'robinhood' && a.maxAmountRequired));
    assert.equal(r._meta['x402/payment-required'].x402Version, 1);
    // _meta's v1 list is the body list a reference v1 client parses (x402-order.mjs), each entry one of acceptsV1.
    assert.ok(r._meta['x402/payment-required'].accepts.every(a => ['base', 'solana'].includes(a.network) && sc.acceptsV1.some(b => b.network === a.network && b.payTo === a.payTo)));
    assert.equal(sc.extensions?.bazaar?.info?.input?.toolName, 'income_read');
  }
});

test('real worker: the MCP challenge and the HTTP 402 for the same read quote the same v2 terms', async () => {
  const h = await worker.fetch(new Request(origin + '/x402/income-read?agent=26063'), env, {});
  assert.equal(h.status, 402);
  const hdr = JSON.parse(Buffer.from(h.headers.get('payment-required'), 'base64').toString());
  const r = await mcp({name: 'income_read', arguments: {agent: '26063'}});
  const terms = l => Object.fromEntries(l.map(a => [a.network, [addr(a.payTo), a.asset, a.amount]]));
  assert.deepEqual(terms(r.structuredContent.accepts), terms(hdr.accepts));
});

test('real worker: a refused in-band payment answers with a fresh PaymentRequired that names the reason', async () => {
  const bad = {x402Version: 2, accepted: {scheme: 'exact', network: 'eip155:4663'}, payload: {signature: '0x'}};
  const r = await mcp({name: 'income_read', arguments: {agent: '26063'}, _meta: {'x402/payment': bad}});
  const pr = specClientExtract(r);
  assert.ok(pr, JSON.stringify(r).slice(0, 400)); assert.equal(pr.x402Version, 2);
  assert.match(pr.error, /authorization/i); assert.ok(pr.accepts.length >= 1);
  assert.equal(r._meta['x402/payment-required'].error, pr.error);
  assert.equal(r._meta['x402/payment-response'], undefined);
});
