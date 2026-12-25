// mint_plan (KB 12-04, "hire a Cat to mint"): a public SeaDrop mint from many fresh wallets, planned read-only against a fake
// Robinhood Chain (mint-fixture.mjs). JazzCats refused before any read; over-limit, ended and missing stages refused; the
// calldata is SeaDrop's mintPublic exactly; the funding transaction is Multicall3 aggregate3Value, split past 20M gas.
import assert from 'node:assert/strict';
import test from 'node:test';
import {mintPlan, aggregate3ValueData, mintPublicData, SEADROP, COLLECTION, FEE, MULTICALL3, inET} from './mint-plan.mjs';
import {fakeChain, NFT, START, END, PRICE, PAYOUT} from './mint-fixture.mjs';
import worker from './worker.mjs';

const W = n => Array.from({length: n}, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
const MAIN = '0x' + 'ab'.repeat(20);

test('JazzCats is refused before anything is read', async () => {
  const c = fakeChain();
  for (const nftContract of [COLLECTION, COLLECTION.toUpperCase().replace('0X', '0x')]) {
    const r = await mintPlan({nftContract, quantityPerWallet: 1, wallets: W(3)}, {rpc: c.rpc});
    assert.equal(r.code, 'JAZZCATS_REFUSED'); assert.equal(r.txs, undefined);
  }
  assert.equal(c.log.length, 0);
});

test('a quantity over the stage\'s per-wallet limit is refused', async () => {
  const c = fakeChain({maxPerWallet: 3});
  const r = await mintPlan({nftContract: NFT, quantityPerWallet: 4, wallets: W(2)}, {rpc: c.rpc});
  assert.equal(r.code, 'OVER_WALLET_CAP'); assert.match(r.error, /allows 3 per wallet/);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 3, wallets: W(2)}, {rpc: c.rpc})).code, undefined);
});

test('an ended stage, a missing stage, a sold-out collection and bad input are refused', async () => {
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({now: END + 1}).rpc})).code, 'DROP_ENDED');
  // SeaDrop's end is inclusive: at endTime itself the stage is still open
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({now: END}).rpc})).code, undefined);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({start: 0, end: 0, maxPerWallet: 0, price: 0n}).rpc})).code, 'NO_PUBLIC_DROP');
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({supply: 2222n}).rpc})).code, 'SOLD_OUT');
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({code: '0x'}).rpc})).code, 'NOT_A_CONTRACT');
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({fees: []}).rpc})).code, 'NO_FEE_RECIPIENT');
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({payout: '0x' + '0'.repeat(40)}).rpc})).code, 'BAD_DROP');
  const c = fakeChain();
  for (const a of [{nftContract: 'nope', quantityPerWallet: 1, wallets: W(1)}, {nftContract: NFT, quantityPerWallet: 0, wallets: W(1)},
    {nftContract: NFT, quantityPerWallet: 1.5, wallets: W(1)}, {nftContract: NFT, quantityPerWallet: 1, wallets: []},
    {nftContract: NFT, quantityPerWallet: 1, wallets: W(501)}, {nftContract: NFT, quantityPerWallet: 1, wallets: ['0x12']},
    {nftContract: NFT, quantityPerWallet: 1, wallets: W(2), mainWallet: W(2)[1]}]) assert.equal((await mintPlan(a, {rpc: c.rpc})).code, 'BAD_INPUT', JSON.stringify(a).slice(0, 80));
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: [W(1)[0], W(1)[0].toUpperCase().replace('0X', '0x')]}, {rpc: c.rpc})).code, 'DUPLICATE_WALLET');
  assert.equal(c.log.length, 0, 'bad input reads nothing');
});

