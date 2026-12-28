import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import worker from './worker.mjs';
import {bullDealPlan, bullRef, checkDealArgs, encodeCreateAgreement, feeFacts, BULL_DEAL_TOOL, BULL_REF_DEFAULT, BURN_LINE, JAZZ_FEE_FLOW} from './bull-deal.mjs';
import {setHoldEnv, RELEASE_ALL} from './check-hold.mjs';

const PAYER = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', PAYEE = '0x505ab3fc875aae304da9468349ffcc8e066c6a30', ARBITER = '0x2222222222222222222222222222222222222222';
const AGREEMENTS = '0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed', V4 = '0x7AB58fAAe65eFCF0037635382cAA546EaC233DA6', USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const hash = t => '0x' + bytesToHex(keccak_256(utf8ToBytes(t)));
// Bull's answer, shaped like a live POST /api/v1/agreements (11-26), with real calldata (a live createAgreement's layout).
const FEE = 29610678795201n, w = n => BigInt(n).toString(16).padStart(64, '0'), aw = a => a.toLowerCase().slice(2).padStart(64, '0');
const unitsOf = a => { const [x, f = ''] = String(a).split('.'); return BigInt(x) * 1_000_000n + BigInt((f + '000000').slice(0, 6)); };
const steps = body => [{name: 'approve', transaction: {from: body.payer, to: USDG, value: '0', data: '0x095ea7b3' + aw(AGREEMENTS) + w(unitsOf(body.amount))}},
  {name: 'createAgreement', transaction: {from: body.payer, to: AGREEMENTS, value: FEE.toString(), data: encodeCreateAgreement({payee: body.payee, asset: USDG, amount: unitsOf(body.amount),
    expiry: Math.floor(Date.now() / 1000) + body.expiryHours * 3600, termsHash: hash(body.terms), conditions: [{kind: 1, by: body.arbiter || body.payer}], fee: FEE, quoteExpiry: Math.floor(Date.now() / 1000) + 3600, sig: '0x' + 'cd'.repeat(65)})}}];
const bull = (over = {}) => { const calls = [];
  const f = async (url, init) => { const body = JSON.parse(init.body); calls.push({url: String(url), body});
    return new Response(JSON.stringify({chain: 'Robinhood Chain', chainId: 4663, agreement: AGREEMENTS, feeUsd: 0.05, expiresAt: 1, quoteExpiresAt: 1, termsHash: hash(body.terms),
      steps: steps(body),
      next: 'Send the steps from the payer wallet, in order, within 1 hour.', ...over}), {headers: {'content-type': 'application/json'}}); };
  return {f, calls}; };

test('a two-party payer_release deal goes to Bull\'s agreements with our ref (query and body), USDG, and a payer attest', async () => {
  const b = bull(), r = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '2.5', terms: 'Audit my vault', kind: 'payer_release'}, {fetch: b.f});
  assert.equal(b.calls.length, 1);
  assert.match(b.calls[0].url, /\/api\/v1\/agreements\?ref=0x338363c90595b8a35539c5f232108cb4090f0d8e$/);
  assert.equal(b.calls[0].body.ref, BULL_REF_DEFAULT); assert.equal(b.calls[0].body.asset, 'usdg'); assert.equal(b.calls[0].body.amount, '2.5');
  assert.deepEqual(b.calls[0].body.conditions, [{type: 'attest', by: PAYER}]); assert.equal(b.calls[0].body.expiryHours, 72);
  assert.equal(r.kind, 'payer_release'); assert.equal(r.ref, BULL_REF_DEFAULT); assert.equal(r.steps.length, 2);
  assert.equal(r.agreementContract, AGREEMENTS.toLowerCase()); assert.equal(r.custody, false); assert.equal(r.execution, false);
  // this fixture's quote carries a fee (an 11-26 quote): the words say so, from the quote, and claim no burn
  const words = feeFacts(FEE, 0.05, BULL_REF_DEFAULT);
  assert.deepEqual({line: r.burn.line, how: r.burn.how, feePaidIn: r.feePaidIn}, {line: words.line, how: words.how, feePaidIn: words.feePaidIn});
  assert.equal(r.burn.line, 'Timotheia\'s quote adds a fee of about 0.05 USD, paid in ETH by the payer on top of the amount.');
  assert.doesNotMatch(r.burn.line + r.burn.how, /burns? \$JAZZ|partner share|feeUsd/);
  // P0 12-27 (check-hold.mjs): held by default, the guard names no send-check link and no price; released, the link is back
  assert.match(r.guard.sendCheck, /temporarily unavailable/); assert.doesNotMatch(JSON.stringify(r.guard), /x402\/send-check|0\.9 USDG/);
  setHoldEnv(RELEASE_ALL);
  try { const back = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '2.5', terms: 'Audit my vault', kind: 'payer_release'}, {fetch: bull().f});
    assert.ok(back.guard.sendCheck.endsWith(`from=${PAYER}&to=${PAYEE}`)); } finally { setHoldEnv(null); }
});

