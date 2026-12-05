import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash} from './legs.mjs';
import {catWalletAddress} from './pq-check.mjs';
import {computeSeat, seatMessage, outsiderCharges} from './compute-seat.mjs';
import {computeJob, computeFills} from './compute-job.mjs';
import {JAZZCATS, JAZZ_FEE_FLOW} from './compute-exchange.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', OUTSIDER = '0x3333333333333333333333333333333333333333';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const priv = secp256k1.utils.randomPrivateKey(), HOLDER = '0x' + hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12));
const sign = m => { const s = secp256k1.sign(personalHash(m), priv); return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16); };
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const word = n => BigInt(n).toString(16).padStart(64, '0');
const log = (token, from, to, amount) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + word(amount)});
const H = n => '0x' + String(n).repeat(64).slice(0, 64);
function d1() {
  const s = new DatabaseSync(':memory:');
  return {prepare: q => { const st = s.prepare(q); let args = [];
    const self = {bind: (...a) => { args = a; return self; }, run: async () => st.run(...args), first: async () => st.get(...args) ?? null, all: async () => ({results: st.all(...args)})};
    return self; }};
}
// Cat #7 is held by HOLDER (or by `owner` when it changes hands); OUTSIDER holds no Cat and stakes nothing.
const chain = ({rcs = {}, owner = () => HOLDER} = {}) => async (m, p) => {
  if (m === 'eth_blockNumber') return '0x100000';
  if (m === 'eth_getLogs') return [];
  if (m === 'eth_getTransactionReceipt') return rcs[p[0]];
  if (m === 'eth_call') { const {to, data} = p[0];
    if (to === JAZZCATS && data.startsWith('0x6352211e')) return '0x' + word(BigInt(owner()));
    return '0x' + word(0); }
};
const NOW = Date.parse('2026-12-05T17:00:00Z'), clock = () => NOW;
const json = body => ({ok: true, status: 200, json: async () => body});
const akashFeed = async url => String(url).includes('akash') ? json({models: [{model: 'h100', ram: '80Gi', availability: {available: 1}, price: {min: 2.5, med: 2.5}}]}) : json({});

async function seated(db, rpc, markupBps = 1000) {
  const at = new Date(NOW).toISOString(), m = await computeSeat({action: 'message', cat: 7, markupBps, holder: HOLDER}, {db, rpc, clock});
  assert.equal(m.message, seatMessage({cat: 7, markupBps, holder: HOLDER, at}));
  return computeSeat({action: 'seat', cat: 7, markupBps, holder: HOLDER, at, signature: sign(m.message)}, {db, rpc, clock});
}

