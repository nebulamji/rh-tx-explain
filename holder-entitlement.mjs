// Same holder benefit and authoritative City policy, without daily auth bypass
// or a non-atomic KV quota. No signing, payment, or runtime schema creation.
const CITY='https://newjazzcity.pages.dev';
export const OFFICIAL_JAZZ='0x1f243c6638a6becd787f326b240227687a3835bc';
import {TIERS, tierOf} from './tiers.mjs';
// A holder perk the site names in its proof (perk.level: 2 Player or 3 Bandleader, never higher; access only). It counts
// for free paid reads only (consumeHolderRead), by the same counts as the $JAZZ tiers. verifyHolder, which opens first look
// and the fee-free posting note, stays $JAZZ-only. Anything else in the field is ignored.
export const perkTier=proof=>{const l=proof?.perk?.level;return Number.isInteger(l)&&l>=2&&l<=3?TIERS.find(t=>t.level===l):null;};
const uint=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,77})$/.test(x);
// Burned $JAZZ counts toward tier for good (11-26): the site's proof carries `standing` = holding + lifetime burned (KB 11-27).
// Older proofs without it fall back to the holding; a malformed standing is ignored, never trusted.
export const standingOf=proof=>uint(proof?.standing)&&BigInt(proof.standing)>=BigInt(proof.balance)?proof.standing:proof.balance;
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
// perk:true (the jobs board only): a proof that names a site perk tier (perkTier) also counts, so a perk holder sees first
// look like a $JAZZ holder. Every other caller (market_entry's holder perks, the fee-free posting note) stays $JAZZ-only.
export async function verifyHolder(header,env,{fetcher=hostFetch,clock=()=>Date.now(),perk=false}={}){
 const match=KEY.exec(header??'');
 if(!match||env?.JAZZ_TOKEN?.toLowerCase()!==OFFICIAL_JAZZ)return null;
 const address=match[1],at=Number(match[2]),signature=match[3],day=new Date(clock()).toISOString().slice(0,10);
 try{
  const config=await read(CITY+'/api/city',fetcher);
  if(config.jazz?.toLowerCase()!==OFFICIAL_JAZZ)return null;
  const proof=await read(CITY+'/api/city/holder?'+new URLSearchParams({address,at:String(at),signature}),fetcher);
  if(proof.address?.toLowerCase()!==address.toLowerCase()||!fresh(proof,at,clock)||proof.day!==day||!uint(proof.balance)||!uint(proof.min)||BigInt(proof.min)<=0n)return null;
  if(proof.holder===true&&BigInt(standingOf(proof))>=BigInt(proof.min))return {address:address.toLowerCase(),tier:tierOf(standingOf(proof))};
  const q=perk?perkTier(proof):null;
  return q?{address:address.toLowerCase(),tier:q,via:'perk'}:null;
 }catch{return null;}
}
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
  if(proof.address?.toLowerCase()!==wallet||!fresh(proof,at,clock)||proof.day!==day||!uint(proof.balance)||!uint(proof.min)||BigInt(proof.min)<=0n)return null;
  const jazzOk=proof.holder===true&&BigInt(standingOf(proof))>=BigInt(proof.min),q=perkTier(proof);
  if(!jazzOk&&!q)return null;
  // Tiers (KB 11-24): Member keeps JAZZ_FREE_CALLS; Player, Bandleader and Headliner read more. Never above 1000 a day.
  const j=jazzOk?tierOf(standingOf(proof)):tierOf(0n),tier=q&&q.level>j.level?q:j;if(tier.level>=2)cap=Math.min(1000,Math.max(base,tier.reads));
  // Preserve consumed calls during cutover. The legacy boolean never grants
  // access; only its nonnegative usage floor is retained. Do not run the old
  // writer concurrently after production promotion.
  let floor=0;
  if(env.USAGE?.get){const value=await env.USAGE.get(`holder:${wallet}:${day}`);if(value!==null){const old=JSON.parse(value);if(!Number.isSafeInteger(old.used)||old.used<0)return null;floor=old.used;}}
  if(floor>=cap)return null;
  const used=await env.QDB.prepare(`INSERT INTO njc_holder_read_quota(wallet,day,used) VALUES (?,?,?)
   ON CONFLICT(wallet,day) DO UPDATE SET used=MAX(used,?)+1 WHERE MAX(used,?) < ? RETURNING used`).bind(wallet,day,floor+1,floor,floor,cap).first();
  if(!Number.isSafeInteger(used?.used)||used.used<1||used.used>cap)return null;
  return {address:wallet,left:cap-used.used,tier:tier.name,...(tier===q?{via:'perk'}:{})};
 }catch{return null;}
}
