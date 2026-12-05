import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {computeJob, computeFills, moved} from './compute-job.mjs';
import {JAZZ, JAZZCATS, JAZZ_VAULT} from './compute-exchange.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const PAYER = '0x1111111111111111111111111111111111111111', LATENS = '0x2222222222222222222222222222222222222222', STRANGER = '0x3333333333333333333333333333333333333333';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const base = {offerId: 'vast:dedicated_instance:62621657', hours: 1, sshPublicKey: KEY, payer: PAYER};
const pad = a => '0x' + a.slice(2).padStart(64, '0');
const log = (token, from, to, amount) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + BigInt(amount).toString(16).padStart(64, '0')});
const H = n => '0x' + String(n).repeat(64).slice(0, 64);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
const swapLog = micro => ({data: '0x' + word(1n) + word(2n) + word(isqrt(micro * (1n << 192n) / 10n ** 18n) + 1n) + word(0n) + word(0n) + word(0n)});

function d1() {
  const s = new DatabaseSync(':memory:');
  return {prepare: q => { const st = s.prepare(q); let args = [];
    const self = {bind: (...a) => { args = a; return self; }, run: async () => st.run(...args), first: async () => st.get(...args) ?? null, all: async () => ({results: st.all(...args)})};
    return self; }};
}
const json = (body, status = 200) => ({ok: status < 300, status, json: async () => body});
const latens402 = async (url, o) => o.headers['x-payment'] ? json({rentalId: 'r1', accessToken: 'tok'}) :
  json({accepts: [{scheme: 'evm-transfer', tokenAddress: USDG, recipient: LATENS, maxAmountRequired: '400000', quoteId: 'q1', expiresAt: 'soon'}], quote: {gpuCount: 1, gpuModel: 'RTX 4090', durationHours: 1}}, 402);
// A chain where PAYER holds one JazzCat and $JAZZ trades at 40 micro-USDG; receipts from `rcs`.
const chain = (rcs = {}, {cats = 1n, staked = 0n} = {}) => async (m, p) => {
  if (m === 'eth_blockNumber') return '0x100000';
  if (m === 'eth_getLogs') return [swapLog(40n)];
  if (m === 'eth_getTransactionReceipt') return rcs[p[0]];
  if (m === 'eth_call') {
    const {to, data} = p[0];
    if (to === JAZZCATS) return '0x' + word(data.endsWith(PAYER.slice(2)) ? cats : 0n);
    if (to === JAZZ_VAULT) return '0x' + word(data.endsWith(PAYER.slice(2)) ? staked : 0n);
    return '0x';
  }
};

test('members only: a wallet with no JazzCat and under 1,000,000 $JAZZ staked is refused before Latens is asked', async () => {
  let asked = 0;
  await assert.rejects(() => computeJob({...base, payer: STRANGER, action: 'plan'}, {fetcher: async (u, o) => { asked++; return latens402(u, o); }, rpc: chain()}), /Compute Desk is for members/);
  assert.equal(asked, 0);
  const p = await computeJob({...base, action: 'plan'}, {fetcher: latens402, rpc: chain({}, {cats: 0n, staked: 1_000_000n * 10n ** 18n})});
  assert.equal(p.member.via, '$JAZZ staker');
});

test('plan at cost: Latens payment plus a small $JAZZ burn, no USDG fee', async () => {
  const p = await computeJob({...base, action: 'plan'}, {fetcher: latens402, rpc: chain()});
  assert.equal(p.latensUsdg, '0.400000'); assert.equal(p.member.via, 'JazzCat holder');
  assert.equal(p.steps.length, 2); assert.ok(p.steps[0].data.includes(LATENS.slice(2)));
  assert.equal(p.steps[1].to, JAZZ); assert.ok(p.steps[1].data.startsWith('0x42966c68'), 'JAZZ.burn');
  assert.ok(Math.abs(Number(p.fee.burn) - 131.25) < 0.1, `0.005 USDG minimum at 40 micro per $JAZZ × 1.05, got ${p.fee.burn}`);
  assert.equal(p.steps.some(s => s.data.includes('338363c90595b8a35539c5f232108cb4090f0d8e')), false, 'no USDG fee to JazzFeeFlow');
});

test('claim: the burn is checked on chain, the fill recorded, and a burn counts once', async () => {
  const db = d1(), payTx = H('a'), burnTx = H('b'), short = H('c');
  const need = 125n * 10n ** 18n; // 0.005 USDG at 40 micro per $JAZZ, without the plan's 5% buffer
  const rcs = {[payTx]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 400000)]}, [burnTx]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, need)]},
    [short]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, need - 10n ** 18n)]}};
  let asked = 0; const fetcher = async (u, o) => { asked++; return latens402(u, o); };
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q1', paymentTx: payTx, feeTx: short}, {fetcher, rpc: chain(rcs), db}), /needs at least/);
  assert.equal(asked, 0, 'Latens is never asked without the burn');
  const r = await computeJob({...base, action: 'claim', quoteId: 'q1', paymentTx: payTx, feeTx: burnTx, gpu: 'RTX 4090'}, {fetcher, rpc: chain(rcs), db});
  assert.equal(r.claimed, true); assert.equal(r.paidUsdg, '0.400000'); assert.match(r.fee.amount, /\$JAZZ burned/);
  const f = await computeFills(db);
  assert.equal(f.fills.length, 1); assert.equal(f.fills[0].status, 'filled'); assert.equal(f.fills[0].what, 'RTX 4090'); assert.equal(f.fills[0].fee_asset, 'JAZZ');
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q1', paymentTx: payTx, feeTx: burnTx}, {fetcher, rpc: chain(rcs), db}), /already paid for a fill/);
});

