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

// ---------------------------------------------------------------------------------------------------------------------------
// mint_plan (KB 12-04, "hire a Cat to mint"): a first-come public mint on any OpenSea SeaDrop drop on Robinhood Chain, from
// many fresh wallets the buyer holds. Fair by design:
//   - the buyer's browser makes the burner wallets and signs their mints. The City never holds or sees a burner key; it is
//     only ever handed signed transactions to broadcast at the open (mint-queue.mjs);
//   - the drop's own public stage only: no allowlist or signed stage, and nothing that gets around a captcha or bot check;
//   - JazzCats, the City's own drop, is always refused.
// SeaDrop (0x00005ea0…) is the same contract here as on Ethereum. The deployed code matches byte for byte except two
// immutables: the chain id and its EIP-712 domain separator, which recomputes exactly for chain 4663 (checked 12-04 against
// Sourcify's verified source, src/SeaDrop.sol, solc 0.8.17). mintPublic(nftContract, feeRecipient, minterIfNotPayer,
// quantity) is payable and checks, in order: the stage is open (startTime <= block.timestamp <= endTime), msg.value is exactly
// quantity × mintPrice, the minter stays within maxTotalMintableByWallet and the supply, and the fee recipient is allowed.
// Read-only: this reads the chain and returns unsigned transactions.
export {SEADROP, COLLECTION, FEE, ZERO};
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11'; // canonical Multicall3; same code hash as Ethereum's (12-04)
export const MAX_WALLETS = 500;
export const FUND_GAS_CAP = 20_000_000n; // a funding transaction over this is split, so each one fits well inside a block
const SEL = {getPublicDrop: '0xbc6a629c', getAllowedFeeRecipients: '0x68632274', getCreatorPayoutAddress: '0x5cb3c4d3',
  getMintStats: '0x840e15d4', mintPublic: '0x161ac21f', aggregate3Value: '0x174dea71'};
const word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const hexq = v => '0x' + BigInt(v).toString(16), isQty = h => typeof h === 'string' && /^0x[0-9a-f]+$/i.test(h);
const words = h => typeof h === 'string' && /^0x([0-9a-f]{64})*$/i.test(h) ? (h.slice(2).match(/.{64}/g) || []).map(w => BigInt('0x' + w)) : [];
const addr = w => '0x' + w.toString(16).padStart(40, '0');
const refuse = (code, error) => ({code, error});
// A gas price for transactions signed hours before the open: the burner pays only the base fee when it lands (the tip is 0, as
// on any first-come chain of this kind), so the cap is headroom for a busy open and the rest stays in the burner to sweep back.
// The gas limit is 3× the estimate: on this chain an estimate includes the L1 data cost in gas units, and that moves. Read live
// 12-04, the same one-NFT mint estimated about 133k gas and, within the hour, 637k; mints signed an hour earlier at +30% were
// then refused by the node as "intrinsic gas too low" (refused, so never charged, but the mint is missed). A higher limit costs
// nothing at the open (only gas used × base fee is paid); it only raises the ETH parked in each wallet until the sweep.
const GAS_TIMES = 3n, FEE_TIMES = 10n, FEE_FLOOR = 100_000_000n; // gas limit 3× the estimate; max fee 10× base, at least 0.1 gwei
export const ethText = wei => { const s = BigInt(wei).toString().padStart(19, '0'); return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '') || '0'; };
const ET = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true, timeZoneName: 'short'});
export const inET = s => { try { return ET.format(new Date(Number(s) * 1000)); } catch { return null; } };

export const MINT_PLAN_TOOL = {name: 'mint_plan', title: 'Plan a public NFT mint from many fresh wallets (OpenSea SeaDrop, Robinhood Chain)',
  description: 'Free, read-only. For an OpenSea SeaDrop public stage on Robinhood Chain: reads the live stage (price, start and end, per-wallet limit, fees, supply left) and returns, for each fresh wallet you list (up to 500), the exact mintPublic transaction with its value, gas and fee cap, the ETH each wallet needs, and the funding transaction (Multicall3) your main wallet sends once to fund them all. Your browser makes and signs for those wallets; New Jazz City never holds their keys. Public stages only; ended stages and asks over the per-wallet limit are refused.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['nftContract', 'quantityPerWallet', 'wallets'], properties: {
    nftContract: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'the collection (its NFT contract) on Robinhood Chain'},
    quantityPerWallet: {type: 'integer', minimum: 1, maximum: 65535, description: 'NFTs each wallet mints, at most the stage\'s per-wallet limit'},
    wallets: {type: 'array', minItems: 1, maxItems: MAX_WALLETS, items: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'},
      description: 'the fresh wallets that will mint: public addresses only, each once'},
    mainWallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'optional: the wallet that funds them (for the funding transaction\'s gas estimate)'}}}};

