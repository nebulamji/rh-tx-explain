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
//   owner_contract_checks the owner is a contract: the wallet asks it to check a signature (ERC-1271), so the question
//                         moves to that contract's own signers (a Safe's owners are usually ECDSA keys).
//   unknown_implementation the wallet's code is not one this check knows.
//   hash_key_owner        the root owner holds the title with a key made only from hashes, read live: the JazzCats Quantum
//                         Vault holding this Cat under a title key, or a JazzPQWallet from the City's factory. Neither answers
//                         an ECDSA signature for the wallet, and no granted signer is in force.
//   hash_key_owner_signers the same owner, but a granted signer is in force on the wallet (it can act too), or the granted
//                         signers couldn't be read, so this check can't say no other key acts for it.
//   hash_key_wallet       the address is itself a JazzPQWallet: a wallet owned by a hash-based key, no ECDSA anywhere.
// and two for wallets outside those: not_token_bound (no ERC-6551 account at the address) and no_owner_on_this_chain (the
// NFT has no owner this chain can read, so no key here signs for the wallet).
//   5. Granted signers (Tokenbound setPermissions): every PermissionUpdated the wallet emitted, each still-granted signer
//      confirmed live with permissions(owner, signer) (a grant counts only while the owner who made it is the root owner),
//      then what it is: a key (it can sign for the wallet and call it, like the owner) or a contract, and for a contract a
//      real ERC-1271 call (isValidSignature on a test hash and signature): no answer means it can't vouch for signatures and
//      acts only through its own calls into the wallet.
// Limits: same chain only; nonce 0 means no transaction was sent, not that the key was never shown (off-chain signatures,
// such as permits, listings or sign-in messages, reveal it too).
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
// Owners with a key made only from hashes (WOTS, keccak256), read live. Fixed addresses; no owner, admin or upgrade in either.
export const QUANTUM_VAULT = '0x3f2f4a13d2c8df72a7cad9bea93a5e849c47e9ee';   // JazzCatsQuantumVault, Robinhood Chain, block 133645914
export const PQ_WALLET = {factory: '0x4b028166ac7f5c7dd31a8b029cb163a35bd0d586', implementation: '0x476f87d9c444dc9a61008c69031e591ed9e9c17b'};   // block 133721143
// a JazzPQWallet is a Solady minimal proxy (44 bytes) of the factory's implementation
export const PQ_WALLET_CODE = '0x3d3d3d3d363d3d37363d73' + PQ_WALLET.implementation.slice(2) + '5af43d3d93803e602a57fd5bf3';
export const ENTRY_POINTS = {'0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789': 'ERC-4337 EntryPoint v0.6', '0x0000000071727de22e5e9d8baf0edac6f37da032': 'ERC-4337 EntryPoint v0.7'};
// For a JazzCat's wallet there is a step that closes it (the vault); other token-bound wallets keep TODAY.
export const TODAY_JAZZCAT = 'For a JazzCat there is a step that closes this: put it in the post-quantum vault (the JAZZ app, Vault: https://newjazzcity.pages.dev/app/). Its title then moves to a key made only from hashes, and its wallet answers no ECDSA signature from any key.';
export const TODAY_HASH = 'Keep the 24 words safe: they are the only way to act for it, and nobody can recover them.';
export const TODAY = 'No step fully closes this today. Holding the NFT in a contract wallet moves the question to that wallet\'s own signers: it helps only if that wallet\'s check doesn\'t accept ECDSA keys.';
const AFTER_8141 = 'Proposals that let an account switch to post-quantum signing (for example EIP-8141, with EIP-7851) turn off the old key for transactions, but EIP-7851 itself notes that contracts which check ECDSA signatures directly will still accept them until a separate change restricts ecrecover. This wallet checks signatures that way.';
const SAYS = {
  old_key_moves_funds: 'The wallet accepts an ECDSA signature from its owner\'s key, and its ERC-4337 EntryPoint is live: a user operation signed by that key alone can move the wallet\'s funds (anyone can submit it to the EntryPoint; its gas comes from the wallet\'s own ETH or its deposit there).',
  old_key_signs_only: 'The wallet accepts ECDSA signatures from its owner\'s key (ERC-1271), but has no live EntryPoint, so that key alone can\'t send a user operation from it. Signatures it accepts can still authorize transfers in protocols that take contract signatures (for example a marketplace order or a Permit2 transfer).',
  owner_contract_checks: 'The owner is a contract: the wallet asks it to check a signature (ERC-1271), so the question moves to that contract\'s own signers. A Safe checks its owners\' signatures with ecrecover, and those owners are usually ECDSA keys, so their keys are what matters; this check doesn\'t read them.',
  unknown_implementation: 'The wallet runs code this check doesn\'t know, so it can\'t say which signatures the wallet accepts.',
  not_token_bound: 'There is no ERC-6551 token-bound account at this address.',
  hash_key_owner: 'The root owner holds this wallet with a key made only from hashes (one-time keys from 24 words), so acting for it takes that key\'s signature. The wallet answers no ECDSA signature from any key, and no granted signer is in force.',
  hash_key_owner_signers: 'The root owner holds this wallet with a key made only from hashes (one-time keys from 24 words), but this check can\'t say no other key acts for it: see the granted signers and the hot key.',
  hash_key_wallet: 'A JazzPQWallet from the City\'s factory: a wallet owned by a key made only from hashes (one-time keys from 24 words), with no ECDSA anywhere. Every action is one execute signed by its current one-time key, and it answers no signature check (no ERC-1271). No owner, no admin, no upgrade.',
  no_owner_on_this_chain: 'The wallet\'s NFT has no owner this chain can read (it lives on another chain, or its contract has no code or no owner for it), so no key on this chain signs for the wallet.',
};

