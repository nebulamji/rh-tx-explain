import test from 'node:test';
import assert from 'node:assert/strict';
import {entrantFor, artEvidence, wearDay} from './score.mjs';
const key = 'fixture-key'.padEnd(32,'x');
const post = '1234567890123456', x = '123456';
const receipt = 'piece:tx_'+'a'.repeat(24);
const at = Date.parse('2026-11-30T20:01:00Z');
test('the checked X post must link the exact Cat piece and remix source', async () => {
  const args={cat:'7',receipt,post};
  const row={id:post,author:x,text:'My Cat art #NewJazzCity',at, links:[]};
  const reader=async()=>row;
  await assert.rejects(artEvidence(args,{key,reader}), /exact Cat piece/);
  row.links=[`https://njc-tx-explain.departmentofjazz.workers.dev/cat/7/texel?read=${receipt.slice(6)}`];
  assert.equal((await artEvidence(args,{key,reader})).entrant,await entrantFor(key,x));
  const sourcePost='1234567890123457';
  await assert.rejects(artEvidence({...args,sourceReceipt:receipt,sourcePost},{key,reader}), /original X post/);
  row.links.push(`https://x.com/holder/status/${sourcePost}`);
  assert.equal((await artEvidence({...args,sourceReceipt:receipt,sourcePost},{key,reader})).lane,'remix');
});
test('daily PFP checks only rostered entrants, hides their digest and skips an already-scored day', async () => {
  const entrant = await entrantFor(key,x), filed=[];
  const roster=async()=>[{x_user_id:x,x_handle:'Holder'},{x_user_id:'999999',x_handle:'Other'}];
  const db=async sql=>sql.startsWith('SELECT id') ? [{id:entrant}] : filed.map(r=>({entrant:r.entrant}));
  const deps={db,roster,key,now:()=>at,reader:async()=>({id:x,avatar:'https://pbs.twimg.com/profile_images/1/cat.png',readAt:at}),
    match:async()=>true,catOf:async()=>7,file:async p=>{filed.push(p);return true;}};
  assert.deepEqual(await wearDay(deps),{eligible:1,matched:1,recorded:1,unread:0});
  assert.equal(filed[0].at,Date.parse('2026-11-30T20:00:00Z'));
  assert(!filed[0].receipt.includes(entrant));
  assert.deepEqual(await wearDay(deps),{eligible:0,matched:0,recorded:0,unread:0});
});

test('a paid Cat music track scores only with an exact public share and an in-season confirmed payment', async () => {
  const {ownCatPiece} = await import('../../growth-piece.mjs');
  const track = '01af7846-20da-4253-a8fe-05f24f120e47';
  const receipt = 'track:' + track;
  const holder = '0x' + '1'.repeat(40);
  const pay_tx = '0x' + '2'.repeat(64);
  const reader = async () => ({id:post, author:x, text:'My Cat track #NewJazzCity', at,
    links:[`https://njc-tx-explain.departmentofjazz.workers.dev/cat/7/music/${track}/audio`]});
  const body = await artEvidence({cat:'7', receipt, post}, {key,reader});
  const db = {prepare(sql) {
    assert.match(sql, /FROM cat_music_jobs/);
    assert.doesNotMatch(sql, /payment_checked/);
    return {bind(author, id, cat) {
      assert.deepEqual([author,id,cat], [x,track,'7']);
      return {first:async () => ({holder, pay_tx, work_id:'provider-work', linked_at:at-2000})};
    }};
  }};
  const paymentTime = async transaction => {
    assert.equal(transaction,pay_tx);
    return at-1000;
  };
  const deps = {controlOf:async () => ({owner:holder}), paymentTime};
  assert.match((await ownCatPiece(db,key,body,deps,at-1000)).media, /^[a-f0-9]{64}$/);
  await assert.rejects(ownCatPiece(db,key,body,deps,at-999), /paid, proven Cat receipt/);
  await assert.rejects(ownCatPiece(db,key,body,{...deps,paymentTime:async () => null},at-1000), /payment time/);
});
