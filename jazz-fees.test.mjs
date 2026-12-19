import test from 'node:test';
import assert from 'node:assert/strict';
import {jazzFees, patientRpc, FEES_MAX_AGE_S, FEE_READ_DEADLINE_MS, feeShares, PUSHED, CATS_PAY_WALLET, JAZZ_CURVE, PONS_FEE_ESCROW, PONS_FACTORY, USDG, JAZZ, JAZZ_MINT_BLOCK, ESCROW_CREDIT, HARVESTED, CLAIMED, JAZZ_SPLITTER, JAZZ_VAULT, STAKE_ROUTER} from './jazz-fees.mjs';
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', pad = a => '0x' + a.slice(2).padStart(64, '0');
const w = n => BigInt(Math.round(n * 1e6)).toString(16).padStart(64, '0');
const log = (from, to, usdg, block = JAZZ_MINT_BLOCK + 5) => ({topics: ['0xddf2', pad(from), pad(to)], data: '0x' + BigInt(Math.round(usdg * 1e6)).toString(16), blockNumber: '0x' + block.toString(16), transactionHash: '0x' + 'ab'.repeat(32)});
const credit = (to, usdg) => ({...log(PONS_FEE_ESCROW, to, 0), topics: [ESCROW_CREDIT, pad(to), pad('0x' + '9'.repeat(40)), pad(JAZZ_CURVE)], data: '0x' + w(usdg) + '0'.repeat(64)});
// A fixture with both legs: the City was credited 9 and claimed 5 (4 left), then the splitter was credited 10, harvested 8
// (1.6 to the vault, 6.4 to the payee) with 2 waiting; the vault took 0.16 builder share and stakers claimed 0.5.
function fakeRpc({head = JAZZ_MINT_BLOCK + 100, fail = false, failCall = null, recipient = JAZZ_SPLITTER, bringer = CITY, payee = CITY, split = null, splitHeld = 0, pushes = []} = {}) {
  const seen = [];
  const reads = {
    [`${USDG}:0x70a08231`]: w(400), [`${PONS_FACTORY}:0x3cf28b5a`]: [JAZZ, CITY, CITY, recipient, USDG, CITY, CITY, CITY, CITY].map(a => pad(a).slice(2)).join(''),
    [`${JAZZ_SPLITTER}:0xae90b213`]: pad(payee).slice(2), [`${JAZZ_SPLITTER}:0x918570c8`]: (2000).toString(16).padStart(64, '0'),
    [`${JAZZ_SPLITTER}:0xdf0cb934`]: w(8), [`${JAZZ_SPLITTER}:0x03015fe3`]: w(1.6), [`${JAZZ_SPLITTER}:0x307f0ab4`]: w(0),
    [`${PONS_FEE_ESCROW}:0xf59e38b7:${JAZZ_SPLITTER}`]: w(2), [`${PONS_FEE_ESCROW}:0xf59e38b7:${CITY}`]: w(4),
    [`${JAZZ_VAULT}:0xe80c97ce`]: (1000).toString(16).padStart(64, '0'), [`${JAZZ_VAULT}:0x84ed8c56`]: w(1.6), [`${JAZZ_VAULT}:0x4551700e`]: w(0.06), [`${JAZZ_VAULT}:0xe235e29c`]: w(0.1),
    [`${JAZZ_VAULT}:0x817b1cd2`]: (5n * 10n ** 22n).toString(16).padStart(64, '0'), [`${JAZZ_VAULT}:0x2d94d8b5`]: w(0) + w(0) + w(0.94) + w(0),
    [`${STAKE_ROUTER}:0x85bbfa4a`]: pad(bringer).slice(2), [`${STAKE_ROUTER}:0xb3978648`]: w(0.006)};
  const rpc = async calls => calls.map(([m, p]) => {
    seen.push(m);
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      if (fail) return null;
      const {address, topics} = p[0];
      if (address === PONS_FEE_ESCROW) { assert.equal(topics[0], ESCROW_CREDIT); return topics[1] === pad(CITY) ? [credit(CITY, 9)] : [credit(JAZZ_SPLITTER, 6), credit(JAZZ_SPLITTER, 4)]; }
      if (address === JAZZ_SPLITTER) { assert.deepEqual(topics, [HARVESTED, pad(USDG)]); return [{...log(JAZZ_SPLITTER, CITY, 0), data: '0x' + w(8) + w(1.6) + w(6.4)}]; }
      if (split && address === split) { assert.deepEqual(topics, [PUSHED, pad(USDG)]); return pushes.map(([c, k]) => ({...log(split, CITY, 0), data: '0x' + w(c + k) + w(c) + w(k)})); }
      if (address === JAZZ_VAULT) { assert.deepEqual(topics, [CLAIMED]); return [{...log(JAZZ_VAULT, CITY, 0), data: '0x' + w(0) + w(0.5)}]; }
      const [, from, to] = topics, f = from && '0x' + from.slice(26), t = to && '0x' + to.slice(26);
      if (f === JAZZ_CURVE && !t) return [log(JAZZ_CURVE, PONS_FEE_ESCROW, 9.9), log(JAZZ_CURVE, PONS_FEE_ESCROW, 11), log(JAZZ_CURVE, '0x' + '3'.repeat(40), 50)];
      if (f === PONS_FEE_ESCROW && t === CITY) return [log(PONS_FEE_ESCROW, CITY, 5)];
      if (f === PONS_FEE_ESCROW && t === JAZZ_SPLITTER) return [log(PONS_FEE_ESCROW, JAZZ_SPLITTER, 8)];
      if (!f && t === JAZZ_CURVE) return [log('0x' + '1'.repeat(40), JAZZ_CURVE, 100), log('0x' + '2'.repeat(40), JAZZ_CURVE, 200), log(PONS_FEE_ESCROW, JAZZ_CURVE, 1)];
      return [];
    }
    if (m === 'eth_call') {
      const {to, data} = p[0], sel = data.slice(0, 10);
      assert.equal(p[1], '0x' + head.toString(16), 'every read is pinned to the block the history was read to');
      if (failCall && sel === failCall) return null;
      if (split && sel === '0x70a08231' && data.endsWith(split.slice(2))) return '0x' + w(splitHeld);
      const key = sel === '0xf59e38b7' ? `${to}:${sel}:0x${data.slice(34, 74)}` : `${to}:${sel}`;
      return reads[key] ? '0x' + reads[key] : null;
    }
    return null;
  });
  return {rpc, seen};
}
test('both legs: the City wallet before the switch, the splitter after; never added twice', async () => {
  const {rpc} = fakeRpc();
  const r = await jazzFees({rpc, city: CITY, quote: async () => ({tokensOut: String(200000n * 10n ** 18n)}), clock: () => 0});
  assert.equal(r.schema, 'njc-jazz-fees/v2');
  assert.equal(r.creatorTax.creditedUsdg, 19); assert.equal(r.creatorTax.taxToEscrowUsdg, 20.9); assert.ok(Math.abs(r.creatorTax.ponsShareUsdg - 1.9) < 1e-9);
  const {legacy, splitter, vault, builderRouter, check} = r.route;
  assert.equal(r.route.recipientIsSplitter, true);
  assert.equal(legacy.creditedUsdg, 9); assert.equal(legacy.claimedUsdg, 5); assert.equal(legacy.waitingAtEscrowUsdg, 4);
  assert.equal(splitter.creditedUsdg, 10); assert.equal(splitter.harvestedFromEscrowUsdg, 8); assert.equal(splitter.waitingAtEscrowUsdg, 2);
  assert.equal(splitter.receivedUsdg, 8); assert.equal(splitter.toVaultUsdg, 1.6); assert.equal(splitter.toPayeeUsdg, 6.4); assert.equal(splitter.holderBps, 2000);
  assert.equal(splitter.harvests, 1); assert.equal(splitter.harvestEventsToVaultUsdg, 1.6);
  assert.equal(vault.incomeUsdg, 1.6); assert.ok(Math.abs(vault.builderShareUsdg - 0.16) < 1e-9); assert.ok(Math.abs(vault.netToStakersUsdg - 1.44) < 1e-9);
  assert.equal(vault.claimedByStakersUsdg, 0.5); assert.equal(vault.streamingOrUnclaimedUsdg, 0.94); assert.equal(vault.totalStakedJazz, 50000);
  assert.match(builderRouter.note, /City wallet too, so 90%/);
  assert.deepEqual(check, {creditedEqualsHarvestedPlusWaiting: true, harvestedEqualsReceived: true, vaultIncomeEqualsToVault: true});
  assert.equal(r.curve.buys, 2); assert.equal(r.curve.buysUsdg, 300); assert.equal(r.curve.reserveUsdg, 400);
  assert.equal(r.curve.sells, 1); assert.equal(r.curve.trades, 3); assert.equal(r.curve.price.impliedFdvUsdg, 5000);
  assert.equal(r.execution, false); assert.equal(r.spendingAuthority, false);
  assert.doesNotMatch(JSON.stringify(r), /\bAPY\b|\bAPR\b|yield|profit|invest/i);
});
test('a failed log read is an error, never a zero', async () => {
  await assert.rejects(jazzFees({rpc: fakeRpc({fail: true}).rpc, city: CITY}), /could not be read/);
  await assert.rejects(jazzFees({rpc: fakeRpc().rpc, city: null}), /City wallet/);
});
test('a failed contract read is unavailable (null), not zero, and its check is unknown', async () => {
  const r = await jazzFees({rpc: fakeRpc({failCall: '0xf59e38b7'}).rpc, city: CITY});
  assert.equal(r.route.splitter.waitingAtEscrowUsdg, null); assert.equal(r.route.legacy.waitingAtEscrowUsdg, null);
  assert.equal(r.route.check.creditedEqualsHarvestedPlusWaiting, null);
  const v = await jazzFees({rpc: fakeRpc({failCall: '0x84ed8c56'}).rpc, city: CITY});
  assert.equal(v.route.vault.incomeUsdg, null); assert.equal(v.route.vault.netToStakersUsdg, null); assert.equal(v.route.check.vaultIncomeEqualsToVault, null);
});
test('a recipient other than the splitter is reported, and a bringer other than the City is described as such', async () => {
  const r = await jazzFees({rpc: fakeRpc({recipient: CITY, bringer: '0x' + '7'.repeat(40)}).rpc, city: CITY});
  assert.equal(r.route.recipientIsSplitter, false); assert.equal(r.route.recipientNow, CITY);
  assert.doesNotMatch(r.route.builderRouter.note, /City wallet too/);
});
test('long histories are read in windows', async () => {
  const {rpc, seen} = fakeRpc({head: JAZZ_MINT_BLOCK + 20_000_000});
  const r = await jazzFees({rpc, city: CITY});
  assert.equal(seen.filter(m => m === 'eth_getLogs').length, 27); // 3 windows × (4 USDG transfer filters + 2 credit filters + harvests + staker claims + the fee split's pushes)
  assert.equal(r.creatorTax.sweeps, 6); assert.equal(r.curve.trades, 9); assert.equal(r.route.splitter.harvests, 3);
});

