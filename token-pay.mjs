// Pay a Cat read in a partner token instead of USDG: $FLOW on Robinhood Chain or $RCPT on Base.
// These tokens have no EIP-3009 authorization, so x402 "exact" cannot carry them. The buyer sends a plain ERC-20 transfer
// to the quoted payee, then retries the request with X-PAYMENT-TX: <chain>:<hash>. The worker checks the receipt: success,
// a Transfer log from the token contract to the payee, value at or above the quote, recent enough, and never used before.
import {listName} from './blocklist.mjs';
export const PAY_TOKENS = {
  FLOW: {chain: 'robinhood', chainId: 4663, address: '0x47c1fd0c5c1947136c7aee3ce9046f697fc91ebe', decimals: 18,
    price: 'https://claus.si/__network/v1/public/native-tokens/4663/0x47c1fd0c5c1947136c7aee3ce9046f697fc91ebe'},
  RCPT: {chain: 'base', chainId: 8453, address: '0x7cd41944327692a5e3f96f70e4f0066b7d018cf2', decimals: 18,
    price: 'https://api.dexscreener.com/latest/dex/tokens/0x7cD41944327692a5e3f96F70E4f0066B7D018cf2'},
};
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const QUOTE_SECONDS = 1800;
// The wallet that sent the transfer signs this, so a copied tx hash pays for nothing (a payment is tied to its payer).
export const tokenPayMessage = ({chain, hash}, path) => `New Jazz City read ${chain}:${hash} ${path}`;

// USD per whole token, from the token's own market source.
const PRICE_CACHE = new Map(), PRICE_TTL_MS = 60_000;
export async function tokenPriceUsd(symbol, fetcher = fetch) {
  const t = PAY_TOKENS[symbol]; if (!t) throw Error('unknown pay token ' + symbol);
  const hit = fetcher === fetch && PRICE_CACHE.get(symbol);
  if (hit && Date.now() - hit.at < PRICE_TTL_MS) return hit.p;
  const j = await fetcher(t.price).then(r => r.json());
  // DexScreener's priceUsd is the pair's base token's price, so only pairs on the token's own chain where it is the base
  // token count; otherwise a WETH/RCPT pair would price RCPT at WETH and a read could be bought for dust.
  const own = (j?.pairs || []).filter(x => x.chainId === t.chain && (x.baseToken?.address || '').toLowerCase() === t.address.toLowerCase());
  const p = symbol === 'FLOW' ? Number(j?.market?.priceUsd) : Number(own.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0]?.priceUsd);
  if (!(p > 0)) throw Error('no live price for ' + symbol);
  if (fetcher === fetch) PRICE_CACHE.set(symbol, {p, at: Date.now()});
  return p;
}

// Raw token units for a USD price, rounded up so the payee is never short.
export function quoteRaw(usd, priceUsd, decimals = 18) {
  const scale = 10n ** 18n, usdWad = BigInt(Math.round(usd * 1e6)) * 10n ** 12n, priceWad = BigInt(Math.round(priceUsd * 1e18));
  if (priceWad <= 0n) throw Error('bad price');
  const wholeWad = (usdWad * scale + priceWad - 1n) / priceWad; // tokens × 1e18
  return decimals === 18 ? wholeWad : (wholeWad * 10n ** BigInt(decimals) + scale - 1n) / scale;
}

// One alternative per partner token, shown beside the x402 accepts.
// Round-2 review: the 402's quote is pinned. Each offer carries a sealed quote (token, amount, payee, path, expiry) and the
// retry sends it back as X-PAYMENT-QUOTE, so a transfer made to the quote is checked against that quote, not re-priced at
// verification (a price move between the 402 and the check no longer fails a payment already sent).
// seal(text) -> hex MAC; the worker passes one keyed from its own secret.
// Codex #255: each quote carries a random sealed nonce, so two customers quoted the same terms in the same second get two
// quotes, and single-use redemption never treats them as one purchase. (A quote without one still redeems until it expires.)
export const quoteText = ({symbol, raw, to, path, expires, nonce = ''}) => `token-quote/v1 ${symbol} ${raw} ${String(to).toLowerCase()} ${path} ${expires}${nonce ? ' ' + nonce : ''}`;
export const quoteNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
export const quoteHeader = async ({prefix, raw, expires, nonce, seal, text}) => `${prefix}.${raw}.${expires}.${nonce}.${await seal(text)}`;
export async function readQuote(header, {symbol, payTo, path, seal, now = Date.now()}) {
  const m = /^([A-Z]{2,10})\.(\d{1,40})\.(\d{9,11})(?:\.([0-9a-f]{16}))?\.([0-9a-f]{64})$/.exec(String(header || '').trim());
  // an any-coin quote's header starts ANY; its MAC covers the full token id (chain:address), so it can't pay in another coin
  if (!m || !seal || (m[1] !== symbol && !(m[1] === 'ANY' && symbol.startsWith('ANY:')))) return null;
  const [, , raw, expires, nonce = '', mac] = m;
  if (Number(expires) * 1000 < now - QUOTE_SECONDS * 1000) return null; // a transfer may land up to one more window late
  return mac === await seal(quoteText({symbol, raw, to: payTo, path, expires, nonce})) ? {raw: BigInt(raw), expires: Number(expires), mac, nonce} : null;
}

