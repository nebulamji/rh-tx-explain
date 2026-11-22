import test from 'node:test';
import assert from 'node:assert/strict';
import {economyCall} from './economics.mjs';
const treasury='0x'+'a'.repeat(40),jobId='abcdef012345',hash='0x'+'b'.repeat(64);
const noNetwork=async()=>{throw Error('Network must not be used for the bound public store');};
function store({rows=[],job=null}={}){
 const queries=[];
 return {queries,treasury,db:{prepare(sql){
  assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/SELECT \*|INSERT|UPDATE|DELETE|CREATE|grant_json|signature|result_url|spec|\bbody\b|\bnote\b/i);
  queries.push(sql);return {bind(id){assert.equal(id,jobId);return {first:async()=>job};},all:async()=>({results:rows})};
 }}};
}
test('bound store returns only public fields and still does not verify a release',async()=>{
 const s=store({job:{id:jobId,status:'released',taker_wallet:treasury,result_hash:hash,release_tx:hash,amount:'1',asset:'USDG'}});
 const r=await economyCall('job_receipt',{jobId},noNetwork,undefined,s);
 assert.equal(r.sourceKind,'public-field-store-read');assert.equal(r.delivery.hash,hash);
 assert.equal(r.settlement.verified,false);assert.equal(r.settlement.paidAmount,null);
});
test('missing jobs remain 404 and invalid input cannot query the store',async()=>{
 const s=store();await assert.rejects(economyCall('job_receipt',{jobId},noNetwork,undefined,s),{status:404});
 const count=s.queries.length;
 await assert.rejects(economyCall('job_receipt',{jobId,url:'https://example.com'},noNetwork,undefined,s),{status:400});
 assert.equal(s.queries.length,count);
});
test('exact decimal fees retain precision; JAZZ reports are not verified burns or income',async()=>{
 const s=store({rows:[{asset:'USDG',fee:'0.000001'},{asset:'USDG',fee:'0.000002'},
  {asset:'JAZZ',fee:'9007199254740993.000000000000000001',community:treasury}]});
 const r=await economyCall('city_economics',{},noNetwork,undefined,s);
 assert.equal(r.observed.cityReportedFeesByAsset.USDG,'0.000003');
 assert.equal(r.observed.cityReportedBurnsByAsset.JAZZ,'9007199254740993.000000000000000001');
 assert.equal(r.observed.configuredCityJobFeeBps,null);
 assert.equal(r.unverified.burnTransfers.state,'unknown');assert.equal(r.unverified.holdings.state,'unknown');
 assert.equal(r.observed.communityTreasuryHoldings[0].amount,null);
});
test('oversized coverage and invalid fee evidence are unavailable, never a zero report',async()=>{
 for(const rows of [Array(2001).fill({asset:'USDG',fee:'1'}),[{asset:'USDG',fee:'NaN'}]])
  await assert.rejects(economyCall('city_economics',{},noNetwork,undefined,store({rows})),{status:502});
});
