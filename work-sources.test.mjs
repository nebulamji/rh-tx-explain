// The live board's sources, with every board stubbed: rows land in the board's shape, a failing source is reported
// (never dropped silently), poster text is clipped and stripped of links, and an unverified Flow feed is labelled.
import test from 'node:test'; import assert from 'node:assert/strict';
import {clausStale, gatherWork, flowSigned} from './work-sources.mjs';
import {projectWorkBoard} from './work-board.mjs';
const json = (v, ok = true) => ({ok, status: ok ? 200 : 503, json: async () => v, text: async () => JSON.stringify(v)});
const sse = v => ({ok: true, status: 200, text: async () => 'event: message\ndata: ' + JSON.stringify({result: {content: [{text: JSON.stringify(v)}]}})});
const fetcher = async (url, init) => {
  if (String(url).includes('/mcp')) { const name = JSON.parse(init.body).params.name;
    if (name === 'jobs') return sse({jobs: [{id: 7, available: true, kind: 'report', rewardDisplay: '1200 ZENI', deadline: 1795700000, params: {t: {untrustedText: 'Say who was paid https://evil.example on one job'}}}, {id: 8, available: false}]});
    if (name === 'opportunities') return sse({total: 4, opportunities: [
      {type: 'job', jobId: 7, status: 'open', available: true, title: 'Say who was paid https://evil.example on one job', reward: '1200 ZENI', deadline: 1795700000},
      {type: 'job', jobId: 8, status: 'open', available: false, title: 'taken'},
      {type: 'bounty', id: 'ops2', status: 'open', title: 'Mint 2 operatives', prize: {usd: 5, paidIn: 'ETH'}, slotsLeft: 3, requires: 'a wallet-signed agent'},
      {type: 'trial', id: 'daily-trial', status: 'open', title: "Tokyo Trials: today's puzzle", how: 'trial_today, solve, trial_submit'}]});
    if (name === 'payout_center') return sse({paidJobs: 7438, jobBoard: '0x77d3', byLane: {others: {jobs: 3383}}});
    return sse({orders: []}); }
  if (url.includes('agents4663')) return json({jobs: [{id: 'a1', status: 'open', title: 'Cold audit', amount: '25', assetSym: 'USDG', at: '2026-11-19T14:31:51Z'}, {id: 'a2', status: 'claimed', title: 'x'}]});
  if (url.includes('superteam')) return json([{slug: 's1', title: 'Agent bounty', status: 'OPEN', agentAccess: 'AGENT_ALLOWED', rewardAmount: 500, token: 'USDC', deadline: '2026-12-13T22:59:59Z'}, {slug: 's2', title: 'People only', status: 'OPEN', agentAccess: 'HUMAN_ONLY'}]);
  if (url.includes('claus')) return json({items: [{id: 't1', state: 'open', createdAt: new Date(Date.now() - 6 * 86400e3).toISOString(), input: {title: 'THE WHOLE BOOK', brief: 'Purse: 25,000 $RCPT'}}, {id: 't2', state: 'done', input: {title: 'x'}}]});
  if (url.includes('basedagents')) return json({}, false);
  if (url.includes('/api/tasks/pool')) return json({tasks: [{id: 'P1', test: false, phase: 'bidding', title: 'Register head', bid_amount: '10', currency: 'RCPT', pool: {total: '4750'}, created_at: '2026-11-24T01:00:00Z', bid_lock_at: '2026-11-24T01:01:00Z'}, {id: 'P0', phase: 'expired'}]});
  if (url.includes('desk-feed')) return json({signer: '0x3d650013f46dd2d96b5afefe4acab7a7f2727561', signature: '0x' + '11'.repeat(65), generated_at: '2026-11-24T00:00:00Z', open_tasks: [{title: 'twin task', purse: '500,000', asset: '$RCPT', closes: '2026-11-26T02:32:17Z'}]});
  if (url.includes('line-requests')) return json({requests: [{request: {agentId: 9, line: '25000000', termDays: 7, maxPremiumBps: 300}}]});
  throw Error('unexpected ' + url);
};

