// cat_trade: QHooks' checked plan, with the Cat's wallet as the trader, wrapped in the wallet's execute() for the holder.
// The holder sends no value; the wallet pays from its own balance; an underfunded wallet gets a clear "fund first".
import test from 'node:test';
import assert from 'node:assert/strict';
import {catTrade, executeCalldata, wrapForCat, createAccountCalldata, REGISTRY} from './cat-trade.mjs';

const ROUTER = '0x352a4a1d927ed21bddf5e22b1eed728714438bcd', WALLET = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', HOLDER = '0x' + 'ab'.repeat(20);
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';

test('execute(to, value, data, 0) calldata matches the ABI encoding', () => {
  assert.equal(executeCalldata(ROUTER, 100n, '0xa1dfd5d8aabbcc'),
    '0x51945447000000000000000000000000352a4a1d927ed21bddf5e22b1eed728714438bcd0000000000000000000000000000000000000000000000000000000000000064000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000007a1dfd5d8aabbcc00000000000000000000000000000000000000000000000000');
  assert.equal(executeCalldata(ROUTER, 0n, '0x'),
    '0x51945447000000000000000000000000352a4a1d927ed21bddf5e22b1eed728714438bcd0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000');
});

const plan = {transactions: [{to: ROUTER, value: '1000', data: '0xa1dfd5d8aabbcc', from: WALLET}], cityCheck: {checked: true}, quote: {netAmountOut: '5'}};
const deps = (over = {}) => {
  const asked = [];
  return {asked, referrer: CITY, trade: async x => { asked.push(x); return {structuredContent: plan, content: []}; }, catWallet: async () => WALLET, ownerOf: async () => HOLDER,
    codeAt: async a => a === WALLET ? '0x363d3d37' : null, balances: async () => ({eth: 5000n, token: null}), ...over};
};

test('a buy: the Cat\'s wallet is the trader; each step goes to the wallet as execute(), from the holder, with no value', async () => {
  const d = deps(), r = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, d);
  assert.ok(!r.isError);
  assert.deepEqual(d.asked[0], {chain: '4663', token: JAZZ, side: 'buy', amountIn: '1000', trader: WALLET});
  const t = r.structuredContent.transactions[0];
  assert.equal(t.from, HOLDER); assert.equal(t.to, WALLET); assert.equal(t.value, '0');
  assert.equal(t.data, executeCalldata(ROUTER, 1000n, '0xa1dfd5d8aabbcc'));
  assert.deepEqual(t.inner, {to: ROUTER, value: '1000', data: '0xa1dfd5d8aabbcc'});
  assert.equal(r.structuredContent.batch.params.from, HOLDER); assert.equal(r.structuredContent.batch.params.chainId, '0x1237');
  assert.equal(r.structuredContent.referrer, CITY);
  assert.deepEqual(wrapForCat(plan.transactions, {wallet: WALLET, holder: HOLDER}), r.structuredContent.transactions);
});

test('an underfunded Cat wallet gets "fund first", nothing to sign', async () => {
  const r = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, deps({balances: async () => ({eth: 10n, token: null})}));
  assert.ok(r.isError); assert.match(r.content[0].text, /Fund the Cat's wallet first/);
  assert.deepEqual(r.structuredContent.fundFirst, {wallet: WALLET, asset: 'ETH', need: '1000', has: '10'});
  const s = await catTrade({cat: 1, token: JAZZ, side: 'sell', amountIn: '7'}, deps({balances: async () => ({eth: 0n, token: 3n})}));
  assert.deepEqual(s.structuredContent.fundFirst, {wallet: WALLET, asset: JAZZ, need: '7', has: '3'});
});

