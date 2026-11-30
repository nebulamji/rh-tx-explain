import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';

const SITE = 'https://newjazzcity.pages.dev/api/mint-plan';
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const ZERO = '0x' + '0'.repeat(40);
const SEADROP = '0x00005ea00ac477b1030ce78506496e8c2de24bf5';
const COLLECTION = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const FEE = '0x0000a26b00c1f0df003000390027140000faa719';
const ATTRIBUTION = '3d958fe2';
const UINT = /^\d{1,78}$/;
let callerWindow = {minute: -1, counts: new Map()};
const REQUESTS = {
  NOT_ON_ALLOWLIST: 'This wallet is not on the live mint list. Check https://newjazzcity.pages.dev/eligibility/ or come back when public minting opens.',
  WALLET_LIMIT: 'This wallet has reached its mint limit.',
  OPENSEA_MINT_LIMIT: 'OpenSea says this wallet or mint stage has reached its limit.',
  STAGE_SOLD_OUT: 'There are no JazzCats left in this mint stage.',
  RATE_LIMIT: 'Too many mint plan requests from here for this wallet. Try again in a minute.',
  OPENSEA_BUSY: 'OpenSea is limiting mint requests. Wait a moment and try again.',
  MINT_CLOSED: 'This mint stage is closed right now.',
};
const unavailable = () => ({error: 'Could not verify the mint right now. Try again in a moment.', code: 'MINT_UNAVAILABLE'});

export const MINT_JAZZCATS_TOOL = {
  name: 'mint_jazzcats',
  title: 'Mint JazzCats from this wallet',
  description: 'Free plan to mint JazzCat NFTs from a wallet on Robinhood Chain. Checks the live mint stage, price and wallet limit. Pass a public wallet address and how many you want. Review the unsigned transaction, then sign and send it from your own wallet. Minting costs the stage price plus gas.',
  inputSchema: {
    type: 'object',
    properties: {
      wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'The public address of the wallet that will mint and receive the Cats.'},
      qty: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'How many Cats to mint. The plan caps this at what the wallet can still mint, up to 9.'},
    },
    required: ['wallet', 'qty'], additionalProperties: false,
  },
};

// The ABI head starts with the collection, fee recipient, optional minter, and count.
function matchesMintCall({stage, data, pricePerCatWei, count, wallet, opensAt, closesAt}) {
  const signed = stage === 'allowlist';
  const hex = data.toLowerCase();
  if (!hex.startsWith(signed ? '0x4b61cd6f' : '0x161ac21f')) return false;
  let body = hex.slice(10);
  if (signed && body.length === 18 * 64 + 8 && body.endsWith(ATTRIBUTION)) body = body.slice(0, -8);
  if (body.length !== (signed ? 18 : 4) * 64) return false;
  const words = body.match(/.{64}/g);
  const addr = (i) => /^0{24}/.test(words[i]) ? '0x' + words[i].slice(24) : '';
  const number = (i) => BigInt('0x' + words[i]);
  const minter = addr(2);
  if (addr(0) !== COLLECTION || addr(1) !== FEE || (minter !== ZERO && minter !== wallet) || number(3) !== BigInt(count)) return false;
  if (!signed) return true;
  // SeaDrop mintSigned has an eight-word terms tuple, one salt and a dynamic 65-byte signature.
  return number(4) === BigInt(pricePerCatWei) && number(5) >= BigInt(count) &&
    number(6) * 1000n === BigInt(opensAt) && number(7) * 1000n === BigInt(closesAt) &&
    number(11) <= 1n && number(13) === 448n && number(14) === 65n && /^0{62}$/.test(words[17].slice(2));
}

function allowCaller(ip) {
  if (!ip) return true;
  const minute = Math.floor(Date.now() / 60_000);
  if (callerWindow.minute !== minute) callerWindow = {minute, counts: new Map()};
  // Keep the caller key only for this minute, and never send the IP to Pages.
  const key = bytesToHex(sha256(utf8ToBytes(minute + ':' + ip)));
  const used = callerWindow.counts.get(key) ?? 0;
  if (used >= 24 || (used === 0 && callerWindow.counts.size >= 2048)) return false;
  callerWindow.counts.set(key, used + 1);
  return true;
}

export async function mintJazzCats({wallet, qty} = {}, {fetcher = fetch, caller} = {}) {
  if (typeof wallet !== 'string' || !ADDRESS.test(wallet) || wallet.toLowerCase() === ZERO) {
    return {error: 'Pass the public address of the wallet you will mint from.', code: 'BAD_WALLET'};
  }
  if (!Number.isSafeInteger(qty) || qty < 1) return {error: 'Pass a positive whole number as qty.', code: 'BAD_QTY'};
  if (!allowCaller(caller)) return {code: 'RATE_LIMIT', error: REQUESTS.RATE_LIMIT};
  const url = new URL(SITE);
  url.search = new URLSearchParams({wallet, qty: String(qty)});
  try {
    const response = await fetcher(url, {redirect: 'manual', signal: AbortSignal.timeout(26000)});
    if (response.status >= 300 && response.status < 400) return unavailable();
    const plan = await response.json();
    if (!response.ok) {
      const code = plan?.code;
      return Object.hasOwn(REQUESTS, code) ? {code, error: REQUESTS[code]} : unavailable();
    }
    const {stage, chainId, collection, from, to, data, value, pricePerCatWei, qty: count, maxQty, opensAt, closesAt} = plan;
    const start = Date.parse(opensAt), end = Date.parse(closesAt);
    const now = Date.now();
    if (!['public', 'allowlist'].includes(stage) || chainId !== 4663 || collection?.toLowerCase() !== COLLECTION ||
        from?.toLowerCase() !== wallet.toLowerCase() || to?.toLowerCase() !== SEADROP ||
        typeof data !== 'string' || data.length > 2048 ||
        !/^0x[0-9a-f]+$/i.test(data) || data.length % 2 ||
        typeof value !== 'string' || !UINT.test(value) || typeof pricePerCatWei !== 'string' || !UINT.test(pricePerCatWei) ||
        !Number.isInteger(count) || !Number.isInteger(maxQty) || count < 1 || maxQty < count || maxQty > 9 ||
        count !== Math.min(qty, maxQty) || BigInt(value) !== BigInt(pricePerCatWei) * BigInt(count) ||
        !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
        !matchesMintCall({stage, data, pricePerCatWei, count, wallet: wallet.toLowerCase(), opensAt: start, closesAt: end})) return unavailable();
    if (now < start || now >= end) return {code: 'MINT_CLOSED', error: REQUESTS.MINT_CLOSED};
    return {stage, chainId, collection, from, to, data, value, pricePerCatWei, qty: count, maxQty, opensAt, closesAt,
      message: 'Review the quantity and price. Sign and send this transaction from this wallet on Robinhood Chain.'};
  } catch {
    return unavailable();
  }
}
