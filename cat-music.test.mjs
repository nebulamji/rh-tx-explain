import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash} from './legs.mjs';
import {X402_CLAIMS_SQL} from './x402-claim.mjs';
import {finishMusic,musicAudio,musicOrder,musicPrompt,musicQuote,musicRecord,musicStatus} from './cat-music.mjs';
import worker, {isActionCall} from './worker.mjs';

const sql = readFileSync(new URL('./migrations/0015-cat-music.sql', import.meta.url),'utf8');
const origin = 'https://city.example';
const holder = '0x' + '12'.repeat(20);
const treasury = '0x' + '34'.repeat(20);
const tx = '0x' + 'ab'.repeat(32);
const brief = {key:'Bb minor',bpm:96,style:'hard bop',feel:'straight',solo:'vibraphone',harmony:'modal vamps',voicings:'quartal voicings'};

function fixture(t, used = 0) {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(sql);
  const db = {prepare(query) {
    const statement = database.prepare(query);
    const bind = (...args) => ({
      first: async () => statement.get(...args) ?? null,
      all: async () => ({results: statement.all(...args)}),
      run: async () => ({meta:{changes:statement.run(...args).changes}}),
    });
    return {...bind(),bind};
  }};
  const received = [], assets = new Map(), invalidated = [];
  let now = Date.parse('2026-11-29T23:00:00-05:00');
  const deps = {
    db, now: () => now, key:'sealed', payTo:treasury,
    owner: async () => ({owner:holder,epoch:'7'}),
    signedBy: async (owner,text,signature) => owner === holder && signature === text,
    fetch: async (url, options) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/credits')) return Response.json({code:200,data:{used_credits:used}});
      if (path.endsWith('/generate')) {
        received.push(JSON.parse(options.body));
        assert.equal(options.redirect,'manual');
        return Response.json({code:200,workId:'gen2_test'});
      }
      if (path.endsWith('/feed')) return Response.json({code:200,data:{response_data:[
        {status:'complete',model_name:'wrong-model',audio_url:'https://bad.example/audio'},
        {status:'complete',model_name:'chirp-v6-mini',audio_url:'https://tempfile.aiquickdraw.com/timeout'},
        {status:'complete',model_name:'chirp-v6-mini',audio_url:'https://tempfile.aiquickdraw.com/audio'},
      ]}});
      if (url === 'https://tempfile.aiquickdraw.com/timeout') throw Error('CDN timeout');
      assert.equal(url,'https://tempfile.aiquickdraw.com/audio');
      assert.equal(options.headers,undefined);
      return new Response('mp3',{headers:{'content-type':'audio/mpeg'}});
    },
    media:{
      put:async (key,body,options) => {
        assert.equal(options.onlyIf.get('if-none-match'),'*');
        if (assets.has(key)) return null;
        assets.set(key,new Uint8Array(await body.arrayBuffer()));
        return {size:body.size};
      },
      head:async key => assets.has(key) ? {size:assets.get(key).length} : null,
      get:async (key,{range} = {}) => {
        const body = assets.get(key);
        return body ? {size:body.length,body:range ? body.slice(range.offset,range.offset+range.length) : body} : null;
      },
    },
    invalidate:async cat => {invalidated.push(cat);},
  };
  const quote = (cat = '1') => musicQuote(cat,brief,deps,origin);
  const buy = (q,{cat='1',paying=true,charge=async () => ({tx}),override={}} = {}) =>
    musicOrder(cat,q.job,{expires:q.expires,brief:q.brief,signature:q.toSign,...override},deps,{paying,charge,origin});
  return {deps,quote,buy,received,invalidated,advance:ms => {now += ms;}};
}

test('plain requests map to a theory-rich instrumental prompt, with no arbitrary names or song titles', () => {
  assert.match(musicPrompt(brief),/hard bop.*Bb minor, 96 BPM, straight.*modal vamps.*quartal.*vibraphone/i);
  assert.match(musicPrompt({}),/bebop.*F minor.*swing.*iiø–V–i.*tenor saxophone/i);
  assert.throws(() => musicPrompt({solo:'Artist Name'}),/without naming artists/);
  assert.throws(() => musicPrompt({prompt:'Known Song'}),/musical choices/);
  assert.throws(() => musicPrompt({bpm:'84'}),/tempo/);
  assert.throws(() => musicPrompt({key:'F minor\n'}),/Choose a key/);
});

