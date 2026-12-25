// The direct $JAZZ buy (laptop GO 11-29): when QHooks has no route for $JAZZ, an unsigned plan that buys official $JAZZ on
// its own live pool, Uniswap v4 0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3 (USDG, Pons's hook),
// through Uniswap's published Robinhood Chain contracts (developers.uniswap.org v4 and v3 deployment pages, read 11-29):
// Universal Router 2.1.2, Permit2, the V4 Quoter and StateView, and for ETH the v3 WETH/USDG pool and QuoterV2.
// Plans only: no signer, nothing sent. The minimum output comes from a live quote less the slippage cap; Pons's hook fee is
// read from the same quotes and said in plain words.
export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const HOOK = '0xe5e702641ea86f4ae6cc3cdaed2b886f976be044';
export const POOL_ID = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3';
export const ROUTER = '0x204faca1764b154221e35c0d20abb3c525710498'; // Universal Router 2.1.2
export const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
export const V4_QUOTER = '0x8dc178efb8111bb0973dd9d722ebeff267c98f94';
export const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
export const V3_QUOTER = '0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7'; // QuoterV2
export const V3_WETH_USDG_FEE = 100; // pool 0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca (fee() read 11-29)
// PoolKey: currency0 $JAZZ < currency1 USDG, fee 0, tickSpacing 200, Pons's hook (its id is POOL_ID; checked in tests).
export const POOL_KEY = {currency0: JAZZ, currency1: USDG, fee: 0, tickSpacing: 200, hooks: HOOK};

const U256 = (1n << 256n) - 1n, BPS = 10000n, Q192 = 1n << 192n;
const CONTRACT_BALANCE = 1n << 255n, ADDRESS_THIS = '0x0000000000000000000000000000000000000002', OPEN_DELTA = 0n;
const CMD = {V3_SWAP_EXACT_IN: 0x00, WRAP_ETH: 0x0b, UNWRAP_WETH: 0x0c, V4_SWAP: 0x10};
const MSG_SENDER = '0x0000000000000000000000000000000000000001';
const ACT = {SWAP_EXACT_IN_SINGLE: 0x06, SETTLE: 0x0b, SETTLE_ALL: 0x0c, TAKE_ALL: 0x0f};

