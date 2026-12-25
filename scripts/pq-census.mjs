#!/usr/bin/env node
// pq census (KB 12-04): every deployed JazzCat wallet (the ERC-6551 accounts the approvals sweep found created on Robinhood
// Chain, /srv/njc/state/approvals-sweep.json, as the record sweep reads them) run through pq-check.mjs, read-only, and counted:
// verdict categories per wallet and per distinct root owner (one holder can own many Cats), the root owners' types, and how
// many key owners' public keys are already on chain; and the signers root owners granted a permission (Tokenbound
// setPermissions: PermissionUpdated logs from the wallets, 100,000 blocks a query as the node allows for an address list, each
// confirmed with permissions(owner, caller)). Prints the JSON, then a one-line summary.
// Reads go to the official node in batches of at most 6, paced, retried on 429 and network errors; while a mint open is firing
// on the box (the mint-open lock) the census waits.
// Usage: node scripts/pq-census.mjs [--state /srv/njc/state/approvals-sweep.json] [--limit N]
import {readFileSync} from 'node:fs';
import {pqCheck, describeSigners} from '../pq-check.mjs';
import {CITY_GUARDS} from '../cat-approvals.mjs';

const RPC = process.env.RH_RPC || 'https://rpc.mainnet.chain.robinhood.com', LOCK = process.env.MINT_OPEN_LOCK || '/srv/njc/run/mint-open.lock';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'; // the official node wants one
const args = process.argv.slice(2), arg = k => args.includes(k) ? args[args.indexOf(k) + 1] : null;
const STATE = arg('--state') || '/srv/njc/state/approvals-sweep.json', LIMIT = Number(arg('--limit')) || Infinity;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const locked = () => { try { return JSON.parse(readFileSync(LOCK, 'utf8')).until > Date.now(); } catch { return false; } };
let requests = 0, retries = 0;
async function rpc(calls) {
  if (calls.length > 6) throw Error('batches of at most 6');
  for (let t = 0; ; t++) {
    while (locked()) await sleep(1000);
    requests++; await sleep(150);
    const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': UA}, signal: AbortSignal.timeout(15000),
      body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))}).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    const bad = !Array.isArray(j) || j.some(x => x.error && (x.error.code === 429 || /rate|limit|timeout|busy/i.test(x.error.message || '')));
    if (!bad) { const by = new Map(j.map(x => [x.id, x]));
      return calls.map((_, id) => { const a = by.get(id); if (a?.error && !(a.error.code === 3 || /revert/i.test(a.error.message || ''))) throw Error('RPC: ' + String(a.error.message).slice(0, 120)); return a && !a.error ? a.result : null; }); }
    if (t >= 6) throw Error('the official node did not answer');
    retries++; await sleep(1500 * (t + 1));
  }
}

const wallets = Object.entries(JSON.parse(readFileSync(STATE, 'utf8')).wallets || {}).map(([w, v]) => ({wallet: w, cat: v.cat})).sort((a, b) => a.cat - b.cat).slice(0, LIMIT);
const cache = new Map(), rows = [], errors = [];
for (const {wallet, cat} of wallets) {
  try { const r = await pqCheck({wallet}, {rpc, cache, grants: false}); rows.push({cat, wallet, category: r.verdict.category, root: r.owner?.root || null, rootType: r.owner?.rootType || null,
    exposed: r.keyExposure?.publicKeyExposed ?? null, implementation: r.account?.implementation?.name || null, entryPointLive: r.account?.entryPoint?.live ?? null}); }
  catch (e) { errors.push({cat, wallet, error: e.message}); }
}
// Granted signers: PermissionUpdated(owner, caller, granted) from any of the wallets since the first was created, then each
// (wallet, owner, caller) confirmed live, since a later event may have revoked it.
const PERMISSION_UPDATED = '0x394777a58092892d136a90c4bb7e4350c72ac50fba6a0208128677f36527dcf5', PERMISSIONS = '0x1f9838b5';
const state = JSON.parse(readFileSync(STATE, 'utf8')).wallets || {}, addrs = wallets.map(w => w.wallet);
const first = Math.min(...wallets.map(w => Number(state[w.wallet]?.created) || Infinity));
const head = Number((await rpc([['eth_blockNumber', []]]))[0]), grants = new Map();
for (let from = Number.isFinite(first) ? first : head; from <= head; from += 100_000) {
  const [logs] = await rpc([['eth_getLogs', [{address: addrs, topics: [PERMISSION_UPDATED], fromBlock: '0x' + from.toString(16), toBlock: '0x' + Math.min(head, from + 99_999).toString(16)}]]]);
  for (const l of logs || []) { const d = String(l.data).slice(2).match(/.{64}/g) || []; if (d.length === 3) grants.set(`${l.address.toLowerCase()}:${'0x' + d[0].slice(24)}:${'0x' + d[1].slice(24)}`, true); }
}
const live = [];
for (const k of grants.keys()) { const [wallet, owner, caller] = k.split(':');
  const [on] = await rpc([['eth_call', [{to: wallet, data: PERMISSIONS + owner.slice(2).padStart(64, '0') + caller.slice(2).padStart(64, '0')}, 'latest']]]);
  // Tokenbound keys a grant by the root owner who made it: it signs only while that owner is the wallet's root owner again.
  if (on && BigInt(on) === 1n) live.push({wallet, owner, caller, effectiveNow: rows.find(r => r.wallet === wallet)?.root === owner}); }
