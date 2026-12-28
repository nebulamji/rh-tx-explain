// 12-27 (build ticket partner-timotheia-bull-20261227): Bull is now Timotheia, its protocol fee is 0%, and JazzFeeFlow
// never received a BULL partner share. So no user-facing Bull/Timotheia text may claim that its deals pay a fee share,
// carry a flat or minimum fee, or burn $JAZZ, and none may tag the dead @bulldotfam_ily handle. This reads what ships: the
// full MCP tool list, llms.txt, njc.md, brief.md, a bull_deal answer, and every string in the modules behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import worker from './worker.mjs';
import {bullLaneLine, BURN_LINE, encodeCreateAgreement} from './bull-deal.mjs';
import * as burnsCopy from './jazz-burns.mjs';
const {BULL_HOW = 'missing BULL_HOW', BURNS_NOTE = 'missing BURNS_NOTE'} = burnsCopy;   // a namespace read, so main still loads and fails on the asserts

// Affirmative claims only: the new copy says "no Timotheia fee" and "nothing … is burned", which must still pass.
export const CLAIMS = [
  [/fees? on deals through .{0,40}?\bburns? \$JAZZ/i, 'fees on deals burn $JAZZ'],
  [/(bull|timotheia)[^.;()]{0,80}\b(burns? \$JAZZ|buys? back and burns?)/i, 'Bull/Timotheia burns $JAZZ'],
  [/\bpartner share\b/i, 'a Bull/Timotheia partner share'],
  [/half of (bull|timotheia|its)'?s? fee/i, 'half of the fee'],
  [/(bull|timotheia)[^.;]{0,80}\b(flat fee|minimum fee|about \$0\.25)/i, 'a Bull/Timotheia fee'],
  [/\bBULL lands\b/, 'BULL lands in buyback & burn'],
  [/bulldotfam/i, 'the dead @bulldotfam_ily handle'],
  // review 12-28 P2a/P3: Timotheia's own burner did burn BULL until 12-10, so never claim nothing was "ever" burned; and
  // a field name is not words for people
  [/\b(has|have) ever\b[^.;]{0,60}\bburned\b/i, 'an "ever burned" overclaim'],
  [/ \(feeUsd\)/, 'a field name shown to people'],
];
export const claimsIn = text => CLAIMS.filter(([re]) => re.test(text)).map(([re, what]) => `${what}: ${String(text).match(re)[0].slice(0, 160)}`);

const PAYER = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', PAYEE = '0x505ab3fc875aae304da9468349ffcc8e066c6a30';
const AGREEMENTS = '0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed', USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';

test('the claim patterns catch the old copy and pass the new', () => {
  for (const old of ['Fees on deals through Jazz.Bot burn $JAZZ.', 'Fees on deals through New Jazz City burn $JAZZ.',
    'Bull pays its partner share (half of Bull\'s fee, in BULL, Robinhood Chain only) straight to that ownerless buyback & burn contract.',
    'Our ref is JazzFeeFlow itself, so the BULL lands straight in buyback & burn, where it buys back and burns $JAZZ.',
    'USDG jobs settle on Bull by default (a flat fee of about $0.25 in ETH)', 'handle: \'bulldotfam_ily\'',
    'Timotheia (formerly Bull) charges no fee on deals now. Nothing from deals built with our ref has ever reached JazzFeeFlow or been burned',
    'Timotheia quotes a fee on this deal (feeUsd), paid in ETH']) assert.ok(claimsIn(old).length, old);
  for (const now of [BURN_LINE, bullLaneLine('https://x.example'), BULL_HOW, 'No Timotheia fee on this deal: the payer pays network gas only, and no $JAZZ is burned from it.',
    'buyback & burn (fees buy back and burn $JAZZ), the rewards pool, the fee splitter\'s legs, Timotheia (formerly Bull) partner stats (no Timotheia fee now, and no $JAZZ is burned from those deals), the top 10.'])
    assert.deepEqual(claimsIn(now), [], now);
});

// review 12-28 P1: /jazz/flywheel and jazz_flywheel serve a stored copy (lastgood:burns, unversioned, last written 12-19);
// a copy written with the old words must go out with today's.
test('a stored burns copy with the old Bull words is served with the new words: /jazz/flywheel, /jazz/burns and jazz_flywheel', async () => {
  const OLD = 'Bull pays partners half of its fee on deals built with our ref, in BULL. Our ref is JazzFeeFlow itself, so the BULL lands straight in buyback & burn, where it buys back and burns $JAZZ.';
  const OLD_NOTE = 'Burns, supply and fees read from Robinhood Chain at this block; Bull partner stats from bull.family. Copy is a mechanism, never a promise: no price, no returns.';
  const stored = {'lastgood:burns': {schema: 'njc-jazz-burns/v1', observedAt: new Date().toISOString(), block: 1, totalBurned: '1981518', rows: [], leaders: [],
    season: {n: 1, end: '2027-01-01T00:00:00.000Z', burned: '0', pool: {usd: '0', accruedUsdg: '0', awaitingTransferUsdg: '0', how: 'held', wallet: '0x' + '1'.repeat(40)}},
    supply: {total: '1', circulating: '1'},
    flywheel: {feeFlow: {address: '0x338363c90595b8a35539c5f232108cb4090f0d8e', basket: {usdg: '0', bull: '0'}, how: 'Buyback & burn.'},
      bull: {ref: '0x338363c90595b8a35539c5f232108cb4090f0d8e', deals: 2, volumeUsd: 2, feesUsd: 0.1, owedUsd: 0.06, how: OLD}}, note: OLD_NOTE}};
  const env = {USAGE: {get: async key => stored[key] ?? null, put: async () => {}}}, ctx = {waitUntil() {}};
  const fly = await (await worker.fetch(new Request('https://fixture.example/jazz/flywheel?format=json'), env, ctx)).json();
  const burns = await (await worker.fetch(new Request('https://fixture.example/jazz/burns'), env, ctx)).json();
  const mcp = (await (await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'jazz_flywheel', arguments: {}}})}), env, ctx)).json()).result;
  assert.notEqual(mcp.isError, true, JSON.stringify(mcp));
  for (const [where, r] of [['/jazz/flywheel', fly], ['/jazz/burns', burns], ['jazz_flywheel', mcp.structuredContent]]) {
    assert.equal(r.flywheel.bull.how, BULL_HOW, where); assert.equal(r.note, BURNS_NOTE, where);
    assert.equal(r.flywheel.bull.deals, 2, where + ': the numbers stay as read'); assert.equal(r.totalBurned, '1981518', where);
    assert.deepEqual(claimsIn(JSON.stringify(r)), [], where);
  }
  assert.equal(stored['lastgood:burns'].flywheel.bull.how, OLD, 'the stored copy itself is not rewritten in place');
  const page = await (await worker.fetch(new Request('https://fixture.example/jazz/flywheel', {headers: {accept: 'text/html'}}), env, ctx)).text();
  assert.ok(!page.includes('BULL lands') && page.includes('Timotheia (formerly Bull) lane'), 'the HTML page too');
});