test('an owner-signed order charges before a single generation, then saves the exact prompt and playable track', async t => {
  const {deps,quote,buy,received,invalidated} = fixture(t);
  const q = await quote();
  assert.equal(q.price,'0.25 USDG');
  await assert.rejects(buy(q,{override:{brief:{bpm:91}}}),{status:403});
  let charged = 0;
  const challenge = await buy(q,{paying:false,charge:async () => new Response(null,{status:402})});
  assert.equal(challenge.status,402);
  assert.equal(received.length,0);
  const orders = await Promise.all([1,2].map(() => buy(q,{charge:async ownership => {
    assert.equal(ownership.owner,holder);
    assert.equal(received.length,0);
    charged++;
    return {tx};
  }})));
  assert.equal(charged,1);
  assert.ok(orders.some(o => o.status === 'rendering'));
  assert.deepEqual(received,[{model:'chirp-v6-mini',gpt_description_prompt:q.prompt,make_instrumental:true}]);
  const background = [];
  assert.equal((await musicStatus('1',q.job,deps,origin,{waitUntil: p => background.push(p)})).status,'rendering');
  await Promise.all(background);
  const [saved] = await musicRecord(deps.db,'1',origin);
  assert.equal(saved.prompt,q.prompt);
  assert.equal(saved.payment,tx);
  assert.equal(saved.track,`${origin}/cat/1/music/${q.job}/audio`);
  assert.deepEqual(invalidated,['1']);
  assert.equal(await (await musicAudio('1',q.job,deps)).text(),'mp3');
  const partial = await musicAudio('1',q.job,deps,'bytes=0-1');
  assert.equal(partial.status,206);
  assert.equal(partial.headers.get('content-range'),'bytes 0-1/3');
  assert.equal(partial.headers.get('content-length'),'2');
  assert.equal(await partial.text(),'mp');
  assert.equal(await (await musicAudio('1',q.job,deps,'bytes=-1')).text(),'3');
  assert.equal((await musicAudio('1',q.job,deps,'bytes=8-')).status,416);
  assert.equal((await musicAudio('2',q.job,deps)).status,404);
});

test('global spending includes earlier key usage and concurrent requests cannot pass the hard stop', async t => {
  const {quote,buy,received} = fixture(t,4980);
  const [a,b] = await Promise.all([quote('1'),quote('2')]);
  const orders = await Promise.allSettled([buy(a),buy(b,{cat:'2'})]);
  assert.equal(orders.filter(x => x.status === 'fulfilled').length,1);
  assert.match(orders.find(x => x.status === 'rejected').reason.message,/total spending limit/);
  assert.equal(received.length,1);
});

test('per-Cat cap is shared across holder epochs and resets at Eastern midnight', async t => {
  const {deps,quote,buy,advance} = fixture(t);
  for (let i=0;i<3;i++) await buy(await quote());
  deps.owner = async () => ({owner:holder,epoch:'8'});
  await assert.rejects(buy(await quote()),/today/);
  await buy(await quote('2'),{cat:'2'});
  advance(3600_000);
  assert.equal((await buy(await quote())).status,'rendering');
});

test('an explicitly refused charge releases quota, an uncertain charge stays reserved without spending upstream', async t => {
  const {quote,buy,received} = fixture(t,4980);
  const q = await quote();
  const declined = await buy(q,{charge:async () => new Response(null,{status:402})});
  assert.equal(declined.status,402);
  const uncertain = await buy(q,{charge:async () => {throw Error('timeout with a private response');}});
  assert.equal(uncertain.status,'unknown');
  assert.doesNotMatch(JSON.stringify(uncertain),/private response/);
  assert.equal((await buy(q)).status,'unknown');
  await assert.rejects(buy(await quote()),/total spending limit/);
  assert.equal(received.length,0);
});

test('a holder change before settlement costs nothing', async t => {
  const {deps,quote,buy,received} = fixture(t);
  const q = await quote();
  let reads = 0;
  deps.owner = async () => ({owner:holder,epoch:String(++reads === 1 ? 7 : 8)});
  await assert.rejects(buy(q,{charge:async () => assert.fail('must not charge')}),{status:409});
  assert.equal(received.length,0);
  await assert.rejects(musicStatus('1',q.job,deps,origin),{status:404});
});

