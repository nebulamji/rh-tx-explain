#!/usr/bin/env node
// The re-enable runs for a held check (check-hold.mjs, docs/checks-hold.md; P0 reliability 12-27). A held check comes back
// only after 20 of 20 cold signed runs in each of 3 separate clock hours. This drives those runs against the LAB Worker only
// and judges them. It never touches production and never pays:
//   - the base must be the lab host (paid-lab.mjs LAB_HOST); production and the app hosts are refused by name;
//   - every answer must carry x-lab-trace, the lab's own mark (LAB_PAID=on on the lab hostname, settlement stubbed); without it
//     the run stops before it signs anything;
//   - each run signs with a fresh throwaway key that holds no USDG (the lab reads it as funded), so even a real settler could
//     not move money with it.
// The lab Worker needs the paid-lab facility (branch fix/paid-checks-finish, b6ca6c45 or later) and HOLD_<CHECK>="off" in its
// own vars. Usage:
//   node scripts/check-release-runs.mjs run --check poison-check --args address=0x… [--runs 20] [--pace-ms 3000] [--log FILE]
//   node scripts/check-release-runs.mjs verdict --log FILE [--check poison-check]
import {appendFileSync, readFileSync, existsSync} from 'node:fs';
import {bytesToHex} from '@noble/hashes/utils';
import {addressOf, signAuth} from '../mint-fixture.mjs';

export const LAB_BASE = 'https://njc-tx-explain-lab.departmentofjazz.workers.dev';
export const REFUSED_HOSTS = ['njc-tx-explain.departmentofjazz.workers.dev', 'jazz.bot', 'newjazzcity.pages.dev'];
export const CHECKS = Object.freeze({'poison-check': ['address'], 'send-check': ['from', 'to'], 'full-check': ['address']});
export const BAR = Object.freeze({runsPerHour: 20, hours: 3});
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';

