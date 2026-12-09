// $JAZZ held inside liquidity pools counts toward a wallet's tier (KB via laptop 12-09 3:03 PM ET, "open JAZZ to holders of
// $JAZZ pools", slice 1). Read live on Robinhood Chain, Uniswap v4 only (where $JAZZ trades: Pons's graduated JAZZ/USDG pool
// and every other pool opened with $JAZZ on one side):
// - the index: every v4 pool initialized with official $JAZZ (PoolManager Initialize logs), and every Uniswap v4 Positions NFT
//   that ever added liquidity to one of them (ModifyLiquidity logs sent by the canonical PositionManager; salt = tokenId),
//   with the owner each had when the index was read. It only says which positions to look at; it never sets an amount.
// - a wallet's read: at one pinned block, for each indexed position its owner (ownerOf), pool key and ticks
//   (getPoolAndPositionInfo), liquidity, and the pool's live price point (StateView.getSlot0), plus the wallet's own $JAZZ
//   balance at the same block, so $JAZZ moved between the wallet and a pool is never counted twice.
// What counts: only the $JAZZ side of a position the wallet itself owns, at the pool's price point at that block. The other
// side (USDG) is never converted into $JAZZ (that would be a price), and unclaimed fees are left out. A position opened
// after the index was read shows at the next index read (about 5 minutes); until then it counts 0, never more.
import {keccak_256} from '@noble/hashes/sha3';

export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951';   // Uniswap v4 PoolManager, Robinhood Chain
export const POSITION_MANAGER = '0x58daec3116aae6d93017baaea7749052e8a04fa7';   // Uniswap v4 Positions NFT (name() read 12-09)
export const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';   // as jazz-v4.mjs (Uniswap's deployment page, 11-29)
export const PONS_POOL = '0xfa8639235a1e5e83447a1debb8f334e6132be1f6fa3b32602fc15ea47e9366a3';   // $JAZZ/USDG, Pons's hook (graduation 11-26)
export const FROM_BLOCK = 119_655_290;   // $JAZZ's mint block (agent.js JAZZ_MINT_BLOCK): no $JAZZ pool can be older
export const INITIALIZE = '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438';
export const MODIFY_LIQUIDITY = '0x' + Buffer.from(keccak_256(new TextEncoder().encode('ModifyLiquidity(bytes32,address,int24,int24,int256,bytes32)'))).toString('hex');
const WINDOW = 9_000_000;   // the official node answers at most 10M blocks per eth_getLogs with one value per topic position
const SEL = {ownerOf: '0x6352211e', positionInfo: '0x7ba03aad', liquidity: '0x1efeed33', slot0: '0xc815641c', balanceOf: '0x70a08231'};
export const POOL_RULE = '$JAZZ you put in a $JAZZ pool counts toward your tier like $JAZZ in your wallet: the Pons $JAZZ/USDG pool, and the other $JAZZ pools on the same exchange, when your wallet holds the position itself. It counts the $JAZZ in the position right now, not the USDG side or fees not yet collected.';

const hex = n => '0x' + BigInt(n).toString(16);
const w = n => BigInt(n).toString(16).padStart(64, '0');
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const int24 = v => { v = Number(v & 0xffffffn); return v >= 0x800000 ? v - 0x1000000 : v; };
const word = (d, i) => BigInt('0x' + (d.slice(2 + i * 64, 2 + i * 64 + 64) || '0'));
const addrWord = (d, i) => '0x' + d.slice(2 + i * 64 + 24, 2 + i * 64 + 64).toLowerCase();
// The head less 2 (a node a block behind still answers state at it), or a throw when the node gives no number.
const headOf = async rpc => { const r = await rpc([['eth_blockNumber', []]]); const h = /^0x[0-9a-f]+$/i.test(String(r?.[0])) ? Number(BigInt(r[0])) - 2 : NaN;
  if (!Number.isSafeInteger(h) || h < FROM_BLOCK) throw Error('chain head unavailable'); return h; };

// Uniswap's TickMath.getSqrtPriceAtTick, in BigInt (the same constants as v4-core's TickMath.sol).
export const MIN_TICK = -887272, MAX_TICK = 887272;
const RATIOS = [0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn, 0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n,
  0xff973b41fa98c081472e6896dfb254c0n, 0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n, 0xd097f3bdfd2022b8845ad8f792aa5825n,
  0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n, 0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n,
  0x5d6af8dedb81196699c329225ee604n, 0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n];
