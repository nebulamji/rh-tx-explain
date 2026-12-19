// $JAZZ creator fees, read from Robinhood Chain: where the 3.3% creator tax on every $JAZZ trade has gone.
// Read-only. No signer, claim, harvest, swap or allocation happens here.
// Two legs, never added twice:
//   legacy   — before 2026-11-24 05:39 UTC (block 121995843) the Pons fee escrow credited the City wallet, which claimed it (escrow → City).
//   splitter — since then the escrow credits StakeKit's splitter, $JAZZ's one-way creator-fee recipient. Anyone can call
//              harvest(): it claims from the escrow and, in the same transaction, sends HOLDER_BPS (20%) to the staking vault
//              and the rest to the splitter's payee. The vault (QHooks' QStakeModule) takes its builder share (10% of what
//              it receives, to the StakeFeeRouter) and streams the rest to stakers over a day.
//   payee    — the splitter's 80%: the City wallet, or (once its payee() reads JazzPayeeSplit, KB 12-09) that contract, whose
//              push() passes it on: 73% of the fee to the City wallet, 7% to the wallet that pays Cats for their work.
// Sources: USDG Transfer logs, the escrow's credit events, the splitter's Harvested events, the vault's Claimed events,
// and contract reads pinned to the block the history was read to.
export const JAZZ_CURVE = '0xedc210ba50ac7ed9939646e98152898f1f865a6f';
export const PONS_FEE_ESCROW = '0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e';
export const PONS_FACTORY = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const JAZZ_SPLITTER = '0x6cf1456958a7853b4e9114e08b723745fcd857a2'; // StakeKitV3 Created, block 121995666
export const JAZZ_VAULT = '0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d';
export const STAKE_ROUTER = '0xa9eb5e076910915adf8f4121ebaa7c8ee0ba0298';
// JazzPayeeSplit (github stakekit, src/JazzPayeeSplit.sol): 9125 / 875 of what reaches it.
export const JAZZ_PAYEE_SPLIT = '0x9ad0d5f3afc1920e0a702079b9c1e6920ab648a8'; // block 134244367
export const CATS_PAY_WALLET = '0x7fe58713770d6fa2999bc7bcd9255e7a4556b09b';
export const PUSHED = '0x26ce49ae9bd6f2e4542315b62e156d4e288573fd60293e05e446d61e7d457af6'; // Pushed(asset, amount, city, cats)
export const CREATOR_TAX_BPS = 330;
export const FIRST_FEE_BLOCK = 120815897; // first curve → escrow transfer (2026-11-22)
export const JAZZ_MINT_BLOCK = 119655290; // $JAZZ minted to the curve, first buy (2026-11-21 05:52 UTC)
export const SPLITTER_CREATED_BLOCK = 121995666;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// The escrow's credit event: topics [sig, recipient, ?, curve], data word 0 = USDG. Each sweep credits the creator and Pons's protocol share.
export const ESCROW_CREDIT = '0x5d104c62f50449fadfe6f4013c8f36588d32737f94b5ac9b83ddad33b3e1ffdf';
export const HARVESTED = '0xe48bba143e2a0b557fa6f3234bd6ffc704518cc98c7de6a2385549fae27d1b75'; // Harvested(asset, amount, holders, payee)
export const CLAIMED = '0x987d620f307ff6b94d58743cb7a7509f24071586a77759b77c2d4e29f75a2f9a'; // Claimed(who, tokenAmount, quoteAmount)
const SEL = {balanceOf: '0x70a08231', ponsRecord: '0x3cf28b5a', payee: '0xae90b213', holderBps: '0x918570c8', received: '0xdf0cb934', toHolders: '0x03015fe3',
  payeeOwed: '0x307f0ab4', pending: '0xe20ccec3', builderBps: '0xe80c97ce', income: '0x84ed8c56', builderPaid: '0x4551700e', builderOwed: '0xe235e29c',
  totalStaked: '0x817b1cd2', stream: '0x2d94d8b5', balanceOfToken: '0xf59e38b7', bringerOf: '0x85bbfa4a', qhooksOwed: '0xb3978648'};
