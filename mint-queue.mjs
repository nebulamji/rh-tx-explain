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
// Payment, on fire (KB 12-04): 2 USDG per wallet, to the hired Cat's wallet, from the buyer's main wallet, as a signed USDG
// transfer authorization (EIP-3009 TransferWithAuthorization) handed over x402-style (402, then X-PAYMENT). It is checked here
// (signature, receiver, amount, time window, balance and unused nonce, in one read), stored with the job and never shown
// publicly. The box sender settles it through the City's facilitator, the same /verify and /settle the worker's x402Charge
// makes, and only when every one of the job's mints was accepted by the node at the open. An authorization moves the exact
// amount signed, never less, so a job where fewer were accepted is not charged at all in v1 ("partial, fee waived"); charging
// for part of a job is a later decision.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';
import {secp256k1} from '@noble/curves/secp256k1';
import {SEADROP, COLLECTION, MAX_WALLETS, readDrop, dropRefusal, feeAllowed, inET} from './mint-plan.mjs';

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
// payment gets a 402 naming the exact terms; the same job sent again with an X-PAYMENT header (base64 JSON
// {x402Version, scheme, network, payload: {signature, authorization}}) is checked and queued.
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', USDG_CHECKSUM = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
export const MINT_FACILITATOR = 'https://x402.t0ll.xyz'; // the City's facilitator on Robinhood Chain: worker.mjs FACILITATOR
export const MINT_FEE_MICRO = 2_000_000; // KB 12-04: 2 USDG per wallet, fixed
// The facilitator settles at most 100 USDG at a time (it answered amount_over_limit above that, 12-04): a fee over it can only
// be settled by the direct path (transferWithAuthorizationData, a funded relayer), which is not wired.
export const FACILITATOR_CEILING_MICRO = 100_000_000;
export const PAY_WINDOW_S = 3600; // an authorization stays good at least an hour past the open, so the sender can settle it
export const USDG_DOMAIN = {name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: USDG_CHECKSUM};
const k = s => keccak_256(typeof s === 'string' ? utf8ToBytes(s) : s);
const DOMAIN_SEPARATOR = k(hexToBytes(bytesToHex(k('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')) +
  bytesToHex(k('Global Dollar')) + bytesToHex(k('1')) + word(4663) + aw(USDG)));
const TWA_TYPEHASH = bytesToHex(k('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)'));
export const usdgDomainSeparator = () => hex(DOMAIN_SEPARATOR);

