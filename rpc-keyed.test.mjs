// CITY READ LAYER step 1 (quant 12-02): keyed providers from the secret RPC_KEYED are tried first; the key never leaves.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rpcBatchRaw, setKeyed, proxyStateReset} from './worker.mjs';
import {rpc as incomeRpc} from './income.mjs';
const realFetch = globalThis.fetch, KEY_URL = 'https://rh-mainnet.example-provider.test/v2/SECRETKEY123';
test.afterEach(() => { globalThis.fetch = realFetch; setKeyed({}); proxyStateReset(); });
const answer = body => new Response(JSON.stringify(JSON.parse(body).map(c => ({jsonrpc: '2.0', id: c.id, result: '0x10'}))));

test('no RPC_KEYED: nothing changes', async () => {
  const hosts = []; globalThis.fetch = async (u, init) => { hosts.push(new URL(u).host); return answer(init.body); };
  setKeyed({}); await rpcBatchRaw([['eth_blockNumber', []]]);
  assert.ok(!hosts.includes('rh-mainnet.example-provider.test'));
});

test('a keyed node is asked first; a 429 there moves on to the free nodes', async () => {
  const hosts = []; let keyedFails = false;
  globalThis.fetch = async (u, init) => { hosts.push(new URL(u).host); if (u === KEY_URL && keyedFails) return new Response('busy', {status: 429}); return answer(init.body); };
  setKeyed({RPC_KEYED: KEY_URL + ', not-a-url , http://plain.example'});
  assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]]), ['0x10']); assert.equal(hosts[0], 'rh-mainnet.example-provider.test');
  keyedFails = true; hosts.length = 0;
  assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]]), ['0x10']); assert.equal(hosts[0], 'rh-mainnet.example-provider.test'); assert.ok(hosts.length > 1, 'then the next node');
});

test('a keyed node that refuses a wide log range hands it on; the free node\'s own refusal still ends the read for the caller to split', async () => {
  const hosts = [];
  globalThis.fetch = async (u, init) => { hosts.push(u === KEY_URL ? 'keyed' : new URL(u).host);
    const body = JSON.parse(init.body);
    if (u === KEY_URL) return new Response(JSON.stringify(body.map(c => ({jsonrpc: '2.0', id: c.id, error: {code: -32600, message: 'eth_getLogs block range too large for ' + KEY_URL}}))));
    return answer(init.body); };
  setKeyed({RPC_KEYED: KEY_URL});
  assert.deepEqual(await rpcBatchRaw([['eth_getLogs', [{}]]]), ['0x10']); assert.deepEqual(hosts.slice(0, 2).length, 2);
});

test('the key never appears in a message', async () => {
  globalThis.fetch = async u => { if (u === KEY_URL) throw Error('connect failed to ' + KEY_URL); return new Response('nope', {status: 503}); };
  setKeyed({RPC_KEYED: KEY_URL});
  const err = await rpcBatchRaw([['eth_blockNumber', []]], ['https://rpc.mainnet.chain.robinhood.com']).catch(e => e);
  assert.ok(err instanceof Error); assert.ok(!String(err.message).includes('SECRETKEY123'), err.message);
  globalThis.NJC_RPC_BACKOFF_MS = 0;
  const err2 = await incomeRpc([['eth_blockNumber', []]]).catch(e => e);
  delete globalThis.NJC_RPC_BACKOFF_MS;
  assert.ok(!String(err2?.message).includes('SECRETKEY123'), String(err2?.message));
});

test('income\'s reads ask the keyed node first too', async () => {
  const hosts = []; globalThis.fetch = async (u, init) => { hosts.push(u === KEY_URL ? 'keyed' : new URL(u).host); return answer(init.body); };
  setKeyed({RPC_KEYED: KEY_URL});
  assert.deepEqual(await incomeRpc([['eth_blockNumber', []]]), ['0x10']); assert.equal(hosts[0], 'keyed');
});

test('a provider message that echoes only the key, or a query-string key, is redacted too', async () => {
  const {scrub} = await import('./read-proxy.mjs');
  setKeyed({RPC_KEYED: KEY_URL + ',https://other.example-provider.test/rpc?apikey=QKEY0987654321zz'});
  assert.equal(scrub('invalid API key SECRETKEY123 for this plan'), 'invalid API key [keyed node] for this plan');
  assert.equal(scrub('bad key QKEY0987654321zz'), 'bad key [keyed node]');
  assert.equal(scrub('failed ' + KEY_URL), 'failed [keyed node]');
  assert.equal(scrub('rh-mainnet v2 rpc'), 'rh-mainnet v2 rpc', 'short path parts are left alone');
  setKeyed({RPC_KEYED: 'https://k3y0123456789abcdefg.rpc.example-provider.test/'});
  assert.equal(scrub('unauthorized: k3y0123456789abcdefg'), 'unauthorized: [keyed node]', 'a key in the subdomain (shell P3)');
});
