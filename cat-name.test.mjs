// Official Cat names in the public worker: cat_self, /cat/N/record and the Cat card read the City's canonical name
// endpoint and fall back to null on any error, timeout or unexpected answer (safe to merge before the site ships it); the
// name sits beside the number, never in its place; the naming tool passes the site's own text to sign through (plans only).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {officialNameOf, catNamePlan, validName, NAMES, CAT_NAME_TOOL} from './cat-name.mjs';
import {renderPublicCat} from './public-cat.mjs';

const SETBY = '0x1111111111111111111111111111111111111111';
const named = (cat, name = 'Blue Train', extra = {}) => ({schema: 'njc-cat-name/v1', cat, number: `JazzCat #${cat}`, name, display: `${name} (JazzCat #${cat})`, status: 'named', setBy: SETBY, since: '2026-11-27T22:00:00.000Z', open: true, ...extra});
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'content-type': 'application/json'}});
const env = {USAGE: {get: async () => null, put: async () => {}}, QDB: {prepare: () => ({bind: () => ({first: async () => null, run: async () => ({}), all: async () => ({results: []})}), all: async () => ({results: []}), first: async () => null})}};
const ctx = {waitUntil: () => {}};
const mcp = (method, params) => worker.fetch(new Request('https://example.com/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), env, ctx).then(r => r.json());

test('officialNameOf: a named Cat', async () => {
  const seen = [];
  const r = await officialNameOf(7, {fetcher: async u => { seen.push(String(u)); return jsonRes(named(7)); }});
  assert.deepEqual(r, {name: 'Blue Train', setBy: SETBY, since: '2026-11-27T22:00:00.000Z'});
  assert.deepEqual(seen, [`${NAMES}/7`]);
});
test('officialNameOf: null on every failure (site down, 404, 503, HTML, timeout, wrong shape)', async () => {
  const cases = {
    'site down': async () => { throw new Error('ECONNREFUSED'); },
    '404': async () => jsonRes({error: 'Not found'}, 404),
    '503 unchecked': async () => jsonRes({...named(7), status: 'unchecked', name: null}, 503),
    'HTML 200 (a catch-all page)': async () => new Response('<!doctype html><title>New Jazz City</title>', {headers: {'content-type': 'text/html'}}),
    'not JSON': async () => new Response('{', {headers: {'content-type': 'application/json'}}),
    'names off': async () => jsonRes({schema: 'njc-cat-name/v1', cat: 7, name: null, open: false, status: 'none'}),
    'lapsed': async () => jsonRes({...named(7), status: 'lapsed', name: null}),
    'no schema': async () => jsonRes({...named(7), schema: undefined}),
    'other Cat': async () => jsonRes(named(8)),
    'html in the name': async () => jsonRes(named(7, '<b>x</b>')),
    'address in the name': async () => jsonRes(named(7, '0x1479be07 cat')),
    'handle in the name': async () => jsonRes(named(7, '@JAZZCAT1_NFA')),
    'too long': async () => jsonRes(named(7, 'x'.repeat(33))),
    'bidi in the name': async () => jsonRes(named(7, 'Blue‮Train')),
    'no setBy': async () => jsonRes(named(7, 'Blue Train', {setBy: 'alice'})),
  };
  for (const [why, fetcher] of Object.entries(cases)) assert.equal(await officialNameOf(7, {fetcher}), null, why);
  const t0 = Date.now(), keep = setInterval(() => {}, 50); // AbortSignal.timeout's timer doesn't hold Node's event loop open
  assert.equal(await officialNameOf(7, {timeoutMs: 200, fetcher: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))))}), null, 'timeout');
  clearInterval(keep); assert.ok(Date.now() - t0 < 2000, 'the timeout is short');
  for (const bad of [0, 5679, 'x', null, '07']) assert.equal(await officialNameOf(bad, {fetcher: async () => { throw new Error('should not be called'); }}), null);
  assert.ok(validName('Bird & Diz') && !validName(' Blue') && !validName('1234') && !validName('Blue_Train'));
});
test('catNamePlan: passes the site\'s own text through, plans only', async () => {
  const seen = [], site = {cat: 7, action: 'set', name: 'Blue Train', nonce: 'a'.repeat(32), message: 'newjazzcity.pages.dev wants you to sign in…', signWith: SETBY, expiresAt: '2026-11-27T22:10:00.000Z', safety: 'It never moves tokens.'};
  const r = await catNamePlan({cat: 7, name: 'Blue Train', wallet: SETBY}, {fetcher: async u => { seen.push(new URL(String(u))); return jsonRes(site); }});
  assert.equal(seen[0].origin + seen[0].pathname, `${NAMES}/message`);
  assert.deepEqual(Object.fromEntries(seen[0].searchParams), {cat: '7', name: 'Blue Train', wallet: SETBY});
  assert.equal(r.message, site.message, 'the text to sign is the site\'s, byte for byte');
  assert.deepEqual(r.submit, {method: 'POST', url: `${NAMES}/submit`, body: {nonce: site.nonce, signature: '<the signature>'}});
  const c = await catNamePlan({cat: 7, clear: true}, {fetcher: async u => { seen.push(new URL(String(u))); return jsonRes({...site, action: 'clear', name: undefined}); }});
  assert.equal(seen[1].searchParams.get('clear'), '1'); assert.equal(c.action, 'clear');
  assert.deepEqual(await catNamePlan({cat: 7, name: 'x y'}, {fetcher: async () => jsonRes({open: false, error: 'Official Cat names are not open yet.'}, 403)}),
    {open: false, cat: 7, note: 'Official Cat names are not open yet.'}, 'OFF: says not open yet');
  await assert.rejects(catNamePlan({cat: 7, name: 'Bob'}, {fetcher: async () => jsonRes({error: 'That wallet doesn\'t control JazzCat #7.'}, 403)}), /doesn't control/);
  await assert.rejects(catNamePlan({cat: 7, name: 'Bob'}, {fetcher: async () => { throw new Error('down'); }}), /did not answer/);
  await assert.rejects(catNamePlan({cat: 0, name: 'Bob'}), /JazzCat number/);
  await assert.rejects(catNamePlan({cat: 7}), /name is/);
  await assert.rejects(catNamePlan({cat: 7, name: 'Bob', wallet: 'nope'}), /wallet/);
});
test('catNamePlan: sign -> reserve -> pay -> submit; the worker builds the $JAZZ transfer itself, to JazzFeeFlow only', async () => {
  const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
  const data = '0xa9059cbb' + FLOW.slice(2).padStart(64, '0') + (10000n * 10n ** 18n).toString(16).padStart(64, '0');
  const quote = {usd: 1, jazz: '10000', jazzUsd: 0.0001, token: JAZZ, sendTo: '0x338363c90595b8a35539c5F232108Cb4090f0d8e', from: [SETBY], transaction: {to: JAZZ, data, value: '0x0'}};
  const msg = `newjazzcity.pages.dev wants you to sign in… Resources:\n- urn:njc:cat:7\n- urn:njc:pay:jazz:10000\n- urn:njc:pay:to:${FLOW}`;
  const site = {cat: 7, action: 'set', name: 'Blue Train', nonce: 'a'.repeat(32), message: msg, signWith: SETBY, pay: quote};
  const seen = [];
  const p = await catNamePlan({cat: 7, name: 'Blue Train'}, {fetcher: async u => { seen.push(new URL(String(u))); return jsonRes(site); }});
  assert.equal(p.message, msg, 'the text to sign is the site\'s, byte for byte');
  assert.deepEqual(p.pay.transaction, {to: JAZZ, data, value: '0x0', chainId: 4663}, 'the unsigned transfer: exactly 10,000 $JAZZ to JazzFeeFlow');
  assert.deepEqual(p.steps.map(s => s.step), [1, 2, 3]);
  assert.deepEqual(p.steps[0].request.body, {nonce: site.nonce, signature: '<the signature>'}, 'sign and reserve first');
  assert.deepEqual(p.steps[1].transaction, p.pay.transaction, 'then pay');
  assert.deepEqual(p.steps[2].request.body, {nonce: site.nonce, tx: '<the transfer hash>'}, 'then submit the transfer');
  for (const [bad, why] of [[{...quote, sendTo: SETBY}, 'recipient'], [{...quote, transaction: {...quote.transaction, to: SETBY}}, 'token'],
    [{...quote, transaction: {...quote.transaction, data: data.replace(FLOW.slice(2), SETBY.slice(2))}}, 'calldata'], [{...quote, jazz: '12000'}, 'amount vs calldata'],
    [{...quote, usd: 5000}, 'out of range'], [{...quote, transaction: {...quote.transaction, value: '0x1'}}, 'value']])
    await assert.rejects(catNamePlan({cat: 7, name: 'Blue Train'}, {fetcher: async () => jsonRes({...site, pay: bad})}), why === 'out of range' ? /over this tool's \$100 safety cap/ : /did not check out/, why);
  await assert.rejects(catNamePlan({cat: 7, name: 'Blue Train'}, {fetcher: async () => jsonRes({...site, message: 'a text that names no amount'})}), /did not check out/, 'the signed text must name the same amount');
  const tx = '0x' + 'ab'.repeat(32);
  const m = await catNamePlan({cat: 7, name: 'Moments Notice', tx}, {fetcher: async u => { seen.push(new URL(String(u)));
    return jsonRes({cat: 7, action: 'set', name: 'Moments Notice', nonce: 'b'.repeat(32), message: 'the site text', signWith: SETBY, paid: {tx, jazz: 10000}}); }});
  assert.equal(seen.at(-1).searchParams.get('tx'), tx, 'pointing a paid reservation at another name sends its tx');
  assert.ok(m.paid?.tx === tx && !m.pay && m.steps.length === 1, 'one signature, no new payment');
  await assert.rejects(catNamePlan({cat: 7, name: 'Blue Train', tx: 'nope'}), /tx is/);
  const c = await catNamePlan({cat: 7, clear: true, tx}, {fetcher: async u => { seen.push(new URL(String(u))); return jsonRes({cat: 7, action: 'clear', nonce: 'c'.repeat(32), message: 'clear text'}); }});
  assert.ok(!seen.at(-1).searchParams.has('tx') && c.action === 'clear' && !c.pay, 'clearing is free: no tx, no payment');
  assert.match(CAT_NAME_TOOL.description, /By default a Cat's first official name costs \$1 in \$JAZZ and every rename after it \$100 in \$JAZZ/);
  assert.match(CAT_NAME_TOOL.description, /the plan this returns is the actual charge/);
  assert.ok(!('rename' in p.pay), 'a quote that does not say (an older site) leaves rename out, never guesses false');
  assert.ok(p.pay.jazzUsd === 0.0001 && p.pay.token === JAZZ && p.pay.sendTo === FLOW && p.pay.from.length === 1 && p.pay.usd === 1 && p.pay.jazz === '10000',
    'the paid plan keeps its quoted rate, token, recipient and eligible senders (Codex round 5)');
  const p1 = await catNamePlan({cat: 7, name: 'Blue Train'}, {fetcher: async () => jsonRes({...site, pay: {...quote, rename: false}})});
  assert.equal(p1.pay.rename, false, 'a first name says so');
  // a rename (KB 11-28): the site quotes $100 and says rename; the worker plans it, and still refuses a quote over $100
  const rData = '0xa9059cbb' + FLOW.slice(2).padStart(64, '0') + (1000000n * 10n ** 18n).toString(16).padStart(64, '0');
  const rq = {...quote, usd: 100, rename: true, jazz: '1000000', transaction: {to: JAZZ, data: rData, value: '0x0'}};
  const r = await catNamePlan({cat: 7, name: 'Downbeat'}, {fetcher: async () => jsonRes({...site, name: 'Downbeat', message: msg.replace('jazz:10000', 'jazz:1000000'), pay: rq})});
  assert.ok(r.pay.usd === 100 && r.pay.rename === true && r.pay.transaction.data === rData, 'a rename plans exactly 1,000,000 $JAZZ to JazzFeeFlow');
  // Codex P3: only the USD fee is wrong here (the signed text and the transfer both match the rename amount), so this fails on the cap alone
  const rMsg = msg.replace('jazz:10000', 'jazz:1000000');
  await assert.rejects(catNamePlan({cat: 7, name: 'Downbeat'}, {fetcher: async () => jsonRes({...site, name: 'Downbeat', message: rMsg, pay: {...rq, usd: 101}})}), /The City quoted \$101 for this name, over this tool's \$100 safety cap/, 'over $100 is refused, saying so');
  assert.match(CAT_NAME_TOOL.description, /at most \$100 \(a safety cap\)/);
  const at100 = await catNamePlan({cat: 7, name: 'Downbeat'}, {fetcher: async () => jsonRes({...site, name: 'Downbeat', message: rMsg, pay: {...rq, usd: 100}})});
  assert.equal(at100.pay.usd, 100, 'the same plan at $100 passes: the cap is the only difference');
  assert.match(CAT_NAME_TOOL.description, /reserves the amount for 30 minutes/);
  assert.ok(CAT_NAME_TOOL.inputSchema.properties.tx && !/^Free\./.test(CAT_NAME_TOOL.description), 'the tool takes tx and no longer says Free');
});
test('the Cat card shows the name beside the number, escaped; anything else is ignored', () => {
  const base = {cat: '7', wallet: '0x' + '2'.repeat(40), holder: null, balanceAtoms: null, rows: [], origin: 'https://example.com/'};
  const plain = renderPublicCat(base);
  assert.match(plain, /<h1>JazzCat #7<\/h1>/);
  const n = renderPublicCat({...base, officialName: "Bird & Diz's"});
  assert.match(n, /<h1>Bird &amp; Diz's <small>JazzCat #7<\/small><\/h1>/);
  assert.match(n, /<title>Bird &amp; Diz's \(JazzCat #7\) · New Jazz City<\/title>/);
  for (const bad of ['<script>alert(1)</script>', '0xdeadbeef1', '@x', 'Blue‮Train', 42]) assert.match(renderPublicCat({...base, officialName: bad}), /<h1>JazzCat #7<\/h1>/, String(bad));
});
test('MCP: cat_name is found for the naming ask and runs as a plan', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  const found = await mcp('tools/call', {name: 'find_tool', arguments: {query: 'officially name rename my JazzCat'}});
  assert.equal(found.result.structuredContent.tools[0].name, 'cat_name', JSON.stringify(found.result.structuredContent.tools.map(x => x.name)));
  for (const q of ['name my cat', 'rename my JazzCat', 'give my cat an official name']) {
    const f = await mcp('tools/call', {name: 'find_tool', arguments: {query: q}});
    assert.ok(f.result.structuredContent.tools.slice(0, 3).some(x => x.name === 'cat_name'), q);
  }
  globalThis.fetch = async u => String(u).startsWith(`${NAMES}/message`) ? jsonRes({cat: 7, action: 'set', name: 'Blue Train', nonce: 'b'.repeat(32), message: 'the site text', signWith: SETBY}) : real(u);
  const r = await mcp('tools/call', {name: 'run_tool', arguments: {name: 'cat_name', arguments: {cat: 7, name: 'Blue Train'}}});
  assert.ok(!r.result.isError, JSON.stringify(r)); assert.equal(r.result.structuredContent.message, 'the site text');
  globalThis.fetch = async u => String(u).startsWith(`${NAMES}/message`) ? jsonRes({open: false, error: 'Official Cat names are not open yet.'}, 403) : real(u);
  const off = await mcp('tools/call', {name: 'cat_name', arguments: {cat: 7, name: 'Blue Train'}});
  assert.equal(off.result.structuredContent.open, false);
  assert.equal(CAT_NAME_TOOL.inputSchema.additionalProperties, false);
});
// cat_self, /cat/N/record and /cat/N with the chain and every other source down: the name still reads, or falls back.
const sources = names => async (u, o) => {
  const url = String(u);
  if (url.startsWith(NAMES + '/')) return names(url);
  // the chain: the Cat exists (ownerOf, its ERC-6551 account), every other read is empty or refused
  if (o?.body && /^\s*[[{]/.test(String(o.body))) { const b = JSON.parse(o.body), one = x => { const d = x.params?.[0]?.data || '', r = result => ({jsonrpc: '2.0', id: x.id, result});
    return d.startsWith('0x6352211e') ? r('0x' + '22'.repeat(20).padStart(64, '0')) : d.startsWith('0x246a0021') ? r('0x' + '33'.repeat(20).padStart(64, '0'))
      : x.method === 'eth_call' ? r('0x' + '0'.repeat(64)) : x.method === 'eth_getLogs' ? r([]) : x.method === 'eth_blockNumber' ? r('0x10') : {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'unavailable'}}; };
    return jsonRes(Array.isArray(b) ? b.map(one) : one(b)); }
  return new Response('down', {status: 503});
};
test('cat_self, the record and the Cat card read the name fresh; site down means null', {timeout: 120000}, async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; delete globalThis.caches; });
  const store = new Map(); globalThis.caches = {default: {match: async k => store.get(k.url)?.clone() ?? null, put: async (k, v) => { store.set(k.url, v); }}}; // Workers' edge cache
  let answer = () => jsonRes(named(7, 'Blue Train'));
  globalThis.fetch = sources(url => answer(url));
  const self = await (await worker.fetch(new Request('https://example.com/cat/7/self'), env, ctx)).json();
  assert.equal(self.identity.officialName, 'Blue Train', JSON.stringify(self.identity));
  assert.equal(self.identity.displayName, 'Blue Train (JazzCat #7)');
  assert.equal(self.links.name, `${NAMES}/7`);
  const rec = await (await worker.fetch(new Request('https://example.com/cat/7/record'), env, ctx)).json();
  assert.equal(rec.officialName?.name, 'Blue Train'); assert.equal(rec.officialName.setBy, SETBY);
  // the name changes (a sale lapses it): the next reads show it at once, though the record itself is cached
  answer = () => jsonRes({schema: 'njc-cat-name/v1', cat: 7, name: null, status: 'lapsed', open: true});
  const self2 = await (await worker.fetch(new Request('https://example.com/cat/7/self'), env, ctx)).json();
  assert.equal(self2.identity.officialName, null); assert.equal(self2.identity.displayName, 'JazzCat #7');
  assert.equal((await (await worker.fetch(new Request('https://example.com/cat/7/record'), env, ctx)).json()).officialName, null);
  // the site is down: null, and the reads still answer
  answer = () => { throw new Error('ECONNREFUSED'); };
  const self3 = await (await worker.fetch(new Request('https://example.com/cat/7/self'), env, ctx)).json();
  assert.equal(self3.identity.officialName, null); assert.equal(self3.cat, 7);
  const rec3 = await worker.fetch(new Request('https://example.com/cat/7/record'), env, ctx);
  assert.equal(rec3.status, 200); assert.equal((await rec3.json()).officialName, null);
  // MCP cat_self carries it too
  answer = () => jsonRes(named(7, 'Kind Of Blue'));
  const viaMcp = await mcp('tools/call', {name: 'cat_self', arguments: {cat: 7}});
  assert.equal(viaMcp.result.structuredContent.identity.officialName, 'Kind Of Blue');
  const page = await (await worker.fetch(new Request('https://example.com/cat/7'), env, ctx)).text();
  assert.match(page, /<h1>Kind Of Blue <small>JazzCat #7<\/small><\/h1>/, 'the Cat card shows the name beside the number');
  answer = () => { throw new Error('ECONNREFUSED'); };
  assert.match(await (await worker.fetch(new Request('https://example.com/cat/7'), env, ctx)).text(), /<h1>JazzCat #7<\/h1>/, 'site down: the card shows the number');
  // the identity's name is never replaced: the agent card keeps the number
  const card = await (await worker.fetch(new Request('https://example.com/agents/cat/7'), env, ctx)).json().catch(() => null);
  if (card?.name) assert.match(card.name, /JazzCat #7/);
});
