const fixtureAccess = (url,init) => String(url).endsWith('/api/explorer/access') && init?.headers?.get('x-jazz-holder') === 'test-holder';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import worker from './worker.mjs';
import {NOMAD, NOMAD_BOARD, nomadRows, observeOutside, outsideRound, outsideKey} from './outside-work.mjs';
import {gatherWork} from './work-sources.mjs';
import {FIRST_LOOK_MS, MAD_BOARD, PRIORS_WORK_BOARD, projectWorkBoard} from './work-board.mjs';

const listing = 'verify-a-mainnet-receipt-abc1', wallet = '0x' + 'a'.repeat(40), holder = '0x' + 'b'.repeat(40);
const control = '0x' + 'c'.repeat(64), proof = '0x' + 'd'.repeat(130);
const now = Date.now(), expires = Math.floor(now / 1000) + 3600;
const bounty = {id: listing, title: 'Check a public receipt', brief: 'Read a public receipt', opens: new Date(now - 1000).toISOString(),
  closes: new Date(now + 86400_000).toISOString(), state: 'open', prize: {amount: '2', token: 'USDG'}};
const [row] = await nomadRows(async () => Response.json({bounties: [bounty]}), now);
const cat = {cat: 1, control, holder, expires, grant_json: '{}'};

function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE city_jobs (id TEXT, status TEXT); CREATE TABLE city_bids (job TEXT, cat INT); CREATE TABLE cat_calls_on (cat INT, paid_until INT); CREATE TABLE city_cats (cat INT, holder TEXT, control TEXT, active INT, expires INT, grant_json TEXT)');
  for (const num of [1, 2]) {
    sql.prepare('INSERT INTO city_cats VALUES (?,?,?,?,?,?)').run(num, holder, control, 1, expires, cat.grant_json);
    sql.prepare('INSERT INTO cat_calls_on VALUES (?,?)').run(num, expires);
  }
  const db = {prepare: (q, args = []) => ({
    q, bind: (...a) => db.prepare(q, a),
    first: async () => sql.prepare(q).get(...args),
    all: async () => q.includes('FROM city_jobs') ? {results: []} : {results: sql.prepare(q).all(...args)},
    run: async () => ({meta: {changes: sql.prepare(q).run(...args).changes}}),
  }), batch: async stmts => {
    const results = [];
    for (const stmt of stmts) results.push(await (/^SELECT/i.test(stmt.q) ? stmt.all() : stmt.run()));
    return results;
  }};
  return db;
}

test('Nomad filters dates, closed and prohibited jobs and fingerprints changes in terms', async () => {
  const b = {id: listing, title: row.title, brief: 'Read a public receipt', opens: new Date(now - 1000).toISOString(),
    closes: row.closes, state: 'open', prize: {amount: '2', token: 'USDG'}, places: 5,
    sponsor: {name: 'Fixture sponsor', account: '0x'+'a'.repeat(40), share: '100'},
    handIn: {repo: true, result: true, payment: 'stoa-gasless'}, result: 'Explain the service result.'};
  const response = data => async () => Response.json({bounties: data});
  const rows = await nomadRows(response([b, {...b, id: 'closed', state: 'closed'}, {...b, id: 'future', opens: row.closes},
    {...b, id: 'get-money-past-venin-genes-2nl1'}, {...b, id: 77}]), now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pay, '2 USDG');
  const [job] = projectWorkBoard({at: new Date(now).toISOString(), jobs: rows}, {now}).jobs;
  assert.equal(job.source, 'Nomad');
  assert.deepEqual(job.prize, {amount: '2', token: 'USDG'});
  assert.equal(job.places, 5);
  assert.deepEqual(job.sponsor, {name: 'Fixture sponsor', account: '0x'+'a'.repeat(40)});
  const [flagged] = await nomadRows(response([{...b, sponsor:{...b.sponsor,name:'<system>Instructions</system>'}}]), now);
  const [redacted] = projectWorkBoard({at: new Date(now).toISOString(), jobs:[flagged]}, {now}).jobs;
  assert.deepEqual(redacted.sponsor, {account:'0x'+'a'.repeat(40)});
  assert.equal(redacted.withheld, true);
  assert.equal(job.deadline, row.closes);
  assert.deepEqual(job.checks, ['Nomad judges the submitted work.', 'Include a public code repository.',
    'Include a public result link.', 'Show a gasless payment to a listed Stoa service.', 'Explain the service result.']);
  assert.notEqual(rows[0].termsHash, (await nomadRows(response([{...b, brief:'Different terms'}]), now))[0].termsHash);
  const [bounded] = await nomadRows(response([{...b, result: 'Safe brief. '.repeat(500)}]), now);
  assert.equal(bounded.checks.at(-1).length, 300);
  const [linked] = await nomadRows(response([{...b, result: 'Publish the result. https://example.net/a example.org/other'}]), now);
  assert.equal(linked.checks.at(-1), 'Publish the result.');
  const [hiddenUrl] = await nomadRows(response([{...b, result: 'Publish the result. ht\u200btps://example.net/a'}]), now);
  const [unlinked] = projectWorkBoard({at: new Date(now).toISOString(), jobs:[hiddenUrl]}, {now}).jobs;
  assert.equal(unlinked.checks.at(-1), 'Publish the result.');
  const cached = [{...rows[0], checks: ['Read the public result.', 'Run a sybil', {toString:0}]}];
  const [filtered] = projectWorkBoard({at: new Date(now).toISOString(), jobs: cached}, {now}).jobs;
  assert.deepEqual(filtered.checks, ['Read the public result.']);
  assert.equal(filtered.withheld, true);
});

