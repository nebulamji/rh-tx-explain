// $JAZZ in pools (jazz-pools.mjs): the tick math, the pool id, the index, one wallet's live read, and never counting twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqrtPriceAtTick, amountsFor, poolIdOf, poolsCounted, jazzPoolIndex, jazzInPools, jazzNumber, jazzWei, JAZZ, POOL_MANAGER, POSITION_MANAGER,
  STATE_VIEW, PONS_POOL, INITIALIZE, MODIFY_LIQUIDITY, POOL_RULE} from './jazz-pools.mjs';
import {holderPass} from './holder-pass.mjs';
import {POOL_KEY, POOL_ID} from './jazz-v4.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', W = (n, b = 64) => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(b, '0');
const A = a => a.slice(2).toLowerCase().padStart(64, '0');
const HOLDER = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20), LOCK = '0x267444d099b10fb5ed7c3cc7b7c767adca574952';
const NOHOOK = {currency0: JAZZ, currency1: USDG, fee: 600000, tickSpacing: 6000, hooks: '0x0000000000000000000000000000000000000000'};
const NOHOOK_ID = poolIdOf(NOHOOK);

test('tick math matches Uniswap TickMath at the ends and the middle', () => {
  assert.equal(sqrtPriceAtTick(0), 79228162514264337593543950336n);
  assert.equal(sqrtPriceAtTick(-887272), 4295128739n);
  assert.equal(sqrtPriceAtTick(887272), 1461446703485210103287273052203988822378723970342n);
  assert.throws(() => sqrtPriceAtTick(887273));
});

test('the pool id is keccak(abi.encode(PoolKey)): Pons\'s $JAZZ pool hashes to its known id', () => {
  assert.equal(poolIdOf(POOL_KEY), POOL_ID);
  assert.equal(POOL_ID, PONS_POOL);
});

test('a position\'s two sides: all $JAZZ below the range, all USDG above it, both inside', () => {
  const L = 10n ** 18n, lo = -6000, hi = 6000;
  const below = amountsFor(L, sqrtPriceAtTick(-12000), lo, hi), above = amountsFor(L, sqrtPriceAtTick(12000), lo, hi), mid = amountsFor(L, sqrtPriceAtTick(0), lo, hi);
  assert.ok(below.amount0 > 0n && below.amount1 === 0n);
  assert.ok(above.amount0 === 0n && above.amount1 > 0n);
  assert.ok(mid.amount0 > 0n && mid.amount1 > 0n && mid.amount0 < below.amount0);
  assert.deepEqual(amountsFor(0n, sqrtPriceAtTick(0), lo, hi), {amount0: 0n, amount1: 0n});
});

test('never counted twice: what the wallet shows less at the pool block is taken off the pool amount', () => {
  const read = {inPools: (500n * 10n ** 18n).toString(), wallet: (100n * 10n ** 18n).toString()};
  assert.equal(poolsCounted(read, 100n * 10n ** 18n), 500n * 10n ** 18n);                 // the reader saw the same wallet
  assert.equal(poolsCounted(read, 400n * 10n ** 18n), 200n * 10n ** 18n);                 // 300 left the wallet: maybe into the pool
  assert.equal(poolsCounted(read, 900n * 10n ** 18n), 0n);                                // never negative
  assert.equal(poolsCounted(read, 0n), 500n * 10n ** 18n);                                // more in the wallet now: pools as read
  assert.equal(poolsCounted(null, 0n), 0n);
  assert.equal(poolsCounted({inPools: '-1', wallet: '0'}, 0n), 0n);
  assert.equal(jazzNumber(jazzWei(1234.5678)), 1234.5678);
});

