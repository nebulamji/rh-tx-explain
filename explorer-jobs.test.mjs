import test from 'node:test';
import assert from 'node:assert/strict';
import {holderView,boardAccess} from './explorer-jobs.mjs';
import worker from './worker.mjs';
import {readCityWork,projectWorkBoard} from './work-board.mjs';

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

test('anonymous REST and MCP return a wallet step even after first look expires',async()=>{
  const env={OUTSIDE_WORK:'on',EXPLORER_JOBS:'on'},ctx={waitUntil(){}};
  for(const path of ['/jobs?format=json','/jobs/outside']){
    const r=await worker.fetch(new Request('https://example.org'+path),env,ctx);
    assert.equal(r.status,403);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
  }
  const r=await worker.fetch(new Request('https://example.org/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'jobs_board',arguments:{}}})}),env,ctx);
  const result=(await r.json()).result;
  assert.match(result.content[0].text,/wallet/i);
  assert.ok(!result.structuredContent?.jobs);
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

test('both market-entry formats remain private and explain holder-only work',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(null,{status:503}));
  for (const accept of ['application/json','text/html']) {
    const request=new Request('https://example.org/entry?id=1',{headers:{accept}});
    const response=await worker.fetch(request,{EXPLORER_JOBS:'on'},{waitUntil(){}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    if (accept==='application/json') assert.equal((await response.json()).work.accessRequired,true);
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
