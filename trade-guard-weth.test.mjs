// cityCheck on qHooks' direct V4 route (swap, f5ec7c4b): the WETH-quoted launches on Robinhood Chain (QHOOKS, QCAT, QWERTY).
// The first two tests use the live plans qHooks returned on 2026-11-27 for Cat #1's wallet, calldata byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkQhooksPlan, QHOOKS_ROUTERS, WRAPPED} from './trade-guard.mjs';
import {qhooksSwapPlan, RH_WETH, poolIdOf} from './qhooks-fixture.mjs';

const R = QHOOKS_ROUTERS[4663], QHOOKS = '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195', CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e';
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', ZERO = '0x' + '0'.repeat(40), other = '0x' + '35'.repeat(20);
const word = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.slice(2).padStart(64, '0');
const setWord = (data, i, hex64) => data.slice(0, 10 + i * 64) + hex64 + data.slice(74 + i * 64);
const edit = (plan, i, over) => ({...plan, transactions: plan.transactions.map((t, j) => j === i ? {...t, ...over} : t), batch: undefined});
const approve = (token, spender, amount) => ({to: token, data: '0x095ea7b3' + aw(spender) + word(amount), value: '0x0', chainId: '4663'});

// Live (2026-11-27 ~06:35Z): buy 0.0001 WETH of QHOOKS and sell 1 QHOOKS, trader Cat #1's wallet, City referrer.
const KEY = aw(RH_WETH) + aw(QHOOKS) + word(10000) + word(200) + aw('0x023623568f41c032ec2f4bba368dbafc123160cc');
const head = (amountIn, minOut, feeOnInput) => '0xf5ec7c4b' + aw('0x8366a39cc670b4001a1121b8f6a443a643e40951') + word(0x120) + word(amountIn) + word(minOut) + word(0) + word(feeOnInput) + word(100) + word(0x6b0926ec) + aw(CITY);
const hop = zf => word(1) + word(0x20) + KEY + word(zf) + word(0xe0) + word(0);
const liveBuy = {chain: '4663', token: QHOOKS, side: 'buy', trader: CAT1, inputCurrency: RH_WETH, amountIn: '100000000000000', minOut: '424383620998854157458', slippageBps: 100, deadline: 0x6b0926ec, chainId: 4663,
  quote: {poolId: '0x007d77e43164a5d7d1251457f47f556c2be7f865942c7ec7a91c3cbbf50e53fe', zeroForOne: true, amountIn: '99000000000000', netAmountOut: '428670324241266825716', routerFeeBps: 100},
  transactions: [approve(RH_WETH, R, 100000000000000n), {to: R, value: '0', chainId: '4663', data: head(100000000000000n, 424383620998854157458n, 1) + hop(1)}]};
const liveSell = {...liveBuy, side: 'sell', inputCurrency: QHOOKS, amountIn: '1000000000000000000', minOut: '212199985589', quote: {...liveBuy.quote, zeroForOne: false, netAmountOut: '214343419787'},
  transactions: [approve(QHOOKS, R, 10n ** 18n), {to: R, value: '0', chainId: '4663', data: head(10n ** 18n, 212199985589n, 0) + hop(0)}]};
const NOW = 0x6b0926ec - 120;
const buyReq = {chain: '4663', token: QHOOKS, side: 'buy', amountIn: '100000000000000', trader: CAT1};
const sellReq = {...buyReq, side: 'sell', amountIn: '1000000000000000000'};

test('the live QHOOKS buy passes: paid in WETH with its exact approval, the quoted pool, the City as referrer', () => {
  assert.equal(poolIdOf(KEY), liveBuy.quote.poolId);
  const c = checkQhooksPlan(liveBuy, buyReq, NOW);
  assert.equal(c.checked, true); assert.equal(c.route, 'swap'); assert.equal(c.currencyIn, RH_WETH); assert.equal(c.currencyOut, QHOOKS);
  assert.deepEqual(c.pays, {currency: RH_WETH, amount: '100000000000000'}); assert.equal(c.valueWei, '0'); assert.equal(c.minOut, '424383620998854157458');
  assert.equal(c.referrer, CITY); assert.equal(c.poolId, liveBuy.quote.poolId); assert.match(c.note, /trades against WETH.*wrap ETH first/);
});

test('the live QHOOKS sell passes: the token in, WETH out, no value', () => {
  const c = checkQhooksPlan(liveSell, sellReq, NOW);
  assert.equal(c.route, 'swap'); assert.equal(c.currencyIn, QHOOKS); assert.equal(c.currencyOut, RH_WETH); assert.deepEqual(c.pays, {currency: QHOOKS, amount: sellReq.amountIn});
  assert.doesNotMatch(c.note, /trades against WETH/);
});

