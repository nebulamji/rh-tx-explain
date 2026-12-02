// jsonRpc over public nodes (jazz-anywhere.mjs). 11-30: Base eth_getCode from Cloudflare failed about 1 call in 5 because
// a busy node's JSON-RPC rate-limit error was taken as final and the second node was never asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {jsonRpc, baseWalletCheck, BASE_RPCS, EVM_ORIGINS} from './jazz-anywhere.mjs';

const A = 'https://a.example', B = 'https://b.example';
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
// script: url -> list of responses, used in order; records every call
const nodes = script => { const calls = []; const left = Object.fromEntries(Object.entries(script).map(([u, l]) => [u, [...l]]));
  return {calls, fetcher: async u => { calls.push(u); const next = left[u].shift(); if (next instanceof Error) throw next; return next(); }}; };
const quiet = {log: null, sleep: async () => {}};
const ok = r => () => reply(200, {jsonrpc: '2.0', id: 1, result: r});

test('a JSON-RPC rate-limit error from the first node falls through to the second', async () => {
  const n = nodes({[A]: [() => reply(200, {jsonrpc: '2.0', id: 1, error: {code: -32005, message: 'rate limit exceeded'}})], [B]: [ok('0x')]});
  assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', ['0x' + '1'.repeat(40), 'latest']), '0x');
  assert.deepEqual(n.calls, [A, B]);
});

test('a provider busy message on HTTP 200 (capacity, credits, quota) falls through too', async () => {
  for (const [code, message] of [[-32000, 'out of capacity, try again'], [-32000, 'monthly request limit reached'], [-32000, 'quota exhausted'], [-32000, 'compute units per second capacity exceeded'],
    [-32005, 'request rate exceeds your quota'], [-32000, 'request rate exceeds your quota'], [-32016, 'invalid request: too many'], [-32090, 'execution throttled']]) {
    const n = nodes({[A]: [() => reply(200, {jsonrpc: '2.0', id: 1, error: {code, message}})], [B]: [ok('0x')]});
    assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), '0x', message);
    assert.deepEqual(n.calls, [A, B]);
  }
});

test('HTTP 429, a 5xx and a non-JSON page are node failures, not answers', async () => {
  for (const bad of [() => reply(429, {jsonrpc: '2.0', id: 1, error: {code: 429, message: 'Too Many Requests'}}), () => reply(503, '<html>busy</html>'), () => reply(200, '<html>blocked</html>'), () => reply(403, 'forbidden')]) {
    const n = nodes({[A]: [bad], [B]: [ok('0x6080')]});
    assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), '0x6080');
    assert.deepEqual(n.calls, [A, B]);
  }
});

test('when every node refuses fast, the list gets one more round after a pause', async () => {
  const busy = () => reply(429, 'Too Many Requests'); let slept = 0;
  const n = nodes({[A]: [busy, busy], [B]: [busy, ok('0x')]});
  assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, log: null, sleep: async ms => { slept = ms; }})('eth_getCode', []), '0x');
  assert.deepEqual(n.calls, [A, B, A, B]); assert.equal(slept, 300);
});

test('two failed rounds end in RPC unavailable, and baseWalletCheck still asks for a recipient', async () => {
  const busy = () => reply(429, 'Too Many Requests');
  const n = nodes({[A]: [busy, busy], [B]: [busy, busy]});
  const rpc = jsonRpc([A, B], {fetcher: n.fetcher, ...quiet});
  await assert.rejects(rpc('eth_getCode', []), e => e.message === "RPC unavailable: refused, not JSON HTTP 429");
  const m = nodes({[A]: [busy, busy], [B]: [busy, busy]});
  await assert.rejects(baseWalletCheck({trader: '0x' + 'a'.repeat(40)}, jsonRpc([A, B], {fetcher: m.fetcher, ...quiet})), /could not check your Base wallet type/);
});

test('a revert is the node answering about the call: thrown at once with its message, no other node asked', async () => {
  for (const error of [{code: 3, message: 'execution reverted: ERC20: transfer amount exceeds balance'}, {code: -32000, message: 'execution reverted'}, {code: -32602, message: 'invalid argument 0: hex string has length 3'},
    {code: -32000, message: 'gas limit exceeded'}, {code: -32000, message: 'gas required exceeds allowance (30000000)'}, {code: -32000, message: 'insufficient funds for gas * price + value'}]) {
    const n = nodes({[A]: [() => reply(200, {jsonrpc: '2.0', id: 1, error})], [B]: [ok('0x')]});
    await assert.rejects(jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_call', []), e => e.message === error.message && e.rpc === true);
    assert.deepEqual(n.calls, [A]);
  }
});

test('no second round after a slow first round (a timeout is never doubled)', async () => {
  let now = 0; const realNow = Date.now; Date.now = () => now;
  try {
    const slow = () => { now += 4500; return reply(504, 'Gateway Timeout'); };
    const n = nodes({[A]: [slow], [B]: [slow]});
    await assert.rejects(jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), /RPC unavailable/);
    assert.deepEqual(n.calls, [A, B]);
  } finally { Date.now = realNow; }
});

