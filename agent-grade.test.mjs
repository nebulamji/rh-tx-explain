// "Does this agent pass?" for agents (box-catpage 12-09): the free tool and the paid list. Nothing that couldn't be read may ever
// come back as a pass. No network. Run: node --test agent-grade.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import {AGENT_GRADE_TOOL, agentGrade, gradesOf, idsOf, GRADES_MAX} from './agent-grade.mjs';
import {paidGrades} from './worker.mjs';

const G = (id, o = {}) => ({schema: 'njc-grade/v1', agentId: id, grade: 'pass', word: 'Passes', why: 'x', checks: [], stale: false, readAt: '2026-12-10T00:00:00Z', links: {page: 'https://newjazzcity.pages.dev/app/?grade=' + id}, ...o});
const site = (answer, asked = []) => async (url, init) => { asked.push(url); assert.equal(init.redirect, 'manual'); const x = await answer(url); return x instanceof Response ? x : Response.json(x ?? {error: 'There is no agent.'}, {status: x ? 200 : 404}); };
const idIn = url => Number(url.match(/(\d+)\.json$/)[1]);

test('one agent, by its number or its Cat\'s', async () => {
  const asked = []; assert.equal((await agentGrade({id: 26026}, {fetcher: site(u => G(idIn(u)), asked)})).grade, 'pass'); assert.equal((await agentGrade({id: '26026'}, {fetcher: site(u => G(idIn(u)), asked)})).agentId, 26026); assert.equal((await agentGrade({cat: 585}, {fetcher: site(() => G(26915, {jazzCat: 585, grade: 'check'}), asked)})).grade, 'check');
  assert.deepEqual(asked, ['https://newjazzcity.pages.dev/grade/26026.json', 'https://newjazzcity.pages.dev/grade/26026.json', 'https://newjazzcity.pages.dev/grade/cat/585.json']);
  for (const a of [null, {}, [], 'x', {id: 0}, {id: -1}, {id: 1.5}, {id: 'x'}, {id: '1/../2'}, {id: 1e12}, {cat: 0}, {cat: 5679}, {id: 1, cat: 1}, {address: '0x'}]) await assert.rejects(agentGrade(a, {fetcher: () => assert.fail('nothing is read')}), e => e.status === 400, JSON.stringify(a));
  assert.deepEqual(Object.keys(AGENT_GRADE_TOOL.inputSchema.properties), ['id', 'cat']);
});
test('anything that isn\'t this agent\'s grade is an error, never a pass', async () => {
  for (const x of [{}, G(1), G(26026, {grade: 'PASS'}), G(26026, {grade: null}), G(26026, {schema: 'x'}), G(26026, {stale: null}), G(26026, {readAt: 'x'}), new Response('busy', {status: 503}), new Response('<html>', {status: 200}), new Response(null, {status: 302}), Response.json(G(26026), {status: 500})]) await assert.rejects(agentGrade({id: 26026}, {fetcher: site(() => x instanceof Response ? x.clone() : x)}), e => !e.status && /not a pass/.test(e.message));
  await assert.rejects(agentGrade({cat: 585}, {fetcher: site(() => G(26026, {jazzCat: 1}))}), /not a pass/); await assert.rejects(agentGrade({id: 7}, {fetcher: site(() => null)}), e => e.status === 404); await assert.rejects(agentGrade({id: 7}, {fetcher: async () => { throw Error('down'); }}));
});
test('a list: 1 to 25 different agents, each its own answer; none read, it throws', async () => {
  assert.deepEqual(idsOf('26026, 26466,26026'), [26026, 26466]); for (const bad of ['', null, 'x', '0', '1,x', '-1', '1.5', '1;2', Array.from({length: GRADES_MAX + 1}, (_, i) => i + 1).join(','), '1,'.repeat(500)]) assert.equal(idsOf(bad), bad === '1,'.repeat(500) ? null : null, String(bad).slice(0, 20)); assert.equal(idsOf(Array.from({length: GRADES_MAX}, (_, i) => i + 1).join(',')).length, GRADES_MAX);
  let now = 0, most = 0; const r = await gradesOf([1, 2, 3, 4, 5, 6, 7, 8], {fetcher: site(async u => { most = Math.max(most, ++now); await new Promise(s => setTimeout(s, 5)); now--; const n = idIn(u); return n === 2 ? null : n === 3 ? new Response('busy', {status: 503}) : G(n, {grade: n === 4 ? 'fail' : n === 5 ? 'check' : 'pass'}); })});
  assert.deepEqual(r.grades.map(x => [x.agentId, x.grade]), [[1, 'pass'], [2, null], [3, null], [4, 'fail'], [5, 'check'], [6, 'pass'], [7, 'pass'], [8, 'pass']]); assert.deepEqual(r.counts, {pass: 4, check: 1, fail: 1}); assert.equal(r.unread, 1); assert.equal(r.unknown, 1); assert.ok(r.grades.every(x => !('unread' in x))); assert.equal(r.grades[1].error, 'no such agent'); assert.match(r.grades[2].error, /not a pass/); assert.ok(most <= 5);
  await assert.rejects(gradesOf([1, 2], {fetcher: site(() => null)}), /Nothing was charged/, 'no such agents: nothing to charge for');
  const some = ok => gradesOf([1, 2, 3, 4], {fetcher: site(u => idIn(u) <= ok ? G(idIn(u)) : new Response('busy', {status: 503}))}); await assert.rejects(some(1), /Nothing was charged/); await assert.rejects(some(0), /Nothing was charged/); for (const k of [2, 3, 4]) assert.equal((await some(k)).unread, 4 - k);
});

