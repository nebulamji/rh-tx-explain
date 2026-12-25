// cat_coin_launch (cat-coin.mjs): a JazzCat's coin as one unsigned executeBatch for its holder, offline against a fake chain.
// The batch itself is proven on a fork of Robinhood Chain in stakekit test/CatCoinLaunchFork.t.sol (12-02).
import test from 'node:test';
import assert from 'node:assert/strict';
import {catCoinLaunch, catCoinOf, executeBatchData, BURN_BPS, stakersBpsOf, KNOWN_7702_DELEGATES} from './cat-coin.mjs';
import {sel} from './montra.mjs';

const OTHER = '0x' + '0e'.repeat(20);
const FACTORY = '0x' + 'fa'.repeat(20), VAULTS = '0x' + 'cc'.repeat(20), SPLITTER = '0x' + '5b'.repeat(20), COIN = '0x' + 'c0'.repeat(20), VAULT = '0x' + 'ba'.repeat(20);
const WALLET = '0xc0b60dd250e1f8baaf1011b70e1ee298b8258e06', HOLDER = '0xaac70494b8e0a5315176cef5bf996f63a38cde2c';
const PONS = '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const ECON = '0x1ad0830e60b9000b5718ab3eb0044d7b6cd63a67997847861e7f3c8675bfb84a', FEE = 500000000000000n;
const env = {CAT_COIN_FACTORY: FACTORY, CAT_COIN_VAULTS: VAULTS};
const w = a => '0x' + String(a).replace(/^0x/, '').padStart(64, '0');
const args = (o = {}) => ({cat: 589, name: 'Cat Coin', symbol: 'CATC', logo: 'https://newjazzcity.pages.dev/favicon.png', ...o});
const EPOCH = '0x' + 'e9'.repeat(32);
const MODES = (o = {}) => ({holder: HOLDER, epoch: EPOCH, params: JSON.stringify({work: ['reads'], shares: {coinStakersPct: 50, profitStakersPct: 20, payout: 'quarterly'}}), ...o});

function chain(over = {}) {
  const calls = [];
  const answer = ([m, p]) => {
    if (m === 'eth_getCode') return over.code?.[p[0]] ?? '0x6080';
    if (m === 'eth_chainId') return over.chainId ?? '0x1237';
    if (m === 'eth_blockNumber') return '0x7a41000';
    const {to, data, from, value} = p[0], s = data.slice(2, 10), t = to.toLowerCase();
    if (t === WALLET && s === sel('owner()')) return w(over.owner ?? HOLDER);
    if (t === '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2' && s === sel('ownerOf(uint256)')) return w(HOLDER);
    if (t === FACTORY && s === sel('VAULT_FACTORY()')) return w(over.vf ?? VAULTS);
    if (t === FACTORY && s === sel('splitterFor(uint256,address,uint16)')) return w(SPLITTER);
    if (t === FACTORY && s === sel('splitterOfCat(uint256)')) return 'ofCat' in over ? (over.ofCat === null ? null : w(over.ofCat)) : w(0);
    if (t === OTHER && s === sel('coin()')) return w(over.otherCoin ?? 0);
    if (t === PONS && s === sel('launchFee()')) return w(FEE.toString(16));
    if (t === PONS && s === sel('previewLaunchEconomics(uint256,address)')) return ECON;
    if (t === PONS && s === sel('approvedPairTokens(address)')) return w(over.approved ?? 1);
    if (t === SPLITTER && s === sel('coin()')) { if (over.coinRead === 'throw') throw new Error('node down'); if (over.coinRead === 'null') return null; return over.bound ? w(over.bound) : null; }   // not deployed yet: no answer
    if (t === PONS && from) return over.launch === null ? null : w(COIN);                  // the launch, simulated
    if (t === VAULTS && s === sel('vaultFor(address,address)')) return w(VAULT);
    if (t === WALLET && s === sel('executeBatch((address,uint256,bytes,uint8)[])')) { if (over.batch === 'throw') throw new Error('node down'); return over.batch === null ? null : '0x' + '00'.repeat(64); }
    throw new Error('unexpected call ' + t + ' ' + s);
  };
  return {calls, deps: {env, rpc: async cs => { calls.push(...cs); return cs.map(answer); }, walletOf: async () => WALLET, holderOf: async () => HOLDER,
    controlOf: async () => EPOCH, modesOf: async () => ('modes' in over ? over.modes : MODES())}};
}

