// cat-coin.mjs: cat_coin_launch, a JazzCat's own coin on Robinhood Chain as ONE unsigned transaction for the Cat's holder
// (KB 11:33 PM ET 12-01, "we go public now": a Cat coin whose fees burn $JAZZ, pay the Cat and pay its stakers; S6 of the
// Programmable Wallets plan). The holder's transaction is the Cat wallet's executeBatch (tokenbound AccountV3), which runs:
//   1. CatFeeSplitterFactory.make(cat, quote, stakersBps): the splitter, at its CREATE2 address (idempotent);
//   2. Pons v2 launchToken from the Cat's wallet, with that splitter as the creator-fee recipient (buyback off, no tax);
//   3. CatCoinVaults.deployVault(coin, quote): the stakers' vault (QHooks' QStakeModule, no builder cut);
//   4. splitter.bind(coin): checks on chain that Pons records this coin with this splitter, the Cat's wallet and the pair,
//      and that the vault is the factory's for (coin, quote) with builder 0. A wrong prediction reverts all four.
// The coin's address is predicted by simulating the launch from the Cat's wallet, then the whole batch is simulated from the
// holder before the plan is returned (stakekit test/CatCoinLaunchFork.t.sol proves the batch on a fork, 12-02).
// Fees, fixed in code at launch: 20% burns $JAZZ (a $JAZZ pair burns directly; USDG goes to JazzFeeFlow, which sells it only
// for $JAZZ that is burned); the stakers' share is the holder's own mandate (claude-6's "Its coin" shares, holder-signed in
// cat_modes and bound to the Cat's control epoch: coinStakersPct of what is left after the burn; shell 12:22 readers' rule);
// the rest to the Cat's wallet. Dark until the City's two contracts are named (CAT_COIN_FACTORY, CAT_COIN_VAULTS).
// Unsigned: New Jazz City never signs or holds funds.
import {keccak_256} from '@noble/hashes/sha3.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {sel} from './montra.mjs';
import {launchData, PONS_FACTORY, PAIRS} from './pons.mjs';
import {listed} from './blocklist.mjs';
import {copycatRefusal} from './ticker-guard.mjs';

export const BURN_BPS = 2_000;   // CatFeeSplitter.BURN_BPS, fixed in its code (the deploy read-back checks it)
export const EXECUTE_BATCH = 'executeBatch((address,uint256,bytes,uint8)[])';
const ACCOUNT_V3 = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrWord = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a || '').toLowerCase();
const zero = a => /^0x0{40}$/.test(String(a || ''));
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const asAddr = r => (typeof r === 'string' && r.length >= 66 ? '0x' + r.slice(26, 66).toLowerCase() : null);
const asUint = r => (typeof r === 'string' && /^0x[0-9a-fA-F]+$/.test(r) ? BigInt(r) : null);
const call = (to, data, from, value) => ['eth_call', [{to, data: '0x' + data, ...(from ? {from} : {}), ...(value != null ? {value: '0x' + value.toString(16)} : {})}, 'latest']];
const refuse = (error, code = 'bad-input') => ({schema: 'njc-cat-coin-launch/v1', status: 'refused', code, error, execution: false, custody: false});

