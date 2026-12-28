// /.well-known/x402, outside journey (11-28): the machine-readable list an x402 crawler or facilitator reads. It was a hand
// list with Base payTo "Cat holder" (not an address), no Solana, and 13 of the 15 reads. Now it is built from PAID_TOOLS
// with real receivers that follow who holds Cat #1, as the 402 does. The last tests check every listed read and the credit
// certificate against the worker's own 402, with the chain stubbed (Cat #1 held by the City, then by an outside wallet), and
// every listed route must answer 402: none is skipped (Codex review 11-28).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {PAID_TOOLS, wellKnownX402, WK_OWNER_MS} from './worker.mjs';
import {setHoldEnv, RELEASE_ALL} from './check-hold.mjs';

const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', O = 'https://njc.example';
const EVM = /^0x[0-9a-fA-F]{40}$/, SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const b64json = h => JSON.parse(Buffer.from(h, 'base64').toString());
const HELD = ['poison-check', 'send-check', 'full-check'];
// The tests below list every read as on sale (each check released); the P0 hold (check-hold.mjs, default) has its own tests.
const released = f => { setHoldEnv(RELEASE_ALL); try { return f(); } finally { setHoldEnv(null); } };

test('P0 12-27: held checks (the default) are not resources for sale; they are named under held with no price or accepts', () => {
  setHoldEnv(null);
  const w = wellKnownX402(O, {cityWallet: CITY, owner: 'house'});
  assert.equal(w.resources.length, PAID_TOOLS.length - HELD.length);
  for (const route of HELD) assert.ok(!w.resources.some(r => r.resource.split('?')[0] === `${O}/x402/${route}`), route + ' not for sale');
  assert.deepEqual(w.held.map(h => h.route).sort(), [...HELD].sort());
  for (const h of w.held) { assert.equal(h.status, 'temporarily unavailable'); assert.equal(h.accepts, undefined); assert.equal(h.priceUsd, undefined); }
  assert.ok(w.resources.some(r => r.resource.split('?')[0] === `${O}/x402/halt-check`), 'halt-check stays on sale');
  assert.deepEqual(released(() => wellKnownX402(O, {cityWallet: CITY, owner: 'house'})).held, []);
});

test('every paid read is listed, riff and agent-flow included, at its llms.txt price', () => {
  const w = released(() => wellKnownX402(O, {cityWallet: CITY, owner: 'house'}));
  assert.equal(w.resources.length, PAID_TOOLS.length);
  for (const t of PAID_TOOLS) {
    const r = w.resources.find(x => x.resource.split('?')[0] === `${O}/x402/${t.route}`);
    assert.ok(r, t.route + ' listed'); assert.equal(r.priceUsd, t.price); assert.equal(r.mcp, t.name);
    assert.ok(r.perCat.endsWith('cat={catId}') && r.perCat.startsWith(r.resource), 'per Cat keeps the read\'s own arguments');
    // Codex review round 5: only required inputs in the template; optional ones are listed, never sent empty.
    const req = t.inputSchema.required || [], opt = Object.keys(t.inputSchema.properties).filter(k => !req.includes(k));
    assert.deepEqual([...new URL(r.resource.replace(/[{}]/g, '')).searchParams.keys()], req, t.route + ' template has its required inputs only');
    assert.deepEqual(r.optional ?? [], opt, t.route + ' optional inputs listed'); if (opt.length) assert.match(r.optionalRule, /\? before the first, & before the rest.*only with a value/);
    assert.equal(r.perCatTerms, 'in that URL\'s own 402', 'accepts are the default URL\'s; a per-Cat URL\'s terms are in its 402');
  }
  for (const route of ['riff', 'agent-flow']) assert.ok(w.resources.some(r => r.resource.split('?')[0].endsWith(`/x402/${route}`)), route);
  assert.equal(w.resources.find(r => r.mcp && r.resource.endsWith('/x402/agent-flow')).resource, `${O}/x402/agent-flow`, 'agent-flow: the default report needs no arguments');
});

