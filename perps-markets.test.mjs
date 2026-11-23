import test from 'node:test';
import assert from 'node:assert/strict';
import {perpsMarketRead,HL_INFO} from './perps-markets.mjs';
import {marketRead,marketCapabilities,MARKET_TOOLS} from './markets.mjs';
import worker from './worker.mjs';
const now=100000,ctx=()=>({markPx:'1724.2',oraclePx:'1725.32',midPx:'1724.25',funding:'-0.0000085918',openInterest:'609524.6159999998',dayNtlVlm:'589463895.8573800325'});
const meta=()=>[{universe:[{name:'BTC',szDecimals:5,maxLeverage:40,isDelisted:true},{name:'ETH',szDecimals:4,maxLeverage:25},{name:'kPEPE',szDecimals:0,maxLeverage:10}]},[ctx(),ctx(),ctx()]];
const book=()=>({coin:'ETH',time:now,levels:[[{px:'1724.2',sz:'0.1',n:1}],[{px:'1724.3',sz:'0.2',n:2}]]});
const fixture=(patch={})=>async(url,opts)=>{assert.equal(url,HL_INFO);assert.equal(opts.redirect,'manual');assert.equal(opts.credentials,'omit');assert.equal(opts.headers.authorization,undefined);const q=JSON.parse(opts.body);assert(!q.user);assert(['metaAndAssetCtxs','l2Book'].includes(q.type));return Response.json(q.type==='metaAndAssetCtxs'?(patch.meta??meta()):(patch.book??book()));};
test('seventh market surface is native perps data, not HyperEVM, signing or a bridge',()=>{
 const c=marketCapabilities(),hl=c.networks.find(n=>n.network==='hyperliquid');assert.equal(c.networks.length,7);assert.equal(hl.chainId,null);assert.deepEqual(hl.reads,['perps']);assert.equal(c.execution,false);assert.equal(c.bridge,false);
 const t=MARKET_TOOLS.find(t=>t.name==='market_read');assert(t.inputSchema.properties.network.enum.includes('hyperliquid'));assert(t.inputSchema.properties.view.enum.includes('perps'));
});
test('list keeps original native asset index and exact strings, excludes delisted entries without reindexing',async()=>{
 const r=await marketRead({network:'hyperliquid',view:'perps',limit:1},{fetcher:fixture(),clock:()=>now});assert.equal(r.data.markets[0].assetIndex,1);assert.equal(r.data.markets[0].coin,'ETH');assert.equal(r.data.universeCount,3);assert.equal(r.data.completeUniverseReturned,false);
 assert.equal(r.data.markets[0].fundingRateRaw,'-0.0000085918');assert.equal(r.data.fundingPeriodNormalized,false);assert.equal(r.data.allInTradingCostsKnown,false);
 for(const k of ['execution','spendingAuthority','bridge','portfolioComplete','independentlyVerified'])assert.equal(r[k],false);
});
test('exact native symbol returns attributed first-five-level book, never an executable quote',async()=>{
 const r=await perpsMarketRead({network:'hyperliquid',view:'perps',asset:'ETH'},{fetcher:fixture(),clock:()=>now});assert.equal(r.data.orderbook.sourceTime,now);assert.equal(r.data.orderbook.ageMs,0);assert.deepEqual(r.data.orderbook.levels[0],[{price:'1724.2',size:'0.1'}]);assert.equal(r.data.markPriceIsNotFillPrice,true);
 const r2=await perpsMarketRead({network:'hyperliquid',view:'perps',limit:2},{fetcher:fixture(),clock:()=>now});assert.equal(r2.data.markets[1].coin,'kPEPE');
});
test('unknown/private fields, unsupported views and chain aliases refuse before network IO',async()=>{
 for(const args of [{network:'hyperliquid',view:'asset',asset:'ETH'},{network:'eth',view:'perps'},{network:'hyperliquid',view:'perps',asset:'0x'+'ab'.repeat(20)},{network:'hyperliquid',view:'perps',user:'0x'+'ab'.repeat(20)},{network:'hyperliquid',view:'perps',asset:'ETH',limit:1},{network:'hyperliquid',view:'perps',limit:21},{network:'hyperliquid',view:'perps',url:'https://bad.example'},{network:'hyperliquid',view:'perps',privateKey:'denied'}])await assert.rejects(marketRead(args,{fetcher:()=>assert.fail('No IO')}));
});
test('stale/future/wrong-coin books, duplicate names and malformed price values are not empty successful reads',async()=>{
 const args={network:'hyperliquid',view:'perps',asset:'ETH'};
 for(const b of [{...book(),time:now-15001},{...book(),time:now+2001},{...book(),coin:'BTC'}])await assert.rejects(perpsMarketRead(args,{fetcher:fixture({book:b}),clock:()=>now}),e=>e.status===503);
 const duplicate=meta();duplicate[0].universe[2].name='ETH';await assert.rejects(perpsMarketRead(args,{fetcher:fixture({meta:duplicate}),clock:()=>now}));
 const malformed=meta();malformed[1][0].markPx=1724.2;await assert.rejects(perpsMarketRead(args,{fetcher:fixture({meta:malformed}),clock:()=>now}));
});
test('no redirect/proxy/paid fallback or unbounded native response',async()=>{
 for(const response of [new Response(null,{status:302,headers:{location:'https://not-followed.example'}}),new Response('',{status:402}),new Response('x'.repeat(1048577),{headers:{'content-type':'application/json'}}),Response.json({error:'refused'})]){
  let calls=0;await assert.rejects(perpsMarketRead({network:'hyperliquid',view:'perps'},{fetcher:async()=>{calls++;return response.clone();}}));assert.equal(calls,1);
 }
});
test('real Worker HTTP/MCP dispatch carries the same free native market observations (synthetic upstream)',async()=>{
 const old=globalThis.fetch;globalThis.fetch=fixture();
 try{
  // List mode has no book clock requirement and does not access private accounts.
  const http=await worker.fetch(new Request('https://public.example/markets?network=hyperliquid&view=perps&limit=1'),{},{});assert.equal(http.status,200);const h=await http.json();assert.equal(h.data.markets[0].coin,'ETH');
  const mcp=await worker.fetch(new Request('https://public.example/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'market_read',arguments:{network:'hyperliquid',view:'perps',limit:1}}})}),{},{});const m=await mcp.json();assert.equal(m.id,7);assert.deepEqual(m.result.structuredContent.data,h.data);assert.equal(m.result.structuredContent.execution,false);
 }finally{globalThis.fetch=old;}
});

test('small future native clock is explicitly unknown freshness, never age zero',async()=>{
 const r=await perpsMarketRead({network:'hyperliquid',view:'perps',asset:'ETH'},{fetcher:fixture({book:{...book(),time:now+835}}),clock:()=>now});assert.equal(r.data.orderbook.ageMs,null);assert.equal(r.data.orderbook.sourceClockAheadMs,835);assert.equal(r.data.orderbook.freshnessVerified,false);assert.equal(r.execution,false);
});
