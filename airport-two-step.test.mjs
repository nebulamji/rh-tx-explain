// Airport slice 2 (12-02): $JAZZ from USDC on Elysium and Arc, in two transactions (an exact approval, then Relay's deposit),
// through jazzTwoStepFrom (jazz-anywhere.mjs) and the per-origin two-step checker (base-buy.mjs). Fixtures read live 12-02:
// Relay's /chains (Elysium, Arc), a quote from each (a random address, not ours), and the depository's code on each chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jazzTwoStepFrom, EVM_ORIGINS} from './jazz-anywhere.mjs';

const fx = f => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
const CHAINS = JSON.parse(fx('relay-chains-20261202-elysium-arc.json'));
const QUOTE = {elysium: JSON.parse(fx('relay-quote-elysium-usdc-2step.json')), arc: JSON.parse(fx('relay-quote-arc-usdc-2step.json'))};
const CODE = {elysium: fx('relay-depository-code-elysium.hex').trim(), arc: fx('relay-depository-code-arc.hex').trim()};
const TRADER = '0x59d45084f20f027448cfd61b986950e261e05a8c', DEP = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const clock = () => Date.parse('2026-12-02T05:34:40Z');

function deps(from, {quote = QUOTE[from], code = CODE[from], traderCode = '0x', chains = CHAINS} = {}) {
  const asked = [];
  const fetcher = async (u, init) => {
    asked.push(String(u));
    if (String(u).endsWith('/chains')) return Response.json(chains);
    const b = JSON.parse(init.body);
    assert.equal(b.originChainId, EVM_ORIGINS[from].chainId); assert.equal(b.usePermit, undefined, 'the two-step quote never asks for a permit');
    return Response.json(structuredClone(quote));
  };
  const rpc = async (m, p) => { assert.equal(m, 'eth_getCode'); return p[0].toLowerCase() === DEP ? code : traderCode; };
  return {fetcher, rpc, clock, asked};
}

for (const from of ['elysium', 'arc']) {
  test(`${from}: USDC in two checked transactions, depository checked by code, gas said plainly`, async () => {
    const o = EVM_ORIGINS[from];
    const p = await jazzTwoStepFrom({from, trader: TRADER, usdc: '5'}, deps(from));
    assert.equal(p.from, from); assert.equal(p.chainId, o.chainId); assert.equal(p.stepCount, 2);
    assert.deepEqual(p.transactions.map(t => [t.name, t.chainId, t.to.toLowerCase()]), [['approve', o.chainId, o.usdc], ['deposit', o.chainId, DEP]]);
    const approve = p.transactions[0].data;
    assert.equal(approve.slice(0, 10), '0x095ea7b3'); assert.equal('0x' + approve.slice(34, 74), DEP); assert.equal(BigInt('0x' + approve.slice(74)), 5_000_000n, 'exactly the amount');
    assert.deepEqual(p.depository, {address: DEP, codehash: o.depositoryCodehash});
    assert.equal(p.receive.recipient, TRADER); assert.ok(BigInt(p.receive.minimum) > 0n);
    assert.ok(p.note.includes(o.gasNote)); assert.match(p.note, new RegExp(`refunds on ${o.name}`));
  });
}

test('refused: native coin, a different deposit target, an inflated approval, wrong code, a stale Relay list', async () => {
  await assert.rejects(jazzTwoStepFrom({from: 'elysium', trader: TRADER, hype: '1'}, deps('elysium')), /pay usdc .*native HYPE is not open/);
  await assert.rejects(jazzTwoStepFrom({from: 'arc', trader: TRADER, eth: '1'}, deps('arc')), /pay usdc/);
  await assert.rejects(jazzTwoStepFrom({from: 'base', trader: TRADER, usdc: '5'}, deps('elysium')), /from must be "elysium" or "arc"/);
  const q = structuredClone(QUOTE.elysium);
  q.steps.at(-1).items[0].data.to = '0x' + '66'.repeat(20);
  await assert.rejects(jazzTwoStepFrom({from: 'elysium', trader: TRADER, usdc: '5'}, deps('elysium', {quote: q})), /unknown contract/);
  const q2 = structuredClone(QUOTE.arc), a = q2.steps[0].items[0].data;
  a.data = a.data.slice(0, 74) + (10n ** 30n).toString(16).padStart(64, '0');
  await assert.rejects(jazzTwoStepFrom({from: 'arc', trader: TRADER, usdc: '5'}, deps('arc', {quote: q2})), /not for exactly this amount/);
  await assert.rejects(jazzTwoStepFrom({from: 'arc', trader: TRADER, usdc: '5'}, deps('arc', {code: CODE.elysium})), /not the pinned code/, 'Elysium\'s code on Arc');
  await assert.rejects(jazzTwoStepFrom({from: 'arc', trader: TRADER, usdc: '5'}, deps('arc', {code: null})), /could not read the depository/);
  const moved = structuredClone(CHAINS); moved.chains.find(c => c.name === 'arc').protocol.v2.depository = '0x' + '77'.repeat(20);
  await assert.rejects(jazzTwoStepFrom({from: 'arc', trader: TRADER, usdc: '5'}, deps('arc', {chains: moved})), /not the pinned one/);
});

test('a contract wallet names its Robinhood Chain recipient; an EIP-7702 account is still an EOA', async () => {
  await assert.rejects(jazzTwoStepFrom({from: 'elysium', trader: TRADER, usdc: '5'}, deps('elysium', {traderCode: '0x6080604052'})), /wallet is a contract: pass recipient/);
  const p = await jazzTwoStepFrom({from: 'elysium', trader: TRADER, usdc: '5'}, deps('elysium', {traderCode: '0xef0100' + '12'.repeat(20)}));
  assert.equal(p.stepCount, 2);
});
