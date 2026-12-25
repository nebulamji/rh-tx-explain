import test from 'node:test';
import assert from 'node:assert/strict';
import {relayCheck, firstFunding, parseRelayArgs, relatedParty, JOBS_POOL, JUDGE} from './relay-check.mjs';

const W = '0x00000000000000000000000000000000000000a1', NOW = Date.parse('2026-11-26T18:00:00Z');
const deps = (o = {}) => ({now: () => NOW, title: async id => ({agentId: id, owner: W, wallet: W, control: {root: W, fingerprint: '0xf1'}, chainOfTitle: {transfers: []}}),
  sendCheck: async () => ({verdict: 'UNKNOWN', why: 'never seen'}), listed: () => null, holder: async () => ({allowed: true}), firstFunding: async () => ({from: '0x00000000000000000000000000000000000000f9', block: 1, at: '2026-11-01T00:00:00Z'}),
  hey: async () => ({slug: 'acme', researchLevel: 'VERIFIED_BUILDER', ships: [{}], url: 'https://heyresearch.xyz/project/acme'}), ...o});

test('args', () => {
  assert.throws(() => parseRelayArgs({agentId: 1, wallet: W, leg: 'integration'}), /integration bounty needs project/);
  assert.throws(() => parseRelayArgs({agentId: 0, wallet: W, leg: 'security'}));
  assert.equal(parseRelayArgs({agentId: 5, wallet: W.toUpperCase().replace('0X', '0x'), leg: 'settlement'}).wallet, W);
});
test('a clean outside agent on a HEY builder passes; the payout is escrowed with the judge + 48h', async () => {
  const r = await relayCheck({agentId: 9, wallet: W, leg: 'integration', project: 'acme'}, deps());
  assert.equal(r.eligible, true, JSON.stringify(r.checks));
  assert.deepEqual(r.payout.conditions, [{type: 'attest', by: JUDGE}, {type: 'time_after', afterHours: 48}]);
  assert.equal(r.payout.payer, JOBS_POOL);
});
test('control moved in the last 24h fails identity', async () => {
  const r = await relayCheck({agentId: 9, wallet: W, leg: 'security'}, deps({title: async () => ({owner: W, wallet: W, control: {root: W}, chainOfTitle: {transfers: [{at: '2026-11-26T10:00:00Z'}]}})}));
  assert.equal(r.eligible, false); assert.match(r.checks[0].why, /24 hours/);
});
test('payout wallet must be the agent\'s', async () => {
  const r = await relayCheck({agentId: 9, wallet: '0x00000000000000000000000000000000000000b2', leg: 'security'}, deps());
  assert.equal(r.checks[0].pass, false);
});
test('blocklisted or look-alike payee fails', async () => {
  assert.equal((await relayCheck({agentId: 9, wallet: W, leg: 'security'}, deps({listed: () => ({kind: 'poisoner'})}))).eligible, false);
  // a look-alike of a New Jazz City wallet (same first 4 and last 4 hex as 2906, different middle)
  const fake = '0x0c0b' + '1'.repeat(32) + '2906';
  assert.equal((await relayCheck({agentId: 9, wallet: fake, leg: 'security'}, deps({title: async () => ({owner: fake, wallet: fake, control: {root: fake}, chainOfTitle: {transfers: []}})}))).checks[1].pass, false);
});
test('New Jazz City, BrainChain house, and wallets funded by us are out', async () => {
  const city = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
  assert.ok(relatedParty(city)); assert.ok(relatedParty('0x70C665780E43BA1496a4E691e408F24844dB58eC'));
  assert.equal((await relayCheck({agentId: 20424, wallet: W, leg: 'security'}, deps())).eligible, false);
  const r = await relayCheck({agentId: 9, wallet: W, leg: 'security'}, deps({firstFunding: async () => ({from: city})}));
  assert.equal(r.eligible, false); assert.match(r.checks[2].why, /Funded by/);
});
test('builder gate: not on HEY, or no ships, fails the integration leg only', async () => {
  assert.equal((await relayCheck({agentId: 9, wallet: W, leg: 'integration', project: 'nope'}, deps({hey: async () => null}))).eligible, false);
  assert.equal((await relayCheck({agentId: 9, wallet: W, leg: 'integration', project: 'thin'}, deps({hey: async () => ({researchLevel: 'LISTED', ships: []})}))).eligible, false);
  assert.equal((await relayCheck({agentId: 9, wallet: W, leg: 'settlement'}, deps({hey: async () => null}))).eligible, true);
});
import {relayCheckAddress} from './relay-check.mjs';
test('plain ?address= checks every agent the wallet holds', async () => {
  const d = deps({title: async x => typeof x === 'object' ? {agents: [{agentId: 9}, {agentId: 10}]} : {agentId: x, owner: W, wallet: W, control: {root: W}, chainOfTitle: {transfers: []}}});
  const r = await relayCheckAddress({address: W}, d);
  assert.equal(r.agents.length, 2); assert.equal(r.eligible, true);
  const none = await relayCheckAddress({address: W}, deps({title: async () => ({agents: []})}));
  assert.equal(none.eligible, false); assert.match(none.why, /No ERC-8004 agent/);
});

