// The box mint sender's core (mint-sender.mjs) over a fake RPC: batches of 100, one retry after 150 ms on 429, hashes computed
// locally, receipts read as minted or reverted, --dry never sends, the clock sync never fires before the chain reaches the
// start, and the check before firing aborts a job whose stage moved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {fireAll, pollReceipts, noSend, waitForStart, offsetBound, preflight, simulate, txHash, revertReason} from './mint-sender.mjs';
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

test('the check before firing: aborts when the start moved, the price changed or a simulated mint reverts; skips used or unfunded wallets', async () => {
  const ks = [key(1), key(2), key(3)], raws = ks.map(k => signTx(k)), job = {nftContract: NFT, startTime: START, txs: raws.map(raw => ({raw}))};
  const need = decodeMintTx(raws[0]), full = need.value + need.gas * need.maxFeePerGas;
  const balances = Object.fromEntries(ks.map(k => [addressOf(k), full]));
  const call = c => async batch => batch.map(x => ({jsonrpc: '2.0', id: x.id, result: c.answer([x.method, x.params])}));
  const ok = fakeChain({now: START - 8, balances: {...balances, [addressOf(ks[2])]: 1n}, nonces: {[addressOf(ks[1])]: 1}});
  const pf = await preflight(job, {rpc: ok.rpc, call: call(ok)});
  assert.equal(pf.abort, undefined, pf.abort);
  assert.equal(pf.skip.get(decodeMintTx(raws[1]).hash), 'the wallet already used its nonce 0');
  assert.equal(pf.skip.get(decodeMintTx(raws[2]).hash), 'the wallet is not funded');
  assert.equal(pf.skip.has(need.hash), false);
  const moved = fakeChain({now: START - 8, start: START + 300, balances});
  assert.match((await preflight(job, {rpc: moved.rpc, call: call(moved)})).abort, /start moved/);
  const repriced = fakeChain({now: START - 8, price: PRICE * 2n, balances});
  assert.match((await preflight(job, {rpc: repriced.rpc, call: call(repriced)})).abort, /WRONG_VALUE/);
  const ended = fakeChain({now: START - 8, end: START - 9, balances});
  assert.match((await preflight(job, {rpc: ended.rpc, call: call(ended)})).abort, /DROP_ENDED/);
  const reverting = fakeChain({now: START - 8, balances}); const rev = async batch => batch.map(x => ({jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted', data: '0xe12d2314'}}));
  assert.match((await preflight(job, {rpc: reverting.rpc, call: rev})).abort, /MintQuantityExceedsMaxSupply/);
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
