import test from 'node:test';
import assert from 'node:assert/strict';
import {marketRead,marketCapabilities,QHOOKS_MCP,SOLANA_RPC} from './markets.mjs';
const mint='So11111111111111111111111111111111111111112';
const token='0x'+'a'.repeat(40);
const response=result=>Response.json({jsonrpc:'2.0',id:1,result});
test('capabilities separate chain coverage and confer no bridge or execution',()=>{
 const c=marketCapabilities();assert.deepEqual(c.networks.map(n=>n.network),['rh','base','solana']);assert.deepEqual(c.networks[2].reads,['asset']);assert.equal(c.execution,false);assert.equal(c.bridge,false);
 assert.throws(()=>marketCapabilities({network:'rh'}));
});
test('RH/Base source calls bind exact chain and bounded inputs',async()=>{
 for(const [network,chain] of [['rh','4663'],['base','8453']]){
  const r=await marketRead({network,view:'launches',limit:3},{fetcher:async(url,init)=>{
   assert.equal(url,QHOOKS_MCP);assert.equal(init.redirect,'manual');const b=JSON.parse(init.body);assert.equal(b.params.name,'list_launches');assert.deepEqual(b.params.arguments,{chain,limit:3});return response({content:[{type:'text',text:'{"launches":[]}'}]});
  }});assert.equal(r.network,network);assert.equal(r.execution,false);assert.equal(r.portfolioComplete,false);
 }
});
test('Solana mint supply remains exact integer atoms and RPC-context evidence',async()=>{
 const r=await marketRead({network:'solana',view:'asset',asset:mint},{fetcher:async(url,init)=>{
  assert.equal(url,SOLANA_RPC);assert.equal(JSON.parse(init.body).method,'getAccountInfo');assert.deepEqual(JSON.parse(init.body).params,[mint,{encoding:'jsonParsed',commitment:'finalized'}]);return response({context:{slot:100},value:{owner:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',data:{parsed:{type:'mint',info:{supply:'18446744073709551615',decimals:9,uiAmount:1}}}}});
 }});assert.equal(r.data.supplyAtoms,'18446744073709551615');assert.equal(r.data.uiAmount,undefined);assert.equal(r.data.independentlyVerified,false);
});
test('wrong-chain identifiers, unsupported Solana launches and extra inputs refuse before IO',async()=>{
 for(const args of [{network:'rh',view:'asset',asset:mint},{network:'solana',view:'asset',asset:token},{network:'solana',view:'launches'},
 {network:'base',view:'launches',limit:0},{network:'rh',view:'launches',limit:21},{network:'rh',view:'asset',asset:token,url:'https://private.example'},
 {network:'rh',view:'asset',asset:token,limit:1},{network:'rh',view:'launches',asset:token}])await assert.rejects(marketRead(args,{fetcher:()=>assert.fail('No IO')}));
});
test('errors, redirects, response bounds and conflicting mirrors are not reads',async()=>{
 const args={network:'base',view:'asset',asset:token};
 for(const fetcher of [async()=>Response.json({jsonrpc:'2.0',id:1,error:{code:1}}),async()=>new Response('no',{status:429}),
 async()=>response({content:[{type:'text',text:'{"error":"unavailable"}'}]}),
 async()=>response({structuredContent:{ok:true},content:[{type:'text',text:'{"ok":false}'}]}),
 async()=>new Response('x'.repeat(262145),{headers:{'content-type':'application/json'}}),
 async()=>Response.json({jsonrpc:'2.0',id:2,result:{ok:true}})])await assert.rejects(marketRead(args,{fetcher}));
});
test('malformed Solana supply is not normalized to zero',async()=>{
 await assert.rejects(marketRead({network:'solana',view:'asset',asset:mint},{fetcher:async()=>response({context:{slot:1},value:{amount:10,decimals:9}})}));
});

test('edge-compatible manual redirects are refused without following Location',async()=>{
 let calls=0;
 await assert.rejects(marketRead({network:'base',view:'launches'},{fetcher:async(url,init)=>{calls++;assert.equal(url,QHOOKS_MCP);assert.equal(init.redirect,'manual');return new Response(null,{status:302,headers:{location:'https://not-followed.example'}});}}));
 assert.equal(calls,1);
});
