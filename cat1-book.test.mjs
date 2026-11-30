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
