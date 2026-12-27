// stonk_route (StonkBrokers, 12-27): can a Robinhood stock token be traded right now through StonkBrokers (stonkbrokers.io),
// and on which routes? Read live from their StonkBroker AI Lens on Robinhood Chain (ownerless, Sourcify exact match, not a
// proxy; its source says every function answers a reason code instead of reverting).
// Free and read-only: one JSON-RPC batch of eth_getStorageAt and one eth_call to Multicall3, on the public nodes; the block
// shown is the block that call ran at. No keys, no
// writes, nothing signed. The Lens has no token list of its own, and this repo has none either (cat_stock_trade looks symbols
// up in Zolva's partial list), so a token is matched against Robinhood's own stock token list (api.robinhood.com/rhj/assets).
// The list is a lookup, never the proof: on chain the token must use Robinhood's token beacon and answer the same symbol.
// What the Lens reports, per venue, quote token and fee tier: poolDepth (reason, pool, in-range liquidity, what the pool
// holds) and isPaused (the issuer's pause) for the stock token and for both quote tokens, as the Lens's own _checkPools
// checks every token on a route. A route is a pool poolDepth reads OK (liquidity at the current price) whose quote token is
// not paused. Each quote token's routes are listed by what the pool holds of the quote token, largest first, and a USDG
// route is marked thin under 10 USDG (the Lens's routeHealth test at that minimum; no price is read, so WETH routes are not
// marked). A read that fails, or does not check out, answers with no route and no numbers, never a guess. Reads, not advice.
import {encodeAggregate3, decodeAggregate3} from './title-refresh.mjs';
import {scrubUntrusted} from './checkup.mjs';
import {ROBINHOOD_BEACON} from './stock-live/sources.mjs';

export const STONK = Object.freeze({
  lens: '0xad6163cb3292a69c2d81f4fbd5d6e7acbd533504',       // StonkBroker AI: Lens (created 2026-11-21)
  router: '0x003b266b70ac750e9cf23c4002ce216626e2f95a',     // StonkBroker AI: Router, the Lens's immutable router()
  multicall: '0xca11bde05977b3631167028862be2a173976ca11',  // Multicall3
  // ArbSys precompile (Robinhood Chain is an Arbitrum Orbit chain): arbBlockNumber() is this chain's block inside the call.
  // Multicall3's getBlockNumber() reads block.number, which on Orbit is the parent chain's block, so it is not used.
  arbSys: '0x0000000000000000000000000000000000000064',
  list: 'https://api.robinhood.com/rhj/assets',              // Robinhood's stock token list
  site: 'https://stonkbrokers.io'});
// The two quote tokens StonkBroker AI names (stonkbrokers.io/integration/agents/deployments.json, read 12-27); the Router's
// WETH() is read live and must be this one.
export const QUOTES = Object.freeze([
  {symbol: 'WETH', address: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', decimals: 18},
  {symbol: 'USDG', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6}]);
// Venue ids are the Lens's own (0 = router.aiFactory(), 1 = router.UNISWAP_V3_FACTORY()). Fee tiers in hundredths of a bp:
// the fork's eight from deployments.json (12-27), and canonical Uniswap v3's four.
export const VENUES = Object.freeze([
  Object.freeze({id: 0, name: 'StonkBroker AI v3 fork', on: 'the StonkBroker AI v3 fork', fees: [1, 5, 10, 50, 100, 500, 3000, 10000]}),
  Object.freeze({id: 1, name: 'canonical Uniswap v3', on: 'canonical Uniswap v3', fees: [100, 500, 3000, 10000]})]);
const CHAIN_ID = 4663;
// EIP-1967 beacon slot: bytes32(uint256(keccak256('eip1967.proxy.beacon')) - 1)
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
// Selectors (stonk-route.test recomputes each with keccak).
export const SEL = Object.freeze({isPaused: '5b14f183', poolDepth: '86e013ec', router: 'f887ea40', weth: 'ad5c4648', aiFactory: '6d882d7a',
  uniswapV3Factory: 'f73e5aab', protocolFeeBps: 'be378228', bps: '249d39e9', symbol: '95d89b41', decimals: '313ce567', arbBlockNumber: 'a3b1b31d'});
// Lens reason codes (src/agents/libs/ReasonCodes.sol): the ones poolDepth and isPaused can answer here.
const OK = 0, NO_POOL = 1, THIN_POOL = 3, TOKEN_PAUSED = 8;
// A USDG route is thin when its pool holds under this much USDG: the Lens's own routeHealth(..., minQuote) test (THIN_POOL when
// the pool's quote-token balance is under minQuote), here at 10 USDG, from the same balance poolDepth reads. WETH routes get no
// floor: setting one would need a WETH price, and this tool reads none.
export const THIN_UNDER = Object.freeze({USDG: 10_000_000n});   // 10 USDG (6 decimals)

export const STONK_ROUTE_TOOL = {name: 'stonk_route', title: 'Can a stock token trade through StonkBrokers right now, and on which routes',
  description: 'Free, read-only. For a Robinhood stock token on Robinhood Chain (a symbol such as AAPL or TSLA, or its full address): whether it can be traded right now through StonkBrokers (stonkbrokers.io), read live from their StonkBroker AI Lens. It says whether the token, WETH or USDG is paused and lists each route the Lens reads with liquidity at the current price (venue, pair, fee tier and pool address in full, with what the pool holds; deepest first for each quote token, and a USDG route holding under 10 USDG marked thin), the pools that have no liquidity at the current price, and the protocol fee their Router adds. With the read time and block. Fails closed: a failed read, or a token that is not on Robinhood\'s list of stock tokens, shows no route. A read of their contracts, not advice; nothing moves.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['token'], properties: {
    token: {type: 'string', maxLength: 42, description: 'a Robinhood stock token: its symbol (AAPL) or its full 0x address on Robinhood Chain'}}}};

