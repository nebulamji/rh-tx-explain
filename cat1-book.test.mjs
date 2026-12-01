import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {verifyChain, cat1BookRoute} from './cat1-book.mjs';

function journal(n) {
  let prev = '0'.repeat(64); const lines = [];
  for (let i = 0; i < n; i++) { const body = {at: `2026-11-2${i}T00:00:00.000Z`, mode: 'shadow', action: 'buy', token: '0x' + 'ab'.repeat(20), why: 'entry: 6 h +5% ≥ ½ × 24 h'};
    const hash = crypto.createHash('sha256').update(prev + JSON.stringify(body)).digest('hex'); lines.push(JSON.stringify({...body, prev, hash})); prev = hash; }
  return lines.join('\n') + '\n';
}
const snap = raw => ({cat: 1, mode: 'shadow', label: 'SHADOW: nothing was bought, sold or sent.', open: [{symbol: '<b>X</b>', token: '0x' + 'ab'.repeat(20), at: '2026-11-30T13:51:58.457Z', costUsdg: 1.06, tokens: '1000000000000000000', why: 'entry', entryHash: 'f'.repeat(64)}],
  closed: [], decimals: {['0x' + 'ab'.repeat(20)]: 18}, rules: {slots: 3}, exclude: {}, gate: {rule: '≥5 closed', closed: 0, netUsdg: 0, met: false}, chain: {formula: 'hash = sha256(prev + …)'}, decisionsJsonl: raw});
const env = raw => ({USAGE: {get: async () => snap(raw)}});

test('the chain is recomputed from the raw journal; one changed byte breaks it', async () => {
  const raw = journal(3);
  const ok = await verifyChain(raw);
  assert.equal(ok.ok, true); assert.equal(ok.decisions, 3);
  const bad = raw.replace('"buy"', '"sell"');
  assert.equal((await verifyChain(bad)).ok, false);
});

test('page, JSON and raw journal are served; the page escapes everything and says SHADOW; the raw file is byte for byte', async () => {
  const raw = journal(2);
  const html = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), env(raw))).text();
  assert.match(html, /SHADOW/); assert.ok(!html.includes('<b>X</b>'), 'symbols are escaped'); assert.match(html, /verified here<\/span>: 2 decisions/);
  const j = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), env(raw))).json();
  assert.equal(j.chain.verifiedHere.ok, true); assert.ok(!('decisionsJsonl' in j));
  // the raw log is held back for now (laptop 7:08 PM ET): not in book.json, not on its route; still verified here
  assert.ok(!('decisions' in j)); assert.match(j.rawLog, /held back for now/);
  const held = await cat1BookRoute(new URL('https://x.test/cat/1/book/decisions.jsonl'), env(raw));
  assert.equal(held.status, 404); assert.match((await held.json()).error, /held back/);
  assert.equal(await cat1BookRoute(new URL('https://x.test/cat/1/bookx'), env(raw)), null);
  assert.equal((await cat1BookRoute(new URL('https://x.test/cat/1/book'), {USAGE: {get: async () => null}})).status, 503);
});

