import test from 'node:test';
import assert from 'node:assert/strict';
import {swapDestinations} from './network-send-check.mjs';
const scope={chain:'8453',from:'0x'+'3'.repeat(40),to:'0x79d211f5137d22b0fe3bfda81fbb8b7f53248bff',swapToken:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'};
test('standalone destination check refuses an unknown chain, wrong token or target, and never treats a failed read as verified',async()=>{
  const noRead=()=>{throw Error('unexpected RPC')};
  assert.equal((await swapDestinations({...scope,swapToken:scope.from},noRead)).verdict,'BLOCKED');
  assert.equal((await swapDestinations({...scope,to:scope.from},noRead)).verdict,'BLOCKED');
  await assert.rejects(swapDestinations({...scope,chain:'solana'},noRead),/supported network/);
  await assert.rejects(swapDestinations(scope,async()=>Response.json([{id:0,result:'0x1'},{id:1,result:null}])),/latest block/);
  await assert.rejects(swapDestinations(scope,async()=>new Response('',{status:503})),/unavailable/);
});
