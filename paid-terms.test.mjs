import {cityCheck} from './city-check-payment.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const f=readFileSync(new URL('./worker.mjs',import.meta.url),'utf8');
const a=f.indexOf('const legacyBaseReceiver'),b=f.indexOf('async function paid(req',a);
const source=f.slice(a,b);
const CITY='0xCity', CAT='0xCat1', NONHOUSE='0xCat2', HOLDER='0xHolder2';
const reqOf=resource=>({scheme:'exact',network:'robinhood',resource,payTo:CAT,maxAmountRequired:'900000',extra:{name:'USDG',version:'2'}});
let holderReads=0;
const cfg=(city)=>({cityCheck,CITY_WALLET:city,houseHolder:h=>h==='0xHolder1',CHAIN_ID:4663,BASE_USDC:'base-usdc',SOL_PAYTO:'solana-wallet',
 SOL_USDC:'sol-usdc',SOL_FEEPAYER:'existing-facilitator',SOL_V2:'solana:fixture',NJC_8004:()=>({id:26063}),
 houseCat:async id=>id==='1',boundLeg:async()=>null,catWallet:async id=>id==='2'?NONHOUSE:null,catHolderEOA:async id=>(holderReads++,id==='2'?HOLDER:id==='1'?'0xHolder1':null),
 v2Of:r=>({scheme:r.scheme,payTo:r.payTo,asset:r.asset,network:'eip155:4663',amount:r.maxAmountRequired})});
const resolver=city=>runInNewContext(source+';paidTerms',cfg(city));
const url=(p='')=>new URL('https://example.test/x402/income-read?agent=26063'+p);
test('the unpaid offer reads the Cat holder once (HEY retest note: it was twice)',async()=>{
  holderReads=0; await resolver(CITY)(url(),reqOf); assert.equal(holderReads,1);
  holderReads=0; await resolver(CITY)(url('&cat=2'),reqOf); assert.equal(holderReads,1);
});
test('house default uses same known treasury for HTTP and exported challenge',async()=>{
  const r=await resolver(CITY)(url(),reqOf);
  assert.equal(r.requirement.payTo,CITY);
  assert.equal(r.accepts.find(a=>a.network==='eip155:4663').payTo,CITY);
  assert.equal(r.req2.payTo,CITY);
  assert.equal(r.baseReq.payTo,CITY);
  assert.equal(r.solReq.payTo,'solana-wallet');
  assert.equal(r.requirement.maxAmountRequired,'900000');
  assert.match(f,/checkRead\(\(\) => paidTerms\(url, reqOf, HOLDER_ENV, selected\)/);
  assert.match(f,/await paidTerms\(resource, run\[1\], env, boundRail/);
  assert.match(f,/const \{accepts[^}]*\} = terms/); // the MCP challenge quotes the same terms (demand lane: plus their v2 entries)
});
test('nonhouse routes its existing Cat and holder, unknown refuses, absent city preserves legacy',async()=>{
 const foreign=await resolver(CITY)(url('&cat=2'),reqOf);
 assert.equal(foreign.requirement.payTo,NONHOUSE);
 assert.equal(foreign.baseReq.payTo,HOLDER);
 assert.equal(foreign.solReq,null);assert.equal(foreign.sol2,null);
 assert(!foreign.accepts.some(x=>x.network==='solana'));
 assert.equal(await resolver(CITY)(url('&cat=999'),reqOf),null);
 assert.equal((await resolver('')(url(),reqOf)).requirement.payTo,CAT);
 assert.match(f,/q\.delete\('cat'\)/);
});

test('holder-bound legs: Base pays the bound account, Solana is offered only with a bound account; house routes unchanged',async()=>{
 const bound=(chain)=>({...cfg(CITY),boundLeg:async(cat,c)=>cat==='2'&&c===chain?(c==='solana'?'HolderSolanaAccount':'0xBoundBase'):null});
 const b=await runInNewContext(source+';paidTerms',bound('base'))(url('&cat=2'),reqOf);
 assert.equal(b.baseReq.payTo,'0xBoundBase');assert.equal(b.solReq,null);assert.equal(b.requirement.payTo,NONHOUSE);
 const s=await runInNewContext(source+';paidTerms',bound('solana'))(url('&cat=2'),reqOf);
 assert.equal(s.solReq.payTo,'HolderSolanaAccount');assert.equal(s.baseReq.payTo,HOLDER);assert(s.accepts.some(x=>x.network==='solana'&&x.payTo==='HolderSolanaAccount'));
 const h=await runInNewContext(source+';paidTerms',bound('solana'))(url(),reqOf);
 assert.equal(h.solReq.payTo,'solana-wallet');assert.equal(h.baseReq.payTo,CITY);
});
