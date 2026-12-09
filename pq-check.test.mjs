// pq-check (wallet_pq_check, /cat/N/pq): a token-bound wallet's quantum readiness, read from the chain through a fake RPC: an
// EOA owner, an EIP-7702 owner, a Safe owner, a nested ERC-6551 owner (walked only when it is the same implementation from the
// same registry, as AccountV3 walks), no EntryPoint, an unknown implementation, a wallet not deployed yet, a token on another
// chain, an address that isn't token-bound; and Cat #1 replayed from a live read (fixtures/pq-cat1.json).
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {pqCheck, erc6551Address, catWalletAddress, readProxy, KNOWN_IMPLEMENTATIONS, TODAY, TODAY_JAZZCAT, TODAY_HASH, QUANTUM_VAULT, PQ_WALLET, PQ_WALLET_CODE} from './pq-check.mjs';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import {CITY_GUARDS} from './cat-approvals.mjs';
import worker from './worker.mjs';

const V3 = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec', PROXY = '0x55266d75d1a14e4572138116af39863ed6596e7f', EP = '0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789';
const NFT = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', OTHER_NFT = '0x' + '77'.repeat(20);
const word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const proxyCode = ({implementation = V3, salt = 0, chainId = 4663, tokenContract = NFT, tokenId}) =>
  '0x363d3d373d3d3d363d73' + implementation.slice(2) + '5af43d82803e903d91602b57fd5bf3' + word(salt) + word(chainId) + aw(tokenContract) + word(tokenId);
const SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

/// A fake chain: code, owners of (contract, id), nonces, the ERC-1967 slot and entryPoint() per address. rpc(calls) answers each
/// call (null for a revert) and counts batches.
const PU = '0x394777a58092892d136a90c4bb7e4350c72ac50fba6a0208128677f36527dcf5';
function chain({code = {}, owners = {}, nonces = {}, slots = {}, entryPoints = {}, grants = [], perms = {}, erc1271 = {}} = {}) {
  const log = [];
  const answer = ([m, p]) => {
    if (m === 'eth_blockNumber') return '0x' + (128_000_000).toString(16);
    // PermissionUpdated(owner, caller, granted) the wallet emitted, inside the asked window
    if (m === 'eth_getLogs') { const {address, topics, fromBlock, toBlock} = p[0]; assert.equal(topics[0], PU);
      return grants.filter(g => g.wallet === address && g.block >= Number(fromBlock) && g.block <= Number(toBlock))
        .map(g => ({address, blockNumber: '0x' + g.block.toString(16), data: '0x' + aw(g.owner) + aw(g.caller) + word(g.on ? 1 : 0)})); }
    if (m === 'eth_getCode') return code[p[0]] ?? '0x';
    if (m === 'eth_getTransactionCount') return '0x' + (nonces[p[0]] ?? 0).toString(16);
    if (m === 'eth_getStorageAt') return p[1] === SLOT ? '0x' + aw(slots[p[0]] ?? '0x0') : '0x' + word(0);
    if (m === 'eth_call') { const {to, data} = p[0];
      if (data.startsWith('0x1f9838b5')) return '0x' + word(perms[to + ':0x' + data.slice(34, 74) + ':0x' + data.slice(98, 138)] ? 1 : 0);
      if (data.startsWith('0x1626ba7e')) return erc1271[to] === 'magic' ? '0x1626ba7e' + '0'.repeat(56) : erc1271[to] === 'reject' ? '0x' + word(0) : null;
      if (data === '0xfc0c546a') { const c = readProxy(code[to]); return c ? '0x' + word(c.chainId) + aw(c.tokenContract) + word(c.tokenId) : null; }
      if (data === '0xb0d691fe') return entryPoints[to] !== undefined ? '0x' + aw(entryPoints[to]) : (code[to] && readProxy(code[to])?.implementation === V3) || to === V3 ? '0x' + aw(EP) : null;
      if (data.startsWith('0x6352211e')) { const o = owners[to + ':' + BigInt('0x' + data.slice(10))]; return o ? '0x' + aw(o) : null; }
      return null; }
    throw Error('fake chain: ' + m);
  };
  return {log, rpc: async calls => { log.push(calls); return calls.map(answer); }};
}
const base = (over = {}) => ({code: {[V3]: '0x60806040' + '00'.repeat(100), [EP]: '0x6080'}, ...over});
const EOA = '0x' + 'e0'.repeat(20);

