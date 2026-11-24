// BrainChain TaskBoard events, shaped on the live board (0xf728…d13e, chain 274663) as read 2026-11-24.
import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak_256} from '@noble/hashes/sha3';
import {brainchainWork, brainchainRecordForAgent, modelRecordFrom, boardEvents, modelId, BRAINCHAIN} from './brainchain.mjs';
import {gatherWork} from './work-sources.mjs';

const u = n => BigInt(n).toString(16).padStart(64, '0'), t = n => '0x' + u(n), at = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const TOPIC = {posted: '0x7c1c491e8c1a7f70f8859b23eac675ac153697f160a98688e35aecdea187174f', hired: '0x7f7a82d4575241f009e05a1e1f78161e77964fe144f4a97535e78e8d253e4d06',
  paid: '0x57f4a57e16c2fbdacaa6cde8b489009fccc2eb26f17a4575009518349ca080d9', refunded: '0x9ec89eb93e58f08b12aa171f67e14befc803eacf239f3e5592af898989ae3804'};
const POSTER = '0x' + '9'.repeat(40), WORKER = '0x' + 'a'.repeat(40), CLAUDE = modelId('claude'), GPT = modelId('gpt');
const later = Math.floor(Date.now() / 1000) + 86400;
function posted(id, bounty, briefURI, brief = '') {
  const s = Buffer.from(briefURI), hash = hex(keccak_256(new TextEncoder().encode(brief)));
  const data = '0x' + u(bounty) + u(later) + hash.slice(2) + u(128) + u(s.length) + s.toString('hex').padEnd(Math.ceil(s.length / 32) * 64, '0');
  return {topics: [TOPIC.posted, t(id), at(POSTER)], data, blockNumber: '0x400'};
}
const brief = JSON.stringify({title: 'Review an MCP server release https://x.example', brief: 'Check it.', levels: ['good', 'bad'], passIndex: 0});
const LOGS = {
  posted: [posted(1, 1_000000, 'data:application/json;base64,' + Buffer.from(brief).toString('base64'), brief), posted(2, 2_000000, 'ipfs://x'), posted(3, 500000, 'ipfs://y'), posted(4, 750000, 'ipfs://z')],
  hired: [{topics: [TOPIC.hired, t(2), CLAUDE, t(41)], data: '0x'}, {topics: [TOPIC.hired, t(3), CLAUDE, t(42)], data: '0x'}],
  paid: [{topics: [TOPIC.paid, t(2), CLAUDE, at(WORKER)], data: '0x' + u(2_000000) + u(60000)}],
  refunded: [{topics: [TOPIC.refunded, t(3), at(POSTER)], data: '0x' + u(500000) + u(2)}, {topics: [TOPIC.refunded, t(4), at(POSTER)], data: '0x' + u(750000) + u(0)}],
};
const CARD = {name: 'Claude on BrainChain', brainchain: {model: 'claude'}, registrations: [{agentRegistry: 'eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', agentId: 20424}]};
const fetcher = async (url, init) => {
  if (url === BRAINCHAIN.rpc) {
    const calls = JSON.parse(init.body), name = Object.fromEntries(Object.entries(TOPIC).map(([k, v]) => [v, k]));
    return Response.json(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: LOGS[name[c.params[0].topics[0]]]})));
  }
  if (url === 'https://usebrainchain.com/agents/claude.json') return Response.json(CARD);
  if (url === 'https://evil.example/agents/claude.json') return Response.json(CARD);
  throw Error('offline: ' + url);
};

test('events decode: id, poster, bounty, brief URI; model and decision on a hire; bounty and fee on a payment', async () => {
  const ev = await boardEvents(fetcher);
  assert.deepEqual(ev.posted.map(p => [p.id, p.poster, p.bounty]), [[1, POSTER, 1000000n], [2, POSTER, 2000000n], [3, POSTER, 500000n], [4, POSTER, 750000n]]);
  assert.match(ev.posted[0].briefURI, /^data:application\/json;base64,/);
  assert.deepEqual(ev.hired[0], {id: 2, model: CLAUDE, decisionId: 41});
  assert.deepEqual(ev.paid[0], {id: 2, model: CLAUDE, account: WORKER, bounty: 2000000n, fee: 60000n});
  assert.deepEqual(ev.refunded.map(r => [r.id, r.reason]), [[3, 2], [4, 0]]);
});

test('only a task neither hired nor refunded is open work; its inline brief is hash-checked and its text is clipped', async () => {
  const w = await brainchainWork(fetcher);
  assert.equal(w.rows.length, 1);
  assert.equal(w.rows[0].board, 'BrainChain'); assert.equal(w.rows[0].pay, '1 USDG (BrainChain)');
  assert.equal(w.rows[0].title, 'Review an MCP server release'); // link stripped, hash matched (no "unverified")
  assert.match(w.proof, /1 of 4 BrainChain tasks paid on chain/);
});

test('a model record counts its payments, and refunds only for tasks it was hired on', async () => {
  const ev = await boardEvents(fetcher), r = modelRecordFrom(ev, CLAUDE);
  assert.equal(r.tasksHired, 2); assert.equal(r.paid, 1); assert.equal(r.refunded, 1); assert.equal(r.inProgress, 0);
  assert.equal(r.receivedUsdg, 1.94); assert.deepEqual(r.paidTo, [WORKER]);
  assert.deepEqual(r.recent, [{task: 3, outcome: 'refunded', hireDecision: 42}, {task: 2, outcome: 'paid', hireDecision: 41}]);
  assert.equal(modelRecordFrom(ev, GPT).tasksHired, 0); // the reason-0 refund (no hire) counts for no model
});

test('a title gets the record only from BrainChain\'s own card naming that agent id', async () => {
  const r = await brainchainRecordForAgent(20424, 'https://usebrainchain.com/agents/claude.json', fetcher);
  assert.equal(r.model, 'claude'); assert.equal(r.paid, 1); assert.match(r.source, /BrainChain's own record/);
  assert.equal(await brainchainRecordForAgent(20424, 'https://evil.example/agents/claude.json', fetcher), null);
  assert.equal(await brainchainRecordForAgent(99999, 'https://usebrainchain.com/agents/claude.json', fetcher), null);
});

test('the work board lists BrainChain as a source with its proof', async () => {
  const w = await gatherWork({fetcher: async (url, init) => url === BRAINCHAIN.rpc ? fetcher(url, init) : Promise.reject(Error('offline'))});
  const s = w.sources.find(x => x.name === 'BrainChain tasks');
  assert.ok(s); assert.match(JSON.stringify(s), /paid on chain/);
  assert.ok(w.jobs.some(j => j.board === 'BrainChain'));
});