test('12-27: Timotheia\'s live quotes carry no fee: the answer says no fee and nothing burned, never a $JAZZ burn', async () => {
  // live 12-27 (agreement #202 and a bull_deal read): feeUsd 0 and createAgreement value 0
  const zero = async (url, init) => { const body = JSON.parse(init.body);
    const s = steps(body); s[1].transaction.value = '0';
    s[1].transaction.data = s[1].transaction.data.replace(w(FEE), w(0));
    return new Response(JSON.stringify({chain: 'Robinhood Chain', chainId: 4663, agreement: AGREEMENTS, feeUsd: 0, expiresAt: 1, quoteExpiresAt: 1, termsHash: hash(body.terms), steps: s}), {headers: {'content-type': 'application/json'}}); };
  const r = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '2', terms: 'Quick read'}, {fetch: zero});
  assert.equal(r.feeUsd, 0);
  assert.equal(r.burn.line, 'No Timotheia fee on this deal: the payer pays network gas only, and no $JAZZ is burned from it.');
  assert.ok(r.burn.how.includes(BULL_REF_DEFAULT)); assert.match(r.feePaidIn, /^nothing: no Timotheia fee/);
  // review 12-28 P2b: the quote's fee and the transaction's must agree; otherwise the fee is unconfirmed, never "no fee"
  for (const [value, usd] of [[undefined, 0.25], ['0', 0.25], ['', 0], ['5', 0], ['5', null], ['0', undefined], ['0', 'n/a']]) {
    const f = feeFacts(value, usd, BULL_REF_DEFAULT);
    assert.equal(f.fee, null, JSON.stringify([value, usd])); assert.match(f.line, /^Jazz\.Bot could not confirm Timotheia's fee/); assert.match(f.feePaidIn, /^unconfirmed/);
  }
  assert.equal(feeFacts('0', 0, BULL_REF_DEFAULT).fee, false); assert.equal(feeFacts(0n, '0', BULL_REF_DEFAULT).fee, false);
  assert.equal(feeFacts('5', 0.25, BULL_REF_DEFAULT).fee, true);
  assert.match(r.record, /^A Cat's \/cat\/\{N\}\/record shows Timotheia \(formerly Bull\) escrow/);
  assert.ok(BURN_LINE.includes('0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed') && BURN_LINE.includes(JAZZ_FEE_FLOW) === false);
  assert.match(BULL_DEAL_TOOL.title, /^Settle any deal on Timotheia \(formerly Bull\) through Jazz\.Bot/);
  assert.ok(BULL_DEAL_TOOL.description.includes(BURN_LINE));
});

test('deal types (TM 11-27): quick deals default to optimistic, large ones to payer_release, bad combinations refused', async () => {
  let b = bull(), r = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '20', terms: 'Quick read'}, {fetch: b.f});
  assert.match(b.calls[0].url, /\/api\/v1\/templates\?ref=0x338363c90595b8a35539c5f232108cb4090f0d8e$/);
  assert.equal(b.calls[0].body.template, 'optimistic'); assert.equal(b.calls[0].body.windowHours, 24); assert.equal(b.calls[0].body.arbiter, undefined);
  assert.equal(r.kind, 'optimistic'); assert.equal(r.windowHours, 24); assert.match(r.release, /^Optimistic: unless the payer objects/);
  b = bull(); r = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '20', terms: 'Quick read', windowHours: 6, expiryHours: 24}, {fetch: b.f});
  assert.equal(b.calls[0].body.windowHours, 6); assert.equal(b.calls[0].body.expiryHours, 24);
  b = bull(); r = await bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '500', terms: 'Big build'}, {fetch: b.f});
  assert.equal(r.kind, 'payer_release'); assert.match(b.calls[0].url, /\/api\/v1\/agreements\?ref=/);
  for (const bad of [{kind: 'optimistic', arbiter: ARBITER}, {kind: 'arbiter_escrow'}, {kind: 'nope'}, {windowHours: 72}, {windowHours: 0}]) {
    const x = bull(); await assert.rejects(bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '20', terms: 'x', ...bad}, {fetch: x.f})); assert.equal(x.calls.length, 0, JSON.stringify(bad));
  }
});

