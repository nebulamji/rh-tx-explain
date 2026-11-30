import test from 'node:test';
import assert from 'node:assert/strict';
import {holderView,boardAccess} from './explorer-jobs.mjs';
import worker from './worker.mjs';
import {readCityWork,projectWorkBoard} from './work-board.mjs';

test('published City payouts lead, then comparable USDG value, then original token groups',async()=>{
  const base={amount:'50',asset:'USDG',asset_token:'0x5fc5360d0400a0fd4f2af552add042d716f1d168',poster:'0xc13d826a266c798062fbdf9376761fbea42c3ad0',agreement:0,funded_block:234};
  const city=await readCityWork({prepare:()=>({all:async()=>({results:['Moth','Suited Apes','Other','Small'].map((title,i)=>({...base,title,id:String(i).padStart(12,'0'),amount:['50','50','99','1'][i]}))})})});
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
  const env={OUTSIDE_WORK:'on'},ctx={waitUntil(){}};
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
    return Response.json({tier:'cat'},{status});
  });
  const req=new Request('https://example.org/jobs',{headers:{cookie:'unrelated=no; njc_explorer=fixture'}});
  assert.equal((await boardAccess(req)).tier,'cat');
  status=503;
  await assert.rejects(()=>boardAccess(req),/unavailable/);
});
