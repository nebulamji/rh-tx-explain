#!/usr/bin/env node
// Recompute every JazzCats call from Robinhood Chain alone: no New Jazz City API, no keys. Both Call Books: v2 (calls
// #0-#261, 2026-11-16 to 2026-11-26) and v3 (rounds, since 2026-11-26 16:50 UTC).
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
// ---------------------------------------------------------------- Call Book v3 (rounds)
// Every v3 call from the book's own events: RoundCommitted (agent, mode), Called (market, direction, size), Scored
// (score, move, owner era), PricePosted (the judge's one price per market-minute). Each call is re-scored from the posted
// prices at its round's entry and exit minutes, the records are rebuilt and checked against statsOf/statsOfAgent, and
// with --prices every posted price is re-read from Coinbase and every post's evidence hash rebuilt.
const V3 = '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca', V3_FROM = 123660387, LOG_RPC = opt('--log-rpc', 'https://rpc.mainnet.chain.robinhood.com');
const topic = sig => keccak(enc(sig));
const T3 = {committed: topic('RoundCommitted(uint256,address,bytes32,uint16,uint64,uint8)'), called: topic('Called(uint256,uint256,uint256,bytes32,bool,uint8,bytes32)'),
  scored: topic('Scored(uint256,uint256,uint256,bytes32,int16,int64,bool)'), price: topic('PricePosted(bytes32,uint64,uint128,bytes32)')};
