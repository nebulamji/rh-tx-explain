// Actual Worker handler with synthetic verification/settlement and native reads.
// No real signature, customer, funds, network call or payment is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
const CITY='0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906',A='0x'+'1'.repeat(40),TX='0x'+'2'.repeat(64);
let failHistory=false,lag=0,verified=0,settled=0,reads=0,verify=true,ownerChanged=false,changeDuringWork=false;
globalThis.fetch=async(input,init)=>{
 const url=String(input),body=JSON.parse(init.body);
 if(url.endsWith('/verify')){verified++;if(lag)await new Promise(r=>setTimeout(r,lag));return Response.json({isValid:verify,invalidReason:'synthetic denial'});}
 if(url.endsWith('/settle')){settled++;return Response.json({success:true,transaction:TX,payer:A});}
 assert(Array.isArray(body));
 return Response.json(body.map(x=>{
  let result;
  if(x.method==='eth_chainId')result='0x'+(4663).toString(16);
  else if(x.method==='eth_getBlockByNumber')result={number:'0x100',hash:'0x'+'a'.repeat(64),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)};
  else if(x.method==='eth_call')result='0x'+'0'.repeat(24)+(ownerChanged?'3'.repeat(40):'ff122dfec6029510aa36996ec6f5a67c84d75bdb');
  else if(x.method==='eth_getCode')result='0x';
  else if(x.method==='eth_blockNumber'){result=failHistory?'invalid-block':'0x10';reads++;}
  else if(x.method==='eth_getLogs'){result=[];reads++;if(changeDuringWork)ownerChanged=true;}
  else throw Error('Unexpected synthetic native read');
  return {jsonrpc:'2.0',id:x.id,result};
 }));
};
// Each request carries its own payment: one payment buys one answer (x402-claim.mjs).
let n=0;const SQLITE=new DatabaseSync(':memory:'),ENV={CITY_WALLET:CITY,QDB:d1(SQLITE)};
const request=(network,address=A)=>new Request('https://fixture.example/x402/poison-check?address='+address,
 {headers:{'x-payment':Buffer.from(JSON.stringify({x402Version:1,network,payload:network==='solana'?'fixture-no-signature-'+(n++):{signature:'0x'+'ab'.repeat(65),authorization:{from:A,validBefore:'9999999999',nonce:'0x'+(n++).toString(16).padStart(64,'e')}}})).toString('base64')}});
for(const network of ['robinhood','eip155:8453','solana'])test('successful '+network+' paid handler returns its receipt after one synthetic settlement',async()=>{
 verified=settled=reads=0;verify=true;ownerChanged=changeDuringWork=false;
 const response=await worker.fetch(request(network),ENV,{});
 assert.equal(response.status,200);const r=await response.json();
 assert.equal(r.payment.tx,TX);assert.equal(r.payment.cat,1);assert.equal(settled,1);assert.equal(verified,1);assert(reads>0);
 assert.equal(r.payment.network,network==='eip155:8453'?'base':network);
 assert(response.headers.get('payment-response'));assert(response.headers.get('x-payment-response'));
});
test('a failed read is never settled and a rejected payment never runs work',async()=>{
 verified=settled=reads=0;verify=true;ownerChanged=changeDuringWork=false;
 const bad=await worker.fetch(request('robinhood','bad'),ENV,{});
 assert.equal(bad.status,400);assert.equal(verified,0);assert.equal(settled,0);assert.equal(reads,0);
 failHistory=true;
 try {
   const unavailable=await worker.fetch(request('robinhood'),ENV,{});
   assert.equal(unavailable.status,400);assert.equal(verified,1);assert.equal(settled,0);assert.ok(reads>0);
 } finally {failHistory=false;}
 verified=settled=reads=0;verify=false;
 const refused=await worker.fetch(request('robinhood'),ENV,{});
 assert.equal(refused.status,402);assert.equal(settled,0);assert.equal(reads,0);
});
test('a seller transfer during work prevents settlement to the old treasury route',async()=>{
 // a whole read (not the shared history store's copy, which this fixed head leaves with no blocks to read) does log searches
 try{SQLITE.exec('DELETE FROM njc_history_reads');}catch{}
 verified=settled=reads=0;verify=true;ownerChanged=false;changeDuringWork=true;
 const response=await worker.fetch(request('robinhood'),ENV,{});
 assert.equal(response.status,409);assert.equal(verified,1);assert.equal(settled,0);
 ownerChanged=changeDuringWork=false;
});
test('Cat1 sold outside the project no longer routes RH to the City or Base to a cached old owner',async()=>{
 verified=settled=reads=0;verify=true;ownerChanged=true;changeDuringWork=false;
 const response=await worker.fetch(new Request('https://fixture.example/x402/poison-check?address='+A),ENV,{});
 assert.equal(response.status,402);const q0=await response.json(),q={accepts:[...(q0.acceptsRobinhood||[]),...q0.accepts]}; // demand lane: Robinhood Chain sits in acceptsRobinhood
 assert.equal(q.accepts.find(x=>x.network==='robinhood').payTo.toLowerCase(),'0x1479be07e26976fd712db34f7bc1b8ac523f806e');
 assert.equal(q.accepts.find(x=>x.network==='base').payTo,'0x'+'3'.repeat(40));
 assert(!q.accepts.some(x=>x.network==='solana'));
 const v2=JSON.parse(Buffer.from(response.headers.get('payment-required'),'base64').toString());
 assert(v2.accepts.every(x=>x&&!x.network.startsWith('solana')));
 assert.equal(settled,0);ownerChanged=false;
});
test('an outside holder is never charged into the project Solana receiver',async()=>{
 verified=settled=reads=0;verify=true;ownerChanged=true;changeDuringWork=false;
 const response=await worker.fetch(request('solana'),ENV,{});
 assert.equal(response.status,402);const q=await response.json();assert.match(q.error,/No holder-authorized Solana/);
 assert.equal(verified,0);assert.equal(settled,0);assert.equal(reads,0);ownerChanged=false;
});

// QA 2026-11-26 (D3): the same paid read sent four times at once with one payment got four answers. Now one.
test('one payment sent four times at once gets one answer; the other three are refused before any work',async()=>{
 verified=settled=reads=0;verify=true;ownerChanged=changeDuringWork=false;lag=15;
 const h={'x-payment':Buffer.from(JSON.stringify({x402Version:1,network:'robinhood',payload:{signature:'0x'+'ab'.repeat(65),authorization:{from:A,validBefore:'9999999999',nonce:'0x'+'d4'.repeat(32)}}})).toString('base64')};
 const rs=await Promise.all([0,1,2,3].map(()=>worker.fetch(new Request('https://fixture.example/x402/poison-check?address='+A,{headers:h}),ENV,{})));
 lag=0;
 assert.deepEqual(rs.map(r=>r.status).sort(),[200,409,409,409]);assert.equal(settled,1);
});
