// roundtrip.mjs (R1, second half): the encoder and decoder byte for byte against cast, the verdict rules, and the gate's
// fail-closed paths. The live read on Robinhood Chain is research/r1-roundtrip-20261202 ($JAZZ: 10.5% round trip, pass).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runCalldata, decodeResult, roundTripVerdict, roundTrip, freshProbe, PROBE, PROBE_CODE, PROBE_CODE_SHA256, ROUTER} from './roundtrip.mjs';

const T = '0x1f243c6638a6becd787f326b240227687a3835bc';
test('the embedded probe code is the pinned build; the calldata and the result decode match cast', () => {
  assert.equal(createHash('sha256').update(PROBE_CODE).digest('hex'), PROBE_CODE_SHA256);
  assert.equal(runCalldata({router: ROUTER, buyData: '0xa1dfd5d8aabbcc', buyValue: 10n ** 15n, spender: ROUTER, sellData: '0xdeadbeef01', token: T}), '0xb467f4fc000000000000000000000000352a4a1d927ed21bddf5e22b1eed728714438bcd00000000000000000000000000000000000000000000000000000000000000e000000000000000000000000000000000000000000000000000038d7ea4c68000000000000000000000000000352a4a1d927ed21bddf5e22b1eed728714438bcd00000000000000000000000000000000000000000000000000000000000001200000000000000000000000001f243c6638a6becd787f326b240227687a3835bc0000000000000000000000000bd7d308f8e1639fab988df18a8011f41eacad730000000000000000000000000000000000000000000000000000000000000007a1dfd5d8aabbcc000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005deadbeef01000000000000000000000000000000000000000000000000000000');
  const ok = decodeResult('0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001f400000000000000000000000000000000000000000000000000000000000001c200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000');
  assert.deepEqual([ok.bought, ok.tokensIn, ok.sold, ok.tokensSold, ok.ethBack, ok.wethBack, ok.buyError, ok.sellError], [true, 1000n, true, 500n, 450n, 0n, '0x', '0x']);
  const blocked = decodeResult('0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e80000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006408c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000d73656c6c7320626c6f636b65640000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000');
  assert.equal(blocked.sold, false); assert.match(blocked.sellError, /^0x08c379a0/);
  assert.throws(() => decodeResult('0x'), /no result/);
});

test('verdict: no sell, no tokens, a failed buy and a heavy loss refuse; fees pass; a high-but-allowed loss warns', () => {
  const r = (o = {}) => ({bought: true, tokensIn: 1000n, sold: true, tokensSold: 500n, ethBack: 450n, wethBack: 0n, ...o});
  assert.equal(roundTripVerdict(r(), 1000n).gate, 'pass');                                   // 10% loss on the half sold
  assert.equal(roundTripVerdict(r({ethBack: 400n}), 1000n).warning != null, true);           // 20%: warn
  assert.equal(roundTripVerdict(r({ethBack: 300n}), 1000n).gate, 'refuse');                 // 40%
  assert.equal(roundTripVerdict(r({ethBack: 100n, wethBack: 280n}), 1000n).gate, 'pass');    // WETH counts too: 24% is inside
  assert.equal(roundTripVerdict(r({ethBack: 100n, wethBack: 250n}), 1000n).gate, 'refuse');  // 30%
  assert.match(roundTripVerdict(r({sold: false}), 1000n).why, /cannot sell it back/);
  assert.match(roundTripVerdict(r({bought: false}), 1000n).why, /buy itself fails/);
  assert.match(roundTripVerdict(r({tokensIn: 0n}), 1000n).why, /no tokens/);
});