const lower = a => String(a ?? '').toLowerCase(), word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => lower(a).replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-f]{40}$/.test(lower(a)), isHex = h => typeof h === 'string' && /^0x[0-9a-f]*$/i.test(h);
const sel = s => '0x' + bytesToHex(keccak_256(utf8ToBytes(s))).slice(0, 8);
const TOKEN = sel('token()'), ENTRY_POINT = sel('entryPoint()'), OWNER_OF = '0x6352211e';
const PQ_FACTORY_OF = sel('factory()'), PQ_HOME = sel('homeChainId()'), PQ_NONCE = sel('nonce()'), PQ_KEY_OF = sel('keyOf()'), PQ_HANDLE = sel('handle()');
const VAULT_KEY_OF = sel('keyOf(uint256)'), VAULT_NONCE_OF = sel('nonceOf(uint256)'), VAULT_OPERATOR_OF = sel('operatorOf(uint256)');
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

const PERMISSION_UPDATED = '0x394777a58092892d136a90c4bb7e4350c72ac50fba6a0208128677f36527dcf5', PERMISSIONS = '0x1f9838b5', MAGIC_1271 = '0x1626ba7e';
export const GRANTS_UNREAD = 'Granted signers: couldn\'t read right now.';
// isValidSignature(bytes32, bytes) on a test hash and a 65-byte zero signature: what an ERC-1271 contract answers to a signature.
const TEST_1271 = MAGIC_1271 + 'ab'.repeat(32) + word(64) + word(65) + '00'.repeat(96);

