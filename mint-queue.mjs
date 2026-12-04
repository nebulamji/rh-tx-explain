// Mint jobs (KB 12-04, "hire a Cat to mint"): the buyer's browser makes fresh wallets, signs each wallet's SeaDrop mintPublic
// (planned by mint_plan, mint-plan.mjs) and hands the City only the signed transactions. The City stores them and the box
// sender (scripts/mint-sender.mjs) broadcasts them the moment the public stage opens. The City never holds or can rebuild a
// wallet key: a signed transaction carries none.
//
// Every signed transaction is decoded here and checked before a job is stored: an EIP-1559 transaction for chain 4663, to
// SeaDrop, calling mintPublic for this collection with an allowed fee recipient, no third-party minter, a quantity inside the
// stage's per-wallet limit and exactly the stage's price; a valid low-s signature; nonce 0 on the transaction; no sender twice.
// The stage itself is read once (mint_plan's checks) and the job's start must be the stage's start on chain. Each wallet's
// nonce on chain is checked on the box, not here: 500 reads from Cloudflare is the pattern that broke other tools (KB 12-04).
// JazzCats is always refused. Signed transactions are never shown publicly before the open: anyone holding one could send it
// early, where it reverts and spends the wallet's nonce.
//
// Payment, on fire (KB 12-04): 2 USDG per wallet from the buyer's main wallet, split "City 20" (KB 12-04): 1.60 to the hired
// Cat's wallet (its job pay) and 0.40 to JazzFeeFlow (which buys back and burns $JAZZ). Signed USDG transfer authorizations
// (EIP-3009 TransferWithAuthorization), two per chunk of up to 50 wallets, the Cat's part (at most 80 USDG) then the City's (at
// most 20; the facilitator settles at most 100 USDG at a time), handed over x402-style (402, then X-PAYMENT). Each is checked here
// (signature, payee, amount, time window; then one read for the balance and unused nonces), stored with the job and never shown
// publicly. The box sender settles each chunk's parts at the open, as soon as the sends return, through the City's facilitator
// (the same /verify and /settle the worker's x402Charge makes). A chunk (both its parts) is charged unless the City failed one of
// its mints (never fired, sends refused after the retry, the network's gas moving past a limit this queue checked): the buyer's
// own wallets (nonce used, unfunded, swept) and mints sent that reverted are charged. A payer whose fee could not be collected
// (either part) is refused future jobs. A whole job can be cancelled by its payer until 15 s before the open; part of a job cannot.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';
import {secp256k1} from '@noble/curves/secp256k1';
import {SEADROP, COLLECTION, MAX_WALLETS, readDrop, dropRefusal, feeAllowed, inET, planGas} from './mint-plan.mjs';

const ADDRESS = /^0x[0-9a-f]{40}$/, ZERO = '0x' + '0'.repeat(40), CHAIN = 4663n, N = secp256k1.CURVE.n;
const fail = (code, error) => Object.assign(Error(error), {code});
const big = b => b.length ? BigInt('0x' + bytesToHex(b)) : 0n;
const hex = b => '0x' + bytesToHex(b);
const word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');

// RLP, strict: canonical lengths only, so one signed transaction has exactly one reading.
export function rlpDecode(bytes) {
  const len = (at, n) => { if (n > 4 || at + n > bytes.length || bytes[at] === 0) throw fail('BAD_TX', 'not a valid RLP length'); let v = 0; for (let i = 0; i < n; i++) v = v * 256 + bytes[at + i]; return v; };
  const item = at => {
    const b = bytes[at];
    if (b === undefined) throw fail('BAD_TX', 'the transaction ends early');
    if (b < 0x80) return [bytes.subarray(at, at + 1), at + 1];
    let start, size, list = b >= 0xc0;
    const tag = list ? b - 0xc0 : b - 0x80;
    if (tag < 56) { start = at + 1; size = tag; }
    else { const n = tag - 55; start = at + 1 + n; size = len(at + 1, n); if (size < 56) throw fail('BAD_TX', 'not a canonical RLP length'); }
    const end = start + size;
    if (end > bytes.length) throw fail('BAD_TX', 'the transaction ends early');
    if (!list) { if (size === 1 && bytes[start] < 0x80) throw fail('BAD_TX', 'not canonical RLP'); return [bytes.subarray(start, end), end]; }
    const out = []; for (let p = start; p < end;) { const [v, next] = item(p); out.push(v); p = next; }
    return [out, end];
  };
  const [v, end] = item(0);
  if (end !== bytes.length) throw fail('BAD_TX', 'there are bytes after the transaction');
  return v;
}
export function rlpEncode(v) {
  const head = (n, base) => { if (n < 56) return [base + n]; const b = []; for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x % 256); return [base + 55 + b.length, ...b]; };
  if (Array.isArray(v)) { const body = v.map(rlpEncode), size = body.reduce((s, b) => s + b.length, 0), out = new Uint8Array(head(size, 0xc0).length + size);
    out.set(head(size, 0xc0)); let p = head(size, 0xc0).length; for (const b of body) { out.set(b, p); p += b.length; } return out; }
  if (v.length === 1 && v[0] < 0x80) return v;
  const h = head(v.length, 0x80), out = new Uint8Array(h.length + v.length); out.set(h); out.set(v, h.length); return out;
}
// A scalar has no leading zero byte (RLP's canonical integer); an address is 20 bytes.
const scalar = (b, what) => { if (b.length && b[0] === 0) throw fail('BAD_TX', `${what} is not a canonical number`); if (b.length > 32) throw fail('BAD_TX', `${what} is too large`); return big(b); };
export const txHash = raw => hex(keccak_256(hexToBytes(String(raw).replace(/^0x/, ''))));

// An EIP-1559 (type 2) transaction: decoded, its sender recovered. Every other type is refused: legacy, 2930, blob, and
// EIP-7702 (which would let a signature hand the wallet's code to someone else).
export function decodeMintTx(raw) {
  if (typeof raw !== 'string' || !/^0x[0-9a-f]+$/i.test(raw) || raw.length % 2 || raw.length > 4002) throw fail('BAD_TX', 'a signed transaction is 0x-prefixed hex, at most 2,000 bytes');
  const bytes = hexToBytes(raw.slice(2));
  if (bytes[0] !== 0x02) throw fail('BAD_TX', 'only EIP-1559 (type 2) transactions are taken');
  const f = rlpDecode(bytes.subarray(1));
  if (!Array.isArray(f) || f.length !== 12 || f.slice(0, 8).some(Array.isArray) || !Array.isArray(f[8]) || f.slice(9).some(Array.isArray)) throw fail('BAD_TX', 'not an EIP-1559 transaction');
  const [chainId, nonce, tip, maxFee, gas] = ['chainId', 'nonce', 'maxPriorityFeePerGas', 'maxFeePerGas', 'gas'].map((w, i) => scalar(f[i], w));
  if (f[5].length !== 20) throw fail('BAD_TX', 'the transaction has no 20-byte to address');
  const value = scalar(f[6], 'value'), yParity = scalar(f[9], 'yParity'), r = scalar(f[10], 'r'), s = scalar(f[11], 's');
  // The signature: yParity 0 or 1, 0 < r < n, and low s (nodes refuse a high-s signature, so it could never be sent).
  if (yParity > 1n) throw fail('BAD_SIGNATURE', 'yParity is 0 or 1');
  if (r <= 0n || r >= N || s <= 0n || s >= N) throw fail('BAD_SIGNATURE', 'r and s are out of range');
  if (s > N / 2n) throw fail('BAD_SIGNATURE', 'the signature has a high s');
  const unsigned = rlpEncode(f.slice(0, 9)), payload = new Uint8Array(unsigned.length + 1); payload[0] = 2; payload.set(unsigned, 1);
  let from;
  try { const pub = new secp256k1.Signature(r, s).addRecoveryBit(Number(yParity)).recoverPublicKey(keccak_256(payload)).toRawBytes(false);
    from = hex(keccak_256(pub.subarray(1)).subarray(12)); } catch { throw fail('BAD_SIGNATURE', 'the signature does not recover a sender'); }
  return {type: 2, chainId, nonce, maxPriorityFeePerGas: tip, maxFeePerGas: maxFee, gas, to: hex(f[5]), value, data: hex(f[7]),
    accessList: f[8].length, from, hash: hex(keccak_256(bytes))};
}

