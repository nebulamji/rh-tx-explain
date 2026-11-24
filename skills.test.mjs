// Skills: the Multicall3 balance batch encodes and decodes, and slots cap what a Cat runs by its $JAZZ tier. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {activeReads, decodeBalances, encodeBalances, skillCatalog, SLOTS} from './skills.mjs';

const w = n => BigInt(n).toString(16).padStart(64, '0');
const C = ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40), '0x' + '3'.repeat(40)];
const WALLET = '0x' + 'ab'.repeat(20);

test('aggregate3 call: selector, array of 3 tuples, each balanceOf(wallet) padded to a word', () => {
  const d = encodeBalances(C, WALLET).slice(2);
  assert.equal(d.slice(0, 8), '82ad56cb');
  const words = d.slice(8).match(/.{64}/g);
  assert.equal(BigInt('0x' + words[0]), 32n); assert.equal(BigInt('0x' + words[1]), 3n);
  assert.equal(BigInt('0x' + words[2]), 96n); // first tuple right after the 3 heads
  assert.equal(BigInt('0x' + words[3]), 96n + 192n); // each tuple: target, allowFailure, offset, length, 2 data words
  assert.equal(words[5], w(C[0])); assert.equal(BigInt('0x' + words[6]), 1n); assert.equal(BigInt('0x' + words[8]), 36n);
  assert.ok(words[9].startsWith('70a08231' + '0'.repeat(24) + 'ab'.repeat(14)));
});

test('aggregate3 result decodes to balances; a failed call reads as 0', () => {
  const tuple = (ok, bal) => w(ok ? 1 : 0) + w(64) + (ok ? w(32) + w(bal) : w(0));
  const t = [tuple(true, 2), tuple(false, 0), tuple(true, 0)];
  const heads = [w(96), w(96 + t[0].length / 2), w(96 + (t[0].length + t[1].length) / 2)];
  const hex = '0x' + w(32) + w(3) + heads.join('') + t.join('');
  assert.deepEqual(decodeBalances(hex, 3), [2n, 0n, 0n]);
});

test('slots: a Cat runs only the first skills its tier allows, in catalog order', () => {
  const skills = ['money-trail', 'poison-check', 'income-read', 'full-check'].map((read, i) => ({read, collection: C[i % 3]}));
  const held = [1n, 1n, 0n, 1n];
  assert.deepEqual([...activeReads(skills, held, 0)], ['money-trail']);
  assert.deepEqual([...activeReads(skills, held, 2)], ['money-trail', 'poison-check']);
  assert.deepEqual([...activeReads(skills, held, 4)], ['money-trail', 'poison-check', 'full-check']);
  assert.deepEqual(SLOTS, {0: 1, 1: 1, 2: 2, 3: 4, 4: 8});
});

test('catalog keeps only skills with a deployed collection', async () => {
  const fetcher = async () => ({ok: true, json: async () => ({catalog: [{read: 'money-trail', collection: null}, {read: 'poison-check', collection: C[1].toUpperCase().replace('0X', '0x')}]})});
  assert.deepEqual(await skillCatalog('https://x', fetcher), [{read: 'poison-check', collection: C[1]}]);
});
