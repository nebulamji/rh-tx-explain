// StakeKit: staking for any coin (github.com/nebulamji/stakekit, MIT). A coin's creator fees go to a splitter, which sends a
// fixed share of every fee to the coin's staking vault (QHooks' open QStakeModule) and the rest to the creator. Stakers earn
// it streamed over a day. The vault's builder share (10% of what the vault receives) pays New Jazz City.
// StakeKitV2 covers Pons, Ripples and FOBO, paired with native ETH or an ERC-20 (ETH coins get a WETH vault and the creator
// is paid ETH); v1 (Pons, ERC-20 pairs) keeps working. This module finds a coin's launchpad, reads every splitter on both
// factories and prepares unsigned transactions for the wallet that signs them; it never signs.
import {keccak_256} from '@noble/hashes/sha3';
import {JAZZ_PAYEE_SPLIT} from './jazz-fees.mjs';
export const STAKEKIT = '0xec877e26bc5c69a1045a247b8ad9dd127cb090f5';
export const STAKEKIT_V2 = '0xd703c119466f217baba49812a7b042044a12f548';
// StakeKitV3: every vault's builder share goes to the StakeFeeRouter: 70% New Jazz City, 20% the coin's bringer (named on
// a setup signed by the coin's fee recipient), 10% held for QHooks.
export const STAKEKIT_V3 = '0xf13723d3bd3455a8a0bc240f23295564f858ba86';
export const STAKE_ROUTER = '0xa9eb5e076910915adf8f4121ebaa7c8ee0ba0298';
export const CITY_WALLET = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
export const PONS_FACTORY = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e';
export const PONS_ESCROW = '0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e';
export const FOBO_HOOK = '0x0af57f62982d03066ef917acad87f771c06528ec';
export const RIPPLES_HOOKS = ['0xba7401628167fbcd8f9db9f6ad2dda72ab41eacc', '0x237268690bd24eaaf06acef14b2b58f75ac52acc', '0xfe6538c38b099eeeaadceb870cd5ba253231aacc',
  '0x6172fd469e900f74ed04b1763dab4d2c2bfb6acc', '0xc759358c6b68085b2d7ed71de137f47766f36acc', '0x5df831cbb133191e06a9088aeb98b0c5fa1beacc', '0xaf59944a7d03b914567cb0272b7e588a7ae7aac4'];
const FOBO_QUOTES = ['0x0000000000000000000000000000000000000000', '0x000de658153f47f23e92973c8eb1e89762703676', '0x5fc5360d0400a0fd4f2af552add042d716f1d168']; // ETH, $FOBO, USDG
const ETH = '0x0000000000000000000000000000000000000000', ZERO = ETH;
const ADAPTER = ['push', 'pons', 'ripples', 'fobo'];
const S = {create: '0x76760f79', createV2: '0xf5c076f9', createV3: '0x82e51c7f', settle: '0x6a256b29', bringerOf: '0x85bbfa4a', qhooksOwed: '0xb3978648', splitterCount: '0x699cbd85', isVault: '0x652b9b41', splitters: '0x48807bbb', coin: '0x11df9995', quote: '0x999b93af',
  vault: '0xfbfa77cf', escrow: '0xe2fdcc17', adapter: '0x03eadcfc', target: '0xd4b83992', holderBps: '0x918570c8', payee: '0xae90b213', pending: '0xe20ccec3',
  received: '0xdf0cb934', toHolders: '0x03015fe3', harvest: '0x4641257d', totalStaked: '0x817b1cd2', stream: '0x2d94d8b5', staked: '0x98807d84',
  earned: '0x008cc262', stake: '0xa694fc3a', unstake: '0x2e17de78', claim: '0x4e71d92d', exit: '0xe9fad8ee', claimBuilder: '0x625f69f7',
  builderPending: '0x82a981ee', ponsRecord: '0x3cf28b5a', ponsMove: '0x2931861b', ripplesPool: '0x65d7b483', ripplesConfig: '0x6ef61607',
  ripplesMove: '0xed8ef7a3', foboKey: '0x0b0b2359', foboPools: '0xb5217bb4', foboMove: '0xd4b3aef0', allowance: '0xdd62ed3e', approve: '0x095ea7b3',
  symbol: '0x95d89b41', decimals: '0x313ce567', balanceOf: '0x70a08231'};
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a).toLowerCase(), aw = a => low(a).slice(2).padStart(64, '0'), uw = n => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0');
const words = r => typeof r === 'string' && /^0x([0-9a-f]{64})+$/i.test(r) ? r.slice(2).match(/.{64}/g).map(w => BigInt('0x' + w)) : null;
const asAddr = w => '0x' + w.toString(16).padStart(40, '0').slice(-40);
const str = r => { try { const h = r.slice(2), n = parseInt(h.slice(64, 128), 16); return new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + 2 * n).match(/../g) || [], x => parseInt(x, 16))); } catch { return null; } };
const units = (v, d) => Number(v) / 10 ** d;
const call = (to, data, from) => ['eth_call', [{to, data, ...(from ? {from} : {})}, 'latest']];
const tx = (from, to, data, purpose) => ({chainId: 4663, from: low(from), to: low(to), data, value: '0x0', purpose});
const keyData = k => aw(k.currency0) + aw(k.currency1) + uw(k.fee) + uw(k.tickSpacing) + aw(k.hooks);
const poolId = k => '0x' + Array.from(keccak_256(Uint8Array.from(keyData(k).match(/../g), x => parseInt(x, 16))), b => b.toString(16).padStart(2, '0')).join('');
const FEE_NOTE = 'The vault\'s builder share, 10% of what the vault receives, is split 70% New Jazz City, 20% whoever brought the coin, 10% held for QHooks; the creator\'s part carries no fee. No setup fee.';
const BUY = coin => ({tool: 'qhooks_trade', arguments: {chain: '4663', token: low(coin), side: 'buy'}, note: 'Holders buy the coin through QHooks (same price and fees as on QHooks), then stake it.'});

