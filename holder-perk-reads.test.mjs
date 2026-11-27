// A site-named holder perk for free paid reads (holder-entitlement.mjs): the site's proof names perk.level (2 or 3).
// consumeHolderRead then serves free reads at that tier's count even without $JAZZ; a higher $JAZZ tier wins; junk in the
// field is ignored; verifyHolder (first look, fee-free note) stays $JAZZ-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {consumeHolderRead,verifyHolder,perkTier,OFFICIAL_JAZZ} from './holder-entitlement.mjs';
const wallet='0x'+'a'.repeat(40),signature='0x'+'b'.repeat(130),now=Date.parse('2026-11-27T20:00:00Z'),AT=Math.floor(now/1000)-30,MIN='100000000000000000000000';
const header=wallet+'.'+AT+'.'+signature,request=()=>new Request('https://public.example/x402/ledger',{headers:{'x-jazz-holder':header}});
async function fixture(t,proof){
 const db=new DatabaseSync(':memory:');db.exec(await readFile(new URL('./migrations/0001-holder-read-quota.sql',import.meta.url),'utf8'));t.after(()=>db.close());
 const env={JAZZ_TOKEN:OFFICIAL_JAZZ,QDB:{prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)??null};}};}}};
 const fetcher=async url=>String(url).endsWith('/api/city')?Response.json({jazz:OFFICIAL_JAZZ}):Response.json({address:wallet,day:'2026-11-27',at:AT,validUntil:AT+600,min:MIN,...proof});
 return {env,db,fetcher,clock:()=>now};
}
const drain=async f=>{let n=0,last=null;for(let i=0;i<1100;i++){const r=await consumeHolderRead(request(),f.env,f);if(!r)break;n++;last=r;}return {n,last};};
test('perkTier reads only level 2 or 3',()=>{
 assert.equal(perkTier({perk:{level:2}}).name,'Player');assert.equal(perkTier({perk:{level:3}}).name,'Bandleader');
 for(const p of [{},{perk:null},{perk:{level:4}},{perk:{level:1}},{perk:{level:'3'}},{perk:{level:2.5}}])assert.equal(perkTier(p),null);
});
test('a perk Player with no $JAZZ gets 100 free reads, marked via perk',async t=>{
 const f=await fixture(t,{holder:false,balance:'0',standing:'0',perk:{level:2,tier:'Player'}}),{n,last}=await drain(f);
 assert.equal(n,100);assert.equal(last.tier,'Player');assert.equal(last.via,'perk');
});
test('a perk Bandleader gets 1000 (the tier count, never above 1000)',async t=>{
 const f=await fixture(t,{holder:false,balance:'0',standing:'0',perk:{level:3}});assert.equal((await drain(f)).n,1000);
});
test('a higher $JAZZ tier wins; a Member with a Player perk reads at Player',async t=>{
 const head=await fixture(t,{holder:true,balance:'30000000000000000000000000',standing:'30000000000000000000000000',perk:{level:3}});
 const r=await consumeHolderRead(request(),head.env,head);assert.equal(r.tier,'Headliner');assert.equal(r.via,undefined);
 const mem=await fixture(t,{holder:true,balance:MIN,standing:MIN,perk:{level:2}}),{n,last}=await drain(mem);
 assert.equal(n,100);assert.equal(last.via,'perk');
});
test('no $JAZZ and no valid perk: no free read; junk perk ignored',async t=>{
 for(const perk of [undefined,{level:4},{level:'2'},{}]){
  const f=await fixture(t,{holder:false,balance:'0',standing:'0',...(perk?{perk}:{})});assert.equal(await consumeHolderRead(request(),f.env,f),null);
 }
});
test('the other proof checks still bind a perk-only proof (stale key, wrong day, wrong address)',async t=>{
 for(const patch of [{validUntil:AT-1},{day:'2026-11-26'},{address:'0x'+'c'.repeat(40)},{min:'0'},{balance:'NaN'}]){
  const f=await fixture(t,{holder:false,balance:'0',standing:'0',perk:{level:3},...patch});assert.equal(await consumeHolderRead(request(),f.env,f),null);
 }
});
test('verifyHolder stays $JAZZ-only: a perk-only proof is not a holder',async t=>{
 const f=await fixture(t,{holder:false,balance:'0',standing:'0',perk:{level:3}});
 assert.equal(await verifyHolder(header,f.env,f),null);
});
test('verifyHolder with perk:true (the jobs board) counts a perk-only proof; a $JAZZ proof is unchanged',async t=>{
 const f=await fixture(t,{holder:false,balance:'0',standing:'0',perk:{level:3}});
 const v=await verifyHolder(header,f.env,{...f,perk:true});assert.equal(v.tier.name,'Bandleader');assert.equal(v.via,'perk');
 const g=await fixture(t,{holder:true,balance:MIN,standing:MIN,perk:{level:3}});
 const w=await verifyHolder(header,g.env,{...g,perk:true});assert.equal(w.tier.name,'Member');assert.equal(w.via,undefined);
 for(const perk of [{level:1},{level:4},{}]){const h=await fixture(t,{holder:false,balance:'0',standing:'0',perk});assert.equal(await verifyHolder(header,h.env,{...h,perk:true}),null);}
});
