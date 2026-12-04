// pq-check: a quantum-readiness check for token-bound wallets (ERC-6551). Read-only; it reads the chain through the `rpc` you
// pass in and decides nothing it can't read. Self-contained (only @noble/hashes), so it can be published on its own.
//
// What it checks, for one wallet (or a JazzCat's wallet, computed locally with CREATE2):
//   1. The wallet's code: an ERC-6551 account (the 173-byte EIP-1167 proxy with its token in the footer), which implementation
//      it runs (the proxy's target; a known ERC-1967 proxy implementation is followed through the account's ERC-1967 slot),
//      whether that implementation is one this check knows, and its ERC-4337 entryPoint() and whether that has code. A wallet
//      not deployed yet is checked as it will be (its implementation is fixed by its CREATE2 inputs).
//   2. Who signs for it, by the implementation's own rule (Tokenbound AccountV3, read from its verified source): the NFT's
//      owner (ownerOf, same chain only: a token on another chain, a token contract without code or an ownerOf that reverts
//      gives no owner), walked up while the owner is itself an ERC-6551 account of the same implementation from the same
//      registry (its address recomputed with CREATE2), to the root owner.
//   3. The root owner's type: a plain key (EOA), a key with EIP-7702 delegated code (0xef0100…), or a contract.
//   4. Key exposure: whether the root owner's key has sent a transaction (nonce > 0), which puts its public key on chain.
// The verdict, in fixed categories:
//   old_key_moves_funds   the owner is a key (EOA or EIP-7702) + the implementation accepts its ECDSA signature + a live
//                         EntryPoint: a user operation signed by that key alone can move the wallet's funds.
//   old_key_signs_only    the same, but no live EntryPoint: the key's signatures are accepted (ERC-1271), but it can't send a
//                         user operation on its own.
//   owner_contract_checks the owner is a contract: an ECDSA signature can't stand in for it; the wallet asks the contract.
//   unknown_implementation the wallet's code is not one this check knows.
// and two for wallets outside those: not_token_bound (no ERC-6551 account at the address) and no_owner_on_this_chain (the
// NFT has no owner this chain can read, so no key here signs for the wallet).
// Limits: same chain only; signers the root owner granted a permission (Tokenbound setPermissions) are further keys this
// check does not list; nonce 0 means no transaction was sent, not that the key was never shown (off-chain signatures, such
// as permits, listings or sign-in messages, reveal it too).
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';

export const ERC6551_REGISTRY = '0x000000006551c19487814612e58fe06813775758';
const ERC1967_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
// Implementations this check knows. ecdsa: the implementation accepts an ECDSA signature recovered to the owner's address.
export const KNOWN_IMPLEMENTATIONS = {
  '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec': {name: 'Tokenbound AccountV3Upgradable', ecdsa: true, walks: true,
    source: 'Sourcify exact match on Ethereum (1) and Base (8453), src/AccountV3Upgradable.sol, solc 0.8.17; 14,924 bytes on Robinhood Chain',
    how: '_isValidSignature: with v = 0 it asks a signer that _isValidSigner accepts (ERC-1271); otherwise ECDSA.tryRecover, then _isValidSigner: the NFT owner, the root owner, or a signer the root owner granted a permission. validateUserOp (ERC-4337) uses the same check.'},
  '0x55266d75d1a14e4572138116af39863ed6596e7f': {name: 'Tokenbound AccountProxy', proxy: true,
    source: 'Sourcify exact match on Ethereum and Base, src/AccountProxy.sol: an ERC-1967 proxy; the code that runs is the implementation in the account\'s ERC-1967 slot'},
};
export const ENTRY_POINTS = {'0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789': 'ERC-4337 EntryPoint v0.6', '0x0000000071727de22e5e9d8baf0edac6f37da032': 'ERC-4337 EntryPoint v0.7'};
export const TODAY = 'Hold the NFT in a contract wallet such as a Safe; the wallet\'s funds then follow that contract\'s own checks.';
const AFTER_8141 = 'If the owner\'s account later switches to another signature scheme (for example under the proposed EIP-8141), this wallet would still accept the old key, because it checks an ECDSA signature against the owner\'s address itself.';
const SAYS = {
  old_key_moves_funds: 'The wallet accepts an ECDSA signature from its owner\'s key, and its ERC-4337 EntryPoint is live: a user operation signed by that key alone can move the wallet\'s funds (anyone can submit it to the EntryPoint; its gas comes from the wallet\'s own ETH or its deposit there).',
  old_key_signs_only: 'The wallet accepts ECDSA signatures from its owner\'s key (ERC-1271), but has no live EntryPoint, so that key alone can\'t send a user operation from it. Signatures it accepts can still authorize transfers in protocols that take contract signatures (for example a marketplace order or a Permit2 transfer).',
  owner_contract_checks: 'The owner is a contract, so an ECDSA signature can\'t stand in for it: the wallet asks the owner contract to check the signature (ERC-1271), and that contract\'s own rules decide. For a Safe, that means its owners\' signatures, so their keys are what matters.',
  unknown_implementation: 'The wallet runs code this check doesn\'t know, so it can\'t say which signatures the wallet accepts.',
  not_token_bound: 'There is no ERC-6551 token-bound account at this address.',
  no_owner_on_this_chain: 'The wallet\'s NFT has no owner this chain can read (it lives on another chain, or its contract has no code or no owner for it), so no key on this chain signs for the wallet.',
};

