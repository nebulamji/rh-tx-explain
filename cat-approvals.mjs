// Open approvals on a Cat's wallet (12-04, from the post-quantum audit run with Factory's migrate-post-quantum skill:
// "allowances set before a sale survive it", reproduced as a drain). A token approval or an operator approval the Cat's
// wallet gave stays after the Cat is sold, so whoever it names can still move the Cat's tokens. The box sweep
// (approvals-sweep.mjs) writes every Approval / ApprovalForAll the wallet emitted as owner to njc_cat_approvals, and when the
// Cat last changed hands to njc_cat_held. This read re-checks each one live (allowance, isApprovedForAll, getApproved), lists
// only what is still open, and says which were set before the current holder took the Cat.
import {LABELS, QHOOKS_ROUTER, GUARD, JOB_BOARD} from './wallet-actions.mjs';
import {executeCalldata} from './cat-trade.mjs';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import {confirmGrants, describeSigners, walkOwner, JAZZCATS, GRANTS_UNREAD} from './pq-check.mjs';
import {permissionCandidates} from './cat-permissions.mjs';

// The City's own guard contracts, which holders grant on their Cat wallets (Tokenbound setPermissions). None has an ERC-1271
// selector in its bytecode, so none can sign for a wallet; each acts only through its own call rules (KB 12-04).
const GUARD_SAYS = {kind: 'a City guard', says: 'a contract that acts only within its own rules and can\'t sign for the wallet'};
export const CITY_GUARDS = {'0xd4fc2c3a3c5ab9a665a7de281587442b906852e9': {name: 'City guard v1', ...GUARD_SAYS}, '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49': {name: 'City guard v2', ...GUARD_SAYS},
  '0xe3655432a5a5f5de6e95b2cd704c2cb5359f6378': {name: 'City TradeBridge guard', ...GUARD_SAYS}};

export const SPENDERS = {...LABELS, [QHOOKS_ROUTER]: 'qHooks fee router', [GUARD]: 'CatWalletGuard (City grants)', [JOB_BOARD]: 'City job board',
  '0xcaf681a66d020601342297493863e78c959e5cb2': 'Uniswap SwapRouter02', '0x000000000022d473030f116ddee9f6b43ac78ba3': 'Uniswap Permit2',
  '0xea3e54770d126c114be3f092a250c12f7585baf9': 'Latens staking', '0x338363c90595b8a35539c5f232108cb4090f0d8e': 'JazzFeeFlow'};
const MAX = 30, BATCH = 6, UNLIMITED = 2n ** 255n;
const low = a => String(a || '').toLowerCase(), aw = a => low(a).replace(/^0x/, '').padStart(64, '0'), word = v => BigInt(v).toString(16).padStart(64, '0');
const str = h => { try { const b = String(h).slice(2); if (b.length < 128) return null; const n = Number(BigInt('0x' + b.slice(64, 128)));
  const s = new TextDecoder().decode(Uint8Array.from(b.slice(128, 128 + n * 2).match(/../g) || [], x => parseInt(x, 16))); return /^[\x20-\x7e]{1,16}$/.test(s) ? s : null; } catch { return null; } };
const units = (raw, d) => { const s = raw.toString().padStart(d + 1, '0'); return (s.slice(0, -d) + '.' + s.slice(-d)).replace(/\.?0+$/, '') || '0'; };

/// Tokenbound permissions on the Cat's wallet (setPermissions): every signer a root owner granted that is still granted, effective
/// only while its granter holds the Cat (AccountV3 keys a grant by the root owner who made it), each named and described
/// (pq-check: a key, or a contract with or without ERC-1271). The candidates come from D1 (the box sweep records every
/// PermissionUpdated; cat-permissions.mjs), each confirmed live with one eth_call: no log reads here. Throws {unread} when D1 has
/// no record of the wallet. Returns {through, permissions}.
export async function catPermissions({db, cat, wallet, rpc}) {
  const got = await permissionCandidates(db, low(wallet));
  if (got.unread) throw Object.assign(Error(got.unread), {unread: true});
  if (!got.candidates.length) return {through: got.through, permissions: []};
  const {owner} = await walkOwner({chainId: JAZZCATS.chainId, tokenContract: JAZZCATS.tokenContract, tokenId: BigInt(cat)}, {rpc, implementation: JAZZCATS.implementation});
  const grants = await confirmGrants(low(wallet), got.candidates, {rpc, rootOwner: owner});
  return {through: got.through, permissions: await describeSigners(grants, {rpc, knownSigners: CITY_GUARDS})};
}
const PERMISSIONS_NOTE = 'A permission (Tokenbound setPermissions) lets the signer it names call this wallet, and a key it names can also sign for it. It counts only while the holder who granted it holds the Cat. For which signatures the wallet accepts, ask wallet_pq_check.';