export const READ_FAILED = 'Could not read StonkBrokers\' routes on Robinhood Chain right now, so no route is shown. Try again in a minute.';
// A failed or malformed read of Robinhood's token list is Robinhood's list, not StonkBrokers: its own message, same fail-closed.
export const LIST_FAILED = 'Could not read Robinhood\'s list of stock tokens right now, so no route is shown. Try again in a minute.';
const fail = why => Object.assign(new Error(READ_FAILED), {code: 502, why});
const listFail = why => Object.assign(new Error(LIST_FAILED), {code: 502, why});
const need = (ok, why) => { if (!ok) throw fail(why); };
const listNeed = (ok, why) => { if (!ok) throw listFail(why); };
const bad = m => Object.assign(Error(m), {code: 400});

const ADDR = /^0x[0-9a-fA-F]{40}$/, SYM = /^[A-Za-z][A-Za-z0-9.]{0,9}$/;
const low = a => String(a).toLowerCase();
const word = v => BigInt(v).toString(16).padStart(64, '0');
const aw = a => low(a).replace(/^0x/, '').padStart(64, '0');
const words = h => { const out = []; for (let i = 0; i + 64 <= h.length; i += 64) out.push(BigInt('0x' + h.slice(i, i + 64))); return out; };
const asAddr = n => '0x' + n.toString(16).padStart(40, '0');
const ZERO = '0x' + '0'.repeat(40);
const et = ms => new Date(ms).toLocaleString('en-US', {timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) + ' ET';
const pct = fee => `${fee / 10000}%`;
// Token amounts as exact decimal strings (never floats), and a short form for sentences: at most 4 decimals, cut, not rounded.
const exact = (n, d) => { const s = n.toString().padStart(d + 1, '0'), i = s.slice(0, -d) || '0', f = s.slice(-d).replace(/0+$/, ''); return d ? (f ? `${i}.${f}` : i) : n.toString(); };
const brief = (n, d) => { if (n === 0n) return '0'; const s = exact(n, d), [i, f = ''] = s.split('.'), cut = f.slice(0, 4).replace(/0+$/, '');
  const whole = BigInt(i).toLocaleString('en-US'); return i === '0' && !cut ? 'less than 0.0001' : cut ? `${whole}.${cut}` : whole; };

// Robinhood's stock token list -> {bySymbol, byAddress}. Only active rows with one Robinhood Chain deployment and a plain
// symbol count; a symbol or address named twice is ambiguous and never matched. Names are Robinhood's, but still scrubbed.
export function parseList(body) {
  listNeed(body && typeof body === 'object' && Array.isArray(body.assets) && body.assets.length > 0, 'Robinhood\'s list did not read');
  const rows = [];
  for (const r of body.assets) {
    if (!r || typeof r !== 'object' || r.status !== 'ASSET_STATUS_ACTIVE' || typeof r.tokenSymbol !== 'string' || !SYM.test(r.tokenSymbol)) continue;
    const deps = Array.isArray(r.deployments) ? r.deployments.filter(d => d && d.chainId === CHAIN_ID && ADDR.test(String(d.contractAddress || ''))) : [];
    if (deps.length !== 1) continue;
    const symbol = r.tokenSymbol.toUpperCase(), address = low(deps[0].contractAddress);
    // The name sits beside the token's address in the answer, so an address-like run in it is removed (as market_read does
    // for creator text): every address in an answer comes from a checked field.
    const name = typeof r.tokenName === 'string' ? scrubUntrusted(r.tokenName.replace(/[<>]/g, '').replace(/0x[0-9a-f]{4,}/gi, '[address removed]'), 80).text : null;
    rows.push({symbol, address, name: name || null, decimals: Number.isInteger(r.tokenDecimals) ? r.tokenDecimals : null});
  }
  // A row whose symbol or address appears on another row is ambiguous: neither its symbol nor its address is matched.
  const n = new Map(), bump = k => n.set(k, (n.get(k) || 0) + 1);
  for (const x of rows) { bump('s' + x.symbol); bump('a' + x.address); }
  const bySymbol = new Map(), byAddress = new Map(), ambiguous = new Set();
  for (const x of rows) {
    if (n.get('s' + x.symbol) > 1 || n.get('a' + x.address) > 1) { ambiguous.add(x.symbol); ambiguous.add(x.address); continue; }
    bySymbol.set(x.symbol, x); byAddress.set(x.address, x);
  }
  listNeed(bySymbol.size > 0, 'Robinhood\'s list had no usable row');
  return {bySymbol, byAddress, ambiguous};
}
// A list reader that keeps the last good list for ttlMs (a bad read is never kept).
export function cachedList(get, {ttlMs = 600_000, clock = () => Date.now()} = {}) {
  let hit = null;
  return async () => { if (hit && clock() - hit.at < ttlMs) return hit.list; const list = parseList(await get()); hit = {at: clock(), list}; return list; };
}

const pools = token => VENUES.flatMap(v => QUOTES.flatMap(q => v.fees.map(fee => ({venue: v, quote: q, fee, data: '0x' + SEL.poolDepth + word(v.id) + aw(token) + aw(q.address) + word(fee)}))));
function decodeString(hex) {
  const w = words(hex); if (w.length < 2 || w[0] !== 32n || w[1] > 64n) return null;
  const n = Number(w[1]), b = hex.slice(128, 128 + n * 2); if (b.length !== n * 2) return null;
  try { return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(b.match(/../g) || [], x => parseInt(x, 16))); } catch { return null; }
}