const lower = a => String(a ?? '').toLowerCase(), word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => lower(a).replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-f]{40}$/.test(lower(a)), isHex = h => typeof h === 'string' && /^0x[0-9a-f]*$/i.test(h);
const sel = s => '0x' + bytesToHex(keccak_256(utf8ToBytes(s))).slice(0, 8);
const TOKEN = sel('token()'), ENTRY_POINT = sel('entryPoint()'), OWNER_OF = '0x6352211e';
const PROXY_6551 = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3([0-9a-f]{64})([0-9a-f]{64})([0-9a-f]{64})([0-9a-f]{64})$/i;

/// The ERC-6551 account address for (implementation, salt, chainId, tokenContract, tokenId) from `registry`: CREATE2 of the
/// registry's EIP-1167 proxy with its footer, as the registry deploys it.
export function erc6551Address({implementation, salt = 0n, chainId, tokenContract, tokenId, registry = ERC6551_REGISTRY}) {
  const code = '3d60ad80600a3d3981f3363d3d373d3d3d363d73' + lower(implementation).slice(2) + '5af43d82803e903d91602b57fd5bf3' + word(salt) + word(chainId) + aw(tokenContract) + word(tokenId);
  return '0x' + bytesToHex(keccak_256(hexToBytes('ff' + lower(registry).slice(2) + word(salt) + bytesToHex(keccak_256(hexToBytes(code)))))).slice(24);
}
export const JAZZCATS = {chainId: 4663, tokenContract: '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', implementation: '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec'};
export const catWalletAddress = cat => erc6551Address({...JAZZCATS, tokenId: BigInt(cat)});

// An ERC-6551 proxy's target and token, from its code (173 bytes: EIP-1167 to the implementation, then salt, chain, token, id).
export function readProxy(code) {
  const m = PROXY_6551.exec(String(code || ''));
  return m ? {implementation: '0x' + lower(m[1]), salt: BigInt('0x' + m[2]), chainId: Number(BigInt('0x' + m[3])), tokenContract: '0x' + lower(m[4]).slice(24), tokenId: BigInt('0x' + m[5])} : null;
}
const addrOf = w => isHex(w) && w.length === 66 ? '0x' + lower(w).slice(26) : null;
export const ownerType = code => !isHex(code) || code === '0x' ? {type: 'eoa'} : /^0xef0100[0-9a-f]{40}$/i.test(code) ? {type: 'eip7702', delegate: '0x' + lower(code).slice(8)} : {type: 'contract', codeBytes: (code.length - 2) / 2};

