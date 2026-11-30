// Morpho Blue reads are pinned to one Robinhood Chain block. Plans contain only unsigned calldata.
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';
import {encodeAggregate3, decodeAggregate3} from './title-refresh.mjs';
import {wrapForCat} from './cat-trade.mjs';
import {BLOCKLIST, listed} from './blocklist.mjs';
import {fakeToken} from './fake-tokens.mjs';
import {scrubUntrusted} from './checkup.mjs';

export const MORPHO = '0x9d53d5e3bd5e8d4cbfa6db1ca238aea02e651010';
const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
const ZERO = '0x' + '0'.repeat(40);
const USDG = BLOCKLIST.realUSDG;
const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
const ORACLE_FACTORY = '0xb7c16f6f8cf531447bf27ca7220f981e79c9cdf2';
const USD_FEEDS = ['0x78f3556b67e17df817d51ef5a990cdaf09e8d3a9', '0x61b7e5650328764b076a108eff5fa7282a1b9ad2'];
const TOKEN_WARNING = 'Anyone can create a market or copy a token symbol. Verify both full addresses and the oracle. Official USDG on Robinhood Chain is ' + USDG + '.';
const ADDRESS = /^0x[0-9a-f]{40}$/i, ID = /^0x[0-9a-f]{64}$/i;
const WAD = 10n ** 18n, PRICE_SCALE = 10n ** 36n;
const PARAMS = '(address,address,address,address,uint256)';
const STATE = '(uint128,uint128,uint128,uint128,uint128,uint128)';
const hash = s => '0x' + bytesToHex(keccak_256(s));
const selector = s => hash(s).slice(0, 10);
const CREATE = hash('CreateMarket(bytes32,' + PARAMS + ')');
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addressWord = a => a.slice(2).toLowerCase().padStart(64, '0');
const hex = n => '0x' + n.toString(16);
const words = (data, n) => typeof data === 'string' && data.length === n * 64 && /^[0-9a-f]+$/i.test(data)
  ? Array.from({length: n}, (_, i) => data.slice(i * 64, (i + 1) * 64)) : null;
const ints = (data, n) => words(data, n)?.map(w => BigInt('0x' + w));
const up = (n, d) => (n + d - 1n) / d;
const quantity = (n, d) => {
  const s = n.toString().padStart(d + 1, '0');
  return d ? s.slice(0, -d) + ('.' + s.slice(-d)).replace(/\.?0+$/, '') : s;
};
const amountOf = (s, d) => {
  if (typeof s !== 'string' || !/^\d{1,39}(\.\d{1,36})?$/.test(s)) throw Error('Give the amount as a positive decimal string in token units.');
  const [whole, fraction = ''] = s.split('.');
  if (fraction.length > d) throw Error('This token does not support that many decimal places.');
  const n = BigInt(whole + fraction.padEnd(d, '0'));
  if (n <= 0n || n >= 2n ** 128n) throw Error('Enter a positive amount within the market’s supported range.');
  return n;
};
const call = (to, data, block) => ['eth_call', [{to, data}, block]];
const chunks = (a, n) => Array.from({length: Math.ceil(a.length / n)}, (_, i) => a.slice(i*n, (i+1)*n));
async function batch(rpc, block, calls, optional = false) {
  if (!calls.length) return [];
  const groups = chunks(calls, 60);
  const load = async group => {
    if (group.length === 1) {
      const [[to, data]] = group;
      try {
        const [result] = await rpc([['eth_call', [{to, data, gas: '0x30d40'}, block]]]);
        return [result?.slice(2) || null];
      } catch { return [null]; }
    }
    const middle = Math.ceil(group.length / 2);
    return [...await batch(rpc, block, group.slice(0, middle), true), ...await batch(rpc, block, group.slice(middle), true)];
  };
  const requests = groups.map(g => call(MULTICALL, encodeAggregate3(g), block));
  let results;
  try { results = await rpc(requests); } catch (e) {
    if (!optional) throw e;
    if (!/out of gas|gas (exceeds|limit|required)/i.test(e.message || '')) return calls.map(() => null);
    results = [];
  }
  const out = [];
  for (const [i, g] of groups.entries()) {
    const result = results[i];
    let rows;
    try { rows = result && result !== '0x' ? decodeAggregate3(result) : null; } catch { rows = null; }
    if (rows?.length === g.length) out.push(...rows.map(r => r.ok ? r.data : null));
    else if (optional) out.push(...await load(g));
    else throw Error('The chain returned an incomplete market read. Try again shortly.');
  }
  return out;
}

