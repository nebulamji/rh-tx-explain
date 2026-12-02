import {gated} from './read-proxy.mjs';
// Official JAZZ only. Public RPC reads and unsigned ERC-20/curve calldata; no signer.
import {checkQhooksPlan} from './trade-guard.mjs';
export const JAZZ='0x1f243c6638a6becd787f326b240227687a3835bc';
export const USDG='0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const FACTORY='0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e';
const RPCS=['https://njc-read-proxy.vercel.app/api/rpc','https://robinhood-rpc.publicnode.com'];
const hostFetch=gated((...a)=>globalThis.fetch(...a));   // the proxy behind the shared gate (read-proxy.mjs)
const U256=(1n<<256n)-1n, BPS=10000n;
const address=a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/i.test(a)&&!/^0x0{40}$/i.test(a);
const word=n=>{n=BigInt(n);if(n<0n||n>U256)throw Error('uint256 out of range');return n.toString(16).padStart(64,'0');};
const aw=a=>a.slice(2).toLowerCase().padStart(64,'0');
const words=(h,n)=>{if(typeof h!=='string'||!new RegExp('^0x[0-9a-fA-F]{'+n*64+'}$').test(h))throw Error('Incomplete native contract response');return Array.from({length:n},(_,i)=>h.slice(2+i*64,66+i*64));};
const wa=w=>{if(!/^0{24}[0-9a-f]{40}$/i.test(w))throw Error('Invalid contract address');return '0x'+w.slice(24).toLowerCase();};
export function parseUSDG(v){
 if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,3})(?:\.[0-9]{1,6})?$/.test(v))throw Error('usdg must be an exact decimal string with at most six decimal places');
 const [a,b='']=v.split('.');const n=BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
 if(n<1n||n>1000000000n)throw Error('Unsigned plans support 0.000001 to 1000 USDG');return n;
}
export function curveBuyQuote({amount,quoteReserve,tokenReserve,sellable,feeBps,creatorTaxBps,snipeTaxBps}){
 for(const n of [amount,quoteReserve,tokenReserve,sellable,feeBps,creatorTaxBps,snipeTaxBps])if(typeof n!=='bigint'||n<0n||n>U256)throw Error('Invalid curve quantity');
 if(!amount||!quoteReserve||!tokenReserve||!sellable||sellable>tokenReserve||feeBps+creatorTaxBps>9900n)throw Error('Curve unavailable');
 const cap=9900n-feeBps-creatorTaxBps, snipe=snipeTaxBps>cap?cap:snipeTaxBps;
 const fee=amount*feeBps/BPS,tax=amount*creatorTaxBps/BPS,openingTax=amount*snipe/BPS;
 const net=amount-fee-tax-openingTax, out=net*tokenReserve/(quoteReserve+net);
 if(!out)throw Error('Amount too small');
 // Graduation requires a separately qualified v4 route. Do not emit an untested
 // partial-fill or migration transaction under the old curve assumptions.
 if(out>=sellable)throw Error('Buy reaches graduation; refresh through the graduated-pool route');
 return {tokensOut:out,fee,tax,openingTax,effectiveSnipeBps:snipe};
}
async function bounded(response){
 if(!response.ok||response.redirected||!response.headers.get('content-type')?.includes('application/json'))throw Error('Native source unavailable');
 const reader=response.body?.getReader();if(!reader)throw Error('Empty native source');let size=0,s='';const decoder=new TextDecoder();
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw Error('Oversized native response');s+=decoder.decode(value,{stream:true});}s+=decoder.decode();}finally{await reader.cancel().catch(()=>{});}
 const j=JSON.parse(s);if(j?.jsonrpc!=='2.0'||j.id!==1||j.error||j.result===undefined)throw Error('Native RPC response invalid');return j.result;
}
export async function jazzBuyPlan(args,{fetcher=hostFetch,clock=()=>Date.now(),rpcs=RPCS}={}){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['usdg','trader','slippageBps'].includes(k)))throw Error('Unknown buy argument');
 const amount=parseUSDG(args.usdg),trader=typeof args.trader==='string'?args.trader.toLowerCase():null;if(!address(trader))throw Error('Exact nonzero trader address required');
 const slip=args.slippageBps??100;if(!Number.isSafeInteger(slip)||slip<0||slip>500)throw Error('slippageBps must be an integer from 0 to 500');
 let last;
 for(const source of rpcs){try{
  const rpc=async(method,params)=>bounded(await fetcher(source,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));
  if(BigInt(await rpc('eth_chainId',[]))!==4663n)throw Error('Wrong chain');
  const block=await rpc('eth_getBlockByNumber',['latest',false]);
  if(!/^0x[0-9a-f]{64}$/i.test(block?.hash??'')||!/^0x[0-9a-f]+$/i.test(block?.number??'')||!/^0x[0-9a-f]+$/i.test(block?.timestamp??''))throw Error('Invalid block');
  const at=Number(BigInt(block.timestamp))*1000,now=clock();if(!Number.isSafeInteger(at)||at>now+30000||now-at>120000)throw Error('Stale native block');
  const call=async(to,data,n=1)=>words(await rpc('eth_call',[{to,data},block.number]),n);
  const record=await call(FACTORY,'0x3cf28b5a'+aw(JAZZ),15),curve=wa(record[1]);
  if(wa(record[0])!==JAZZ||wa(record[4])!==USDG||BigInt('0x'+record[14])!==1n||!address(curve))throw Error('Official launch identity mismatch');
  const specs=[[JAZZ,'0x7165485d'],[curve,'0xfc0c546a'],[curve,'0x3de35b79'],[curve,'0xdc08e094'],[curve,'0xe7c2b772'],[curve,'0xc68360a5'],[curve,'0x0902f1ac',2],[curve,'0x808bcddc'],[curve,'0x24a9d853'],[curve,'0xc1bb8901'],[curve,'0xd7e1ef39'+aw(trader)],[USDG,'0x313ce567'],[JAZZ,'0x313ce567'],[USDG,'0x70a08231'+aw(trader)],[USDG,'0xdd62ed3e'+aw(trader)+aw(curve)]];
  const v=await Promise.all(specs.map(([to,data,n])=>call(to,data,n))),n=i=>BigInt('0x'+v[i][0]);
  if(wa(v[0][0])!==curve||wa(v[1][0])!==JAZZ||wa(v[2][0])!==USDG||n(3)!==0n||n(4)!==0n||n(5)!==0n||n(11)!==6n||n(12)!==18n)throw Error('Curve identity, decimals or trading phase changed');
  const state={amount,quoteReserve:BigInt('0x'+v[6][0]),tokenReserve:BigInt('0x'+v[6][1]),sellable:n(7),feeBps:n(8),creatorTaxBps:n(9),snipeTaxBps:n(10)};
  if(state.creatorTaxBps!==BigInt('0x'+record[8]))throw Error('Conflicting fee policy');
  const q=curveBuyQuote(state),minimum=q.tokensOut*(BPS-BigInt(slip))/BPS;if(!minimum)throw Error('Minimum output too small');
  // Check the original pinned block is still canonical after all reads.
  const check=await rpc('eth_getBlockByNumber',[block.number,false]);if(check?.hash!==block.hash)throw Error('Native block changed during read');
  const transactions=[],tx=(to,data,purpose)=>({chainId:4663,from:trader,to,data,value:'0x0',purpose});
  if(n(14)<amount){if(n(14)>0n)transactions.push(tx(USDG,'0x095ea7b3'+aw(curve)+word(0n),'Reset prior insufficient USDG allowance'));
   transactions.push(tx(USDG,'0x095ea7b3'+aw(curve)+word(amount),'Approve exactly the requested USDG amount to this curve'));}
  transactions.push(tx(curve,'0x59a87bc1'+word(amount)+word(minimum)+aw(trader),'Buy official JAZZ for the same signing wallet'));
  return {schema:'njc-jazz-buy-plan/v1',chainId:4663,token:JAZZ,quoteToken:USDG,factory:FACTORY,curve,trader,route:'pons-v2-curve',source,
   observedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString(),block:{number:block.number,hash:block.hash,timestamp:block.timestamp},
   quote:{inputAtoms:amount.toString(),expectedOutputAtoms:q.tokensOut.toString(),minimumOutputAtoms:minimum.toString(),slippageBps:slip,
    baseFeeAtoms:q.fee.toString(),creatorTaxAtoms:q.tax.toString(),openingTaxAtoms:q.openingTax.toString(),baseFeeBps:state.feeBps.toString(),creatorTaxBps:state.creatorTaxBps.toString(),openingTaxBps:q.effectiveSnipeBps.toString()},
   funding:{balanceAtoms:n(13).toString(),allowanceAtoms:n(14).toString(),hasQuoteBalance:n(13)>=amount,nativeGasChecked:false},transactions,
   execution:false,spendingAuthority:false,signed:false,broadcast:false,simulation:false,
   warning:'Unsigned preparation only. Re-read before signing, check native gas, simulate every step and verify chain 4663 in the signer. ExpiresAt is a client freshness limit, not an on-chain deadline. Later curve depletion can cause a rate-bounded partial fill/refund. No bridge, grant or return is promised.'};
 }catch(e){last=e;}}
 throw Object.assign(Error('Official JAZZ native plan unavailable: '+String(last?.message??'source unavailable')),{status:503});
}