export const mintPublicData = (nft, feeRecipient, quantity) => SEL.mintPublic + aw(nft) + aw(feeRecipient) + aw(ZERO) + word(quantity);

// Multicall3.aggregate3Value(Call3Value[] calls), Call3Value = (address target, bool allowFailure, uint256 value, bytes callData).
// The tuple holds bytes, so it is dynamic: the array is its length, one offset per call (counted from the first offset), then
// each call's four head words and its empty callData (a zero length, no data words).
export function aggregate3ValueData(calls) {
  const n = calls.length;
  return SEL.aggregate3Value + word(32) + word(n) + calls.map((_, i) => word(32 * n + 160 * i)).join('') +
    calls.map(c => aw(c.target) + word(c.allowFailure ? 1 : 0) + word(c.value) + word(128) + word(0)).join('');
}

// One batch: the public stage, its fee recipients and creator payout, the collection's mint stats (for probe) and code, and the
// chain head, whose timestamp is the clock every check here uses. rpc(calls) answers each call, null for a reverted call.
export async function readDrop(nft, {rpc, probe = ZERO}) {
  nft = String(nft).toLowerCase();
  const [pd, fees, payout, stats, code, head] = await rpc([
    ['eth_call', [{to: SEADROP, data: SEL.getPublicDrop + aw(nft)}, 'latest']],
    ['eth_call', [{to: SEADROP, data: SEL.getAllowedFeeRecipients + aw(nft)}, 'latest']],
    ['eth_call', [{to: SEADROP, data: SEL.getCreatorPayoutAddress + aw(nft)}, 'latest']],
    ['eth_call', [{to: nft, data: SEL.getMintStats + aw(probe)}, 'latest']],
    ['eth_getCode', [nft, 'latest']],
    ['eth_getBlockByNumber', ['latest', false]]]);
  const d = words(pd), f = words(fees), p = words(payout), s = words(stats);
  // address[]: offset, length, then the addresses (a list longer than 64 is not a real drop's; it is cut, never trusted whole)
  const allowed = f.length >= 2 && f[0] === 32n ? f.slice(2, 2 + Math.min(Number(f[1]), 64)).map(addr) : [];
  return {nft, hasCode: typeof code === 'string' && code.length > 2,
    drop: d.length === 6 ? {mintPrice: d[0], startTime: Number(d[1]), endTime: Number(d[2]), maxPerWallet: Number(d[3]),
      feeBps: Number(d[4]), restrictFeeRecipients: d[5] === 1n} : null,
    allowedFeeRecipients: allowed, creatorPayout: p.length ? addr(p[0]) : ZERO,
    stats: s.length === 3 ? {minted: s[0], totalSupply: s[1], maxSupply: s[2]} : null,
    now: isQty(head?.timestamp) ? Number(BigInt(head.timestamp)) : null, baseFee: isQty(head?.baseFeePerGas) ? BigInt(head.baseFeePerGas) : null};
}

// The fee recipient a mint names: OpenSea's when the drop allows it, else the drop's first allowed one; OpenSea's on an
// unrestricted drop with no list. Never the City's: that would take the drop's fee from its creator.
export function feeRecipientFor(r) {
  const list = r.allowedFeeRecipients || [];
  if (list.includes(FEE)) return FEE;
  if (list.length) return list[0];
  return r.drop?.restrictFeeRecipients ? null : FEE;
}
export const feeAllowed = (r, fee) => fee !== ZERO && ((r.allowedFeeRecipients || []).includes(fee) || (!r.drop?.restrictFeeRecipients && fee === FEE));

// Why a public mint of `quantity` per wallet can't be planned or sent, or null. Each refusal is a revert SeaDrop would make.
export function dropRefusal(r, quantity) {
  if (r.nft === COLLECTION) return refuse('JAZZCATS_REFUSED', 'JazzCats are never minted through this service. Mint them from your own wallet.');
  if (r.now == null) return refuse('CHAIN_UNAVAILABLE', 'Could not read Robinhood Chain right now. Try again in a moment.');
  if (!r.hasCode) return refuse('NOT_A_CONTRACT', 'There is no contract at that address on Robinhood Chain.');
  const d = r.drop;
  if (!d || !d.endTime || !d.maxPerWallet) return refuse('NO_PUBLIC_DROP', 'This collection has no public SeaDrop stage on Robinhood Chain.');
  if (r.now > d.endTime) return refuse('DROP_ENDED', `The public stage ended ${inET(d.endTime)}.`);
  if (!r.stats) return refuse('NOT_SEADROP_TOKEN', 'The collection did not answer SeaDrop\'s mint stats, so it is not a SeaDrop drop this can plan.');
  if (quantity > d.maxPerWallet) return refuse('OVER_WALLET_CAP', `The stage allows ${d.maxPerWallet} per wallet; ${quantity} per wallet was asked.`);
  if (r.stats.totalSupply >= r.stats.maxSupply) return refuse('SOLD_OUT', 'The collection is minted out.');
  if (d.feeBps > 10_000) return refuse('BAD_DROP', 'The stage\'s fee is over 100%, so every mint would revert.');
  if (d.mintPrice > 0n && r.creatorPayout === ZERO) return refuse('BAD_DROP', 'The drop has no creator payout address, so every paid mint would revert.');
  if (!feeRecipientFor(r)) return refuse('NO_FEE_RECIPIENT', 'The stage restricts fee recipients and lists none, so every mint would revert.');
  return null;
}