// KB 12-09: 73% City / 20% stakers / 7% Cats, once the splitter's payee() reads JazzPayeeSplit.
const SPLIT = '0x' + '5b'.repeat(20);
test('who the fee pays is read from the chain, never assumed', () => {
  assert.deepEqual(feeShares(CITY, {city: CITY, split: SPLIT}), {stakersPct: 20, cityPct: 80, catsPct: 0, via: null, text: '80% to the City wallet, 20% to stakers.'});
  assert.deepEqual(feeShares(CITY.toUpperCase().replace('0X', '0x'), {city: CITY, split: null}).cityPct, 80);
  const after = feeShares(SPLIT, {city: CITY, split: SPLIT});
  assert.deepEqual([after.stakersPct, after.cityPct, after.catsPct, after.via], [20, 73, 7, SPLIT]);
  assert.match(after.text, /^73% to the City wallet, 7% to the wallet that pays Cats for their work, 20% to stakers\.$/);
  const other = feeShares('0x' + '9'.repeat(40), {city: CITY, split: SPLIT});
  assert.equal(other.cityPct, null); assert.doesNotMatch(other.text, /City|Cats/);
  assert.equal(feeShares(null, {city: CITY, split: SPLIT}), null); assert.equal(feeShares(SPLIT, {city: CITY, split: null}).cityPct, null);
});
test('before the switch the split changes nothing', async () => {
  const r = await jazzFees({rpc: fakeRpc({split: SPLIT}).rpc, city: CITY, split: SPLIT, clock: () => 0});
  assert.equal(r.route.now.cityPct, 80); assert.equal(r.route.payeeSplit.live, false); assert.equal(r.route.payeeSplit.pushes, 0);
  assert.equal(r.route.toCityUsdg, 6.4); assert.equal(r.route.toCatsUsdg, 0); assert.equal(r.route.splitter.toPayeeUsdg, 6.4);
  const none = await jazzFees({rpc: fakeRpc().rpc, city: CITY, split: null, clock: () => 0});
  assert.equal(none.route.payeeSplit, null); assert.equal(none.route.now.cityPct, 80); assert.equal(none.route.toCityUsdg, 6.4);
});
test('an unread or unknown payee is never called ours, and the City\'s amount is unknown', async () => {
  const unread = await jazzFees({rpc: fakeRpc({split: SPLIT, failCall: '0xae90b213'}).rpc, city: CITY, split: SPLIT, clock: () => 0});
  assert.equal(unread.route.now, null); assert.equal(unread.route.toCityUsdg, null); assert.equal(unread.route.payeeSplit.live, null);
  const other = await jazzFees({rpc: fakeRpc({split: SPLIT, payee: '0x' + '9'.repeat(40)}).rpc, city: CITY, split: SPLIT, clock: () => 0});
  assert.equal(other.route.now.cityPct, null); assert.equal(other.route.toCityUsdg, null); assert.equal(other.route.payeeSplit.live, false);
});
test('after the switch: what the City got, what the Cats got and what waits add up to the payee part', async () => {
  const r = await jazzFees({rpc: fakeRpc({split: SPLIT, payee: SPLIT, pushes: [[0.73, 0.07], [1.46, 0.14]], splitHeld: 0.8}).rpc, city: CITY, split: SPLIT, clock: () => 0});
  const {now, payeeSplit, toCityUsdg, toCatsUsdg, splitter} = r.route;
  assert.deepEqual([now.stakersPct, now.cityPct, now.catsPct], [20, 73, 7]); assert.equal(payeeSplit.live, true);
  assert.equal(payeeSplit.pushes, 2); assert.ok(Math.abs(payeeSplit.toCityUsdg - 2.19) < 1e-9); assert.ok(Math.abs(payeeSplit.toCatsUsdg - 0.21) < 1e-9); assert.equal(payeeSplit.waitingUsdg, 0.8);
  assert.equal(payeeSplit.catsWallet, CATS_PAY_WALLET); assert.ok(Math.abs(toCatsUsdg - 0.21) < 1e-9);
  assert.ok(Math.abs(toCityUsdg + toCatsUsdg + payeeSplit.waitingUsdg - splitter.toPayeeUsdg) < 1e-9, 'every part of the 80% is accounted for');
  assert.doesNotMatch(JSON.stringify(r), /\bAPY\b|\bAPR\b|yield|profit|invest/i);
});

