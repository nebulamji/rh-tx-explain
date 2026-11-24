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
 const db={prepare(sql){assert.match(sql,/^SELECT id,title,amount,asset,hire_cat/);assert.doesNotMatch(sql,/UPDATE|signature|spec|\bbody\b/);
  return {all:async()=>({results:[{id:'abcdef012345',title:'For one Cat',amount:'1',asset:'USDG',hire_cat:3}]})};}};
 const city=await readCityWork(db),b=projectWorkBoard(null,{city,now});assert.equal(b.jobs[0].targetCat,3);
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
test('work lanes: a City Job keeps its signed lane, other boards get one from the title, and the board filters by lane',async()=>{
 const db={prepare:sql=>({all:async()=>({results:/lane/.test(sql)?[{id:'a1b2c3d4e5f6',title:'Fix the faucet',amount:'2',asset:'USDG',hire_cat:null,lane:'security'}]:[]})})};
 const city=await readCityWork(db);
 assert.equal(city.jobs[0].lane,'security');
 const b=projectWorkBoard(cache([r({title:'Audit the vault contract'}),r({title:'Write tests for the CLI',url:'https://claus.si/c/claus-jobs#task=2'}),
  r({title:'Watch mentions and alert on scams',url:'https://claus.si/c/claus-jobs#task=3'}),r({title:'Design a logo',url:'https://claus.si/c/claus-jobs#task=4'})]),{now,city});
 const by=Object.fromEntries(b.jobs.map(j=>[j.title,[j.lane,j.laneSource]]));
 assert.deepEqual(by['Fix the faucet'],['security','poster'],'the poster\'s lane wins over the title');
 assert.deepEqual(by['Audit the vault contract'],['security','title']);
 assert.deepEqual(by['Write tests for the CLI'],['qa','title']);
 assert.deepEqual(by['Watch mentions and alert on scams'],['monitor','title']);
 assert.deepEqual(by['Design a logo'],['build','title']);
 const sec=projectWorkBoard(cache([r({title:'Audit the vault contract'}),r({title:'Design a logo',url:'https://claus.si/c/claus-jobs#task=4'})]),{now,city,lane:'security'});
 assert.deepEqual(sec.jobs.map(j=>j.lane),['security','security']);
 assert.throws(()=>projectWorkBoard(cache([]),{now,lane:'marketing'}),/lane is/);
 // A database without the lane column still answers.
 const old={prepare:sql=>({all:async()=>/lane/.test(sql)?Promise.reject(Error('no such column: lane')):({results:[{id:'a1b2c3d4e5f6',title:'Old job',amount:'1',asset:'USDG',hire_cat:null}]})})};
 const c2=await readCityWork(old);
 assert.equal(c2.status,'observed');assert.equal(c2.jobs[0].lane,undefined);
});