test('each wallet gets SeaDrop mintPublic exactly: collection, OpenSea\'s fee recipient, no third-party minter, quantity; value = price × quantity', async () => {
  const c = fakeChain();
  const wallets = W(3), r = await mintPlan({nftContract: NFT, quantityPerWallet: 2, wallets, mainWallet: MAIN}, {rpc: c.rpc});
  assert.equal(r.code, undefined, r.error);
  assert.equal(r.txs.length, 3);
  const data = '0x161ac21f' + NFT.slice(2).padStart(64, '0') + FEE.slice(2).padStart(64, '0') + '0'.repeat(64) + '2'.padStart(64, '0');
  assert.equal(data, mintPublicData(NFT, FEE, 2));
  r.txs.forEach((t, i) => {
    assert.deepEqual(Object.keys(t).sort(), ['chainId', 'data', 'from', 'gas', 'maxFeePerGas', 'maxPriorityFeePerGas', 'nonce', 'to', 'type', 'value']);
    assert.equal(t.from, wallets[i]); assert.equal(t.to, SEADROP); assert.equal(t.chainId, 4663); assert.equal(t.type, 2); assert.equal(t.nonce, 0);
    assert.equal(t.data, data); assert.equal(t.value, String(PRICE * 2n)); assert.equal(t.maxPriorityFeePerGas, '0');
  });
  // gas: 3× the estimate (the L1 part moves); fee cap 10× the base fee; each wallet needs value + gas × fee cap
  assert.equal(r.gas.estimate, String(0x20650)); assert.equal(r.gas.limit, String(0x20650 * 3));
  assert.equal(r.gas.maxFeePerGas, '200000000');
  assert.equal(r.perWallet.fundingWei, String(PRICE * 2n + BigInt(r.gas.limit) * 200_000_000n));
  assert.equal(r.totals.fundingWei, String(BigInt(r.perWallet.fundingWei) * 3n));
  assert.equal(r.stage.feeRecipient, FEE); assert.equal(r.stage.creatorPayout, PAYOUT); assert.equal(r.stage.open, false);
  assert.equal(r.stage.startsAt, inET(START)); assert.match(r.stage.startsAt, /(AM|PM) E[SD]T$/);
  assert.equal(r.supply.left, '520'); assert.equal(r.supply.short, undefined);
  // the stage hadn't opened, so the estimate ran at its start time (a block-time override), with a balance override
  const est = c.log.find(([m, p]) => m === 'eth_estimateGas' && p[0].to === SEADROP)[1];
  assert.deepEqual(est[3], {time: '0x' + START.toString(16)}); assert.ok(BigInt(est[2][wallets[0]].balance) >= PRICE * 2n);
  assert.equal(c.log.filter(([m]) => m === 'eth_sendRawTransaction').length, 0);
});

test('an open stage is simulated now; asking for more than is left says so', async () => {
  const c = fakeChain({now: START + 60, supply: 2200n});
  const r = await mintPlan({nftContract: NFT, quantityPerWallet: 10, wallets: W(5)}, {rpc: c.rpc});
  assert.equal(r.stage.open, true); assert.equal(r.gas.simulated, 'now');
  assert.equal(c.log.find(([m, p]) => m === 'eth_estimateGas' && p[0].to === SEADROP)[1].length, 3, 'no block-time override when open');
  assert.equal(r.supply.short, true); assert.equal(r.supply.left, '22');
});

test('fee recipient: OpenSea\'s when allowed, else the drop\'s first; OpenSea\'s on an unrestricted drop with no list', async () => {
  const other = '0x' + '77'.repeat(20);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({fees: [other, FEE]}).rpc})).stage.feeRecipient, FEE);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({fees: [other]}).rpc})).stage.feeRecipient, other);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc: fakeChain({fees: [], restrict: false}).rpc})).stage.feeRecipient, FEE);
});

test('a simulated mint that reverts plans nothing', async () => {
  const c = fakeChain(); const rpc = async calls => (await c.rpc(calls)).map((x, i) => calls[i][0] === 'eth_estimateGas' ? null : x);
  assert.equal((await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets: W(1)}, {rpc})).code, 'SIMULATION_FAILED');
});