test('a slow source marks its check unavailable instead of hanging', async () => {
  const t0 = Date.now();
  const r = await relayCheck({agentId: 9, wallet: W, leg: 'security'}, deps({firstFunding: () => new Promise(() => {})}));
  assert.equal(r.eligible, false); assert.equal(r.checks[2].pass, false); assert.ok(Date.now() - t0 < 27000); assert.match(JSON.stringify(r.checks[2].firstFunding), /did not answer/);
});

test('relay 2 legs (lookup, bug) are accepted without a project', () => {
  for (const leg of ['lookup', 'bug']) assert.equal(parseRelayArgs({agentId: 5, wallet: W, leg}).leg, leg);
  assert.throws(() => parseRelayArgs({agentId: 5, wallet: W, leg: 'pick'}), /leg is one of/);
});

test('holder line: short wallets get the buy_jazz way in; relay tools only ever ask for the SIWE message', async () => {
  const {RELAY_TOOLS, relayTool, SIGN_RULE} = await import('./relay-board.mjs');
  const short = await relayCheckAddress({address: W}, deps({title: async () => ({agents: []}), holder: async () => ({allowed: false, why: 'Relay entry is for holders.', getThere: {tool: 'buy_jazz'}})}));
  assert.equal(short.entry.allowed, false); assert.equal(short.entry.getThere.tool, 'buy_jazz');
  const ok = await relayCheck({agentId: 9, wallet: W, leg: 'security'}, deps({holder: async () => ({allowed: true, kind: 'jazzcat', label: 'JazzCat holder'})}));
  assert.equal(ok.entry.allowed, true); assert.match(ok.entry.how, /cannot move funds/);
  for (const t of RELAY_TOOLS.filter(t => t.name !== 'relay_cancel')) assert.ok(t.description.includes(SIGN_RULE), t.name);
  assert.match(SIGN_RULE, /Never sign a transaction, an approval, a permit or Permit2/);
  let sent; await relayTool('relay_enter', {nonce: 'n', signature: '0x1', wallet: '0xevil', amount: 1}, async (u, i) => { sent = JSON.parse(i.body); return new Response('{}'); });
  assert.deepEqual(Object.keys(sent).sort(), ['nonce', 'signature']);
});

test('a slow holder read is unknown (null + retry), never a no', async () => {
  const r = await relayCheckAddress({address: W}, deps({title: async () => ({agents: []}), holder: () => new Promise(() => {})}));
  assert.equal(r.entry.allowed, null); assert.equal(r.entry.retry, true);
});

test('standalone and address verdicts require positive holder eligibility', async () => {
  for (const holder of [async () => ({allowed: false}), async () => ({allowed: null}), async () => { throw Error('offline'); }]) {
    const d = deps({holder, title: async x => typeof x === 'object' ? {agents: [{agentId: 9}]} : {owner: W}});
    const single = await relayCheck({agentId: 9, wallet: W}, d);
    assert.equal(single.eligible, false);
    assert.equal(single.checks.at(-1).pass, false);
    assert.equal(single.checks.at(-1).why, single.entry.why);
    const byAddress = await relayCheckAddress({address: W}, d);
    assert.equal(byAddress.eligible, false);
    assert.equal(byAddress.agents[0].eligible, false);
  }
});