/// deps: {rpc(calls) -> results (a Robinhood Chain JSON-RPC batch), list() -> parseList(Robinhood's list), now (ms)}
export async function stonkRoute(a = {}, {rpc, list, now = Date.now()} = {}) {
  const args = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  if (Object.keys(args).some(k => k !== 'token')) throw bad('stonk_route takes one argument: token');
  const input = typeof args.token === 'string' ? args.token.trim() : '';
  const byAddress = ADDR.test(input);
  if (!byAddress && !SYM.test(input)) throw bad('token is a stock symbol (AAPL) or its full 0x address on Robinhood Chain');
  let known;
  try { known = await list(); listNeed(known && known.bySymbol instanceof Map && known.byAddress instanceof Map, 'the list reader gave no list'); }
  catch (e) { throw e?.message === LIST_FAILED ? e : listFail('Robinhood\'s list did not read: ' + String(e?.why || e?.message || e).slice(0, 80)); }
  const key = byAddress ? low(input) : input.toUpperCase();
  const row = (byAddress ? known.byAddress : known.bySymbol).get(key);
  if (!row) throw Object.assign(Error(known.ambiguous?.has(key) ? `${key} is ambiguous on Robinhood's list of stock tokens (its symbol or address is named more than once), so no route is shown.`
    : `${key} is not on Robinhood's list of active stock tokens on Robinhood Chain, so no route is shown.`), {code: 404});
  try { return await read(row, rpc, now); } catch (e) { throw e?.code === 502 ? e : fail(String(e?.message || e).slice(0, 120)); }
}

