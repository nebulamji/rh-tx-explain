// The box mint sender's core (mint-sender.mjs) over a fake RPC: batches of 100, one retry after 150 ms on 429, hashes computed
// locally, receipts read as minted or reverted, --dry never sends, the clock sync never fires before the chain reaches the
// start, and the check before firing aborts a job whose stage moved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {fireAll, pollReceipts, noSend, waitForStart, offsetBound, recheck, checkBeforeFire, sweep, simulate, txHash, revertReason} from './mint-sender.mjs';
import {decodeMintTx} from './mint-queue.mjs';
import {fakeChain, signTx, key, addressOf, NFT, START, PRICE} from './mint-fixture.mjs';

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

test('sweep: a wallet past nonce 0 is skipped, an unfunded one only flagged; 50 wallets (100 calls) a request', async () => {
  const {ks, raws} = preJob(), txs = raws.map(decodeMintTx), need = txs[0].value + txs[0].gas * txs[0].maxFeePerGas;
  const c = fakeChain({nonces: {[addressOf(ks[1])]: 1}, balances: {[addressOf(ks[0])]: need, [addressOf(ks[1])]: need, [addressOf(ks[2])]: 1n}});
  const flags = await sweep(txs, {rpc: c.rpc});
  assert.equal(flags.has(txs[0].hash), false);
  assert.deepEqual(flags.get(txs[1].hash), {skip: true, note: 'the wallet already used its nonce 0'});
  assert.equal(flags.get(txs[2].hash).skip, false);
  const sizes = []; const many = Array.from({length: 120}, () => txs[0]);
  await sweep(many, {rpc: async calls => { sizes.push(calls.length); return calls.map(() => '0x0'); }});
  assert.deepEqual(sizes, [100, 100, 40]);
  assert.equal((await sweep(txs, {rpc: async () => { throw Error('down'); }})).size, 0, 'a failed read flags nothing');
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
