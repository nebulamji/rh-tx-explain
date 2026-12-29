// Read-only bridge to the City's existing public title source. No auth forwarding.
const SOURCE='https://newjazzcity.pages.dev/api/public/title';
export const SITE_STALE_MAX_MS=630000;   // the site keeps a complete title 10 minutes (TITLE_STALE_MAX_MS), plus 30 s of clock slack
export const TITLE_TOOL={name:'title_report',title:'Read what transfers with a JazzCat',description:'Free public title snapshot: assets, seller-held agent identity, revoked grants and source-reported obligations. Not a sale, debt assignment, guarantee or exhaustive lien search.',inputSchema:{type:'object',properties:{id:{type:'integer',minimum:1,maximum:5678}},required:['id'],additionalProperties:false}};
export async function titleReport(args,{fetcher=(...a)=>globalThis.fetch(...a),clock=()=>Date.now(),cache=globalThis.caches?.default}={}){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>k!=='id')||!Number.isSafeInteger(args.id)||args.id<1||args.id>5678)throw Object.assign(Error('Exact Cat id from 1 to 5678 required'),{status:400});
 try{
 // stale=ok: this bridge reads the site's freshness label (below), so the site may give it its labelled kept answer
 const source=SOURCE+'?cat='+args.id+'&stale=ok',cacheKey='https://njc-tx-explain.departmentofjazz.workers.dev/title?cat='+args.id;
 let r;try{r=await cache?.match(cacheKey);}catch{}const cached=!!r;
 if(!r)r=await fetcher(source,{redirect:'manual',signal:AbortSignal.timeout(25000),headers:{accept:'application/json'}});
 if(!r.ok||r.redirected||!r.headers.get('content-type')?.includes('application/json'))throw Error('Title source unavailable');
 const reader=r.body?.getReader();if(!reader)throw Error('Empty title');let n=0,s='';const d=new TextDecoder();
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>65536)throw Error('Oversized title');s+=d.decode(value,{stream:true});}s+=d.decode();}finally{await reader.cancel().catch(()=>{});}
 const data=JSON.parse(s),now=clock(),at=Date.parse(data.observedAt);
 // 12-28 (fast-title/fast-record): the site may answer with its last complete read, up to 10 minutes old, labelled
 // freshness {asOf = its observedAt, stale}. Such an answer is accepted within that window; an unlabelled one still only
 // within 2 minutes. Either way the read time passed on is the source's own, never this bridge's clock.
 // Deploy order: this before the site's feat/fast-title (with today's site, nothing changes here).
 const labelled=!!data.freshness&&typeof data.freshness==='object'&&data.freshness.asOf===data.observedAt&&data.complete===true;
 if(data.cat!==args.id||data.chainId!==4663||data.collection?.toLowerCase()!=='0xb3d33af2ce8ce0792942b487e2213ac665dd83e2'||!Number.isFinite(at)||at>now+30000||now-at>(labelled?SITE_STALE_MAX_MS:120000)||!Array.isArray(data.liens)||!data.transfers||typeof data.transfers!=='object')throw Error('Invalid or stale title source');
 if(!cached&&cache){try{await cache.put(cacheKey,Response.json(data,{headers:{'cache-control':'public, max-age=30'}}));}catch{}}
 const ageSeconds=Math.max(0,Math.round((now-at)/1000));
 return {schema:'njc-public-title-read/v1',source,observedAt:new Date(at).toISOString(),freshness:{asOf:new Date(at).toISOString(),ageSeconds,stale:now-at>120000,...(labelled?{refreshing:!!data.freshness.refreshing,note:String(data.freshness.note||'').slice(0,400)}:{})},data,cached,maxCacheAgeSeconds:30,sourceReported:true,independentlyVerified:false,execution:false,spendingAuthority:false,transferGuarantee:false,
 coverage:'Source-reported public snapshot, not exhaustive liabilities or transaction-bound conveyance. Unknown or omitted sources are not proof of clear title. ERC-8004 identity/credit transfer only if separately owned and included; private data and old authority never transfer automatically.'};
 }catch{throw Object.assign(Error('Public title unavailable or invalid; no clear-title assumption or action taken'),{status:503});}
}