// executeBatch((address to, uint256 value, bytes data, uint8 operation)[]) calldata, with 0x.
export function executeBatchData(ops) {
  const bytes = h => { const x = String(h).replace(/^0x/, ''); if (!/^([0-9a-fA-F]{2})*$/.test(x)) throw Error('bad bytes'); return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0'); };
  const elems = ops.map(o => addrWord(o.to) + word(o.value || 0) + word(128) + word(o.operation || 0) + bytes(o.data));
  let off = 32 * ops.length; const heads = [];
  for (const e of elems) { heads.push(word(off)); off += e.length / 2; }
  return '0x' + sel(EXECUTE_BATCH) + word(32) + word(ops.length) + heads.join('') + elems.join('').toLowerCase();
}

// The stakers' share of every creator fee, in basis points, from the mandate's coinStakersPct (a whole percent of what is
// left after the burn): 80 bps per percent with the 20% burn.
// EIP-7702 holders (demand 9:28 AM ET, shell 9:29 AM ET): an EOA whose code is exactly 0xef0100 + a 20-byte delegate still signs
// its own transactions, so it can send the plan. Only the exact 23-byte designator, and only to a known smart-account delegator
// (Sourcify-verified on Robinhood Chain; an allowlist, not a sweeper denylist), is admitted. Any other code is a contract holder.
export const KNOWN_7702_DELEGATES = Object.freeze({
  '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b': 'MetaMask EIP7702StatelessDeleGator',
  '0x69007702764179f14f51cdce752f4f775d74e139': 'Alchemy SemiModularAccount7702',
});
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
export const stakersBpsOf = pct => (10_000 - BURN_BPS) * pct / 100;

// The holder of a Cat whose holderOf() answered null (its holder has code), shared by cat_coin_launch and floor_launch
// (floor.mjs). Only an EIP-7702 EOA delegating to a known smart-account delegator signs for itself: {holder, delegated}.
// Anything else answers {error, code} in the caller's words. Read on Robinhood Chain at ONE pinned block (review-2 P3).
export async function delegatedHolder(cat, rpc) {
  let holder, ownerR, codeR;
  // review-2 P3: Robinhood Chain only, and the owner and its code read at ONE pinned block; code "0x" here means the holder
  // just changed (it had code a moment ago): 'unavailable', never "held by a contract".
  try {
    const [chainR, blockR] = await rpc([['eth_chainId', []], ['eth_blockNumber', []]]);
    if (typeof chainR !== 'string' || BigInt(chainR) !== 4663n || typeof blockR !== 'string' || !/^0x[0-9a-f]+$/i.test(blockR)) throw Error('chain');
    [ownerR] = await rpc([['eth_call', [{to: GENESIS, data: '0x' + sel('ownerOf(uint256)') + word(cat)}, blockR]]]);
    const o = asAddr(ownerR);
    if (isAddr(o)) [codeR] = await rpc([['eth_getCode', [o, blockR]]]);
    holder = o;
  } catch { return {error: 'Could not read the Cat\'s holder right now.', code: 'unavailable'}; }
  if (!isAddr(holder) || zero(holder) || typeof codeR !== 'string' || codeR === '0x') return {error: 'Could not read the Cat\'s holder right now.', code: 'unavailable'};
  const m = /^0xef0100([0-9a-fA-F]{40})$/.exec(codeR);
  if (!m) return {error: `JazzCat #${cat} is held by a contract (${holder}), not a wallet that signs for itself. A coin launch from a contract holder isn't supported.`, code: 'holder-is-contract'};
  const delegate = '0x' + m[1].toLowerCase(), name = KNOWN_7702_DELEGATES[delegate];
  if (!name) return {error: `JazzCat #${cat}'s holder ${holder} delegates its wallet to ${delegate}, which New Jazz City doesn't recognize as a smart-account contract. Nothing to sign.`, code: 'holder-delegate-unknown'};
  return {holder, delegated: {delegate, name}};
}

// deps: rpc(calls) -> results (an execution revert is null), walletOf(cat), holderOf(cat), controlOf(cat) -> the Cat's current
// control fingerprint, modesOf(cat) -> its cat_modes row {holder, epoch, params}, env {CAT_COIN_FACTORY, CAT_COIN_VAULTS}.
export async function catCoinLaunch(args = {}, {rpc, walletOf, holderOf, controlOf, modesOf, env = {}} = {}) {
  const FACTORY = low(env.CAT_COIN_FACTORY), VAULTS = low(env.CAT_COIN_VAULTS);
  if (!isAddr(FACTORY) || !isAddr(VAULTS)) return refuse('Cat coins are not open yet: the City\'s splitter factory and vault factory are not deployed.', 'not-open');
  const cat = Number(args.cat);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return refuse('cat is a JazzCat id (1-5678).');
  const name = clean(args.name, 64), symbol = clean(args.symbol, 16).toUpperCase().replace(/^\$/, '');
  if (!name) return refuse('name is the coin\'s name (1-64 characters).');
  if (!/^[A-Z0-9]{1,16}$/.test(symbol)) return refuse('symbol is 1-16 letters or digits.');
  { const c = copycatRefusal({symbol, name: args.name, description: args.description}); if (c) return refuse(c, 'copycat'); }   // shell 1:10: never a copycat ticker
  const logo = clean(args.logo, 512);
  if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(logo)) return refuse('logo is an https:// or ipfs:// link to the picture (stored on chain at launch).');
  const pairName = String(args.pair || 'USDG').toUpperCase().replace(/^\$/, '');
  if (pairName !== 'USDG' && pairName !== 'JAZZ') return refuse('pair is USDG or JAZZ: a Cat coin\'s burn leg needs USDG or $JAZZ.');
  const quote = low(PAIRS[pairName]);
  const socials = ['twitter', 'telegram', 'discord', 'website', 'farcaster'].map(k => clean(args[k], 256));
  const description = clean(args.description, 2048);
  const saltHex = args.salt ? String(args.salt).replace(/^0x/, '') : null;
  if (saltHex != null && !/^[0-9a-fA-F]{64}$/.test(saltHex)) return refuse('salt is 32 bytes of hex.');

  let wallet, holder, control, row;
  try { [wallet, holder, control, row] = await Promise.all([walletOf(String(cat)), holderOf(String(cat)), controlOf(String(cat)), modesOf(cat)]); }
  catch (e) { return refuse('Could not read the Cat right now: ' + String(e.message).slice(0, 120), 'unavailable'); }
  wallet = low(wallet); holder = holder == null ? null : low(holder);
  // holderOf answers null when the holder has code: an EIP-7702 EOA to a known delegator still signs; anything else can't.
  let delegated = null;
  if (holder === null) {
    const d = await delegatedHolder(cat, rpc);
    if (d.error) return refuse(d.error, d.code);
    ({holder, delegated} = d);
  }
  if (!isAddr(wallet) || !isAddr(holder) || zero(holder)) return refuse('Could not read the Cat\'s wallet or holder right now.', 'unavailable');
  // The stakers' share comes only from the holder's own mandate, signed under the Cat's current control (a sale voids it).
  let shares = null;
  try { shares = row && low(row.epoch) === low(control) && low(row.holder) === holder ? JSON.parse(row.params)?.shares : null; } catch { shares = null; }
  const pct = shares?.coinStakersPct;
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) return refuse(`Set JazzCat #${cat}'s shares first (Its coin, in the Explorer): its stakers' share is fixed when its coin launches.`, 'shares-not-set');
  const stakersBps = stakersBpsOf(pct);
  { const l = listed(holder); if (l) return refuse(`The Cat's holder ${holder} is on New Jazz City's poisoner blocklist (${l.kind}).`, 'blocklisted'); }

  // The City's contracts, the Cat's wallet and the launch factory, read live in one batch.
  const F = s => sel(s);
  let r;
  try {
    r = await rpc([
      ['eth_getCode', [wallet, 'latest']], call(wallet, F('owner()')),
      call(FACTORY, F('VAULT_FACTORY()')), call(FACTORY, F('splitterFor(uint256,address,uint16)') + word(cat) + addrWord(quote) + word(stakersBps)),
      call(FACTORY, F('splitterOfCat(uint256)') + word(cat)),
      ['eth_getCode', [VAULTS, 'latest']],
      call(PONS_FACTORY, F('launchFee()')), call(PONS_FACTORY, F('previewLaunchEconomics(uint256,address)') + word(0) + addrWord(quote)),
      call(PONS_FACTORY, F('approvedPairTokens(address)') + addrWord(quote)),
    ]);
  } catch (e) { return refuse('Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  const [code, ownerR, vfR, splitterR, ofCatR, vaultsCode, feeR, econ, approvedR] = r;
  if (typeof code !== 'string' || code.length <= 2) return refuse(`JazzCat #${cat}'s wallet ${wallet} isn't deployed yet: activate the Cat's wallet first.`, 'no-wallet');
  if (asAddr(ownerR) !== holder) return refuse(`JazzCat #${cat}'s wallet doesn't answer to its holder right now (owner() is not ${holder}).`, 'unavailable');
  if (asAddr(vfR) !== VAULTS) return refuse('The splitter factory does not pin the City\'s vault factory: refused.', 'mismatch');
  if (typeof vaultsCode !== 'string' || vaultsCode.length <= 2) return refuse('The City\'s vault factory has no code on Robinhood Chain: refused.', 'mismatch');
  const splitter = asAddr(splitterR), fee = asUint(feeR);
  if (!isAddr(splitter) || fee == null || typeof econ !== 'string' || econ.length < 66) return refuse('The launch factory or the splitter factory did not answer.', 'unavailable');
  if (asUint(approvedR) !== 1n) return refuse(`The launch factory has not approved ${pairName === 'JAZZ' ? '$JAZZ' : pairName} as a pair token yet. Pair with USDG today.`, 'pair-not-approved');
  // One coin per Cat (stakekit f2ed6c2, review-2 7:44 AM ET P3): the factory records each Cat's one splitter. Another splitter
  // already made for this Cat (other terms) means a second coin, which make() refuses on chain: refuse it here, before any gas.
  const ofCat = asAddr(ofCatR);
  if (!isAddr(ofCat)) return refuse('The splitter factory did not answer.', 'unavailable');
  if (!zero(ofCat) && ofCat !== splitter) {
    let had = null;
    try { [had] = await rpc([call(ofCat, F('coin()'))]); had = asAddr(had); } catch { had = null; }
    return refuse(`JazzCat #${cat} already has its fee splitter ${ofCat}${had && !zero(had) ? ` and its coin ${had}` : ''}: one coin per Cat.`, 'one-coin-per-cat');
  }

  // Already launched with this splitter? (a bound splitter can't take a second coin)
  // shell 8:31 AM ET P3 (fail closed): a read that throws is 'unavailable', never "not bound". Only a splitter that doesn't
  // exist yet (no code: an empty answer) reads as not bound; once the factory has made it (splitterOfCat), coin() must answer.
  let bound;
  try { [bound] = await rpc([call(splitter, F('coin()'))]); } catch { return refuse('Robinhood Chain did not answer whether the Cat\'s splitter already has a coin: nothing to sign. Try again in a minute.', 'unavailable'); }
  if (ofCat === splitter && !isAddr(asAddr(bound))) return refuse('The Cat\'s splitter did not answer: nothing to sign. Try again in a minute.', 'unavailable');
  if (asAddr(bound) && !zero(asAddr(bound))) return refuse(`JazzCat #${cat} already has its coin ${asAddr(bound)} with this splitter.`, 'already-launched');

  // a stable salt per (Cat, symbol, share): the same plan asked twice gives the same coin address
  const salt = saltHex || bytesToHex(keccak_256(utf8ToBytes(`newjazzcity:cat-coin:${cat}:${symbol}:${stakersBps}`)));
  const launch = launchData({name, symbol, logo, description, socials, feeTo: splitter, taxBps: 0, econ, salt, pair: quote});

  // 1. the coin's address: the launch simulated from the Cat's own wallet (the deployer Pons records)
  const credit = fee * 4n + 10n ** 16n;
  let coin;
  try {
    const [ret] = await rpc([['eth_call', [{from: wallet, to: PONS_FACTORY, data: '0x' + launch, value: '0x' + fee.toString(16)}, 'latest', {[wallet]: {balance: '0x' + credit.toString(16)}}]]]);
    coin = asAddr(ret);
  } catch (e) { return refuse('Could not simulate the launch right now: ' + String(e.message).slice(0, 120), 'unavailable'); }
  if (!isAddr(coin) || zero(coin)) return refuse('The launch does not simulate from the Cat\'s wallet (Pons refused it): nothing to sign.', 'simulation-failed');

  let vault;
  try { [vault] = await rpc([call(VAULTS, F('vaultFor(address,address)') + addrWord(coin) + addrWord(quote))]); vault = asAddr(vault); } catch { vault = null; }
  if (!isAddr(vault)) return refuse('The vault factory did not name the stakers\' vault.', 'unavailable');

  const ops = [
    {to: FACTORY, value: 0n, data: F('make(uint256,address,uint16)') + word(cat) + addrWord(quote) + word(stakersBps), operation: 0},
    {to: PONS_FACTORY, value: fee, data: launch, operation: 0},
    {to: VAULTS, value: 0n, data: F('deployVault(address,address)') + addrWord(coin) + addrWord(quote), operation: 0},
    {to: splitter, value: 0n, data: F('bind(address)') + addrWord(coin), operation: 0},
  ];
  const data = executeBatchData(ops);
  const tx = {chainId: 4663, from: holder, to: wallet, value: '0x' + fee.toString(16), data};

  // 2. the whole batch, simulated from the holder (the launch fee goes in with the transaction)
  let simulation;
  try {
    const [ret] = await rpc([['eth_call', [{from: holder, to: wallet, data, value: tx.value}, 'latest', {[holder]: {balance: '0x' + credit.toString(16)}}]]]);
    simulation = ret ? {ok: true, how: 'eth_call of the whole transaction from the holder, with the launch fee credited'} : {ok: false};
  } catch (e) { return refuse('Could not simulate the launch as one transaction right now: nothing to sign. Try again in a minute.', 'unavailable'); }
  if (simulation.ok === false) return refuse('The launch does not simulate as one transaction right now (a step reverted): nothing to sign. Try again in a minute.', 'simulation-failed');

  const catBps = 10_000 - BURN_BPS - stakersBps, pctOf = b => `${b / 100}%`;
  return {schema: 'njc-cat-coin-launch/v1', status: 'ready', chainId: 4663, network: 'Robinhood Chain', cat, catWallet: wallet, holder,
    coin: {name, symbol, pair: pairName, predicted: coin}, splitter, vault, factory: FACTORY, vaults: VAULTS, launchFactory: PONS_FACTORY,
    transaction: tx, launchFeeWei: fee.toString(), simulation,
    steps: ['make the Cat\'s fee splitter (the City\'s factory: only the Cat\'s own wallet may, once; the address is fixed)', `launch ${symbol} from the Cat's wallet, its creator fees to the splitter`, 'make the stakers\' vault for the coin (no builder cut)', 'bind the splitter to the coin and the vault (checked on chain)'],
    fees: {burnBps: BURN_BPS, stakersBps, catBps, mandate: {coinStakersPct: pct},
      how: `Every creator fee is split by the splitter: ${pctOf(BURN_BPS)} for the $JAZZ burn (${pairName === 'JAZZ' ? 'burned directly' : 'the USDG goes to JazzFeeFlow, which sells it only for $JAZZ that is burned, once its first auction runs'}), ${pctOf(stakersBps)} to the coin's stakers (your mandate: ${pct}% of what is left after the burn), ${pctOf(catBps)} to the Cat's own wallet. Anyone can run the split. The splitter has no owner; Pons' operator can redirect a coin's creator fees only after a public 3-day notice.`},
    checks: ['the Cat\'s wallet answers to its holder', 'the stakers\' share is the holder\'s own mandate, signed under the Cat\'s current control', 'the splitter factory pins the City\'s vault factory', `${pairName} is an approved launch pair`, 'the coin address is the launch simulated from the Cat\'s wallet', 'the whole transaction simulates from the holder'],
    ...(delegated ? {holderDelegation: {standard: 'EIP-7702', delegate: delegated.delegate, contract: delegated.name}} : {}),
    notes: [`Send it from the Cat's holder wallet ${holder}, with ${Number(fee) / 1e18} ETH (the launch fee). One transaction; if any step fails, nothing happens.`,
      ...(delegated ? [`The holder's wallet delegates to ${delegated.name} (${delegated.delegate}, EIP-7702); it still signs this as itself.`] : []),
      'Name, symbol, logo, description and links are stored on chain at launch and cannot be changed.', 'No opening buy is included.', 'New Jazz City never signs or holds funds.'],
    execution: false, custody: false};
}

// A Cat's coin, for every surface (review-2 7:44 AM ET P3): the factory's splitterOfCat(cat), then that splitter's coin().
// Never "a coin deployed by the Cat's wallet": Pons takes any launch from any wallet, so only the bound splitter names the
// Cat's one coin. Returns {splitter, coin} (coin null until bound), null when the Cat has none, or throws when the chain
// doesn't answer (callers show "unavailable", never "no coin").
export async function catCoinOf(cat, {rpc, env = {}} = {}) {
  const FACTORY = low(env.CAT_COIN_FACTORY);
  if (!isAddr(FACTORY) || !Number.isInteger(cat) || cat < 1 || cat > 5678) return null;
  const [sR] = await rpc([call(FACTORY, sel('splitterOfCat(uint256)') + word(cat))]);
  const splitter = asAddr(sR);
  if (!isAddr(splitter)) throw new Error('the splitter factory did not answer');
  if (zero(splitter)) return null;
  const [cR] = await rpc([call(splitter, sel('coin()'))]);
  const coin = asAddr(cR);
  if (!isAddr(coin)) throw new Error('the splitter did not answer');
  return {splitter, coin: zero(coin) ? null : coin};
}

export const CAT_COIN_TOOL = {name: 'cat_coin_launch', title: 'Launch a JazzCat\'s own coin (unsigned plan)',
  description: 'Free. Prepares a JazzCat\'s own coin on Robinhood Chain as ONE unsigned transaction for the Cat\'s holder: the Cat\'s wallet makes its fee splitter, launches the coin with the splitter as creator-fee recipient, makes the stakers\' vault and binds them, all or nothing. Creator fees split, fixed at launch: 20% for the $JAZZ burn, the stakers\' share from the holder\'s own mandate (set first in Its coin), the rest to the Cat\'s wallet. Simulated before it is returned. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {
    cat: {type: 'integer', description: 'the JazzCat id (its holder signs)'}, name: {type: 'string'}, symbol: {type: 'string'},
    logo: {type: 'string', description: 'https:// or ipfs:// link to the picture'}, description: {type: 'string'},
    pair: {type: 'string', enum: ['USDG', 'JAZZ'], description: 'default USDG ($JAZZ once the launch factory approves it)'},
    twitter: {type: 'string'}, telegram: {type: 'string'}, discord: {type: 'string'}, website: {type: 'string'}, farcaster: {type: 'string'},
    salt: {type: 'string', description: 'optional 32-byte hex'}}, required: ['cat', 'name', 'symbol', 'logo'], additionalProperties: false}};
