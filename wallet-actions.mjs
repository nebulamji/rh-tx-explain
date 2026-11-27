// What a JazzCat did from its own ERC-6551 wallet (M1 with qHooks, 11-27): trades through qHooks, approvals and payments.
// The house records each transaction hash (njc_cat_actions in QDB); every read re-verifies each one on Robinhood Chain from
// its receipt and shows only what the chain says: the qHooks Swap and Referral events naming this wallet as trader, an
// Approval this wallet gave, a token Transfer this wallet sent. A hash that does not verify is shown as unverified.
export const ACTIONS_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_actions (tx TEXT PRIMARY KEY, cat INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT, at INTEGER NOT NULL)';
export const QHOOKS_ROUTER = '0x352a4a1d927ed21bddf5e22b1eed728714438bcd';
export const TOPICS = {
  swap: '0x245fac6408e23570093e5026dd349414cea3ea645cc618c1d7c70d234be90c21', referral: '0xae582a2741eed619b85ec546f81095661588f3106b666990c55e7e574bfb662e',
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'};
export const TOKENS = {'0x0000000000000000000000000000000000000000': {symbol: 'ETH', decimals: 18}, '0x5fc5360d0400a0fd4f2af552add042d716f1d168': {symbol: 'USDG', decimals: 6},
  '0x1f243c6638a6becd787f326b240227687a3835bc': {symbol: '$JAZZ', decimals: 18}};
export const LABELS = {[QHOOKS_ROUTER]: 'qHooks fee router', '0xaf48a5ab32ef96ee7a72ed6ed4534be1bc928c73': 'qHooks (the payTo in qHooks\' published skill file)',
  '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906': 'New Jazz City (City wallet)'};
const addr = w => '0x' + String(w).slice(-40).toLowerCase(), words = d => (String(d).slice(2).match(/.{64}/g) || []).map(x => BigInt('0x' + x));
const amt = (raw, token) => { const t = TOKENS[token] || {symbol: token, decimals: 18}; const s = raw.toString().padStart(t.decimals + 1, '0');
  return {raw: raw.toString(), amount: (s.slice(0, -t.decimals) + '.' + s.slice(-t.decimals)).replace(/\.?0+$/, ''), symbol: t.symbol}; };
// One receipt -> the facts it proves about `wallet`. Swap(trader, tokenIn, tokenOut; amountIn, amountOut, _, routerFee in ETH).
export function decodeAction(wallet, rc, {swapTopic = TOPICS.swap} = {}) {
  const w = String(wallet).toLowerCase(), out = {trades: [], referrals: [], approvals: [], payments: []};
  if (!rc || rc.status !== '0x1') return out;
  for (const l of rc.logs || []) {
    const a = String(l.address).toLowerCase(), t = (l.topics || []).map(x => String(x).toLowerCase());
    if (a === QHOOKS_ROUTER && t[0] === swapTopic && addr(t[1]) === w) { const [i, o, , fee] = words(l.data), tin = addr(t[2]), tout = addr(t[3]);
      out.trades.push({via: 'qHooks', router: QHOOKS_ROUTER, sold: amt(i, tin), bought: amt(o, tout), routerFee: amt(fee ?? 0n, '0x0000000000000000000000000000000000000000')}); }
    else if (a === QHOOKS_ROUTER && t[0] === TOPICS.referral && addr(t[2]) === w) { const [cur, v] = words(l.data), c = addr('0x' + cur.toString(16).padStart(40, '0'));
      out.referrals.push({referrer: addr(t[1]), referrerIs: LABELS[addr(t[1])] || null, credit: amt(v, c)}); }
    else if (t[0] === TOPICS.approval && addr(t[1]) === w) out.approvals.push({token: a, spender: addr(t[2]), spenderIs: LABELS[addr(t[2])] || null, ...amt(words(l.data)[0] ?? 0n, a)});
    else if (t[0] === TOPICS.transfer && t.length === 3 && addr(t[1]) === w) out.payments.push({token: a, to: addr(t[2]), toIs: LABELS[addr(t[2])] || null, ...amt(words(l.data)[0] ?? 0n, a)});
  }
  // a swap's own token legs (the wallet paying the router inside the trade) are the trade, not a separate payment
  if (out.trades.length) out.payments = out.payments.filter(x => x.to !== QHOOKS_ROUTER);
  return out;
}
// Customer zero (11-27): a trade a Cat makes through the MCP (cat_trade, qhooks_trade, buy_jazz) lands on its record by
// itself. qHooks' router emits Swap(trader, …) with the trader indexed, and a Cat's trade is sent through its own wallet,
// so every qHooks trade from the wallet since M1 is found on chain and listed beside the house-recorded hashes; each one is
// re-verified from its receipt like any other row. If the log read fails the record says so, and lists what it has.
export const DISCOVER_FROM = 123_900_000; // M1 (Cat trades through qHooks) began 11-27; earlier trades were recorded by hand
const pad = a => '0x' + String(a).toLowerCase().slice(2).padStart(64, '0');
export async function walletActions({db, cat, wallet, rpc, swapTopic = TOPICS.swap}) {
  await db.prepare(ACTIONS_SQL).run();
  const {results} = await db.prepare('SELECT tx, kind, note, at FROM njc_cat_actions WHERE cat=? ORDER BY at').bind(Number(cat)).all();
  const rows = [...(results || [])], known = new Set(rows.map(r => String(r.tx).toLowerCase()));
  let discovery = 'read';
  try {
    const [logs] = await rpc([['eth_getLogs', [{address: QHOOKS_ROUTER, fromBlock: '0x' + DISCOVER_FROM.toString(16), toBlock: 'latest', topics: [swapTopic, pad(wallet)]}]]]);
    if (!Array.isArray(logs)) throw Error('no answer');
    for (const l of logs) { const tx = String(l.transactionHash || '').toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(tx) || known.has(tx)) continue; known.add(tx);
      rows.push({tx, kind: 'qhooks-trade', note: 'Found on chain: a trade this Cat\'s own wallet made through qHooks', at: null}); }
  } catch { discovery = 'unavailable'; }
  const tag = arr => Object.defineProperty(arr, 'discovery', {value: discovery, enumerable: false});
  if (!rows.length) return tag([]);
  const rcs = await rpc(rows.map(r => ['eth_getTransactionReceipt', [r.tx]]));
  const out = rows.map((r, i) => { const rc = rcs[i], facts = decodeAction(wallet, rc, {swapTopic});
    const verified = !!rc && rc.status === '0x1' && (facts.trades.length + facts.approvals.length + facts.payments.length) > 0;
    return {tx: r.tx, kind: r.kind, note: r.note || null, block: rc?.blockNumber ? Number(BigInt(rc.blockNumber)) : null, verified, ...(verified ? facts : {})}; });
  out.sort((a, b) => (a.block ?? Infinity) - (b.block ?? Infinity));
  return tag(out);
}