// The City's fee income over the last 7 days (laptop 12-10): the site's free model budget is 10% of it, so it must be exact,
// timed by each harvest's own block, and unknown (never zero) when a time or the payee is missing.
test('feeIncome: the last 7 days of harvests by block time, the City share of the payee leg', async () => {
  const {feeIncome} = await import('./jazz-fees.mjs');
  const now = 1_800_000_000_000, s = Math.floor(now / 1000), times = new Map(); let reads = 0;
  // each log carries the official node's "0x0" blockTimestamp: the time comes from the block
  const hv = (block, ago, total, holders) => { times.set('0x' + block.toString(16), s - ago);
    return {blockNumber: '0x' + block.toString(16), blockTimestamp: '0x0', data: '0x' + w(total) + w(holders) + pad(CITY).slice(2)}; };
  const blockTime = async b => { reads++; return times.has(b) ? times.get(b) : null; };
  const logs = [hv(100, 8 * 86400, 1000, 200), hv(200, 7 * 86400 - 5, 70, 14), hv(300, 3 * 86400, 140, 28), hv(400, 3600, 35, 7)];
  const r = await feeIncome(logs, {nowMs: now, cityPct: 80, blockTime});
  assert.equal(r.timed, true); assert.equal(r.harvests, 3, 'the harvest 8 days ago is outside the window');
  assert.equal(r.hours, 168); assert.equal(r.feeMicro, '245000000', 'the 168-hour sum, exact');
  assert.equal(r.feeUsdg, 245); assert.equal(r.feePerDayUsdg, 35); assert.equal(r.fee24hUsdg, 35);
  assert.equal(r.cityUsdg, 196); assert.equal(r.cityPerDayUsdg, 28); assert.equal(r.cityPerDayMicro, '28000000'); assert.equal(r.city24hUsdg, 28);
  assert.ok(reads <= 4, 'a binary search, each block read once');
  // once JazzPayeeSplit is the payee: 73% of the whole fee = 91.25% of the 80% leg
  const s73 = await feeIncome(logs, {nowMs: now, cityPct: 73, blockTime});
  assert.equal(s73.cityPerDayMicro, String(196_000_000n * 73n / 80n / 7n)); assert.equal(s73.cityPct, 73);
  // unknown, never zero: no payee, or a block time that can't be read on the search path
  assert.equal((await feeIncome(logs, {nowMs: now, cityPct: null, blockTime})).cityPerDayMicro, null);
  const lost = await feeIncome(logs, {nowMs: now, cityPct: 80, blockTime: async b => b === '0xc8' ? null : times.get(b)});
  assert.equal(lost.timed, false); assert.equal(lost.cityPerDayMicro, null); assert.equal(lost.feeMicro, null); assert.equal(lost.hours, 168);
  assert.equal((await feeIncome(logs, {nowMs: now, cityPct: 80, blockTime: async () => { throw Error('node down'); }})).cityPerDayMicro, null);
  // no harvests in the window: a real zero; and no harvests at all
  const none = await feeIncome([hv(50, 9 * 86400, 5, 1)], {nowMs: now, cityPct: 80, blockTime});
  assert.equal(none.timed, true); assert.equal(none.cityPerDayMicro, '0'); assert.equal(none.harvests, 0);
  assert.equal((await feeIncome([], {nowMs: now, cityPct: 80, blockTime})).cityPerDayMicro, '0');
  // many harvests: still about log2(n) reads a boundary
  const many = Array.from({length: 200}, (_, i) => hv(1000 + i, (200 - i) * 3600, 1, 0.2)); reads = 0;
  const m = await feeIncome(many, {nowMs: now, cityPct: 80, blockTime});
  assert.equal(m.harvests, 168); assert.ok(reads <= 18, `${reads} block reads`);
});
test('jazzFees carries the income block: unknown when the node gave no block times', async () => {
  const {rpc} = fakeRpc();
  const r = await jazzFees({rpc, city: CITY, clock: () => 0});
  assert.equal(r.income.timed, false); assert.equal(r.income.cityPerDayMicro, null);
});