/// a: {wallet} or {cat}. rpc(calls) -> each call's result, null for a reverted call (batches of at most 6 here). cache: a Map the
/// caller may keep across checks (implementation and EntryPoint code lookups). chainId: the chain `rpc` reads (default 4663).
export async function pqCheck(a = {}, {rpc, chainId = 4663, cache = new Map()} = {}) {
  let wallet, expected = null;
  if (a.cat != null) {
    const n = Number(a.cat); if (!Number.isSafeInteger(n) || n < 1 || n > 5678) throw Object.assign(Error('cat is a JazzCat number, 1 to 5678'), {status: 400});
    wallet = catWalletAddress(n); expected = {implementation: JAZZCATS.implementation, salt: 0n, chainId: JAZZCATS.chainId, tokenContract: JAZZCATS.tokenContract, tokenId: BigInt(n)};
  } else {
    wallet = lower(a.wallet); if (!isAddr(wallet)) throw Object.assign(Error('wallet is a 0x address'), {status: 400});
  }
  const memo = async (key, call) => { if (!cache.has(key)) cache.set(key, (await rpc([call]))[0]); return cache.get(key); };
  const [code, tokenAnswer, slot] = await rpc([['eth_getCode', [wallet, 'latest']], ['eth_call', [{to: wallet, data: TOKEN}, 'latest']], ['eth_getStorageAt', [wallet, ERC1967_SLOT, 'latest']]]);
  const deployed = isHex(code) && code.length > 2;
  let proxy = deployed ? readProxy(code) : expected;
  const report = {schema: 'njc-pq-check/v1', chainId, wallet, ...(a.cat != null ? {cat: Number(a.cat)} : {}), deployed};
  if (!proxy) {
    // Not the standard proxy: an ERC-6551 account still answers token(); without either it is not token-bound.
    const t = isHex(tokenAnswer) && tokenAnswer.length >= 2 + 192 ? tokenAnswer.slice(2).match(/.{64}/g) : null;
    if (!deployed || !t) return finish(report, {category: 'not_token_bound', extra: deployed ? [] : ['No code at this address: an ordinary account, or a token-bound wallet not deployed yet (check a JazzCat by its number).']});
    proxy = {implementation: null, chainId: Number(BigInt('0x' + t[0])), tokenContract: '0x' + t[1].slice(24), tokenId: BigInt('0x' + t[2])};
  }
  // The code that runs: the proxy's target, or a known ERC-1967 proxy's implementation (the account's ERC-1967 slot).
  let impl = proxy.implementation, viaSlot = null;
  const slotAddr = addrOf(slot) && addrOf(slot) !== '0x' + '0'.repeat(40) ? addrOf(slot) : null;
  if (impl && KNOWN_IMPLEMENTATIONS[impl]?.proxy) { viaSlot = slotAddr; impl = slotAddr; }
  const known = impl ? KNOWN_IMPLEMENTATIONS[impl] : null;
  const implCode = impl ? await memo('code:' + impl, ['eth_getCode', [impl, 'latest']]) : null;
  report.account = {standard: 'ERC-6551', proxy: proxy.implementation ? 'EIP-1167 (173 bytes)' : 'not the standard proxy', target: proxy.implementation,
    implementation: impl ? {address: impl, ...(known ? {name: known.name, source: known.source, checks: known.how} : {name: 'unknown'}), codeBytes: isHex(implCode) ? (implCode.length - 2) / 2 : 0} : null,
    ...(viaSlot !== null ? {erc1967Slot: viaSlot} : slotAddr ? {erc1967Slot: slotAddr, erc1967Note: 'set, but this proxy delegates to its fixed target; the slot does not change the code that runs'} : {})};
  report.token = {chainId: proxy.chainId, contract: proxy.tokenContract, tokenId: proxy.tokenId.toString()};
  // ERC-4337: entryPoint() (an immutable of the implementation; asked of the wallet, or of the implementation when not deployed).
  const ep = addrOf(await (deployed ? rpc([['eth_call', [{to: wallet, data: ENTRY_POINT}, 'latest']]]).then(r => r[0]) : impl ? memo('ep:' + impl, ['eth_call', [{to: impl, data: ENTRY_POINT}, 'latest']]) : null));
  const epCode = ep ? await memo('code:' + ep, ['eth_getCode', [ep, 'latest']]) : null;
  report.account.entryPoint = ep ? {address: ep, name: ENTRY_POINTS[ep] || 'unknown', live: isHex(epCode) && epCode.length > 2} : null;
  if (!known || known.proxy || !isHex(implCode) || implCode.length <= 2) return finish(report, {category: 'unknown_implementation'});
  // Who signs: ownerOf, then up while the owner is an ERC-6551 account of the same implementation from the same registry.
  const path = []; let cur = {chainId: proxy.chainId, tokenContract: proxy.tokenContract, tokenId: proxy.tokenId}, owner = null, ownerCode = null, nonce = null;
  for (let depth = 0; depth < 8; depth++) {
    owner = null;
    if (cur.chainId === chainId) {
      const [tc] = cur.tokenContract === JAZZCATS.tokenContract && chainId === 4663 ? ['0x1'] : await rpc([['eth_getCode', [cur.tokenContract, 'latest']]]);
      if (isHex(tc) && tc.length > 2) owner = addrOf((await rpc([['eth_call', [{to: cur.tokenContract, data: OWNER_OF + word(cur.tokenId)}, 'latest']]]))[0]);
    }
    path.push({token: {chainId: cur.chainId, contract: cur.tokenContract, tokenId: cur.tokenId.toString()}, owner});
    if (!owner || owner === '0x' + '0'.repeat(40)) return finish(report, {category: 'no_owner_on_this_chain', path, crossChain: cur.chainId !== chainId});
    [ownerCode, nonce] = await rpc([['eth_getCode', [owner, 'latest']], ['eth_getTransactionCount', [owner, 'latest']]]);
    const up = (ownerCode || '').length === 2 + 346 ? readProxy(ownerCode) : null;
    if (up && up.implementation === impl && known.walks && erc6551Address({...up, registry: ERC6551_REGISTRY}) === owner) { cur = up; continue; }
    break;
  }
  const t = ownerType(ownerCode);
  report.owner = {path, root: owner, rootType: t.type, ...(t.delegate ? {delegate: t.delegate} : {}), ...(t.codeBytes ? {codeBytes: t.codeBytes} : {})};
  if (t.type === 'contract') return finish(report, {category: 'owner_contract_checks'});
  const sent = isHex(nonce) ? Number(BigInt(nonce)) : null;
  report.keyExposure = {nonce: sent, publicKeyExposed: sent == null ? null : sent > 0,
    says: sent == null ? 'The owner\'s nonce could not be read.' : sent > 0 ? `The owner\'s nonce is ${sent} (transactions it sent, and any EIP-7702 authorizations it signed), so its public key is already on chain, where it can be collected now and attacked later.`
      : 'The owner\'s key has sent no transaction from this chain. That is not proof its public key was never shown: off-chain signatures (permits, listings, sign-in messages) and other chains reveal it too.'};
  return finish(report, {category: report.account.entryPoint?.live ? 'old_key_moves_funds' : 'old_key_signs_only'});
}

