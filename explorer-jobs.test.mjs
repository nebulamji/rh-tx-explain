import test from 'node:test';
import assert from 'node:assert/strict';
import {holderView,boardAccess} from './explorer-jobs.mjs';
import worker from './worker.mjs';
import {readCityWork,projectWorkBoard,workKey} from './work-board.mjs';

test('published City payouts lead, then comparable USDG value, then original token groups',async()=>{
  const base={amount:'50',asset:'USDG',asset_token:'0x5fc5360d0400a0fd4f2af552add042d716f1d168',poster:'0xc13d826a266c798062fbdf9376761fbea42c3ad0',status:'open'};
  const db={prepare:()=>({bind:()=>({first:async()=>({units:200000000})}),all:async()=>({results:['Moth','Suited Apes','Other','Small'].map((title,i)=>({...base,title,id:String(i).padStart(12,'0'),amount:['50','50','99','1'][i]}))})})};
  const city=await readCityWork(db,async ()=>'200000000');
  const partial=await readCityWork(db,async ()=>'199999999');
  assert.ok(partial.jobs.every(job=>!job.featured));
  const rows=Array.from({length:6},(_,i)=>({board:i%2?'Tokyo Futuro':'Nomad bounties',title:'Job '+i,url:'https://example.com/'+i,pay:(i+1)+' ZENI',valueUSDG:1000,featured:true}));
  const b=projectWorkBoard({at:new Date().toISOString(),jobs:rows,sources:[]},{city,holder:{}});
  const full=holderView(b,'cat');
  assert.deepEqual(full.jobs.slice(0,4).map(j=>j.title),['Moth','Suited Apes','Other','Small']);
  assert.equal(full.count,10);
  assert.deepEqual(holderView(b,'jazz').jobs.map(j=>j.title),['Moth','Suited Apes','Other','Small','Job 5']);
  const scoped=holderView(b,'jazz',{scope:{boards:['Nomad bounties'],sources:['Nomad bounties']}});
  assert.equal(scoped.count,0);
  assert.deepEqual(scoped.signals,[]);
});

// jazz-bot plan 12-09 ("jobs for any agent"): a guest reads the board. Never an early job, never more than the five a $JAZZ holder gets.
const guestWorld=()=>{
  const jobs=Array.from({length:7},(_,i)=>({board:'Tokyo Futuro',title:'Job '+i,url:'https://example.com/'+i,pay:(i+1)+' ZENI'}));
  const work=JSON.stringify({at:new Date().toISOString(),jobs,sources:[{name:'Tokyo Futuro',ok:true,rows:7}]});
  return {env:{OUTSIDE_WORK:'off',EXPLORER_JOBS:'on',USAGE:{get:async k=>k.startsWith('jobs:board:')?work:null,put:async()=>{},list:async()=>({keys:[],list_complete:true})}},ctx:{waitUntil(){}}};
};
test('a guest reads the board: five jobs, marked as the guest board, never cached for others',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  const {env,ctx}=guestWorld();
  for(const path of ['/jobs?format=json','/jobs/outside']){
    if(path==='/jobs/outside') env.OUTSIDE_WORK='on';
    const r=await worker.fetch(new Request('https://example.org'+path),env,ctx), b=await r.json();
    assert.equal(r.status,200,path);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    assert.equal(b.access,'guest'); assert.equal(b.schema,'njc-work-board/v2'); assert.match(b.guest,/JazzCat holder sees the whole board/);
    assert.equal(b.jobs.length,path==='/jobs/outside'?0:5); assert.equal(b.firstLook.holder,false); assert.equal(b.firstLook.early,0);
    for(const lane of ['signals','assigned','held','expired','participation']) assert.deepEqual(b[lane],[],lane);
  }
  const r=await worker.fetch(new Request('https://example.org/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'jobs_board',arguments:{}}})}),env,ctx);
  const result=(await r.json()).result;
  assert.ok(!result.isError); assert.equal(result.structuredContent.access,'guest'); assert.match(result.content[0].text,/JazzCat holder sees the whole board/);
});
test('the guest board is the five a $JAZZ holder gets, without the new ones held for holders',()=>{
  const now=Date.now(),rows=Array.from({length:8},(_,i)=>({board:'Tokyo Futuro',title:'Job '+i,url:'https://example.com/'+i,pay:(i+1)+' ZENI'}));
  const cache={at:new Date(now).toISOString(),jobs:rows,sources:[]};
  const all=projectWorkBoard(cache,{now,holder:{}}).jobs,firstSeen=Object.fromEntries(all.map(r=>[workKey(r),r.title==='Job 7'?now-60000:now-86400000]));
  const jazz=holderView(projectWorkBoard(cache,{now,holder:{},firstSeen}),'jazz'),guest=holderView(projectWorkBoard(cache,{now,firstSeen}),'guest');
  assert.deepEqual(jazz.jobs.map(j=>j.title),['Job 7','Job 6','Job 5','Job 4','Job 3']);
  assert.deepEqual(guest.jobs.map(j=>j.title),['Job 6','Job 5','Job 4','Job 3','Job 2'],'the new job is the holders\u0027 for now');
  assert.equal(guest.access,'guest');assert.equal(guest.firstLook.held,1);
  assert.ok(!('guest' in jazz));
  assert.throws(()=>holderView(projectWorkBoard(cache,{now}),'stranger'),/holders/);
});
test('a refused key reads the guest board; a check that could not be made is still an error',async t=>{
  let status=403;
  t.mock.method(globalThis,'fetch',async url=>String(url).includes('/api/explorer/access')?new Response('{}',{status}):new Response(null,{status:503}));
  const {env,ctx}=guestWorld(),ask=()=>worker.fetch(new Request('https://example.org/jobs?format=json',{headers:{'x-jazz-holder':'jce_'+'a'.repeat(64)}}),env,ctx);
  assert.equal((await (await ask()).json()).access,'guest');
  status=503;const r=await ask();assert.equal(r.status,503);assert.match((await r.json()).error,/unavailable/);
});

test('uses only the holder credential and stops on an unavailable verifier',async t=>{
  let status=200;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(new URL(url).origin,'https://newjazzcity.pages.dev');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.get('cookie'),'njc_explorer=fixture');
    assert.equal(init.headers.has('authorization'),false);
    return Response.json({tier:'cat'},{status});
  });
  const authorization='Bearer jc_fixture';
  assert.equal(await boardAccess(new Request('https://example.org/jobs',{headers:{authorization}})),null);
  const req=new Request('https://example.org/jobs',{headers:{cookie:'unrelated=no; njc_explorer=fixture',authorization}});
  assert.equal((await boardAccess(req)).tier,'cat');
  status=503;
  await assert.rejects(()=>boardAccess(req),/unavailable/);
});

