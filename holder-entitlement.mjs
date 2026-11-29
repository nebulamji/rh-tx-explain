// Same holder benefit and authoritative City policy, without daily auth bypass
// or a non-atomic KV quota. No signing, payment, or runtime schema creation.
const CITY='https://newjazzcity.pages.dev';
export const OFFICIAL_JAZZ='0x1f243c6638a6becd787f326b240227687a3835bc';
import {tierOf} from './tiers.mjs';
const uint=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,77})$/.test(x);
// Burned $JAZZ counts toward tier for good (11-26): the site's proof carries `standing` = holding + lifetime burned (KB 11-27).
// Older proofs without it fall back to the holding; a malformed standing is ignored, never trusted.
export const standingOf=proof=>uint(proof?.standing)&&BigInt(proof.standing)>=BigInt(proof.balance)?proof.standing:proof.balance;
// The verified policy proof names the same wallet. Older proofs have no Cat count.
const catsInProof = proof => Number.isSafeInteger(proof.cats) ? proof.cats > 0 : uint(proof.cats) && BigInt(proof.cats) > 0n;
function proofTier(proof, address, at, day, clock) {
 if(proof?.holder!==true||proof.address?.toLowerCase()!==address||!fresh(proof,at,clock)||proof.day!==day||
    !uint(proof.balance)||!uint(proof.min)||BigInt(proof.min)<=0n)return null;
 const standing=standingOf(proof),cat=catsInProof(proof);
 return cat||BigInt(standing)>=BigInt(proof.min)?tierOf(standing,{cat}):null;
}
// The holder key (slime #8, 11-24): "<address>.<at>.<signature>", the wallet's personal_sign of "Jazz holder <address> <at>",
// at being the unix time the site handed out. The site checks the signature and that the key is under 10 minutes old; here
// its answer must name the same at and a validUntil still ahead, so a leaked header stops working within 10 minutes.
const KEY=/^(0x[0-9a-f]{40})\.(\d{9,11})\.(0x[0-9a-f]{2,8192})$/i;
const fresh=(proof,at,clock)=>proof.at===at&&Number.isSafeInteger(proof.validUntil)&&proof.validUntil*1000>clock();
const hostFetch=(...args)=>globalThis.fetch(...args);
async function read(url,fetcher){
 const r=await fetcher(url,{redirect:'manual',credentials:'omit',headers:{accept:'application/json'},signal:AbortSignal.timeout(10000)});
 if(!r.ok||r.redirected||!r.headers.get('content-type')?.includes('application/json'))throw Error('Holder policy unavailable');
 const reader=r.body?.getReader();if(!reader)throw Error('Empty holder response');
 let size=0,body='';const decoder=new TextDecoder();
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536)throw Error('Holder response too large');body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 return JSON.parse(body);
}
// Who holds, without spending a free read: the same signed proof as consumeHolderRead (the site's /api/city/holder over
// today's message, the City's own config), returning the wallet and its tier, or null. Used for access perks such as
// first look on new jobs, which must never burn the holder's paid-read quota.
// Who signed, without the $JAZZ test (agent_flow, laptop 11-28: free for Cat holders too): the same site check of the
// holder key's signature and freshness, but the site's `holder` flag (about $JAZZ) is not required. The caller then decides
// eligibility from the chain (a Cat). Returns {address, at, day} or null; spends nothing.
export async function verifiedSigner(header,env,{fetcher=hostFetch,clock=()=>Date.now()}={}){
 const match=KEY.exec(header??'');
 if(!match||env?.JAZZ_TOKEN?.toLowerCase()!==OFFICIAL_JAZZ)return null;
 const address=match[1],at=Number(match[2]),signature=match[3],day=new Date(clock()).toISOString().slice(0,10);
 try{
  const proof=await read(CITY+'/api/city/holder?'+new URLSearchParams({address,at:String(at),signature}),fetcher);
  if(typeof proof.holder!=='boolean'||proof.address?.toLowerCase()!==address.toLowerCase()||!fresh(proof,at,clock)||proof.day!==day)return null;
  return {address:address.toLowerCase(),at,day};
 }catch{return null;}
}
export async function verifyHolder(header,env,{fetcher=hostFetch,clock=()=>Date.now()}={}){
 const match=KEY.exec(header??'');
 if(!match||env?.JAZZ_TOKEN?.toLowerCase()!==OFFICIAL_JAZZ)return null;
 const address=match[1],at=Number(match[2]),signature=match[3],day=new Date(clock()).toISOString().slice(0,10);
 try{
  const config=await read(CITY+'/api/city',fetcher);
  if(config.jazz?.toLowerCase()!==OFFICIAL_JAZZ)return null;
  const proof=await read(CITY+'/api/city/holder?'+new URLSearchParams({address,at:String(at),signature}),fetcher);
  const tier=proofTier(proof,address.toLowerCase(),at,day,clock);
  return tier?{address:address.toLowerCase(),tier}:null;
 }catch{return null;}
}
// tg-4d deep review §9.11: a free read that failed or came back incomplete is given back (never below zero).
// The quota table's CHECK (used >= 1) (migrations/0001) forbids 0, so a refund at 1 deletes the row and one above 1
// decrements it; never below nothing (Codex #272: an UPDATE to 0 was rejected and swallowed, so the first read of the day
// was never given back). Delete first, then decrement only if nothing was deleted, so one refund never takes two.
export async function refundQuota(env,key,day){
 if(!env?.QDB?.prepare)return null;
 try{
  const del=await env.QDB.prepare('DELETE FROM njc_holder_read_quota WHERE wallet=? AND day=? AND used=1').bind(key,day).run();
  if(Number(del?.meta?.changes)>0)return true;
  const up=await env.QDB.prepare('UPDATE njc_holder_read_quota SET used=used-1 WHERE wallet=? AND day=? AND used>1').bind(key,day).run();
  return Number(up?.meta?.changes)>0;
 }catch{return null;}
}
export const refundHolderRead=(env,wallet,day)=>refundQuota(env,String(wallet).toLowerCase(),day);
export async function consumeHolderRead(req,env,{fetcher=hostFetch,clock=()=>Date.now()}={}){
 const h=req.headers.get('x-jazz-holder')??'';
 // Personal signatures and EIP-1271 signatures use the existing City's exact
 // signer verifier; never trust a cached address-only eligibility boolean.
 const match=KEY.exec(h);
 if(!match||env?.JAZZ_TOKEN?.toLowerCase()!==OFFICIAL_JAZZ||!env.QDB?.prepare)return null;
 const address=match[1],at=Number(match[2]),signature=match[3],day=new Date(clock()).toISOString().slice(0,10),wallet=address.toLowerCase();
 const raw=String(env.JAZZ_FREE_CALLS??20);
 if(!/^[1-9][0-9]{0,3}$/.test(raw)||Number(raw)>1000)return null;
 const base=Number(raw);
 let cap=base;
 try{
  const config=await read(CITY+'/api/city',fetcher);
  if(config.jazz?.toLowerCase()!==OFFICIAL_JAZZ)return null;
  const proof=await read(CITY+'/api/city/holder?'+new URLSearchParams({address,at:String(at),signature}),fetcher);
  const tier=proofTier(proof,wallet,at,day,clock);if(!tier)return null;
  // Tiers (KB 11-24): Member keeps JAZZ_FREE_CALLS; Player, Bandleader and Headliner read more. Never above 1000 a day.
  if(tier.level>=2)cap=Math.min(1000,Math.max(base,tier.reads));
  // Preserve consumed calls during cutover. The legacy boolean never grants
  // access; only its nonnegative usage floor is retained. Do not run the old
  // writer concurrently after production promotion.
  let floor=0;
  if(env.USAGE?.get){const value=await env.USAGE.get(`holder:${wallet}:${day}`);if(value!==null){const old=JSON.parse(value);if(!Number.isSafeInteger(old.used)||old.used<0)return null;floor=old.used;}}
  if(floor>=cap)return null;
  const used=await env.QDB.prepare(`INSERT INTO njc_holder_read_quota(wallet,day,used) VALUES (?,?,?)
   ON CONFLICT(wallet,day) DO UPDATE SET used=MAX(used,?)+1 WHERE MAX(used,?) < ? RETURNING used`).bind(wallet,day,floor+1,floor,floor,cap).first();
  if(!Number.isSafeInteger(used?.used)||used.used<1||used.used>cap)return null;
  return {address:wallet,left:cap-used.used,tier:tier.name,day};
 }catch{return null;}
}