// ---- 12-19 (build-tickets/log-windows-10m.md): the fee read as a stored copy, read patiently through the City's relay.
// A mock relay shaped like the live one since Alchemy's monthly capacity ran out: any request of more than 3 calls is a 429
// (retry-after 3), every other request is busy (429, retry-after 1), and the node refuses a log search over 10,000,000 blocks.
function relayOf(rpc, {refuseOver = 3, busyEvery = 2, never = null} = {}) {
  const log = {requests: 0, sizes: [], r429: 0, spans: [], froms: new Set()};
  const send = async calls => {
    log.requests++; log.sizes.push(calls.length);
    if (calls.length > refuseOver) { log.r429++; return {status: 429, retryAfter: 3, body: {jsonrpc: '2.0', id: null, error: {code: -32005, message: 'rate limited (bulk read; retry shortly)'}}}; }
    if (busyEvery && log.requests % busyEvery === 0) { log.r429++; return {status: 429, retryAfter: 1, body: [{jsonrpc: '2.0', id: 0, error: {code: 429, message: 'Too Many Requests'}}]}; }
    const body = [];
    for (const [id, [m, p]] of calls.entries()) {
      if (m === 'eth_getLogs') {
        const from = Number(BigInt(p[0].fromBlock)), span = Number(BigInt(p[0].toBlock)) - from + 1;
        log.spans.push(span); log.froms.add(from);
        if (span > 10_000_000) { body.push({jsonrpc: '2.0', id, error: {code: -32602, message: `query spans ${span} blocks, but only 10000000 are allowed for this request`}}); continue; }
        if (never != null && from === never) { log.r429++; return {status: 429, retryAfter: 1, body: null}; }
      }
      const [result] = await rpc([[m, p]]);
      body.push({jsonrpc: '2.0', id, result});
    }
    return {status: 200, body};
  };
  return {send, log};
}
const fakeClock = () => { const c = {t: 0}; c.now = () => c.t; c.sleep = async ms => { c.t += ms; }; return c; };
const HEAD3 = JAZZ_MINT_BLOCK + 20_000_000;   // three windows: about 22M blocks from the mint by 12-19