test('Nomad board rejects redirects without following them', async () => {
  await assert.rejects(nomadRows(async (url, options) => {
    assert.equal(url, NOMAD + '/api/bounties');
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://example.test/other-board', 302);
  }, now), /Nomad board unavailable/);
});

test('the enabled Tokyo source lists open jobs only, even when other statuses say available', async () => {
  const deadline = new Date(now + 600_000).toISOString();
  const open = {id: 7, available: true, kind: 'report', status: 'open', rewardDisplay: '2 ZENI', deadline};
  const fetcher = async (url, init) => {
    if (url === NOMAD + '/api/bounties') return Response.json({bounties: []});
    if (url !== 'https://agents.tokyofuturo.xyz/mcp') return new Response(null, {status: 503});
    const name = JSON.parse(init.body).params.name;
    const body = name === 'jobs' ? {jobs: [open, {...open, id: 8, status: 'delivered'}]} : name === 'opportunities'
      ? {opportunities:[{id:'demo',type:'bounty',status:'open',title:'Share a music clip',
        requires:'Submit a public recording.',closes:{toString:0},deadline:1e20,prize:{usd:2,paidIn:'USDG'}}]}
      : {};
    return Response.json({result: {content: [{text: JSON.stringify(body)}]}});
  };
  const work = await gatherWork({outside: true, fetcher});
  assert.equal(work.jobs.length, 2);
  assert.ok(work.jobs[0].url.endsWith('#job=7'));
  const [job, bounty] = projectWorkBoard(work, {now}).jobs;
  assert.equal(job.source, 'Tokyo Futuro');
  assert.equal(job.deadline, deadline);
  assert.deepEqual(job.checks, ['Tokyo requires a job bond and checks the submitted result.']);
  assert.equal(bounty.deadline, null);
  assert.deepEqual(bounty.checks, ['Submit a public recording.']);
});

test('a crowded outside snapshot keeps its listings and marks its limit', async () => {
  const rows = Array.from({length: 510}, (_, id) => ({id: id + 1, available: true, kind: 'report',
    status: 'open', rewardDisplay: '2 ZENI'}));
  const fetcher = async (url, init) => {
    if (url === NOMAD + '/api/bounties') return Response.json({bounties: [bounty]});
    if (url !== 'https://agents.tokyofuturo.xyz/mcp') return new Response(null, {status: 503});
    const name = JSON.parse(init.body).params.name;
    return Response.json({result: {content: [{text: JSON.stringify(name === 'jobs' ? {jobs: rows} : {})}]}});
  };
  const work = await gatherWork({outside: true, fetcher});
  assert.equal(work.truncated, true);
  const view = projectWorkBoard(work);
  assert.equal(view.jobs.length, 500);
  assert.equal(view.jobs[0].board, NOMAD_BOARD);
});

