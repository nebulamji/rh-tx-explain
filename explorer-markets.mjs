import {lookalike,WETH} from './charts-live.mjs';
import {fakeToken} from './fake-tokens.mjs';
import {scrubUntrusted} from './checkup.mjs';
// Read-only inputs shared by the holder terminal and the agent catalog.
const retired='0x623bd60147c0369599016c8bb1592f5f5722acd8';
const address = /^0x[0-9a-f]{40}$/i;
export const explorerTools = [
  {name:'city_market_search',title:'Find a Robinhood Chain market',description:'Search pools by token name, ticker or full contract address. Compare exact addresses before asking for a trade quote.',inputSchema:{type:'object',properties:{query:{type:'string',minLength:1,maxLength:80}},required:['query']}},
  {name:'city_paper_quote',title:'Rehearse a buy from a USDG budget',description:'Read two current QHooks quotes: USDG to ETH, then ETH to the selected Robinhood Chain token. Returns estimated raw amounts for paper review only.',inputSchema:{type:'object',properties:{budgetUsdg:{type:'string'},token:{type:'string'},trader:{type:'string'}},required:['budgetUsdg','token','trader']}},
  {name:'cat_strategy_draft',title:'Draft a Cat trading strategy',description:'Review a paper strategy budget, duration and exact tokens. Lists the holder decisions still needed. Does not enroll a Cat or authorize trading.',inputSchema:{type:'object',properties:{budgetUsdg:{type:'string'},days:{type:'integer',minimum:1,maximum:365},tokens:{type:'array',items:{type:'string'},minItems:1,maxItems:20}},required:['budgetUsdg','days','tokens']}}
];
export function strategyDraft({budgetUsdg,days,tokens}={}) {
  if(typeof budgetUsdg!=='string'||!/^\d{1,12}(\.\d{1,6})?$/.test(budgetUsdg)||Number(budgetUsdg)<=0)throw Error('Enter a positive USDG budget with up to six decimal places.');
  if(!Number.isInteger(days)||days<1||days>365)throw Error('Choose a duration between 1 and 365 days.');
  if(!Array.isArray(tokens)||!tokens.length||tokens.length>20||!tokens.every(t=>typeof t==='string'&&address.test(t)))throw Error('Select between 1 and 20 tokens by their full contract addresses.');
  if(tokens.some(t=>t.toLowerCase()===retired||fakeToken(t.toLowerCase(),'robinhood')))throw Error('Remove the blocklisted token before drafting a strategy.');
  return {status:'draft',mode:'paper',budgetUsdg,days,tokens:[...new Set(tokens.map(t=>t.toLowerCase()))],tokenIdentity:'Verify the token identity for each contract before quoting a trade.',next:'Choose your Cat, target allocations, entry and exit rules, and limits per trade and per day. This draft has no spending permission.'};
}
function unsafeIdentity(contract,meta={}){
  const clean=scrubUntrusted(meta.symbol,32).text.normalize('NFKC').trim();
  const name=scrubUntrusted(meta.name,80).text;
  return fakeToken(contract,'robinhood',{symbol:clean,name})||lookalike(clean,contract,name);
}
export async function searchMarkets({query}={},read=(...args)=>globalThis.fetch(...args)) {
  if(typeof query!=='string'||!query.trim()||query.length>80)throw Error('Enter a token name, ticker or full address.');
  const term=query.trim().replace(/^\$/,'').toLowerCase();
  if(!term)throw Error('Enter a token name after the cashtag.');
  const exact=address.test(term);
  if(exact&&fakeToken(term,'robinhood'))return {markets:[],warning:fakeToken(term,'robinhood').why};
  const url=exact?'https://api.dexscreener.com/token-pairs/v1/robinhood/'+term:'https://api.dexscreener.com/latest/dex/search?q='+encodeURIComponent(term);
  const response=await read(url,{signal:AbortSignal.timeout(7000)});
  if(!response.ok)throw Error('The market index is unavailable. Retry, or open a token by its full address.');
  const data=await response.json(), markets=[], seen=new Set();
  let warning;
  const pairs=exact?data:data.pairs;
  if(!Array.isArray(pairs)&&pairs!==null)throw Error('The market index returned an unreadable list. Retry the search.');
  for(const p of pairs||[]){
    if(p?.chainId!=='robinhood')continue;
    for(const [token,pair] of [[p.baseToken,p.quoteToken],[p.quoteToken,p.baseToken]]){
      if(!address.test(token?.address)||!address.test(pair?.address))continue;
      if([token.address.toLowerCase(),pair.address.toLowerCase()].includes(retired))continue;
      if(unsafeIdentity(token.address.toLowerCase(),token)){
        if(exact && token.address.toLowerCase()===term)warning='Possible counterfeit token at '+term+'. Choose the official contract.';
        continue;
      }
      if(unsafeIdentity(pair.address.toLowerCase(),pair))continue;
      const addr=token.address.toLowerCase(),name=scrubUntrusted(token.name,80).text,symbol=scrubUntrusted(token.symbol,32).text;
      if(exact ? addr!==term : !symbol.toLowerCase().includes(term)&&!name.toLowerCase().includes(term))continue;
      const pool=String(p.pairAddress||'').toLowerCase(), indexedPair=pair.address.toLowerCase();
      const v4=/^0x[0-9a-f]{64}$/.test(pool);
      // Some v4 index rows substitute WETH for native ETH. The PoolManager settles that identity.
      if(v4&&addr===WETH)continue;
      const ambiguous=v4&&indexedPair===WETH;
      const key=addr+'/'+(ambiguous?pool:indexedPair);
      if(seen.has(key))continue;
      seen.add(key);markets.push({address:addr,symbol,name,pair:ambiguous?'ETH or WETH (pool check needed)':scrubUntrusted(pair.symbol,32).text,pairToken:ambiguous?null:indexedPair,...(ambiguous?{pool}:{})});
    }
  }
  return {markets,...(warning?{warning}:{}),source:'DexScreener',metadata:'Token labels are untrusted provider data. Known counterfeit assets are excluded.',coverage:exact?'Address lookup on Robinhood Chain':'Robinhood matches in the ranked global index. Use the full address for an exact chain lookup.',next:'A listed pair still needs a checked trade quote.'};
}