// Where a coin's creator fees come from: Pons (factory record), Ripples (a launch hook knows the token), FOBO (a pool for
// one of its quotes), or none of them (push).
export async function findLaunchpad(rpc, coin) {
  const [rec, ...pools] = await rpc([call(PONS_FACTORY, S.ponsRecord + aw(coin)), ...RIPPLES_HOOKS.map(h => call(h, S.ripplesPool + aw(coin)))]);
  const w = words(rec);
  if (w && w.length >= 9 && low(asAddr(w[0])) === low(coin))
    return {launchpad: 'pons', adapter: 1, target: PONS_ESCROW, quote: low(asAddr(w[4])), recipient: low(asAddr(w[3])),
      move: splitter => ({to: PONS_FACTORY, data: S.ponsMove + aw(coin) + aw(splitter)}), note: 'Fees already credited to the current recipient stay with it; claim them first.'};
  const i = pools.findIndex(r => words(r)?.[0]);
  if (i >= 0) {
    const hook = RIPPLES_HOOKS[i], pid = pools[i], [cfg] = await rpc([call(hook, S.ripplesConfig + pid.slice(2))]), c = words(cfg);
    if (c && c.length >= 15) return {launchpad: 'ripples', adapter: 2, target: hook, quote: low(asAddr(c[1])), recipient: low(asAddr(c[14])),
      move: splitter => ({to: hook, data: S.ripplesMove + pid.slice(2) + aw(splitter)}), note: 'Fees Ripples already owes the current recipient stay with it; claim them first.'};
  }
  const keys = await rpc(FOBO_QUOTES.map(q => call(FOBO_HOOK, S.foboKey + aw(q) + aw(coin))));
  const ks = keys.map(r => words(r)).map(k => k && k.length >= 5 ? {currency0: asAddr(k[0]), currency1: asAddr(k[1]), fee: k[2], tickSpacing: BigInt.asIntN(24, k[3]), hooks: asAddr(k[4])} : null);
  const got = await rpc(ks.map(k => k ? call(FOBO_HOOK, S.foboPools + poolId(k).slice(2)) : call(FOBO_HOOK, S.foboPools + uw(0))));
  for (let j = 0; j < ks.length; j++) {
    const p = words(got[j]);
    // Only a key FOBO pairs as (this quote, this coin): StakeKit's splitter needs currency0 = the quote, currency1 = the coin.
    const k = ks[j];
    if (k && low(k.currency0) === low(FOBO_QUOTES[j]) && low(k.currency1) === low(coin) && p && low(asAddr(p[0])) === low(coin) && p[1] !== 0n) {
      return {launchpad: 'fobo', adapter: 3, target: FOBO_HOOK, quote: low(FOBO_QUOTES[j]), recipient: low(asAddr(p[1])), key: k,
        move: splitter => ({to: FOBO_HOOK, data: S.foboMove + keyData(k) + aw(splitter)}), note: 'FOBO moves the pool\'s unclaimed creator fees with the role: claim them first to keep them.'};
    }
  }
  return null;
}

