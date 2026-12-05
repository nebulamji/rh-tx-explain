import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {computeJob, computeFills, moved} from './compute-job.mjs';
import {JAZZ, JAZZ_FEE_FLOW} from './compute-exchange.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const PAYER = '0x1111111111111111111111111111111111111111', LATENS = '0x2222222222222222222222222222222222222222';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const base = {offerId: 'vast:dedicated_instance:62621657', hours: 1, sshPublicKey: KEY, payer: PAYER};
const pad = a => '0x' + a.slice(2).padStart(64, '0');
const log = (token, from, to, amount) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + BigInt(amount).toString(16).padStart(64, '0')});
const H = n => '0x' + String(n).repeat(64).slice(0, 64);

// D1-shaped wrapper over node:sqlite.
function d1() {
  const s = new DatabaseSync(':memory:');
  return {prepare: q => { const st = s.prepare(q); let args = [];
    const self = {bind: (...a) => { args = a; return self; }, run: async () => st.run(...args), first: async () => st.get(...args) ?? null, all: async () => ({results: st.all(...args)})};
    return self; }};
}
const json = (body, status = 200) => ({ok: status < 300, status, json: async () => body});
const latens402 = async (url, o) => o.headers['x-payment'] ? json({rentalId: 'r1', accessToken: 'tok'}) :
  json({accepts: [{scheme: 'evm-transfer', tokenAddress: USDG, recipient: LATENS, maxAmountRequired: '400000', quoteId: 'q1', expiresAt: 'soon'}], quote: {gpuCount: 1, gpuModel: 'RTX 4090', durationHours: 1}}, 402);
const word = n => n.toString(16).padStart(64, '0');
const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
const swapLog = micro => ({data: '0x' + word(1n) + word(2n) + word(isqrt(micro * (1n << 192n) / 10n ** 18n) + 1n) + word(0n) + word(0n) + word(0n)});

test('plan: Latens payment plus a USDG fee to JazzFeeFlow, or a $JAZZ burn', async () => {
  const p = await computeJob({...base, action: 'plan'}, {fetcher: latens402});
  assert.equal(p.latensUsdg, '0.400000'); assert.equal(p.steps.length, 2);
  assert.equal(p.steps[0].to, USDG); assert.ok(p.steps[0].data.includes(LATENS.slice(2)));
  assert.ok(p.steps[1].data.includes(JAZZ_FEE_FLOW.slice(2)), 'fee to JazzFeeFlow'); assert.equal(p.fee.usdg, '0.010000', 'the per-job minimum');
  const rpc = async m => m === 'eth_blockNumber' ? '0x100000' : [swapLog(40n)];
  const pj = await computeJob({...base, action: 'plan', feeIn: 'JAZZ'}, {fetcher: latens402, rpc});
  assert.equal(pj.steps[1].to, JAZZ); assert.ok(pj.steps[1].data.startsWith('0x42966c68'), 'JAZZ.burn');
  assert.equal(pj.fee.asset, '$JAZZ');
  assert.ok(Math.abs(Number(pj.fee.burn) - 131.25) < 0.1, `0.005 USDG at 40 micro per $JAZZ × 1.05, got ${pj.fee.burn}`);
});

test('claim: checks the payment and the fee on chain, records the fill, and a fee counts once', async () => {
  const db = d1(), payTx = H('a'), feeTx = H('b');
  const rcs = {[payTx]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 400000)]}, [feeTx]: {status: '0x1', logs: [log(USDG, PAYER, JAZZ_FEE_FLOW, 10000)]}};
  const rpc = async (m, p) => rcs[p[0]];
  const r = await computeJob({...base, action: 'claim', quoteId: 'q1', paymentTx: payTx, feeTx}, {fetcher: latens402, rpc, db});
  assert.equal(r.claimed, true); assert.equal(r.paidUsdg, '0.400000'); assert.equal(r.fee.amount, '0.010000 USDG');
  const f = await computeFills(db);
  assert.equal(f.fills.length, 1); assert.equal(f.fills[0].status, 'filled'); assert.equal(f.fills[0].price_micro, 400000);
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q1', paymentTx: payTx, feeTx}, {fetcher: latens402, rpc, db}), /already paid for a fill/);
});

test('claim: a short fee, a fee to someone else, or an unconfirmed tx is refused before Latens is asked', async () => {
  const db = d1(), payTx = H('c'), short = H('d'), wrong = H('e'), pending = H('f');
  let asked = 0; const fetcher = async (u, o) => { asked++; return latens402(u, o); };
  const rcs = {[payTx]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 10_000_000)]},
    [short]: {status: '0x1', logs: [log(USDG, PAYER, JAZZ_FEE_FLOW, 199_999)]},
    [wrong]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 200_000)]}, [pending]: null};
  const rpc = async (m, p) => rcs[p[0]];
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q', paymentTx: payTx, feeTx: short}, {fetcher, rpc, db}), /needs 0\.200000/);
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q', paymentTx: payTx, feeTx: wrong}, {fetcher, rpc, db}), /0\.000000 USDG/);
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q', paymentTx: payTx, feeTx: pending}, {fetcher, rpc, db}), /not confirmed/);
  assert.equal(asked, 0, 'Latens is never asked for access without the fee');
});

test('claim with a $JAZZ burn: the burn to the zero address must meet the fee at the claim-time price', async () => {
  const db = d1(), payTx = H('1'), burnOk = H('2'), burnShort = H('3');
  const need = 125n * 10n ** 18n; // 0.005 USDG at 40 micro per $JAZZ = 125 $JAZZ (the 5% plan buffer is not required at claim)
  const rcs = {[payTx]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 400000)]},
    [burnOk]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, need)]}, [burnShort]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, need - 10n ** 18n)]}};
  const rpc = async (m, p) => m === 'eth_blockNumber' ? '0x100000' : m === 'eth_getLogs' ? [swapLog(40n)] : rcs[p[0]];
  await assert.rejects(() => computeJob({...base, action: 'claim', feeIn: 'JAZZ', quoteId: 'q', paymentTx: payTx, feeTx: burnShort}, {fetcher: latens402, rpc, db}), /needs at least/);
  const r = await computeJob({...base, action: 'claim', feeIn: 'JAZZ', quoteId: 'q', paymentTx: payTx, feeTx: burnOk}, {fetcher: latens402, rpc, db});
  assert.equal(r.claimed, true); assert.match(r.fee.amount, /\$JAZZ burned/);
});

test('moved sums only the token, sender and receiver asked for', () => {
  const rc = {logs: [log(USDG, PAYER, LATENS, 5), log(USDG, PAYER, LATENS, 7), log(JAZZ, PAYER, LATENS, 100), log(USDG, LATENS, PAYER, 9)]};
  assert.equal(moved(rc, USDG, PAYER, LATENS), 12n); assert.equal(moved(rc, USDG, PAYER, null), 12n); assert.equal(moved(rc, JAZZ, PAYER, null), 100n);
});