async function read(row, rpc, now) {
  const token = row.address, P = pools(token);
  // The Lens's _checkPools checks isPaused on every token of a route, so the quote tokens' pause is read too (head 10 = WETH,
  // 11 = USDG, in QUOTES order).
  const head = [[STONK.arbSys, '0x' + SEL.arbBlockNumber], [STONK.lens, '0x' + SEL.router], [STONK.router, '0x' + SEL.weth],
    [STONK.router, '0x' + SEL.aiFactory], [STONK.router, '0x' + SEL.uniswapV3Factory], [STONK.router, '0x' + SEL.protocolFeeBps], [STONK.router, '0x' + SEL.bps],
    [token, '0x' + SEL.symbol], [token, '0x' + SEL.decimals], [STONK.lens, '0x' + SEL.isPaused + aw(token)],
    ...QUOTES.map(q => [STONK.lens, '0x' + SEL.isPaused + aw(q.address)])];
  const calls = [...head, ...P.map(p => [STONK.lens, p.data])];
  const [slot, agg] = await rpc([['eth_getStorageAt', [token, BEACON_SLOT, 'latest']], ['eth_call', [{to: STONK.multicall, data: encodeAggregate3(calls)}, 'latest']]]);
  need(typeof slot === 'string' && /^0x[0-9a-f]{64}$/i.test(slot), 'the token\'s beacon slot did not read');
  need('0x' + low(slot).slice(-40) === ROBINHOOD_BEACON && /^0x0{24}/.test(slot), 'the token does not use Robinhood\'s token beacon');
  // The batch's own count is checked before decoding, so an odd answer can't send the decoder through a huge list.
  need(typeof agg === 'string' && /^0x[0-9a-f]+$/i.test(agg) && agg.slice(2, 66) === word(32) && BigInt('0x' + agg.slice(66, 130)) === BigInt(calls.length), 'the Lens did not answer');
  let r; try { r = decodeAggregate3(agg); } catch { r = []; }
  need(r.length === calls.length && r.every(x => x.ok), 'a Lens read did not answer');
  const one = k => { const w = words(r[k].data); need(w.length === 1, 'a Lens read did not decode'); return w[0]; };
  const block = one(0), lensRouter = asAddr(one(1)), weth = asAddr(one(2)), factory0 = asAddr(one(3)), factory1 = asAddr(one(4)), feeBps = one(5), bps = one(6);
  need(block > 0n && lensRouter === STONK.router && weth === QUOTES[0].address && factory0 !== ZERO && factory1 !== ZERO && bps > 0n && feeBps <= bps, 'the Router\'s settings did not check out');
  const symbol = decodeString(r[7].data), decimals = one(8);
  need(symbol === row.symbol, 'the token\'s symbol on chain is not the one Robinhood lists');
  need(decimals > 0n && decimals <= 36n && (row.decimals == null || BigInt(row.decimals) === decimals), 'the token\'s decimals did not check out');
  const pausedAt = k => { const v = one(k); need(v === BigInt(OK) || v === BigInt(TOKEN_PAUSED), 'the pause check did not decode'); return v === BigInt(TOKEN_PAUSED); };
  const isPaused = pausedAt(9), pausedQuotes = QUOTES.filter((q, i) => pausedAt(10 + i));
  const d = Number(decimals);

  // Each pool the Lens reads: its reason must agree with the pool it found (no pool -> zero address and nothing else). Every
  // pool is checked, even one whose quote token is paused, so an odd answer anywhere still fails closed.
  const seen = P.map((p, k) => {
    const w = words(r[head.length + k].data); need(w.length === 7, 'a pool read did not decode');
    const [reason, poolW, liquidity, , , b0, b1] = w, pool = asAddr(poolW);
    need(reason === BigInt(OK) || reason === BigInt(NO_POOL) || reason === BigInt(THIN_POOL), 'a pool read gave an unexpected reason');
    if (reason === BigInt(NO_POOL)) { need(pool === ZERO && liquidity === 0n && b0 === 0n && b1 === 0n, 'a pool read did not check out'); return null; }
    need(pool !== ZERO && (reason === BigInt(OK)) === (liquidity > 0n), 'a pool read did not check out');
    // poolDepth gives balance0/balance1 in the pool's token order (the lower address is token0).
    const [held, quoteHeld] = token < p.quote.address ? [b0, b1] : [b1, b0];
    const floor = THIN_UNDER[p.quote.symbol], thin = floor == null ? undefined : quoteHeld < floor;
    return {open: reason === BigInt(OK), q: p.quote, quoteHeld, venue: p.venue.name, venueId: p.venue.id, pair: `${symbol}/${p.quote.symbol}`,
      quoteToken: {symbol: p.quote.symbol, address: p.quote.address}, fee: p.fee, feeTier: pct(p.fee), pool,
      poolHolds: {[symbol]: exact(held, d), [p.quote.symbol]: exact(quoteHeld, p.quote.decimals)}, ...(thin === undefined ? {} : {thin}),
      says: `${symbol}/${p.quote.symbol} ${pct(p.fee)} on ${p.venue.on}, pool ${pool}`,
      holds: `it holds ${brief(held, d)} ${symbol} and ${brief(quoteHeld, p.quote.decimals)} ${p.quote.symbol}${thin ? `: thin, under ${exact(floor, p.quote.decimals)} ${p.quote.symbol}` : ''}`};
  }).filter(Boolean);
  // A paused quote token's pools are dropped: the Lens would refuse a route through it.
  const inPlay = QUOTES.filter(q => !pausedQuotes.includes(q)), live = seen.filter(x => inPlay.includes(x.q));
  // Each quote token's routes (WETH, then USDG), the pool holding the most of the quote token first; venue, then fee tier on a tie.
  const qi = x => QUOTES.indexOf(x.q);
  const open = isPaused ? [] : live.filter(x => x.open).sort((a, b) => qi(a) - qi(b) || (a.quoteHeld === b.quoteHeld ? 0 : a.quoteHeld > b.quoteHeld ? -1 : 1) || a.venueId - b.venueId || a.fee - b.fee);
  const idle = isPaused ? [] : live.filter(x => !x.open);
  const strip = ({open: _o, q: _q, quoteHeld: _h, says: _s, holds: _w, ...x}) => x;
  const against = inPlay.map(q => q.symbol).join(' or ');
  const venuesWithout = VENUES.filter(v => !live.some(x => x.venueId === v.id)).map(v => `${v.on} at the fee tiers read (${v.fees.map(pct).join(', ')})`);
  const feePct = `${Number(feeBps) * 100 / Number(bps)}%`;
  const named = qs => qs.map(q => `${q.symbol} (${q.address})`).join(' and ');

  const who = `${symbol}${row.name ? ` (${row.name}, ${token})` : ` (${token})`}`;
  const lead = `Read at ${et(now)}, Robinhood Chain block ${block}. ${who}: `;
  const lensSays = `StonkBrokers' Lens ${STONK.lens}`;
  const verdict = isPaused ? `${lensSays} reads the token as paused by its issuer, so no route is shown.`
    : !inPlay.length ? `${lensSays} reads the token as not paused, but reads both ${named(pausedQuotes)} as paused by their issuers, so no route is shown.`
    : open.length ? `${lensSays} reads the token as not paused, with liquidity at the current price in ${open.length === 1 ? '1 direct pool' : `${open.length} direct pools`} against ${against} among the fee tiers read (each a one-hop route through their Router ${STONK.router}): ${open.map(x => `${x.says} (${x.holds})`).join('; ')}.`
    : `${lensSays} reads the token as not paused, but no direct pool with it against ${against} has liquidity at the current price among the fee tiers read.`;
  const pausedWords = !isPaused && inPlay.length && pausedQuotes.length ? ` The Lens reads ${named(pausedQuotes)} as paused by its issuer, so no route through ${pausedQuotes.map(q => q.symbol).join(' or ')} is shown.` : '';
  const idleWords = !isPaused && idle.length ? ` ${idle.length === 1 ? 'This pool exists' : 'These pools exist'} but ${idle.length === 1 ? 'has' : 'have'} no liquidity at the current price, so the Lens does not count ${idle.length === 1 ? 'it' : 'them'}: ${idle.map(x => x.says).join('; ')}.` : '';
  const noneWords = !isPaused && inPlay.length && venuesWithout.length ? ` No direct ${symbol} pool against ${against} on ${venuesWithout.join(', or on ')}.` : '';
  const feeWords = !isPaused && open.length ? ` Their Router adds a ${feePct} protocol fee on top of the amount in.` : '';
  return {schema: 'jazzbot-stonk-route/v1', source: 'StonkBrokers\' StonkBroker AI Lens, read live from Robinhood Chain',
    token: {symbol, name: row.name, address: token}, block: Number(block), readAt: new Date(now).toISOString(), readAtEt: et(now),
    tradableNow: !isPaused && open.length > 0, paused: isPaused, pausedQuotes: pausedQuotes.map(q => ({symbol: q.symbol, address: q.address})),
    // thin is a route's mark only: a pool with no liquidity at the current price is never called thin or not thin.
    routes: open.map(strip), noLiquidityAtPrice: idle.map(x => { const {thin: _t, ...y} = strip(x); return y; }),
    limits: {protocolFeeBps: Number(feeBps), protocolFee: `${feePct} of the amount in, added on top by their Router`,
      thin: `A USDG route is marked thin when its pool holds under ${exact(THIN_UNDER.USDG, QUOTES[1].decimals)} USDG. WETH routes are not marked: that would need a WETH price, and none is read.`},
    contracts: {lens: STONK.lens, router: STONK.router, venues: [{id: 0, name: VENUES[0].name, factory: factory0}, {id: 1, name: VENUES[1].name, factory: factory1}]},
    answer: lead + verdict + pausedWords + idleWords + noneWords + feeWords,
    note: `A read of StonkBrokers' contracts, not advice: Jazz.Bot moves nothing. Whether the stock's price is live right now is stock_live. StonkBrokers runs the routes (${STONK.site}).`};
}
