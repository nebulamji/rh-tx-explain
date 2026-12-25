// Floor trades through Yutori (yutori.trade; options on Hyperliquid built from perps, KB 12-03). A trade with a floor:
// up or down, how many days, and the most the holder can lose. Yutori's engine holds a perp sized to the option's delta in
// the holder's own Hyperliquid account and closes it at the floor or at expiry. Only the holder's wallet can open one: it
// signs Yutori's request text (EIP-191). This tool quotes, reads, and prepares that text; with the signature it relays
// the request to Yutori's engine. The City never holds a key or the money.
const ENGINE = 'https://engine-production-d9a23d08.up.railway.app';
const HL = 'https://api.hyperliquid.xyz/info';
const CRYPTO = ['BTC', 'ETH', 'HYPE', 'SOL'];
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const fail = m => Object.assign(Error(m), {code: 400});

// Yutori's own request text (src/engine/auth.ts): action, user, payload as JSON, millisecond nonce.
export const requestText = (action, user, payload, nonce) =>
  ['yutori engine request', `action: ${action}`, `user: ${String(user).toLowerCase()}`, `payload: ${JSON.stringify(payload ?? {})}`, `nonce: ${nonce}`].join('\n');

const erf = x => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
export const N = x => 0.5 * (1 + erf(x / Math.SQRT2));
/** Black–Scholes with no rate: price and delta of one unit. */
export function bs(side, S, K, T, sigma) {
  const d1 = (Math.log(S / K) + 0.5 * sigma * sigma * T) / (sigma * Math.sqrt(T)), d2 = d1 - sigma * Math.sqrt(T);
  return side === 'call' ? {price: S * N(d1) - K * N(d2), delta: N(d1)} : {price: K * N(-d2) - S * N(-d1), delta: N(d1) - 1};
}
/** Annualized realized volatility from hourly closes, times Yutori's 1.10 cushion. */
export function volFromCloses(closes) {
  const r = []; for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 24) throw Error('not enough price history to estimate volatility');
  const m = r.reduce((a, b) => a + b, 0) / r.length, v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * 24 * 365) * 1.10;
}

const post = (fetcher, body) => fetcher(HL, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}).then(r => r.json());

export const FLOOR_TRADE_TOOL = {name: 'floor_trade', title: 'Trade with a floor: up or down, set the most you can lose (Yutori on Hyperliquid)',
  description: 'Free. A trade where you choose the most you can lose: call (up) or put (down) on BTC, ETH, HYPE or SOL for a number of days. Yutori runs it as an option built from a Hyperliquid perp in your own account and closes it at your floor or at expiry. action "quote": what your budget controls now (estimate). "positions": open and past trades for a wallet. "stats": Yutori totals. "open": the exact text your wallet signs to open; call again with signature to send it. One-time setup on yutori.trade/terminal: approve Yutori\'s trading key and fee on Hyperliquid, hold USDC there, prepay $YTR fuel on Elysium. Fund Hyperliquid from Robinhood Chain with airport_fly (USDC on Arbitrum).',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['quote', 'open', 'positions', 'stats']},
    wallet: {type: 'string', description: 'your wallet (0x…), the one that signs and holds the Hyperliquid account'},
    market: {type: 'string', enum: CRYPTO},
    side: {type: 'string', enum: ['call', 'put'], description: 'call = up, put = down'},
    days: {type: 'integer', minimum: 1, maximum: 30},
    budget: {type: 'number', description: 'the most you can lose, in USD'},
    moneyness: {type: 'number', minimum: 0.8, maximum: 1.2, description: 'strike as a share of today\'s price (1 = at the money, default)'},
    hardFloor: {type: 'boolean', description: 'cover a gap past your floor from Yutori\'s staked pool (2% premium in $YTR)'},
    nonce: {type: 'integer', description: 'the nonce from the open step'},
    signature: {type: 'string', description: 'your wallet\'s signature over the open text'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'the JazzCat whose call this is (for its record)'}}}};

