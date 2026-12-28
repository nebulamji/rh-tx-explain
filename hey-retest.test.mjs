// HEY Research review (11-26) retest: F-3 (a node error is never read as an empty answer) and the informational notes
// I-2 (base64 "null" payment header), I-3 (a network never offered), I-6 (fractional days). Mocked chain and facilitators only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import worker, {transferRead} from './worker.mjs';
import {readChain} from './poison.mjs';
import {incompleteRead} from './paid-complete.mjs';
import {RELEASE_ALL} from './check-hold.mjs';

const A = '0x' + '1'.repeat(40), TX = '0x' + '2'.repeat(64);
let mode = 'error', verified = 0, settled = 0;
const answer = x => {
  if (x.method === 'eth_chainId') return '0x1237';
  if (x.method === 'eth_getBlockByNumber') return {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
  if (x.method === 'eth_call' && String(x.params?.[0]?.data).startsWith('0x6352211e')) return '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
  if (x.method === 'eth_getCode') return x.params[0].toLowerCase() === A ? '0x6080' : '0x';
  if (x.method === 'eth_blockNumber') return '0x1000000';
  return undefined;
};
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; return Response.json({isValid: true}); }
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TX, payer: A}); }
  const body = JSON.parse(init.body), arr = Array.isArray(body) ? body : [body];
  const out = arr.map(x => { const v = answer(x); if (v !== undefined) return {jsonrpc: '2.0', id: x.id, result: v};
    if (mode === 'revert' && x.method === 'eth_call') return {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted'}};
    if (mode === 'error') return {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'synthetic node error'}};
    return {jsonrpc: '2.0', id: x.id, result: x.method === 'eth_getLogs' ? [] : '0x' + '0'.repeat(64)}; });
  return Response.json(Array.isArray(body) ? out : out[0]);
};

test('F-3: a node error on a call fails the read; an execution revert is still the call\'s own answer', async () => {
  mode = 'error'; await assert.rejects(transferRead(A), /RPC call failed .*nothing was charged/);
  await assert.rejects(readChain([['eth_getLogs', [{address: A}]]]), /unavailable right now; nothing was charged/);
  mode = 'revert'; const r = await transferRead(A);
  assert.equal(r.owner, null); assert.match(r.verdict, /no owner\(\) on this contract/);
  assert.deepEqual(await readChain([['eth_call', [{to: A, data: '0x8da5cb5b'}, 'latest']]]), [null]);
});

const ENV = {...RELEASE_ALL, CITY_WALLET: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', QDB: d1(new DatabaseSync(':memory:'))}; // released checks (check-hold.mjs)
const b64 = s => Buffer.from(s).toString('base64');
const paidGet = (path, header) => worker.fetch(new Request('https://f.example/x402/' + path, {headers: {'x-payment': header}}), ENV, {waitUntil: () => {}});

test('F-3 end to end: poison-check and transfer-read on an erroring node are refused and never settled', async () => {
  mode = 'error';
  for (const [i, path] of ['poison-check?address=' + A, 'transfer-read?contract=' + A].entries()) {
    verified = settled = 0;
    const r = await paidGet(path, b64(JSON.stringify({x402Version: 1, network: 'robinhood', payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, validBefore: '9999999999', nonce: '0x' + (i + 7).toString(16).padStart(64, '0')}}})));
    assert.equal(r.status, 400, path); assert.match((await r.json()).error, /nothing was charged/); assert.equal(settled, 0, path);
  }
});

test('I-2: an X-PAYMENT that decodes to null is a 402 "Bad payment header", not a 500', async () => {
  mode = 'ok'; verified = 0;
  for (const h of [b64('null'), b64('[]'), b64('7')]) { const r = await paidGet('poison-check?address=' + A, h); assert.equal(r.status, 402); assert.match((await r.json()).error, /Bad payment header/); }
  assert.equal(verified, 0);
});

test('I-3: a payment on a network the read never offered is refused locally; no facilitator is asked', async () => {
  mode = 'ok'; verified = 0;
  const r = await paidGet('poison-check?address=' + A, b64(JSON.stringify({x402Version: 1, network: 'ethereum', payload: {signature: '0x', authorization: {from: A, nonce: '0x01'}}})));
  assert.equal(r.status, 402); assert.match((await r.json()).error, /Network ethereum was not offered/); assert.equal(verified, 0);
});

test('a partial list (income_read\'s unread parts) is an incomplete read, never charged', () => {
  assert.equal(incompleteRead({partial: ['outgoing transfers']}), true); assert.equal(incompleteRead({partial: []}), false);
});

// The official node refuses an OR topic list over 100,000 blocks ("send one value per position"): rpcBatch sends one query
// per value and merges the answers back in chain order, so wide reads (transfer-read, contract-changes) read every event.
import {splitOrTopics} from './worker.mjs';
test('an OR topic list becomes one query per value (every position), and single-value queries pass through', () => {
  const q = splitOrTopics(['eth_getLogs', [{address: '0xa', fromBlock: '0x1', toBlock: 'latest', topics: [['0x1', '0x2'], null, ['0x3', '0x4']]}]]);
  assert.deepEqual(q.map(c => c[1][0].topics), [['0x1', null, '0x3'], ['0x1', null, '0x4'], ['0x2', null, '0x3'], ['0x2', null, '0x4']]);
  assert.ok(q.every(c => c[1][0].address === '0xa' && c[1][0].fromBlock === '0x1'));
  const one = ['eth_getLogs', [{address: '0xa', topics: ['0x1']}]]; assert.deepEqual(splitOrTopics(one), [one]);
  const call = ['eth_call', [{to: '0xa', data: '0x'}, 'latest']]; assert.deepEqual(splitOrTopics(call), [call]);
});
test('transfer-read sends one query per ownership event and merges them in chain order', async () => {
  const seen = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body);
    return Response.json(body.map(x => { seen.push(x.params?.[0]?.topics);
      if (x.method === 'eth_getLogs') { const t = x.params[0].topics[0]; return {jsonrpc: '2.0', id: x.id, result: t.startsWith('0x38d1') ? [{topics: [t, '0x' + '0'.repeat(24) + 'aa'.repeat(20), '0x' + '0'.repeat(24) + 'bb'.repeat(20)], blockNumber: '0x20', logIndex: '0x1', transactionHash: TX}] : [{topics: [t, '0x' + '0'.repeat(64), '0x' + '0'.repeat(24) + 'aa'.repeat(20)], blockNumber: '0x10', logIndex: '0x0', transactionHash: TX}]}; }
      if (x.method === 'eth_blockNumber') return {jsonrpc: '2.0', id: x.id, result: '0x1000000'};
      if (x.method === 'eth_getCode') return {jsonrpc: '2.0', id: x.id, result: '0x6080'};
      return {jsonrpc: '2.0', id: x.id, result: '0x' + '0'.repeat(24) + (x.params[0].data === '0x8da5cb5b' ? 'aa'.repeat(20) : 'bb'.repeat(20))}; })); };
  try { const r = await transferRead(A);
    assert.equal(seen.filter(t => Array.isArray(t) && Array.isArray(t[0])).length, 0, 'no OR list reaches the node');
    assert.deepEqual(r.events.map(e => e.block), [16, 32]); assert.equal(r.transferOpen, true); assert.ok(r.startedAt);
  } finally { globalThis.fetch = real; }
});
