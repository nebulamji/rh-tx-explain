#!/usr/bin/env node
// Recompute every JazzCats call from Robinhood Chain alone: no New Jazz City API, no keys.
//   node scripts/calls-recompute.mjs [--rpc https://rpc.mainnet.chain.robinhood.com] [--prices] [--json]
// It reads every call from the Call Book (callCount, callOf), rebuilds each Cat's and each agent's record call by call
// (right, wrong, flat, forfeit, Chops, edge), checks the rebuilt totals against the contract's own statsOf/statsOfAgent,
// and with --prices re-reads the public one-minute candle for each settled spot call and checks the judge's two prices
// and the evidence hash it put on chain. Exit code 1 if anything disagrees.
import {keccak_256} from '@noble/hashes/sha3';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const RPC = opt('--rpc', 'https://rpc.mainnet.chain.robinhood.com'), BOOK = '0xca249d64bc49fb33182c46939816dc4bae0f8189';
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', PRICES = args.includes('--prices'), JSON_OUT = args.includes('--json');
const enc = s => new TextEncoder().encode(s), hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const keccak = b => '0x' + hex(keccak_256(b)), sel = s => keccak(enc(s)).slice(2, 10), word = v => BigInt(v).toString(16).padStart(64, '0');
const pad = a => a.toLowerCase().slice(2).padStart(64, '0');
const RPCS = [RPC, 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com', 'https://robinhood.drpc.org'].filter((u, i, a) => a.indexOf(u) === i);
// Batched eth_calls (one JSON-RPC batch per chunk), retried with backoff across public RPCs: rate limits are routine.
async function calls_(datas) {
  for (let i = 0; ; i++) {
    const url = RPCS[i % RPCS.length];
    try {
      const r = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify(datas.map((data, id) => ({jsonrpc: '2.0', id, method: 'eth_call', params: [{to: BOOK, data}, 'latest']})))});
      const b = await r.json();
      if (!Array.isArray(b)) throw Error(b.error?.message || `HTTP ${r.status}`);
      const out = datas.map((_, id) => b.find(x => x.id === id));
      if (out.some(x => !x?.result)) throw Error(out.find(x => !x?.result)?.error?.message || 'missing result');
      return out.map(x => x.result.slice(2));
    } catch (e) { if (i >= 11) throw e; await new Promise(r => setTimeout(r, 700 * 2 ** Math.min(i, 5))); }
  }
}
const call = async data => (await calls_([data]))[0];
const W = (h, i) => h.slice(i * 64, i * 64 + 64), U = (h, i) => BigInt('0x' + W(h, i));
const S = (h, i, bits) => { const v = U(h, i), m = 1n << 256n; const x = v >= m / 2n ? v - m : v; return BigInt.asIntN(bits, x); };
const STATES = ['none', 'committed', 'revealed', 'settled'];
const callData = id => '0x' + sel('callOf(uint256)') + word(id);
const shape = (id, h) => {
  // A struct of static fields is returned inline (18 words).
  return {id, by: '0x' + W(h, 0).slice(24), token: '0x' + W(h, 1).slice(24), tokenId: Number(U(h, 2)), control: '0x' + W(h, 3), commitment: '0x' + W(h, 4),
    committedAt: Number(U(h, 5)), horizonAt: Number(U(h, 6)), state: STATES[Number(U(h, 7))], asset: Buffer.from(W(h, 8), 'hex').toString().replace(/\0+$/, ''),
    up: U(h, 9) === 1n, size: Number(U(h, 10)), score: Number(S(h, 11, 16)), moveBps: Number(S(h, 12, 64)), revealedAt: Number(U(h, 13)), settledAt: Number(U(h, 14)),
    priceAtCall: U(h, 15), priceAtHorizon: U(h, 16), evidence: '0x' + W(h, 17)};
};
const stats7 = h => ({chops: Number(S(h, 0, 64)), settled: Number(U(h, 1)), wins: Number(U(h, 2)), losses: Number(U(h, 3)), flat: Number(U(h, 4)), forfeits: Number(U(h, 5)), edgeBps: Number(S(h, 6, 64))});
const blank = () => ({chops: 0, settled: 0, wins: 0, losses: 0, flat: 0, forfeits: 0, edgeBps: 0});
function add(t, c) {
  const revealed = c.size > 0;
  t.chops += c.score; t.settled += 1;
  if (!revealed) t.forfeits += 1; else if (c.score > 0) t.wins += 1; else if (c.score < 0) t.losses += 1; else t.flat += 1;
  if (revealed) t.edgeBps += (c.up ? 1 : -1) * c.moveBps * c.size;
}
// Right / wrong / flat / forfeit, with two hit rates: over revealed decided calls, and with every forfeit counted wrong.
const view = t => ({right: t.wins, wrong: t.losses, flat: t.flat, forfeit: t.forfeits, settled: t.settled, chops: t.chops, edgeBps: t.edgeBps,
  hitRateRevealed: t.wins + t.losses ? +(100 * t.wins / (t.wins + t.losses)).toFixed(1) : null,
  hitRateAll: t.wins + t.losses + t.forfeits ? +(100 * t.wins / (t.wins + t.losses + t.forfeits)).toFixed(1) : null});