test('both market-entry formats remain private and read the guest board',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(null,{status:503}));
  for (const accept of ['application/json','text/html']) {
    const request=new Request('https://example.org/entry?id=1',{headers:{accept}});
    const response=await worker.fetch(request,{EXPLORER_JOBS:'on'},{waitUntil(){}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    if (accept==='application/json') assert.notEqual((await response.json()).work.accessRequired,true);   // the guest board, not a sign-in wall (12-09)
  }
});

test('unknown amounts cannot displace parseable offers from the selection',()=>{
  const jobs=['see brief','5 ZENI','3 ZENI'].map((pay,i)=>({title:'Job '+i,board:'Tokyo Futuro',pay,url:'https://example.org/'+i}));
  assert.deepEqual(holderView({jobs,sources:[]},'jazz').jobs.map(j=>j.pay),['5 ZENI','3 ZENI','see brief']);
});

test('relay uses its own first look, and poster-written rows use the board text filter',async t=>{
  const {relayListings}=await import('./explorer-jobs.mjs');
  const opened=Date.UTC(2026,10,29);
  const relay={status:'open',id:'r',opensAt:new Date(opened).toISOString(),firstLook:[{hours:2,who:'JazzCat holders'},{after:2,who:'JazzCat holders and holders of 100K+ $JAZZ'}],
    legs:[{id:'ok',title:'Deliver art',reward:'50 USDG'},{id:'bad',title:'Commit fraud',reward:'100 USDG'}]};
  t.mock.method(globalThis,'fetch',async()=>Response.json({schema:'njc-relay/v1',relays:[relay]}));
  assert.equal((await relayListings('jazz',opened+7199999)).length,0);
  assert.deepEqual((await relayListings('jazz',opened+7200000)).map(x=>x.title),['Deliver art']);
  assert.equal((await relayListings('cat',opened)).length,1);
  assert.equal((await relayListings('jazz',opened,async()=>'headliner')).length,1);
  assert.equal((await relayListings('jazz',opened,async()=>'bandleader')).length,0);
  assert.equal((await relayListings('jazz',opened+900000,async()=>'bandleader')).length,1);
});

test('a new qualifying wallet gets its board without the early listing privilege',async t=>{
  const req=new Request('https://example.org/jobs',{headers:{cookie:'njc_explorer=test'}});
  let firstLook=false;
  t.mock.method(globalThis,'fetch',async()=>Response.json({tier:'jazz',eligibilityVersion:2,firstLook}));
  assert.deepEqual(await boardAccess(req),{tier:'jazz',eligibilityVersion:2,firstLook:false});
  firstLook=true;assert.equal((await boardAccess(req)).firstLook,true);
});
