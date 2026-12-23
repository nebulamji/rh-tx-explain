import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SEASON, catInvites, contestQuality, enrollEntrant, fileEffort, issueInvite, normalizeEffort, readSeason, recordConnection, resolveInvite, revokeInvite, scoreSeason} from './growth-loop.mjs';
import worker from './worker.mjs';
import {growthRoute, publicReceipt, receiptShares} from './growth-routes.mjs';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const name of ['0017-growth-loop.sql','0018-growth-canaries.sql']) {
    sql.exec(readFileSync(new URL('./migrations/'+name, import.meta.url), 'utf8'));
  }
  return {prepare(query) {
    const statement = sql.prepare(query);
    return {all:async () => ({results:statement.all()}), bind(...values) {
      return {first:async () => statement.get(...values), all:async () => ({results:statement.all(...values)}), run:async () => statement.run(...values)};
    }};
  }};
}
const AT = Date.parse('2026-12-02T20:00:00Z');
const LIVE_START = Date.parse('2026-11-30T17:42:00Z');
const launch = async (db, at = LIVE_START) => {
  await db.prepare('CREATE TABLE IF NOT EXISTS growth_season_launch(season INTEGER PRIMARY KEY, opens_at INTEGER)').bind().run();
  await db.prepare('INSERT OR REPLACE INTO growth_season_launch VALUES (1,?)').bind(at).run();
};
const addr = n => '0x' + String(n).repeat(40);
const hash = n => n.toString(16).padStart(64,'0');
const entrant = hash(14);
const effort = (overrides={}) => ({entrant, cat:1, lane:'piece', receipt:'piece:a', media:hash(1), at:AT, eligible:true, reason:'Verified published Cat work.', ...overrides});

test('holder signs a public receipt, opaque link resolves and records one connection credit through sale', async (t) => {
  const db = fixture();
  let holder = addr(1);
  const signed = {cat:1, receipt:'job:job1', nonce:'a'.repeat(32), at:AT, epoch:'1', signature:'0xabab'};
  const deps = {controlOf:async () => ({owner:holder,epoch:'1'}), readReceipt:async () => ({kind:'paid-job'}),
    signedBy:async (address,message) => address === addr(1) && message.includes('Receipt: job:job1'), now:AT};
  const card = await issueInvite(db, signed, deps);
  const url = new URL(card.url), code = url.searchParams.get('invite');
  assert.match(code,/^[a-f0-9]{32}$/);
  assert.deepEqual([...url.searchParams.keys()],['invite']);
  const {handoff,...cardView} = await resolveInvite(db, code, AT);
  assert.match(handoff,/^[a-f0-9]{32}$/);
  assert.notEqual(handoff,code);
  assert.deepEqual(cardView,{cat:1,kind:'paid-job',receipt:'job:job1'});
  await assert.rejects(issueInvite(db, signed, deps),{status:409});
  holder = addr(2);
  await assert.rejects(issueInvite(db, signed, deps),{status:403});
  assert.equal((await recordConnection(db,{principal:hash(2),holder:addr(2),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT,handoff},AT)).credited,false);
  assert.equal((await recordConnection(db,{principal:hash(1),holder:addr(1),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT,handoff},AT)).credited,false);
  t.mock.method(Date, 'now', () => AT);
  const secret = 'connector-fixture'.padEnd(32,'x');
  const env = {QDB:db,GROWTH_LOOP:'1',GROWTH_SHARE:'1',GROWTH_LANES:'invite',GROWTH_CONNECTOR_SECRET:secret};
  const init = auth => worker.fetch(new Request('https://worker.invalid/mcp?join='+handoff, {
    method:'POST',headers: auth ? {authorization:'Bearer '+secret} : {},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{_meta:{'newjazzcity/verified-connection':{
      principal:hash(3),holder:addr(3),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT
    }}}})
  }),env,{});
  assert.equal((await (await init(false)).json()).result._meta,undefined);
  const initialized = (await (await init(true)).json()).result;
  assert.deepEqual(initialized._meta['newjazzcity/connection-receipt'],{recorded:true,credited:true});
  assert.equal((await recordConnection(db,{principal:hash(3),holder:addr(3),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT,handoff},AT)).credited,false);
  assert.equal((await recordConnection(db,{principal:hash(4),holder:addr(4),first:false,at:AT,handoff},AT)).credited,false);
  assert.equal((await recordConnection(db,{principal:hash(4),holder:addr(4),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT,handoff},AT)).credited,false);
  const [credit] = await catInvites(db,1);
  assert.deepEqual(Object.keys(credit), ['id','receipt','at']);
  assert.equal(credit.receipt,'job:job1');
  assert.equal(await resolveInvite(db,code,AT+31*86400000),null);
  await enrollEntrant(db,{entrant,label:'JazzFriend'});
  await assert.rejects(fileEffort(db,effort({lane:'invite',receipt:credit.id,entrant:hash(77)}),AT),{status:409});
  assert.equal((await fileEffort(db,effort({lane:'invite',receipt:credit.id}),AT)).recorded,true);
  assert.equal((await readSeason(db)).entries[0].points,15);
  await revokeInvite(db,{...signed,code},{...deps, signedBy:async()=>true,now:AT+1});
  assert.equal(await resolveInvite(db,code,AT+2),null);
  assert.equal((await recordConnection(db,{principal:hash(17),holder:addr(3),control:{owner:holder,epoch:'2',cat:1,entrant},first:true,at:AT+2,handoff},AT+2)).credited,false);
  assert.equal((await catInvites(db,1)).length,1);
});