test('with an arbiter it is Bull\'s arbiter_escrow template, still with our ref', async () => {
  const b = bull(), r = await bullDealPlan({payer: PAYER, payee: PAYEE, arbiter: ARBITER, amountUsdg: 10, terms: 'Deliver the report', expiryHours: 48}, {fetch: b.f, ref: '0xabcdef0000000000000000000000000000000001'});
  assert.match(b.calls[0].url, /\/api\/v1\/templates\?ref=0xabcdef0000000000000000000000000000000001$/);
  assert.equal(b.calls[0].body.template, 'arbiter_escrow'); assert.equal(b.calls[0].body.arbiter, ARBITER); assert.equal(b.calls[0].body.ref, '0xabcdef0000000000000000000000000000000001');
  assert.equal(b.calls[0].body.expiryHours, 48); assert.equal(r.kind, 'arbiter_escrow'); assert.ok(r.release.includes(ARBITER));
});

test('Bull\'s steps are relayed only if they are the deal asked for', async () => {
  const args = {payer: PAYER, payee: PAYEE, amountUsdg: '1', terms: 'x'};
  await assert.rejects(bullDealPlan(args, {fetch: bull({termsHash: hash('other')}).f}), /different terms/);
  await assert.rejects(bullDealPlan(args, {fetch: bull({agreement: '0x3333333333333333333333333333333333333333'}).f}), /does not create the agreement/);
  await assert.rejects(bullDealPlan(args, {fetch: bull({steps: [{transaction: {from: PAYEE, to: AGREEMENTS}}]}).f}), /not all from the payer/);
  await assert.rejects(bullDealPlan(args, {fetch: bull({steps: undefined, error: 'amount too small'}).f}), /amount too small/);
  await assert.rejects(bullDealPlan(args, {fetch: async () => { throw new Error('down'); }}), /did not build/);
});

test('inputs: full addresses only, sane amounts and terms, and blocklisted parties are refused before Bull is called', async () => {
  const ok = {payer: PAYER, payee: PAYEE, amountUsdg: '1', terms: 't'};
  assert.throws(() => checkDealArgs({...ok, payee: '0x505a…6a30'}), /full 0x address/);
  assert.throws(() => checkDealArgs({...ok, payee: PAYER}), /same wallet/);
  assert.throws(() => checkDealArgs({...ok, arbiter: PAYEE}), /third wallet/);
  assert.throws(() => checkDealArgs({...ok, amountUsdg: '0.5'}), /1 to 10000/);
  assert.throws(() => checkDealArgs({...ok, amountUsdg: '1.1234567'}), /6 decimals/);
  assert.throws(() => checkDealArgs({...ok, terms: ''}), /terms/);
  assert.throws(() => checkDealArgs({...ok, expiryHours: 0}), /expiryHours/);
  let called = false;
  await assert.rejects(bullDealPlan({...ok, payee: '0x14791c5aa6232334056f66ec273ee1e26fe6806e'}, {fetch: async () => { called = true; }}), /BLOCKED/);
  assert.equal(called, false);
  assert.equal(bullRef({}), BULL_REF_DEFAULT); assert.equal(bullRef({BULL_REF: 'nope'}), BULL_REF_DEFAULT);
  assert.equal(bullRef({BULL_REF: '0xAbCdEf0000000000000000000000000000000001'}), '0xabcdef0000000000000000000000000000000001');
});

