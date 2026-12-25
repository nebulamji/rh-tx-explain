// The box mint sender's core (mint-sender.mjs) over a fake RPC: batches of 100, one retry after 150 ms on 429, hashes computed
// locally, receipts read as minted or reverted, --dry never sends, the clock sync never fires before the chain reaches the
// start, and the check before firing aborts a job whose stage moved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {fireAll, SEND_NODES, pollReceipts, noSend, waitForStart, offsetBound, recheck, checkBeforeFire, checkWallets, prefireDecisions, resimulate, paymentStillGood, feeReason, chunkDecisions, settlePayments, guardsMissing, GUARDED_SCRIPTS, simulate, txHash, revertReason,
  lockActive, writeLock, clearLock, withGuard, LOCK_GUARDS, LOCK_GUARD_MARK} from './mint-sender.mjs';
import {mkdtempSync, writeFileSync, readFileSync, renameSync, unlinkSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {USDG_CHECKSUM} from './mint-queue.mjs';
import {decodeMintTx} from './mint-queue.mjs';
import {fakeChain, signTx, key, addressOf, NFT, START, PRICE, VIEM_AUTH} from './mint-fixture.mjs';

const fakeRaws = n => Array.from({length: n}, (_, i) => '0x02' + i.toString(16).padStart(6, '0'));
// A fake node: answers each eth_sendRawTransaction with its hash; `plan` can make a request answer 429 or an error.
function fakeNode(plan = () => null) {
  const posts = [];
  const post = async body => { posts.push(body); const n = posts.length, forced = plan(n, body);
    if (forced?.status) return forced;
    return {status: 200, json: body.map(x => forced?.errorFor?.(x) ? {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: forced.errorFor(x)}}
      : {jsonrpc: '2.0', id: x.id, result: '0x' + bytesToHex(keccak_256(hexToBytes(x.params[0].slice(2))))})}; };
  return {post, posts};
}

test('fires every raw in JSON-RPC batches of 100, all at once, and computes each hash itself', async () => {
  const node = fakeNode(), raws = fakeRaws(250);
  const out = await fireAll(raws, {post: node.post, sleep: async () => {}});
  assert.deepEqual(node.posts.map(b => b.length), [100, 100, 50]);
  assert.ok(node.posts.flat().every(x => x.method === 'eth_sendRawTransaction' && x.jsonrpc === '2.0'));
  assert.deepEqual(node.posts.flat().map(x => x.params[0]), raws, 'each raw once, in order');
  assert.equal(out.length, 250); assert.ok(out.every(o => o.sent));
  assert.equal(out[7].hash, txHash(raws[7])); assert.equal(out[7].hash, '0x' + bytesToHex(keccak_256(hexToBytes(raws[7].slice(2)))));
  // 500 raws are five requests, the window measured on the official node
  const five = fakeNode(); await fireAll(fakeRaws(500), {post: five.post}); assert.equal(five.posts.length, 5);
});

test('a batch refused with 429 is retried once after 150 ms; refused again, its raws are recorded as failed', async () => {
  const waits = [];
  const once = fakeNode(n => n === 1 ? {status: 429, json: null} : null);
  const r1 = await fireAll(fakeRaws(100), {post: once.post, sleep: async ms => { waits.push(ms); }});
  assert.equal(once.posts.length, 2); assert.deepEqual(waits, [150]); assert.ok(r1.every(o => o.sent && o.retried));
  const twice = fakeNode(n => n <= 2 ? {status: 429, json: null} : null);
  const r2 = await fireAll(fakeRaws(100), {post: twice.post, sleep: async () => {}});
  assert.equal(twice.posts.length, 2, 'one retry only'); assert.ok(r2.every(o => !o.sent && /429/.test(o.error)));
  // only the refused batch is retried
  let refusedOnce = false;
  const mixed = fakeNode((n, body) => body[0].id === 100 && !refusedOnce ? (refusedOnce = true, {status: 429, json: null}) : null);
  const r3 = await fireAll(fakeRaws(200), {post: mixed.post, sleep: async () => {}});
  assert.equal(mixed.posts.length, 3); assert.ok(r3.every(o => o.sent));
});

test('per-transaction answers: already known counts as sent; a refusal is recorded with its message; a network error too', async () => {
  const node = fakeNode(() => ({errorFor: x => x.id === 1 ? 'already known' : x.id === 2 ? 'insufficient funds for gas * price + value' : null}));
  const out = await fireAll(fakeRaws(3), {post: node.post});
  assert.equal(out[0].sent, true); assert.equal(out[1].sent, true); assert.equal(out[1].note, 'already known');
  assert.equal(out[2].sent, false); assert.match(out[2].error, /insufficient funds/);
  const down = await fireAll(fakeRaws(2), {post: async () => { throw Error('ECONNRESET'); }, sleep: async () => {}});
  assert.ok(down.every(o => !o.sent && /network: ECONNRESET/.test(o.error)));
});