test('review fixes: rows are matched to their decisions; a torn line never crashes the JSON; 0-decimal amounts; the 503 is not cached', async () => {
  const {matchRows} = await import('./cat1-book.mjs');
  const T = '0x' + 'ab'.repeat(20);
  let prev = '0'.repeat(64); const ls = [];
  const add = body => { const hash = crypto.createHash('sha256').update(prev + JSON.stringify(body)).digest('hex'); ls.push(JSON.stringify({...body, prev, hash})); prev = hash; return hash; };
  const eh = add({at: '2026-11-28T00:00:00.000Z', mode: 'shadow', action: 'buy', token: T, usdg: 2, quotedTokens: '100'});
  const xh = add({at: '2026-11-29T00:00:00.000Z', mode: 'shadow', action: 'sell', token: T, tokens: '100', quotedUsdg: 2.5});
  const raw = ls.join('\n') + '\n';
  const good = matchRows({decisionsJsonl: raw, open: [], closed: [{token: T, costUsdg: 2, tokens: '100', exitUsdg: 2.5, entryHash: eh, exitHash: xh}]});
  assert.equal(good.rowsMatched, true);
  const bad = matchRows({decisionsJsonl: raw, open: [], closed: [{token: T, costUsdg: 2, tokens: '100', exitUsdg: 9.9, entryHash: eh, exitHash: xh}]});
  assert.equal(bad.rowsMatched, false); assert.match(bad.closed[0].check.why.join(), /exit differs/);
  const torn = raw + '{"at": "2026-11-30';
  const E = {USAGE: {get: async () => ({cat: 1, mode: 'shadow', label: 'SHADOW', open: [{symbol: 'Z', token: T, tokens: '100', costUsdg: 2, entryHash: eh}], closed: [], decimals: {[T]: 0}, rules: {}, exclude: {}, gate: {}, chain: {}, decisionsJsonl: torn})}};
  const j = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E)).json();
  assert.equal(j.unparsedLines, 1); assert.equal(j.chain.verifiedHere.ok, false);
  const html = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), E)).text();
  assert.match(html, /<td>100<\/td>/, '0 decimals: the integer');
  assert.match(html, /Raw decision log held back for now/); assert.ok(!html.includes('decisions.jsonl'), 'no link to the held-back log');
  const r = await cat1BookRoute(new URL('https://x.test/cat/1/book'), {USAGE: {get: async () => null}});
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('City Opening: the LIVE desk account is its own book: its own journal and chain, its own table and plain line, apart from the shadow positions', async () => {
  const T = '0x' + 'ab'.repeat(20), TX = '0x' + '5e'.repeat(32);
  const line = (prev, body) => { const hash = crypto.createHash('sha256').update(prev + JSON.stringify(body)).digest('hex'); return {...body, prev, hash}; };
  const l1 = line('0'.repeat(64), {at: '2026-12-01T00:05:00.000Z', mode: 'live', account: 'city-desk', action: 'buy', token: T, symbol: '<i>PRIORS</i>', amountIn: '1200000000000000',
    inCurrency: 'ETH', received: '2000000000000000000000', receivedCurrency: T, minOut: '1900000000000000000000', belowMin: false, usdg: 2, txs: [TX, 'javascript:alert(1)'], onRecord: false, why: 'City Opening pick: tradable by the book\'s rules'});
  const liveJsonl = JSON.stringify(l1) + '\n';
  const note = 'The City\'s trading desk funds a separate live account in JazzCat #1\'s own wallet: each trade worth 1 to 3 USDG, at most 2 open at a time.';
  const shadow = journal(2);
  const E = live => ({USAGE: {get: async () => ({...snap(shadow), live})}});
  const L = {account: 'City trading desk', wallet: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', caps: {minUsdgPerTrade: 1, maxUsdgPerTrade: 3, maxOpen: 2}, note, chain: {formula: 'same'}, liveJsonl};
  const j = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E(L))).json();
  assert.equal(j.chain.verifiedHere.decisions, 2, 'the shadow chain is untouched');
  assert.equal(j.live.account, 'City trading desk'); assert.equal(j.live.chain.verifiedHere.ok, true); assert.ok(!('liveJsonl' in j.live));
  assert.equal(j.live.trades.length, 1); assert.deepEqual(j.live.trades[0].txs, [TX], 'only full transaction hashes');
  assert.equal(await (await cat1BookRoute(new URL('https://x.test/cat/1/book/live.jsonl'), E(L))).text(), liveJsonl, 'served byte for byte, never caught by the held-back raw route');
  assert.ok(!('decisions' in j), 'the raw shadow log stays held back while the live book is shown');
  const html = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), E(L))).text();
  assert.match(html, /<h2>Live desk account \(1\)<\/h2>/); assert.ok(html.includes(TX)); assert.ok(html.includes('each trade worth 1 to 3 USDG'));
  assert.match(html, /0\.0012 ETH/); assert.match(html, /<td>2000 <small>\(min 1900\)/);
  assert.match(html, /<span class="bad">not yet<\/span>/, 'not on the record yet: never claimed');
  assert.ok(!html.includes('<i>PRIORS</i>') && !html.includes('javascript:'), 'escaped, and a non-hash never renders');
  assert.match(html, /Until it is met, the book stays shadow\./, 'the shadow gate line is as published'); assert.ok(!/qHooks|KB/.test(html));
  const empty = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), E({...L, liveJsonl: ''}))).text();
  assert.ok(empty.includes('each trade worth 1 to 3 USDG') && /No live trades yet/.test(empty), 'the plain line shows before the first live trade');
  const l2 = line(l1.hash, {at: '2026-12-01T01:00:00.000Z', mode: 'live', account: 'city-desk', action: 'recorded', token: T, txs: [TX]});
  const l3 = line(l2.hash, {at: '2026-12-01T02:00:00.000Z', mode: 'live', account: 'city-desk', action: 'close', token: T, symbol: 'P', txs: [], why: 'closed: the wallet holds none of it'});
  const L2 = {...L, liveJsonl: [l1, l2, l3].map(x => JSON.stringify(x)).join('\n') + '\n'};
  const j2 = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E(L2))).json();
  assert.equal(j2.live.chain.verifiedHere.ok, true); assert.equal(j2.live.trades[0].onRecord, true, 'a later recorded line puts it on the record');
  assert.equal(j2.live.trades.length, 1, 'a close is not a trade'); assert.equal(j2.live.closes.length, 1);
  const withheld = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E({...L, liveJsonl: '', chain: {formula: 'same', ok: false, why: 'prev does not match the hash before it', at: 3}}))).json();
  assert.equal(withheld.live.chain.verifiedHere.ok, false, 'the publisher\'s verdict is kept, never an empty verified book'); assert.match(withheld.live.chain.verifiedHere.why, /withheld by the publisher/);
  const wpage = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), E({...L, liveJsonl: '', chain: {formula: 'same', ok: false, why: 'x'}}))).text();
  assert.match(wpage, /does not verify/); assert.ok(!/No live trades yet/.test(wpage));
  const tampered = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E({...L, liveJsonl: liveJsonl.replace('"buy"', '"sell"')}))).json();
  assert.equal(tampered.live.chain.verifiedHere.ok, false);
  const none = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), env(journal(2)))).text();
  assert.match(none, /No live desk account yet/);
});

