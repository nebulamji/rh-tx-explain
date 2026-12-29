import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {providerIndex, median, computeIndex, FILLS_MIN} from './compute-index.mjs';
import {familyOf} from './compute-exchange.mjs';
import {FILLS_SQL} from './compute-job.mjs';

const json = body => ({ok: true, status: 200, json: async () => body});
function d1() {
  const s = new DatabaseSync(':memory:');
  return {raw: s, prepare: q => { const st = s.prepare(q); let args = [];
    const self = {bind: (...a) => { args = a; return self; }, run: async () => st.run(...args), first: async () => st.get(...args) ?? null, all: async () => ({results: st.all(...args)})};
    return self; }};
}

test('GPU families: one name per family, whatever the listing calls it', () => {
  assert.equal(familyOf('NVIDIA GeForce RTX 4090'), 'RTX 4090'); assert.equal(familyOf('rtx4090 48GB'), 'RTX 4090');
  assert.equal(familyOf('NVIDIA H100 PCIe'), 'H100'); assert.equal(familyOf('A100 SXM4 80GB'), 'A100'); assert.equal(familyOf('L40S'), 'L40S');
  assert.equal(familyOf('L40'), 'L40'); assert.equal(familyOf('Tesla P40'), null);
});

test('one vote per provider, outliers dropped inside a provider, then the median of votes', () => {
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2, 3, 4]), 2.5); assert.equal(median([]), null);
  const r = providerIndex([{provider: 'a', price: 0.3}, {provider: 'a', price: 0.32}, {provider: 'a', price: 9}, {provider: 'b', price: 0.5}, {provider: 'c', price: 0.4}]);
  assert.equal(r.providers.a, 0.31, 'a\'s 9.00 listing is outside 4× of its median and dropped');
  assert.equal(r.index, 0.4); assert.equal(r.offers, 5);
});

test('the index is LIST until 5 settled fills in 24h, then what buyers paid', async () => {
  const gpus = {open: ['rtx-4090', 'rtx-4090-b', 'h100-sxm'], data: [{id: 'rtx-4090', name: 'RTX 4090', vramGb: 24, rateCreditsPerHour: 0.5}, {id: 'rtx-4090-b', name: 'RTX 4090', vramGb: 24, rateCreditsPerHour: 0.9},
    {id: 'h100-sxm', name: 'H100 SXM', vramGb: 80, rateCreditsPerHour: 3.5}]};
  const fetcher = async url => /latens/.test(String(url)) ? (() => { throw Error('Latens is never asked'); })() : String(url).endsWith('/gpus') ? json(gpus)
    : String(url).includes('akash') ? json({models: [{model: 'rtx4090', ram: '24Gi', availability: {available: 1}, price: {min: 0.3, med: 0.3}}]})
    : String(url).includes('texel') ? json({data: [{id: 'p', kind: 'image', unit: '1 image', priceUsd: 0.01, listed: true}]})
    : json({offerings: [{service: 'deepseek-x', peerId: 'p1', inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.4}, {service: 'deepseek-free', peerId: 'p2', inputUsdPerMillion: 0, outputUsdPerMillion: 0}]});
  const db = d1(), now = 1_800_000_000_000;
  await db.prepare(FILLS_SQL).run();
  const add = (i, what, price, at) => db.prepare('INSERT INTO njc_compute_fills(id,kind,venue,provider,what,units,price_micro,fee_micro,fee_asset,fee_amount,fee_tx,pay_tx,buyer,status,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind('f' + i, 'gpu_hours', 'Latens', 'vast', what, 2, price, 10000, 'USDG', '10000', 'tx' + i, 'p' + i, '0xb', 'filled', at).run();
  for (let i = 0; i < FILLS_MIN - 1; i++) await add(i, 'RTX 4090', 900000, Math.floor(now / 1000) - 60);
  let x = await computeIndex({fetcher, db, now});
  // the Desk's supplier votes its median (0.5 and 0.9 list × 0.70 → 0.49), Akash votes 0.30: the index is their median, 0.395
  assert.equal(x.gpuHour['RTX 4090'].source, 'list (the Desk\'s GPU supplier, plus Akash)'); assert.equal(x.gpuHour['RTX 4090'].index, 0.395); assert.equal(x.gpuHour['RTX 4090'].fills24h, 4);
  assert.deepEqual(Object.keys(x.gpuHour['RTX 4090'].providers).sort(), ['akash', 'desk']);
  await add(9, 'RTX 4090', 900000, Math.floor(now / 1000) - 60);
  await add(10, 'RTX 4090', 100, Math.floor(now / 1000) - 90000); // older than 24h: not counted
  x = await computeIndex({fetcher, db, now});
  assert.match(x.gpuHour['RTX 4090'].source, /^fills/); assert.equal(x.gpuHour['RTX 4090'].index, 0.45, '0.90 USDG for 2 hours'); assert.equal(x.gpuHour['RTX 4090'].listIndex, 0.395);
  assert.equal(x.gpuHour.H100.source, 'list (the Desk\'s GPU supplier, plus Akash)'); assert.equal(x.gpuHour.H100.index, 2.45);
  assert.equal(x.media['image (1 image)'].index, 0.007, 'Texel at its x402 price, one index per unit');
  assert.equal(x.tokens.deepseek.sellers, 1, 'the free seller is not a price');
  assert.equal(x.mediaUnavailable, undefined, 'a good list: no unavailable note');
});

// 12-29: Texel's model list answered 522. The index says its media prices are missing because Texel can't be reached,
// never an empty media section that reads as "no media"; the other legs still answer.
test('Texel down (522, timeout, empty list): the media prices are named missing, the rest of the index stands', async () => {
  const other = url => String(url).includes('akash') ? json({models: []}) : String(url).endsWith('/gpus') ? json({open: [], data: []}) : json({offerings: [{service: 'deepseek-x', peerId: 'p1', inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.4}]});
  const down = {
    522: async url => String(url).includes('texel') ? {ok: false, status: 522, json: async () => { throw SyntaxError('error code: 522'); }} : other(url),
    timeout: async url => { if (String(url).includes('texel')) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); return other(url); },
    empty: async url => String(url).includes('texel') ? json({data: []}) : other(url)};
  for (const [how, fetcher] of Object.entries(down)) {
    const x = await computeIndex({fetcher, db: d1(), now: 1_800_000_000_000});
    assert.deepEqual(x.media, {}, how);
    assert.equal(x.mediaUnavailable, 'Texel (the maker) can\'t be reached right now, so this index has no image, clip or voice prices. Try again shortly.', how);
    assert.equal(x.mediaCode, 'texel_unavailable', how);
    assert.equal(x.tokens.deepseek.sellers, 1, how + ': the other legs still answer');
  }
});