function finish(report, {category, extra = [], path, crossChain}) {
  if (path) report.owner = {path, root: null, rootType: null, ...(crossChain ? {crossChain: true} : {})};
  report.verdict = {category, says: SAYS[category]};
  report.today = TODAY;
  if (['old_key_moves_funds', 'old_key_signs_only'].includes(category)) report.after8141 = AFTER_8141;
  report.notes = [...extra, ...(report.deployed === false && report.cat != null ? ['Not deployed yet: this is the wallet the JazzCat will have once it is created, with the same rules.'] : []),
    'Same chain only. Signers the root owner granted a permission (Tokenbound setPermissions) are further keys this check does not list.'];
  return report;
}

// The MCP tool (free, read-only). The host wires it to pqCheck with its own rpc.
export const WALLET_PQ_TOOL = {name: 'wallet_pq_check', title: 'Quantum readiness of a token-bound wallet (ERC-6551)',
  description: 'Free, read-only. For a token-bound wallet (ERC-6551, such as a JazzCat\'s wallet): which code it runs, who signs for it (the NFT owner, walked up to the root owner), whether that owner is a key or a contract, whether the key\'s public key is already on chain, and whether a signature from that old key alone can move the wallet\'s funds through ERC-4337. Pass wallet (0x…) or cat (a JazzCat number). No predictions about quantum computers: only what the chain shows.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'a token-bound wallet address on Robinhood Chain'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'or a JazzCat number: its wallet is computed and checked'}}}};