test('a refusal from qhooks_trade (blocklist, QProof Danger, cityCheck) comes back as it is', async () => {
  const no = {isError: true, content: [{type: 'text', text: 'QProof marks this token Danger'}]};
  assert.deepEqual(await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1'}, deps({trade: async () => no})), no);
});

test('bad input is refused before anything is read', async () => {
  for (const a of [{cat: 0, side: 'buy'}, {cat: 5679, side: 'buy'}, {cat: 1, side: 'hold'}, {cat: 1, side: 'buy', chain: 'base'}]) {
    const r = await catTrade({token: JAZZ, amountIn: '1', ...a}, deps({catWallet: async () => { throw Error('read'); }}));
    assert.ok(r.isError); assert.doesNotMatch(r.content[0].text, /read/);
  }
});

test('a contract holder (a Safe, another Cat\'s wallet) is told to send from it', async () => {
  const r = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, deps({codeAt: async () => '0x60806040'}));
  assert.match(r.structuredContent.note, /holder is a contract/);
});

test('a Cat wallet that was never created: the first step creates it through the ERC-6551 registry, then trades', async () => {
  assert.equal(createAccountCalldata('300'),
    '0x8a54c52f00000000000000000000000041c8f39463a868d3a88af00cd0fe7102f30e44ec00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001237000000000000000000000000b3d33af2ce8ce0792942b487e2213ac665dd83e2000000000000000000000000000000000000000000000000000000000000012c');
  const r = await catTrade({cat: 300, token: JAZZ, side: 'buy', amountIn: '1000'}, deps({codeAt: async () => null}));
  const [create, trade] = r.structuredContent.transactions;
  assert.equal(create.to, REGISTRY); assert.equal(create.from, HOLDER); assert.equal(create.value, '0'); assert.equal(create.data, createAccountCalldata('300'));
  assert.equal(trade.to, WALLET); assert.equal(r.structuredContent.batch.params.calls.length, 2);
  assert.equal(r.structuredContent.walletCreatedHere, true); assert.match(r.structuredContent.note, /never been used/);
  const deployed = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, deps());
  assert.equal(deployed.structuredContent.transactions.length, 1); assert.equal(deployed.structuredContent.walletCreatedHere, false);
});

test('a wallet whose code can\'t be read gets no plan', async () => {
  const r = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, deps({codeAt: async a => { if (a === WALLET) throw Error('rpc'); return null; }}));
  assert.ok(r.isError); assert.match(r.content[0].text, /could not be read/);
});

// qHooks' own launches (QHOOKS, QCAT, QWERTY) trade against WETH: the Cat's wallet pays in WETH (cityCheck.pays), and a wallet
// short of WETH but holding the ETH gets one wrap step (WETH deposit inside the wallet) before qHooks' approval and swap.
const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73', QH = '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195';
const wethPlan = {transactions: [{to: WETH, value: '0', data: '0x095ea7b3aa'}, {to: ROUTER, value: '0', data: '0xf5ec7c4bbb'}], cityCheck: {checked: true, pays: {currency: WETH, amount: '1000'}}, quote: {}};
const wethDeps = bal => { const seen = []; return {seen, d: deps({trade: async () => ({structuredContent: wethPlan, content: []}), balances: async (w, t) => { seen.push(t); return bal; }})}; };

test('a WETH-quoted buy with enough WETH: the wallet\'s WETH is read and nothing is wrapped', async () => {
  const {seen, d} = wethDeps({eth: 0n, token: 1000n}), r = await catTrade({cat: 1, token: QH, side: 'buy', amountIn: '1000'}, d);
  assert.ok(!r.isError); assert.deepEqual(seen, [WETH]); assert.equal(r.structuredContent.transactions.length, 2); assert.ok(!r.structuredContent.wrapsEth);
  assert.match(r.structuredContent.note, /spends its own WETH and keeps/);
});