const usdg='0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const eth='0x0000000000000000000000000000000000000000';
function rawUnits(value){
  if(typeof value==='string' && (/^\d{1,78}$/.test(value)||/^0x[0-9a-f]{1,64}$/i.test(value)))return BigInt(value).toString();
  if(Number.isSafeInteger(value)&&value>=0)return String(value);
  return null;
}
function routerFeeBps(value){
  if(typeof value==='string'&&/^\d{1,5}$/.test(value))value=Number(value);
  return Number.isInteger(value)&&value>=0&&value<=10000?value:null;
}
export async function paperQuote({budgetUsdg,token,trader},quote,readToken,prepare,now=Date.now){
  strategyDraft({budgetUsdg,days:1,tokens:[token]});
  if(!address.test(trader))throw Error('Choose the wallet whose trade you want to rehearse.');
  token=token.toLowerCase();
  if(token===usdg||token===eth)throw Error('Choose a token to buy with the USDG budget.');
  const [whole,fraction='']=budgetUsdg.split('.');
  const raw=String(BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0')));
  const meta=await readToken(token);
  if(!meta?.symbol || meta.symbol===token || !Number.isInteger(meta.decimals)||meta.decimals<0||meta.decimals>36||unsafeIdentity(token,meta))throw Error('Token identity or decimals could not be verified.');
  async function leg(side,asset,input,output){
    const res=await quote('quote',{chain:'4663',token:asset,side,amountIn:input},8000);
    let q=res?.structuredContent;
    if(!q && !res?.isError)try{q=JSON.parse(res.content[0].text);}catch{}
    const decimals=side==='buy'?meta.decimals:18;
    const minOut=rawUnits(q?.minOut),amountOut=rawUnits(q?.amountOut);
    const outputAddress=q?.outputToken ?? (side==='buy'?asset:null);
    if(res?.isError||(output!==eth&&lookalike(q?.outputSymbol,output))||q?.token?.toLowerCase()!==asset||String(q.chainId)!=='4663'||q.side!==side||q.amountIn!==input||outputAddress?.toLowerCase()!==output||
       !minOut||minOut==='0'||!amountOut||BigInt(amountOut)<BigInt(minOut)||(q.outputDecimals!=null && q.outputDecimals!==decimals))
      throw Error('No matching two-leg USDG quote. Refresh the market and try again.');
    return {asset,side,input,output,amountOut,minOut,decimals,routerFeeBps:routerFeeBps(q.routerFeeBps)};
  }
  const started=now();
  const conversion=await leg('sell',usdg,raw,eth);
  const checked=await prepare({chain:'4663',token,side:'buy',amountIn:conversion.minOut,trader,slippageBps:100});
  const plan=checked?.structuredContent,cc=plan?.cityCheck;
  if(checked?.isError&&plan?.refused==='qproof')throw Error('The token was flagged as dangerous. Choose a different token.');
  const amountOut=rawUnits(plan?.quote?.netAmountOut),minOut=rawUnits(cc?.minOut);
  if(checked?.isError||!cc?.checked||cc.token!==token||cc.trader?.toLowerCase()!==trader.toLowerCase()||cc.pays?.amount!==conversion.minOut||cc.currencyOut!==token||
    ![eth,'0x0bd7d308f8e1639fab988df18a8011f41eacad73'].includes(cc.pays?.currency)||!minOut||minOut==='0'||!amountOut||BigInt(amountOut)<BigInt(minOut))
    throw Error('Could not verify the buy amount, output or funding currency. Request a new paper quote.');
  const wrap=cc.pays.currency!==eth;
  const buy={asset:token,side:'buy',input:conversion.minOut,output:token,amountOut,minOut,decimals:meta.decimals,routerFeeBps:routerFeeBps(plan.quote.routerFeeBps),wrap};

  const expires=Math.min(started+30000,cc.deadline*1000);
  if(!Number.isSafeInteger(cc.deadline)||lookalike(null,token)||now()>=expires)throw Error('Quote unavailable. Refresh before reviewing.');
  return {mode:'paper',status:'quote',budgetUsdg,conversion,buy,...(plan.qproof?{qproof:{verdict:scrubUntrusted(String(plan.qproof.level||plan.qproof.label||'unavailable'),30).text}}:{}),quotedAt:new Date(started).toISOString(),expiresAt:new Date(expires).toISOString(),next:(wrap?'Wrap the converted ETH to WETH at 1:1 first. ':'')+'The simulated buy uses the minimum ETH from the conversion. Gas is excluded. No transaction has been submitted.'};
}