test('the gate: scoped to ETH buys on 4663 through the pinned router; every failure to check refuses', async () => {
  const buyTx = {to: ROUTER, data: '0xa1dfd5d8', value: '0x3e8'};   // 1000 wei, matching the encoded result's amounts
  const sell = {transactions: [{to: T, data: '0x095ea7b3' + ROUTER.slice(2).padStart(64, '0') + '1'.padStart(64, '0')}, {to: ROUTER, data: '0xa1dfd5d8ff'}]};
  const FRESH = '0x' + 'f0'.repeat(20), HOLDER = '0x' + 'ab'.repeat(20);
  const deps = (o = {}) => ({donors: [{address: '0x' + '11'.repeat(20)}], sellPlan: async () => sell, probe: () => FRESH, gasPrice: async () => '0x3b9aca00',
    call: async (tx, ov) => { assert.equal(tx.to, FRESH); assert.equal(ov[FRESH].code, PROBE_CODE); assert.equal(tx.from, HOLDER, 'from = the real sender (tx.origin)');
      assert.equal(tx.gasPrice, '0x77359400', 'twice the live gas price: non-zero and over the base fee'); assert.ok(BigInt(ov[HOLDER].balance) > 0n, 'the sender can pay for gas'); return '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001f400000000000000000000000000000000000000000000000000000000000001c200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'; }, ...o});
  assert.match((await roundTrip({chainId: 8453, token: T, buyTx, expectedOut: '1000'}, deps())).roundTrip.note, /not simulated/);
  assert.match((await roundTrip({chainId: 4663, token: T, buyTx: {...buyTx, value: '0x0'}, expectedOut: '1000'}, deps())).roundTrip.note, /not simulated/);
  assert.equal((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER}, deps())).gate, 'pass');
  for (const [o, re] of [[{donors: []}, /no sell could be planned/], [{sellPlan: async () => { throw new Error('no'); }}, /no sell could be planned/],
    [{sellPlan: async () => ({transactions: [sell.transactions[0], {to: '0x' + '66'.repeat(20), data: '0x00'}]})}, /no sell could be planned/],
    [{call: async () => { throw new Error('node down'); }}, /could not run/], [{call: async () => null}, /could not run/], [{call: async () => '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e80000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006408c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000d73656c6c7320626c6f636b65640000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'}, /cannot sell it back/]])
    assert.match((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER}, deps(o))).roundTrip.why, re);
  assert.equal((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '0', origin: HOLDER}, deps())).gate, 'refuse');
  // shell/review-2 2:33-2:34 P2: no fixed probe address, no zero gas price, and a probe address with code is never used
  assert.notEqual(freshProbe(), freshProbe()); assert.notEqual(freshProbe(), PROBE);
  assert.match((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER}, deps({codeAt: async () => '0x6080'}))).roundTrip.why, /no fresh probe address/);
  assert.match((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER}, deps({gasPrice: async () => '0x0'}))).roundTrip.why, /no live gas price/);
  assert.match((await roundTrip({chainId: 8453, token: T, buyTx, expectedOut: '1000'}, deps())).roundTrip.warning, /not checked for sell traps/);
});

test('shell R1 P3: the probe runs AT the trader (a Cat wallet: its holder sends; a plain wallet: one merged override)', async () => {
  const buyTx = {to: ROUTER, data: '0xa1dfd5d8', value: '0x3e8'};
  const sell = {transactions: [{to: T, data: '0x095ea7b3' + ROUTER.slice(2).padStart(64, '0') + '1'.padStart(64, '0')}, {to: ROUTER, data: '0xa1dfd5d8ff'}]};
  const CAT_WALLET = '0x' + 'ca'.repeat(20), HOLDER = '0x' + 'ab'.repeat(20);
  const OK = '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001f400000000000000000000000000000000000000000000000000000000000001c200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';
  let seen;
  const deps = {donors: [{address: '0x' + '11'.repeat(20)}], sellPlan: async () => sell, gasPrice: async () => '0x3b9aca00',
    probe: () => { throw Error('no fresh address is drawn when the trader is known'); }, codeAt: async () => '0x6080', call: async (tx, ov) => { seen = {tx, ov}; return OK; }};
  assert.equal((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER, trader: CAT_WALLET}, deps)).gate, 'pass');
  assert.equal(seen.tx.to, CAT_WALLET, 'the probe is at the Cat wallet the router will see');
  assert.equal(seen.tx.from, HOLDER, 'sent by the holder (tx.origin), as the real trade');
  assert.equal(seen.ov[CAT_WALLET].code, PROBE_CODE);
  assert.ok(BigInt(seen.ov[HOLDER].balance) > 0n);
  assert.equal((await roundTrip({chainId: 4663, token: T, buyTx, expectedOut: '1000', origin: HOLDER, trader: HOLDER}, deps)).gate, 'pass');
  assert.equal(seen.tx.to, HOLDER);
  assert.deepEqual(Object.keys(seen.ov), [HOLDER], 'a plain wallet sending its own buy: one override entry');
  assert.equal(seen.ov[HOLDER].code, PROBE_CODE);
  assert.equal(BigInt(seen.ov[HOLDER].balance), 1000n + 10n ** 17n + 10n ** 19n, 'the probe\'s and the sender\'s balances, together');
});

