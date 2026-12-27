import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
const request=(path,body)=>worker.fetch(new Request('https://fixture.example'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined),{},{});
test('HTTP/MCP capabilities match and new tools retain old catalogue',async()=>{
 const h=await (await request('/markets/capabilities')).json();
 const m=await (await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'market_capabilities',arguments:{}}})).json();
 assert.deepEqual(h,m.result.structuredContent);
 const list=await (await request('/mcp?full=1&actions=on',{jsonrpc:'2.0',id:1,method:'tools/list'})).json();
 const names=list.result.tools.map(t=>t.name);for(const name of ['market_read','market_capabilities','income_read','job_receipt','city_economics','qhooks_trade'])assert(names.includes(name));
});
test('HTTP refuses duplicate and unknown query arguments before fetching',async()=>{
 const save=globalThis.fetch;globalThis.fetch=()=>assert.fail('No provider IO');
 try{for(const path of ['/markets?network=rh&network=base&view=launches','/markets?network=solana&view=pairs','/markets?network=solana&view=launches&asset=x',
 '/markets?network=base&view=launches&limit=1.5','/markets/capabilities?secret=1']){
  const r=await request(path);assert.equal(r.status,400);assert.equal((await r.json()).execution,false);
 }}finally{globalThis.fetch=save;}
});
test('actual MCP read returns attributed provider data and never signs',async()=>{
 const save=globalThis.fetch;globalThis.fetch=async()=>Response.json({jsonrpc:'2.0',id:1,result:{structuredContent:{launches:[]}}});
 try{
  const r=await (await request('/mcp',{jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'market_read',arguments:{network:'base',view:'launches'}}})).json();
  assert.equal(r.id,7);assert.equal(r.result.structuredContent.network,'base');assert.equal(r.result.structuredContent.execution,false);
  assert.equal(r.result.structuredContent.spendingAuthority,false);
 }finally{globalThis.fetch=save;}
});
