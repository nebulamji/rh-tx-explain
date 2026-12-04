// A fake Robinhood Chain for the mint service's tests (mint-plan-seadrop, mint-queue, mint-sender): SeaDrop's public stage,
// its fee recipients and payout, a collection's mint stats, the chain head, and gas estimates; plus signing helpers that build
// EIP-1559 transactions the way a buyer's browser would. Test keys only.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';
import {secp256k1} from '@noble/curves/secp256k1';
import {rlpEncode} from './mint-queue.mjs';
import {SEADROP, MULTICALL3, FEE, mintPublicData} from './mint-plan.mjs';

export const NFT = '0xaa0818733bdda367ea7c9578f519fecf16454f64', PAYOUT = '0xe48ba892ae400e9c41888f4e8cee2080e3e1d79e';
export const START = 1796410845, END = 1798650045, PRICE = 200000000000000n;
const word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

/// state: {now, start, end, price, maxPerWallet, feeBps, restrict, fees: [], payout, minted, supply, max, baseFee, code}
export function fakeChain(over = {}) {
  const s = {now: START - 3600, start: START, end: END, price: PRICE, maxPerWallet: 10, feeBps: 1000, restrict: true, fees: [FEE], payout: PAYOUT,
    minted: 0n, supply: 1702n, max: 2222n, baseFee: 20_000_000n, code: '0x6080', nonces: {}, balances: {}, perTransferGas: 34_000n, ...over};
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
export function signTx(k, {chainId = 4663, nonce = 0, tip = 0n, maxFee = 200_000_000n, gas = 172_494n, to = SEADROP, value = PRICE, data = mintPublicData(NFT, FEE, 1)} = {}, mutate) {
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