// The funding transaction(s): Multicall3 sends each wallet exactly what it needs (allowFailure false, so one refused transfer
// undoes the whole step). Estimated from the main wallet with a balance override; over FUND_GAS_CAP it splits evenly.
async function fundingSteps(wallets, each, {rpc, from}) {
  const payer = from || '0x000000000000000000000000000000000000f00d'; // a stand-in sender when no main wallet is given
  const build = list => { const value = each * BigInt(list.length);
    return {burners: list, value, data: aggregate3ValueData(list.map(w => ({target: w, allowFailure: false, value: each})))}; };
  const estimate = async steps => (await rpc(steps.map(s => ['eth_estimateGas', [{from: payer, to: MULTICALL3, value: hexq(s.value), data: s.data},
    'latest', {[payer]: {balance: hexq(s.value + 10n ** 20n)}}]]))).map(g => isQty(g) ? BigInt(g) : null);
  let steps = [build(wallets)], gas = await estimate(steps);
  if (gas[0] != null && gas[0] > FUND_GAS_CAP) {
    const k = Number((gas[0] * 10n / 9n + FUND_GAS_CAP - 1n) / FUND_GAS_CAP), size = Math.ceil(wallets.length / k);
    steps = []; for (let i = 0; i < wallets.length; i += size) steps.push(build(wallets.slice(i, i + size)));
    gas = await estimate(steps);
  }
  if (gas.some(g => g == null)) return null;
  return steps.map((s, i) => ({from: from || null, to: MULTICALL3, chainId: 4663, value: s.value.toString(), data: s.data,
    gasEstimate: gas[i].toString(), gas: (gas[i] * 12n / 10n).toString(), burners: s.burners.length}));
}

/// The gas limit mint_plan gives a mint of `quantity` now: one simulated mint from `wallet` with a balance override, at the stage's
/// start when it hasn't opened (the official node takes a block-time override), times GAS_TIMES. Every wallet is fresh and mints
/// the same, so one estimate stands for all; the queue uses the same reading to refuse a mint signed under it. null if it reverts.
export async function planGas({nft, feeRecipient, quantity, wallet, r}, {rpc}) {
  const value = r.drop.mintPrice * BigInt(quantity), open = r.now >= r.drop.startTime;
  const [est] = await rpc([['eth_estimateGas', [{from: wallet, to: SEADROP, data: mintPublicData(nft, feeRecipient, quantity), value: hexq(value)}, 'latest',
    {[wallet]: {balance: hexq(value + 10n ** 20n)}}, ...(open ? [] : [{time: hexq(r.drop.startTime)}])]]]);
  return isQty(est) ? {estimate: BigInt(est), limit: BigInt(est) * GAS_TIMES} : null;
}