// A node for the multi-node tests: answer(body, n) -> {status, json} or a per-item function; records what it was sent.
function node(name, answer) {
  const posts = []; let n = 0;
  return {name, posts, post: async body => { posts.push(body); n++; const a = answer(body, n);
    if (a?.status) return a; if (a instanceof Error) throw a;
    return {status: 200, json: body.map(x => { const e = a?.(x); return e ? {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: e}} : {jsonrpc: '2.0', id: x.id, result: txHash(x.params[0])}; })}; }};
}

test('sends go to the official node, publicnode and drpc at once; a raw is accepted if any node took it; one node\'s 429 is not a failure', async () => {
  assert.deepEqual(SEND_NODES.map(n => n.name), ['official', 'publicnode']);
  const official = node('official', () => () => null), publicnode = node('publicnode', () => ({status: 429, json: null})), drpc = node('drpc', () => () => 'already known');
  const out = await fireAll(fakeRaws(150), {nodes: [official, publicnode, drpc], sleep: async () => { throw Error('no retry: a node answered'); }});
  assert.ok(out.every(o => o.sent)); assert.deepEqual(out[0].nodes, ['official', 'drpc']);
  assert.deepEqual([official.posts.length, publicnode.posts.length, drpc.posts.length], [2, 2, 2], 'every batch to every node, once');
  assert.deepEqual(out.byNode, {official: {accepted: 150, batches: 2, http429: 0, failed: 0}, publicnode: {accepted: 0, batches: 2, http429: 2, failed: 0}, drpc: {accepted: 150, batches: 2, http429: 0, failed: 0}});
  // nonce too low on a later node, for a raw another node took: the same acceptance; everywhere, it is the wallet's own nonce
  const a = node('a', () => x => x.id === 0 ? 'nonce too low: next nonce 1, tx nonce 0' : null), b = node('b', () => () => 'nonce too low: next nonce 1, tx nonce 0');
  const mixed = await fireAll(fakeRaws(2), {nodes: [a, b]});
  assert.equal(mixed[1].sent, true); assert.equal(mixed[0].sent, false); assert.match(mixed[0].error, /nonce too low/);
  assert.match(feeReason({send: mixed[0]}), /^charge: .*nonce was used/);
  // drpc's free plan answers HTTP 400 to a batch of more than 3 (each item an error): that node refused the batch, so when the
  // others answered 429 the batch is retried, and its error items are never taken as the raws' own reasons
  const o429 = node('official', () => ({status: 429, json: null})), d400 = node('drpc', () => ({status: 400, json: [{jsonrpc: '2.0', id: 0, error: {code: 31, message: 'Batch of more than 3 requests are not allowed on free plan'}}]}));
  const r400 = await fireAll(fakeRaws(1), {nodes: [o429, d400], sleep: async () => {}});
  assert.equal(d400.posts.length, 2, 'retried on drpc (it did not answer 429)'); assert.equal(r400[0].sent, false); assert.doesNotMatch(r400[0].error, /free plan/);
  assert.equal(r400.byNode.drpc.failed, 2);
  // refused for funds by one node, a 429 from another: the node's own reason, not the 429
  const funds = await fireAll(fakeRaws(1), {nodes: [node('x', () => ({status: 429, json: null})), node('y', () => () => 'insufficient funds for gas * price + value')], sleep: async () => {}});
  assert.equal(funds[0].sent, false); assert.match(funds[0].error, /insufficient funds/);
});

test('a batch is retried only when every node refused it, and on the nodes that didn\'t answer 429', async () => {
  const waits = [];
  const official = node('official', () => ({status: 429, json: null})), publicnode = node('publicnode', () => ({status: 429, json: null}));
  const drpc = node('drpc', (body, n) => n === 1 ? Error('ECONNRESET') : () => null);
  const out = await fireAll(fakeRaws(100), {nodes: [official, publicnode, drpc], sleep: async ms => { waits.push(ms); }});
  assert.deepEqual(waits, [150]); assert.deepEqual([official.posts.length, publicnode.posts.length, drpc.posts.length], [1, 1, 2], 'the retry went only to drpc');
  assert.ok(out.every(o => o.sent && o.retried && o.nodes.includes('drpc')));
  // every node answered 429: the retry goes to all of them; still 429 everywhere, the raws failed
  const all = ['a', 'b', 'c'].map(n => node(n, () => ({status: 429, json: null})));
  const failed = await fireAll(fakeRaws(10), {nodes: all, sleep: async () => {}});
  assert.deepEqual(all.map(n => n.posts.length), [2, 2, 2]); assert.ok(failed.every(o => !o.sent && /429/.test(o.error)));
  assert.match(feeReason({send: failed[0]}), /^waive: the send failed after the retry/);
});