test('an EOA owner whose key has sent transactions: the old key moves funds, and its public key is on chain', async () => {
  const w = catWalletAddress(7), cc = chain({...base({owners: {[NFT + ':7']: EOA}, nonces: {[EOA]: 3}}), code: {...base().code, [w]: proxyCode({tokenId: 7})}});
  const r = await pqCheck({cat: 7}, {rpc: cc.rpc});
  assert.equal(r.wallet, w); assert.equal(r.deployed, true);
  assert.equal(r.verdict.category, 'old_key_moves_funds'); assert.match(r.verdict.says, /a user operation signed by that key alone can move the wallet's funds/);
  assert.equal(r.account.implementation.name, 'Tokenbound AccountV3Upgradable'); assert.deepEqual(r.account.entryPoint, {address: EP, name: 'ERC-4337 EntryPoint v0.6', live: true});
  assert.deepEqual(r.owner, {path: [{token: {chainId: 4663, contract: NFT, tokenId: '7'}, owner: EOA}], root: EOA, rootType: 'eoa'});
  assert.equal(r.keyExposure.publicKeyExposed, true); assert.equal(r.keyExposure.nonce, 3);
  // a JazzCat has a step that closes it: the vault, in the app
  assert.equal(r.today, TODAY_JAZZCAT); assert.match(r.today, /post-quantum vault \(the JAZZ app, Vault: https:\/\/newjazzcity\.pages\.dev\/app\/\)/); assert.doesNotMatch(r.today, /Safe|quantum[- ]?(safe|proof)/i, 'no Safe presented as the fix; no "quantum-safe"');
  assert.match(r.after8141, /EIP-8141, with EIP-7851\) turn off the old key for transactions/); assert.match(r.after8141, /This wallet checks signatures that way\.$/);
  assert.doesNotMatch(JSON.stringify(r), /quantum[- ]?(safe|proof|secure)/i, 'never "quantum-safe" (house copy rule)');
  assert.deepEqual(r.grantedSigners, [], 'no grants on this wallet'); assert.doesNotMatch(JSON.stringify(r), /\b(soon|years|imminent|Q-day|break(s)? ECDSA by)\b/i, 'no predictions');
  assert.ok(cc.log.every(b => b.length <= 6), 'batches of at most 6');
  // the same key with nonce 0: not shown to be exposed, said carefully
  const fresh = chain({...base({owners: {[NFT + ':7']: EOA}}), code: {...base().code, [w]: proxyCode({tokenId: 7})}});
  const f = await pqCheck({cat: 7}, {rpc: fresh.rpc});
  assert.equal(f.keyExposure.publicKeyExposed, false); assert.match(f.keyExposure.says, /not proof its public key was never shown: off-chain signatures/);
});

test('an EIP-7702 owner is still a key: its old ECDSA key moves funds through the wallet', async () => {
  const w = catWalletAddress(8), delegate = '0x' + 'd7'.repeat(20);
  const c = chain({...base({owners: {[NFT + ':8']: EOA}, nonces: {[EOA]: 1}}), code: {...base().code, [w]: proxyCode({tokenId: 8}), [EOA]: '0xef0100' + delegate.slice(2)}});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc});
  assert.equal(r.verdict.category, 'old_key_moves_funds'); assert.equal(r.owner.rootType, 'eip7702'); assert.equal(r.owner.delegate, delegate);
  assert.equal(r.keyExposure.publicKeyExposed, true);
});

test('a Safe (contract) owner: the wallet asks the owner contract; no key exposure to report', async () => {
  const w = catWalletAddress(9), safe = '0x' + '5a'.repeat(20);
  const c = chain({...base({owners: {[NFT + ':9']: safe}}), code: {...base().code, [w]: proxyCode({tokenId: 9}), [safe]: '0x608060405273' + 'ab'.repeat(200)}});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc});
  assert.equal(r.verdict.category, 'owner_contract_checks'); assert.equal(r.owner.rootType, 'contract'); assert.equal(r.keyExposure, undefined); assert.equal(r.after8141, undefined);
  assert.match(r.verdict.says, /the wallet asks it to check a signature \(ERC-1271\)/);
  assert.match(r.verdict.says, /the question moves to that contract's own signers/); assert.match(r.verdict.says, /those owners are usually ECDSA keys, so their keys are what matters/);
  assert.doesNotMatch(r.verdict.says, /can't stand in/, 'a contract owner is not presented as closing the question');
});