test('a token that sorts below WETH, a native-value buy wrapped by the router, and a sell without a fresh approval pass', () => {
  const low = '0x00000000000000000000000000000000000000aa', req = {...buyReq, token: low};
  assert.equal(checkQhooksPlan(qhooksSwapPlan({...req, net: 5000n}), req).currencyOut, low);
  const n = checkQhooksPlan(qhooksSwapPlan({...buyReq, nativeIn: true}), buyReq);
  assert.deepEqual(n.pays, {currency: ZERO, amount: buyReq.amountIn}); assert.equal(n.valueWei, buyReq.amountIn); assert.equal(n.steps, 1);
  const s = qhooksSwapPlan(sellReq); assert.equal(checkQhooksPlan({...s, transactions: [s.transactions[1]], batch: undefined}, sellReq).steps, 1);
  assert.equal(checkQhooksPlan(qhooksSwapPlan({...buyReq, hookData: '0x' + 'ab'.repeat(40)}), buyReq).route, 'swap');
});

test('every tampering of the direct route refuses the plan', () => {
  const b = liveBuy, s = liveSell, sd = b.transactions[1].data, cases = [
    [edit(b, 0, {data: approve(RH_WETH, other, 100000000000000n).data}), buyReq, /approval is not exactly/],
    [edit(b, 0, approve(RH_WETH, R, 100000000000001n)), buyReq, /approval is not exactly/],
    [edit(b, 0, approve(QHOOKS, R, 100000000000000n)), buyReq, /approval is not exactly/],
    [edit(b, 0, {data: '0x095ea7b3' + 'ff'.repeat(12) + R.slice(2) + word(100000000000000n)}), buyReq, /approval is not exactly/],
    [{...b, transactions: [b.transactions[1]]}, buyReq, /needs its exact approval/],
    [edit(b, 1, {value: '1'}), buyReq, /sends no native value/],
    [edit(b, 1, {data: setWord(sd, 12, aw(other))}), buyReq, /trades other tokens/],
    [edit(b, 1, {data: setWord(sd, 11, aw(other))}), buyReq, /trades other tokens/],
    [edit(b, 1, {data: setWord(sd, 16, word(0))}), buyReq, /trades other tokens/],
    [edit(b, 1, {data: setWord(sd, 2, word(1))}), buyReq, /another amount/],
    [edit(b, 1, {data: setWord(sd, 3, word(1))}), buyReq, /minimum output is below/],
    [edit(b, 1, {data: setWord(sd, 3, word(0))}), buyReq, /no minimum output/],
    [edit(b, 1, {data: setWord(sd, 7, word(1))}), buyReq, /deadline has passed/],
    [edit(b, 1, {data: setWord(sd, 13, word(3000))}), buyReq, /not the pool qHooks quoted/],
    [edit(b, 1, {data: setWord(sd, 15, aw(other))}), buyReq, /not the pool qHooks quoted/],
    [edit(b, 1, {data: setWord(sd, 9, word(2))}), buyReq, /not a one-pool/],
    [edit(b, 1, {data: setWord(sd, 1, word(0x140))}), buyReq, /not a one-pool/],
    [edit(b, 1, {data: sd + word(0)}), buyReq, /not a one-pool/],
    [edit(b, 1, {data: setWord(sd, 18, word(1))}), buyReq, /not a one-pool/],
    [edit(b, 1, {data: setWord(sd, 8, 'ff'.repeat(12) + CITY.slice(2))}), buyReq, /not a one-pool/],
    [edit(b, 1, {data: setWord(sd, 5, word(2))}), buyReq, /not a QHooks trade/],
    [edit(b, 1, {data: setWord(sd, 4, aw(other)), value: '100000000000000'}), {...buyReq}, /approval step|wraps into another/],
    [{...b, transactions: [{...b.transactions[1], data: setWord(sd, 4, aw(other)), value: '100000000000000'}]}, buyReq, /wraps into another token/],
    [edit(s, 1, {data: setWord(s.transactions[1].data, 4, aw(RH_WETH))}), sellReq, /a sell wraps nothing/],
    [edit(s, 1, {value: '1'}), sellReq, /a sell sends no native value/],
    [edit(s, 0, approve(QHOOKS, R, 1n)), sellReq, /approval is not exactly/],
    [{...b, quote: {...b.quote, netAmountOut: String(10n ** 30n)}}, buyReq, /minimum output is below/],
  ];
  for (const [plan, req, re] of cases) assert.throws(() => checkQhooksPlan(plan, req, NOW), re, String(re));
});

test('the direct route is only accepted where its quote currency is pinned (Robinhood Chain)', () => {
  assert.deepEqual(Object.keys(WRAPPED), ['4663']);
  const p = qhooksSwapPlan({...buyReq}), base = {...buyReq, chain: '8453'};
  const onBase = {...p, chain: '8453', chainId: 8453, transactions: p.transactions.map(t => ({...t, chainId: '8453', to: t.to === R ? QHOOKS_ROUTERS[8453] : t.to})), batch: undefined};
  assert.throws(() => checkQhooksPlan(onBase, base), /not a QHooks trade|approval/);
});
