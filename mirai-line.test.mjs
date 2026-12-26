// mirai_line (MiraiFi DM 12-26): a wallet's MIRAI credit line on Robinhood Chain, read-only. Replays chain answers recorded
// live on 2026-12-26 (fixtures/mirai-line-20261226.json): an agent with a loan open, an agent with a free line, and a Cat
// with no line. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miraiLine, MIRAI, READ_FAILED, MIRAI_LINE_TOOL, logWindows} from './mirai-line.mjs';

const FX = JSON.parse(readFileSync(new URL('./fixtures/mirai-line-20261226.json', import.meta.url)));
const CAT1_WALLET = '0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e';
// A fake chain that answers only the calls recorded for a scenario; an unrecorded call fails the test.
function replay(name, {tamper} = {}) {
  const book = new Map(FX.scenarios[name].calls), seen = [];
  const answer = calls => calls.map(c => { const k = JSON.stringify(c); seen.push(c);
    if (!book.has(k)) throw Error('unrecorded call ' + k.slice(0, 160));
    return tamper ? tamper(c, book.get(k)) : book.get(k); });
  return {rpc: async calls => answer(calls), logs: async calls => answer(calls), seen, now: FX.scenarios[name].now,
    catWallet: async n => n === '1' ? CAT1_WALLET : null, catAgent: n => n === '1' ? 26026 : null};
}
const run = (name, opts = {}, args = FX.scenarios[name].args) => { const d = replay(name, opts); return [miraiLine(args, {...d, now: opts.now ?? d.now}), d]; };
const HOUSE_WORDS = /new jazz city|\bnjc\b|agents4663/i;

test('mirai_line: a wallet whose agent owes a loan reads its line, the loan due, and its record', async () => {
  const [p, d] = run('open-loan'); const r = await p;
  assert.equal(r.wallet, '0x864e18dfbb1480ede77578d9969f781cc22e0c79');
  assert.equal(r.source, 'MIRAI (MiraiFi), read live from Robinhood Chain');
  assert.deepEqual(r.contracts, {pool: MIRAI.pool, lens: MIRAI.lens});
  assert.equal(r.lines.length, 1);
  const l = r.lines[0];
  assert.equal(l.agent, 28694); assert.equal(l.role, 'owner');
  assert.equal(l.lineUsdg, 7); assert.equal(l.usedUsdg, 7); assert.equal(l.availableUsdg, 0);
  assert.deepEqual(l.nextDue, {loan: 30, amountUsdg: '7.002334', due: '2026-12-27T04:19:48.000Z', dueEt: 'Dec 26, 11:19 PM ET',
    graceEnds: '2026-12-30T04:19:48.000Z', graceEndsEt: 'Dec 29, 11:19 PM ET', state: 'due'}, 'principal 7 + fee 0.002334, due and grace from loans(30)');
  assert.equal(l.openLoans.length, 1);
  assert.deepEqual(l.standing, {repaidOnTime: 3, late: 0, defaulted: false, blocked: false, score: 8, scoreOutOf: 1000});
  assert.deepEqual(l.canBorrowNow, {answer: false, why: 'nothing on the line is free'});
  assert.equal(l.backedBy.sponsor, 28690);
  assert.equal(r.answer, 'Agent #28694: MIRAI line 7 USDG, 7 used, 0 free. Next due Dec 26, 11:19 PM ET: 7.002334 USDG (loan #30). 3 repaid on time, 0 late, no default. Can\'t borrow now: nothing on the line is free.');
  assert.match(r.terms, /^MIRAI loans: 5 to 500 USDG for 1 to 30 days, fee 1% per 30 days/);
  assert.doesNotMatch(JSON.stringify(r), HOUSE_WORDS);
  // Read-only: block height, eth_call and eth_getLogs, only on MIRAI's pool and lens, the registry (inside Multicall3).
  for (const [method, params] of d.seen) {
    assert.ok(['eth_blockNumber', 'eth_call', 'eth_getLogs'].includes(method), method);
    if (method === 'eth_call') assert.ok([MIRAI.pool, MIRAI.lens, MIRAI.multicall].includes(params[0].to), params[0].to);
    if (method === 'eth_getLogs') { assert.equal(params[0].address, MIRAI.pool);
      assert.ok(Number(BigInt(params[0].toBlock) - BigInt(params[0].fromBlock)) < 9_000_000, 'log windows of 9M blocks or less'); }
  }
});