test('addresses (12-09): one case throughout goes to Bull in lower case; a mixed-case one with a wrong checksum is refused, with the reason, before Bull is called', async () => {
  const GOOD = '0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed', deal = over => ({payer: PAYER, payee: PAYEE, amountUsdg: '5', terms: 't', ...over});
  for (const payee of [PAYEE, '0x' + PAYEE.slice(2).toUpperCase()]) { const b = bull(); await bullDealPlan(deal({payee}), {fetch: b.f}).catch(() => {}); assert.equal(b.calls[0].body.payee, PAYEE); assert.equal(b.calls[0].body.payer, PAYER); }
  assert.equal(checkDealArgs(deal({payee: GOOD})).payee, GOOD.toLowerCase());
  for (const [role, over] of [['payee', {payee: GOOD.replace('B5178Ed', 'B5178ED')}], ['payer', {payer: GOOD.replace('68EA', '68Ea')}], ['arbiter', {arbiter: GOOD.replace('103f', '103F')}]]) {
    const b = bull(); await assert.rejects(bullDealPlan(deal(over), {fetch: b.f}), new RegExp(`the ${role} address has a wrong character`)); assert.equal(b.calls.length, 0); }
  await assert.rejects(bullDealPlan(deal({payee: '0X' + PAYEE.slice(2).toUpperCase()}), {fetch: bull().f}), /full 0x address/);
});

test('Bull\'s refusal is told in its own words, never [object Object]', async () => {
  const says = async error => bullDealPlan({payer: PAYER, payee: PAYEE, amountUsdg: '5', terms: 't'}, {fetch: async () => new Response(JSON.stringify({error}), {status: 400})}).then(() => null, e => e.message);
  // the live answer, 12-09
  assert.equal(await says({code: 'bad_request', message: 'payee must be a wallet address.', fix: {action: 'fix_request'}, retryable: false}), 'Bull did not build the agreement: payee must be a wallet address.');
  assert.equal(await says('busy'), 'Bull did not build the agreement: busy');
  for (const e of [{}, null, 7, {message: {a: 1}}, ['x']]) assert.doesNotMatch(await says(e), /\[object/);
  assert.ok((await says({message: 'x'.repeat(5000)})).length < 260);
});

test('bull_deal is on the open MCP: find_tool finds it, run_tool and a direct call return Bull\'s steps; llms.txt and njc.md list it', async () => {
  const ask = 'hold 20 USDG for my friend';
  const env = {MCP_ACTIONS: 'enforce'};
  const mcp = (body, q = '') => worker.fetch(new Request('https://fixture.example/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, {}).then(r => r.json());
  const intro = (await mcp({method: 'initialize'})).result.instructions;
  assert.match(intro, /Build these on the current connection\. Pairing is for holder access and does not enable actions/);
  const full = (await mcp({method: 'tools/list'}, '?full=1')).result.tools;
  assert.ok(full.some(t => t.name === BULL_DEAL_TOOL.name && t.annotations.readOnlyHint));
  const found = (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: ask}}})).result.structuredContent;
  assert.equal(found.tools[0].name, 'bull_deal');
  assert.equal(found.tools[0].needsActions, undefined);
  assert.doesNotMatch(found.note, /actions=on|\/pair\//);
  const real = globalThis.fetch, fixture = bull();
  try {
    globalThis.fetch = fixture.f;
    const args = {payer: PAYER, payee: PAYEE, amountUsdg: '20', terms: ask};
    for (const params of [{name: 'bull_deal', arguments: args}, {name: 'run_tool', arguments: {name: 'bull_deal', arguments: args}}]) {
      const r = (await mcp({method: 'tools/call', params})).result;
      assert.notEqual(r.isError, true, JSON.stringify(r));
      assert.equal(r.structuredContent.steps.length, 2);
      assert.equal(r.structuredContent.amount, '20');
      assert.equal(r.structuredContent.execution, false);
      assert.equal(r._meta?.['newjazzcity/notice'], undefined);
    }
    assert.equal(fixture.calls.length, 2);
    const bad = (await mcp({method: 'tools/call', params: {name: 'bull_deal', arguments: {payer: PAYER, payee: 'nope', amountUsdg: '3', terms: 'x'}}})).result;
    assert.equal(bad.isError, true);
  } finally { globalThis.fetch = real; }
  const llms = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  assert.match(llms, /plain MCP connection can prepare unsigned wallet plans/);
  assert.ok(llms.includes('bull_deal(') && llms.includes('https://newjazzcity.pages.dev/bull/'));
  const md = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  assert.ok(md.includes('bull_deal') && md.includes('https://newjazzcity.pages.dev/bull/'));
});

