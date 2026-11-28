// One table of the chains New Jazz City serves. Reads only: no signer, bridge or custody lives here.
// The ERC-8004 identity registry sits at the same address on every EVM chain below (read 2026-11-22).
export const REGISTRY_8004 = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
export const EVM = Object.freeze({
  rh: {chainId: 4663, name: 'Robinhood Chain', rpcs: ['https://robinhood-rpc.publicnode.com', 'https://rpc.mainnet.chain.robinhood.com'], usd: {symbol: 'USDG', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6}, qhooks: true},
  base: {chainId: 8453, name: 'Base', rpcs: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org'], usd: {symbol: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6}, qhooks: true},
  bnb: {chainId: 56, name: 'BNB Chain', rpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org'], usd: {symbol: 'USDC', address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', decimals: 18}, qhooks: false},
  eth: {chainId: 1, name: 'Ethereum', rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth', 'https://eth-mainnet.public.blastapi.io'], usd: {symbol: 'USDC', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6}, qhooks: false},
  arb: {chainId: 42161, name: 'Arbitrum One', rpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'], usd: {symbol: 'USDC', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6}, qhooks: false},
});
// Outposts: EVM networks the airport reads but where nothing of the City runs yet (read 2026-11-26: no ERC-8004
// registry and no JazzCat wallet implementation on either; the ERC-6551 registry is there). Kept out of EVM on purpose,
// so no Cat leg, payment or binding can point at them by accident.
export const OUTPOSTS = Object.freeze({
  bittensor: {chainId: 964, name: 'Bittensor EVM', token: 'TAO', rpcs: ['https://lite.chain.opentensor.ai'], explorer: 'https://evm.taostats.io'},
  elysium: {chainId: 99901, name: 'Elysium', token: 'HYPE', rpcs: ['https://rpc.montramarkets.xyz', 'https://rpc.elysium.kinetiq.xyz'], explorer: null},
});
export const SOLANA = Object.freeze({network: 'solana', caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', name: 'Solana', rpcs: ['https://solana-rpc.publicnode.com'],
  usd: {symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6}});
export const CHAIN_KEYS = Object.freeze([...Object.keys(EVM), 'solana']);
export const caip2 = chain => chain === 'solana' ? SOLANA.caip2 : 'eip155:' + EVM[chain].chainId;
export const registryCaip = chain => 'eip155:' + EVM[chain].chainId + ':' + REGISTRY_8004;

const hostFetch = (...a) => globalThis.fetch(...a);
// Batched JSON-RPC on one chain. Tries each public RPC once; a missing or failed result is null, never a default value.
export async function evmRpc(chain, calls, fetcher = hostFetch, {attemptMs = 10000, signal} = {}) {
  const c = EVM[chain]; if (!c) throw Error('Unknown EVM chain.');
  // Free public RPCs cap batch size (drpc: 3), so every read goes out in chunks of three, merged in order.
  const chunks = []; for (let i = 0; i < calls.length; i += 3) chunks.push(calls.slice(i, i + 3));
  const once = async (url, part) => {
    const r = await fetcher(url, {method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(attemptMs)]) : AbortSignal.timeout(attemptMs), headers: {'content-type': 'application/json'},
      body: JSON.stringify(part.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))});
    if (!r.ok) throw Error('HTTP ' + r.status);
    const j = await r.json();
    if (!Array.isArray(j)) throw Error('not a batch');
    // A batch whose every entry was refused (a rate limit in the body, not a contract revert) counts as a miss.
    if (j.length && j.every(x => x?.error && x.error.code !== 3 && !/revert/i.test(x.error.message || ''))) throw Error('all calls refused');
    const out = part.map(() => null); for (const x of j) if (Number.isSafeInteger(x?.id) && x.id < out.length) out[x.id] = x.error ? null : x.result;
    return out;
  };
  let last = null;
  // Two passes over the chain's public RPCs before giving up; a missing result is null, never a default value.
  for (const url of [...c.rpcs, ...c.rpcs]) {
    signal?.throwIfAborted();
    try { return (await Promise.all(chunks.map(part => once(url, part)))).flat(); }
    catch (e) { last = e?.name === 'TimeoutError' ? 'timeout' : e?.message || 'transport'; }
  }
  throw Object.assign(Error(`${c.name} RPC unavailable.`), {sourceFailure: {kind: 'rpc', detail: last}});
}
export async function solRpc(method, params, fetcher = hostFetch) {
  const r = await fetcher(SOLANA.rpcs[0], {method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  if (!r.ok) throw Error('Solana RPC unavailable.');
  const j = await r.json(); if (j?.error) throw Error('Solana RPC error.'); return j?.result;
}