// mintPublic(nftContract, feeRecipient, minterIfNotPayer, quantity), exactly: the selector and four words, nothing appended.
export function readMintPublic(data) {
  const h = String(data).toLowerCase();
  if (!h.startsWith('0x161ac21f') || h.length !== 10 + 4 * 64) return null;
  const w = h.slice(10).match(/.{64}/g);
  if (!w.slice(0, 3).every(x => /^0{24}/.test(x))) return null;
  return {nft: '0x' + w[0].slice(24), feeRecipient: '0x' + w[1].slice(24), minter: '0x' + w[2].slice(24), quantity: BigInt('0x' + w[3])};
}

// One decoded transaction against the stage as read now (r from readDrop). Returns the problem, or null.
export function mintTxProblem(t, nft, r) {
  if (t.chainId !== CHAIN) return ['WRONG_CHAIN', `it is signed for chain ${t.chainId}, not Robinhood Chain (4663)`];
  if (t.to !== SEADROP) return ['WRONG_TO', `it is sent to ${t.to}, not SeaDrop (${SEADROP})`];
  const m = readMintPublic(t.data);
  if (!m) return ['BAD_CALLDATA', 'its data is not a plain SeaDrop mintPublic call'];
  if (m.nft !== nft) return ['WRONG_CONTRACT', `it mints ${m.nft}, not ${nft}`];
  if (m.minter !== ZERO) return ['BAD_CALLDATA', 'it names a minter other than its own wallet'];
  if (!feeAllowed(r, m.feeRecipient)) return ['BAD_CALLDATA', `its fee recipient ${m.feeRecipient} is not one the drop allows`];
  if (m.quantity < 1n || m.quantity > BigInt(r.drop.maxPerWallet)) return ['OVER_WALLET_CAP', `it mints ${m.quantity}; the stage allows 1 to ${r.drop.maxPerWallet} per wallet`];
  if (t.value !== m.quantity * r.drop.mintPrice) return ['WRONG_VALUE', `it pays ${t.value} wei; ${m.quantity} at the stage's price is ${m.quantity * r.drop.mintPrice} wei`];
  if (t.nonce !== 0n) return ['NONCE_NOT_ZERO', `its nonce is ${t.nonce}; a fresh wallet's mint is nonce 0`];
  if (t.accessList) return ['BAD_TX', 'it carries an access list'];
  if (t.gas < 21_000n || t.gas > 30_000_000n) return ['BAD_TX', 'its gas limit is out of range'];
  if (t.maxPriorityFeePerGas > t.maxFeePerGas) return ['BAD_TX', 'its tip is over its max fee'];
  if (r.baseFee != null && t.maxFeePerGas < r.baseFee) return ['FEE_TOO_LOW', `its max fee ${t.maxFeePerGas} is under the current base fee ${r.baseFee}`];
  return null;
}

// Decodes and checks a list of signed mints against the stage `r`. Throws the first problem, numbered from 1.
function checkTxs(raws, nft, r) {
  const txs = raws.map((raw, i) => { try { return {...decodeMintTx(raw), raw: raw.toLowerCase()}; } catch (e) { throw fail(e.code || 'BAD_TX', `transaction ${i + 1}: ${e.message}`); } });
  if (new Set(txs.map(t => t.hash)).size !== txs.length) throw fail('DUPLICATE_TX', 'The same signed transaction is in the list twice.');
  const seen = new Set(); for (const [i, t] of txs.entries()) { if (seen.has(t.from)) throw fail('DUPLICATE_SENDER', `transaction ${i + 1}: its wallet ${t.from} already signs another mint here; one mint per wallet.`); seen.add(t.from); }
  if (r) for (const [i, t] of txs.entries()) { const p = mintTxProblem(t, nft, r); if (p) throw fail(p[0], `transaction ${i + 1}: ${p[1]}.`); }
  return txs;
}
const maxQuantity = txs => txs.reduce((m, t) => { const q = readMintPublic(t.data)?.quantity ?? 1n; return q > m ? q : m; }, 1n);

