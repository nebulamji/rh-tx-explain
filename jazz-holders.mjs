// $JAZZ holders and how long they have held, read from Robinhood Chain: every JAZZ Transfer since the mint, replayed in order.
// For each wallet with a balance: when it first received JAZZ, since when it has held continuously, and since when it has
// stayed at or above the holder minimum (the holding age the seniority tiers use). A Cat's own wallet is a wallet like any
// other here. JAZZ staked in New Jazz City's staking vault (TimedStakeVault) still counts as held: moving it in is not an
// exit, and withdrawing returns what was staked without restarting the clock. JAZZ staked straight into the StakeKit vault
// underneath, around the staking rules, does not count: for holder perks it has left. Read-only; no signer, claim or allocation.
import {JAZZ, JAZZ_CURVE, JAZZ_MINT_BLOCK} from './jazz-fees.mjs';
import {JAZZ_TIMED_VAULT} from './stakekit.mjs';
export const HOLDER_MINIMUM = 100000;
// $JAZZ's StakeKit vault: qHooks' QStakeModule for (JAZZ, USDG, builder the StakeFeeRouter at 10%),
// StakeKitV3.vaultFor(JAZZ, USDG) on 0xF13723d3Bd3455a8A0Bc240f23295564f858bA86. No code there yet reads as nothing staked.
export const JAZZ_STAKE_VAULT = '0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d';
export {JAZZ_TIMED_VAULT};
const STAKED = '0x98807d84'; // staked(address)
const POSITIONS_OF = '0xf867d46b', POSITION = '0xf7a95a9e'; // TimedStakeVault positionsOf(address), position(uint256)
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SKIP = new Set([JAZZ_CURVE, JAZZ_STAKE_VAULT, JAZZ_TIMED_VAULT, '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
const WINDOW = 2_000_000n, DAY = 86400;
const hx = n => '0x' + n.toString(16);
const addr = t => '0x' + t.slice(26).toLowerCase();

// rpc(calls) -> results in order (null on failure).
const word = (r, i) => BigInt('0x' + r.slice(2 + 64 * i, 66 + 64 * i));
const okWords = r => typeof r === 'string' && /^0x([0-9a-f]{64})*$/i.test(r);
// What each address has staked in `vault` at `block`: StakeKit's staked(address), or the sum of a TimedStakeVault owner's
// positions not yet withdrawn.
async function stakedIn(rpc, vault, addrs, block) {
  const out = [];
  for (let i = 0; i < addrs.length; i += 25) {
    const part = addrs.slice(i, i + 25);
    if (vault !== JAZZ_TIMED_VAULT) {
      const r = await rpc(part.map(a => ['eth_call', [{to: vault, data: STAKED + a.slice(2).padStart(64, '0')}, block]]));
      r.forEach(x => { if (!okWords(x) || x.length > 66) throw Error('Staked balances could not be read right now.'); out.push(x === '0x' ? 0n : BigInt(x)); });
      continue;
    }
    const lists = (await rpc(part.map(a => ['eth_call', [{to: vault, data: POSITIONS_OF + a.slice(2).padStart(64, '0')}, block]]))).map(x => {
      if (!okWords(x) || x.length < 130) throw Error('Staked balances could not be read right now.');
      const n = Number(word(x, 1)); return Array.from({length: n}, (_, k) => word(x, 2 + k));
    });
    const flat = lists.flatMap((l, k) => l.map(id => [k, id])), sums = part.map(() => 0n);
    for (let j = 0; j < flat.length; j += 25) {
      const chunk = flat.slice(j, j + 25), r = await rpc(chunk.map(([, id]) => ['eth_call', [{to: vault, data: POSITION + id.toString(16).padStart(64, '0')}, block]]));
      r.forEach((x, k) => { if (!okWords(x) || x.length < 2 + 64 * 9) throw Error('Staked balances could not be read right now.'); if (word(x, 2) === 0n) sums[chunk[k][0]] += word(x, 7); });
    }
    out.push(...sums);
  }
  return out;
}

export async function jazzHolders({rpc, minimum = HOLDER_MINIMUM, clock = () => Date.now(), vault = JAZZ_TIMED_VAULT}) {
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
  const at = a => { if (!w.has(a)) w.set(a, {bal: 0n, staked: 0n, first: null, holding: null, above: null}); return w.get(a); };
  for (const l of logs) {
    const b = Number(BigInt(l.blockNumber)), v = BigInt(l.data), from = addr(l.topics[1]), to = addr(l.topics[2]);
    if (from === to) continue;
    // bal is wallet + staked. Into the vault: still held. Out of the vault: the stake coming back first, then rewards (new).
    if (to === vault && !SKIP.has(from)) { const s = at(from); s.staked += v; s.sentToVault = true; continue; }
    let back = 0n;
    if (from === vault && !SKIP.has(to)) { const s = at(to); back = s.staked < v ? s.staked : v; s.staked -= back; }
    for (const [who, d] of [[from, -v], [to, v - back]]) {
      if (SKIP.has(who) || !d) continue;
      const s = at(who), was = s.bal; s.bal += d;
      if (d > 0n && s.first == null) s.first = b;
      if (was <= 0n && s.bal > 0n) s.holding = b; else if (s.bal <= 0n) s.holding = null;
      if (was < min && s.bal >= min) s.above = b; else if (s.bal < min) s.above = null;
    }
  }
  // The vault's own staked() is the stake: a plain transfer in (income) is no one's stake, and a claim the replay counted as
  // stake coming back is corrected here. Ages above come from the replay.
  const stakers = [...w.entries()].filter(([, s]) => s.sentToVault), onChain = await stakedIn(rpc, vault, stakers.map(([a]) => a), hx(latest));
  stakers.forEach(([, s], k) => { s.bal += onChain[k] - s.staked; s.staked = onChain[k]; });
  const rows = [...w.entries()].filter(([, s]) => s.bal > 0n);
  const need = [...new Set(rows.flatMap(([, s]) => [s.first, s.holding, s.above]).filter(b => b != null))];
  const ts = new Map();
  for (let i = 0; i < need.length; i += 25) {
    const part = need.slice(i, i + 25), r = await rpc(part.map(b => ['eth_getBlockByNumber', [hx(BigInt(b)), false]]));
    part.forEach((b, k) => { if (!r[k]?.timestamp) throw Error('Block times could not be read right now.'); ts.set(b, Number(BigInt(r[k].timestamp))); });
  }
  const now = Math.floor(clock() / 1000), iso = b => b == null ? null : new Date(ts.get(b) * 1000).toISOString();
  const days = b => b == null ? null : Math.floor((now - ts.get(b)) / DAY);
  const holders = rows.map(([address, s]) => ({address, balance: Number(s.bal / 10n ** 14n) / 1e4, staked: Number(s.staked / 10n ** 14n) / 1e4,
    firstReceived: iso(s.first), holdingSince: iso(s.holding), daysHolding: days(s.holding),
    aboveMinimum: s.bal >= min, aboveMinimumSince: iso(s.above), daysAboveMinimum: days(s.above)}))
    .sort((a, b) => b.balance - a.balance);
  return {schema: 'njc-jazz-holders/v1', observedAt: new Date(clock()).toISOString(), chainId: 4663, token: JAZZ, stakeVault: vault, block: Number(latest), minimum,
    holders: holders.length, atOrAboveMinimum: holders.filter(h => h.aboveMinimum).length, rows: holders,
    note: 'balance is wallet plus $JAZZ staked through New Jazz City\'s staking vault; staking there is not an exit, and $JAZZ staked straight into the StakeKit vault underneath does not count. holdingSince: the last time the balance rose from zero and stayed above it. aboveMinimumSince: the last time it reached the minimum and stayed at or above it (holding age). The curve, zero and burn addresses are not holders.',
    execution: false, spendingAuthority: false};
}
export function holderRow(r, address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw Error('address must be a 0x address.');
  const row = r.rows.find(x => x.address === a);
  return {schema: r.schema, observedAt: r.observedAt, block: r.block, token: r.token, minimum: r.minimum, address: a, holder: !!row,
    ...(row || {balance: 0, staked: 0, firstReceived: null, holdingSince: null, daysHolding: null, aboveMinimum: false, aboveMinimumSince: null, daysAboveMinimum: null}), note: r.note};
}