test('mirai_line: the same loan reads overdue in its grace, then past grace, as the clock moves', async () => {
  const due = Date.parse('2026-12-27T04:19:48Z');
  const late = (await run('open-loan', {now: due + 3600_000})[0]).lines[0];
  assert.equal(late.nextDue.state, 'overdue, in grace');
  assert.match(late.says, /Overdue since Dec 26, 11:19 PM ET: 7\.002334 USDG \(loan #30\); grace ends Dec 29, 11:19 PM ET\./);
  const gone = (await run('open-loan', {now: due + 4 * 86400_000})[0]).lines[0];
  assert.equal(gone.nextDue.state, 'past grace: can be marked defaulted');
  assert.match(gone.says, /Past due and past grace since Dec 29, 11:19 PM ET: 7\.002334 USDG \(loan #30\) can be marked defaulted\./);
});

test('mirai_line: a free line says how much the agent can borrow now and who backs it', async () => {
  const r = await run('free-line')[0];
  const l = r.lines[0];
  assert.equal(l.agent, 26714); assert.equal(l.lineUsdg, 5); assert.equal(l.usedUsdg, 0); assert.equal(l.availableUsdg, 5);
  assert.equal(l.nextDue, null); assert.deepEqual(l.openLoans, []);
  assert.deepEqual(l.canBorrowNow, {answer: true, upToUsdg: '5'});
  assert.deepEqual(l.backedBy, {sponsor: 25748, says: 'MIRAI\'s treasury'});
  assert.equal(l.standing.repaidOnTime, 2);
  assert.equal(r.answer, 'Agent #26714: MIRAI line 5 USDG, 0 used, 5 free. Nothing due. 2 repaid on time, 0 late, no default. Can borrow up to 5 USDG now.');
});

test('mirai_line: a Cat with no line, and a wallet with no line, say so and give no line numbers', async () => {
  const r = await run('cat-no-line')[0];
  assert.equal(r.cat, 'JazzCat #1'); assert.equal(r.wallet, CAT1_WALLET.toLowerCase());
  assert.equal(r.answer, 'No MIRAI credit line for JazzCat #1: its agent #26026 has none, and no other agent with a MIRAI line is owned by its wallet or names it as its agent wallet.');
  assert.equal(r.lines.length, 1); assert.equal(r.lines[0].hasLine, false); assert.equal(r.lines[0].role, 'the Cat\'s agent');
  assert.equal(r.lines[0].lineUsdg, undefined); assert.equal(r.lines[0].nextDue, null);
  // Any other wallet: the same chain answers (the owner check does not depend on the wallet asked about), no agent of its.
  const d = replay('cat-no-line');
  const w = await miraiLine({wallet: '0x' + '12'.repeat(20)}, {rpc: d.rpc, logs: d.logs, now: d.now});
  assert.deepEqual(w.lines, []);
  assert.equal(w.answer, 'No MIRAI credit line for this wallet: none of the 18 agents MIRAI has given a line is owned by it or names it as its agent wallet.');
  assert.doesNotMatch(JSON.stringify(r) + JSON.stringify(w), HOUSE_WORDS);
});

test('mirai_line: any failed read answers plainly with no numbers, never a guess', async () => {
  const noNumbers = e => { assert.equal(e.message, READ_FAILED); assert.equal(e.code, 502); assert.doesNotMatch(e.message, /\d/); return true; };
  // the chain does not answer at all
  await assert.rejects(miraiLine({wallet: '0x864e18dfbb1480ede77578d9969f781cc22e0c79'}, {rpc: async () => { throw Error('RPC unavailable (HTTP 429)'); }}), noNumbers);
  // one log window errors (an error is never an empty log) while the others answer
  let k = 0;
  const one = (c, v) => c[0] === 'eth_getLogs' && k++ === 1 ? null : v;
  await assert.rejects(run('open-loan', {tamper: one})[0], e => noNumbers(e) && /log window/.test(e.why));
  // the Borrowed log comes back empty while the lens counts an open loan: the counts must agree
  const borrowed = (c, v) => c[0] === 'eth_getLogs' && c[1][0].topics.length === 3 ? [] : v;
  await assert.rejects(run('open-loan', {tamper: borrowed})[0], e => noNumbers(e) && /open loans/.test(e.why));
  // a credit report that does not decode
  const report = (c, v) => c[0] === 'eth_call' && c[1][0].to === MIRAI.lens ? '0x' : v;
  await assert.rejects(run('free-line', {tamper: report})[0], e => noNumbers(e) && /credit report/.test(e.why));
  // the Cat's wallet does not read
  await assert.rejects(miraiLine({cat: 7}, {rpc: async () => [], catWallet: async () => { throw Error('timeout'); }}), noNumbers);
});

test('mirai_line: inputs, the tool card, and the log windows', async () => {
  await assert.rejects(miraiLine({cat: 9999}, {rpc: async () => []}), /1 to 5678/);
  await assert.rejects(miraiLine({}, {rpc: async () => []}), /cat number or a wallet/);
  await assert.rejects(miraiLine({wallet: '0x123'}, {rpc: async () => []}), /cat number or a wallet/);
  assert.equal(MIRAI_LINE_TOOL.name, 'mirai_line');
  assert.deepEqual(Object.keys(MIRAI_LINE_TOOL.inputSchema.properties), ['cat', 'wallet']);
  assert.match(MIRAI_LINE_TOOL.description, /MIRAI \(MiraiFi\)/); assert.match(MIRAI_LINE_TOOL.description, /read live from Robinhood Chain/);
  assert.doesNotMatch(MIRAI_LINE_TOOL.title + MIRAI_LINE_TOOL.description, HOUSE_WORDS);
  const w = logWindows(MIRAI.fromBlock + 20_000_000);
  assert.deepEqual(w, [[MIRAI.fromBlock, MIRAI.fromBlock + 8_999_999], [MIRAI.fromBlock + 9_000_000, MIRAI.fromBlock + 17_999_999], [MIRAI.fromBlock + 18_000_000, MIRAI.fromBlock + 20_000_000]]);
});