test('ambiguous provider POST is never retried, and the payment receipt stays attached', async t => {
  const {deps,quote,buy} = fixture(t);
  const fetch = deps.fetch;
  let attempts = 0;
  deps.fetch = async (url,opts) => {
    if (url.endsWith('/generate')) {attempts++; throw Error('timeout');}
    return fetch(url,opts);
  };
  const q = await quote();
  assert.equal((await buy(q)).payment,tx);
  assert.equal((await buy(q)).status,'unknown');
  await finishMusic(deps);
  assert.equal(attempts,1);
});

test('the normal MCP discovery and action opt-in expose music without provider names', async () => {
  const req = new Request(origin + '/mcp',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'find_tool',arguments:{query:'make a lo-fi jazz beat with my Cat'}}}),
  });
  const out = await worker.fetch(req,{}, {waitUntil() {}});
  const json = await out.json();
  assert.equal(json.result.structuredContent.tools[0].name,'cat_music');
  assert.doesNotMatch(JSON.stringify(json.result.structuredContent.tools[0]),/udio|chirp/i);
  assert.equal(isActionCall('cat_music',{}),true);
  assert.equal(isActionCall('cat_music',{job:'id'}),false);
});


test('Worker checkout refuses mismatched payers, retries explicit refusals and never retries an uncertain settlement', async t => {
  const {deps,received} = fixture(t);
  const secret = new Uint8Array(32).fill(7);
  const address = '0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(secret,false).slice(1)).slice(12)).toString('hex');
  const env = {QDB:deps.db, CITY_WALLET:treasury, CAT_MUSIC_AUDIO:deps.media, UDIO_API_KEY:'fixture-key'};
  const ctx = {waitUntil() {}};
  let verification = null, settlement = 'refused', attempts = 0, checks = 0;
  t.mock.method(globalThis,'fetch', async (target,options) => {
    const url = new URL(target);
    if (url.pathname === '/verify') {checks++; return Response.json(verification);}
    if (url.pathname === '/settle') {
      attempts++;
      assert.equal(received.length,0);
      if (settlement === 'uncertain') throw Error('settlement timed out');
      return Response.json(settlement === 'refused'
        ? {success:false,errorReason:'authorization expired'}
        : {success:true,transaction:tx,payer:address});
    }
    if (url.pathname.startsWith('/api/v2/')) return deps.fetch(target,options);
    const body = JSON.parse(options.body);
    return Response.json(body.map(r => ({jsonrpc:'2.0',id:r.id,result:
      r.method === 'eth_getBlockByNumber' ? {number:'0xaa'} : r.params[0].data.startsWith('0x6352211e') ? '0x' + address.slice(2).padStart(64,'0') : '0x' + '7'.padStart(64,'0')})));
  });
  const quote = async () => {
    const body = {jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'cat_music',arguments:{cat:1,brief}}};
    const response = await worker.fetch(new Request(origin + '/mcp?actions=on',{method:'POST',body:JSON.stringify(body)}),env,ctx);
    return (await response.json()).result.structuredContent;
  };
  const pay = (from,nonce) => btoa(JSON.stringify({x402Version:1,network:'robinhood',payload:{signature:'0x' + 'ac'.repeat(65),
    authorization:{from,to:treasury,value:'250000',validAfter:'0',validBefore:String(Math.floor(Date.now()/1000)+300),nonce:'0x' + nonce.repeat(32)}}}));
  const checkout = async (q, payment) => {
    const signed = secp256k1.sign(personalHash(q.toSign),secret);
    const signature = '0x' + signed.toCompactHex() + (27 + signed.recovery).toString(16);
    return worker.fetch(new Request(q.checkout,{method:'POST',headers:payment ? {'x-payment':payment} : {},
      body:JSON.stringify({expires:q.expires,brief:q.brief,signature})}),env,ctx);
  };
  const q = await quote();
  const challenge = await checkout(q);
  assert.equal(challenge.status,402);
  const required = JSON.parse(atob(challenge.headers.get('payment-required')));
  assert.equal(required.accepts[0].amount,'250000');
  assert.equal((await checkout(q,pay(holder,'10'))).status,402);
  assert.equal(checks,0);
  const signature = pay(address,'11');
  assert.equal((await checkout(q,signature)).status,402);
  assert.equal(attempts,0);
  verification = {isValid:true};
  assert.equal((await checkout(q,signature)).status,402);
  assert.equal(attempts,1);
  settlement = 'uncertain';
  const unknown = await checkout(q,signature);
  assert.equal((await unknown.json()).status,'unknown');
  const retried = await checkout(q,pay(address,'12'));
  assert.equal((await retried.json()).status,'unknown');
  assert.equal(attempts,2);
  settlement = 'settled';
  const another = await quote();
  const paid = await checkout(another,pay(address,'13'));
  assert.equal((await paid.json()).payment,tx);
  const receipt = paid.headers.get('payment-response');
  assert.ok(receipt);
  const anonymous = await worker.fetch(new Request(another.checkout,{method:'POST'}),env,ctx);
  assert.equal(anonymous.headers.has('payment-response'),false);
  assert.equal((await anonymous.json()).payment,tx);
  const replay = await checkout(another,pay(address,'14'));
  assert.equal(replay.headers.get('payment-response'),receipt);
  assert.equal(replay.headers.get('x-payment-response'),receipt);
  assert.equal((await replay.json()).payment,tx);
  assert.equal(attempts,3);
  assert.equal(received.length,1);
});


