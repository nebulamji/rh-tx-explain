import test from 'node:test';
import assert from 'node:assert/strict';
import {marketRead,marketCapabilities,QHOOKS_MCP,SOLANA_RPC} from './markets.mjs';
const mint='So11111111111111111111111111111111111111112';
const token='0x'+'a'.repeat(40);
const response=result=>Response.json({jsonrpc:'2.0',id:1,result});
test('capabilities separate chain coverage and confer no bridge or execution',()=>{
 const c=marketCapabilities();assert.deepEqual(c.networks.map(n=>n.network),['rh','base','bnb','eth','arb','solana','hyperliquid']);assert.deepEqual(c.networks.find(n=>n.network==='solana').reads,['asset','launches']);assert.deepEqual(c.networks.find(n=>n.network==='rh').reads,['launches','asset','agent','pairs']);assert.deepEqual(c.networks.find(n=>n.network==='base').reads,['launches','asset','agent']);assert.deepEqual(c.networks[2].reads,['asset','agent']);assert.equal(c.execution,false);assert.equal(c.bridge,false);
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
test('wrong-chain identifiers, Solana launches with an asset, pairs off Robinhood Chain and extra inputs refuse before IO',async()=>{
 for(const args of [{network:'rh',view:'asset',asset:mint},{network:'solana',view:'asset',asset:token},{network:'solana',view:'launches',asset:mint},
 {network:'solana',view:'launches',limit:21},{network:'solana',view:'pairs'},{network:'base',view:'pairs'},{network:'rh',view:'pairs',asset:token},{network:'rh',view:'pairs',limit:1},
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

const rpcFixture=answers=>async(url,init)=>{const calls=JSON.parse(init.body);return new Response(JSON.stringify(calls.map(c=>{const r=answers(c);return r===undefined?{jsonrpc:'2.0',id:c.id,error:{code:3,message:'revert'}}:{jsonrpc:'2.0',id:c.id,result:r};})),{headers:{'content-type':'application/json'}});};
const str=t=>{const h=Buffer.from(t).toString('hex');return '0x'+(32).toString(16).padStart(64,'0')+t.length.toString(16).padStart(64,'0')+h.padEnd(64,'0');};
test('BNB/Ethereum/Arbitrum asset reads come from public RPC with exact ERC-20 detail and no execution',async()=>{
 const fetcher=rpcFixture(c=>c.method==='eth_getCode'?'0x6080':c.method==='eth_blockNumber'?'0x10':({'0x06fdde03':str('Wrapped BNB'),'0x95d89b41':str('WBNB'),'0x313ce567':'0x'+'12'.padStart(64,'0'),'0x18160ddd':'0x'+'64'.padStart(64,'0')})[c.params[0].data]);
 const r=await marketRead({network:'bnb',view:'asset',asset:'0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'},{fetcher,clock:()=>0});
 assert.equal(r.chainId,56);assert.equal(r.data.symbol,'WBNB');assert.equal(r.data.decimals,18);assert.equal(r.data.totalSupplyAtoms,'100');assert.equal(r.execution,false);assert.equal(r.bridge,false);
 await assert.rejects(marketRead({network:'bnb',view:'asset',asset:'0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'},{fetcher:rpcFixture(c=>c.method==='eth_getCode'?'0x':undefined)}),/No ERC-20/);
 await assert.rejects(marketRead({network:'bnb',view:'launches',limit:1}),/RH\/Base/);
});
test('view=agent reads an ERC-8004 id on that chain only',async()=>{
 const holder='0x'+'00'.repeat(12)+'89e9e1ab11dd1b138b1dce6d6a4a0926aafd5029';
 const fetcher=rpcFixture(c=>({'0x6352211e':holder,'0x00339509':holder,'0xc87b56dd':str('https://x/card.json')})[c.params[0].data.slice(0,10)]);
 const r=await marketRead({network:'base',view:'agent',agent:'1'},{fetcher,clock:()=>0});
 assert.equal(r.data.holder,'0x89e9e1ab11dd1b138b1dce6d6a4a0926aafd5029');assert.equal(r.data.agentURI,'https://x/card.json');assert.equal(r.data.registry,'eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432');
 await assert.rejects(marketRead({network:'solana',view:'agent',agent:'1'}),/EVM/);
 await assert.rejects(marketRead({network:'base',view:'agent',agent:'0'}),/required/);
 await assert.rejects(marketRead({network:'eth',view:'agent',agent:'5'},{fetcher:rpcFixture(()=>undefined)}),/No ERC-8004/);
});