async function tokenInfo(rpc, list) {
  const erc = list.filter(a => low(a) !== ETH);
  const r = erc.length ? await rpc(erc.flatMap(a => [call(a, S.symbol), call(a, S.decimals)])) : [];
  const out = {[ETH]: {symbol: 'ETH', decimals: 18}};
  erc.forEach((a, i) => { out[low(a)] = {symbol: str(r[2 * i]) || '?', decimals: words(r[2 * i + 1])?.[0] != null ? Number(words(r[2 * i + 1])[0]) : 18}; });
  return out;
}

// rpc(calls) -> results in order (null on failure).
// New setups and new stakes are not prepared for any coin while a fee share to stakers is under review; status, harvest,
// unstake, claim and exit always are, so no existing staker is ever stuck. The contracts themselves stay permissionless.
export const NEW_STAKING_OPEN = false;
export const STAKEKIT_NEW_CLOSED = 'StakeKit is not preparing new setups or new stakes for now. Status, harvest, unstake, claim and exit are always prepared; the contracts themselves are permissionless.';
// Integration partners (KB 12-03): a new setup for a partner's own coin is prepared when the wallet that signs holds the
// partner tier of $JAZZ (an access tier, read live). New $JAZZ stakes stay closed (NEW_STAKING_OPEN); exits always open.
export const PARTNER_TIER_JAZZ = 1_000_000n * 10n ** 18n;
export const STAKEKIT_PARTNER_ONLY = 'New setups are open to integration partners: the wallet that signs (from) holds the partner tier, 1,000,000 $JAZZ or more. Status, harvest, unstake, claim and exit stay open to everyone.';
export async function partnerTier(rpc, from) {
  const [r] = await rpc([call(JAZZ_TOKEN, '0x70a08231' + low(from).slice(2).padStart(64, '0'))]).catch(() => [null]);
  return typeof r === 'string' && /^0x[0-9a-f]+$/i.test(r) && BigInt(r) >= PARTNER_TIER_JAZZ;
}
export async function stakeKitSetup({rpc, coin, from, holderBps, payee, quote, bringer, open = NEW_STAKING_OPEN}) {
  if (!isAddr(coin) || !isAddr(from)) throw Error('coin and from must be 0x addresses.');
  if (low(coin) === JAZZ_TOKEN) throw Error(STAKEKIT_NEW_CLOSED);
  if (!open && !(await partnerTier(rpc, from))) throw Error(STAKEKIT_PARTNER_ONLY);
  const bps = Number(holderBps);
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000) throw Error('holderBps is the stakers\' share of every fee, 1 to 10000 (2500 = 25%).');
  const to = isAddr(payee) ? payee : from, lp = await findLaunchpad(rpc, coin);
  const pair = lp ? lp.quote : quote;
  if (!isAddr(pair)) throw Error('No launch record from the $JAZZ launch venue, Ripples or FOBO: pass quote, the token its fees are paid in (address 0x0000000000000000000000000000000000000000 for ETH).');
  const adapter = lp ? lp.adapter : 0, target = lp ? lp.target : ETH;
  const by = isAddr(bringer) ? low(bringer) : ZERO; // no bringer named: none is recorded, and the router pays that part to New Jazz City
  const createData = S.createV3 + aw(coin) + aw(pair) + uw(bps) + aw(to) + uw(adapter) + aw(target) + aw(by);
  const [sim] = await rpc([call(STAKEKIT_V3, createData, from)]);
  const w = words(sim);
  if (!w || w.length < 2) throw Error('StakeKit could not simulate this setup right now.');
  const splitter = low(asAddr(w[0])), vault = low(asAddr(w[1]));
  const transactions = [tx(from, STAKEKIT_V3, createData, `Create the splitter (${bps / 100}% of every fee to stakers, the rest to ${low(to)}) and the coin's staking vault`)];
  if (lp) { const m = lp.move(splitter); transactions.push(tx(lp.recipient, m.to, m.data, `Point the coin's ${lp.launchpad} creator fees at the splitter. One way: the splitter cannot move them back.`)); }
  const info = await tokenInfo(rpc, [coin, pair]);
  return {schema: 'njc-stakekit-setup/v3', chainId: 4663, stakeKit: STAKEKIT_V3, bringer: by === ZERO ? null : by,
    bringerNote: by === ZERO ? 'No bringer named, so none is recorded: that 20% of the vault\'s builder share goes to New Jazz City.' : lp && low(lp.recipient) === low(from) ? 'The bringer is named because this setup is signed by the coin\'s fee recipient; it earns 20% of the vault\'s builder share for good.' : 'The bringer is named only when the coin\'s fee recipient signs the first transaction.', coin: low(coin), coinSymbol: info[low(coin)].symbol, quote: low(pair), quoteSymbol: info[low(pair)].symbol,
    launchpad: lp ? lp.launchpad : 'push', holderBps: bps, payee: low(to), splitter, vault, transactions,
    ...(low(pair) === ETH ? {eth: 'Stakers are paid in WETH (the vault wraps it); the creator\'s part is paid in ETH.'} : {}),
    signers: lp && low(lp.recipient) !== low(from) ? `The second transaction must be signed by the coin's current fee recipient, ${low(lp.recipient)}.` : 'Sign in order.',
    ...(lp ? {before: lp.note} : {push: 'Set the splitter as the coin\'s creator-fee recipient on its launchpad. This works where the launchpad pays its recipient by transfer.'}),
    after: 'Anyone can call harvest() on the splitter (stake_kit_tx action harvest) to claim, split and stream; holders stake with stake_kit_tx action stake.',
    fee: FEE_NOTE, buy: BUY(coin), source: 'github.com/nebulamji/stakekit', execution: false, spendingAuthority: false};
}

