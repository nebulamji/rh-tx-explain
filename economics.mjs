// Public projections of the City board. Not a settlement verifier or spending interface.
const city = 'https://newjazzcity.pages.dev/api';
const hex = (x,n) => typeof x === 'string' && new RegExp('^0x[0-9a-f]{'+n+'}$','i').test(x) ? x.toLowerCase() : null;
const int = x => Number.isSafeInteger(x) && x>=0 ? x : null;
const uint = x => typeof x==='string' && /^\d{1,78}$/.test(x) ? x : int(x)!=null ? String(x) : null;
const rate = x => typeof x==='number' && Number.isFinite(x) && x>=0 ? x : null;
const fail = (message,status) => Object.assign(Error(message),{status});
const record = x => x && typeof x==='object' && !Array.isArray(x);
const cityStatus = new Set(['open','awarded','funded','delivered','released','refunded','cancelled']);
const readTool = (name,description,inputSchema,path) => ({name,description,inputSchema,path});
const MAX_BYTES=262144;
async function boundedEvidence(response) {
  if(!response.body) throw fail('Unexpected City evidence.',502);
  const reader=response.body.getReader(), chunks=[];let size=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>MAX_BYTES)throw fail('City evidence exceeds read limit.',502);chunks.push(value);}
    const bytes=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return JSON.parse(new TextDecoder().decode(bytes));
  }catch{throw fail('Unexpected or oversized City evidence.',502);}
  finally{await reader.cancel().catch(()=>{});}
}
export const ECON_TOOLS = [
  readTool('job_receipt','Free City job evidence. Award, delivery hash, reported grade, and settlement are separate; no signing or payment.',
    {type:'object',properties:{jobId:{type:'string',pattern:'^[0-9a-f]{12}$'}},required:['jobId'],additionalProperties:false},'/job-receipt'),
  readTool('city_economics','Free public snapshot of City fee reporting and observed holdings. Unproved burns, reserves, allocations and liquidity locks are not inferred.',
    {type:'object',properties:{},additionalProperties:false},'/city-economics'),
];
async function read(path,load) {
  let response;
  try { response = await load(city+path,{method:'GET',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(6000)}); }
  catch { throw fail('City source unavailable.',502); }
  if(response.status===404) throw fail('City job not found.',404);
  if(!response.ok) throw fail('City source unavailable.',502);
  const data=await boundedEvidence(response);
  if(!record(data)) throw fail('Unexpected City evidence.',502);
  return data;
}
const unknown = reason => ({state:'unknown',reason});
const amount = x => typeof x==='string' && /^\d{1,40}(\.\d{1,18})?$/.test(x) ? x : rate(x);
const token = x => typeof x==='string' && /^[a-z0-9._-]{1,16}$/i.test(x) ? x : null;
const cleanAmounts = x => Object.fromEntries(Object.entries(x).filter(([k,v])=>token(k)&&rate(v)!==null));
export function projectJob(j,jobId,observedAt) {
  if(!record(j) || j.id!==jobId || !cityStatus.has(j.status)) throw fail('Unexpected City job evidence.',502);
  const grade=hex(j.judge?.grade,64), hash=hex(j.result?.hash,64);
  const caller=hex(j.taker?.wallet,40) || (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(j.taker?.wallet ?? '') ? j.taker.wallet : null);
  const releaseTx=hex(j.releaseTx,64) || (/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(j.releaseTx ?? '') ? j.releaseTx : null);
  const escrow=['bull','qhooks','brainchain','x402'].includes(j.escrow) ? j.escrow : null;
  const agreement = uint(j.agreement?.id);
  return {
    schema:'city-job-receipt/1',jobId,source:city+'/jobs/'+jobId,observedAt,status:j.status,
    award:caller || j.taker?.agentId!=null || j.taker?.cat!=null ? {state:'city-reported',wallet:caller,agentId:uint(j.taker?.agentId),cat:int(j.taker?.cat),escrow,agreementId:agreement,agreementContract:hex(j.agreement?.contract,40)} : {state:'not-observed'},
    delivery:hash ? {state:'hash-reported',hash} : {state:'not-observed'},
    evaluation:grade ? {state:'reported-unverified',by:'BrainChain',gradeId:grade,accepted:typeof j.judge.accepted==='boolean'?j.judge.accepted:null,decisionId:uint(j.judge.decision)} : {state:'not-observed'},
    settlement:{state:j.status==='released'?(releaseTx?'release-reported':'release-reported-without-tx'):j.status==='refunded'?'refund-reported':'not-observed',
      releaseTx:j.status==='released'?releaseTx:null,refundTx:null,verified:false,rail:escrow,
      quotedAmount:amount(j.pay?.amount),quotedAsset:token(j.pay?.asset),paidAmount:null},
  };
}
export function projectEconomics(e,observedAt) {
  if(!record(e))throw fail('Unexpected City economics evidence.',502);
  const treasury=hex(e.treasury,40), bps=int(e.feeBps);
  if(!treasury || bps===null || bps>10000 || !record(e.feesIn) || !record(e.burned) || !Array.isArray(e.byCommunity)) throw fail('Unexpected City economics evidence.',502);
  return {
    schema:'city-economics/1',source:city+'/city/economics',observedAt,treasury,
    observed:{configuredCityJobFeeBps:bps,cityReportedFeesByAsset:cleanAmounts(e.feesIn),cityReportedBurnsByAsset:cleanAmounts(e.burned),
      communityTreasuryHoldings:e.byCommunity.slice(0,200).filter(x=>hex(x?.community,40)).map(x=>({token:hex(x.community,40),symbol:token(x.treasuryHolds?.symbol),amount:amount(x.treasuryHolds?.amount)}))},
    unverified:{reserves:unknown('No reconciled reserve source.'),burnTransfers:unknown('City job fee rows alone do not prove burns.'),
      liquidity:unknown('No position ownership or lock evidence.'),allocations:unknown('No enacted allocation evidence.')},
    proposed:{state:'not-published-in-this-read'},scope:'City job reports only; empty maps mean no rows observed in this source, not a chain-wide zero.',
  };
}
export async function economyCall(name,args={},load=fetch,clock=()=>new Date().toISOString()) {
  if(!record(args)) throw fail('Arguments must be an object.',400);
  if(name==='job_receipt') {
    const {jobId}=args;
    if(Object.keys(args).length!==1 || typeof jobId!=='string' || !/^[0-9a-f]{12}$/.test(jobId)) throw fail('Exact City job ID required.',400);
    const j=await read('/jobs/'+jobId,load);
    return projectJob(j,jobId,clock());
  }
  if(name==='city_economics') {
    if(Object.keys(args).length) throw fail('This tool takes no arguments.',400);
    const e=await read('/city/economics',load);
    return projectEconomics(e,clock());
  }
  throw fail('Unknown public read.',404);
}
