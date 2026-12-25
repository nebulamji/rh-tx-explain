import {readDeadline} from './read-deadline.mjs';
// A Cat's legs: where each JazzCat lives and gets paid on every chain New Jazz City serves.
// The Cat's ERC-6551 wallet exists on Robinhood Chain only; an address on one chain is never assumed on another
// (spec §17). A leg elsewhere is either a key the City already knows (the holder's plain wallet, the City wallet
// for house Cats) or an account the current holder bound with signatures from both sides, tied to the Cat's
// ownership epoch, so a sale or a sell-and-buy-back leaves it stale. The City builds and reads; it holds nothing.
import {secp256k1} from '@noble/curves/secp256k1';
import {ed25519} from '@noble/curves/ed25519';
import {keccak_256} from '@noble/hashes/sha3';
import {isAddress as isSolAddress, getAddressEncoder} from '@solana/addresses';
import {EVM, CHAIN_KEYS, REGISTRY_8004, caip2, registryCaip, evmRpc} from './chains.mjs';

const enc = new TextEncoder();
const toHex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => { const s = h.replace(/^0x/, ''); if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw Error('bad hex'); return Uint8Array.from(s.match(/../g) || [], b => parseInt(b, 16)); };
const isEvm = a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a);
const lower = a => typeof a === 'string' ? a.toLowerCase() : a;
// EIP-7702 delegation keeps the same key in control: 0xef0100 ‖ delegate.
const keyControlled = code => code === '0x' || /^0xef0100[0-9a-f]{40}$/i.test(code || '');
const word = h => h.replace(/^0x/, '').padStart(64, '0');
const uint = n => BigInt(n).toString(16).padStart(64, '0');
const abiString = s => { const b = enc.encode(s); return uint(32) + uint(b.length) + toHex(b).slice(2).padEnd(Math.ceil(b.length / 32) * 64, '0'); };
const addrOf = r => typeof r === 'string' && /^0x0{24}[0-9a-f]{40}$/i.test(r) && BigInt(r) !== 0n ? '0x' + r.slice(26).toLowerCase() : null;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}

export const LEG_CHAINS = CHAIN_KEYS; // rh, base, bnb, eth, arb, solana

// Arc (chain 5042) is NOT a bindable EVM leg and NOT a payee chain: it is deliberately left out of EVM / CHAIN_KEYS, so
// cat_bind_leg and every tool that iterates EVM chains never treat it as payable. A Cat's ERC-6551 wallet exists on
// Robinhood Chain only; on Arc its address has no code, and an AccountV3 there would have no owner (the Cat lives on
// chain 4663), so anything sent to it on Arc could never be moved (RAETO-ON-ARC.md, read 12-01). What a Cat has on Arc is
// its Raeto account: one Raeto account per address on every chain, credits in USD, paid only through Raeto Pay, and
// opened by the current holder signing in as the Cat (EIP-1271 through the Cat's wallet on Robinhood Chain).
export const ARC = Object.freeze({network: 'arc', chain: 'eip155:5042', chainId: 5042, name: 'Arc'});
export function arcRaetoLeg(facts) {
  return {network: ARC.network, chain: ARC.chain, kind: 'raeto-account', source: 'raeto', account: null, payee: null,
    refusal: 'No on-chain payee on Arc. The Cat\'s wallet exists on Robinhood Chain only and has no owner on Arc, so anything sent to its address there can never be moved. Pay the Cat\'s Raeto account through Raeto Pay instead.',
    raeto: {account: lower(facts.rhWallet), rail: 'Raeto Pay (https://api.raeto.cc)',
      payVia: 'A Raeto Pay payment (pay, pay_on_delivery or recurring_payment) with payTo set to this account. It credits the Cat\'s Raeto account, which follows the NFT. It is payable once the account is opened and registered as a Raeto payee; check with Raeto before paying.',
      opens: 'The current holder signs Raeto\'s agent sign-in challenge as the Cat; the Cat\'s wallet approves it by EIP-1271 on Robinhood Chain, so after a sale only the new holder can sign in.',
      funding: 'Raeto credits: USDG sent from the Cat\'s own wallet on Robinhood Chain, or rCREDIT redeemed to this account from any wallet. A USDC deposit on Arc is credited to the address that sent it, so a deposit from any other wallet does not reach the Cat.',
      record: 'Its public record on Arc needs an ERC-8004 identity on Arc whose declared wallet is this account.'}};
}
export const BIND_WINDOW_S = 900;