// the four operations back out of executeBatch calldata (offsets as encoded)
function opsOf(data) {
  const h = data.slice(10), at = i => h.slice(i * 2, i * 2 + 64), n = Number(BigInt('0x' + at(32)));
  return Array.from({length: n}, (_, k) => {
    const base = 64 + Number(BigInt('0x' + at(64 + 32 * k)));
    const len = Number(BigInt('0x' + at(base + 128)));
    return {to: '0x' + at(base).slice(24), value: BigInt('0x' + at(base + 32)), op: Number(BigInt('0x' + at(base + 96))), data: h.slice((base + 160) * 2, (base + 160 + len) * 2)};
  });
}

test('one transaction from the holder to the Cat wallet: make, launch (fees to the splitter), deployVault, bind', async () => {
  const {calls, deps} = chain();
  const r = await catCoinLaunch(args(), deps);
  assert.equal(r.status, 'ready', JSON.stringify(r));
  assert.deepEqual([r.transaction.from, r.transaction.to, BigInt(r.transaction.value)], [HOLDER, WALLET, FEE], 'the holder sends it, with the launch fee');
  assert.equal(r.transaction.data.slice(0, 10), '0x43629a73', 'AccountV3 executeBatch');
  const ops = opsOf(r.transaction.data);
  assert.deepEqual(ops.map(o => [o.to, o.value, o.op]), [[FACTORY, 0n, 0], [PONS, FEE, 0], [VAULTS, 0n, 0], [SPLITTER, 0n, 0]]);
  assert.equal(ops[0].data, sel('make(uint256,address,uint16)') + w((589).toString(16)).slice(2) + w(USDG).slice(2) + w((4000).toString(16)).slice(2), 'the mandate\'s 50% of what is left after the burn = 4000 bps');
  assert.ok(ops[1].data.startsWith(sel('launchToken((string,string,string,string,(string,string,string,string,string),address,uint16,bool,bytes32,bytes32),uint256,address)')));
  assert.ok(ops[1].data.includes(w(SPLITTER).slice(2)), 'the creator-fee recipient is the splitter');
  assert.equal(ops[2].data, sel('deployVault(address,address)') + w(COIN).slice(2) + w(USDG).slice(2));
  assert.equal(ops[3].data, sel('bind(address)') + w(COIN).slice(2));
  // the coin was predicted by simulating the launch FROM THE CAT'S WALLET (the deployer Pons records), fee credited
  const sim = calls.find(c => c[0] === 'eth_call' && c[1][0].to.toLowerCase() === PONS && c[1][0].from);
  assert.equal(sim[1][0].from, WALLET); assert.equal(BigInt(sim[1][0].value), FEE); assert.ok(sim[1][2][WALLET].balance);
  // and the whole batch simulated from the holder
  const whole = calls.find(c => c[0] === 'eth_call' && c[1][0].to.toLowerCase() === WALLET && c[1][0].data === r.transaction.data);
  assert.equal(whole[1][0].from, HOLDER); assert.equal(BigInt(whole[1][0].value), FEE, 'simulated with the fee sent in, as the holder will send it');
  assert.deepEqual([r.coin.predicted, r.splitter, r.vault, r.catWallet, r.holder], [COIN, SPLITTER, VAULT, WALLET, HOLDER]);
  assert.deepEqual(r.fees, {burnBps: BURN_BPS, stakersBps: 4000, catBps: 4000, mandate: {coinStakersPct: 50}, how: r.fees.how});
  assert.match(r.fees.how, /20% for the \$JAZZ burn .*JazzFeeFlow.*once its first auction runs.*40% to the coin's stakers \(your mandate: 50%.*40% to the Cat's own wallet.*no owner; Pons' operator can redirect.*3-day notice/);
  assert.equal(r.fees.how.includes('No owner can change it'), false);
  assert.equal(r.execution, false); assert.equal(r.custody, false);
  const again = await catCoinLaunch(args(), chain().deps);
  assert.equal(again.transaction.data, r.transaction.data, 'the same ask gives the same coin (a stable salt)');
});

test('refused: dark until both contracts are named, bad inputs, and every chain check', async () => {
  const ok = chain().deps;
  assert.equal((await catCoinLaunch(args(), {...ok, env: {}})).code, 'not-open');
  assert.equal((await catCoinLaunch(args(), {...ok, env: {CAT_COIN_FACTORY: FACTORY}})).code, 'not-open');
  for (const bad of [{cat: 0}, {cat: 5679}, {pair: 'ETH'}, {symbol: 'no spaces!'}, {logo: 'http://x'}, {salt: '0x12'}])
    assert.equal((await catCoinLaunch(args(bad), ok)).status, 'refused', JSON.stringify(bad));
  const all = await catCoinLaunch(args(), chain({modes: MODES({params: JSON.stringify({shares: {coinStakersPct: 100, profitStakersPct: 0, payout: 'monthly'}})})}).deps);
  assert.deepEqual([all.fees.stakersBps, all.fees.catBps], [8000, 0], 'a 100% mandate: burn 20% + stakers 80%');
  assert.deepEqual([0, 1, 37, 100].map(stakersBpsOf), [0, 80, 2960, 8000]);
  const cases = [[{code: {[WALLET]: '0x'}}, 'no-wallet'], [{owner: '0x' + '11'.repeat(20)}, 'unavailable'], [{vf: '0x' + '22'.repeat(20)}, 'mismatch'],
    [{code: {[VAULTS]: '0x'}}, 'mismatch'], [{approved: 0}, 'pair-not-approved'], [{bound: COIN}, 'already-launched'], [{launch: null}, 'simulation-failed'], [{batch: null}, 'simulation-failed'],
    [{batch: 'throw'}, 'unavailable'],
    // one coin per Cat (review-2 7:44 AM ET P3): another splitter already made for this Cat is refused before any gas
    [{ofCat: OTHER}, 'one-coin-per-cat'], [{ofCat: OTHER, otherCoin: COIN}, 'one-coin-per-cat'], [{ofCat: null}, 'unavailable'], [{ofCat: SPLITTER, bound: COIN}, 'already-launched'],
    // shell 8:31 AM ET P3: fail closed: a thrown coin() read refuses; a made splitter that doesn't answer refuses
    [{coinRead: 'throw'}, 'unavailable'], [{ofCat: SPLITTER, coinRead: 'null'}, 'unavailable'],
    // the stakers' share only from the holder's own mandate under the Cat's current control (shell 12:22 readers' rule)
    [{modes: null}, 'shares-not-set'], [{modes: MODES({epoch: '0x' + '11'.repeat(32)})}, 'shares-not-set'], [{modes: MODES({holder: '0x' + '22'.repeat(20)})}, 'shares-not-set'],
    [{modes: MODES({params: JSON.stringify({work: ['reads']})})}, 'shares-not-set'], [{modes: MODES({params: JSON.stringify({shares: {coinStakersPct: 101}})})}, 'shares-not-set'],
    [{modes: MODES({params: JSON.stringify({shares: {coinStakersPct: 12.5}})})}, 'shares-not-set'], [{modes: MODES({params: 'not json'})}, 'shares-not-set']];
  for (const [over, code] of cases) {
    const r = await catCoinLaunch(args(), chain(over).deps);
    assert.equal(r.status, 'refused', JSON.stringify(over)); assert.equal(r.code, code, JSON.stringify(over));
  }
  assert.equal((await catCoinLaunch(args(), {...ok, walletOf: async () => { throw new Error('rpc down'); }})).code, 'unavailable');
  assert.equal((await catCoinLaunch(args({stakersBps: 8000}), ok)).fees.stakersBps, 4000, 'a stakersBps argument is ignored: the mandate decides');
});

test('executeBatch calldata matches cast calldata byte for byte', () => {
  // cast calldata "executeBatch((address,uint256,bytes,uint8)[])" "[(0x2e23…470b,0,0x2e6d784a00,0),(0x7eD5…EC7e,500000000000000,0x,0),(0x5615…b72f,0,0x3389…ab,1)]"
  const want = '0x43629a73000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000001c00000000000000000000000002e234dae75c793f67a35089c9d99245e1c58470b00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000052e6d784a000000000000000000000000000000000000000000000000000000000000000000000000000000007ed598bcef8bd9edd8c97a195c6d13f40801ec7e0000000000000000000000000000000000000000000000000001c6bf526340000000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005615deb798bb3e4dfa0139dfa1b3d433cc23b72f000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000004d338919c8000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ab00000000000000000000000000000000000000';
  const got = executeBatchData([{to: '0x2e234DAe75C793f67A35089C9d99245E1C58470b', value: 0n, data: '2e6d784a00', operation: 0}, {to: '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e', value: 500000000000000n, data: '', operation: 0},
    {to: '0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f', value: 0n, data: '338919c8000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ab', operation: 1}]);
  assert.equal(got, want);
});

test('worker: dark = unlisted and refused until both contracts are named; then listed', async () => {
  const {default: worker} = await import('./worker.mjs');
  const mcp = (e, method, params) => worker.fetch(new Request('https://fixture.example/mcp?full=1&actions=on', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), e, {waitUntil() {}}).then(r => r.json());
  const names = async e => (await mcp(e, 'tools/list')).result.tools.map(x => x.name);
  assert(!(await names({})).includes('cat_coin_launch'));
  assert(!(await names({CAT_COIN_FACTORY: FACTORY})).includes('cat_coin_launch'), 'one address is not enough');
  assert((await names(env)).includes('cat_coin_launch'));
  const r = (await mcp({}, 'tools/call', {name: 'cat_coin_launch', arguments: args()})).result;
  assert.equal(r.isError, true); assert.equal(r.structuredContent.code, 'not-open');
});

test('one coin per Cat: the refusal names the other splitter and its coin; the same terms made but unbound still plan', async () => {
  const r = await catCoinLaunch(args(), chain({ofCat: OTHER, otherCoin: COIN}).deps);
  assert.match(r.error || r.message || JSON.stringify(r), new RegExp(OTHER.slice(2, 12) + '.*' + COIN.slice(2, 12)));
  const same = await catCoinLaunch(args(), chain({ofCat: SPLITTER, bound: '0'}).deps);   // made, coin() answers zero
  assert.equal(same.status, 'ready', 'make() returns the same splitter for the same inputs');
  assert.match(same.steps[0], /only the Cat's own wallet may, once/);
  assert.doesNotMatch(JSON.stringify(same), /anyone may/);
});

test('catCoinOf: splitterOfCat then coin(), never "deployed by the Cat wallet"', async () => {
  const fake = (ofCat, coin) => ({env, rpc: async cs => cs.map(([, [c]]) => {
    const s = c.data.slice(2, 10), t = c.to.toLowerCase();
    if (t === FACTORY && s === sel('splitterOfCat(uint256)')) return ofCat;
    if (t === SPLITTER && s === sel('coin()')) return coin;
    throw new Error('unexpected ' + t + ' ' + s);
  })});
  assert.deepEqual(await catCoinOf(589, fake(w(SPLITTER), w(COIN))), {splitter: SPLITTER, coin: COIN});
  assert.deepEqual(await catCoinOf(589, fake(w(SPLITTER), w(0))), {splitter: SPLITTER, coin: null}, 'made, not yet bound');
  assert.equal(await catCoinOf(589, fake(w(0), null)), null, 'no splitter: no coin');
  await assert.rejects(catCoinOf(589, fake(null, null)), /did not answer/, 'a silent chain is never "no coin"');
  await assert.rejects(catCoinOf(589, fake(w(SPLITTER), null)), /did not answer/);
  assert.equal(await catCoinOf(589, {env: {}, rpc: async () => { throw new Error('no call expected'); }}), null, 'dark: no factory named');
  assert.equal(await catCoinOf(0, fake(w(SPLITTER), w(COIN))), null);
});

test('EIP-7702 holders (demand 9:28, shell 9:29): a known delegator signs; other delegates and contracts are refused in plain words', async () => {
  const MM = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
  assert.equal(KNOWN_7702_DELEGATES[MM], 'MetaMask EIP7702StatelessDeleGator');
  const as7702 = (code) => { const c = chain({code: {[HOLDER]: code}}); c.deps.holderOf = async () => null; return c.deps; };
  const ok = await catCoinLaunch(args(), as7702('0xef0100' + MM.slice(2)));
  assert.equal(ok.status, 'ready', JSON.stringify(ok).slice(0, 200));
  assert.equal(ok.holder, HOLDER);
  assert.deepEqual(ok.holderDelegation, {standard: 'EIP-7702', delegate: MM, contract: 'MetaMask EIP7702StatelessDeleGator'});
  assert.ok(ok.notes.some(n => /delegates to MetaMask EIP7702StatelessDeleGator .*it still signs this as itself/.test(n)));
  const unknown = await catCoinLaunch(args(), as7702('0xef0100' + 'ab'.repeat(20)));
  assert.equal(unknown.code, 'holder-delegate-unknown');
  assert.doesNotMatch(JSON.stringify(unknown), /right now/);
  for (const code of ['0x6080604052', '0xef0100' + MM.slice(2) + '00', '0xef01' + MM.slice(2)]) {
    const r = await catCoinLaunch(args(), as7702(code));
    assert.equal(r.code, 'holder-is-contract', code); assert.match(JSON.stringify(r), /held by a contract/); assert.doesNotMatch(JSON.stringify(r), /right now/);
  }
  const plain = await catCoinLaunch(args(), chain().deps);
  assert.equal(plain.status, 'ready'); assert.equal(plain.holderDelegation, undefined, 'a plain EOA holder carries no delegation');
});

test('review-2 P3: the 7702 fallback reads one pinned block on Robinhood Chain; a holder that just turned plain is "unavailable"', async () => {
  const MM = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
  const deps = (over) => { const c = chain(over); c.deps.holderOf = async () => null; return c; };
  const c = deps({code: {[HOLDER]: '0xef0100' + MM.slice(2)}});
  assert.equal((await catCoinLaunch(args(), c.deps)).status, 'ready');
  const pinned = c.calls.filter(([m, p]) => (m === 'eth_getCode' && p[0] === HOLDER) || (m === 'eth_call' && p[0].to === '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2'));
  assert.ok(pinned.length === 2 && pinned.every(([, p]) => p[p.length - 1] === '0x7a41000'), 'ownerOf and getCode at the same pinned block');
  const turned = await catCoinLaunch(args(), deps({code: {[HOLDER]: '0x'}}).deps);
  assert.equal(turned.code, 'unavailable'); assert.doesNotMatch(JSON.stringify(turned), /held by a contract/);
  assert.equal((await catCoinLaunch(args(), deps({chainId: '0x1', code: {[HOLDER]: '0xef0100' + MM.slice(2)}}).deps)).code, 'unavailable', 'another chain');
});
