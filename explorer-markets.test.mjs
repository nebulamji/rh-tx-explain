import test from 'node:test';
import assert from 'node:assert/strict';
import {searchMarkets,strategyDraft} from './explorer-markets.mjs';
const token={address:'0x'+'1'.repeat(40),symbol:'OAK',name:'Oak'},quote={address:'0x'+'2'.repeat(40),symbol:'TEST'};
test('search covers both sides, duplicate pools, wrong chains and failed reads',async()=>{
  const pair={chainId:'robinhood',quoteToken:token,baseToken:quote};
  const read=async()=>Response.json({pairs:[pair,pair,{...pair,chainId:'base'}]});
  assert.deepEqual((await searchMarkets({query:'$OAK'},read)).markets.map(m=>[m.address,m.pair]),[[token.address,'TEST']]);
  await assert.rejects(searchMarkets({query:'OAK'},async()=>new Response('',{status:503})),/unavailable/);
});
test('three-week paper draft preserves budget units, never authorizes a trade',()=>{
  const args={budgetUsdg:'400',days:21,tokens:[token.address,quote.address]};
  assert.deepEqual(strategyDraft(args).tokens,args.tokens);assert.equal(strategyDraft(args).status,'draft');
  assert.throws(()=>strategyDraft({...args,tokens:['OAK']}));assert.throws(()=>strategyDraft({...args,budgetUsdg:'4e2'}));
});
