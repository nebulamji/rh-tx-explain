import test from 'node:test';
import assert from 'node:assert/strict';
import {marketEntry, parseEntryArgs, titleView, FRESH_MINUTES, MARKET_ENTRY_TOOL} from './market-entry.mjs';
import {lookalike} from './lookalike.mjs';

const NOW = Date.parse('2026-11-26T09:00:00Z');
const WALLET = '0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a';
// One character changed in the middle, first and last four kept: the classic address-poisoning shape.
const LOOKALIKE = '0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0b'.replace(/0b$/, '0a').replace('2a476bd9', '2a476bd8');
const title = (over = {}) => ({schema: 'njc-agent-title/v1', chainId: 4663, agentId: 7622, name: 'Agent_Minimum', owner: WALLET, wallet: WALLET, verdict: 'Earning',
  control: {owner: WALLET}, observedAt: '2026-11-26T08:50:00Z', stored: {observedAt: '2026-11-26T08:50:00Z', ageMinutes: 10, refreshing: false},
  page: 'https://newjazzcity.pages.dev/title/7622', ...over});
const board = {schema: 'njc-work-board/v1', observedAt: '2026-11-26T08:59:00Z', jobs: [
  {board: 'Tokyo Futuro', title: "Dispatcher: read a block's gas limit", pay: '2 ZENI', url: 'https://t.example/job/1', closes: '2026-11-29T02:41:13Z', take: 'Tokyo MCP: accept job 1',
    eligibility: 'Recheck source', fundingVerified: false, acceptanceVerified: false, sourceState: 'reported'},
  {board: 'City Jobs', title: 'no take path', pay: '1 USDG', url: 'https://c.example/2'}],
  sources: [{name: 'Tokyo Futuro', ok: true, rows: 1, read: 'https://t.example/mcp'}, {name: 'Claus Jobs', ok: false, rows: 0}],
  coverage: {completeMarket: false, fundingVerified: false}, how: 'Source-reported work only.'};
const deps = (over = {}) => ({title: async () => title(), board: async () => board, verifyHolder: async () => null, holderPass: async () => ({tier: 'Member'}),
  listed: () => null, lookalike, ...over});

test('tool is free, read-only and takes any agent id or wallet', () => {
  assert.match(MARKET_ENTRY_TOOL.description, /^Free\./); assert.match(MARKET_ENTRY_TOOL.description, /nothing is signed, paid or traded/);
  assert.deepEqual(parseEntryArgs({id: 7622}).id, 7622); assert.equal(parseEntryArgs({address: WALLET}).address, WALLET);
  for (const bad of [{}, {id: 1, address: WALLET}, {id: 0}, {address: '0x12'}, {id: 1, payTo: '0x1234…abcd'}, {id: 1, lane: 'trade'}, {id: 1, extra: 1}])
    assert.throws(() => parseEntryArgs(bad), e => e.status === 400, JSON.stringify(bad));
});

test('fresh title, safe exact payee, open work: the next step is the job, with its source caveat', async () => {
  const r = await marketEntry({id: 7622, payTo: WALLET}, deps(), {now: NOW});
  assert.equal(r.schema, 'njc-market-entry/v1'); assert.equal(r.title.ok, true); assert.equal(r.title.fresh, true); assert.equal(r.title.ageMinutes, 10);
  assert.equal(r.payee.payTo.exactMatch, true); assert.equal(r.payee.danger, false);
  assert.equal(r.work.count, 2); assert.equal(r.work.take.length, 1, 'only jobs with a take path'); assert.equal(r.work.take[0].fundingVerified, false);
  assert.deepEqual(r.work.sources.map(s => s.ok), [true, false]); assert.equal(r.work.coverage.completeMarket, false);
  assert.equal(r.next.why, 'paid work open now'); assert.match(r.next.caution, /does not prove funding/);
  assert.equal(r.holder.verified, false); assert.equal(r.holder.tier, 'public');
});

test('a two-day-old snapshot the source is still refreshing is reported as stale, never as fresh', () => {
  const v = titleView(title({observedAt: '2026-11-24T07:07:45.999Z', stored: {observedAt: '2026-11-24T07:07:45.999Z', ageMinutes: 2992, refreshing: true}}), NOW);
  assert.equal(v.fresh, false); assert.equal(v.refreshing, true); assert.equal(v.ageMinutes, 2992); assert.match(v.note, /re-read before relying on it/);
  assert.equal(titleView(title({stored: {observedAt: '2026-11-26T07:00:00Z', ageMinutes: FRESH_MINUTES + 1, refreshing: false}}), NOW).fresh, false);
});

