import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {NOMAD_DESK, outsideNodeRound, prizeSplit, publicDeskStatus} from './outside-node.mjs';
import {NOMAD, NOMAD_BOARD} from './outside-work.mjs';

test('the node takes one claim through confirmed entry, work, hand-in, award and Bull payment', async () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE city_cats(cat INTEGER, holder TEXT, control TEXT, grant_json TEXT, expires INTEGER, active INTEGER); CREATE TABLE cat_calls_on(cat INTEGER, paid_until INTEGER); CREATE TABLE city_jobs(id TEXT,status TEXT); CREATE TABLE city_bids(job TEXT,cat INTEGER)');
  const db = {prepare: (statement, args = []) => ({
    statement, bind: (...values) => db.prepare(statement, values),
    all: async () => ({results: sql.prepare(statement).all(...args)}),
    first: async () => sql.prepare(statement).get(...args),
    run: async () => ({changes: sql.prepare(statement).run(...args).changes}),
  }), batch: async list => {
    const results = [];
    for (const item of list) results.push(await (/^SELECT/i.test(item.statement) ? item.all() : item.run()));
    return results;
  }};
  const now = Date.now();
  const holder = '0x' + 'b'.repeat(40), wallet = '0x' + 'c'.repeat(40), control = '0x' + 'd'.repeat(64);
  const cat = {cat: 5, priorityTier: 2, created: now - 1000, holder, control, grant_json: '{}', expires: Math.floor(now / 1000) + 3600};
  sql.prepare('INSERT INTO city_cats VALUES (?,?,?,?,?,1)').run(cat.cat, holder, control, cat.grant_json, cat.expires);
  sql.prepare('INSERT INTO cat_calls_on VALUES (?,?)').run(cat.cat, cat.expires);
  const id = 'verify-published-proof', termsHash = 'a'.repeat(64);
  const rows = [{board: NOMAD_BOARD, url: NOMAD + '/bounties/' + id, termsHash, closes: new Date(now + 3600_000).toISOString()}];
  const options = {rows, candidates: [{...cat, cat: 1, house: true, priorityTier: 4}, {...cat, cat: 4, priorityTier: 2, created: now}, cat], now, current: async () => true, holder: async () => true,
    walletOf: async () => wallet, feeBps: async () => 200};
  const calls = [];
  let rev = null, ended = false;
  const binding = {fetch: async (url, init) => {
    const phase = url.split('/').at(-1), body = JSON.parse(init.body);
    assert.equal(body.nodeCat, 1);
    if (phase === 'ready') return Response.json({capable: true, idempotent: true, revisionGuard: true, nodeCat: 1});
    if (phase === 'capability') return Response.json({capable: true, alreadyEntered: false, revision: rev});
    assert.equal(body.cat, 5);
    assert.equal(body.payee, wallet);
    assert.equal(body.receipts.revision, rev);
    assert.equal(init.redirect, 'manual');
    calls.push(phase);
    const receipt = '0x' + 'e'.repeat(64);
    if (phase === 'award') return Response.json(ended
      ? {confirmed: true, phase, receipt, outcome: 'not-awarded'}
      : {confirmed: true, phase, receipt, asset: 'JAZZ', amount: '10000'});
    if (phase === 'payment') {
      assert.deepEqual(body.split, {gross: '10000', fee: '200', net: '9800'});
      assert.equal(body.feeDestination, 'burn');
      return Response.json({confirmed: true, phase, receipt, rail: 'Bull', payee: wallet, amount: '9800', fee: '200', feeReceipt: receipt});
    }
    return Response.json({confirmed: true, phase, receipt});
  }};
  const env = {QDB: db, OUTSIDE_NODE_ENTRIES: 'on', OUTSIDE_NODE_TERMS: JSON.stringify({[id]: termsHash}), OUTSIDE_NODE_OPERATOR: binding};
  assert.deepEqual(await outsideNodeRound({...env, OUTSIDE_NODE_ENTRIES: 'off'}, options), []);
  assert.deepEqual(await outsideNodeRound(env, options), [], 'no source revision means no claim');
  rev = '"fixture-revision"';
  const tooLate = [{...rows[0], closes: new Date(now + 600_000).toISOString()}];
  assert.deepEqual(await outsideNodeRound(env, {...options, rows: tooLate}), [], 'leave time for work and hand-in');
  assert.deepEqual(await outsideNodeRound(env, {...options, holder: async () => false}), [], 'first look requires holder status');
  sql.prepare('INSERT INTO city_outside_entries VALUES (?,?,?,?,?,?,?)').run('nomad', id, 5, wallet, 'entered', now, now + 3600_000);
  assert.deepEqual(await outsideNodeRound(env, options), [], 'the earlier lane already entered');
  sql.prepare('DELETE FROM city_outside_entries WHERE listing=?').run(id);
  assert.deepEqual(await outsideNodeRound(env, options), [{cat: 5, phase: 'claim', text: 'Your Cat takes the job.'}]);
  sql.prepare('UPDATE cat_calls_on SET paid_until=0').run();
  assert.deepEqual(await outsideNodeRound(env, options), [], 'unpaid dues prevent entry');
  env.OUTSIDE_WORK_NO_DUES = 'on';
  for (const phase of ['entry', 'work', 'hand-in', 'award', 'payment']) {
    const [result] = await outsideNodeRound(env, options);
    assert.equal(result.phase, phase);
  }
  assert.deepEqual(await outsideNodeRound(env, options), []);
  assert.deepEqual(calls, ['entry', 'work', 'hand-in', 'award', 'payment']);
  assert.equal(prizeSplit('100', 2001), null);
  const lost = 'another-published-proof';
  env.OUTSIDE_NODE_TERMS = JSON.stringify({[lost]: termsHash});
  const second = {...options, rows: [{...rows[0], url: NOMAD + '/bounties/' + lost}]};
  assert.equal((await outsideNodeRound(env, second))[0].phase, 'claim');
  for (const phase of ['entry', 'work', 'hand-in']) {
    assert.equal((await outsideNodeRound(env, second))[0].phase, phase);
  }
  ended = true;
  assert.deepEqual(await outsideNodeRound(env, second), []);
  assert.equal(sql.prepare('SELECT phase FROM city_node_jobs WHERE listing=?').get(lost).phase, 'closed');
  const transfer = 'proof-after-transfer';
  env.OUTSIDE_NODE_TERMS = JSON.stringify({[transfer]: termsHash});
  const third = {...options, rows: [{...rows[0], url: NOMAD + '/bounties/' + transfer}]};
  assert.equal((await outsideNodeRound(env, third))[0].phase, 'claim');
  assert.equal((await outsideNodeRound(env, third))[0].phase, 'entry');
  sql.prepare('UPDATE city_cats SET grant_json=?').run('{"sold":true}');
  assert.deepEqual(await outsideNodeRound(env, third), []);
  assert.equal(sql.prepare('SELECT phase FROM city_node_jobs WHERE listing=?').get(transfer).phase, 'closed');
});

test('a desk can have a live feed while taking jobs is held', async () => {
  const result = await publicDeskStatus({}, NOMAD_DESK, {sources: [{name: NOMAD_BOARD, ok: true}]});
  assert.equal(result.feed, 'live');
  assert.equal(result.takingJobs, 'held');
  assert.doesNotMatch(result.text, /node|hire the city|relay/i);
});
