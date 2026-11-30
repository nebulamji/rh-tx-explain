import test from 'node:test';
import assert from 'node:assert/strict';
import {relayEscrowTransaction, relayPayoutCommitment, relayJudgeReviewAt, relayPrizeAmount, signedRelayEntry, verifyRelayPayout, RELAY_PRIZE_TOKEN} from './relay-payout-binding.mjs';

const WALLET='0x'+'12'.repeat(20), OTHER='0x'+'34'.repeat(20);
const ENTRY={entryId:'board-1',relay:'relay-1',leg:'security',wallet:WALLET,amount:'25000'};
const ROW={id:ENTRY.entryId,wallet:WALLET,payTo:WALLET,relay:ENTRY.relay,leg:ENTRY.leg,status:'entered',test:false};
const board=row=>({schema:'njc-relay/v1',entries:[row]});
const expiry=1800000000, chainTime=expiry-7*86400-300, amount=relayPrizeAmount(ENTRY.amount);
const terms=relayPayoutCommitment(signedRelayEntry(ENTRY,board(ROW)),amount);
const TX=relayEscrowTransaction(WALLET,amount,expiry,terms);
const verify=(row=ROW,tx=TX)=>verifyRelayPayout(ENTRY,board(row),tx,{expiry,amount,chainTime});

test('binds the signed Relay tuple to the exact QAgreements calldata',()=>{
  assert.deepEqual(verify(),{entryId:ENTRY.entryId,wallet:WALLET,relay:'relay-1',leg:'security'});
  assert.equal(TX.data.slice(0,10),'0xbd18467a');
  assert.equal(TX.data.slice(34,74),WALLET.slice(2));
  assert.equal(TX.data.slice(98,138),RELAY_PRIZE_TOKEN.slice(2));
  assert.equal(BigInt('0x'+TX.data.slice(138,202)),amount);
});

test('rejects unavailable, duplicate, test, cancelled or changed signed entry data',()=>{
  for (const row of [{...ROW,id:'elsewhere'},{...ROW,relay:'relay-2'},{...ROW,leg:'integration'},
    {...ROW,wallet:OTHER},{...ROW,payTo:OTHER},{...ROW,test:true},{...ROW,status:'cancelled'}]) assert.throws(()=>verify(row));
  for (const b of [null,{...board(ROW),entries:[ROW,ROW]}]) assert.throws(()=>signedRelayEntry(ENTRY,b));
});

test('rejects altered beneficiary, token, reward, value, contract and trailing calldata',()=>{
  const badToken={...TX,data:TX.data.replace(RELAY_PRIZE_TOKEN.slice(2),OTHER.slice(2))};
  for (const tx of [relayEscrowTransaction(OTHER,amount,expiry,terms),relayEscrowTransaction(WALLET,amount+1n,expiry,terms),badToken,
    {...TX,to:OTHER},{...TX,value:1n},{...TX,data:TX.data+'00'}]) assert.throws(()=>verify(ROW,tx));
  assert.throws(()=>verifyRelayPayout(ENTRY,board(ROW),TX,{expiry,amount:amount+1n,chainTime}),/approved reward/);
  assert.throws(()=>verifyRelayPayout(ENTRY,board(ROW),TX,{expiry,amount,chainTime:expiry-7*86400}),/48-hour preparation margin/);
  assert.throws(()=>relayPrizeAmount('2.5'),/exact approved/);
});

test('a third party can recheck the funded agreement against public data',async()=>{
  const {verifyFundedRelayPayout,RELAY_PRIZE_PAYER}=await import('./relay-payout-binding.mjs');
  const agreed={payer:RELAY_PRIZE_PAYER,payee:WALLET,asset:RELAY_PRIZE_TOKEN,total:amount,remaining:amount,trancheAmounts:[amount],closed:false,termsHash:terms,expiry:BigInt(expiry),createdAt:BigInt(expiry-7*86400)};
  const conditions=[{kind:2,parties:['0xf4ddab4ad61ab96ca6361326fde48a567da6f81f']},
    {kind:1,need:BigInt(expiry-5*86400),parties:[]}];
  const read=(row,gates=conditions)=>verifyFundedRelayPayout(ENTRY,{readConditions:async()=>gates,board:async()=>board(ROW),readAgreement:async id=>{
    assert.equal(id,7);
    return row;
  },agreementId:7});
  assert.equal((await read(agreed)).entryId,ENTRY.entryId);
  await assert.rejects(()=>read(agreed,[conditions[0]]),/48-hour time gate/);
  await assert.rejects(()=>read(agreed,[conditions[0],{...conditions[1],need:1n}]),/48-hour time gate/);
  for (const row of [null,{...agreed,payer:OTHER},{...agreed,payee:OTHER},{...agreed,asset:OTHER},
    {...agreed,total:amount+1n},{...agreed,remaining:0n,closed:true},{...agreed,trancheAmounts:[amount-1n,1n]},{...agreed,termsHash:relayPayoutCommitment({...ENTRY,entryId:'other'},amount)}]) await assert.rejects(()=>read(row),/Funded escrow terms/);
});

test('escrow calldata pins a distinct time gate after the judge condition',()=>{
  const fields=TX.data.slice(10).match(/.{64}/g).map(n=>BigInt('0x'+n));
  assert.equal(fields[10],2n);
  assert.equal(fields[13],2n);
  assert.equal(fields[19],1n);
  assert.equal(fields[21],BigInt(expiry-5*86400));
});

test('signed agent identity and integration project cannot be substituted',()=>{
  const entry={...ENTRY,agentId:8,project:'signed-project'};
  const valid={...ROW,agentId:8,project:'signed-project'};
  assert.equal(signedRelayEntry(entry,board(valid)).agentId,8);
  assert.throws(()=>signedRelayEntry(entry,board({...valid,agentId:9})),/agent differs/);
  assert.throws(()=>signedRelayEntry(entry,board({...valid,project:'other'})),/project differs/);
});

test('judge review waits 48 hours from the actual on-chain creation time',()=>{
  const delayed={createdAt:1799395700n};
  assert.equal(relayJudgeReviewAt(delayed),1799568500n);
  assert.throws(()=>relayJudgeReviewAt({createdAt:0n}),/creation time unavailable/);
});