test('season boundaries, late filing, caps, duplicates and approved judges', () => {
  const body = [
    ...Array.from({length:4},(_,i)=>effort({receipt:'piece:'+i,media:hash(i),at:AT+i})),
    effort({receipt:'fake',media:hash(99),at:AT+7,eligible:false}),
    ...Array.from({length:6},(_,i)=>effort({lane:'remix',receipt:'remix:'+i,media:hash(10+i),at:AT+8})),
    effort({lane:'remix',receipt:'remix:duplicate',media:hash(10),at:AT+8}),
    effort({lane:'invite',receipt:'invite:1',at:AT+9}),
    effort({lane:'contest',receipt:'contest:1',contest:'dec20',media:hash(44),at:AT+10}),
    effort({lane:'wear',receipt:'wear:1',at:AT})
  ];
  const rows = body.map(x=>normalizeEffort(x,AT+100));
  assert.throws(()=>normalizeEffort(effort({lane:'raid',raid:'r1'}),AT),{status:400});
  assert.equal(scoreSeason([normalizeEffort(effort({lane:'raid',raid:'r1',joined:true,liked:true,replied:true}),AT)]).total.get(entrant),2);
  const result = scoreSeason([...rows,rows[0]]);
  assert.equal(result.total.get(entrant),91);
  assert.equal(result.decisions.filter(x=>x.lane==='piece').reduce((v,x)=>v+x.points,0),40);
  assert.equal(result.decisions.find(x=>x.lane==='invite').points,15);
  assert.equal(result.decisions.find(x=>x.lane==='wear').points,1);
  assert.equal(result.decisions.find(x=>x.lane==='contest').points,5);
  assert.deepEqual(scoreSeason([...rows].reverse()),scoreSeason(rows));
  assert.equal(SEASON.closesAt,'2026-12-21T00:00:00.000Z');
  const close = Date.parse(SEASON.closesAt), late = 48*3600000;
  assert.throws(()=>normalizeEffort(effort({at:close}),close),{status:409});
  assert.doesNotThrow(()=>normalizeEffort(effort({at:close-1}),close+late-1));
  assert.throws(()=>normalizeEffort(effort({at:close-1}),close+late),{status:409});
  const signed = judge => ({judge,attestation:'sig-'+judge.replaceAll(/[^a-zA-Z]/g,''),reason:'Clear work.',scores:{craft:5,originality:4,fit:4,results:3}});
  const judged = normalizeEffort(effort({judgments:[signed('KB'),signed('MAD'),signed('Bucks')]}),AT);
  assert.deepEqual(contestQuality(judged.judgments),{average:4,kb:4});
  assert.equal(contestQuality(judged.judgments.slice(1)),null);
  assert.throws(()=>normalizeEffort(effort({judgments:[signed('MAD'),signed('MAD')]}),AT),{status:400});
});