test('patient read: requests of at most 3, each 429 waited out; every window under 10M blocks; same totals as one direct read', async () => {
  const direct = await jazzFees({rpc: fakeRpc({head: HEAD3}).rpc, city: CITY, clock: () => 0});
  const c = fakeClock(), {send, log} = relayOf(fakeRpc({head: HEAD3}).rpc);
  const r = await jazzFees({rpc: patientRpc({send, now: c.now, sleep: c.sleep}), city: CITY, clock: () => 0});
  assert.deepEqual(r, direct);
  assert.ok(log.sizes.every(n => n <= 3), 'never more than 3 calls a request');
  assert.ok(log.r429 > 0, 'the busy answers were waited out');
  assert.deepEqual([...log.froms].sort((a, b) => a - b), [JAZZ_MINT_BLOCK, JAZZ_MINT_BLOCK + 9_000_000, JAZZ_MINT_BLOCK + 18_000_000]);
  assert.ok(Math.max(...log.spans) <= 9_000_000, 'every log search is under the node\'s 10M-block cap');
  assert.ok(c.t < FEE_READ_DEADLINE_MS);
  // the same history read as one search from the mint is what the node refuses (22,000,001 blocks)
  const whole = relayOf(fakeRpc({head: HEAD3}).rpc, {busyEvery: 0});
  const [[, [f]]] = [['eth_getLogs', [{address: JAZZ_SPLITTER, topics: [HARVESTED, pad(USDG)], fromBlock: '0x' + JAZZ_MINT_BLOCK.toString(16), toBlock: '0x' + HEAD3.toString(16)}]]];
  await assert.rejects(patientRpc({send: whole.send})([['eth_getLogs', [f]]]), /range was refused/);
  assert.equal(whole.log.requests, 1, 'a refused range is not retried');
});