test('--dry never sends: the transport refuses eth_sendRawTransaction before it leaves', async () => {
  const node = fakeNode(), dry = noSend(node.post);
  const out = await fireAll(fakeRaws(3), {post: dry, sleep: async () => {}});
  assert.equal(node.posts.length, 0); assert.ok(out.every(o => !o.sent && /dry run/.test(o.error)));
  await assert.rejects(dry({jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x02']}), /never sent/);
  const reads = []; const dryReads = noSend(async body => { reads.push(body); return {status: 200, json: []}; });
  assert.equal((await dryReads([{jsonrpc: '2.0', id: 0, method: 'eth_blockNumber', params: []}])).status, 200); assert.equal(reads.length, 1, 'reads still go out');
});

test('receipts: minted (status 1) and reverted (status 0) in batches of 100; still missing at the timeout is pending', async () => {
  const hashes = Array.from({length: 150}, (_, i) => '0x' + i.toString(16).padStart(64, '0'));
  let t = 0, rounds = 0;
  const post = async body => { rounds++; return {status: 200, json: body.map(x => { const i = Number(BigInt(x.params[0]));
    return {jsonrpc: '2.0', id: x.id, result: i === 149 || (i === 148 && rounds < 3) ? null : {status: i % 10 === 0 ? '0x0' : '0x1', blockNumber: '0x64', gasUsed: '0x5208'}}; })}; };
  const got = await pollReceipts(hashes, {post, now: () => t, sleep: async ms => { t += ms; }, everyMs: 500, timeoutMs: 3000});
  assert.equal(got.get(hashes[1]).status, 'minted'); assert.equal(got.get(hashes[10]).status, 'reverted'); assert.equal(got.get(hashes[10]).block, 100);
  assert.equal(got.get(hashes[148]).status, 'minted', 'a late receipt is picked up on a later round');
  assert.equal(got.get(hashes[149]).status, 'pending');
  assert.ok(t >= 3000 && t < 4000);
});

test('clock sync: fires at the first moment the chain\'s clock has certainly reached the start, never before', async () => {
  for (const offsetMs of [-2700, -350, 0, 420, 1900]) {     // the chain's clock minus the box's
    let local = START * 1000 - 50_000 + 37;               // the box's clock, in ms
    const chainNow = () => local + offsetMs, sleep = async ms => { local += Math.max(0, ms); };
    // a block every 101 ms, stamped in whole seconds; its answer arrives 25 ms later
    const latest = async () => { local += 25; const blockAt = Math.floor((chainNow() - 25) / 101) * 101; return {timestamp: Math.floor(blockAt / 1000), at: local}; };
    let warmed = 0; const warm = async () => { warmed++; return Promise.all([0, 1, 2, 3, 4].map(() => latest())); };
    const r = await waitForStart({startTime: START, latest, warm, now: () => local, sleep});
    const late = chainNow() - START * 1000;
    assert.ok(late >= 0, `fired ${-late} ms early with offset ${offsetMs}`);
    assert.ok(late < 300, `fired ${late} ms late with offset ${offsetMs}`);
    assert.equal(warmed, 1);
  }
  assert.equal(offsetBound([{timestamp: 10, at: 9_500}, {timestamp: 11, at: 10_900}]), 500);
});

const preJob = () => { const ks = [key(1), key(2), key(3)], raws = ks.map(k => signTx(k)); return {ks, raws, job: {nftContract: NFT, startTime: START, txs: raws.map(raw => ({raw}))}}; };
const callOf = c => async batch => batch.map(x => { const r = c.answer([x.method, x.params]);
  return r == null && x.method === 'eth_call' ? {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0x13da22f2'}} : {jsonrpc: '2.0', id: x.id, result: r}; });

test('the check before firing aborts only on a real failure: the start moved, the price changed, the stage ended, a simulated mint reverts', async () => {
  const {job} = preJob();
  const ok = fakeChain({now: START - 8});
  const r = await recheck(job, {rpc: ok.rpc, call: callOf(ok)});
  assert.equal(r.abort, undefined, r.abort); assert.equal(r.txs.length, 3);
  const sim = ok.log.find(([m, p]) => m === 'eth_call' && p[0].data.startsWith('0x161ac21f'))[1];
  assert.deepEqual(sim[3], {time: '0x' + START.toString(16)}, 'simulated at the start');
  for (const [over, re] of [[{start: START + 300}, /start moved/], [{price: PRICE * 2n}, /WRONG_VALUE/], [{end: START - 9}, /DROP_ENDED/], [{fees: ['0x' + '55'.repeat(20)]}, /BAD_CALLDATA/]]) {
    const c = fakeChain({now: START - 8, ...over});
    assert.match((await recheck(job, {rpc: c.rpc, call: callOf(c)})).abort, re);
  }
  const reverting = fakeChain({now: START - 8});
  const rev = async batch => batch.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0xe12d2314'}}));
  assert.match((await recheck(job, {rpc: reverting.rpc, call: rev})).abort, /MintQuantityExceedsMaxSupply/);
});

test('a failed read near the open is retried, and if the chain never answers in time the checked mints still fire', async () => {
  const {job, raws} = preJob(), c = fakeChain({now: START - 8});
  let t = 0, refused = 0;
  const flaky = async calls => { if (refused++ === 0) throw Error('RPC: HTTP 429'); return c.rpc(calls); };
  const once = await checkBeforeFire(job, {rpc: flaky, call: callOf(c), until: 3000, now: () => t, sleep: async ms => { t += ms; }});
  assert.equal(once.abort, undefined); assert.equal(once.rechecked, true); assert.equal(t, 400, 'one retry after 400 ms');
  // a node error on the simulation is no verdict: retried too, never an abort
  let simErr = 0; const simCall = async batch => simErr++ === 0 ? batch.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: -32005, message: 'rate limited'}})) : callOf(c)(batch);
  t = 0; const sim = await checkBeforeFire(job, {rpc: c.rpc, call: simCall, until: 3000, now: () => t, sleep: async ms => { t += ms; }});
  assert.equal(sim.rechecked, true);
  // the node refusing the signed gas limit (its L1 part moved) still fires, with a warning
  const low = await checkBeforeFire(job, {rpc: c.rpc, call: async batch => batch.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'err: intrinsic gas too low (supplied gas 172494)'}})), until: 3000, now: () => 0, sleep: async () => {}});
  assert.equal(low.abort, undefined); assert.match(low.warning, /intrinsic gas too low/); assert.equal(low.txs.length, 3);
  t = 0; const down = await checkBeforeFire(job, {rpc: async () => { throw Error('RPC: HTTP 429'); }, call: callOf(c), until: 3000, now: () => t, sleep: async ms => { t += ms; }});
  assert.equal(down.abort, undefined); assert.equal(down.rechecked, false); assert.match(down.why, /429/);
  assert.deepEqual(down.txs.map(x => x.hash), raws.map(txHash), 'all the signed mints still fire');
  assert.ok(t <= 3000);
  // a real failure is not retried into a send
  const moved = fakeChain({now: START - 8, start: START + 60});
  assert.match((await checkBeforeFire(job, {rpc: moved.rpc, call: callOf(moved), until: 3000, now: () => 0, sleep: async () => {}})).abort, /start moved/);
});

