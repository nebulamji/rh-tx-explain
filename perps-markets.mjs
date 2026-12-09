// Public native market context only. No accounts, keys, order preparation,
// leverage configuration, transfers or exchange-endpoint access.
export const HL_INFO='https://api.hyperliquid.xyz/info';
const hostFetch=(...args)=>globalThis.fetch(...args);
const decimal=x=>typeof x==='string'&&/^-?(0|[1-9][0-9]{0,29})(\.[0-9]{1,30})?$/.test(x);
const symbol=x=>typeof x==='string'&&/^[A-Za-z0-9]{1,20}$/.test(x);
const ensure=(v,m)=>{if(!v)throw Error(m);};
export async function hlInfo(body,fetcher){
 const r=await fetcher(HL_INFO,{method:'POST',redirect:'manual',credentials:'omit',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 ensure(r.ok&&!r.redirected&&r.headers.get('content-type')?.includes('application/json'),'Native venue unavailable');
 const reader=r.body?.getReader();ensure(reader,'Empty native venue response');let bytes=0,text='';const decoder=new TextDecoder();
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;ensure(bytes<=1048576,'Native venue response exceeds bound');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}
 finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
 return JSON.parse(text);
}
/** The venue's market list, checked: one row per market, in its own order (assetIndex). qhooks-perps.mjs reads it too. */
export function perpsRows(meta){
 ensure(Array.isArray(meta)&&meta.length===2&&Array.isArray(meta[0]?.universe)&&meta[0].universe.length<=2000&&Array.isArray(meta[1])&&meta[1].length===meta[0].universe.length,'Native market schema mismatch');
 const rows=meta[0].universe.map((m,i)=>{
  const c=meta[1][i];ensure(symbol(m.name)&&Number.isSafeInteger(m.szDecimals)&&m.szDecimals>=0&&m.szDecimals<=6&&Number.isSafeInteger(m.maxLeverage)&&m.maxLeverage>=1&&m.maxLeverage<=100,'Invalid native market identity');
  for(const k of ['markPx','oraclePx','funding','openInterest','dayNtlVlm'])ensure(decimal(c?.[k]),'Invalid native market observation');
  ensure(c.midPx===null||decimal(c.midPx),'Native mid must be exact or unknown');
  return {coin:m.name,assetIndex:i,sizeDecimals:m.szDecimals,maxLeverageReported:m.maxLeverage,isDelisted:m.isDelisted===true,
   markPrice:c.markPx,oraclePrice:c.oraclePx,midPrice:c.midPx,fundingRateRaw:c.funding,openInterestRaw:c.openInterest,dayNotionalVolumeRaw:c.dayNtlVlm};
 });
 ensure(new Set(rows.map(r=>r.coin)).size===rows.length,'Ambiguous native market names');
 return rows;
}
export async function perpsMarketRead(args,{fetcher=hostFetch,clock=()=>Date.now()}={}){
 ensure(args&&typeof args==='object'&&!Array.isArray(args)&&Object.keys(args).every(k=>['network','view','asset','limit'].includes(k)),'Unknown perps market argument');
 ensure(args.network==='hyperliquid'&&args.view==='perps','Hyperliquid requires view=perps');
 ensure(args.asset===undefined||symbol(args.asset),'Exact native first-perp-dex symbol required, case preserved');
 ensure(args.limit===undefined||Number.isSafeInteger(args.limit)&&args.limit>=1&&args.limit<=20,'Perps limit must be1–20');
 ensure(args.asset===undefined||args.limit===undefined,'A single market does not take a list limit');
 try{
  const [meta,book]=await Promise.all([hlInfo({type:'metaAndAssetCtxs'},fetcher),args.asset?hlInfo({type:'l2Book',coin:args.asset},fetcher):null]);
  const rows=perpsRows(meta);
  const selected=args.asset?rows.filter(r=>r.coin===args.asset):rows.filter(r=>!r.isDelisted).slice(0,args.limit??10);
  ensure(!args.asset||selected.length===1,'Native market not found');const now=clock();let orderbook=null;
  if(book){
   ensure(book.coin===args.asset&&Number.isSafeInteger(book.time)&&book.time<=now+2000&&now-book.time<=15000&&Array.isArray(book.levels)&&book.levels.length===2,'Native book is stale or mismatched');
   orderbook={sourceTime:book.time,ageMs:book.time<=now?now-book.time:null,sourceClockAheadMs:Math.max(0,book.time-now),freshnessVerified:book.time<=now,coverage:'First five bid/ask levels only; not full liquidity or executable slippage',levels:book.levels.map(levels=>{
    ensure(Array.isArray(levels)&&levels.length<=100,'Invalid native book levels');return levels.slice(0,5).map(l=>{ensure(decimal(l.px)&&!l.px.startsWith('-')&&decimal(l.sz)&&!l.sz.startsWith('-'),'Invalid native book price/size');return {price:l.px,size:l.sz};});
   })};
  }
  return {schema:'njc-market-read/v1',network:'hyperliquid',chainId:null,settlement:'Hyperliquid native perpetuals; not HyperEVM or the Arbitrum deposit chain',view:'perps',requested:structuredClone(args),observedAt:new Date(now).toISOString(),
   source:HL_INFO,coverage:'First native perpetual-dex metadata and attributed quotes; not accounts, orders, fees, portfolio NAV or execution',
   data:{markets:selected,universeCount:rows.length,returnedCount:selected.length,completeUniverseReturned:selected.length===rows.length,
    markPriceIsNotFillPrice:true,fundingPeriodNormalized:false,allInTradingCostsKnown:false,orderbook},
   independentlyVerified:false,portfolioComplete:false,execution:false,spendingAuthority:false,bridge:false};
 }catch{
  throw Object.assign(Error('Native perps source unavailable, stale or invalid. No signing, payment, proxy or paid fallback attempted.'),{status:503,sourceFailure:{kind:'native-perps-source'}});
 }
}