/// The 402 for a job: one exact USDG payment of `micro` to the Cat's wallet, good until an hour after the open. The same shape
/// as the worker's x402Charge offers (x402 version 1, exact, robinhood, USDG with its EIP-712 name and version).
export function paymentOffer({micro, catWallet, startTime, now = Date.now(), resource, carriedMicro = 0, replaces = null}) {
  const accepts = [{scheme: 'exact', network: 'robinhood', maxAmountRequired: String(micro), resource,
    description: `Hire a Cat to mint: 2 USDG a wallet, settled only when every mint of the job was sent at the open`, mimeType: 'application/json',
    payTo: catWallet, maxTimeoutSeconds: Math.max(1, startTime + PAY_WINDOW_S - Math.floor(now / 1000)), asset: USDG_CHECKSUM, extra: {name: 'Global Dollar', version: '1'}}];
  return {x402Version: 1, error: 'Payment required', code: 'PAYMENT_REQUIRED', accepts,
    ...(replaces ? {replaces, carriedUsdg: carriedMicro / 1e6, note: `The job it replaces already authorized ${carriedMicro / 1e6} USDG; this asks only for the difference.`} : {})};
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

/// The X-PAYMENT header: base64 JSON {x402Version, scheme: 'exact', network: 'robinhood' | 'eip155:4663', payload: {signature, authorization}}.
export function readPaymentHeader(header) {
  let p; try { p = JSON.parse(decodeURIComponent(escape(atob(String(header))))); } catch { throw fail('BAD_PAYMENT', 'The X-PAYMENT header is not base64 JSON.'); }
  if (!p || typeof p !== 'object' || p.scheme !== 'exact' || !['robinhood', 'eip155:4663'].includes(p.network) || !p.payload?.authorization || typeof p.payload.signature !== 'string')
    throw fail('BAD_PAYMENT', 'X-PAYMENT is an exact USDG payment on Robinhood Chain: {x402Version, scheme: "exact", network: "robinhood", payload: {signature, authorization}}.');
  return {authorization: p.payload.authorization, signature: p.payload.signature};
}

const UINT = /^\d{1,78}$/;
/// One authorization: from the payer, to the Cat's wallet, exactly `micro`, valid from no later than the open until at least an
/// hour after it, a 32-byte nonce, signed by the payer. Then one read: the payer's USDG balance and the nonce still unused.
/// Returns the authorization exactly as signed, with its signature.
export async function checkAuthorization({authorization: a = {}, signature}, {payer, catWallet, micro, startTime, rpc}) {
  const auth = {from: String(a.from ?? '').toLowerCase(), to: String(a.to ?? '').toLowerCase(), value: String(a.value ?? ''), validAfter: String(a.validAfter ?? ''),
    validBefore: String(a.validBefore ?? ''), nonce: String(a.nonce ?? '').toLowerCase()};
  if (auth.from !== payer) throw fail('BAD_PAYMENT', `The payment is from ${auth.from || 'nobody'}, not the paying wallet ${payer}.`);
  if (auth.to !== String(catWallet).toLowerCase()) throw fail('BAD_PAYMENT', `The payment pays ${auth.to || 'nobody'}; the Cat's wallet is ${String(catWallet).toLowerCase()}.`);
  if (![auth.value, auth.validAfter, auth.validBefore].every(x => UINT.test(x))) throw fail('BAD_PAYMENT', 'value, validAfter and validBefore are whole numbers.');
  if (BigInt(auth.value) !== BigInt(micro)) throw fail('BAD_PAYMENT', `The payment is ${Number(BigInt(auth.value)) / 1e6} USDG; this job asks for ${micro / 1e6} USDG.`);
  if (BigInt(auth.validAfter) > BigInt(startTime)) throw fail('BAD_PAYMENT', `validAfter must be no later than the open (${startTime}).`);
  if (BigInt(auth.validBefore) < BigInt(startTime + PAY_WINDOW_S)) throw fail('BAD_PAYMENT', `validBefore must be at least ${startTime + PAY_WINDOW_S}, an hour after the open.`);
  if (!/^0x[0-9a-f]{64}$/.test(auth.nonce)) throw fail('BAD_PAYMENT', 'The nonce is 32 random bytes.');
  if (authorizationSigner(auth, signature) !== payer) throw fail('BAD_PAYMENT', 'The payment signature is not the paying wallet\'s.');
  // One read: the balance, and the nonce still unused on USDG (authorizationState).
  const [bal, state] = await rpc([['eth_call', [{to: USDG, data: '0x70a08231' + aw(payer)}, 'latest']], ['eth_call', [{to: USDG, data: '0xe94a0102' + aw(payer) + auth.nonce.slice(2)}, 'latest']]]);
  if (typeof bal !== 'string' || bal.length < 3) throw fail('MINT_UNAVAILABLE', 'Could not read the paying wallet\'s USDG balance. Try again in a moment.');
  if (BigInt(bal) < BigInt(micro)) throw fail('BAD_PAYMENT', `The paying wallet holds ${Number(BigInt(bal)) / 1e6} USDG; the job needs ${micro / 1e6} USDG.`);
  if (typeof state !== 'string' || BigInt(state || '0x0') !== 0n) throw fail('BAD_PAYMENT', 'That payment authorization is already used or cancelled on USDG. Sign a fresh one.');
  // Kept exactly as signed (the facilitator re-checks the signature over these values), and nothing else.
  return {authorization: {from: String(a.from), to: String(a.to), value: auth.value, validAfter: auth.validAfter, validBefore: auth.validBefore, nonce: String(a.nonce)}, signature: String(signature)};
}

/// The facilitator calls the sender makes to settle one stored authorization: the body the worker's x402Charge sends (x402
/// version 1, exact, robinhood, USDG with its EIP-712 name and version), to /verify then /settle. Pure.
export function settlementRequest({authorization, signature}, {job, origin = 'https://njc-tx-explain.departmentofjazz.workers.dev'}) {
  const body = {x402Version: 1, paymentPayload: {x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature, authorization}},
    paymentRequirements: {scheme: 'exact', network: 'robinhood', maxAmountRequired: String(authorization.value), resource: `${origin}/mint/jobs/${job}`,
      description: `New Jazz City mint job ${job}: its mints were sent at the open`, mimeType: 'application/json', payTo: authorization.to, maxTimeoutSeconds: 300,
      asset: USDG_CHECKSUM, extra: {name: 'Global Dollar', version: '1'}}};
  return {verify: MINT_FACILITATOR + '/verify', settle: MINT_FACILITATOR + '/settle', body};
}
/// The direct path, not wired: USDG.transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s) calldata.
/// A fee over the facilitator's ceiling could be settled this way, but only by a funded relayer key, which the box does not have.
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
    quantity INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, block INTEGER, PRIMARY KEY(job, i))`,
  'CREATE INDEX IF NOT EXISTS njc_mint_jobs_due ON njc_mint_jobs(status, start_time)',
  'CREATE INDEX IF NOT EXISTS njc_mint_txs_sender ON njc_mint_txs(sender, status)',
  // migrations/0025-mint-pay.sql: one row per stored payment authorization
  `CREATE TABLE IF NOT EXISTS njc_mint_pay(job TEXT NOT NULL, part INTEGER NOT NULL, payer TEXT NOT NULL, nonce TEXT NOT NULL, value_micro INTEGER NOT NULL,
    pay_to TEXT NOT NULL, valid_before INTEGER NOT NULL, auth TEXT NOT NULL, status TEXT NOT NULL, tx TEXT, error TEXT, updated_at INTEGER NOT NULL,
    PRIMARY KEY(job, part), UNIQUE(payer, nonce))`];
let ensured = null;
const ensure = db => { if (ensured?.db !== db) ensured = {db, done: (async () => { for (const s of MINT_SQL) await db.prepare(s).run(); })()}; return ensured.done.catch(e => { ensured = null; throw e; }); };
// Every write is a batch of single-row statements: D1 caps bound parameters per statement, and a batch is one transaction.
const many = async (db, stmts) => db.batch ? db.batch(stmts) : Promise.all(stmts.map(s => s.run()));
const JOB_STATUS = new Set(['firing', 'sent', 'done', 'aborted']);
const TX_STATUS = new Set(['queued', 'resign_needed', 'sent', 'minted', 'reverted', 'failed', 'skipped', 'pending']);
const PAY_STATUS = new Set(['settled', 'failed', 'void', 'waived']);
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'payment-required', ...headers}});
const b64 = o => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
// The sender's shared secret, compared by digest so the comparison takes the same time however much matches.
const sameSecret = (got, want) => { if (!want || typeof got !== 'string') return false; const a = sha256(utf8ToBytes(got)), b = sha256(utf8ToBytes('Bearer ' + want)); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i]; return d === 0; };
export const CLOSES_S = 90; // jobs and replacements close 90 s before the open: the sender fetches a job about a minute before it

/// /mint/jobs (POST: a job, or with `replaces` a re-signed job taking an earlier one's place), /mint/jobs/{id} (GET, status only);
/// /mint/jobs/due, /mint/jobs/queued and /mint/jobs/report (the box, Bearer MINT_SENDER_SECRET). Dark unless MINT_JOBS is 'on'.
/// deps: {rpc, catWallet(cat) -> 0x, now() -> ms}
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
    let payTo; try { payTo = String(await catWallet(job.cat)).toLowerCase(); } catch { payTo = ''; }
    if (!ADDRESS.test(payTo)) return json({code: 'BAD_INPUT', error: `JazzCat #${job.cat} has no wallet to be paid into yet.`}, 400);
    await ensure(db);
    const id = bytesToHex(keccak_256(utf8ToBytes([job.nft, job.startTime, ...txs.map(t => t.hash).sort()].join(':')))).slice(0, 32);
    const existing = await db.prepare('SELECT status, payment FROM njc_mint_jobs WHERE id=?').bind(id).first();
    if (existing) return json({job: id, status: existing.status, existing: true, payment: {status: existing.payment}, check: `${url.origin}/mint/jobs/${id}`});
    // A replacement (re-signed mints, KB 12-04): only the original payer, only a queued job for the same drop. Its wallets are freed
    // for the new job, and its payment authorizations carry over when they still cover the fee and last an hour past the open.
    let old = null, carried = [], dropped = [];
    if (body.replaces != null) {
      if (!/^[0-9a-f]{32}$/.test(String(body.replaces))) return json({code: 'BAD_INPUT', error: 'replaces is the id of the job these mints replace.'}, 400);
      old = await db.prepare('SELECT id,nft,start_time,payer,status FROM njc_mint_jobs WHERE id=?').bind(body.replaces).first();
      if (!old) return json({code: 'NOT_FOUND', error: 'The job to replace was not found.'}, 404);
      if (old.payer !== job.payer) return json({code: 'NOT_PAYER', error: 'Only the wallet that paid for a job can replace it.'}, 403);
      if (old.status !== 'queued') return json({code: 'NOT_QUEUED', error: `The job to replace is ${old.status}; only a waiting job can be replaced.`}, 409);
      if (old.nft !== job.nft) return json({code: 'BAD_INPUT', error: 'A replacement mints the same collection as the job it replaces.'}, 400);
      const {results: parts} = await db.prepare(`SELECT part,value_micro,valid_before,pay_to,auth FROM njc_mint_pay WHERE job=? AND status='authorized' ORDER BY part`).bind(old.id).all();
      // Carried only when it still pays this job's Cat and lasts an hour past this open; otherwise it is void and the fee asked again.
      for (const p of parts) (p.valid_before >= job.startTime + PAY_WINDOW_S && p.pay_to === payTo ? carried : dropped).push(p);
    }
    const fee = job.count * MINT_FEE_MICRO, carriedMicro = carried.reduce((s, p) => s + Number(p.value_micro), 0), owed = Math.max(0, fee - carriedMicro);
    let paid = null;
    if (owed > 0) {
      const header = req.headers.get('x-payment');
      const offer = paymentOffer({micro: owed, catWallet: payTo, startTime: job.startTime, now: now(), resource: url.origin + '/mint/jobs', carriedMicro, replaces: old?.id || null});
      if (!header) return json(offer, 402, {'payment-required': b64(offer)});
      try { paid = await checkAuthorization(readPaymentHeader(header), {payer: job.payer, catWallet: payTo, micro: owed, startTime: job.startTime, rpc}); }
      catch (e) { const code = typeof e.code === 'string' ? e.code : 'MINT_UNAVAILABLE';
        return code === 'MINT_UNAVAILABLE' ? json({code, error: 'Could not check the payment right now. Try again in a moment.'}, 503) : json({...offer, code, error: e.message}, 402, {'payment-required': b64({...offer, error: e.message})}); }
      const used = await db.prepare('SELECT job FROM njc_mint_pay WHERE payer=? AND nonce=?').bind(job.payer, String(paid.authorization.nonce).toLowerCase()).first();
      if (used) return json({code: 'BAD_PAYMENT', error: 'That payment authorization is already on another job. Sign a fresh one.'}, 409);
    }
    // A wallet already waiting in another job would be sent twice; its second copy could only fail. Batches of 90 (D1 binds).
    // The job being replaced is not "another job": its wallets are freed below, in the same batch.
    for (let i = 0; i < txs.length; i += 90) { const part = txs.slice(i, i + 90);
      const hit = await db.prepare(`SELECT t.sender FROM njc_mint_txs t JOIN njc_mint_jobs j ON j.id=t.job WHERE j.status='queued' AND t.status IN ('queued','resign_needed')
        AND t.job<>? AND t.sender IN (${part.map(() => '?').join(',')}) LIMIT 1`)
        .bind(old?.id || '', ...part.map(t => t.sender)).first();
      if (hit) return json({code: 'DUPLICATE_SENDER', error: `The wallet ${hit.sender} is already waiting in another job.`}, 409); }
    const at = now(), authorizedMicro = carriedMicro + (paid ? owed : 0), stmts = [];
    if (old) {
      // The old job is never sent or settled: its rows are freed first (a re-signed mint may repeat an unchanged one, so its hash
      // is released too), its usable authorizations move to the new job (never settled under the old one), the rest are void.
      stmts.push(db.prepare(`UPDATE njc_mint_jobs SET status='replaced', payment=?, note=?, updated_at=? WHERE id=?`).bind(carried.length ? 'moved to ' + id : 'void', 'replaced by ' + id, at, old.id),
        db.prepare(`UPDATE njc_mint_txs SET status='replaced', hash=hash || ':replaced' WHERE job=?`).bind(old.id),
        ...carried.map((p, i) => db.prepare('UPDATE njc_mint_pay SET job=?, part=?, updated_at=? WHERE job=? AND part=?').bind(id, i, at, old.id, p.part)),
        ...dropped.map(p => db.prepare(`UPDATE njc_mint_pay SET status='void', error=?, updated_at=? WHERE job=? AND part=?`)
          .bind(p.pay_to !== payTo ? 'it pays another Cat\'s wallet than the replacement' : 'its validBefore ends before an hour after the open', at, old.id, p.part)));
    }
    stmts.push(db.prepare(`INSERT INTO njc_mint_jobs(id,nft,start_time,end_time,cat,payer,pay_to,fee_micro,payment,price_wei,count,nfts,status,note,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'authorized',?,?,?,'queued',?,?,?)`).bind(id, job.nft, job.startTime, job.endTime, job.cat, job.payer, payTo, authorizedMicro, job.priceWei,
      job.count, job.nfts, old ? `replaces ${old.id}` : null, at, at),
      ...txs.map(t => db.prepare(`INSERT INTO njc_mint_txs(job,i,sender,hash,raw,quantity,status) VALUES(?,?,?,?,?,?,'queued')`).bind(id, t.i, t.sender, t.hash, t.raw, t.quantity)));
    if (paid) stmts.push(db.prepare(`INSERT INTO njc_mint_pay(job,part,payer,nonce,value_micro,pay_to,valid_before,auth,status,updated_at) VALUES(?,?,?,?,?,?,?,?,'authorized',?)`)
      .bind(id, carried.length, job.payer, String(paid.authorization.nonce).toLowerCase(), owed, payTo, Number(paid.authorization.validBefore), JSON.stringify(paid), at));
    // One transaction: a signed mint already stored in another job (its hash is unique) refuses the whole job, nothing half-written.
    try { await many(db, stmts); }
    catch (e) { if (/UNIQUE/i.test(String(e?.message))) return json({code: 'DUPLICATE_TX', error: 'One of these signed mints is already stored in another job. Sign it again.'}, 409); throw e; }
    return json({job: id, status: 'queued', mints: job.count, nfts: job.nfts, startTime: job.startTime, startsAt: inET(job.startTime), ...(old ? {replaces: old.id} : {}),
      payment: {status: 'authorized', usdg: fee / 1e6, to: payTo, ...(carriedMicro ? {carriedUsdg: carriedMicro / 1e6} : {}), settles: 'only if every mint of the job is sent at the open'},
      check: `${url.origin}/mint/jobs/${id}`,
      note: 'Keep each wallet unused until the open: its mint is signed at nonce 0. Check the job now and then: if it says resign_needed, sign the mints again and send them with replaces set to this job.'}, 201);
  }
  if (path === '/mint/jobs/due' || path === '/mint/jobs/queued' || path === '/mint/jobs/report') {
    if (!sameSecret(req.headers.get('authorization'), env.MINT_SENDER_SECRET)) return json({error: 'unauthorized'}, 401);
    await ensure(db);
    const t = sec();
    const withTxs = async (rows, pay) => { const jobs = [];
      for (const j of rows) { const {results: tx} = await db.prepare('SELECT i,sender,hash,raw,quantity,status,error FROM njc_mint_txs WHERE job=? ORDER BY i').bind(j.id).all();
        const payment = pay ? (await db.prepare(`SELECT part,auth,value_micro FROM njc_mint_pay WHERE job=? AND status='authorized' ORDER BY part`).bind(j.id).all()).results
          .map(p => ({part: p.part, valueMicro: p.value_micro, ...JSON.parse(p.auth)})) : undefined;
        jobs.push({id: j.id, nftContract: j.nft, startTime: j.start_time, endTime: j.end_time, mintPriceWei: j.price_wei, count: j.count, txs: tx, ...(pay ? {feeMicro: j.fee_micro, payment} : {})}); }
      return jobs; };
    if (path === '/mint/jobs/due' && req.method === 'GET') {
      // Due: queued, starting within the next minute (or up to ten minutes ago, for a sender that was down at the open).
      const within = Math.min(Math.max(Number(url.searchParams.get('within')) || 60, 1), 300);
      const {results: rows} = await db.prepare(`SELECT id,nft,start_time,end_time,price_wei,count,fee_micro FROM njc_mint_jobs WHERE status='queued' AND start_time<=? AND start_time>=?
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
      // A job status (firing, sent, done, aborted), per-mint statuses (the sender's results or the re-simulation's), payment results.
      if (!/^[0-9a-f]{32}$/.test(String(b?.job)) || (b.status != null && !JOB_STATUS.has(b.status))) return json({error: 'job, and optionally status (firing, sent, done or aborted)'}, 400);
      const rows = Array.isArray(b.txs) ? b.txs.slice(0, MAX_WALLETS) : [], pays = Array.isArray(b.payment) ? b.payment.slice(0, 10) : [];
      if (rows.some(x => !/^0x[0-9a-f]{64}$/.test(String(x?.hash)) || !TX_STATUS.has(x?.status))) return json({error: 'each tx is {hash, status, error?, block?}'}, 400);
      if (pays.some(x => !Number.isSafeInteger(x?.part) || !PAY_STATUS.has(x?.status) || (x.tx != null && !/^0x[0-9a-f]{64}$/i.test(String(x.tx))))) return json({error: 'each payment is {part, status: settled|failed|void|waived, tx?, error?}'}, 400);
      const at = now(), stmts = [];
      if (b.status) stmts.push(db.prepare('UPDATE njc_mint_jobs SET status=?, note=?, updated_at=? WHERE id=?').bind(b.status, b.note == null ? null : String(b.note).slice(0, 300), at, b.job));
      // Replaced rows stay replaced: a late report for an old job never brings its mints back.
      stmts.push(...rows.map(x => db.prepare(`UPDATE njc_mint_txs SET status=?, error=?, block=? WHERE job=? AND hash=? AND status<>'replaced'`)
        .bind(x.status, x.error == null ? null : String(x.error).slice(0, 200), Number.isSafeInteger(x.block) ? x.block : null, b.job, x.hash)));
      stmts.push(...pays.map(x => db.prepare(`UPDATE njc_mint_pay SET status=?, tx=?, error=?, updated_at=? WHERE job=? AND part=? AND status='authorized'`)
        .bind(x.status, x.tx ?? null, x.error == null ? null : String(x.error).slice(0, 200), at, b.job, x.part)));
      if (pays.length) stmts.push(db.prepare(`UPDATE njc_mint_jobs SET payment=CASE
        WHEN NOT EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status<>'settled') THEN 'settled'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='waived') THEN 'partial, fee waived'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='settled') THEN 'partly settled'
        WHEN EXISTS (SELECT 1 FROM njc_mint_pay WHERE job=?1 AND status='failed') THEN 'not settled' ELSE 'void' END, updated_at=?2 WHERE id=?1`).bind(b.job, at));
      if (!stmts.length) return json({error: 'nothing to report'}, 400);
      await many(db, stmts);
      return json({ok: true, job: b.job, txs: rows.length, payment: pays.length});
    }
    return json({error: 'Not found'}, 404);
  }
  const m = /^\/mint\/jobs\/([0-9a-f]{32})$/.exec(path);
  if (m && req.method === 'GET') {
    await ensure(db);
    const j = await db.prepare('SELECT id,nft,start_time,cat,payment,count,nfts,status,note FROM njc_mint_jobs WHERE id=?').bind(m[1]).first();
    if (!j) return json({error: 'No such job.'}, 404);
    const {results} = await db.prepare('SELECT status, COUNT(*) AS n FROM njc_mint_txs WHERE job=? GROUP BY status').bind(m[1]).all();
    const {results: attention} = await db.prepare(`SELECT sender,status,error FROM njc_mint_txs WHERE job=? AND (status IN ('resign_needed','skipped','failed','reverted') OR error IS NOT NULL) ORDER BY i LIMIT 500`).bind(m[1]).all();
    // One spelling for the buyer's page: a waiting job any of whose mints must be signed again is status resign_needed, with the reason.
    const resign = j.status === 'queued' ? attention.filter(x => x.status === 'resign_needed') : [];
    const reason = resign.length ? `${resign.length} of ${j.count} mints need signing again: ${resign[0].error || 'the network moved since they were signed.'}` : null;
    // The status only: never a signed transaction or a payment signature, before or after the open.
    return json({job: j.id, nftContract: j.nft, startTime: j.start_time, startsAt: inET(j.start_time), cat: j.cat, mints: j.count, nfts: j.nfts,
      status: resign.length ? 'resign_needed' : j.status, ...(reason ? {reason} : {}), payment: j.payment, ...(j.note ? {note: j.note} : {}),
      txs: Object.fromEntries(results.map(x => [x.status, Number(x.n)])),
      ...(attention.length ? {attention: attention.map(x => ({wallet: x.sender, status: x.status, reason: x.error}))} : {})});
  }
  return json({error: 'Not found'}, 404);
}