// The V3 fee router registers every V3 vault; V1 and V2 vaults are read off their factories' splitters.
async function isStakeKitVault(rpc, vault) {
  if (low(vault) === JAZZ_TIMED_VAULT) return true;
  const [v3] = await rpc([call(STAKE_ROUTER, S.isVault + aw(vault))]);
  if (words(v3)?.[0] === 1n) return true;
  const splitters = [...await listSplitters(rpc, STAKEKIT), ...await listSplitters(rpc, STAKEKIT_V2)];
  if (!splitters.length) return false;
  return (await rpc(splitters.map(a => call(a, S.vault)))).some(r => words(r) && low(asAddr(words(r)[0])) === low(vault));
}

async function listSplitters(rpc, factory) {
  const [n] = await rpc([call(factory, S.splitterCount)]);
  const count = words(n)?.[0];
  if (count == null) throw Error('StakeKit could not be read right now.');
  const idx = [...Array(Number(count)).keys()];
  const addrs = idx.length ? (await rpc(idx.map(i => call(factory, S.splitters + uw(i))))).map(r => words(r) ? low(asAddr(words(r)[0])) : null) : [];
  if (addrs.some(a => !a)) throw Error('StakeKit splitters could not be read right now.');
  return addrs;
}

async function liveOf(rpc, r) {
  if (r.launchpad === 'push') return null;
  const lp = await findLaunchpad(rpc, r.coin);
  return lp ? lp.recipient === r.splitter : null;
}

