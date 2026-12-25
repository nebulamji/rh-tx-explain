// buy_jazz through the real worker: from "solana" and from "base" answer with ONE checked Relay step; steps 2, or a Base
// USDC quote that comes back as two steps, keeps the two-transaction plan. Network is faked: Relay answers from saved
// quotes, the chains answer the few reads the plan makes. Nothing is signed or sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';

const fx = n => JSON.parse(readFileSync(new URL(`./fixtures/relay-quote-${n}.json`, import.meta.url)));
const OLD = fx('base-usdc-jazz'), PERMIT = fx('base-usdc-permit'), ETH = fx('base-eth'), SUSDC = fx('sol-usdc');
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', T = '0xabababababababababababababababababababab', S = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const REC = '0x' + '1f243c6638a6becd787f326b240227687a3835bc'.padStart(64, '0') + '0'.repeat(64 * 7) + (330).toString(16).padStart(64, '0') + '0'.repeat(64 * 6);
let quotes = [], pick = null; const SMART = '0x5555555555555555555555555555555555555555';
// Relay's /chains and each chain's real depository code (saved 12-01), so the depository pin runs for real (Airport, 12-01)
// Airport slice 2 (12-02): Relay's /chains entries for Elysium and Arc are added from their own saved read.
const chainsOf = f => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8')).chains;
const CHAINS = JSON.stringify({chains: [...chainsOf('relay-chains-20261202.json'), ...chainsOf('relay-chains-20261202-elysium-arc.json')]}), DEPO = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const DEPO_CODE = u => readFileSync(new URL(`./fixtures/relay-depository-code-${/elysium/.test(u) ? 'elysium' : /\barc[.-]|\.arc\./.test(u) ? 'arc' : /robinhood/.test(u) ? 'robinhood' : /base/.test(u) ? 'base' : /ethereum|eth\.drpc/.test(u) ? 'ethereum' : /arb/.test(u) ? 'arbitrum' : /bsc/.test(u) ? 'bnb' : 'none'}.hex`, import.meta.url), 'utf8').trim();
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = init.body ? JSON.parse(init.body) : null;
  if (u === 'https://api.relay.link/chains') return new Response(CHAINS, {status: 200});
  if (u === 'https://api.relay.link/quote') { quotes.push(body); return new Response(JSON.stringify(pick(body)), {status: 200}); }
  if (Array.isArray(body)) return new Response(JSON.stringify(body.map(c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' ? REC
    : c.method === 'eth_getCode' ? (String(c.params[0]).toLowerCase() === DEPO ? DEPO_CODE(u) : c.params[0] === SMART ? '0x6080604052' : '0x') : '0x1'}))), {status: 200});
  if (body?.method) return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: body.method === 'eth_getCode' && body.params[0] === SMART ? '0x6080604052'
    : body.method === 'eth_getCode' && String(body.params[0]).toLowerCase() === DEPO ? DEPO_CODE(u) : '0x'}), {status: 200});
  return new Response('offline', {status: 404});
};
const RealDate = Date.now, VB = Number(PERMIT.steps[0].items[0].data.sign.value.validBefore); Date.now = () => (VB - 300) * 1000;   // inside the saved authorization's window
const {default: worker} = await import('./worker.mjs');
const env = {QDB: d1(new DatabaseSync(':memory:')), JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc'};
const buy = (args, query = '') => worker.fetch(new Request('https://fixture.example/mcp' + query, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'buy_jazz', arguments: args}})}), env, {}).then(r => r.json()).then(j => j.result);
test.after(() => { Date.now = RealDate; });

test('buy_jazz on plain MCP lists solana and steps, and names the one step and the creator tax', async () => {
  const r = await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), env, {}).then(r => r.json());
  const t = r.result.tools.find(x => x.name === 'buy_jazz');
  assert.deepEqual(t.inputSchema.properties.from.enum, ['robinhood', 'base', 'ethereum', 'arbitrum', 'bnb', 'elysium', 'arc', 'solana']); assert.deepEqual(t.inputSchema.properties.steps.enum, [1, 2]);
  assert.match(t.description, /one step/i); assert.match(t.description, /creator tax as read live for that plan/); assert.doesNotMatch(t.description, /3\.3%/);
});

test('from solana: one Solana transaction, the tax read live', async () => {
  quotes = []; pick = () => SUSDC;
  const r = (await buy({from: 'solana', usdc: '5', trader: S, recipient: T})).structuredContent;
  assert.equal(r.step.kind, 'solanaTransaction'); assert.equal(r.fees.creatorTaxBps, 330); assert.equal(quotes.length, 1); assert.equal(quotes[0].originChainId, 792703809);
});