export async function floorTrade(a = {}, {fetcher = fetch, now = Date.now} = {}) {
  if (a.action === 'stats') {
    const j = await fetcher(`${ENGINE}/stats`).then(r => r.json());
    const d = j.data || {};
    return {schema: 'njc-floor-trade/v1', yutori: {positions: d.positions, open: d.open, traders: d.traders, volumeUsd: d.volumeUsd, volume24hUsd: d.volume24hUsd}, terminal: 'https://yutori.trade/terminal'};
  }
  if (a.action === 'positions') {
    if (!ADDR.test(String(a.wallet || ''))) throw fail('wallet is your 0x address');
    const j = await fetcher(`${ENGINE}/positions?user=${a.wallet.toLowerCase()}`).then(r => r.json());
    return {schema: 'njc-floor-trade/v1', wallet: a.wallet.toLowerCase(), positions: j.data ?? j};
  }
  const market = String(a.market || '').toUpperCase(), side = a.side, days = Number(a.days), budget = Number(a.budget);
  const moneyness = a.moneyness == null ? 1 : Number(a.moneyness);
  if (!CRYPTO.includes(market)) throw fail(`market is one of ${CRYPTO.join(', ')}`);
  if (!['call', 'put'].includes(side)) throw fail('side is call (up) or put (down)');
  if (!Number.isInteger(days) || days < 1 || days > 30) throw fail('days is 1 to 30');
  if (!(budget > 0)) throw fail('budget is the most you can lose, in USD');
  if (!(moneyness >= 0.8 && moneyness <= 1.2)) throw fail('moneyness is 0.8 to 1.2');
  const payload = {symbol: market, side, moneyness, days, budget, ...(a.hardFloor ? {hardFloor: true} : {})};
  if (a.action === 'quote') {
    const mids = await post(fetcher, {type: 'allMids'}), S = Number(mids[market]);
    if (!(S > 0)) throw Error(`no live ${market} price from Hyperliquid right now`);
    const end = now(), candles = await post(fetcher, {type: 'candleSnapshot', req: {coin: market, interval: '1h', startTime: end - 7 * 86400_000, endTime: end}});
    const sigma = volFromCloses((candles || []).map(c => Number(c.c))), K = S * moneyness, T = days / 365;
    const {price, delta} = bs(side, S, K, T, sigma), units = budget / price;
    return {schema: 'njc-floor-trade/v1', estimate: true, market, side, days, budgetUsd: budget, mostYouCanLose: budget,
      price: S, strike: +K.toFixed(6), volatility: +sigma.toFixed(4), units: +units.toFixed(6), perpAtOpen: +(units * delta).toFixed(6),
      perpAtOpenUsd: +Math.abs(units * delta * S).toFixed(2),
      note: 'Estimate from Hyperliquid prices and 7 days of hourly volatility × 1.10. Yutori\'s engine prices at open with its own volatility and keeps the perp at the option\'s delta until your floor or expiry.',
      next: 'To open it, call floor_trade with action "open", your wallet and the same terms.'};
  }
  if (a.action === 'open') {
    if (!ADDR.test(String(a.wallet || ''))) throw fail('wallet is your 0x address, the one that signs');
    const nonce = a.nonce ?? now(), text = requestText('open', a.wallet, payload, nonce);
    if (!a.signature) return {schema: 'njc-floor-trade/v1', sign: text, nonce, payload,
      next: 'Sign "sign" with your wallet (personal_sign) within 5 minutes, then call again with the same terms, nonce and signature.',
      setup: ['Once, on yutori.trade/terminal: approve Yutori\'s trading key and its fee on Hyperliquid.', 'Hold USDC on Hyperliquid (from Robinhood Chain: airport_fly to USDC on Arbitrum, then deposit).', 'Prepay $YTR fuel on Elysium for the trade\'s days.']};
    if (!/^0x[0-9a-fA-F]{130,}$/.test(String(a.signature))) throw fail('signature is your wallet\'s signature over the open text');
    const r = await fetcher(`${ENGINE}/positions`, {method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({user: a.wallet, payload, nonce, signature: a.signature})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return {schema: 'njc-floor-trade/v1', opened: false, error: j.error || `Yutori answered ${r.status}`};
    return {schema: 'njc-floor-trade/v1', opened: true, position: j.data ?? j, track: `https://yutori.trade/terminal`};
  }
  throw fail('action is quote, open, positions or stats');
}