/// a: {nftContract, quantityPerWallet, wallets, mainWallet?}; rpc(calls) -> each call's result, null for a revert.
export async function mintPlan(a = {}, {rpc}) {
  const nft = String(a.nftContract ?? '').toLowerCase(), q = a.quantityPerWallet;
  if (!ADDRESS.test(nft) || nft === ZERO) return refuse('BAD_INPUT', 'nftContract is the collection\'s 0x address on Robinhood Chain.');
  if (nft === COLLECTION) return refuse('JAZZCATS_REFUSED', 'JazzCats are never minted through this service. Mint them from your own wallet.');
  if (!Number.isSafeInteger(q) || q < 1 || q > 65535) return refuse('BAD_INPUT', 'quantityPerWallet is a whole number from 1 to the stage\'s per-wallet limit.');
  if (!Array.isArray(a.wallets) || !a.wallets.length || a.wallets.length > MAX_WALLETS) return refuse('BAD_INPUT', `wallets is a list of 1 to ${MAX_WALLETS} wallet addresses.`);
  const wallets = a.wallets.map(w => String(w ?? '').toLowerCase());
  if (wallets.some(w => !ADDRESS.test(w) || w === ZERO)) return refuse('BAD_INPUT', 'Every wallet is a public 0x address.');
  if (new Set(wallets).size !== wallets.length) return refuse('DUPLICATE_WALLET', 'Each wallet may appear once: a wallet mints once at the open.');
  const main = a.mainWallet == null ? null : String(a.mainWallet).toLowerCase();
  if (main != null && (!ADDRESS.test(main) || main === ZERO)) return refuse('BAD_INPUT', 'mainWallet is a public 0x address.');
  if (main && wallets.includes(main)) return refuse('BAD_INPUT', 'The main wallet funds the minting wallets; it is not one of them.');
  const r = await readDrop(nft, {rpc, probe: wallets[0]});
  const no = dropRefusal(r, q); if (no) return no;
  const d = r.drop, fee = feeRecipientFor(r), value = d.mintPrice * BigInt(q), data = mintPublicData(nft, fee, q), open = r.now >= d.startTime;
  const g = await planGas({nft, feeRecipient: fee, quantity: q, wallet: wallets[0], r}, {rpc});
  if (!g) return refuse('SIMULATION_FAILED', `A simulated mint from the first wallet reverted${open ? '' : ' at the stage\'s start time'}. Nothing planned.`);
  const {estimate: gasEstimate, limit: gas} = g, base = r.baseFee ?? 0n;
  const maxFee = base * FEE_TIMES > FEE_FLOOR ? base * FEE_TIMES : FEE_FLOOR, each = value + gas * maxFee;
  const funding = await fundingSteps(wallets, each, {rpc, from: main});
  if (!funding) return refuse('SIMULATION_FAILED', 'The simulated funding transaction reverted (one of the wallets may refuse ETH). Nothing planned.');
  const remaining = r.stats.maxSupply - r.stats.totalSupply, wanted = BigInt(wallets.length * q);
  return {schema: 'njc-mint-plan/v1', chainId: 4663, seaDrop: SEADROP, nftContract: nft,
    stage: {mintPriceWei: d.mintPrice.toString(), mintPriceEth: ethText(d.mintPrice), startTime: d.startTime, startsAt: inET(d.startTime),
      endTime: d.endTime, endsAt: inET(d.endTime), open, opensInSeconds: open ? 0 : d.startTime - r.now, maxPerWallet: d.maxPerWallet,
      feeBps: d.feeBps, restrictFeeRecipients: d.restrictFeeRecipients, feeRecipient: fee, creatorPayout: r.creatorPayout},
    supply: {minted: r.stats.totalSupply.toString(), max: r.stats.maxSupply.toString(), left: remaining.toString(), asked: wanted.toString(),
      ...(wanted > remaining ? {short: true, note: 'More is asked than is left: first come, first served, and a mint that finds the supply gone reverts and still spends its gas.'} : {})},
    gas: {estimate: gasEstimate.toString(), limit: gas.toString(), baseFeeWei: base.toString(), maxFeePerGas: maxFee.toString(), maxPriorityFeePerGas: '0',
      simulated: open ? 'now' : 'at the stage start',
      note: 'The limit is 3× the estimate because the L1 data part of it moves (seen 12-04: 133k to 637k gas within the hour). If it moves past the limit before the open, the node refuses the mint without charging it: plan again and sign again closer to the open.'},
    perWallet: {quantity: q, valueWei: value.toString(), fundingWei: each.toString(), fundingEth: ethText(each), nonce: 0,
      fresh: 'Each wallet must be fresh: its mint is signed at nonce 0, so any other transaction from it first voids the mint.'},
    totals: {wallets: wallets.length, nfts: wanted.toString(), mintValueWei: (value * BigInt(wallets.length)).toString(),
      fundingWei: (each * BigInt(wallets.length)).toString(), fundingEth: ethText(each * BigInt(wallets.length))},
    txs: wallets.map(w => ({from: w, to: SEADROP, chainId: 4663, type: 2, nonce: 0, value: value.toString(), data,
      gas: gas.toString(), maxFeePerGas: maxFee.toString(), maxPriorityFeePerGas: '0'})),
    funding: {steps: funding, note: `Sent once from the main wallet before the open: Multicall3 (${MULTICALL3}) sends each minting wallet exactly ${ethText(each)} ETH (the mint price plus its gas cap); if any transfer fails, the whole step reverts.`},
    sweep: 'After the mint, each wallet sends its NFTs and leftover ETH back to the main wallet. Those transactions are signed in your browser with the wallets\' own keys; New Jazz City neither holds those keys nor sends them.',
    next: 'Your browser signs each mint transaction with its own wallet\'s key at nonce 0, keeps the keys, and hands New Jazz City only the signed transactions to send at the open. Plan again if the stage changes.',
    note: 'A plan, not advice. Only the drop\'s public stage, at its public price; no allowlist, no captcha or bot check is worked around.'};
}
