// qhooks_perps (KB 12-09 "we need perps"): reads only. The perps QHooks offers are Hyperliquid's: the markets, with funding
// and open interest, and a wallet's open positions there. Dark until the worker var QHOOKS_PERPS is "on".
//
// No order, plan or signature comes from here, and nothing here asks QHooks to prepare one. QHooks decides who may trade by
// where a request comes from (it refuses the US and unknown places), so an order prepared through this worker would hide the
// holder's own place from that check (tg/laptop-inbox/20261209T222950Z-journey-qhooks-perps.md).
import {hlInfo, perpsRows} from './perps-markets.mjs';

export const VENUE = 'Hyperliquid, through QHooks';
export const TERMS = 'These markets are on Hyperliquid, through QHooks. Not available to people in the US, Ontario or sanctioned places.';
export const NO_ORDERS = 'Read only: New Jazz City prepares no perps orders.';
export const CAT_WALLET = 'A Cat\'s own wallet can\'t trade these perps: Hyperliquid orders are signed with a plain wallet\'s own key, and a Cat\'s wallet is a contract.';
export const NOT_OPEN = 'Perps aren\'t open in New Jazz City yet.';

export const QHOOKS_PERPS_TOOL = {name: 'qhooks_perps', title: 'Perps on QHooks: markets and open positions (read only)',
  description: 'Free, read-only. The perps QHooks offers, which trade on Hyperliquid. action "markets": mark price, hourly funding, open interest and the most leverage allowed, busiest first, or one coin. action "positions": a wallet\'s open perps positions there. No orders, plans or signatures. Not available to people in the US, Ontario or sanctioned places. A Cat\'s own wallet can\'t hold a position there.',
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true},
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['markets', 'positions']},
    coin: {type: 'string', pattern: '^[A-Za-z0-9]{1,20}$', description: 'markets: one coin, e.g. BTC'},
    limit: {type: 'integer', minimum: 1, maximum: 20, description: 'markets: how many, busiest first (default 10)'},
    wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'positions: the wallet'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'positions: a JazzCat number (says why a Cat\'s wallet holds none)'}}}};

const bad = message => Object.assign(Error(message), {status: 400});
const down = () => Object.assign(Error('Hyperliquid didn\'t answer. Try again in a moment.'), {status: 503});
const decimal = x => typeof x === 'string' && /^-?(0|[1-9][0-9]{0,29})(\.[0-9]{1,30})?$/.test(x);
const maybe = x => (x == null ? null : decimal(x) ? x : undefined);   // null: the venue has none; undefined: not a number
const KEYS = {markets: ['action', 'coin', 'limit'], positions: ['action', 'wallet', 'cat']};
// An account that EIP-7702 points at code is still a plain wallet with its own key.
const isContract = code => typeof code === 'string' && code.length > 2 && !/^0xef0100[0-9a-f]{40}$/i.test(code);
const base = (action, at) => ({schema: 'njc-qhooks-perps/v1', action, venue: VENUE, terms: TERMS, orders: NO_ORDERS, observedAt: new Date(at).toISOString(), execution: false, spendingAuthority: false});

async function markets({coin, limit = 10}, {fetcher, clock}) {
  if (coin !== undefined && limit !== 10) throw bad('Name one coin, or ask for a number of markets, not both.');
  let rows; try { rows = perpsRows(await hlInfo({type: 'metaAndAssetCtxs'}, fetcher)).filter(r => !r.isDelisted); } catch { throw down(); }
  let picked;
  if (coin !== undefined) {
    const same = rows.filter(r => r.coin.toLowerCase() === coin.toLowerCase());
    picked = rows.filter(r => r.coin === coin); if (!picked.length && same.length === 1) picked = same;
    if (picked.length !== 1) throw Object.assign(Error(`There's no ${coin} perps market there.`), {status: 404});
  } else picked = [...rows].sort((a, b) => Number(b.dayNotionalVolumeRaw) - Number(a.dayNotionalVolumeRaw)).slice(0, limit);
  return {...base('markets', clock()), count: rows.length, markets: picked.map(r => ({coin: r.coin, markPrice: r.markPrice, fundingPerHour: r.fundingRateRaw,
    openInterest: r.openInterestRaw, dayVolumeUsdc: r.dayNotionalVolumeRaw, maxLeverage: r.maxLeverageReported})),
    units: 'markPrice and dayVolumeUsdc in USDC; openInterest in coins; fundingPerHour is a fraction of the position, paid each hour (above zero: longs pay shorts).'};
}