test('dark flag, trusted writer gate and public projection',async t=>{
  t.mock.method(Date,'now',()=>AT);
  const request = (path,body,secret) => new Request('https://worker.invalid/growth/'+path, body ? {
    method:'POST',body:JSON.stringify(body),headers:secret ? {authorization:'Bearer '+secret} : {}} : {});
  const db = fixture(), key = 'fixture-secret'.padEnd(32,'x'), env = {QDB:db,GROWTH_LOOP:'1',GROWTH_SCORER_SECRET:key};
  assert.equal((await growthRoute(request('season/1'),{QDB:db},{})).status,404);
  await launch(db);
  const boardOnly = await growthRoute(request('season/1'),{...env,GROWTH_LANES:'raid,invite'}, {});
  assert.deepEqual((await boardOnly.json()).activeLanes,['raid']);
  assert.equal((await growthRoute(request('resolve',{code:'a'.repeat(32)}),env,{})).status,404);
  assert.equal((await growthRoute(request('effort',effort(),key),env,{})).status,409);
  const preflight = new Request('https://worker.invalid/growth/resolve',{method:'OPTIONS',headers:{origin:'https://newjazzcity.pages.dev'}});
  assert.equal((await growthRoute(preflight,{...env,GROWTH_SHARE:'1'},{})).status,204);
  assert.equal((await growthRoute(request('enroll',{entrant,label:'Member'}),env,{})).status,404);
  assert.equal((await growthRoute(request('enroll',{entrant,label:'Member'},key),env,{})).status,200);
  assert.equal((await growthRoute(request('connection',{principal:entrant},key),env,{})).status,404);
  await assert.rejects(fileEffort(db,effort({entrant:hash(77)}),AT),{status:409});
  assert.equal((await fileEffort(db,effort({eligible:false}),AT)).recorded,true);
  assert.equal((await fileEffort(db,effort(),AT)).recorded,true);
  assert.equal((await fileEffort(db,effort(),AT)).recorded,false);
  assert.equal((await fileEffort(db,effort({receipt:'piece:b',at:AT-1}),AT)).recorded,true);
  const data = await (await growthRoute(request('season/1'),env,{})).json();
  assert.deepEqual(data.entries,[{entrant:'Member',label:'Member',points:10,rank:1}]);
  assert.ok(!JSON.stringify(data).includes(entrant));
  assert.equal(data.decisions.find(x=>x.receipt==='piece:a').points,0);
  assert.equal(data.decisions.find(x=>x.receipt==='piece:b').points,10);
  const contest = effort({lane:'contest',contest:'dec20',receipt:'contest:1',at:AT+1});
  await fileEffort(db,contest,AT+1);
  const judge = name => ({judge:name,attestation:'sig-'+name,reason:'Sound work.',scores:{craft:4,originality:4,fit:4,results:4}});
  await fileEffort(db,{...contest, judgments:['KB','MAD','Flow'].map(judge)},AT+1);
  await assert.rejects(fileEffort(db,{...contest, judgments:[judge('Bucks'),{...judge('MAD'),reason:'Different'}]},AT+1),{status:409});
  const judged = (await readSeason(db)).decisions.find(x=>x.lane==='contest');
  assert.equal(judged.points,0);
  assert.equal(judged.judgments.length,3);
  assert.deepEqual(judged.quality,{average:4,kb:4});
  assert.equal(publicReceipt({music:[{internal:true,status:'complete',job:'x',track:'valid'}]},'track:x'),null);
  assert.deepEqual(publicReceipt({cityJobs:{receipts:[{job:'a',releaseTx:'paid'}]}},'job:a'),{kind:'paid-job'});
});

test('production-shaped canary proves scoring without changing the public board', async (t) => {
  // Pin the clock to the receipt's day: on the real clock this began failing once the date passed the season's filing window.
  t.mock.method(Date,'now',()=>Date.parse('2026-11-24T20:10:00Z'));
  const db=fixture(), key='canary-scorer'.padEnd(32,'x'), entrant=hash(121);
  const env={QDB:db,GROWTH_LOOP:'0',GROWTH_CANARY:'1',GROWTH_LANES:'wear',GROWTH_SCORER_SECRET:key};
  const invoke=(path,body,auth=key)=>growthRoute(new Request('https://worker.invalid/growth/'+path,body?{
    method:'POST',headers:{authorization:'Bearer '+auth},body:JSON.stringify(body)
  }:{}),env,{});
  const body=effort({entrant,lane:'wear',receipt:'wear:fixture',at:Date.parse('2026-11-24T20:00:00Z')});
  assert.equal((await invoke('canary',body,'wrong')).status,404);
  assert.equal((await invoke('canary',body)).status,409);
  await db.prepare('INSERT INTO growth_season_canaries VALUES (?,?)').bind(entrant,AT).run();
  assert.equal((await invoke('canary',{...body,at:body.at+60000})).status,409);
  assert.deepEqual(await (await invoke('canary',body)).json(),{verifiedCanary:true,dryRun:true,lane:'wear',points:1});
  assert.equal((await invoke('season/1')).status,404);
  env.GROWTH_LOOP='1';
  await launch(db);
  const board=await (await invoke('season/1')).json();
  assert.deepEqual(board.entries,[]);
  assert.deepEqual(board.decisions,[]);
});

