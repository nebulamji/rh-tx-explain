// StakeKit: staking for any coin (github.com/nebulamji/stakekit, MIT). A coin's creator fees go to a StakeSplitter, which
// sends a fixed share of every fee to the coin's staking vault (QHooks' open QStakeModule) and the rest to the creator.
// Stakers earn it streamed over a day. The vault's builder share (10% of what the vault receives) pays New Jazz City.
// This module reads every splitter and prepares unsigned transactions for the wallet that signs them; it never signs.
export const STAKEKIT = '0xec877e26bc5c69a1045a247b8ad9dd127cb090f5';
export const PONS_FACTORY = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e';
export const PONS_ESCROW = '0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e';
const S = {create: '0x76760f79', splitterCount: '0x699cbd85', splitters: '0x48807bbb', coin: '0x11df9995', quote: '0x999b93af', vault: '0xfbfa77cf',
  escrow: '0xe2fdcc17', holderBps: '0x918570c8', payee: '0xae90b213', pending: '0xe20ccec3', received: '0xdf0cb934', toHolders: '0x03015fe3',
  harvest: '0x4641257d', totalStaked: '0x817b1cd2', stream: '0x2d94d8b5', staked: '0x98807d84', earned: '0x008cc262', stake: '0xa694fc3a',
  unstake: '0x2e17de78', claim: '0x4e71d92d', exit: '0xe9fad8ee', claimBuilder: '0x625f69f7', builderPending: '0x82a981ee',
  ponsRecord: '0x3cf28b5a', ponsMove: '0x2931861b', allowance: '0xdd62ed3e', approve: '0x095ea7b3', symbol: '0x95d89b41', decimals: '0x313ce567', balanceOf: '0x70a08231'};
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a).toLowerCase(), aw = a => low(a).slice(2).padStart(64, '0'), uw = n => BigInt(n).toString(16).padStart(64, '0');
const words = r => typeof r === 'string' && /^0x([0-9a-f]{64})+$/i.test(r) ? r.slice(2).match(/.{64}/g).map(w => BigInt('0x' + w)) : null;
const asAddr = w => '0x' + w.toString(16).padStart(40, '0').slice(-40);
const str = r => { try { const h = r.slice(2), n = parseInt(h.slice(64, 128), 16); return new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + 2 * n).match(/../g) || [], x => parseInt(x, 16))); } catch { return null; } };
const units = (v, d) => Number(v) / 10 ** d;
const call = (to, data, from) => ['eth_call', [{to, data, ...(from ? {from} : {})}, 'latest']];
const tx = (from, to, data, purpose) => ({chainId: 4663, from: low(from), to: low(to), data, value: '0x0', purpose});
const FEE_NOTE = 'The vault\'s builder share, 10% of what the vault receives, pays New Jazz City; the creator\'s part carries no fee. No setup fee.';
const BUY = coin => ({tool: 'qhooks_trade', arguments: {chain: '4663', token: low(coin), side: 'buy'}, note: 'Holders buy the coin through QHooks (same price and fees as on QHooks), then stake it.'});

async function ponsRecord(rpc, coin) {
  const [r] = await rpc([call(PONS_FACTORY, S.ponsRecord + aw(coin))]);
  const w = words(r);
  if (!w || w.length < 9 || low(asAddr(w[0])) !== low(coin)) return null;
  return {recipient: asAddr(w[3]), pair: asAddr(w[4]), creatorTaxBps: Number(w[8])};
}

async function tokenInfo(rpc, list) {
  if (!list.length) return {};
  const r = await rpc(list.flatMap(a => [call(a, S.symbol), call(a, S.decimals)]));
  return Object.fromEntries(list.map((a, i) => [low(a), {symbol: str(r[2 * i]) || '?', decimals: words(r[2 * i + 1])?.[0] != null ? Number(words(r[2 * i + 1])[0]) : 18}]));
}

