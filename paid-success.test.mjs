// Actual Worker handler with synthetic verification/settlement and native reads.
// No real signature, customer, funds, network call or payment is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
const CITY='0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906',A='0x'+'1'.repeat(40),TX='0x'+'2'.repeat(64);
let verified=0,settled=0,reads=0,verify=true;
globalThis.fetch=async(input,init)=>{
 const url=String(input),body=JSON.parse(init.body);
 if(url.endsWith('/verify')){verified++;return Response.json({isValid:verify,invalidReason:'synthetic denial'});}
 if(url.endsWith('/settle')){settled++;return Response.json({success:true,transaction:TX,payer:A});}
 assert(Array.isArray(body));reads++;
 return Response.json(body.map(x=>({jsonrpc:'2.0',id:x.id,result:x.method==='eth_blockNumber'?'0x10':x.method==='eth_getLogs'?[]:null})));
};
const request=(network,address=A)=>new Request('https://fixture.example/x402/poison-check?address='+address,
 {headers:{'x-payment':Buffer.from(JSON.stringify({x402Version:1,network,payload:'fixture-no-signature'})).toString('base64')}});
for(const network of ['robinhood','eip155:8453','solana'])test('successful '+network+' paid handler returns its receipt after one synthetic settlement',async()=>{
 verified=settled=reads=0;verify=true;
 const response=await worker.fetch(request(network),{CITY_WALLET:CITY},{});
 assert.equal(response.status,200);const r=await response.json();
 assert.equal(r.payment.tx,TX);assert.equal(r.payment.cat,1);assert.equal(settled,1);assert.equal(verified,1);assert(reads>0);
 assert.equal(r.payment.network,network==='eip155:8453'?'base':network);
 assert(response.headers.get('payment-response'));assert(response.headers.get('x-payment-response'));
});
test('a failed read is never settled and a rejected payment never runs work',async()=>{
 verified=settled=reads=0;verify=true;
 const bad=await worker.fetch(request('robinhood','bad'),{CITY_WALLET:CITY},{});
 assert.equal(bad.status,400);assert.equal(verified,1);assert.equal(settled,0);assert.equal(reads,0);
 verified=settled=reads=0;verify=false;
 const refused=await worker.fetch(request('robinhood'),{CITY_WALLET:CITY},{});
 assert.equal(refused.status,402);assert.equal(settled,0);assert.equal(reads,0);
});