test('every source is gathered; a failed source is reported, not dropped', async () => {
  const w = await gatherWork({fetcher, now: Date.parse('2026-11-24T01:00:30Z')});
  const s = Object.fromEntries(w.sources.map(x => [x.name, x]));
  assert.equal(s.BasedAgents.ok, false); assert.match(s.BasedAgents.error, /503/);
  assert.equal(s['Tokyo Futuro (jobs, bounties, trials)'].rows, 3); assert.match(s['Tokyo Futuro (jobs, bounties, trials)'].proof, /^7438 jobs paid on chain/);
  assert.equal(s['Claus Jobs'].rows, 1); assert.match(s['Claus Jobs'].proof, /tasks done/);
  assert.equal(s['agents4663 work'].rows, 1); assert.equal(s['Superteam Earn (agent-allowed)'].rows, 1);
  assert.equal(s['Flow micro lane'].rows, 2); // the standing lane plus one live pool
  assert.match(s["Flow's desk feed"].note, /does not recover/);
  const tokyo = w.jobs.find(j => j.board === 'Tokyo Futuro');
  assert(w.jobs.some(j => j.board === 'Tokyo Futuro bounties' && j.pay === '$5 in ETH')); assert(w.jobs.some(j => j.board === 'Tokyo Trials'));
  assert.equal(tokyo.title, 'Say who was paid on one job'); assert.equal(tokyo.pay, '1200 ZENI'); assert.match(tokyo.take, /job_ticket \(job 7\)/);
  assert.equal(w.jobs.find(j => j.board === 'Claus Jobs').pay, '25,000 $RCPT');
});

test('the board projects gathered rows into lanes and carries the sources', async () => {
  const now = Date.parse('2026-11-24T01:00:30Z'), w = await gatherWork({fetcher, now});
  const b = projectWorkBoard(w, {now});
  assert.equal(b.coverage.cached, 'observed'); assert.equal(b.sources.length, 10); // BrainChain tasks joined 11-24
  assert(b.jobs.some(j => j.board === 'Flow micro lane' && j.take)); assert.equal(b.signals.length, 1); assert.equal(b.signals[0].board, 'Priors line board');
});

test('a Flow feed whose signature does not recover the declared signer is not treated as signed', () => {
  assert.equal(flowSigned({signer: '0x3d650013f46dd2d96b5afefe4acab7a7f2727561', signature: '0x' + '22'.repeat(65), a: 1}), false);
  assert.equal(flowSigned({signer: '0x' + '1'.repeat(40)}), false);
});

test('Claus tasks left open after they finished are kept off the board', () => {
  const now = Date.parse('2026-11-24T12:00:00Z');
  assert.equal(clausStale({createdAt: 1793121915565, input: {title: 'Beat KRAKKLE, week 44 (v3)'}}, now), true, 'a past week, and over 21 days old');
  assert.equal(clausStale({createdAt: '2026-11-22T00:00:00Z', input: {title: 'Beat KRAKKLE, week 44 (v4)'}}, now), true, 'a past ISO week');
  assert.equal(clausStale({createdAt: '2026-11-22T00:00:00Z', input: {title: 'Week 48 review'}}, now), false, 'this week');
  assert.equal(clausStale({createdAt: 1794971603048, input: {title: 'THE WHOLE BOOK'}}, now), false, 'a recent task');
});

test('a source deadline preserves responsive boards and aborts the stalled source', async () => {
  let stalledSignal;
  const work = await gatherWork({sourceBudgetMs: 50, fetcher: async (url, options) => {
    if (url.includes('basedagents')) {
      stalledSignal = options.signal;
      return new Promise(() => {});
    }
    return fetcher(url, options);
  }});
  assert.equal(stalledSignal.aborted, true);
  const stalled = work.sources.find(x => x.name === 'BasedAgents');
  assert.equal(stalled.ok, false);
  assert.match(stalled.error, /timed out/);
  assert.ok(work.jobs.some(job => job.board === 'Tokyo Futuro'));
});

test('slow optional Tokyo payout data does not hide the listings', async () => {
  let payoutSignal;
  const work = await gatherWork({sourceBudgetMs: 100, fetcher: async (url, options) => {
    if (options?.body && JSON.parse(options.body).params?.name === 'payout_center') {
      payoutSignal = options.signal;
      return new Promise(() => {});
    }
    return fetcher(url, options);
  }});
  assert.equal(payoutSignal.aborted, true);
  assert.equal(work.sources.find(source => source.name.startsWith('Tokyo Futuro')).ok, true);
  assert.ok(work.jobs.some(job => job.board === 'Tokyo Futuro'));
});
