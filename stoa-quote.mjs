const hostFetch = (...args) => globalThis.fetch(...args);
const ENDPOINT = 'https://stoadex.com/api/v1/quote';
export const STOA_QUOTE_TIMEOUT_MS = 2200;
const MAX_QUOTE_BYTES = 16_384;
const ZERO = '0x' + '0'.repeat(40);
const address = x => typeof x === 'string' && /^0x[0-9a-f]{40}$/i.test(x) ? x.toLowerCase() : null;
const units = x => typeof x === 'string' && /^[1-9]\d{0,77}$/.test(x) && BigInt(x) < 2n ** 256n;
function decimalUnits(value) {
  if (!(Number.isSafeInteger(value) || (typeof value === 'string' && /^(?:0x[0-9a-f]{1,64}|[0-9]{1,78})$/i.test(value)))) return null;
  const decimal = BigInt(value).toString();
  return units(decimal) ? decimal : null;
}
const queryToken = token => token === ZERO ? 'native' : token;

async function readQuote(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('Missing quote body');
  const bytes = new Uint8Array(MAX_QUOTE_BYTES);
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    if (size + value.byteLength > bytes.length) {
      reader.cancel().catch(() => {});
      throw Error('Oversized quote');
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
}

// Use the exact assets and amount from the decoded QHooks plan. Never request or forward Stoa signing data.
export async function stoaComparison(plan, slippageBps, {fetcher = hostFetch, now = Date.now} = {}) {
  const check = plan.cityCheck;
  const sellToken = address(check?.pays?.currency), buyToken = address(check?.currencyOut);
  const amountIn = check?.pays?.amount, amountOut = decimalUnits(plan.quote?.netAmountOut);
  const unavailable = reason => ({status: 'unavailable', venue: 'StoaRouter', reason});
  if (check?.chainId !== 4663 || !sellToken || !buyToken || sellToken === buyToken || !units(amountIn) ||
      !amountOut || !units(check.minOut) || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 1000)
    return unavailable('The checked QHooks plan did not provide a matching pair and amounts for comparison.');

  const pair = {sellToken, buyToken, amountIn, slippageBps};
  const qhooks = {amountOut, minOut: check.minOut};
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({chain: 'robinhood', sellToken: queryToken(sellToken),
    buyToken: queryToken(buyToken), amount: amountIn, slippageBps: String(slippageBps)});
  let quote;
  try {
    const response = await fetcher(url, {method: 'GET', headers: {accept: 'application/json'}, redirect: 'manual',
      signal: AbortSignal.timeout(STOA_QUOTE_TIMEOUT_MS)});
    if (!response.ok) return unavailable('StoaRouter returned no quote. You can still review the QHooks plan.');
    quote = await readQuote(response);
  } catch {
    return unavailable('StoaRouter could not be read. You can still review the QHooks plan.');
  }
  const readAt = Math.floor(now() / 1000);
  const {quotedAt, validForSeconds} = quote ?? {};
  if (quote?.chainId !== 4663 || address(quote.sellToken) !== sellToken || address(quote.buyToken) !== buyToken ||
      quote.amountIn !== amountIn || quote.slippageBps !== slippageBps || !units(quote.amountOut) ||
      !units(quote.minOut) || BigInt(quote.minOut) > BigInt(quote.amountOut) ||
      BigInt(quote.minOut) < BigInt(quote.amountOut) * BigInt(10_000 - slippageBps) / 10_000n ||
      !Number.isSafeInteger(quotedAt) || quotedAt > readAt + 5 ||
      !Number.isSafeInteger(validForSeconds) || validForSeconds < 1 || validForSeconds > 120 ||
      quotedAt + validForSeconds <= readAt)
    return unavailable('StoaRouter returned an expired or mismatched quote. You can still review the QHooks plan.');

  return {status: 'quoted', ...pair, qhooks,
    stoaRouter: {amountOut: quote.amountOut, minOut: quote.minOut, quotedAt, expiresAt: quotedAt + validForSeconds},
    note: 'Amounts are in raw token units. StoaRouter is a price check only. The unsigned steps use QHooks.'};
}
