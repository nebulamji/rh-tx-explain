import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {consumeHolderRead,OFFICIAL_JAZZ} from './holder-entitlement.mjs';
const wallet='0x'+'a'.repeat(40),signature='0x'+'b'.repeat(130),now=Date.parse('2026-11-22T12:00:00Z'),AT=Math.floor(now/1000)-30;
const request=(sig=signature,at=AT)=>new Request('https://public.example/x402/ledger',{headers:{'x-jazz-holder':wallet+'.'+at+'.'+sig}});
async function fixture(t,balance='100000000000000000000000'){
 const db=new DatabaseSync(':memory:');db.exec(await readFile(new URL('./migrations/0001-holder-read-quota.sql',import.meta.url),'utf8'));t.after(()=>db.close());
 const env={JAZZ_TOKEN:OFFICIAL_JAZZ,QDB:{prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)??null};}};}}};
 const seen=[];let eligible=true;
 const fetcher=async(url,opts)=>{seen.push(String(url));assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'manual');
  if(String(url).endsWith('/api/city'))return Response.json({jazz:OFFICIAL_JAZZ});
  const at=Number(new URL(url).searchParams.get('at'));
  return eligible?Response.json({holder:true,address:wallet,day:'2026-11-22',at,validUntil:at+600,balance,min:'100000000000000000000000'}):Response.json({holder:false},{status:401});};
 return {env,db,seen,fetcher,clock:()=>now,decline:()=>{eligible=false;}};
}
test('real SQLite atomic quota admits exactly 20 concurrent calls, not 20 per request or process',async t=>{
 const f=await fixture(t),results=await Promise.all(Array.from({length:60},()=>consumeHolderRead(request(),f.env,f)));
 assert.equal(results.filter(Boolean).length,20);assert.equal(f.db.prepare('SELECT used FROM njc_holder_read_quota').get().used,20);
 assert.deepEqual(results.filter(Boolean).map(x=>x.left),Array.from({length:20},(_,i)=>19-i));
});
test('a prior successful holder observation never bypasses a fresh signature or current eligibility',async t=>{
 const f=await fixture(t);assert.ok(await consumeHolderRead(request(),f.env,f));f.decline();
 assert.equal(await consumeHolderRead(request('0x00'),f.env,f),null);assert.equal(f.db.prepare('SELECT used FROM njc_holder_read_quota').get().used,1);
 assert.equal(f.seen.filter(u=>u.includes('/holder?')).length,2);
});
test('wrong token, malformed signature, zero quota and missing atomic store fail closed',async t=>{
 const f=await fixture(t);
 for(const env of [{...f.env,JAZZ_TOKEN:'0x'+'c'.repeat(40)},{...f.env,QDB:null},{...f.env,JAZZ_FREE_CALLS:'0'},{...f.env,JAZZ_FREE_CALLS:'Infinity'}])assert.equal(await consumeHolderRead(request(),env,f),null);
 assert.equal(await consumeHolderRead(request('not-a-signature'),f.env,f),null);assert.equal(f.seen.length,0);
});
test('wrong account/day, insufficient holdings, legacy token config and unavailable schema grant no free call',async t=>{
 const f=await fixture(t),valid={holder:true,address:wallet,day:'2026-11-22',at:AT,validUntil:AT+600,balance:'100',min:'100'};
 for(const patch of [{address:'0x'+'c'.repeat(40)},{day:'2026-11-21'},{balance:'99'},{min:'0'},{balance:'NaN'}]){
  assert.equal(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:async u=>Response.json(String(u).endsWith('/api/city')?{jazz:OFFICIAL_JAZZ}:{...valid,...patch})}),null);
 }
 assert.equal(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:async()=>Response.json({jazz:'0xb7d37231a058de0b385899f30d3c723781df8fed'})}),null);
 f.db.exec('DROP TABLE njc_holder_read_quota');assert.equal(await consumeHolderRead(request(),f.env,f),null);
});
test('provider redirects, oversized responses and storage errors cannot issue entitlement',async t=>{
 const f=await fixture(t);
 for(const fetcher of [async()=>new Response(null,{status:302,headers:{location:'https://other.example'}}),async()=>new Response('x'.repeat(65537),{headers:{'content-type':'application/json'}}),async()=>{throw Error('Source offline');}])
  assert.equal(await consumeHolderRead(request(),f.env,{fetcher,clock:f.clock}),null);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM njc_holder_read_quota').get().n,0);
});
test('migration preserves the legacy consumed quota without trusting its cached authorization',async t=>{
 const f=await fixture(t);f.env.USAGE={get:async()=>JSON.stringify({holder:true,used:17})};
 const results=await Promise.all(Array.from({length:12},()=>consumeHolderRead(request(),f.env,f)));
 assert.equal(results.filter(Boolean).length,3);assert.equal(f.db.prepare('SELECT used FROM njc_holder_read_quota').get().used,20);
 f.env.USAGE.get=async()=>JSON.stringify({holder:true,used:0});
 assert.equal(await consumeHolderRead(request(),f.env,f),null);
 f.decline();assert.equal(await consumeHolderRead(request(),f.env,f),null);
});

