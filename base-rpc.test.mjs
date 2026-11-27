import test from 'node:test';
import assert from 'node:assert/strict';
import {baseTrail} from './base.mjs';
test('a rate-limited batch is retried, not read as "Not an ERC-20"', async () => {
  const real = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (calls === 1) return new Response(JSON.stringify(body.map(c => ({jsonrpc: '2.0', id: c.id, error: {code: -32005, message: 'Rate limit exceeded'}}))));
    throw Error('stop after the retry');
  };
  try { await assert.rejects(baseTrail('0x00e25c310e9305cab0b75020bd8e9689e4586cbd'), e => !/Not an ERC-20/.test(e.message)); }
  finally { globalThis.fetch = real; }
  assert.ok(calls >= 2, 'the refused batch was retried');
});