// what each still-granted signer is: a key, or a contract with or without ERC-1271 (a real isValidSignature call), named if known
const described = await describeSigners(live.map(g => ({signer: g.caller, grantedBy: g.owner, effectiveNow: g.effectiveNow, wallet: g.wallet})), {rpc, knownSigners: CITY_GUARDS});
const tally = list => list.reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {});
const owners = new Map(); for (const r of rows) if (r.root && !owners.has(r.root)) owners.set(r.root, r);
const keyOwners = [...owners.values()].filter(r => r.rootType === 'eoa' || r.rootType === 'eip7702');
const out = {schema: 'njc-pq-census/v1', at: new Date().toISOString(), chainId: 4663, source: STATE, wallets: wallets.length, checked: rows.length, errors,
  categories: tally(rows.map(r => r.category)), implementations: tally(rows.map(r => r.implementation || 'none')), entryPointLive: tally(rows.map(r => String(r.entryPointLive))),
  rootOwners: {distinct: owners.size, types: tally([...owners.values()].map(r => r.rootType)), categories: tally([...owners.values()].map(r => r.category))},
  keyOwners: {count: keyOwners.length, publicKeyExposed: keyOwners.filter(r => r.exposed === true).length, notSeen: keyOwners.filter(r => r.exposed === false).length},
  walletsWithExposedKeyOwner: rows.filter(r => r.exposed === true).length,
  grantedSigners: {scannedFrom: Number.isFinite(first) ? first : null, to: head, events: grants.size, live: live.length, effectiveNow: live.filter(g => g.effectiveNow).length,
    wallets: new Set(live.filter(g => g.effectiveNow).map(g => g.wallet)).size, keysEffective: described.filter(d => d.effectiveNow && d.type === 'key').length,
    erc1271: tally(described.filter(d => d.type === 'contract').map(d => d.erc1271Test)), list: described},
  requests, retries,
  notes: ['Read-only. publicKeyExposed: the owner key has sent a transaction on Robinhood Chain (nonce > 0); a key that has not may still have shown its public key off chain or on another chain.',
    'grantedSigners: further signers a root owner granted (Tokenbound setPermissions), still granted now. A key among them can sign for its wallet like the owner; a contract runs transactions from it as its own code allows, and the City\'s guards (named) can\'t sign for it.']};
console.log(JSON.stringify(out, null, 1));
const c = out.categories;
console.log(`pq census: ${rows.length} deployed JazzCat wallets: ${c.old_key_moves_funds || 0} old key moves funds, ${c.old_key_signs_only || 0} signs only, ${c.owner_contract_checks || 0} owner contract checks, ${c.unknown_implementation || 0} unknown code, ${c.no_owner_on_this_chain || 0} no owner here; ${owners.size} distinct root owners, ${keyOwners.length} of them keys, ${out.keyOwners.publicKeyExposed} with the public key already on chain; ${live.filter(g => g.effectiveNow).length} granted signer${live.filter(g => g.effectiveNow).length === 1 ? '' : 's'} in force now, ${described.filter(d => d.effectiveNow && d.type === 'key').length} of them keys that can sign and ${described.filter(d => d.effectiveNow && d.name).length} City guards (${live.length} still granted)${errors.length ? `; ${errors.length} not read` : ''}.`);