test('from base: usdc is one signature (usePermit), eth one transaction; a usdc amount alone still means Base', async () => {
  quotes = []; pick = b => b.originCurrency === '0x0000000000000000000000000000000000000000' ? ETH : PERMIT;
  assert.equal((await buy({from: 'base', usdc: '5', trader: T}, '?actions=on')).structuredContent.step.kind, 'signature');
  assert.equal((await buy({usdc: '5', trader: T}, '?actions=on')).structuredContent.step.kind, 'signature');
  const e = (await buy({from: 'base', eth: '0.002', trader: T})).structuredContent; assert.equal(e.step.kind, 'transaction'); assert.equal(e.transactions.length, 1);
  assert.deepEqual(quotes.map(q => q.usePermit ?? null), [true, true, null]);
  quotes = []; pick = () => OLD;
  const plain = (await buy({usdc: '5', trader: CITY})).structuredContent;
  assert.deepEqual(plain.transactions.map(t => t.name), ['approve', 'deposit']);
  assert.equal(quotes[0].usePermit, undefined);
  const blocked = await buy({usdc: '5', trader: CITY, steps: 1});
  assert.match(blocked.content[0].text, /spending authorization/);
  assert.equal(blocked.isError, true);
  assert.equal(quotes.length, 1);
});

test('steps 2, or a two-step answer to the one-step ask, keeps the two Base transactions', async () => {
  quotes = []; pick = () => OLD;
  const two = (await buy({from: 'base', usdc: '5', trader: CITY, steps: 2})).structuredContent;
  assert.deepEqual(two.transactions.map(t => t.name), ['approve', 'deposit']); assert.equal(two.oneStep, false); assert.equal(quotes.length, 1); assert.equal(quotes[0].usePermit, undefined);
  quotes = [];
  const fb = (await buy({from: 'base', usdc: '5', trader: CITY}, '?actions=on')).structuredContent;
  assert.deepEqual(fb.transactions.map(t => t.name), ['approve', 'deposit']); assert.equal(fb.stepCount, 2); assert.match(fb.why, /not one/);
  assert.equal(fb.fees.creatorTaxBps, 330); assert.equal(two.fees.creatorTaxBps, 330); assert.match(two.fees.creatorTax, /^3\.3% creator tax/);
  assert.deepEqual(quotes.map(q => q.usePermit ?? null), [true, null]);
});

test('steps 2 is only the USDC-on-Base plan: any other or extra amount is refused, never ignored', async () => {
  quotes = []; pick = () => OLD;
  for (const a of [{usdc: '5', usdg: '5'}, {usdc: '5', sol: '1'}, {eth: '0.002'}, {usdc: '5', eth: '0.002'}]) {
    const r = await buy({from: 'base', trader: CITY, steps: 2, ...a}); assert.equal(r.isError, true, JSON.stringify(a)); assert.match(r.content[0].text, /pass usdc only/);
  }
  assert.equal(quotes.length, 0);
});

test('a Base contract wallet must name its recipient on the two-step path too', async () => {
  quotes = []; pick = () => OLD;
  const r = await buy({from: 'base', usdc: '5', trader: SMART, steps: 2}); assert.equal(r.isError, true); assert.match(r.content[0].text, /contract: pass recipient/); assert.equal(quotes.length, 0);
});

test('a tampered one-step quote is an error, never a fallback', async () => {
  pick = () => { const q = structuredClone(SUSDC); q.steps[0].items[0].data.instructions[0].programId = '11111111111111111111111111111111'; return q; };
  const r = await buy({from: 'solana', usdc: '5', trader: S, recipient: T}); assert.equal(r.isError, true); assert.match(r.content[0].text, /refused/);
});

test('Airport: buy_jazz from Ethereum, Arbitrum and BNB through the worker, each on its own chain; USDC needs the opt-in', async () => {
  const QE = fx('ethereum-eth'), QB = fx('bnb-bnb'), QU = fx('arbitrum-usdc');
  const t = (await worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), env, {}).then(r => r.json())).result.tools.find(x => x.name === 'buy_jazz');
  assert.deepEqual(t.inputSchema.properties.from.enum, ['robinhood', 'base', 'ethereum', 'arbitrum', 'bnb', 'elysium', 'arc', 'solana']); assert.ok(t.inputSchema.properties.bnb);
  const save = Date.now; Date.now = () => (Number(QE.protocol.v2.orderData.inputs[0].refunds[0].deadline) - 3600) * 1000;
  try {
    pick = () => QE; let r = (await buy({from: 'ethereum', eth: '0.002', trader: T})).structuredContent;
    assert.equal(r.step.kind, 'transaction'); assert.equal(r.step.transaction.chainId, 1); assert.equal(r.depository.codehash, '0x27fed69438cf2a1e69f053e52d5ee6f9637963c44da6035fb9241063240c799e');
    pick = () => QB; r = (await buy({from: 'bnb', bnb: '0.01', trader: T})).structuredContent;
    assert.equal(r.step.transaction.chainId, 56); assert.equal(r.spend.asset, 'BNB on BNB Chain');
  } finally { Date.now = save; }
  // plain MCP: a USDC authorization from Ethereum or Arbitrum needs the opt-in, said in plain words; nothing is quoted
  const n = quotes.length, plain = await buy({from: 'arbitrum', usdc: '5', trader: T});
  assert.equal(plain.isError, true); assert.match(plain.content[0].text, /needs action opt-in.*pay ETH/); assert.equal(quotes.length, n);
  const save2 = Date.now; Date.now = () => (Number(QU.steps[0].items[0].data.sign.value.validBefore) - 300) * 1000;
  try { pick = () => QU; const r = (await buy({from: 'arbitrum', usdc: '5', trader: T}, '?actions=on')).structuredContent;
    assert.equal(r.step.kind, 'signature'); assert.equal(r.step.sign.domain.chainId, 42161); }
  finally { Date.now = save2; }
  assert.match((await buy({from: 'bnb', usdc: '5', trader: T}, '?actions=on')).content[0].text, /no one-step authorization/);
  assert.match((await buy({from: 'ethereum', eth: '0.002', trader: T, steps: 2})).content[0].text, /steps 2 is the USDC-on-Base plan only/);
});