export async function stakeKitStatus({rpc, coin, splitter}) {
  const [v1, v2, v3] = [await listSplitters(rpc, STAKEKIT), await listSplitters(rpc, STAKEKIT_V2), await listSplitters(rpc, STAKEKIT_V3)];
  const all = [...v1.map(a => [a, 1]), ...v2.map(a => [a, 2]), ...v3.map(a => [a, 3])];
  const fields = ['coin', 'quote', 'vault', 'holderBps', 'payee', 'pending'];
  const base = !all.length ? [] : await rpc(all.flatMap(([a, ver]) => [...fields.map(f => call(a, S[f])), call(a, ver === 1 ? S.escrow : S.adapter)]));
  const per = fields.length + 1;
  // A splitter whose fields cannot be read right now is reported as unreadable, never allowed to break the whole status.
  const unreadable = [];
  let rows = all.map(([a, ver], i) => {
    const g = k => words(base[i * per + fields.indexOf(k)]), last = words(base[i * per + fields.length]);
    if (['coin', 'quote', 'vault', 'holderBps', 'payee'].some(k => !g(k)?.length)) { unreadable.push(a); return null; }
    const p = g('pending') || [0n, 0n, 0n, 0n];
    const launchpad = ver === 1 ? (last?.[0] ? 'pons' : 'push') : (ADAPTER[Number(last?.[0] ?? 0n)] || 'push');
    return {splitter: a, factory: ['', 'v1', 'v2', 'v3'][ver], coin: low(asAddr(g('coin')[0])), quote: low(asAddr(g('quote')[0])), vault: low(asAddr(g('vault')[0])), launchpad,
      holderBps: Number(g('holderBps')[0]), payee: low(asAddr(g('payee')[0])), raw: p};
  }).filter(Boolean);
  if (isAddr(coin)) rows = rows.filter(r => r.coin === low(coin));
  if (isAddr(splitter)) rows = rows.filter(r => r.splitter === low(splitter));
  const info = await tokenInfo(rpc, [...new Set(rows.flatMap(r => [r.coin, r.quote]))]);
  const out = [];
  for (const r of rows) {
    const [rec, hol, tot, st, bp, br] = await rpc([call(r.splitter, S.received + aw(r.quote)), call(r.splitter, S.toHolders + aw(r.quote)), call(r.vault, S.totalStaked),
      call(r.vault, S.stream + uw(1)), call(r.vault, S.builderPending), ...(r.factory === 'v3' ? [call(STAKE_ROUTER, S.bringerOf + aw(r.vault))] : [])]);
    const c = info[r.coin], q = info[r.quote], s = words(st) || [0n, 0n, 0n, 0n], [pq, pc, wq, wc] = r.raw;
    out.push({splitter: r.splitter, factory: r.factory, vault: r.vault, coin: r.coin, coinSymbol: c.symbol, quote: r.quote, quoteSymbol: q.symbol,
      vaultPaysIn: r.quote === ETH ? 'WETH' : q.symbol, launchpad: r.launchpad, live: await liveOf(rpc, r), holderBps: r.holderBps, payee: r.payee,
      ...(JAZZ_PAYEE_SPLIT && r.payee === low(JAZZ_PAYEE_SPLIT) ? {payeePasses: '73% of the fee to the City wallet, 7% to the wallet that pays Cats for their work'} : {}),
      totalStaked: units(words(tot)?.[0] ?? 0n, c.decimals), receivedQuote: units(words(rec)?.[0] ?? 0n, q.decimals), toStakersQuote: units(words(hol)?.[0] ?? 0n, q.decimals),
      streamingQuotePerDay: units((s[0] * 86400n) / 10n ** 18n, q.decimals), streamEnds: s[1] ? new Date(Number(s[1]) * 1000).toISOString() : null,
      waitingToHarvest: {quote: units(pq + wq, q.decimals), coin: units(pc + wc, c.decimals)}, builderPendingQuote: units(words(bp)?.[1] ?? 0n, q.decimals),
      ...(r.factory === 'v3' ? {feeRouter: STAKE_ROUTER, bringer: words(br)?.[0] ? low(asAddr(words(br)[0])) : null} : {})});
  }
  return {schema: 'njc-stakekit-status/v3', chainId: 4663, stakeKit: STAKEKIT_V3, stakeKitV2: STAKEKIT_V2, stakeKitV1: STAKEKIT, feeRouter: STAKE_ROUTER, splitters: out.length, rows: out, ...(unreadable.length ? {unreadable} : {}), fee: FEE_NOTE, source: 'github.com/nebulamji/stakekit', execution: false};
}

// $JAZZ's StakeKit vault (JAZZ_DIRECT_VAULT) is QHooks' QStakeModule: no owner, no pause, no lockup. Its creator-fee splitter
// sends it 20% of every $JAZZ creator fee. These tools prepare no new $JAZZ stake into it or into the retired TimedStakeVault,
// and keep preparing unstake, claim and exit so no existing staker is ever stuck.
export const JAZZ_TIMED_VAULT = '0x280eef094c68f6d6c33100f7890a25bffd89f0fb';
export const JAZZ_DIRECT_VAULT = '0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d';
const TV = {coin: '0x11df9995', positionsOf: '0xf867d46b', position: '0xf7a95a9e', earned: '0x4d6ed8c4', deposit: '0x845603a6',
  requestUnstake: '0x23095721', withdraw: '0x2e1a7d4d', claim: '0x6ba4c138', harvest: '0x4641257d'};
const COOLDOWN_S = 7 * 86400;
// TimedStakeVault v1 is retired (11-24): it had 0 positions, its epoch roll can pay a base unit more than it queued, and it
// has no owner or pause, so these tools never build a deposit into it.
export const JAZZ_STAKING_CLOSED = "New Jazz City's tools do not prepare new $JAZZ stakes. $JAZZ's StakeKit vault (0x0e96…183d) is a permissionless contract with no owner and no pause, so staking there cannot be switched off; these tools still prepare unstake, claim and exit for anyone already staked.";
// KB-held (11-24): these tools prepare no new $JAZZ stake. A dark path (journey 12-02) opens only when the caller passes
// jazzOpen, which the worker sets from its env JAZZ_STAKE_DEPOSITS === 'on' and never from a tool argument. It is flipped on KB's
// word, the same day the public disclosure ("Our tools do not facilitate staking deposits") changes. It serves only the
// StakeKit vault (never the retired timed vault), approves exactly the amount (an earlier approval to the vault is replaced,
// never reused), then stakes, and says the vault's fee in the step text.
const JAZZ_TOKEN = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const JAZZ_FEE_NOTE = 'The vault keeps 10% of what reaches stakers as its fee before anything streams: 9 of those 10 points go to New Jazz City, 1 is held for the vault\'s developer.';
/// The note follows the vault's bringer, read live from the fee router (review-2's P3-1 on site ac99a71: the 9-of-10 claim folds
/// the City's 7 and the bringer's 2, true only while the bringer is the City's own wallet). Any other bringer is named in full.
export const jazzFeeNote = bringer => low(bringer) === CITY_WALLET ? JAZZ_FEE_NOTE
  : `The vault keeps 10% of what reaches stakers as its fee before anything streams: 7 of those 10 points go to New Jazz City, 2 to the wallet that brought the vault (${low(bringer)}), 1 is held for the vault's developer.`;
