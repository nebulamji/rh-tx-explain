// P0 12-28 (lab measurement): a busy City relay (a 429 with a short retry-after, or a log search held while it waits for its
// official-node budget) is waited for and asked again, not rested for the whole isolate; the free fallbacks refuse Cloudflare.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setKeyed, keyedResting, KEYED_LIMITS} from './read-proxy.mjs';
import {poisonCheck, KEYED_LOG_ATTEMPT_MS} from './poison.mjs';
import {rpc as incomeRpc} from './income.mjs';
import {rpcBatchRaw} from './worker.mjs';

const RELAY = 'https://relay.test/token0123456789abcdef', word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const answer = list => list.map(({id, method, params}) => ({jsonrpc: '2.0', id, result: method === 'eth_blockNumber' ? '0x100000' : method === 'eth_getLogs' ? []
  : method === 'eth_getBlockByNumber' ? {number: params[0], hash: word(1), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} : method === 'eth_call' ? '0x' : null}));
// The relay: plan(n, list) for its n-th request ('hold' ms then answer, 'busy' = 429 retry-after 1, or answer). Any other node refuses.
function rails(t, plan) {
  const seen = {relay: 0, free: 0};
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input?.url || input), list = [].concat(JSON.parse(init.body || '[]'));
    if (url !== RELAY) { seen.free++; return new Response('forbidden', {status: 403}); }
    const step = plan(seen.relay++, list);
    if (step === 'capped') return Response.json({jsonrpc: '2.0', id: null, error: {code: 429, message: 'Monthly capacity limit exceeded.'}}, {status: 429});
    if (step === 'busy') return Response.json(list.map(({id}) => ({jsonrpc: '2.0', id, error: {code: -32005, message: 'rate limited'}})), {status: 429, headers: {'retry-after': '1'}});
    if (typeof step === 'number') await new Promise((res, no) => { const tm = setTimeout(res, step); init.signal?.addEventListener('abort', () => { clearTimeout(tm); no(init.signal.reason); }); });
    return Response.json(answer(list));
  });
  return seen;
}

test('keyed rests are short: 3 s doubling to 30 s', () => {
  assert.deepEqual({restMs: KEYED_LIMITS.restMs, maxRestMs: KEYED_LIMITS.maxRestMs}, {restMs: 3000, maxRestMs: 30000});
});

test('a log search the relay holds past the 3 s cap is still answered by the relay, which is not rested', async t => {
  setKeyed({RPC_KEYED: RELAY});
  try {
    let held = 0;
    const seen = rails(t, (n, list) => list.some(c => c.method === 'eth_getLogs') && held++ === 0 ? KEYED_LIMITS.attemptMs + 1500 : 'answer');
    assert.ok(KEYED_LIMITS.attemptMs + 1500 < KEYED_LOG_ATTEMPT_MS);
    const r = await poisonCheck('0x' + '91'.repeat(20));
    assert.equal(r.verdict, 'no poisoning seen in this window');
    assert.equal(seen.free, 0, 'no read went to a node that refuses Cloudflare');
    assert.equal(keyedResting(RELAY), false);
  } finally { setKeyed({}); }
});

test('a log search the relay keeps holding is asked again on the relay, never rested, until the read\'s time runs out', async t => {
  setKeyed({RPC_KEYED: RELAY});
  try {
    let holds = 0;
    const seen = rails(t, (n, list) => list.some(c => c.method === 'eth_getLogs') && holds++ < 2 ? KEYED_LOG_ATTEMPT_MS + 1000 : 'answer');
    const r = await poisonCheck('0x' + '92'.repeat(20));
    assert.equal(r.verdict, 'no poisoning seen in this window');
    assert.equal(seen.free, 0);
    assert.equal(keyedResting(RELAY), false);
  } finally { setKeyed({}); }
});

test('income and worker reads wait out a busy relay (429, retry-after 1) instead of resting it', async t => {
  setKeyed({RPC_KEYED: RELAY});
  try {
    let seen = rails(t, n => n < 2 ? 'busy' : 'answer');
    assert.deepEqual(await incomeRpc([['eth_blockNumber', []]]), ['0x100000']);
    assert.equal(seen.free, 0, 'income: no fallback that refuses');
    assert.equal(keyedResting(RELAY), false);
    t.mock.restoreAll();
    seen = rails(t, n => n < 2 ? 'busy' : 'answer');
    assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]], ['https://free.test/']), ['0x100000']);
    assert.equal(seen.free, 0, 'rpcBatchRaw: no fallback that refuses');
    assert.equal(keyedResting(RELAY), false);
  } finally { setKeyed({}); }
});


test('a 429 that names a monthly or daily cap is an outage, never waited on as busy', async t => {
  setKeyed({RPC_KEYED: RELAY});
  try {
    let seen = rails(t, () => 'capped');
    await assert.rejects(incomeRpc([['eth_blockNumber', []]]));
    assert.ok(seen.relay <= 3, 'income: not asked again and again: ' + seen.relay);
    t.mock.restoreAll();
    seen = rails(t, () => 'capped');
    await assert.rejects(rpcBatchRaw([['eth_blockNumber', []]], ['https://free.test/']));
    assert.equal(seen.relay, 1, 'rpcBatchRaw: dropped after one capped answer');
  } finally { setKeyed({}); }
});