test('a thrown fetch (network error or abort) moves to the next node', async () => {
  const n = nodes({[A]: [new TypeError('fetch failed')], [B]: [ok('0x')]});
  assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), '0x');
  assert.deepEqual(n.calls, [A, B]);
});

test('the failure log names method, host, status and a category, never the node text (typed redaction)', async () => {
  const lines = [], echo = '0x' + 'ab'.repeat(20);
  const n = nodes({[A]: [() => reply(429, {jsonrpc: '2.0', id: 1, error: {code: -32005, message: `rate limit for ${echo}`}}), ok('0x')],
    [B]: [() => reply(502, `<html>bad gateway ${echo}</html>`)]});
  const r = await jsonRpc([A, B], {fetcher: n.fetcher, log: l => lines.push(l), sleep: async () => {}})('eth_getCode', [echo, 'latest']);
  assert.equal(r, '0x'); assert.deepEqual(n.calls, [A, B, A]);
  assert.deepEqual(lines, ['jsonRpc eth_getCode a.example: refused HTTP 429 code -32005', 'jsonRpc eth_getCode b.example: refused, not JSON HTTP 502']);
});

test('a structured HTTP refusal (403 with a JSON-RPC error body) fails over instead of ending the call', async () => {
  for (const status of [401, 402, 403]) {
    const n = nodes({[A]: [() => reply(status, {jsonrpc: '2.0', id: 1, error: {code: -32000, message: 'Forbidden'}})], [B]: [ok('0x')]});
    assert.equal(await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), '0x');
    assert.deepEqual(n.calls, [A, B]);
  }
});

test('the final RPC unavailable error carries no node text (it can reach a plan as simulation.error)', async () => {
  const echo = '0x' + 'cd'.repeat(20), page = () => reply(503, `<html>${echo} upstream down</html>`);
  const n = nodes({[A]: [page, page], [B]: [() => reply(200, {jsonrpc: '2.0', id: 1, error: {code: -32005, message: `limit for ${echo}`}}), page]});
  const e = await jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_call', [{from: echo}, 'latest']).then(() => null, x => x);
  assert.equal(e.message, 'RPC unavailable: refused, not JSON HTTP 503');
  assert.ok(!e.message.includes(echo));
});

test('an invalid-params answer (-32602) is the call itself even when worded like load: thrown at once, no other node asked', async () => {
  for (const message of ['too many arguments, want at most 2', 'invalid argument 1: hex string without 0x prefix']) {
    const n = nodes({[A]: [() => reply(200, {jsonrpc: '2.0', id: 1, error: {code: -32602, message}})], [B]: [ok('0x')]});
    await assert.rejects(jsonRpc([A, B], {fetcher: n.fetcher, ...quiet})('eth_getCode', []), e => e.message === message && e.rpc === true);
    assert.deepEqual(n.calls, [A]);
  }
});

test('Base reads have four independent public nodes, so two 429s in one call still leave a node to answer', async () => {
  const hosts = BASE_RPCS.map(u => new URL(u).host);
  assert.equal(new Set(hosts).size, 4); assert.ok(BASE_RPCS.every(u => u.startsWith('https://')));
  const busy = () => reply(429, {jsonrpc: '2.0', id: 1, error: {code: -32005, message: 'rate limit'}});
  const script = Object.fromEntries(BASE_RPCS.map((u, i) => [u, i < 2 ? [busy] : [ok('0x')]]));
  const n = nodes(script);
  assert.equal(await jsonRpc(BASE_RPCS, {fetcher: n.fetcher, ...quiet})('eth_getCode', []), '0x');
  assert.deepEqual(n.calls, BASE_RPCS.slice(0, 3));
});

// demand's 12-03 AM read-back: with two Ethereum nodes, one 429 plus one miss refused the depository read. Every one-step
// origin keeps four independent operators, so two refusals never end a plan. Elysium and Arc (two-step, Airport slice 2)
// have three free operators each today (their own node, publicnode, drpc): two refusals and a third node still answers.
test('every origin chain reads through distinct https operators: four, or three on Elysium and Arc', () => {
  for (const [k, o] of Object.entries(EVM_ORIGINS)) {
    const hosts = o.rpcs.map(u => new URL(u)).filter(u => u.protocol === 'https:').map(u => u.host.split('.').slice(-2).join('.'));
    assert.equal(hosts.length, o.rpcs.length, `${k}: https only`);
    assert.ok(new Set(hosts).size >= (o.twoStep ? 3 : 4), `${k}: distinct operators, got ${[...new Set(hosts)]}`);
  }
});

test('a third node answers when the first two refuse (429, then a timeout)', async () => {
  const C = 'https://c.example';
  const {calls, fetcher} = nodes({[A]: [() => reply(429, {error: {code: 429}})], [B]: [() => { throw Object.assign(new Error('t'), {name: 'TimeoutError'}); }], [C]: [() => reply(200, {jsonrpc: '2.0', id: 1, result: '0x60'})]});
  assert.equal(await jsonRpc([A, B, C], {fetcher, ...quiet})('eth_getCode', ['0x' + '11'.repeat(20), 'latest']), '0x60');
  assert.deepEqual(calls, [A, B, C]);
});