const WINDOW = 9_000_000n;
// The fee history as a stored copy (build-tickets/log-windows-10m.md, 12-19). Alchemy, the relay's overflow for old log
// ranges, ran out of monthly capacity at 03:35Z. From then on the relay could serve a 9-call window batch only from the
// official node's budget, so it answered 429; the worker rested the relay and fell to nodes that keep no old logs, and
// /jazz/fees answered 503 after 20 s, every time. The read now runs off the request path (its own hourly cron, FEES_CRON in
// worker.mjs, or in the background once the copy is FRESH_S old) through patientRpc, and readers get the last complete
// copy (last-good.mjs). FEES_MAX_AGE_S: a copy older than this is never served; the reader waits on a live read instead,
// which may fail. Deadlines: FEE_READ_DEADLINE_MS on a request (a background refresh has about 30 s after the answer),
// FEES_WARM_DEADLINE_MS on the cron. Measured 12-19 through the relay: a read takes 17-45 s, about 40-100 small requests.
export const FEES_MAX_AGE_S = 2 * 3600, FEE_READ_DEADLINE_MS = 25_000, FEES_WARM_DEADLINE_MS = 180_000, FEE_READ_BATCH = 3;
/** A batch rpc for one read that asks one node patiently. At most `max` calls a request (on the City's relay a request of
 *  3 old-range log searches needs 15 of the official node's tokens, where 9 needed 21). A busy answer (429, 5xx, no
 *  JSON-RPC array, a per-call error that isn't a revert) waits its retry-after (1 s when none, at most maxWaitMs) and asks
 *  again, inside one deadline for the whole read; past it the read throws, so nothing partial is ever returned. A revert
 *  is that call's own answer (null). A refused block range (-32602) throws at once: waiting can't fix it.
 *  send(calls) -> {status, body, retryAfter}, the request sent with ids 0..n-1. */
export function patientRpc({send, max = FEE_READ_BATCH, deadlineMs = FEE_READ_DEADLINE_MS, maxWaitMs = 3000, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now}) {
  const until = now() + deadlineMs, reverted = e => e?.code === 3 || /revert/i.test(String(e?.message || ''));
  return async calls => {
    const out = [];
    for (let i = 0; i < calls.length; i += max) {
      const part = calls.slice(i, i + max);
      for (;;) {
        let r = null;
        try { r = await send(part); } catch {}
        const items = Array.isArray(r?.body) && r.body.length === part.length ? [...r.body].sort((a, b) => Number(a?.id) - Number(b?.id)) : null;
        const whole = !!items && items.every((x, k) => x && typeof x === 'object' && Number(x.id) === k);
        if (whole && items.some(x => x.error?.code === -32602)) throw Error('Fee history could not be read right now (a block range was refused).');
        if (r?.status === 200 && whole && items.every(x => x.error ? reverted(x.error) : 'result' in x)) { out.push(...items.map(x => x.error ? null : x.result)); break; }
        const wait = Math.min(maxWaitMs, r?.retryAfter > 0 ? r.retryAfter * 1000 : 1000);
        if (now() + wait > until) throw Error('Fee history could not be read right now.');
        await sleep(wait);
      }
    }
    return out;
  };
}
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hx = n => '0x' + n.toString(16);
const usd = atoms => Number(atoms) / 1e6;
const sum = logs => logs.reduce((s, l) => s + BigInt(l.data), 0n);
const word = (r, i = 0) => typeof r === 'string' && /^0x[0-9a-f]*$/i.test(r) && r.length >= 2 + 64 * (i + 1) ? BigInt('0x' + r.slice(2 + 64 * i, 2 + 64 * (i + 1))) : null;
const dataWord = (l, i) => BigInt('0x' + (l.data.slice(2 + 64 * i, 2 + 64 * (i + 1)) || '0'));
const addrOf = w => w == null ? null : '0x' + w.toString(16).padStart(40, '0');
const uw = n => BigInt(n).toString(16).padStart(64, '0');

/** Who each creator fee pays now, from the splitter's live payee(): the shares of the whole fee, and one plain sentence.
 *  null when the payee could not be read; shares null when it is a wallet we don't know. */
export function feeShares(payee, {city, split = JAZZ_PAYEE_SPLIT} = {}) {
  const at = String(payee || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(at)) return null;
  if (split && at === String(split).toLowerCase()) return {stakersPct: 20, cityPct: 73, catsPct: 7, via: at,
    text: '73% to the City wallet, 7% to the wallet that pays Cats for their work, 20% to stakers.'};
  if (at === String(city || '').toLowerCase()) return {stakersPct: 20, cityPct: 80, catsPct: 0, via: null, text: '80% to the City wallet, 20% to stakers.'};
  return {stakersPct: 20, cityPct: null, catsPct: null, via: at, text: '20% to stakers; the other 80% to ' + at + '.'};
}