export function sqrtPriceAtTick(tick) {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw Error('tick out of range');
  const abs = BigInt(Math.abs(tick));
  let r = abs & 1n ? 0xfffcb933bd6fad37aa2d162d1a594001n : 1n << 128n;
  for (let i = 0; i < RATIOS.length; i++) if (abs & (2n << BigInt(i))) r = (r * RATIOS[i]) >> 128n;
  if (tick > 0) r = ((1n << 256n) - 1n) / r;
  return (r >> 32n) + (r % (1n << 32n) === 0n ? 0n : 1n);
}
// The two token amounts a position's liquidity is worth at a price point (Uniswap's LiquidityAmounts, rounded down).
export function amountsFor(liquidity, sqrtP, tickLower, tickUpper) {
  const L = BigInt(liquidity), Q96 = 1n << 96n;
  let a = sqrtPriceAtTick(tickLower), b = sqrtPriceAtTick(tickUpper); if (a > b) [a, b] = [b, a];
  const p = BigInt(sqrtP);
  if (L === 0n) return {amount0: 0n, amount1: 0n};
  if (p <= a) return {amount0: (L * Q96 * (b - a) / b) / a, amount1: 0n};
  if (p < b) return {amount0: (L * Q96 * (b - p) / b) / p, amount1: L * (p - a) / Q96};
  return {amount0: 0n, amount1: L * (b - a) / Q96};
}
// A v4 PoolId: keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks)).
export function poolIdOf(k) {
  const ts = BigInt(k.tickSpacing), enc = [k.currency0, k.currency1].map(a => a.slice(2).toLowerCase().padStart(64, '0')).join('') + w(k.fee)
    + (ts < 0n ? ((1n << 256n) + ts).toString(16) : w(ts)) + k.hooks.slice(2).toLowerCase().padStart(64, '0');
  return '0x' + Buffer.from(keccak_256(Buffer.from(enc, 'hex'))).toString('hex');
}

