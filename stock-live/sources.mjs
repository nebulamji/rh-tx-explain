// Vendored from github.com/newjazzcity/stock-token-live @ 49b72b9 (MIT, New Jazz City). Change it there, then copy here.
// Reads: Robinhood Chain (JSON-RPC), Chainlink's feed directory, Hyperliquid's public info API. `fetch` is injected.

export const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'];
// The feed directory docs.chain.link reads for Robinhood Chain (name, proxy address, heartbeat, deviation threshold, market hours).
export const DIRECTORY = 'https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json';
export const HL = 'https://api.hyperliquid.xyz/info';
// Every Robinhood stock token read so far (TSLA, SPY, NVDA, MSTR, ...) is the same 283-byte beacon proxy of this beacon. A token
// that doesn't point at it is not treated as a Robinhood stock token. (Anyone can deploy a proxy at a public beacon, so this is a
// strong filter, not a proof: the check prices the underlying stock and says which token it read.)
export const ROBINHOOD_BEACON = '0xe10b6f6b275de231345c20d14ab812db62151b00';
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50'; // EIP-1967 beacon slot

async function json(fetch, url, init) {
  const r = await fetch(url, {...init, headers: {'user-agent': 'stock-token-live/1', ...(init?.headers || {})}, signal: AbortSignal.timeout(15000)});
  if (!r.ok) throw Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}
export async function rpc(fetch, method, params) {
  let last;
  for (const u of RPCS) {
    try { const j = await json(fetch, u, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
      if (j.error) throw Error(j.error.message || 'rpc error'); return j.result; } catch (e) { last = e; }
  }
  throw Error('Robinhood Chain RPC unreadable: ' + (last?.message || last));
}
const call = (fetch, to, data) => rpc(fetch, 'eth_call', [{to, data}, 'latest']);
const word = (hex, i) => BigInt('0x' + hex.slice(2 + 64 * i, 2 + 64 * (i + 1)));
export function decodeString(hex) {
  if (!hex || hex === '0x') return null;
  const b = hex.slice(2), len = Number(BigInt('0x' + b.slice(64, 128)));
  return new TextDecoder().decode(Uint8Array.from(b.slice(128, 128 + len * 2).match(/../g) || [], x => parseInt(x, 16)));
}

// A token address: is it a Robinhood stock token, and which stock?
export async function tokenOf(fetch, address) {
  const a = String(address).toLowerCase();
  const [slot, sym, name] = await Promise.all([rpc(fetch, 'eth_getStorageAt', [a, BEACON_SLOT, 'latest']), call(fetch, a, '0x95d89b41').catch(() => '0x'), call(fetch, a, '0x06fdde03').catch(() => '0x')]);
  const beacon = '0x' + String(slot).slice(-40).toLowerCase();
  return {address: a, beacon, verified: beacon === ROBINHOOD_BEACON, symbol: decodeString(sym), name: decodeString(name)};
}

// Chainlink feeds for a symbol: the 24/5 feed (marketHours us_equities_24/5) and, where one exists, the 24/7 feed.
export function feedsFor(directory, symbol) {
  const S = String(symbol).toUpperCase(), base = e => (e.docs?.baseAsset || '').toUpperCase();
  const f245 = directory.find(e => e.docs?.marketHours === 'us_equities_24/5' && (base(e) === S || e.name === `Robinhood ${S} / USD` || e.name === `Robinhood ${S}-USD`));
  const f247 = directory.find(e => e.feedType === '247Price' && base(e) === S);
  const pick = e => e && {name: e.name, proxy: e.proxyAddress, heartbeatS: e.heartbeat, deviationPct: e.threshold, decimals: e.decimals};
  return {f245: pick(f245), f247: pick(f247)};
}
export const directory = fetch => json(fetch, DIRECTORY);

// latestRoundData() on the proxy, plus description() as an on-chain cross-check of what the directory says.
export async function readFeed(fetch, feed) {
  const [r, d] = await Promise.all([call(fetch, feed.proxy, '0xfeaf968c'), call(fetch, feed.proxy, '0x7284e416').catch(() => '0x')]);
  if (!r || r.length < 2 + 64 * 5) throw Error(`feed ${feed.proxy} answered nothing`);
  const answer = word(r, 1), updatedAt = Number(word(r, 3)) * 1000;
  return {...feed, description: decodeString(d), price: Number(answer) / 10 ** (feed.decimals ?? 8), updatedAt: new Date(updatedAt).toISOString(), updatedAtMs: updatedAt};
}

// Hyperliquid's 24/7 equity perps (HIP-3 dex "xyz"). SPY has no perp of its own; xyz:SP500 (the index) is used as a ratio only.
export const PERPS = {SPY: 'xyz:SP500'};
export const perpName = symbol => PERPS[String(symbol).toUpperCase()] || `xyz:${String(symbol).toUpperCase()}`;
const INTERVALS = [['1m', 60e3], ['5m', 300e3], ['15m', 900e3], ['1h', 3600e3], ['4h', 14400e3]];
// The perp's mark now and its price at the feed's last update (the finest candle whose history still reaches it).
export async function perpDrift(fetch, symbol, sinceMs, nowMs) {
  const name = perpName(symbol), meta = await json(fetch, HL, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({type: 'metaAndAssetCtxs', dex: 'xyz'})});
  const i = meta?.[0]?.universe?.findIndex(u => u.name === name) ?? -1;
  if (i < 0) return null;
  const mark = Number(meta[1][i].markPx);
  const [interval, ms] = INTERVALS.find(([, ms]) => nowMs - sinceMs < 4900 * ms) || INTERVALS[INTERVALS.length - 1];
  const candles = await json(fetch, HL, {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({type: 'candleSnapshot', req: {coin: name, interval, startTime: sinceMs - ms, endTime: sinceMs + ms}})});
  // The candle that contains the update: its OPEN is a price at or before the update (its close would include later moves;
  // Codex #264). The reference can be up to one interval early; `referenceAt` says when.
  const c = (candles || []).find(x => x.t <= sinceMs && sinceMs <= x.T);
  if (!c || !(mark > 0) || !(Number(c.o) > 0)) return {market: name, mark: mark || null, atUpdate: null, interval, driftPct: null, error: 'no perp price at the feed update'};
  const atUpdate = Number(c.o);
  return {market: name, mark, atUpdate, referenceAt: new Date(c.t).toISOString(), interval, driftPct: (mark / atUpdate - 1) * 100, indexRatioOnly: name === 'xyz:SP500'};
}