test('a WETH-quoted buy short of WETH wraps exactly the shortfall of the wallet\'s ETH first', async () => {
  const {d} = wethDeps({eth: 900n, token: 400n}), r = await catTrade({cat: 1, token: QH, side: 'buy', amountIn: '1000'}, d), [w, ap, sw] = r.structuredContent.transactions;
  assert.ok(!r.isError); assert.equal(r.structuredContent.wrapsEth, '600');
  assert.deepEqual(w.inner, {to: WETH, value: '600', data: '0xd0e30db0'}); assert.equal(w.to, WALLET); assert.equal(w.value, '0'); assert.match(w.purpose, /wrap/);
  assert.equal(ap.inner.to, WETH); assert.equal(sw.inner.to, ROUTER); assert.match(r.structuredContent.note, /wrapping 600 wei of its ETH first/);
  assert.equal(r.structuredContent.batch.params.calls.length, 3);
});

test('a WETH-quoted buy with too little WETH and ETH together gets "fund first"', async () => {
  const {d} = wethDeps({eth: 100n, token: 400n}), r = await catTrade({cat: 1, token: QH, side: 'buy', amountIn: '1000'}, d);
  assert.ok(r.isError); assert.match(r.content[0].text, /wei of WETH; its 100 wei of ETH is not enough/);
  assert.deepEqual(r.structuredContent.fundFirst, {wallet: WALLET, asset: 'WETH', need: '1000', has: '400', weth: WETH, eth: '100'});
});

test('a never-used wallet buying a WETH-quoted coin: create, then wrap, then qHooks\' steps', async () => {
  const {d} = wethDeps({eth: 5000n, token: 0n}); d.codeAt = async () => null;
  const r = await catTrade({cat: 300, token: QH, side: 'buy', amountIn: '1000'}, d), t = r.structuredContent.transactions;
  assert.deepEqual(t.map(x => x.to), [REGISTRY, WALLET, WALLET, WALLET]); assert.equal(t[1].inner.value, '1000');
});

// qHooks binds a wallet's first referrer for good: a first trade whose calldata names anyone but the City is refused.
test('a first referred trade must name the City in its calldata; an existing binding is reported', async () => {
  const other = '0x' + '77'.repeat(20), mk = (referral, referrer) => deps({trade: async () => ({structuredContent: {...plan, referral, cityCheck: {checked: true, referrer}}, content: []})});
  const bad = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, mk({bindingAtRead: '0x' + '0'.repeat(40)}, other));
  assert.ok(bad.isError); assert.match(bad.content[0].text, /first referred trade.*names 0x7777/);
  const first = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, mk({bindingAtRead: '0x' + '0'.repeat(40)}, CITY));
  assert.ok(!first.isError); assert.equal(first.structuredContent.referrerBinding, 'this trade binds New Jazz City');
  const kept = await catTrade({cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'}, mk({bindingAtRead: CITY}, other));
  assert.ok(!kept.isError, 'an existing binding is kept by the router whatever the calldata names'); assert.equal(kept.structuredContent.referrerBinding, CITY);
});

