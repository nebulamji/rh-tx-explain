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
  assert.equal(r.next.why, 'source-reported work candidate'); assert.match(r.next.caution, /Funding and acceptance have not been verified/);
  assert.match(r.next.do, /Review/); assert.doesNotMatch(r.next.do, /^Take /);
  assert.equal(r.holder.verified, false); assert.equal(r.holder.tier, 'public');
});

test('a two-day-old snapshot the source is still refreshing is reported as stale, never as fresh', () => {
  const v = titleView(title({observedAt: '2026-11-24T07:07:45.999Z', stored: {observedAt: '2026-11-24T07:07:45.999Z', ageMinutes: 10, refreshing: true}}), NOW);
  assert.equal(v.fresh, false); assert.equal(v.refreshing, true); assert.equal(v.ageMinutes, 2992); assert.match(v.note, /re-read before relying on it/);
  assert.equal(titleView(title({stored: {observedAt: '2026-11-26T07:00:00Z', ageMinutes: 1, refreshing: false}}), NOW).fresh, false);
  assert.equal(titleView(title({stored: {observedAt: '2026-11-26T10:00:00Z', ageMinutes: 1, refreshing: false}}), NOW).fresh, false, 'future clock does not establish freshness');
});

test('stale title never recommends taking a job, even when the board has one', async () => {
  const r = await marketEntry({id: 7622}, deps({title: async () => title({stored: {observedAt: '2026-11-24T07:00:00Z', ageMinutes: 1, refreshing: false}})}), {now: NOW});
  assert.equal(r.title.fresh, false); assert.equal(r.next.why, 'title not fresh'); assert.equal(r.next.call.tool, 'market_entry');
});

test('a missing title cannot make a caller-supplied wallet an exact safe payee', async () => {
  const r = await marketEntry({address: WALLET, payTo: WALLET}, deps({title: async () => { throw Object.assign(Error('unavailable'), {status: 502}); }}), {now: NOW});
  assert.equal(r.title.ok, false); assert.equal(r.payee.wallet, null); assert.equal(r.payee.payTo.exactMatch, false);
  assert.equal(r.payee.status, 'unverified-payee'); assert.equal(r.next.why, 'payee safety');
});

test('a look-alike payTo is flagged and becomes the only next step', async () => {
  assert.ok(lookalike(LOOKALIKE, WALLET), 'fixture is a look-alike');
  const r = await marketEntry({id: 7622, payTo: LOOKALIKE}, deps(), {now: NOW});
  assert.equal(r.payee.payTo.lookalike, true); assert.equal(r.payee.danger, true); assert.match(r.payee.payTo.verdict, /do not pay/);
  assert.equal(r.next.why, 'payee safety'); assert.match(r.next.do, /Do not pay the proposed payee/); assert.equal(r.next.call.tool, 'agent_title');
  assert.equal(r.next.call.arguments.to, undefined, 'never prepares a payee from a suspicious address');
});

test('unrelated payTo blocks a job recommendation rather than saying no flags', async () => {
  const unrelated = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const r = await marketEntry({id: 7622, payTo: unrelated}, deps(), {now: NOW});
  assert.equal(r.payee.status, 'mismatched-payee'); assert.equal(r.payee.danger, true);
  assert.equal(r.next.why, 'payee safety'); assert.match(r.next.do, /differs from the agent wallet/);
  assert.equal(r.next.job, undefined);
});

test('an address lookup with no agents never certifies its own payee', async () => {
  const r = await marketEntry({address: WALLET, payTo: WALLET}, deps({title: async () => ({agents: [], stored: {observedAt: new Date(NOW).toISOString(), refreshing: false}})}), {now: NOW});
  assert.equal(r.payee.wallet, null); assert.equal(r.payee.payTo.exactMatch, false);
  assert.equal(r.payee.status, 'unverified-payee'); assert.equal(r.next.why, 'payee safety');
  const withoutPayTo = await marketEntry({address: WALLET}, deps({title: async () => ({agents: [], stored: {observedAt: new Date(NOW).toISOString(), refreshing: false}})}), {now: NOW});
  assert.equal(withoutPayTo.next.why, 'wallet index has no match'); assert.equal(withoutPayTo.next.job, undefined);
  assert.match(withoutPayTo.next.do, /agent ID if you know it/);
});

test('a stale matching payee is not a verified current match', async () => {
  const r = await marketEntry({id: 7622, payTo: WALLET}, deps({title: async () => title({stored: {observedAt: '2026-11-24T07:00:00Z', ageMinutes: 1, refreshing: false}})}), {now: NOW});
  assert.equal(r.payee.payTo.exactMatch, true); assert.equal(r.payee.status, 'stale-title-match');
  assert.equal(r.payee.danger, true); assert.equal(r.next.why, 'payee safety'); assert.match(r.next.do, /old title snapshot/);
});

test('a blocklisted agent wallet is flagged', async () => {
  const r = await marketEntry({id: 7622}, deps({listed: a => a.toLowerCase() === WALLET ? {why: 'poisoner'} : null}), {now: NOW});
  assert.equal(r.payee.walletBlocklist.listed, true); assert.equal(r.payee.status, 'blocked-agent-wallet'); assert.equal(r.next.why, 'payee safety');
  assert.match(r.next.do, /Do not pay/); assert.match(r.next.do, /wallet itself is on the City blocklist/);
  assert.equal(r.next.call.tool, 'agent_title'); assert.equal(r.next.call.arguments.to, undefined);
});

