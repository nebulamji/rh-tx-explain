// The package through Oak's own recipe code: import the npm archive as `oak recipes add` does, then build every transaction
// and read every read-only recipe. Nothing is signed or sent. Run it where Oak's code sees no keys (a sandbox):
//   npm pack ./oak-recipes && OAK=<node_modules>/@oakagentkit/addon OAK_RPC_URL=<rpc> STORE=<empty dir> node oak-recipes/tools/oak-load.mjs <the .tgz>
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
const OAK = process.env.OAK, tgz = process.argv[2], store = process.env.STORE;
const {addRecipes, listRecipes, buildRead, buildTx, removeRecipes} = await import(pathToFileURL(OAK + '/build/dist/recipes.js'));
const viem = createRequire(OAK + '/package.json')('viem');
const A = {jazz: '0x1f243c6638a6BEcd787f326b240227687A3835Bc', usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', flow: '0x338363c90595b8a35539c5F232108Cb4090f0d8e', payees: '0x5a493B2555fCeEa537d4674b27C050bBcFbD172F', rounds: '0x11a2E26A2233dbDDEB73854Ac15c827C14AbA3cA'};
const ME = '0x00000000000000000000000000000000000A11cE', H = '0x' + 'ab'.repeat(32), CALL = {asset: H, up: true, size: '2', salt: H, inputs: H};
const TX = {
  'fee-flow-buy': [{assets: [A.usdg], assetsReceiver: ME, epochId: '0', deadline: '1900000000', maxPayment: '1000000000000000000000'}, A.flow],
  'fee-flow-burn-held': [{}, A.flow], 'cat-payee-flush': [{cat: '1', token: A.usdg}, A.payees],
  'call-rounds-commit': [{root: H, tokenIds: ['1'], horizon: '3600', mode: '0'}, A.rounds],
  'call-rounds-reveal': [{roundId: '1', tokenIds: ['1'], controls: [H], calls: [CALL]}, A.rounds],
  'call-rounds-settle': [{roundId: '1', tokenIds: ['1'], controls: [H], calls: [CALL]}, A.rounds], 'call-rounds-unseat': [{tokenId: '1', agent: ME}, A.rounds]};
const READ = {'fee-flow-price': {}, 'fee-flow-epoch': {}, 'cat-payee-of': {cat: '1'}, 'cat-wallet-of': {cat: '1'}, 'call-rounds-round-of': {roundId: '1'}, 'call-rounds-stats-of': {tokenId: '1', mode: '0'}, 'agent-control-of': {agentId: '26026'}};
const added = await addRecipes(tgz, {directory: store}), listed = await listRecipes({directory: store});
assert.equal(added.length, 14); assert.deepEqual(listed.map(r => r.name).sort(), [...Object.keys(TX), ...Object.keys(READ)].sort());
assert.ok(listed.every(r => r.project === 'new-jazz-city'));
for (const r of listed) {
  if (r.kind === 'read') { const v = await buildRead(r, READ[r.name]); console.log(`read ${r.name}: ${JSON.stringify(v).slice(0, 110)}`); continue; }
  const [args, to] = TX[r.name], txs = buildTx(r, args, ME), last = txs.at(-1);
  assert.equal(txs.length, r.name === 'fee-flow-buy' ? 2 : 1, 'one approval in the package');
  assert.deepEqual([last.to, last.value, last.chainId], [to, '0', 4663], r.name);
  const d = viem.decodeFunctionData({abi: [r.function], data: last.data}); assert.equal(d.functionName, r.function.name);
  if (txs.length === 2) { const ap = viem.decodeFunctionData({abi: viem.parseAbi(['function approve(address,uint256)']), data: txs[0].data});
    assert.deepEqual([txs[0].to, ap.args[0], ap.args[1], txs[0].value], [A.jazz, A.flow, 10n ** 21n, '0'], 'exactly maxPayment of $JAZZ, to JazzFeeFlow'); }
  console.log(`tx ${r.name}: ${txs.length} transaction${txs.length > 1 ? 's' : ''} to ${to}`);
}
await assert.rejects(addRecipes(tgz, {directory: store}), /already exists/); await removeRecipes('new-jazz-city', {directory: store}); assert.equal((await listRecipes({directory: store})).length, 0);
console.log(`oak-load: 14 recipes through @oakagentkit/addon ${JSON.parse(readFileSync(OAK + '/package.json', 'utf8')).version}`);
