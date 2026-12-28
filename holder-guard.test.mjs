// Holder guard: free poison/send checks for Cat and $JAZZ holders, and the send check's verdicts. Synthetic chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {guardPerk, guardPass, GUARD_CAPS} from './holder-guard.mjs';
import {poisonCheck, sendCheck} from './poison.mjs';
import worker from './worker.mjs';
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const CATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const ME = '0x' + '1'.repeat(40), PAYEE = '0xaaaa' + '2'.repeat(32) + 'bbbb', LOOK = '0xaaaa' + '9'.repeat(32) + 'bbbb';
const PLANT = '0x' + 'c'.repeat(40), NEW = '0x' + 'd'.repeat(40), FAKE = '0x' + 'f'.repeat(40), ATTACKER = '0x' + 'e'.repeat(40);
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const HEAD = 50_000_000n;
const log = (token, from, to, value, tx) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + word(value), blockNumber: '0x' + (HEAD - 5n).toString(16), transactionHash: tx});
// what the chain holds: ME really paid PAYEE in USDG; LOOK sent ME one micro-USDG of dust; a fake "U⁠SDG" token claims ME paid PLANT
const PAYEE_LOGS = [log(USDG, ME, PAYEE, 5_000_000, '0x01')];
const WINDOW_LOGS = [log(USDG, LOOK, ME, 1, '0x02'), log(FAKE, ME, PLANT, 570_000_000, '0x03')];
const symbol = s => '0x' + word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
let holdings = {}, tokenOf = {};
function chain(x) {
  const [p] = x.params || [];
  if (x.method === 'eth_blockNumber') return '0x' + HEAD.toString(16);
  if (x.method === 'eth_getBlockByNumber') { const n = p === 'latest' ? HEAD : BigInt(p); return {number: '0x' + n.toString(16), hash: '0x' + 'a'.repeat(64), timestamp: '0x' + (BigInt(Math.floor(Date.now() / 1000)) - (HEAD - n) / 10n).toString(16)}; } // 10 blocks a second, head is now
  if (x.method === 'eth_getLogs') {
    if (BigInt(p.toBlock) !== HEAD) return []; // everything sits in the newest window
    if (p.address) return PAYEE_LOGS.filter(l => p.topics[1] === l.topics[1]);
    return WINDOW_LOGS.filter(l => p.topics[1] ? l.topics[1] === p.topics[1] : l.topics[2] === p.topics[2]);
  }
  if (x.method === 'eth_getTransactionByHash') return {from: p === '0x03' ? ATTACKER : ME};
  if (x.method === 'eth_call') {
    const {to, data} = p;
    if (data === '0x95d89b41') return symbol(to === FAKE ? 'U⁠SDG' : 'USDG');
    if (data === '0xfc0c546a') return tokenOf[to] ?? '0x';
    if (data.startsWith('0x70a08231')) return '0x' + word(holdings[to + ':0x' + data.slice(-40)] ?? 0);
    return '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb'; // seller lookups for the paid offer: a house Cat
  }
  if (x.method === 'eth_getCode') return '0x';
  if (x.method === 'eth_chainId') return '0x' + (4663).toString(16);
  throw Error('unexpected read ' + x.method);
}
globalThis.fetch = async (url, init) => {
  if (String(url).includes('/api/city/holder?')) {
    const q = new URL(url).searchParams, at = Number(q.get('at'));
    return Response.json({address:q.get('address'), holder:true, at, validUntil:at+600, day:new Date().toISOString().slice(0,10)});
  }
  const body = JSON.parse(init.body);
  if (body.length > 20) throw Error('batch over 20');
  return Response.json(body.map(x => ({jsonrpc: '2.0', id: x.id, result: chain(x)})));
};
const rpc = async calls => calls.map(([method, params]) => chain({method, params}));
const quotaDb = () => { const used = new Map(); return {used, prepare: () => ({bind: (wallet, day, cap) => ({first: async () => {
  const k = wallet + day, n = (used.get(k) || 0); if (n >= cap) return null; used.set(k, n + 1); return {used: n + 1}; }})})}; };

