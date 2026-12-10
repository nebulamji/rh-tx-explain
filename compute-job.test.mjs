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

test('Latens offers are closed (KB 12-10: a competitor the City keeps out): refused before anything is asked or read', async () => {
  let asked = 0, read = 0; const fetcher = async (u, o) => { asked++; return latens402(u, o); }, rpc = async (m, p) => { read++; return chain()(m, p); };
  for (const action of ['plan', 'claim']) {
    await assert.rejects(() => computeJob({...base, action, quoteId: 'q1', paymentTx: H('a'), feeTx: H('b')}, {fetcher, rpc, db: d1()}), e => e.code === 410 && /closed/.test(e.message));
  }
  assert.equal(asked, 0, 'Latens is never asked'); assert.equal(read, 0, 'nothing is read for it');
  await assert.rejects(() => computeJob({...base, offerId: 'runpod:x:1', action: 'plan'}, {fetcher, rpc}), /gpu:… or akash:…/);
});

test('moved sums only the token, sender and receiver asked for', () => {
  const rc = {logs: [log(USDG, PAYER, LATENS, 5), log(USDG, PAYER, LATENS, 7), log(JAZZ, PAYER, LATENS, 100), log(USDG, LATENS, PAYER, 9)]};
  assert.equal(moved(rc, USDG, PAYER, LATENS), 12n); assert.equal(moved(rc, USDG, PAYER, null), 12n); assert.equal(moved(rc, JAZZ, PAYER, null), 100n);
});

// Akash: the City is the seller.
const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906';
const akashFeed = async url => String(url).includes('akash') ? json({models: [{model: 'h100', ram: '80Gi', availability: {available: 1}, price: {min: 2.55, med: 2.56}}]}) : json({}, 404);
const ak = {...base, offerId: 'akash:H100', hours: 2};