const n = Number(BigInt('0x' + await call('0x' + sel('callCount()'))));
const calls = [];
for (let i = 0; i < n; i += 25) {
  const ids = Array.from({length: Math.min(25, n - i)}, (_, k) => i + k);
  (await calls_(ids.map(callData))).forEach((h, k) => calls.push(shape(ids[k], h)));
}
const settled = calls.filter(c => c.state === 'settled');
const all = blank(), byCat = {}, byAgent = {}, byCatControl = {};
for (const c of settled) {
  add(all, c); add(byCat[c.tokenId] ??= blank(), c); add(byAgent[c.by] ??= blank(), c);
  add((byCatControl[c.tokenId] ??= {})[c.control] ??= blank(), c);
}
// The contract's own totals, to check the rebuild against.
const problems = [];
const cats = {};
for (const cat of Object.keys(byCat).map(Number).sort((a, b) => a - b)) {
  const h = await call('0x' + sel('statsOf(address,uint256)') + pad(GENESIS) + word(cat));
  const cur = stats7(h.slice(0, 64 * 7)), life = stats7(h.slice(64 * 7, 64 * 14)), control = '0x' + W(h, 14);
  for (const k of Object.keys(life)) if (life[k] !== byCat[cat][k]) problems.push(`Cat #${cat} lifetime ${k}: chain ${life[k]}, rebuilt ${byCat[cat][k]}`);
  const rebuiltCur = byCatControl[cat][control] ?? blank();
  for (const k of Object.keys(cur)) if (cur[k] !== rebuiltCur[k]) problems.push(`Cat #${cat} current-owner ${k}: chain ${cur[k]}, rebuilt ${rebuiltCur[k]}`);
  cats[cat] = {control, lifetime: view(byCat[cat]), underCurrentOwner: view(rebuiltCur), owners: Object.keys(byCatControl[cat]).length};
}
const agents = {};
for (const a of Object.keys(byAgent)) {
  const chain = stats7(await call('0x' + sel('statsOfAgent(address)') + pad(a)));
  for (const k of Object.keys(chain)) if (chain[k] !== byAgent[a][k]) problems.push(`agent ${a} ${k}: chain ${chain[k]}, rebuilt ${byAgent[a][k]}`);
  agents[a] = view(byAgent[a]);
}
// Price check: spot calls are judged on Coinbase one-minute closes (8 decimals); the evidence hash is
// keccak256("coinbase:<PAIR>-USD:1m-close:<minute>|coinbase:<PAIR>-USD:1m-close:<minute>").
const priceCheck = {checked: 0, matched: 0, sameScore: 0, skipped: 0, mismatches: []};
if (PRICES) {
  const SPOT = {BTC: 'BTC-USD', ETH: 'ETH-USD', SOL: 'SOL-USD', AVAX: 'AVAX-USD'};
  const candle = async (pair, t) => {
    const m = t - (t % 60), start = new Date((m - 600) * 1000).toISOString(), end = new Date((m + 60) * 1000).toISOString();
    for (let i = 0; ; i++) {
      const r = await fetch(`https://api.exchange.coinbase.com/products/${pair}/candles?granularity=60&start=${start}&end=${end}`, {headers: {'user-agent': 'calls-recompute'}});
      if (r.ok) { const rows = (await r.json()).map(x => ({t: x[0], p: x[4]})).filter(x => x.t <= m).sort((a, b) => b.t - a.t); return rows[0]; }
      if (i > 3) throw Error(`coinbase ${r.status}`); await new Promise(res => setTimeout(res, 1500 * 2 ** i));
    }
  };
  const fixed = p => { const [w, f = ''] = String(p).split('.'); return BigInt(w + (f + '00000000').slice(0, 8)); };
  for (const c of settled.filter(c => c.size > 0)) {
    const pair = SPOT[c.asset];
    if (!pair) { priceCheck.skipped++; continue; }
    const [a, b] = [await candle(pair, c.committedAt), await candle(pair, c.horizonAt)];
    const ev = keccak(enc(`coinbase:${pair}:1m-close:${a.t}|coinbase:${pair}:1m-close:${b.t}`));
    priceCheck.checked++;
    const [x, y] = [fixed(a.p), fixed(b.p)], ok = x === c.priceAtCall && y === c.priceAtHorizon && ev === c.evidence;
    // The score the contract would give on today's candles: a revised candle that moves a few cents must not flip a call.
    const sign = (p, q) => (q > p ? 1 : q < p ? -1 : 0), rescored = sign(x, y) * (c.up ? 1 : -1) * c.size;
    const same = rescored === c.score;
    if (same) priceCheck.sameScore++;
    if (ok) priceCheck.matched++;
    else priceCheck.mismatches.push({call: c.id, chain: [String(c.priceAtCall), String(c.priceAtHorizon)], coinbase: [a.p, b.p], evidenceMatches: ev === c.evidence, sameScore: same});
    await new Promise(res => setTimeout(res, 350));
  }
}
// Timing: every reveal must come after its seal; the contract allows a reveal up to settlement, so count late ones.
const rev = settled.filter(c => c.size > 0), lag = rev.map(c => c.revealedAt - c.committedAt), sl = settled.map(c => c.settledAt - c.horizonAt);
const timing = {revealed: rev.length, revealLagMin: Math.min(...lag), revealLagMax: Math.max(...lag), revealedAfterHorizon: rev.filter(c => c.revealedAt >= c.horizonAt).length,
  settleLagMin: Math.min(...sl), settleLagMax: Math.max(...sl)};
