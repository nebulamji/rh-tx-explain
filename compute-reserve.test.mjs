import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {computeReserve, lockFor, etDay, addDays} from './compute-reserve.mjs';
import {JAZZ, JAZZCATS} from './compute-exchange.mjs';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', PAYER = '0x1111111111111111111111111111111111111111', STRANGER = '0x3333333333333333333333333333333333333333';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKVhOFJAP0xwFZ/B814syIsF9S1PnkmQE8kYGtgUdEU4 test';
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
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
const json = body => ({ok: true, status: 200, json: async () => body});
const feed = min => async url => String(url).includes('akash') ? json({models: [{model: 'h100', ram: '80Gi', availability: {available: 2}, price: {min, med: min}}]}) : json({});
const chain = (rcs = {}) => async (m, p) => {
  if (m === 'eth_blockNumber') return '0x100000';
  if (m === 'eth_getLogs') return [swapLog(40n)];
  if (m === 'eth_getTransactionReceipt') return rcs[p[0]];
  if (m === 'eth_call') return '0x' + word(p[0].to === JAZZCATS && p[0].data.endsWith(PAYER.slice(2)) ? 1n : 0n);
};
const NOW = Date.parse('2026-12-05T17:00:00Z'), clock = () => NOW;
const base = {gpu: 'H100', hours: 2, deliverOn: '2026-12-08', payer: PAYER};
const opts = (o = {}) => ({fetcher: feed(2.55), rpc: chain(), db: d1(), clock, city: CITY, open: true, ...o});

test('dates are Eastern Time; the lock is today\'s Desk price plus 3%', () => {
  assert.equal(etDay(Date.parse('2026-12-06T03:00:00Z')), '2026-12-05', '10 PM ET is still the 5th');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(lockFor(2.55), 2_626_500n);
});

test('quote: closed until the route opens; then the lock, the window and what the City still backs', async () => {
  await assert.rejects(() => computeReserve({...base, action: 'quote'}, opts({open: false})), /opens with the Desk/);
  const q = await computeReserve({...base, action: 'quote'}, opts());
  assert.equal(q.lockedPerHour, '2.626500'); assert.equal(q.totalUsdg, '5.253000'); assert.equal(q.window, '2026-12-08 to 2026-12-10 (Eastern Time)');
  assert.equal(q.cityBacking.capLeftUsdg, '100.000000');
  await assert.rejects(() => computeReserve({...base, deliverOn: '2026-12-05', action: 'quote'}, opts()), /1 to 14 days/);
  await assert.rejects(() => computeReserve({...base, deliverOn: '2026-12-20', action: 'quote'}, opts()), /1 to 14 days/);
});

test('plan: members only, within the per-reservation and City caps; pays the City and burns $JAZZ', async () => {
  await assert.rejects(() => computeReserve({...base, payer: STRANGER, action: 'plan'}, opts()), /for members/);
  await assert.rejects(() => computeReserve({...base, hours: 8, action: 'plan'}, opts()), /up to 20\.000000 USDG/);
  await assert.rejects(() => computeReserve({...base, action: 'plan'}, opts({capMicro: 5_000_000n})), /backs up to 5\.000000 USDG/);
  const p = await computeReserve({...base, action: 'plan'}, opts());
  assert.equal(p.payTo, CITY); assert.ok(p.steps[0].data.includes(CITY.slice(2).toLowerCase())); assert.ok(p.steps[1].data.startsWith('0x42966c68'));
});

test('claim, deliver on the day at today\'s price, and a reservation counts once', async () => {
  const db = d1(), pay = H('a'), burnTx = H('b');
  const rcs = {[pay]: {status: '0x1', logs: [log(USDG, PAYER, CITY, 5_253_000)]}, [burnTx]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, 1000n * 10n ** 18n)]}};
  const o = opts({db, rpc: chain(rcs)});
  const c = await computeReserve({...base, action: 'claim', paymentTx: pay, feeTx: burnTx}, o);
  assert.equal(c.reserved, true); assert.equal(c.lockedPerHour, '2.626500');
  await assert.rejects(() => computeReserve({...base, action: 'claim', paymentTx: pay, feeTx: burnTx}, o), /already holds a reservation/);
  assert.equal((await computeReserve({...base, action: 'quote'}, o)).cityBacking.capLeftUsdg, '94.747000');
  const d = {action: 'deliver', reservation: c.reservation, payer: PAYER, sshPublicKey: KEY};
  await assert.rejects(() => computeReserve(d, o), /delivers from 2026-12-08/);
  // Delivery day: the price rose to 3.00 an hour, so the member saves and the City rents at the higher price.
  const day = {...o, clock: () => Date.parse('2026-12-08T15:00:00Z'), fetcher: feed(3.0)};
  const r = await computeReserve(d, day);
  assert.equal(r.delivering, true); assert.equal(r.priceToday, '3.000000'); assert.equal(r.youSave, '0.747000');
  const f = await db.prepare('SELECT venue,status,proof FROM njc_compute_fills WHERE id=?').bind(r.fill).first();
  assert.equal(f.venue, 'Akash'); assert.equal(f.status, 'paid');
  assert.deepEqual(JSON.parse(f.proof).order, {ssh: KEY, gpu: 'H100', hours: 2, capUsdPerHour: 3.3});
  await assert.rejects(() => computeReserve(d, day), /is delivering/);
  const s = await computeReserve({action: 'status', reservation: c.reservation, payer: PAYER}, o);
  assert.equal(s.status, 'delivering'); assert.equal(s.fill, r.fill); assert.equal(s.priceOnDelivery, '3.000000');
  await assert.rejects(() => computeReserve({action: 'status', reservation: c.reservation, payer: STRANGER}, o), /no such reservation/);
});

test('a reservation not delivered in its window expires', async () => {
  const db = d1(), pay = H('c'), burnTx = H('d');
  const rcs = {[pay]: {status: '0x1', logs: [log(USDG, PAYER, CITY, 5_253_000)]}, [burnTx]: {status: '0x1', logs: [log(JAZZ, PAYER, ZERO, 1000n * 10n ** 18n)]}};
  const o = opts({db, rpc: chain(rcs)});
  const c = await computeReserve({...base, action: 'claim', paymentTx: pay, feeTx: burnTx}, o);
  const late = {...o, clock: () => Date.parse('2026-12-11T15:00:00Z')};
  await assert.rejects(() => computeReserve({action: 'deliver', reservation: c.reservation, payer: PAYER, sshPublicKey: KEY}, late), /window ended 2026-12-10/);
  assert.equal((await computeReserve({action: 'status', reservation: c.reservation, payer: PAYER}, o)).status, 'expired');
  assert.equal((await computeReserve({...base, action: 'quote'}, o)).cityBacking.capLeftUsdg, '100.000000', 'expired reservations free the City backing');
});
