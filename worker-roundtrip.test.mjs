import test from 'node:test';
import assert from 'node:assert/strict';

const CITY='0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
const CAT='0x1479be07e26976fd712db34f7bc1b8ac523f806e';
const origin='https://fixture.example';
const addr=x=>x?.toLowerCase();
const derive=m=>new Map(m.map(x=>[x.network,[addr(x.payTo),x.asset,x.amount??x.maxAmountRequired]]));
const baseline=process.env.NJC_FIX_EXPECT==='baseline';
const attemptedRemote=[];
// Chain reads stay on the official node or the City's read proxy (official first since 11-26 22:00Z, when the proxy began
// answering 429 'upstream busy'); never a third-party node.
const READ_NODES=new Set(['https://rpc.mainnet.chain.robinhood.com','https://njc-read-proxy.vercel.app/api/rpc']);
const onlyProxy=()=>assert(attemptedRemote.every(u=>READ_NODES.has(u)),'chain reads left the official node and the proxy: '+[...new Set(attemptedRemote)].join(' '));
// Chain reads must all go to the read proxy. Anything else (price lookups for accepted coins) is offline here.
globalThis.fetch=async(input,init)=>{
 if(!String(init?.body||'').includes('jsonrpc'))throw new TypeError('offline: '+String(input));
 attemptedRemote.push(String(input));
 const calls=JSON.parse(init.body);assert(Array.isArray(calls));
 return Response.json(calls.map(x=>({jsonrpc:'2.0',id:x.id,result:
  x.method==='eth_chainId'?'0x'+(4663).toString(16):
  x.method==='eth_getBlockByNumber'?{number:'0x100',hash:'0x'+'a'.repeat(64),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)}:
  x.method==='eth_call'?'0x'+'0'.repeat(24)+'ff122dfec6029510aa36996ec6f5a67c84d75bdb':x.method==='eth_getCode'?'0x':null})));
};
const {default:worker}=await import('./worker.mjs');
const req=(path,args,env={CITY_WALLET:CITY})=>worker.fetch(new Request(origin+path,
 args?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',
 id:18,method:'tools/call',params:{name:'income_read',arguments:args}})}:undefined),env,{});