/// The signers a wallet's root owners granted (Tokenbound setPermissions), from the wallet's own PermissionUpdated events
/// (10M-block windows, as the official node allows for one address and one topic; batches of 6), each still-granted one confirmed
/// live, effective only when its granter is `rootOwner`. Returns [{signer, grantedBy, effectiveNow}].
export async function readGrants(wallet, {rpc, rootOwner = null, logsFrom = 0, span = 10_000_000}) {
  const [head] = await rpc([['eth_blockNumber', []]]), to = Number(BigInt(head || '0x0')), calls = [];
  for (let from = logsFrom; from <= to; from += span) calls.push(['eth_getLogs', [{address: wallet, topics: [PERMISSION_UPDATED], fromBlock: '0x' + from.toString(16), toBlock: '0x' + Math.min(to, from + span - 1).toString(16)}]]);
  const latest = new Map();
  for (let i = 0; i < calls.length; i += 6) for (const logs of await rpc(calls.slice(i, i + 6))) for (const l of logs || []) {
    const d = String(l.data || '').slice(2).match(/.{64}/g) || []; if (d.length !== 3) continue;
    latest.set('0x' + d[0].slice(24) + ':0x' + d[1].slice(24), BigInt('0x' + d[2]) === 1n); }
  return confirmGrants(wallet, [...latest].filter(([, on]) => on).map(([k]) => { const [owner, caller] = k.split(':'); return {owner, caller}; }), {rpc, rootOwner});
}
/// Candidate grants [{owner, caller}] (from logs, or a host's own record of them) confirmed live, one cheap eth_call each:
/// permissions(owner, caller) on the wallet, in batches of 6. A call that doesn't answer throws: never read as "not granted".
export async function confirmGrants(wallet, candidates, {rpc, rootOwner = null}) {
  const out = [];
  for (let i = 0; i < candidates.length; i += 6) { const part = candidates.slice(i, i + 6);
    const got = await rpc(part.map(({owner, caller}) => ['eth_call', [{to: wallet, data: PERMISSIONS + aw(owner) + aw(caller)}, 'latest']]));
    part.forEach(({owner, caller}, k) => { if (!isHex(got[k]) || got[k].length <= 2) throw Error('the permission read did not answer');
      if (BigInt(got[k]) === 1n) out.push({signer: lower(caller), grantedBy: lower(owner), effectiveNow: !!rootOwner && lower(owner) === lower(rootOwner)}); }); }
  return out;
}

/// What each granted signer is and can do. A key can sign for the wallet and run any transaction from it, like the owner. A
/// contract runs transactions from the wallet as its own code allows, and is asked a real ERC-1271 question (isValidSignature on
/// a made-up hash and signature): erc1271Test is what it answered, 'accepted' (the magic value), 'rejected' (another answer: it
/// has ERC-1271) or 'reverted' (no answer: no ERC-1271, or one that reverts on a bad signature, as a Safe's does). A test it
/// didn't pass says nothing about real signatures, so "can't sign" is said only of a contract the host knows:
/// knownSigners: {address: {name, kind, says}} (a City's own guards, for example, read from their code), or {address: name}.
export async function describeSigners(grants, {rpc, knownSigners = {}}) {
  const out = [];
  for (let i = 0; i < grants.length; i += 3) { const part = grants.slice(i, i + 3);
    const got = await rpc(part.flatMap(g => [['eth_getCode', [g.signer, 'latest']], ['eth_call', [{to: g.signer, data: TEST_1271}, 'latest']]]));
    part.forEach((g, k) => {
      const t = ownerType(got[2 * k]), answer = got[2 * k + 1], known = knownSigners[g.signer], info = typeof known === 'string' ? {name: known} : known || null;
      const contract = t.type === 'contract', earlier = g.effectiveNow === false, who = earlier ? 'an earlier holder' : 'this wallet\'s holder';
      const erc1271Test = !contract ? null : isHex(answer) && answer.length >= 10 ? (answer.slice(0, 10).toLowerCase() === MAGIC_1271 ? 'accepted' : 'rejected') : 'reverted';
      const can = !contract ? `A key ${who} granted: it can sign for this wallet and run any transaction from it, like the owner.`
        : erc1271Test === 'accepted' ? `A contract ${who} granted that accepted a made-up test signature (ERC-1271): it may vouch for any signature for this wallet, and it can run any transaction from it that its own code allows. Check it.`
        : info?.says ? `${info.kind ? info.kind[0].toUpperCase() + info.kind.slice(1) : 'A contract'} ${who} granted: ${info.says}.`
        : erc1271Test === 'rejected' ? `A contract ${who} granted, with ERC-1271 (it rejected a made-up test signature): it can run any transaction from this wallet that its own code allows, and vouch for signatures its own check accepts.`
        : `A contract ${who} granted: it can run any transaction from this wallet that its own code allows. It did not answer a made-up test signature (ERC-1271), which says nothing about real ones: whether it can vouch for signatures depends on its own code.`;
      const inForce = earlier ? 'Not in force now: it counts again only if that holder holds the NFT again. ' : '';
      out.push({...g, type: contract ? 'contract' : 'key', ...(info?.name ? {name: info.name} : {}), ...(erc1271Test ? {erc1271Test} : {}), can: inForce + can});
    }); }
  return out;
}

