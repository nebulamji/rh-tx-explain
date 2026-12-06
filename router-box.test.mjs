// The box poller for model-text orders (router-box.mjs): D1 over Cloudflare's API, a check-in only while the gateway
// answers, stale orders expired (never filled), each order taken once, the seller pinned, only allowed fields sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1Rest, tick, ask, MAX_AGE_S} from './router-box.mjs';
import {BOX_JOBS_SQL, BOX_BEAT_SQL} from './cat-market.mjs';

const NOW = 1_796_300_000;
const boxD1 = raw => async (sql, params = []) => /^\s*SELECT/i.test(sql) ? {results: raw.prepare(sql).all(...params), changes: 0} : {results: [], changes: Number(raw.prepare(sql).run(...params).changes)};
function db(t) { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); raw.exec(BOX_JOBS_SQL); raw.exec(BOX_BEAT_SQL); return raw; }
const job = (raw, id, at, extra = {}) => raw.prepare("INSERT INTO njc_router_box_jobs(id,peer,model,request,status,at) VALUES (?,?,?,?,'queued',?)")
  .run(id, 'b2'.repeat(20), 'deepseek-v3', JSON.stringify({messages: [{role: 'user', content: 'hi'}], max_tokens: 64, tools: [{x: 1}], ...extra}), at);

test('d1Rest: one statement to the D1 query API with the box token, results and changes back', async () => {
  let seen;
  const run = d1Rest({token: 'tok', account: 'acct', fetcher: async (url, init) => { seen = {url, init}; return Response.json({success: true, result: [{results: [{n: 1}], meta: {changes: 2}}]}); }});
  assert.deepEqual(await run('SELECT ?', [1]), {results: [{n: 1}], changes: 2});
  assert.equal(seen.url, 'https://api.cloudflare.com/client/v4/accounts/acct/d1/database/ff31497b-b3aa-4922-ae89-470350bc5ab6/query');
  assert.equal(seen.init.headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(seen.init.body), {sql: 'SELECT ?', params: [1]});
  const bad = d1Rest({token: 't', account: 'a', fetcher: async () => Response.json({success: false}, {status: 403})});
  await assert.rejects(bad('SELECT 1'), /403/);
});

test('a pass: checks in only while the gateway answers, expires stale orders, fills fresh ones once with the seller pinned', async t => {
  const raw = db(t), sent = [];
  job(raw, 'mo_fresh', NOW - 5); job(raw, 'mo_stale', NOW - MAX_AGE_S - 1);
  const fetcher = async (url, init = {}) => {
    if (url.endsWith('/models')) return new Response('{}', {status: 200});
    sent.push({headers: init.headers, body: JSON.parse(init.body)});
    return Response.json({id: 'a', choices: [{message: {content: 'ok'}, finish_reason: 'stop'}], usage: {total_tokens: 3}});
  };
  const r = await tick({d1: boxD1(raw), key: 'k', fetcher, now: NOW * 1000});
  assert.deepEqual(r, {beat: true, filled: 1, failed: 0, expired: 1});
  assert.equal(raw.prepare("SELECT at FROM njc_router_box WHERE name='antseed'").get().at, NOW);
  assert.deepEqual(raw.prepare('SELECT id, status, request IS NULL AS gone FROM njc_router_box_jobs ORDER BY id').all().map(x => ({...x})),
    [{id: 'mo_fresh', status: 'done', gone: 1}, {id: 'mo_stale', status: 'expired', gone: 1}]);
  assert.equal(sent.length, 1, 'the stale order is never sent to a seller');
  assert.equal(sent[0].headers['x-antseed-pin-peer'], 'b2'.repeat(20));
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['max_tokens', 'messages', 'model', 'stream'], 'only the fields the Worker allowed');
  assert.equal(sent[0].body.stream, false);
  const again = await tick({d1: boxD1(raw), key: 'k', fetcher, now: NOW * 1000, beat: false});
  assert.equal(again.filled, 0, 'a filled order is never taken twice');
  const raw2 = db(t);
  const down = await tick({d1: boxD1(raw2), key: 'k', fetcher: async () => new Response('{}', {status: 401}), now: NOW * 1000});
  assert.equal(down.beat, false);
  assert.equal(raw2.prepare('SELECT COUNT(*) n FROM njc_router_box').get().n, 0, 'no check-in while the gateway refuses');
});

test('a seller that fails marks the order failed; a bad seller id is never sent', async t => {
  const raw = db(t);
  job(raw, 'mo_one', NOW - 1);
  const r = await tick({d1: boxD1(raw), key: 'k', fetcher: async url => url.endsWith('/models') ? new Response('{}') : new Response('{}', {status: 502}), now: NOW * 1000});
  assert.equal(r.failed, 1);
  assert.deepEqual({...raw.prepare('SELECT status, why FROM njc_router_box_jobs').get()}, {status: 'failed', why: 'gateway answered 502'});
  await assert.rejects(ask({peer: 'not-a-peer', model: 'm', request: '{}'}, {key: 'k', fetcher: async () => { throw Error('must not be called'); }}), /bad seller id/);
});
