// What Cat activity earns the City (cat-revenue.mjs, plan P3-12): the Orbio app fee from holders' own calls (house accounts
// excluded, Orbio's reported cost x Orbio's rate), settlements into JazzFeeFlow verified on chain and recorded once, and the
// worker's public read and house-only write. Synthetic chain; no live spend.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {SPEND_SQL} from './orbio-budget.mjs';
import {FEE_FLOW} from './jazz-burns.mjs';
import {catRevenue, orbioFeeEarned, recordOrbioClaim, USDG} from './cat-revenue.mjs';

function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const HOUSE = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40);
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad = a => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase();
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
function spend(sqlite, rows) {
  sqlite.exec(SPEND_SQL);
  for (const [holder, cost, fee] of rows) sqlite.prepare('INSERT INTO njc_orbio_spend(cat,holder,at,kind,name,max_cost,cost,ok,fee_bps,via) VALUES(1,?,1,?,?,?,?,1,?,?)')
    .run(holder, 'chat', 'm', 250000, cost, fee, 'holder');
}
const chain = receipts => async (url, init) => { const b = JSON.parse(init.body); return Response.json({jsonrpc: '2.0', id: b.id, result: receipts[b.params[0]] ?? null}); };
const TX1 = '0x' + '1'.repeat(64), TX2 = '0x' + '2'.repeat(64), TX3 = '0x' + '3'.repeat(64), TX4 = '0x' + '4'.repeat(64);
const ORBIO_PAYER = '0x' + 'c'.repeat(40);
const RECEIPTS = {
  [TX1]: {status: '0x1', blockNumber: '0x10', logs: [{address: USDG, topics: [T, pad(ORBIO_PAYER), pad(FEE_FLOW)], data: word(12_500_000)}]},
  [TX2]: {status: '0x1', blockNumber: '0x11', logs: [{address: USDG, topics: [T, pad(ORBIO_PAYER), pad(B)], data: word(1_000_000)}]},       // not to FeeFlow
  [TX3]: {status: '0x0', blockNumber: '0x12', logs: []},                                                                                   // failed
  [TX4]: {status: '0x1', blockNumber: '0x13', logs: [{address: '0x' + 'd'.repeat(40), topics: [T, pad(ORBIO_PAYER), pad(FEE_FLOW)], data: word(5)}]}}; // not USDG

test('earned: holders\' own calls at Orbio\'s rate; house accounts and unreported costs excluded', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  assert.deepEqual(await orbioFeeEarned(db), {micro: 0, calls: 0, holders: 0}, 'no table yet: zero, not an error');
  spend(sqlite, [[A, 100_000, 1000], [A, 33_333, 1000], [B, 50_000, 500], [HOUSE, 900_000, 1000], [B, null, 1000], [A, 70_000, 0]]);
  // 10_000 + 3_333 (rounded down per call) + 2_500
  assert.deepEqual(await orbioFeeEarned(db), {micro: 15_833, calls: 3, holders: 2});
});

test('settlement: only a successful tx moving USDG into JazzFeeFlow, recorded once', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite), fetcher = chain(RECEIPTS);
  const r = await recordOrbioClaim(db, TX1, {fetcher, now: 1795800000000});
  assert.deepEqual(r, {ok: true, tx: TX1, usdg: '12.50', to: FEE_FLOW, already: false});
  assert.equal((await recordOrbioClaim(db, TX1.toUpperCase().replace('0X', '0x'), {fetcher})).already, true, 'idempotent');
  await assert.rejects(recordOrbioClaim(db, TX2, {fetcher}), /no USDG into JazzFeeFlow/);
  await assert.rejects(recordOrbioClaim(db, TX3, {fetcher}), /failed on chain/);
  await assert.rejects(recordOrbioClaim(db, TX4, {fetcher}), /no USDG into JazzFeeFlow/);
  await assert.rejects(recordOrbioClaim(db, '0x' + '9'.repeat(64), {fetcher}), /No such transaction/);
  await assert.rejects(recordOrbioClaim(db, 'nope', {fetcher}), /transaction hash/);
  const v = (await catRevenue(db, {now: 1795800000000})).orbioAppFee;
  assert.equal(v.settled.usdg, '12.50'); assert.equal(v.settled.claims.length, 1); assert.equal(v.settled.claims[0].from, ORBIO_PAYER);
  assert.equal(v.settled.to, FEE_FLOW); assert.equal(v.unclaimed.usdg, '0.00'); assert.equal(v.unclaimed.ready, false);
});