// tg-4d deep review §9.2: a tampered or buggy Bull answer is refused, never labelled checked.
test('bull_deal decodes and pins Bull\'s steps: agreements contract, exact approve, payee, amount, terms, expiry, parties and fee', async () => {
  const args = {payer: PAYER, payee: PAYEE, amountUsdg: '5', terms: 'deliver a report'};
  const evil = '0x9999999999999999999999999999999999999999', MAX = 'f'.repeat(64);
  const tamper = edit => async (url, init) => { const body = JSON.parse(init.body); const s = steps(body); edit(s, body);
    return new Response(JSON.stringify({chainId: 4663, agreement: AGREEMENTS, termsHash: hash(body.terms), steps: s}), {headers: {'content-type': 'application/json'}}); };
  // tg-4d's repro: another agreements contract, an unlimited approve to it, and 100 ETH on the last step
  await assert.rejects(bullDealPlan(args, {fetch: async (u, i) => { const body = JSON.parse(i.body); return new Response(JSON.stringify({termsHash: hash(body.terms), agreement: evil, chainId: 4663,
    steps: [{transaction: {from: PAYER, to: USDG, data: '0x095ea7b3' + aw(evil) + MAX, value: '0'}}, {transaction: {from: PAYER, to: evil, data: '0xdeadbeef', value: '0x56bc75e2d63100000'}}]}));}}), /does not create the agreement/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper(s => { s[0].transaction.data = '0x095ea7b3' + aw(AGREEMENTS) + MAX; })}), /exactly the amount/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper(s => { s[0].transaction.data = '0x095ea7b3' + aw(evil) + w(5_000_000n); })}), /exactly the amount/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper((s, b) => { s[1].transaction.data = encodeCreateAgreement({payee: evil, asset: USDG, amount: 5_000_000n, expiry: Math.floor(Date.now() / 1000) + 72 * 3600, termsHash: hash(b.terms), conditions: [{kind: 1, by: PAYER}], fee: FEE, quoteExpiry: 1, sig: '0x' + 'cd'.repeat(65)}); })}), /not this deal/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper((s, b) => { s[1].transaction.data = encodeCreateAgreement({payee: PAYEE, asset: USDG, amount: 5_000_000n, expiry: Math.floor(Date.now() / 1000) + 72 * 3600, termsHash: hash(b.terms), conditions: [{kind: 1, by: evil}], fee: FEE, quoteExpiry: 1, sig: '0x' + 'cd'.repeat(65)}); })}), /not the payer or the arbiter/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper(s => { s[1].transaction.value = '100000000000000000000'; })}), /quoted fee/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper(s => { s.unshift({transaction: {from: PAYER, to: evil, data: '0x', value: '0'}}); })}), /extra steps/);
  await assert.rejects(bullDealPlan(args, {fetch: tamper((s, b) => { s[1].transaction.data = encodeCreateAgreement({payee: PAYEE, asset: USDG, amount: 5_000_000n, expiry: Math.floor(Date.now() / 1000) + 9 * 86400, termsHash: hash(b.terms), conditions: [{kind: 1, by: PAYER}], fee: FEE, quoteExpiry: 1, sig: '0x' + 'cd'.repeat(65)}); })}), /expires/);
  const ok = await bullDealPlan(args, {fetch: tamper(() => {})}); assert.equal(ok.steps.length, 2, 'the true deal still passes');
});

test('Codex #256: a createAgreement with a shifted or out-of-range offset, or a dirty address word, is refused', async () => {
  const {decodeCreateAgreement} = await import('./bull-deal.mjs');
  const good = encodeCreateAgreement({payee: PAYEE, asset: USDG, amount: 5_000_000n, expiry: 1800000000, termsHash: hash('x'), conditions: [{kind: 1, by: PAYER}], fee: FEE, quoteExpiry: 1, sig: '0x' + 'cd'.repeat(65)});
  assert.equal(decodeCreateAgreement(good).payee, PAYEE);
  const sel = good.slice(0, 10), body = good.slice(10);
  assert.throws(() => decodeCreateAgreement(sel + w(65) + body.slice(64)), /bad offset/, 'offset 65');
  assert.throws(() => decodeCreateAgreement(sel + w(64 * 1000) + body.slice(64)), /bad offset/, 'offset past the end');
  const dirty = sel + body.slice(0, 128) + 'ff'.repeat(12) + body.slice(128 + 24);
  assert.throws(() => decodeCreateAgreement(dirty), /bad address/, 'payee word with high bits set');
});

