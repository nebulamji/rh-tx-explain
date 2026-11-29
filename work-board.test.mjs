import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWorkCache,projectWorkBoard,readCityWork} from './work-board.mjs';
const now=Date.parse('2026-11-22T05:00:00Z');
const r=(patch={})=>({board:'Claus Jobs',title:'A defined report',pay:'1 USDG',url:'https://claus.si/c/claus-jobs#task=1',...patch});
const cache=jobs=>({at:new Date(now).toISOString(),jobs});
test('credit requests are leads, never jobs or read purchases',()=>{
 const b=projectWorkBoard(cache([r({board:'Priors line board',pay:'income read, 1 USDG (buy it here)'})]),{now});
 assert.equal(b.count,0);assert.equal(b.signals.length,1);assert.equal(b.signals[0].fundingVerified,false);
 assert.equal(b.signals[0].pay,null);
});
test('absolute and conditional deadlines exclude expired rows without deleting history',()=>{
 const b=projectWorkBoard(cache([r({closes:'2026-11-21T11:59:00-05:00'}),
  r({title:'conditional',closes:'second solve or 2026-11-21T01:00:00Z'}),
  r({title:'live',closes:'second solve or 2026-11-26T02:32:17Z'})]),{now});
 assert.equal(b.expired.length,2);assert.equal(b.count,1);assert.equal(b.jobs[0].title,'live');
});
test('existing assignments, restricted participation and free tasks are separate lanes',()=>{
 const b=projectWorkBoard(cache([r({title:'Whole Book (worker: JazzCat #1)'}),r({title:'Third Rerun (claimed generation 2)'}),
  r({title:'Holder-only real-wallet test: stake'}),r({title:'Free contest',pay:'free'})]),{now});
 assert.equal(b.count,0);assert.equal(b.assigned.length,2);assert.equal(b.participation.length,2);
});
test('cache outage, malformed/oversized cache, future and stale snapshots do not become no demand',()=>{
 assert.equal(parseWorkCache('broken'),null);assert.equal(parseWorkCache('x'.repeat(1024*1024+1)),null);
 for(const b of [null,{jobs:[r()]},{at:new Date(now-3600001).toISOString(),jobs:[r()]},{at:new Date(now+60001).toISOString(),jobs:[r()]}]){
  const x=projectWorkBoard(b,{now});assert.equal(x.count,0);assert.equal(x.coverage.cached,'unavailable-or-stale');
 }
});
test('fresh City observation can survive missing cached sources, without claiming market completeness',()=>{
 const x=projectWorkBoard(null,{now,city:{status:'observed',jobs:[r({board:'New Jazz City'})]}});
 assert.equal(x.count,1);assert.equal(x.coverage.city,'observed');assert.equal(x.coverage.completeMarket,false);
});
test('board filtering applies across lanes and exact repeated rows are deduplicated',()=>{
 const a=r();const b=projectWorkBoard(cache([a,a,r({board:'Priors line board'})]),{now,board:'claus'});
 assert.equal(b.count,1);assert.equal(b.signals.length,0);
 assert.throws(()=>projectWorkBoard(null,{now,board:{}}),/filter/);
});
test('bound City source reads public fields only and preserves named-Cat eligibility',async()=>{
 const db={prepare(sql){assert.match(sql,/^SELECT id,title,spec,amount,asset,hire_cat/);assert.doesNotMatch(sql,/UPDATE|signature|\bbody\b/);
  return {all:async()=>({results:[{id:'abcdef012345',title:'For one Cat',spec:'Check a payment',amount:'1',asset:'USDG',hire_cat:3}]})};}};
 const city=await readCityWork(db),b=projectWorkBoard(null,{city,now});assert.equal(b.jobs[0].targetCat,3);assert.ok(!JSON.stringify(b).includes('Check a payment'));
 assert.match(b.jobs[0].eligibility,/Restricted to JazzCat #3/);
 assert.equal((await readCityWork(null)).status,'unavailable');
 assert.equal((await readCityWork({prepare(){throw Error('down');}})).status,'unavailable');
});
test('unsafe and internal links never become clickable public work',()=>{
 for(const url of ['javascript:alert(1)','http://example.com/','https://user:pass@example.com/',
  'https://127.0.0.1/','https://[::1]/','https://private.artofficial.computer/']){
  const b=projectWorkBoard(cache([r({url})]),{now});assert.equal(b.count,0);assert.equal(b.held[0].url,null);
 }
});
test('work lanes: only a lane the poster signed counts; other boards carry none, and the filter lists signed lanes only',async()=>{
 const db={prepare:sql=>({all:async()=>({results:/lane/.test(sql)?[{id:'a1b2c3d4e5f6',title:'Fix the faucet',amount:'2',asset:'USDG',hire_cat:null,lane:'security'}]:[]})})};
 const city=await readCityWork(db);
 assert.equal(city.jobs[0].lane,'security');
 const b=projectWorkBoard(cache([r({title:'AUDIT: confirm or deny the dates of a finished job'}),r({title:'[C30] Bribe a Ledger auditor r2',url:'https://claus.si/c/claus-jobs#task=2'})]),{now,city});
 const by=Object.fromEntries(b.jobs.map(j=>[j.title,j.lane]));
 assert.equal(by['Fix the faucet'],'security');
 assert.equal(by['AUDIT: confirm or deny the dates of a finished job'],null,'no lane guessed from a title');
 assert.ok(!Object.hasOwn(by,'[C30] Bribe a Ledger auditor r2'));
 const sec=projectWorkBoard(cache([r({title:'AUDIT: confirm or deny the dates of a finished job'})]),{now,city,lane:'security'});
 assert.deepEqual(sec.jobs.map(j=>j.title),['Fix the faucet']);
 assert.throws(()=>projectWorkBoard(cache([]),{now,lane:'marketing'}),/lane is/);
 const old={prepare:sql=>({all:async()=>/lane/.test(sql)?Promise.reject(Error('no such column: lane')):({results:[{id:'a1b2c3d4e5f6',title:'Old job',amount:'1',asset:'USDG',hire_cat:null}]})})};
 const c2=await readCityWork(old);
 assert.equal(c2.status,'observed');assert.equal(c2.jobs[0].lane,undefined);
});
test('outside journey: the City is a named source, read with its open count, or marked unavailable; absent when not asked',()=>{
 const on=projectWorkBoard(null,{now,city:{status:'observed',jobs:[r({board:'New Jazz City'}),r({board:'New Jazz City',title:'two'})]}});
 const c=on.sources.find(s=>s.name==='New Jazz City');
 assert.equal(c.ok,true);assert.equal(c.rows,2);assert.equal(c.read,'https://newjazzcity.pages.dev/api/jobs');assert.match(c.bounties,/relay/);
 const off=projectWorkBoard(null,{now,city:{status:'unavailable',jobs:[]}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(off.ok,false);assert.equal(off.rows,0);assert.equal(off.error,'unavailable');
 const zero=projectWorkBoard(null,{now,city:{status:'observed',jobs:[]}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(zero.ok,true);assert.equal(zero.rows,0,'read, 0 open: distinguishable from not read');
 assert.equal(projectWorkBoard(null,{now}).sources.some(s=>s.name==='New Jazz City'),false);
});
test('outside journey: a City Job inside the first look counts as open and held, with the time it is listed for everyone',()=>{
 const job=r({board:'New Jazz City',title:'Job 3'}),seenAt=now-60*60_000;
 const firstSeen={[JSON.stringify([job.board,job.url,job.title])]:seenAt};
 const b=projectWorkBoard(null,{now,city:{status:'observed',jobs:[job]},firstSeen});
 assert.equal(b.count,0,'withheld from a non-holder');
 const c=b.sources.find(s=>s.name==='New Jazz City');
 assert.equal(c.rows,1);assert.equal(c.held,1);assert.equal(c.nextOpensAt,new Date(seenAt+6*60*60_000).toISOString());
 const h=projectWorkBoard(null,{now,city:{status:'observed',jobs:[job]},firstSeen,holder:{tier:{name:'Member'}}});
 assert.equal(h.count,1);assert.equal(h.sources.find(s=>s.name==='New Jazz City').held,undefined,'a holder sees it: nothing held');
});
test('City source (Codex review): two held jobs report when the NEXT one opens; a lane filter changes neither rows nor held',()=>{
 const a=r({board:'New Jazz City',title:'Job A',lane:'build'}),b=r({board:'New Jazz City',title:'Job B',lane:'qa'}),k=x=>JSON.stringify([x.board,x.url,x.title]);
 const firstSeen={[k(a)]:now-60*60_000,[k(b)]:now-5*60*60_000};
 const all=projectWorkBoard(null,{now,city:{status:'observed',jobs:[a,b]},firstSeen}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(all.held,2);assert.equal(all.nextOpensAt,new Date(now-5*60*60_000+6*60*60_000).toISOString(),'the earlier-seen job opens first');
 const qa=projectWorkBoard(null,{now,city:{status:'observed',jobs:[a,b]},firstSeen,lane:'qa'});
 const c=qa.sources.find(s=>s.name==='New Jazz City');
 assert.equal(c.rows,2);assert.equal(c.held,2,'held counted over the same rows as rows, not the filtered listing');
 assert.equal(qa.count,0);
});
test('City source (Codex review round 2): open counts only rows the board projects as work; rows keeps the raw count',()=>{
 const job=r({board:'New Jazz City',title:'Job A'}),assigned=r({board:'New Jazz City',title:'worker: Cat #1 round'});
 const c=projectWorkBoard(null,{now,city:{status:'observed',jobs:[job,assigned]}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(c.rows,2);assert.equal(c.open,1,'the assigned row is not open work');
 const off=projectWorkBoard(null,{now,city:{status:'unavailable',jobs:[]}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(off.open,0);
});
test('City source (Codex review round 4): a swarm job past its entry deadline is expired, not open',async()=>{
 const now=Date.now(),h=3600e3,rows=[{id:'aaaaaaaaaaa1',title:'Swarm A',amount:'5',asset:'USDG',mode:'swarm',created:now-50*h,expiry_hours:48},
  {id:'aaaaaaaaaaa2',title:'Swarm B',amount:'5',asset:'USDG',mode:'swarm',created:now-h,expiry_hours:48},{id:'aaaaaaaaaaa3',title:'Plain',amount:'5',asset:'USDG',created:now-50*h,expiry_hours:48}];
 const city=await readCityWork({prepare:()=>({all:async()=>({results:rows})})});
 const b=projectWorkBoard(null,{now,city}),c=b.sources.find(s=>s.name==='New Jazz City');
 assert.equal(c.rows,3);assert.equal(c.open,2,'the closed swarm job is not open');
 assert.ok(b.expired.some(r=>r.title==='Swarm A'),'it projects as expired');
 assert.ok(b.jobs.some(r=>r.title==='Swarm B')&&b.jobs.some(r=>r.title==='Plain'),'an open swarm and a plain job (no swarm deadline) stay open');
});
test('City source (Codex review round 5): a held job that closes before its first look ends sets no release time',()=>{
 const now=Date.now(),h=3600e3,short=r({board:'New Jazz City',title:'Swarm short',closes:new Date(now+h).toISOString()}),k=x=>JSON.stringify([x.board,x.url,x.title]);
 const alone=projectWorkBoard(null,{now,city:{status:'observed',jobs:[short]},firstSeen:{[k(short)]:now-h}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(alone.held,1);assert.equal(alone.nextOpensAt,undefined,'no promise for a job that will be closed');
 const later=r({board:'New Jazz City',title:'Plain later'});
 const both=projectWorkBoard(null,{now,city:{status:'observed',jobs:[short,later]},firstSeen:{[k(short)]:now-5*h,[k(later)]:now-h}}).sources.find(s=>s.name==='New Jazz City');
 assert.equal(both.held,2);assert.equal(both.nextOpensAt,new Date(now-h+6*h).toISOString(),'the time comes from the job that will still be open');
});