function params(id, data) {
  const w = words(data, 5);
  if (!w || hash(hexToBytes(data)) !== id) throw Error('The market parameters could not be verified on chain.');
  const [loan, collateral, oracle, irm] = w.slice(0, 4).map(w => '0x' + w.slice(24));
  return {id, data, loan, collateral, oracle, irm, lltv: BigInt('0x' + w[4])};
}
async function discover(rpc, block, cache) {
  const head = Number(block);
  let previous = cache?.value;
  if (previous) {
    const [anchor] = previous.height <= head ? await rpc([['eth_getBlockByNumber', [hex(previous.height), false]]]) : [];
    if (anchor?.hash !== previous.hash) previous = null;
  }
  const markets = new Map(previous?.markets.map(p => [p.id, p]));
  const calls = [];
  for (let start = previous ? previous.height + 1 : 0; start <= head; start += 9_000_000) {
    calls.push(['eth_getLogs', [{address: MORPHO, fromBlock: hex(start), toBlock: hex(Math.min(head, start + 8_999_999)), topics: [CREATE]}]]);
  }
  const result = calls.length ? await rpc(calls) : [];
  if (!calls.every((_, i) => Array.isArray(result[i]))) throw Error('Market discovery was incomplete. Try again shortly.');
  for (const log of result.flat()) {
    if (log.address?.toLowerCase() !== MORPHO || log.topics?.[0] !== CREATE || !ID.test(log.topics?.[1]) || log.removed) throw Error('An unexpected market event was returned. Try again shortly.');
    const p = params(log.topics[1].toLowerCase(), log.data.slice(2));
    markets.set(p.id, p);
  }
  return [...markets.values()].sort((a, b) => a.id.localeCompare(b.id));
}
async function snapshot(rpc) {
  const [block] = await rpc([['eth_blockNumber', []]]);
  if (!/^0x[0-9a-f]+$/i.test(block) || !Number.isSafeInteger(Number(block))) throw Error('Robinhood Chain is unavailable. Try again shortly.');
  const [b] = await rpc([['eth_getBlockByNumber', [block, false]]]);
  if (!b?.hash || !/^0x[0-9a-f]+$/i.test(b.timestamp)) throw Error('The market block could not be verified. Try again shortly.');
  return {block, atBlock: {blockHash: b.hash, requireCanonical: true}, blockNumber: Number(block), blockHash: b.hash, time: BigInt(b.timestamp), asOf: new Date(Number(b.timestamp) * 1000).toISOString()};
}
async function verifySnapshot(rpc, snap) {
  const [block] = await rpc([['eth_getBlockByNumber', [snap.block, false]]]);
  if (block?.hash !== snap.blockHash) throw Error('The chain changed during the market read. Try again shortly.');
}
function tokenText(raw) {
  if (!raw) return null;
  const hex = raw.length === 64 ? raw.replace(/(?:00)+$/, '') : raw.slice(128, 128 + 2 * Number('0x' + raw.slice(64, 128)));
  if (!hex || hex.length > 512 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  return new TextDecoder().decode(hexToBytes(hex));
}
async function metadata(rpc, block, markets) {
  const tokens = [...new Set(markets.flatMap(p => [p.loan, p.collateral]))].filter(a => a !== ZERO);
  const [rows, names] = await Promise.all([
    batch(rpc, block, tokens.flatMap(a => [[a, selector('symbol()')], [a, selector('decimals()')]]), true),
    batch(rpc, block, tokens.map(a => [a, selector('name()')]), true)
  ]);
  return new Map(tokens.map((address, i) => {
    const symbol = tokenText(rows[2*i]), name = tokenText(names[i]), d = ints(rows[2*i+1], 1)?.[0];
    const fake = fakeToken(address, 'robinhood', {symbol, name});
    return [address, {address, symbol: !fake && /^[A-Za-z0-9$._ +/-]{1,24}$/.test(symbol || '') && !scrubUntrusted(symbol).withheld ? symbol : null,
      decimals: d != null && d <= 36n ? Number(d) : null, ...(fake ? {fake: true, warning: fake.why} : {})}];
  }));
}
const compounded = (rate, t) => {
  const x = rate * t, y = x*x / (2n*WAD);
  return x + y + y*x / (3n*WAD);
};
function accrue(raw, rate, time) {
  let [supply, supplyShares, borrow, borrowShares, updated, fee] = raw;
  const interest = borrow * compounded(rate, time > updated ? time - updated : 0n) / WAD;
  supply += interest;
  borrow += interest;
  const feeAssets = interest * fee / WAD;
  supplyShares += feeAssets * (supplyShares + 1_000_000n) / (supply - feeAssets + 1n);
  return {supply, supplyShares, borrow, borrowShares, fee};
}
async function marketReads(rpc, snap, markets, wallet, activeOnly = false) {
  const pos = selector('position(bytes32,address)');
  const positions = wallet ? await batch(rpc, snap.atBlock, markets.map(p => [MORPHO, pos + p.id.slice(2) + addressWord(wallet)])) : [];
  const withPositions = markets.map((p, i) => {
    const position = wallet ? ints(positions[i], 3) : null;
    if (wallet && !position) throw Error('A wallet position could not be verified. Try again shortly.');
    return {p, position};
  }).filter(x => !activeOnly || x.position.some(n => n > 0n));
  const marketSelector = selector('market(bytes32)');
  const rows = await batch(rpc, snap.atBlock, withPositions.map(({p}) => [MORPHO, marketSelector + p.id.slice(2)]));
  const rateSig = selector('borrowRateView(' + PARAMS + ',' + STATE + ')');
  const states = withPositions.map(({p, position}, i) => {
    const raw = rows[i], state = ints(raw, 6);
    if (!state || !state[4]) throw Error('A market could not be verified. Try again shortly.');
    return {p, raw, state, position};
  });
  const rateCalls = states.filter(x => x.p.irm !== ZERO).map(x => [x.p.irm, rateSig + x.p.data + x.raw]);
  // A price used for health must see the same caller as a Morpho borrow or withdrawal.
  // The catalog only needs the oracle address; ask for a price when reading a wallet.
  const oracles = wallet ? [...new Set(states.map(x => x.p.oracle))].filter(a => a !== ZERO) : [];
  const priceCalls = oracles.map(to => ['eth_call', [{from: MORPHO, to, data: selector('price()'), gas: '0x7a120'}, snap.atBlock]]);
  const [rates, prices] = await Promise.all([batch(rpc, snap.atBlock, rateCalls, true),
    priceCalls.length ? rpc(priceCalls).catch(() => []) : []]);
  const priceOf = new Map(oracles.map((a, i) => [a, ints(prices[i]?.slice(2), 1)?.[0] ?? null]));
  let r = 0;
  return states.map(x => {
    const rate = x.p.irm === ZERO ? 0n : ints(rates[r++], 1)?.[0] ?? null;
    const price = priceOf.get(x.p.oracle) ?? null;
    return {...x, rate, price, accrued: rate == null ? null : accrue(x.state, rate, snap.time)};
  });
}
const token = (map, address) => map.get(address) || {address, symbol: null, decimals: null};
const label = tok => tok.symbol || tok.address;
const units = (n, tok) => n == null ? null : {raw: String(n), amount: tok.decimals == null ? null : quantity(n, tok.decimals), token: label(tok)};
const pct = n => quantity(n * 100n, 18);
// Factory provenance identifies the adapter implementation only. Its deployer chooses the feeds.
async function oracleProvenance(rpc, snap, markets) {
  const addresses = [...new Set(markets.map(p => p.oracle))].filter(a => a !== ZERO);
  const rows = await batch(rpc, snap.atBlock, addresses.map(a =>
    [ORACLE_FACTORY, selector('isMorphoChainlinkOracleV2(address)') + addressWord(a)]), true);
  return new Map(addresses.map((a, i) => [a, ints(rows[i], 1)?.[0] === 1n ? 'factory-verified' :
    ints(rows[i], 1)?.[0] === 0n ? 'unrecognized' : 'verification unavailable']));
}
export function catalogStatus(state, oracleStatus) {
  if (state[0] === 0n) return 'empty';
  if (state[0] <= state[2]) return 'no available liquidity';
  if (oracleStatus !== 'factory-verified') return 'oracle needs review';
  return 'active';
}
export function meetsLiquidityMinimum(available, eth = null, usdg = null) {
  return eth && usdg ? available * eth >= 100n * WAD * usdg : available >= 100_000_000n;
}
async function liquidityAudit(rpc, snap, markets, states, oracles) {
  const roundSig = selector('latestRoundData()');
  const calls = USD_FEEDS.flatMap(a => [[a, roundSig], [a, selector('decimals()')]]);
  const rows = await batch(rpc, snap.atBlock, calls, true);
  const price = i => {
    const r = ints(rows[i], 5), d = ints(rows[i+1], 1)?.[0];
    if (!r || d == null || d > 36n || r[1] === 0n || r[1] >= 2n ** 255n || r[3] === 0n ||
      r[3] > snap.time || snap.time - r[3] > 86400n) return null;
    return r[1] * 10n ** (36n - d);
  };
  const eth = price(0), usdg = price(2);
  const counts = {withSupply: 0, atLeast100Usdg: 0, atLeast100UsdgDirect: 0, atLeast100UsdgWrappedEth: 0,
    positiveLiquidityUnpriced: 0, knownOracle: 0, oracleVerificationUnavailable: 0};
  const liquidity = new Map();
  for (const [i, p] of markets.entries()) {
    const [supplied, , borrowed] = states[i], status = oracles.get(p.oracle);
    if (supplied > 0n) counts.withSupply++;
    if (status === 'factory-verified') counts.knownOracle++;
    if (status === 'verification unavailable') counts.oracleVerificationUnavailable++;
    if (supplied <= borrowed) {
      liquidity.set(p.id, 'none');
      continue;
    }
    const available = supplied - borrowed;
    if (p.loan === USDG) {
      const qualifies = meetsLiquidityMinimum(available);
      liquidity.set(p.id, qualifies ? 'at least 100 USDG equivalent' : 'below 100 USDG equivalent');
      if (qualifies) { counts.atLeast100Usdg++; counts.atLeast100UsdgDirect++; }
    } else if (p.loan === WETH && eth && usdg) {
      const qualifies = meetsLiquidityMinimum(available, eth, usdg);
      liquidity.set(p.id, qualifies ? 'at least 100 USDG equivalent' : 'below 100 USDG equivalent');
      if (qualifies) { counts.atLeast100Usdg++; counts.atLeast100UsdgWrappedEth++; }
    } else {
      liquidity.set(p.id, 'unpriced');
      counts.positiveLiquidityUnpriced++;
    }
  }
  return {liquidity, audit: {...counts, basis: 'Available liquidity is supplied minus borrowed. The threshold counts official USDG and values WETH with fresh Chainlink ETH/USD and USDG/USD feeds. Other assets with available liquidity are unpriced. Known oracle means registered by the official Morpho factory and does not verify its configured price feeds.'}};
}
function describe(m, meta, oracleStatus = 'not checked', liquidityBand = null) {
  const {p, state, accrued, rate, price} = m;
  const loan = token(meta, p.loan), collateral = token(meta, p.collateral);
  const borrowApr = rate == null ? null : rate * 31_536_000n;
  const supplyApr = borrowApr == null ? null : accrued.supply === 0n ? 0n : borrowApr * accrued.borrow * (WAD - accrued.fee) / (accrued.supply * WAD);
  const liquidity = accrued && accrued.supply >= accrued.borrow ? accrued.supply - accrued.borrow : null;
  const status = catalogStatus(state, oracleStatus);
  const tags = [
    ...(status === 'empty' ? ['empty'] : status === 'no available liquidity' ? ['no available liquidity'] : []),
    ...(liquidityBand === 'unpriced' ? ["unpriced: we can't value this loan token"] :
      liquidityBand === 'below 100 USDG equivalent' ? ['below 100 USDG equivalent available'] : []),
    ...(oracleStatus === 'unrecognized' ? ['oracle not from the official factory: check it yourself'] :
      oracleStatus === 'no oracle' ? ['no oracle'] : oracleStatus === 'verification unavailable' ? ['oracle verification unavailable: check it yourself'] : [])
  ];
  const annual = status === 'empty' ? 'No tokens are supplied to this market.' :
    status === 'no available liquidity' ? 'The market has no available liquidity.' :
    status === 'oracle needs review' ? 'Verify the oracle and its configured feeds before using this market.' :
    liquidityBand === 'unpriced' ? 'The available liquidity could not be valued in USDG.' :
    liquidityBand === 'below 100 USDG equivalent' ? 'This market has less than 100 USDG equivalent available.' : supplyApr == null ? 'The current lending rate is unavailable.' : `Lending ${label(loan)} has an annualized estimate of ${pct(supplyApr)}% from the on-chain accrual quote.`;
  return {marketId: p.id, status, tags, oracleStatus, ...(liquidityBand ? {liquidityBand} : {}), loan, collateral, oracle: p.oracle, interestRateModel: p.irm, maxLoanToValuePercent: pct(p.lltv),
    totals: {supplied: units(accrued?.supply, loan), borrowed: units(accrued?.borrow, loan), available: units(liquidity, loan),
      storedSupplied: units(state[0], loan), storedBorrowed: units(state[2], loan)},
    rates: {supplyAprPercent: supplyApr == null ? null : pct(supplyApr), borrowAprPercent: borrowApr == null ? null : pct(borrowApr),
      basis: 'Annualized from the on-chain accrual quote. An adaptive model can quote an average since the last update.'},
    ...(m.position ? {oraclePriceRaw: price == null ? null : String(price)} : {}), note: annual + ` The market’s liquidation limit is ${pct(p.lltv)}% of collateral value. Rates change. Not advice.`};
}
function risk(debt, collateral, p, price, loan, token) {
  const max = price == null ? null : (collateral * price / PRICE_SCALE) * p.lltv / WAD;
  if (debt === 0n) return {status: 'no debt', healthFactor: null, liquidationPrice: null, note: 'No debt means no liquidation price.'};
  const threshold = collateral && p.lltv ? up(up(debt * WAD, p.lltv) * PRICE_SCALE, collateral) : null;
  const scale = loan.decimals == null || token.decimals == null ? null : 36 + loan.decimals - token.decimals;
  const liquidationPrice = threshold == null || scale == null ? null : quantity(threshold, scale);
  const healthFactor = max == null ? null : quantity(max * WAD / debt, 18);
  const status = max == null ? 'unavailable' : max < debt ? 'liquidatable' : max === debt ? 'at liquidation threshold' : 'healthy at this price';
  return {status, healthFactor, liquidationPrice, liquidationPriceUnits: `${label(loan)} per ${label(token)}`,
    note: liquidationPrice == null ? 'Liquidation price is unavailable.' :
      `This position is ${status}. Below about ${liquidationPrice} ${label(loan)} per ${label(token)}, this debt can be liquidated. Interest changes that price.`};
}
function position(m, market) {
  const [supplyShares, borrowShares, collateral] = m.position;
  const a = m.accrued;
  const supplied = supplyShares === 0n ? 0n : a ? supplyShares * (a.supply + 1n) / (a.supplyShares + 1_000_000n) : null;
  const debt = borrowShares === 0n ? 0n : a ? up(borrowShares * (a.borrow + 1n), a.borrowShares + 1_000_000n) : null;
  return {supplied: units(supplied, market.loan), debt: units(debt, market.loan), collateral: units(collateral, market.collateral),
    health: debt == null ? {status: 'unavailable', note: 'The accrued debt could not be verified. Try again shortly.'} : risk(debt, collateral, m.p, m.price, market.loan, market.collateral)};
}
function selectFilter(value) {
  if (value == null) return () => true;
  if (typeof value !== 'string' || !/^[A-Za-z0-9$._ +/-]{1,42}$/.test(value.trim())) throw Error('Filter by a token symbol or a full token address.');
  const key = value.trim().toLowerCase();
  if (ADDRESS.test(key) || key === 'usdg') return t => t.address === (key === 'usdg' ? USDG : key);
  return t => t.fake || t.address === ZERO ? false : t.symbol == null ? null : t.symbol.toLowerCase() === key;
}
const stamp = ({blockNumber, blockHash, asOf}) => ({network: 'Robinhood Chain', marketContract: MORPHO, blockNumber, blockHash, asOf});
export async function readMorpho(args, rpc, wallet = null, catalogCache = null) {
  const loanFilter = selectFilter(args.asset), collateralFilter = selectFilter(args.collateral);
  const snap = await snapshot(rpc);
  const all = await discover(rpc, snap.block, catalogCache);
  await verifySnapshot(rpc, snap);
  if (catalogCache && (!catalogCache.value || catalogCache.value.height <= snap.blockNumber)) {
    catalogCache.value = {height: snap.blockNumber, hash: snap.blockHash, markets: all};
  }
  const [meta, oracles, rawStates] = await Promise.all([metadata(rpc, snap.atBlock, all),
    oracleProvenance(rpc, snap, all),
    wallet ? [] : batch(rpc, snap.atBlock, all.map(p => [MORPHO, selector('market(bytes32)') + p.id.slice(2)]))]);
  const states = rawStates.map(r => ints(r, 6));
  if (!wallet && states.some(r => !r || !r[4])) throw Error('A market could not be verified. Try again shortly.');
  const {audit, liquidity} = wallet ? {} : await liquidityAudit(rpc, snap, all, states, oracles);
  const availableMarkets = wallet || args.all === true ? all : all.filter((p, i) =>
    catalogStatus(states[i], oracles.get(p.oracle)) === 'active' && liquidity.get(p.id) === 'at least 100 USDG equivalent'
    && !token(meta, p.loan).fake && !token(meta, p.collateral).fake);
  let unresolvedMatches = 0;
  const matches = availableMarkets.filter(p => {
    const checks = [loanFilter(token(meta, p.loan)), collateralFilter(token(meta, p.collateral))];
    if (checks.includes(false)) return false;
    if (checks.includes(null)) { unresolvedMatches++; return false; }
    return true;
  });
  const offset = args.offset ?? 0, limit = args.limit ?? matches.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || (args.limit != null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100))) {
    throw Error('Choose a non-negative page offset and a page size from 1 to 100.');
  }
  const markets = matches.slice(offset, offset + limit);
  const reads = await marketReads(rpc, snap, markets, wallet, !!wallet);
  const result = reads.map(m => {
    const market = describe(m, meta, m.p.oracle === ZERO ? 'no oracle' : oracles.get(m.p.oracle), liquidity?.get(m.p.id));
    return wallet ? {...market, position: position(m, market)} : market;
  });
  await verifySnapshot(rpc, snap);
  return {...stamp(snap), discoveredMarkets: all.length, caution: TOKEN_WARNING,
    ...(wallet ? {wallet, positions: result, note: result.length ? 'These are the positions in this wallet.' : 'This wallet has no open Morpho position.'} :
      {matchingMarkets: matches.length, unresolvedMatches, offset, audit, view: args.all === true ? 'all markets' : 'active markets with at least 100 USDG equivalent available and a factory-verified oracle',
        ...(unresolvedMatches ? {filterNote: 'Some token symbols could not be verified. Try again shortly or filter by a full address.'} : {}),
        nextOffset: offset + limit < matches.length ? offset + limit : null,
        unlabeledTokens: [...meta.values()].filter(t => !t.fake && !t.symbol).length, markets: result})};
}