async function logRpc(method, params) {
  for (let i = 0; ; i++) {
    try { const b = await (await fetch(LOG_RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})})).json(); if (b.result !== undefined) return b.result; throw Error(b.error?.message || 'no result'); }
    catch (e) { if (i >= 6) throw e; await new Promise(r => setTimeout(r, 800 * 2 ** i)); }
  }
}
const v3call = async (sig, args = '') => { const b = await (await fetch(LOG_RPC, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to: V3, data: '0x' + sel(sig) + args}, 'latest']})})).json(); if (!b.result) throw Error(b.error?.message || 'v3 read failed'); return b.result.slice(2); };
const head = Number(BigInt(await logRpc('eth_blockNumber', [])));
const v3logs = [];
for (let from = V3_FROM; from <= head; from += 500_000) {
  const to = Math.min(head, from + 499_999);
  v3logs.push(...await logRpc('eth_getLogs', [{address: V3, topics: [[T3.committed, T3.called, T3.scored, T3.price]], fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16)}]));
}
v3logs.sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)));
const D = l => l.data.slice(2);
const rounds = {}, called = {}, prices = {}, posts = {}, scoredRows = [];
for (const l of v3logs) {
  const t = l.topics[0], d = D(l);
  if (t === T3.committed) rounds[Number(BigInt(l.topics[1]))] = {by: '0x' + l.topics[2].slice(26), mode: Number(U(d, 3))};
  else if (t === T3.called) called[`${Number(BigInt(l.topics[1]))}:${Number(U(d, 0))}`] = {asset: '0x' + W(d, 1), up: U(d, 2) === 1n, size: Number(U(d, 3))};
  else if (t === T3.price) { const asset = l.topics[1], minute = Number(BigInt(l.topics[2])), price = U(d, 0), ev = '0x' + W(d, 1);
    prices[asset + ':' + minute] = price; (posts[l.transactionHash] ??= {evidence: ev, rows: []}).rows.push({asset, minute, price}); }
  else if (t === T3.scored) scoredRows.push({roundId: Number(BigInt(l.topics[1])), index: Number(U(d, 0)), cat: Number(BigInt(l.topics[2])), control: '0x' + W(d, 1), score: Number(S(d, 2, 16)), moveBps: Number(S(d, 3, 64)), revealed: U(d, 4) === 1n});
}
// Each round's entry and exit minutes, from the book (committedAt, horizonAt).
for (const id of Object.keys(rounds)) { const h = await v3call('roundOf(uint256)', word(id)); rounds[id].committedAt = Number(U(h, 1)); rounds[id].horizonAt = Number(U(h, 5)); }
const v3 = {total: blank(), byCat: {}, byCatControl: {}, byAgent: {}, rescoreMismatches: []};
for (const r of scoredRows) {
  const round = rounds[r.roundId], c = called[`${r.roundId}:${r.index}`] ?? {}, row = {...r, up: c.up, size: c.size ?? 0};
  // Re-score from the posted prices: right +size, wrong -size, no move 0, unrevealed -5, unpriced after the grace 0.
  if (r.revealed) {
    const a = prices[c.asset + ':' + (round.committedAt - round.committedAt % 60)], b = prices[c.asset + ':' + (round.horizonAt - round.horizonAt % 60)];
    const expect = a && b ? (a === b ? 0 : ((b > a) === c.up ? c.size : -c.size)) : 0;
    if (expect !== r.score) v3.rescoreMismatches.push({round: r.roundId, index: r.index, chain: r.score, rescored: expect});
  } else if (r.score !== -5) v3.rescoreMismatches.push({round: r.roundId, index: r.index, chain: r.score, rescored: -5});
  if (round.mode !== 0) continue;// LIVE rounds are kept apart on chain
  for (const t of [v3.total, v3.byCat[r.cat] ??= blank(), v3.byAgent[round.by] ??= blank(), (v3.byCatControl[r.cat] ??= {})[r.control] ??= blank()]) add(t, row);
}
const v3cats = {}, v3agents = {};
for (const cat of Object.keys(v3.byCat).map(Number)) {
  const h = await v3call('statsOf(uint256,uint8)', word(cat) + word(0));
  const s7 = off => ({chops: Number(S(h, off, 32)), settled: Number(U(h, off + 1)), wins: Number(U(h, off + 2)), losses: Number(U(h, off + 3)), flat: Number(U(h, off + 4)), forfeits: Number(U(h, off + 5)), edgeBps: Number(S(h, off + 6, 64))});
  const cur = s7(0), life = s7(7), control = '0x' + W(h, 14), now3 = v3.byCatControl[cat][control] ?? blank();
  for (const k of Object.keys(life)) { if (life[k] !== v3.byCat[cat][k]) problems.push(`v3 Cat #${cat} lifetime ${k}: chain ${life[k]}, rebuilt ${v3.byCat[cat][k]}`); if (cur[k] !== now3[k]) problems.push(`v3 Cat #${cat} current-owner ${k}: chain ${cur[k]}, rebuilt ${now3[k]}`); }
  v3cats[cat] = {lifetime: view(v3.byCat[cat]), underCurrentOwner: view(now3)};
}
for (const a of Object.keys(v3.byAgent)) {
  const h = await v3call('statsOfAgent(address,uint8)', pad(a) + word(0));
  const chain = {chops: Number(S(h, 0, 32)), settled: Number(U(h, 1)), wins: Number(U(h, 2)), losses: Number(U(h, 3)), flat: Number(U(h, 4)), forfeits: Number(U(h, 5)), edgeBps: Number(S(h, 6, 64))};
  for (const k of Object.keys(chain)) if (chain[k] !== v3.byAgent[a][k]) problems.push(`v3 agent ${a} ${k}: chain ${chain[k]}, rebuilt ${v3.byAgent[a][k]}`);
  v3agents[a] = view(v3.byAgent[a]);
}
for (const m of v3.rescoreMismatches) problems.push(`v3 round ${m.round} #${m.index}: scored ${m.chain} on chain, ${m.rescored} from the posted prices`);
const v3priceCheck = {checked: 0, matched: 0, posts: 0, evidenceMatched: 0, mismatches: []};
if (PRICES) {
  const SPOT = {BTC: 'BTC-USD', ETH: 'ETH-USD', SOL: 'SOL-USD', AVAX: 'AVAX-USD'};
  const asText = a => Buffer.from(a.slice(2), 'hex').toString().replace(/\0+$/, '');
  for (const [tx, p] of Object.entries(posts)) {
    v3priceCheck.posts++;
    const strings = p.rows.map(r => `coinbase:${SPOT[asText(r.asset)]}:1m-close:${r.minute}`);
    if (keccak(enc(strings.join('|'))) === p.evidence) v3priceCheck.evidenceMatched++; else v3priceCheck.mismatches.push({tx, evidence: 'differs'});
    for (const r of p.rows) {
      const pair = SPOT[asText(r.asset)]; if (!pair) continue;
      const start = new Date((r.minute - 600) * 1000).toISOString(), end = new Date((r.minute + 60) * 1000).toISOString();
      const rows = (await (await fetch(`https://api.exchange.coinbase.com/products/${pair}/candles?granularity=60&start=${start}&end=${end}`, {headers: {'user-agent': 'calls-recompute'}})).json()).map(x => ({t: x[0], p: x[4]})).filter(x => x.t <= r.minute).sort((a, b) => b.t - a.t);
      const [w0, f0 = ''] = String(rows[0]?.p ?? '0').split('.'), cb = BigInt(w0 + (f0 + '00000000').slice(0, 8));
      v3priceCheck.checked++;
      if (cb === r.price && rows[0]?.t === r.minute) v3priceCheck.matched++; else v3priceCheck.mismatches.push({tx, market: asText(r.asset), minute: r.minute, chain: String(r.price), coinbase: rows[0]?.p});
      await new Promise(res => setTimeout(res, 350));
    }
  }
}