/// A JazzPQWallet at `address`, or null. Its code must be the factory's clone, its factory() ours and its home chain this one,
/// but those are the implementation's immutables: any copy of the clone answers them. So it must also hold a key and a handle,
/// which only initialize() sets, and only the factory may call it, on a clone the factory itself just created. A copy that
/// someone else deployed has neither, and nothing sent to it could ever move: no claim is made for it.
export async function readPqWallet(address, code, {rpc, chainId = 4663}) {
  if (lower(code) !== PQ_WALLET_CODE) return null;
  const [f, h, n, k, hd] = await rpc([['eth_call', [{to: address, data: PQ_FACTORY_OF}, 'latest']], ['eth_call', [{to: address, data: PQ_HOME}, 'latest']],
    ['eth_call', [{to: address, data: PQ_NONCE}, 'latest']], ['eth_call', [{to: address, data: PQ_KEY_OF}, 'latest']], ['eth_call', [{to: address, data: PQ_HANDLE}, 'latest']]]);
  if (addrOf(f) !== PQ_WALLET.factory || !isHex(h) || h.length < 3 || BigInt(h) !== BigInt(chainId)) return null;
  const set = w => isHex(w) && w.length === 66 && !/^0x0{64}$/.test(w);
  if (!set(k) || !set(hd)) return null;
  return {kind: 'JazzPQWallet', address: lower(address), factory: PQ_WALLET.factory, implementation: PQ_WALLET.implementation,
    actions: isHex(n) && n.length > 2 ? Number(BigInt(n)) : null};
}
/// The Quantum Vault's hold on JazzCat `tokenId`: its title key (null when the vault holds no title for it), the rank, and the
/// hot key (an ordinary key that can only make capped payments from the Cat's wallet, never move the Cat), read live.
export async function readVaultTitle(tokenId, {rpc}) {
  const id = word(tokenId);
  const [k, n, op] = await rpc([['eth_call', [{to: QUANTUM_VAULT, data: VAULT_KEY_OF + id}, 'latest']], ['eth_call', [{to: QUANTUM_VAULT, data: VAULT_NONCE_OF + id}, 'latest']],
    ['eth_call', [{to: QUANTUM_VAULT, data: VAULT_OPERATOR_OF + id}, 'latest']]]);
  if (!isHex(k) || k.length !== 66 || /^0x0{64}$/.test(k)) return null;
  const w = isHex(op) && op.length >= 130 ? op.slice(2).match(/.{64}/g) : null, operator = w ? '0x' + w[0].slice(24) : null;
  return {kind: 'JazzCats Quantum Vault', address: QUANTUM_VAULT, titleKey: lower(k), rank: isHex(n) && n.length > 2 ? Number(BigInt(n)) : null,
    hotKey: operator && operator !== '0x' + '0'.repeat(40) ? {address: operator, validUntil: Number(BigInt('0x' + w[1]))} : null};
}