// A chain where wallet i of preJob() is set up by `who`: ok, used nonce, unfunded, too little gas, or a reverting mint.
function walletsChain(who) {
  const {ks, raws} = preJob(), txs = raws.map(decodeMintTx), need = txs[0].value + txs[0].gas * txs[0].maxFeePerGas;
  const c = fakeChain({balances: Object.fromEntries(ks.map((k, i) => [addressOf(k), who[i] === 'unfunded' ? 1n : need])), nonces: Object.fromEntries(ks.map((k, i) => [addressOf(k), who[i] === 'used' ? 1 : 0]))});
  const call = async batch => batch.map(x => { const i = txs.findIndex(t => t.from === x.params[0].from);
    if (who[i] === 'gas') return {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'err: intrinsic gas too low (supplied gas 172494)'}};
    if (who[i] === 'revert') return {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0x0d35e921'}};
    if (who[i] === 'down') return {jsonrpc: '2.0', id: x.id, error: {code: -32005, message: 'rate limited'}};
    if (who[i] === 'oog') return {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'out of gas: not enough gas for reentrancy sentry'}};
    if (who[i] === 'bare') return {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0x'}};
    return {jsonrpc: '2.0', id: x.id, result: '0x'}; });
  return {c, txs, call};
}

test('wallet checks: a used nonce, an unfunded wallet, too little gas and a reverting mint each get a plain reason; 100 calls a request', async () => {
  const {c, txs, call} = walletsChain(['used', 'gas', 'revert']);
  const v = await checkWallets(txs, {rpc: c.rpc, call, time: START});
  assert.equal(v.get(txs[0].hash).kind, 'used'); assert.match(v.get(txs[0].hash).reason, /already sent another transaction/);
  assert.equal(v.get(txs[1].hash).kind, 'gas'); assert.match(v.get(txs[1].hash).reason, /too little gas/);
  assert.equal(v.get(txs[2].hash).kind, 'revert'); assert.match(v.get(txs[2].hash).reason, /price changed/);
  const u = walletsChain(['ok', 'unfunded', 'down']), vu = await checkWallets(u.txs, {rpc: u.c.rpc, call: u.call, time: START});
  assert.equal(vu.get(u.txs[0].hash).kind, 'ok'); assert.equal(vu.get(u.txs[1].hash).kind, 'unfunded'); assert.match(vu.get(u.txs[1].hash).reason, /Not funded yet/);
  assert.equal(vu.get(u.txs[2].hash).kind, 'ok', 'no verdict from the simulation keeps what the reads said');
  const sizes = []; const many = Array.from({length: 120}, () => u.txs[0]);
  await checkWallets(many, {rpc: async calls => { sizes.push(calls.length); return calls.map(() => '0x0'); }, call: async b => b.map(x => ({jsonrpc: '2.0', id: x.id, result: '0x'})), time: START});
  assert.deepEqual(sizes, [100, 100, 40]);
  // the node's answers for too little gas, read live 12-04: out of gas (it would land and fail) and a bare revert are reverts
  const g = walletsChain(['oog', 'bare', 'ok']), vg = await checkWallets(g.txs, {rpc: g.c.rpc, call: g.call, time: START});
  assert.equal(vg.get(g.txs[0].hash).kind, 'revert'); assert.match(vg.get(g.txs[0].hash).reason, /run out of gas/);
  assert.equal(vg.get(g.txs[1].hash).kind, 'revert'); assert.match(vg.get(g.txs[1].hash).reason, /without a reason/);
  assert.equal(prefireDecisions(vg).get(g.txs[0].hash).skip, true, 'dropped: it would fail on chain and spend the nonce');
  const failed = await checkWallets(u.txs, {rpc: async () => { throw Error('down'); }, call: async () => { throw Error('down'); }, time: START});
  assert.ok([...failed.values()].every(x => x.kind === 'unknown'), 'a failed read decides nothing');
});