// tg-4d deep review §9.5: one sealed quote pays one transfer. The first transfer to redeem a quote binds it; the same
// transfer may redeem it again (a failed read retried), another may not. A failed read releases the binding.
export const TOKEN_QUOTES = 'CREATE TABLE IF NOT EXISTS token_quotes (mac TEXT PRIMARY KEY, tx TEXT NOT NULL, at INTEGER)';
export async function claimQuote(db, mac, tx, now = Date.now()) {
  await db.prepare(TOKEN_QUOTES).run();
  const r = await db.prepare('INSERT OR IGNORE INTO token_quotes (mac, tx, at) VALUES (?,?,?)').bind(mac, tx, now).run();
  if (r?.meta?.changes) return true;
  const row = await db.prepare('SELECT tx FROM token_quotes WHERE mac=?').bind(mac).first();
  return row?.tx === tx;
}
export const releaseQuote = (db, mac, tx) => db.prepare('DELETE FROM token_quotes WHERE mac=? AND tx=?').bind(mac, tx).run().catch(() => null);
// An any-coin token pays at most this many reads a UTC day, across every payer: a coin someone made and pooled can buy a
// few reads, never an unbounded number. Codex #255: the allowance is reserved atomically (one conditional UPDATE), so
// concurrent payments can't all pass a count; a read that fails gives its reservation back.
export const ANY_DAILY_READS = 25;
export const ANY_DAILY = 'CREATE TABLE IF NOT EXISTS anycoin_daily (token TEXT NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (token, day))';
const dayOf = now => Math.floor(now / 86400000);
export async function anyCoinPaidToday(db, symbol, now = Date.now()) {
  await db.prepare(ANY_DAILY).run();
  const row = await db.prepare('SELECT n FROM anycoin_daily WHERE token=? AND day=?').bind(symbol, dayOf(now)).first();
  return Number(row?.n || 0);
}
export async function reserveAnyCoinRead(db, symbol, now = Date.now()) {
  await db.prepare(ANY_DAILY).run();
  await db.prepare('INSERT OR IGNORE INTO anycoin_daily (token, day, n) VALUES (?,?,0)').bind(symbol, dayOf(now)).run();
  const r = await db.prepare('UPDATE anycoin_daily SET n=n+1 WHERE token=? AND day=? AND n<?').bind(symbol, dayOf(now), ANY_DAILY_READS).run();
  return !!r?.meta?.changes;
}
export const releaseAnyCoinRead = (db, symbol, now = Date.now()) =>
  db.prepare('UPDATE anycoin_daily SET n=n-1 WHERE token=? AND day=? AND n>0').bind(symbol, dayOf(now)).run().catch(() => null);

