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

test('paper quote converts six-decimal USDG and uses the minimum ETH for the buy',async()=>{
  const {paperQuote}=await import('./explorer-markets.mjs');
  const seen=[];
  const quote=async(_,args)=>{seen.push(args);return {structuredContent:{...args,chainId:'4663',outputToken:args.side==='sell'?'0x'+'0'.repeat(40):token.address,amountOut:'400',minOut:'395',outputDecimals:18,routerFeeBps:{bad:'field'}}};};
  const args={budgetUsdg:'2.5',token:token.address,trader:quoteTokenAddress()};
  function quoteTokenAddress(){return '0x'+'4'.repeat(40);}
  const readToken=async()=>({...token,decimals:18});
  const prepare=async a=>({structuredContent:{qproof:{level:'watch',label:'Watch'},quote:{netAmountOut:'0x19a',routerFeeBps:'30'},cityCheck:{checked:true,deadline:Math.floor(Date.now()/1000)+6,trader:a.trader,token:a.token,currencyOut:a.token,pays:{amount:a.amountIn,currency:'0x'+'0'.repeat(40)},minOut:'400'}}});
  const result=await paperQuote(args,quote,readToken,prepare);assert.equal(seen[0].amountIn,'2500000');assert.equal(result.buy.input,'395');assert.equal(result.status,'quote');assert.equal(result.buy.amountOut,'410');assert(Date.parse(result.expiresAt)<=Date.now()+6000);
  assert.equal(result.conversion.routerFeeBps,null);
  assert.equal(result.buy.routerFeeBps,30);
  assert.equal(result.qproof.verdict,'watch');
  await assert.rejects(paperQuote(args,quote,async()=>({...token,decimals:18,name:'ΕΤΗ'}),prepare),/identity/);
  await assert.rejects(paperQuote(args,async()=>({isError:true}),readToken,prepare),/No matching/);
  await assert.rejects(paperQuote(args,quote,readToken,async()=>({})),/verify the buy/);
});

test('default market reader preserves the host fetch receiver',async t=>{
  t.mock.method(globalThis,'fetch',function(){assert.equal(this,globalThis);return Response.json({pairs:[]});});
  assert.deepEqual((await searchMarkets({query:'sample'})).markets,[]);
});

test('native ETH remains a valid pair and a hidden-character copy is excluded',async()=>{
  const native={address:'0x'+'0'.repeat(40),symbol:'ETH',name:'Ether'};
  const copy={...quote,symbol:'E\u200bTH'};
  const read=async()=>Response.json({pairs:[{chainId:'robinhood',baseToken:token,quoteToken:native},{chainId:'robinhood',baseToken:token,quoteToken:copy}]});
  assert.deepEqual((await searchMarkets({query:'OAK'},read)).markets.map(x=>x.pairToken),[native.address]);
  const bad=await searchMarkets({query:copy.address},async()=>Response.json([{chainId:'robinhood',baseToken:copy,quoteToken:token}]));
  assert.match(bad.warning,/counterfeit/);assert.deepEqual(bad.markets,[]);
});

test('native ETH labels are reserved even in token names and across alphabets',async()=>{
  for(const fake of [{...quote,symbol:'ΕΤΗ'},{...quote,name:'ETH'},{...quote,name:'Ether'}]){
    const resp=await searchMarkets({query:quote.address},async()=>Response.json([{chainId:'robinhood',baseToken:fake,quoteToken:token}]));
    assert.deepEqual(resp.markets,[]);
    assert.match(resp.warning,/counterfeit/);
  }
});
test('an unresolved v4 index side never identifies native currency as wrapped',async()=>{
  const wrapped={address:'0x0bd7d308f8e1639fab988df18a8011f41eacad73',name:'Wrapped Ether',symbol:'WETH'};
  const pair={chainId:'robinhood',quoteToken:wrapped,baseToken:token,pairAddress:'0x'+'a'.repeat(64)};
  const read=async()=>Response.json({pairs:[pair,{...pair,pairAddress:'0x'+'b'.repeat(40)}]});
  assert.deepEqual((await searchMarkets({query:'OAK'},read)).markets.map(row=>row.pairToken),[null,wrapped.address]);
  assert.deepEqual((await searchMarkets({query:'WETH'},read)).markets.map(row=>row.pairToken),[token.address]);
});
