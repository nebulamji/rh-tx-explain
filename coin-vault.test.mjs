// coin-vault.test.mjs: cat_coin_vault against a fake Robinhood Chain (every read keyed by its exact calldata).
import test from 'node:test';
import assert from 'node:assert/strict';
import {catCoinVault, units, toRaw, CAT_COIN_VAULT_TOOL} from './coin-vault.mjs';
import {executeBatchData} from './cat-coin.mjs';
import {sel} from './montra.mjs';

const A = n => '0x' + String(n).repeat(40).slice(0, 40);
const FACTORY = '0x584c33f73d19f31af9ecd0dbac6670a07befa6a7', VAULTS = '0xcc5ad50bc772a9d6c7ed13e6200d6393030bc63a';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SPLITTER = A('5'), COIN = A('c'), VAULT = A('7'), CATW = A('9'), HOLDER = A('a'), STAKER = A('b'), SENDER = A('d');
const env = {CAT_COIN_FACTORY: FACTORY, CAT_COIN_VAULTS: VAULTS};
const w = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.slice(2).padStart(64, '0');
const ret = (...xs) => '0x' + xs.map(x => (typeof x === 'string' && x.startsWith('0x') ? aw(x) : w(x))).join('');
const NOW = Date.parse('2026-12-02T16:00:00Z'), NOW_S = NOW / 1000;

function chain(over = {}) {
  const s = {splitter: SPLITTER, isSplitter: 1, catId: 586, catWallet: CATW, coin: COIN, quote: USDG, vault: VAULT, stakersBps: 6400, burnBps: 2000,
    vaultFactory: VAULTS, isVault: 1, token: COIN, vquote: USDG, builderBps: 0, totalStaked: 10n ** 21n, decimals: 18,
    stream0: [0, 0, 0, 0], stream1: [(10n ** 18n) * 1_000_000n / 86400n * 86400n / 86400n, NOW_S + 3600, 5_000_000, 0],
    received: 100_000_000, burned: 20_000_000, toStakers: 64_000_000, toCat: 16_000_000, pending: [1_000_000, 0, 2_000_000, 0],
    staked: 5n * 10n ** 20n, earned: [0, 1_234_567], owner: HOLDER, code: '0x1234', balance: 50_000_000, sim: '0x', simHarvest: '0x', ...over};
  const map = new Map(), put = (to, sig, args, v) => map.set(to.toLowerCase() + ':' + sel(sig) + args, v);
  put(FACTORY, 'splitterOfCat(uint256)', w(586), ret(s.splitter));
  put(FACTORY, 'catWalletOf(uint256)', w(586), ret(CATW));
  put(FACTORY, 'isSplitter(address)', aw(SPLITTER), ret(s.isSplitter));
  for (const [sig, v] of [['catId()', s.catId], ['catWallet()', s.catWallet], ['coin()', s.coin], ['quote()', s.quote], ['vault()', s.vault], ['STAKERS_BPS()', s.stakersBps],
    ['BURN_BPS()', s.burnBps], ['vaultFactory()', s.vaultFactory], ['pending()', null]]) if (v != null) put(SPLITTER, sig, '', ret(v));
  put(SPLITTER, 'pending()', '', ret(...s.pending));
  for (const [sig, v] of [['received(address)', s.received], ['burned(address)', s.burned], ['toStakers(address)', s.toStakers], ['toCat(address)', s.toCat]]) put(SPLITTER, sig, aw(USDG), ret(v));
  put(VAULTS, 'isVault(address,address,address)', aw(VAULT) + aw(COIN) + aw(USDG), ret(s.isVault));
  put(VAULT, 'token()', '', ret(s.token)); put(VAULT, 'quote()', '', ret(s.vquote)); put(VAULT, 'builderBps()', '', ret(s.builderBps));
  put(VAULT, 'totalStaked()', '', ret(s.totalStaked)); put(VAULT, 'stream(uint256)', w(0), ret(...s.stream0)); put(VAULT, 'stream(uint256)', w(1), ret(...s.stream1));
  put(VAULT, 'staked(address)', aw(STAKER), ret(s.staked)); put(VAULT, 'earned(address)', aw(STAKER), ret(...s.earned));
  put(COIN, 'decimals()', '', ret(s.decimals));
  put(CATW, 'owner()', '', ret(s.owner)); put(USDG, 'balanceOf(address)', aw(CATW), ret(s.balance));
  const seen = [];
  const rpc = async calls => calls.map(([m, p]) => {
    seen.push([m, p]);
    if (m === 'eth_getCode') return s.code;
    const {to, data, from} = p[0], d = data.slice(2).toLowerCase();
    if (low(to) === SPLITTER && from && [sel('harvest()'), sel('harvestCoin()')].includes(d)) return s.simHarvest;
    if (low(to) === CATW && from) return s.sim;
    return map.has(low(to) + ':' + d) ? map.get(low(to) + ':' + d) : null;
  });
  rpc.seen = seen;
  return rpc;
}
const low = a => String(a).toLowerCase();
const run = (args, over, e = env) => catCoinVault({cat: 586, ...args}, {rpc: chain(over), env: e, now: () => NOW});