test('a holder seats a Cat with one signature; strangers and stale signatures cannot', async () => {
  const db = d1(), rpc = chain(), at = new Date(NOW).toISOString();
  const msg = seatMessage({cat: 7, markupBps: 1000, holder: HOLDER, at});
  await assert.rejects(() => computeSeat({action: 'seat', cat: 7, markupBps: 1000, holder: OUTSIDER, at, signature: sign(msg)}, {db, rpc, clock}), /does not hold JazzCat #7/);
  await assert.rejects(() => computeSeat({action: 'seat', cat: 7, markupBps: 1000, holder: HOLDER, at, signature: sign(msg + 'x')}, {db, rpc, clock}), /not the holder's signature/);
  await assert.rejects(() => computeSeat({action: 'seat', cat: 7, markupBps: 1000, holder: HOLDER, at: '2026-12-05T16:00:00Z', signature: sign(msg)}, {db, rpc, clock}), /within 10 minutes/);
  await assert.rejects(() => computeSeat({action: 'message', cat: 7, markupBps: 3000, holder: HOLDER}, {db, rpc, clock}), /0 to 2500/);
  const s = await seated(db, rpc);
  assert.equal(s.status, 'seated'); assert.equal(s.markup, '10.00%'); assert.equal(s.paysTo, catWalletAddress(7));
  assert.deepEqual((await computeSeat({action: 'list'}, {db, rpc})).seats.map(x => [x.cat, x.markup, x.bookingsRun]), [[7, '10.00%', 0]]);
});

test('outside agents book through a seat: venue price, the Cat\'s markup to its wallet, 0.5% to the $JAZZ buyback; the leaderboard counts it', async () => {
  const db = d1(), wallet = catWalletAddress(7), pay = H('a'), fee = H('b');
  const rcs = {[pay]: {status: '0x1', logs: [log(USDG, OUTSIDER, CITY, 5_000_000)]},
    [fee]: {status: '0x1', logs: [log(USDG, OUTSIDER, wallet, 500_000), log(USDG, OUTSIDER, JAZZ_FEE_FLOW, 25_000)]}};
  const rpc = chain({rcs});
  await seated(db, rpc);
  const o = {fetcher: akashFeed, rpc, db, city: CITY, akashOpen: true, clock};
  const job = {offerId: 'akash:H100', hours: 2, sshPublicKey: KEY, payer: OUTSIDER};
  await assert.rejects(() => computeJob({...job, action: 'plan'}, o), /book through a seated JazzCat/);
  await assert.rejects(() => computeJob({...job, viaCat: 8, action: 'plan'}, o), /book through a seated JazzCat/, 'Cat #8 has no seat');
  const p = await computeJob({...job, viaCat: 7, action: 'plan'}, o);
  assert.equal(p.viaCat, 7); assert.equal(p.priceUsdg, '5.000000'); assert.equal(p.fee.usdg, '0.025000'); assert.equal(p.fee.markup.usdg, '0.500000');
  assert.equal(p.steps.length, 3); assert.ok(p.steps[1].data.includes(wallet.slice(2).toLowerCase())); assert.ok(p.steps[2].data.includes(JAZZ_FEE_FLOW.slice(2).toLowerCase()));
  const short = H('c'); rcs[short] = {status: '0x1', logs: [log(USDG, OUTSIDER, JAZZ_FEE_FLOW, 25_000)]};
  await assert.rejects(() => computeJob({...job, viaCat: 7, action: 'claim', paymentTx: pay, feeTx: short}, o), /markup sent to JazzCat #7/);
  const c = await computeJob({...job, viaCat: 7, action: 'claim', paymentTx: pay, feeTx: fee}, o);
  assert.equal(c.claimed, true); assert.equal(c.viaCat, 7); assert.match(c.fee.amount, /0\.025000 USDG/);
  assert.equal((await computeFills(db)).fills[0].fee_asset, 'USDG');
  const board = (await computeSeat({action: 'list'}, {db, rpc})).seats[0];
  assert.deepEqual([board.cat, board.bookingsRun, board.volumeUsdg, board.earnedUsdg, board.toJazzBuybackUsdg], [7, 1, '5.000000', '0.500000', '0.025000']);
});

test('a seat lapses when the Cat changes hands', async () => {
  const db = d1(); let owner = HOLDER;
  const rpc = chain({owner: () => owner});
  await seated(db, rpc);
  owner = '0x4444444444444444444444444444444444444444';
  await assert.rejects(() => computeJob({offerId: 'akash:H100', hours: 1, sshPublicKey: KEY, payer: OUTSIDER, viaCat: 7, action: 'plan'},
    {fetcher: akashFeed, rpc, db, city: CITY, akashOpen: true, clock}), /book through a seated JazzCat/);
  assert.deepEqual((await computeSeat({action: 'list'}, {db, rpc})).seats, []);
});

test('outside charges: the markup is the seat\'s share, the buyback fee 0.5% with a floor', () => {
  assert.deepEqual(outsiderCharges(5_000_000n, {markup_bps: 1000}), {feeMicro: 25_000n, markupMicro: 500_000n});
  assert.deepEqual(outsiderCharges(100_000n, {markup_bps: 0}), {feeMicro: 5_000n, markupMicro: 0n});
});
