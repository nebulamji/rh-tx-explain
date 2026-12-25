// The holder update: first look on the jobs board, the non-consuming holder check, and the holder pass.
import test from 'node:test'; import assert from 'node:assert/strict';
import {projectWorkBoard, workKey, FIRST_LOOK_MS} from './work-board.mjs';
import {verifyHolder} from './holder-entitlement.mjs';
import {holderPass} from './holder-pass.mjs';
const now = Date.parse('2026-11-24T05:00:00Z');
const old = {board: 'Claus Jobs', title: 'Old job', pay: '1 USDG', url: 'https://claus.si/c/claus-jobs#task=1'};
const fresh = {board: 'Tokyo Futuro', title: 'New job', pay: '5 ZENI', url: 'https://tokyofuturo.xyz/uppercity/agents.html#job=9'};
const cache = {at: new Date(now).toISOString(), jobs: [old, fresh], sources: []};
const firstSeen = {[workKey(old)]: 0, [workKey(fresh)]: now - 5 * 60_000};

test('first look: a new job is counted, not listed, for the open board, and listed first for a holder', () => {
  const open = projectWorkBoard(cache, {now, firstSeen});
  assert.deepEqual(open.jobs.map(j => j.title), ['Old job']); assert.equal(open.firstLook.held, 1); assert.equal(open.firstLook.holder, false);
  const h = projectWorkBoard(cache, {now, firstSeen, holder: {tier: {name: 'Member'}}});
  assert.deepEqual(h.jobs.map(j => [j.title, !!j.firstLook]), [['Old job', false], ['New job', true]]); assert.equal(h.firstLook.early, 1);
  // The window is 6 hours, longer than a stored board stays fresh: read it from a board gathered when the window ends.
  const later = projectWorkBoard({...cache, at: new Date(now + FIRST_LOOK_MS).toISOString()}, {now: now + FIRST_LOOK_MS, firstSeen});
  assert.equal(later.jobs.length, 2);
});

test('verifyHolder accepts today\'s signed proof and never touches the read quota', async () => {
  const addr = '0x' + 'b'.repeat(40), day = new Date(now).toISOString().slice(0, 10), at = Math.floor(now / 1000) - 5;
  const fetcher = async url => ({ok: true, redirected: false, headers: {get: () => 'application/json'},
    body: new Response(JSON.stringify(String(url).endsWith('/api/city') ? {jazz: '0x1f243c6638a6becd787f326b240227687a3835bc'}
      : {holder: true, address: addr, day, at, validUntil: at + 600, balance: (2_000_000n * 10n ** 18n).toString(), min: (100_000n * 10n ** 18n).toString()})).body});
  let touched = false; const env = {JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc', QDB: {prepare: () => { touched = true; }}};
  const v = await verifyHolder(addr + '.' + at + '.0x' + '1'.repeat(130), env, {fetcher, clock: () => now});
  assert.equal(await verifyHolder(addr + '.0x' + '1'.repeat(130), env, {fetcher, clock: () => now}), null, 'the old day-long key is refused');
  assert.equal(v.address, addr); assert.equal(v.tier.name, 'Partner'); assert.equal(touched, false);
  assert.equal(await verifyHolder('not-a-signature', env, {fetcher, clock: () => now}), null);
});

test('holder pass: tier, seniority, unlocks, staking off until switched on, and prepared next steps', () => {
  const p = holderPass({address: '0x' + 'c'.repeat(40), balance: 1_200_000, staked: 0, daysAboveMinimum: 40}, {day: '2026-11-24'});
  assert.equal(p.tier.name, 'Partner'); assert.equal(p.next.name, 'Elite'); assert.equal(p.seniority.step, 1);
  assert.equal(p.unlocks.freePaidReadsPerDay, 100); assert.equal(p.unlocks.firstLookOnNewJobsMinutes, 360); assert.equal(p.unlocks.meowsPerDay, 5);
  assert.equal(p.unlocks.cityJobsFirstCall, false); assert.equal(p.tiers.find(t => t.name === 'Elite').cityJobsFirstCall, true);
  assert.equal(p.staking.live, false); assert(p.next_steps.some(s => s.call?.tool === 'buy_jazz')); assert(!p.next_steps.some(s => s.call?.tool === 'stake_kit_tx'));
  const s = holderPass({address: '0x' + 'c'.repeat(40), balance: 50, daysAboveMinimum: null}, {staking: {splitter: '0x1', vault: '0x2'}});
  assert.equal(s.tier.name, 'none'); assert.equal(s.unlocks.firstLookOnNewJobsMinutes, 0); assert.equal(s.staking.live, true);
  assert(s.next_steps.some(x => x.call?.tool === 'stake_kit_tx' && x.call.arguments.vault === '0x2'));
});

test('holder_pass reads the Cat count live for the exact wallet and fails closed when the read is unavailable', async () => {
  const {default: worker} = await import('./worker.mjs');
  const wallet = '0x' + 'c'.repeat(40), collection = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
  const observedAt = new Date().toISOString();
  const stored = {
    'lastgood:holders': {observedAt, rows: []},
    'lastgood:burns': {observedAt, rows: [], leaders: [], season: {n: 1}},
    'lastgood:jazz-pools': {observedAt, block: 1, pools: [], positions: []},   // no pool positions: the pool read adds 0
  };
  const original = globalThis.fetch;
  let returned = '0x' + '1'.padStart(64, '0'), reads = 0, proofReady = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/city/holder')) return Response.json({holder: false, sign: 'Jazz holder ' + wallet + ' 1', at: 1});   // the live shape: never a catPremium
    if (String(url).includes('/api/public/holder')) return proofReady === 'error' ? new Response('busy', {status: 503})
      : Response.json({address: proofReady === 'other' ? '0x' + 'd'.repeat(40) : wallet, catPremium: proofReady === true, cats: 1});
    const batch = JSON.parse(init.body);
    // the pool read (jazz-pools.mjs): the head, then the wallet's own $JAZZ balance at that block; not the Cat read
    if (batch[0]?.method === 'eth_blockNumber') return Response.json([{id: 0, result: '0x10'}]);
    if (batch[0]?.params?.[0]?.to === '0x1f243c6638a6becd787f326b240227687a3835bc') return Response.json([{id: 0, result: '0x' + '0'.repeat(64)}]);
    reads++;
    assert.equal(batch.length, 1);
    assert.equal(batch[0].method, 'eth_call');
    assert.deepEqual(batch[0].params.map(x => x?.to ? {...x, to: x.to.toLowerCase()} : x),
      [{to: collection, data: '0x70a08231' + wallet.slice(2).padStart(64, '0')}, 'latest']);
    return Response.json([{id: 0, result: returned}]);
  };
  try {
    const request = () => worker.fetch(new Request('https://example.com/holder-pass?address=' + wallet),
      {USAGE: {get: async key => stored[key] ?? null, put: async () => {}}}, {waitUntil() {}});
    const beforePages = await (await request()).json();
    assert.equal(beforePages.tier.name, 'Member');
    assert.equal(beforePages.catPerks, 'awaiting-holder-proof');
    assert.equal(beforePages.unlocks.freePaidReadsPerDay, 0);
    for (const state of ['error', 'other']) {   // the site's read failed, or answered for another wallet: still closed
      proofReady = state; const closed = await (await request()).json();
      assert.equal(closed.catPerks, 'awaiting-holder-proof'); assert.equal(closed.unlocks.freePaidReadsPerDay, 0);
    }
    proofReady = true;
    const cat = await (await request()).json();
    assert.equal(cat.catPerks, undefined);
    assert.equal(cat.tier.name, 'Member');
    assert.equal(cat.tier.by, '1 Cat');
    assert.deepEqual(cat.next, {name: 'Partner', hold: 100_000, toNext: 100_000});
    assert.equal(cat.unlocks.freePaidReadsPerDay, 20);
    assert.equal(cat.unlocks.meowsPerDay, 3);
    assert.ok(cat.tiers.every(tier => tier.meowsPerDayBy === 'wallet + staked'));
    assert.equal(cat.cats, 1);
    assert.equal(cat.catRead, 'live');
    returned = '0x';
    const failed = await (await request()).json();
    assert.equal(failed.tier.name, 'none');
    assert.equal(failed.cats, null);
    assert.equal(failed.catRead, 'unavailable');
    assert.equal(reads, 5);
  } finally { globalThis.fetch = original; }
});

