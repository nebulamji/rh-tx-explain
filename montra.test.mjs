import test from 'node:test';
import assert from 'node:assert/strict';
import {launchCalldata, attributionSuffix, sel, LAUNCH_SIG, montraLaunch, montraMenu, MONTRA_RPC, MONTRA_REGISTRY, CITY_ELYSIUM} from './montra.mjs';
import {refreshAirportChecks} from './tao.mjs';
import {setKeyed} from './read-proxy.mjs';

// Golden: the same LaunchParams encoded by viem's encodeFunctionData with Montra's published LaunchFactory ABI (11-26).
const GOLDEN = '0x579ba2d5000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000001e00000000000000000000000000000000000000000000000000000000000000220000000000000000000000000000000000000000000000000000000000000026000000000000000000000000000000000000000000000000000000000000002a000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000abababababababababababababababababababababababababababababababab00000000000000000000000000000000000000000000000000000000000005200000000000000000000000000000000000000000000000000000000000000540000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000e4a617a7a204361742054687265650000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000007484f5448454144000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000012697066733a2f2f626166796578616d706c650000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000002e68747470733a2f2f6170692e6d6f6e7472616d61726b6574732e78797a2f6d657461646174612f782f696d616765000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001e41204a617a7a436174277320636f696e2e20c3bc6ec3af636f6465206f6b000000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000001600000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001c68747470733a2f2f782e636f6d2f4a415a5a574f524c445045414345000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001d68747470733a2f2f6e65776a617a7a636974792e70616765732e646576000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';
const P = {name: 'Jazz Cat Three', symbol: 'HOTHEAD', metadataURI: 'ipfs://bafyexample', logo: 'https://api.montramarkets.xyz/metadata/x/image', description: 'A JazzCat\'s coin. ünïcode ok',
  telegram: '', twitter: 'https://x.com/JAZZWORLDPEACE', discord: '', website: 'https://newjazzcity.pages.dev', extra: '', configId: 16, supply: 0, salt: 'ab'.repeat(32), firstBuyAmount: 0, firstBuyMinOut: 0};

test('montra: launch selector is the documented 0x579ba2d5', () => assert.equal(sel(LAUNCH_SIG), '579ba2d5'));
test('montra: LaunchParams encode exactly as viem does with Montra\'s ABI', () => assert.equal(launchCalldata(P), GOLDEN));
test('montra: ERC-8021 suffix matches Montra\'s documented example, and bad codes are refused', () => {
  assert.equal(attributionSuffix('my-terminal'), '6d792d7465726d696e616c0b0080218021802180218021802180218021');
  assert.throws(() => attributionSuffix('NJ'), /3-32/); assert.throws(() => attributionSuffix('Bad_Code'), /3-32/);
});

// A fake Montra RPC: registry -> factory -> menu -> predictTokenAddress -> getCode -> simulation.
const FACTORY = '0x38d3ef3a06d18fa3286fb5deafe611be725fcd15', TOKEN = '0x' + 'cc'.repeat(20);
const w = n => BigInt(n).toString(16).padStart(64, '0');
const row = ({quote = 0, fee, early = 0, window = 0, enabled = 1}) => '0x' + [0, quote, 10n ** 27n, 200, 0, 0, 0, fee, 0, 4000, 0, early, window, 0, 0, 3600, 25, 0, enabled, 1].map(w).join('');
const ROWS = [row({fee: 10000}), row({fee: 20000}), row({fee: 20000, early: 990000, window: 30}), row({fee: 20000, early: 990000, window: 60, enabled: 0}),
  row({fee: 30000, early: 990000, window: 30}), row({fee: 30000, early: 990000, window: 60, enabled: 0})];
function fakeRpc(log = []) {
  return async (u, init) => {
    if (u !== MONTRA_RPC) return new Response('[]', {status: 200});
    const calls = JSON.parse(init.body); log.push(calls);
    const answer = c => {
      if (c.method === 'eth_getCode') return '0x';
      const d = c.params[0].data, to = c.params[0].to.toLowerCase();
      if (to === MONTRA_REGISTRY.toLowerCase() && d === '0x' + sel('FACTORY()')) return '0x' + 'f'.repeat(64);
      if (to === MONTRA_REGISTRY.toLowerCase()) return '0x' + w(FACTORY);
      if (d === '0x' + sel('launchEnabled()')) return '0x' + w(1);
      if (d === '0x' + sel('launchFee()')) return '0x' + w(0);
      if (d === '0x' + sel('configCount()')) return '0x' + w(ROWS.length);
      if (d.startsWith('0x' + sel('getConfig(uint256)'))) return ROWS[Number(BigInt('0x' + d.slice(10)))];
      if (d.startsWith('0x' + sel('predictTokenAddress(address,bytes32,uint256)'))) return '0x' + w(TOKEN);
      if (d.startsWith('0x579ba2d5')) return '0x' + w(TOKEN) + 'ee'.repeat(32);
      throw Error('unexpected ' + d.slice(0, 10));
    };
    return new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: answer(c)}))), {status: 200});
  };
}