test('closed until both factories are named', async () => {
  assert.equal((await catCoinVault({cat: 586}, {rpc: chain(), env: {}})).code, 'not-open');
  assert.equal((await catCoinVault({cat: 586}, {rpc: chain(), env: {CAT_COIN_FACTORY: FACTORY}})).code, 'not-open');
});

test('bad input refuses before any read', async () => {
  for (const a of [{cat: 0}, {cat: 5679}, {cat: 'x'}, {action: 'stake'}, {wallet: '0x12'}, {from: 'nope'}, {action: 'harvest'}]) {
    const rpc = chain(); const r = await catCoinVault({cat: 586, ...a}, {rpc, env});
    assert.equal(r.status, 'refused', JSON.stringify(a)); assert.equal(rpc.seen.length, 0, JSON.stringify(a));
  }
});

test('a Cat with no coin reads as no-coin; harvest and payout refuse', async () => {
  const r = await run({}, {splitter: '0x' + '0'.repeat(40)});
  assert.equal(r.status, 'no-coin'); assert.equal(r.catWallet, CATW);
  assert.equal((await run({action: 'harvest', from: SENDER}, {splitter: '0x' + '0'.repeat(40)})).code, 'no-coin');
});

test('a splitter made but not bound reads as not-launched', async () => {
  const r = await run({}, {coin: '0x' + '0'.repeat(40)});
  assert.equal(r.status, 'not-launched'); assert.equal(r.pair, 'USDG');
  assert.deepEqual([r.shares.burnPct, r.shares.stakersPct, r.shares.catPct], [20, 64, 16]);
  assert.equal((await run({action: 'payout', amount: '1'}, {coin: '0x' + '0'.repeat(40)})).code, 'not-bound');
});

test('the live read: shares, totals, harvestable, the vault and one wallet', async () => {
  const r = await run({wallet: STAKER});
  assert.equal(r.status, 'live'); assert.equal(r.splitter, SPLITTER); assert.equal(r.vault, VAULT); assert.equal(r.coin, COIN);
  assert.deepEqual([r.shares.burnPct, r.shares.stakersPct, r.shares.catPct], [20, 64, 16]);
  assert.deepEqual(r.fees, {received: '100', burned: '20', toStakers: '64', toCat: '16', unit: 'USDG', harvestable: '3', coinHarvestable: '0'});
  assert.equal(r.vaultState.totalStaked, '1000');
  assert.equal(r.vaultState.toStakers.USDG.streaming, true); assert.equal(r.vaultState.toStakers.USDG.held, '5');
  assert.equal(r.vaultState.toStakers.coin.streaming, false);
  assert.equal(r.vaultState.noStakers, null);
  assert.deepEqual(r.position.earned, {coin: '0', USDG: '1.234567'}); assert.equal(r.position.staked, '500');
  assert.equal(r.staking.open, false);
  assert.equal((await run({}, {}, {...env, CAT_COIN_STAKING: 'on'})).staking.open, true);
});

test('nobody staked: the read says what arrives waits', async () => {
  const r = await run({}, {totalStaked: 0});
  assert.match(r.vaultState.noStakers, /starts streaming once someone stakes/);
});

test('anything that does not answer as the City\'s refuses as a mismatch', async () => {
  for (const over of [{isSplitter: 0}, {catId: 587}, {catWallet: A('8')}, {vaultFactory: A('8')}, {isVault: 0}, {builderBps: 100}, {token: A('8')}, {vquote: A('8')}, {decimals: 9}, {quote: A('8')}]) {
    const r = await run({}, over); assert.equal(r.code, 'mismatch', JSON.stringify(over));
  }
  assert.equal((await run({}, {burnBps: 2500})).code, 'unavailable');
});

test('a chain that throws or goes silent is unavailable, never "no coin"', async () => {
  const boom = async () => { throw Error('down'); };
  assert.equal((await catCoinVault({cat: 586}, {rpc: boom, env})).code, 'unavailable');
  const silent = async calls => calls.map(() => null);
  assert.equal((await catCoinVault({cat: 586}, {rpc: silent, env})).code, 'unavailable');
});