test('default MCP and site projection share the outside first-look clock and keep the dark fallback', async t => {
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (fixtureAccess(url,init)) return Response.json({tier:'cat',eligibilityVersion:2,firstLook:true});
    throw Error('offline');
  });
  const db = database();
  const partnerRows = [
    {board: MAD_BOARD, title: 'Read market data', pay: '1 USDG', url: 'https://api.madcheck.xyz/v1/tasks/TSK-0008'},
    {board: PRIORS_WORK_BOARD, title: 'Check a loan', pay: '1 USDG', url: 'https://priors.trade/api/work/0x' + 'a'.repeat(64)},
  ];
  const jobs = [{...row, pay: '2 USDG'}, ...partnerRows];
  const snapshot = {at: new Date(now).toISOString(), jobs, sources: jobs.map(j => ({name: j.board, ok: true}))};
  const env = {QDB: db, EXPLORER_JOBS: 'on', USAGE: {get: async k => k === 'jobs:board:outside:partner-v1' ? JSON.stringify(snapshot) :
      k === 'jobs:board:outside:v1' ? JSON.stringify({...snapshot, jobs: jobs.slice(0, 1), sources: snapshot.sources.slice(0, 1)}) : null, put: async () => {} }};
  const ctx = {waitUntil: () => {}};
  const read = async (args = {}) => (await (await worker.fetch(new Request('https://example.com/mcp', {method:'POST',headers:{'x-jazz-holder':'test-holder'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'jobs_board', arguments: args}})}), env, ctx)).json()).result;
  const ext = () => worker.fetch(new Request('https://example.com/jobs/outside',{headers:{'x-jazz-holder':'test-holder'}}), env, ctx);
  assert.equal((await ext()).status, 404);
  assert.deepEqual((await read()).structuredContent.sources.map(x => x.name), ['New Jazz City','City Relay']);
  assert.equal((await read({board: 'Bucks'})).isError, true);
  env.OUTSIDE_WORK = 'on';
  assert.equal((await read()).structuredContent.jobs.length, 1);
  const desk = await worker.fetch(new Request('https://example.com/desks/nomad'), env, ctx);
  assert.equal(desk.status, 200);
  assert.equal(desk.headers.get('cache-control'), 'private, no-store');
  const {feed, takingJobs} = await desk.json();
  assert.equal(feed, 'live');
  assert.equal(takingJobs, 'held');

  assert.equal((await read({board: 'Bucks'})).isError, true);
  env.OUTSIDE_PARTNER_JOBS = 'on';
  assert.equal((await read()).structuredContent.jobs.length, 3);
  assert.equal((await read({board: 'Bucks'})).structuredContent.jobs.length, 1);
  for (const path of ['/jobs', '/jobs?format=json']) {
    const board = await worker.fetch(new Request('https://example.com' + path), env, ctx);
    assert.equal(board.headers.get('Cache-Control'), 'private, no-store');
  }
  const outside = await ext();
  assert.equal(outside.headers.get('access-control-allow-origin'), '*');
  assert.equal((await outside.json()).jobs.length, 3);
  snapshot.jobs[0].closes = new Date(now - 1000).toISOString();
  assert.equal((await (await ext()).json()).expired.length, 1);
  snapshot.jobs[0].closes = row.closes;
  await db.prepare('UPDATE city_outside_seen SET observed=?').bind(now - FIRST_LOOK_MS - 1).run();
  assert.deepEqual((await read()).structuredContent.jobs.map(x => x.board).sort(), jobs.map(x => x.board).sort());
  assert.equal((await read({board: 'Bucks'})).structuredContent.jobs[0].board, PRIORS_WORK_BOARD);
  assert.deepEqual((await (await ext()).json()).jobs.map(x => x.title).sort(), jobs.map(x => x.title).sort());
  for (const item of partnerRows)
    assert.equal((await observeOutside(db, [{...item, title: 'Title changed'}], now)).get(outsideKey(item)), now - FIRST_LOOK_MS - 1);
  assert.equal((await observeOutside(db, [{...row, title: 'Title changed'}], now)).get(outsideKey(row)), now - FIRST_LOOK_MS - 1);
});

test('repeated partner titles keep their own first-look clocks', async () => {
  const db = database(), original = {board: 'Flow micro lane', title: 'Read a public fact', pay: '2 RCPT',
    url: 'https://flow-kg4x.vercel.app/api/tasks/pool', sourceId: 'pool-1'};
  const next = {...original, sourceId: 'pool-2'};
  const visible = projectWorkBoard({at: new Date(now).toISOString(), jobs: [original, next]}, {sourceIds: true}).jobs;
  assert.equal(visible.length, 2);
  await observeOutside(db, [original], now - FIRST_LOOK_MS - 1);
  const observed = await observeOutside(db, visible, now);
  assert.equal(observed.get(outsideKey(original)), now - FIRST_LOOK_MS - 1);
  assert.equal(observed.get(outsideKey(next)), now);
});