const bringerOf = async (rpc, vault) => { const [b] = await rpc([call(STAKE_ROUTER, S.bringerOf + aw(vault))]); const w = words(b)?.[0]; const a = w != null ? asAddr(w) : null; if (!isAddr(a)) throw Error('unreadable'); return a; };
// A JazzCat coin's stakers' vault (S6, journey 12-02): QHooks' QStakeModule deployed by the City's CatCoinVaults factory for
// one (coin, quote), with no builder share. The worker passes the factory (env CAT_COIN_VAULTS) and coinOpen (env
// CAT_COIN_STAKING === 'on'); neither ever comes from a caller. Unstake, claim and exit are prepared as soon as the factory
// is named; new stakes only with coinOpen. A vault counts only when the factory's isVault(vault, token(), quote()) says so:
// its CREATE2 address binds the exact (coin, quote, no builder) init, so nothing else can answer as one.
const COIN_VAULT_IS = '0x44556bce'; // CatCoinVaults.isVault(address,address,address)
export const COIN_VAULT_NOTE = 'This vault keeps no fee: everything the coin\'s fees send it streams to stakers over a day.';
// shell 2:14 AM ET 12-02: deployVault is open to anyone, so a new stake also needs the Cat-coin binding. The coin's Pons fee
// recipient must be a splitter made by the City's CatFeeSplitterFactory (env CAT_COIN_FACTORY), bound to this coin and
// paying this vault. Only then do "the coin's fees" reach the stakers.
const SPLITTER_IS = '0xa4c597d1', SPLITTER_VAULT = '0xfbfa77cf', SPLITTER_COIN = '0x11df9995';
export const COIN_NOT_BOUND = 'This coin\'s fees are not routed to this vault by a JazzCat coin splitter, so the City doesn\'t prepare new stakes into it. Unstake, claim and exit still work.';
async function coinBound(rpc, splitters, coin, vault) {
  if (!isAddr(splitters)) return false;
  const l = await findLaunchpad(rpc, coin).catch(() => null);
  if (l?.launchpad !== 'pons' || !isAddr(l.recipient)) return false;
  const [isS, v, c] = await rpc([call(splitters, SPLITTER_IS + aw(l.recipient)), call(l.recipient, SPLITTER_VAULT), call(l.recipient, SPLITTER_COIN)]);
  const addr = r => (words(r)?.[0] != null ? low(asAddr(words(r)[0])) : null);
  return words(isS)?.[0] === 1n && addr(v) === low(vault) && addr(c) === low(coin);
}
async function isCoinVault(rpc, factory, vault, coin, quote) {
  const [r] = await rpc([call(factory, COIN_VAULT_IS + aw(vault) + aw(coin) + aw(quote))]);
  return words(r)?.[0] === 1n;
}
const isoS = s => s ? new Date(Number(s) * 1000).toISOString() : null;
const uintArray = r => { const w = words(r); if (!w || w.length < 2) return null; const n = Number(w[1]); return w.length >= 2 + n ? w.slice(2, 2 + n) : null; };

export async function timedPositions(rpc, owner) {
  const [c, ids] = await rpc([call(JAZZ_TIMED_VAULT, TV.coin), call(JAZZ_TIMED_VAULT, TV.positionsOf + aw(owner))]);
  const list = uintArray(ids);
  if (!words(c) || !list) throw Error('The $JAZZ staking vault could not be read right now.');
  const reads = list.length ? await rpc(list.flatMap(id => [call(JAZZ_TIMED_VAULT, TV.position + uw(id)), call(JAZZ_TIMED_VAULT, TV.earned + uw(id))])) : [];
  const positions = list.map((id, k) => {
    const p = words(reads[2 * k]), e = words(reads[2 * k + 1]);
    if (!p || p.length < 9) throw Error('The $JAZZ staking vault could not be read right now.');
    return {id: id.toString(), lockDays: Number(p[1]), withdrawn: p[2] === 1n, earnsFrom: isoS(p[3]), lockEnds: isoS(p[4]), unstakeRequested: isoS(p[5]),
      withdrawableFrom: p[5] ? isoS(p[5] + BigInt(COOLDOWN_S)) : null, amount: p[7].toString(), earned: (e || [0n, 0n]).map(String)};
  });
  return {coin: low(asAddr(words(c)[0])), positions};
}