test('a nested owner is walked only when it is an ERC-6551 account of the same implementation from the same registry', async () => {
  // Cat 10's wallet is owned by the wallet of token 3 of another collection (same implementation), which an EOA owns
  const w = catWalletAddress(10), parent = erc6551Address({implementation: V3, chainId: 4663, tokenContract: OTHER_NFT, tokenId: 3n});
  const c = chain({...base({owners: {[NFT + ':10']: parent, [OTHER_NFT + ':3']: EOA}, nonces: {[EOA]: 2}}),
    code: {...base().code, [w]: proxyCode({tokenId: 10}), [parent]: proxyCode({tokenContract: OTHER_NFT, tokenId: 3}), [OTHER_NFT]: '0x6080'}});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc});
  assert.equal(r.verdict.category, 'old_key_moves_funds'); assert.equal(r.owner.root, EOA);
  assert.deepEqual(r.owner.path.map(p => [p.token.contract, p.token.tokenId, p.owner]), [[NFT, '10', parent], [OTHER_NFT, '3', EOA]]);
  // a 6551 owner of another implementation is not walked (AccountV3's isERC6551Account): it is a contract owner
  const otherImpl = '0x' + '1b'.repeat(20), parent2 = erc6551Address({implementation: otherImpl, chainId: 4663, tokenContract: OTHER_NFT, tokenId: 3n});
  const c2 = chain({...base({owners: {[NFT + ':10']: parent2, [OTHER_NFT + ':3']: EOA}}),
    code: {...base().code, [w]: proxyCode({tokenId: 10}), [parent2]: proxyCode({implementation: otherImpl, tokenContract: OTHER_NFT, tokenId: 3}), [otherImpl]: '0x6080', [OTHER_NFT]: '0x6080'}});
  assert.equal((await pqCheck({wallet: w}, {rpc: c2.rpc})).verdict.category, 'owner_contract_checks');
  // the same code at an address the registry didn't make (CREATE2 doesn't match) is not walked either
  const fake = '0x' + 'fa'.repeat(20);
  const c3 = chain({...base({owners: {[NFT + ':10']: fake, [OTHER_NFT + ':3']: EOA}}), code: {...base().code, [w]: proxyCode({tokenId: 10}), [fake]: proxyCode({tokenContract: OTHER_NFT, tokenId: 3})}});
  assert.equal((await pqCheck({wallet: w}, {rpc: c3.rpc})).verdict.category, 'owner_contract_checks');
});

test('no EntryPoint: the old key signs, but can\'t send a user operation on its own', async () => {
  const w = catWalletAddress(11), deadEp = '0x' + 'de'.repeat(20);
  const c = chain({...base({owners: {[NFT + ':11']: EOA}, nonces: {[EOA]: 1}, entryPoints: {[catWalletAddress(11)]: deadEp}}), code: {...base().code, [w]: proxyCode({tokenId: 11})}});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc});
  assert.equal(r.verdict.category, 'old_key_signs_only'); assert.equal(r.account.entryPoint.live, false);
  assert.match(r.verdict.says, /can still authorize transfers in protocols that take contract signatures/, 'never reads as "can\'t move funds"');
});

test('an unknown implementation, an AccountProxy followed through its ERC-1967 slot, and an address that isn\'t token-bound', async () => {
  const strange = '0x' + '5e'.repeat(20), w = erc6551Address({implementation: strange, chainId: 4663, tokenContract: NFT, tokenId: 12n});
  const c = chain(base({code: {...base().code, [w]: proxyCode({implementation: strange, tokenId: 12}), [strange]: '0x6080'}, owners: {[NFT + ':12']: EOA}}));
  const r = await pqCheck({wallet: w}, {rpc: c.rpc});
  assert.equal(r.verdict.category, 'unknown_implementation'); assert.equal(r.account.implementation.name, 'unknown'); assert.equal(r.owner, undefined);
  // Tokenbound's AccountProxy: the code that runs is in the account's ERC-1967 slot
  const wp = erc6551Address({implementation: PROXY, chainId: 4663, tokenContract: NFT, tokenId: 13n});
  const cp = chain(base({code: {...base().code, [wp]: proxyCode({implementation: PROXY, tokenId: 13}), [PROXY]: '0x6080'}, slots: {[wp]: V3}, owners: {[NFT + ':13']: EOA}, entryPoints: {[wp]: EP}}));
  const rp = await pqCheck({wallet: wp}, {rpc: cp.rpc});
  assert.equal(rp.account.target, PROXY); assert.equal(rp.account.implementation.address, V3); assert.equal(rp.account.erc1967Slot, V3); assert.equal(rp.verdict.category, 'old_key_moves_funds');
  const empty = chain(base({code: {...base().code, [wp]: proxyCode({implementation: PROXY, tokenId: 13}), [PROXY]: '0x6080'}}));
  assert.equal((await pqCheck({wallet: wp}, {rpc: empty.rpc})).verdict.category, 'unknown_implementation', 'a proxy with nothing in its slot');
  const eoa = await pqCheck({wallet: EOA}, {rpc: chain(base()).rpc});
  assert.equal(eoa.verdict.category, 'not_token_bound'); assert.match(eoa.notes[0], /No code at this address/);
  assert.ok(KNOWN_IMPLEMENTATIONS[V3].ecdsa);
});

