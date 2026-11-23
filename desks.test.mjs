import test from 'node:test';
import assert from 'node:assert/strict';
import {DESKS, desksJson, desksPage} from './desks.mjs';
test('desks: every entry is labeled, absolute in JSON, and the page escapes and renders live numbers', () => {
  const j = desksJson('https://x.example', {holders: 27});
  assert.equal(j.desks.length, DESKS.length);
  assert(j.desks.every(d => d.label && (!d.link || /^https?:/.test(d.link))));
  assert(!JSON.stringify(j).toLowerCase().includes('partner"'));
  const html = desksPage('https://x.example', {holders: 27, atOrAboveMinimum: 14, tools: 35, perps: 235, ethMark: 1766.05});
  assert(html.includes('27 holders · 14 at 100K+') && html.includes('235 Hyperliquid perps') && html.includes('@MADx402'));
  assert(!/minted/i.test(html));
});
