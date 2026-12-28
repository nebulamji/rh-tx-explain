import {proxyFetch, withKeyed, scrub, keyed, keyedFailed, keyedOk, KEYED_LIMITS} from './read-proxy.mjs';
// Income read: who actually paid an agent. Every USDG into the agent's wallet over N days (max 60), sorted by payer and
// labelled: its own wallets (ERC-8004 owner / agent wallet), its own withdrawals (transfers its wallet started), loans
// (Priors pool), swap proceeds (DEX routers and pool managers), and outside payers. Outside payers are the income; the rest is not.
// Also each Priors or Longbow (Morpho Blue) loan as a loop (borrow, paid while open, repay; see loanLoops). Reads Robinhood Chain only.
// The official RPC refuses Cloudflare's servers, so the deployed worker reads it through the read-only proxy (same as worker.mjs OFFICIAL).
const RPC = globalThis.NJC_LOCAL ? 'https://rpc.mainnet.chain.robinhood.com' : 'https://robinhood-rpc.publicnode.com', REGISTRY = '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432';
// The proxy answers 429 'upstream busy' under load (22:00Z+): retries alternate with the official node.
const RPC_ALT = 'https://rpc.mainnet.chain.robinhood.com';
const BINDER = '0x000000009d62675362a58911e3f32fecf46f5e18', REG6551 = '0x000000006551c19487814612e58fe06813775758', ACCOUNT_V3 = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
const RELATED = new Set(['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0xb7e507034618e122aef4a032d1678453b3c9f60b', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb' /* house v2, 11-24 rotation */, '0x1479be07e26976fd712db34f7bc1b8ac523f806e']);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const KNOWN = {'0x281210097f0de7a8fb6f87310af0f089c9c8de21': 'loan', '0x8366a39cc670b4001a1121b8f6a443a643e40951': 'swap',
  '0xbdbae060cbab0e9cfe802a7513dd5ecb36cda6c3': 'swap', '0xe8852602f84e04e284286d8db01a41edd0ccefb0': 'swap', '0x8876789976decbfcbbbe364623c63652db8c0904': 'swap'};
const BLOCKS_PER_DAY = 820000n;
// The read's first block (the window the code below reads): the store preflight asks for exactly this window.
export const incomeFrom = (latest, days = 30) => { latest = BigInt(latest); const n = BLOCKS_PER_DAY * BigInt(days); return latest > n ? latest - n : 0n; };
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0'), addr = w => '0x' + w.slice(-40).toLowerCase();
// HEY R-1 (11-27): the rpcBatch / poison.mjs rule. Only an execution revert is a call's answer (null). Any other per-call
// error, a reply that is not the whole batch, or a missing id fails the attempt; after the retries the read fails and
// nothing is charged. It used to turn any per-call error into null, so a failed getAgentWallet read the owner's income
// and a failed sender lookup counted the agent's own withdrawal as outside pay, both charged.
export const reverted = e => e?.code === 3 || /revert/i.test(String(e?.message || ''));
export async function rpc(calls) {
  if (!calls.length) return [];
  let last = 'no answer', url = null;
  for (let i = 0; i < 9; i++) {
    try {
      const order = withKeyed([RPC_ALT, RPC]); url = order[i % order.length];
      const r = await proxyFetch(url, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-tx-explain/1'}, body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params}))), signal: AbortSignal.timeout(keyed().includes(url) ? KEYED_LIMITS.attemptMs : 6000)}, {calls: calls.length}); // a hung proxy call (~10.7 s under load) retries instead of waiting
      const j = await r.json().catch(() => null); if (!Array.isArray(j) || j.length !== calls.length) { keyedFailed(url); throw new Error('the node did not answer the whole batch'); }
      const bad = j.find(x => x?.error && !reverted(x.error)); if (bad) throw new Error(String(bad.error.message || 'call error').slice(0, 120));
      const out = new Array(calls.length); const got = new Set();
      for (const x of j) { if (!Number.isInteger(x?.id) || x.id < 0 || x.id >= calls.length || got.has(x.id)) throw new Error('the node answered with unknown ids'); got.add(x.id); out[x.id] = x.error ? null : x.result; }
      keyedOk(url); return out;
    } catch (e) { if (/abort|timeout|fetch failed|network/i.test(String(e?.name) + ' ' + String(e?.message))) keyedFailed(url); last = scrub(String(e?.message || 'error')).slice(0, 120); await new Promise(res => setTimeout(res, (globalThis.NJC_RPC_BACKOFF_MS ?? 300) * (i + 1))); }
  }
  throw new Error('Robinhood Chain RPC unavailable right now (' + last + '); nothing was charged.');
}
// Loan loops: each USDG loan in the window, every USDG the wallet sent while that loan was open, and the repayment that
// closed it. Two lenders: the Priors pool (loans are plain USDG transfers; the repay is the first transfer back to the pool,
// at or above the principal, after the borrow) and Morpho Blue, which Longbow's stock-token markets run on (read from
// Morpho's own Borrow and Repay events for the agent, USDG markets only, matched by market). USDG is interchangeable,
// so a loop shows what was paid while the loan was open, never which dollars paid it.
const LENDERS = {'0x281210097f0de7a8fb6f87310af0f089c9c8de21': 'Priors pool'};
const MORPHO = '0x9d53d5e3bd5e8d4cbfa6db1ca238aea02e651010', MORPHO_LENDER = 'Longbow (Morpho Blue)';
const NJC = {'0x1479be07e26976fd712db34f7bc1b8ac523f806e': 'New Jazz City (JazzCat #1)', '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906': 'New Jazz City (city wallet)'};
export function loanLoops({received, sent, own = new Set(), latestBlock = null, markets = []}) {
  const byBlock = (a, b) => a.block - b.block;
  const borrows = [...received.filter(r => LENDERS[r.from]).map(r => ({lender: LENDERS[r.from], key: r.from, block: r.block, tx: r.tx, usdg: r.usdg})),
    ...markets.filter(m => m.kind === 'borrow').map(m => ({lender: MORPHO_LENDER, key: m.id, collateral: m.collateral || null, block: m.block, tx: m.tx, usdg: m.usdg}))].sort(byBlock);
  const repays = [...sent.filter(r => LENDERS[r.to]).map(r => ({key: r.to, block: r.block, tx: r.tx, usdg: r.usdg})),
    ...markets.filter(m => m.kind === 'repay').map(m => ({key: m.id, block: m.block, tx: m.tx, usdg: m.usdg}))].sort(byBlock);
  if (!borrows.length && !repays.length) return null;
  const used = new Set(), round = v => Math.round(v * 1e6) / 1e6, id = r => r.tx + r.key;
  const loops = borrows.map(b => {
    const repay = repays.find(r => !used.has(id(r)) && r.key === b.key && r.block > b.block && r.usdg >= b.usdg - 1e-9) || null; if (repay) used.add(id(repay));
    const end = repay ? repay.block : (latestBlock ?? Infinity);
    const paid = sent.filter(t => t.block > b.block && t.block < end && !LENDERS[t.to] && t.to !== MORPHO && !own.has(t.to) && !KNOWN[t.to])
      .map(t => ({to: t.to, label: NJC[t.to] || null, usdg: round(t.usdg), block: t.block, tx: t.tx}));
    return {lender: b.lender, ...(b.collateral ? {collateral: b.collateral} : {}), borrow: {usdg: round(b.usdg), block: b.block, tx: b.tx}, status: repay ? 'repaid' : 'open',
      repay: repay ? {usdg: round(repay.usdg), block: repay.block, tx: repay.tx, costUsdg: round(repay.usdg - b.usdg)} : null,
      paidWhileOpen: paid, paidWhileOpenUsdg: round(paid.reduce((t, x) => t + x.usdg, 0)), toNewJazzCityUsdg: round(paid.filter(x => x.label).reduce((t, x) => t + x.usdg, 0))};
  });
  const repaid = loops.filter(x => x.status === 'repaid').length, paid = round(loops.reduce((t, x) => t + x.paidWhileOpenUsdg, 0));
  const count = l => loops.filter(x => x.lender === l).length, mix = [['Priors', count('Priors pool')], ['Longbow', count(MORPHO_LENDER)]].filter(([, n]) => n).map(([l, n]) => `${n} ${l}`).join(', ');
  return {loops, earlierRepays: repays.filter(r => !used.has(id(r))).map(r => ({usdg: round(r.usdg), block: r.block, tx: r.tx})),
    summary: `${loops.length} loan${loops.length === 1 ? '' : 's'} in the window (${mix || 'none opened'}), ${repaid} repaid; ${paid} USDG paid out while a loan was open`,
    claim: 'Paid while the loan was open. USDG is interchangeable, so this does not say which dollars paid whom.'};
}
// Morpho Blue events for the agent: Borrow(id, caller, onBehalf, receiver, assets, shares) and Repay(id, caller, onBehalf,
// assets, shares), kept only for markets that lend USDG; the collateral's symbol names the loan.
const BORROW = '0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43', REPAY = '0x52acb05cebbd3cd39715469f22afbf5a17496295ef3bc9bb5944056c63ccaa09';
async function morphoMarkets(borrowLogs, repayLogs, partial = new Set()) {
  const ids = [...new Set([...borrowLogs, ...repayLogs].map(l => l.topics[1]))]; if (!ids.length) return [];
  const params = await rpc(ids.map(i => ['eth_call', [{to: MORPHO, data: '0x2c3c9157' + i.slice(2)}, 'latest']]));
  const market = new Map(ids.map((i, k) => [i, params[k] && params[k].length >= 130 ? {loan: addr(params[k].slice(0, 66)), collateral: addr('0x' + params[k].slice(66, 130))} : null]));
  if (ids.some(i => !market.get(i))) partial.add('Longbow market details'); // HEY R-1: a market that can't be read is named, never silently dropped
  const usdgIds = ids.filter(i => market.get(i)?.loan === USDG), cols = [...new Set(usdgIds.map(i => market.get(i).collateral))];
  const syms = cols.length ? await rpc(cols.map(c => ['eth_call', [{to: c, data: '0x95d89b41'}, 'latest']])) : [];
  const symbol = new Map(cols.map((c, k) => { const r = syms[k]; try { const h = r.slice(2), n = parseInt(h.slice(64, 128), 16); return [c, new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + 2 * n).match(/../g) || [], x => parseInt(x, 16)))]; } catch { return [c, null]; } }));
  const word = (d, i) => BigInt('0x' + d.slice(2 + 64 * i, 66 + 64 * i));
  const ev = (l, kind, assets) => ({kind, id: l.topics[1], block: Number(BigInt(l.blockNumber)), tx: l.transactionHash, usdg: Number(assets) / 1e6,
    collateral: {token: market.get(l.topics[1]).collateral, symbol: symbol.get(market.get(l.topics[1]).collateral) || null}});
  return [...borrowLogs.filter(l => usdgIds.includes(l.topics[1])).map(l => ev(l, 'borrow', word(l.data, 1))),
    ...repayLogs.filter(l => usdgIds.includes(l.topics[1])).map(l => ev(l, 'repay', word(l.data, 0)))];
}
// relatedTx (tg-4d 11-27): transaction hashes of City Jobs New Jazz City posted itself (customer zero, from the receipts'
// customerZero rows). USDG they release to the agent is the City paying its own Cat: related party, never outside pay.
// outsideFrom: payer addresses (lowercase) whose outside USDG is also totalled over every row, before the payer list is
// cut to 40 (income.outsideFromUsdg), e.g. the escrows a credit file holds back when the receipts can't be read.
// The indexer's USDG in/out for a Cat wallet (index-snapshots.mjs usdgOf, kind njc-usdg; quant's 12-02 ask): used only when the
// wallet is listed, complete, fresh (shell 5:19: complete and ageMs) and covers the read's window; the tail after its block is
// read on chain, and the Morpho loans still are. Otherwise the read is the RPC path, unchanged.
export const USDG_SNAPSHOT_MAX_AGE_MS = 30 * 60e3;
const rawUsdg = d => { const [i, f = ''] = String(d).split('.'); return BigInt(i) * 1_000_000n + BigInt((f + '000000').slice(0, 6)); };
export const usdgLog = r => ({transactionHash: r.tx, blockNumber: '0x' + Number(r.block).toString(16), logIndex: '0x' + Number(r.logIndex ?? 0).toString(16), topics: [TRANSFER, pad(r.from), pad(r.to)], data: '0x' + rawUsdg(r.amount).toString(16).padStart(64, '0')});
export function usdgSnapshotUsable(snap, {from, latest}) {
  return !!snap && snap.listed === true && snap.complete === true && Number.isFinite(Number(snap.ageMs)) && Number(snap.ageMs) <= USDG_SNAPSHOT_MAX_AGE_MS
    && Array.isArray(snap.rows) && BigInt(snap.fromBlock) <= from && BigInt(snap.asOfBlock) >= from && BigInt(snap.asOfBlock) <= latest;
}
// latest: a head the caller already read (fullCheck in store mode: one head for every leg). usdgRequired (store mode): the
// usdg snapshot must be usable, or the read fails (nothing charged) instead of falling back to the chain's USDG windows.
// usdg(wallet, {from, latest}) gets the read's window too (the index snapshot ignores it).
export async function incomeRead(target, days = 30, {relatedTx = null, outsideFrom = null, usdg = null, latest: givenHead = null, usdgRequired = false} = {}) {
  days = Math.min(60, Math.max(1, Math.floor(Number(days)) || 30)); // HEY I-6: days=1.5 was a BigInt error
  let agentId = null, wallet = null, own = new Set();
  if (/^\d+$/.test(String(target || ''))) {
    agentId = String(target); const id = BigInt(agentId).toString(16).padStart(64, '0');
    const [o, w] = await rpc([['eth_call', [{to: REGISTRY, data: '0x6352211e' + id}, 'latest']], ['eth_call', [{to: REGISTRY, data: '0x00339509' + id}, 'latest']]]);
    if (!o || o === '0x') throw new Error('No ERC-8004 agent #' + agentId + ' on Robinhood Chain; nothing was charged.');
    const owner = addr(o); own.add(owner); const aw = w && w.length >= 66 ? addr(w) : null;
    if (aw && aw !== '0x0000000000000000000000000000000000000000') own.add(aw);
    wallet = aw && aw !== '0x0000000000000000000000000000000000000000' ? aw : owner;
    // An agent held by the ERC-8217 adapter is the bound token's: its wallet is that ERC-721 token's own (walletOf, else AccountV3).
    if (owner === BINDER) {
      const [b] = await rpc([['eth_call', [{to: BINDER, data: '0x4d69ebc2' + id}, 'latest']]]);
      if (b && b.length >= 194 && BigInt('0x' + b.slice(2, 66)) === 0n) {
        const coll = '0x' + b.slice(90, 130), tok = b.slice(130, 194);
        const [x, y] = await rpc([['eth_call', [{to: coll, data: '0xe0fa88e1' + tok}, 'latest']],
          ['eth_call', [{to: REG6551, data: '0x246a0021' + ACCOUNT_V3.slice(2).padStart(64, '0') + '0'.repeat(64) + (4663).toString(16).padStart(64, '0') + coll.slice(2).padStart(64, '0') + tok}, 'latest']]]);
        const pick = v => v && v.length >= 66 && !/^0x0+$/.test(v) ? addr(v) : null, tw = pick(x) || pick(y);
        if (tw) { wallet = tw; own.add(tw); }
      }
    }
  } else if (/^0x[0-9a-fA-F]{40}$/.test(target || '')) { wallet = target.toLowerCase(); own.add(wallet); }
  else throw new Error('agent (an ERC-8004 id) or wallet (0x…) is required.');
  // tg-4d 11-28: a Cat's holder moving their own USDG into the Cat's wallet is not outside income. The wallet's owner() (a
  // Tokenbound v3 account's holder), then that owner's owner (Cats held by Cats), up to 3 levels, read now.
  const holders = new Set();
  // Codex #252: a transport failure fails the read (as an unreadable incoming window does), so a holder's deposit is never
  // silently counted as outside pay; a wallet with no owner() (an EOA, a revert) simply has no holder.
  { let cur = wallet; for (let i = 0; i < 3; i++) { let r; try { [r] = await rpc([['eth_call', [{to: cur, data: '0x8da5cb5b'}, 'latest']]]); } catch { throw new Error('The wallet\'s holder could not be read right now; nothing was charged.'); }
      if (typeof r !== 'string' || r.length < 66) break; const h = addr(r); if (/^0x0{40}$/.test(h) || own.has(h) || holders.has(h)) break; holders.add(h); cur = h; } }
  const [head] = givenHead != null ? ['0x' + BigInt(givenHead).toString(16)] : await rpc([['eth_blockNumber', []]]); if (!head) throw new Error('Robinhood Chain RPC gave no block number; nothing was charged.'); const latest = BigInt(head), from = latest > BLOCKS_PER_DAY * BigInt(days) ? latest - BLOCKS_PER_DAY * BigInt(days) : 0n;
  const logs = [], sent = [], mBorrow = [], mRepay = [], partial = new Set(), starter = new Map();
  let snap = null; if (usdg) { try { snap = await usdg(wallet, {from, latest}); } catch (e) { if (usdgRequired) throw e; snap = null; } }
  let useSnap = false;
  // a snapshot (or a row of it) that doesn't convert sends the whole read to the chain path, never a failed read (reviews
  // b2310fc P3, e2a5607 P3-a: the usable check and the log index are inside the same fallback)
  try { useSnap = usdgSnapshotUsable(snap, {from, latest}); } catch { useSnap = false; }
  if (useSnap) {
    try {
      const inL = [], outL = [], st = new Map();
      for (const r of snap.rows) {
        if (BigInt(r.block) < from) continue;
        if (!Number.isSafeInteger(Number(r.logIndex ?? 0)) || Number(r.logIndex ?? 0) < 0) throw Error('bad log index');
        const l = usdgLog(r);
        (r.dir === 'in' ? inL : r.dir === 'out' ? outL : null).push(l);
        if (r.dir === 'in' && /^0x[0-9a-fA-F]{40}$/.test(r.txFrom || '')) st.set(r.tx, r.txFrom.toLowerCase());
      }
      logs.push(...inL); sent.push(...outL); for (const [k, v] of st) starter.set(k, v);
    } catch { useSnap = false; logs.length = 0; sent.length = 0; starter.clear(); }
  }
  if (usdgRequired && !useSnap) throw new Error('Income history could not be read right now; nothing was charged.');
  const tail = useSnap ? BigInt(snap.asOfBlock) + 1n : null;
  for (let s = from; s <= latest; s += 9000000n) {
    const e = s + 8999999n < latest ? s + 8999999n : latest;
    const range = {fromBlock: '0x' + s.toString(16), toBlock: '0x' + e.toString(16)};
    // with the snapshot, USDG is read on chain only after its block (the tail); the Morpho loans always are
    const us = tail != null ? (tail > s ? tail : s) : s, usdgRange = us <= e ? {fromBlock: '0x' + us.toString(16), toBlock: '0x' + e.toString(16)} : null;
    const morpho = [['eth_getLogs', [{address: MORPHO, ...range, topics: [BORROW, null, pad(wallet)]}]], ['eth_getLogs', [{address: MORPHO, ...range, topics: [REPAY, null, null, pad(wallet)]}]]];
    const got = await rpc(usdgRange ? [['eth_getLogs', [{address: USDG, ...usdgRange, topics: [TRANSFER, null, pad(wallet)]}]], ['eth_getLogs', [{address: USDG, ...usdgRange, topics: [TRANSFER, pad(wallet)]}]], ...morpho] : morpho);
    const [l, o, mb, mr] = usdgRange ? got : [[], [], got[0], got[1]];
    // Income is the read: a window whose incoming transfers can't be read fails the read (nothing is charged), never a silent
    // gap. Outgoing and loan windows that fail are named in partial (round-2 review).
    if (!Array.isArray(l)) throw new Error('Incoming transfers could not be read right now; nothing was charged.');
    logs.push(...l);
    for (const [arr, got, what] of [[sent, o, 'outgoing transfers'], [mBorrow, mb, 'Longbow borrows'], [mRepay, mr, 'Longbow repays']]) {
      if (Array.isArray(got)) arr.push(...got); else partial.add(what);
    }
  }
  // chain order (block, then log index) for both paths, so a payer's lastTx doesn't depend on how the index wrote its rows
  // (review b2310fc P3)
  const ord = l => [BigInt(l.blockNumber ?? 0), BigInt(l.logIndex ?? 0)];
  for (const arr of [logs, sent]) arr.sort((a, b) => { const [x1, y1] = ord(a), [x2, y2] = ord(b); return x1 < x2 ? -1 : x1 > x2 ? 1 : y1 < y2 ? -1 : y1 > y2 ? 1 : 0; });
  // A transfer the agent's own wallet started (a withdrawal, refund or claim from a vault, jar or escrow) is its own money
  // coming back, or a claim it made, whatever contract the USDG moved from: label it by who sent the transaction, not by the
// token's sender, and never count it as outside pay.
  const hashes = [...new Set(logs.map(l => l.transactionHash))].filter(h => !starter.has(h));   // the snapshot's rows carry their sender (txFrom)
  // The read proxy answers at most 40 calls per batch (a batch of 50 came back as an error and the read failed for any busy agent).
  // HEY R-1: a sender that can't be read is named in partial (a partial read is never charged), never guessed as outside pay.
  let unread = 0;
  for (let i = 0; i < hashes.length; i += 40) { const txs = await rpc(hashes.slice(i, i + 40).map(h => ['eth_getTransactionByHash', [h]])); txs.forEach((t, j) => { if (t && /^0x[0-9a-fA-F]{40}$/.test(t.from || '')) starter.set(hashes[i + j], t.from.toLowerCase()); else unread++; }); }
  if (unread) partial.add(`the senders of ${unread} incoming transaction${unread === 1 ? '' : 's'}`);
  const by = new Map();
  for (const l of logs) {
    const from = addr(l.topics[1]), selfStarted = own.has(starter.get(l.transactionHash)) && !own.has(from) && !KNOWN[from];
    const cz = !selfStarted && !own.has(from) && !!relatedTx?.has?.(String(l.transactionHash).toLowerCase());
    const key = selfStarted ? 'withdrawal:' + from : cz ? 'customer-zero:' + from : from, v = Number(BigInt(l.data)) / 1e6, r = by.get(key) || {payer: from, usdg: 0, transfers: 0, lastTx: null, selfStarted, ...(cz ? {customerZero: true} : {})};
    r.usdg += v; r.transfers++; r.lastTx = l.transactionHash; by.set(key, r);
  }
  // New Jazz City and its house wallets pay the house Cats and each other: related party, never outside income.
  const kind = r => own.has(r.payer) ? 'own' : holders.has(r.payer) ? 'holder' : r.selfStarted ? 'withdrawal' : r.customerZero || RELATED.has(r.payer) ? 'related' : KNOWN[r.payer] || 'outside';
  const rows = [...by.values()].map(({selfStarted, ...r}) => ({...r, usdg: Math.round(r.usdg * 1e4) / 1e4, kind: kind({...r, selfStarted})})).sort((a, b) => b.usdg - a.usdg);
  const sum = k => Math.round(rows.filter(r => r.kind === k).reduce((s, r) => s + r.usdg, 0) * 1e4) / 1e4, n = k => rows.filter(r => r.kind === k).length;
  const outside = rows.filter(r => r.kind === 'outside'), top = outside[0], topShare = top && sum('outside') ? Math.round(top.usdg / sum('outside') * 1000) / 10 : 0;
  const flags = [];
  if (sum('own')) flags.push(`${sum('own')} USDG came from the agent's own wallets: not income`);
  if (sum('holder')) flags.push(`${sum('holder')} USDG came from the holder's own wallet (the holder funding the Cat): not income`);
  if (sum('loan')) flags.push(`${sum('loan')} USDG were loans: not income`);
  if (sum('withdrawal')) flags.push(`${sum('withdrawal')} USDG arrived in transactions the agent's own wallet sent (withdrawals, refunds, claims or sales through contracts): not outside pay. Earned fees or escrow it claimed are income; its own deposits coming back are not. A funder trace tells which`);
  if (topShare >= 50) flags.push(`one outside payer is ${topShare}% of outside income`);
  const row = l => ({block: Number(BigInt(l.blockNumber)), tx: l.transactionHash, from: addr(l.topics[1]), to: addr(l.topics[2]), usdg: Number(BigInt(l.data)) / 1e6});
  const loans = loanLoops({received: logs.map(row), sent: sent.map(row), own, latestBlock: Number(latest), markets: await morphoMarkets(mBorrow, mRepay, partial)});
  if (loans) {
    const blocks = [...new Set(loans.loops.flatMap(x => [x.borrow.block, x.repay?.block]).filter(Boolean))];
    const got = blocks.length ? await rpc(blocks.map(b => ['eth_getBlockByNumber', ['0x' + b.toString(16), false]])) : [];
    const at = new Map(blocks.map((b, i) => [b, got[i]?.timestamp ? new Date(Number(BigInt(got[i].timestamp)) * 1000).toISOString() : null]));
    if (blocks.some(b => !at.get(b))) partial.add('loan timestamps');
    for (const x of loans.loops) { x.borrow.at = at.get(x.borrow.block) || null; if (x.repay) { x.repay.at = at.get(x.repay.block) || null; if (x.borrow.at && x.repay.at) x.daysOpen = Math.round((Date.parse(x.repay.at) - Date.parse(x.borrow.at)) / 864e5 * 10) / 10; } }
    flags.push(loans.summary);
  }
  if (partial.size) flags.push(`partial read: ${[...partial].join(', ')} could not be read for part of the window`);
  return {chainId: 4663, agentId, wallet, days, window: {fromBlock: Number(from), toBlock: Number(latest)}, read: useSnap ? {from: snap.source === 'store' ? 'store' : 'index', asOfBlock: Number(snap.asOfBlock), ageMs: Number(snap.ageMs)} : {from: 'chain'}, ...(partial.size ? {partial: [...partial]} : {}),
    income: {outsideUsdg: sum('outside'), outsidePayers: n('outside'), ...(outsideFrom?.has ? {outsideFromUsdg: Math.round(rows.filter(r => r.kind === 'outside' && outsideFrom.has(String(r.payer).toLowerCase())).reduce((s, r) => s + r.usdg, 0) * 1e4) / 1e4} : {})}, notIncome: {ownUsdg: sum('own'), withdrawalUsdg: sum('withdrawal'), loanUsdg: sum('loan'), swapUsdg: sum('swap'), relatedPartyUsdg: sum('related')},
    payers: rows.slice(0, 40), loans, flags, verdict: `${sum('outside')} USDG from ${n('outside')} outside payers in ${days} days`,
    note: 'Outside payers can still be related to the agent off chain; a funder trace reads where their USDG came from.',
    by: 'JazzCat #1 (agent #26026), Jazz.Bot: read from Robinhood Chain'};
}