/// body: {nftContract, startTime, signedTxs, cat, payment}. rpc(calls) -> results (null for a revert). One stage read; no
/// per-wallet reads. Returns {job, txs} ready to store, or {code, error}.
export async function checkMintJob(body = {}, {rpc}) {
  try {
    const nft = String(body.nftContract ?? '').toLowerCase();
    if (!ADDRESS.test(nft) || nft === ZERO) throw fail('BAD_INPUT', 'nftContract is the collection\'s 0x address on Robinhood Chain.');
    if (nft === COLLECTION) throw fail('JAZZCATS_REFUSED', 'JazzCats are never minted through this service. Mint them from your own wallet.');
    if (!Number.isSafeInteger(body.startTime) || body.startTime <= 0) throw fail('BAD_INPUT', 'startTime is the stage\'s start, in seconds since 1970 (from mint_plan).');
    const cat = body.cat; if (!Number.isSafeInteger(cat) || cat < 1 || cat > 5678) throw fail('BAD_INPUT', 'cat is the JazzCat hired for the job, 1 to 5678.');
    const payer = String(body.payment?.from ?? '').toLowerCase();
    if (!ADDRESS.test(payer) || payer === ZERO) throw fail('BAD_INPUT', 'payment.from is the main wallet that pays for the job.');
    const raws = body.signedTxs;
    if (!Array.isArray(raws) || !raws.length || raws.length > MAX_WALLETS) throw fail('BAD_INPUT', `signedTxs is a list of 1 to ${MAX_WALLETS} signed transactions.`);
    const pre = checkTxs(raws, nft, null);
    if (pre.some(t => t.from === payer)) throw fail('BAD_INPUT', 'The paying main wallet is not one of the minting wallets.');
    const r = await readDrop(nft, {rpc, probe: pre[0].from});
    const maxQ = maxQuantity(pre);
    const no = dropRefusal(r, Number(maxQ > 65535n ? 65536n : maxQ)); if (no) throw fail(no.code, no.error);
    if (r.drop.startTime !== body.startTime) throw fail('START_MISMATCH', `The stage starts at ${r.drop.startTime} (${inET(r.drop.startTime)}) on chain, not ${body.startTime}. Plan again.`);
    const txs = checkTxs(raws, nft, r);
    const q = txs.map(t => Number(readMintPublic(t.data).quantity));
    // Stale gas (KB 12-04): a mint signed under mint_plan's gas limit as it reads now is refused here, so "intrinsic gas too low" at
    // the open is the network's move, never a mint signed short. One plan reading per quantity in the job (one for a normal job).
    for (const qty of new Set(q)) {
      const i = q.indexOf(qty), g = await planGas({nft, feeRecipient: readMintPublic(txs[i].data).feeRecipient, quantity: qty, wallet: txs[i].from, r}, {rpc});
      if (!g) throw fail('SIMULATION_FAILED', 'A simulated mint reverted at the stage start, so nothing was taken. Plan again.');
      const short = txs.findIndex((t, k) => q[k] === qty && t.gas < g.limit);
      if (short >= 0) throw fail('GAS_TOO_LOW', `transaction ${short + 1}: it is signed with a gas limit of ${txs[short].gas}; mint_plan's limit now is ${g.limit}. Plan again and sign again.`);
    }
    return {job: {nft, startTime: body.startTime, cat, payer, priceWei: r.drop.mintPrice.toString(), endTime: r.drop.endTime, count: txs.length,
      nfts: q.reduce((s, x) => s + x, 0)}, txs: txs.map((t, i) => ({i, sender: t.from, hash: t.hash, raw: t.raw, quantity: q[i]}))};
  } catch (e) {
    if (e.code && typeof e.code === 'string') return {code: e.code, error: e.message};
    return {code: 'MINT_UNAVAILABLE', error: 'Could not check the mint right now. Try again in a moment.'};
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Payment. USDG on Robinhood Chain (Global Dollar) takes EIP-3009 transfer authorizations; its EIP-712 domain is
// (name "Global Dollar", version "1", chain 4663, USDG), which recomputes exactly to its DOMAIN_SEPARATOR() on chain, and its
// TRANSFER_WITH_AUTHORIZATION_TYPEHASH() is the standard one (both read 12-04). The handshake is x402's: a job sent without
// payment gets a 402 naming the chunks to pay; the same job sent again with an X-PAYMENT header (base64 JSON of an array of
// standard payloads {x402Version, scheme, network, payload: {signature, authorization}}, one per chunk, in order) is queued.
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', USDG_CHECKSUM = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
export const MINT_FACILITATOR = 'https://x402.t0ll.xyz'; // the City's facilitator on Robinhood Chain: worker.mjs FACILITATOR
export const MINT_FEE_MICRO = 2_000_000; // KB 12-04: 2 USDG per wallet, fixed
// City 20 (KB 12-04): each wallet's 2 USDG splits 1.60 to the hired Cat's wallet and 0.40 to JazzFeeFlow, the ownerless contract
// that sells what it holds for $JAZZ at auction and burns it. FEE_PARTS is also the order of a chunk's payments in X-PAYMENT.
export const JAZZ_FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
export const CAT_PART_MICRO = 1_600_000, CITY_PART_MICRO = 400_000;
export const FEE_PARTS = [['cat', CAT_PART_MICRO], ['city', CITY_PART_MICRO]];
export const partPayee = (to, catWallet) => to === 'city' ? JAZZ_FEE_FLOW : String(catWallet).toLowerCase();
const PART_NAME = {cat: 'the Cat\'s part', city: 'the City\'s part'};
// The facilitator settles at most 100 USDG at a time (it answered amount_over_limit above that, 12-04), so the fee is paid per
// chunk of at most 50 wallets (KB 12-04): two authorizations a chunk (80 and 20 USDG at most), each verified, stored and settled.
export const FACILITATOR_CEILING_MICRO = 100_000_000, CHUNK_WALLETS = 50;
export const PAY_WINDOW_S = 3600; // an authorization stays good at least an hour past the open, so the sender can settle it
export const CANCEL_CLOSES_S = 15; // a whole job can be cancelled until 15 s before the open
export const USDG_DOMAIN = {name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: USDG_CHECKSUM};
const k = s => keccak_256(typeof s === 'string' ? utf8ToBytes(s) : s);
const DOMAIN_SEPARATOR = k(hexToBytes(bytesToHex(k('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')) +
  bytesToHex(k('Global Dollar')) + bytesToHex(k('1')) + word(4663) + aw(USDG)));
const TWA_TYPEHASH = bytesToHex(k('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)'));
export const usdgDomainSeparator = () => hex(DOMAIN_SEPARATOR);

/// The fee's chunks for `count` wallets, in the order of the job's signed mints: wallets first..last (0-based, inclusive).
export const feeChunks = count => { const out = [];
  for (let first = 0, chunk = 0; first < count; first += CHUNK_WALLETS, chunk++) { const last = Math.min(count, first + CHUNK_WALLETS) - 1;
    out.push({chunk, first, last, wallets: last - first + 1, micro: (last - first + 1) * MINT_FEE_MICRO}); }
  return out; };
export const chunkOf = i => Math.floor(i / CHUNK_WALLETS);
// A stored authorization's part: chunk × 10 + its slot in the chunk (a re-signed job's chunk can hold the authorizations it
// carried and one more for each part it still owed), so a chunk's authorizations settle together. Which part one pays is its
// payee: JazzFeeFlow is the City's part, the Cat's wallet the Cat's.
export const PART_SLOTS = 10, chunkOfPart = part => Math.floor(part / PART_SLOTS);
export const partOfPayee = payTo => String(payTo).toLowerCase() === JAZZ_FEE_FLOW ? 'city' : 'cat';
/// A job's fee parts, flat, in X-PAYMENT order (chunk, then the Cat's part before the City's): {chunk, first, last, wallets, to,
/// payTo, micro, carriedMicro, owe}. carried: Map of `${chunk}:${to}` -> the micro an earlier job's authorizations carry into it.
export const feeParts = (chunks, {catWallet, carried = new Map()}) => chunks.flatMap(c => FEE_PARTS.map(([to, share]) => {
  const micro = c.wallets * share, carriedMicro = carried.get(c.chunk + ':' + to) || 0;
  return {chunk: c.chunk, first: c.first, last: c.last, wallets: c.wallets, to, payTo: partPayee(to, catWallet), micro, carriedMicro, owe: micro - carriedMicro}; }));

/// The 402 for a job (the buyer's page reads this shape, KB 12-04 "City 20"): accepts[0] holds the shared terms (x402 version 1,
/// exact, robinhood, USDG with its EIP-712 name and version, the Cat's wallet, good until an hour after the open; maxAmountRequired
/// the total asked); split names the two payees and their share a wallet; chunks lists EVERY chunk in wallet order as {index,
/// wallets, first, last, parts: [{to: 'cat', payTo, maxAmountRequired, carried}, {to: 'city', ...}]}: what each part still owes,
/// and whether an earlier job's authorization carries into it (a part fully covered owes '0'). X-PAYMENT carries one payload per
/// part that owes more than 0, by chunk index, the Cat's part before the City's. parts: feeParts(...).
/// (The v2 call, {micro} for a whole job, still works: it is read as that many wallets at 2 USDG, split, in chunks.)
export function paymentOffer({parts, chunks, micro, catWallet, startTime, now = Date.now(), resource, carriedMicro = 0, replaces = null}) {
  if (!parts) parts = feeParts(chunks || feeChunks(Math.round(micro / MINT_FEE_MICRO)), {catWallet});
  const total = parts.reduce((s, x) => s + x.owe, 0), byChunk = new Map();
  for (const x of parts) byChunk.set(x.chunk, [...(byChunk.get(x.chunk) || []), x]);
  const accepts = [{scheme: 'exact', network: 'robinhood', maxAmountRequired: String(total), resource,
    description: 'Hire a Cat to mint: 2 USDG a wallet, 1.60 to the Cat you hire and 0.40 to the City\'s $JAZZ buyback and burn (JazzFeeFlow), paid in two parts per chunk of up to 50 wallets. You pay only for mints we send; if we fail to send, you pay nothing.',
    mimeType: 'application/json', payTo: String(catWallet).toLowerCase(), maxTimeoutSeconds: Math.max(1, startTime + PAY_WINDOW_S - Math.floor(now / 1000)), asset: USDG_CHECKSUM,
    extra: {name: 'Global Dollar', version: '1'}}];
  return {x402Version: 1, error: 'Payment required', code: 'PAYMENT_REQUIRED', accepts,
    split: {cat: {payTo: partPayee('cat', catWallet), perWalletMicro: String(CAT_PART_MICRO)}, city: {payTo: JAZZ_FEE_FLOW, perWalletMicro: String(CITY_PART_MICRO)}},
    chunks: [...byChunk].map(([index, xs]) => ({index, wallets: xs[0].wallets, first: xs[0].first + 1, last: xs[0].last + 1,
      parts: xs.map(x => ({to: x.to, payTo: x.payTo, maxAmountRequired: String(x.owe), carried: (x.carriedMicro || 0) > 0}))})),
    note: `Two USDG authorizations per chunk of up to ${CHUNK_WALLETS} wallets: the Cat's part (${CAT_PART_MICRO / 1e6} a wallet, to the Cat's wallet) and the City's part (${CITY_PART_MICRO / 1e6} a wallet, to JazzFeeFlow), each under the facilitator's ${FACILITATOR_CEILING_MICRO / 1e6} USDG limit. Send them as X-PAYMENT: base64 of a JSON array of payloads, one per part whose maxAmountRequired is more than 0, by chunk index, the Cat's part before the City's.`,
    ...(replaces ? {replaces, carriedUsdg: carriedMicro / 1e6} : {})};
}

// The signer of a USDG TransferWithAuthorization (EIP-712), or null. The signature is 65 bytes r ‖ s ‖ v with v 27 or 28 and a
// low s, as USDG's own check requires.
export function authorizationSigner(a, signature) {
  const sig = String(signature || '');
  if (!/^0x[0-9a-f]{130}$/i.test(sig)) return null;
  const r = BigInt('0x' + sig.slice(2, 66)), s = BigInt('0x' + sig.slice(66, 130)), v = parseInt(sig.slice(130, 132), 16);
  if ((v !== 27 && v !== 28) || r <= 0n || r >= N || s <= 0n || s > N / 2n) return null;
  const struct = k(hexToBytes(TWA_TYPEHASH + aw(a.from) + aw(a.to) + word(a.value) + word(a.validAfter) + word(a.validBefore) + String(a.nonce).slice(2).toLowerCase()));
  const digest = k(hexToBytes('1901' + bytesToHex(DOMAIN_SEPARATOR) + bytesToHex(struct)));
  try { return hex(keccak_256(new secp256k1.Signature(r, s).addRecoveryBit(v - 27).recoverPublicKey(digest).toRawBytes(false).subarray(1)).subarray(12)); } catch { return null; }
}
// The signer of an EIP-191 personal message (personal_sign), or null.
export function messageSigner(text, signature) {
  const sig = String(signature || '');
  if (!/^0x[0-9a-f]{130}$/i.test(sig)) return null;
  const r = BigInt('0x' + sig.slice(2, 66)), s = BigInt('0x' + sig.slice(66, 130)), v = parseInt(sig.slice(130, 132), 16);
  if (![0, 1, 27, 28].includes(v) || r <= 0n || r >= N || s <= 0n || s > N / 2n) return null;
  const msg = utf8ToBytes(text), digest = k(new Uint8Array([...utf8ToBytes('\x19Ethereum Signed Message:\n' + msg.length), ...msg]));
  try { return hex(keccak_256(new secp256k1.Signature(r, s).addRecoveryBit(v % 27).recoverPublicKey(digest).toRawBytes(false).subarray(1)).subarray(12)); } catch { return null; }
}
export const cancelText = id => `New Jazz City mint job cancel ${id} on Robinhood Chain (4663)`; // the buyer's page signs this exact text

/// The X-PAYMENT header: base64 JSON of an array of standard payloads {x402Version, scheme: 'exact', network: 'robinhood' |
/// 'eip155:4663', payload: {signature, authorization}}, one per owed part in order (a single payload is taken as an array of one).
export function readPaymentHeader(header) {
  let p; try { p = JSON.parse(decodeURIComponent(escape(atob(String(header))))); } catch { throw fail('BAD_PAYMENT', 'The X-PAYMENT header is not base64 JSON.'); }
  const list = Array.isArray(p) ? p : [p];
  if (!list.length || list.length > Math.ceil(MAX_WALLETS / CHUNK_WALLETS) * FEE_PARTS.length || list.some(x => !x || typeof x !== 'object' || x.scheme !== 'exact' || !['robinhood', 'eip155:4663'].includes(x.network) ||
    !x.payload?.authorization || typeof x.payload.signature !== 'string'))
    throw fail('BAD_PAYMENT', 'X-PAYMENT is a list of exact USDG payments on Robinhood Chain: [{x402Version, scheme: "exact", network: "robinhood", payload: {signature, authorization}}, ...], one per part owed, by chunk, the Cat\'s part before the City\'s.');
  return list.map(x => ({authorization: x.payload.authorization, signature: x.payload.signature}));
}

const UINT = /^\d{1,78}$/;
/// One part's authorization: from the payer, to the part's payee (the Cat's wallet, or JazzFeeFlow for the City's part), exactly
/// the part's amount, valid from no later than the open until at least an hour after it, a 32-byte nonce, signed by the payer.
/// Returns it exactly as signed, with its signature.
export function checkAuthorizationTerms({authorization: a = {}, signature}, {payer, payTo, catWallet, to = 'cat', micro, startTime, at = ''}) {
  payTo = String(payTo ?? catWallet).toLowerCase();
  const auth = {from: String(a.from ?? '').toLowerCase(), to: String(a.to ?? '').toLowerCase(), value: String(a.value ?? ''), validAfter: String(a.validAfter ?? ''),
    validBefore: String(a.validBefore ?? ''), nonce: String(a.nonce ?? '').toLowerCase()};
  if (auth.from !== payer) throw fail('BAD_PAYMENT', `${at}the payment is from ${auth.from || 'nobody'}, not the paying wallet ${payer}.`);
  if (auth.to !== payTo) throw fail('BAD_PAYMENT', to === 'city' ? `${at}the payment pays ${auth.to || 'nobody'}; the City's part goes to JazzFeeFlow ${payTo}.`
    : `${at}the payment pays ${auth.to || 'nobody'}; the Cat's wallet is ${payTo}.`);
  if (![auth.value, auth.validAfter, auth.validBefore].every(x => UINT.test(x))) throw fail('BAD_PAYMENT', `${at}value, validAfter and validBefore are whole numbers.`);
  if (BigInt(auth.value) !== BigInt(micro)) throw fail('BAD_PAYMENT', `${at}the payment is ${Number(BigInt(auth.value)) / 1e6} USDG; ${to === 'city' ? 'the City\'s part' : 'the Cat\'s part'} asks for ${micro / 1e6} USDG.`);
  if (BigInt(auth.validAfter) > BigInt(startTime)) throw fail('BAD_PAYMENT', `${at}validAfter must be no later than the open (${startTime}).`);
  if (BigInt(auth.validBefore) < BigInt(startTime + PAY_WINDOW_S)) throw fail('BAD_PAYMENT', `${at}validBefore must be at least ${startTime + PAY_WINDOW_S}, an hour after the open.`);
  if (!/^0x[0-9a-f]{64}$/.test(auth.nonce)) throw fail('BAD_PAYMENT', `${at}the nonce is 32 random bytes.`);
  if (authorizationSigner(auth, signature) !== payer) throw fail('BAD_PAYMENT', `${at}the payment signature is not the paying wallet's.`);
  return {authorization: {from: String(a.from), to: String(a.to), value: auth.value, validAfter: auth.validAfter, validBefore: auth.validBefore, nonce: String(a.nonce)}, signature: String(signature)};
}
/// Each owed part's authorization (in the order of `owed`: by chunk, the Cat's part before the City's, each to its payTo for its
/// `owe`), then one read: the payer's USDG balance covers them all and no nonce is used.
export async function checkAuthorizations(payments, {payer, owed, startTime, rpc, reservedMicro = 0}) {
  if (payments.length !== owed.length) throw fail('BAD_PAYMENT', `Send ${owed.length} payment${owed.length === 1 ? '' : 's'}, one per part the 402 lists as owing more than 0, by chunk, the Cat's part before the City's; ${payments.length} came.`);
  const ok = payments.map((p, i) => checkAuthorizationTerms(p, {payer, payTo: owed[i].payTo, to: owed[i].to, micro: owed[i].owe, startTime,
    at: `payment ${i + 1} (wallets ${owed[i].first + 1}-${owed[i].last + 1}, ${PART_NAME[owed[i].to]}): `}));
  const nonces = ok.map(p => p.authorization.nonce.toLowerCase());
  if (new Set(nonces).size !== nonces.length) throw fail('BAD_PAYMENT', 'Each payment needs its own random nonce.');
  const total = owed.reduce((s, c) => s + c.owe, 0);
  const [bal, ...states] = await rpc([['eth_call', [{to: USDG, data: '0x70a08231' + aw(payer)}, 'latest']], ...nonces.map(n => ['eth_call', [{to: USDG, data: '0xe94a0102' + aw(payer) + n.slice(2)}, 'latest']])]);
  if (typeof bal !== 'string' || bal.length < 3) throw fail('MINT_UNAVAILABLE', 'Could not read the paying wallet\'s USDG balance. Try again in a moment.');
  // The balance must cover this job and the payer's other waiting jobs (reservedMicro), so one wallet can't promise the same USDG twice.
  if (BigInt(bal) < BigInt(total + reservedMicro)) throw fail('BAD_PAYMENT', `The paying wallet holds ${Number(BigInt(bal)) / 1e6} USDG; the job needs ${total / 1e6} USDG${reservedMicro ? ` on top of ${reservedMicro / 1e6} USDG already promised to its other waiting jobs` : ''}.`);
  if (states.some(x => typeof x !== 'string' || BigInt(x || '0x0') !== 0n)) throw fail('BAD_PAYMENT', 'A payment authorization is already used or cancelled on USDG. Sign a fresh one.');
  return ok;
}

/// The facilitator calls the sender makes to settle one stored chunk: the body the worker's x402Charge sends (x402 version 1,
/// exact, robinhood, USDG with its EIP-712 name and version), to /verify then /settle. Pure.
export function settlementRequest({authorization, signature}, {job, origin = 'https://njc-tx-explain.departmentofjazz.workers.dev'}) {
  const body = {x402Version: 1, paymentPayload: {x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature, authorization}},
    paymentRequirements: {scheme: 'exact', network: 'robinhood', maxAmountRequired: String(authorization.value), resource: `${origin}/mint/jobs/${job}`,
      description: `New Jazz City mint job ${job}: its mints were sent at the open`, mimeType: 'application/json', payTo: authorization.to, maxTimeoutSeconds: 300,
      asset: USDG_CHECKSUM, extra: {name: 'Global Dollar', version: '1'}}};
  return {verify: MINT_FACILITATOR + '/verify', settle: MINT_FACILITATOR + '/settle', body};
}
/// The direct path, not wired: USDG.transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s) calldata.
export function transferWithAuthorizationData({authorization: a, signature}) {
  const s = String(signature).slice(2);
  return '0xe3ee160e' + aw(a.from) + aw(a.to) + word(a.value) + word(a.validAfter) + word(a.validBefore) + String(a.nonce).slice(2).toLowerCase() +
    word(parseInt(s.slice(128, 130), 16)) + s.slice(0, 64) + s.slice(64, 128);
}

// ---------------------------------------------------------------------------------------------------------------------------
export const MINT_SQL = [
  `CREATE TABLE IF NOT EXISTS njc_mint_jobs(id TEXT PRIMARY KEY, nft TEXT NOT NULL, start_time INTEGER NOT NULL, end_time INTEGER NOT NULL,
    cat INTEGER NOT NULL, payer TEXT NOT NULL, pay_to TEXT NOT NULL, fee_micro INTEGER NOT NULL, payment TEXT NOT NULL, price_wei TEXT NOT NULL,
    count INTEGER NOT NULL, nfts INTEGER NOT NULL, status TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS njc_mint_txs(job TEXT NOT NULL, i INTEGER NOT NULL, sender TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, raw TEXT NOT NULL,
    quantity INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, block INTEGER, fee TEXT, PRIMARY KEY(job, i))`,
  'CREATE INDEX IF NOT EXISTS njc_mint_jobs_due ON njc_mint_jobs(status, start_time)',
  'CREATE INDEX IF NOT EXISTS njc_mint_txs_sender ON njc_mint_txs(sender, status)',
  // migrations/0025-mint-pay.sql: one row per stored payment authorization (part = the fee chunk)
  `CREATE TABLE IF NOT EXISTS njc_mint_pay(job TEXT NOT NULL, part INTEGER NOT NULL, payer TEXT NOT NULL, nonce TEXT NOT NULL, value_micro INTEGER NOT NULL,
    pay_to TEXT NOT NULL, valid_before INTEGER NOT NULL, auth TEXT NOT NULL, status TEXT NOT NULL, tx TEXT, error TEXT, updated_at INTEGER NOT NULL,
    PRIMARY KEY(job, part), UNIQUE(payer, nonce))`,
  // migrations/0026-mint-refused.sql: paying wallets whose fee could not be collected
  'CREATE TABLE IF NOT EXISTS njc_mint_refused(payer TEXT PRIMARY KEY, reason TEXT NOT NULL, job TEXT NOT NULL, at INTEGER NOT NULL)'];
// migrations/0026: the per-wallet fee reason. Tables made by 0024 lack it; adding it twice fails harmlessly, so its error is ignored.
const MINT_ALTER = ['ALTER TABLE njc_mint_txs ADD COLUMN fee TEXT'];
let ensured = null;
const ensure = db => { if (ensured?.db !== db) ensured = {db, done: (async () => { for (const s of MINT_SQL) await db.prepare(s).run();
  for (const s of MINT_ALTER) await db.prepare(s).run().catch(() => {}); })()}; return ensured.done.catch(e => { ensured = null; throw e; }); };
// Every write is one batch (one transaction). D1 caps bound parameters per statement (100), so the mints go in multi-row INSERTs of
// as many rows as fit: TX_ROW_PARAMS bound values a row (job, i, sender, hash, raw, quantity; status is a literal).
const many = async (db, stmts) => db.batch ? db.batch(stmts) : Promise.all(stmts.map(s => s.run()));
export const D1_MAX_PARAMS = 100, TX_ROW_PARAMS = 6, TX_ROWS_PER_INSERT = Math.floor(D1_MAX_PARAMS / TX_ROW_PARAMS);
export function txInserts(db, id, txs) {
  const out = [];
  for (let i = 0; i < txs.length; i += TX_ROWS_PER_INSERT) { const part = txs.slice(i, i + TX_ROWS_PER_INSERT);
    out.push(db.prepare(`INSERT INTO njc_mint_txs(job,i,sender,hash,raw,quantity,status) VALUES ${part.map(() => "(?,?,?,?,?,?,'queued')").join(',')}`)
      .bind(...part.flatMap(t => [id, t.i, t.sender, t.hash, t.raw, t.quantity]))); }
  return out;
}
const JOB_STATUS = new Set(['firing', 'sent', 'done', 'aborted']);
const TX_STATUS = new Set(['queued', 'resign_needed', 'sent', 'minted', 'reverted', 'failed', 'skipped', 'pending']);
const PAY_STATUS = new Set(['settled', 'failed', 'void', 'waived']);
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'payment-required', ...headers}});
const b64 = o => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
// The sender's shared secret, compared by digest so the comparison takes the same time however much matches.
const sameSecret = (got, want) => { if (!want || typeof got !== 'string') return false; const a = sha256(utf8ToBytes(got)), b = sha256(utf8ToBytes('Bearer ' + want)); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i]; return d === 0; };
export const OPEN_CAP = 500; // wallets per drop open, across every waiting job (KB 12-04)
export const CLOSES_S = 90; // jobs and replacements close 90 s before the open: the sender fetches a job about a minute before it
export const PARTIAL_CANCEL = 'Cancelling part of a job doesn\'t lower the fee; cancel the whole job to pay nothing.';
const MAX_PAY_ROWS = Math.ceil(MAX_WALLETS / CHUNK_WALLETS) * PART_SLOTS; // every authorization a job can hold