// A fake chain: two $JAZZ pools (Pons's, a hookless one) and a USDG/other pool; positions 7 (holder, hookless), 8 (Pons lock),
// 9 (holder, then moved), 10 (holder, a non-$JAZZ pool: the index never lists it).
function chain({owner9 = HOLDER, liq7 = 10n ** 18n, info7Pool = NOHOOK, head = 120_000_000} = {}) {
  const calls = [];
  const word = s => '0x' + s;
  const info = (key, lo, hi) => { const id = BigInt(poolIdOf(key)); const packed = ((id >> 56n) << 56n) | (BigInt.asUintN(24, BigInt(hi)) << 32n) | (BigInt.asUintN(24, BigInt(lo)) << 8n);
    return '0x' + A(key.currency0) + A(key.currency1) + W(key.fee) + W(key.tickSpacing) + A(key.hooks) + W(packed); };
  const owners = {7: HOLDER, 8: LOCK, 9: owner9};
  const rpc = async batch => batch.map(([m, p]) => {
    calls.push([m, p]);
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      const f = p[0];
      if (f.topics[0] === INITIALIZE) {
        if (f.topics[1] !== null || (f.topics[2] !== '0x' + A(JAZZ) && f.topics[3] !== '0x' + A(JAZZ))) return [];
        if (f.topics[2] !== '0x' + A(JAZZ)) return [];
        return [[POOL_KEY, POOL_ID], [NOHOOK, NOHOOK_ID], [{...NOHOOK, fee: 3000}, '0x' + 'ee'.repeat(32)]]   // the last one's id is wrong: not a pool
          .map(([k, id]) => ({topics: [INITIALIZE, id, '0x' + A(k.currency0), '0x' + A(k.currency1)], data: '0x' + W(k.fee) + W(k.tickSpacing) + A(k.hooks) + W(1n << 96n) + W(0)}));
      }
      if (f.topics[0] === MODIFY_LIQUIDITY) {
        const by = {[POOL_ID]: [8], [NOHOOK_ID]: [7, 9]}[f.topics[1]] || [];
        return by.map(t => ({topics: [MODIFY_LIQUIDITY, f.topics[1], f.topics[2]], data: '0x' + W(-6000) + W(6000) + W(1n) + W(t)}));
      }
      return [];
    }
    if (m === 'eth_call') {
      const {to, data} = p[0], sel = data.slice(0, 10), arg = BigInt('0x' + (data.slice(10) || '0'));
      if (to === JAZZ) return word(W(5n * 10n ** 18n));
      if (to === POSITION_MANAGER && sel === '0x6352211e') return owners[Number(arg)] ? word(A(owners[Number(arg)])) : null;
      if (to === POSITION_MANAGER && sel === '0x7ba03aad') return Number(arg) === 7 ? info(info7Pool, -6000, 6000) : info(Number(arg) === 8 ? POOL_KEY : NOHOOK, -6000, 6000);
      if (to === POSITION_MANAGER && sel === '0x1efeed33') return word(W(Number(arg) === 7 ? liq7 : 10n ** 18n));
      if (to === STATE_VIEW) return word(W(sqrtPriceAtTick(-12000)) + W(-12000) + W(0) + W(0));   // below the range: all $JAZZ
    }
    throw Error('unexpected ' + m);
  });
  return {rpc, calls};
}
const INFRA = new Set([POOL_MANAGER, LOCK]);

test('the index: only pools that hash to their id and hold $JAZZ, positions with their pool and owner, burned ones dropped', async () => {
  const {rpc} = chain();
  const idx = await jazzPoolIndex({rpc, infra: INFRA});
  assert.deepEqual(idx.pools.map(p => [p.id, p.venue]).sort(), [[POOL_ID, 'pons'], [NOHOOK_ID, 'uniswap-v4']].sort());
  assert.deepEqual(idx.positions.map(p => [p.tokenId, p.pool, p.owner, p.infra]),
    [['7', NOHOOK_ID, HOLDER, false], ['8', POOL_ID, LOCK, true], ['9', NOHOOK_ID, HOLDER, false]]);
  assert.equal(idx.block, 119_999_998);
});

test('one wallet, read live: the $JAZZ side of its own positions and its wallet balance at the same block', async () => {
  const c = chain();
  const idx = await jazzPoolIndex({rpc: c.rpc, infra: INFRA});
  const r = await jazzInPools({rpc: c.rpc, index: idx, address: HOLDER.toUpperCase().replace('0X', '0x'), infra: INFRA});
  const each = amountsFor(10n ** 18n, sqrtPriceAtTick(-12000), -6000, 6000).amount0;
  assert.equal(r.address, HOLDER); assert.equal(r.wallet, (5n * 10n ** 18n).toString());
  assert.equal(r.inPools, (2n * each).toString());
  assert.deepEqual(r.positions.map(p => [p.tokenId, p.venue, p.inRange]), [['7', 'uniswap-v4', false], ['9', 'uniswap-v4', false]]);
  assert.equal(r.rule, POOL_RULE);
  // every state read is pinned to one block
  const tags = new Set(c.calls.filter(([m]) => m === 'eth_call').slice(-8).map(([, p]) => p[1])); assert.equal(tags.size, 1);
});

