// laptop 12-08 8:46 PM: the wallet quantum check is never called open source (and carries no repo link) until
// github.com/newjazzcity/wallet-pq-check is public. Restore the words, and flip this test, when qvault posts it public.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {WALLET_PQ_TOOL} from './pq-check.mjs';
const CLAIM = /open[- ]?source|github|npx|\brepo\b|MIT licen/i;

test('wallet_pq_check: no open-source claim or repo link in llms.txt or the tool description', async () => {
  const llms = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  const line = llms.split('\n').find(l => l.startsWith('- wallet_pq_check('));
  assert.ok(line, 'llms.txt lists wallet_pq_check');
  assert.doesNotMatch(line, CLAIM);
  assert.match(line, /Free\.$/);
  assert.doesNotMatch(JSON.stringify(WALLET_PQ_TOOL), CLAIM);
});