const blankHistory = {status:'0',message:'No transactions found',result:[]};
const token = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
const history = (action, rows) => ({status:'1',message:'OK',result:rows.map(row=>({
  to:W, from:'0x'+'b1'.repeat(20), isError:'0', value:'1', transactionIndex:'0', timeStamp:'1700000000',
  hash:'0x'+'12'.repeat(32), contractAddress:action==='tokentx' ? token : undefined, ...row,
}))});
const indexer = (data={}) => ({apiKey:'fixture',fetcher:async url=>Response.json(data[url.searchParams.get('action')] ?? (url.searchParams.get('action')==='txlistinternal' ? {...blankHistory,message:'No internal transactions found'} : blankHistory))});

test('earlier ETH, including internal sends, wins over token funding',async()=>{
  for (const action of ['txlist','txlistinternal']) {
    const data={
      tokentx:history('tokentx',[{blockNumber:'18',from:'0x'+'b2'.repeat(20)}]),
      [action]:history(action,[{blockNumber:'7',isError:'1'},{blockNumber:'8'}]),
    };
    const funding=await firstFunding(W,indexer(data));
    assert.equal(funding.asset,'ETH');
    assert.equal(funding.block,8);
    assert.equal(funding.from,'0x'+'b1'.repeat(20));
  }
  const alternate=await firstFunding(W,indexer({tokentx:history('tokentx',[{blockNumber:'2'}])}));
  assert.equal(alternate.asset,token);
  const ambiguous=indexer({tokentx:history('tokentx',[{blockNumber:'1',contractAddress:'0x'+'ab'.repeat(20)},
    {blockNumber:'2'}])});
  await assert.rejects(()=>firstFunding(W,ambiguous),/unverified funding asset/);
});

test('native contract endowment counts when the transaction has no to address',async()=>{
  const funding=await firstFunding(W,indexer({
    txlist:history('txlist',[{blockNumber:'5',to:'',contractAddress:W}]),
    token404tx:history('token404tx',[{blockNumber:'8',value:'',tokenID:'22',contractAddress:'0x'+'ab'.repeat(20)}]),
    token1155tx:history('token1155tx',[{blockNumber:'9',value:'',tokenAmount:'1',contractAddress:'0x'+'cd'.repeat(20)}]),
  }));
  assert.equal(funding.asset,'ETH');
  assert.equal(funding.block,5);
});

test('first funding distinguishes failed partial streams from a complete empty scan',async()=>{
  const funding=()=>firstFunding(W,indexer({txlistinternal:{status:'0',message:'Rate limit',result:[]},
    tokentx:history('tokentx',[{blockNumber:'2'}])}));
  await assert.rejects(funding,/history is incomplete/);
  const r=await relayCheck({agentId:9,wallet:W},deps({firstFunding:funding}));
  assert.equal(r.eligible,false);
  assert.equal(r.retry,true);
  assert.equal(r.checks[2].pass,false);
  assert.match(r.checks[2].why,/Try again/);
  await assert.rejects(()=>firstFunding(W,{}),/history is incomplete/);
  assert.equal(await firstFunding(W,indexer()),null);
});

test('address checks share the pending holder read and surface a funding retry', async () => {
  let releaseHolder;
  const holder = new Promise(resolve => { releaseHolder = resolve; });
  let holderReads = 0;
  const r = await relayCheckAddress({address: W}, deps({
    title: async x => typeof x === 'object' ? {agents: [{agentId: 9}, {agentId: 10}]} : {owner: W},
    holder: () => { holderReads++; return holder; },
    firstFunding: async () => { releaseHolder({allowed: true}); throw Error('offline'); }
  }));
  assert.equal(holderReads, 1);
  assert.equal(r.holder.allowed, true);
  assert.equal(r.eligible, false);
  assert.equal(r.retry, true);
});