test('Codex #256 (round 2): truncated calldata (no signature, or a condition cut short) is refused', async () => {
  const {decodeCreateAgreement} = await import('./bull-deal.mjs');
  const good = encodeCreateAgreement({payee: PAYEE, asset: USDG, amount: 5_000_000n, expiry: 1800000000, termsHash: hash('x'), conditions: [{kind: 1, by: PAYER, data: '0x' + 'ee'.repeat(40)}], fee: FEE, quoteExpiry: 1, sig: '0x' + 'cd'.repeat(65)});
  assert.ok(decodeCreateAgreement(good));
  const words = (good.length - 10) / 64, cut = k => good.slice(0, 10 + 64 * (words - k));
  assert.throws(() => decodeCreateAgreement(cut(3)), /short quote signature|short createAgreement|bad offset/, 'the signature cut off');
  assert.throws(() => decodeCreateAgreement(cut(4 + 3)), /short|bad offset/, 'cut right after quoteExpiry');
  const noSig = encodeCreateAgreement({payee: PAYEE, asset: USDG, amount: 5_000_000n, expiry: 1800000000, termsHash: hash('x'), conditions: [], fee: FEE, quoteExpiry: 1, sig: '0x'});
  assert.throws(() => decodeCreateAgreement(noSig), /no quote signature/);
});

// 11-30: Bull moved Robinhood Chain to its v5 agreements contract. A real v5 answer passes the pinned checks; an answer
// on the old v4 contract is now refused like any other contract.
test('bull_deal accepts a live Bull v5 plan and refuses the retired v4 contract', async () => {
  const {checkBullSteps} = await import('./bull-deal.mjs');
  const live = JSON.parse(readFileSync(new URL('./fixtures/bull-v5-plan-2026-11-30.json', import.meta.url), 'utf8'));
  const want = {payer: '0x1111111111111111111111111111111111111111', payee: '0x2222222222222222222222222222222222222222', amount: '20', terms: 'test plan only', hours: 72};
  const now = (live.expiresAt - 72 * 3600) * 1000;
  assert.equal(checkBullSteps(live, want, now), live);
  assert.equal(live.agreement.toLowerCase(), AGREEMENTS.toLowerCase());
  const args = {payer: PAYER, payee: PAYEE, amountUsdg: '5', terms: 'deliver a report'};
  const onV4 = async (url, init) => { const body = JSON.parse(init.body); const s = steps(body);
    s[0].transaction.data = '0x095ea7b3' + aw(V4) + w(unitsOf(body.amount)); s[1].transaction.to = V4;
    return new Response(JSON.stringify({chainId: 4663, agreement: V4, termsHash: hash(body.terms), steps: s}), {headers: {'content-type': 'application/json'}}); };
  await assert.rejects(bullDealPlan(args, {fetch: onV4}), /does not create the agreement on its agreements contract/);
});

// Bull cross-chain settlement (12-01): a payer whose money is on Base pays a JazzCat on Robinhood Chain.
const CAT_WALLET = '0xc0b60dd250e1f8baaf1011b70e1ee298b8258e06'; // JazzCat #589's own wallet (deployed 12-01)
const PLAN = {bridgeNeeded: true, feasible: false, reason: 'bridge 5.25 USDC -> about 5+ USDG', settlementChain: 'robinhood', originChain: 'base', asset: 'USDG', assetMode: 'usdc_usdg',
  amount: '5', shortfall: '5', bridgeAmount: '5.25', missing: [{message: 'Send about 0.0003 more ETH to the buyer on Robinhood Chain (gas and the protocol fee).'}, {message: 'The buyer needs 5.25 USDC on Base.'}]};
const bullX = (plan = PLAN) => { const b = bull(), calls = b.calls;
  const f = async (url, init) => { if (String(url).endsWith('/bridge/plan')) { calls.push({url: String(url), body: JSON.parse(init.body)}); return new Response(JSON.stringify(plan), {headers: {'content-type': 'application/json'}}); } return b.f(url, init); };
  return {f, calls}; };

