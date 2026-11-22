// Fresh native owner observation. No wallet, signing, payment or mutable cache.
const GENESIS='0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2';
const hash=x=>typeof x==='string'&&/^0x[0-9a-f]{64}$/i.test(x);
const quantity=x=>typeof x==='string'&&/^0x(0|[1-9a-f][0-9a-f]{0,63})$/i.test(x);
const owner=x=>typeof x==='string'&&/^0x0{24}[0-9a-f]{40}$/i.test(x)&&BigInt(x)!==0n?'0x'+x.slice(26).toLowerCase():null;
const fail=()=>{throw Error('Current Cat seller ownership unavailable.');};
export async function currentCatHolderEOA(n,rpc,clock=()=>Date.now()){
 if(typeof n!=='string'||!/^[1-9]\d{0,3}$/.test(n)||Number(n)>5678)fail();
 const started=clock();const [chain,block]=await rpc([['eth_chainId',[]],['eth_getBlockByNumber',['latest',false]]]);
 if(!quantity(chain)||BigInt(chain)!==4663n||!quantity(block?.number)||!quantity(block.timestamp)||!hash(block.hash)||
   BigInt(block.timestamp)*1000n>BigInt(started+30000)||BigInt(started)-BigInt(block.timestamp)*1000n>120000n)fail();
 const call={to:GENESIS,data:'0x6352211e'+BigInt(n).toString(16).padStart(64,'0')};
 const [raw]=await rpc([['eth_call',[call,block.number]]]);const address=owner(raw);if(!address)fail();
 const [code,recheck,current]=await rpc([['eth_getCode',[address,block.number]],
  ['eth_getBlockByNumber',[block.number,false]],['eth_call',[call,'latest']]]);
 const finished=clock();
 if(typeof code!=='string'||!/^0x(?:[0-9a-f]{2})*$/i.test(code)||recheck?.hash?.toLowerCase()!==block.hash.toLowerCase()||
  owner(current)!==address||finished<started||finished-started>20000)fail();
 return code==='0x'?address:null;
}
