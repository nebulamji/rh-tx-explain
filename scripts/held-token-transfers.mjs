#!/usr/bin/env node
// Read-only refund list for the check hold (check-hold.mjs, docs/checks-hold.md; review 12-28 P1). Once a check is held, no
// token transfer (X-PAYMENT-TX) is redeemed for it. A buyer who sent a token against a quote issued before the hold (quotes last
// 30 min, transfers redeem for 60) may have paid for nothing. This lists every ERC-20 Transfer into our Robinhood Chain payees in
// the 3600 s before the hold went live and since, marked x402 (an EIP-3009 authorization we settled) or direct (a plain transfer:
// possibly a token payment), with the known house payers named. Run it right after the release that turns the hold on:
//   node scripts/held-token-transfers.mjs --live 2026-12-29T15:00:00Z [--out FILE]
// One call at a time on the official RPC, paced, backing off on a 429. It signs and sends nothing.
import {writeFileSync} from 'node:fs';

export const RPC = 'https://rpc.mainnet.chain.robinhood.com';
export const PAYEES = Object.freeze({'0x0c0b48beba6c89ce591b0092b1f5ea83481d2906': 'City wallet', '0x1479be07e26976fd712db34f7bc1b8ac523f806e': "Cat #1's wallet"});
export const HOUSE_PAYERS = Object.freeze({'0x6cf1456958a7853b4e9114e08b723745fcd857a2': '$JAZZ payee splitter', '0xa9eb5e076910915adf8f4121ebaa7c8ee0ba0298': 'staking settle router',
  '0xf70da97812cb96acdf810712aa562db8dfa3dbef': 'Relay bridge solver (a bridge fill)', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb': 'house wallet'});
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
export const WINDOW_S = 3600, SPAN = 25000; // address-less log reads are capped at 30,000 blocks a call on Robinhood Chain
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');

// The first block to read: go-live minus the window, from the head's time and the chain's measured rate, with a margin.
export function fromBlock({head, headTs, blocksPerSecond, liveTs, windowS = WINDOW_S, margin = 600}) {
  return Math.max(0, Math.floor(head - (headTs - (liveTs - windowS)) * blocksPerSecond) - margin);
}
// One row for the laptop: what it is and whether it may need a refund.
export function label({token, payer, payee, value, time, auth}, liveTs) {
  const house = HOUSE_PAYERS[payer.toLowerCase()] || null, x402 = auth.some(a => a.authorizer.toLowerCase() === payer.toLowerCase());
  return {payee: PAYEES[payee.toLowerCase()] || payee, payer, token, value, time, timeEt: new Date(time * 1000).toLocaleString('en-US', {timeZone: 'America/New_York'}),
    kind: x402 ? 'x402' : 'direct', house, beforeHold: time < liveTs,
    refundCandidate: !x402 && !house && time >= liveTs - WINDOW_S};
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let id = 0;
async function rpc(method, params) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: ++id, method, params}), signal: AbortSignal.timeout(30000)}).catch(() => ({status: 0}));
    if (r.status === 429 || r.status === 0 || r.status >= 500) { await sleep(5000 * (attempt + 1)); continue; }
    const j = await r.json();
    if (j.error) throw Error(method + ': ' + j.error.message);
    return j.result;
  }
  throw Error(method + ': no answer after backoff');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opt = {}; for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const liveTs = Math.floor(Date.parse(opt.live) / 1000);
  if (!Number.isFinite(liveTs)) { console.error('usage: --live <ISO time the hold went live> [--out FILE]'); process.exit(2); }
  const headB = await rpc('eth_getBlockByNumber', ['latest', false]), head = Number(BigInt(headB.number)), headTs = Number(BigInt(headB.timestamp));
  await sleep(1500);
  const back = await rpc('eth_getBlockByNumber', ['0x' + (head - 200000).toString(16), false]), blocksPerSecond = 200000 / (headTs - Number(BigInt(back.timestamp)));
  const start = fromBlock({head, headTs, blocksPerSecond, liveTs}), logs = [], gaps = [];
  for (const payee of Object.keys(PAYEES)) for (let from = start; from <= head; from += SPAN) {
    const to = Math.min(head, from + SPAN - 1); await sleep(2000);
    try { logs.push(...await rpc('eth_getLogs', [{fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics: [TRANSFER, null, pad(payee)]}])); }
    catch (e) { gaps.push({payee, from, to, error: e.message}); } // a gap is unread, never zero
  }
  const rows = [], times = new Map();
  for (const l of logs.filter(l => l.topics.length === 3)) { // ERC-20 only (an ERC-721 Transfer has 4 topics)
    if (!times.has(l.blockNumber)) { await sleep(1200); times.set(l.blockNumber, Number(BigInt((await rpc('eth_getBlockByNumber', [l.blockNumber, false])).timestamp))); }
    await sleep(1200);
    const rc = await rpc('eth_getTransactionReceipt', [l.transactionHash]);
    const auth = (rc?.logs || []).filter(x => x.topics[0] === AUTH_USED).map(x => ({authorizer: '0x' + x.topics[1].slice(26)}));
    rows.push({tx: l.transactionHash, block: Number(BigInt(l.blockNumber)), ...label({token: l.address.toLowerCase(), payer: '0x' + l.topics[1].slice(26), payee: '0x' + l.topics[2].slice(26),
      value: BigInt(l.data).toString(), time: times.get(l.blockNumber), auth}, liveTs)});
  }
  const out = {live: opt.live, window: {fromBlock: start, toBlock: head, seconds: WINDOW_S}, gaps, rows, refundCandidates: rows.filter(r => r.refundCandidate)};
  if (opt.out) writeFileSync(opt.out, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({rows: rows.length, refundCandidates: out.refundCandidates.length, gaps: gaps.length, ...(opt.out ? {out: opt.out} : {})}));
}