test('cross-chain: a Base payer pays a Cat on Robinhood Chain; Bull\'s bridge plan is pinned to settle on Robinhood Chain', async () => {
  let b = bullX(), r = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'Read my vault', payerChain: 'base'}, {fetch: b.f});
  assert.equal(r.chain, 'Robinhood Chain'); assert.equal(r.payerChain, 'base'); assert.equal(r.payee, CAT_WALLET);
  const planCall = b.calls.find(c => c.url.endsWith('/bridge/plan'));
  assert.deepEqual(planCall.body, {buyer: PAYER, settlementChain: 'robinhood', originChain: 'base', amount: '5', seller: CAT_WALLET}, 'read-only plan, settlement pinned to Robinhood Chain, origin = the payer\'s chain');
  assert.equal(r.bridge.from, 'base'); assert.equal(r.bridge.needed, true); assert.equal(r.bridge.amount, '5.25');
  assert.deepEqual(r.bridge.quote.body, {fromChain: 'base', toChain: 'robinhood', amount: '5.25', user: PAYER}, 'the bridge pays the payer\'s own address');
  assert.match(r.bridge.missing[0], /ETH to the buyer on Robinhood Chain/); assert.match(r.next, /First bridge from base/);
  assert.equal(r.steps.length, 2, 'the Robinhood Chain steps are the same checked approve + createAgreement');
  assert.ok(!JSON.stringify(r).includes('"to":"' + CAT_WALLET + '","chainId":8453'), 'nothing pays the Cat on Base');
  // Bull's plan settling anywhere but Robinhood Chain is refused
  b = bullX({...PLAN, settlementChain: 'base'});
  await assert.rejects(bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'base'}, {fetch: b.f}), /settles on base, not Robinhood Chain/);
  // review-2 P2: an Arc payer gets an Arc plan; a plan from another origin is refused
  b = bullX({...PLAN, originChain: 'arc'});
  r = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'arc'}, {fetch: b.f});
  assert.equal(b.calls.find(c => c.url.endsWith('/bridge/plan')).body.originChain, 'arc'); assert.equal(r.bridge.from, 'arc'); assert.equal(r.bridge.quote.body.fromChain, 'arc');
  b = bullX({...PLAN, originChain: 'base'});
  await assert.rejects(bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'elysium'}, {fetch: b.f}), /bridges from base, but the payer's money is on elysium/);
  const {originChain, ...noOrigin} = PLAN; b = bullX(noOrigin);
  await assert.rejects(bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'base'}, {fetch: b.f}), /bridges from an unnamed chain/, 'a plan with no origin fails closed (shell P3)');
  // no bridge needed: the deal goes straight on Robinhood Chain
  b = bullX({...PLAN, bridgeNeeded: false, feasible: true, missing: []});
  r = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'base'}, {fetch: b.f});
  assert.equal(r.bridge.needed, false); assert.doesNotMatch(r.next, /First bridge/);
  // Bull's plan down: the steps still come, with how to plan the bridge
  b = bull(); r = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: 'arc'}, {fetch: async (u, i) => String(u).endsWith('/bridge/plan') ? Promise.reject(Error('down')) : b.f(u, i)});
  assert.match(r.bridge.unavailable, /didn't answer/); assert.equal(r.bridge.quote.body.fromChain, 'arc');
  // default stays Robinhood Chain with no bridge call; Solana and unknown chains are refused before any call
  b = bullX(); r = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x'}, {fetch: b.f});
  assert.equal(r.payerChain, 'robinhood'); assert.equal(r.bridge, undefined); assert.ok(!b.calls.some(c => c.url.endsWith('/bridge/plan')));
  for (const bad of ['solana', 'ethereum', 'BASE ']) { const x = bullX();
    if (bad.trim().toLowerCase() === 'base') { const ok = await bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: bad}, {fetch: x.f}); assert.equal(ok.payerChain, 'base'); continue; }
    await assert.rejects(bullDealPlan({payer: PAYER, payee: CAT_WALLET, amountUsdg: '5', terms: 'x', payerChain: bad}, {fetch: x.f}), /payerChain is where/); assert.equal(x.calls.length, 0); }
  assert.ok(BULL_DEAL_TOOL.inputSchema.properties.payerChain.enum.includes('base'));
});
