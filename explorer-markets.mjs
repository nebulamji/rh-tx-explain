import {fakeToken} from './fake-tokens.mjs';
import {scrubUntrusted} from './checkup.mjs';
// Read-only inputs shared by the holder terminal and the agent catalog.
const address = /^0x[0-9a-f]{40}$/i;
export const explorerTools = [
  {name:'city_market_search',title:'Find a Robinhood Chain market',description:'Search pools by token name, ticker or full contract address. Compare exact addresses before asking for a trade quote.',inputSchema:{type:'object',properties:{query:{type:'string',minLength:1,maxLength:80}},required:['query']}},
  {name:'cat_strategy_draft',title:'Draft a Cat trading strategy',description:'Review a paper strategy budget, duration and exact tokens. Lists the holder decisions still needed. Does not enroll a Cat or authorize trading.',inputSchema:{type:'object',properties:{budgetUsdg:{type:'string'},days:{type:'integer',minimum:1,maximum:365},tokens:{type:'array',items:{type:'string'},minItems:1,maxItems:20}},required:['budgetUsdg','days','tokens']}}
];
export function strategyDraft({budgetUsdg,days,tokens}={}) {
  if(typeof budgetUsdg!=='string'||!/^\d{1,12}(\.\d{1,6})?$/.test(budgetUsdg)||Number(budgetUsdg)<=0)throw Error('Enter a positive USDG budget with up to six decimal places.');
  if(!Number.isInteger(days)||days<1||days>365)throw Error('Choose a duration between 1 and 365 days.');
  if(!Array.isArray(tokens)||!tokens.length||tokens.length>20||!tokens.every(t=>typeof t==='string'&&address.test(t)))throw Error('Select between 1 and 20 tokens by their full contract addresses.');
  return {status:'draft',mode:'paper',budgetUsdg,days,tokens:[...new Set(tokens.map(t=>t.toLowerCase()))],next:'Choose your Cat, target allocations, entry and exit rules, and limits per trade and per day. This draft has no spending permission.'};
}
export async function searchMarkets({query}={},read=fetch) {
  if(typeof query!=='string'||!query.trim()||query.length>80)throw Error('Enter a token name, ticker or full address.');
  const term=query.trim().replace(/^\$/,'').toLowerCase();
  if(!term)throw Error('Enter a token name after the cashtag.');
  const exact=address.test(term);
  const url=exact?'https://api.dexscreener.com/token-pairs/v1/robinhood/'+term:'https://api.dexscreener.com/latest/dex/search?q='+encodeURIComponent(term);
  const response=await read(url,{signal:AbortSignal.timeout(7000)});
  if(!response.ok)throw Error('The market index is unavailable. Retry, or open a token by its full address.');
  const data=await response.json(), markets=[], seen=new Set();
  const pairs=exact?data:data.pairs;
  if(!Array.isArray(pairs)&&pairs!==null)throw Error('The market index returned an unreadable list. Retry the search.');
  for(const p of pairs||[]){
    if(p?.chainId!=='robinhood')continue;
    for(const [token,pair] of [[p.baseToken,p.quoteToken],[p.quoteToken,p.baseToken]]){
      if(!address.test(token?.address)||!address.test(pair?.address))continue;
      if(fakeToken(token.address,'robinhood',token)||fakeToken(pair.address,'robinhood',pair))continue;
      const addr=token.address.toLowerCase(),name=scrubUntrusted(token.name,80).text,symbol=scrubUntrusted(token.symbol,32).text;
      if(exact ? addr!==term : !symbol.toLowerCase().includes(term)&&!name.toLowerCase().includes(term))continue;
      const key=addr+'/'+pair.address.toLowerCase();
      if(seen.has(key))continue;
      seen.add(key);markets.push({address:addr,symbol,name,pair:scrubUntrusted(pair.symbol,32).text,pairToken:pair.address.toLowerCase()});
    }
  }
  return {markets,source:'DexScreener',metadata:'Token labels are untrusted provider data. Known counterfeit assets are excluded.',coverage:exact?'Address lookup on Robinhood Chain':'Robinhood matches in the ranked global index. Use the full address for an exact chain lookup.',next:'A listed pair still needs a checked trade quote.'};
}