test('pre-fire: a used nonce or a reverting mint is dropped with its reason; too little gas or no funding is still sent', async () => {
  const {c, txs, call} = walletsChain(['used', 'revert', 'gas']);
  const d = prefireDecisions(await checkWallets(txs, {rpc: c.rpc, call, time: START}));
  assert.deepEqual([d.get(txs[0].hash).skip, d.get(txs[0].hash).status], [true, 'skipped']);
  assert.deepEqual([d.get(txs[1].hash).skip, d.get(txs[1].hash).status], [true, 'failed']); assert.match(d.get(txs[1].hash).reason, /^Not sent: /);
  assert.equal(d.get(txs[2].hash).skip, false);
  assert.equal(prefireDecisions(new Map([['0x1', {kind: 'ok'}], ['0x2', {kind: 'unknown', reason: 'x'}]])).size, 0);
});

test('re-simulation: resign_needed with the reason, queued again when it passes, skipped when the nonce is used, untouched when unknown', async () => {
  const {c, txs, call} = walletsChain(['used', 'gas', 'revert']);
  const job = {nftContract: NFT, startTime: START, txs: txs.map((t, i) => ({raw: preJob().raws[i], hash: t.hash, status: 'queued'}))};
  const up = await resimulate(job, {rpc: c.rpc, call, now: () => (START - 600) * 1000});
  assert.deepEqual(up.map(u => u.status), ['skipped', 'resign_needed', 'resign_needed']);
  assert.match(up[1].error, /too little gas/); assert.match(up[2].error, /price changed/);
  const sims = []; const okCall = async batch => { sims.push(...batch); return batch.map(x => ({jsonrpc: '2.0', id: x.id, result: '0x'})); };
  const ok = walletsChain(['ok', 'unfunded', 'down']), job2 = {nftContract: NFT, startTime: START, txs: ok.txs.map((t, i) => ({raw: preJob().raws[i], hash: t.hash, status: 'resign_needed'}))};
  const up2 = await resimulate(job2, {rpc: ok.c.rpc, call: ok.call, now: () => (START - 600) * 1000});
  assert.deepEqual(up2.map(u => [u.status, u.error === null]), [['queued', true], ['queued', false], ['queued', true]]);
  await resimulate(job2, {rpc: ok.c.rpc, call: okCall, now: () => (START - 600) * 1000});
  assert.deepEqual(sims[0].params[3], {time: '0x' + START.toString(16)}, 'simulated at the stage start, with its own gas limit');
  assert.equal(sims[0].params[0].gas, '0x' + ok.txs[0].gas.toString(16));
  // only what changed is reported: the same verdicts again report nothing
  const settled = {...job2, txs: job2.txs.map(t => { const u = up2.find(x => x.hash === t.hash); return u ? {...t, status: u.status, error: u.error} : t; })};
  assert.deepEqual(await resimulate(settled, {rpc: ok.c.rpc, call: ok.call, now: () => (START - 600) * 1000}), []);
  const skipped = {...job2, txs: job2.txs.map(t => ({...t, status: 'skipped'}))};
  assert.deepEqual(await resimulate(skipped, {rpc: ok.c.rpc, call: ok.call}), [], 'a used wallet is not checked again');
});