// rpc(calls) -> results in order (null on failure).
export async function stakeKitSetup({rpc, coin, from, holderBps, payee, quote}) {
  if (!isAddr(coin) || !isAddr(from)) throw Error('coin and from must be 0x addresses.');
  const bps = Number(holderBps);
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000) throw Error('holderBps is the stakers\' share of every fee, 1 to 10000 (2500 = 25%).');
  const to = isAddr(payee) ? payee : from, pons = await ponsRecord(rpc, coin);
  const pair = pons ? pons.pair : quote;
  if (!isAddr(pair)) throw Error('Not a Pons coin: pass quote, the token its fees are paid in (e.g. USDG 0x5fc5360d0400a0fd4f2af552add042d716f1d168).');
  const createData = S.create + aw(coin) + aw(pair) + uw(bps) + aw(to) + uw(pons ? 1 : 0);
  const [sim] = await rpc([call(STAKEKIT, createData, from)]);
  const w = words(sim);
  if (!w || w.length < 2) throw Error('StakeKit could not simulate this setup right now.');
  const splitter = low(asAddr(w[0])), vault = low(asAddr(w[1]));
  const transactions = [tx(from, STAKEKIT, createData, `Create the splitter (${bps / 100}% of every fee to stakers, the rest to ${low(to)}) and the coin's staking vault`)];
  if (pons) transactions.push(tx(pons.recipient, PONS_FACTORY, S.ponsMove + aw(coin) + aw(splitter), 'Point the coin\'s Pons creator fees at the splitter. One way: the splitter cannot move the stream back (Pons\'s admin keeps its 3-day-timelocked reassignment).'));
  const info = await tokenInfo(rpc, [coin, pair]);
  return {schema: 'njc-stakekit-setup/v1', chainId: 4663, coin: low(coin), coinSymbol: info[low(coin)].symbol, quote: low(pair), quoteSymbol: info[low(pair)].symbol,
    launchpad: pons ? 'pons' : 'push', holderBps: bps, payee: low(to), splitter, vault, transactions,
    signers: pons && low(pons.recipient) !== low(from) ? `The second transaction must be signed by the coin's current fee recipient, ${low(pons.recipient)}.` : 'Sign in order.',
    ...(pons ? {} : {push: 'Set the splitter as the coin\'s creator-fee recipient on its launchpad. This works where the launchpad pays its recipient by transfer.'}),
    after: 'Anyone can call harvest() on the splitter (stake_kit_tx action harvest) to claim, split and stream; holders stake with stake_kit_tx action stake.',
    fee: FEE_NOTE, buy: BUY(coin), source: 'github.com/nebulamji/stakekit', execution: false, spendingAuthority: false};
}

export async function stakeKitStatus({rpc, coin, splitter}) {
  const [n] = await rpc([call(STAKEKIT, S.splitterCount)]);
  const count = words(n)?.[0];
  if (count == null) throw Error('StakeKit could not be read right now.');
  const idx = [...Array(Number(count)).keys()];
  const addrs = idx.length ? (await rpc(idx.map(i => call(STAKEKIT, S.splitters + uw(i))))).map(r => words(r) ? low(asAddr(words(r)[0])) : null) : [];
  if (addrs.some(a => !a)) throw Error('StakeKit splitters could not be read right now.');
  const fields = ['coin', 'quote', 'vault', 'escrow', 'holderBps', 'payee', 'pending'];
  const base = !addrs.length ? [] : await rpc(addrs.flatMap(a => fields.map(f => call(a, S[f]))));
  let rows = addrs.map((a, i) => {
    const g = k => words(base[i * fields.length + fields.indexOf(k)]);
    const p = g('pending') || [0n, 0n, 0n, 0n];
    return {splitter: a, coin: low(asAddr(g('coin')[0])), quote: low(asAddr(g('quote')[0])), vault: low(asAddr(g('vault')[0])), launchpad: g('escrow')[0] ? 'pons' : 'push',
      holderBps: Number(g('holderBps')[0]), payee: low(asAddr(g('payee')[0])), raw: {pendingQuote: p[0], pendingCoin: p[1], escrowQuote: p[2], escrowCoin: p[3]}};
  });
  if (isAddr(coin)) rows = rows.filter(r => r.coin === low(coin));
  if (isAddr(splitter)) rows = rows.filter(r => r.splitter === low(splitter));
  const info = await tokenInfo(rpc, [...new Set(rows.flatMap(r => [r.coin, r.quote]))]);
  const out = [];
  for (const r of rows) {
    const [rec, hol, tot, st, bp] = await rpc([call(r.splitter, S.received + aw(r.quote)), call(r.splitter, S.toHolders + aw(r.quote)), call(r.vault, S.totalStaked),
      call(r.vault, S.stream + uw(1)), call(r.vault, S.builderPending)]);
    const pons = r.launchpad === 'pons' ? await ponsRecord(rpc, r.coin) : null;
    const c = info[r.coin], q = info[r.quote], s = words(st) || [0n, 0n, 0n, 0n];
    out.push({splitter: r.splitter, vault: r.vault, coin: r.coin, coinSymbol: c.symbol, quote: r.quote, quoteSymbol: q.symbol, launchpad: r.launchpad,
      live: pons ? low(pons.recipient) === r.splitter : null, holderBps: r.holderBps, payee: r.payee,
      totalStaked: units(words(tot)?.[0] ?? 0n, c.decimals), receivedQuote: units(words(rec)?.[0] ?? 0n, q.decimals), toStakersQuote: units(words(hol)?.[0] ?? 0n, q.decimals),
      streamingQuotePerDay: units((s[0] * 86400n) / 10n ** 18n, q.decimals), streamEnds: s[1] ? new Date(Number(s[1]) * 1000).toISOString() : null,
      waitingToHarvest: {quote: units(r.raw.pendingQuote + r.raw.escrowQuote, q.decimals), coin: units(r.raw.pendingCoin + r.raw.escrowCoin, c.decimals)},
      builderPendingQuote: units(words(bp)?.[1] ?? 0n, q.decimals)});
  }
  return {schema: 'njc-stakekit-status/v1', chainId: 4663, stakeKit: STAKEKIT, splitters: out.length, rows: out, fee: FEE_NOTE, source: 'github.com/nebulamji/stakekit', execution: false};
}

