// A fake Robinhood Chain for the mint service's tests (mint-plan-seadrop, mint-queue, mint-sender): SeaDrop's public stage,
// its fee recipients and payout, a collection's mint stats, the chain head, and gas estimates; plus signing helpers that build
// EIP-1559 transactions the way a buyer's browser would. Test keys only.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';
import {secp256k1} from '@noble/curves/secp256k1';
import {rlpEncode, USDG} from './mint-queue.mjs';
import {SEADROP, MULTICALL3, FEE, mintPublicData} from './mint-plan.mjs';

export const NFT = '0xaa0818733bdda367ea7c9578f519fecf16454f64', PAYOUT = '0xe48ba892ae400e9c41888f4e8cee2080e3e1d79e';
export const START = 1796410845, END = 1798650045, PRICE = 200000000000000n;
const word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

/// state: {now, start, end, price, maxPerWallet, feeBps, restrict, fees: [], payout, minted, supply, max, baseFee, code}
export function fakeChain(over = {}) {
  const s = {now: START - 3600, start: START, end: END, price: PRICE, maxPerWallet: 10, feeBps: 1000, restrict: true, fees: [FEE], payout: PAYOUT,
    minted: 0n, supply: 1702n, max: 2222n, baseFee: 20_000_000n, code: '0x6080', nonces: {}, balances: {}, perTransferGas: 34_000n,
    usdg: {}, usedNonces: new Set(), ...over};
  const log = [];
  const answer = ([method, params]) => {
    log.push([method, params]);
    if (method === 'eth_getBlockByNumber') return {number: '0x7bfa480', timestamp: '0x' + s.now.toString(16), baseFeePerGas: '0x' + s.baseFee.toString(16)};
    if (method === 'eth_getCode') return params[0] === NFT ? s.code : '0x';
    if (method === 'eth_getTransactionCount') return '0x' + (s.nonces[params[0]] || 0).toString(16);
    if (method === 'eth_getBalance') return '0x' + BigInt(s.balances[params[0]] ?? 0n).toString(16);
    if (method === 'eth_call') {
      const {to, data} = params[0], sel = data.slice(0, 10);
      if (to === SEADROP && sel === '0xbc6a629c') return '0x' + [s.price, s.start, s.end, s.maxPerWallet, s.feeBps, s.restrict ? 1 : 0].map(word).join('');
      if (to === SEADROP && sel === '0x68632274') return '0x' + word(32) + word(s.fees.length) + s.fees.map(aw).join('');
      if (to === SEADROP && sel === '0x5cb3c4d3') return '0x' + aw(s.payout);
      if (to === NFT && sel === '0x840e15d4') return s.code === '0x' ? null : '0x' + [s.minted, s.supply, s.max].map(word).join('');
      if (to === SEADROP && sel === '0x161ac21f') return mintRevert(params) ? null : '0x'; // null: reverted, as the worker's rpc answers
      // USDG: balanceOf(owner) and authorizationState(owner, nonce)
      if (to === USDG && sel === '0x70a08231') return '0x' + word(s.usdg['0x' + data.slice(34, 74)] ?? 0n);
      if (to === USDG && sel === '0xe94a0102') return '0x' + word(s.usedNonces.has('0x' + data.slice(74, 138)) ? 1 : 0);
      return null;
    }
    if (method === 'eth_estimateGas') {
      const {to, data} = params[0];
      if (to === SEADROP) return mintRevert(params) ? null : '0x20650';
      // Multicall3: about 34k gas a transfer to a fresh wallet, as on chain
      if (to === MULTICALL3) { const n = BigInt('0x' + data.slice(10 + 64, 10 + 128)); return '0x' + (60_000n + s.perTransferGas * n).toString(16); }
      return null;
    }
    throw Error('fake chain: no ' + method);
  };
  // The stage's own reverts, at the block time a call names (or the head's).
  const mintRevert = params => { const time = params[3]?.time ? Number(BigInt(params[3].time)) : s.now; return time < s.start || time > s.end ? 'NotActive' : null; };
  const rpc = async calls => calls.map(answer);
  return {s, log, rpc, answer};
}