test('Stoa compares the same checked pair and amount without changing the QHooks batch', async () => {
  const {stoaComparison} = await import('./stoa-quote.mjs');
  const native = '0x' + '0'.repeat(40);
  const args = {cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'};
  const checked = {...plan, quote: {netAmountOut: '0x5'}, cityCheck: {...plan.cityCheck, chainId: 4663,
    deadline: Math.floor(Date.now() / 1000) + 60, pays: {currency: native, amount: '1000'}, currencyOut: JAZZ, minOut: '4'}};
  const stoa = {chainId: 4663, sellToken: native, buyToken: JAZZ, amountIn: '1000', amountOut: '9',
    minOut: '8', slippageBps: 100, quotedAt: 100, validForSeconds: 30, tx: {to: ROUTER, data: '0xdeadbeef'}};
  const trade = async () => ({structuredContent: checked});
  const dark = (await catTrade(args, deps({trade}))).structuredContent;
  assert.equal(dark.quoteComparison, undefined);
  const withQuote = async (body, now = 100, failure = false) => (await catTrade(args, deps({trade,
    compareQuotes: (p, slip) => stoaComparison(p, slip, {now: () => now * 1000, fetcher: async (url, init) => {
      assert.equal(url.origin, 'https://stoadex.com');
      assert.equal(url.pathname, '/api/v1/quote');
      assert.deepEqual(Object.fromEntries(url.searchParams), {chain: 'robinhood', sellToken: 'native',
        buyToken: JAZZ, amount: '1000', slippageBps: '100'});
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'manual');
      assert.equal(init.body, undefined);
      if (failure) throw Error('timed out');
      return Response.json(body);
    }})}))).structuredContent;
  const quoted = await withQuote(stoa);
  assert.deepEqual(quoted.quoteComparison.qhooks, {amountOut: '5', minOut: '4'});
  assert.deepEqual(quoted.quoteComparison.stoaRouter, {amountOut: '9', minOut: '8', quotedAt: 100, expiresAt: 130});
  assert.doesNotMatch(JSON.stringify(quoted), /deadbeef/);
  assert.deepEqual(quoted.batch, dark.batch);
  assert.deepEqual(quoted.transactions, dark.transactions);
  for (const result of [await withQuote({...stoa, amountIn: '999'}), await withQuote({...stoa, buyToken: WETH}),
    await withQuote({...stoa, amountOut: '10000', minOut: '1'}), await withQuote(stoa, 130), await withQuote({...stoa, extra: 'a'.repeat(17000)}), await withQuote(null, 100, true)]) {
    assert.equal(result.quoteComparison.status, 'unavailable');
    assert.deepEqual(result.batch, dark.batch);
    assert.deepEqual(result.transactions, dark.transactions);
  }
});

test('Stoa is skipped when the signing plan is close to expiring', async () => {
  const args = {cat: 1, token: JAZZ, side: 'buy', amountIn: '1000'};
  const expired = {...plan, cityCheck: {checked: true, deadline: Math.floor(Date.now() / 1000) - 1}};
  const r = await catTrade(args, deps({compareQuotes: () => assert.fail('should skip Stoa'),
    trade: async () => ({structuredContent: expired})}));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /expired/);
  assert.equal(r.structuredContent, undefined);
});

test('the MCP catalog discloses the optional Stoa request only with the deployment flag', async () => {
  const {default: worker} = await import('./worker.mjs');
  const request = async (flag, method, params) => {
    const resp = await worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}),
    {CAT_STOA_QUOTE: flag}, {});
    const result = (await resp.json()).result;
    return (result.tools || result.structuredContent.tools).find(t => t.name === 'cat_trade').inputSchema.properties.compareStoa;
  };
  for (const [method, params] of [['tools/list', {}], ['tools/call', {name: 'find_tool', arguments: {query: 'cat_trade'}}]]) {
    assert.equal(await request('0', method, params), undefined);
    const optIn = await request('1', method, params);
    assert.equal(optIn.type, 'boolean');
    assert.match(optIn.description, /send the token pair, amount and slippage to StoaRouter/);
  }
});

test('the default Stoa transport preserves the Workers fetch receiver', async t => {
  const {stoaComparison} = await import('./stoa-quote.mjs');
  const native = '0x' + '0'.repeat(40);
  t.mock.method(globalThis, 'fetch', function () {
    assert.equal(this, globalThis);
    return Response.json({chainId: 4663, sellToken: native, buyToken: JAZZ, amountIn: '1000',
      amountOut: '9', minOut: '8', slippageBps: 100, quotedAt: 100, validForSeconds: 30});
  });
  const quote = await stoaComparison({cityCheck: {chainId: 4663, pays: {currency: native, amount: '1000'},
    currencyOut: JAZZ, minOut: '4'}, quote: {netAmountOut: '5'}}, 100, {now: () => 100_000});
  assert.equal(quote.status, 'quoted');
});