test('patient read: a window that never answers fails the whole read at the deadline, never a partial answer', async () => {
  const c = fakeClock(), {send, log} = relayOf(fakeRpc({head: HEAD3}).rpc, {never: JAZZ_MINT_BLOCK + 9_000_000});
  await assert.rejects(jazzFees({rpc: patientRpc({send, now: c.now, sleep: c.sleep}), city: CITY, clock: () => 0}), /could not be read/);
  assert.ok(c.t <= FEE_READ_DEADLINE_MS, 'it gives up at the deadline');
  assert.ok(log.requests < 80, 'bounded asks');
});

test('patient rpc: a revert is the call\'s answer (null); a per-call busy error, a 5xx or no JSON is asked again', async () => {
  const c = fakeClock(); let n = 0;
  const send = async calls => {
    n++;
    if (n === 1) return {status: 502, body: null};
    if (n === 2) return {status: 200, body: calls.map((_, id) => ({jsonrpc: '2.0', id, error: {code: -32005, message: 'busy'}}))};
    return {status: 200, body: calls.map((_, id) => id === 0 ? {jsonrpc: '2.0', id, error: {code: 3, message: 'execution reverted'}} : {jsonrpc: '2.0', id, result: '0x01'}).reverse()};
  };
  assert.deepEqual(await patientRpc({send, now: c.now, sleep: c.sleep})([['eth_call', []], ['eth_call', []]]), [null, '0x01']);
  assert.equal(n, 3); assert.equal(c.t, 2000, 'one second each when no retry-after');
});

