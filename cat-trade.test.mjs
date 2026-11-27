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
