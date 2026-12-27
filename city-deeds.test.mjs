// city-deeds.mjs: the City's real-estate auction reads and unsigned plans, offline (a stub chain). Run: node --test city-deeds.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {deedAuction, deedRead, auctionView, decodePlace, units, jazzOf, JAZZ, TOPICS, DEEDS_TOOL, OURS} from './city-deeds.mjs';
import {readFileSync} from 'node:fs';

const DEEDS = '0x' + 'de'.repeat(20), CITY = '0x' + 'c1'.repeat(20), ALICE = '0x' + 'a1'.repeat(20), HOLDER = '0x' + 'b0'.repeat(20), CATW = '0x' + 'ca'.repeat(20);
const PLACE_HEX = '0x000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a0111111111111111111111111111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000000126c6f742d626173732d626f726f7567682d31000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000134c6f7420312c204261737320426f726f75676800000000000000000000000000'; // cast abi-encode
const w = v => '0x' + BigInt(v).toString(16).padStart(64, '0'), a = x => '0x' + x.slice(2).padStart(64, '0');
const NOW = 1_796_000_000, E = 10n ** 18n;
// a stub chain: one auction live (deed 1), high bid 1,000 $JAZZ by ALICE, min bid 1,050 + 1 wei, ends at NOW + 3600
function chain(o = {}) {
  const st = {activeDeed: 1, reserve: 1000n * E, endsAt: NOW + 3600, highBidder: ALICE, highBid: 1000n * E, minBid: 1050n * E + 1n, totalBurned: 0, totalToCity: 0, sales: 0, paused: 0, city: CITY,
    balance: 5000n * E, allowance: 0n, pending: 0n, ...o};
  const calls = [];
  const rpc = async cs => cs.map(([m, [x]]) => { calls.push([m, x]);
    if (m === 'eth_getLogs') return o.logs || [];
    const d = x.data, sel = d.slice(0, 10), to = x.to.toLowerCase();
    if (to === JAZZ) return sel === '0x70a08231' ? w(st.balance) : sel === '0xdd62ed3e' ? w(st.allowance) : null;
    const m2 = {'0xcd00dc23': w(st.activeDeed), '0xcd3293de': w(st.reserve), '0x0a09284a': w(st.endsAt), '0x3ce123dc': a(st.highBidder || '0x' + '0'.repeat(40)), '0xb6cc986f': w(st.highBid),
      '0x3e109a19': w(st.minBid), '0xd89135cd': w(st.totalBurned), '0x9fe9b465': w(st.totalToCity), '0xaace52fe': w(st.sales), '0x5c975abb': w(st.paused), '0xfd0160fe': a(st.city),
      '0xe557bb4e': PLACE_HEX, '0x5eebea20': w(st.pending)};
    return m2[sel] ?? null; });
  return {rpc, calls};
}
const env = {CITY_DEEDS: DEEDS};
const deps = (o = {}, extra = {}) => ({env, rpc: chain(o).rpc, catWallet: async () => CATW, catHolder: async () => HOLDER, now: () => NOW * 1000, ...extra});

test('the place decodes byte for byte from the ABI; amounts parse in $JAZZ', () => {
  assert.deepEqual(decodePlace(PLACE_HEX), {placeId: 'lot-bass-borough-1', name: 'Lot 1, Bass Borough', terms: '0x' + '11'.repeat(32)});
  assert.equal(units('25000'), 25000n * E); assert.equal(units('1250.5'), 1250n * E + 5n * 10n ** 17n); assert.equal(units('1e5'), null); assert.equal(units('-1'), null);
  assert.equal(jazzOf(1050n * E + 1n), '1050.000000000000000001');
});

test('dark until CITY_DEEDS names the contract', async () => {
  assert.match((await deedAuction({}, {...deps(), env: {}})).content[0].text, /opens soon/);
  assert.equal((await auctionView({}, chain().rpc)).opensSoon, true);
  assert.equal(DEEDS_TOOL.annotations.readOnlyHint, true, 'plans only');
});

test('read: the place, high bid, minimum next bid, the rule', async () => {
  const r = (await deedAuction({action: 'read'}, deps())).structuredContent;
  assert.equal(r.open, true); assert.equal(r.place.name, 'Lot 1, Bass Borough'); assert.equal(r.highBid, '1000'); assert.equal(r.highBidder, ALICE);
  assert.equal(r.minBid, '1050.000000000000000001'); assert.match(r.line, /Lot 1, Bass Borough is up for auction/); assert.match(r.rule, /80% of each price is burned and 20% goes to the City/);
});

test('bid from a wallet: approve exactly, then bid; refused under the minimum or over the balance', async () => {
  let r = await deedAuction({action: 'bid', amount: '1050', from: ALICE}, deps());
  assert.match(r.content[0].text, /at least 1050.000000000000000001/);
  r = await deedAuction({action: 'bid', amount: '9000', from: ALICE}, deps());
  assert.match(r.content[0].text, /holds 5000 \$JAZZ/);
  const ok = (await deedAuction({action: 'bid', amount: '2000', from: ALICE}, deps())).structuredContent;
  assert.equal(ok.steps.length, 2);
  assert.equal(ok.steps[0].to, JAZZ); assert.equal(ok.steps[0].data, '0x095ea7b3' + DEEDS.slice(2).padStart(64, '0') + (2000n * E).toString(16).padStart(64, '0'), 'approve exactly the bid to the auction');
  assert.equal(ok.steps[1].to, DEEDS); assert.equal(ok.steps[1].data, '0x454a2ab3' + (2000n * E).toString(16).padStart(64, '0'));
  assert.ok(ok.steps.every(s => s.from === ALICE && s.value === '0'));
  const enough = (await deedAuction({action: 'bid', amount: '2000', from: ALICE}, deps({allowance: 10n ** 30n}))).structuredContent;
  assert.equal(enough.steps.length, 1, 'no approve when the allowance already covers it');
});

