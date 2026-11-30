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
  assert.equal(j.decisions.length, 2); assert.equal(j.chain.verifiedHere.ok, true); assert.ok(!('decisionsJsonl' in j));
  assert.equal(await (await cat1BookRoute(new URL('https://x.test/cat/1/book/decisions.jsonl'), env(raw))).text(), raw);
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
  assert.match(html, /import \{createHash\} from 'node:crypto'/, 'the verifier is a runnable .mjs');
  const r = await cat1BookRoute(new URL('https://x.test/cat/1/book'), {USAGE: {get: async () => null}});
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('City Opening: live trades (mode live lines in the same chain) are listed apart with their transactions in full; shadow rows are unchanged', async () => {
  const T = '0x' + 'ab'.repeat(20), TX = '0x' + '5e'.repeat(32);
  let prev = '0'.repeat(64); const ls = [];
  const add = body => { const hash = crypto.createHash('sha256').update(prev + JSON.stringify(body)).digest('hex'); ls.push(JSON.stringify({...body, prev, hash})); prev = hash; return hash; };
  add({at: '2026-11-28T00:00:00.000Z', mode: 'shadow', action: 'buy', token: T, usdg: 2, quotedTokens: '100'});
  const lh = add({at: '2026-12-01T00:05:00.000Z', mode: 'live', action: 'buy', token: T, symbol: '<i>PRIORS</i>', amountIn: '3000000000000000', received: '2000000000000000000000',
    minOut: '1900000000000000000000', txs: [TX, 'javascript:alert(1)'], why: 'KB\'s pick at his go', go: '7:05 PM ET'});
  const raw = ls.join('\n') + '\n';
  const E = {USAGE: {get: async () => ({...snap(raw), label: 'SHADOW positions: nothing in them was bought, sold or sent. Live trades are listed apart.'})}};
  const j = await (await cat1BookRoute(new URL('https://x.test/cat/1/book.json'), E)).json();
  assert.equal(j.chain.verifiedHere.ok, true, 'one chain for shadow and live');
  assert.equal(j.live.length, 1); assert.deepEqual(j.live[0].txs, [TX], 'only full transaction hashes'); assert.equal(j.live[0].hash, lh);
  const html = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), E)).text();
  assert.match(html, /<h2>Live \(1\)<\/h2>/); assert.ok(html.includes(TX), 'the transaction in full');
  assert.match(html, /0\.003 ETH/); assert.match(html, /<td>2000 <small>\(min 1900\)/);
  assert.ok(!html.includes('<i>PRIORS</i>') && !html.includes('javascript:'), 'escaped, and a non-hash never renders');
  assert.match(html, /cat\/1\/record/); assert.ok(!/qHooks/.test(html), 'the brand is QHooks');
  const none = await (await cat1BookRoute(new URL('https://x.test/cat/1/book'), env(journal(2)))).text();
  assert.match(none, /<h2>Live \(0\)<\/h2><p>No live trades yet/);
});
