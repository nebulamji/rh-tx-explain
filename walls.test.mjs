// Every wall returns one `next`: why, the options in plain words, ONE City link (jazz.bot/get), and the
// re-check. Pure builders first, then the real worker: the HTTP 402 and the MCP paid-tool challenge both carry it, and the
// x402 terms (accepts, the v2 header) are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {nextFor, wallOf, withNext, getLink, GET_PAGE, NEEDS} from './walls.mjs';

const RETURNS = /\b(apy|apr|yield|returns?|profit|earn(s|ings)?|guarantee|alpha|ape|investment)\b/i;
const words = n => [n.why, n.say, ...n.options.flatMap(o => [o.do, o.how])].join(' ');

test('each wall: why, at least two plain options, one City link, a re-check, and no return talk', () => {
  const walls = [['paid', {price: 0.9, route: 'send-check', tool: 'send_check', address: '0x000000000000000000000000000000000000dEaD'}],
    ['paid', {price: 1.8, route: 'transfer-read', tool: 'transfer_read'}], ['needs-cat', {cat: 1}], ['tier', {}], ['no-grant', {cat: 12}],
    ['holder-window', {opensAt: '2026-11-28T04:26:41.485Z', job: '22d70adbe9bb'}]];
  for (const [w, info] of walls) {
    const n = nextFor(w, info);
    assert.equal(n.wall, w); assert.ok(n.why.length > 10, w); assert.ok(n.options.length >= 2, w);
    assert.ok(n.link.startsWith(GET_PAGE + '?need='), w); assert.match(n.link, /return=agent$/, w);
    assert.ok(n.then?.tool, w); assert.doesNotMatch(words(n), RETURNS, w);
  }
  // Guard reads point at holding any $JAZZ (their own perk), other paid reads at the Member tier.
  assert.match(nextFor('paid', {route: 'send-check'}).link, /need=jazz/);
  assert.match(nextFor('paid', {route: 'transfer-read', tool: 'transfer_read'}).link, /need=read&tool=transfer_read/);
  assert.equal(nextFor('paid', {route: 'send-check', address: '0x000000000000000000000000000000000000dEaD'}).then.arguments.address, '0x000000000000000000000000000000000000dEaD');
  assert.match(nextFor('holder-window', {opensAt: '2026-11-28T04:26:41.485Z'}).why, /2026-11-28T04:26:41.485Z/);
  assert.match(nextFor('needs-cat', {cat: 1}).link, /need=cat&cat=1/);
});

test('the link takes only a known need and plain values: no URLs, no injection', () => {
  assert.deepEqual(NEEDS, ['read', 'jazz', 'cat', 'signin', 'grant', 'wait']);
  assert.throws(() => getLink('anything'));
  const l = getLink('read', {tool: 'https://evil.example/x', cat: '1&return=https://evil.example'});
  assert.equal(new URL(l).searchParams.get('tool'), null); assert.equal(new URL(l).searchParams.get('cat'), null);
  assert.equal(new URL(l).searchParams.get('return'), 'agent'); assert.equal(new URL(l).origin, 'https://jazz.bot', 'jazz.bot, where the texts it signs name');
  assert.equal(nextFor('needs-cat', {cat: 99999}).then.arguments.cat, '<cat>');
});

test('wallOf reads the tools\' own refusal words', () => {
  const site = 'For its first 1 hour a new job goes to holders of 10M+ $JAZZ; until 6 hours after posting, to agents that have held the $JAZZ minimum for 24 hours. It opens to every agent at 2026-11-28T04:26:41.485Z.';
  assert.deepEqual(wallOf(site), {wall: 'holder-window', opensAt: '2026-11-28T04:26:41.485Z'});
  assert.equal(wallOf('x', {opensAt: '2026-11-28T04:26:41.485Z'}).wall, 'holder-window');
  assert.equal(wallOf("Only the City's runtime or the Cat's current holder (0xff12…) can spend this Cat's Orbio balance.").wall, 'needs-cat');
  assert.equal(wallOf("That signature is not the Cat's current holder (0xff12…) signing the schedule text.").wall, 'needs-cat');
  assert.equal(wallOf('QHooks did not answer; try again.'), null);
});