const transaction = (from, to, data, purpose) => ({chainId: 4663, from, to, data, value: '0', purpose});
export async function morphoPlan(args, rpc, {wallet, holder, credit}) {
  const {action, marketId} = args;
  if (!['supply', 'withdraw', 'borrow', 'repay', 'post-collateral', 'withdraw-collateral'].includes(action)) throw Error('Choose supply, withdraw, borrow, repay, post collateral or withdraw collateral.');
  if (!ID.test(marketId || '')) throw Error('Choose the full market ID from the market list.');
  const snap = await snapshot(rpc);
  const id = marketId.toLowerCase();
  const [raw] = await rpc([call(MORPHO, selector('idToMarketParams(bytes32)') + id.slice(2), snap.atBlock)]);
  const p = params(id, raw?.slice(2));
  const [meta, [m]] = await Promise.all([metadata(rpc, snap.atBlock, [p]), marketReads(rpc, snap, [p], wallet)]);
  const oracles = await oracleProvenance(rpc, snap, [p]);
  const market = describe(m, meta, p.oracle === ZERO ? 'no oracle' : oracles.get(p.oracle)), {loan, collateral} = market;
  if (market.status === 'empty') throw Error('This market is empty. Choose a funded market.');
  const collateralAction = action === 'post-collateral' || action === 'withdraw-collateral';
  const input = collateralAction ? collateral : loan;
  if (input.decimals == null || (action === 'borrow' && collateral.decimals == null) || !m.accrued) throw Error('The token units or live interest could not be verified. Try again shortly.');
  const blocked = [loan.address, collateral.address, p.oracle, p.irm].find(a => listed(a));
  if (blocked) throw Error(`The market uses a blocklisted address ${blocked}. Choose another market.`);
  const fake = [loan, collateral].find(t => t.fake);
  if (fake) throw Error(`This market uses a fake token at ${fake.address}. ${fake.warning}`);
  const before = position(m, market);
  const allDebt = action === 'repay' && args.amount === 'all';
  const allSupply = action === 'withdraw' && args.amount === 'all';
  const amount = allDebt ? BigInt(before.debt.raw) : allSupply ? BigInt(before.supplied.raw) : amountOf(args.amount, input.decimals);
  const a = m.accrued, [supplyShares, borrowShares, collateralRaw] = m.position;
  const borrowing = action === 'borrow';
  const spending = ['supply', 'repay', 'post-collateral'].includes(action);
  if (holder) {
    const [code] = await rpc([['eth_getCode', [wallet, snap.atBlock]]]);
    if (!code || code === '0x') throw Error(`Activate the Cat’s wallet ${wallet} before preparing a plan.`);
  }
  let afterDebt = BigInt(before.debt.raw), afterCollateral = collateralRaw, useShares = false, shares = 0n;
  let spendLimit = amount;
  if (args.repayBuffer != null && action !== 'repay') throw Error('An interest buffer is only for a full repayment.');
  if (allSupply && !supplyShares) throw Error('This wallet has no lending position to withdraw.');
  if (action === 'withdraw' && amount > BigInt(before.supplied.raw)) throw Error('That exceeds the amount supplied by this wallet. Choose a smaller amount.');
  if (['withdraw', 'borrow'].includes(action) && amount > a.supply - a.borrow) throw Error('The market cannot release that much now. Choose a smaller amount.');
  if (borrowing) {
    const minted = up(amount * (a.borrowShares + 1_000_000n), a.borrow + 1n);
    afterDebt = up((borrowShares + minted) * (a.borrow + amount + 1n), a.borrowShares + minted + 1_000_000n);
    const max = m.price && collateralRaw * m.price / PRICE_SCALE * p.lltv / WAD;
    if (!max || afterDebt >= max) throw Error('This borrow would reach or exceed the liquidation limit, or the oracle is unavailable. Post collateral or choose a smaller amount.');
  }
  if (action === 'repay') {
    if (!borrowShares || amount > afterDebt) throw Error('That exceeds the live debt, or there is no debt. Choose an amount up to the current debt.');
    useShares = amount === afterDebt;
    if (args.repayBuffer != null) {
      if (!useShares) throw Error('An interest buffer is only for a full repayment. Enter the full debt at this block.');
      spendLimit += amountOf(args.repayBuffer, input.decimals);
      if (spendLimit >= 2n ** 128n) throw Error('The maximum repayment is outside the supported range.');
    }
    shares = useShares ? borrowShares : amount * (a.borrowShares + 1_000_000n) / (a.borrow + 1n);
    if (!shares) throw Error('This amount is too small to repay a borrow share.');
    afterDebt = useShares ? 0n : up((borrowShares - shares) * (a.borrow - amount + 1n), a.borrowShares - shares + 1_000_000n);
  }
  if (action === 'post-collateral') afterCollateral += amount;
  if (action === 'withdraw-collateral') {
    if (amount > collateralRaw) throw Error('That exceeds the collateral in this position. Choose a smaller amount.');
    afterCollateral -= amount;
    const max = m.price && afterCollateral * m.price / PRICE_SCALE * p.lltv / WAD;
    if (afterDebt && (!max || afterDebt >= max)) throw Error('Withdrawing that collateral would reach or exceed the liquidation limit, or the oracle is unavailable. Repay debt or choose a smaller withdrawal.');
  }
  const steps = [];
  if (spending) {
    const [balance, allowance] = await batch(rpc, snap.atBlock, [[input.address, selector('balanceOf(address)') + addressWord(wallet)],
      [input.address, selector('allowance(address,address)') + addressWord(wallet) + addressWord(MORPHO)]]);
    const b = ints(balance, 1)?.[0], approved = ints(allowance, 1)?.[0];
    if (b == null || approved == null) throw Error('The balance or approval could not be verified. Try again shortly.');
    if (b < spendLimit) throw Error(`This wallet holds ${quantity(b, input.decimals)} ${label(input)}. Fund it or choose a smaller amount.`);
    const approval = value => transaction(wallet, input.address, selector('approve(address,uint256)') + addressWord(MORPHO) + word(value), 'Set the market’s token allowance to ' + quantity(value, input.decimals) + ' ' + label(input));
    if (approved < spendLimit || (useShares && approved > spendLimit)) {
      if (approved) steps.push(approval(0n));
      steps.push(approval(spendLimit));
    }
  }
  const method = action === 'post-collateral' ? 'supplyCollateral' : action;
  const body = action === 'post-collateral' ? selector(method + '(' + PARAMS + ',uint256,address,bytes)')
    + p.data + word(amount) + addressWord(wallet) + word(256) + word(0)
    : action === 'withdraw-collateral' ? selector('withdrawCollateral(' + PARAMS + ',uint256,address,address)')
    + p.data + word(amount) + addressWord(wallet) + addressWord(wallet)
    : ['supply', 'repay'].includes(action) ? selector(method + '(' + PARAMS + ',uint256,uint256,address,bytes)')
    + p.data + word(useShares ? 0n : amount) + word(useShares ? shares : 0n) + addressWord(wallet) + word(288) + word(0)
    : selector(method + '(' + PARAMS + ',uint256,uint256,address,address)')
    + p.data + word(allSupply ? 0n : amount) + word(allSupply ? supplyShares : 0n) + addressWord(wallet) + addressWord(wallet);
  steps.push(transaction(wallet, MORPHO, body, action));
  await verifySnapshot(rpc, snap);
  const projectedHealth = risk(afterDebt, afterCollateral, p, m.price, loan, collateral);
  const warnings = [];
  if (market.oracleStatus !== 'factory-verified') warnings.push(
    'HIGH RISK: This oracle is not verified as coming from Morpho’s official Chainlink factory. A wrong price can cause liquidation or collateral loss. Check the full oracle address and its feeds yourself before signing.');
  if (borrowing) warnings.push('Borrowing can lead to liquidation and loss of collateral. Interest, oracle prices and liquidity can change before execution. Review the liquidation price and leave room below the limit. Not advice.');
  return {...stamp(snap), action, wallet, ...(holder ? {holder} : {}), amount: units(amount, input), ...(useShares ? {maximumRepayment: units(spendLimit, input)} : {}), market, before, projectedHealth, caution: TOKEN_WARNING,
    ...(warnings.length ? {warning: warnings.join(' ')} : {}),
    ...(borrowing && credit ? {catCredit: await credit()} : {}),
    transactions: holder ? wrapForCat(steps, {wallet, holder}).map((step, i) => ({...step, purpose: steps[i].purpose})) : steps,
    unsigned: true, execution: false,
    next: 'Simulate at the latest block before signing. Review all approvals and balances in your wallet. ' +
      (allSupply ? 'This withdraws all current supply shares. The received amount can change with interest and available liquidity. ' : '') +
      (useShares ? 'This repays all current debt shares. If it accrues above your cap, refresh the plan or choose an interest buffer. ' : '') +
      (holder ? 'Only the current holder can send the Cat wallet calls. Automated Cat guard execution is unavailable.' : 'The named wallet sends the calls itself.')};
}

