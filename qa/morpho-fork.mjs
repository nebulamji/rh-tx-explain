// Run against a disposable localhost Anvil fork pinned to Robinhood Chain block 126467206.
// node qa/morpho-fork.mjs http://127.0.0.1:18765
// Add --archive-catalog to read the untouched fork-point state from the archive provider.
// Anvil still executes all plans locally in both modes.
// Use --plans-only with the fixture block, or --catalog-only with any untouched recent fork.
import assert from 'node:assert/strict';
import {MORPHO, readMorpho, morphoPlan} from '../morpho.mjs';

const endpoint = new URL(process.argv[2] || 'http://127.0.0.1:18765');
assert.equal(endpoint.protocol, 'http:');
assert.equal(endpoint.hostname, '127.0.0.1');
const wallet = '0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a';
const marketId = '0x94ed33f7f7434357e585c041f8b14c47ddbd30af3ef178555e28f385e4e2460e';
const catalogOnly = process.argv.includes('--catalog-only');
const plansOnly = process.argv.includes('--plans-only');
assert.ok(!(catalogOnly && plansOnly));
const request = async (url, calls) => {
  const response = await fetch(url, {method: 'POST', redirect: 'manual', headers: {'content-type':'application/json'},
    body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc:'2.0', id, method, params})))});
  assert.ok(response.ok, `RPC HTTP ${response.status}`);
  const data = await response.json();
  return calls.map((_, id) => {
    const item = data.find(x => x.id === id);
    if (item?.error) throw Error(JSON.stringify(item.error));
    assert.ok(item && 'result' in item);
    return item.result;
  });
};
const rpc = calls => request(endpoint, calls);
const call = async (method, ...args) => (await rpc([[method, args]]))[0];
const node = await call('anvil_nodeInfo');
const forkBlock = node.forkConfig.forkBlockNumber;
assert.ok(Number.isSafeInteger(forkBlock));
if (!catalogOnly) assert.equal(forkBlock, Number(process.env.MORPHO_FORK_BLOCK || 126467206));
assert.equal(await call('eth_chainId'), '0x1237');
assert.equal(Number(await call('eth_blockNumber')), forkBlock);
const plan = (action, amount) => morphoPlan({action, amount, marketId}, rpc, {wallet});
async function apply(p) {
  assert.equal(p.execution, false);
  assert.equal(p.unsigned, true);
  for (const {from, to, data, value} of p.transactions) {
    assert.equal(from, wallet);
    const input = {from, to, data, value: '0x' + BigInt(value).toString(16)};
    await call('eth_call', input, 'latest');
    const tx = await call('eth_sendTransaction', {...input, gas: '0x989680'});
    let receipt;
    for (let i = 0; i < 20 && !receipt; i++) {
      receipt = await call('eth_getTransactionReceipt', tx);
      if (!receipt) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(receipt, 'The local fork mined the planned call');
    assert.equal(receipt.status, '0x1');
  }
}
if (!catalogOnly) {
  const snap = await call('evm_snapshot');
  try {
    await call('anvil_impersonateAccount', wallet);
    await call('anvil_setBalance', wallet, '0xde0b6b3a7640000');
    await assert.rejects(plan('borrow', '0.000001'), /liquidation limit/);
    await apply(await plan('supply', '1'));
    const collateral = await plan('post-collateral', '0.0000003');
    await apply(collateral);
    const borrow = await plan('borrow', '0.000001');
    assert.match(borrow.warning, /liquidation and loss of collateral/);
    assert.ok(Number(borrow.projectedHealth.healthFactor) > 1);
    assert.ok(Number(borrow.projectedHealth.liquidationPrice) > 0);
    await apply(borrow);
    const repay = await plan('repay', 'all');
    assert.equal(repay.maximumRepayment.raw, '1');
    assert.equal(repay.projectedHealth.status, 'no debt');
    await apply(repay);
    await apply(await plan('withdraw-collateral', '0.0000003'));
    const withdrawal = await plan('withdraw', '0.5');
    assert.equal(withdrawal.before.debt.raw, '0');
    await apply(withdrawal);
    const close = await plan('withdraw', 'all');
    const [{from, to, data}] = close.transactions;
    await call('eth_call', {from, to, data}, 'latest');
    console.log('PASS local fork: supply, post collateral, borrow, repay, withdraw collateral and withdraw supply');
  } finally {
    await call('evm_revert', snap);
  }
}
if (plansOnly) process.exit(0);

const started = Date.now();
const archiveMode = process.argv.includes('--archive-catalog');
const archive = 'https://rpc.mainnet.chain.robinhood.com';
const proxy = 'https://njc-read-proxy.vercel.app/api/rpc';
const publicRpc = 'https://robinhood-rpc.publicnode.com';
const base = await call('eth_getBlockByNumber', 'latest', false);
if (archiveMode) {
  const [remote] = await request(archive, [['eth_getBlockByNumber', [base.number, false]]]);
  assert.equal(remote.hash, base.hash);
  assert.equal(remote.stateRoot, base.stateRoot);
}
const catalogRpc = !archiveMode ? rpc : async calls => {
  if (calls[0][0] === 'eth_blockNumber') return [base.number];
  for (const [method, params] of calls) {
    if (method === 'eth_call') assert.equal(params[1].blockHash, base.hash);
    else if (method === 'eth_getLogs') assert.ok(Number(params[0].toBlock) <= forkBlock);
    else assert.deepEqual([method, params[0]], ['eth_getBlockByNumber', base.number]);
  }
  const providers = calls[0][0] === 'eth_call' ? [archive, publicRpc, proxy] : [archive, proxy];
  const out = [];
  for (let i = 0; i < calls.length; i += 5) {
    for (let attempt = 0; ; attempt++) {
      try { out.push(...await request(providers[(i / 5 + attempt) % providers.length], calls.slice(i, i+5))); break; }
      catch (e) {
        if (attempt === 5) throw e;
        await new Promise(resolve => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
  }
  return out;
};
const catalog = await readMorpho({includeInactive: true}, catalogRpc);
assert.equal(catalog.blockNumber, forkBlock);
assert.equal(catalog.marketContract, MORPHO);
assert.ok(catalog.discoveredMarkets > 0);
assert.equal(catalog.markets.length, catalog.discoveredMarkets);
assert.equal(new Set(catalog.markets.map(m => m.marketId)).size, catalog.discoveredMarkets);
assert.ok(catalog.markets.some(m => m.marketId === marketId && m.loan.symbol === 'USDG'));
console.log(JSON.stringify(catalog.audit));
console.log(`PASS ${archiveMode ? 'archive state at the local fork point' : 'local fork'}: ${catalog.discoveredMarkets} markets at ${catalog.blockNumber}, ${catalog.blockHash}, ${Date.now() - started}ms`);
