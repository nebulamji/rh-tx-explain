// Read-only market access. No signer, wallet import, bridge or paid provider.
import {isAddress} from '@solana/addresses';
export const QHOOKS_MCP='https://qhooks.com/mcp';
// Reuse this service's existing Solana public RPC, using its allowed direct
// account read rather than a provider-gated indexed/supply method.
export const SOLANA_RPC='https://solana-rpc.publicnode.com';
const CHAINS=Object.freeze({rh:4663,base:8453});
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
function exact(args,keys){
 if(!object(args)||Object.keys(args).some(k=>!keys.includes(k)))throw Error('Unknown market argument.');
}
export function marketCapabilities(args={}){
 exact(args,[]);
 return {schema:'njc-market-capabilities/v1',networks:[
  ...Object.entries(CHAINS).map(([network,chainId])=>({network,chainId,reads:['launches','asset'],source:'QHooks public MCP',coverage:'QHooks listed markets; not all assets or complete wallet NAV'})),
  {network:'solana',chainId:'solana:mainnet-beta',reads:['asset'],source:'Solana public RPC',coverage:'Exact mint supply at a finalized RPC context; no holder, price or NAV coverage'}
 ],execution:false,spendingAuthority:false,bridge:false,
 unsignedPreparation:'Separate qhooks_trade tool returns provider preparation, not a Cat grant, simulation, signed trade or settlement.',
 paymentNetworks:'Existing per-call payment challenges may offer RH, Base or Solana. Paying for a read does not bridge assets.',
 portfolioCompleteness:'Not established by these reads. Keep costs, liabilities, reserves and unknown assets separate.'};
}
export const MARKET_TOOLS=[
 {name:'market_capabilities',title:'New Jazz City market capabilities',description:'Free. Exact RH/Base/Solana read coverage and execution boundaries. No wallet, payment or X account required.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'market_read',title:'Read a market or exact asset across chains',description:'Free, read-only. RH/Base: QHooks listed launches or exact EVM token detail. Solana: exact mint supply via public RPC. Attributed observations, not portfolio completeness, investment advice or execution.',inputSchema:{type:'object',properties:{network:{type:'string',enum:['rh','base','solana']},view:{type:'string',enum:['launches','asset']},asset:{type:'string',maxLength:44},limit:{type:'integer',minimum:1,maximum:20}},required:['network','view'],additionalProperties:false}}
];
// Workerd's host fetch requires its global receiver; a bare function reference
// can pass Node fixtures but fail every real edge read with Illegal invocation.
const hostFetch=(...args)=>globalThis.fetch(...args);
const sourceFailure=(kind,details={})=>Object.assign(Error('Public market source '+kind),{sourceFailure:{kind,...details}});
export async function boundedJson(url,body,fetcher=hostFetch){
 let response;try{response=await fetcher(url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),
  headers:{'content-type':'application/json',accept:'application/json','mcp-protocol-version':'2025-06-18'},body:JSON.stringify(body)});
 }catch(e){throw sourceFailure(e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'transport');}
 if(!response.ok||response.redirected)throw sourceFailure('http',{httpStatus:response.status});
 if(!response.headers.get('content-type')?.includes('application/json'))throw sourceFailure('content-type');
 const reader=response.body?.getReader();if(!reader)throw Error('Empty source response.');
 let size=0,text='';const decoder=new TextDecoder();
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144)throw Error('Source response too large.');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}
 finally{await reader.cancel().catch(()=>{});if(typeof reader.releaseLock==='function')reader.releaseLock();}
 const j=JSON.parse(text);
 if(object(j?.error))throw sourceFailure('rpc',{rpcCode:Number.isSafeInteger(j.error.code)?j.error.code:null});
 if(!object(j)||j.jsonrpc!=='2.0'||j.id!==1||!object(j.result)||j.result.isError)throw sourceFailure('envelope');
 return j.result;
}
export async function marketRead(args,{fetcher=hostFetch,clock=()=>Date.now()}={}){
 exact(args,['network','view','asset','limit']);
 const {network,view}=args;
 if(!['rh','base','solana'].includes(network)||!['launches','asset'].includes(view))throw Error('Exact supported network and view required.');
 let data,source,coverage;
 if(view==='launches'){
  if(!CHAINS[network]||args.asset!==undefined||args.limit!==undefined&&(!Number.isSafeInteger(args.limit)||args.limit<1||args.limit>20))throw Error('Launches require RH/Base and a limit from 1 to 20.');
 }else{
  if(args.limit!==undefined||typeof args.asset!=='string'||(network==='solana'?!isAddress(args.asset):!/^0x[0-9a-f]{40}$/i.test(args.asset)||/^0x0{40}$/i.test(args.asset)))throw Error('Exact network-specific asset required; no account equivalence is assumed.');
 }
 try { if(network==='solana'){
  const r=await boundedJson(SOLANA_RPC,{jsonrpc:'2.0',id:1,method:'getAccountInfo',params:[args.asset,{encoding:'jsonParsed',commitment:'finalized'}]},fetcher);
  const info=r.value?.data?.parsed?.info;
  if(!Number.isSafeInteger(r.context?.slot)||r.context.slot<0||r.value?.data?.parsed?.type!=='mint'||
   !['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PE6nW7v4aMA7Ruwd8'].includes(r.value.owner)||
   typeof info?.supply!=='string'||!/^(0|[1-9][0-9]{0,77})$/.test(info.supply)||!Number.isSafeInteger(info.decimals)||info.decimals<0||info.decimals>255)throw Error('Mint supply observation invalid.');
  data={mint:args.asset,supplyAtoms:info.supply,decimals:info.decimals,tokenProgram:r.value.owner,slot:r.context.slot,commitment:'finalized',independentlyVerified:false};
  source=SOLANA_RPC;coverage='Exact mint supply only; not stock backing, holdings, NFT rights or portfolio value.';
 }else{
  const name=view==='launches'?'list_launches':'token_info';
  const input=view==='launches'?{chain:String(CHAINS[network]),limit:args.limit??5}:{chain:String(CHAINS[network]),token:args.asset.toLowerCase()};
  const r=await boundedJson(QHOOKS_MCP,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:input}},fetcher);
  const texts=r.content?.filter(x=>x.type==='text');
  if(r.structuredContent!==undefined){
   data=r.structuredContent;
   if(texts?.length){if(texts.length!==1||JSON.stringify(JSON.parse(texts[0].text))!==JSON.stringify(data))throw Error('Conflicting source mirrors.');}
  }else{if(texts?.length!==1)throw Error('Ambiguous source data.');data=JSON.parse(texts[0].text);}
  if((!object(data)&&!Array.isArray(data))||data.error||data.ok===false||data.status==='error')throw Error('Source data unavailable.');
  if(Array.isArray(data.launches)&&data.launches.some(r=>String(r.chainId)!==String(CHAINS[network])))throw Error('Wrong-chain source row.');
  // Attribute the exact request, never reinterpret unsupported/default results
  // as independent chain verification or a complete asset universe.
  source=QHOOKS_MCP;coverage='Provider-reported listed markets; chain contents and token claims are not independently verified.';
 }} catch(e) {
  throw Object.assign(Error('Market source unavailable or invalid. No signing, payment or fallback attempted.'),{status:503,sourceFailure:e.sourceFailure??{kind:'invalid-data'}});
 }
 return {schema:'njc-market-read/v1',network,chainId:CHAINS[network]??'solana:mainnet-beta',view,requested:structuredClone(args),observedAt:new Date(clock()).toISOString(),source,coverage,data,
  independentlyVerified:false,portfolioComplete:false,execution:false,spendingAuthority:false,bridge:false};
}
