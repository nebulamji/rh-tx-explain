// Fork simulation of the direct $JAZZ buy plans (jazz-v4.mjs): the exact calldata the plan returns, sent on an anvil fork of
// Robinhood Chain from a fresh, impersonated trader (never a public anvil key: they carry sweeper code on this chain).
// Usage: anvil --fork-url https://rpc.mainnet.chain.robinhood.com --port <free port>; node scripts/jazz-v4-fork-sim.mjs http://127.0.0.1:<port>
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {jazzBuyV4, JAZZ, USDG, ROUTER, WETH} from '../jazz-v4.mjs';
const RPC = process.argv[2]; if (!RPC) throw Error('usage: jazz-v4-fork-sim.mjs <anvil rpc url>');
let id = 0;
const rpc = async (method, params) => { const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: ++id, method, params})}); const j = await r.json(); if (j.error) throw Error(method + ': ' + JSON.stringify(j.error)); return j.result; };
assert.equal(parseInt(await rpc('eth_chainId', []), 16), 4663, 'a fork of Robinhood Chain');
const call = (to, data, block = 'latest') => rpc('eth_call', [{to, data}, block]);
const blockNumber = async () => { const b = await rpc('eth_getBlockByNumber', ['latest', false]); return {blockHash: b.hash, number: b.number, timestamp: b.timestamp}; };
const bal = async (token, who) => BigInt(await call(token, '0x70a08231' + who.slice(2).padStart(64, '0')));
const send = async (from, t) => {
  const h = await rpc('eth_sendTransaction', [{from, to: t.to, data: t.data, value: t.value, gas: '0x7a1200'}]);
  for (let i = 0; i < 120; i++) { const rc = await rpc('eth_getTransactionReceipt', [h]); if (rc) return rc; await new Promise(r => setTimeout(r, 500)); }
  throw Error('no receipt for ' + h);
};
const trader = '0x' + randomBytes(20).toString('hex');
const USDG_SOURCE = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca'; // the v3 WETH/USDG pool holds USDG; impersonated on the fork only
for (const a of [trader, USDG_SOURCE]) { await rpc('anvil_setBalance', [a, '0x' + (10n ** 18n).toString(16)]); await rpc('anvil_impersonateAccount', [a]); }
const funded = await send(USDG_SOURCE, {to: USDG, data: '0xa9059cbb' + trader.slice(2).padStart(64, '0') + (50n * 10n ** 6n).toString(16).padStart(64, '0'), value: '0x0'});
assert.equal(funded.status, '0x1', 'trader funded with 50 USDG on the fork');

// 1. USDG -> $JAZZ: approve Permit2, Permit2 allowance to the router, execute V4_SWAP.
const p = await jazzBuyV4({usdgAtoms: 5_000_000n, trader, slippageBps: 100}, {call, blockNumber});
assert.equal(p.transactions.length, 3);
const jazz0 = await bal(JAZZ, trader), usdg0 = await bal(USDG, trader);
for (const t of p.transactions) { const rc = await send(trader, t); assert.equal(rc.status, '0x1', 'tx ok: ' + t.what); }
const gotJazz = (await bal(JAZZ, trader)) - jazz0, spentUsdg = usdg0 - (await bal(USDG, trader));
console.log('USDG path: spent', spentUsdg, 'USDG atoms; got', gotJazz, '$JAZZ atoms; quoted', p.quote.expectedOutputAtoms, 'min', p.quote.minimumOutputAtoms);
console.log('  in plain words:', p.inPlainWords);
assert.equal(spentUsdg, 5_000_000n, 'exactly the USDG asked');
assert.ok(gotJazz >= BigInt(p.quote.minimumOutputAtoms), 'at least the minimum');
assert.equal(await bal(USDG, ROUTER), 0n, 'nothing left in the router');

// 2. ETH -> USDG -> $JAZZ in one transaction.
const e = await jazzBuyV4({ethWei: 2n * 10n ** 15n, trader, slippageBps: 100}, {call, blockNumber});
assert.equal(e.transactions.length, 1);
const jazz1 = await bal(JAZZ, trader);
const rc = await send(trader, e.transactions[0]); assert.equal(rc.status, '0x1', 'ETH buy ok');
const gotJazz2 = (await bal(JAZZ, trader)) - jazz1;
console.log('ETH path: 0.002 ETH got', gotJazz2, '$JAZZ atoms; quoted', e.quote.expectedOutputAtoms, 'min', e.quote.minimumOutputAtoms);
assert.ok(gotJazz2 >= BigInt(e.quote.minimumOutputAtoms), 'at least the minimum');
for (const tkn of [USDG, WETH, JAZZ]) assert.equal(await bal(tkn, ROUTER), 0n, 'nothing left in the router: ' + tkn);
assert.equal(BigInt(await rpc('eth_getBalance', [ROUTER, 'latest'])), 0n, 'no ETH left in the router');

// 3. A minimum the pool can't meet reverts and moves nothing.
const tight = await jazzBuyV4({usdgAtoms: 1_000_000n, trader, slippageBps: 0}, {call, blockNumber});
const raised = tight.transactions[2].data.replace(tight.quote.minimumOutputAtoms.length ? BigInt(tight.quote.minimumOutputAtoms).toString(16).padStart(64, '0') : 'x', (BigInt(tight.quote.minimumOutputAtoms) * 2n).toString(16).padStart(64, '0'));
assert.notEqual(raised, tight.transactions[2].data, 'the minimum is in the calldata');
for (const t of tight.transactions.slice(0, 2)) assert.equal((await send(trader, t)).status, '0x1');
const jazz2 = await bal(JAZZ, trader);
const rr = await send(trader, {...tight.transactions[2], data: raised}); const reverted = rr?.status === '0x0'; // a mined, failed receipt, not an infra error (Codex de4b897 P3)
assert.ok(reverted, 'an unmeetable minimum reverts'); assert.equal(await bal(JAZZ, trader), jazz2, 'and nothing moved');
console.log('jazz-v4 fork sim: all checks pass');
