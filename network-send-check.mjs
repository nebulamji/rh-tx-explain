// For cross-network swaps there is no City wallet-history index. A positive
// check here only covers the exact venue contracts and the listed quote asset.
// Addresses from qhooks.com/api/v1/chains and Circle's USDC contracts list.
// Runtime SHA-256 pins read on each named chain, 2026-12-01 ET.
const router='0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff',target='0x0000000000001ff3684f28c67538d4d072c22734';
const routerHash='249823f010f888f71485ced0c2bf0cac1fd53e923e0cc426e540d030c152f2fa';
const targetHash='19f7b3f5410204f7deb3ff7c19bd8cb97a84fecf8c4afeb412fefd84f6867877';
const implementationSlot='0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3';
const implementations={
  8453:['0x2ce6311ddae708829bc0784c967b7d77d19fd779','dcb3b7ca28662970d0a7cdad420e529fb837d7bf8a246b1a680c20e153db79e8'],
  1:['0x43506849d7c04f9138d1a2050bbf3a0c054402dd','21a831a7cff1a353b295490f43a66e48e55d1c76c60cd89b24138efd8e8b7c8a'],
  42161:['0x86e721b43d4ecfa71119dd38c0f938a75fdb57b3','797e69ed01b4d30f42e4ec030279528c6fba9cafef2e446e966d10c0e5c23c85']
};
const chains={
  8453:['base','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913','98d785fcb1bf847f287adc2310759fd94cc13e754b974bc72131382e8266f607','USDC',6],
  1:['ethereum','0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48','c1bcd4dc4f30c4dcf6c9fe462abeaf2efefc065dcb4dec74996e471f1ce219b4','USDC',6],
  42161:['arbitrum-one','0xaf88d065e77c8cc2239327c5edb3a432268e5831','b46445c0c96a50cd0ae6245d2ceb5058fbbcd24afad9cb878974d8f17b4655c8','USDC',6],
  56:['bsc','0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c','e96eee25c3a063ffcfbe4ae2aa2c44e5c99ddf236adb7828676f6fd7f8605742','WBNB',18]
};
export async function swapDestinations({chain,from,to,swapToken},read=(...args)=>globalThis.fetch(...args)){
  if(!Object.hasOwn(chains,chain)||typeof from!=='string'||!/^0x[0-9a-f]{40}$/i.test(from)||!/^0x[0-9a-f]{40}$/i.test(to)||!/^0x[0-9a-f]{40}$/i.test(swapToken))throw Error('Choose a supported network and supply the full trader, router and token addresses.');
  const [network,token,tokenHash,symbol,decimals]=chains[chain],base={scope:'network-swap',chainId:Number(chain),from:from.toLowerCase(),to:to.toLowerCase(),token:swapToken.toLowerCase()};
  if(base.to!==router||base.token!==token)return {...base,verdict:'BLOCKED',why:'The City has no pinned destination check for this router and token on this network. Use the quote for independent wallet review.'};
  async function rpc(calls){
    const r=await read('https://'+network+'-rpc.publicnode.com',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(7000),body:JSON.stringify(calls.map(([method,params],id)=>({jsonrpc:'2.0',id,method,params})))});
    if(!r.ok)throw Error('The network check is unavailable.');
    const rows=await r.json();
    if(!Array.isArray(rows)||rows.length!==calls.length||rows.some(row=>row.error))throw Error('The network check returned incomplete reads.');
    return calls.map((_,id)=>rows.find(r=>r.id===id)?.result);
  }
  const [id,head]=await rpc([['eth_chainId',[]],['eth_getBlockByNumber',['latest',false]]]);
  if(Number(id)!==base.chainId||!/^0x[0-9a-f]+$/i.test(head?.number)||!/^0x[0-9a-f]{64}$/i.test(head?.hash)||!Number.isSafeInteger(Number(head.timestamp))||Math.abs(Date.now()/1000-Number(head.timestamp))>120)throw Error('The network or its latest block could not be verified.');
  const at=head.number,state={blockHash:head.hash,requireCanonical:true},approved=[router,target,token],implementation=implementations[chain];
  const proxyReads=implementation?[['eth_getStorageAt',[token,implementationSlot,state]],['eth_getCode',[implementation[0],state]]]:[];
  const [routerCode,targetCode,tokenCode,scale,label,confirm,slot,implementationCode]=await rpc([...approved.map(a=>['eth_getCode',[a,state]]),...['0x313ce567','0x95d89b41'].map(data=>['eth_call',[{to:token,data},state]]),['eth_getBlockByNumber',[at,false]],...proxyReads]);
  if(implementation&&slot?.toLowerCase()!=='0x'+implementation[0].slice(2).padStart(64,'0'))throw Error('The token proxy points to a different implementation. Stop and verify the upgrade.');
  if(confirm?.hash!==head.hash||!/^0x[0-9a-f]{64}$/i.test(scale)||Number(scale)!==decimals)throw Error('The asset, decimals or block changed during verification.');
  const word=n=>n.toString(16).padStart(64,'0');
  const expected='0x'+word(32)+word(symbol.length)+Array.from(new TextEncoder().encode(symbol),n=>n.toString(16).padStart(2,'0')).join('').padEnd(64,'0');
  if(label?.toLowerCase()!==expected)throw Error('The token identity does not match the official asset.');
  const hashes=await Promise.all([routerCode,targetCode,tokenCode,...(implementation?[implementationCode]:[])].map(async code=>{
    if(typeof code!=='string'||!/^0x(?:[0-9a-f]{2}){1,24576}$/i.test(code))throw Error('A destination has no verified runtime.');
    const bytes=Uint8Array.from(code.slice(2).match(/../g),n=>parseInt(n,16));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  }));
  if(hashes.join('/')!==[routerHash,targetHash,tokenHash,...(implementation?[implementation[1]]:[])].join('/'))throw Error('A destination’s contract code has changed. Stop and recheck the deployment.');
  return {...base,verdict:'KNOWN',basis:'pinned deployed contracts',addresses:approved,...(implementation?{implementation:implementation[0]}:{}),symbol,decimals,block:at,blockHash:head.hash,verifiedAt:new Date().toISOString(),why:'Router, allowance target and official token matched their pinned deployment on the selected network.'};
}