test('Airport slice 2: buy_jazz from Elysium and Arc is USDC in two checked transactions on that chain, on plain MCP', async () => {
  const Y = '0x59d45084f20f027448cfd61b986950e261e05a8c';   // the fixtures' trader (a random address, not ours)
  for (const [from, chainId, usdc, codehash, gas] of [['elysium', 99901, '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65', '0x55cb0d107426ad25378b07e24b7af7a03a6e10faca8e9eef07369d94a53019e3', /HYPE/],
    ['arc', 5042, '0x3600000000000000000000000000000000000000', '0xabe152a7865cfefc982178579bab758b25100d752497655aa84ed01af7f93d5c', /USDC from the same balance/]]) {
    const Q = fx(`${from}-usdc-2step`), save = Date.now;
    Date.now = () => (Number(Q.protocol.v2.orderData.inputs[0].refunds[0].deadline) - 3600) * 1000;
    try {
      pick = () => Q; const n = quotes.length;
      const r = (await buy({from, usdc: '5', trader: Y})).structuredContent;
      assert.equal(quotes[n].originChainId, chainId); assert.equal(quotes[n].usePermit, undefined);
      assert.deepEqual(r.transactions.map(t => [t.name, t.chainId, t.to.toLowerCase()]), [['approve', chainId, usdc], ['deposit', chainId, DEPO]]);
      assert.equal(r.depository.codehash, codehash); assert.match(r.note, gas); assert.ok('creatorTax' in r.fees || Object.keys(r.fees).length > 3);
      assert.deepEqual((await buy({from, usdc: '5', trader: Y, steps: 2})).structuredContent.transactions.length, 2);
      assert.match((await buy({from, usdc: '5', trader: Y, steps: 1})).content[0].text, /steps 2 only/);
      assert.match((await buy({from, eth: '0.01', trader: Y})).content[0].text, /pay usdc/);
      assert.match((await buy({from, usdc: '5', trader: SMART})).content[0].text, /contract: pass recipient/);
    } finally { Date.now = save; }
  }
});

test('Airport: buy_btc through the worker on plain MCP: ETH on Robinhood Chain to a bc1 address, one checked deposit', async () => {
  const Q = fx('rh-eth-btc'), TR = '0x' + 'a7'.repeat(20), BTC = 'bc1qak7f4nxpgjmcdkhv5nz5mgqmjjelu4afhqczus', save = Date.now;
  Date.now = () => (Number(Q.protocol.v2.orderData.output.deadline) - 3600) * 1000;
  const call = args => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'buy_btc', arguments: args}})}), env, {}).then(r => r.json()).then(j => j.result);
  try {
    pick = () => Q; const n = quotes.length;
    const r = (await call({trader: TR, btcAddress: BTC, eth: '0.003'})).structuredContent;
    assert.equal(quotes[n].destinationChainId, 8253038); assert.equal(quotes[n].recipient, BTC);
    assert.equal(r.transactions.length, 1); assert.equal(r.transactions[0].to, DEPO); assert.equal(r.receive.address, BTC);
    assert.equal(r.depository.codehash, '0xc8b9128d5bc2534ff2b2d7a45fd35a657ec345f5b9ad1d7a05b47b73d1ef4b07');
    const bad = await call({trader: TR, btcAddress: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', eth: '0.003'});
    assert.equal(bad.isError, true); assert.match(bad.content[0].text, /use a bc1 address/); assert.equal(quotes.length, n + 1, 'nothing quoted for a legacy address');
  } finally { Date.now = save; }
  const t = (await worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), env, {}).then(r => r.json())).result.tools.find(x => x.name === 'buy_btc');
  assert.ok(t, 'listed on plain MCP'); assert.deepEqual(t.inputSchema.required, ['trader', 'btcAddress']);
});
