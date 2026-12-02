import test from 'node:test';
import assert from 'node:assert/strict';
import {swapDestinations} from './network-send-check.mjs';
const scope={chain:'8453',from:'0x'+'3'.repeat(40),to:'0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff',swapToken:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'};
test('standalone destination check refuses an unknown chain, wrong token or target, and never treats a failed read as verified',async()=>{
  const noRead=()=>{throw Error('unexpected RPC')};
  assert.equal((await swapDestinations({...scope,swapToken:scope.from},noRead)).verdict,'BLOCKED');
  assert.equal((await swapDestinations({...scope,to:scope.from},noRead)).verdict,'BLOCKED');
  await assert.rejects(swapDestinations({...scope,chain:'solana'},noRead),/supported network/);
  await assert.rejects(swapDestinations(scope,async()=>Response.json([{id:0,result:'0x1'},{id:1,result:null}])),/latest block/);
  await assert.rejects(swapDestinations(scope,async()=>new Response('',{status:503})),/unavailable/);
});

test('unchanged token proxy bytecode cannot mask a changed implementation',async()=>{
  const head={number:'0x17',hash:'0x'+'a'.repeat(64),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)};
  const env=async(_,init)=>Response.json(JSON.parse(init.body).map(({id,method})=>({id,result:method==='eth_chainId'?'0x2105':method==='eth_getBlockByNumber'?head:method==='eth_getStorageAt'?'0x'+'0'.repeat(24)+'3'.repeat(40):'0x01'})));
  await assert.rejects(swapDestinations(scope,env),/different implementation/);
});

test('HTTP and MCP contract checks never request or consume another holder’s allowance',async()=>{
  const {default:worker}=await import('./worker.mjs');
  const supplied={...scope,swapToken:scope.from},url='https://example.com',env={};
  const http=await worker.fetch(new Request(url+'/x402/send-check?'+new URLSearchParams(supplied)),env,{});
  assert.equal(http.status,200);assert.equal((await http.json()).verdict,'BLOCKED');
  const request=new Request(url+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'run_tool',arguments:{name:'send_check',arguments:supplied}}})});
  const result=(await (await worker.fetch(request,env,{})).json()).result;
  assert.equal(result.structuredContent.verdict,'BLOCKED');assert.equal(result.structuredContent.paidWith,undefined);
});