export function legMessage({cat, chain, account, agentId, epoch, holder, at}) {
  return ['New Jazz City: bind a chain leg', `Cat: #${cat}`, `Chain: ${caip2(chain)}`, `Account: ${account}`,
    ...(agentId ? [`ERC-8004 agent on that chain: ${agentId}`] : []), `Ownership epoch: ${epoch}`, `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');
}
export function personalHash(message) {
  const m = enc.encode(message), p = enc.encode('\x19Ethereum Signed Message:\n' + m.length);
  const all = new Uint8Array(p.length + m.length); all.set(p); all.set(m, p.length); return keccak_256(all);
}
export function recoverSigner(message, signature) {
  try {
    const s = fromHex(signature); if (s.length !== 65) return null;
    let v = s[64]; if (v >= 27) v -= 27; if (v !== 0 && v !== 1) return null;
    const pub = secp256k1.Signature.fromCompact(s.slice(0, 64)).addRecoveryBit(v).recoverPublicKey(personalHash(message)).toRawBytes(false);
    return toHex(keccak_256(pub.slice(1)).slice(12));
  } catch { return null; }
}
async function erc1271(chain, account, hash, signature, fetcher) {
  const sig = fromHex(signature), data = '0x1626ba7e' + toHex(hash).slice(2) + uint(64) + uint(sig.length) + toHex(sig).slice(2).padEnd(Math.ceil(sig.length / 32) * 64, '0');
  const [code, r] = await evmRpc(chain, [['eth_getCode', [account, 'latest']], ['eth_call', [{to: account, data}, 'latest']]], fetcher);
  return typeof code === 'string' && code.length > 2 && !keyControlled(code) && typeof r === 'string' && r.toLowerCase().startsWith('0x1626ba7e');
}
// Proves the signature belongs to `account` on `chain`: a plain key (recovery) or a deployed contract wallet (ERC-1271).
export async function signedBy(chain, account, message, signature, fetcher) {
  if (typeof signature !== 'string' || !/^0x[0-9a-f]{130,}$/i.test(signature)) return false;
  if (lower(recoverSigner(message, signature)) === lower(account)) return true;
  return erc1271(chain, account, personalHash(message), signature, fetcher).catch(() => false);
}
export function solanaSignedBy(account, message, signature) {
  try {
    const sig = /^0x/.test(signature) ? fromHex(signature) : b58decode(signature);
    return sig.length === 64 && ed25519.verify(sig, enc.encode(message), new Uint8Array(getAddressEncoder().encode(account)));
  } catch { return false; }
}

const rowValid = (row, facts) => row && String(row.epoch) === String(facts.epoch) && lower(row.holder) === lower(facts.owner);

// facts: {cat, owner, holderEOA, epoch, rhWallet, projectOwned, agentId}. rows: bound legs from storage.
export async function catLegs(facts, {rows = [], cityWallet, solPayTo, fetcher, chainTimeoutMs = null} = {}) {
  const byChain = Object.fromEntries(rows.map(r => [r.chain, r]));
  const legs = [], stale = [], registrations = [];
  if (facts.agentId) registrations.push({agentId: Number(facts.agentId), agentRegistry: registryCaip('rh')});
  legs.push({network: 'rh', chain: caip2('rh'), account: facts.rhWallet, kind: 'erc6551-cat-wallet', source: 'cat-wallet',
    payee: facts.projectOwned && cityWallet ? lower(cityWallet) : lower(facts.rhWallet),
    note: facts.projectOwned ? 'House-held Cat: Robinhood Chain sales settle to the City wallet, which carries the income for New Jazz City.' : 'Paid straight to the Cat\'s own wallet, which follows the NFT.'});
  await Promise.all(Object.keys(EVM).filter(c => c !== 'rh').map(async chain => {
    const row = byChain[chain], bound = rowValid(row, facts);
    if (row && !bound) stale.push({network: chain, account: row.account, epoch: String(row.epoch), holder: row.holder});
    const candidate = bound ? lower(row.account) : facts.projectOwned && cityWallet ? lower(cityWallet) : facts.holderEOA ? lower(facts.holderEOA) : null;
    const source = bound ? 'bound' : candidate ? (facts.projectOwned ? 'city-wallet' : 'holder-wallet') : null;
    const calls = [['eth_getCode', [facts.rhWallet, 'latest']], ...(candidate ? [['eth_getCode', [candidate, 'latest']]] : []),
      ...(bound && row.agent_id ? [['eth_call', [{to: REGISTRY_8004, data: '0x6352211e' + uint(row.agent_id)}, 'latest']]] : [])];
    let res; try {
      const read = signal => evmRpc(chain, calls, fetcher, chainTimeoutMs ? {signal, attemptMs: Math.min(3000, Math.floor(chainTimeoutMs / 3))} : undefined);
      res = await (chainTimeoutMs ? readDeadline(chainTimeoutMs, read) : read());
    } catch {
      legs.push({network: chain, chain: caip2(chain), account: candidate, source, payee: null, refusal: `${EVM[chain].name} could not be read right now; no payee is quoted without a fresh read.`}); return;
    }
    const catWalletHere = typeof res[0] === 'string' ? res[0] !== '0x' : null, code = candidate ? res[1] : null;
    let payee = null, refusal = null;
    if (!candidate) refusal = 'No account on this chain yet. The holder binds one with cat_bind_leg (holder signature plus the account\'s own signature).';
    else if (typeof code !== 'string') refusal = 'Account could not be read on this chain.';
    else if (bound || keyControlled(code)) payee = candidate;
    else refusal = 'A contract sits at this address on this chain that the City did not verify; bind an account instead.';
    const leg = {network: chain, chain: caip2(chain), account: candidate, source, payee, ...(refusal ? {refusal} : {}),
      catWalletHere: catWalletHere === null ? 'unread' : catWalletHere ? 'deployed' : 'not deployed: never send to the Cat\'s Robinhood wallet address here'};
    if (bound && row.agent_id) {
      const owner = addrOf(res[res.length - 1]);
      leg.agent = {agentId: String(row.agent_id), registry: registryCaip(chain), verified: owner === lower(row.account)};
      if (leg.agent.verified) registrations.push({agentId: Number(row.agent_id), agentRegistry: registryCaip(chain)});
    }
    legs.push(leg);
  }));
  const sRow = byChain.solana, sBound = rowValid(sRow, facts);
  if (sRow && !sBound) stale.push({network: 'solana', account: sRow.account, epoch: String(sRow.epoch), holder: sRow.holder});
  const sol = sBound ? sRow.account : facts.projectOwned && solPayTo ? solPayTo : null;
  legs.push({network: 'solana', chain: caip2('solana'), account: sol, source: sBound ? 'bound' : sol ? 'house-solana' : null, payee: sol,
    ...(sol ? {} : {refusal: 'No Solana account yet. The holder binds one with cat_bind_leg (holder signature plus an Ed25519 signature from the Solana key).'})});
  const order = Object.fromEntries(LEG_CHAINS.map((c, i) => [c, i])); legs.sort((a, b) => order[a.network] - order[b.network]);
  legs.push(arcRaetoLeg(facts)); // after the sort: Arc is not in LEG_CHAINS
  return {schema: 'njc-cat-legs/v1', cat: Number(facts.cat), genesis: 'eip155:4663:0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2', ownershipEpoch: String(facts.epoch),
    holder: lower(facts.owner), houseHeld: !!facts.projectOwned, legs, registrations, stale,
    rules: 'One Cat, many native accounts. A payee is quoted only for an address the City has read on that chain. Bound legs follow the ownership epoch: a sale or buy-back makes them stale. No bridge, custody or execution.'};
}

// Builds the bind message, or verifies a signed bind and returns the row to store. Never stores by itself.
export async function bindLeg(args, facts, {now = Date.now(), fetcher} = {}) {
  const {chain, account, agentId, at, holderSignature, accountSignature} = args || {};
  if (chain === ARC.network) throw Error('Arc is not a bindable leg: a Cat\'s address has no owner on Arc. The Cat\'s Arc presence is its Raeto account, paid through Raeto Pay (see the Arc entry in cat_legs).');
  if (!LEG_CHAINS.includes(chain) || chain === 'rh') throw Error('chain must be one of base, bnb, eth, arb or solana (Robinhood Chain uses the Cat\'s own wallet).');
  if (chain === 'solana' ? !isSolAddress(account) : !isEvm(account)) throw Error('account must be an exact address on that chain.');
  if (chain !== 'solana' && lower(account) === lower(facts.rhWallet)) throw Error('The Cat\'s Robinhood wallet exists on Robinhood Chain only; bind an account that is yours on this chain.');
  if (agentId !== undefined && (chain === 'solana' || !/^[1-9]\d{0,9}$/.test(String(agentId)))) throw Error('agentId is an ERC-8004 id on that EVM chain.');
  const nowS = Math.floor(now / 1000), when = at === undefined ? nowS : Number(at);
  if (!Number.isSafeInteger(when) || Math.abs(nowS - when) > BIND_WINDOW_S) throw Error('at is stale; ask for a fresh message.');
  const message = legMessage({cat: facts.cat, chain, account: chain === 'solana' ? account : lower(account), agentId, epoch: facts.epoch, holder: facts.owner, at: when});
  if (!holderSignature) return {sign: message, at: when, signers: chain === 'solana' ? ['current Cat holder (personal_sign, EIP-191)', 'the Solana account (Ed25519 signMessage)'] : lower(account) === lower(facts.owner) ? ['current Cat holder (personal_sign, EIP-191)'] : ['current Cat holder (personal_sign, EIP-191)', 'the account itself (personal_sign, or ERC-1271 if it is a contract wallet on that chain)'],
    next: `Sign "sign" as listed, then call again with the same chain, account${agentId ? ', agentId' : ''}, at=${when}, holderSignature${chain === 'solana' || lower(account) !== lower(facts.owner) ? ' and accountSignature' : ''}, within 15 minutes.`};
  if (!await signedBy('rh', facts.owner, message, holderSignature, fetcher)) throw Error('holderSignature is not from the Cat\'s current holder.');
  // A plain-key holder signature also proves the same address on every EVM chain; a contract holder must prove it per chain.
  const holderKey = lower(recoverSigner(message, holderSignature)) === lower(facts.owner);
  const own = chain === 'solana' ? solanaSignedBy(account, message, accountSignature || '')
    : lower(account) === lower(facts.owner) && holderKey && !accountSignature ? true : await signedBy(chain, account, message, accountSignature || '', fetcher);
  if (!own) throw Error('accountSignature does not prove control of that account on that chain.');
  if (agentId !== undefined) {
    const [o] = await evmRpc(chain, [['eth_call', [{to: REGISTRY_8004, data: '0x6352211e' + uint(agentId)}, 'latest']]], fetcher);
    if (addrOf(o) !== lower(account)) throw Error(`ERC-8004 agent ${agentId} on ${EVM[chain].name} is not held by that account.`);
  }
  return {row: {cat: Number(facts.cat), chain, account: chain === 'solana' ? account : lower(account), epoch: String(facts.epoch), holder: lower(facts.owner),
    agent_id: agentId === undefined ? null : String(agentId), at: when, message, holder_sig: holderSignature, account_sig: accountSignature || holderSignature}};
}

// Unsigned ERC-8004 registration for the Cat on another EVM chain, sent by the account that will hold it there.
export async function registerTx({chain, account, uri}, {fetcher} = {}) {
  if (!EVM[chain] || chain === 'rh') throw Error('chain must be base, bnb, eth or arb.');
  if (!isEvm(account)) throw Error('account must be the EVM address that will hold the Cat\'s identity on that chain.');
  const data = '0xf2c298be' + abiString(uri);
  let predicted = null; try { const [r] = await evmRpc(chain, [['eth_call', [{from: account, to: REGISTRY_8004, data}, 'latest']]], fetcher); if (typeof r === 'string' && r.length === 66) predicted = BigInt(r).toString(); } catch {}
  return {schema: 'njc-unsigned-tx/v1', network: chain, chainId: EVM[chain].chainId, from: lower(account), to: REGISTRY_8004, value: '0x0', data, agentURI: uri,
    simulatedAgentId: predicted, signed: false, sent: false,
    next: 'Send from that account on that chain. Then bind it with cat_bind_leg (same chain and account, plus agentId) so the Cat\'s registration file lists it. The identity stays with that account and does not move with the Cat: after a sale the new holder registers fresh, and only the Cat\'s card lists which identities are current.'};
}

export const LEGS_SQL = `CREATE TABLE IF NOT EXISTS njc_cat_legs(cat INTEGER NOT NULL, chain TEXT NOT NULL, account TEXT NOT NULL, epoch TEXT NOT NULL,
 holder TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, message TEXT NOT NULL, holder_sig TEXT NOT NULL, account_sig TEXT NOT NULL, PRIMARY KEY(cat,chain))`;
export async function loadLegs(db, cat) {
  if (!db?.prepare) return [];
  try { const r = await db.prepare('SELECT chain,account,epoch,holder,agent_id,at FROM njc_cat_legs WHERE cat=?').bind(Number(cat)).all(); return r?.results || []; }
  catch (e) { if (/no such table/i.test(e?.message || '')) return []; throw e; }
}
export async function saveLeg(db, row) {
  if (!db?.prepare) throw Error('Leg storage unavailable.');
  await db.prepare(LEGS_SQL).run();
  await db.prepare(`INSERT INTO njc_cat_legs(cat,chain,account,epoch,holder,agent_id,at,message,holder_sig,account_sig) VALUES (?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(cat,chain) DO UPDATE SET account=excluded.account,epoch=excluded.epoch,holder=excluded.holder,agent_id=excluded.agent_id,at=excluded.at,message=excluded.message,holder_sig=excluded.holder_sig,account_sig=excluded.account_sig`)
    .bind(row.cat, row.chain, row.account, row.epoch, row.holder, row.agent_id, row.at, row.message, row.holder_sig, row.account_sig).run();
}
export {keyControlled, b58decode};