test('all completed tracks remain discoverable and an already stored clip survives render recovery', async t => {
  const {deps,quote,buy,advance} = fixture(t);
  let first;
  for (let day=0;day<7;day++) {
    for (let count=0;count<3;count++) {
      const q = await quote();
      await buy(q);
      first ??= q.job;
    }
    await finishMusic(deps);
    advance(24 * 3600_000);
  }
  const archive = await musicRecord(deps.db,'1',origin);
  assert.equal(archive.length,21);
  assert.ok(archive.some(row => row.job === first));
  await deps.db.prepare("UPDATE cat_music_jobs SET state='rendering',checked=0 WHERE id=?").bind(first).run();
  deps.fetch = async () => assert.fail('a durable clip already exists');
  await finishMusic(deps);
  assert.equal((await musicStatus('1',first,deps,origin)).status,'complete');
  assert.equal(await (await musicAudio('1',first,deps)).text(),'mp3');
});


test('a payment survives interruption before its generation claim and cron submits it once', async t => {
  const {deps,quote,buy,received} = fixture(t);
  const prepare = deps.db.prepare;
  let interrupted = true;
  deps.db.prepare = sql => {
    if (interrupted && sql.includes("SET state='sending',checked")) throw Error('worker interrupted before dispatch');
    return prepare(sql);
  };
  const q = await quote();
  const accepted = await buy(q);
  assert.equal(accepted.status,'paid');
  assert.equal(accepted.payment,tx);
  assert.equal(received.length,0);
  interrupted = false;
  await Promise.all([finishMusic(deps),finishMusic(deps)]);
  await buy(q,{charge:async () => assert.fail('payment should not be repeated')});
  assert.equal(received.length,1);
  assert.equal((await musicStatus('1',q.job,deps,origin)).status,'complete');
});


test('cron reconciles the exact settled payment claim if checkout stops before recording payment', async t => {
  const {deps,quote,buy,advance,received} = fixture(t);
  const q = await quote();
  await deps.db.prepare(X402_CLAIMS_SQL).run();
  const claim = 'matched-payment';
  const attempt = await buy(q,{charge:async () => {
    await deps.db.prepare("UPDATE cat_music_jobs SET claim_id=? WHERE id=?").bind(claim,q.job).run();
    await deps.db.prepare('INSERT INTO x402_claims (id,path,at,token,tx) VALUES (?,?,?,?,?)')
      .bind(claim,'/x402/cat-music/1/' + q.job,deps.now(),'claim-token',tx).run();
    throw Error('worker interrupted before recording payment in the music job');
  }});
  assert.equal(attempt.status,'unknown');
  assert.equal(received.length,0);
  advance(25 * 3600_000);
  await finishMusic(deps);
  const reconciled = await buy(q,{charge:async () => assert.fail('payment should not be repeated')});
  assert.equal(reconciled.status,'complete');
  assert.equal(reconciled.payment,tx);
  assert.equal(JSON.parse(atob(reconciled.receipt)).transaction,tx);
  assert.equal(received.length,1);
});


