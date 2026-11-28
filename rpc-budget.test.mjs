// tg-4d deep review §10 nit: an RPC batch had no overall budget, so a hanging node failed a read only after 8 × 7 s.
// Now one batch gives up within RPC_BUDGET.ms, across every retry, and still says nothing was charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {RPC_BUDGET, rpcBatchRaw} from './worker.mjs';
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });
test('a hanging node fails the batch within the budget, not 8 × the attempt timeout', async () => {
  const saved = {...RPC_BUDGET}; RPC_BUDGET.ms = 600; RPC_BUDGET.attemptMs = 400;
  let calls = 0;
  globalThis.fetch = (url, init) => { calls++; return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'})))); };
  const t0 = Date.now(), keep = setInterval(() => {}, 50); // Node's AbortSignal.timeout timer doesn't hold the event loop
  try { await assert.rejects(rpcBatchRaw([['eth_blockNumber', []]], ['https://a', 'https://b']), /RPC unavailable/); }
  finally { Object.assign(RPC_BUDGET, saved); clearInterval(keep); }
  const took = Date.now() - t0;
  assert.ok(took < 1200, `gave up in ${took} ms`); assert.ok(calls >= 1 && calls <= 3, `${calls} attempts`);
});
test('a node that answers still answers, and a 429 is retried inside the budget', async () => {
  let n = 0;
  globalThis.fetch = async () => (++n === 1 ? new Response('busy', {status: 429}) : new Response(JSON.stringify([{jsonrpc: '2.0', id: 0, result: '0x10'}])));
  assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]], ['https://a']), ['0x10']); assert.equal(n, 2);
});