test('a JazzCat wallet not deployed yet is checked as it will be; a token on another chain has no owner here', async () => {
  const c = chain(base({owners: {[NFT + ':5000']: EOA}, nonces: {[EOA]: 9}}));
  const r = await pqCheck({cat: 5000}, {rpc: c.rpc});
  assert.equal(r.deployed, false); assert.equal(r.account.implementation.address, V3); assert.equal(r.account.entryPoint.live, true, 'entryPoint() read from the implementation');
  assert.equal(r.verdict.category, 'old_key_moves_funds'); assert.match(r.notes.join(' '), /Not deployed yet/);
  const w = erc6551Address({implementation: V3, chainId: 1, tokenContract: NFT, tokenId: 14n});
  const x = chain(base({code: {...base().code, [w]: proxyCode({chainId: 1, tokenId: 14})}}));
  const xr = await pqCheck({wallet: w}, {rpc: x.rpc});
  assert.equal(xr.verdict.category, 'no_owner_on_this_chain'); assert.equal(xr.owner.crossChain, true); assert.match(xr.verdict.says, /no key on this chain signs for the wallet/);
  await assert.rejects(pqCheck({cat: 0}, {rpc: c.rpc}), /cat is a JazzCat number/); await assert.rejects(pqCheck({wallet: 'nope'}, {rpc: c.rpc}), /wallet is a 0x address/);
});

// Cat #1, read live 12-04 and replayed: every call answered from the recorded answers (the owner's nonce is as it was then).
const FIX = JSON.parse(readFileSync(new URL('./fixtures/pq-cat1.json', import.meta.url), 'utf8'));
const replay = () => { const m = new Map(FIX.answers.map(([c, r]) => [JSON.stringify(c), r]));
  return async calls => calls.map(c => { const k = JSON.stringify(c); if (!m.has(k)) throw Error('not recorded: ' + k); return m.get(k); }); };

test('Cat #1, read live and replayed: Tokenbound V3, EntryPoint v0.6 live, the house key the owner, its public key on chain, City guards granted', async () => {
  const r = await pqCheck({cat: 1}, {rpc: replay(), knownSigners: CITY_GUARDS, logsFrom: 115_000_000});
  assert.deepEqual(r, FIX.expected);
  assert.equal(r.wallet, '0x1479be07e26976fd712db34f7bc1b8ac523f806e'); assert.equal(r.verdict.category, 'old_key_moves_funds');
  assert.equal(r.owner.root, '0xff122dfec6029510aa36996ec6f5a67c84d75bdb'); assert.equal(r.keyExposure.publicKeyExposed, true);
  const g = Object.fromEntries(r.grantedSigners.map(x => [x.signer, x]));
  assert.equal(g['0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49'].name, 'City guard v2'); assert.equal(g['0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49'].effectiveNow, true);
  assert.equal(g['0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49'].erc1271Test, 'reverted', 'a real isValidSignature call: no answer');
  assert.equal(g['0xd4fc2c3a3c5ab9a665a7de281587442b906852e9']?.effectiveNow, false, 'guard v1, granted by an earlier holder: not effective');
});

