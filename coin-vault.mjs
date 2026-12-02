// coin-vault.mjs: cat_coin_vault, a JazzCat coin's stakers' vault for the Explorer's Coin pane (IA v2 row 5, journey's part:
// the vault and the payout; group-lab owns the splitter and the launch, claude-6 the pane). Read live on Robinhood Chain:
//   - the Cat's one splitter (CatFeeSplitterFactory.splitterOfCat), its coin, pair, vault and stakers' share (fixed at launch),
//     its totals (received, burned, to stakers, to the Cat) and what a harvest would split now (pending());
//   - the vault (CatCoinVaults.isVault: the City's factory made it for exactly this coin and pair, no builder share): how
//     much is staked, what is streaming to stakers and until when; with a wallet, its stake and what it has earned.
// Two unsigned plans:
//   - harvest: splitter.harvest() (and harvestCoin() when the coin itself waits), anyone can send it;
//   - payout: the Cat pays its stakers from its own wallet. One executeBatch on the Cat's wallet (AccountV3), signed by the
//     Cat's holder: pair.transfer(vault, amount), then vault.sync(), which starts it streaming to stakers over a day.
// Stake, unstake, claim and exit stay in stake_kit_tx (stakekit.mjs), which already knows a Cat coin's vault.
// New Jazz City never signs or holds funds.
import {sel} from './montra.mjs';
import {PAIRS} from './pons.mjs';
import {executeBatchData, BURN_BPS} from './cat-coin.mjs';

const SCHEMA = 'njc-cat-coin-vault/v1';
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrWord = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a || '').toLowerCase();
const zero = a => /^0x0{40}$/.test(String(a || ''));
const hex = r => typeof r === 'string' && /^0x[0-9a-fA-F]*$/.test(r);
const asAddr = r => (hex(r) && r.length >= 66 ? '0x' + r.slice(26, 66).toLowerCase() : null);
const asUint = r => (hex(r) && r.length >= 66 ? BigInt('0x' + r.slice(2, 66)) : null);
const wordsOf = r => (hex(r) && r.length >= 2 + 64 && (r.length - 2) % 64 === 0 ? r.slice(2).match(/.{64}/g).map(w => BigInt('0x' + w)) : null);
const call = (to, data, from) => ['eth_call', [{to, data: '0x' + data, ...(from ? {from} : {})}, 'latest']];
const refuse = (error, code = 'bad-input') => ({schema: SCHEMA, status: 'refused', code, error, execution: false, custody: false});
const F = s => sel(s);

// The pair names a Cat coin can have (its launch refuses any other), with their decimals.
const PAIR_OF = Object.freeze({[low(PAIRS.USDG)]: {name: 'USDG', decimals: 6}, [low(PAIRS.JAZZ)]: {name: '$JAZZ', decimals: 18}});
const COIN_DECIMALS = 18; // every Pons v2 coin (the read checks decimals() and refuses another answer)
export const DAY_S = 86_400;