// $JAZZ graduated off its Pons curve (11-26), so the curve plan above refuses. The graduated route: an unsigned QHooks
// plan that buys official JAZZ on its live pool with native ETH, New Jazz City named as the referrer (the same plan
// qhooks_trade returns). Spend is `eth` (decimal ETH), or `usdg` converted to ETH at the live Uniswap v3 WETH/USDG price.
export const ETH_USDG_POOL = '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca'; // token0 WETH, token1 USDG
export function parseETH(v) {
  if (typeof v !== 'string' || !/^(?:0|[1-9][0-9]?)(?:\.[0-9]{1,18})?$/.test(v)) throw Error('eth must be an exact decimal string, e.g. "0.01"');
  const [a, b = ''] = v.split('.'); const n = BigInt(a) * 10n ** 18n + BigInt(b.padEnd(18, '0'));
  if (n < 10n ** 12n || n > 10n ** 18n) throw Error('Unsigned plans support 0.000001 to 1 ETH');
  return n;
}
/** USDG per ETH from the v3 pool's slot0 (sqrtPriceX96 of USDG-atoms per WETH-wei). */
export const PRICE_RPCS = ['https://njc-read-proxy.vercel.app/api/rpc', 'https://4663.rpc.thirdweb.com', 'https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'];
export async function ethUsdg({fetcher = hostFetch, rpcs = PRICE_RPCS} = {}) {
  let last;
  for (const source of rpcs) { try {
    const res = await fetcher(source, {method: 'POST', signal: AbortSignal.timeout(6000), headers: {'content-type': 'application/json', accept: 'application/json', 'user-agent': 'newjazzcity-buy/1'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to: ETH_USDG_POOL, data: '0x3850c7bd'}, 'latest']})});
    const j = await res.json(); if (!res.ok || j?.error || typeof j?.result !== 'string' || j.result.length < 2 + 64 * 7) throw Error('price read ' + res.status); const r = j.result;
    const sp = BigInt('0x' + words(r.slice(0, 2 + 64 * 7), 7)[0]); if (!sp) throw Error('no price');
    const usdgPerEth = Number(sp * sp * 10n ** 12n * 1000000n / (1n << 192n)) / 1e6; // atoms ratio × 1e12 = USDG per ETH
    if (!(usdgPerEth > 100 && usdgPerEth < 100000)) throw Error('ETH price out of range');
    return usdgPerEth;
  } catch (e) { last = e; } }
  throw Error('ETH price unavailable: ' + String(last?.message ?? ''));
}
export async function jazzBuyGraduated(args, {qhooks, fetcher = hostFetch, rpcs = PRICE_RPCS, referrer}) {
  if (!args || typeof args !== 'object' || Object.keys(args).some(k => !['usdg', 'eth', 'trader', 'slippageBps'].includes(k))) throw Error('Unknown buy argument');
  const trader = typeof args.trader === 'string' ? args.trader.toLowerCase() : null; if (!address(trader)) throw Error('Exact nonzero trader address required');
  const slip = args.slippageBps ?? 100; if (!Number.isSafeInteger(slip) || slip < 0 || slip > 500) throw Error('slippageBps must be an integer from 0 to 500');
  let wei, fromUsdg = null;
  if (args.eth != null) wei = parseETH(String(args.eth));
  else { if (args.usdg == null) throw Error('Pass eth (ETH to spend) or usdg (a USDG value to spend in ETH).'); const usdg = parseUSDG(args.usdg); const px = await ethUsdg({fetcher, rpcs}).catch(e => { throw Object.assign(Error(e.message + '; pass eth instead'), {status: 503}); }); wei = usdg * 10n ** 12n * 1000000n / BigInt(Math.round(px * 1e6)); fromUsdg = {usdg: args.usdg, usdgPerEth: px}; if (wei < 10n ** 12n) throw Object.assign(Error('Amount too small for the ETH route'), {status: 503}); }
  const res = await qhooks('prepare_trade', {chain: '4663', token: JAZZ, side: 'buy', amountIn: wei.toString(), trader, slippageBps: slip, ...(referrer ? {referrer} : {})});
  let plan = res?.structuredContent; if (!plan) { try { plan = JSON.parse(res?.content?.[0]?.text || ''); } catch { plan = null; } }
  if (res?.isError || !plan || !Array.isArray(plan.transactions) || !plan.transactions.length) throw Object.assign(Error('Graduated $JAZZ route unavailable: ' + String(res?.content?.[0]?.text || 'QHooks did not return a plan').slice(0, 200)), {status: 503});
  if (String(plan.token || '').toLowerCase() !== JAZZ || String(plan.trader || '').toLowerCase() !== trader || plan.amountIn !== wei.toString() || String(plan.chain) !== '4663') throw Object.assign(Error('QHooks plan does not match the request'), {status: 502});
  // The router, the value, the pair, the amount, the minimum output and the deadline, checked (trade-guard.mjs).
  const check = checkQhooksPlan(plan, {chain: '4663', token: JAZZ, side: 'buy', amountIn: wei.toString(), trader, slippageBps: slip});
  return {schema: 'njc-jazz-buy-plan/v1', chainId: 4663, token: JAZZ, trader, route: 'qhooks', graduated: true, inputCurrency: 'ETH (native)', amountInWei: wei.toString(), ...(fromUsdg ? {fromUsdg} : {}),
    // review-2 12-01 (c6/plan-jazzbuy P1): QHooks' quote goes out with the plan, as qhooks_trade's does, so a signer (the
    // plan card) can check the minimum output against it. checkQhooksPlan above refused any plan without a positive one.
    slippageBps: slip, deadline: check.deadline, minimumOutputAtoms: check.minOut, quote: plan.quote, router: check.router, cityCheck: check,
    transactions: plan.transactions.map(t => ({...t, chainId: 4663, from: trader})), referrer: referrer || null,
    note: '$JAZZ graduated off its launch curve; this buys official JAZZ on its live pool through QHooks with native ETH (New Jazz City named as the referrer). New Jazz City checked the router, the value, the minimum output (minimumOutputAtoms, enforced in the calldata) and the deadline.',
    execution: false, spendingAuthority: false, signed: false, broadcast: false, simulation: false,
    warning: 'Unsigned preparation only. Check the value, the minimum output and chain 4663 in your signer, simulate, then sign. Prices move; re-request if the deadline passed.'};
}
