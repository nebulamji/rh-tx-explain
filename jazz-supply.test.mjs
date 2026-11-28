// $JAZZ supply for listing sites (KB 11-28): GET /jazz/supply, /jazz/supply/total, /jazz/supply/circulating.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jazzSupply, units, LIQUIDITY_LOCK} from './jazz-supply.mjs';
// literal addresses, independent of the module's constants, so an address typo there fails these tests (Codex 11-28)
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', DEAD = '0x000000000000000000000000000000000000dead';
const FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e', PONS_CURVE = '0xedc210ba50ac7ed9939646e98152898f1f865a6f';
const LOCK = '0x63f78d8609bab6b1d1584407684dd7ac8554ddbb'; // JazzLiquidityLock, as wrangler.toml configures it
import worker from './worker.mjs';

const E = 10n ** 18n, hex = n => '0x' + BigInt(n).toString(16);
const BLOCK = '0x777deb3';
// the chain on 11-28: 999,961,117 total (38,883 burned by JazzFeeFlow), nothing at the dead address, curve and lock empty
const LIVE = {total: 999_961_117n * E, dead: 0n, curve: 0n, lock: 0n, feeFlow: 38_883n * E};
function chain(s = LIVE, lockAddr = LOCK) {
  return req => {
    if (req.method === 'eth_blockNumber') return BLOCK;
    const [{to, data}, block] = req.params;
    assert.equal(block, BLOCK, 'every read at the same block');
    const who = data.length > 10 ? '0x' + data.slice(-40) : null;
    if (to.toLowerCase() === JAZZ && data === '0x18160ddd') return hex(s.total);
    if (to.toLowerCase() === JAZZ && who === DEAD) return hex(s.dead);
    if (to.toLowerCase() === JAZZ && who === PONS_CURVE) return hex(s.curve);
    if (to.toLowerCase() === JAZZ && who === lockAddr) return hex(s.lock);
    if (to.toLowerCase() === FEE_FLOW && data === '0xd89135cd') return hex(s.feeFlow);
    throw Error('unexpected read ' + to + ' ' + data);
  };
}
const rpcOf = answer => async calls => calls.map(([method, params]) => { try { return answer({method, params}); } catch { return null; } });
const CLOCK = () => Date.UTC(2026, 10, 28, 21, 0);

test('units: exact 18-decimal strings, no exponent, no rounding', () => {
  assert.equal(units(999_961_117n * E), '999961117');
  assert.equal(units(1n), '0.000000000000000001');
  assert.equal(units(38_883n * E + 5n * 10n ** 17n), '38883.5');
  assert.equal(units(0n), '0');
  assert.equal(units(10n ** 27n), '1000000000');
});

test('the supply today: total, burned (all by JazzFeeFlow), circulating = total, max fixed at 1,000,000,000', async () => {
  const v = await jazzSupply({rpc: rpcOf(chain()), clock: CLOCK});
  assert.equal(v.totalSupply, '999961117');
  assert.equal(v.burned, '38883');
  assert.equal(v.circulatingSupply, '999961117', 'nothing at the dead address, the curve or the lock');
  assert.equal(v.maxSupply, '1000000000');
  assert.deepEqual(v.burnedDetail, {toZeroAddress: '38883', toDeadAddress: '0', byJazzFeeFlow: '38883'});
  assert.deepEqual(v.method.excluded, []);
  assert.match(v.method.circulatingSupply, /Both hold none, so nothing else is subtracted/);
  assert.doesNotMatch(v.method.circulatingSupply, /vesting/i, 'no claim the snapshot does not verify');
  assert.match(v.method.circulatingSupply, /only the addresses in `checked` are read/);
  assert.match(v.method.maxSupply, /no mint function and no owner/);
  assert.equal(v.asOfBlock, Number(BLOCK)); assert.equal(v.observedAt, '2026-11-28T21:00:00.000Z');
  assert.equal(v.decimals, 18); assert.equal(v.chainId, 4663);
});

test('burns to the dead address count as burned and leave circulation; a curve or lock balance is subtracted and named', async () => {
  const v = await jazzSupply({rpc: rpcOf(chain({total: 999_000_000n * E, dead: 500_000n * E, curve: 100_000n * E, lock: 25n * E, feeFlow: 1_000_000n * E})), clock: CLOCK});
  assert.equal(v.burned, '1500000', '1,000,000 to the zero address + 500,000 at the dead address');
  assert.equal(v.circulatingSupply, String(999_000_000 - 500_000 - 100_000 - 25));
  assert.equal(v.method.excluded.length, 2);
  assert.match(v.method.circulatingSupply, /Subtracted: 100000 unsold supply held by the Pons launch curve; 25 held by the JazzLiquidityLock/);
});

