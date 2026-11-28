import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {upochRead, upochPlan, UPOCH} from './upoch.mjs';

const word = n => BigInt(n).toString(16).padStart(64, '0');
const hex = (...values) => '0x' + values.map(word).join('');
const block = '0x123';
const chain = simulate => async calls => {
  if (calls[0][0] === 'eth_blockNumber') return [block];
  const [result, code, contractCode = '0x6080'] = await simulate(calls);
  return [result, code, contractCode];
};
const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3uudj7j5fno2df7fgghsosqsy';
const from = '0x' + '12'.repeat(20);

test('Upoch reads a workflow and checkpoint, with sequence zero and precise integers', async () => {
  const id = '9007199254740993';
  const status = await upochRead({workflowId: id}, async calls => {
    if (calls[0][0] === 'eth_blockNumber') return [block];
    assert.ok(calls.every(([method, [tx, at]]) => method === 'eth_call' && at === block && tx.to === UPOCH && tx.data.endsWith(word(id))));
    return [hex(32, from, 0, 1, 2, 0, 0, 3600, 3600, 3600, 1, 0, 9, 8, 448, 0), hex(0)];
  });
  assert.equal(status.workflowId, id);
  assert.equal(status.workflow.owner, from);
  assert.equal(status.workflow.headSequence, '0');
  assert.equal(status.workflow.paused, true);
  assert.equal(status.workflow.ownerApprovalRequired, false);
  assert.equal(status.workflow.ownerFallbackDelaySeconds, '0');
  assert.match(status.tokenWarning, /fake USDG/i);
  assert.equal(status.workflow.activeProposalId, '0');
  const record = await upochRead({workflowId: id, sequence: '0'}, async ([[method, [tx]]]) => {
    assert.equal(method, 'eth_call');
    assert.ok(tx.data.endsWith(word(id) + word(0)));
    return [hex(9, 0, 0, 1, 2, 3, from, 123)];
  });
  assert.equal(record.checkpoint.hash, hex(9));
  assert.equal(record.checkpoint.submitter, from);
  assert.equal(record.checkpoint.timestamp, '123');
  assert.match(record.tokenWarning, /fake USDG/i);
  assert.equal((await upochRead({workflowId: id}, async calls => calls[0][0] === 'eth_blockNumber' ? [block] : ['0x', hex(0)])).status, 'refused');
});

test('Upoch builds fixed checkpoint calldata and returns it only after a successful simulation', async () => {
  const args = {workflowId: '2', action: 'checkpoint', from, parentHash: hex(1), stateHash: hex(2), traceHash: hex(3), dataURI: 'ipfs://' + cid};
  const expected = '0x6be7aa86' + [2, 1, 2, 3, 160, args.dataURI.length].map(word).join('') +
    Buffer.from(args.dataURI).toString('hex').padEnd(192, '0');
  const r = await upochPlan({...args, to: from, value: '0x99'}, chain(async calls => {
    assert.deepEqual(calls, [['eth_call', [{from, to: UPOCH, value: '0x0', data: expected}, block]], ['eth_getCode', [from, block]], ['eth_getCode', [UPOCH, block]]]);
    return [hex(5), '0x'];
  }));
  assert.deepEqual(r.transaction, {chainId: 4663, from, to: UPOCH, value: '0x0', data: expected});
  assert.equal(r.execution, false);
  assert.equal(r.custody, false);
  for (const bad of [null, '0x', '0x1234']) {
    const refused = await upochPlan(args, chain(async () => [bad, '0x']));
    assert.equal(refused.status, 'refused');
    assert.equal(refused.transaction, undefined);
  }
  const invalid = await upochPlan({...args, dataURI: 'https://example.com/private'}, () => assert.fail('No RPC needed'));
  assert.equal(invalid.status, 'refused');
});

test('Upoch pause and unpause use only the supplied wallet and fixed contract', async () => {
  for (const action of ['pause', 'unpause']) {
    const ready = await upochPlan({workflowId: '2', from, action}, chain(async () => ['0x', '0x']));
    assert.equal(ready.status, 'ready');
    assert.equal(ready.transaction.from, from);
    assert.equal(ready.transaction.to, UPOCH);
    const refused = await upochPlan({workflowId: '2', from, action}, chain(async () => [null, '0x']));
    assert.equal(refused.transaction, undefined);
  }
});