/// A raw amount as a plain decimal string ("12.5"), never rounded up.
export function units(raw, decimals) {
  const v = BigInt(raw), d = 10n ** BigInt(decimals), whole = v / d, frac = (v % d).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
/// A decimal string to raw units; refuses more decimals than the token has.
export function toRaw(s, decimals) {
  const m = /^(\d{1,30})(?:\.(\d+))?$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const frac = m[2] || '';
  if (frac.length > decimals) return null;
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
const streamOf = (w, decimals, nowS) => {
  if (!w || w.length < 4) return null;
  const [rate, finish, booked, idle] = w, live = finish > BigInt(nowS);
  return {perDay: live ? units(rate * BigInt(DAY_S) / 10n ** 18n, decimals) : '0', until: finish ? new Date(Number(finish) * 1000).toISOString() : null,
    streaming: live, held: units(booked, decimals), waiting: units(idle, decimals)};
};

// deps: rpc(calls) -> results (an execution revert is null), env {CAT_COIN_FACTORY, CAT_COIN_VAULTS, CAT_COIN_STAKING},
// now() -> ms (tests).
export async function catCoinVault(args = {}, {rpc, env = {}, now = () => Date.now()} = {}) {
  const FACTORY = low(env.CAT_COIN_FACTORY), VAULTS = low(env.CAT_COIN_VAULTS);
  if (!isAddr(FACTORY) || !isAddr(VAULTS)) return refuse('Cat coins are not open yet: the City\'s splitter factory and vault factory are not deployed.', 'not-open');
  const cat = Number(args.cat);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return refuse('cat is a JazzCat id (1-5678).');
  const action = String(args.action || 'read');
  if (!['read', 'harvest', 'payout'].includes(action)) return refuse('action is read, harvest or payout. Stake, unstake, claim and exit are stake_kit_tx with this vault.');
  const wallet = args.wallet == null || args.wallet === '' ? null : low(args.wallet);
  if (wallet !== null && (!isAddr(wallet) || zero(wallet))) return refuse('wallet is the 0x address whose stake to read.');
  const from = args.from == null || args.from === '' ? null : low(args.from);
  if (from !== null && (!isAddr(from) || zero(from))) return refuse('from is the 0x wallet that will send the transaction.');
  if (action === 'harvest' && !from) return refuse('harvest needs from: the wallet that will send it (anyone can).');

  // 1. the Cat's one splitter
  let r;
  try { r = await rpc([call(FACTORY, F('splitterOfCat(uint256)') + word(cat)), call(FACTORY, F('catWalletOf(uint256)') + word(cat))]); }
  catch { return refuse('Robinhood Chain did not answer. Try again in a minute.', 'unavailable'); }
  const splitter = asAddr(r[0]), catWallet = asAddr(r[1]);
  if (!isAddr(splitter) || !isAddr(catWallet)) return refuse('The splitter factory did not answer. Try again in a minute.', 'unavailable');
  const base = {schema: SCHEMA, chainId: 4663, network: 'Robinhood Chain', cat, catWallet, factory: FACTORY, vaults: VAULTS, execution: false, custody: false};
  if (zero(splitter)) {
    if (action !== 'read') return refuse(`JazzCat #${cat} has no coin yet, so it has no stakers' vault.`, 'no-coin');
    return {...base, status: 'no-coin', note: `JazzCat #${cat} has no coin yet. Its stakers' vault is made with the coin, in the same signature.`};
  }

  // 2. the splitter: made by the City's factory for this Cat, its terms, its totals
  try {
    r = await rpc([call(FACTORY, F('isSplitter(address)') + addrWord(splitter)), call(splitter, F('catId()')), call(splitter, F('catWallet()')),
      call(splitter, F('coin()')), call(splitter, F('quote()')), call(splitter, F('vault()')), call(splitter, F('STAKERS_BPS()')), call(splitter, F('BURN_BPS()')),
      call(splitter, F('vaultFactory()'))]);
  } catch { return refuse('Robinhood Chain did not answer. Try again in a minute.', 'unavailable'); }
  const [isS, idR, cwR, coinR, quoteR, vaultR, sbR, bbR, vfR] = r;
  if (asUint(isS) !== 1n || asUint(idR) !== BigInt(cat) || asAddr(cwR) !== catWallet || asAddr(vfR) !== VAULTS)
    return refuse(`JazzCat #${cat}'s splitter ${splitter} does not answer as the City's for this Cat: refused.`, 'mismatch');
  const coin = asAddr(coinR), quote = asAddr(quoteR), stakersBps = asUint(sbR), burnBps = asUint(bbR);
  if (!isAddr(coin) || !isAddr(quote) || stakersBps == null || burnBps !== BigInt(BURN_BPS)) return refuse('The splitter did not answer. Try again in a minute.', 'unavailable');
  const pair = PAIR_OF[quote];
  if (!pair) return refuse(`JazzCat #${cat}'s splitter pairs with ${quote}, which is not USDG or $JAZZ: refused.`, 'mismatch');
  const shares = {burnPct: Number(burnBps) / 100, stakersPct: Number(stakersBps) / 100, catPct: (10_000 - Number(burnBps) - Number(stakersBps)) / 100,
    fixed: 'Set in the splitter at launch; nobody can change it.'};
  if (zero(coin)) {
    if (action !== 'read') return refuse(`JazzCat #${cat}'s splitter ${splitter} has no coin bound yet.`, 'not-bound');
    return {...base, status: 'not-launched', splitter, pair: pair.name, shares, note: 'The splitter is made but no coin is bound to it yet.'};
  }
  const vault = asAddr(vaultR);
  if (!isAddr(vault) || zero(vault)) return refuse('The splitter did not name its vault. Try again in a minute.', 'unavailable');

  // 3. the vault and the totals, one batch
  try {
    r = await rpc([
      call(VAULTS, F('isVault(address,address,address)') + addrWord(vault) + addrWord(coin) + addrWord(quote)),
      call(vault, F('token()')), call(vault, F('quote()')), call(vault, F('builderBps()')), call(vault, F('totalStaked()')),
      call(vault, F('stream(uint256)') + word(0)), call(vault, F('stream(uint256)') + word(1)),
      call(splitter, F('received(address)') + addrWord(quote)), call(splitter, F('burned(address)') + addrWord(quote)),
      call(splitter, F('toStakers(address)') + addrWord(quote)), call(splitter, F('toCat(address)') + addrWord(quote)),
      call(splitter, F('pending()')), call(coin, F('decimals()')),
      ...(wallet ? [call(vault, F('staked(address)') + addrWord(wallet)), call(vault, F('earned(address)') + addrWord(wallet))] : []),
    ]);
  } catch { return refuse('Robinhood Chain did not answer. Try again in a minute.', 'unavailable'); }
  const [isV, tkR, qtR, bpsR, totR, s0, s1, recR, burR, stkR, catR, pendR, decR, mineR, earnR] = r;
  if (asUint(isV) !== 1n || asAddr(tkR) !== coin || asAddr(qtR) !== quote || asUint(bpsR) !== 0n)
    return refuse(`The splitter's vault ${vault} is not the City's stakers' vault for this coin: refused.`, 'mismatch');
  const total = asUint(totR), pend = wordsOf(pendR), totals = [recR, burR, stkR, catR].map(asUint);
  if (total == null || !pend || pend.length < 4 || totals.some(x => x == null) || !wordsOf(s0) || !wordsOf(s1)) return refuse('The vault did not answer. Try again in a minute.', 'unavailable');
  if (asUint(decR) !== BigInt(COIN_DECIMALS)) return refuse('The coin did not answer with 18 decimals: refused.', 'mismatch');
  const nowS = Math.floor(now() / 1000), q = x => units(x, pair.decimals), c = x => units(x, COIN_DECIMALS);
  let mine = null;
  if (wallet) {
    const st = asUint(mineR), er = wordsOf(earnR);
    if (st == null || !er || er.length < 2) return refuse('The vault did not answer for that wallet. Try again in a minute.', 'unavailable');
    mine = {wallet, staked: c(st), earned: {coin: c(er[0]), [pair.name]: q(er[1])}, raw: {staked: st.toString(), earned: [er[0].toString(), er[1].toString()]}};
  }
  const [quoteHere, coinHere, quoteWaiting, coinWaiting] = pend;
  const view = {...base, status: 'live', splitter, coin, pair: pair.name, quote, vault, shares,
    fees: {received: q(totals[0]), burned: q(totals[1]), toStakers: q(totals[2]), toCat: q(totals[3]), unit: pair.name,
      harvestable: q(quoteHere + quoteWaiting), coinHarvestable: c(coinHere + coinWaiting)},
    vaultState: {totalStaked: c(total), toStakers: {[pair.name]: streamOf(wordsOf(s1), pair.decimals, nowS), coin: streamOf(wordsOf(s0), COIN_DECIMALS, nowS)},
      fee: 'This vault keeps no fee: everything sent to it streams to stakers over a day.',
      noStakers: total === 0n ? 'Nobody has staked yet: what arrives waits in the vault and starts streaming once someone stakes.' : null},
    ...(mine ? {position: mine} : {}),
    staking: {open: env.CAT_COIN_STAKING === 'on', how: 'Stake, unstake, claim and exit are prepared by stake_kit_tx with this vault.'}};
  if (action === 'read') return view;

  // 4a. harvest: anyone can send it; each leg simulated from the sender first
  if (action === 'harvest') {
    const legs = [];
    if (quoteHere + quoteWaiting > 0n) legs.push({data: F('harvest()'), what: `Collect ${q(quoteHere + quoteWaiting)} ${pair.name} of the coin's fees and split it: ${shares.burnPct}% to the $JAZZ burn, ${shares.stakersPct}% streamed to stakers, ${shares.catPct}% to the Cat's wallet. Anyone can send it.`});
    if (coinHere + coinWaiting > 0n) legs.push({data: F('harvestCoin()'), what: `Collect ${c(coinHere + coinWaiting)} of the coin itself that waits for the splitter: the burn's share to the $JAZZ burn, the rest to the Cat's wallet. Anyone can send it.`});
    if (!legs.length) return refuse('Nothing to harvest right now: no fees wait for the splitter.', 'nothing-to-harvest');
    let sims;
    try { sims = await rpc(legs.map(l => call(splitter, l.data, from))); } catch { return refuse('Could not simulate the harvest right now. Try again in a minute.', 'unavailable'); }
    if (sims.some(s => s == null)) return refuse('The harvest does not simulate right now (the splitter refused it): nothing to send.', 'simulation-failed');
    return {...view, action, transactions: legs.map(l => ({chainId: 4663, from, to: splitter, value: '0x0', data: '0x' + l.data, what: l.what})),
      simulation: {ok: true, how: 'eth_call of each transaction from the sender'}};
  }

  // 4b. payout: the Cat pays its stakers from its own wallet, signed by its holder (the wallet's owner(), read live)
  const amount = args.amount != null && /^\d+$/.test(String(args.amount)) ? BigInt(args.amount) : toRaw(args.amountText, pair.decimals);
  if (amount == null || amount <= 0n) return refuse(`amount is raw units of ${pair.name} (or amountText, like "25.5").`);
  let w;
  try { w = await rpc([['eth_getCode', [catWallet, 'latest']], call(catWallet, F('owner()')), call(quote, F('balanceOf(address)') + addrWord(catWallet))]); }
  catch { return refuse('Robinhood Chain did not answer. Try again in a minute.', 'unavailable'); }
  const holder = asAddr(w[1]), bal = asUint(w[2]);
  if (typeof w[0] !== 'string' || w[0].length <= 2) return refuse(`JazzCat #${cat}'s wallet ${catWallet} isn't deployed: nothing to pay from.`, 'no-wallet');
  if (!isAddr(holder) || zero(holder) || bal == null) return refuse('Could not read the Cat\'s wallet right now. Try again in a minute.', 'unavailable');
  if (from && from !== holder) return refuse(`Only JazzCat #${cat}'s holder ${holder} can send this from its wallet.`, 'not-holder');
  if (bal < amount) return refuse(`JazzCat #${cat}'s wallet holds ${q(bal)} ${pair.name}, less than ${q(amount)}.`, 'balance');
  const ops = [{to: quote, value: 0n, data: F('transfer(address,uint256)') + addrWord(vault) + word(amount), operation: 0},
    {to: vault, value: 0n, data: F('sync()'), operation: 0}];
  const data = executeBatchData(ops);
  let sim;
  try { [sim] = await rpc([call(catWallet, data.slice(2), holder)]); } catch { return refuse('Could not simulate the payment right now. Try again in a minute.', 'unavailable'); }
  if (sim == null) return refuse('The payment does not simulate from the holder right now (a step reverted): nothing to sign.', 'simulation-failed');
  return {...view, action, holder, amount: {raw: amount.toString(), text: q(amount), unit: pair.name},
    transactions: [{chainId: 4663, from: holder, to: catWallet, value: '0x0', data,
      what: `JazzCat #${cat} pays its stakers ${q(amount)} ${pair.name} from its own wallet: it goes to the coin's stakers' vault and streams to them over a day.`}],
    steps: [`send ${q(amount)} ${pair.name} from the Cat's wallet to the stakers' vault ${vault}`, 'start it streaming to stakers (the vault\'s sync)'],
    simulation: {ok: true, how: 'eth_call of the whole transaction from the holder'},
    notes: [`Send it from the Cat's holder wallet ${holder}. One transaction; if either step fails, nothing happens.`,
      ...(total === 0n ? ['Nobody has staked yet: the payment waits in the vault and starts streaming once someone stakes.'] : []),
      'New Jazz City never signs or holds funds.']};
}

export const CAT_COIN_VAULT_TOOL = {name: 'cat_coin_vault', title: 'A JazzCat coin\'s stakers\' vault: what it holds, and unsigned harvest or payout',
  description: 'Free. Reads a JazzCat\'s coin live on Robinhood Chain: its fee split (fixed at launch: the $JAZZ burn, its stakers, the Cat), what its fees have paid so far, what waits to be harvested, and its stakers\' vault (staked, streaming, and with a wallet, that wallet\'s stake and earnings). action harvest prepares the unsigned harvest anyone can send; action payout prepares one unsigned transaction for the Cat\'s holder that pays the coin\'s stakers from the Cat\'s own wallet. Stake, unstake, claim and exit are stake_kit_tx with the vault this returns. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {
    cat: {type: 'integer', description: 'the JazzCat id'},
    action: {type: 'string', enum: ['read', 'harvest', 'payout'], description: 'default read'},
    wallet: {type: 'string', description: 'optional 0x wallet whose stake and earnings to read'},
    from: {type: 'string', description: 'the 0x wallet that will send (harvest: anyone; payout: the Cat\'s holder)'},
    amount: {type: 'string', description: 'payout: raw units of the coin\'s pair (USDG has 6 decimals, $JAZZ 18)'},
    amountText: {type: 'string', description: 'payout: the amount as a decimal, like "25.5" (instead of amount)'}},
    required: ['cat'], additionalProperties: false}};