test('montra_launch: picks the enabled HYPE row for the tier and window, simulates, and adds no builder code unless one is set', async () => {
  const r = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: '$meow', noImage: true}, {fetcher: fakeRpc()});
  assert.equal(r.status, 'ready'); assert.equal(r.config.configId, 4); assert.equal(r.config.antiSnipeSeconds, 30); assert.equal(r.config.feeTierPct, 3); // default tier 3%
  const two = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeTierPct: 2}, {fetcher: fakeRpc()});
  assert.equal(two.config.configId, 2); assert.equal(two.config.feeTierPct, 2);
  assert.equal(r.transaction.to, FACTORY); assert.equal(r.transaction.chainId, 99901); assert.equal(r.transaction.value, '0x0');
  assert.ok(r.transaction.data.startsWith('0x579ba2d5')); assert.ok(!r.transaction.data.endsWith('80218021802180218021802180218021'));
  assert.equal(r.attribution, 'none'); assert.equal(r.simulation.ok, true); assert.equal(r.predictedToken, TOKEN); assert.equal(r.sendVia, MONTRA_RPC);
  assert.equal(r.execution, false); assert.equal(r.custody, false); assert.match(r.notes.join(' '), /never signs/);
  const coded = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: fakeRpc(), builderCode: 'newjazzcity'});
  assert.ok(coded.transaction.data.endsWith(attributionSuffix('newjazzcity'))); assert.match(coded.attribution, /newjazzcity/);
  const off = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true, antiSnipeSeconds: 60}, {fetcher: fakeRpc()});
  assert.equal(off.status, 'refused'); assert.equal(off.code, 'no-row'); // the 60s row is switched off
});

test('montra_launch: refuses bad input and asks for metadata first; never uploads for the caller', async () => {
  const f = async () => { throw Error('must not be called'); };
  assert.equal((await montraLaunch({creator: 'nope', name: 'x', symbol: 'X'}, {fetcher: f})).status, 'refused');
  assert.equal((await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'x', symbol: 'X', feeTierPct: 4}, {fetcher: f})).status, 'refused');
  assert.equal((await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'x', symbol: 'X', logo: 'javascript:alert(1)', metadataURI: 'ipfs://a'}, {fetcher: f})).status, 'refused');
  const m = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'x', symbol: 'X'}, {fetcher: f});
  assert.equal(m.status, 'needs-metadata'); assert.equal(m.steps.length, 2); assert.match(m.steps[0].request, /^POST https:\/\/api\.montramarkets\.xyz/);
});

test('montra menu: a row a busy node failed is retried alone; a partial menu is never cached and says busy, not no-row', async () => {
  let failed = 0; const base = fakeRpc();
  const flaky = async (u, init) => {
    const calls = JSON.parse(init.body);
    if (calls.length > 1 && calls.some(c => c.params[0]?.data?.startsWith('0x' + sel('getConfig(uint256)') + '0'.repeat(63) + '2'))) {
      const r = await (await base(u, init)).json(); failed++;
      return new Response(JSON.stringify(r.map(x => x.result && x.result.length > 1000 && x.id === calls.findIndex(c => c.params[0].data.endsWith('2')) ? {jsonrpc: '2.0', id: x.id, error: {code: -32005, message: 'busy'}} : x)), {status: 200});
    }
    return base(u, init);
  };
  const r = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeTierPct: 2}, {fetcher: flaky});
  assert.ok(failed >= 1); assert.equal(r.status, 'ready'); assert.equal(r.config.configId, 2); // recovered by the single retry
  const dead = async (u, init) => { const calls = JSON.parse(init.body); if (calls.some(c => c.params[0]?.data?.startsWith('0x' + sel('getConfig(uint256)')))) return new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, error: {code: -32005, message: 'busy'}}))), {status: 200}); return base(u, init); };
  const store = new Map(), kv = {get: async k => store.has(k) ? JSON.parse(store.get(k)) : null, put: async (k, v) => store.set(k, v)};
  const b = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: dead, kv});
  assert.equal(b.status, 'refused'); assert.equal(b.code, 'busy'); assert.equal(store.size, 0);
});