test('MCP finds both Upoch tools, exposes the free read and gates unsigned plans', async () => {
  const invoke = async (method, params, query = '') => {
    const req = new Request('https://example.com/mcp' + query, {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
    return (await (await worker.fetch(req, {MCP_ACTIONS: 'enforce'}, {waitUntil() {}})).json()).result;
  };
  const list = await invoke('tools/list', {}, '?full=1');
  assert.equal(list.tools.find(t => t.name === 'upoch_read')?.annotations.readOnlyHint, true);
  assert.ok(!list.tools.some(t => t.name === 'upoch_plan'));
  const found = await invoke('tools/call', {name: 'find_tool', arguments: {query: 'upoch'}});
  const names = found.structuredContent.tools.map(t => t.name);
  assert.ok(names.includes('upoch_read'));
  assert.ok(names.includes('upoch_plan'));
  const read = await invoke('tools/call', {name: 'run_tool', arguments: {name: 'upoch_read'}});
  assert.equal(read.structuredContent.contract, UPOCH);
  assert.equal(read.structuredContent.publicApiDocs, 'https://upoch.tech/docs/verified');
  const params = {name: 'run_tool', arguments: {name: 'upoch_plan', arguments: {workflowId: '2', action: 'pause', from}}};
  const blocked = await invoke('tools/call', params);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /actions=on/);
});

test('Upoch registration uses separate roles and checks the unsigned transaction', async () => {
  const args = {action: 'register', from, executors: ['0x' + '34'.repeat(20)], name: 'Demo'};
  const result = await upochPlan(args, chain(async ([[method, [tx]]]) => {
    assert.equal(method, 'eth_call');
    assert.equal(tx.from, from);
    assert.equal(tx.to, UPOCH);
    assert.equal(tx.value, '0x0');
    assert.ok(tx.data.includes(word(args.executors[0])));
    return [hex(15), '0x'];
  }));
  assert.equal(result.status, 'ready');
  assert.match(result.effect, /Recovery requires the owner/);
  assert.deepEqual(result.registration.executors, args.executors);
  assert.equal(result.registration.policy.ownerApprovalRequired, true);
  const denied = await upochPlan({...args, guardians: args.executors}, () => assert.fail('No RPC needed'));
  assert.equal(denied.status, 'refused');
  assert.equal(denied.transaction, undefined);
});

test('Upoch accepts checkpoint file paths and handles invalid hash prefixes as refusals', async () => {
  const args = {workflowId: '2', action: 'checkpoint', from, parentHash: hex(1), stateHash: hex(2), traceHash: hex(3),
    dataURI: 'ipfs://' + cid + '/checkpoint.enc'};
  const valid = await upochPlan(args, chain(async () => [hex(5), '0x']));
  assert.equal(valid.status, 'ready');
  const invalid = await upochPlan({...args, traceHash: args.traceHash.toUpperCase()}, () => assert.fail('No RPC needed'));
  assert.equal(invalid.status, 'refused');
  for (const dataURI of ['ar://a', 'ipfs://notacid', 'ipfs://b' + 'a'.repeat(58), 'ipfs://' + cid + '/../file.enc', 'ipfs://' + cid + '/%2e%2e/file.enc']) {
    assert.equal((await upochPlan({...args, dataURI}, () => assert.fail('No RPC needed'))).status, 'refused');
  }
});

test('Upoch gives contract wallets a call to execute through their wallet', async () => {
  const args = {workflowId: '2', from, action: 'pause'};
  const plan = await upochPlan(args, chain(async () => ['0x', '0x6080']));
  assert.equal(plan.status, 'ready');
  assert.equal(plan.transaction, undefined);
  assert.equal(plan.walletCall.from, from);
  assert.equal((await upochPlan(args, chain(async () => ['0x', '0x', '0x']))).status, 'refused');
  assert.match(plan.next, /use your smart wallet/);
  assert.equal((await upochPlan(args, chain(async () => ['0x', null]))).status, 'refused');
});