test('a perk comes from the chain: Cat holder, a Cat\'s own wallet, $JAZZ holder, or nobody', async () => {
  holdings = {[CATS + ':' + ME]: 2}; tokenOf = {};
  assert.deepEqual(await guardPerk(ME, rpc), {kind: 'cat', cats: 2});
  holdings = {}; tokenOf = {[ME]: '0x' + word(4663) + word(BigInt(CATS)) + word(7)};
  assert.deepEqual(await guardPerk(ME, rpc), {kind: 'cat-wallet', cat: 7});
  tokenOf = {[ME]: '0x' + word(8453) + word(BigInt(CATS)) + word(7)}; // a Cat-shaped wallet on another chain is not a Cat's wallet
  assert.equal(await guardPerk(ME, rpc), null);
  tokenOf = {}; holdings = {[JAZZ + ':' + ME]: 1};
  assert.deepEqual(await guardPerk(ME, rpc), {kind: 'jazz'});
  holdings = {};
  assert.equal(await guardPerk(ME, rpc), null);
  await assert.rejects(guardPerk(ME, async calls => calls.map(() => null)));
});

test('free guard reads stop at the daily cap and fail closed without the quota store or the chain', async () => {
  holdings = {[JAZZ + ':' + ME]: 1}; tokenOf = {};
  const QDB = quotaDb();
  for (let i = 0; i < GUARD_CAPS.jazz; i++) assert((await guardPass({QDB}, ME, {rpc}))?.kind === 'jazz');
  assert.equal(await guardPass({QDB}, ME, {rpc}), null);
  assert.equal([...QDB.used.keys()][0].startsWith('guard:' + ME), true); // never the holder key's own count
  assert.equal(await guardPass({}, ME, {rpc}), null);
  assert.equal(await guardPass({QDB: quotaDb()}, ME, {rpc: async () => { throw Error('down'); }}), null);
  holdings = {[CATS + ':' + ME]: 1};
  assert.equal((await guardPass({QDB: quotaDb()}, ME, {rpc})).left, GUARD_CAPS.cat - 1);
});

test('dust from a look-alike never makes it a real counterparty', async () => {
  const r = await poisonCheck(ME);
  assert.deepEqual(r.realCounterparties, [PAYEE]);
  assert(r.lookalikes.some(l => l.real === PAYEE && l.fake === LOOK));
  assert(r.poisoned.some(p => p.to === PLANT));
});

test('send check: KNOWN for a real payee, BLOCKED for its look-alike or a planted address, UNKNOWN for a new one', async () => {
  const known = await sendCheck(ME, PAYEE);
  assert.equal(known.verdict, 'KNOWN'); assert.match(known.why, /not a promise/);
  const look = await sendCheck(ME, LOOK);
  assert.equal(look.verdict, 'BLOCKED'); assert.equal(look.looksLike[0].address, PAYEE);
  assert.equal((await sendCheck(ME, PLANT)).verdict, 'BLOCKED');
  const fresh = await sendCheck(ME, NEW);
  assert.equal(fresh.verdict, 'UNKNOWN'); assert.match(fresh.why, /not unsafe/);
  await assert.rejects(sendCheck(ME, 'nope'));
});

test('the worker serves a Cat holder\'s check free and still charges everyone else', async () => {
  holdings = {[CATS + ':' + ME]: 1}; tokenOf = {};
  const env = {HOLD_POISON_CHECK:'off', HOLD_SEND_CHECK:'off', QDB:quotaDb(), JAZZ_TOKEN:JAZZ}, at = Math.floor(Date.now()/1000); // released (check-hold.mjs)
  for (const path of ['send-check?from=' + ME + '&to=' + LOOK, 'poison-check?address=' + ME]) {
    const url = 'https://fixture.example/x402/' + path;
    for (const key of [null, 'invalid', PAYEE + '.' + at + '.0xab']) {
      const denied = await worker.fetch(new Request(url,{headers:key ? {'x-jazz-holder':key} : {}}),env,{});
      assert.equal(denied.status,402);
      assert(denied.headers.has('payment-required'));
    }
    const free = await worker.fetch(new Request(url,{headers:{'x-jazz-holder':ME + '.' + at + '.0xab'}}),env,{});
    assert.equal(free.status,200);
    const j = await free.json();
    assert.equal(j.payment.paidWith,'holder-guard'); assert.equal(j.payment.perk,'cat');
  }
});

test('a payee on the public blocklist is BLOCKED, and the list is served free', async () => {
  const r = await sendCheck(ME, '0x48309609749d73113a37fbd1da74805b84fe4e26');
  assert.equal(r.verdict, 'BLOCKED'); assert.match(r.why, /blocklist/);
  const res = await worker.fetch(new Request('https://fixture.example/guard/blocklist'), {}, {});
  assert.equal(res.status, 200); const list = await res.json();
  assert(list.entries.every(e => /^0x[0-9a-f]{40}$/.test(e.address) && e.address !== list.realUSDG));
  assert(list.entries.every(e => !e.lookalikeOf || e.realIs)); // every look-alike names the public address it copies
});
