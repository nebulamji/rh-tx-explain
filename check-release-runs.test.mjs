// The re-enable harness (scripts/check-release-runs.mjs): lab only, never production, and the bar is 20 of 20 cold signed runs
// in each of 3 separate clock hours. A fake lab answers here; no network, no real signature is ever sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {labBase, LAB_BASE, answerOk, hourVerdicts, releaseVerdict, runs, BAR} from './scripts/check-release-runs.mjs';
import {authorizationSigner} from './mint-queue.mjs';

const A = '0x' + '1'.repeat(40), B = '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e', CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';

test('only the lab Worker: production, the app and any other host are refused before anything is sent', () => {
  assert.equal(labBase(LAB_BASE), LAB_BASE);
  for (const bad of ['https://njc-tx-explain.departmentofjazz.workers.dev', 'https://jazz.bot', 'https://www.jazz.bot', 'https://newjazzcity.pages.dev',
    'https://preview.newjazzcity.pages.dev', 'http://njc-tx-explain-lab.departmentofjazz.workers.dev', 'https://example.com', 'not a url'])
    assert.throws(() => labBase(bad), /refused|not a URL/, bad);
});

test('the bar: an hour passes only with 20 of 20 cold signed runs; release needs 3 separate passing hours', () => {
  const hour = (h, n = 20, fails = 0) => Array.from({length: n}, (_, i) => ({at: `2026-12-29T${h}:0${i % 10}:00.000Z`, check: 'send-check', cold: true, signed: true, ok: i >= fails}));
  assert.equal(releaseVerdict([...hour('14'), ...hour('16'), ...hour('19')], 'send-check').release, true);
  assert.equal(releaseVerdict([...hour('14'), ...hour('16')], 'send-check').release, false, 'two hours are not enough');
  assert.equal(releaseVerdict([...hour('14'), ...hour('16'), ...hour('19', 20, 1)], 'send-check').release, false, '19 of 20 fails the hour');
  assert.equal(releaseVerdict([...hour('14'), ...hour('16'), ...hour('19', 19)], 'send-check').release, false, '19 runs is not 20');
  const warm = hour('20').map(r => ({...r, cold: false}));
  assert.equal(hourVerdicts(warm, 'send-check').length, 0, 'warm runs never count');
  // review 12-28 P3: a run whose offer failed (nothing signed) is a failure in its hour, never skipped
  const offerFailed = {at: '2026-12-29T19:30:00.000Z', check: 'send-check', cold: true, signed: false, ok: false, why: 'offer HTTP 503'};
  const h19 = hourVerdicts([...hour('19'), offerFailed], 'send-check')[0];
  assert.equal(h19.runs, 21); assert.equal(h19.pass, false, 'an offer failure fails the hour');
  assert.equal(releaseVerdict([...hour('14'), ...hour('16'), ...hour('19'), offerFailed], 'send-check').release, false);
  assert.equal(hourVerdicts(hour('21').map(r => ({...r, signed: false, ok: false})), 'send-check')[0].pass, false, 'twenty offer failures are twenty failures');
  assert.equal(releaseVerdict([...hour('14'), ...hour('16'), ...hour('19')], 'poison-check').release, false, 'runs count only for their own check');
  assert.equal(BAR.runsPerHour, 20); assert.equal(BAR.hours, 3);
});

test('a whole answer is a 200 verdict for exactly the asked pair, with the stubbed payment record', () => {
  const args = {from: A, to: B};
  assert.equal(answerOk('send-check', 200, {verdict: 'KNOWN', from: A, to: B, payment: {tx: 'stub'}}, args).ok, true);
  assert.equal(answerOk('send-check', 503, {error: 'Read timed out'}, args).ok, false);
  assert.equal(answerOk('send-check', 200, {verdict: 'KNOWN', from: A, to: A, payment: {}}, args).ok, false);
  assert.equal(answerOk('full-check', 200, {complete: false, failedReads: ['incomeRead'], payment: {}}, {address: A}).ok, false);
  assert.equal(answerOk('full-check', 200, {complete: true, failedReads: [], payment: {}}, {address: A}).ok, true);
  assert.equal(answerOk('poison-check', 200, {verdict: 'no poisoning seen in this window'}, {address: A}).ok, false, 'no payment record: the stub did not answer');
});

const lab = ({trace = true, status = 200} = {}) => { const sent = [];
  const f = async (url, init = {}) => { const h = init.headers || {}; sent.push({url, signed: !!h['payment-signature'], cold: h['x-lab-cold']});
    const headers = new Headers(trace ? {'x-lab-trace': 'e30='} : {});
    if (!h['payment-signature']) { headers.set('payment-required', Buffer.from(JSON.stringify({x402Version: 2, accepts: [{scheme: 'exact', network: 'eip155:4663', asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', payTo: CITY, amount: '900000', extra: {}}]})).toString('base64'));
      return new Response('{}', {status: 402, headers}); }
    const p = JSON.parse(Buffer.from(h['payment-signature'], 'base64').toString()), a = p.payload.authorization;
    assert.equal(authorizationSigner(a, p.payload.signature), a.from.toLowerCase(), 'a real EIP-3009 signature by the throwaway key');
    assert.equal(a.to, CITY); assert.equal(a.value, '900000');
    return new Response(JSON.stringify({verdict: 'UNKNOWN', from: A, to: B, payment: {settlement: 'stubbed'}}), {status, headers}); };
  return {f, sent}; };

test('runs: cold, signed by a fresh throwaway key each time, paced, and logged per run', async () => {
  const {f, sent} = lab(), waits = [];
  const rows = await runs({check: 'send-check', args: {from: A, to: B}, n: 3, fetcher: f, wait: async ms => { waits.push(ms); }});
  assert.equal(rows.length, 3); assert.ok(rows.every(r => r.ok && r.cold && r.signed));
  assert.deepEqual(waits, [3000, 3000]); assert.ok(sent.every(s => s.cold === '1'));
  assert.equal(new Set(sent.filter(s => s.signed).map(s => s.url)).size, 1);
});

test('runs stop before signing anything when the answer is not the lab (no x-lab-trace)', async () => {
  const {f, sent} = lab({trace: false});
  await assert.rejects(runs({check: 'send-check', args: {from: A, to: B}, n: 1, fetcher: f, wait: async () => {}}), /not the lab Worker.*Nothing was signed/);
  assert.equal(sent.filter(s => s.signed).length, 0);
  await assert.rejects(runs({base: 'https://njc-tx-explain.departmentofjazz.workers.dev', check: 'send-check', args: {from: A, to: B}, n: 1, fetcher: () => assert.fail('no request to production')}), /refused/);
});