async function positions({wallet, cat}, {fetcher, clock, codeAt}) {
  if ((wallet === undefined) === (cat === undefined)) throw bad('Name a wallet, or a Cat.');
  const none = why => ({...base('positions', clock()), supported: false, why});
  if (cat !== undefined) return {...none(CAT_WALLET), cat};
  let code = null, checked = true; try { code = await codeAt(wallet); checked = typeof code === 'string'; } catch { checked = false; }
  if (isContract(code)) return {...none('That address is a contract on Robinhood Chain. ' + CAT_WALLET), wallet};
  let s; try { s = await hlInfo({type: 'clearinghouseState', user: wallet.toLowerCase()}, fetcher); } catch { throw down(); }
  const account = s?.marginSummary, list = s?.assetPositions;
  if (!decimal(account?.accountValue) || !decimal(s?.withdrawable) || !Array.isArray(list) || list.length > 500) throw down();
  const open = list.map(({position: p} = {}) => {
    const entry = maybe(p?.entryPx), stop = maybe(p?.liquidationPx);
    if (typeof p?.coin !== 'string' || !/^[A-Za-z0-9]{1,20}$/.test(p.coin) || ![p.szi, p.positionValue, p.unrealizedPnl].every(decimal) || entry === undefined || stop === undefined
      || !['cross', 'isolated'].includes(p.leverage?.type) || !Number.isFinite(p.leverage?.value)) throw down();
    return {coin: p.coin, side: p.szi.startsWith('-') ? 'short' : 'long', size: p.szi.replace(/^-/, ''), entryPrice: entry, valueUsdc: p.positionValue, unrealizedPnlUsdc: p.unrealizedPnl,
      liquidationPrice: stop, leverage: p.leverage.value, margin: p.leverage.type};
  });
  return {...base('positions', clock()), supported: true, wallet, accountValueUsdc: account.accountValue, withdrawableUsdc: s.withdrawable, positions: open,
    ...(open.length ? {} : {note: 'No open perps positions at this wallet. If it belongs to a Cat: ' + CAT_WALLET[0].toLowerCase() + CAT_WALLET.slice(1)}),
    ...(checked ? {} : {walletCheck: 'Couldn\'t check whether this is a plain wallet.'}),
    scope: 'Open positions on Hyperliquid\'s main perps list. Past trades and spot balances are not included.'};
}

/** One read. deps: {fetcher, clock, codeAt(address) -> code on Robinhood Chain}. Throws {status} with a plain message. */
export async function qhooksPerps(args, {fetcher = (...a) => globalThis.fetch(...a), clock = () => Date.now(), codeAt = async () => null} = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(KEYS, String(args.action))) throw bad('action is "markets" or "positions".');
  const extra = Object.keys(args).filter(k => !KEYS[args.action].includes(k)); if (extra.length) throw bad(`${args.action} takes ${KEYS[args.action].slice(1).join(' or ')}.`);
  if (args.coin !== undefined && !(typeof args.coin === 'string' && /^[A-Za-z0-9]{1,20}$/.test(args.coin))) throw bad('coin is a market name, e.g. BTC.');
  if (args.limit !== undefined && !(Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 20)) throw bad('limit is 1 to 20.');
  if (args.wallet !== undefined && !(typeof args.wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(args.wallet))) throw bad('wallet is a full 0x address.');
  if (args.cat !== undefined && !(Number.isSafeInteger(args.cat) && args.cat >= 1 && args.cat <= 5678)) throw bad('cat is a JazzCat number, 1 to 5,678.');
  return args.action === 'markets' ? markets(args, {fetcher, clock}) : positions(args, {fetcher, clock, codeAt});
}