async function timedTx({rpc, action, from, position}) {
  const V = JAZZ_TIMED_VAULT, {coin, positions} = await timedPositions(rpc, from), live = positions.filter(p => !p.withdrawn), transactions = [];
  if (action === 'unstake' || action === 'exit') {
    const p = live.find(x => x.id === String(position ?? ''));
    if (!p) throw Error('unstake needs position: one of your position ids ' + (live.map(x => x.id).join(', ') || '(none)') + '.');
    if (!p.unstakeRequested) {
      if (p.lockEnds && Date.parse(p.lockEnds) > Date.now()) throw Error('Position ' + p.id + ' is locked until ' + p.lockEnds + '.');
      transactions.push(tx(from, V, TV.requestUnstake + uw(p.id), 'Stop this position earning now; its $JAZZ can be withdrawn after 7 days'));
    } else if (Date.parse(p.withdrawableFrom) <= Date.now()) transactions.push(tx(from, V, TV.withdraw + uw(p.id), 'Withdraw this position\'s $JAZZ and what it earned'));
    else throw Error('Position ' + p.id + ' can be withdrawn from ' + p.withdrawableFrom + '.');
  } else if (action === 'claim') {
    if (!live.length) throw Error('No $JAZZ staking positions for this wallet yet.');
    transactions.push(tx(from, V, TV.claim + uw(32) + uw(live.length) + live.map(p => uw(p.id)).join(''), 'Claim what your positions have earned'));
  } else if (action === 'harvest') transactions.push(tx(from, V, TV.harvest, 'Collect the vault\'s share from $JAZZ\'s StakeKit vault into next week\'s rewards. Anyone can call it.'));
  else throw Error('action is one of unstake, claim, harvest for this retired vault.');
  return {schema: 'njc-stakekit-tx/v1', action, coin, vault: V, positions, transactions, execution: false};
}