test('no ERC-8004 agent: the next step is checking the lookup; no title is invented', async () => {
  const r = await marketEntry({id: 99999999}, deps({title: async () => { throw Object.assign(Error('No such agent on Robinhood Chain.'), {status: 404}); }}), {now: NOW});
  assert.equal(r.title.ok, false); assert.equal(r.title.status, 404); assert.equal(r.next.why, 'no ERC-8004 agent found'); assert.match(r.next.do, /Check the agent ID or wallet address/);
});

test('holder perks only after a verified key; the pass is read for the VERIFIED address, never the claimed one', async () => {
  const seen = [];
  const bad = await marketEntry({address: WALLET, holder: '0xclaimed.1.0xsig'}, deps({holderPass: async a => { seen.push(a); return {tier: 'Headliner'}; }}), {now: NOW});
  assert.equal(bad.holder.verified, false); assert.equal(seen.length, 0);
  let boardHolder = 'unset';
  const good = await marketEntry({address: WALLET, holder: 'k'}, deps({verifyHolder: async () => ({address: '0xverified', tier: 'Player'}), board: async ({holder}) => { boardHolder = holder; return board; },
    holderPass: async a => { seen.push(a); return {tier: 'Player'}; }}), {now: NOW});
  assert.equal(good.holder.verified, true); assert.equal(good.holder.tier, 'Player'); assert.deepEqual(seen, ['0xverified']); assert.equal(boardHolder, undefined);
});

test('the board being down is reported, not papered over; the next step retries the board', async () => {
  const r = await marketEntry({address: WALLET}, deps({board: async () => { throw Error('down'); }}), {now: NOW});
  assert.equal(r.work.ok, false); assert.match(r.work.note, /nothing is claimed/); assert.equal(r.next.why, 'jobs board unavailable'); assert.equal(r.next.call.tool, 'jobs_board');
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

test('a stalled title or board returns the available reads and a safe next step', async () => {
  const stall = () => new Promise(() => {});
  const options = {now: NOW, readMs: 20, holderMs: 10};
  const noTitle = await marketEntry({agentId: '7622', payTo: WALLET}, deps({title: stall}), options);
  assert.equal(noTitle.title.status, 504);
  assert.equal(noTitle.work.ok, true);
  assert.equal(noTitle.payee.danger, true);
  assert.equal(noTitle.next.call.tool, 'agent_title');
  assert.match(noTitle.next.do, /Do not pay/);
  const noBoard = await marketEntry({id: 7622, holder: 'test'}, deps({board: stall, verifyHolder: stall}), options);
  assert.equal(noBoard.work.ok, false);
  assert.equal(noBoard.holder.verified, false);
  assert.equal(noBoard.holder.verificationTimedOut, true);
  assert.match(noBoard.holder.note, /same holder key/);
  assert.equal(noBoard.next.call.tool, 'jobs_board');
});

test('wallet-only results and incomplete titles give a usable next step', async () => {
  const fromWallet = await marketEntry({wallet: WALLET, lane: 'build'}, deps({title: async () => ({agents: [{agentId: 7622}]})}), {now: NOW});
  assert.deepEqual(fromWallet.next.call, {tool: 'market_entry', arguments: {id: 7622, lane: 'build'}});
  const incomplete = await marketEntry({id: 7622, payTo: WALLET}, deps({title: async () => title({partial: true})}), {now: NOW});
  assert.equal(incomplete.payee.status, 'stale-title-match');
  assert.match(incomplete.next.do, /Do not pay/);
  assert.deepEqual(incomplete.next.call, {tool: 'market_entry', arguments: {id: 7622, payTo: WALLET}});
});

test('an unread board has a retry and an observed empty board has a zero count', async () => {
  const failedSources = [{name: 'Tokyo Futuro', ok: false, error: 'Read timed out'}];
  const read = sources => marketEntry({id: 7622}, deps({board: async () => ({jobs: [], sources})}), {now: NOW});
  const failed = await read(failedSources);
  assert.equal(failed.work.ok, false);
  assert.equal(failed.work.sources[0].error, 'Read timed out');
  assert.equal(failed.next.call.tool, 'jobs_board');
  const empty = await read([{name: 'New Jazz City', ok: true, rows: 0}, ...failedSources]);
  assert.equal(empty.work.ok, true);
  assert.equal(empty.work.count, 0);
  assert.equal(empty.work.partial, true);
  assert.equal(empty.next.call.tool, 'jobs_board');
});

test('a confirmed identity with a pending full title has a longer-budget next call', async () => {
  const pending = {schema: 'njc-agent-title-pending/v1', agentId: 7622, partial: true};
  for (const payTo of [undefined, WALLET]) {
    const result = await marketEntry({id: 7622, payTo}, deps({title: async () => pending}), {now: NOW});
    assert.deepEqual(result.next.call, {tool: 'agent_title', arguments: {id: 7622}});
    assert.equal(result.title.fresh, false);
    if (payTo) assert.equal(result.payee.danger, true);
  }
});

test('the City perk proof and the Explorer read key go to their own verifiers',async()=>{
  const seen={};
  const deps={title:async()=>({}),listed:()=>null,lookalike:()=>null,
    verifyHolder:async key=>{seen.perks=key;return null;},
    board:async(_filters,key)=>{seen.board=key;return null;}};
  const result=await marketEntry({id:1,holder:'city-fixture',explorerKey:'explorer-fixture'},deps);
  assert.deepEqual(seen,{perks:'city-fixture',board:'explorer-fixture'});
  assert.doesNotMatch(JSON.stringify(result),/city-fixture|explorer-fixture/);
  await marketEntry({id:1,holder:'city-fixture'},deps);assert.equal(seen.board,null);
});
