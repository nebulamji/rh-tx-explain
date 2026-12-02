import {keccak_256} from '@noble/hashes/sha3.js';
import {bytesToHex,utf8ToBytes} from '@noble/hashes/utils.js';
import {listed} from './blocklist.mjs';
import {wrapForCat} from './cat-trade.mjs';
const coins={ETH:null,USDG:'0x5fc5360d0400a0fd4f2af552add042d716f1d168',JAZZ:'0x1f243c6638a6becd787f326b240227687a3835bc'};
export const walletPaymentTool={name:'wallet_payment_plan',title:'Send from my wallet or my Cat wallet',description:'Prepare one unsigned Robinhood Chain payment in ETH, USDG or $JAZZ. Check the recipient with send_check before confirming in your wallet.',inputSchema:{type:'object',additionalProperties:false,properties:{holder:{type:'string'},cat:{type:'integer',minimum:1,maximum:5678},recipient:{type:'string'},asset:{enum:Object.keys(coins)},amount:{type:'string'}},required:['holder','recipient','asset','amount']}};
const addr=a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/i.test(a)&&!/^0x0{40}$/i.test(a);
export async function walletPayment(input,deps){
  const fields=walletPaymentTool.inputSchema.properties;
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!Object.hasOwn(fields,key)))
    throw Error('Use cat for a Cat wallet. Omit it only to pay from your holder wallet. Use holder, recipient, asset and amount for the payment.');
  const {holder,recipient,asset,amount,cat}=input;
  if(!addr(holder)||!addr(recipient))throw Error('Enter the complete holder and recipient addresses.');
  const body=recipient.slice(2);
  if(body!==body.toLowerCase()&&body!==body.toUpperCase()){
    const digest=bytesToHex(keccak_256(utf8ToBytes(body.toLowerCase())));
    const checksum=[...body.toLowerCase()].map((c,i)=>parseInt(digest[i],16)>=8?c.toUpperCase():c).join('');
    if(checksum!==body)throw Error('Recipient checksum mismatch. Copy the full address again.');
  }
  if(listed(recipient))throw Error('This receiving address is on the City blocklist. Verify a different recipient.');
  if(typeof asset!=='string'||!Object.hasOwn(coins,asset)||typeof amount!=='string'||!/^\d{1,24}(\.\d{1,18})?$/.test(amount))throw Error('Choose ETH, USDG or $JAZZ and a positive decimal amount.');
  const decimals=asset==='USDG'?6:18,[whole,frac='']=amount.split('.');
  if(frac.length>decimals)throw Error('Use at most '+decimals+' decimal places for '+asset+'.');
  const units=BigInt(whole+frac.padEnd(decimals,'0'));
  if(units===0n)throw Error('Enter a positive amount.');
  let source=holder;
  if(cat!==undefined){
    if(!Number.isInteger(cat)||cat<1||cat>5678)throw Error('Choose a Cat you hold.');
    const [owner,wallet]=await Promise.all([deps.ownerOf(cat),deps.catWallet(cat)]);
    if(!addr(wallet)||owner?.toLowerCase()!==holder.toLowerCase())throw Error('This wallet does not currently hold that Cat.');
    if(!/^0x(?:[0-9a-f]{2})+$/i.test(await deps.codeAt(wallet)))throw Error('Activate the Cat wallet before sending.');
    source=wallet;
  }
  if(source.toLowerCase()===recipient.toLowerCase())throw Error('Choose a different receiving address.');
  const tx={chainId:4663,from:holder,to:coins[asset]||recipient,value:'0x'+(asset==='ETH'?units:0n).toString(16),data:asset==='ETH'?'0x':'0xa9059cbb'+recipient.slice(2).toLowerCase().padStart(64,'0')+units.toString(16).padStart(64,'0')};
  return {status:'unsigned',holder,source,recipient,amount,asset,units:units.toString(),transactions:cat?wrapForCat([tx],{wallet:source,holder}):[tx]};
}
