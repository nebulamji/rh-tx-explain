import test from 'node:test';import assert from 'node:assert/strict';
import {jazzBuyPlan,parseUSDG,curveBuyQuote,JAZZ,USDG,FACTORY} from './jazz-buy.mjs';
const trader='0x1479be07e26976fd712db34f7bc1b8ac523f806e',curve='0xedc210ba50ac7ed9939646e98152898f1f865a6f';
const W=n=>BigInt(n).toString(16).padStart(64,'0'),A=a=>a.slice(2).padStart(64,'0'),now=1800000000000;
const block={number:'0x1234',hash:'0x'+'a'.repeat(64),timestamp:'0x'+(now/1000).toString(16)};
function fixture({allowance=0n,balance=2000000n,change=()=>{}}={}){const calls=[];
 const f=async(url,init)=>{assert.equal(init.redirect,'manual');const p=JSON.parse(init.body);calls.push(p);let result;
 if(p.method==='eth_chainId')result='0x1237';
 else if(p.method==='eth_getBlockByNumber')result={...block};
 else if(p.method==='eth_call'){
  assert.equal(p.params[1],block.number);const d=p.params[0].data,to=p.params[0].to;
  const table={'0x7165485d':A(curve),'0xfc0c546a':A(JAZZ),'0x3de35b79':A(USDG),'0xdc08e094':W(0),'0xe7c2b772':W(0),'0xc68360a5':W(0),'0x0902f1ac':W(4000000000n)+W(800000000000000000000000000n),'0x808bcddc':W(700000000000000000000000000n),'0x24a9d853':W(100),'0xc1bb8901':W(330),'0xd7e1ef39':W(0),'0x70a08231':W(balance),'0xdd62ed3e':W(allowance)};
  if(to===FACTORY)result='0x'+[A(JAZZ),A(curve),A(trader),A(trader),A(USDG),...Array(3).fill(W(0)),W(330),...Array(5).fill(W(0)),W(1)].join('');
  else if(d==='0x313ce567')result='0x'+W(to===USDG?6:18);
  else {assert(table[d.slice(0,10)]!==undefined);result='0x'+table[d.slice(0,10)];}
 }else assert.fail('No write or unsupported RPC: '+p.method);
 result=change(p,result,calls)??result;return Response.json({jsonrpc:'2.0',id:1,result});};
 return {f,calls,plan:args=>jazzBuyPlan({usdg:'1',trader,...args},{fetcher:f,clock:()=>now,rpcs:['https://fixture.invalid']})};
}
test('six decimal amounts are exact and never rounded from floats',()=>{assert.equal(parseUSDG('0.000001'),1n);assert.equal(parseUSDG('1000'),1000000000n);for(const x of [1,NaN,'1e2','01',' 1','1.0000001','0','-1','1000.000001',null])assert.throws(()=>parseUSDG(x));});
test('ordinary curve quote deducts base, creator and opening fees in integer order',()=>{const q=curveBuyQuote({amount:1000000n,quoteReserve:4000000000n,tokenReserve:800000000000000000000000000n,sellable:700000000000000000000000000n,feeBps:100n,creatorTaxBps:330n,snipeTaxBps:0n});assert.equal(q.tokensOut,957000n*800000000000000000000000000n/4000957000n);assert.equal(q.fee,10000n);assert.equal(q.tax,33000n);});
test('snipe cap and graduation are explicit',()=>{const s={amount:1000000n,quoteReserve:4000000000n,tokenReserve:800000000000000000000000000n,sellable:700000000000000000000000000n,feeBps:100n,creatorTaxBps:330n,snipeTaxBps:10000n};assert.equal(curveBuyQuote(s).effectiveSnipeBps,9470n);assert.throws(()=>curveBuyQuote({...s,sellable:1n}),/graduation/);});
test('pinned native plan approves exact amount then buys to same trader',async()=>{const {plan,calls}=fixture();const r=await plan();assert.equal(r.transactions.length,2);assert.equal(r.transactions[0].to,USDG);assert.equal(r.transactions[0].data.slice(-64),W(1000000));assert.equal(r.transactions[1].to,curve);assert(r.transactions[1].data.endsWith(A(trader)));assert.equal(r.execution,false);assert.equal(r.simulation,false);assert.equal(r.quote.baseFeeAtoms,'10000');assert.equal(r.quote.creatorTaxAtoms,'33000');assert.equal(r.funding.hasQuoteBalance,true);assert(calls.every(c=>!['eth_sendRawTransaction','eth_sendTransaction','eth_sign'].includes(c.method)));});
test('sufficient allowance skips approval; insufficient nonzero resets then exact approval',async()=>{assert.equal((await fixture({allowance:1000000n}).plan()).transactions.length,1);const r=await fixture({allowance:1n}).plan();assert.equal(r.transactions.length,3);assert(r.transactions[0].data.endsWith(W(0)));});
test('missing funding is disclosed, never fabricated or auto funded',async()=>{const r=await fixture({balance:0n}).plan();assert.equal(r.funding.hasQuoteBalance,false);assert.equal(r.spendingAuthority,false);});
test('malformed inputs and unbounded slippage cause no IO',async()=>{for(const args of [{trader:1},{trader:'0x'+'0'.repeat(40)},{slippageBps:501},{slippageBps:-1},{slippageBps:1.5},{usdg:1},{recipient:trader}]){const f=fixture();await assert.rejects(f.plan(args));assert.equal(f.calls.length,0);}});
for(const [name,selector,replacement] of [['wrong chain',null,'0x1'],['wrong quote','0x3de35b79','0x'+A(trader)],['graduated','0xe7c2b772','0x'+W(1)],['ready','0xc68360a5','0x'+W(1)],['native quote','0xdc08e094','0x'+W(1)],['wrong USDG decimals','0x313ce567','0x'+W(18)],['bad tax','0xc1bb8901','0x'+W(100)],['empty reserves','0x0902f1ac','0x']])test(name+' refuses preparation',async()=>{const f=fixture({change:(p,r)=>selector===null&&p.method==='eth_chainId'?replacement:p.method==='eth_call'&&p.params[0].data===selector?replacement:r});await assert.rejects(f.plan());});
test('stale snapshot and reorg refuse preparation',async()=>{for(const mode of ['stale','reorg']){let count=0;const f=fixture({change:(p,r)=>{if(p.method==='eth_getBlockByNumber'){count++;return mode==='stale'?{...r,timestamp:'0x1'}:count>1?{...r,hash:'0x'+'b'.repeat(64)}:r;}return r;}});await assert.rejects(f.plan());}});
test('redirected or broken RPC is not a fallback quote',async()=>{await assert.rejects(jazzBuyPlan({usdg:'1',trader},{fetcher:async()=>new Response('',{status:302}),rpcs:['https://fixture.invalid']}));});