// Any coin (KB 11-25: "cats should be able to take ANY coin"): an ERC-20 on Robinhood Chain or Base pays a read when
// its own deepest DexScreener pair holds at least ANY_MIN_LIQ_USD and ten times the price of the read, so a thin or
// fake pool can't buy a read for dust. Blocklisted tokens are refused. The buyer names it with X-PAY-TOKEN: <chain>:<address>.
export const ANY_MIN_LIQ_USD = 1000, ANY_LIQ_MULTIPLE = 10;
const DEX_CHAIN = {robinhood: 'robinhood', base: 'base'}, CHAIN_IDS = {robinhood: 4663, base: 8453};
export const parsePayToken = header => {
  const m = /^(robinhood|base):(0x[0-9a-fA-F]{40})$/.exec(String(header || '').trim());
  return m ? {chain: m[1], address: m[2].toLowerCase()} : null;
};
export async function anyCoin({chain, address}, usd, {rpc, listed = () => null, fetcher = fetch} = {}) {
  if (!DEX_CHAIN[chain] || !/^0x[0-9a-f]{40}$/.test(address)) throw Error('X-PAY-TOKEN must be robinhood:<token address> or base:<token address>.');
  { const l = listed(address); if (l) throw Error(`That token is on ${listName(l)}.`); }
  const [dec, sym] = await Promise.all([rpc(chain, 'eth_call', [{to: address, data: '0x313ce567'}, 'latest']), rpc(chain, 'eth_call', [{to: address, data: '0x95d89b41'}, 'latest'])]);
  const decimals = Number(BigInt(dec && dec !== '0x' ? dec : '0x0'));
  if (!(decimals > 0 && decimals <= 36)) throw Error('Not an ERC-20 with decimals on ' + chain + '.');
  const j = await fetcher('https://api.dexscreener.com/latest/dex/tokens/' + address).then(r => r.json()).catch(() => null);
  const own = (j?.pairs || []).filter(x => x.chainId === DEX_CHAIN[chain] && (x.baseToken?.address || '').toLowerCase() === address)
    .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  const priceUsd = Number(own?.priceUsd), liquidityUsd = Number(own?.liquidity?.usd || 0), need = Math.max(ANY_MIN_LIQ_USD, ANY_LIQ_MULTIPLE * usd);
  if (!(priceUsd > 0)) throw Error('No live price for this token on ' + chain + '.');
  if (liquidityUsd < need) throw Error(`Its deepest pool holds $${Math.round(liquidityUsd)}; paying a read needs at least $${need}. Pay in USDG over x402.`);
  let symbol = null; try { const b = sym.slice(2); symbol = new TextDecoder().decode(new Uint8Array(b.slice(128, 128 + parseInt(b.slice(64, 128), 16) * 2).match(/../g).map(x => parseInt(x, 16)))); } catch {}
  return {id: `ANY:${chain}:${address}`, symbol, chain, chainId: CHAIN_IDS[chain], address, decimals, priceUsd, liquidityUsd, pair: own.pairAddress};
}
export async function tokenOffers({usd, payTo, basePayTo, path, seal}, fetcher = fetch) {
  const out = [];
  for (const [symbol, t] of Object.entries(PAY_TOKENS)) {
    const to = t.chain === 'base' ? basePayTo : payTo;
    if (!to) continue;
    try {
      const priceUsd = await tokenPriceUsd(symbol, fetcher), raw = quoteRaw(usd, priceUsd, t.decimals);
      const expires = Math.floor(Date.now() / 1000) + QUOTE_SECONDS;
      const nonce = quoteNonce(), quote = seal && path ? await quoteHeader({prefix: symbol, raw, expires, nonce, seal, text: quoteText({symbol, raw: raw.toString(), to, path, expires, nonce})}) : undefined;
      out.push({token: symbol, chain: t.chain, chainId: t.chainId, contract: t.address, payTo: to, amountRaw: raw.toString(), priceUsd, usd,
        quotedAt: new Date().toISOString(), validSeconds: QUOTE_SECONDS, ...(quote ? {quote, pinned: 'send quote back as X-PAYMENT-QUOTE and the transfer is checked against this exact amount'} : {}),
        how: `Transfer at least amountRaw of ${symbol} to payTo on ${t.chain} from your wallet, then call this URL again with X-PAYMENT-TX: ${t.chain}:<tx hash> and X-PAYMENT-SIG: that wallet's personal_sign of "New Jazz City read ${t.chain}:<tx hash> <path and query of this URL>".${quote ? ' Add X-PAYMENT-QUOTE: quote to hold this price.' : ''}`});
    } catch { /* a token without a live price is left out */ }
  }
  return out;
}

export const parsePaymentTx = header => {
  const m = /^(robinhood|base):(0x[0-9a-fA-F]{64})$/.exec(String(header || '').trim());
  return m ? {chain: m[1], hash: m[2].toLowerCase()} : null;
};

// Check a transfer receipt against a quote. rpc(chain, method, params) returns the JSON-RPC result.
export async function verifyTokenPayment({chain, hash}, {symbol, token = null, payTo, minRaw, maxAgeSeconds = QUOTE_SECONDS * 2}, rpc, now = Date.now()) {
  const t = token || PAY_TOKENS[symbol];
  if (!t || t.chain !== chain) return {ok: false, reason: `${symbol} payments are on ${t?.chain}`};
  const rc = await rpc(chain, 'eth_getTransactionReceipt', [hash]);
  if (!rc) return {ok: false, reason: 'transaction not found yet; wait for it to land and retry'};
  if (rc.status !== '0x1') return {ok: false, reason: 'transaction reverted'};
  const to = '0x' + payTo.toLowerCase().slice(2).padStart(64, '0');
  const hit = (rc.logs || []).find(l => l.address.toLowerCase() === t.address && l.topics[0] === TRANSFER && l.topics[2]?.toLowerCase() === to);
  if (!hit) return {ok: false, reason: `no ${symbol} transfer to ${payTo} in this transaction`};
  const value = BigInt(hit.data), need = BigInt(minRaw);
  if (value < need) return {ok: false, reason: `paid ${value} raw ${symbol}; the quote needs ${need}`};
  const block = await rpc(chain, 'eth_getBlockByNumber', [rc.blockNumber, false]);
  const age = now / 1000 - Number(BigInt(block?.timestamp || '0x0'));
  if (age > maxAgeSeconds) return {ok: false, reason: 'payment is older than the quote window; request a fresh quote'};
  return {ok: true, payer: '0x' + hit.topics[1].slice(26), value: value.toString(), tx: chain + ':' + hash, token: symbol, at: Number(BigInt(block?.timestamp || '0x0'))};
}

// Base JSON-RPC with fallbacks (the worker's other Base reads go through base.mjs's own list).
const BASE_RPCS = ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.llamarpc.com'];
export async function baseRpc(method, params, fetcher = fetch) {
  for (const u of BASE_RPCS) {
    const r = await fetcher(u, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}).then(x => x.json()).catch(() => null);
    if (r && !r.error) return r.result;
  }
  throw Error('Base RPC unavailable');
}

// One row per transfer ever accepted, so a payment pays for one read.
export const TOKEN_PAYMENTS = 'CREATE TABLE IF NOT EXISTS token_payments (tx TEXT PRIMARY KEY, token TEXT, payer TEXT, value TEXT, path TEXT, at INTEGER)';