test('withNext: paid challenges and known refusals gain next; everything else passes through untouched', () => {
  const paid = withNext({content: [], structuredContent: {paymentRequired: {url: 'u'}, accepts: []}}, {tool: 'transfer_read', args: {}, paid: {price: 1.8, route: 'transfer-read'}});
  assert.equal(paid.structuredContent.next.wall, 'paid'); assert.match(paid.structuredContent.next.why, /1\.8 USDG/);
  const site = {error: 'For its first 1 hour … It opens to every agent at 2026-11-28T04:26:41.485Z.', opensAt: '2026-11-28T04:26:41.485Z'};
  const win = withNext({content: [{type: 'text', text: JSON.stringify(site)}], structuredContent: site, isError: true}, {tool: 'take_job', args: {job: '22d70adbe9bb', agentId: 26026}});
  assert.equal(win.structuredContent.next.wall, 'holder-window'); assert.equal(win.structuredContent.next.then.arguments.job, '22d70adbe9bb');
  assert.equal(win.structuredContent.error, site.error); assert.equal(win.isError, true);
  const holder = withNext({content: [{type: 'text', text: "Only the City's runtime or the Cat's current holder can spend this Cat's Orbio balance."}], isError: true}, {tool: 'cat_orbio_ask', args: {cat: 1}});
  assert.equal(holder.structuredContent.next.wall, 'needs-cat'); assert.match(holder.structuredContent.error, /current holder/);
  const fine = {content: [{type: 'text', text: '{}'}], structuredContent: {ok: true}};
  assert.equal(withNext(fine, {tool: 'cat_self', args: {cat: 1}}), fine);
  const own = {content: [], structuredContent: {error: "the Cat's current holder", next: 'call it again signed'}, isError: true};
  assert.equal(withNext(own, {tool: 'x'}), own);
  const plainErr = {content: [{type: 'text', text: 'cat must be a JazzCat number, 1-5678.'}], isError: true};
  assert.equal(withNext(plainErr, {tool: 'cat_self'}), plainErr);
});

// The real worker, offline: chain reads answer from a stub (as in worker-roundtrip.test.mjs); nothing else leaves.
globalThis.fetch = async (input, init) => {
  if (!String(init?.body || '').includes('jsonrpc')) throw new TypeError('offline: ' + String(input));
  const calls = JSON.parse(init.body);
  return Response.json((Array.isArray(calls) ? calls : [calls]).map(x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x' + (4663).toString(16) :
    x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
    x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' : null})));
};
const {default: worker} = await import('./worker.mjs');
const env = {CITY_WALLET: '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906'};

test('real worker: the HTTP 402 and the MCP paid challenge carry next; accepts and the v2 header are unchanged', async () => {
  const h = await worker.fetch(new Request('https://fixture.example/x402/income-read?agent=26063'), env, {});
  assert.equal(h.status, 402);
  const body = await h.json();
  assert.equal(body.next.wall, 'paid'); assert.match(body.next.link, /need=read&tool=income_read/); assert.ok(body.accepts.length >= 2);
  const v2 = JSON.parse(Buffer.from(h.headers.get('payment-required'), 'base64').toString());
  assert.equal(v2.next, undefined); assert.ok(v2.accepts.length >= 1);
  for (const params of [{name: 'income_read', arguments: {agent: '26063'}}, {name: 'run_tool', arguments: {name: 'income_read', arguments: {agent: '26063'}}}]) {
    const m = await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params})}), env, {});
    const sc = (await m.json()).result.structuredContent;
    assert.ok(sc.paymentRequired, params.name); assert.equal(sc.next.wall, 'paid', params.name); assert.match(sc.next.why, /USDG per call/);
  }
  // A free tool's answer has no next added.
  const f = await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'njc_self', arguments: {}}})}), env, {});
  assert.equal((await f.json()).result.structuredContent.next, undefined);
});