test('montra menu: one batch of at most 50 rows (Montra\'s cap), cached', async () => {
  const log = [], kvStore = new Map(), kv = {get: async k => kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null, put: async (k, v) => kvStore.set(k, v)};
  const m = await montraMenu({fetcher: fakeRpc(log), kv});
  assert.ok(log.every(b => b.length <= 16)); assert.equal(m.menu.length, 4); // the enabled rows assert.equal(m.factory, FACTORY);
  const n = log.length; await montraMenu({fetcher: fakeRpc(log), kv}); assert.equal(log.length, n);
});

test('montra reads: when Montra\'s RPC says busy, Kinetiq\'s answers the same reads', async () => {
  const base = fakeRpc(); let kin = 0;
  const f = async (u, init) => { if (u === MONTRA_RPC) return new Response('busy', {status: 429}); kin++; return base(MONTRA_RPC, init); };
  const r = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f});
  assert.equal(r.status, 'ready'); assert.ok(kin > 0); assert.equal(r.sendVia, MONTRA_RPC);
});

test('airport: when the first Elysium RPC fails, the next one answers (11-26 Worker read gap)', async () => {
  const fetcher = async (u, init) => {
    if (u.includes('montramarkets')) throw Error('down');
    const calls = JSON.parse(init.body); const many = Array.isArray(calls) ? calls : [calls];
    const res = many.map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_chainId' ? (u.includes('kinetiq') ? '0x1863d' : '0x3c4') : c.method === 'eth_blockNumber' ? '0x10' : '0x'}));
    return new Response(JSON.stringify(Array.isArray(calls) ? res : res[0]), {status: 200});
  };
  const c = await refreshAirportChecks({}, {fetcher, force: true});
  assert.equal(c.outposts.elysium.up, true); assert.equal(c.outposts.elysium.chainId, 99901);
});

test('montra_launch: fee stream to one other address (shares [10000]) or a 2-4 way split; bad splits refused', async () => {
  const H = '0x' + 'ab'.repeat(20), C = '0x' + 'cd'.repeat(20), creator = '0x' + '11'.repeat(20);
  const one = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: H}, {fetcher: fakeRpc()});
  assert.equal(one.status, 'ready'); assert.equal(one.fees.to, H);
  // the recipients array [H] and shares array [10000] are in the calldata, in that order (the fork-tested encoding)
  const d = one.transaction.data.slice(2);
  assert.ok(d.includes('0'.repeat(63) + '1' + '0'.repeat(24) + 'ab'.repeat(20) + '0'.repeat(63) + '1' + (10000).toString(16).padStart(64, '0')));
  const self = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: creator}, {fetcher: fakeRpc()});
  assert.equal(self.fees.to, creator); assert.ok(!self.transaction.data.includes('ab'.repeat(20)));
  const split = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: H, bps: 8000}, {to: C, bps: 2000}]}, {fetcher: fakeRpc()});
  assert.equal(split.status, 'ready'); assert.deepEqual(split.fees.split.map(x => x.bps), [8000, 2000]);
  assert.ok(split.transaction.data.includes((8000).toString(16).padStart(64, '0') + (2000).toString(16).padStart(64, '0')));
  for (const bad of [[{to: H, bps: 10000}], [{to: H, bps: 5000}, {to: C, bps: 4000}], [{to: H, bps: 5000}, {to: H, bps: 5000}], [{to: 'nope', bps: 5000}, {to: C, bps: 5000}]])
    assert.equal((await montraLaunch({creator, name: 'x', symbol: 'X', noImage: true, feeSplit: bad}, {fetcher: fakeRpc()})).status, 'refused');
  assert.equal((await montraLaunch({creator, name: 'x', symbol: 'X', noImage: true, feeRecipient: 'nope'}, {fetcher: fakeRpc()})).status, 'refused');
  const plain = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: fakeRpc()});
  assert.equal(plain.fees.to, creator);
});