test('funding: one Multicall3 aggregate3Value from the main wallet, each wallet exactly its need, allowFailure false', async () => {
  const c = fakeChain(), wallets = W(3);
  const r = await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets, mainWallet: MAIN}, {rpc: c.rpc});
  assert.equal(r.funding.steps.length, 1);
  const [step] = r.funding.steps, each = BigInt(r.perWallet.fundingWei);
  assert.equal(step.to, MULTICALL3); assert.equal(step.from, MAIN); assert.equal(step.chainId, 4663); assert.equal(step.value, String(each * 3n)); assert.equal(step.burners, 3);
  assert.equal(step.data, aggregate3ValueData(wallets.map(target => ({target, allowFailure: false, value: each}))));
  // the ABI layout: selector, offset, length, three offsets, then (target, false, value, 0x80, empty bytes) per call
  const w = step.data.slice(10).match(/.{64}/g);
  assert.equal(step.data.slice(0, 10), '0x174dea71'); assert.equal(BigInt('0x' + w[0]), 32n); assert.equal(BigInt('0x' + w[1]), 3n);
  assert.deepEqual(w.slice(2, 5).map(x => Number(BigInt('0x' + x))), [96, 256, 416]);
  assert.equal('0x' + w[5].slice(24), wallets[0]); assert.equal(BigInt('0x' + w[6]), 0n); assert.equal(BigInt('0x' + w[7]), each); assert.equal(BigInt('0x' + w[8]), 128n); assert.equal(BigInt('0x' + w[9]), 0n);
  assert.equal(w.length, 2 + 3 + 3 * 5);
  const est = c.log.find(([m, p]) => m === 'eth_estimateGas' && p[0].to === MULTICALL3)[1];
  assert.equal(est[0].from, MAIN); assert.ok(BigInt(est[2][MAIN].balance) > each * 3n, 'estimated with a balance override');
  assert.equal(step.gas, String(BigInt(step.gasEstimate) * 12n / 10n));
  assert.match(r.sweep, /signed in your browser/);
});

test('funding over 20M gas splits into even steps, each estimated again, together paying every wallet once', async () => {
  const c = fakeChain({perTransferGas: 60_000n}); // 500 × 60k = 30M: two steps
  const wallets = W(500), r = await mintPlan({nftContract: NFT, quantityPerWallet: 1, wallets}, {rpc: c.rpc});
  assert.ok(r.funding.steps.length >= 2);
  assert.equal(r.funding.steps.reduce((n, s) => n + s.burners, 0), 500);
  for (const s of r.funding.steps) { assert.ok(BigInt(s.gasEstimate) <= 20_000_000n, s.gasEstimate); assert.equal(s.from, null); }
  assert.equal(r.funding.steps.reduce((v, s) => v + BigInt(s.value), 0n), BigInt(r.totals.fundingWei));
  assert.equal(r.txs.length, 500);
});

test('through the MCP: listed read-only at the Market Desk, and a many-wallet mint ask finds it', async () => {
  const call = async (method, params, q = '?full=1') => (await (await worker.fetch(new Request('https://worker.example/mcp' + q, {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), {}, {})).json()).result;
  const tool = (await call('tools/list', {})).tools.find(t => t.name === 'mint_plan');
  assert.equal(tool.annotations.readOnlyHint, true); assert.equal(tool.annotations.destructiveHint, false);
  assert.doesNotMatch(tool.description, /jazz ?cats?/i, 'kept off JazzCats asks');
  assert.equal((await call('tools/call', {name: 'find_tool', arguments: {query: 'mint this drop from 50 wallets'}})).structuredContent.tools[0].name, 'mint_plan');
  assert.equal((await call('tools/call', {name: 'find_tool', arguments: {query: 'mint JazzCats from this wallet'}})).structuredContent.tools[0].name, 'mint_jazzcats');
  const refused = await call('tools/call', {name: 'mint_plan', arguments: {nftContract: COLLECTION, quantityPerWallet: 1, wallets: W(1)}});
  assert.equal(refused.isError, true); assert.equal(refused.structuredContent.code, 'JAZZCATS_REFUSED');
  assert.equal(refused._meta['njc/place'].id, 'market-desk');
});
