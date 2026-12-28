// HEY Research review (11-26, medium): /buy wrote the `read` parameter into its inline script unescaped, with no CSP.
// Now `read` is taken only when it names a paid route, only the tools' own inputs are prefilled (each up to 200 characters),
// every value in the script is escaped JSON, and the page runs under a nonce CSP with no outside sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {incompleteRead, incompleteText} from './paid-complete.mjs';

const page = async (q, env = {}) => { const r = await worker.fetch(new Request('https://w.example/buy' + q), env, {waitUntil: () => {}}); return {r, html: await r.text()}; };
const scriptOf = html => html.slice(html.indexOf('<script'), html.lastIndexOf('</script>'));

test('a script-breaking read, token or extra parameter never leaves its string, and the page carries a nonce CSP', async () => {
  const evil = encodeURIComponent('</script><script>alert(1)</script>'), {r, html} = await page(`?read=${evil}&token=${evil}&address=%E2%80%A8x&zzz=${evil}&from=${'a'.repeat(201)}`);
  const csp = r.headers.get('content-security-policy'), nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
  assert.equal((html.match(/<script/g) || []).length, 1); assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.match(csp, /default-src 'none'/); assert.match(csp, /connect-src 'self' https:;/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /unsafe-inline'[^;]*script|script-src[^;]*unsafe/);
  const s = scriptOf(html).slice(8);
  assert.ok(!s.includes('</script') && !s.includes('<script') && !s.includes('\u2028'));
  assert.match(s, /sel\.value="money-trail";/); assert.ok(!s.includes('zzz')); assert.ok(!s.includes('a'.repeat(201)));
  assert.ok(s.includes('"token":"\\u003c/script>')); // kept as inert text, prefilled through input.value only
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const again = await page('?read=money-trail'); assert.notEqual(again.r.headers.get('content-security-policy'), csp, 'a fresh nonce per page');
});

test('a known route and its own inputs are kept', async () => {
  const {html} = await page('?read=send-check&from=0x' + 'ab'.repeat(20) + '&to=0x' + 'cd'.repeat(20), {HOLD_SEND_CHECK: 'off'});
  assert.match(html, /sel\.value="send-check";/); assert.match(html, /"from":"0x(ab){20}"/); assert.match(html, /"to":"0x(cd){20}"/);
});

test('P0 12-27: a held check is not on the buy page; asking for it opens the default read', async () => {
  const {html} = await page('?read=send-check&from=0x' + 'ab'.repeat(20) + '&to=0x' + 'cd'.repeat(20));
  const s = scriptOf(html);
  assert.match(s, /sel\.value="money-trail";/);
  for (const route of ['send-check', 'poison-check', 'full-check']) assert.ok(!s.includes(`"route":"${route}"`), route);
  assert.ok(s.includes('"route":"halt-check"'));
});

test('incompleteRead: failed or pending parts are incomplete; a whole read is not', () => {
  for (const r of [{complete: false}, {partial: true}, {pending: ['record']}]) assert.equal(incompleteRead(r), true);
  for (const r of [{complete: true, failedReads: []}, {pending: []}, {status: 'pending'}, null, 'x', {reads: {a: {complete: false}}}]) assert.equal(incompleteRead(r), false);
  assert.equal(incompleteText({failedReads: ['incomeRead'], pending: ['legs']}), 'Part of this read did not come back (incomeRead, legs); nothing was charged. Call again.');
});