test('through the worker: wallet_pq_check is listed read-only at the Guard Post, found by a plain ask, and GET /cat/N/pq caches 5 minutes; granted signers from D1, never a log read', async t => {
  const m = new Map(FIX.answers.map(([c, r]) => [JSON.stringify(c), r]));
  t.mock.method(globalThis, 'fetch', async (url, init) => { const calls = JSON.parse(init.body);
    return Response.json((Array.isArray(calls) ? calls : [calls]).map(x => ({jsonrpc: '2.0', id: x.id, ...(m.has(JSON.stringify([x.method, x.params])) ? {result: m.get(JSON.stringify([x.method, x.params]))} : {error: {code: -32000, message: 'not recorded'}})}))); });
  const mcp = async (method, params) => (await (await worker.fetch(new Request('https://w.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), {}, {waitUntil() {}})).json()).result;
  const tool = (await mcp('tools/list', {})).tools.find(x => x.name === 'wallet_pq_check');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal((await mcp('tools/call', {name: 'find_tool', arguments: {query: 'is my cat\'s wallet quantum safe?'}})).structuredContent.tools[0].name, 'wallet_pq_check');
  const called = await mcp('tools/call', {name: 'wallet_pq_check', arguments: {cat: 1}});
  assert.equal(called.structuredContent.verdict.category, 'old_key_moves_funds'); assert.equal(called._meta['njc/place'].id, 'guard-post');
  assert.equal(called.structuredContent.grantedSigners, null, 'no D1 in this env: unread, and the verdict still answers');
  assert.equal(called.structuredContent.grantedSignersUnread, 'Granted signers: couldn\'t read right now.');
  // with the sweep's record in D1 (Cat #1's four PermissionUpdated events), each candidate confirmed with the recorded eth_calls
  const {PERM_SQL} = await import('./cat-permissions.mjs'), {DatabaseSync} = await import('node:sqlite'), {d1} = await import('./test-d1.mjs');
  const QDB = d1(new DatabaseSync(':memory:')), W1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', G1 = '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9', G2 = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49';
  for (const x of PERM_SQL) await QDB.prepare(x).run();
  await QDB.prepare('INSERT INTO njc_cat_permission_sweep VALUES (?,?,?)').bind(W1, 1, 130_176_688).run();
  for (const [i, [owner, caller, on, block]] of [['0xb7e507034618e122aef4a032d1678453b3c9f60b', G1, 1, 121156745], ['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', G1, 1, 122879940],
    ['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', G1, 0, 126639306], ['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', G2, 1, 126639306]].entries())
    await QDB.prepare('INSERT INTO njc_cat_permissions VALUES (?,?,?,?,?,?,?,?)').bind(W1, 1, owner, caller, on, block, i, '0x' + String(i).padStart(64, '0')).run();
  const methods = []; const recorded = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) => { for (const x of [JSON.parse(init.body)].flat()) methods.push(x.method); return recorded(url, init); });
  const withDb = (await (await worker.fetch(new Request('https://w.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'wallet_pq_check', arguments: {cat: 1}}})}), {QDB}, {waitUntil() {}})).json()).result.structuredContent;
  assert.deepEqual(withDb.grantedSigners.map(g => [g.signer, g.name, g.effectiveNow]), [[G1, 'City guard v1', false], [G2, 'City guard v2', true]]);
  assert.equal(withDb.grantsReadThrough, 130_176_688); assert.ok(!methods.includes('eth_getLogs'), 'no log reads from the worker');
  const res = await worker.fetch(new Request('https://w.example/cat/1/pq'), {}, {waitUntil() {}});
  assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
  assert.equal((await res.json()).verdict.category, 'old_key_moves_funds');
  t.mock.method(globalThis, 'fetch', async () => { throw Error('down'); });
  const bad = await worker.fetch(new Request('https://w.example/cat/2/pq'), {}, {waitUntil() {}});
  assert.equal(bad.headers.get('cache-control'), 'no-store'); assert.ok((await bad.json()).error);
});

const GUARD2 = '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49', TRADEBRIDGE = '0xe3655432a5a5f5de6e95b2cd704c2cb5359f6378';
const CITY = {[GUARD2]: CITY_GUARDS[GUARD2], [TRADEBRIDGE]: CITY_GUARDS[TRADEBRIDGE]};
test('granted signers: a City guard named and unable to sign, a granted key that can, an ERC-1271 contract, one that reverts (no claim), an old holder\'s grant, a revoked one', async () => {
  const w = catWalletAddress(20), OLD = '0x' + '01'.repeat(20), KEY = '0x' + 'cc'.repeat(20), C1271 = '0x' + '12'.repeat(20), ANY = '0x' + '99'.repeat(20), GONE = '0x' + '60'.repeat(20), SAFE = '0x' + '5a'.repeat(20);
  const c = chain({...base({owners: {[NFT + ':20']: EOA}, nonces: {[EOA]: 4}}),
    code: {...base().code, [w]: proxyCode({tokenId: 20}), [GUARD2]: '0x6080', [TRADEBRIDGE]: '0x6080', [C1271]: '0x6080', [ANY]: '0x6080', [SAFE]: '0x6080'},
    grants: [{wallet: w, owner: EOA, caller: GUARD2, on: true, block: 121_000_000}, {wallet: w, owner: EOA, caller: KEY, on: true, block: 122_000_000},
      {wallet: w, owner: EOA, caller: C1271, on: true, block: 122_000_001}, {wallet: w, owner: EOA, caller: ANY, on: true, block: 122_000_002}, {wallet: w, owner: EOA, caller: SAFE, on: true, block: 122_000_003},
      {wallet: w, owner: OLD, caller: TRADEBRIDGE, on: true, block: 100_000_000}, {wallet: w, owner: EOA, caller: GONE, on: true, block: 90_000_000}, {wallet: w, owner: EOA, caller: GONE, on: false, block: 95_000_000}],
    perms: Object.fromEntries([[GUARD2, EOA], [KEY, EOA], [C1271, EOA], [ANY, EOA], [SAFE, EOA], [TRADEBRIDGE, OLD]].map(([cl, o]) => [w + ':' + o + ':' + cl, true])),
    erc1271: {[C1271]: 'reject', [ANY]: 'magic'}});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc, knownSigners: CITY});
  const by = Object.fromEntries(r.grantedSigners.map(g => [g.signer, g]));
  assert.deepEqual(Object.keys(by).sort(), [GUARD2, KEY, C1271, ANY, SAFE, TRADEBRIDGE].sort(), 'the revoked grant is gone');
  assert.deepEqual([by[GUARD2].name, by[GUARD2].type, by[GUARD2].erc1271Test, by[GUARD2].effectiveNow], ['City guard v2', 'contract', 'reverted', true]);
  assert.equal(by[GUARD2].can, 'A City guard this wallet\'s holder granted: a contract that acts only within its own rules and can\'t sign for the wallet.');
  assert.equal(by[KEY].type, 'key'); assert.match(by[KEY].can, /^A key this wallet's holder granted: it can sign for this wallet and run any transaction from it/);
  assert.equal(by[C1271].erc1271Test, 'rejected'); assert.match(by[C1271].can, /with ERC-1271.*vouch for signatures its own check accepts/);
  assert.equal(by[ANY].erc1271Test, 'accepted'); assert.match(by[ANY].can, /may vouch for any signature for this wallet.*Check it\./);
  // an unknown contract that reverts on the test (a Safe does): no claim that it can't sign
  assert.equal(by[SAFE].erc1271Test, 'reverted'); assert.doesNotMatch(by[SAFE].can, /can't sign/); assert.match(by[SAFE].can, /says nothing about real ones: whether it can vouch for signatures depends on its own code/);
  assert.equal(by[TRADEBRIDGE].effectiveNow, false, 'granted by an earlier holder: not effective now'); assert.equal(by[TRADEBRIDGE].grantedBy, OLD);
  assert.equal(by[TRADEBRIDGE].can, 'Not in force now: it counts again only if that holder holds the NFT again. A City guard an earlier holder granted: a contract that acts only within its own rules and can\'t sign for the wallet.');
  assert.match(r.grantedKeys, /^1 granted key can also sign for this wallet/);
  assert.ok(c.log.every(b => b.length <= 6), 'batches of at most 6');
  // grants: false skips it (a census reads them in bulk)
  assert.equal((await pqCheck({wallet: w}, {rpc: c.rpc, grants: false})).grantedSigners, undefined);
});

test('granted signers from the host\'s record (the worker\'s D1): confirmed live with one eth_call each, no log reads; anything unreadable leaves the verdict standing and says so', async () => {
  const w = catWalletAddress(21), KEY = '0x' + 'cc'.repeat(20), GONE = '0x' + '60'.repeat(20);
  const c = chain({...base({owners: {[NFT + ':21']: EOA}, nonces: {[EOA]: 4}}), code: {...base().code, [w]: proxyCode({tokenId: 21}), [GUARD2]: '0x6080'},
    perms: {[w + ':' + EOA + ':' + GUARD2]: true, [w + ':' + EOA + ':' + KEY]: true}});
  const record = async wallet => (assert.equal(wallet, w), {through: 129_000_000, candidates: [{owner: EOA, caller: GUARD2}, {owner: EOA, caller: KEY}, {owner: EOA, caller: GONE}]});
  const r = await pqCheck({wallet: w}, {rpc: c.rpc, knownSigners: CITY, grants: record});
  assert.deepEqual(r.grantedSigners.map(g => [g.signer, g.type, g.effectiveNow]), [[GUARD2, 'contract', true], [KEY, 'key', true]], 'GONE: the chain says no longer granted');
  assert.equal(r.grantsReadThrough, 129_000_000); assert.ok(r.notes.some(n => /recorded up to block 129000000 \(read every 10 minutes\)/.test(n)));
  assert.match(r.grantedKeys, /^1 granted key can also sign/);
  assert.ok(!c.log.flat().some(x => Array.isArray(x) && x[0] === 'eth_getLogs') && !c.log.some(b => b.some(([m]) => m === 'eth_getLogs' || m === 'eth_blockNumber')), 'no log reads');
  const unreadOk = (x, re) => { assert.equal(x.verdict.category, 'old_key_moves_funds', 'the verdict stands'); assert.equal(x.grantedSigners, null); assert.match(x.grantedSignersUnread, re); assert.ok(x.notes.some(n => re.test(n))); };
  // the host has no record of this wallet / the record can't be read / the confirming call fails / it takes too long
  unreadOk(await pqCheck({wallet: w}, {rpc: c.rpc, grants: async () => ({unread: 'Granted signers: not read for this wallet.'})}), /^Granted signers: not read for this wallet\.$/);
  unreadOk(await pqCheck({wallet: w}, {rpc: c.rpc, grants: async () => { throw Error('D1 down'); }}), /^Granted signers: couldn't read right now\.$/);
  const flaky = async calls => { if (calls.some(([, p]) => String(p?.[0]?.data || '').startsWith('0x1f9838b5'))) throw Error('429'); return c.rpc(calls); };
  unreadOk(await pqCheck({wallet: w}, {rpc: flaky, grants: record}), /^Granted signers: couldn't read right now\.$/);
  const t0 = Date.now(), slow = await pqCheck({wallet: w}, {rpc: c.rpc, grants: () => new Promise(() => {}), grantsTimeoutMs: 50});
  unreadOk(slow, /couldn't read right now/); assert.ok(Date.now() - t0 < 2000);
});

// ---- owners with a key made only from hashes (S7c): the Quantum Vault and JazzPQWallet, read live ----
const sel = t => '0x' + bytesToHex(keccak_256(utf8ToBytes(t))).slice(0, 8);
const VAULT_CODE = '0x6080604052' + '00'.repeat(60), TITLE = '0x' + '5a'.repeat(32), HOT = '0x' + 'a7'.repeat(20);
/// the fake chain plus the vault's keyOf/nonceOf/operatorOf and a JazzPQWallet's factory()/homeChainId()/nonce()
function withHash(base, {titles = {}, hot = {}, pq = {}} = {}) {
  return async calls => {
    const plain = [], idx = [];
    const out = calls.map(([m, p], i) => {
      if (m !== 'eth_call') { plain.push([m, p]); idx.push(i); return undefined; }
      const {to, data} = p[0], arg = data.length >= 74 ? BigInt('0x' + data.slice(10, 74)) : null;
      if (to === QUANTUM_VAULT && data.startsWith(sel('keyOf(uint256)'))) return '0x' + (titles[arg] ?? '0'.repeat(64)).replace(/^0x/, '');
      if (to === QUANTUM_VAULT && data.startsWith(sel('nonceOf(uint256)'))) return '0x' + word(4);
      if (to === QUANTUM_VAULT && data.startsWith(sel('operatorOf(uint256)'))) { const h = hot[arg]; return '0x' + aw(h?.address ?? '0x0') + word(h?.until ?? 0); }
      if (pq[to] && data === sel('factory()')) return '0x' + aw(pq[to].factory ?? PQ_WALLET.factory);
      if (pq[to] && data === sel('homeChainId()')) return '0x' + word(pq[to].home ?? 4663);
      if (pq[to] && data === sel('nonce()')) return '0x' + word(2);
      if (pq[to] && data === sel('keyOf()')) return '0x' + (pq[to].keyOf ?? 'e1'.repeat(32));   // set only by the factory's initialize
      if (pq[to] && data === sel('handle()')) return '0x' + (pq[to].handle ?? 'f2'.repeat(32));
      plain.push([m, p]); idx.push(i); return undefined;
    });
    const got = plain.length ? await base(plain) : [];
    idx.forEach((i, k) => { out[i] = got[k]; });
    return out;
  };
}

test('a Cat in the Quantum Vault: hash_key_owner, read live; with a hot key it is named; no title, no claim', async () => {
  const w = catWalletAddress(9);
  const mk = (over = {}) => chain({...base({owners: {[NFT + ':9']: QUANTUM_VAULT}}), code: {...base().code, [w]: proxyCode({tokenId: 9}), [QUANTUM_VAULT]: VAULT_CODE}, ...over});
  let r = await pqCheck({cat: 9}, {rpc: withHash(mk().rpc, {titles: {9n: TITLE}})});
  assert.equal(r.verdict.category, 'hash_key_owner');
  assert.match(r.verdict.says, /^This Cat is in the JazzCats Quantum Vault\. The root owner holds this wallet with a key made only from hashes/);
  assert.match(r.verdict.says, /answers no ECDSA signature from any key, and no granted signer is in force\.$/);
  assert.equal(r.today, TODAY_HASH); assert.equal(r.keyExposure, undefined, 'no old key to expose');
  assert.deepEqual(r.hashOwner, {kind: 'JazzCats Quantum Vault', address: QUANTUM_VAULT, titleKey: TITLE, rank: 4, hotKey: null});
  assert.equal(r.owner.root, QUANTUM_VAULT); assert.equal(r.owner.rootType, 'contract');
  assert.doesNotMatch(JSON.stringify(r.verdict) + r.today, /quantum[- ]?(safe|proof|secure)/i);
  // a hot key the holder named: an ordinary key, capped payments only, said so
  r = await pqCheck({cat: 9}, {rpc: withHash(mk().rpc, {titles: {9n: TITLE}, hot: {9n: {address: HOT, until: 0}}})});
  assert.equal(r.verdict.category, 'hash_key_owner_signers', 'a hot key in force is another key that moves (capped) funds');
  assert.match(r.verdict.says, new RegExp(`hot key, ${HOT}, an ordinary key that can only make capped payments .* until revoked; it can never move the Cat\\.$`));
  // the vault holds the NFT but no title for it (never deposited with a key): no hash claim, the contract answer stands
  r = await pqCheck({cat: 9}, {rpc: withHash(mk().rpc, {titles: {}})});
  assert.equal(r.verdict.category, 'owner_contract_checks');
});

test('a hash-based owner with a signer in force, or signers that could not be read: hash_key_owner_signers', async () => {
  const w = catWalletAddress(9), KEY = '0x' + 'b5'.repeat(20);
  const cc = chain({...base({owners: {[NFT + ':9']: QUANTUM_VAULT}}), code: {...base().code, [w]: proxyCode({tokenId: 9}), [QUANTUM_VAULT]: VAULT_CODE},
    grants: [{wallet: w, owner: QUANTUM_VAULT, caller: KEY, on: true, block: 127_000_000}], perms: {[w + ':' + QUANTUM_VAULT + ':' + KEY]: true}});
  let r = await pqCheck({cat: 9}, {rpc: withHash(cc.rpc, {titles: {9n: TITLE}})});
  assert.equal(r.verdict.category, 'hash_key_owner_signers'); assert.match(r.verdict.says, /can't say no other key acts for it/);
  assert.equal(r.grantedSigners.filter(g => g.effectiveNow).length, 1);
  const quiet = chain({...base({owners: {[NFT + ':9']: QUANTUM_VAULT}}), code: {...base().code, [w]: proxyCode({tokenId: 9}), [QUANTUM_VAULT]: VAULT_CODE}});
  r = await pqCheck({cat: 9}, {rpc: withHash(quiet.rpc, {titles: {9n: TITLE}}), grants: () => ({unread: 'Granted signers: couldn\'t read right now.'})});
  assert.equal(r.verdict.category, 'hash_key_owner_signers', 'unread signers: no claim that none is in force');
  // a Cat wallet not deployed yet has no grants to read: the claim holds
  r = await pqCheck({cat: 9}, {rpc: withHash(chain({...base({owners: {[NFT + ':9']: QUANTUM_VAULT}}), code: {...base().code, [QUANTUM_VAULT]: VAULT_CODE}}).rpc, {titles: {9n: TITLE}})});
  assert.equal(r.deployed, false); assert.equal(r.verdict.category, 'hash_key_owner');
});

test('a JazzPQWallet: asked directly it is hash_key_wallet; as a Cat\'s owner, hash_key_owner; impostors are not', async () => {
  const PQ = '0x' + 'c4'.repeat(20);
  let r = await pqCheck({wallet: PQ}, {rpc: withHash(chain({code: {[PQ]: PQ_WALLET_CODE}}).rpc, {pq: {[PQ]: {}}})});
  assert.equal(r.verdict.category, 'hash_key_wallet'); assert.match(r.verdict.says, /^A JazzPQWallet from the City's factory: a wallet owned by a key made only from hashes/);
  assert.deepEqual(r.pqWallet, {kind: 'JazzPQWallet', address: PQ, factory: PQ_WALLET.factory, implementation: PQ_WALLET.implementation, actions: 2});
  assert.equal(r.today, TODAY_HASH);
  // the same code from another factory, another home chain, or other code: not ours, so no hash claim
  for (const [what, pq, code] of [['factory', {factory: '0x' + '99'.repeat(20)}, PQ_WALLET_CODE], ['home', {home: 1}, PQ_WALLET_CODE],
    ['code', {}, PQ_WALLET_CODE.replace(PQ_WALLET.implementation.slice(2), '11'.repeat(20))]]) {
    r = await pqCheck({wallet: PQ}, {rpc: withHash(chain({code: {[PQ]: code}}).rpc, {pq: {[PQ]: pq}})});
    assert.equal(r.verdict.category, 'not_token_bound', what);
  }
  // a copy of the clone that the factory never initialized (anyone can deploy the 44 bytes; factory() and homeChainId() are
  // the implementation's immutables, so it answers them): no key, no handle, so no claim, asked directly or as a Cat's owner
  for (const blank of [{keyOf: '0'.repeat(64)}, {handle: '0'.repeat(64)}]) {
    r = await pqCheck({wallet: PQ}, {rpc: withHash(chain({code: {[PQ]: PQ_WALLET_CODE}}).rpc, {pq: {[PQ]: blank}})});
    assert.equal(r.verdict.category, 'not_token_bound', JSON.stringify(Object.keys(blank)));
    const w0 = catWalletAddress(12);
    r = await pqCheck({cat: 12}, {rpc: withHash(chain({...base({owners: {[NFT + ':12']: PQ}}), code: {...base().code, [w0]: proxyCode({tokenId: 12}), [PQ]: PQ_WALLET_CODE}}).rpc, {pq: {[PQ]: blank}})});
    assert.equal(r.verdict.category, 'owner_contract_checks');
  }
  // a Cat whose owner is a JazzPQWallet
  const w = catWalletAddress(11);
  r = await pqCheck({cat: 11}, {rpc: withHash(chain({...base({owners: {[NFT + ':11']: PQ}}), code: {...base().code, [w]: proxyCode({tokenId: 11}), [PQ]: PQ_WALLET_CODE}}).rpc, {pq: {[PQ]: {}}})});
  assert.equal(r.verdict.category, 'hash_key_owner'); assert.match(r.verdict.says, /^Its owner is a JazzPQWallet\./); assert.equal(r.hashOwner.kind, 'JazzPQWallet');
});
