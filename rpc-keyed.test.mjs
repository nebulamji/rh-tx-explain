// CITY READ LAYER step 1 (quant 12-02): keyed providers from the secret RPC_KEYED are tried first; the key never leaves.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rpcBatchRaw, setKeyed, proxyStateReset} from './worker.mjs';
import {KEYED_LIMITS, keyedResting} from './read-proxy.mjs';
import {rpc as incomeRpc} from './income.mjs';
const realFetch = globalThis.fetch, KEY_URL = 'https://rh-mainnet.example-provider.test/v2/SECRETKEY123';
const LIMITS0 = {...KEYED_LIMITS};
test.afterEach(() => { globalThis.fetch = realFetch; setKeyed({}); proxyStateReset(); Object.assign(KEYED_LIMITS, LIMITS0); });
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

// review 8fe2d90 P2-1: keyed nodes that hang never eat the budget; they rest, and the free nodes always get their turn
// Node's AbortSignal.timeout timer is unref'd: a ref'd timer keeps the test's event loop alive while a fetch hangs
const hang = init => new Promise((_, rej) => { const keep = setInterval(() => {}, 1000); init.signal.addEventListener('abort', () => { clearInterval(keep); rej(init.signal.reason ?? Error('aborted')); }); });
test('three hanging keyed nodes: the read still answers from a free node, and the next read never waits on them', async () => {
  KEYED_LIMITS.attemptMs = 60;
  const K = [1, 2, 3].map(n => `https://k${n}.example-provider.test/v2/SECRETKEY12${n}`), hosts = [];
  globalThis.fetch = async (u, init) => { hosts.push(K.includes(u) ? 'keyed' : new URL(u).host); return K.includes(u) ? hang(init) : answer(init.body); };
  setKeyed({RPC_KEYED: K.join(',')});
  const t0 = Date.now(); assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]]), ['0x10']);
  assert.ok(Date.now() - t0 < 1500, `answered in ${Date.now() - t0} ms`); assert.equal(hosts.filter(h => h === 'keyed').length, 3); assert.ok(K.every(u => keyedResting(u)));
  hosts.length = 0; assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]]), ['0x10']); assert.equal(hosts.filter(h => h === 'keyed').length, 0, 'resting nodes are skipped');
});

test('a keyed node with a bad key (401, not JSON-RPC) rests; after the rest a good answer clears it', async () => {
  KEYED_LIMITS.restMs = 20;
  let bad = true; const hosts = [];
  globalThis.fetch = async (u, init) => { hosts.push(u === KEY_URL ? 'keyed' : 'free'); if (u === KEY_URL && bad) return new Response('unauthorized', {status: 401}); return answer(init.body); };
  setKeyed({RPC_KEYED: KEY_URL});
  assert.deepEqual(await rpcBatchRaw([['eth_blockNumber', []]]), ['0x10']); assert.ok(keyedResting(KEY_URL));
  hosts.length = 0; await rpcBatchRaw([['eth_blockNumber', []]]); assert.ok(!hosts.includes('keyed'));
  await new Promise(r => setTimeout(r, 30)); bad = false; hosts.length = 0;
  await rpcBatchRaw([['eth_blockNumber', []]]); assert.equal(hosts[0], 'keyed'); assert.ok(!keyedResting(KEY_URL), 'a good answer ends the rest');
});

test('income\'s read: a hanging keyed node is capped and rests', async () => {
  KEYED_LIMITS.attemptMs = 60; globalThis.NJC_RPC_BACKOFF_MS = 0;
  globalThis.fetch = async (u, init) => (u === KEY_URL ? hang(init) : answer(init.body));
  setKeyed({RPC_KEYED: KEY_URL});
  try { const t0 = Date.now(); assert.deepEqual(await incomeRpc([['eth_blockNumber', []]]), ['0x10']); assert.ok(Date.now() - t0 < 1500); assert.ok(keyedResting(KEY_URL)); }
  finally { delete globalThis.NJC_RPC_BACKOFF_MS; }
});

test('review 8fe2d90 P3-1: a mixed-case key in the subdomain is redacted in either case', async () => {
  const {scrub} = await import('./read-proxy.mjs');
  setKeyed({RPC_KEYED: 'https://AbCdEfGhIjKlMnOp.provider.example/'});
  assert.equal(scrub('ENOTFOUND abcdefghijklmnop.provider.example and AbCdEfGhIjKlMnOp'), 'ENOTFOUND [keyed node].provider.example and [keyed node]');
});

test('review e9e5cf7 P3: dropped keyed nodes never use up the free nodes\' attempts', async () => {
  const K = [1, 2, 3].map(n => `https://k${n}.example-provider.test/v2/SECRETKEY12${n}`);
  const run = async keyedSrc => {
    let free = 0; globalThis.fetch = async u => { if (!K.includes(u)) free++; return new Response('busy', {status: 503}); };
    setKeyed({RPC_KEYED: keyedSrc}); proxyStateReset();
    await rpcBatchRaw([['eth_blockNumber', []]]).catch(() => null); return free;
  };
  const without = await run(''), withKeyed = await run(K.join(','));
  assert.ok(without > 1); assert.equal(withKeyed, without, 'the same free attempts with three failing keyed nodes');
});