// 11-27: fee recipients that could never claim on Elysium are refused before anything else is read.
test('montra_launch: refuses a recipient that is a contract on Robinhood Chain but not on Elysium (a JazzCat wallet), and a blocklisted one; warns on an Elysium contract', async () => {
  const creator = '0x' + '11'.repeat(20), CATW = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', ELYC = '0x' + 'e1'.repeat(20), HOLDER = '0x' + 'ab'.repeat(20);
  const RH = 'https://rpc.mainnet.chain.robinhood.com', D7702 = '0xef0100' + 'aa'.repeat(20);
  const codes = {rh: {[CATW]: '0x6080', [HOLDER]: D7702}, ely: {[ELYC]: '0x6080'}};
  const inner = fakeRpc();
  const f = async (u, init) => {
    const calls = JSON.parse(init.body);
    if (u === RH) return new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: codes.rh[c.params[0].toLowerCase()] || '0x'}))), {status: 200});
    if (u === MONTRA_RPC && calls.every(c => c.method === 'eth_getCode') && calls.some(c => codes.ely[c.params[0].toLowerCase()] || codes.rh[c.params[0].toLowerCase()]))
      return new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: codes.ely[c.params[0].toLowerCase()] || '0x'}))), {status: 200});
    return inner(u, init);
  };
  const cat = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: CATW}, {fetcher: f});
  assert.equal(cat.status, 'refused'); assert.equal(cat.code, 'recipient-not-on-elysium'); assert.match(cat.error, /holder's own wallet/);
  const split = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: CATW, bps: 8000}, {to: HOLDER, bps: 2000}]}, {fetcher: f});
  assert.equal(split.code, 'recipient-not-on-elysium');
  const poison = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: '0x6d98229aff84765b96ef21fbee38e3e716080cc8'}, {fetcher: f});
  assert.equal(poison.code, 'blocklisted');
  const elyContract = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: ELYC}, {fetcher: f});
  assert.equal(elyContract.status, 'ready'); assert.match(elyContract.warnings.join(' '), /contract on Elysium/);
  const delegated = await montraLaunch({creator, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: HOLDER}, {fetcher: f});
  assert.equal(delegated.status, 'ready'); assert.equal(delegated.warnings, undefined); // an EIP-7702 wallet on RH is still a wallet
});

// 11-27 (KB): coins launched through New Jazz City send the City 20% of the creator fee stream when the creator or fee
// recipient holds a JazzCat, 50% otherwise; the City's own wallets launch on their own terms.
test('montra_launch city terms: 80/20 for JazzCat holders, 50/50 otherwise, scaled into a caller split; City wallets exempt; no guess when the holder read fails', async () => {
  const HOLDER = '0x' + 'ab'.repeat(20), PLAIN = '0x' + '11'.repeat(20), A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), HOUSE2 = '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB';
  const RH = 'https://rpc.mainnet.chain.robinhood.com', inner = fakeRpc();
  const f = (answerRh = true) => async (u, init) => {
    if (u === RH) {
      if (!answerRh) return new Response('[]', {status: 200});
      const calls = JSON.parse(init.body);
      return new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_getCode' ? '0x'
        : '0x' + w(c.params[0].data.toLowerCase().endsWith(HOLDER.slice(2)) ? 1 : 0)}))), {status: 200});
    }
    return inner(u, init);
  };
  const T = {cityTerms: true};
  const h = await montraLaunch({creator: HOLDER, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f(), ...T});
  assert.equal(h.status, 'ready'); assert.deepEqual(h.fees.split, [{to: HOLDER, bps: 8000}, {to: CITY_ELYSIUM, bps: 2000}]); assert.equal(h.terms.cityPct, 20);
  const p = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f(), ...T});
  assert.deepEqual(p.fees.split, [{to: PLAIN, bps: 5000}, {to: CITY_ELYSIUM, bps: 5000}]); assert.equal(p.terms.cityPct, 50);
  const viaRecipient = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: HOLDER}, {fetcher: f(), ...T});
  assert.deepEqual(viaRecipient.fees.split, [{to: HOLDER, bps: 8000}, {to: CITY_ELYSIUM, bps: 2000}]);
  const scaled = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: A, bps: 6000}, {to: B, bps: 4000}]}, {fetcher: f(), ...T});
  assert.deepEqual(scaled.fees.split.map(x => x.bps), [3000, 2000, 5000]); assert.equal(scaled.fees.split[2].to, CITY_ELYSIUM);
  const four = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: A, bps: 2500}, {to: B, bps: 2500}, {to: HOLDER, bps: 2500}, {to: '0x' + 'c3'.repeat(20), bps: 2500}]}, {fetcher: f(), ...T});
  assert.equal(four.status, 'refused'); assert.match(four.error, /at most 3/);
  const already = await montraLaunch({creator: HOLDER, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: A, bps: 7000}, {to: CITY_ELYSIUM, bps: 3000}]}, {fetcher: f(), ...T});
  assert.deepEqual(already.fees.split.map(x => x.bps), [7000, 3000]);
  const own = await montraLaunch({creator: CITY_ELYSIUM, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeRecipient: HOUSE2}, {fetcher: f(), ...T});
  assert.equal(own.fees.to, HOUSE2); assert.equal(own.terms, undefined); // the City's own launch (the 06:28Z JAZZCAT run)
  const dodge = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true, feeSplit: [{to: A, bps: 9900}, {to: HOUSE2, bps: 100}]}, {fetcher: f(), ...T});
  assert.equal(dodge.terms.cityPct, 50); assert.equal(dodge.fees.split.at(-1).to, CITY_ELYSIUM); // a token City slot doesn't exempt
  const busy = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f(false), ...T});
  assert.equal(busy.status, 'refused'); assert.equal(busy.code, 'busy');
  const off = await montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f()});
  assert.equal(off.fees.to, PLAIN); // library default: no terms unless the caller (the worker) asks
});