/// db: D1; rpc(calls) -> eth_call results. {error} when the approval tables or the chain can't be read; never a guess. open counts
/// the open approvals and the permissions that are live now, so it is never 0 while either is. Permissions that can't be read
/// don't fail the read: the approvals stand, and it says plainly that open counts approvals only this time.
export async function catApprovals({db, cat, wallet, rpc}) {
  const read = await approvalsOnly({db, cat, wallet, rpc});
  if (read.error) return read;
  let p;
  try { p = await catPermissions({db, cat, wallet, rpc}); }
  catch (e) { return {...read, approvalsOpen: read.open, permissionsLive: null, permissions: null, permissionsUnread: e.unread ? e.message : GRANTS_UNREAD,
    openCounts: 'open approvals only: the granted signers couldn\'t be read this time', permissionsNote: PERMISSIONS_NOTE, signatures: 'wallet_pq_check'}; }
  const live = p.permissions.filter(x => x.effectiveNow).length;
  return {...read, open: read.open + live, approvalsOpen: read.open, permissionsLive: live, permissions: p.permissions, permissionsReadThrough: p.through, permissionsNote: PERMISSIONS_NOTE, signatures: 'wallet_pq_check'};
}

async function approvalsOnly({db, cat, wallet, rpc}) {
  const w = low(wallet), n = Number(cat);
  let rows, held;
  try {
    rows = (await db.prepare('SELECT token, spender, kind, token_id, block, tx FROM njc_cat_approvals WHERE cat=? AND wallet=? ORDER BY block').bind(n, w).all()).results || [];
    held = await db.prepare('SELECT since_block, owner FROM njc_cat_held WHERE cat=?').bind(n).first();
  } catch { return {error: 'not read yet'}; }
  const latest = new Map(); for (const r of rows) latest.set([r.token, r.spender, r.kind, r.token_id ?? ''].join('|'), r);
  const all = [...latest.values()], list = all.slice(-MAX);
  const base = {source: 'every token and operator approval this Cat\'s wallet ever gave (its own Approval and ApprovalForAll events, swept from Robinhood Chain), each checked live; only what is still open is listed',
    note: 'An approval stays after a sale: whoever it names can still move what it covers. One "set before the current holder" was given by an earlier holder.',
    covers: 'every approval from 2026-12-04 on; before that, USDG, $JAZZ, partner tokens, every stock token Zolva lists, WETH/WBTC, JazzCats and Upoch agents (the backfill is still running for some Cats)'};
  if (!list.length) return {...base, open: 0, setBeforeThisHolder: 0, approvals: []};
  // one live check per approval, then symbol and decimals once per token; in batches the public nodes accept
  const tokens = [...new Set(list.map(r => r.token))];
  const calls = [...list.map(r => r.kind === 'erc20' ? ['eth_call', [{to: r.token, data: '0xdd62ed3e' + aw(w) + aw(r.spender)}, 'latest']]
      : r.kind === 'all' ? ['eth_call', [{to: r.token, data: '0xe985e9c5' + aw(w) + aw(r.spender)}, 'latest']]
      : ['eth_call', [{to: r.token, data: '0x081812fc' + word(r.token_id)}, 'latest']]),
    ...tokens.flatMap(t => [['eth_call', [{to: t, data: '0x95d89b41'}, 'latest']], ['eth_call', [{to: t, data: '0x313ce567'}, 'latest']]])];
  let res = [];
  const chunk = async part => { for (let t = 0; ; t++) { try { const r = await rpc(part); if (Array.isArray(r) && r.length === part.length) return r; throw Error('short'); }
    catch (e) { if (t >= 2) throw e; await new Promise(ok => setTimeout(ok, 400 * (t + 1))); } } };
  try { for (let i = 0; i < calls.length; i += BATCH) res.push(...await chunk(calls.slice(i, i + BATCH))); } catch { return {...base, error: 'Robinhood Chain did not answer the live check; try again'}; }
  const meta = new Map(tokens.map((t, k) => [t, [res[list.length + 2 * k], res[list.length + 2 * k + 1]]]));
  const out = [];
  list.forEach((r, i) => {
    const v = res[i], [sym, dec] = meta.get(r.token) || [], symbol = str(sym) || null;
    if (typeof v !== 'string' || v.length < 66) { out.push({token: r.token, symbol, spender: r.spender, spenderIs: SPENDERS[r.spender] || null, kind: r.kind, status: 'unread'}); return; }
    const x = BigInt(v.slice(0, 66));
    const open = r.kind === 'nft' ? low('0x' + v.slice(26, 66)) === r.spender : x !== 0n;
    if (!open) return;
    const d = typeof dec === 'string' && dec.length >= 66 ? Number(BigInt(dec.slice(0, 66))) : null;
    out.push({token: r.token, symbol, spender: r.spender, spenderIs: SPENDERS[r.spender] || null, kind: r.kind,
      covers: r.kind === 'all' ? 'every token of this collection the wallet holds' : r.kind === 'nft' ? `token #${r.token_id}` : x >= UNLIMITED ? 'unlimited' : d != null && d <= 36 ? `${units(x, d)}${symbol ? ' ' + symbol : ''}` : x.toString(),
      setAt: {block: r.block, tx: r.tx}, ...(held ? {setBeforeThisHolder: r.block < Number(held.since_block)} : {})});
  });
  return {...base, open: out.filter(a => a.status !== 'unread').length, setBeforeThisHolder: out.filter(a => a.setBeforeThisHolder).length,
    ...(held ? {holderSinceBlock: Number(held.since_block)} : {}), ...(all.length > MAX ? {checked: `the newest ${MAX} of ${all.length}`} : {}), approvals: out};
}

