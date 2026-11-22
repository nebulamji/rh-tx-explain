import test from 'node:test';
import assert from 'node:assert/strict';
import {currentCatHolderEOA} from './seller-owner.mjs';
const A='0x'+'a'.repeat(40),B='0x'+'b'.repeat(40),H='0x'+'c'.repeat(64),now=1795326000000;
const pad=a=>'0x'+'0'.repeat(24)+a.slice(2);
function fixture(){const state={owner:A};const block={number:'0x100',hash:H,timestamp:'0x'+Math.floor(now/1000).toString(16)};
 return {state,rpc:async calls=>calls.map(([method,args])=>{
  if(method==='eth_chainId')return state.chain??'0x'+(4663).toString(16);
  if(method==='eth_getBlockByNumber')return {...block,hash:state.reorg&&args[0]!=='latest'?'0x'+'d'.repeat(64):H};
  if(method==='eth_getCode')return state.code??'0x';
  if(method==='eth_call')return pad(args[1]==='latest'&&state.transfer?B:state.owner);
  throw Error('unexpected native method');
 })};}
test('owner changes are freshly observed, never cached by Cat number',async()=>{
 const f=fixture();assert.equal(await currentCatHolderEOA('1',f.rpc,()=>now),A);
 f.state.owner=B;assert.equal(await currentCatHolderEOA('1',f.rpc,()=>now),B);
});
test('wrong chain, reorg, mid-read transfer and malformed owner refuse',async()=>{
 for(const patch of [{chain:'0x1'},{reorg:true},{transfer:true},{owner:'0x'+'0'.repeat(40)}]){
  const f=fixture();Object.assign(f.state,patch);await assert.rejects(currentCatHolderEOA('1',f.rpc,()=>now));
 }
 for(const n of ['0','5679','01','../1'])await assert.rejects(currentCatHolderEOA(n,fixture().rpc,()=>now));
});
test('a contract holder is not represented as a same-address Base EOA',async()=>{
 const f=fixture();f.state.code='0x6001';assert.equal(await currentCatHolderEOA('2',f.rpc,()=>now),null);
});
