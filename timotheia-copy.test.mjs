// 12-27 (build ticket partner-timotheia-bull-20261227): Bull is now Timotheia, its protocol fee is 0%, and JazzFeeFlow
// never received a BULL partner share. So no user-facing Bull/Timotheia text may claim that its deals pay a fee share,
// carry a flat or minimum fee, or burn $JAZZ, and none may tag the dead @bulldotfam_ily handle. This reads what ships: the
// full MCP tool list, llms.txt, njc.md, brief.md, a bull_deal answer, and every string in the modules behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import worker from './worker.mjs';
import {bullLaneLine, BURN_LINE, encodeCreateAgreement} from './bull-deal.mjs';

// Affirmative claims only: the new copy says "no Timotheia fee" and "nothing … is burned", which must still pass.
export const CLAIMS = [
  [/fees? on deals through .{0,40}?\bburns? \$JAZZ/i, 'fees on deals burn $JAZZ'],
  [/(bull|timotheia)[^.;()]{0,80}\b(burns? \$JAZZ|buys? back and burns?)/i, 'Bull/Timotheia burns $JAZZ'],
  [/\bpartner share\b/i, 'a Bull/Timotheia partner share'],
  [/half of (bull|timotheia|its)'?s? fee/i, 'half of the fee'],
  [/(bull|timotheia)[^.;]{0,80}\b(flat fee|minimum fee|about \$0\.25)/i, 'a Bull/Timotheia fee'],
  [/\bBULL lands\b/, 'BULL lands in buyback & burn'],
  [/bulldotfam/i, 'the dead @bulldotfam_ily handle'],
];
export const claimsIn = text => CLAIMS.filter(([re]) => re.test(text)).map(([re, what]) => `${what}: ${String(text).match(re)[0].slice(0, 160)}`);

const PAYER = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', PAYEE = '0x505ab3fc875aae304da9468349ffcc8e066c6a30';
const AGREEMENTS = '0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed', USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';

test('the claim patterns catch the old copy and pass the new', () => {
  for (const old of ['Fees on deals through Jazz.Bot burn $JAZZ.', 'Fees on deals through New Jazz City burn $JAZZ.',
    'Bull pays its partner share (half of Bull\'s fee, in BULL, Robinhood Chain only) straight to that ownerless buyback & burn contract.',
    'Our ref is JazzFeeFlow itself, so the BULL lands straight in buyback & burn, where it buys back and burns $JAZZ.',
    'USDG jobs settle on Bull by default (a flat fee of about $0.25 in ETH)', 'handle: \'bulldotfam_ily\'']) assert.ok(claimsIn(old).length, old);
  for (const now of [BURN_LINE, bullLaneLine('https://x.example'), 'No Timotheia fee on this deal: the payer pays network gas only. Nothing from it is burned.',
    'buyback & burn (fees buy back and burn $JAZZ), the rewards pool, the fee splitter\'s legs, Timotheia (formerly Bull) partner stats (no Timotheia fee, nothing burned from those deals), the top 10.'])
    assert.deepEqual(claimsIn(now), [], now);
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