test('the fee per wallet: charge for the buyer\'s own wallets and for mints sent; waive for what the City failed to send', () => {
  const sent = {hash: '0x1', sent: true}, refused = error => ({hash: '0x1', sent: false, error});
  assert.equal(feeReason({send: sent}), 'charge: sent', 'sent counts, even if it then reverts on chain');
  assert.match(feeReason({preSkipped: true}), /^charge: the wallet had already sent another transaction/);
  assert.match(feeReason({drop: {skip: true, kind: 'used', status: 'skipped', reason: 'This wallet already sent another transaction, so its signed mint can never land. Use a fresh wallet.'}}), /^charge: .*nonce was used/);
  assert.match(feeReason({send: refused('insufficient funds for gas * price + value: address 0x1 have 0 want 5')}), /^charge: the wallet was not funded/);
  assert.match(feeReason({send: refused('nonce too low: next nonce 1, tx nonce 0')}), /^charge: .*nonce was used/);
  assert.match(feeReason({send: refused('replacement transaction underpriced')}), /^charge: another transaction from the wallet was pending/);
  assert.match(feeReason({drop: {skip: true, kind: 'revert', status: 'failed', reason: 'Not sent: The mint price changed. Plan again and sign this mint again at the new price.'}}), /^waive: not sent: The mint price changed/);
  assert.match(feeReason({send: refused('err: intrinsic gas too low: have 21000, want 21972')}), /^waive: the network's gas moved/);
  assert.match(feeReason({send: refused('rate limited (HTTP 429), also on the retry')}), /^waive: the send failed after the retry/);
  assert.match(feeReason({send: refused('network: ECONNRESET')}), /^waive: the send failed after the retry/);
  assert.match(feeReason({send: refused('max fee per gas less than block base fee')}), /^waive: the network fee rose/);
  assert.match(feeReason({send: refused('something new')}), /^waive: the node refused it: something new/);
  assert.equal(feeReason({}), 'waive: never sent');
});

test('the fee per chunk: a chunk of up to 50 wallets is settled unless one of its mints was the City\'s to send and wasn\'t', () => {
  const fees = [...Array(50).fill('charge: sent'), ...Array(49).fill('charge: sent'), 'waive: the send failed after the retry', ...Array(20).fill('charge: the wallet was not funded at the open')];
  const pay = [{part: 0}, {part: 10}, {part: 20}, {part: 21}];
  const d = chunkDecisions(fees, pay);
  assert.deepEqual(d.map(x => [x.part, x.chunk, x.settle]), [[0, 0, true], [10, 1, false], [20, 2, true], [21, 2, true]], 'a re-signed chunk\'s carried part and top-up go together');
  assert.match(d[1].reason, /1 of 50 mints in wallets 51-100 were the City's to send and weren't \(the send failed after the retry\)/);
  assert.deepEqual(chunkDecisions(fees, []), []);
  // City 20: a chunk's two parts (the Cat's, the City's), and a re-signed chunk's carried parts and top-ups, all follow the chunk
  const split = chunkDecisions(fees, [{part: 0}, {part: 1}, {part: 10}, {part: 11}, {part: 20}, {part: 21}, {part: 22}, {part: 23}]);
  assert.deepEqual(split.map(x => [x.part, x.settle]), [[0, true], [1, true], [10, false], [11, false], [20, true], [21, true], [22, true], [23, true]]);
  assert.equal(split[2].reason, split[3].reason, 'both parts waived for the same reason');
});

test('settlement: /verify then /settle at the City\'s facilitator for each stored authorization; never settles one that fails verify', async () => {
  const calls = [];
  const fetcher = async (url, init) => { const body = JSON.parse(init.body); calls.push([url, body]);
    const nonce = body.paymentPayload.payload.authorization.nonce;
    if (url.endsWith('/verify')) return Response.json(nonce.endsWith('ab') ? {isValid: true} : {isValid: false, invalidReason: 'insufficient_funds'});
    return Response.json({success: true, transaction: '0x' + '7a'.repeat(32), payer: VIEM_AUTH.authorization.from}); };
  const bad = {authorization: {...VIEM_AUTH.authorization, nonce: '0x' + 'cd'.repeat(32)}, signature: VIEM_AUTH.signature};
  const out = await settlePayments('ab'.repeat(16), [{part: 0, ...VIEM_AUTH}, {part: 1, ...bad}], {fetcher});
  assert.deepEqual(out, [{part: 0, status: 'settled', tx: '0x' + '7a'.repeat(32)}, {part: 1, status: 'failed', error: 'verify: insufficient_funds', refuse: true}], 'the payer short: refused future jobs');
  assert.deepEqual(calls.map(([u]) => u), ['https://x402.t0ll.xyz/verify', 'https://x402.t0ll.xyz/settle', 'https://x402.t0ll.xyz/verify']);
  const [, body] = calls[1];
  assert.equal(body.x402Version, 1); assert.deepEqual(body.paymentPayload, {x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature: VIEM_AUTH.signature, authorization: VIEM_AUTH.authorization}});
  assert.equal(body.paymentRequirements.asset, USDG_CHECKSUM); assert.equal(body.paymentRequirements.payTo, VIEM_AUTH.authorization.to);
  const refused = await settlePayments('ab'.repeat(16), [{part: 0, ...VIEM_AUTH}], {fetcher: async url => url.endsWith('/verify') ? Response.json({isValid: true}) : Response.json({success: false, errorReason: 'authorization expired'})});
  assert.deepEqual(refused, [{part: 0, status: 'failed', error: 'settle: authorization expired'}], 'expired is not the payer\'s doing: not refused');
  const cancelled = await settlePayments('ab'.repeat(16), [{part: 0, ...VIEM_AUTH}], {fetcher: async url => url.endsWith('/verify') ? Response.json({isValid: true}) : Response.json({success: false, errorReason: 'invalid_exact_evm_payload_authorization_nonce_used'})});
  assert.equal(cancelled[0].refuse, true, 'a used or cancelled authorization: refused future jobs');
  const down = await settlePayments('ab'.repeat(16), [{part: 0, ...VIEM_AUTH}], {fetcher: async () => { throw Error('fetch failed: insufficient sockets'); }});
  assert.equal(down[0].status, 'failed'); assert.equal(down[0].refuse, undefined, 'the facilitator unreachable: never the payer\'s fault');
  assert.deepEqual(await settlePayments('ab'.repeat(16), [], {fetcher}), []);
  // City 20: the City's part settles to JazzFeeFlow (its authorization's to), the Cat's to the Cat's wallet; one failing (the payer's
  // balance short after the first) is recorded and refuses the payer, the other stays settled
  const FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e', seen = [];
  const two = await settlePayments('ab'.repeat(16), [{part: 0, ...VIEM_AUTH}, {part: 1, authorization: {...VIEM_AUTH.authorization, to: FLOW, nonce: '0x' + 'ee'.repeat(32)}, signature: VIEM_AUTH.signature}],
    {fetcher: async (url, init) => { const b = JSON.parse(init.body); seen.push([url.slice(-6), b.paymentRequirements.payTo]);
      return url.endsWith('/verify') ? Response.json(b.paymentRequirements.payTo === FLOW ? {isValid: false, invalidReason: 'insufficient_funds'} : {isValid: true}) : Response.json({success: true, transaction: '0x' + '7b'.repeat(32)}); }});
  assert.deepEqual(two, [{part: 0, status: 'settled', tx: '0x' + '7b'.repeat(32)}, {part: 1, status: 'failed', error: 'verify: insufficient_funds', refuse: true}]);
  assert.deepEqual(seen, [['verify', VIEM_AUTH.authorization.to], ['settle', VIEM_AUTH.authorization.to], ['verify', FLOW]]);
  // over the facilitator's 100 USDG ceiling: not sent to it (it answers amount_over_limit), recorded for the direct path
  const n = calls.length, big = await settlePayments('ab'.repeat(16), [{part: 0, authorization: {...VIEM_AUTH.authorization, value: '1000000000'}, signature: VIEM_AUTH.signature}], {fetcher});
  assert.equal(big[0].status, 'failed'); assert.match(big[0].error, /100 USDG ceiling/); assert.equal(calls.length, n);
});