test('any failed or impossible read refuses: a listing site never gets a wrong number', async () => {
  await assert.rejects(jazzSupply({rpc: async () => [null]}), /did not answer/);
  const failing = rpcOf(req => { if (req.method === 'eth_blockNumber') return BLOCK; if (req.params[0].data === '0x18160ddd') throw Error('x'); return chain()(req); });
  await assert.rejects(jazzSupply({rpc: failing}), /supply read failed/);
  await assert.rejects(jazzSupply({rpc: rpcOf(chain({...LIVE, total: 10n ** 27n + 1n}))}), /out of range/);
  await assert.rejects(jazzSupply({rpc: rpcOf(chain({...LIVE, total: 10n * E, dead: 6n * E, curve: 5n * E}))}), /don't add up \(excluded/, 'never a negative circulating figure');
  await assert.rejects(jazzSupply({rpc: rpcOf(chain({...LIVE, feeFlow: 38_884n * E}))}), /don't add up \(JazzFeeFlow/);
});

// ---- the worker's routes, with the RPC stubbed as a JSON-RPC batch endpoint ----
async function withChain(answer, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(init.body), one = r => ({jsonrpc: '2.0', id: r.id, result: answer(r)});
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), {headers: {'content-type': 'application/json'}});
  };
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const get = path => worker.fetch(new Request('https://x.example' + path), {}, {waitUntil(p) { return p; }});

test('worker: GET /jazz/supply (JSON) and the plain-number /total and /circulating, free and open to any site', async () => {
  await withChain(chain(), async () => {
    const j = await get('/jazz/supply');
    assert.equal(j.status, 200); assert.equal(j.headers.get('access-control-allow-origin'), '*');
    const v = await j.json();
    for (const k of ['totalSupply', 'burned', 'circulatingSupply', 'maxSupply', 'method', 'observedAt', 'asOfBlock']) assert.ok(k in v, k);
    const t = await get('/jazz/supply/total');
    assert.equal(t.headers.get('content-type'), 'text/plain; charset=utf-8'); assert.equal(await t.text(), '999961117');
    const c = await get('/jazz/supply/circulating');
    assert.equal(await c.text(), '999961117'); assert.equal(c.headers.get('access-control-allow-origin'), '*');
  });
});

test('worker: when the chain read fails, 503 with no number (never a cached or partial figure)', async () => {
  await withChain(() => { throw Error('down'); }, async () => {
    const t = await get('/jazz/supply/total');
    assert.equal(t.status, 503); assert.equal(await t.text(), 'unavailable\n'); assert.equal(t.headers.get('cache-control'), 'no-store');
    const j = await get('/jazz/supply');
    assert.equal(j.status, 503); assert.ok((await j.json()).error);
  });
});

test('the lock address: the module default equals wrangler.toml\'s LIQUIDITY_LOCK, and the worker reads env.LIQUIDITY_LOCK', async () => {
  const toml = readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8').match(/^LIQUIDITY_LOCK\s*=\s*"(0x[0-9a-fA-F]{40})"/m)[1];
  assert.equal(LIQUIDITY_LOCK, toml.toLowerCase(), 'one address, not two copies that can drift');
  const other = '0x' + 'ab'.repeat(20);
  await withChain(chain({...LIVE, lock: 7n * E}, other), async () => {
    const r = await worker.fetch(new Request('https://x.example/jazz/supply'), {LIQUIDITY_LOCK: other}, {waitUntil(p) { return p; }});
    const v = await r.json();
    assert.equal(v.method.checked.liquidityLock, other);
    assert.equal(v.circulatingSupply, String(999_961_117 - 7), 'the configured lock\'s balance is the one subtracted');
  });
});

test('responses advertise at most the snapshot\'s remaining minute', async () => {
  await withChain(chain(), async () => {
    const r = await get('/jazz/supply/total');
    const m = Number((r.headers.get('cache-control').match(/max-age=(\d+)/) || [])[1]);
    assert.ok(m > 0 && m <= 60, r.headers.get('cache-control'));
  });
});