test('graduated route: QHooks ETH plan from eth or usdg, checked against the request', async () => {
  const {jazzBuyGraduated, parseETH} = await import('./jazz-buy.mjs');
  const T = '0x' + 'ab'.repeat(20);
  // slot0 for 2000 USDG/ETH: sqrtPriceX96 = sqrt(2000e6/1e18) * 2^96
  const sp = BigInt(Math.floor(Math.sqrt(2000e6 / 1e18) * 2 ** 96));
  const fetcher = async () => new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: '0x' + sp.toString(16).padStart(64, '0') + '0'.repeat(64 * 6)}), {headers: {'content-type': 'application/json'}});
  let asked;
  const {qhooksPlan} = await import('./qhooks-fixture.mjs');
  const qhooks = async (name, a) => { asked = {name, ...a}; return {structuredContent: qhooksPlan({token: a.token, amountIn: a.amountIn, trader: a.trader, net: 5_000_000_000_000_000_000n})}; };
  const p = await jazzBuyGraduated({usdg: '20', trader: T}, {qhooks, fetcher, rpcs: ['x'], referrer: '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906'});
  assert.equal(asked.name, 'prepare_trade'); assert.equal(asked.side, 'buy'); assert.equal(asked.referrer, '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906');
  assert.ok(Math.abs(Number(p.amountInWei) / 1e18 - 0.01) < 1e-6, p.amountInWei); assert.equal(p.route, 'qhooks'); assert.equal(p.signed, false);
  const e = await jazzBuyGraduated({eth: '0.002', trader: T}, {qhooks, fetcher, rpcs: ['x']}); assert.equal(e.amountInWei, '2000000000000000');
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T}, {qhooks: async (n, a) => ({structuredContent: {chain: '4663', token: a.token, trader: '0x' + 'cd'.repeat(20), amountIn: a.amountIn, transactions: [{}]}}), fetcher, rpcs: ['x']}), /does not match/);
  // The steps are checked and pinned: QHooks' router only, exactly the ETH asked, this wallet and chain, a real minimum output.
  assert.equal(p.router, '0x352a4a1d927ed21bddf5e22b1eed728714438bcd'); assert.equal(p.minimumOutputAtoms, String(5_000_000_000_000_000_000n * 9900n / 10000n));
  // review-2 12-01 P1: QHooks' quote is passed through, so a signer can check minimumOutputAtoms against netAmountOut.
  assert.equal(p.quote?.netAmountOut, String(5_000_000_000_000_000_000n));
  assert.ok(BigInt(p.minimumOutputAtoms) * 10000n >= BigInt(p.quote.netAmountOut) * (10000n - 100n - 10n), 'the floor clears the quote less slippage');
  assert.ok(p.transactions.every(t => t.from === T && t.chainId === 4663));
  const bad = over => ({qhooks: async (n, a) => { const plan = qhooksPlan({token: a.token, amountIn: a.amountIn, trader: a.trader}); plan.transactions = plan.transactions.map(t => ({...t, ...over})); return {structuredContent: plan}; }, fetcher, rpcs: ['x']});
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T}, bad({to: '0x' + '35'.repeat(20)})), /not sent to QHooks' router/);
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T}, bad({value: '0x' + (3n * 10n ** 15n).toString(16)})), /sends exactly 2000000000000000 wei/);
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T}, bad({from: '0x' + 'cd'.repeat(20)})), /another wallet/);
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T}, bad({chainId: '8453'})), /another chain/);
  assert.throws(() => parseETH('2'), /0.000001 to 1 ETH/);
  await assert.rejects(jazzBuyGraduated({eth: '0.002', trader: T, to: 'x'}, {qhooks, fetcher, rpcs: ['x']}), /Unknown buy argument/);
});