// Revoke (12-04): unsigned steps that close every open approval the read lists, sent by the holder through the Cat's wallet
// (execute): approve(spender, 0) for a token, setApprovalForAll(operator, false) for a collection, approve(0x0, id) for one
// NFT. The City prepares them; it holds nothing and signs nothing. facts: {cat, owner, rhWallet} from the live read.
// setPermissions(address[] callers, bool[] permissions) on the wallet itself, from its root owner: one signer set to false.
const SET_PERMISSIONS = '0x' + bytesToHex(keccak_256(utf8ToBytes('setPermissions(address[],bool[])'))).slice(0, 8);
export const unpermitData = signer => SET_PERMISSIONS + word(64) + word(128) + word(1) + aw(signer) + word(1) + word(0);
export function revokeSteps(read, facts) {
  const holder = low(facts.owner), wallet = low(facts.rhWallet), step = (to, data, what) => ({chainId: 4663, from: holder, to: wallet, value: '0', data: executeCalldata(to, 0n, data), what});
  // A live permission is removed by the holder's own call to the wallet (Tokenbound checks the caller is the root owner).
  const unpermit = (read.permissions || []).filter(p => p.effectiveNow).map(p => ({chainId: 4663, from: holder, to: wallet, value: '0', data: unpermitData(p.signer),
    what: `remove the permission this wallet's holder granted ${p.name || p.signer}` + (p.name ? ' (what it does for this Cat stops until it is granted again)' : '')}));
  return [...approvalSteps(read, step), ...unpermit];
}
function approvalSteps(read, step) {
  return (read.approvals || []).filter(a => a.status !== 'unread').map(a => a.kind === 'erc20'
    ? step(a.token, '0x095ea7b3' + aw(a.spender) + word(0), `set ${a.symbol || a.token}'s allowance for ${a.spenderIs || a.spender} to 0`)
    : a.kind === 'all' ? step(a.token, '0xa22cb465' + aw(a.spender) + word(0), `stop ${a.spenderIs || a.spender} moving the wallet's ${a.symbol || 'NFTs'}`)
    : step(a.token, '0x095ea7b3' + aw('0x0000000000000000000000000000000000000000') + word(String(a.covers).replace(/\D/g, '') || 0), `clear the approval on ${a.symbol || 'the NFT'} ${a.covers}`));
}