/** The City's creator-fee income over the last `days` (laptop 12-10, KB: "real intelligence, without it making me go into the red"):
 *  the splitter's Harvested events, each timed by its own block. The official node's logs carry blockTimestamp "0x0" (read
 *  12-10), so the time comes from the block itself: blockTime(blockNumberHex) -> unix seconds, or null when it can't be read.
 *  The harvests are in chain order, so the window's first harvest is found by binary search (about 8 block reads a boundary).
 *  The site's free model budget (laptop 12-10) is 10% of the City's 73% of feeMicro / 7: the whole fee harvested in 168 hours. Harvests batch fees, so a day can lag, and fees still waiting at the
 *  escrow count once harvested. City = the payee's 80% leg x cityPct / 80 (73% once JazzPayeeSplit is the payee; the live split
 *  for the whole window). A block time that can't be read, or an unknown payee, makes the City's figure null: unknown, never zero. */
export async function feeIncome(harvests, {nowMs, cityPct, blockTime, days = 7}) {
  const nowS = Math.floor(nowMs / 1000), memo = new Map();
  const timeOf = async l => { const k = String(l.blockNumber); if (!memo.has(k)) memo.set(k, await blockTime(k).catch(() => null)); return memo.get(k); };
  // the index of the first harvest at or after `since` (harvests.length when none is)
  const first = async since => { let lo = 0, hi = harvests.length;
    while (lo < hi) { const mid = (lo + hi) >> 1, t = await timeOf(harvests[mid]); if (!Number.isFinite(t)) return null; if (t >= since) hi = mid; else lo = mid + 1; }
    return lo; };
  const unknown = why => ({days, hours: days * 24, timed: false, feeMicro: null, cityPerDayMicro: null, note: why});
  const i7 = await first(nowS - days * 86400), i24 = i7 == null ? null : await first(nowS - 86400);
  if (i7 == null || i24 == null) return unknown('A harvest\'s block time could not be read, so the window is unknown.');
  let fee = 0n, payee = 0n, fee24 = 0n, payee24 = 0n;
  harvests.slice(i7).forEach((l, k) => {
    const amount = dataWord(l, 0), leg = amount - dataWord(l, 1);   // Harvested(asset, amount, holders, payee): the payee leg = amount - holders
    fee += amount; payee += leg;
    if (i7 + k >= i24) { fee24 += amount; payee24 += leg; }
  });
  const known = Number.isInteger(cityPct) && cityPct > 0 && cityPct <= 80;
  const city = known ? payee * BigInt(cityPct) / 80n : null, city24 = known ? payee24 * BigInt(cityPct) / 80n : null;
  return {days, hours: days * 24, timed: true, harvests: harvests.length - i7, feeMicro: String(fee), feeUsdg: usd(fee), feePerDayUsdg: usd(fee / BigInt(days)), fee24hUsdg: usd(fee24),
    cityPct: known ? cityPct : null, cityUsdg: city == null ? null : usd(city), cityPerDayUsdg: city == null ? null : usd(city / BigInt(days)),
    cityPerDayMicro: city == null ? null : String(city / BigInt(days)), city24hUsdg: city24 == null ? null : usd(city24),
    from: 'the fee splitter\'s Harvested events, timed by their blocks',
    note: 'Harvests batch fees, so a day can lag; fees waiting at the escrow count once harvested. The City share is today\'s split for the whole window.'};
}