test('worker: a Robinhood Chain buy whose simulated sell is blocked gets no plan; the probe ran the buy QHooks planned', async () => {
  const {default: worker} = await import('./worker.mjs');
  const {qhooksPlan} = await import('./qhooks-fixture.mjs');
  const TOKEN = '0x' + '7a'.repeat(20), TRADER = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', DONOR = '0x' + '11'.repeat(20);
  const real = globalThis.fetch, probed = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://qhooks.com/mcp')) {
      const p = JSON.parse(init.body).params, a = p.arguments || {};
      const sc = p.name === 'qproof_check' ? {verdict: {level: 'ok'}} : qhooksPlan({chainId: 4663, token: TOKEN, side: a.side, amountIn: a.amountIn, trader: a.trader});
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: sc, content: [{type: 'text', text: JSON.stringify(sc)}]}}) + '\n');
    }
    if (u.startsWith('https://api.gopluslabs.io/')) return Response.json({code: 1, result: {[TOKEN]: {is_honeypot: '0', buy_tax: '0', sell_tax: '0', is_open_source: '1', token_symbol: 'TRAP',
      holders: [{address: DONOR, is_contract: 0, is_locked: 0, balance: '1000000'}]}}});
    if (init?.body && u.includes('robinhood')) {
      const body = JSON.parse(init.body), list = Array.isArray(body) ? body : [body];
      const out = list.map(c => { if (c.method === 'eth_gasPrice') return {jsonrpc: '2.0', id: c.id, result: '0x3b9aca00'};
        if (c.method === 'eth_call' && c.params[2]?.[String(c.params[0].to).toLowerCase()]?.code?.startsWith('0x6080')) { probed.push(c.params); return {jsonrpc: '2.0', id: c.id, result: '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e80000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006408c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000d73656c6c7320626c6f636b65640000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'}; } return {jsonrpc: '2.0', id: c.id, result: '0x'}; });
      return Response.json(Array.isArray(body) ? out : out[0]);
    }
    return real(url, init);
  };
  try {
    const r = await worker.fetch(new Request('https://w.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'qhooks_trade', arguments: {chain: '4663', token: TOKEN, side: 'buy', amountIn: '1000000000000000', trader: TRADER}}})}), {}, {waitUntil() {}}).then(x => x.json());
    assert.equal(r.result.isError, true, JSON.stringify(r.result).slice(0, 300));
    assert.match(JSON.stringify(r.result), /Round trip: a buyer cannot sell it back/);
    assert.equal(probed.length, 1, 'one eth_call to the probe');
    const at = String(probed[0][0].to).toLowerCase();
    assert.notEqual(at, '0x3f3d16f2798f72b016dd5c48372119e3fcac83e1', 'a fresh probe address, not the published one');
    assert.equal(String(probed[0][0].from).toLowerCase(), TRADER.toLowerCase(), 'sent from the trader (tx.origin)');
    assert.equal(probed[0][0].gasPrice, '0x77359400', 'at twice the live gas price');
  } finally { globalThis.fetch = real; }
});