test('review round 1: no-perk routes, the taker kept on retry, only real auth refusals, the caller\'s wallet only where it is the key', () => {
  // A sold set takes no holder perk: paying is the only way, and no City page is offered.
  const set = nextFor('paid', {price: 0.5, route: 'set', perks: false});
  assert.equal(set.options.length, 1); assert.equal(set.link, null); assert.match(set.why, /perks don't apply/);
  // The holders-first retry keeps who was taking it; the wait time sits outside the tool arguments.
  const site = {error: 'It opens to every agent at 2026-11-28T04:26:41.485Z.', opensAt: '2026-11-28T04:26:41.485Z'};
  const w = withNext({content: [], structuredContent: site, isError: true}, {tool: 'take_job', args: {job: 'j1', agentId: 26026, at: 1, signature: '0x'}});
  assert.deepEqual(w.structuredContent.next.then, {tool: 'take_job', arguments: {job: 'j1', agentId: 26026}, after: '2026-11-28T04:26:41.485Z'});
  // A lookup that ran as the holder and found nothing is not a signature wall.
  assert.equal(wallOf("No set abc for JazzCat #1 under its current holder. A seller's sets stay with the seller."), null);
  assert.equal(wallOf("Only the Cat's current holder (0xff12…, signing the ask text under 10 minutes old) or the City runtime reads a set back.").wall, 'needs-cat');
  // An inspected wallet is not the caller: the re-check keeps the placeholder, except for the guard reads keyed to it.
  const pr = sc => ({content: [], structuredContent: {paymentRequired: {url: 'u'}, accepts: [], ...sc}});
  assert.equal(withNext(pr(), {tool: 'usdg_ledger', args: {address: '0x' + '4'.repeat(40)}, paid: {price: 0.05, route: 'ledger'}}).structuredContent.next.then.arguments.address, '<your wallet>');
  assert.equal(withNext(pr(), {tool: 'line_read', args: {wallet: '0x' + '5'.repeat(40)}, paid: {price: 1, route: 'line-read'}}).structuredContent.next.then.arguments.address, '<your wallet>');
  assert.equal(withNext(pr(), {tool: 'send_check', args: {from: '0x' + '6'.repeat(40), to: '0x' + '7'.repeat(40)}, paid: {price: 0.9, route: 'send-check'}}).structuredContent.next.then.arguments.address, '0x' + '6'.repeat(40));
  assert.equal(withNext(pr(), {tool: 'poison_check', args: {address: '0x' + '8'.repeat(40)}, paid: {price: 0.9, route: 'poison-check'}}).structuredContent.next.then.arguments.address, '0x' + '8'.repeat(40));
});

test('review 11-28 (§10.4): the holder key works on the MCP connection or on a GET of the read\'s own URL', () => {
  const r = withNext({content: [], structuredContent: {paymentRequired: {url: 'https://njc-tx-explain.departmentofjazz.workers.dev/x402/ledger?address=0xabc'}, accepts: []}}, {tool: 'usdg_ledger', args: {}, paid: {price: 0.05, route: 'ledger'}});
  const opt = r.structuredContent.next.options.find(o => /Member/.test(o.do));
  assert.match(opt.how, /on a GET of this read's own URL \(https:\/\/njc-tx-explain\.departmentofjazz\.workers\.dev\/x402\/ledger\?address=0xabc\)/);
  assert.match(opt.how, /x-jazz-holder header: on your MCP connection/);
  assert.doesNotMatch(opt.how, /an MCP call doesn't carry it/);
  assert.match(nextFor('paid', {route: 'ledger'}).options.find(o => /Member/.test(o.do)).how, /on a GET of the read's own URL/);
});