export async function stakeKitTx({rpc, action, from, vault, splitter, amount, position: positionId, open = NEW_STAKING_OPEN, jazzOpen = false, coinVaults = null, coinOpen = false, coinSplitters = null}) {
  if (!isAddr(from)) throw Error('from must be the 0x wallet that will sign.');
  const jazzStake = action === 'stake' && isAddr(vault) && low(vault) === JAZZ_DIRECT_VAULT && jazzOpen === true;
  if (isAddr(vault) && [JAZZ_TIMED_VAULT, JAZZ_DIRECT_VAULT].includes(low(vault)) && action === 'stake' && !jazzStake) throw Error(JAZZ_STAKING_CLOSED);
  // A stake into a Cat coin's vault can only be told apart after reading the vault, so the closed answer waits for that read.
  const maybeCoinStake = action === 'stake' && coinOpen === true && isAddr(coinVaults) && isAddr(vault) && ![JAZZ_TIMED_VAULT, JAZZ_DIRECT_VAULT].includes(low(vault));
  if (action === 'stake' && !open && !jazzStake && !maybeCoinStake) throw Error(STAKEKIT_NEW_CLOSED);
  if (isAddr(vault) && low(vault) === JAZZ_TIMED_VAULT) return timedTx({rpc, action, from, position: positionId});
  if (action === 'harvest') {
    if (!isAddr(splitter)) throw Error('harvest needs splitter.');
    return {schema: 'njc-stakekit-tx/v1', action, transactions: [tx(from, splitter, S.harvest, 'Claim the coin\'s fees, split them, stream the stakers\' share and pay the creator. Anyone can call it.')], execution: false};
  }
  if (!isAddr(vault)) throw Error(`${action} needs vault (from stake_kit_status).`);
  if (action === 'claim_builder') {
    const [b] = await rpc([call(vault, '0xd7e84fbf')]); // builder()
    const viaRouter = words(b)?.[0] != null && low(asAddr(words(b)[0])) === STAKE_ROUTER;
    return {schema: 'njc-stakekit-tx/v1', action, transactions: [viaRouter
      ? tx(from, STAKE_ROUTER, S.settle + aw(vault), 'Collect the vault\'s builder share and split it 70% New Jazz City, 20% the bringer, 10% held for QHooks. Anyone can call it.')
      : tx(from, vault, S.claimBuilder, 'Pay the vault\'s builder share to its builder (always the builder; anyone can call it).')], execution: false};
  }
  const [tk, st, er, qt] = await rpc([call(vault, '0xfc0c546a'), call(vault, S.staked + aw(from)), call(vault, S.earned + aw(from)), call(vault, S.quote)]);
  const coin = words(tk) ? low(asAddr(words(tk)[0])) : null;
  if (!coin) throw Error('No staking vault at that address yet (stake_kit_setup creates it).');
  const quote = words(qt) ? low(asAddr(words(qt)[0])) : null;
  const coinVault = isAddr(coinVaults) && quote ? await isCoinVault(rpc, low(coinVaults), low(vault), coin, quote).catch(() => false) : false;
  const coinStake = action === 'stake' && coinVault && coinOpen === true;
  if (coinStake && !await coinBound(rpc, low(coinSplitters), coin, low(vault)).catch(() => false)) throw Error(COIN_NOT_BOUND);
  if (action === 'stake' && !open && !jazzStake && !coinStake) throw Error(STAKEKIT_NEW_CLOSED);
  // Only a vault a StakeKit factory made: anything else that answers token() could be an attacker contract dressed as a vault.
  if (!coinVault && !await isStakeKitVault(rpc, vault).catch(() => false)) throw Error('That address is not a StakeKit vault; take the vault from stake_kit_status.');
  const position = {staked: (words(st)?.[0] ?? 0n).toString(), earned: (words(er) || [0n, 0n]).map(String)};
  const transactions = [];
  let jazzNote = null; // the $JAZZ vault's fee note, read live (a stake fails closed without it; a claim or withdraw never waits on it)
  if (action === 'stake' || action === 'unstake') {
    if (!/^[0-9]+$/.test(String(amount || '')) || BigInt(amount) === 0n) throw Error('amount is raw units of the coin.');
    if (action === 'stake') {
      const [al, bal] = await rpc([call(coin, S.allowance + aw(from) + aw(vault)), call(coin, S.balanceOf + aw(from))]);
      if (coinStake) {
        if ((words(bal)?.[0] ?? 0n) < BigInt(amount)) throw Error('The wallet does not hold that much of the coin.');
        transactions.push(tx(from, coin, S.approve + aw(vault) + uw(amount), 'Approve exactly this amount of the coin to its stakers\' vault (an earlier approval to it is replaced)'));
        transactions.push(tx(from, vault, S.stake + uw(amount), 'Stake the coin. No lockup: unstake any time. ' + COIN_VAULT_NOTE));
      } else if (jazzStake) {
        if (coin !== JAZZ_TOKEN) throw Error('The $JAZZ staking vault did not answer with $JAZZ. Nothing was prepared.');
        jazzNote = await bringerOf(rpc, vault).then(jazzFeeNote).catch(() => { throw Error('The vault\'s fee split could not be read just now. Nothing was prepared.'); });
        if ((words(bal)?.[0] ?? 0n) < BigInt(amount)) throw Error('The wallet does not hold that much $JAZZ.');
        transactions.push(tx(from, coin, S.approve + aw(vault) + uw(amount), 'Approve exactly this amount of $JAZZ to the staking vault (an earlier approval to it is replaced)'));
        transactions.push(tx(from, vault, S.stake + uw(amount), 'Stake $JAZZ. No lockup: unstake any time. What reaches stakers streams over a day. ' + jazzNote));
      } else {
      if ((words(bal)?.[0] ?? 0n) < BigInt(amount)) throw Error('The wallet does not hold that much of the coin. Buy it through qhooks_trade first.');
      if ((words(al)?.[0] ?? 0n) < BigInt(amount)) transactions.push(tx(from, coin, S.approve + aw(vault) + uw(amount), 'Approve exactly this amount to the staking vault'));
      transactions.push(tx(from, vault, S.stake + uw(amount), 'Stake. No lockup: unstake any time. Payouts stream over a day.'));
      }
    } else transactions.push(tx(from, vault, S.unstake + uw(amount), 'Unstake; rewards earned so far stay claimable'));
  } else if (action === 'claim') transactions.push(tx(from, vault, S.claim, 'Claim what you have earned, in the coin and its pair'));
  else if (action === 'exit') transactions.push(tx(from, vault, S.exit, 'Unstake everything and claim'));
  else throw Error('action is one of harvest, stake, unstake, claim, exit, claim_builder.');
  if (!jazzNote && low(vault) === JAZZ_DIRECT_VAULT) jazzNote = await bringerOf(rpc, vault).then(jazzFeeNote).catch(() => null);
  return {schema: 'njc-stakekit-tx/v1', action, coin, vault: low(vault), ...(coinVault ? {catCoinVault: true, quote} : {}), position, transactions,
    ...(jazzNote ? {fee: jazzNote} : coinStake ? {fee: COIN_VAULT_NOTE} : action === 'stake' ? {buy: BUY(coin)} : {}), execution: false};
}
