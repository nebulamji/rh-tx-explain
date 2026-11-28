// tg-4d deep review §10.5: a stalled site can't leave a signed City Job write hanging; the answer says what to check
// before re-signing. And `arguments: null` on a job tool is a plain refusal, never a 500.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {CITY_WRITE_TIMEOUT, cityJobTool} from './worker.mjs';
// AbortSignal.timeout's timer doesn't hold Node's event loop open; this keeps the test process alive while it waits.
const alive = setInterval(() => {}, 1000); test.after(() => clearInterval(alive));
test('a City Job write times out with a clear next step', async () => {
  CITY_WRITE_TIMEOUT.ms = 200;
  const real = globalThis.fetch;
  globalThis.fetch = (u, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'}))));
  try {
    const t0 = Date.now(), r = await cityJobTool('take_job', {job: 'abc', wallet: '0x' + '1'.repeat(40), at: 1, signature: '0x' + '2'.repeat(130)});
    assert.ok(Date.now() - t0 < 2000, 'it did not hang');
    assert.match(r.error, /did not answer/); assert.match(r.next, /jobs_board|job status/);
    const m = await cityJobTool('take_job', {job: 'abc', wallet: '0x' + '1'.repeat(40)});
    assert.match(m.error, /did not answer/, 'the message step too');
  } finally { globalThis.fetch = real; CITY_WRITE_TIMEOUT.ms = 15000; }
});
test('arguments: null on a job tool is a refusal, not a 500', async () => {
  const real = globalThis.fetch; globalThis.fetch = async () => Response.json({message: 'New Jazz City job take', at: 1});
  let r; try { r = await worker.fetch(new Request('https://example.com/mcp?actions=on', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'take_job', arguments: null}})}), {}, {waitUntil: () => {}}); }
  finally { globalThis.fetch = real; }
  assert.equal(r.status, 200);
  const j = await r.json(); assert.ok(j.result, 'a JSON-RPC result, not an error page');
});