// rpc(calls) -> results in order ([method, params] pairs, one JSON-RPC batch; throws if the batch fails).
// Every filter over every window, in ONE batch (one request: the official node rate-limits requests): logs per filter.
async function logsInWindows(rpc, head, filters) {
  const calls = [], of = [];
  filters.forEach((filter, k) => { for (let a = FROM_BLOCK; a <= head; a += WINDOW) { calls.push(['eth_getLogs', [{...filter, fromBlock: hex(a), toBlock: hex(Math.min(head, a + WINDOW - 1))}]]); of.push(k); } });
  if (!calls.length) return filters.map(() => []);
  const got = await rpc(calls);
  if (!Array.isArray(got) || got.length !== calls.length || !got.every(Array.isArray)) throw Error('pool logs unavailable');
  const out = filters.map(() => []); got.forEach((logs, i) => out[of[i]].push(...logs.filter(l => !l.removed))); return out;
}
// The index: $JAZZ pools and the positions that ever held liquidity in them, with each one's owner at the index block.
export async function jazzPoolIndex({rpc, infra = new Set(), now = () => new Date()}) {
  const head = await headOf(rpc);
  const inits = (await logsInWindows(rpc, head, [1, 2].map(side => { const topics = [INITIALIZE, null, null]; topics[side] = pad(JAZZ); return {address: POOL_MANAGER, topics}; }))).flat();
  const pools = new Map();
  for (const l of inits) {
    const d = l.data, key = {currency0: addrWord('0x' + l.topics[2].slice(2), 0), currency1: addrWord('0x' + l.topics[3].slice(2), 0), fee: Number(word(d, 0)), tickSpacing: int24(word(d, 1)), hooks: addrWord(d, 2)};
    const id = String(l.topics[1]).toLowerCase();
    if (poolIdOf(key) !== id) continue;   // a log that doesn't hash to its own pool id is not a pool
    if (key.currency0 !== JAZZ && key.currency1 !== JAZZ) continue;
    pools.set(id, {id, ...key, venue: id === PONS_POOL ? 'pons' : 'uniswap-v4'});
  }
  const mods = (await logsInWindows(rpc, head, [...pools.keys()].map(id => ({address: POOL_MANAGER, topics: [MODIFY_LIQUIDITY, id, pad(POSITION_MANAGER)]})))).flat();
  const poolOf = new Map(); for (const l of mods) { const t = word(l.data, 3); if (t > 0n && t < 1n << 128n) poolOf.set(t, String(l.topics[1]).toLowerCase()); }
  const ids = [...poolOf.keys()].sort((a, b) => (a < b ? -1 : 1));
  const owners = ids.length ? await rpc(ids.map(t => ['eth_call', [{to: POSITION_MANAGER, data: SEL.ownerOf + w(t)}, hex(head)]])) : [];
  const positions = [];
  ids.forEach((t, i) => { const o = owners?.[i]; if (typeof o !== 'string' || o.length < 66) return;   // burned: no owner
    const owner = addrWord(o, 0); positions.push({tokenId: t.toString(), pool: poolOf.get(t), owner, infra: infra.has(owner)}); });
  return {schema: 'njc-jazz-pool-index/v1', observedAt: now().toISOString(), block: head, token: JAZZ, pools: [...pools.values()], positions};
}
// One wallet, read live at one pinned block: its own $JAZZ balance and the $JAZZ side of every indexed position it owns.
export async function jazzInPools({rpc, index, address, infra = new Set()}) {
  if (!isAddr(address)) throw Error('address must be a 0x address.');
  const a = address.toLowerCase();
  if (!index || !Array.isArray(index.positions) || !Array.isArray(index.pools)) throw Error('pool index unavailable');
  const indexed = {block: index.block, observedAt: index.observedAt};
  // No position indexed for this wallet (nearly every wallet): nothing to read, so no chain read at all. wallet stays null
  // (not read); a reader adds nothing either way.
  if (infra.has(a) || !index.positions.some(p => p.owner === a))
    return {schema: 'njc-jazz-in-pools/v1', address: a, block: Number(index.block) || null, token: JAZZ, wallet: null, inPools: '0', positions: [], infrastructure: infra.has(a), index: indexed, rule: POOL_RULE};
  const block = await headOf(rpc);
  if (block < (Number(index.block) || 0)) throw Error('chain head unavailable');
  const mine = index.positions.filter(p => p.owner === a);
  const pools = new Map(index.pools.map(p => [p.id, p]));
  const tag = hex(block);
  const calls = [['eth_call', [{to: JAZZ, data: SEL.balanceOf + a.slice(2).padStart(64, '0')}, tag]]];
  for (const p of mine) calls.push(['eth_call', [{to: POSITION_MANAGER, data: SEL.ownerOf + w(p.tokenId)}, tag]],
    ['eth_call', [{to: POSITION_MANAGER, data: SEL.positionInfo + w(p.tokenId)}, tag]], ['eth_call', [{to: POSITION_MANAGER, data: SEL.liquidity + w(p.tokenId)}, tag]]);
  const poolIds = [...new Set(mine.map(p => p.pool))].filter(id => pools.has(id));
  for (const id of poolIds) calls.push(['eth_call', [{to: STATE_VIEW, data: SEL.slot0 + id.slice(2)}, tag]]);
  const got = await rpc(calls);
  const ok = x => typeof x === 'string' && /^0x[0-9a-f]*$/i.test(x) && x.length >= 66;
  if (!Array.isArray(got) || got.length !== calls.length || !ok(got[0])) throw Error('pool read unavailable');
  const wallet = word(got[0], 0), slot0 = new Map(poolIds.map((id, i) => [id, got[1 + mine.length * 3 + i]]));
  let total = 0n; const positions = [];
  mine.forEach((p, i) => {
    const [o, info, liq] = got.slice(1 + i * 3, 4 + i * 3);
    if (!ok(o) || addrWord(o, 0) !== a) return;   // moved or burned since the index: not this wallet's now
    if (!ok(info) || info.length < 2 + 64 * 6 || !ok(liq)) throw Error('position read unavailable');
    const key = {currency0: addrWord(info, 0), currency1: addrWord(info, 1), fee: Number(word(info, 2)), tickSpacing: int24(word(info, 3)), hooks: addrWord(info, 4)};
    const id = poolIdOf(key), pool = pools.get(id);
    if (!pool || id !== p.pool) return;   // not the $JAZZ pool the index found it in
    const packed = word(info, 5), tickLower = int24(packed >> 8n), tickUpper = int24(packed >> 32n);
    if ((packed >> 56n) !== BigInt(id) >> 56n) throw Error('position pool mismatch');   // the 25-byte pool id it carries
    const s = slot0.get(id); if (!ok(s)) throw Error('pool price unavailable');
    const sqrtP = word(s, 0), tick = int24(word(s, 1));
    if (sqrtP === 0n) return;   // a pool with no price yet holds nothing to count
    const {amount0, amount1} = amountsFor(word(liq, 0), sqrtP, tickLower, tickUpper);
    const jazz = key.currency0 === JAZZ ? amount0 : amount1;
    if (jazz === 0n) return;
    total += jazz;
    positions.push({tokenId: p.tokenId, pool: id, venue: pool.venue, jazz: jazz.toString(), inRange: tick >= tickLower && tick < tickUpper});
  });
  return {schema: 'njc-jazz-in-pools/v1', address: a, block, token: JAZZ, wallet: wallet.toString(), inPools: total.toString(), positions,
    infrastructure: false, index: indexed, rule: POOL_RULE};
}
// $JAZZ base units -> a $JAZZ number (as jazz_holders' balance: 4 decimals is plenty for tiers).
export const jazzNumber = wei => Number(BigInt(wei) / 10n ** 14n) / 1e4;
// A $JAZZ number (4 decimals, as jazz_holders' rows) -> base units.
export const jazzWei = n => BigInt(Math.round((Number(n) || 0) * 1e4)) * 10n ** 14n;
// The pool $JAZZ a reader may add to the wallet balance IT read (walletSeen, base units, read at another moment than the pool
// read's block): $JAZZ that left the wallet between the two reads may be the same $JAZZ now in a pool, so whatever the wallet
// shows less at the pool block than the reader saw is taken off the pool amount. A move the other way (out of a pool into
// the wallet) only counts low until the reader's next read. Never negative, never more than the pools hold.
export function poolsCounted(read, walletSeen) {
  if (!read || !/^\d+$/.test(String(read.inPools)) || !/^\d+$/.test(String(read.wallet))) return 0n;
  const inPools = BigInt(read.inPools), seen = BigInt(walletSeen ?? 0n), atBlock = BigInt(read.wallet);
  const left = seen > atBlock ? seen - atBlock : 0n;
  return inPools > left ? inPools - left : 0n;
}
