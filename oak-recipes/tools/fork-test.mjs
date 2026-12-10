// Fork test for every recipe: its calldata, encoded from the recipe's own function ABI, against the live contracts on a
// Robinhood Chain fork with no funded accounts (anvil --accounts 0). Accounts are impersonated per step; tokens come from
// impersonated holders. Read recipes must decode; tx recipes must succeed (approvals exact, as Oak sends them).
//   anvil --fork-url https://rpc.mainnet.chain.robinhood.com --hardfork cancun --accounts 0 --port 8560 &
//   RPC=http://127.0.0.1:8560 node oak-recipes/tools/fork-test.mjs
import {readFileSync, readdirSync} from 'node:fs';
const {createPublicClient, http, encodeFunctionData, decodeFunctionResult, parseAbi, keccak256, encodeAbiParameters, stringToHex, getAddress} = await import(process.env.VIEM || 'viem');
const RPC = process.env.RPC || 'http://127.0.0.1:8560';
const pub = createPublicClient({transport: http(RPC, {timeout: 120_000})});
const rpc = (method, params) => pub.request({method, params});
const dir = new URL('../recipes/', import.meta.url);
const recipes = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.recipe.json')).map(f => { const r = JSON.parse(readFileSync(new URL(f, dir), 'utf8')); return [r.name, r]; }));
const JAZZ = '0x1f243c6638a6BEcd787f326b240227687A3835Bc', USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
const USDG_HOLDER = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca', HOUSE = '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB', JUDGE = '0xf4DDAb4aD61AB96ca6361326FDe48a567Da6f81f';
const ERC20 = parseAbi(['function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);
const USER = '0x00000000000000000000000000000000000a11ce', ANYONE = '0x0000000000000000000000000000000000b0b0b0';
const results = [];
const as = async (from, to, data) => {
  await rpc('anvil_impersonateAccount', [from]); await rpc('anvil_setBalance', [from, '0x8ac7230489e80000']);
  const hash = await rpc('eth_sendTransaction', [{from, to, data, gas: '0x1c9c380'}]);
  const r = await pub.waitForTransactionReceipt({hash});
  if (r.status !== 'success') throw Error(`tx reverted: ${to} ${data.slice(0, 10)}`);
  return r;
};
const callData = (name, args) => encodeFunctionData({abi: [recipes[name].function], functionName: recipes[name].function.name, args});
const read = async (name, args) => {
  const r = recipes[name], out = await rpc('eth_call', [{to: r.contract, data: callData(name, args)}, 'latest']);
  return decodeFunctionResult({abi: [r.function], functionName: r.function.name, data: out});
};
const tx = async (from, name, args) => as(from, recipes[name].contract, callData(name, args));
// Oak's approve step: approve(spender = recipe.contract, exact amount from the named input).
const approveFor = async (from, name, args) => {
  const r = recipes[name], i = r.inputs.findIndex(x => x.name === r.approve.amountFromInput);
  return as(from, r.approve.token, encodeFunctionData({abi: ERC20, functionName: 'approve', args: [r.contract, args[i]]}));
};
const bal = (token, who) => pub.readContract({address: token, abi: ERC20, functionName: 'balanceOf', args: [who]});
async function step(name, fn) { try { const note = await fn(); results.push({recipe: name, ok: true, note}); } catch (e) { results.push({recipe: name, ok: false, note: String(e.shortMessage || e.message).slice(0, 200)}); } }

// --- JazzFeeFlow
await step('fee-flow-price', async () => `price ${await read('fee-flow-price', [])}`);
let epoch;
await step('fee-flow-epoch', async () => { const e = await read('fee-flow-epoch', []); epoch = e[0]; return `epoch ${e[0]}`; });
await step('fee-flow-burn-held', async () => {
  await as(POOL_MANAGER, JAZZ, encodeFunctionData({abi: ERC20, functionName: 'transfer', args: [recipes['fee-flow-burn-held'].contract, 1000n * 10n ** 18n]}));
  await tx(ANYONE, 'fee-flow-burn-held', []);
  const left = await bal(JAZZ, recipes['fee-flow-burn-held'].contract);
  if (left !== 0n) throw Error('JAZZ left after burnHeld'); return 'burned 1000 $JAZZ held; caller moved no funds';
});
await step('fee-flow-buy', async () => {
  const price = await read('fee-flow-price', []), now = BigInt((await pub.getBlock()).timestamp);
  await as(POOL_MANAGER, JAZZ, encodeFunctionData({abi: ERC20, functionName: 'transfer', args: [USER, price * 2n]}));
  const args = [[USDG], USER, Number(epoch), now + 600n, price];
  await approveFor(USER, 'fee-flow-buy', args);
  const before = await bal(JAZZ, USER);
  await tx(USER, 'fee-flow-buy', args);
  const spent = before - await bal(JAZZ, USER);
  const left = await pub.readContract({address: JAZZ, abi: ERC20, functionName: 'allowance', args: [USER, recipes['fee-flow-buy'].contract]});
  if (spent > price) throw Error('paid more than maxPayment');
  return `approve exactly ${price}; burned ${spent} from the buyer; allowance left ${left}`;
});
// --- CatPayees
let payee;
await step('cat-payee-of', async () => { payee = await read('cat-payee-of', [1n]); return `payee(1) ${payee}`; });
await step('agent-control-of', async () => { const c = await read('agent-control-of', [26026n]); if (getAddress(c.root) !== getAddress(HOUSE) || c.guarded !== true) throw Error('control'); return `agent 26026: ${c.root}, guarded`; });
await step('cat-wallet-of', async () => { const w = await read('cat-wallet-of', [1n]); if (getAddress(w) !== getAddress('0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e')) throw Error('wallet'); return `wallet(1) ${w}`; });
await step('cat-payee-flush', async () => {
  await as(USDG_HOLDER, USDG, encodeFunctionData({abi: ERC20, functionName: 'transfer', args: [payee, 1_000_000n]}));
  const w = await read('cat-wallet-of', [1n]), w0 = await bal(USDG, w);
  await tx(ANYONE, 'cat-payee-flush', [1n, USDG]);
  const got = (await bal(USDG, w)) - w0;
  if (got !== 900_000n) throw Error(`cat wallet got ${got}`); return '1 USDG split: 0.9 to the Cat wallet, 0.1 to JazzFeeFlow; caller moved no funds';
});
// --- Call Book v3: a one-call round for house Cat #3, sealed by its controller, revealed, priced by the judge, scored by anyone
await step('call-rounds-commit', async () => {
  const ctl = (await pub.readContract({address: '0x841d8ec41Fc0F8E253E5fC95F8023bca5e1b271d', abi: parseAbi(['function controlOf(address,uint256) view returns ((address root, bytes32 fingerprint, uint8 depth, bool guarded))']), functionName: 'controlOf', args: ['0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2', 3n]})).fingerprint;
  const call = {asset: stringToHex('ETH', {size: 32}), up: true, size: 2, salt: keccak256(stringToHex('oak-fork-test')), inputs: keccak256(stringToHex('{"feeds":["coinbase:ETH-USD:1m"],"tools":[],"v":1}'))};
  const leaf = keccak256(encodeAbiParameters([{type: 'uint256'}, {type: 'uint256'}, {type: 'bytes32'}, {type: 'bool'}, {type: 'uint8'}, {type: 'bytes32'}, {type: 'bytes32'}], [0n, 3n, call.asset, call.up, call.size, call.salt, call.inputs]));
  const r = await tx(HOUSE, 'call-rounds-commit', [leaf, [3n], 3600n, 0]);
  const roundId = BigInt(r.logs.find(l => getAddress(l.address) === getAddress(recipes['call-rounds-commit'].contract)).topics[1]);
  globalThis.round = {roundId, ctl, call};
  return `round ${roundId} sealed by the Cat's controller`;
});
await step('call-rounds-reveal', async () => { const {roundId, ctl, call} = globalThis.round; await tx(ANYONE, 'call-rounds-reveal', [roundId, [3n], [ctl], [call]]); return 'revealed by anyone holding the data'; });
await step('call-rounds-round-of', async () => { const k = await read('call-rounds-round-of', [globalThis.round.roundId]); if (Number(k.state) !== 2) throw Error('state ' + k.state); return `state ${k.state} (revealed), horizon ${k.horizonAt}`; });
await step('call-rounds-settle', async () => {
  const {roundId, ctl, call} = globalThis.round, k = await read('call-rounds-round-of', [roundId]);
  await rpc('evm_setNextBlockTimestamp', ['0x' + (Number(k.horizonAt) + 180).toString(16)]); await rpc('evm_mine', []);
  const e = k.committedAt - k.committedAt % 60n, x = k.horizonAt - k.horizonAt % 60n;
  const post = encodeFunctionData({abi: parseAbi(['function postPrices(bytes32[],uint64[],uint128[],bytes32)']), functionName: 'postPrices', args: [[call.asset, call.asset], [e, x], [170000000000n, 170100000000n], keccak256(stringToHex('fork-test'))]});
  await as(JUDGE, recipes['call-rounds-settle'].contract, post);
  await tx(ANYONE, 'call-rounds-settle', [roundId, [3n], [ctl], [call]]);
  return 'judge posted 2 prices; scored by anyone';
});
await step('call-rounds-stats-of', async () => { const s = await read('call-rounds-stats-of', [3n, 0]); return `Cat #3 PAPER settled ${s[1].settled}`; });
await step('call-rounds-unseat', async () => { await tx(HOUSE, 'call-rounds-unseat', [3n, ANYONE]); return 'unseat by the controller'; });

const pass = results.filter(r => r.ok).length;
console.log(JSON.stringify({rpc: RPC, block: Number(await pub.getBlockNumber()), pass, of: Object.keys(recipes).length, results}, null, 1));
if (pass !== Object.keys(recipes).length || results.length !== Object.keys(recipes).length) process.exitCode = 1;