test('held back: a raw journal naming a source never reaches the page, book.json or any route; its head and row checks still hold', async () => {
  let prev = '0'.repeat(64); const ls = [];
  for (const why of ['entry: shipping (HEY 2026-11-27), 6 h 5%', 'entry: shipping (verified update, 2026-12-01), 6 h 4%']) {
    const body = {at: '2026-12-01T00:00:00.000Z', mode: 'shadow', action: 'buy', token: '0x' + 'ab'.repeat(20), why};
    const hash = crypto.createHash('sha256').update(prev + JSON.stringify(body)).digest('hex'); ls.push(JSON.stringify({...body, prev, hash})); prev = hash;
  }
  const raw = ls.join('\n') + '\n';
  // a publisher copy that predates the neutral wording: rows and actions naming the source are rewritten by the worker itself
  const stale = {USAGE: {get: async () => ({...snap(raw), open: [{...snap(raw).open[0], why: 'entry: shipping (HEY 2026-11-29), 6 h 5%'}], lastActions: ['universe: 144 HEY-verified tokens', 'BUY X: shipping (HEY 2026-11-30)', 'source: heyresearch.xyz, Hey Research']})}};
  for (const path of ['/cat/1/book', '/cat/1/book.json', '/cat/1/book/decisions.jsonl']) {
    for (const e of [env(raw), stale, {...stale, CAT1_RAW_PUBLIC: '1'}]) if (!(e.CAT1_RAW_PUBLIC && path.endsWith('.jsonl'))) assert.ok(!/HEY|heyresearch|Hey Research/i.test((await (await cat1BookRoute(new URL('https://x.test' + path), e)).text()).replace(/"decisions":\[[\s\S]*?\],"raw"/, '')), path);
  }
  // the switch on (when KB lifts the hold): the untouched log byte for byte, the decisions array and the verifier are back
  const on = {...env(raw), CAT1_RAW_PUBLIC: '1'};
  assert.equal(await (await cat1BookRoute(new URL('https://x.test/cat/1/book/decisions.jsonl'), on)).text(), raw);
  assert.equal((await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), on)).json()).decisions.length, 2);
  assert.match(await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), on)).text(), /import \{createHash\} from 'node:crypto'/);
  const j = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), env(raw))).json();
  assert.equal(j.chain.verifiedHere.ok, true); assert.equal(j.chain.verifiedHere.head, prev, 'the head is public, so the log can be checked when it is published');
  // the live rows and note get the same rewrite on the page and in book.json
  const lb = {at: '2026-12-01T00:05:00.000Z', mode: 'live', action: 'buy', token: '0x' + 'ab'.repeat(20), symbol: 'X', txs: [], why: 'entry: shipped (HEY 2026-11-29)'};
  const lh = crypto.createHash('sha256').update('0'.repeat(64) + JSON.stringify(lb)).digest('hex');
  const withLive = {USAGE: {get: async () => ({...snap(raw), live: {account: 'City trading desk', note: 'LIVE: Hey Research said so', chain: {formula: 'same'}, liveJsonl: JSON.stringify({...lb, prev: '0'.repeat(64), hash: lh}) + '\n'}})}};
  for (const path of ['/cat/1/book', '/cat/1/book.json']) assert.ok(!/HEY|heyresearch|Hey Research/i.test(await (await cat1BookRoute(new URL('https://x.test' + path), withLive)).text()), 'live ' + path);
});