const addressInput = {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'};
const catInput = {type: 'integer', minimum: 1, maximum: 5678};
export const MORPHO_TOOLS = [
  {name: 'morpho_markets', title: 'What can my Cat earn lending?', description: 'Free live Morpho Blue markets on Robinhood Chain, including rates, collateral limits, liquidity and oracle. Filter by loan or collateral symbol or full address. Defaults to funded markets with at least 100 USDG equivalent available and a factory-verified oracle. Set all: true to inspect other markets. Follow nextOffset to read every page.', inputSchema: {type: 'object', additionalProperties: false, properties: {asset: {type: 'string'}, collateral: {type: 'string'}, all: {type: 'boolean'}, offset: {type: 'integer', minimum: 0}, limit: {type: 'integer', minimum: 1, maximum: 100}}}},
  {name: 'cat_morpho', title: 'What has my Cat lent or borrowed?', description: 'Free live Morpho supplies, debts, collateral, health and liquidation prices for a JazzCat’s own wallet.', inputSchema: {type: 'object', required: ['cat'], additionalProperties: false, properties: {cat: catInput}}},
  {name: 'morpho_plan', title: 'Prepare a lending or borrowing plan', description: 'Unsigned only. Supply, withdraw, borrow, repay or post collateral from your wallet or a Cat’s wallet. Shows liquidation risk before you sign.', inputSchema: {type: 'object', required: ['action', 'marketId', 'amount'], additionalProperties: false, oneOf: [{required: ['cat']}, {required: ['wallet']}], properties: {action: {enum: ['supply', 'withdraw', 'borrow', 'repay', 'post-collateral', 'withdraw-collateral']}, marketId: {type: 'string', pattern: '^0x[0-9a-fA-F]{64}$'}, amount: {type: 'string', description: 'Positive decimal amount in token units. Use all to repay all current debt shares or withdraw all supply shares.'}, repayBuffer: {type: 'string', description: 'Optional extra loan-token units you approve for interest on a full repayment.'}, cat: catInput, wallet: addressInput}}}
];
export async function runMorpho(name, args, deps) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Give the market filters or plan details as an object.');
  if (name === 'morpho_markets') return readMorpho({...args, limit: args.limit ?? 25}, deps.rpc, null, deps.catalogCache);
  const cat = args.cat == null ? null : /^\d{1,4}$/.test(String(args.cat)) ? Number(args.cat) : NaN;
  if (cat != null && (!Number.isInteger(cat) || cat < 1 || cat > 5678)) throw Error('Which Cat? Give its number from 1 to 5,678.');
  if (name === 'cat_morpho') {
    if (cat == null) throw Error('Which Cat? Give its number or choose a Cat from your wallet.');
    return readMorpho({}, deps.rpc, await deps.catWallet(String(cat)), deps.catalogCache);
  }
  if ((cat != null) === (args.wallet != null) || (args.wallet != null && (typeof args.wallet !== 'string' || !ADDRESS.test(args.wallet) || args.wallet.toLowerCase() === ZERO))) throw Error('Give either your full wallet address or your Cat number.');
  const [wallet, holder] = cat == null ? [args.wallet.toLowerCase(), null] : await Promise.all([deps.catWallet(String(cat)), deps.holder(String(cat))]);
  return morphoPlan(args, deps.rpc, {wallet, holder, credit: cat == null ? null : () => deps.credit(String(cat))});
}