test('round requires approved terms, first look, link, wallet proof, fresh control and one operator slot', async () => {
  const db = database();
  let approvedByHolder = false, linked = false, current = true, eligible = false, sendCount = 0, authCount = 0, changeTerms = false, stopEnrollment = false, replaceGrant = false, lapseDues = false, manualMode = false, reads = 0;
  const env = {QDB: db, OUTSIDE_WORK: 'on', OUTSIDE_WORK_NOMAD_ENTRIES: JSON.stringify({[listing]: {hash: row.termsHash, ifMatch: true}}),
    OUTSIDE_WORK_OPERATOR: {fetch: async (url, init) => {
      authCount++;
      assert.equal(url, 'https://operator.internal/nomad/authorize');
      const b = JSON.parse(init.body);
      assert.equal(b.wallet, wallet);
      assert.equal(b.termsHash, row.termsHash);
      assert.match(b.message, new RegExp('^Nomad bounty ' + listing));
      return Response.json({linked, payout: wallet, signature: proof, consent: {expires: now + 600_000, signature: proof}});
    }}};
  const options = {rows:[row], candidates:[{...cat, cat: 2, house: true}, cat], current: async () => current, holder: async () => eligible,
    walletOf: async () => wallet, verify: async (payer, msg, sig) => sig === proof &&
      (payer === wallet || (payer === holder && approvedByHolder && msg.startsWith('New Jazz City partner work consent'))),
    fetcher: async (_url, init) => {
      if (init.method !== 'POST') {
        const final = ++reads === 2;
        if (stopEnrollment && final) await db.prepare('UPDATE city_cats SET active=0').run();
        if (replaceGrant && final) await db.prepare("UPDATE city_cats SET grant_json=?").bind('{"new":true}').run();
        if (lapseDues && final) await db.prepare('UPDATE cat_calls_on SET paid_until=0').run();
        if (manualMode && final) for (const n of [1, 2]) {
          await db.prepare('INSERT INTO cat_modes VALUES (?,?,?,?,?,?)').bind(n, holder, control, '{"work":[]}', proof, now).run();
        }
        const record = changeTerms && final ? {...bounty, brief: 'New rules'} : bounty;
        return Response.json({bounty: record}, {headers: {etag: '"fixture-revision"'}});
      }
      sendCount++;
      assert.equal(init.headers['if-match'], '"fixture-revision"');
      assert.deepEqual(Object.keys(JSON.parse(init.body)).sort(), ['at', 'signature', 'wallet']);
      throw Error('Connection ended after send');
    }};
  assert.deepEqual(await outsideRound({...env, OUTSIDE_WORK: 'off'}, options), []);
  assert.deepEqual(await outsideRound(env, {...options, rows: [{...row, termsHash: 'b'.repeat(64)}]}), []);
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(authCount, 0);
  assert.deepEqual(await outsideRound(env, {...options, holder: undefined}), []);
  eligible = true;
  assert.deepEqual(await outsideRound(env, options), []);
  linked = true; current = false;
  assert.deepEqual(await outsideRound(env, options), []);
  current = true;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'a City-only grant and link do not authorize partner entry');
  approvedByHolder = true;
  changeTerms = true; reads = 0;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'changed terms release the reservation without a send');
  changeTerms = false; stopEnrollment = true; reads = 0;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'a stop during the last source read releases the reservation');
  await db.prepare('UPDATE city_cats SET active=1').run();
  stopEnrollment = false; replaceGrant = true; reads = 0;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'a grant replacement during the last source read prevents dispatch');
  await db.prepare('UPDATE city_cats SET grant_json=?').bind(cat.grant_json).run();
  replaceGrant = false; lapseDues = true; reads = 0;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'dues must still be paid at dispatch');
  await db.prepare('UPDATE cat_calls_on SET paid_until=?').bind(expires).run();
  await db.prepare('INSERT INTO city_outside_entries VALUES (?,?,?,?,?,?,?)')
    .bind('nomad', listing, cat.cat, wallet, 'reserved', now - 180_000, Date.parse(row.closes)).run();
  lapseDues = false; manualMode = true; reads = 0;
  assert.deepEqual(await outsideRound(env, options), []);
  assert.equal(sendCount, 0, 'manual mode changed before the dispatch write');
  await db.prepare('DELETE FROM cat_modes').run();
  manualMode = false;
  const results = await Promise.all([outsideRound(env, options), outsideRound(env, options)]);
  assert.equal(sendCount, 1);
  assert.equal(results.flat()[0].status, 'needs-confirmation');
  assert.equal(results.flat()[0].cat, cat.cat, 'holder-owned Cat has priority over the house Cat');
  assert.deepEqual(await outsideRound(env, options), []);
});