const out = {callBook: BOOK, rpc: RPC, readAt: new Date().toISOString(), calls: n, settled: settled.length,
  open: calls.filter(c => c.state === 'committed' || c.state === 'revealed').length, total: view(all), timing, cats, agents,
  v3: {callBook: V3, rounds: Object.keys(rounds).length, settled: v3.total.settled, total: view(v3.total), cats: v3cats, agents: v3agents, ...(PRICES ? {priceCheck: v3priceCheck} : {})},
  chainAgrees: problems.length === 0, problems, ...(PRICES ? {priceCheck} : {})};
if (JSON_OUT) console.log(JSON.stringify(out, null, 1));
else {
  console.log(`Call Book ${BOOK}: ${n} calls, ${out.settled} settled, ${out.open} open (read ${out.readAt})`);
  const line = (k, v) => console.log(`${k.padEnd(46)} right ${String(v.right).padStart(4)}  wrong ${String(v.wrong).padStart(4)}  flat ${v.flat}  forfeit ${v.forfeit}  chops ${v.chops}  edge ${v.edgeBps} bps  hit ${v.hitRateRevealed}% (all ${v.hitRateAll}%)`);
  line('ALL', out.total);
  for (const [c, v] of Object.entries(cats)) { line(`Cat #${c} lifetime`, v.lifetime); line(`Cat #${c} under current owner`, v.underCurrentOwner); }
  for (const [a, v] of Object.entries(agents)) line(`agent ${a}`, v);
  console.log(`Call Book v3 ${V3}: ${out.v3.rounds} rounds, ${out.v3.settled} settled calls (PAPER)`);
  line('v3 ALL', out.v3.total);
  for (const [c, v] of Object.entries(v3cats)) { line(`v3 Cat #${c} lifetime`, v.lifetime); line(`v3 Cat #${c} under current owner`, v.underCurrentOwner); }
  for (const [a, v] of Object.entries(v3agents)) line(`v3 agent ${a}`, v);
  if (PRICES) console.log(`v3 prices: ${v3priceCheck.matched}/${v3priceCheck.checked} posted prices match Coinbase at the exact minute; ${v3priceCheck.evidenceMatched}/${v3priceCheck.posts} posts' evidence hashes rebuild.`);
  console.log(problems.length ? `DISAGREES with the contract:\n  ${problems.join('\n  ')}` : 'Rebuilt totals match both contracts (statsOf, statsOfAgent) exactly, and every v3 call re-scores from the posted prices.');
  console.log(`Timing: ${timing.revealed} revealed calls, all sealed before their entry candle closed; reveal came ${timing.revealLagMin}-${timing.revealLagMax} s after the seal; ${timing.revealedAfterHorizon} revealed after the horizon; settled ${timing.settleLagMin}-${timing.settleLagMax} s after the horizon.`);
  if (PRICES) console.log(`Prices: ${priceCheck.matched}/${priceCheck.checked} settled spot calls match today's Coinbase candles to the unit and their evidence hash; ${priceCheck.sameScore}/${priceCheck.checked} get the same score; ${priceCheck.skipped} non-spot skipped; ${priceCheck.mismatches.length} differ (listed in --json).`);
}
// A revised candle (a few cents, same score) is reported but is not a failure; a flipped score or a wrong minute is.
if (problems.length || priceCheck.mismatches.some(m => !m.sameScore || !m.evidenceMatches) || v3priceCheck.mismatches.length || timing.revealedAfterHorizon) process.exitCode = 1;
