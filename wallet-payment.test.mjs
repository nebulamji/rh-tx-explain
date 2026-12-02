import test from 'node:test';
import assert from 'node:assert/strict';
import {walletPayment} from './wallet-payment.mjs';
const args={holder:'0x'+'1'.repeat(40),recipient:'0x'+'2'.repeat(40),asset:'USDG',amount:'12.50'};
const deps={ownerOf:async()=>args.holder,catWallet:async()=>'0x'+'3'.repeat(40),codeAt:async()=>'0x1234'};
test('payment binds the asset, raw units, recipient, holder and selected Cat',async()=>{
  await assert.rejects(walletPayment({...args,asset:['USDG']},deps),/Choose ETH/);
  const {BLOCKLIST}=await import('./blocklist.mjs');
  for(const cat of [undefined,3])await assert.rejects(walletPayment({...args,cat,recipient:BLOCKLIST.entries[0].address},deps),/blocklist/);
  await assert.rejects(walletPayment({...args,recipient:'0x5fc5360d0400a0Fd4f2af552add042d716f1d168'},deps),/checksum/);
  const usd=await walletPayment(args,deps);
  assert.equal(usd.units,'12500000');assert.equal(usd.transactions[0].data,'0xa9059cbb'+args.recipient.slice(2).padStart(64,'0')+(12500000).toString(16).padStart(64,'0'));
  const cat=await walletPayment({...args,cat:3,asset:'ETH'},deps);
  assert.equal(cat.transactions[0].to,await deps.catWallet());assert.equal(cat.transactions[0].inner.to,args.recipient);
  await assert.rejects(walletPayment({...args,cat:3},{...deps,ownerOf:async()=>args.recipient}),/currently hold/);
  await assert.rejects(walletPayment({...args,amount:'0.0000001'},deps),/decimal places/);
});

test('ambiguous sources never silently fall back to the holder',async()=>{
  for(const extra of [{catId:3},{cat_id:3},{source:'cat'},{cat:2,catId:3}]){
    await assert.rejects(walletPayment({...args,...extra},deps),/Use cat/);
  }
  assert.equal((await walletPayment(args,deps)).source,args.holder);
  assert.equal((await walletPayment({...args,cat:3},deps)).source,await deps.catWallet());
});