test('holder pass copy (12-20): no music tier names, no old name, and the live staking disclosure word for word', () => {
  const DISCLOSURE = "Jazz.Bot's tools are designed for agent collaboration, software access, work, and commerce. Since December 5, 2026, our tools can prepare a $JAZZ stake for your own wallet to sign (approve exactly the amount, then stake); Jazz.Bot never holds it. Since November 24, 2026, 20% of $JAZZ creator fees has been allocated to an open staking module, before infrastructure fees, through immutable smart contracts with no owner or pause function. Staking rewards depend on actual trading fees, eligible balances, and staking duration. No returns are guaranteed, and rewards may be zero. Do not purchase $JAZZ with an expectation of profit.";   // https://jazz.bot/llms.txt line 5
  const a = '0x' + 'c'.repeat(40), p = holderPass({address: a, balance: 1_200_000, staked: 0, daysAboveMinimum: 40}, {day: '2026-12-20', sign: 'Jazz holder ' + a + ' 1', at: 1});
  assert.equal(p.staking.live, false); assert.equal(p.staking.note, DISCLOSURE);
  assert.equal(p.catRule, 'Holding a JazzCat NFT in this wallet moves you up one tier, up to Prime. A Cat holder with no $JAZZ is a Member.');
  assert.equal(p.next_steps.find(s => s.signFrom).signFrom, 'https://jazz.bot/api/city/holder?address=' + a);
  assert.equal(p.next_steps.find(s => s.signFrom).sign, 'Jazz holder ' + a + ' 1', 'the holder key text is unchanged');
  assert.equal(p.next_steps.at(-1).sign, 'Jazz.Bot meow link @<your x handle> 2026-12-20');
  assert.deepEqual(p.tiers.map(t => t.name), ['Member', 'Partner', 'Elite', 'Prime']);
  assert.doesNotMatch(JSON.stringify(p), /Player|Bandleader|Headliner|New Jazz City|newjazzcity\.pages\.dev/);
});