test('harvest: one transaction to the Cat\'s splitter, simulated from the sender', async () => {
  const r = await run({action: 'harvest', from: SENDER});
  assert.equal(r.transactions.length, 1);
  assert.deepEqual({...r.transactions[0], what: undefined}, {chainId: 4663, from: SENDER, to: SPLITTER, value: '0x0', data: '0x' + sel('harvest()'), what: undefined});
  assert.match(r.transactions[0].what, /3 USDG/);
  const both = await run({action: 'harvest', from: SENDER}, {pending: [0, 7n * 10n ** 18n, 0, 0]});
  assert.deepEqual(both.transactions.map(t => t.data), ['0x' + sel('harvestCoin()')]);
  assert.equal((await run({action: 'harvest', from: SENDER}, {pending: [0, 0, 0, 0]})).code, 'nothing-to-harvest');
  assert.equal((await run({action: 'harvest', from: SENDER}, {simHarvest: null})).code, 'simulation-failed');
});

test('payout: the Cat\'s wallet sends the pair to its vault and syncs it, one executeBatch from its holder', async () => {
  const r = await run({action: 'payout', amountText: '25.5'});
  assert.equal(r.amount.raw, '25500000'); assert.equal(r.holder, HOLDER);
  const want = executeBatchData([{to: USDG, value: 0n, data: sel('transfer(address,uint256)') + aw(VAULT) + w(25_500_000), operation: 0},
    {to: VAULT, value: 0n, data: sel('sync()'), operation: 0}]);
  assert.deepEqual({...r.transactions[0], what: undefined}, {chainId: 4663, from: HOLDER, to: CATW, value: '0x0', data: want, what: undefined});
  assert.ok(want.includes('a9059cbb' + aw(VAULT) + w(25_500_000)), 'transfer(vault, amount) inside');
  assert.ok(want.includes(sel('sync()')), 'sync() inside');
  assert.equal((await run({action: 'payout', amount: '25500000'})).transactions[0].data, want);
});

test('payout refuses: wrong signer, short balance, no wallet, bad amount, a reverting simulation', async () => {
  assert.equal((await run({action: 'payout', amount: '1', from: SENDER})).code, 'not-holder');
  assert.equal((await run({action: 'payout', amount: '1', from: HOLDER})).status, 'live');
  assert.equal((await run({action: 'payout', amountText: '50.000001'})).code, 'balance');
  assert.equal((await run({action: 'payout', amount: '1'}, {code: '0x'})).code, 'no-wallet');
  for (const a of [{}, {amount: '0'}, {amountText: '1.0000001'}, {amountText: '-1'}, {amount: '1e6'}]) assert.equal((await run({action: 'payout', ...a})).code, 'bad-input', JSON.stringify(a));
  assert.equal((await run({action: 'payout', amount: '1'}, {sim: null})).code, 'simulation-failed');
  const none = await run({action: 'payout', amount: '1'}, {totalStaked: 0});
  assert.ok(none.notes.some(n => /waits in the vault/.test(n)));
});

test('units and toRaw', () => {
  assert.equal(units(25_500_000n, 6), '25.5'); assert.equal(units(1n, 18), '0.000000000000000001'); assert.equal(units(0n, 6), '0');
  assert.equal(toRaw('25.5', 6), 25_500_000n); assert.equal(toRaw('7', 18), 7n * 10n ** 18n);
  assert.equal(toRaw('1.0000001', 6), null); assert.equal(toRaw('abc', 6), null); assert.equal(toRaw('', 6), null);
});

test('the tool takes only its own fields', () => {
  assert.equal(CAT_COIN_VAULT_TOOL.inputSchema.additionalProperties, false);
  assert.deepEqual(CAT_COIN_VAULT_TOOL.inputSchema.required, ['cat']);
});

test('worker: listed only with both factories and CAT_COIN_PANE=on; callable once the factories are named', async () => {
  const {default: worker} = await import('./worker.mjs');
  const mcp = (e, method, params) => worker.fetch(new Request('https://fixture.example/mcp?full=1&actions=on', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), e, {waitUntil() {}}).then(r => r.json());
  const names = async e => (await mcp(e, 'tools/list')).result.tools.map(x => x.name);
  assert(!(await names({})).includes('cat_coin_vault'));
  assert(!(await names(env)).includes('cat_coin_vault'), 'dark until the pane opens');
  assert(!(await names({CAT_COIN_PANE: 'on'})).includes('cat_coin_vault'), 'the flag alone is not enough');
  assert((await names({...env, CAT_COIN_PANE: 'on'})).includes('cat_coin_vault'));
  const r = (await mcp({}, 'tools/call', {name: 'cat_coin_vault', arguments: {cat: 586}})).result;
  assert.equal(r.isError, true); assert.equal(r.structuredContent.code, 'not-open');
});