// Only the lab host; production, the app, any custom domain of either, and plain http are refused.
export function labBase(base = LAB_BASE) {
  let u; try { u = new URL(base); } catch { throw Error('base is not a URL'); }
  const h = u.hostname.toLowerCase();
  if (REFUSED_HOSTS.some(p => h === p || h.endsWith('.' + p))) throw Error(`refused: ${h} is production; these runs go to the lab Worker only`);
  if (u.protocol !== 'https:' || h !== new URL(LAB_BASE).hostname) throw Error(`refused: ${h} is not the lab Worker (${new URL(LAB_BASE).hostname})`);
  return u.origin;
}
// A whole answer for the check, as a buyer would count it: HTTP 200, the verdict for exactly what was asked, nothing partial.
export function answerOk(check, status, body, args) {
  if (status !== 200) return {ok: false, why: `HTTP ${status}` + (body?.error ? ': ' + String(body.error).slice(0, 80) : '')};
  if (!body || typeof body !== 'object') return {ok: false, why: 'no JSON body'};
  if (body.complete === false || body.partial || (Array.isArray(body.pending) && body.pending.length)) return {ok: false, why: 'incomplete read'};
  if (check === 'send-check') {
    if (!['KNOWN', 'BLOCKED', 'REVIEW', 'UNKNOWN'].includes(body.verdict)) return {ok: false, why: 'no send verdict'};
    if (String(body.from).toLowerCase() !== String(args.from).toLowerCase() || String(body.to).toLowerCase() !== String(args.to).toLowerCase()) return {ok: false, why: 'verdict for another pair'};
  } else if (check === 'poison-check') { if (typeof body.verdict !== 'string' || !body.verdict) return {ok: false, why: 'no poison verdict'}; }
  else if (check === 'full-check') { if (body.complete !== true || (body.failedReads || []).length) return {ok: false, why: 'full check not complete'}; }
  if (!body.payment) return {ok: false, why: 'no payment record (the settle stub did not answer)'};
  return {ok: true};
}
const hourOf = iso => iso.slice(0, 13) + ':00Z';
// Per check and clock hour (UTC): every cold run counts, including one whose offer failed before anything was signed (review
// 12-28 P3: an offer that never comes is a failed run, never a skipped one). The hour passes when it has at least 20 runs, at
// least 20 of them signed, and every one of them passed.
export function hourVerdicts(rows, check) {
  const by = new Map();
  for (const r of rows) if (r.check === check && r.cold) { const h = hourOf(r.at); by.set(h, [...(by.get(h) || []), r]); }
  return [...by].sort(([a], [b]) => a < b ? -1 : 1).map(([hour, rs]) => ({hour, runs: rs.length, signed: rs.filter(r => r.signed).length, passed: rs.filter(r => r.ok).length,
    pass: rs.filter(r => r.signed).length >= BAR.runsPerHour && rs.every(r => r.ok && r.signed)}));
}
// Release: 3 separate clock hours that each pass. A failed run in an hour fails that hour; it never counts toward the bar.
export function releaseVerdict(rows, check) {
  const hours = hourVerdicts(rows, check), passing = hours.filter(h => h.pass);
  return {check, release: passing.length >= BAR.hours, passingHours: passing.map(h => h.hour), hours,
    bar: `${BAR.runsPerHour} of ${BAR.runsPerHour} cold signed runs in each of ${BAR.hours} separate clock hours`};
}

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
const throwaway = () => { const k = crypto.getRandomValues(new Uint8Array(32)); return {k, from: addressOf(k)}; };
async function oneRun(base, check, args, fetcher = fetch) {
  const url = base + '/x402/' + check + '?' + new URLSearchParams(args), at = new Date().toISOString();
  const offer = await fetcher(url, {headers: {'x-lab-cold': '1'}});
  if (!offer.headers.get('x-lab-trace')) throw Error('stopped: the offer carries no x-lab-trace, so this is not the lab Worker with settlement stubbed. Nothing was signed.');
  if (offer.status !== 402 || !offer.headers.get('payment-required')) return {at, check, cold: true, signed: false, ok: false, why: `offer HTTP ${offer.status} (held, or not on sale on this Worker)`};
  const v2 = JSON.parse(Buffer.from(offer.headers.get('payment-required'), 'base64').toString());
  const rh = v2.accepts.find(a => a.network === 'eip155:4663' && String(a.asset).toLowerCase() === USDG);
  if (!rh) return {at, check, cold: true, signed: false, ok: false, why: 'no USDG accept on Robinhood Chain'};
  const {k, from} = throwaway(), nonce = rh.extra?.authorizationNonce || '0x' + bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const authorization = {from, to: rh.payTo, value: rh.amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 240), nonce};
  const t0 = performance.now();
  const paid = await fetcher(url, {headers: {'x-lab-cold': '1', 'payment-signature': b64({x402Version: 2, accepted: rh, payload: {authorization, signature: signAuth(k, authorization)}})}});
  const ms = Math.round(performance.now() - t0), body = await paid.json().catch(() => null);
  if (!paid.headers.get('x-lab-trace')) throw Error('stopped: the signed answer carries no x-lab-trace');
  return {at, check, args, cold: true, signed: true, status: paid.status, ms, ...answerOk(check, paid.status, body, args)};
}
export async function runs({base = LAB_BASE, check, args, n = BAR.runsPerHour, paceMs = 3000, log = null, fetcher = fetch, wait = ms => new Promise(r => setTimeout(r, ms))}) {
  base = labBase(base);
  if (!CHECKS[check]) throw Error('check is one of ' + Object.keys(CHECKS).join(', '));
  for (const f of CHECKS[check]) if (!/^0x[0-9a-fA-F]{40}$/.test(args?.[f] || '')) throw Error(`--args ${f}=0x… (a full address) is required`);
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = await oneRun(base, check, args, fetcher); out.push(row);
    if (log) appendFileSync(log, JSON.stringify(row) + '\n');
    if (i < n - 1) await wait(paceMs); // paced: the lab shares the production relay's budget
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2), opt = {};
  for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
  const rowsOf = f => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  if (cmd === 'run') {
    const args = Object.fromEntries(String(opt.args || '').split(',').filter(Boolean).map(p => p.split('=')));
    const rows = await runs({base: opt.base || LAB_BASE, check: opt.check, args, n: Number(opt.runs) || BAR.runsPerHour, paceMs: Number(opt['pace-ms']) || 3000, log: opt.log || null});
    console.log(JSON.stringify({check: opt.check, runs: rows.length, passed: rows.filter(r => r.ok).length, failed: rows.filter(r => !r.ok).map(r => r.why)}, null, 1));
  } else if (cmd === 'verdict') {
    const rows = rowsOf(opt.log), checks = opt.check ? [opt.check] : Object.keys(CHECKS);
    console.log(JSON.stringify(checks.map(c => releaseVerdict(rows, c)), null, 1));
  } else { console.error('usage: run --check <poison-check|send-check|full-check> --args k=v[,k=v] [--runs 20] [--log FILE] | verdict --log FILE [--check c]'); process.exit(2); }
}