export async function stakeKitTx({rpc, action, from, vault, splitter, amount}) {
  if (!isAddr(from)) throw Error('from must be the 0x wallet that will sign.');
  if (action === 'harvest') {
    if (!isAddr(splitter)) throw Error('harvest needs splitter.');
    return {schema: 'njc-stakekit-tx/v1', action, transactions: [tx(from, splitter, S.harvest, 'Claim the coin\'s fees, split them, stream the stakers\' share and pay the creator. Anyone can call it.')], execution: false};
  }
  if (!isAddr(vault)) throw Error(`${action} needs vault (from stake_kit_status).`);
  if (action === 'claim_builder') return {schema: 'njc-stakekit-tx/v1', action, transactions: [tx(from, vault, S.claimBuilder, 'Pay the vault\'s builder share to its builder (always the builder; anyone can call it).')], execution: false};
  const [tk, st, er] = await rpc([call(vault, '0xfc0c546a'), call(vault, S.staked + aw(from)), call(vault, S.earned + aw(from))]);
  const coin = words(tk) ? low(asAddr(words(tk)[0])) : null;
  if (!coin) throw Error('No staking vault at that address yet (stake_kit_setup creates it).');
  const position = {staked: (words(st)?.[0] ?? 0n).toString(), earned: (words(er) || [0n, 0n]).map(String)};
  const transactions = [];
  if (action === 'stake' || action === 'unstake') {
    if (!/^[0-9]+$/.test(String(amount || '')) || BigInt(amount) === 0n) throw Error('amount is raw units of the coin.');
    if (action === 'stake') {
      const [al, bal] = await rpc([call(coin, S.allowance + aw(from) + aw(vault)), call(coin, S.balanceOf + aw(from))]);
      if ((words(bal)?.[0] ?? 0n) < BigInt(amount)) throw Error('The wallet does not hold that much of the coin. Buy it through qhooks_trade first.');
      if ((words(al)?.[0] ?? 0n) < BigInt(amount)) transactions.push(tx(from, coin, S.approve + aw(vault) + uw(amount), 'Approve exactly this amount to the staking vault'));
      transactions.push(tx(from, vault, S.stake + uw(amount), 'Stake. No lockup: unstake any time. Payouts stream over a day.'));
    } else transactions.push(tx(from, vault, S.unstake + uw(amount), 'Unstake; rewards earned so far stay claimable'));
  } else if (action === 'claim') transactions.push(tx(from, vault, S.claim, 'Claim what you have earned, in the coin and its pair'));
  else if (action === 'exit') transactions.push(tx(from, vault, S.exit, 'Unstake everything and claim'));
  else throw Error('action is one of harvest, stake, unstake, claim, exit, claim_builder.');
  return {schema: 'njc-stakekit-tx/v1', action, coin, vault: low(vault), position, transactions, ...(action === 'stake' ? {buy: BUY(coin)} : {}), execution: false};
}