test('lost settlement response is recovered from the exact finalized authorization and USDG transfer', async t => {
  const {deps,quote,buy,advance,received} = fixture(t);
  const q = await quote(), nonce = '0x' + 'cc'.repeat(32);
  const asset = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
  const word = x => '0x' + x.slice(2).padStart(64,'0');
  const auth = {address:asset,topics:['0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5',word(holder),nonce]};
  const transfer = {address:asset,topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',word(holder),word(treasury)],
    data:'0x' + (250000).toString(16).padStart(64,'0')};
  let logs = [auth,{...transfer,data:'0x' + '0'.repeat(64)},transfer];
  deps.rpc = async ([[method,args]]) => {
    if (method === 'eth_getBlockByNumber') {assert.equal(args[0],'finalized'); return [{number:'0xbb'}];}
    if (method === 'eth_getLogs') {
      assert.deepEqual(args[0].topics,auth.topics);
      assert.equal(args[0].fromBlock,'0xaa');
      assert.equal(args[0].toBlock,'0xbb');
      return [[{transactionHash:tx}]];
    }
    assert.deepEqual(args,[tx]);
    return [{status:'0x1',logs}];
  };
  await deps.db.prepare(X402_CLAIMS_SQL).run();
  const claim = 'lost-settlement';
  const attempt = await buy(q,{charge:async () => {
    await deps.db.prepare("UPDATE cat_music_jobs SET claim_id=?,auth_nonce=?,auth_recipient=?,scan_block=? WHERE id=?")
      .bind(claim,nonce,treasury,170,q.job).run();
    await deps.db.prepare('INSERT INTO x402_claims (id,path,at,token) VALUES (?,?,?,?)')
      .bind(claim,'/x402/cat-music/1/' + q.job,deps.now(),'claim-token').run();
    throw Error('facilitator response lost');
  }});
  assert.equal(attempt.status,'unknown');
  await finishMusic(deps);
  assert.equal(received.length,0,'a different transfer cannot satisfy the recorded nonce');
  logs = [auth,transfer];
  advance(600_000);
  await finishMusic(deps);
  const reconciled = await buy(q,{charge:async () => assert.fail('payment should not be repeated')});
  assert.equal(reconciled.status,'complete');
  assert.equal(reconciled.payment,tx);
  assert.equal(received.length,1);
});


test('finalized absence through expiry releases the reservation without starting generation', async t => {
  const {deps,quote,buy,received} = fixture(t,4980);
  const q = await quote();
  const expiry = Math.floor(deps.now()/1000)+60;
  let finalizedTime = expiry-1, finalized = 170;
  deps.rpc = async ([[method]]) => method === 'eth_getBlockByNumber'
    ? [{number:'0x'+finalized.toString(16),timestamp:'0x'+finalizedTime.toString(16)}] : [[]];
  await deps.db.prepare(X402_CLAIMS_SQL).run();
  await buy(q,{charge:async () => {
    await deps.db.prepare("UPDATE cat_music_jobs SET claim_id=?,auth_nonce=?,auth_recipient=?,auth_expires=?,scan_block=? WHERE id=?")
      .bind('no-tx','0x'+'dd'.repeat(32),treasury,expiry,170,q.job).run();
    await deps.db.prepare('INSERT INTO x402_claims (id,path,at,token) VALUES (?,?,?,?)')
      .bind('no-tx','/x402/cat-music/1/'+q.job,deps.now(),'claim-token').run();
    throw Error('settlement timeout');
  }});
  await finishMusic(deps);
  await assert.rejects(buy(await quote()),/total spending limit/);
  finalized++;
  finalizedTime++;
  await finishMusic(deps);
  assert.equal(received.length,0);
  assert.equal((await buy(await quote())).status,'rendering');
});


test('cron releases a stale reservation only if no settlement claim could have started', async t => {
  const {deps,quote,buy,advance} = fixture(t,4980);
  const q = await quote();
  const interrupted = await buy(q,{charge:async () => {throw Error('interrupted before linking payment claim');}});
  assert.equal(interrupted.status,'unknown');
  await assert.rejects(buy(await quote()),/total spending limit/);
  advance(601_000);
  await finishMusic(deps);
  await assert.rejects(musicStatus('1',q.job,deps,origin),{status:404});
  assert.equal((await buy(await quote())).status,'rendering');
});

