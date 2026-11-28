// /.well-known/x402, outside journey (11-28): the machine-readable list an x402 crawler or facilitator reads. It was a hand
// list with Base payTo "Cat holder" (not an address), no Solana, and 13 of the 15 reads. Now it is built from PAID_TOOLS
// with real receivers; the last test checks it against a real 402 from the worker (read-only chain reads, as bazaar.test).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {PAID_TOOLS, wellKnownX402} from './worker.mjs';

const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', O = 'https://njc.example';
const EVM = /^0x[0-9a-fA-F]{40}$/, SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const b64json = h => JSON.parse(Buffer.from(h, 'base64').toString());

test('every paid read is listed, riff and agent-flow included, at its llms.txt price', () => {
  const w = wellKnownX402(O, CITY);
  assert.equal(w.resources.length, PAID_TOOLS.length);
  for (const t of PAID_TOOLS) {
    const r = w.resources.find(x => x.resource.startsWith(`${O}/x402/${t.route}?`));
    assert.ok(r, t.route + ' listed'); assert.equal(r.priceUsd, t.price); assert.equal(r.mcp, t.name);
    assert.ok(r.perCat.endsWith('&cat={catId}') && r.perCat.startsWith(r.resource), 'per Cat keeps the read\'s own arguments');
  }
  for (const route of ['riff', 'agent-flow']) assert.ok(w.resources.some(r => r.resource.includes(`/x402/${route}?`)), route);
});

test('every accept names a real receiver and asset on Robinhood Chain, Base and Solana; nothing like "Cat holder"', () => {
  const w = wellKnownX402(O, CITY);
  for (const r of [...w.resources, ...w.cityResources]) {
    const by = Object.fromEntries(r.accepts.map(a => [a.network, a]));
    assert.deepEqual(Object.keys(by).sort(), ['eip155:4663', 'eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].sort(), r.resource);
    assert.equal(by['eip155:4663'].payTo, CITY); assert.equal(by['eip155:8453'].payTo, CITY);
    assert.match(by['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].payTo, SOL);
    assert.equal(by['eip155:4663'].asset, '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168');
    assert.equal(by['eip155:8453'].asset, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    assert.equal(by['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].asset, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    for (const a of r.accepts) assert.equal(a.amount, String(Math.round(Number(r.priceUsd ?? r.price) * 1e6)), 'amount in 6-decimal units');
  }
  assert.doesNotMatch(JSON.stringify(w), /Cat holder/);
});

test('with no city wallet configured, Base says the 402 names its receiver instead of inventing one', () => {
  const w = wellKnownX402(O, null), base = w.resources[0].accepts.find(a => a.network === 'eip155:8453');
  assert.equal(base.payTo, null); assert.equal(base.payToFrom, '402');
  assert.match(w.resources[0].accepts.find(a => a.network === 'eip155:4663').payTo, EVM);
});

test('the served file matches a real 402 from the worker, network by network', async (t) => {
  const env = {CITY_WALLET: CITY}, ctx = {waitUntil() {}};
  const wk = await (await worker.fetch(new Request(O + '/.well-known/x402'), env, ctx)).json();
  assert.equal(wk.resources.length, PAID_TOOLS.length);
  const res = await worker.fetch(new Request(O + '/x402/riff?token=0x1f243c6638a6becd787f326b240227687a3835bc'), env, ctx);
  if (res.status !== 402) return t.skip('live holder read unavailable (' + res.status + ')');
  const v2 = b64json(res.headers.get('payment-required')), listed = wk.resources.find(r => r.resource.includes('/x402/riff?'));
  for (const a of v2.accepts) {
    const w = listed.accepts.find(x => x.network === a.network);
    assert.ok(w, 'the 402 network ' + a.network + ' is listed');
    assert.equal(w.payTo, a.payTo, a.network + ' receiver'); assert.equal(w.asset, a.asset, a.network + ' asset'); assert.equal(w.amount, a.amount, a.network + ' amount');
  }
});