test('contest points come from accepted source receipts and the real media fingerprint',async(t)=>{
  const db=fixture(), at=Date.parse('2026-12-02T20:00:00Z');
  t.mock.method(Date,'now',()=>at+10000);
  const secret='contest-entrant-fixture'.padEnd(32,'x'), x='4412345678';
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const entrant=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('njc-growth-x-v1\n'+x))).toString('hex');
  const env={QDB:db,GROWTH_LOOP:'1',GROWTH_LANES:'contest,raid',GROWTH_ENTRANT_KEY:secret};
  const read=async()=> (await growthRoute(new Request('https://worker.invalid/growth/season/1'),env,{})).json();
  await launch(db);
  const pending=await read();
  assert.deepEqual(pending.activeLanes,['raid']);
  assert.deepEqual(pending.unavailableLanes,['contest']);
  const run=q=>db.prepare(q).bind().run();
  await run('CREATE TABLE contest_entries(id,cat,x_id,entered_at,wallet,proof,checks,withdrawn,section,ref)');
  await run('CREATE TABLE njc_texel_works(id,cat,sha256,payer,proof_id)');
  const media=hash(141), checks=JSON.stringify({holdsCat:true,jazzOk:true,pfp:{matched:true}});
  await db.prepare('INSERT INTO njc_texel_works VALUES (?,?,?,?,?)').bind('job',1,media,addr(1),'proof').run();
  const insert=async (id,wallet,status) => db.prepare('INSERT INTO contest_entries VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(id,1,x,at+1000,wallet,'proof',checks,status,'works','job').run();
  await insert(1,addr(1),0);
  await insert(2,addr(2),0);
  await insert(3,addr(1),1);
  assert.deepEqual((await read()).decisions,[]);
  await enrollEntrant(db,{entrant,label:'ArtHolder'});
  assert.equal((await read()).entries[0].points,5);
  assert.equal((await read()).decisions[0].receipt,'contest:1');
  // An earlier independently accepted piece and a contest entry for the same media earn points once.
  await fileEffort(db,effort({entrant,media,at}),at);
  const overlap=await read();
  assert.equal(overlap.entries[0].points,10);
  assert.equal(overlap.decisions.find(row=>row.lane==='contest').points,0);
});

test('board-only opens at the season boundary, reads approved lanes and hides every write and share', async t => {
  const db = fixture();
  const key = 'fixture-secret'.padEnd(32, 'x');
  const env = {QDB:db,  GROWTH_BOARD_ONLY:'1', GROWTH_LOOP:'1', GROWTH_SHARE:'1',
    GROWTH_SCORER_SECRET:key, GROWTH_CONNECTOR_SECRET:key, GROWTH_LANES:'piece,invite'};
  const opens = LIVE_START;
  await launch(db, opens);
  const clock = t.mock.method(Date,'now',()=>opens - 1);
  const read = path => worker.fetch(new Request('https://worker.invalid/growth/' + path),env,{});
  assert.equal((await (await read('season/1')).json()).season.status,'pending');
  assert.equal((await (await read('season/1/feed')).json()).season.opensAt,null);
  clock.mock.mockImplementation(()=>opens);
  await enrollEntrant(db,{entrant,label:'Holder'});
  await fileEffort(db,effort({at:opens}),opens);
  await fileEffort(db,effort({lane:'remix',receipt:'remix:a',media:hash(2),sourceMedia:hash(1),at:opens}),opens);
  const board = await (await read('season/1')).json();
  assert.deepEqual(board.activeLanes,['piece']);
  assert.equal(board.entries[0].points,10);
  const feed = await (await read('season/1/feed')).json();
  assert.deepEqual(feed.receipts.map(row=>row.receipt),['piece:a']);
  assert.equal(feed.receipts[0].shareTag,undefined);
  for (const route of ['enroll','effort','connection','share','resolve','revoke','canary','season/1','season/1/feed']) {
    const request = new Request('https://worker.invalid/growth/' + route, {
      method:'POST', headers:{authorization:'Bearer ' + key}, body:'{}'});
    assert.equal((await worker.fetch(request,env,{})).status,404,route);
  }
});

