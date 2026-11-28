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
  try { response = await load(city+path,{method:'GET',redirect:'manual',headers:{accept:'application/json'},signal:AbortSignal.timeout(6000)}); }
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
const cleanAmounts = x => Object.fromEntries(Object.entries(x).filter(([k,v])=>token(k)&&amount(v)!==null));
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
  if(!treasury || (e.feeBps!==null && (bps===null || bps>10000)) || !record(e.feesIn) || !record(e.burned) || !Array.isArray(e.byCommunity)) throw fail('Unexpected City economics evidence.',502);
  return {
    schema:'city-economics/1',source:city+'/city/economics',observedAt,treasury,
    observed:{configuredCityJobFeeBps:bps,cityReportedFeesByAsset:cleanAmounts(e.feesIn),cityReportedBurnsByAsset:cleanAmounts(e.burned),
      communityTreasuryHoldings:e.byCommunity.slice(0,200).filter(x=>hex(x?.community,40)).map(x=>({token:hex(x.community,40),symbol:token(x.treasuryHolds?.symbol),amount:amount(x.treasuryHolds?.amount)}))},
    unverified:{feeConfiguration:bps===null?unknown('Public job rows do not establish current fee configuration.'):{state:'city-reported'},reserves:unknown('No reconciled reserve source.'),burnTransfers:unknown('City job fee rows alone do not prove burns.'),
      liquidity:unknown('No position ownership or lock evidence.'),allocations:unknown('No enacted allocation evidence.')},
    proposed:{state:'not-published-in-this-read'},scope:'City job reports only; empty maps mean no rows observed in this source, not a chain-wide zero.',
  };
}
// The production Worker already has the City's store binding. Read only an
// explicit public-field subset; never invoke schema creation, result bodies,
// holder grants, signatures, private notes or a state-refreshing City handler.
async function storeJob(db,jobId) {
  const j=await db.prepare(`SELECT j.id,j.status,j.escrow,j.amount,j.asset,j.taker_wallet,j.taker_cat,j.taker_agent,
    j.agreement,j.agreement_contract,j.result_hash,j.release_tx,g.grade,g.accepted,g.decision
    FROM city_jobs j LEFT JOIN city_grades g ON g.job=j.id WHERE j.id=?`).bind(jobId).first();
  if(!j)throw fail('City job not found.',404);
  return {id:j.id,status:j.status,escrow:j.escrow,pay:{amount:j.amount,asset:j.asset||'USDG'},
    taker:{wallet:j.taker_wallet,cat:j.taker_cat,agentId:j.taker_agent},
    agreement:j.agreement!=null?{id:j.agreement,contract:j.agreement_contract}:null,
    result:{hash:j.result_hash},releaseTx:j.release_tx,
    judge:j.grade?{grade:j.grade,accepted:j.accepted===1,decision:j.decision}:null};
}
async function storeEconomics(db,treasury) {
  const {results}=await db.prepare(`SELECT community,asset,fee FROM city_jobs WHERE fee_tx IS NOT NULL AND fee_tx <> 'pending' LIMIT 2001`).all();
  if(!Array.isArray(results)||results.length>2000)throw fail('City fee coverage exceeds bounded window.',502);
  const maps={feesIn:new Map(),burned:new Map()},communities=new Set();
  for(const r of results){
    const asset=token(r.asset||'USDG');
    if(!asset||typeof r.fee!=='string'||!/^\d{1,40}(\.\d{1,18})?$/.test(r.fee))throw fail('City fee amount unavailable.',502);
    const [whole,fraction='']=r.fee.split('.'),atoms=BigInt(whole)*10n**18n+BigInt(fraction.padEnd(18,'0'));
    const map=asset==='JAZZ'?maps.burned:maps.feesIn;map.set(asset,(map.get(asset)||0n)+atoms);
    if(hex(r.community,40))communities.add(hex(r.community,40));
  }
  const decimal=n=>{const s=n.toString().padStart(19,'0'),f=s.slice(-18).replace(/0+$/,'');return s.slice(0,-18)+(f?'.'+f:'');};
  return {treasury,feeBps:null,feesIn:Object.fromEntries([...maps.feesIn].map(([k,v])=>[k,decimal(v)])),
    burned:Object.fromEntries([...maps.burned].map(([k,v])=>[k,decimal(v)])),
    byCommunity:[...communities].map(community=>({community,treasuryHolds:null}))};
}
export async function economyCall(name,args={},load=(...args)=>globalThis.fetch(...args),clock=()=>new Date().toISOString(),store=null) {
  if(!record(args)) throw fail('Arguments must be an object.',400);
  if(name==='job_receipt') {
    const {jobId}=args;
    if(Object.keys(args).length!==1 || typeof jobId!=='string' || !/^[0-9a-f]{12}$/.test(jobId)) throw fail('Exact City job ID required.',400);
    const j=store?await storeJob(store.db,jobId):await read('/jobs/'+jobId,load);
    const result=projectJob(j,jobId,clock());
    return store?{...result,source:'city-public-records',sourceKind:'public-field-store-read'}:result;
  }
  if(name==='city_economics') {
    if(Object.keys(args).length) throw fail('This tool takes no arguments.',400);
    const e=store?await storeEconomics(store.db,store.treasury):await read('/city/economics',load);
    const result=projectEconomics(e,clock());
    return store?{...result,source:'city-public-records',sourceKind:'public-field-store-read',
      unverified:{...result.unverified,holdings:unknown('No native community holdings reader in this store projection.')}}:result;
  }
  throw fail('Unknown public read.',404);
}
