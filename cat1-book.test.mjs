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
});