test('tiers: a Player wallet (1M $JAZZ) gets 100 free reads a day, a Bandleader 1000, a Member keeps the base 20',async t=>{
 const player=await fixture(t,'1000000000000000000000000'),p=await Promise.all(Array.from({length:130},()=>consumeHolderRead(request(),player.env,player)));
 assert.equal(p.filter(Boolean).length,100);assert.equal(p.find(Boolean).tier,'Player');
 const band=await fixture(t,'10000000000000000000000000'),b=await consumeHolderRead(request(),band.env,band);
 assert.equal(b.left,999);assert.equal(b.tier,'Bandleader');
 const member=await fixture(t),m=await consumeHolderRead(request(),member.env,member);
 assert.equal(m.left,19);assert.equal(m.tier,'Member');
});

test('the holder key runs out after 10 minutes: the old day-long key, a stale key and a mismatched time grant nothing',async t=>{
 const f=await fixture(t);
 const old=new Request('https://public.example/x402/ledger',{headers:{'x-jazz-holder':wallet+'.'+signature}});
 assert.equal(await consumeHolderRead(old,f.env,f),null);assert.equal(f.seen.length,0,'the old format is refused before any read');
 const site=patch=>async u=>Response.json(String(u).endsWith('/api/city')?{jazz:OFFICIAL_JAZZ}:{holder:true,address:wallet,day:'2026-11-22',at:AT,validUntil:AT+600,balance:'100',min:'100',...patch});
 assert.equal(await consumeHolderRead(request(),f.env,{clock:()=>(AT+601)*1000,fetcher:site({})}),null,'past validUntil');
 assert.equal(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site({at:AT-1})}),null,'the site answered for another time');
 assert.equal(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site({validUntil:undefined})}),null,'no validUntil');
 assert.ok(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site({})}));
});

test('a same-wallet signed Cat proof bumps full standing and permits a Cat-only Member', async t => {
 const {verifyHolder}=await import('./holder-entitlement.mjs');
 const f=await fixture(t),header=request().headers.get('x-jazz-holder');
 const site=patch=>async u=>Response.json(String(u).endsWith('/api/city')?{jazz:OFFICIAL_JAZZ}:
  {holder:true,address:wallet,day:'2026-11-22',at:AT,validUntil:AT+600,balance:'0',min:'100000000000000000000000',...patch});
 const standing='1000000000000000000000000';
 assert.equal((await verifyHolder(header,f.env,{clock:f.clock,fetcher:site({standing,cats:1})})).tier.name,'Bandleader');
 const read=await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site({standing,cats:1})});
 assert.equal(read.tier,'Bandleader');assert.equal(read.left,999);
 const member=await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site({cats:1})});
 assert.equal(member.tier,'Member');assert.equal(member.left,18);
 for(const patch of [{cats:true},{cats:1,address:'0x'+'c'.repeat(40)},{cats:1,holder:false},{cats:null}]){
  assert.equal(await consumeHolderRead(request(),f.env,{clock:f.clock,fetcher:site(patch)}),null);
 }
});