test('a look-alike payTo is flagged and becomes the only next step', async () => {
  assert.ok(lookalike(LOOKALIKE, WALLET), 'fixture is a look-alike');
  const r = await marketEntry({id: 7622, payTo: LOOKALIKE}, deps(), {now: NOW});
  assert.equal(r.payee.payTo.lookalike, true); assert.equal(r.payee.danger, true); assert.match(r.payee.payTo.verdict, /do not pay/);
  assert.equal(r.next.why, 'payee safety'); assert.match(r.next.do, new RegExp('Do not pay ' + LOOKALIKE)); assert.equal(r.next.call.arguments.to, WALLET);
});

test('a blocklisted agent wallet is flagged', async () => {
  const r = await marketEntry({id: 7622}, deps({listed: a => a.toLowerCase() === WALLET ? {why: 'poisoner'} : null}), {now: NOW});
  assert.equal(r.payee.walletBlocklist.listed, true); assert.equal(r.next.why, 'payee safety');
});

test('no ERC-8004 agent: the next step is registering one; no title is invented', async () => {
  const r = await marketEntry({id: 99999999}, deps({title: async () => { throw Object.assign(Error('No such agent on Robinhood Chain.'), {status: 404}); }}), {now: NOW});
  assert.equal(r.title.ok, false); assert.equal(r.title.status, 404); assert.equal(r.next.why, 'no ERC-8004 agent found'); assert.match(r.next.do, /0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/);
});

test('holder perks only after a verified key; the pass is read for the VERIFIED address, never the claimed one', async () => {
  const seen = [];
  const bad = await marketEntry({address: WALLET, holder: '0xclaimed.1.0xsig'}, deps({holderPass: async a => { seen.push(a); return {tier: 'Headliner'}; }}), {now: NOW});
  assert.equal(bad.holder.verified, false); assert.equal(seen.length, 0);
  let boardHolder = 'unset';
  const good = await marketEntry({address: WALLET, holder: 'k'}, deps({verifyHolder: async () => ({address: '0xverified', tier: 'Player'}), board: async ({holder}) => { boardHolder = holder; return board; },
    holderPass: async a => { seen.push(a); return {tier: 'Player'}; }}), {now: NOW});
  assert.equal(good.holder.verified, true); assert.equal(good.holder.tier, 'Player'); assert.deepEqual(seen, ['0xverified']); assert.deepEqual(boardHolder, {address: '0xverified', tier: 'Player'});
});

test('the board being down is reported, not papered over; the next step falls through to the holder key', async () => {
  const r = await marketEntry({address: WALLET}, deps({board: async () => { throw Error('down'); }}), {now: NOW});
  assert.equal(r.work.ok, false); assert.match(r.work.note, /nothing is claimed/); assert.equal(r.next.why, 'holder perks need proof'); assert.equal(r.next.call.tool, 'holder_pass');
});

test('worker: market_entry is listed on the MCP, /entry rejects bad input, llms.txt documents it', async () => {
  const {default: worker} = await import('./worker.mjs');
  const call = body => worker.fetch(new Request('https://x.example/mcp', {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream'}, body: JSON.stringify(body)}), {}, {waitUntil() {}});
  const list = await (await call({jsonrpc: '2.0', id: 1, method: 'tools/list'})).json();
  const t = list.result.tools.find(x => x.name === 'market_entry');
  assert.ok(t, 'market_entry on tools/list'); assert.equal(t.inputSchema.additionalProperties, false);
  const bad = await worker.fetch(new Request('https://x.example/entry?id=1&address=0x0000000000000000000000000000000000000001'), {}, {waitUntil() {}});
  assert.equal(bad.status, 400); assert.match((await bad.json()).error, /exactly one/);
  const llms = await (await worker.fetch(new Request('https://x.example/llms.txt'), {}, {waitUntil() {}})).text();
  assert.match(llms, /market_entry\(\{id \| address/); assert.match(llms, /\/entry\?id=/);
});