const response=async env=>{
 const h=await req('/x402/income-read?agent=26063',null,env), m=await req('/mcp',{agent:'26063'},env);
 const card=await req('/.well-known/agent-card.json',null,env),docs=await req('/llms.txt',null,env),root=await req('/',null,env);
 return {http:await h.json(),status:h.status,hdr:JSON.parse(Buffer.from(h.headers.get('payment-required'),'base64').toString()),
   mcp:(await m.json()).result?.structuredContent,card:await card.json(),docs:await docs.text(),root:await root.json()};
};
test('real Worker HTTP, MCP, JSON card, and docs are exercised for the house quote',async ()=>{
 const r=await response();
 assert.equal(r.status,402);
 const byNetwork=derive([...(r.http.acceptsRobinhood||[]),...r.http.accepts]); // demand lane: Robinhood Chain sits in acceptsRobinhood
 assert(r.http.accepts.every(a=>['base','solana'].includes(a.network)));
 assert.equal(byNetwork.get('eip155:4663')[0],CITY);
 assert.equal(byNetwork.get('eip155:4663')[2],'900000');
 assert.equal(derive(r.hdr.accepts).get('eip155:4663')[0],CITY);
 assert.equal(addr(r.card.payment.payTo),CITY);
 if(baseline){
  assert.equal(addr(r.mcp.paymentRequired.payTo),CAT);
  assert.ok(r.docs.includes(CAT));
 }else{
  assert.equal(addr(r.mcp.paymentRequired.payTo),CITY);
  assert.equal(r.mcp.paymentRequired.url,r.hdr.resource.url);
  // demand lane (x402 MCP transport): structuredContent.accepts is the v2 list, the same terms as the v2 header; the v1 list moved to acceptsV1.
  assert.deepEqual(derive(r.mcp.accepts),derive(r.hdr.accepts));
  assert.deepEqual(derive(r.mcp.acceptsV1),byNetwork);
  assert.ok(r.docs.includes(CITY));
  assert.equal(addr(r.root.paid.payTo),CITY);
  assert.match(r.root.by,/26026/); // Cat #1 names its bound agent (bug #5); #26063 is only its earlier registration
  assert.match(r.docs,/Sold by JazzCat #1, ERC-8004 agent #26026/); assert.match(r.docs,/City wallet, ERC-8004 agent #26221/);
  assert.equal(r.card.identity.agentId, 26026); assert.deepEqual(r.card.identity.earlier, [26063]);
 }
 assert(attemptedRemote.length>0);onlyProxy();
});
if(!baseline)test('a tool argument cannot select a different seller on the default MCP route',async ()=>{
 const m=await req('/mcp',{agent:'26063',cat:'other'});
 assert.equal(m.status,200);
 const r=(await m.json()).result.structuredContent;
 assert.equal(r.paymentRequired.url,origin+'/x402/income-read?agent=26063');
 assert.equal(addr(r.paymentRequired.payTo),CITY);
 onlyProxy();
});


test('payment challenges carrying holder or payment context cannot be shared-cache responses',async()=>{
 const r=await req('/x402/income-read?agent=26063');
 assert.equal(r.status,402);assert.equal(r.headers.get('cache-control'),'private, no-store');
 for(const field of ['x-jazz-holder','x-payment','payment-signature'])assert(r.headers.get('vary').toLowerCase().includes(field));
});
test('StakeKit new setups and stakes stay closed even when a caller passes open=true (query or MCP argument)',async()=>{
 const q=await worker.fetch(new Request(origin+'/stakekit/setup?coin=0x'+'1'.repeat(40)+'&from=0x'+'2'.repeat(40)+'&holderBps=2500&open=true'),{CITY_WALLET:CITY},{});
 assert.equal(q.status,400);assert.ok((await q.json()).error); // 12-03: open=true is ignored; the 1M $JAZZ partner tier gates setups (unit-tested in stakekit.test.mjs; this stub answers every eth_call with a large word)
 const m=await worker.fetch(new Request(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',
  params:{name:'stake_kit_tx',arguments:{action:'stake',from:'0x'+'2'.repeat(40),vault:'0x'+'3'.repeat(40),amount:'1000',open:true}}})}),{CITY_WALLET:CITY},{});
 assert.match(JSON.stringify(await m.json()),/not preparing new setups or new stakes/);
});
test('$JAZZ stakes stay closed unless the worker env says JAZZ_STAKE_DEPOSITS=on: a caller passing jazzOpen or open is ignored (query or MCP argument)',async()=>{
 const V='0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d',F='0x'+'2'.repeat(40);
 for(const env of [{CITY_WALLET:CITY},{CITY_WALLET:CITY,JAZZ_STAKE_DEPOSITS:'true'},{CITY_WALLET:CITY,JAZZ_STAKE_DEPOSITS:'ON'}]){
  const m=await worker.fetch(new Request(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:8,method:'tools/call',
   params:{name:'stake_kit_tx',arguments:{action:'stake',from:F,vault:V,amount:'1000',jazzOpen:true,open:true}}})}),env,{});
  assert.match(JSON.stringify(await m.json()),/do not prepare new \$JAZZ stakes/);
  const q=await worker.fetch(new Request(origin+'/stakekit/tx?action=stake&from='+F+'&vault='+V+'&amount=1000&jazzOpen=true&open=true'),env,{});
  assert.match((await q.json()).error,/do not prepare new \$JAZZ stakes/);
 }
});
test('Cat coin vault stakes: a caller passing coinVaults or coinOpen is ignored (query or MCP argument)',async()=>{
 const F='0x'+'2'.repeat(40),V='0x'+'3'.repeat(40),FAC='0x'+'4'.repeat(40);
 const m=await worker.fetch(new Request(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'tools/call',
  params:{name:'stake_kit_tx',arguments:{action:'stake',from:F,vault:V,amount:'1000',coinVaults:FAC,coinOpen:true}}})}),{CITY_WALLET:CITY},{});
 assert.match(JSON.stringify(await m.json()),/not preparing new setups or new stakes/);
 const q=await worker.fetch(new Request(origin+'/stakekit/tx?action=stake&from='+F+'&vault='+V+'&amount=1000&coinVaults='+FAC+'&coinOpen=true'),{CITY_WALLET:CITY},{});
 assert.match((await q.json()).error,/not preparing new setups or new stakes/);
});