test("bid from a JazzCat's wallet: each step wrapped in the wallet's execute(), sent by its holder", async () => {
  const r = (await deedAuction({action: 'bid', amount: '2000', cat: 589}, deps())).structuredContent;
  assert.equal(r.wallet, CATW); assert.equal(r.sendFrom, HOLDER);
  for (const s of r.steps) { assert.equal(s.to, CATW); assert.equal(s.from, HOLDER); assert.ok(s.data.startsWith('0x51945447'), 'execute(to, value, data, op)'); }
  assert.ok(r.steps[1].data.includes(DEEDS.slice(2)), 'the inner call targets the auction');
});

test('settle only after the end; withdraw only with a credited refund', async () => {
  assert.match((await deedAuction({action: 'settle'}, deps())).content[0].text, /can be settled after that/);
  const s = (await deedAuction({action: 'settle'}, deps({endsAt: NOW - 1}))).structuredContent;
  assert.equal(s.transaction.to, DEEDS); assert.equal(s.transaction.data, '0x11da60b4');
  assert.match((await deedAuction({action: 'bid', amount: '2000', from: ALICE}, deps({endsAt: NOW - 1}))).content[0].text, /ended/);
  assert.match((await deedAuction({action: 'withdraw', from: ALICE}, deps())).content[0].text, /Nothing to take back/);
  const wd = (await deedAuction({action: 'withdraw', from: ALICE}, deps({pending: 1000n * E}))).structuredContent;
  assert.equal(wd.refund, '1000'); assert.equal(wd.steps[0].data, '0x3ccfd60b');
  assert.match((await deedAuction({action: 'bid', amount: '2000'}, deps())).content[0].text, /Say which wallet/);
});

test('GET /city/auction: the state plus recent bids from Bid events', async () => {
  const logs = [{topics: [TOPICS.bid, w(1), a(ALICE)], data: w(1000n * E) + w(NOW + 3600).slice(2), transactionHash: '0x' + '01'.repeat(32), blockNumber: '0x10'}];
  const v = await auctionView(env, chain({logs}).rpc, {now: NOW * 1000});
  assert.equal(v.bids.length, 1); assert.equal(v.bids[0].bidder, ALICE); assert.equal(v.bids[0].amount, '1000'); assert.equal(v.place.placeId, 'lot-bass-borough-1');
});

test('worker: dark = unlisted and off the map; on = listed at the Title Gate', async t => {
  const {default: worker} = await import('./worker.mjs');
  const mcp = (e, method, params) => worker.fetch(new Request('https://fixture.example/mcp?full=1&actions=on', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), e, {waitUntil() {}}).then(r => r.json());
  const names = async e => (await mcp(e, 'tools/list')).result.tools.map(x => x.name);
  assert(!(await names({})).includes('deed_auction'));
  assert.equal((await names({JAZZ_TOKEN: JAZZ})).length, 138, 'the tool count holds while dark (as economics.test reads it; 138 with stonk_route, 137 with mirai_line, 136 with agent_grade, 135 with cat_market, 134 with cat_services, 133 with pathways, 132 with compute_seat, 131 with compute_reserve, 130 with compute_index, 129 with compute_job, 128 with compute_quote, 127 with wallet_pq_check, 126 with mint_plan, 12-04; 113 with airport_fly + arc_balance, 12-03)');
  assert((await names({CITY_DEEDS: DEEDS})).includes('deed_auction'));
  const map = (await mcp({CITY_DEEDS: DEEDS}, 'tools/call', {name: 'city_map', arguments: {place: 'title-gate'}})).result.structuredContent;
  assert(JSON.stringify(map).includes('deed_auction'));
  const dark = await worker.fetch(new Request('https://fixture.example/city/auction'), {}, {waitUntil() {}});
  assert.equal(dark.status, 200); assert.equal(dark.headers.get('access-control-allow-origin'), '*'); assert.equal((await dark.json()).opensSoon, true);
});

test("shell P2: New Jazz City's own wallets never bid: ours, a house Cat, a Cat in 2906; a holder's own Cat can", async () => {
  for (const ours of ['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0xc13d826a266c798062fbdf9376761fbea42c3ad0'])
    assert.match((await deedAuction({action: 'bid', amount: '2000', from: ours}, deps())).content[0].text, /own wallets don't bid/, ours);
  const cat1 = await deedAuction({action: 'bid', amount: '2000', cat: 1}, deps({}, {catWallet: async () => '0x1479be07e26976fd712db34f7bc1b8ac523f806e', catHolder: async () => '0xff122dfec6029510aa36996ec6f5a67c84d75bdb'}));
  assert.match(cat1.content[0].text, /own wallets don't bid/, 'JazzCat #1 (customer zero, held by house v2)');
  const inCity = await deedAuction({action: 'bid', amount: '2000', cat: 4}, deps({}, {catHolder: async () => '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906'}));
  assert.match(inCity.content[0].text, /own wallets don't bid/, 'a Cat the City wallet 2906 holds');
  assert.equal((await deedAuction({action: 'bid', amount: '2000', cat: 589}, deps())).structuredContent.next, 'bid', "a holder's own Cat bids");
  // OURS covers every address in the site's ours.js
  const site = '/srv/njc/integration/newjazzcity-site/functions/_lib/ours.js';
  let src = null; try { src = readFileSync(site, 'utf8'); } catch {}
  if (src) for (const m of src.match(/0x[0-9a-fA-F]{40}/g)) assert.ok(OURS.has(m.toLowerCase()), m);
});