/// /mint/jobs (POST: a job, or with `replaces` a re-signed job taking an earlier one's place), /mint/jobs/{id} (GET, status only),
/// /mint/jobs/{id}/cancel (POST, the payer's signature); /mint/jobs/due, /mint/jobs/queued and /mint/jobs/report (the box,
/// Bearer MINT_SENDER_SECRET). Dark unless MINT_JOBS is 'on'. deps: {rpc, catWallet(cat) -> 0x, now() -> ms}
export async function mintJobsRoute(req, env, {rpc, catWallet, now = Date.now} = {}) {
  if (env?.MINT_JOBS !== 'on') return json({error: 'Mint jobs are not open yet.'}, 404);
  const db = env.QDB; if (!db) return json({error: 'Mint jobs are unavailable right now.'}, 503);
  const url = new URL(req.url), path = url.pathname, sec = () => Math.floor(now() / 1000);
  const readBody = async () => { const text = await req.text(); if (text.length > 600_000) throw fail('BAD_INPUT', 'The request is too large.'); try { return JSON.parse(text); } catch { throw fail('BAD_INPUT', 'Send JSON.'); } };
  if (path === '/mint/jobs' && req.method === 'POST') {
    let body; try { body = await readBody(); } catch (e) { return json({code: e.code, error: e.message}, 400); }
    const checked = await checkMintJob(body, {rpc});
    if (checked.code) return json(checked, checked.code === 'MINT_UNAVAILABLE' ? 503 : 400);
    const {job, txs} = checked;
    if (job.startTime < sec() + CLOSES_S) return json({code: 'TOO_LATE', error: 'Jobs are taken until 90 seconds before the open.'}, 400);
    await ensure(db);
    const refused = await db.prepare('SELECT reason FROM njc_mint_refused WHERE payer=?').bind(job.payer).first();
    if (refused) return json({code: 'PAYER_REFUSED', error: `This wallet can't hire a Cat to mint: ${refused.reason}`}, 403);
    let payTo; try { payTo = String(await catWallet(job.cat)).toLowerCase(); } catch { payTo = ''; }
    if (!ADDRESS.test(payTo)) return json({code: 'BAD_INPUT', error: `JazzCat #${job.cat} has no wallet to be paid into yet.`}, 400);
    const id = bytesToHex(keccak_256(utf8ToBytes([job.nft, job.startTime, ...txs.map(t => t.hash).sort()].join(':')))).slice(0, 32);
    const existing = await db.prepare('SELECT status, payment FROM njc_mint_jobs WHERE id=?').bind(id).first();
    if (existing) return json({job: id, status: existing.status, existing: true, payment: {status: existing.payment}, check: `${url.origin}/mint/jobs/${id}`});
    // A replacement (re-signed mints, KB 12-04): only the original payer, only a waiting job for the same drop. Its wallets are freed
    // for the new job. Per part (City 20: the Cat's, the City's), a chunk's authorizations carry over when they pay that part's payee
    // (the same Cat's wallet; JazzFeeFlow), last an hour past the open and add up to no more than the part's fee (an authorization
    // moves its full amount); the part then owes the rest, and a part fully covered owes 0 and keeps its old authorization live.
    const chunks = feeChunks(job.count);
    let old = null; const carry = new Map(), voids = []; // carry: `${chunk}:${to}` -> the old job's rows
    if (body.replaces != null) {
      if (!/^[0-9a-f]{32}$/.test(String(body.replaces))) return json({code: 'BAD_INPUT', error: 'replaces is the id of the job these mints replace.'}, 400);
      old = await db.prepare('SELECT id,nft,start_time,payer,status FROM njc_mint_jobs WHERE id=?').bind(body.replaces).first();
      if (!old) return json({code: 'NOT_FOUND', error: 'The job to replace was not found.'}, 404);
      if (old.payer !== job.payer) return json({code: 'NOT_PAYER', error: 'Only the wallet that paid for a job can replace it.'}, 403);
      if (old.status !== 'queued') return json({code: 'NOT_QUEUED', error: `The job to replace is ${old.status}; only a waiting job can be replaced.`}, 409);
      if (old.nft !== job.nft) return json({code: 'BAD_INPUT', error: 'A replacement mints the same collection as the job it replaces.'}, 400);
      const {results: parts} = await db.prepare(`SELECT part,value_micro,valid_before,pay_to FROM njc_mint_pay WHERE job=? AND status='authorized' ORDER BY part`).bind(old.id).all();
      const byPart = new Map();
      for (const p of parts) {
        const to = p.pay_to === JAZZ_FEE_FLOW ? 'city' : p.pay_to === payTo ? 'cat' : null;
        if (!to) voids.push([p, 'it pays another Cat\'s wallet than the replacement']);
        else if (p.valid_before < job.startTime + PAY_WINDOW_S) voids.push([p, 'it ends before an hour after the replacement\'s open']);
        else { const key = chunkOfPart(p.part) + ':' + to; byPart.set(key, [...(byPart.get(key) || []), p]); } }
      for (const [key, rows] of byPart) { const [c, to] = key.split(':'), sum = rows.reduce((s, p) => s + Number(p.value_micro), 0), share = to === 'city' ? CITY_PART_MICRO : CAT_PART_MICRO;
        if (!chunks[Number(c)] || sum > chunks[Number(c)].wallets * share) voids.push(...rows.map(p => [p, `it is more than ${PART_NAME[to]} of that chunk of the replacement owes`]));
        else carry.set(key, rows); }
      // A chunk's authorizations share PART_SLOTS part numbers: one that would need more (carried plus new) starts over, signed fresh.
      for (const c of chunks) { const keys = FEE_PARTS.map(([to]) => c.chunk + ':' + to), held = keys.flatMap(k => carry.get(k) || []);
        const fresh = FEE_PARTS.filter(([to, share]) => c.wallets * share > (carry.get(c.chunk + ':' + to) || []).reduce((s, p) => s + Number(p.value_micro), 0)).length;
        if (held.length + fresh > PART_SLOTS) for (const k of keys) { voids.push(...(carry.get(k) || []).map(p => [p, 'too many authorizations would carry into that chunk; it is signed fresh'])); carry.delete(k); } }
    }
    // One open, at most OPEN_CAP wallets across every waiting job (the official node's window holds about 500 sends): this job's
    // wallets on top of those already waiting for the same drop's open (the job it replaces not counted).
    const waiting = await db.prepare(`SELECT COUNT(*) AS n FROM njc_mint_txs t JOIN njc_mint_jobs j ON j.id=t.job WHERE j.status='queued' AND j.nft=? AND j.start_time=?
      AND t.status IN ('queued','resign_needed') AND j.id<>?`).bind(job.nft, job.startTime, old?.id || '').first();
    const already = Number(waiting?.n || 0);
    if (already + txs.length > OPEN_CAP) return json({code: 'OPEN_FULL', error: already >= OPEN_CAP
      ? `This drop's open is full: ${already} wallets are already waiting to mint it with New Jazz City (at most ${OPEN_CAP}).`
      : `This drop's open has room for ${OPEN_CAP - already} more wallets with New Jazz City (${already} of ${OPEN_CAP} are waiting); this job has ${txs.length}. Send ${OPEN_CAP - already} or fewer.`}, 409);
    const all = feeParts(chunks, {catWallet: payTo, carried: new Map([...carry].map(([k, rows]) => [k, rows.reduce((s, p) => s + Number(p.value_micro), 0)]))});
    const carriedMicro = all.reduce((s, x) => s + x.carriedMicro, 0), owed = all.filter(x => x.owe > 0);
    let paid = [];
    if (owed.length) {
      const header = req.headers.get('x-payment');
      const offer = paymentOffer({parts: all, catWallet: payTo, startTime: job.startTime, now: now(), resource: url.origin + '/mint/jobs', carriedMicro, replaces: old?.id || null});
      if (!header) return json(offer, 402, {'payment-required': b64(offer)});
      const reserved = await db.prepare(`SELECT COALESCE(SUM(p.value_micro), 0) AS n FROM njc_mint_pay p JOIN njc_mint_jobs j ON j.id=p.job
        WHERE p.payer=? AND p.status='authorized' AND j.status='queued' AND j.id<>?`).bind(job.payer, old?.id || '').first();
      try { paid = await checkAuthorizations(readPaymentHeader(header), {payer: job.payer, owed, startTime: job.startTime, rpc, reservedMicro: Number(reserved?.n || 0)}); }
      catch (e) { const code = typeof e.code === 'string' ? e.code : 'MINT_UNAVAILABLE';
        return code === 'MINT_UNAVAILABLE' ? json({code, error: 'Could not check the payment right now. Try again in a moment.'}, 503) : json({...offer, code, error: e.message}, 402, {'payment-required': b64({...offer, error: e.message})}); }
      const used = await db.prepare(`SELECT job FROM njc_mint_pay WHERE payer=? AND nonce IN (${paid.map(() => '?').join(',')}) LIMIT 1`)
        .bind(job.payer, ...paid.map(p => String(p.authorization.nonce).toLowerCase())).first();
      if (used) return json({code: 'BAD_PAYMENT', error: 'A payment authorization is already on another job. Sign a fresh one.'}, 409);
    }
    // A wallet already waiting in another job would be sent twice; its second copy could only fail. Batches of 90 (D1 binds).
    // The job being replaced is not "another job": its wallets are freed below, in the same batch.
    for (let i = 0; i < txs.length; i += 90) { const part = txs.slice(i, i + 90);
      const hit = await db.prepare(`SELECT t.sender FROM njc_mint_txs t JOIN njc_mint_jobs j ON j.id=t.job WHERE j.status='queued' AND t.status IN ('queued','resign_needed')
        AND t.job<>? AND t.sender IN (${part.map(() => '?').join(',')}) LIMIT 1`).bind(old?.id || '', ...part.map(t => t.sender)).first();
      if (hit) return json({code: 'DUPLICATE_SENDER', error: `The wallet ${hit.sender} is already waiting in another job.`}, 409); }
    // Part numbers: per chunk, the carried authorizations first (the Cat's, then the City's), then one for each part still owed.
    const moves = [], slotOf = new Map();
    for (const c of chunks) { let k = 0;
      for (const [to] of FEE_PARTS) for (const p of carry.get(c.chunk + ':' + to) || []) moves.push([p, c.chunk * PART_SLOTS + k++]);
      for (const x of owed) if (x.chunk === c.chunk) slotOf.set(x.chunk + ':' + x.to, c.chunk * PART_SLOTS + k++); }
    const at = now(), stmts = [];
    if (old) {
      // The old job is never sent or settled: its rows are freed first (a re-signed mint may repeat an unchanged one, so its hash
      // is released too), its carried chunks move to the new job (never settled under the old one), the rest are void.
      stmts.push(db.prepare(`UPDATE njc_mint_jobs SET status='replaced', payment=?, note=?, updated_at=? WHERE id=?`).bind(carry.size ? 'moved to ' + id : 'void', 'replaced by ' + id, at, old.id),
        db.prepare(`UPDATE njc_mint_txs SET status='replaced', hash=hash || ':replaced' WHERE job=?`).bind(old.id),
        ...moves.map(([p, part]) => db.prepare('UPDATE njc_mint_pay SET job=?, part=?, updated_at=? WHERE job=? AND part=?').bind(id, part, at, old.id, p.part)),
        ...voids.map(([p, why]) => db.prepare(`UPDATE njc_mint_pay SET status='void', error=?, updated_at=? WHERE job=? AND part=?`).bind(why, at, old.id, p.part)));
    }
    stmts.push(db.prepare(`INSERT INTO njc_mint_jobs(id,nft,start_time,end_time,cat,payer,pay_to,fee_micro,payment,price_wei,count,nfts,status,note,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'authorized',?,?,?,'queued',?,?,?)`).bind(id, job.nft, job.startTime, job.endTime, job.cat, job.payer, payTo, job.count * MINT_FEE_MICRO, job.priceWei,
      job.count, job.nfts, old ? `replaces ${old.id}` : null, at, at), ...txInserts(db, id, txs),
      ...paid.map((p, k) => db.prepare(`INSERT INTO njc_mint_pay(job,part,payer,nonce,value_micro,pay_to,valid_before,auth,status,updated_at) VALUES(?,?,?,?,?,?,?,?,'authorized',?)`)
        .bind(id, slotOf.get(owed[k].chunk + ':' + owed[k].to), job.payer, String(p.authorization.nonce).toLowerCase(), owed[k].owe, owed[k].payTo, Number(p.authorization.validBefore), JSON.stringify(p), at)));
    // One transaction: a signed mint already stored in another job (its hash is unique) refuses the whole job, nothing half-written.
    try { await many(db, stmts); }
    catch (e) { if (/UNIQUE/i.test(String(e?.message))) return json({code: 'DUPLICATE_TX', error: 'One of these signed mints is already stored in another job. Sign it again.'}, 409); throw e; }
    return json({job: id, status: 'queued', mints: job.count, nfts: job.nfts, startTime: job.startTime, startsAt: inET(job.startTime), ...(old ? {replaces: old.id} : {}),
      payment: {status: 'authorized', usdg: job.count * MINT_FEE_MICRO / 1e6, to: payTo, chunks: chunks.length,
        split: {cat: {to: payTo, usdg: job.count * CAT_PART_MICRO / 1e6}, city: {to: JAZZ_FEE_FLOW, usdg: job.count * CITY_PART_MICRO / 1e6}}, ...(carriedMicro ? {carriedUsdg: carriedMicro / 1e6} : {}),
        settles: 'per chunk of up to 50 wallets, both parts together, at the open. You pay only for mints we send; if we fail to send, you pay nothing.'},
      check: `${url.origin}/mint/jobs/${id}`, cancel: {url: `${url.origin}/mint/jobs/${id}/cancel`, sign: cancelText(id), note: PARTIAL_CANCEL},
      note: 'Keep each wallet unused until the open: its mint is signed at nonce 0. Check the job now and then: if it says resign_needed, sign the mints again and send them with replaces set to this job.'}, 201);
  }
  if (path === '/mint/jobs/due' || path === '/mint/jobs/queued' || path === '/mint/jobs/report') {
    if (!sameSecret(req.headers.get('authorization'), env.MINT_SENDER_SECRET)) return json({error: 'unauthorized'}, 401);
    await ensure(db);
    const t = sec();
    const withTxs = async (rows, pay) => { const jobs = [];
      for (const j of rows) { const {results: tx} = await db.prepare('SELECT i,sender,hash,raw,quantity,status,error FROM njc_mint_txs WHERE job=? ORDER BY i').bind(j.id).all();
        const payment = pay ? (await db.prepare(`SELECT part,auth,value_micro,payer FROM njc_mint_pay WHERE job=? AND status='authorized' ORDER BY part`).bind(j.id).all()).results
          .map(p => ({part: p.part, valueMicro: p.value_micro, ...JSON.parse(p.auth)})) : undefined;
        jobs.push({id: j.id, nftContract: j.nft, startTime: j.start_time, endTime: j.end_time, mintPriceWei: j.price_wei, count: j.count, txs: tx, ...(pay ? {feeMicro: j.fee_micro, payer: j.payer, payment} : {})}); }
      return jobs; };
    if (path === '/mint/jobs/due' && req.method === 'GET') {
      // Due: queued, starting within the next minute (or up to ten minutes ago, for a sender that was down at the open).
      const within = Math.min(Math.max(Number(url.searchParams.get('within')) || 60, 1), 300);
      const {results: rows} = await db.prepare(`SELECT id,nft,start_time,end_time,price_wei,count,fee_micro,payer FROM njc_mint_jobs WHERE status='queued' AND start_time<=? AND start_time>=?
        ORDER BY start_time LIMIT 20`).bind(t + within, t - 600).all();
      return json({now: t, jobs: await withTxs(rows, true)});
    }
    if (path === '/mint/jobs/queued' && req.method === 'GET') {
      // For the re-simulation: queued jobs that open later than the replace window, soonest first. No payment details.
      const {results: rows} = await db.prepare(`SELECT id,nft,start_time,end_time,price_wei,count FROM njc_mint_jobs WHERE status='queued' AND start_time>? ORDER BY start_time LIMIT 50`)
        .bind(t + CLOSES_S).all();
      return json({now: t, jobs: await withTxs(rows, false)});
    }
    if (path === '/mint/jobs/report' && req.method === 'POST') {
      let b; try { b = await readBody(); } catch (e) { return json({error: e.message}, 400); }
      // A job status (firing, sent, done, aborted), per-mint statuses with their fee reason (charge or waive), payment results per
      // chunk, and whether the payer goes on the refusal list (a fee that could not be collected).
      if (!/^[0-9a-f]{32}$/.test(String(b?.job)) || (b.status != null && !JOB_STATUS.has(b.status))) return json({error: 'job, and optionally status (firing, sent, done or aborted)'}, 400);
      const rows = Array.isArray(b.txs) ? b.txs.slice(0, MAX_WALLETS) : [], pays = Array.isArray(b.payment) ? b.payment.slice(0, MAX_PAY_ROWS) : [];
      if (rows.some(x => !/^0x[0-9a-f]{64}$/.test(String(x?.hash)) || !TX_STATUS.has(x?.status) || (x.fee != null && !/^(charge|waive):/.test(String(x.fee))))) return json({error: 'each tx is {hash, status, error?, block?, fee?: "charge: …" | "waive: …"}'}, 400);
      if (pays.some(x => !Number.isSafeInteger(x?.part) || !PAY_STATUS.has(x?.status) || (x.tx != null && !/^0x[0-9a-f]{64}$/i.test(String(x.tx))))) return json({error: 'each payment is {part, status: settled|failed|void|waived, tx?, error?, refuse?}'}, 400);
      // A job moves only along its own path, so a report can never revive a cancelled or replaced job: firing only from queued;
      // sent from firing; done from firing or sent; aborted from queued or firing. `applied` says whether it moved: the sender fires
      // and settles only a job whose firing report applied.
      const FROM = {firing: ['queued'], sent: ['firing', 'sent'], done: ['firing', 'sent'], aborted: ['queued', 'firing']};
      const clean = v => v == null ? null : String(v).replace(/[\r\n\t]+/g, ' ').slice(0, 200);
      const at = now(), stmts = [];
      if (b.status) stmts.push(db.prepare(`UPDATE njc_mint_jobs SET status=?, note=COALESCE(?, note), updated_at=? WHERE id=? AND status IN (${FROM[b.status].map(() => '?').join(',')})`)
        .bind(b.status, b.note == null ? null : String(b.note).slice(0, 300), at, b.job, ...FROM[b.status]));
      // Replaced or cancelled rows stay so: a late report never brings their mints back.
      stmts.push(...rows.map(x => db.prepare(`UPDATE njc_mint_txs SET status=?, error=?, block=?, fee=COALESCE(?, fee) WHERE job=? AND hash=? AND status NOT IN ('replaced','cancelled')`)
        .bind(x.status, clean(x.error), Number.isSafeInteger(x.block) ? x.block : null, clean(x.fee), b.job, x.hash)));
      stmts.push(...pays.map(x => db.prepare(`UPDATE njc_mint_pay SET status=?, tx=?, error=?, updated_at=? WHERE job=? AND part=? AND status='authorized'`)
        .bind(x.status, x.tx ?? null, x.error == null ? null : String(x.error).slice(0, 200), at, b.job, x.part)));
      const refuse = pays.find(x => x.refuse === true);
      if (refuse) stmts.push(db.prepare(`INSERT OR IGNORE INTO njc_mint_refused(payer,reason,job,at) SELECT payer, ?, ?, ? FROM njc_mint_jobs WHERE id=?`)
        .bind('an earlier job\'s fee from it could not be collected (' + String(refuse.error || 'refused').slice(0, 120) + ').', b.job, at, b.job));
      // A part that failed beside one that settled (City 20: the Cat's settled, the City's not, or the other way) is 'partly collected'.
      if (pays.length) stmts.push(db.prepare(`UPDATE njc_mint_jobs SET payment=CASE
        WHEN NOT EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status<>'settled') THEN 'settled'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='failed') AND EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='settled') THEN 'partly collected'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='failed') THEN 'not collected'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='settled') THEN 'partly settled'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='waived') THEN 'waived' ELSE 'void' END, updated_at=?2 WHERE id=?1`).bind(b.job, at));
      if (!stmts.length) return json({error: 'nothing to report'}, 400);
      const res = await many(db, stmts);
      const applied = b.status ? Number(res?.[0]?.meta?.changes ?? 0) > 0 : undefined;
      return json({ok: true, job: b.job, ...(b.status ? {applied} : {}), txs: rows.length, payment: pays.length, ...(refuse ? {refused: true} : {})});
    }
    return json({error: 'Not found'}, 404);
  }
  const cancel = /^\/mint\/jobs\/([0-9a-f]{32})\/cancel$/.exec(path);
  if (cancel && req.method === 'POST') {
    // A whole job, by its payer's signature over cancelText(id), until 15 s before the open. Never sent or settled after.
    let b; try { b = await readBody(); } catch (e) { return json({code: e.code, error: e.message}, 400); }
    // {from, message, signature}: message is cancelText(id) exactly, signed (personal_sign) by from, the job's payer.
    if (b?.wallets != null) return json({code: 'PARTIAL_CANCEL', error: PARTIAL_CANCEL}, 400);
    await ensure(db);
    const j = await db.prepare('SELECT id,start_time,payer,status FROM njc_mint_jobs WHERE id=?').bind(cancel[1]).first();
    if (!j) return json({error: 'No such job.'}, 404);
    if (b?.message != null && b.message !== cancelText(j.id)) return json({code: 'BAD_INPUT', error: `Sign exactly "${cancelText(j.id)}".`}, 400);
    if ((b?.from != null && String(b.from).toLowerCase() !== j.payer) || messageSigner(cancelText(j.id), b?.signature) !== j.payer)
      return json({code: 'NOT_PAYER', error: `Sign "${cancelText(j.id)}" with the wallet that paid for the job.`}, 403);
    if (j.status !== 'queued') return json({code: 'NOT_QUEUED', error: `The job is ${j.status}; only a waiting job can be cancelled.`}, 409);
    if (j.start_time < sec() + CANCEL_CLOSES_S) return json({code: 'TOO_LATE', error: 'Cancelling closes 15 seconds before the open.'}, 409);
    const at = now();
    await many(db, [db.prepare(`UPDATE njc_mint_jobs SET status='cancelled', payment='void', note='cancelled by the payer', updated_at=? WHERE id=? AND status='queued'`).bind(at, j.id),
      db.prepare(`UPDATE njc_mint_txs SET status='cancelled' WHERE job=?`).bind(j.id),
      db.prepare(`UPDATE njc_mint_pay SET status='void', error='the job was cancelled by the payer', updated_at=? WHERE job=? AND status='authorized'`).bind(at, j.id)]);
    return json({job: j.id, status: 'cancelled', payment: 'void', note: 'Nothing will be sent and nothing charged. Your payment authorizations are never settled; they lapse at their validBefore.'});
  }
  const m = /^\/mint\/jobs\/([0-9a-f]{32})$/.exec(path);
  if (m && req.method === 'GET') {
    await ensure(db);
    const j = await db.prepare('SELECT id,nft,start_time,cat,payment,count,nfts,status,note FROM njc_mint_jobs WHERE id=?').bind(m[1]).first();
    if (!j) return json({error: 'No such job.'}, 404);
    const {results} = await db.prepare('SELECT status, COUNT(*) AS n FROM njc_mint_txs WHERE job=? GROUP BY status').bind(m[1]).all();
    const {results: fees} = await db.prepare(`SELECT substr(fee, 1, instr(fee, ':') - 1) AS kind, COUNT(*) AS n FROM njc_mint_txs WHERE job=? AND fee IS NOT NULL GROUP BY kind`).bind(m[1]).all();
    const {results: attention} = await db.prepare(`SELECT sender,status,error,fee FROM njc_mint_txs WHERE job=? AND (status IN ('resign_needed','skipped','failed','reverted') OR error IS NOT NULL OR fee LIKE 'waive:%') ORDER BY i LIMIT 500`).bind(m[1]).all();
    // One spelling for the buyer's page: a waiting job any of whose mints must be signed again is status resign_needed, with the reason.
    const {results: payRows} = await db.prepare('SELECT pay_to, status, SUM(value_micro) AS micro FROM njc_mint_pay WHERE job=? GROUP BY pay_to, status').bind(m[1]).all();
    const paidParts = {}; for (const r of payRows || []) { const to = partOfPayee(r.pay_to); (paidParts[to] ||= {to: r.pay_to})[r.status] = Number(r.micro) / 1e6; }
    const resign = j.status === 'queued' ? attention.filter(x => x.status === 'resign_needed') : [];
    const reason = resign.length ? `${resign.length} of ${j.count} mints need signing again: ${resign[0].error || 'the network moved since they were signed.'}` : null;
    // The status only: never a signed transaction or a payment signature, before or after the open.
    return json({job: j.id, nftContract: j.nft, startTime: j.start_time, startsAt: inET(j.start_time), cat: j.cat, mints: j.count, nfts: j.nfts,
      status: resign.length ? 'resign_needed' : j.status, ...(reason ? {reason} : {}), payment: j.payment, ...(Object.keys(paidParts).length ? {feeParts: paidParts} : {}), ...(j.note ? {note: j.note} : {}),
      txs: Object.fromEntries(results.map(x => [x.status, Number(x.n)])), ...(fees.length ? {fee: Object.fromEntries(fees.map(x => [x.kind === 'charge' ? 'charged' : 'waived', Number(x.n)]))} : {}),
      ...(attention.length ? {attention: attention.map(x => ({wallet: x.sender, status: x.status, reason: x.error, ...(x.fee ? {fee: x.fee} : {})}))} : {}),
      ...(j.status === 'queued' ? {cancel: {sign: cancelText(j.id), until: j.start_time - CANCEL_CLOSES_S, note: PARTIAL_CANCEL}} : {})});
  }
  return json({error: 'Not found'}, 404);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Where the fee shows (City 20, KB 12-04). Settled parts only: an authorization not yet settled (or waived, void, failed) is
// never pay. Tables made lazily (ensure) may not exist yet on a database that never took a job: that reads as none.
const noTable = e => /no such table/i.test(String(e?.message || e));
const usdgText = micro => (micro / 1e6).toFixed(2);

/// The hired Cat's job pay from mint jobs, for its record: every settled authorization that paid this Cat's wallet (1.60 USDG a
/// wallet minted), with its job and transaction. house: payer wallets that are the City's own (their jobs are listed apart, never
/// as pay). db: D1.
export async function mintJobPay(db, {cat, wallet, house = []}) {
  let rows = [];
  try { rows = (await db.prepare(`SELECT p.job, p.value_micro, p.tx, p.updated_at, j.nft, j.payer FROM njc_mint_pay p JOIN njc_mint_jobs j ON j.id=p.job
    WHERE j.cat=? AND p.status='settled' AND p.pay_to=? ORDER BY p.updated_at, p.job, p.part`).bind(Number(cat), String(wallet).toLowerCase()).all()).results || []; }
  catch (e) { if (!noTable(e)) throw e; }
  const own = new Set(house.map(a => String(a).toLowerCase())), outside = rows.filter(r => !own.has(r.payer)), cz = rows.filter(r => own.has(r.payer));
  const sum = rs => rs.reduce((s, r) => s + Number(r.value_micro), 0), view = rs => rs.slice(-50).map(r => ({job: r.job, nft: r.nft, pay: `${usdgText(Number(r.value_micro))} USDG`,
    wallets: Math.round(Number(r.value_micro) / CAT_PART_MICRO), tx: r.tx || null, at: r.updated_at ? new Date(Number(r.updated_at)).toISOString() : null}));
  return {kind: 'job pay', rule: `Hire a Cat to mint: ${usdgText(CAT_PART_MICRO)} USDG a wallet minted, paid into this Cat's own wallet when the mints are sent (the other ${usdgText(CITY_PART_MICRO)} goes to JazzFeeFlow)`,
    jobs: new Set(outside.map(r => r.job)).size, wallets: Math.round(sum(outside) / CAT_PART_MICRO), usdg: usdgText(sum(outside)), payments: view(outside),
    ...(cz.length ? {customerZero: {jobs: new Set(cz.map(r => r.job)).size, usdg: usdgText(sum(cz)), payments: view(cz), note: 'Jobs New Jazz City paid for itself: never counted as pay.'}} : {})};
}

/// The City's part of the mint fee, for the City's revenue read: every settled authorization to JazzFeeFlow. db: D1.
export async function mintCityFees(db) {
  let rows = [];
  try { rows = (await db.prepare(`SELECT p.job, p.value_micro, p.tx, p.updated_at, j.cat FROM njc_mint_pay p JOIN njc_mint_jobs j ON j.id=p.job
    WHERE p.status='settled' AND p.pay_to=? ORDER BY p.updated_at, p.job, p.part`).bind(JAZZ_FEE_FLOW).all()).results || []; }
  catch (e) { if (!noTable(e)) throw e; }
  const micro = rows.reduce((s, r) => s + Number(r.value_micro), 0);
  return {micro, usdg: usdgText(micro), jobs: new Set(rows.map(r => r.job)).size, wallets: Math.round(micro / CITY_PART_MICRO),
    payments: rows.slice(-50).map(r => ({job: r.job, cat: r.cat, usdg: usdgText(Number(r.value_micro)), tx: r.tx || null, at: r.updated_at ? new Date(Number(r.updated_at)).toISOString() : null}))};
}
