// Relay protocol v2 order id: the EIP-712 hashStruct of the normalized order (no domain), as Relay's own settlement SDK
// computes it (@relay-protocol/settlement-sdk 0.0.163, order/index.js getOrderId + utils encodeAddress, read 2026-11-28).
// Addresses and currencies are bytes: an EVM address is its 20 bytes, a Solana address its 32 base58-decoded bytes.
// jazz-anywhere.mjs recomputes it, so the order id a deposit carries is proven to be the order the plan shows.
import {keccak_256} from '@noble/hashes/sha3';
import {getAddressEncoder} from '@solana/addresses';

export const ORDER_TYPES = {
  Order: [['version', 'string'], ['solverChainId', 'string'], ['solver', 'address'], ['salt', 'uint256'], ['inputs', 'Input[]'], ['output', 'Output'], ['fees', 'Fee[]']],
  Input: [['payment', 'InputPayment'], ['refunds', 'InputRefund[]']],
  InputPayment: [['chainId', 'string'], ['currency', 'bytes'], ['amount', 'uint256'], ['weight', 'uint256']],
  InputRefund: [['chainId', 'string'], ['recipient', 'bytes'], ['currency', 'bytes'], ['minimumAmount', 'uint256'], ['deadline', 'uint32'], ['extraData', 'bytes']],
  Output: [['chainId', 'string'], ['payments', 'OutputPayment[]'], ['deadline', 'uint32'], ['calls', 'bytes[]'], ['extraData', 'bytes']],
  OutputPayment: [['recipient', 'bytes'], ['currency', 'bytes'], ['minimumAmount', 'uint256'], ['expectedAmount', 'uint256']],
  Fee: [['recipientChainId', 'string'], ['recipient', 'bytes'], ['currencyChainId', 'string'], ['currency', 'bytes'], ['amount', 'uint256']],
};
const VM = {base: 'evm', robinhood: 'evm', ethereum: 'evm', solana: 'svm'};
const enc = new TextEncoder(), solEnc = getAddressEncoder();
const hexBytes = h => { if (!/^0x([0-9a-fA-F]{2})*$/.test(h)) throw new Error('bad hex in order'); return Uint8Array.from(h.slice(2).match(/../g) || [], b => parseInt(b, 16)); };
const hex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export function orderAddress(chainId, a) {
  const vm = VM[chainId]; if (!vm) throw new Error(`unknown order chain ${chainId}`);
  if (vm === 'evm') { const b = hexBytes(String(a)); if (b.length !== 20) throw new Error('bad EVM address in order'); return b; }
  return new Uint8Array(solEnc.encode(String(a)));
}
const deps = (t, out = new Set()) => { for (const [, ty] of ORDER_TYPES[t]) { const b = ty.replace(/\[\]$/, ''); if (ORDER_TYPES[b] && !out.has(b)) { out.add(b); deps(b, out); } } return out; };
const typeString = t => [t, ...[...deps(t)].filter(x => x !== t).sort()].map(n => `${n}(${ORDER_TYPES[n].map(([k, ty]) => `${ty} ${k}`).join(',')})`).join('');
const word = n => { const v = BigInt(n); if (v < 0n || v >= 1n << 256n) throw new Error('uint out of range'); return hexBytes('0x' + v.toString(16).padStart(64, '0')); };
const cat = parts => { const o = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
function encodeValue(ty, v) {
  if (ty.endsWith('[]')) { const b = ty.slice(0, -2); return keccak_256(cat((v || []).map(x => encodeValue(b, x)))); }
  if (ORDER_TYPES[ty]) return hashStruct(ty, v);
  if (ty === 'string') return keccak_256(enc.encode(String(v)));
  if (ty === 'bytes') return keccak_256(v instanceof Uint8Array ? v : hexBytes(String(v)));
  if (ty === 'address') { const b = hexBytes(String(v)); if (b.length !== 20) throw new Error('bad address'); return cat([new Uint8Array(12), b]); }
  if (ty === 'uint256' || ty === 'uint32') return word(v);
  throw new Error('unsupported type ' + ty);
}
export function hashStruct(t, data) {
  return keccak_256(cat([keccak_256(enc.encode(typeString(t))), ...ORDER_TYPES[t].map(([k, ty]) => encodeValue(ty, data[k]))]));
}
// Relay's normalizeOrder: addresses and currencies to bytes for the chain each belongs to.
export function orderId(o) {
  const n = {version: o.version, solverChainId: o.solverChainId, solver: o.solver, salt: o.salt,
    inputs: o.inputs.map(i => ({payment: {chainId: i.payment.chainId, currency: orderAddress(i.payment.chainId, i.payment.currency), amount: i.payment.amount, weight: i.payment.weight},
      refunds: i.refunds.map(r => ({chainId: r.chainId, recipient: orderAddress(r.chainId, r.recipient), currency: orderAddress(r.chainId, r.currency), minimumAmount: r.minimumAmount, deadline: r.deadline, extraData: r.extraData}))})),
    output: {chainId: o.output.chainId, payments: o.output.payments.map(p => ({recipient: orderAddress(o.output.chainId, p.recipient), currency: orderAddress(o.output.chainId, p.currency), minimumAmount: p.minimumAmount, expectedAmount: p.expectedAmount})),
      deadline: o.output.deadline, calls: o.output.calls, extraData: o.output.extraData},
    fees: o.fees.map(f => ({recipientChainId: f.recipientChainId, recipient: orderAddress(f.recipientChainId, f.recipient), currencyChainId: f.currencyChainId, currency: orderAddress(f.currencyChainId, f.currency), amount: f.amount}))};
  return hex(hashStruct('Order', n));
}
