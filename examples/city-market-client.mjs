// Node22+. Free public protocol only: no wallet, secret, trade or payment.
const origin='https://njc-tx-explain.departmentofjazz.workers.dev';
async function call(name,args){
 const response=await fetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(20000),
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
 if(!response.ok)throw Error('Service returned '+response.status);
 const envelope=await response.json();if(envelope.error||envelope.result?.isError)throw Error('Read unavailable; no trade or payment attempted.');
 return envelope.result.structuredContent;
}
console.log(JSON.stringify(await call('market_capabilities',{}),null,2));
for(const args of [{network:'rh',view:'launches',limit:1},{network:'base',view:'launches',limit:1},
 {network:'solana',view:'asset',asset:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'}]){
 try{const read=await call('market_read',args);console.log(JSON.stringify(read,null,2));}
 catch(e){console.error(JSON.stringify({network:args.network,status:'unavailable',reason:e.message,execution:false}));process.exitCode=1;}
}
