// $JAZZ holders and how long they have held, read from Robinhood Chain: every JAZZ Transfer since the mint, replayed in order.
// For each wallet with a balance: when it first received JAZZ, since when it has held continuously, and since when it has
// stayed at or above the holder minimum (the holding age the seniority tiers use). A Cat's own wallet is a wallet like any
// other here. Read-only; no signer, claim or allocation.
import {JAZZ, JAZZ_CURVE, JAZZ_MINT_BLOCK} from './jazz-fees.mjs';
export const HOLDER_MINIMUM = 100000;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SKIP = new Set([JAZZ_CURVE, '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
const WINDOW = 2_000_000n, DAY = 86400;
const hx = n => '0x' + n.toString(16);
const addr = t => '0x' + t.slice(26).toLowerCase();

// rpc(calls) -> results in order (null on failure).
export async function jazzHolders({rpc, minimum = HOLDER_MINIMUM, clock = () => Date.now()}) {
  const [head] = await rpc([['eth_blockNumber', []]]);
  if (typeof head !== 'string') throw Error('Robinhood Chain unavailable.');
  const latest = BigInt(head), logs = [];
  for (let from = BigInt(JAZZ_MINT_BLOCK); from <= latest; from += WINDOW) {
    const to = from + WINDOW - 1n < latest ? from + WINDOW - 1n : latest;
    const [r] = await rpc([['eth_getLogs', [{address: JAZZ, fromBlock: hx(from), toBlock: hx(to), topics: [TRANSFER]}]]]);
    if (!Array.isArray(r)) throw Error('Holder history could not be read right now.');
    logs.push(...r);
  }
  logs.sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16));
  const min = BigInt(Math.round(minimum)) * 10n ** 18n, w = new Map();
  const at = a => { if (!w.has(a)) w.set(a, {bal: 0n, first: null, holding: null, above: null}); return w.get(a); };
  for (const l of logs) {
    const b = Number(BigInt(l.blockNumber)), v = BigInt(l.data), from = addr(l.topics[1]), to = addr(l.topics[2]);
    if (from === to) continue;
    for (const [who, d] of [[from, -v], [to, v]]) {
      if (SKIP.has(who)) continue;
      const s = at(who), was = s.bal; s.bal += d;
      if (d > 0n && s.first == null) s.first = b;
      if (was <= 0n && s.bal > 0n) s.holding = b; else if (s.bal <= 0n) s.holding = null;
      if (was < min && s.bal >= min) s.above = b; else if (s.bal < min) s.above = null;
    }
  }
  const rows = [...w.entries()].filter(([, s]) => s.bal > 0n);
  const need = [...new Set(rows.flatMap(([, s]) => [s.first, s.holding, s.above]).filter(b => b != null))];
  const ts = new Map();
  for (let i = 0; i < need.length; i += 25) {
    const part = need.slice(i, i + 25), r = await rpc(part.map(b => ['eth_getBlockByNumber', [hx(BigInt(b)), false]]));
    part.forEach((b, k) => { if (!r[k]?.timestamp) throw Error('Block times could not be read right now.'); ts.set(b, Number(BigInt(r[k].timestamp))); });
  }
  const now = Math.floor(clock() / 1000), iso = b => b == null ? null : new Date(ts.get(b) * 1000).toISOString();
  const days = b => b == null ? null : Math.floor((now - ts.get(b)) / DAY);
  const holders = rows.map(([address, s]) => ({address, balance: Number(s.bal / 10n ** 14n) / 1e4,
    firstReceived: iso(s.first), holdingSince: iso(s.holding), daysHolding: days(s.holding),
    aboveMinimum: s.bal >= min, aboveMinimumSince: iso(s.above), daysAboveMinimum: days(s.above)}))
    .sort((a, b) => b.balance - a.balance);
  return {schema: 'njc-jazz-holders/v1', observedAt: new Date(clock()).toISOString(), chainId: 4663, token: JAZZ, block: Number(latest), minimum,
    holders: holders.length, atOrAboveMinimum: holders.filter(h => h.aboveMinimum).length, rows: holders,
    note: 'holdingSince: the last time the balance rose from zero and stayed above it. aboveMinimumSince: the last time it reached the minimum and stayed at or above it (holding age). The curve, zero and burn addresses are not holders.',
    execution: false, spendingAuthority: false};
}
export function holderRow(r, address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw Error('address must be a 0x address.');
  const row = r.rows.find(x => x.address === a);
  return {schema: r.schema, observedAt: r.observedAt, block: r.block, token: r.token, minimum: r.minimum, address: a, holder: !!row,
    ...(row || {balance: 0, firstReceived: null, holdingSince: null, daysHolding: null, aboveMinimum: false, aboveMinimumSince: null, daysAboveMinimum: null}), note: r.note};
}