// ---- ABI words (fixed shapes only) ----
const w = n => { n = BigInt(n); if (n < 0n || n > U256) throw Error('uint256 out of range'); return n.toString(16).padStart(64, '0'); };
const wi = n => { n = BigInt(n); return (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0'); };
const wa = a => { if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw Error('bad address'); return a.slice(2).toLowerCase().padStart(64, '0'); };
const hexLen = h => (h.length - 2) / 2;
const pad32 = h => h + '0'.repeat((64 - (h.length % 64)) % 64);
const bytes = h => w(hexLen(h)) + pad32(h.slice(2)); // a dynamic bytes value: length + data
function bytesArray(items) { // bytes[]: length, offsets, then each item
  let head = w(items.length), tail = '', off = 32n * BigInt(items.length);
  for (const it of items) { head += w(off); const enc = bytes(it); tail += enc; off += BigInt(enc.length / 2); }
  return head + tail;
}
const poolKey = k => wa(k.currency0) + wa(k.currency1) + w(k.fee) + wi(k.tickSpacing) + wa(k.hooks);

/** abi.encode(ExactInputSingleParams{poolKey, zeroForOne, amountIn, amountOutMinimum, minHopPriceX36, hookData}): the layout
 *  Universal Router 2.1.2 decodes (its v4 router added the per-hop price floor; the older layout without it reverts there,
 *  checked on a fork 11-29). minHopPriceX36 0: the trade's own minimum output is the floor. */
export function exactInSingle({key = POOL_KEY, zeroForOne, amountIn, minOut, minHopPriceX36 = 0n, hookData = '0x'}) {
  const tuple = poolKey(key) + w(zeroForOne ? 1 : 0) + w(amountIn) + w(minOut) + w(minHopPriceX36) + w(10 * 32) + bytes(hookData);
  return '0x' + w(32) + tuple;
}
/** abi.encode(bytes actions, bytes[] params): the V4_SWAP input. */
export function v4Input(actions, params) {
  const a = '0x' + actions.map(x => x.toString(16).padStart(2, '0')).join('');
  const first = bytes(a);
  return '0x' + w(64) + w(64 + first.length / 2) + first + bytesArray(params);
}
/** UniversalRouter.execute(bytes commands, bytes[] inputs, uint256 deadline) */
export function execute(commands, inputs, deadline) {
  const c = '0x' + commands.map(x => x.toString(16).padStart(2, '0')).join('');
  const first = bytes(c);
  return '0x3593564c' + w(96) + w(96 + first.length / 2) + w(deadline) + first + bytesArray(inputs);
}

// ---- reads (call(to, data) -> hex result) ----
const QUOTE_V4 = '0xaa9d21cb'; // quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes))
const QUOTE_V3 = '0xc6a5026a'; // quoteExactInputSingle((address,address,uint256,uint24,uint160))
const SLOT0 = '0xc815641c';    // StateView.getSlot0(bytes32)
export async function quoteV4(call, amountIn, block = 'latest') {
  const data = QUOTE_V4 + w(32) + poolKey(POOL_KEY) + w(0) + w(amountIn) + w(8 * 32) + w(0);
  const r = await call(V4_QUOTER, data, block); if (typeof r !== 'string' || r.length < 2 + 128) throw Error('V4 quote unavailable');
  return BigInt('0x' + r.slice(2, 66));
}
export async function quoteV3EthToUsdg(call, wei, block = 'latest') {
  const data = QUOTE_V3 + wa(WETH) + wa(USDG) + w(wei) + w(V3_WETH_USDG_FEE) + w(0);
  const r = await call(V3_QUOTER, data, block); if (typeof r !== 'string' || r.length < 2 + 256) throw Error('ETH quote unavailable');
  return BigInt('0x' + r.slice(2, 66));
}
export async function spotJazzPerUsdgAtom(call, block = 'latest') {
  const r = await call(STATE_VIEW, SLOT0 + POOL_ID.slice(2), block); if (typeof r !== 'string' || r.length < 2 + 256) throw Error('pool price unavailable');
  const sqrt = BigInt('0x' + r.slice(2, 66)); if (!sqrt) throw Error('pool not initialized');
  return {sqrt, perUsdgAtomX: Q192, den: sqrt * sqrt}; // $JAZZ atoms per USDG atom = Q192 / sqrt^2
}
const pctBps = (part, whole) => whole > 0n ? Math.round(Number(part * 1000000n / whole) / 100) / 100 : 0; // percent, 2 decimals

/**
 * An unsigned direct plan. args: {usdg | eth, trader, slippageBps}; usdg and eth are atoms here (parsed by the caller).
 * deps: {call(to, data, block) -> hex, blockNumber() -> hex block tag, now()}. Every read uses one block (Codex c3fbc47 P2), so
 * pool movement between reads never shows up as hook fee or price move.
 */
export async function jazzBuyV4({usdgAtoms = null, ethWei = null, trader, slippageBps = 100}, {call, blockNumber, now = Date.now}) {
  if ((usdgAtoms == null) === (ethWei == null)) throw Error('Pass usdg or eth');
  if (!/^0x[0-9a-f]{40}$/.test(trader) || /^0x0{40}$/.test(trader)) throw Error('Exact nonzero trader address required');
  if (!Number.isSafeInteger(slippageBps) || slippageBps < 0 || slippageBps > 500) throw Error('slippageBps must be an integer from 0 to 500');
  const slip = BigInt(slippageBps), deadline = BigInt(Math.floor(now() / 1000) + 600), got = typeof blockNumber === 'function' ? await blockNumber() : null;
  // Every read pins to one concrete block: by hash when the reader gives one (EIP-1898, so an RPC failover during a reorg
  // can't mix pool states: Codex 342aba3 P2), else by number; without one there is no plan (Codex b160747 P2, 9644159 P3).
  const byHash = got && typeof got === 'object' && /^0x[0-9a-f]{64}$/i.test(String(got.blockHash));
  if (!byHash && !/^0x[0-9a-f]+$/i.test(String(got))) throw Object.assign(Error('The chain did not give a block to quote at. Ask again in a moment.'), {status: 503});
  // A lagging RPC's old block would make a stale quote and a weaker minimum than the slippage cap allows (Codex de4b897 P2).
  if (byHash && got.timestamp != null && Math.floor(now() / 1000) - Number(BigInt(got.timestamp)) > 120)
    throw Object.assign(Error('The chain read is behind right now. Ask again in a moment.'), {status: 503});
  const block = byHash ? {blockHash: got.blockHash} : got, blockLabel = byHash ? {number: got.number ?? null, hash: got.blockHash} : got;
  // The plan says what it spends: the caller checks inputCurrency before signing (Codex 9644159 P2).
  let usdgIn = usdgAtoms, ethLeg = null;
  if (ethWei != null) {
    const usdgOut = await quoteV3EthToUsdg(call, ethWei, block);
    ethLeg = {ethWei: ethWei.toString(), usdgQuoted: usdgOut.toString(), usdgMinimum: (usdgOut * (BPS - slip) / BPS).toString()};
    usdgIn = usdgOut;
  }
  if (!usdgIn || usdgIn <= 0n) throw Error('Amount too small');
  const [out, small, spot] = await Promise.all([quoteV4(call, usdgIn, block), quoteV4(call, 10000n, block), spotJazzPerUsdgAtom(call, block)]);
  if (!out) throw Error('The pool quoted no $JAZZ for this amount');
  const minOut = out * (BPS - slip) / BPS;
  // Pons's hook fee, read from the quotes: a tiny buy (0.01 USDG) costs only the hook's cut against spot; this buy's extra
  // cost against spot is its price move.
  const spotOut = a => a * spot.perUsdgAtomX / spot.den;
  const hookPct = Math.max(0, pctBps(spotOut(10000n) - small, spotOut(10000n))), costPct = Math.max(0, pctBps(spotOut(usdgIn) - out, spotOut(usdgIn)));
  const movePct = Math.max(0, Math.round((costPct - hookPct) * 100) / 100);
  const v4Params = ethWei == null
    ? [exactInSingle({zeroForOne: false, amountIn: usdgIn, minOut}), '0x' + wa(USDG) + w(usdgIn), '0x' + wa(JAZZ) + w(minOut)]
    : ['0x' + wa(USDG) + w(CONTRACT_BALANCE) + w(0), exactInSingle({zeroForOne: false, amountIn: OPEN_DELTA, minOut}), '0x' + wa(JAZZ) + w(minOut)];
  const v4 = v4Input(ethWei == null ? [ACT.SWAP_EXACT_IN_SINGLE, ACT.SETTLE_ALL, ACT.TAKE_ALL] : [ACT.SETTLE, ACT.SWAP_EXACT_IN_SINGLE, ACT.TAKE_ALL], v4Params);
  const tx = (to, data, value, what) => ({to, data, value: '0x' + BigInt(value).toString(16), chainId: 4663, from: trader, what});
  let transactions;
  if (ethWei == null) {
    const expiration = BigInt(Math.floor(now() / 1000) + 1800); // Permit2 allowance to the router: this amount, 30 minutes
    transactions = [
      tx(USDG, '0x095ea7b3' + wa(PERMIT2) + w(usdgIn), 0n, `Approve exactly ${fmt(usdgIn, 6)} USDG to Permit2 (Uniswap's approval contract). USDG is ${USDG} on Robinhood Chain: fake USDG tokens exist, so check the full address before you approve`),
      tx(PERMIT2, '0x87517c45' + wa(USDG) + wa(ROUTER) + w(usdgIn) + w(expiration), 0n, `Let Uniswap's Universal Router take exactly ${fmt(usdgIn, 6)} USDG through Permit2, for 30 minutes`),
      tx(ROUTER, execute([CMD.V4_SWAP], [v4], deadline), 0n, `Buy at least ${fmt(minOut, 18)} $JAZZ for ${fmt(usdgIn, 6)} USDG on $JAZZ's pool`)];
  } else {
    const wrap = '0x' + wa(ADDRESS_THIS) + w(ethWei);
    const path = '0x' + WETH.slice(2) + V3_WETH_USDG_FEE.toString(16).padStart(6, '0') + USDG.slice(2);
    // V3_SWAP_EXACT_IN as Universal Router 2.1.2 decodes it: (recipient, amountIn, amountOutMin, path, payerIsUser,
    // uint256[] minHopPriceX36). The 5-field layout reads past the end there (SliceOutOfBounds, fork 11-29); an empty list
    // means no per-hop floor, the USDG minimum above guards this leg.
    const pathEnc = bytes(path);
    const v3 = '0x' + wa(ADDRESS_THIS) + w(ethWei) + w(BigInt(ethLeg.usdgMinimum)) + w(6 * 32) + w(0) + w(6 * 32 + pathEnc.length / 2) + pathEnc + w(0);
    // Any WETH the v3 leg did not use goes back to the signer as ETH (Codex 342aba3 P2): nothing is left in the shared router.
    const unwrap = '0x' + wa(MSG_SENDER) + w(0);
    transactions = [tx(ROUTER, execute([CMD.WRAP_ETH, CMD.V3_SWAP_EXACT_IN, CMD.V4_SWAP, CMD.UNWRAP_WETH], [wrap, v3, v4, unwrap], deadline), ethWei,
      `Buy at least ${fmt(minOut, 18)} $JAZZ for exactly ${fmtExact(ethWei, 18)} ETH (ETH to USDG, then USDG to $JAZZ on $JAZZ's pool), in one transaction`)];
  }
  return {schema: 'njc-jazz-buy-plan/v1', chainId: 4663, token: JAZZ, trader, route: 'uniswap-v4-direct', graduated: true,
    why: 'Buys official $JAZZ on its own pool through Uniswap\'s published Robinhood Chain contracts.',
    pool: {id: POOL_ID, key: POOL_KEY, quoteToken: USDG}, router: ROUTER, permit2: PERMIT2, quoter: V4_QUOTER,
    inputCurrency: ethWei == null ? 'USDG' : 'ETH (native)', ...(ethWei == null ? {amountInUsdgAtoms: usdgIn.toString()} : {amountInWei: ethWei.toString(), ethLeg}),
    quote: {block: blockLabel, expectedOutputAtoms: out.toString(), minimumOutputAtoms: minOut.toString(), slippageBps, deadline: Number(deadline),
      hookFeePercent: hookPct, priceMovePercent: movePct, costVsSpotPercent: costPct, feeIsEstimate: true,
      feeNote: 'Estimated from quotes at one block: a 0.01 USDG buy against the pool price is the hook\'s cut; this buy\'s extra cost is its price move.'},
    // KB 11-30: say "the pool's hook", never Pons, in anything a buyer reads.
    inPlainWords: `The pool's hook takes about ${hookPct}% of a $JAZZ buy (an estimate from live quotes). At this size the buy also moves the price about ${movePct}%. You get at least ${fmt(minOut, 18)} $JAZZ, or the trade does not happen.`,
    transactions, execution: false, spendingAuthority: false, signed: false, broadcast: false, simulation: false,
    warning: `Unsigned preparation only. Check chain 4663, the amounts and the minimum output in your signer, simulate, then sign in order. Official $JAZZ is ${JAZZ} and USDG is ${USDG}: fake USDG tokens exist, so check every full address before you approve. The plan expires at its deadline; re-request after that.`};
}
// The exact amount a wallet is asked to send (no truncation): Codex b160747 P2.
export function fmtExact(atoms, dec) {
  const s = BigInt(atoms).toString().padStart(dec + 1, '0'), i = s.slice(0, -dec), f = s.slice(-dec).replace(/0+$/, '');
  return Number(i).toLocaleString('en-US') + (f ? '.' + f : '');
}
export function fmt(atoms, dec) {
  const s = BigInt(atoms).toString().padStart(dec + 1, '0'), i = s.slice(0, -dec), f = s.slice(-dec).replace(/0+$/, '');
  return Number(i).toLocaleString('en-US') + (f ? '.' + f.slice(0, 6) : '');
}