test('claim: an unconfirmed payment is refused', async () => {
  await assert.rejects(() => computeJob({...base, action: 'claim', quoteId: 'q', paymentTx: H('1'), feeTx: H('2')}, {fetcher: latens402, rpc: chain({}), db: d1()}), /not confirmed/);
});

test('moved sums only the token, sender and receiver asked for', () => {
  const rc = {logs: [log(USDG, PAYER, LATENS, 5), log(USDG, PAYER, LATENS, 7), log(JAZZ, PAYER, LATENS, 100), log(USDG, LATENS, PAYER, 9)]};
  assert.equal(moved(rc, USDG, PAYER, LATENS), 12n); assert.equal(moved(rc, USDG, PAYER, null), 12n); assert.equal(moved(rc, JAZZ, PAYER, null), 100n);
});

// Akash: the City is the seller.
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const akashFeed = async url => String(url).includes('akash') ? json({models: [{model: 'h100', ram: '80Gi', availability: {available: 1}, price: {min: 2.55, med: 2.56}}]}) : json({}, 404);
const ak = {...base, offerId: 'akash:H100', hours: 2};

test('Akash: closed until the route opens; then the member pays the City the live ask plus the burn', async () => {
  await assert.rejects(() => computeJob({...ak, action: 'plan'}, {fetcher: akashFeed, rpc: chain(), city: CITY}), /Akash route opens/);
  const p = await computeJob({...ak, action: 'plan'}, {fetcher: akashFeed, rpc: chain(), city: CITY, akashOpen: true});
  assert.equal(p.venue, 'Akash'); assert.equal(p.priceUsdg, '5.100000'); assert.equal(p.payTo, CITY);
  assert.ok(p.steps[0].data.includes(CITY.slice(2).toLowerCase())); assert.ok(p.steps[1].data.startsWith('0x42966c68'));
  await assert.rejects(() => computeJob({...ak, offerId: 'akash:B200', action: 'plan'}, {fetcher: akashFeed, rpc: chain(), city: CITY, akashOpen: true}), /no free B200/);
  await assert.rejects(() => computeJob({...ak, hours: 10, action: 'plan'}, {fetcher: akashFeed, rpc: chain(), city: CITY, akashOpen: true}), /up to 25\.000000 USDG/);
});

test('Akash claim: payment to the City and the burn checked, the order queued for the box, status for the payer only', async () => {
  const db = d1(), payTx = H('d'), burnTx = H('e'), wrong = H('f');
  const burnWei = 26n * 10n ** 18n * 100n; // 2,600 $JAZZ: over 0.5% of 5.10 USDG at 40 micro per $JAZZ
  const rcs = {[payTx]: {status: '0x1', logs: [log(USDG, PAYER, CITY.toLowerCase(), 5_100_000)]}, [burnTx]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, burnWei)]},
    [wrong]: {status: '0x1', logs: [log(USDG, PAYER, LATENS, 5_100_000)]}};
  const opts = {fetcher: akashFeed, rpc: chain(rcs), db, city: CITY, akashOpen: true};
  await assert.rejects(() => computeJob({...ak, action: 'claim', paymentTx: wrong, feeTx: burnTx}, opts), /payment from the payer to the City/);
  const c = await computeJob({...ak, action: 'claim', paymentTx: payTx, feeTx: burnTx}, opts);
  assert.equal(c.status, 'paid'); assert.equal(c.paidUsdg, '5.100000');
  const row = await db.prepare('SELECT venue,status,proof FROM njc_compute_fills WHERE id=?').bind(c.fill).first();
  assert.equal(row.venue, 'Akash'); assert.equal(row.status, 'paid'); assert.deepEqual(JSON.parse(row.proof).order, {ssh: KEY, gpu: 'H100', hours: 2, capUsdPerHour: 2.55});
  let s = await computeJob({action: 'status', fill: c.fill, payer: PAYER}, opts);
  assert.equal(s.status, 'paid'); assert.equal(s.ssh, undefined);
  await db.prepare('UPDATE njc_compute_fills SET status=?, proof=? WHERE id=?').bind('filled', JSON.stringify({order: {}, result: {ssh: {host: 'gpu.example.com', port: 31522}, user: 'root', endsAt: '2026-12-07T00:00:00Z'}}), c.fill).run();
  s = await computeJob({action: 'status', fill: c.fill, payer: PAYER}, opts);
  assert.equal(s.ssh.command, 'ssh -p 31522 root@gpu.example.com');
  await assert.rejects(() => computeJob({action: 'status', fill: c.fill, payer: STRANGER}, opts), /no such fill/);
  await assert.rejects(() => computeJob({...ak, action: 'claim', paymentTx: payTx, feeTx: burnTx}, opts), /already paid for a fill/);
  const pub = await computeFills(db);
  assert.equal('proof' in pub.fills[0], false, 'the public fills list never shows an order or an SSH door');
});