// the paid call, with the facilitator and the chain stubbed
const A = '0x' + 'a1'.repeat(20), pay = btoa(JSON.stringify({x402Version: 1, scheme: 'exact', network: 'robinhood', payload: {signature: '0x' + '11'.repeat(65), authorization: {from: A, to: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', value: '50000', validAfter: '0', validBefore: '4000000000', nonce: '0x' + '22'.repeat(32)}}}));
async function buy({ids = '26026,26466', header = null, grades = async l => ({grades: l.map(n => ({agentId: n, grade: 'pass'}))}), valid = true, settles = true} = {}) {
  const calls = [], db = d1(new DatabaseSync(':memory:')), real = globalThis.fetch; globalThis.fetch = async (u, init) => { calls.push(String(u)); if (/\/verify$/.test(u)) return Response.json({isValid: valid, invalidReason: valid ? undefined : 'insufficient_funds'}); if (/\/settle$/.test(u)) return Response.json(settles ? {success: true, transaction: '0x' + '9'.repeat(64), payer: A} : {success: false, errorReason: 'insufficient_funds'}); throw Error('offline ' + u); };
  try { const url = new URL('https://x.test/x402/grades?ids=' + encodeURIComponent(ids)), r = await paidGrades(new Request(url, {headers: header ? {'x-payment': header} : {}}), url, {QDB: db}, {url: 'https://facilitator.test', code: async () => '0x', db, grades}); return {status: r.status, j: await r.json(), settled: calls.some(c => /\/settle$/.test(c)), calls}; } finally { globalThis.fetch = real; }
}
test('paid: a bad list is refused before any price; unpaid gets the price; paid gets the list, settled after it was read', async () => {
  const b = await buy({ids: 'x'}); assert.equal(b.status, 400); assert.deepEqual(b.calls, []); const o = await buy(); assert.equal(o.status, 402); const offers = [...(o.j.accepts || []), ...(o.j.acceptsRobinhood || [])]; assert.ok(offers.length && offers.every(a => a.maxAmountRequired === '50000'), JSON.stringify(o.j).slice(0, 300)); assert.ok(offers.some(a => a.payTo === '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'), 'to the City'); assert.ok(!o.settled);
  let read = null; const p = await buy({header: pay, grades: async l => { read = l; return {schema: 'njc-grades/v1', grades: []}; }}); assert.equal(p.status, 200, JSON.stringify(p.j)); assert.deepEqual(read, [26026, 26466]); assert.equal(p.j.payment.tx, '0x' + '9'.repeat(64)); assert.ok(p.settled);
});
test('paid: none could be read, or the payment isn\'t good: nothing is charged', async () => {
  const n = await buy({header: pay, grades: async () => { throw Error('Too few of those agents could be read just now. Nothing was charged.'); }}); assert.equal(n.status, 503); assert.equal(n.j.paid, false); assert.ok(!n.settled, 'never settled'); const v = await buy({header: pay, valid: false, grades: () => assert.fail('not read')}); assert.equal(v.status, 402); assert.ok(!v.settled); assert.equal((await buy({header: pay, settles: false})).status, 402);
});
test('listed once, found by its name, and said where an agent looks before paying', () => { const w = fs.readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'); assert.equal((w.match(/AGENT_TITLE_TOOL, AGENT_GRADE_TOOL, MARKET_ENTRY_TOOL/g) || []).length, 1); assert.match(w, /agent_grade\(\{id\}\) or \{cat\}/); assert.ok(AGENT_GRADE_TOOL.description.length < 700); assert.ok(!/partner|dollar/i.test(AGENT_GRADE_TOOL.description)); });

// the links handed out say jazz.bot (laptop 12-09 Phase 5 (1)); the read itself stays on newjazzcity.pages.dev
test('grades point people to jazz.bot', async () => {
  const W = await import('./agent-grade.mjs'); assert.equal(W.LINKS, 'https://jazz.bot');
  const src = (await import('node:fs')).readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /One agent is free: https:\/\/jazz\.bot\/grade\/26026\.json/); assert.match(src, /0\.05 USDG on Robinhood Chain, or 0\.05 USDC on Base or Solana, for the list/);
  assert.doesNotMatch(src, /newjazzcity\.pages\.dev\/(grade|docs\/grade)/);
});
