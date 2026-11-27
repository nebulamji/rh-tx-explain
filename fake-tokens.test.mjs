// One fake-token rule for every holder-facing read (security audit F8, 11-27).
import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeToken, flagHolding, warningLine, REAL_TOKENS} from './fake-tokens.mjs';
import {listed} from './blocklist.mjs';

const REAL = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SEEN_IN_CAT1 = ['0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', '0xd0f19ce3fa482e26130127491a6815994f22c84c'];

test('the three fake USDG seen in JazzCat #1\'s wallet are blocklisted and flagged; the real USDG is not', () => {
  assert.equal(REAL_TOKENS.robinhood.USDG, REAL);
  for (const t of SEEN_IN_CAT1) { assert.equal(listed(t)?.kind, 'fake-token', t); assert.match(fakeToken(t, 'robinhood', {symbol: 'USDG'}).why, /blocklist/); }
  assert.equal(fakeToken(REAL, 'robinhood', {symbol: 'USDG', name: 'Global Dollar'}), null);
  assert.equal(fakeToken(REAL.toUpperCase().replace('0X', '0x'), 'robinhood', {symbol: 'USDG'}), null, 'case does not matter');
});

test('an unlisted token reading as USDG is flagged, by symbol or name, through invisible and look-alike characters', () => {
  const t = '0x' + '7e'.repeat(20);
  assert.ok(fakeToken(t, 'robinhood', {symbol: 'U​SDG'})); assert.ok(fakeToken(t, 'robinhood', {symbol: 'X', name: 'ＵＳＤＧ'}));
  assert.ok(fakeToken(t, 'robinhood', {symbol: 'U' + '​'.repeat(25) + 'SDG'}), 'padding past any display clip');
  assert.equal(fakeToken(t, 'robinhood', {symbol: 'JAZZ'}), null); assert.equal(fakeToken(t, 'robinhood', null), null);
  assert.equal(fakeToken(t, 'base', {symbol: 'USDG'}), null, 'only Robinhood Chain has a canonical list here');
});

test('a flagged row keeps the symbol it shows only as symbolShown; a warning names the address in full', () => {
  const row = flagHolding({token: SEEN_IN_CAT1[2], symbol: 'USDG', balance: '3'});
  assert.equal(row.symbol, undefined); assert.equal(row.symbolShown, 'USDG'); assert.equal(row.fake, true); assert.equal(row.balance, '3');
  assert.deepEqual(flagHolding({token: REAL, symbol: 'USDG', balance: '14.6'}), {token: REAL, symbol: 'USDG', balance: '14.6'});
  assert.ok(warningLine(row).startsWith(`Warning: ${SEEN_IN_CAT1[2]} on robinhood is a fake "USDG" token.`));
  assert.doesNotMatch(warningLine(row), /0x[0-9a-f]{2,8}…/);
});
