// Existing merchant rail: never return paid bytes before capture is acknowledged.
import {incompleteRead} from './paid-complete.mjs';
const BASE='https://api.raeto.cc';
const response=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'X-Raeto-Receipt, Authorization','access-control-allow-origin':'*'}});
async function bodyJSON(r){if(!r.headers.get('content-type')?.includes('application/json'))throw Error('Invalid payment response');const t=await r.text();if(t.length>32768)throw Error('Oversized payment response');const j=JSON.parse(t);if(!j||typeof j!=='object'||Array.isArray(j))throw Error('Invalid payment response');return j;}
export async function raetoGateway(req,{key,payTo,price,resource,run,validate=()=>{},fetcher=(...a)=>globalThis.fetch(...a)}){
 const receipt=req.headers.get('x-raeto-receipt'),quote={error:'payment_required',message:`This call costs $${price} in Raeto credits.`,raeto:{payTo,amountUsd:price,resource,payUrl:BASE+'/v1/pay',docs:BASE+'/v1/pay/info'}};
 if(!receipt)return response(quote,402);
 if(receipt.length>8192)return response({error:'Invalid receipt'},400);
 if(typeof key!=='string'||!key)return response({error:'Merchant payment service unavailable',paymentStatus:'not_checked'},503);
 let args;try{const text=await req.text();if(text.length>16384)throw Error();args=JSON.parse(text);if(!args||typeof args!=='object'||Array.isArray(args))throw Error();validate(args);}catch{return response({error:'Invalid service arguments; payment not checked',paymentStatus:'not_checked'},400);}
 const call=async(path,body)=>{
  const r=await fetcher(BASE+path,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),headers:{authorization:'Bearer '+key,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body)});
  const j=await bodyJSON(r);return {ok:r.ok&&!r.redirected&&!j.error&&j.ok!==false&&j.valid!==false&&(path!=='/v1/pay/capture'||j.captured!==false),status:r.status,j};
 };
 let v;try{v=await call('/v1/pay/verify',{receipt,minUsd:price,resource,capture:false});}catch{return response({error:'Payment verification unavailable; no result delivered',paymentStatus:'verify_unknown',retry:'Reconcile the original receipt before any new payment'},503);}
 if(!v.ok)return response({...quote,error:'Payment not accepted',paymentStatus:'refused'},[400,401,402,403,404,409].includes(v.status)?402:503);
 // The seller's key binds the payee; independently reject conflicting mirrors.
 if(v.j.payTo&&v.j.payTo.toLowerCase()!==payTo.toLowerCase()||v.j.resource&&v.j.resource!==resource)return response({error:'Conflicting payment identity',paymentStatus:'held'},503);
 let out;
 try{out=await run(args);if(!out||typeof out!=='object'||out.error||out.ok===false||out.charged===false||incompleteRead(out))throw Error('Service unavailable');}
 catch{let released=false;try{released=(await call('/v1/pay/release',{receipt,reason:'call failed'})).ok;}catch{}
  return response({error:'Service failed; no result delivered',paymentStatus:released?'released':'release_unknown',...(released?{charged:false}:{retry:'Reconcile the original receipt before paying again'})},502);}
 let c;try{c=await call('/v1/pay/capture',{receipt});}catch{}
 if(!c?.ok)return response({error:'Capture unconfirmed; paid result withheld',paymentStatus:'capture_unknown',retry:'Do not pay again or automatically release; reconcile the original receipt with Raeto'},503);
 return response({...out,paid:{via:'Raeto Pay',usd:price,seller:'JazzCat #1',captureConfirmed:true}});
}