// 12-09: pons_launch refused a copycat and these tools didn't, so our own tools would have prepared a fake $JAZZ on Elysium.
test('montra_launch: never a copycat ticker or name, before any read', async () => {
  const no = () => { throw Error('no read'); };
  for (const bad of [{symbol: 'JAZZ'}, {symbol: 'JA2Z'}, {symbol: 'WUSDG'}, {symbol: 'QH00KS'}, {name: 'New Jazz City'}, {name: 'Official $JAZZ'}, {description: 'hi\u200bthere'}]) {
    const r = await montraLaunch({creator: '0x' + '11'.repeat(20), name: 'Cat Coin', symbol: 'MEOW', noImage: true, ...bad}, {fetcher: no, cityTerms: true});
    assert.equal(r.status, 'refused', JSON.stringify(bad)); assert.equal(r.code, 'copycat', JSON.stringify(bad));
  }
  const fine = await montraLaunch({creator: '0x' + '11'.repeat(20), name: "JazzCat #5's coin", symbol: 'MEOW', noImage: true}, {fetcher: fakeRpc()});
  assert.equal(fine.status, 'ready');
});
// 12-09, read live: the public nodes refuse Cloudflare's egress, so every launch with the City's terms was refused as busy.
test('montra_launch city terms: the JazzCat check asks the City\'s keyed relay first; a failing relay rests and its URL is never shown', async () => {
  const K = 'https://relay.example/tok-abcdef0123456789abcdef', PLAIN = '0x' + '11'.repeat(20), inner = fakeRpc();
  const rh = init => new Response(JSON.stringify(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_getCode' ? '0x' : '0x' + w(0)}))), {status: 200});
  const go = f => montraLaunch({creator: PLAIN, name: 'Cat Coin', symbol: 'MEOW', noImage: true}, {fetcher: f, cityTerms: true});
  setKeyed({RPC_KEYED: K});
  try {
    const ok = await go(async (u, init) => u === K ? rh(init) : u === MONTRA_RPC ? inner(u, init) : new Response('rate limited', {status: 429}));
    assert.equal(ok.status, 'ready'); assert.equal(ok.terms.cityPct, 50);
    const seen = [];   // a busy relay: the public node answers, then the relay is left alone
    const f = async (u, init) => { seen.push(u); return u === K ? new Response('[]', {status: 429}) : u.includes('chain.robinhood.com') ? rh(init) : inner(u, init); };
    const r1 = await go(f); assert.equal(r1.status, 'ready'); assert.ok(seen.includes(K));
    seen.length = 0; const r2 = await go(f); assert.equal(r2.status, 'ready'); assert.ok(!seen.includes(K), 'resting');
    const none = await go(async (u, init) => u === MONTRA_RPC ? inner(u, init) : new Response('no', {status: 503}));
    assert.equal(none.code, 'busy'); assert.ok(!JSON.stringify(none).includes('tok-abcdef'));
  } finally { setKeyed({}); }
});