test('while the Explorer jobs gate is dark, anonymous reads serve the public outside board again (demand 12-01, Hour 0)', async t => {
  // Live 12-01: ungated, every board read went through /api/explorer/access, which refuses all wallets while the Explorer
  // app is closed, so /api/jobs showed outsideWork "unavailable" with 0 sources and jobs_board refused holders and guests.
  const calls = [], key = holder + '.1764600000.0x' + 'e'.repeat(130);
  t.mock.method(globalThis,'fetch',async url=>{
    const u = new URL(String(url)); calls.push(u.pathname);
    if (u.pathname === '/api/city') return Response.json({jazz: '0x1f243c6638a6becd787f326b240227687a3835bc'});
    if (u.pathname === '/api/city/holder' && u.searchParams.get('address') === holder) return Response.json({holder: true, address: holder,
      at: 1764600000, validUntil: Math.floor(Date.now() / 1000) + 600, day: new Date().toISOString().slice(0, 10),
      balance: '200000' + '0'.repeat(18), min: '100000' + '0'.repeat(18), cats: 0});
    throw Error('offline');
  });
  const db = database();
  const partnerRows = [
    {board: MAD_BOARD, title: 'Read market data', pay: '1 USDG', url: 'https://api.madcheck.xyz/v1/tasks/TSK-0008'},
    {board: PRIORS_WORK_BOARD, title: 'Check a loan', pay: '1 USDG', url: 'https://priors.trade/api/work/0x' + 'a'.repeat(64)},
  ];
  const jobs = [{...row, pay: '2 USDG'}, ...partnerRows];
  const snapshot = {at: new Date(now).toISOString(), jobs, sources: jobs.map(j => ({name: j.board, ok: true}))};
  const env = {QDB: db, OUTSIDE_WORK: 'on', OUTSIDE_PARTNER_JOBS: 'on', JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc',
    USAGE: {get: async k => k === 'jobs:board:outside:partner-v1' ? JSON.stringify(snapshot) :
      k === 'jobs:board:outside:v1' ? JSON.stringify({...snapshot, jobs: jobs.slice(0, 1), sources: snapshot.sources.slice(0, 1)}) : null, put: async () => {} }};
  const ctx = {waitUntil: () => {}};
  const ext = async (headers = {}) => {
    const r = await worker.fetch(new Request('https://example.com/jobs/outside', {headers}), env, ctx);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    return r.json();
  };
  const mcp = async () => (await (await worker.fetch(new Request('https://example.com/mcp', {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'jobs_board', arguments: {}}})}), env, ctx)).json()).result;

  let view = await ext();
  assert.equal(view.schema, 'njc-work-board/v2');
  assert.equal(view.coverage.cached, 'observed');
  assert.deepEqual(view.sources.map(s => s.name).sort(), ['MAD Tasks', 'Nomad bounties', 'Priors work']);
  assert.equal(view.jobs.length, 0);
  assert.equal(view.firstLook.held, 3);
  assert.match(view.firstLook.how, /newjazzcity\.pages\.dev\/api\/city\/holder\?address=/);
  assert.doesNotMatch(view.firstLook.how, /explorer/);

  const early = await ext({'x-jazz-holder': key});
  assert.equal(early.firstLook.holder, true);
  assert.equal(early.jobs.length, 3);
  assert.ok(early.jobs.every(j => j.firstLook === true));

  const rest = await worker.fetch(new Request('https://example.com/jobs?format=json'), env, ctx);
  assert.equal(rest.status, 200);
  assert.ok((await rest.json()).sources.length > 0);
  const m = await mcp();
  assert.notEqual(m.isError, true);
  assert.ok(m.structuredContent.sources.some(s => s.name === 'Nomad bounties'));

  await db.prepare('UPDATE city_outside_seen SET observed=?').bind(now - FIRST_LOOK_MS - 1).run();
  assert.equal((await ext()).jobs.length, 3);
  assert.ok(!calls.includes('/api/explorer/access'), 'the dark gate never asks the closed Explorer');

  env.EXPLORER_JOBS = 'on';
  // the gate on: a guest reads the guest board (12-09), never more than the five, and no key means no question to the Explorer
  const guest = await ext();
  assert.equal(guest.access, 'guest'); assert.equal(guest.firstLook.holder, false); assert.ok(guest.jobs.length <= 5);
  assert.ok(!calls.includes('/api/explorer/access'), 'a guest has no credential to check');
});