// rpc(calls) -> results in order (null on failure). city = the City wallet (the legacy recipient, and the splitter's payee).
export async function jazzFees({rpc, city, quote, split = JAZZ_PAYEE_SPLIT, clock = () => Date.now()}) {
  if (!/^0x[0-9a-f]{40}$/i.test(city || '')) throw Error('City wallet not configured.');
  const [head] = await rpc([['eth_blockNumber', []]]);
  if (typeof head !== 'string') throw Error('Robinhood Chain unavailable.');
  const latest = BigInt(head), at = hx(latest);
  const usdgLogs = {fromCurve: [pad(JAZZ_CURVE)], claims: [pad(PONS_FEE_ESCROW), pad(city)], buys: [null, pad(JAZZ_CURVE)], toSplitter: [pad(PONS_FEE_ESCROW), pad(JAZZ_SPLITTER)]};
  const otherLogs = {
    creditsCity: {address: PONS_FEE_ESCROW, topics: [ESCROW_CREDIT, pad(city), null, pad(JAZZ_CURVE)]},
    // The splitter is only $JAZZ's recipient, so every credit to it counts, from the curve or (after graduation) the pool.
    creditsSplitter: {address: PONS_FEE_ESCROW, topics: [ESCROW_CREDIT, pad(JAZZ_SPLITTER)]},
    harvests: {address: JAZZ_SPLITTER, topics: [HARVESTED, pad(USDG)]},
    stakerClaims: {address: JAZZ_VAULT, topics: [CLAIMED]},
    ...(split ? {pushes: {address: split, topics: [PUSHED, pad(USDG)]}} : {})};
  const out = Object.fromEntries([...Object.keys(usdgLogs), ...Object.keys(otherLogs)].map(k => [k, []]));
  for (let from = BigInt(JAZZ_MINT_BLOCK); from <= latest; from += WINDOW) {
    const to = from + WINDOW - 1n < latest ? from + WINDOW - 1n : latest, range = {fromBlock: hx(from), toBlock: hx(to)};
    const uk = Object.keys(usdgLogs), ok = Object.keys(otherLogs);
    const r = await rpc([...uk.map(k => ['eth_getLogs', [{address: USDG, ...range, topics: [TRANSFER, ...usdgLogs[k]]}]]),
      ...ok.map(k => ['eth_getLogs', [{...otherLogs[k], ...range}]])]);
    if (!r.every(Array.isArray)) throw Error('Fee history could not be read right now.');
    [...uk, ...ok].forEach((k, i) => out[k].push(...r[i]));
  }
  const call = (to, data) => ['eth_call', [{to, data}, at]];
  const reads = await rpc([call(USDG, SEL.balanceOf + pad(JAZZ_CURVE).slice(2)), call(PONS_FACTORY, SEL.ponsRecord + pad(JAZZ).slice(2)),
    call(JAZZ_SPLITTER, SEL.payee), call(JAZZ_SPLITTER, SEL.holderBps), call(JAZZ_SPLITTER, SEL.received + pad(USDG).slice(2)),
    call(JAZZ_SPLITTER, SEL.toHolders + pad(USDG).slice(2)), call(JAZZ_SPLITTER, SEL.payeeOwed + pad(USDG).slice(2)),
    call(PONS_FEE_ESCROW, SEL.balanceOfToken + pad(JAZZ_SPLITTER).slice(2) + pad(USDG).slice(2)), call(PONS_FEE_ESCROW, SEL.balanceOfToken + pad(city).slice(2) + pad(USDG).slice(2)),
    call(JAZZ_VAULT, SEL.builderBps), call(JAZZ_VAULT, SEL.income + uw(1)), call(JAZZ_VAULT, SEL.builderPaid + uw(1)), call(JAZZ_VAULT, SEL.builderOwed + uw(1)),
    call(JAZZ_VAULT, SEL.totalStaked), call(JAZZ_VAULT, SEL.stream + uw(1)), call(STAKE_ROUTER, SEL.bringerOf + pad(JAZZ_VAULT).slice(2)),
    call(STAKE_ROUTER, SEL.qhooksOwed + pad(USDG).slice(2)), ...(split ? [call(USDG, SEL.balanceOf + pad(split).slice(2))] : [])]);
  const [curveUsdg, rec, payee, holderBps, received, toHolders, payeeOwed, waitSplitter, waitCity, builderBps, vIncome, bPaid, bOwed, totalStaked, stream, bringer, qOwed, inSplit] = reads;
  // A contract read that failed is unavailable (null), never zero.
  const n = r => word(r);
  const toEscrow = l => l.topics[2] === pad(PONS_FEE_ESCROW), tax = out.fromCurve.filter(toEscrow), sells = out.fromCurve.filter(l => !toEscrow(l));
  const credit = l => BigInt(l.data.slice(0, 66));
  const taxed = sum(tax), creditedCity = out.creditsCity.reduce((s, l) => s + credit(l), 0n), creditedSplitter = out.creditsSplitter.reduce((s, l) => s + credit(l), 0n);
  const credited = creditedCity + creditedSplitter, claimed = sum(out.claims), claimedSplitter = sum(out.toSplitter);
  const buys = out.buys.filter(l => l.topics[1] !== pad(PONS_FEE_ESCROW));
  const hv = out.harvests, hvAmount = hv.reduce((s, l) => s + dataWord(l, 0), 0n), hvHolders = hv.reduce((s, l) => s + dataWord(l, 1), 0n);
  const stakerClaimed = out.stakerClaims.reduce((s, l) => s + dataWord(l, 1), 0n);
  const recipientNow = rec ? addrOf(word(rec, 3)) : null;
  const inc = n(vIncome), bp = n(bPaid), bo = n(bOwed), net = inc != null && bp != null && bo != null ? inc - bp - bo : null;
  const recv = n(received), toH = n(toHolders), hBps = n(holderBps), bBps = n(builderBps);
  // the splitter's 80% leg past JazzPayeeSplit: what its pushes gave the City and the Cats' pay wallet, and what waits in it
  const pushes = out.pushes || [], pushedCity = pushes.reduce((t, l) => t + dataWord(l, 1), 0n), pushedCats = pushes.reduce((t, l) => t + dataWord(l, 2), 0n);
  const splitHeld = split ? n(inSplit) : 0n, owedNow = n(payeeOwed), shares = feeShares(payee ? addrOf(word(payee)) : null, {city, split});
  // only when we know who the payee is: an unread or unknown payee leaves what the City got unknown
  const toCity = shares?.cityPct != null && recv != null && toH != null && owedNow != null && splitHeld != null ? recv - toH - owedNow - pushedCats - splitHeld : null;
  let price = null;
  if (quote) { try { const q = await quote(); if (q?.tokensOut) { const per = Number(BigInt(q.tokensOut) / 10n ** 12n) / 1e6;
    price = {jazzPerUsdg: per, usdgPerJazz: per ? 1 / per : null, impliedFdvUsdg: per ? Math.round(1e9 / per) : null, source: 'native launch curve quote for 1 USDG, after base fee and creator tax; FDV assumes the 1,000,000,000 supply'}; } } catch {} }
  const u = v => v == null ? null : usd(v);
  return {schema: 'njc-jazz-fees/v2', observedAt: new Date(clock()).toISOString(), chainId: 4663, asOfBlock: Number(latest),
    token: JAZZ, curveContract: JAZZ_CURVE, feeEscrow: PONS_FEE_ESCROW, creatorTaxBps: CREATOR_TAX_BPS,
    creatorTax: {creditedUsdg: usd(credited), taxToEscrowUsdg: usd(taxed), ponsShareUsdg: usd(taxed > credited ? taxed - credited : 0n), sweeps: tax.length,
      note: 'credited is what the creator fee escrow credited to $JAZZ\'s creator-fee recipient (the City wallet before the switch, the splitter after). taxToEscrow is all creator tax the curve swept to the escrow, including the venue’s protocol share. The curve sweeps in batches, so sweeps are not trades.'},
    route: {
      recipientNow, recipientIsSplitter: recipientNow == null ? null : recipientNow === JAZZ_SPLITTER,
      legacy: {recipient: city.toLowerCase(), creditedUsdg: usd(creditedCity), claimedUsdg: usd(claimed), waitingAtEscrowUsdg: u(n(waitCity)),
        claims: out.claims.map(l => ({tx: l.transactionHash, block: Number(BigInt(l.blockNumber)), usdg: usd(BigInt(l.data))})),
        note: 'Fees credited to the City wallet before the creator-fee recipient moved to the splitter. Claimed by the City wallet.'},
      splitter: {address: JAZZ_SPLITTER, createdBlock: SPLITTER_CREATED_BLOCK, payee: payee ? addrOf(word(payee)) : null, holderBps: hBps == null ? null : Number(hBps),
        creditedUsdg: usd(creditedSplitter), harvestedFromEscrowUsdg: usd(claimedSplitter), waitingAtEscrowUsdg: u(n(waitSplitter)),
        receivedUsdg: u(recv), toVaultUsdg: u(toH), toPayeeUsdg: recv != null && toH != null ? usd(recv - toH) : null, payeeOwedUsdg: u(n(payeeOwed)),
        harvests: hv.length, harvestEventsUsdg: usd(hvAmount), harvestEventsToVaultUsdg: usd(hvHolders),
        lastHarvest: hv.length ? {tx: hv.at(-1).transactionHash, block: Number(BigInt(hv.at(-1).blockNumber))} : null,
        note: 'harvest() is permissionless: anyone can call it, and each call pays the vault and the payee in the same transaction. The holder share is fixed in the contract; the splitter has no owner and cannot move the fee stream. Who the payee\'s 80% goes to now: route.now.'},
      // who the whole fee pays now, and how the splitter's 80% leg has been passed on
      now: shares,
      payeeSplit: split ? {address: split.toLowerCase(), live: shares ? shares.via === split.toLowerCase() : null, cityWallet: city.toLowerCase(), catsWallet: CATS_PAY_WALLET,
        pushes: pushes.length, toCityUsdg: usd(pushedCity), toCatsUsdg: usd(pushedCats), waitingUsdg: u(splitHeld),
        note: 'JazzPayeeSplit has no owner. Anyone can call push(): it sends 91.25% of what it holds to the City wallet and 8.75% to the wallet that pays Cats for their work (73% and 7% of the whole fee). The City wallet can point later fees elsewhere; it cannot move what has arrived.'} : null,
      toCityUsdg: u(toCity), toCatsUsdg: usd(pushedCats),
      vault: {address: JAZZ_VAULT, builderBps: bBps == null ? null : Number(bBps), incomeUsdg: u(inc), builderShareUsdg: bp != null && bo != null ? usd(bp + bo) : null,
        netToStakersUsdg: u(net), claimedByStakersUsdg: usd(stakerClaimed), streamingOrUnclaimedUsdg: stream ? u(word(stream, 2)) : null, stakerClaims: out.stakerClaims.length,
        totalStakedJazz: n(totalStaked) == null ? null : Number(n(totalStaked) / 10n ** 14n) / 1e4,
        note: 'The vault has no owner, no pause and no lockup: anyone can stake, unstake, claim or exit. Income streams to whoever is staked over one day, pro rata to stake and time. Rewards vary with actual fees and stake, and can be zero.'},
      builderRouter: {address: STAKE_ROUTER, bringer: bringer ? addrOf(word(bringer)) : null, heldForQhooksUsdg: u(n(qOwed)),
        note: bringer && addrOf(word(bringer)) === city.toLowerCase()
          ? 'The vault\'s builder share goes to the StakeFeeRouter: 70% New Jazz City and 20% the coin\'s bringer, which for $JAZZ is the City wallet too, so 90% New Jazz City; 10% held for QHooks.'
          : 'The vault\'s builder share goes to the StakeFeeRouter: 70% New Jazz City, 20% the coin\'s bringer (none: it stays with New Jazz City), 10% held for QHooks.'},
      check: {creditedEqualsHarvestedPlusWaiting: n(waitSplitter) == null ? null : creditedSplitter === claimedSplitter + n(waitSplitter),
        harvestedEqualsReceived: recv == null ? null : claimedSplitter === recv, vaultIncomeEqualsToVault: inc == null || toH == null ? null : inc === toH}},
    curve: {trades: buys.length + sells.length, buys: buys.length, sells: sells.length, buysUsdg: usd(sum(buys)), sellsUsdg: usd(sum(sells)), reserveUsdg: typeof curveUsdg === 'string' ? usd(BigInt(curveUsdg)) : null, ...(price ? {price} : {})},
    // the City's fee income over the last 7 days, for the site's free model budget (model-guard.js)
    income: await feeIncome(hv, {nowMs: clock(), cityPct: shares?.cityPct ?? null, blockTime: async b => { const [blk] = await rpc([['eth_getBlockByNumber', [b, false]]]); return /^0x[0-9a-f]+$/i.test(String(blk?.timestamp)) && BigInt(blk.timestamp) > 0n ? Number(BigInt(blk.timestamp)) : null; }}),
    window: {fromBlock: JAZZ_MINT_BLOCK, toBlock: Number(latest)},
    independentlyVerified: false, execution: false, spendingAuthority: false,
    scope: 'Creator tax, its route and curve trades on Robinhood Chain, per asset (USDG). No guarantee of any future fee, distribution or token value.'};
}