test('view: plain copy, unclaimed and the $10 claim line, no burn claimed before an auction', async () => {
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  spend(sqlite, [[A, 120_000_000, 1000]]);
  const r = await catRevenue(db, {now: 1795800000000});
  assert.equal(r.schema, 'njc-cat-revenue/v1'); assert.match(r.note, /never a payout to holders/);
  const v = r.orbioAppFee;
  assert.equal(v.fee, '10%'); assert.equal(v.earned.usdg, '12.00'); assert.equal(v.unclaimed.usdg, '12.00'); assert.equal(v.unclaimed.ready, true);
  assert.match(v.houseCats, /pays no fee through its own app/);
  assert.match(v.flow, /Burns start once the first auction runs/);
  assert.doesNotMatch(JSON.stringify(r), /yield|return|profit|price/i, 'no price or returns talk');
});

test('worker: GET /city/cat-revenue is public; POST …/orbio-claim is the house runtime\'s', async () => {
  const realFetch = globalThis.fetch; globalThis.fetch = chain(RECEIPTS);
  try {
    const {default: worker} = await import('./worker.mjs');
    const sqlite = new DatabaseSync(':memory:'), env = {QDB: d1(sqlite), ORBIO_RUNTIME_SECRET: 's3cret'}, ctx = {waitUntil() {}};
    const get = await worker.fetch(new Request('https://w.example/city/cat-revenue'), env, ctx);
    assert.equal(get.status, 200); assert.equal((await get.json()).orbioAppFee.settled.usdg, '0.00');
    const post = (auth) => worker.fetch(new Request('https://w.example/city/cat-revenue/orbio-claim', {method: 'POST', headers: {'content-type': 'application/json', ...(auth ? {authorization: auth} : {})}, body: JSON.stringify({tx: TX1})}), env, ctx);
    assert.equal((await post()).status, 401); assert.equal((await post('Bearer wrong')).status, 401);
    const ok = await post('Bearer s3cret'); assert.equal(ok.status, 200); assert.equal((await ok.json()).usdg, '12.50');
    const llms = await (await worker.fetch(new Request('https://w.example/llms.txt'), env, ctx)).text();
    assert.match(llms, /\/city\/cat-revenue: what Cat activity earns New Jazz City/);
  } finally { globalThis.fetch = realFetch; }
});

test('mint jobs (City 20): the City\'s settled part of the mint fee is a JazzFeeFlow inflow on the City\'s revenue read; nothing before any job', async () => {
  const {MINT_SQL, JAZZ_FEE_FLOW} = await import('./mint-queue.mjs');
  const sqlite = new DatabaseSync(':memory:'), db = d1(sqlite);
  assert.deepEqual((await catRevenue(db, {now: 1795800000000})).mintJobs.settled.usdg, '0.00', 'no mint tables yet');
  for (const s of MINT_SQL) sqlite.exec(s);
  const ins = (job, part, payTo, micro, status, tx = null) => sqlite.prepare(`INSERT INTO njc_mint_pay(job,part,payer,nonce,value_micro,pay_to,valid_before,auth,status,tx,updated_at) VALUES(?,?,?,?,?,?,0,'{}',?,?,1795800000000)`)
    .run(job, part, A, `nonce-${job}-${part}`, micro, payTo, status, tx);
  sqlite.prepare(`INSERT INTO njc_mint_jobs(id,nft,start_time,end_time,cat,payer,pay_to,fee_micro,payment,price_wei,count,nfts,status,created_at,updated_at) VALUES('j1',?,1,2,7,?,?,6000000,'settled','0',3,3,'sent',1,1)`).run(B, A, B);
  ins('j1', 0, B, 4_800_000, 'settled', TX1); ins('j1', 1, JAZZ_FEE_FLOW, 1_200_000, 'settled', TX2);
  sqlite.prepare(`INSERT INTO njc_mint_jobs(id,nft,start_time,end_time,cat,payer,pay_to,fee_micro,payment,price_wei,count,nfts,status,created_at,updated_at) VALUES('j2',?,1,2,7,?,?,2000000,'authorized','0',1,1,'queued',1,1)`).run(B, A, B);
  ins('j2', 1, JAZZ_FEE_FLOW, 400_000, 'authorized');
  const v = (await catRevenue(db, {now: 1795800000000})).mintJobs;
  assert.deepEqual([v.settled.usdg, v.settled.wallets, v.settled.jobs, v.settled.to, v.settled.toName], ['1.20', 3, 1, FEE_FLOW, 'JazzFeeFlow (buyback & burn)']);
  assert.deepEqual(v.perWallet, {city: '0.40', cat: '1.60'}); assert.deepEqual(v.settled.payments.map(p => [p.job, p.cat, p.usdg, p.tx]), [['j1', 7, '1.20', TX2]]);
  assert.match(v.flow, /The other 1\.60 USDG a wallet is the hired Cat's job pay, on its record/);
});
