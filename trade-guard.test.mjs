// QHooks plans are checked before the City hands them out (QA 2026-11-26, #2). Synthetic plans with the live router layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {tradeRefusal, checkQhooksPlan, QHOOKS_ROUTERS} from './trade-guard.mjs';
import {qhooksPlan} from './qhooks-fixture.mjs';

const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', T = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const FAKE_USDG = '0x6d98229aff84765b96ef21fbee38e3e716080cc8';
const buy = {chain: '4663', token: JAZZ, side: 'buy', amountIn: '100000000000000', trader: T};
const sell = {chain: '4663', token: USDG, side: 'sell', amountIn: '1000000', trader: T};
const edit = (plan, i, over) => ({...plan, transactions: plan.transactions.map((t, j) => j === i ? {...t, ...over} : t), batch: undefined});
const word = n => BigInt(n).toString(16).padStart(64, '0');
const setWord = (data, i, hex64) => data.slice(0, 10 + i * 64) + hex64 + data.slice(74 + i * 64);

test('refused before QHooks is asked: the blocklisted fake USDG, bad sides, amounts, slippage, chains and addresses', () => {
  assert.match(tradeRefusal({...buy, token: FAKE_USDG}), /poisoner blocklist.*0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168/);
  assert.match(tradeRefusal({...buy, side: 'swap'}), /buy or sell/);
  for (const amountIn of ['-1', '1e18', '0', '', '1.5']) assert.match(tradeRefusal({...buy, amountIn}), /positive whole number/);
  assert.match(tradeRefusal({...buy, slippageBps: 5000}), /0 to 1000/);
  assert.match(tradeRefusal({...buy, chain: '99901'}), /checks QHooks plans on/);
  assert.match(tradeRefusal({...buy, trader: 'me'}), /full 0x addresses/);
  assert.equal(tradeRefusal(buy), null); assert.equal(tradeRefusal({...buy, chain: 'base'}), null);
  assert.equal(tradeRefusal({chain: 'solana', token: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', side: 'buy', amountIn: '1000', trader: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'}), null);
});

test('a good buy and a good sell pass, with the minimum output read from the calldata', () => {
  const b = checkQhooksPlan(qhooksPlan({...buy, net: 3_085_532_541_816_775_569_809n}), buy);
  assert.equal(b.router, QHOOKS_ROUTERS[4663]); assert.equal(b.valueWei, buy.amountIn); assert.equal(b.minOut, String(3_085_532_541_816_775_569_809n * 9900n / 10000n));
  const s = checkQhooksPlan(qhooksPlan({...sell, side: 'sell'}), sell); assert.equal(s.steps, 2); assert.equal(s.valueWei, '0');
  const base = {chain: '8453', token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', side: 'buy', amountIn: '100000000000000', trader: T};
  assert.equal(checkQhooksPlan(qhooksPlan({...base, chainId: 8453}), base).router, '0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff');
});

test('every tampering refuses the plan', () => {
  const good = qhooksPlan(buy), goodSell = qhooksPlan({...sell, side: 'sell'}), R = QHOOKS_ROUTERS[4663], other = '0x' + '35'.repeat(20);
  const cases = [
    [edit(good, 0, {to: other}), buy, /not sent to QHooks' router/],
    [edit(good, 0, {value: '0x1'}), buy, /sends exactly/],
    [edit(good, 0, {from: other}), buy, /another wallet/],
    [edit(good, 0, {chainId: '1'}), buy, /another chain/],
    [{...good, trader: other}, buy, /does not match/],
    [{...good, amountIn: '1'}, buy, /does not match/],
    [edit(good, 0, {data: setWord(good.transactions[0].data, 3, '0'.repeat(24) + other.slice(2))}), buy, /other tokens/],
    [edit(good, 0, {data: setWord(good.transactions[0].data, 4, word(1))}), buy, /another amount/],
    [edit(good, 0, {data: setWord(good.transactions[0].data, 5, word(1))}), buy, /minimum output is below/],
    [edit(good, 0, {data: setWord(good.transactions[0].data, 5, word(0))}), buy, /no minimum output/],
    [edit(good, 0, {data: setWord(good.transactions[0].data, 8, word(1))}), buy, /deadline has passed/],
    [edit(good, 0, {data: '0xdeadbeef' + good.transactions[0].data.slice(10)}), buy, /not a QHooks trade/],
    [{...good, transactions: [{to: USDG, data: '0x095ea7b3', value: '0x0'}, ...good.transactions]}, buy, /no approval/],
    [edit(goodSell, 0, {data: '0x095ea7b3' + other.slice(2).padStart(64, '0') + word(sell.amountIn)}), sell, /approval is not exactly/],
    [edit(goodSell, 0, {data: '0x095ea7b3' + R.slice(2).padStart(64, '0') + 'f'.repeat(64)}), sell, /approval is not exactly/],
    [edit(goodSell, 1, {value: '0x1'}), sell, /a sell sends no native value/],
    [{...goodSell, batch: {...goodSell.batch, params: {...goodSell.batch.params, calls: [goodSell.batch.params.calls[0], {to: other, data: '0x', value: '0x0'}]}}}, sell, /batch differs/],
    [{...goodSell, batch: {...goodSell.batch, params: {...goodSell.batch.params, from: other}}}, sell, /batch differs/],
  ];
  for (const [plan, req, re] of cases) assert.throws(() => checkQhooksPlan(plan, req), re, String(re));
});

test('worker qhooks_trade: the fake USDG never reaches QHooks; a good plan carries cityCheck; a tampered one is refused', async () => {
  const {default: worker} = await import('./worker.mjs');
  let asked = 0, reply = null; const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://qhooks.com/mcp')) { asked++; const a = JSON.parse(init.body).params.arguments, plan = reply(a);
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: plan, content: [{type: 'text', text: JSON.stringify(plan)}]}}) + '\n'); }
    return real(url, init);
  };
  const call = args => worker.fetch(new Request('https://w.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'qhooks_trade', arguments: args}})}), {}, {waitUntil: () => {}}).then(r => r.json()).then(j => j.result);
  try {
    reply = a => qhooksPlan({token: a.token, amountIn: a.amountIn, trader: a.trader});
    const fake = await call({...buy, token: FAKE_USDG}); assert.equal(fake.isError, true); assert.match(fake.content[0].text, /blocklist/); assert.equal(asked, 0);
    const ok = await call(buy); assert.ok(!ok.isError); assert.equal(ok.structuredContent.cityCheck.checked, true); assert.match(ok.structuredContent.cityCheck.minOut, /^[1-9]\d*$/);
    assert.equal(ok.content[0].text, JSON.stringify(qhooksPlan({...buy, deadline: ok.structuredContent.deadline})), 'QHooks\' own text is passed through unchanged');
    reply = a => { const p = qhooksPlan({token: a.token, amountIn: a.amountIn, trader: a.trader}); p.transactions[0].to = '0x' + '66'.repeat(20); return p; };
    const bad = await call(buy); assert.equal(bad.isError, true); assert.match(bad.content[0].text, /refused this QHooks plan/); assert.ok(!bad.structuredContent);
  } finally { globalThis.fetch = real; }
});