export const key = i => sha256(utf8ToBytes('njc mint test key ' + i));
export const addressOf = k => '0x' + bytesToHex(keccak_256(secp256k1.getPublicKey(k, false).subarray(1)).subarray(12));
const num = v => { v = BigInt(v); if (v === 0n) return new Uint8Array(0); let h = v.toString(16); if (h.length % 2) h = '0' + h; return hexToBytes(h); };
const bytes = h => hexToBytes(h.replace(/^0x/, ''));
/// Signs an EIP-1559 transaction. mutate(sig) may change {yParity, r, s} after signing, to build broken signatures.
// The default gas, 400,000, is over the fake chain's plan limit (its estimate 0x20650 × 3 = 397,968), as a buyer's page signs.
export function signTx(k, {chainId = 4663, nonce = 0, tip = 0n, maxFee = 200_000_000n, gas = 400_000n, to = SEADROP, value = PRICE, data = mintPublicData(NFT, FEE, 1)} = {}, mutate) {
  const fields = [num(chainId), num(nonce), num(tip), num(maxFee), num(gas), bytes(to), num(value), bytes(data), []];
  const unsigned = rlpEncode(fields), payload = new Uint8Array(unsigned.length + 1); payload[0] = 2; payload.set(unsigned, 1);
  const sig = secp256k1.sign(keccak_256(payload), k);
  const v = {yParity: BigInt(sig.recovery), r: sig.r, s: sig.s}; if (mutate) mutate(v);
  const signed = rlpEncode([...fields, num(v.yParity), num(v.r), num(v.s)]), out = new Uint8Array(signed.length + 1); out[0] = 2; out.set(signed, 1);
  return '0x' + bytesToHex(out);
}
export const N = secp256k1.CURVE.n;
// A raw signed by viem 2.38.5 (Hardhat's public test key #0, nothing on it), to prove this decoder reads what a browser wallet
// library signs: chain 4663, nonce 0, SeaDrop mintPublic(NFT, OpenSea's fee recipient, 0x0, 3), 0.0006 ETH.
export const VIEM_RAW = '0x02f8f58212378080840bed96c08302a1ce9400005ea00ac477b1030ce78506496e8c2de24bf5870221b262dd8000b884161ac21f000000000000000000000000aa0818733bdda367ea7c9578f519fecf16454f640000000000000000000000000000a26b00c1f0df003000390027140000faa71900000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003c080a02339a9baea35ca71cefbf113e864885341ae7239ecf0877de6abfcea32b8b072a058d5de39c3090e4eb384c686ae98682fc599b288ee0327d61a38c355c9393c69';
export const VIEM_FROM = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';

// The EIP-712 USDG TransferWithAuthorization signature a buyer's wallet makes (r ‖ s ‖ v, v 27 or 28).
export function signAuth(k, a) {
  const kk = x => keccak_256(typeof x === 'string' ? utf8ToBytes(x) : x), w = v => BigInt(v).toString(16).padStart(64, '0'), adr = x => x.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const domain = kk(hexToBytes(bytesToHex(kk('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')) + bytesToHex(kk('Global Dollar')) + bytesToHex(kk('1')) + w(4663) + adr(USDG)));
  const struct = kk(hexToBytes(bytesToHex(kk('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)')) +
    adr(a.from) + adr(a.to) + w(a.value) + w(a.validAfter) + w(a.validBefore) + a.nonce.slice(2)));
  const sig = secp256k1.sign(kk(hexToBytes('1901' + bytesToHex(domain) + bytesToHex(struct))), k);
  return '0x' + w(sig.r) + w(sig.s) + (27 + sig.recovery).toString(16);
}
// The X-PAYMENT header a buyer's page sends (base64 JSON {x402Version, scheme, network, payload: {signature, authorization}}):
// one USDG authorization from key k, `value` micro-USDG to `to`, valid until an hour after the open by default.
export function xPayment(k, {to, value, startTime = START, nonceSeed = 'n', validBefore = startTime + 3600, validAfter = 0, network = 'robinhood'} = {}) {
  const from = addressOf(k), authorization = {from, to, value: String(value), validAfter: String(validAfter), validBefore: String(validBefore), nonce: '0x' + bytesToHex(sha256(utf8ToBytes(nonceSeed)))};
  const signature = signAuth(k, authorization);
  return {authorization, signature, header: btoa(JSON.stringify({x402Version: 1, scheme: 'exact', network, payload: {signature, authorization}}))};
}
// Signed by viem 2.38.5 signTypedData (Hardhat's public test key #0): 6 USDG to 0xcaca…, valid until START + 3600.
export const VIEM_AUTH = {authorization: {from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', to: '0xcacacacacacacacacacacacacacacacacacacaca', value: '6000000', validAfter: '0',
  validBefore: '1796414445', nonce: '0xabababababababababababababababababababababababababababababababab'},
  signature: '0xe83215ee98f1da4a5967609c57664c7a173dd708dff00f281281253cc996a8ca001146bc99a271e49c6185b11a4f19bb08dd3ad190d78290a93201d6ad5e6a031b'};
// X-PAYMENT for several chunks: base64 JSON of an array of standard payloads, one per chunk, in order.
// values: amounts to `to`, or [payee, amount] pairs (City 20's two parts: splitValues).
export function xPayments(k, {to, values, startTime = START, seed = 'chunk', validBefore = startTime + 3600}) {
  const parts = values.map((v, i) => Array.isArray(v) ? xPayment(k, {to: v[0], value: v[1], startTime, nonceSeed: seed + i, validBefore}) : xPayment(k, {to, value: v, startTime, nonceSeed: seed + i, validBefore}));
  return {parts, header: btoa(JSON.stringify(parts.map(p => ({x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature: p.signature, authorization: p.authorization}}))))};
}
// City 20: each chunk's two payments in X-PAYMENT order, the Cat's part (1.60 USDG a wallet) then the City's (0.40, to JazzFeeFlow).
export const JAZZ_FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
export const splitValues = (catWallet, wallets) => wallets.flatMap(n => [[catWallet, n * 1_600_000], [JAZZ_FEE_FLOW, n * 400_000]]);
// An EIP-191 personal_sign signature (r ‖ s ‖ v, v 27 or 28), as a wallet signs a message.
export function signMessage(k, text) {
  const msg = utf8ToBytes(text), digest = keccak_256(new Uint8Array([...utf8ToBytes('\x19Ethereum Signed Message:\n' + msg.length), ...msg]));
  const sig = secp256k1.sign(digest, k), w = v => BigInt(v).toString(16).padStart(64, '0');
  return '0x' + w(sig.r) + w(sig.s) + (27 + sig.recovery).toString(16);
}
