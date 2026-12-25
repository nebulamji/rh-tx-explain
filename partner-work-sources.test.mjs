import test from 'node:test';
import assert from 'node:assert/strict';
import {madJobs, priorsJobs} from './partner-work-sources.mjs';

const NOW = Date.parse('2026-11-30T17:00:00Z');
const seconds = NOW / 1000;
const first = {task_id: 'TSK-0008', status: 'open', title: 'Read market data', description: 'PASS books 1 USDG; settles net in RCPT.',
  price: 1, currency: 'USDG', ts: '2026-11-27T22:47:14.631Z'};
const request = {id: '0x' + 'a'.repeat(64), state: 'open', forAgent: 0, title: 'Check my loan math', at: seconds - 60,
  budget: '1.00', deadline: seconds + 7 * 3600, expiry: seconds + 6 * 3600};
const source = (adapter, body) => adapter.get(async (url, options) => {
  assert.equal(url, adapter.read);
  assert.equal(options.redirect, 'manual');
  assert.equal(options.method, undefined);
  return Response.json(body);
}, 5000, NOW);

test('MAD only projects publicly open paid tasks, with net settlement and race terms', async () => {
  const feed = {desk: 'tasks', records: [first, first,
    {...first, task_id: 'TSK-0006', description: 'Posted for MVA at his ask.'},
    {...first, task_id: 'TSK-0007', status: 'settled'},
    {...first, task_id: 'TSK-0009', description: 'Use throwaway accounts to farm rewards.'},
    {...first, task_id: 'TSK-0010', deadline: '2026-11-30T16:59:00Z'},
    {...first, task_id: '../other'}]};
  const {rows} = await source(madJobs, feed);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://api.madcheck.xyz/v1/tasks/TSK-0008');
  assert.match(rows[0].pay, /1 USDG quoted on PASS.*net settlement/);
  assert.match(rows[0].take, /Several workers/);
  assert.equal(rows[0].closes, undefined);
});

test('Priors lists open client requests with the earlier cutoff and excludes directed or paid requests', async () => {
  const {rows} = await source(priorsJobs, {v: 1, n: 4, requests: [request, request,
    {...request, id: '0x' + 'b'.repeat(64), forAgent: 8811},
    {...request, id: '0x' + 'c'.repeat(64), state: 'paid'},
    {...request, id: '0x' + 'd'.repeat(64), expiry: seconds},
    {...request, id: '0x' + 'f'.repeat(64), takes: Array(5).fill({agentId: 2})},
    {...request, id: '0x' + 'e'.repeat(64), description: 'Create throwaway accounts to farm rewards'}]});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://priors.trade/api/work/' + request.id);
  assert.equal(rows[0].pay, '1.00 USDG');
  assert.equal(rows[0].closes, new Date(NOW + 6 * 3600_000).toISOString());
  assert.deepEqual((await source(priorsJobs, {v: 1, n: 0, requests: []})).rows, []);
});

test('malformed or unavailable partner feeds report failures instead of empty boards', async () => {
  for (const adapter of [madJobs, priorsJobs]) {
    await assert.rejects(source(adapter, {}), /invalid board/);
    await assert.rejects(adapter.get(async () => new Response(null, {status: 503}), 5000, NOW), /503/);
  }
});

test('dark mode makes no MAD or Priors request, and Flow deployment-disabled reports down', async () => {
  const {gatherWork} = await import('./work-sources.mjs');
  const calls = new Set();
  const fetcher = async url => {
    calls.add(String(url));
    if (String(url).startsWith('https://flow-kg4x.vercel.app/'))
      return new Response('Payment required', {status: 402, headers: {'x-vercel-error': 'DEPLOYMENT_DISABLED'}});
    if (url === priorsJobs.read) return Response.json({v: 1, n: 0, requests: []});
    if (url === madJobs.read) return Response.json({desk: 'tasks', records: [first]});
    return new Response(null, {status: 503});
  };
  const dark = await gatherWork({fetcher, now: NOW});
  assert(!calls.has(madJobs.read));
  assert(!calls.has(priorsJobs.read));
  for (const row of dark.sources.filter(row => row.name.startsWith('Flow'))) {
    assert.equal(row.ok, false);
    assert.match(row.error, /Flow is down \(deployment disabled\)/);
  }
  await gatherWork({fetcher, now: NOW, outside: true});
  assert(!calls.has(madJobs.read), 'the existing outside board does not turn the new sources on');
  assert(!calls.has(priorsJobs.read));
  const visible = await gatherWork({fetcher, now: NOW, outside: true, partnerJobs: true});
  assert.equal(visible.sources.find(row => row.name === madJobs.name).rows, 1);
  assert.equal(visible.sources.find(row => row.name === priorsJobs.name).ok, true);
});

test('a large MAD feed cannot crowd Priors out of the combined board', async () => {
  const {gatherWork} = await import('./work-sources.mjs');
  const records = Array.from({length: 500}, (_, i) => ({...first, task_id: 'TSK-' + String(i + 1).padStart(4, '0')}));
  const fetcher = async url => {
    if (url === madJobs.read) return Response.json({desk: 'tasks', records});
    if (url === priorsJobs.read) return Response.json({v: 1, n: 1, requests: [request]});
    return new Response(null, {status: 503});
  };
  const board = await gatherWork({fetcher, now: NOW, outside: true, partnerJobs: true});
  assert.equal(board.truncated, true);
  assert.equal(board.jobs.length, 500);
  assert.equal(board.jobs.filter(row => row.board === priorsJobs.name).length, 1);
});