test('every house prompt has modal theory, texture and only supported musical choices', () => {
  const defaultPrompt = musicPrompt({});
  assert.match(defaultPrompt,/Dorian.*pentatonic.*spiritual jazz.*drone.*upright bass.*brushed drums.*warm tape.*vinyl dust/);
  assert.match(musicPrompt({key:'G major',mode:'Mixolydian',solo:'flute'}),/flute.*Mixolydian/);
  assert.throws(() => musicPrompt({key:'G major',mode:'Dorian'}),/Pair Dorian/);
});

test('finished tracks appear on the challenge board and votes rank passing funded audits only', async t => {
  const {challengeBoard, challengeVote} = await import('./music-challenge.mjs');
  const {deps,quote,buy} = fixture(t);
  const createVotes = readFileSync(new URL('./migrations/0016-cat-music-challenge.sql',import.meta.url),'utf8');
  for (const st of createVotes.split(';').filter(s => s.trim())) await deps.db.prepare(st).run();
  const a = await quote(), b = await quote();
  await buy(a); await buy(b); await finishMusic(deps);
  let board = await challengeBoard(deps.db);
  assert.equal(board.entries.length,2);
  assert.equal(board.leaders.length,0);
  assert.equal(board.entries.find(e => e.id === a.job).prompt,a.prompt);
  const q = await challengeVote(deps.db,{entry:a.job,cat:1},deps);
  await assert.rejects(challengeVote(deps.db,{entry:b.job,cat:1,at:q.at,signature:q.toSign},deps),{status:403});
  const cast = {...q,signature:q.toSign};
  assert.equal((await challengeVote(deps.db,cast,deps)).voted,true);
  assert.equal((await challengeVote(deps.db,cast,deps)).voted,true);
  const another = await challengeVote(deps.db,{entry:b.job,cat:2},deps);
  await assert.rejects(challengeVote(deps.db,{...another,signature:another.toSign},deps),{status:409});
  board = await challengeBoard(deps.db);
  assert.equal(board.leaders.length,0);
  const entry = board.entries.find(e => e.id === a.job);
  assert.equal(entry.votes,1);
  await deps.db.prepare('CREATE TABLE city_jobs (id TEXT,poster TEXT,status TEXT,result_hash TEXT,audit_acceptance TEXT,escrow TEXT,deal_kind TEXT,taker_cat TEXT,taker_agent INTEGER,taker_wallet TEXT)').run();
  await deps.db.prepare('CREATE TABLE city_job_audits (job TEXT,result_hash TEXT,acceptance TEXT,opened INTEGER,escrow_expires INTEGER,won INTEGER,signature TEXT,auditor TEXT,verdict TEXT,reasons TEXT,paid_tx TEXT)').run();
  await deps.db.prepare('CREATE TABLE city_bids (job TEXT,taker TEXT,wallet TEXT,audit_cat TEXT)').run();
  const {resultHash,acceptance} = entry.auditPackage;
  await deps.db.prepare("INSERT INTO city_jobs VALUES ('job1',?,'delivered',?,?,'bull','attest',NULL,123,?)")
    .bind('0xC13D826A266C798062fBdF9376761FbEA42C3ad0',resultHash,acceptance,holder).run();
  // Open-audit award records the agent ID in city_jobs. The Cat number lives on the registered agent bid.
  await deps.db.prepare("INSERT INTO city_bids VALUES ('job1','agent:123',?,'1')").bind(holder).run();
  await deps.db.prepare("INSERT INTO city_job_audits VALUES ('job1',?,?,1,9999999999,NULL,NULL,NULL,NULL,NULL,NULL)").bind(resultHash,acceptance).run();
  assert.equal((await challengeBoard(deps.db)).entries.find(e => e.id===a.job).audit.reward,'0.25 USDG');
  await deps.db.prepare("UPDATE city_job_audits SET won=2, signature='sig',auditor='Bucks',verdict='pass',reasons='Matches the brief'").run();
  board = await challengeBoard(deps.db);
  assert.deepEqual(board.leaders,[{id:a.job,votes:1,rank:1}]);
  const response = await worker.fetch(new Request(origin+'/music/challenge'),{QDB:deps.db},{waitUntil(){}});
  assert.equal(response.status,200);
  assert.match(await response.text(),/Cat Music Challenge.*<\/h1>|<audio controls/);
  assert.doesNotMatch(JSON.stringify(board),/\budio\b|chirp/i);
  const mcp = await worker.fetch(new Request(origin+'/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'cat_music',arguments:{challenge:true}}})}),{QDB:deps.db,MCP_ACTIONS:'enforce'},{waitUntil(){}});
  assert.equal((await mcp.json()).result.structuredContent.leaders[0].id,a.job);
});

test('the internal proof is one generation, reserves the shared cap and stays off public lists', async t => {
  const {deps,received} = fixture(t,5);
  const {runInternalMusic,INTERNAL_MUSIC_ID} = await import('./cat-music.mjs');
  const {challengeBoard,challengeVote} = await import('./music-challenge.mjs');
  const createVotes = readFileSync(new URL('./migrations/0016-cat-music-challenge.sql',import.meta.url),'utf8');
  for (const st of createVotes.split(';').filter(s => s.trim())) await deps.db.prepare(st).run();
  const results = await Promise.all([runInternalMusic('1',deps,origin),runInternalMusic('1',deps,origin)]);
  assert.ok(results.every(row => row.job === INTERNAL_MUSIC_ID && row.internal));
  assert.match(received[0].gpt_description_prompt,/flute.*Dorian.*Earthy spiritual jazz/);
  assert.equal(received.length,1);
  await finishMusic(deps);
  const total = await deps.db.prepare(`SELECT baseline_credits + (SELECT SUM(credits) FROM cat_music_jobs) AS reserved
    FROM cat_music_budget`).first();
  assert.equal(total.reserved,25);
  const status = await musicStatus('1',INTERNAL_MUSIC_ID,deps,origin);
  assert.equal(status.internal,true);
  assert.equal(status.payment,undefined);
  assert.equal((await musicAudio('1',INTERNAL_MUSIC_ID,deps,'bytes=0-1')).status,206);
  assert.deepEqual(await musicRecord(deps.db,'1',origin),[]);
  assert.deepEqual((await challengeBoard(deps.db)).entries,[]);
  await assert.rejects(challengeVote(deps.db,{entry:INTERNAL_MUSIC_ID,cat:1},deps),{status:404});
});

test('the internal proof cannot exceed the shared lifetime cap', async t => {
  const {deps,received} = fixture(t,4981);
  const {runInternalMusic} = await import('./cat-music.mjs');
  await assert.rejects(runInternalMusic('1',deps,origin),{status:409});
  assert.equal(received.length,0);
});


test('an uncertain internal POST conserves the debit and the public checkout cannot claim its ID', async t => {
  const {deps,quote,buy,advance} = fixture(t,5);
  const {runInternalMusic,INTERNAL_MUSIC_ID} = await import('./cat-music.mjs');
  const q = await quote();
  await assert.rejects(buy({...q,job:INTERNAL_MUSIC_ID},{charge:async () => assert.fail('operator ID is reserved')}),{status:404});
  const upstream=deps.fetch;
  let posts=0;
  deps.fetch=async (url,opts) => {
    if (url.endsWith('/generate')) { posts++; throw Error('upstream timed out'); }
    return upstream(url,opts);
  };
  assert.equal((await runInternalMusic('1',deps,origin)).status,'unknown');
  advance(601_000);
  await finishMusic(deps);
  assert.equal((await runInternalMusic('1',deps,origin)).status,'unknown');
  assert.equal((await deps.db.prepare('SELECT SUM(credits) AS credits FROM cat_music_jobs').first()).credits,20);
  assert.equal(posts,1);
});


test('the production check refuses to claim readiness without both key and reachable playback storage', async t => {
  const {deps} = fixture(t);
  const {musicPlaybackReady} = await import('./cat-music.mjs');
  assert.equal(await musicPlaybackReady(deps),true);
  assert.equal(await musicPlaybackReady({...deps,key:''}),false);
  assert.equal(await musicPlaybackReady({...deps,media:{head:async()=>{throw Error('unavailable');}}}),false);
});