test('public Season 1 scores a verified post from the holder of its paid, proven Cat piece', async t => {
  const open = LIVE_START, at = open + 2000;
  assert.equal(Date.parse(SEASON.closesAt), Date.parse('2026-12-21T00:00:00Z'));
  t.mock.method(Date, 'now', () => at);
  const db = fixture(), key = 'fixture-scorer'.padEnd(32, 'x');
  const secret = 'fixture-entrant'.padEnd(32, 'x'), x = '1234567890';
  const hmac = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const id = Buffer.from(await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode('njc-growth-x-v1\n' + x))).toString('hex');
  const env = {QDB: db, GROWTH_LOOP: '1', GROWTH_LANES: 'piece,raid,wear', GROWTH_SCORER_SECRET: key, GROWTH_ENTRANT_KEY: secret};
  const owner = addr(8), epoch = '7';
  let live = {owner, epoch}, house = false;
  const call = (path, data) => growthRoute(new Request('https://worker.invalid/growth/' + path, data && {
    method: 'POST', headers: {authorization: 'Bearer ' + key}, body: JSON.stringify(data),
  }), env, {controlOf: async () => live, isHouse: () => house});
  const run = q => db.prepare(q).bind().run();
  await launch(db,open);
  await run('CREATE TABLE xlinks(x_user_id TEXT, cat_holder TEXT, wallet TEXT, at INTEGER)');
  await run('CREATE TABLE njc_texel_works(id,cat,holder,epoch,kind,via,sha256,paid_at,done_at,pay_tx,payer,status,pay_checked,proof_id)');
  const work = 'tx_' + 'a'.repeat(24), media = hash(23);
  const [{receipt}] = receiptShares({works:{pieces:[{job:work,status:'proven',proof:{id:'proof'}}]}}, 1);
  await db.prepare('INSERT INTO xlinks VALUES (?,?,?,?)').bind(x, null, owner, open).run();
  await db.prepare('INSERT INTO njc_texel_works VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(work, 1, owner, epoch, 'image', 'holder', media, new Date(open).toISOString(), open/1000+1, '0x'+hash(18), owner, 'proven', 1, 'proof').run();
  const post = {id:'123456789123', author:x, receipt, at, text:'Jazz art #NewJazzCity'};
  const verified = effort({entrant:id, receipt, at, post, cat:1, media:hash(42)});
  assert.equal((await call('enroll', {entrant:id, label:'Holder'})).status, 200);
  assert.equal((await call('effort', {...verified, post:undefined})).status, 400);
  assert.equal((await call('effort', {...verified, post:{...post,text:'#NewJazzCityFake'}})).status, 400);
  assert.equal((await call('effort', {...verified, lane:'remix',post:{...post,sourceReceipt:receipt,sourcePost:post.id}})).status, 409);
  assert.equal((await call('effort', {...verified, cat:2})).status, 409);
  assert.equal((await call('effort', {...verified, entrant:hash(3)})).status, 409);
  house = true;
  assert.equal((await call('effort', verified)).status, 409);
  house = false;
  live = {...live, epoch:'8'};
  assert.equal((await call('effort', verified)).status, 409);
  live = {owner,epoch};
  await db.prepare("UPDATE njc_texel_works SET pay_checked=0").bind().run();
  assert.equal((await call('effort', verified)).status, 409, 'a direct quote must have a checked payment');
  await db.prepare("UPDATE njc_texel_works SET via='proved'").bind().run();
  assert.equal((await call('effort', {...verified, eligible:false, reason:'The post does not meet the lane rules.'})).status, 200);
  assert.equal((await call('effort', verified)).status, 200, 'an attached proof already verifies payment');
  assert.equal((await (await call('effort', verified)).json()).recorded, false);
  const board = await (await call('season/1')).json();
  assert.deepEqual(board.activeLanes, ['piece','wear','raid']);
  assert.equal(board.decisions.find(row => row.points === 0).reason, 'The post does not meet the lane rules.');
  assert.equal(board.entries[0].points, 10);
  const feed = await (await call('season/1/feed')).json();
  assert.deepEqual(feed.receipts.map(row=>row.receipt), [receipt]);
  assert.doesNotMatch(JSON.stringify(feed), new RegExp(x));
  const second = 'tx_' + 'b'.repeat(24), secondReceipt = 'piece:' + second;
  await run('CREATE TABLE growth_cat_social_posts(id,cat,holder,epoch)');
  await db.prepare('INSERT INTO njc_texel_works SELECT ?,cat,holder,epoch,kind,via,?,paid_at,done_at,pay_tx,payer,status,pay_checked,proof_id FROM njc_texel_works WHERE id=?')
    .bind(second,hash(24),work).run();
  const orbio = {...verified, receipt:secondReceipt, post:{...post,id:'123456789124',author:'987654321',receipt:secondReceipt,
    orbio:true,linkedAuthor:x}};
  assert.equal((await call('effort',orbio)).status,409);
  await db.prepare('INSERT INTO growth_cat_social_posts VALUES (?,?,?,?)').bind(orbio.post.id,1,owner,epoch).run();
  assert.equal((await call('effort',orbio)).status,200);

});
