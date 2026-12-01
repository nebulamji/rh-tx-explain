// record_action through the real worker (plan 11-27 P1-8): the MCP lists it, llms.txt and OpenAPI name it, POST
// /cat/{N}/record/actions writes a Bull release into a Cat's wallet and refuses a hash that proves nothing. Synthetic chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

const word = n => BigInt(n).toString(16).padStart(64, '0'), pad = a => '0x' + a.slice(2).padStart(64, '0');
const ACCT = '0x' + '4c'.repeat(20), USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', BULL = '0x7ab58faae65efcf0037635382caa546eac233da6';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const H = k => '0x' + k.repeat(64).slice(0, 64);
// Bull's payout Transfer + its own Released(id, payee), as real releases carry (a bare Transfer from Bull may be a refund)
const bullLogs = v => [{address: USDG, topics: [TRANSFER, pad(BULL), pad(ACCT)], data: '0x' + word(v)}, {address: BULL, topics: ['0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392', '0x' + word(1), pad(ACCT)], data: '0x' + word(v)}];
const receipts = {[H('1')]: {status: '0x1', to: BULL, blockNumber: '0x99', logs: [{address: USDG, topics: [TRANSFER, pad(BULL), pad(ACCT)], data: '0x' + word(5_000_000)},
  {address: BULL, topics: ['0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392', '0x' + word(12), pad(ACCT)], data: '0x' + word(5_000_000)}]}, // Bull's payout Transfer + its own Released(id, payee), as real releases carry
  [H('2')]: {status: '0x1', to: '0x' + '77'.repeat(20), blockNumber: '0x9a', logs: [{address: USDG, topics: [TRANSFER, pad('0x' + '77'.repeat(20)), pad(ACCT)], data: '0x' + word(1)}]}};
globalThis.fetch = async (input, init) => {
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getTransactionReceipt' ? receipts[x.params[0]] || null
    : x.method === 'eth_getBlockByNumber' ? {timestamp: '0x6b000000', number: x.params[0]} : x.method === 'eth_getLogs' ? []
    : x.method === 'eth_call' ? '0x' + '0'.repeat(24) + ACCT.slice(2) : null});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:'))}, origin = 'https://fixture.example';
const mcp = async (msg, q = '') => (await worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...msg})}), env, {})).json();
const post = (n, body) => worker.fetch(new Request(`${origin}/cat/${n}/record/actions`, {method: 'POST', body: JSON.stringify(body)}), env, {});

test('record_action is on the MCP, and llms.txt and the OpenAPI document name it', async () => {
  const t = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result.tools.find(x => x.name === 'record_action'); // declares itself an action (#242)
  assert.ok(t); assert.deepEqual(t.inputSchema.required, ['cat', 'tx']);
  const llms = await (await worker.fetch(new Request(origin + '/llms.txt'), env, {})).text();
  assert.ok(llms.includes('record_action(') && llms.includes('/cat/{N}/record/actions'));
  const api = await (await worker.fetch(new Request(origin + '/openapi.json'), env, {})).json();
  assert.ok(api.paths['/cat/{N}/record/actions']?.post);
});
test('POST writes a Bull release into Cat #42\'s wallet once; a stranger\'s dust and a bad hash are refused', async () => {
  const r = await post(42, {tx: H('1')}), j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.recorded, true); assert.equal(j.kind, 'escrow-release'); assert.equal(j.place, 'bull-square');
  assert.equal(j.wallet, ACCT); assert.match(j.record, /\/cat\/42\/record$/);
  assert.equal((await (await post(42, {tx: H('1')})).json()).already, true);
  const dust = await post(42, {tx: H('2')}); assert.equal(dust.status, 422); assert.equal((await dust.json()).written, false);
  assert.equal((await post(42, {tx: 'nope'})).status, 400);
  assert.equal((await post(42, {tx: H('1'), place: 'nowhere'})).status, 400);
  const list = await (await worker.fetch(new Request(`${origin}/cat/42/record/actions`), env, {})).json();
  assert.equal(list.actions.length, 1); assert.equal(list.actions[0].verified, true);
  const call = await mcp({method: 'tools/call', params: {name: 'record_action', arguments: {cat: 42, tx: H('2')}}});
  assert.equal(call.result.isError, true); assert.match(call.result.content[0].text, /Nothing was written/);
});
test('Codex #235: 61 concurrent writes for one Cat: 60 are written and one gets 429 (the slot is reserved before any await)', async () => {
  const hx = i => '0x' + i.toString(16).padStart(64, '0');
  for (let i = 1; i <= 61; i++) receipts[hx(0xb000 + i)] = {status: '0x1', to: BULL, blockNumber: '0xa0', logs: bullLogs(i)};
  const rs = await Promise.all(Array.from({length: 61}, (_, i) => post(43, {tx: hx(0xb001 + i)})));
  const codes = rs.map(r => r.status);
  assert.equal(codes.filter(c => c === 200).length, 60); assert.equal(codes.filter(c => c === 429).length, 1);
  const again = await post(43, {tx: hx(0xb001)}); assert.equal(again.status, 429, 'the hour is full');
});
test('Codex #235: 20 concurrent writes of the same new tx: one row, one recorded, 19 already; the slots come back', async () => {
  const hx = '0x' + 'e7'.repeat(32);
  receipts[hx] = {status: '0x1', to: BULL, blockNumber: '0xb0', logs: bullLogs(7)};
  const js = await Promise.all(Array.from({length: 20}, () => post(44, {tx: hx}).then(r => r.json())));
  assert.equal(js.filter(j => j.recorded === true).length, 1); assert.equal(js.filter(j => j.already === true).length, 19);
  for (let i = 0; i < 59; i++) receipts['0x' + (0xd000 + i).toString(16).padStart(64, '0')] = {status: '0x1', to: BULL, blockNumber: '0xb1', logs: bullLogs(i + 1)};
  const more = await Promise.all(Array.from({length: 59}, (_, i) => post(44, {tx: '0x' + (0xd000 + i).toString(16).padStart(64, '0')}).then(r => r.status)));
  assert.equal(more.filter(c => c === 200).length, 59, 'the 19 duplicates did not use up the hour (1 + 59 = 60 writes)');
});
test('Codex #235 r3: a flood of bad Cat numbers never resets a full Cat\'s hour', async () => {
  const hx = i => '0x' + (0xf000 + i).toString(16).padStart(64, '0');
  for (let i = 0; i < 61; i++) receipts[hx(i)] = {status: '0x1', to: BULL, blockNumber: '0xc0', logs: bullLogs(i + 1)};
  const first = await Promise.all(Array.from({length: 60}, (_, i) => post(46, {tx: hx(i)}).then(r => r.status)));
  assert.equal(first.filter(c => c === 200).length, 60);
  for (const bad of [0, 5679, 99999, -1, 'x']) for (let k = 0; k < 450; k++) await mcp({method: 'tools/call', params: {name: 'record_action', arguments: {cat: bad, tx: hx(k % 60)}}});
  assert.equal((await post(46, {tx: hx(60)})).status, 429, 'still full after 2,250 bad requests');
});