test('what ships says no Bull/Timotheia fee share and no burn: MCP tools, llms.txt, njc.md, brief.md and a bull_deal answer', async () => {
  const env = {MCP_ACTIONS: 'enforce'};
  const mcp = (body, q = '') => worker.fetch(new Request('https://fixture.example/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, {}).then(r => r.json());
  const tools = (await mcp({method: 'tools/list'}, '?full=1')).result.tools;
  assert.ok(tools.some(t => t.name === 'bull_deal') && tools.some(t => t.name === 'bull_release') && tools.some(t => t.name === 'jazz_flywheel'));
  const found = [];
  for (const t of tools) found.push(...claimsIn(JSON.stringify({title: t.title, description: t.description, inputSchema: t.inputSchema})).map(c => `${t.name}: ${c}`));
  for (const path of ['/llms.txt', '/njc.md', '/brief.md']) {
    const r = await worker.fetch(new Request('https://fixture.example' + path), {}, {});
    assert.equal(r.status, 200, path);
    found.push(...claimsIn(await r.text()).map(c => `${path}: ${c}`));
  }
  // a bull_deal answer, from a zero-fee quote shaped like Timotheia's live 12-27 answers
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body), units = BigInt(b.amount) * 1_000_000n, now = Math.floor(Date.now() / 1000);
      const { keccak_256 } = await import('@noble/hashes/sha3'), { bytesToHex, utf8ToBytes } = await import('@noble/hashes/utils');
      const termsHash = '0x' + bytesToHex(keccak_256(utf8ToBytes(b.terms)));
      const data = encodeCreateAgreement({payee: b.payee, asset: USDG, amount: units, expiry: now + b.expiryHours * 3600, termsHash, conditions: [{kind: 1, by: b.payer}], fee: 0n, quoteExpiry: now + 3600, sig: '0x' + 'cd'.repeat(65)});
      return new Response(JSON.stringify({chainId: 4663, agreement: AGREEMENTS, feeUsd: 0, termsHash, steps: [
        {transaction: {from: b.payer, to: USDG, value: '0', data: '0x095ea7b3' + AGREEMENTS.toLowerCase().slice(2).padStart(64, '0') + units.toString(16).padStart(64, '0')}},
        {transaction: {from: b.payer, to: AGREEMENTS, value: '0', data}}]}), {headers: {'content-type': 'application/json'}}); };
    const r = (await mcp({method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'bull_deal', arguments: {payer: PAYER, payee: PAYEE, amountUsdg: '2', terms: 'a read', kind: 'payer_release'}}}})).result;
    assert.notEqual(r.isError, true, JSON.stringify(r));
    assert.match(r.structuredContent.burn.line, /^No Timotheia fee on this deal/);
    found.push(...claimsIn(JSON.stringify(r.structuredContent)).map(c => `bull_deal answer: ${c}`));
  } finally { globalThis.fetch = real; }
  assert.deepEqual(found, []);
});

test('no string in the worker\'s modules claims a Bull/Timotheia fee share or burn (comments aside)', () => {
  const found = [];
  for (const f of readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs')).concat(['server.json', 'glama.json', 'README.md'])) {
    const code = readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    found.push(...claimsIn(code).map(c => `${f}: ${c}`));
  }
  assert.deepEqual(found, []);
});