test('before each open the sender checks the 22 guarded timer scripts still carry the guard line', () => {
  assert.equal(GUARDED_SCRIPTS.length, 22); assert.equal(new Set(GUARDED_SCRIPTS).size, 22);
  const files = {'/a.mjs': `#!/usr/bin/env node\n${LOCK_GUARDS.js}\nrun();`, '/b.py': LOCK_GUARDS.py + '\nrun()', '/c.mjs': 'run(); // reset by a pull'};
  const readFile = f => { if (!(f in files)) throw Error('ENOENT'); return files[f]; };
  assert.deepEqual(guardsMissing(['/a.mjs', '/b.py', '/c.mjs', '/gone.mjs'], {readFile}), ['/c.mjs', '/gone.mjs']);
});

test('the mint-open lock: written whole (temp then rename), honored only until its until, cleared only by its own open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mint-lock-')), path = join(dir, 'mint-open.lock'), fs = {readFile: readFileSync, writeFile: writeFileSync, rename: renameSync, unlink: unlinkSync};
  try {
    assert.equal(lockActive(path, {readFile: readFileSync}), false, 'no lock');
    const ops = []; writeLock(path, {until: 5000, startTime: 3}, {writeFile: (p, d) => { ops.push(['write', p]); writeFileSync(p, d); }, rename: (a, b) => { ops.push(['rename', a, b]); renameSync(a, b); }});
    assert.equal(ops[0][1].endsWith('.tmp'), true); assert.deepEqual(ops[1].slice(2), [path]);
    assert.equal(lockActive(path, {readFile: readFileSync, now: () => 4999}), true); assert.equal(lockActive(path, {readFile: readFileSync, now: () => 5000}), false, 'expired: ignored');
    clearLock(path, {until: 9999}, fs); assert.ok(existsSync(path), 'another open\'s lock stays');
    clearLock(path, {until: 5000}, fs); assert.ok(!existsSync(path));
    writeFileSync(path, 'not json'); assert.equal(lockActive(path, {readFile: readFileSync}), false, 'unreadable: ignored');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the guard lines the box timers carry: with a live lock they exit 0 before doing anything; otherwise the script runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mint-guard-')), lock = join(dir, 'mint-open.lock');
  const files = {js: [join(dir, 't.mjs'), `#!/usr/bin/env node\n${LOCK_GUARDS.js}\nconsole.log('ran');\n`, 'node'],
    py: [join(dir, 't.py'), `#!/usr/bin/env python3\n${LOCK_GUARDS.py}\nprint('ran')\n`, 'python3'],
    sh: [join(dir, 't.sh'), `#!/bin/bash\nset -euo pipefail\n${LOCK_GUARDS.sh}\necho ran\n`, 'bash']};
  // The shell guard calls /usr/bin/node by its full path (box timers run without PATH); a host without it (CI's setup-node)
  // can't run that leg, so it is checked only where the box's node exists.
  if (!existsSync('/usr/bin/node')) delete files.sh;
  try {
    for (const [lang, [file, src, bin]] of Object.entries(files)) {
      writeFileSync(file, src); assert.ok(src.includes(LOCK_GUARD_MARK), lang);
      const run = () => spawnSync(bin, [file], {env: {...process.env, MINT_OPEN_LOCK: lock}, encoding: 'utf8'});
      rmSync(lock, {force: true});
      let r = run(); assert.equal(r.status, 0, lang + ' ' + r.stderr); assert.equal(r.stdout.trim(), 'ran', lang + ': no lock, it runs');
      writeFileSync(lock, JSON.stringify({until: Date.now() + 60_000}));
      r = run(); assert.equal(r.status, 0, lang + ' ' + r.stderr); assert.equal(r.stdout.trim(), '', lang + ': a live lock, it exits quietly');
      writeFileSync(lock, JSON.stringify({until: Date.now() - 1}));
      r = run(); assert.equal(r.stdout.trim(), 'ran', lang + ': an expired lock is ignored');
      writeFileSync(lock, '{'); r = run(); assert.equal(r.stdout.trim(), 'ran', lang + ': a broken lock is ignored');
    }
    // imported by another module or a test, the guard does nothing: only the script being run exits
    writeFileSync(lock, JSON.stringify({until: Date.now() + 60_000}));
    writeFileSync(join(dir, 'imp.mjs'), `import './t.mjs';\nconsole.log('importer ran');\n`);
    let r = spawnSync('node', [join(dir, 'imp.mjs')], {env: {...process.env, MINT_OPEN_LOCK: lock}, encoding: 'utf8'});
    assert.deepEqual(r.stdout.trim().split('\n'), ['ran', 'importer ran']);
    r = spawnSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(dir)}); import t; print('importer ran')`], {env: {...process.env, MINT_OPEN_LOCK: lock}, encoding: 'utf8'});
    assert.deepEqual(r.stdout.trim().split('\n'), ['ran', 'importer ran']);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('installing the guard: after the shebang (and Python\'s __future__ lines), once', () => {
  assert.equal(withGuard('#!/usr/bin/env node\nimport x from "y";\n', 'js'), `#!/usr/bin/env node\n${LOCK_GUARDS.js}\nimport x from "y";\n`);
  assert.equal(withGuard('// no shebang\n', 'js'), `${LOCK_GUARDS.js}\n// no shebang\n`);
  assert.equal(withGuard('#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nfrom __future__ import annotations\nimport os\n', 'py'),
    `#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nfrom __future__ import annotations\n${LOCK_GUARDS.py}\nimport os\n`);
  assert.equal(withGuard(withGuard('#!/bin/bash\necho hi\n', 'sh'), 'sh'), null, 'already guarded: left alone');
});

test('simulate: each mint from its own wallet with a balance override, at the stage start when given', async () => {
  const c = fakeChain(), txs = [key(1), key(2)].map(k => decodeMintTx(signTx(k)));
  const sent = []; const call = async batch => { sent.push(...batch); return batch.map(x => { const r = c.answer([x.method, x.params]);
    return r == null ? {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0x13da22f2'}} : {jsonrpc: '2.0', id: x.id, result: r}; }); };
  const atStart = await simulate(txs, {call, time: START});
  assert.ok(atStart.every(s => s.ok));
  assert.equal(sent[0].params[0].from, txs[0].from); assert.equal(BigInt(sent[0].params[2][txs[0].from].balance), txs[0].value + txs[0].gas * txs[0].maxFeePerGas);
  assert.deepEqual(sent[0].params[3], {time: '0x' + START.toString(16)});
  const now = await simulate(txs, {call, time: null});
  assert.ok(now.every(s => !s.ok && /NotActive/.test(s.reason)), 'before the open, at the head\'s time, SeaDrop says NotActive');
  assert.ok(sent.every(x => x.method === 'eth_call'));
  assert.equal(revertReason({data: '0xedc01273' + '0'.repeat(128)}), 'MintQuantityExceedsMaxMintedPerWallet');
});