test('a position moved to another wallet since the index counts 0 for the old owner; infrastructure counts 0', async () => {
  const c = chain({owner9: OTHER});
  const idx = await jazzPoolIndex({rpc: chain().rpc, infra: INFRA});   // indexed while 9 was the holder's
  const r = await jazzInPools({rpc: c.rpc, index: idx, address: HOLDER, infra: INFRA});
  assert.deepEqual(r.positions.map(p => p.tokenId), ['7']);
  const lock = await jazzInPools({rpc: c.rpc, index: idx, address: LOCK, infra: INFRA});
  assert.equal(lock.inPools, '0'); assert.equal(lock.infrastructure, true);
  const before = c.calls.length;
  const none = await jazzInPools({rpc: c.rpc, index: idx, address: OTHER, infra: INFRA});   // not indexed for OTHER yet: 0, never more
  assert.equal(none.inPools, '0'); assert.equal(none.wallet, null);
  assert.equal(c.calls.length, before, 'a wallet with no indexed position costs no chain read');
  assert.equal((await jazzInPools({rpc: c.rpc, index: idx, address: LOCK, infra: INFRA})).inPools, '0'); assert.equal(c.calls.length, before, 'nor does infrastructure');
});

test('a position whose key is not the pool the index found it in is not counted; empty liquidity counts 0', async () => {
  const idx = await jazzPoolIndex({rpc: chain().rpc, infra: INFRA});
  const moved = await jazzInPools({rpc: chain({info7Pool: POOL_KEY}).rpc, index: idx, address: HOLDER, infra: INFRA});
  assert.deepEqual(moved.positions.map(p => p.tokenId), ['9']);
  const empty = await jazzInPools({rpc: chain({liq7: 0n}).rpc, index: idx, address: HOLDER, infra: INFRA});
  assert.deepEqual(empty.positions.map(p => p.tokenId), ['9']);
});

test('reads that do not answer fail the read (a reader then counts 0), never a partial amount', async () => {
  const idx = await jazzPoolIndex({rpc: chain().rpc, infra: INFRA});
  const broken = async batch => (await chain().rpc(batch)).map((x, i) => i === 0 && batch.length > 1 ? null : x);   // the wallet balance
  await assert.rejects(jazzInPools({rpc: broken, index: idx, address: HOLDER, infra: INFRA}), /pool read unavailable/);
  const noPrice = async batch => (await chain().rpc(batch)).map((x, i) => batch[i][1]?.[0]?.to === STATE_VIEW ? null : x);
  await assert.rejects(jazzInPools({rpc: noPrice, index: idx, address: HOLDER, infra: INFRA}), /pool price unavailable/);
  const noHead = async batch => batch[0][0] === 'eth_blockNumber' ? [null] : chain().rpc(batch);
  await assert.rejects(jazzInPools({rpc: noHead, index: idx, address: HOLDER, infra: INFRA}), /head unavailable/);
  await assert.rejects(jazzInPools({rpc: chain().rpc, index: null, address: HOLDER, infra: INFRA}), /index unavailable/);
  await assert.rejects(jazzInPools({rpc: chain().rpc, index: idx, address: 'nope', infra: INFRA}), /0x address/);
  const behind = chain({head: 119_700_000});   // a node behind the index block
  await assert.rejects(jazzInPools({rpc: behind.rpc, index: idx, address: HOLDER, infra: INFRA}), /head unavailable/);
});

test('holder pass: $JAZZ in pools counts toward standing and says so; a failed pool read counts 0', () => {
  const row = {address: HOLDER, balance: 60_000, staked: 0, daysAboveMinimum: null};
  const plain = holderPass(row, {day: '2026-12-09'});
  assert.equal(plain.tier.name, 'none'); assert.equal(plain.inPools, 0); assert.equal(plain.poolsRead, 'unavailable'); assert.equal(plain.tier.by, 'holding');
  const lp = holderPass(row, {day: '2026-12-09', pools: {inPools: 50_000, positions: [{tokenId: '7', venue: 'uniswap-v4', jazz: (50_000n * 10n ** 18n).toString(), inRange: true}], block: 5}});
  assert.equal(lp.standing, 110_000); assert.equal(lp.tier.name, 'Member'); assert.equal(lp.tier.by, 'holding + in pools');
  assert.deepEqual(lp.pools.positions, [{tokenId: '7', venue: 'uniswap-v4', jazz: 50_000, inRange: true}]);
  assert.equal(lp.poolRule, POOL_RULE); assert.equal(lp.poolsRead, 'live');
  const onlyPools = holderPass({...row, balance: 0}, {pools: {inPools: 150_000, positions: [], block: 5}, burned: 10});
  assert.equal(onlyPools.tier.by, 'in pools + burned');
});