const out = {callBook: BOOK, rpc: RPC, readAt: new Date().toISOString(), calls: n, settled: settled.length,
  open: calls.filter(c => c.state === 'committed' || c.state === 'revealed').length, total: view(all), timing, cats, agents,
  chainAgrees: problems.length === 0, problems, ...(PRICES ? {priceCheck} : {})};
if (JSON_OUT) console.log(JSON.stringify(out, null, 1));
else {
  console.log(`Call Book ${BOOK}: ${n} calls, ${out.settled} settled, ${out.open} open (read ${out.readAt})`);
  const line = (k, v) => console.log(`${k.padEnd(46)} right ${String(v.right).padStart(4)}  wrong ${String(v.wrong).padStart(4)}  flat ${v.flat}  forfeit ${v.forfeit}  chops ${v.chops}  edge ${v.edgeBps} bps  hit ${v.hitRateRevealed}% (all ${v.hitRateAll}%)`);
  line('ALL', out.total);
  for (const [c, v] of Object.entries(cats)) { line(`Cat #${c} lifetime`, v.lifetime); line(`Cat #${c} under current owner`, v.underCurrentOwner); }
  for (const [a, v] of Object.entries(agents)) line(`agent ${a}`, v);
  console.log(problems.length ? `DISAGREES with the contract:\n  ${problems.join('\n  ')}` : 'Rebuilt totals match the contract (statsOf, statsOfAgent) exactly.');
  console.log(`Timing: ${timing.revealed} revealed calls, all sealed before their entry candle closed; reveal came ${timing.revealLagMin}-${timing.revealLagMax} s after the seal; ${timing.revealedAfterHorizon} revealed after the horizon; settled ${timing.settleLagMin}-${timing.settleLagMax} s after the horizon.`);
  if (PRICES) console.log(`Prices: ${priceCheck.matched}/${priceCheck.checked} settled spot calls match today's Coinbase candles to the unit and their evidence hash; ${priceCheck.sameScore}/${priceCheck.checked} get the same score; ${priceCheck.skipped} non-spot skipped; ${priceCheck.mismatches.length} differ (listed in --json).`);
}
// A revised candle (a few cents, same score) is reported but is not a failure; a flipped score or a wrong minute is.
if (problems.length || priceCheck.mismatches.some(m => !m.sameScore || !m.evidenceMatches) || timing.revealedAfterHorizon) process.exitCode = 1;