/// a: {wallet} or {cat}. rpc(calls) -> each call's result, null for a reverted call (batches of at most 6 here). cache: a Map the
/// caller may keep across checks (implementation and EntryPoint code lookups). chainId: the chain `rpc` reads (default 4663).
/// grants: how to find the granted signers. true (the default) reads the wallet's own PermissionUpdated logs; a function
/// wallet -> {candidates: [{owner, caller}], through} | {unread: reason} takes them from the host's own record instead (the worker
/// reads them from D1: wide log reads from Cloudflare time out); false skips them (a census reads them in bulk). Each candidate is
/// confirmed live. Granted signers that can't be read never fail the check: the verdict stands and the report says so.
/// grantsTimeoutMs: how long the granted-signer read may take. knownSigners: names the host knows. logsFrom: the first block for
/// the log read.
export async function pqCheck(a = {}, {rpc, chainId = 4663, cache = new Map(), grants = true, knownSigners = {}, logsFrom = 0, grantsTimeoutMs = 0} = {}) {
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
  if (!proxy && deployed) {
    const pq = await readPqWallet(wallet, code, {rpc, chainId});
    if (pq) { report.pqWallet = pq; return finish(report, {category: 'hash_key_wallet', today: TODAY_HASH}); }
  }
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
  const {path, owner, ownerCode, nonce, crossChain} = await walkOwner(proxy, {rpc, chainId, implementation: impl, walks: known.walks});
  if (!owner) return finish(report, {category: 'no_owner_on_this_chain', path, crossChain});
  const t = ownerType(ownerCode);
  report.owner = {path, root: owner, rootType: t.type, ...(t.delegate ? {delegate: t.delegate} : {}), ...(t.codeBytes ? {codeBytes: t.codeBytes} : {})};
  if (grants && deployed) {
    const read = async () => {
      let list, through = null;
      if (typeof grants === 'function') { const got = await grants(wallet);
        if (!got || got.unread || !Array.isArray(got.candidates)) throw Object.assign(Error(got?.unread || GRANTS_UNREAD), {unread: true});
        through = got.through ?? null; list = await confirmGrants(wallet, got.candidates, {rpc, rootOwner: owner}); }
      else list = await readGrants(wallet, {rpc, rootOwner: owner, logsFrom});
      return {g: await describeSigners(list, {rpc, knownSigners}), through}; };
    let timer;
    try {
      const reading = read(); reading.catch(() => {}); // a read that loses the race to the timeout may still fail later: handled
      const {g, through} = await (grantsTimeoutMs > 0 ? Promise.race([reading, new Promise((_, no) => { timer = setTimeout(() => no(Error('timeout')), grantsTimeoutMs); })]) : reading);
      report.grantedSigners = g; if (through != null) report.grantsReadThrough = through;
      const keys = g.filter(x => x.effectiveNow && x.type === 'key').length;
      if (keys) report.grantedKeys = `${keys} granted key${keys === 1 ? '' : 's'} can also sign for this wallet, like the owner.`;
    } catch (e) { report.grantedSigners = null; report.grantedSignersUnread = e.unread ? e.message : GRANTS_UNREAD; }
    finally { clearTimeout(timer); }
  }
  if (t.type === 'contract') {
    // a root owner that holds the title with a hash-based key: the Quantum Vault (for a JazzCat it holds under a title key),
    // or a JazzPQWallet
    const top = path[path.length - 1].token;
    const hash = owner === QUANTUM_VAULT && top.contract === JAZZCATS.tokenContract && top.chainId === chainId ? await readVaultTitle(BigInt(top.tokenId), {rpc})
      : await readPqWallet(owner, ownerCode, {rpc, chainId});
    if (hash) {
      report.hashOwner = hash;
      // the claim holds only when the granted signers were read and none is in force
      const inForce = Array.isArray(report.grantedSigners) ? report.grantedSigners.filter(g => g.effectiveNow) : null;
      // and no hot key named: it is an ordinary key that can move capped payments from the wallet
      const clear = !hash.hotKey && (!deployed || (inForce !== null && inForce.length === 0));
      const hot = hash.hotKey ? ` Its holder named a hot key, ${hash.hotKey.address}, an ordinary key that can only make capped payments from this wallet to the payees they listed${hash.hotKey.validUntil ? `, until ${new Date(hash.hotKey.validUntil * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ' until revoked'}; it can never move the Cat.` : '';
      const where = hash.kind === 'JazzPQWallet' ? 'Its owner is a JazzPQWallet.' : 'This Cat is in the JazzCats Quantum Vault.';
      const category = clear ? 'hash_key_owner' : 'hash_key_owner_signers';
      return finish(report, {category, says: `${where} ${SAYS[category]}${hot}`, today: TODAY_HASH});
    }
    return finish(report, {category: 'owner_contract_checks'});
  }
  const sent = isHex(nonce) ? Number(BigInt(nonce)) : null;
  report.keyExposure = {nonce: sent, publicKeyExposed: sent == null ? null : sent > 0,
    says: sent == null ? 'The owner\'s nonce could not be read.' : sent > 0 ? `The owner\'s nonce is ${sent} (transactions it sent, and any EIP-7702 authorizations it signed), so its public key is already on chain, where it can be collected now and attacked later.`
      : 'The owner\'s key has sent no transaction from this chain. That is not proof its public key was never shown: off-chain signatures (permits, listings, sign-in messages) and other chains reveal it too.'};
  return finish(report, {category: report.account.entryPoint?.live ? 'old_key_moves_funds' : 'old_key_signs_only'});
}

/// Who signs, by AccountV3's own rule: ownerOf (same chain only; a token contract without code or an ownerOf that reverts gives
/// none), then up while the owner is an ERC-6551 account of the same implementation from the same registry (its address
/// recomputed with CREATE2). token: {chainId, tokenContract, tokenId}. Returns {path, owner (null if none), ownerCode, nonce}.
export async function walkOwner(token, {rpc, chainId = 4663, implementation, walks = true}) {
  const path = []; let cur = {chainId: token.chainId, tokenContract: lower(token.tokenContract), tokenId: BigInt(token.tokenId)}, owner = null, ownerCode = null, nonce = null;
  for (let depth = 0; depth < 8; depth++) {
    owner = null;
    if (cur.chainId === chainId) {
      const [tc] = cur.tokenContract === JAZZCATS.tokenContract && chainId === 4663 ? ['0x1'] : await rpc([['eth_getCode', [cur.tokenContract, 'latest']]]);
      if (isHex(tc) && tc.length > 2) owner = addrOf((await rpc([['eth_call', [{to: cur.tokenContract, data: OWNER_OF + word(cur.tokenId)}, 'latest']]]))[0]);
    }
    path.push({token: {chainId: cur.chainId, contract: cur.tokenContract, tokenId: cur.tokenId.toString()}, owner});
    if (!owner || owner === '0x' + '0'.repeat(40)) return {path, owner: null, crossChain: cur.chainId !== chainId};
    [ownerCode, nonce] = await rpc([['eth_getCode', [owner, 'latest']], ['eth_getTransactionCount', [owner, 'latest']]]);
    const up = (ownerCode || '').length === 2 + 346 ? readProxy(ownerCode) : null;
    if (up && up.implementation === implementation && walks && erc6551Address({...up, registry: ERC6551_REGISTRY}) === owner) { cur = up; continue; }
    break;
  }
  return {path, owner, ownerCode, nonce};
}

function finish(report, {category, extra = [], path, crossChain, says, today}) {
  if (path) report.owner = {path, root: null, rootType: null, ...(crossChain ? {crossChain: true} : {})};
  report.verdict = {category, says: says ?? SAYS[category]};
  report.today = today ?? (report.token?.contract === JAZZCATS.tokenContract && report.chainId === 4663 ? TODAY_JAZZCAT : TODAY);
  if (['old_key_moves_funds', 'old_key_signs_only'].includes(category)) report.after8141 = AFTER_8141;
  report.notes = [...extra, ...(report.deployed === false && report.cat != null ? ['Not deployed yet: this is the wallet the JazzCat will have once it is created, with the same rules.'] : []),
    ...(report.grantedSignersUnread ? [report.grantedSignersUnread] : []),
    ...(report.grantsReadThrough != null ? [`Granted signers as recorded up to block ${report.grantsReadThrough} (read every 10 minutes); one granted since isn't listed yet.`] : []),
    'Same chain only.'];
  return report;
}

// The MCP tool (free, read-only). The host wires it to pqCheck with its own rpc.
export const WALLET_PQ_TOOL = {name: 'wallet_pq_check', title: 'Quantum readiness of a token-bound wallet (ERC-6551)',
  description: 'Free, read-only. For a token-bound wallet (ERC-6551, such as a JazzCat\'s wallet): which code it runs, who signs for it (the NFT owner, walked up to the root owner), whether that owner is a key, a contract or a key made only from hashes (a Cat in the JazzCats Quantum Vault, or a JazzPQWallet: the hash_key categories), whether the key\'s public key is already on chain, and whether a signature from that old key alone can move the wallet\'s funds through ERC-4337. Pass wallet (0x…) or cat (a JazzCat number). No predictions about quantum computers: only what the chain shows.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'a token-bound wallet address on Robinhood Chain'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'or a JazzCat number: its wallet is computed and checked'}}}};