test('stored fee copy: a failed read keeps the last complete copy; a copy past FEES_MAX_AGE_S or none at all fails honestly', async () => {
  const {lastGood, _reset, FRESH_S} = await import('./last-good.mjs');
  const T0 = Date.parse('2026-12-19T03:00:00Z'), kvOf = () => { const m = new Map(); return {m, get: async k => m.has(k) ? JSON.parse(m.get(k)) : null, put: async (k, v) => { m.set(k, v); }}; };
  const failing = () => { const c = fakeClock(); return jazzFees({rpc: patientRpc({send: relayOf(fakeRpc({head: HEAD3}).rpc, {never: JAZZ_MINT_BLOCK}).send, now: c.now, sleep: c.sleep}), city: CITY, clock: () => T0}); };
  const good = await jazzFees({rpc: fakeRpc({head: HEAD3}).rpc, city: CITY, clock: () => T0});
  // a copy a little old: served at once with its own observedAt and block; the background read fails and the copy stays
  _reset(); let kv = kvOf(); kv.m.set('lastgood:fees', JSON.stringify(good)); const bg = [];
  const a = await lastGood({kv, name: 'fees', compute: failing, waitUntil: p => bg.push(p), maxAgeS: FEES_MAX_AGE_S, now: () => T0 + (FRESH_S + 60) * 1000});
  assert.equal(a.asOfBlock, HEAD3); assert.equal(a.observedAt, good.observedAt); assert.equal(a.ageSeconds, FRESH_S + 60); assert.equal(a.creatorTax.creditedUsdg, good.creatorTax.creditedUsdg);
  assert.equal(bg.length, 1); await Promise.allSettled(bg);
  assert.equal(kv.m.get('lastgood:fees'), JSON.stringify(good), 'a failed read never overwrites the copy');
  // past FEES_MAX_AGE_S the copy is not served: the reader waits on the live read, which fails (the route's 503)
  _reset();
  await assert.rejects(lastGood({kv, name: 'fees', compute: failing, maxAgeS: FEES_MAX_AGE_S, now: () => T0 + (FEES_MAX_AGE_S + 1) * 1000}), /could not be read/);
  assert.equal(kv.m.get('lastgood:fees'), JSON.stringify(good));
  // no copy at all: the same
  _reset(); kv = kvOf();
  await assert.rejects(lastGood({kv, name: 'fees', compute: failing, maxAgeS: FEES_MAX_AGE_S, now: () => T0}), /could not be read/);
  assert.equal(kv.m.size, 0);
  _reset();
});