test('every accept names a real receiver and asset on Robinhood Chain, Base and Solana; nothing like "Cat holder"', () => {
  const w = released(() => wellKnownX402(O, {cityWallet: CITY, owner: 'house', certificate: true}));
  assert.equal(w.cityResources.length, 1, 'the certificate is listed when it can be bought');
  for (const r of [...w.resources, ...w.cityResources]) {
    const by = Object.fromEntries(r.accepts.map(a => [a.network, a]));
    assert.deepEqual(Object.keys(by).sort(), ['eip155:4663', 'eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].sort(), r.resource);
    assert.equal(by['eip155:4663'].payTo, CITY); assert.equal(by['eip155:8453'].payTo, CITY); assert.ok(!by['eip155:4663'].payToFrom);
    assert.match(by['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].payTo, SOL);
    assert.equal(by['eip155:4663'].asset, '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168');
    assert.equal(by['eip155:8453'].asset, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    assert.equal(by['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'].asset, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    for (const a of r.accepts) assert.equal(a.amount, String(Math.round(Number(r.priceUsd ?? r.price) * 1e6)), 'amount in 6-decimal units');
  }
  assert.doesNotMatch(JSON.stringify(w), /Cat holder/);
});

test('receivers follow who holds Cat #1, as the 402 does; unknown means every receiver is in the 402', () => {
  const at = (w, n) => w.resources[0].accepts.find(a => a.network === n), CAT1 = '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e';
  const noCity = wellKnownX402(O, {cityWallet: null, owner: 'house'});
  assert.equal(at(noCity, 'eip155:4663').payTo, CAT1, 'no city wallet: Cat #1\'s own wallet');
  assert.equal(at(noCity, 'eip155:8453').payTo, null); assert.equal(at(noCity, 'eip155:8453').payToFrom, '402');
  assert.match(at(noCity, SOLN).payTo, SOL);
  const out = wellKnownX402(O, {cityWallet: CITY, owner: 'outside'});
  assert.equal(at(out, 'eip155:4663').payTo, CAT1, 'held outside: never the city wallet');
  assert.equal(at(out, 'eip155:8453').payToFrom, '402', 'Base pays the holder, named in the 402');
  assert.equal(at(out, SOLN), undefined, 'no Solana: Cat #1 never has a bound Solana account');
  assert.match(out.receivers, /^outside/);
  const contract = wellKnownX402(O, {cityWallet: CITY, owner: 'contract'});
  assert.deepEqual(contract.resources[0].accepts.map(a => a.network), ['eip155:4663'], 'a contract holder: Robinhood Chain only');
  assert.equal(at(contract, 'eip155:4663').payTo, CAT1); assert.match(contract.receivers, /^contract/);
  const unknown = wellKnownX402(O, {cityWallet: CITY, owner: null});
  for (const a of unknown.resources[0].accepts) assert.equal(a.payToFrom, '402', a.network);
  assert.ok(at(unknown, 'eip155:8453').onlyIf && at(unknown, SOLN).onlyIf, 'unknown: Base and Solana only if the 402 lists them');
  for (const w of [out, contract, unknown]) assert.ok(!JSON.stringify(w.resources).includes(CITY), 'no city wallet listed unless the City holds Cat #1');
  assert.deepEqual(wellKnownX402(O, {cityWallet: CITY, owner: 'house', certificate: false}).cityResources, [], 'no certificate listed when it can\'t be bought');
  const cert = wellKnownX402(O, {cityWallet: null, owner: 'house', certificate: true}).cityResources[0].accepts.find(a => a.network === 'eip155:4663');
  assert.equal(cert.payTo, CITY, 'the certificate pays its own payee (the treasury) even with no city wallet');
});

// Every listed resource against its own real 402 (unpaid GET), with the chain stubbed: ownerOf(Cat #1) answers the holder,
// every contract read 0, every address a plain wallet. Every route must answer 402 with a PAYMENT-REQUIRED header.
const SOLN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const SAMPLE = {token: '0x1f243c6638a6becd787f326b240227687a3835bc', address: CITY, from: CITY, to: '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e',
  agent: '26026', agentId: '26026', vault: CITY, wallet: CITY, contract: '0x1f243c6638a6becd787f326b240227687a3835bc', account: '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e',
  chain: 'robinhood', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'AAPL', days: '7', pool: '', limit: '5', cat: '1'};
const urlOf = template => { const u = new URL(template.replace(/[{}]/g, '')), q = new URLSearchParams();
  for (const [k, v] of new URL(template).searchParams) { const x = /^\{\w+\}$/.test(v) ? (SAMPLE[v.slice(1, -1)] ?? '') : v; if (x !== '') q.set(k, x); }
  return u.origin + u.pathname + (String(q) ? '?' + q : ''); };
const word = a => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const chainStub = (holder, contract = false) => async (u, init = {}) => {
  let body = null; try { body = JSON.parse(typeof init.body === 'string' ? init.body : 'null'); } catch {}
  const one = c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' ? (String(c.params?.[0]?.data || '').startsWith('0x6352211e') ? word(holder) : '0x' + '0'.repeat(64))
    : c.method === 'eth_getCode' ? (contract && String(c.params?.[0] || '').toLowerCase() === holder.toLowerCase() ? '0x6080' : '0x') : c.method === 'eth_getLogs' ? [] : c.method === 'eth_chainId' ? '0x1237'
    : c.method === 'eth_getBlockByNumber' ? {number: '0x10', timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), hash: '0x' + 'ab'.repeat(32)} : '0x1'});
  if (Array.isArray(body)) return Response.json(body.map(one));
  if (body?.jsonrpc) return Response.json(one(body));
  return new Response('{}', {status: 404});
};
for (const [who, holder, contract, kind] of [['the City', CITY, false, /^house/], ['an outside wallet', '0x00000000000000000000000000000000000a11ce', false, /^outside/], ['a contract', '0x00000000000000000000000000000000c0de0001', true, /^contract/]]) {
  test(`the served file matches every real 402 from the worker, read by read, network by network (Cat #1 held by ${who})`, async () => {
    const realFetch = globalThis.fetch; globalThis.fetch = chainStub(holder, contract);
    try {
      const env = {...RELEASE_ALL, CITY_WALLET: CITY, CERT_KEY: '0x' + '11'.repeat(32)}, ctx = {waitUntil() {}};
      const wk = await (await worker.fetch(new Request(O + '/.well-known/x402'), env, ctx)).json();
      assert.equal(wk.resources.length, PAID_TOOLS.length); assert.equal(wk.cityResources.length, 1, 'CERT_KEY set: the certificate is listed');
      assert.match(wk.receivers, kind);
      const failed = [];
      for (const listed of [...wk.resources, ...wk.cityResources]) {
        const url = urlOf(listed.resource), res = await worker.fetch(new Request(url), env, ctx);
        if (res.status !== 402 || !res.headers.get('payment-required')) { failed.push(`${url.slice(O.length)} → ${res.status} ${(await res.text()).slice(0, 120)}`); continue; }
        const v2 = b64json(res.headers.get('payment-required'));
        for (const a of v2.accepts) {
          const w = listed.accepts.find(x => x.network === a.network);
          assert.ok(w, `${url}: the 402 network ${a.network} is listed`);
          if (w.payTo !== null) assert.equal(w.payTo, a.payTo, `${url} ${a.network} receiver`); else assert.equal(w.payToFrom, '402');
          assert.equal(w.asset, a.asset, `${url} ${a.network} asset`); assert.equal(w.amount, a.amount, `${url} ${a.network} amount`);
        }
        for (const w of listed.accepts) if (!w.onlyIf) assert.ok(v2.accepts.some(a => a.network === w.network), `${url}: listed network ${w.network} is in its 402`);
      }
      // Following optionalRule (Codex review round 6): agent-flow with one optional input, added as a query parameter, still 402s.
      const flow = wk.resources.find(r => r.resource.endsWith('/x402/agent-flow')), u = new URL(flow.resource); u.searchParams.set(flow.optional.at(-1), '5');
      const fr = await worker.fetch(new Request(u), env, ctx); if (fr.status !== 402) failed.push(`${u.pathname}${u.search} → ${fr.status}`);
      assert.deepEqual(failed, [], 'every listed route answers 402');
    } finally { globalThis.fetch = realFetch; }
  });
}

test('P0 12-27: served with no release vars, the file names the held checks, and each answers 503 with no offer', async () => {
  const realFetch = globalThis.fetch; let calls = 0; globalThis.fetch = async (u, init) => { calls++; return chainStub(CITY)(u, init); };
  try {
    const env = {CITY_WALLET: CITY}, ctx = {waitUntil() {}};
    const wk = await (await worker.fetch(new Request(O + '/.well-known/x402'), env, ctx)).json();
    assert.deepEqual(wk.held.map(h => h.route).sort(), [...HELD].sort()); assert.equal(wk.resources.length, PAID_TOOLS.length - HELD.length);
    calls = 0;
    for (const h of wk.held) {
      const res = await worker.fetch(new Request(urlOf(PAID_TOOLS.find(t => t.route === h.route) && `${O}/x402/${h.route}?address={address}&from={from}&to={to}`)), env, ctx);
      assert.equal(res.status, 503, h.route); assert.equal(res.headers.get('payment-required'), null); assert.equal(res.headers.get('retry-after'), '3600');
      const j = await res.json(); assert.equal(j.held, true); assert.equal(j.accepts, undefined); assert.equal(j.paid, false);
    }
    assert.equal(calls, 0, 'a held check reads nothing: no seller terms, no history, no quotes');
    const halt = await worker.fetch(new Request(O + '/x402/halt-check?symbol=AAPL'), env, ctx);
    assert.equal(halt.status, 402); assert.ok(halt.headers.get('payment-required'));
  } finally { globalThis.fetch = realFetch; }
});

test('a stalled RPC never stalls discovery: the unknown-owner catalog comes back within the deadline (Codex review round 2)', async () => {
  const realFetch = globalThis.fetch; globalThis.fetch = (u, init = {}) => typeof init.body === 'string' && init.body.includes('jsonrpc') ? new Promise(() => {}) : realFetch(u, init);
  try {
    const t0 = Date.now(), res = await worker.fetch(new Request(O + '/.well-known/x402'), {CITY_WALLET: CITY}, {waitUntil() {}}), ms = Date.now() - t0;
    assert.equal(res.status, 200); const wk = await res.json();
    assert.ok(ms < WK_OWNER_MS + 1500, `answered in ${ms} ms`);
    assert.match(wk.receivers, /^unknown/); for (const a of wk.resources[0].accepts) assert.equal(a.payToFrom, '402', a.network);
  } finally { globalThis.fetch = realFetch; }
});
