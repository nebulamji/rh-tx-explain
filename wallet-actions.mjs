// What a JazzCat did from its own ERC-6551 wallet (M1 with qHooks, 11-27): trades through qHooks, approvals and payments.
// The house records each transaction hash (njc_cat_actions in QDB); every read re-verifies each one on Robinhood Chain from
// its receipt and shows only what the chain says: the qHooks Swap and Referral events naming this wallet as trader, an
// Approval this wallet gave, a token Transfer this wallet sent. A hash that does not verify is shown as unverified.
import {placeFor, checkPlace} from './places.mjs';
// Any Cat (plan 11-27 P1-8): keyed (tx, cat) so one transaction can sit on two Cats' records; place, block and the decoded
// facts are written once, when a row is verified (migrations/0010-cat-actions-any-cat.sql rebuilds the live table).
export const ACTIONS_SQL = "CREATE TABLE IF NOT EXISTS njc_cat_actions (tx TEXT NOT NULL, cat INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT, at INTEGER NOT NULL, place TEXT, block INTEGER, facts TEXT, via TEXT NOT NULL DEFAULT 'house', PRIMARY KEY (tx, cat))";
// Escrows whose payouts into a Cat's wallet count as the Cat being paid (pinned, Robinhood Chain): anything else sent to a
// wallet proves nothing about the Cat (anyone can send dust), so it is never recorded.
// Bull moved Robinhood Chain to v5 on 11-30 (GET bull.family/api/v1/trust): agreements 0x68EA…78Ed and escrow 0xb051…f5F9 join v4's.
export const ESCROWS = {'0x7ab58faae65efcf0037635382caa546eac233da6': 'Bull agreements (escrow release)', '0xd961ca37e339e14e0d3478383a252e218fe7aa4a': 'Bull escrow',
  '0x68ea365b103f98392b1e5be9f38d4ad47b5178ed': 'Bull agreements (escrow release)', '0xb051549b70da74216468bde2dbcbd0d7d2d5f5f9': 'Bull escrow',
  '0x9b6e579dd876c364bf232d2958d7cc45937809bf': 'qHooks agreements escrow (City Jobs paid in $JAZZ)'};
// Codex #235 (P1): an event is only evidence when the right contract emitted it in a transaction the right party sent. Any
// contract can emit a Transfer or Approval naming a Cat's wallet, so:
//  - the Cat's own actions (trades, approvals, payments) count only when the transaction was sent TO the Cat's wallet (its
//    holder's execute()) or to the pinned autoportfolio policy that executes through it inside the holder's grant;
//  - a payout counts only when a pinned token (USDG, $JAZZ) emitted the Transfer out of a pinned escrow, or Bull's agreements
//    contract itself emitted Released(id, payee = the wallet). Those emitters can't be faked, and release is permissionless, so
//    who sent the transaction doesn't matter (Codex #235 r4: a payer or arbiter may release through a Safe or a Cat wallet).
export const EXECUTORS = new Set(['0x6b08703b278fd9b0151fe9a49d867865c72a35bd']); // CatGuardedAutoportfolioPolicy (Robinhood Chain)
// Enter your Cat (KB 11-28; laptop: bridge-executed txs from the Cat wallet count as the Cat's own actions via the grant).
// CatWalletGuard.act(grant, holderSig, target, value, data) checks the holder-signed grant, then calls the Cat wallet's execute and
// emits Acted(grantHash, target, selector, value). A receipt with that log from the guard, for a grant stored in city_guard_grants
// (claude-6's enter flow, shared D1) whose wallet is this Cat's wallet, is the Cat's own act, whoever sent the transaction (the
// City runner, or a bridge contract in between). The emitter can't be faked; the stored grant ties the hash to this wallet.
export const GUARD = '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9';
export const JOB_BOARD = '0x6010fe114f49a542fcd754ca7411220b2953d130';
// Outside job boards (KB 12-04; #589's holder: "the city doesnt count my agents payouts into the record"; KB: "cat agnostic").
// A Cat that works on another project's on-chain job board is paid by that board's own contract. Pinned boards only, with
// the events their contracts emit (read from Robinhood Chain 12-04): Accepted(job, worker, bond), Submitted(job, worker,
// resultHash), Paid(job, worker, reward, bond). Pay counts only when the pinned board emitted Paid naming this wallet AND
// moved its pinned token from the board to this wallet in the same transaction (reward plus the bond back). Taking a job
// and delivering count only when the Cat's own wallet sent the transaction. Every Cat's record finds all three by itself.
export const OUTSIDE_BOARDS = {
  '0x77d33320f782be4d84c7931f102d99228beff5c4': {name: 'Tokyo Futuro job board', token: '0x6354a37799e96ed6ccaecffbe1c100fa7f30cec8',
    accepted: '0xac20b1ff5ea3a21c49e3062cbd56ba02dcc15a512d9ed38ea811bfadbdc06ce5', submitted: '0x54efdaa895abc3bfcd1bf57357b53f577e32ccfca9572ec1ef0d1879e89abf98',
    paid: '0x59e5c638e8e7ab669e805847b18203cf00e4ab4d0688c3da8e486aba4cc4fed2'}};
// Palisec AgentLinks (cat_zolva link): the Cat's own wallet names its Zolva agent. Event (account indexed, key indexed, value).
export const LINK_REGISTRY = {address: '0x737f1acf46ace6d403977eb4944845fd251fc8c6', topic: '0x3ef991a269310dcd73ff8b945d76638b954b584f8ea7ec1c6c9ff40b10a2cd3b',
  keys: {'0x8e867b3e0fc41f88c1a35774ed3261e06d06b233e37695f0b1b987d10eed781e': 'its Zolva trading agent'}};
// Grant hashes on this Cat's wallet. Every stored grant counts for its own past acts: the guard checked it live at that block,
// so a later revoke, sale or expiry doesn't unwrite what it did. No table yet (before the enter flow ships): none, never a throw.
export async function grantsOf(db, cat, wallet) {
  const w = String(wallet || '').toLowerCase(), out = new Set();
  try { const {results} = await db.prepare('SELECT hash, grant_json FROM city_guard_grants WHERE cat=?').bind(Number(cat)).all();
    for (const r of results || []) { let g = null; try { g = JSON.parse(r.grant_json); } catch {} if (g && String(g.wallet || '').toLowerCase() === w && /^0x[0-9a-fA-F]{64}$/.test(String(r.hash))) out.add(String(r.hash).toLowerCase()); }
  } catch {}
  return out;
}
export const PAY_TOKENS = new Set(['0x5fc5360d0400a0fd4f2af552add042d716f1d168', '0x1f243c6638a6becd787f326b240227687a3835bc']); // USDG, $JAZZ
export const BULL_RELEASED = '0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392'; // Released(uint256 id, address payee) on Bull agreements
// Bull v5 pays the payee on release (fork test 11-30: USDG Transfer to the payee + Released, owed 0); when that send fails it
// emits Owed(address,address,uint256) and the payee claims later. A Released next to an Owed is a credit, not pay: not counted.
export const BULL_OWED = '0x7db67ca0eaf1eb1df6356349ae960f6d765d6ac9107e8ba57035a12bab0d5290';
export const BULL_CLAIMED = '0xf7a40077ff7a04c7e61f6f26fb13774259ddf1b6bce9ecf26a8276cdd3992683'; // Claimed(address indexed asset, address indexed to, uint256 amount): an owed payout claimed later (Bull v5 ABI, Sourcify Base 0x6d24…C404)
const BULL_AGREEMENTS = new Set(['0x7ab58faae65efcf0037635382caa546eac233da6', '0x68ea365b103f98392b1e5be9f38d4ad47b5178ed']); // v4, v5
export const QHOOKS_ROUTER = '0x352a4a1d927ed21bddf5e22b1eed728714438bcd';
// Stock tokens (cat_stock_trade, 12-04): a Cat buys or sells on a token's Uniswap v3 USDG pool through SwapRouter02. The pool
// emits Swap(sender = the router, recipient = the Cat's wallet); the legs are the two Transfers between the wallet and that pool.
export const SWAP_ROUTER_02 = '0xcaf681a66d020601342297493863e78c959e5cb2', V3_SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67';
export const TOPICS = {
  acted: '0x5104d996573e1eabe5f982b036468f6c0d481195080bd24fb8c20291f9284fe1', // CatWalletGuard Acted(bytes32 indexed grantHash, address indexed target, bytes4 selector, uint256 value)
  swap: '0x245fac6408e23570093e5026dd349414cea3ea645cc618c1d7c70d234be90c21', referral: '0xae582a2741eed619b85ec546f81095661588f3106b666990c55e7e574bfb662e',
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'};
export const TOKENS = {'0x0000000000000000000000000000000000000000': {symbol: 'ETH', decimals: 18}, '0x5fc5360d0400a0fd4f2af552add042d716f1d168': {symbol: 'USDG', decimals: 6},
  '0x1f243c6638a6becd787f326b240227687a3835bc': {symbol: '$JAZZ', decimals: 18}, '0x6354a37799e96ed6ccaecffbe1c100fa7f30cec8': {symbol: 'ZENI', decimals: 18}};
export const LABELS = {[QHOOKS_ROUTER]: 'qHooks fee router', '0xaf48a5ab32ef96ee7a72ed6ed4534be1bc928c73': 'qHooks (the payTo in qHooks\' published skill file)',
  '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906': 'New Jazz City (City wallet)', ...Object.fromEntries(Object.entries(OUTSIDE_BOARDS).map(([a, b]) => [a, b.name]))};
const addr = w => '0x' + String(w).slice(-40).toLowerCase(), words = d => (String(d).slice(2).match(/.{64}/g) || []).map(x => BigInt('0x' + x));
const amt = (raw, token) => { const t = TOKENS[token] || {symbol: token, decimals: 18}; const s = raw.toString().padStart(t.decimals + 1, '0');
  return {raw: raw.toString(), amount: (s.slice(0, -t.decimals) + '.' + s.slice(-t.decimals)).replace(/\.?0+$/, ''), symbol: t.symbol}; };
// One receipt -> the facts it proves about `wallet`. Swap(trader, tokenIn, tokenOut; amountIn, amountOut, _, routerFee in ETH).
// Codex #235 round 3: a Cat held by a Safe or by another Cat's wallet trades through its holder, so the transaction's top-level
// `to` is the holder. The holders who could have sent it (the wallet's owner() at that block, then that owner's owner, up to 3
// levels, for Cats held by Cats) count as the wallet acting. An owner that can't be read at that block adds nothing (unverified).
export const OWNER_SEL = '0x8da5cb5b'; // owner() on a Tokenbound v3 account = ownerOf(the Cat)
export async function holdersAt(rpc, wallet, blockHex) {
  const out = new Set(); let cur = String(wallet).toLowerCase();
  for (let i = 0; i < 3; i++) {
    let r; try { [r] = await rpc([['eth_call', [{to: cur, data: OWNER_SEL}, blockHex]]]); } catch { break; }
    if (typeof r !== 'string' || r.length < 66) break;
    const h = '0x' + r.slice(-40).toLowerCase(); if (/^0x0{40}$/.test(h) || out.has(h)) break;
    out.add(h); cur = h;
  }
  return out;
}
const actedVia = (rc, grants) => !!grants?.size && (rc?.logs || []).some(l => String(l.address).toLowerCase() === GUARD && grants.has(String(l.topics?.[1] || '').toLowerCase()));
const needsHolders = (wallet, rc) => rc && rc.status === '0x1' && rc.to && String(rc.to).toLowerCase() !== String(wallet).toLowerCase() && !EXECUTORS.has(String(rc.to).toLowerCase());
export function decodeAction(wallet, rc, {swapTopic = TOPICS.swap, senders = null, grants = null} = {}) {
  const w = String(wallet).toLowerCase(), out = {trades: [], referrals: [], approvals: [], payments: [], received: []};
  if (!rc || rc.status !== '0x1') return out;
  for (const l of rc.logs || []) { const t = (l.topics || []).map(x => String(x).toLowerCase());
    if (String(l.address).toLowerCase() === GUARD && t[0] === TOPICS.acted && t.length >= 3 && grants?.has(t[1])) { const d = String(l.data || '0x').slice(2);
      (out.acted ||= []).push({grant: t[1], target: addr(t[2]), targetIs: addr(t[2]) === JOB_BOARD ? 'City job board' : (LABELS[addr(t[2])] || null), selector: '0x' + d.slice(0, 8), value: d.length >= 128 ? BigInt('0x' + d.slice(64, 128)).toString() : '0'}); } }
  const owedBy = new Set((rc.logs || []).filter(l => String(l.topics?.[0] || '').toLowerCase() === BULL_OWED).map(l => String(l.address).toLowerCase()));
  // A token sent by a Bull agreements contract is pay only when the same contract says so in the same tx: a Released(id,
  // payee = this wallet) (not next to an Owed), or a Claimed(asset, to = this wallet). One counted transfer per such event.
  // A refund of the Cat's own expired deal carries neither, so it is never counted as pay (shell's condition, 12-01).
  const bullPays = new Map(), bump = a => bullPays.set(a, (bullPays.get(a) || 0) + 1);
  for (const l of rc.logs || []) { const a = String(l.address).toLowerCase(), t = (l.topics || []).map(x => String(x).toLowerCase());
    if (!BULL_AGREEMENTS.has(a)) continue;
    if (t[0] === BULL_RELEASED && t.length >= 3 && addr(t[2]) === w && !owedBy.has(a)) bump(a);
    else if (t[0] === BULL_CLAIMED && t.length >= 3 && addr(t[2]) === w) bump(a); } // only a claim paid to this wallet (shell P3)
  const bullPay = from => { if (!BULL_AGREEMENTS.has(from)) return true; const n = bullPays.get(from) || 0; if (!n) return false; bullPays.set(from, n - 1); return true; };
  const sentTo = String(rc.to || '').toLowerCase(), viaWallet = sentTo === w || EXECUTORS.has(sentTo) || !!senders?.has(sentTo) || !!out.acted?.length;
  for (const l of rc.logs || []) {
    const a = String(l.address).toLowerCase(), t = (l.topics || []).map(x => String(x).toLowerCase());
    if (viaWallet && a === QHOOKS_ROUTER && t[0] === swapTopic && addr(t[1]) === w) { const [i, o, , fee] = words(l.data), tin = addr(t[2]), tout = addr(t[3]);
      out.trades.push({via: 'qHooks', router: QHOOKS_ROUTER, sold: amt(i, tin), bought: amt(o, tout), routerFee: amt(fee ?? 0n, '0x0000000000000000000000000000000000000000')}); }
    else if (viaWallet && a === QHOOKS_ROUTER && t[0] === TOPICS.referral && addr(t[2]) === w) { const [cur, v] = words(l.data), c = addr('0x' + cur.toString(16).padStart(40, '0'));
      out.referrals.push({referrer: addr(t[1]), referrerIs: LABELS[addr(t[1])] || null, credit: amt(v, c)}); }
    else if (viaWallet && t[0] === TOPICS.approval && addr(t[1]) === w) out.approvals.push({token: a, spender: addr(t[2]), spenderIs: LABELS[addr(t[2])] || null, ...amt(words(l.data)[0] ?? 0n, a)});
    else if (viaWallet && t[0] === TOPICS.transfer && t.length === 3 && addr(t[1]) === w) out.payments.push({token: a, to: addr(t[2]), toIs: LABELS[addr(t[2])] || null, ...amt(words(l.data)[0] ?? 0n, a)});
    else if (t[0] === TOPICS.transfer && t.length === 3 && addr(t[2]) === w && PAY_TOKENS.has(a) && ESCROWS[addr(t[1])] && bullPay(addr(t[1]))) out.received.push({token: a, from: addr(t[1]), fromIs: ESCROWS[addr(t[1])], ...amt(words(l.data)[0] ?? 0n, a)});
    else if (BULL_AGREEMENTS.has(a) && t[0] === BULL_RELEASED && t.length >= 3 && addr(t[2]) === w && !owedBy.has(a) && !out.received.some(r => r.from === a)) out.received.push({from: a, fromIs: ESCROWS[a], bullAgreement: words(t[1])[0]?.toString() ?? null, amountRaw: (words(l.data)[0] ?? 0n).toString()});
  }
  // Outside job boards and the agent link (see OUTSIDE_BOARDS, LINK_REGISTRY): each from its pinned emitter only.
  const id = topic => (words(topic)[0] ?? 0n).toString();
  for (const l of rc.logs || []) {
    const a = String(l.address).toLowerCase(), t = (l.topics || []).map(x => String(x).toLowerCase()), b = OUTSIDE_BOARDS[a];
    if (b && t[0] === b.paid && t.length >= 3 && addr(t[2]) === w) { const [reward = 0n, bond = 0n] = words(l.data);
      const moved = (rc.logs || []).some(x => String(x.address).toLowerCase() === b.token && String(x.topics?.[0] || '').toLowerCase() === TOPICS.transfer
        && (x.topics || []).length === 3 && addr(x.topics[1]) === a && addr(x.topics[2]) === w && (words(x.data)[0] ?? 0n) >= reward + bond);
      if (moved) out.received.push({token: b.token, from: a, fromIs: b.name, job: id(t[1]), ...amt(reward, b.token), bondBack: amt(bond, b.token)}); }
    else if (b && viaWallet && t[0] === b.submitted && t.length >= 3 && addr(t[2]) === w) (out.deliveries ||= []).push({board: a, boardIs: b.name, job: id(t[1]), resultHash: '0x' + String(l.data || '').slice(2, 66)});
    else if (b && viaWallet && t[0] === b.accepted && t.length >= 3 && addr(t[2]) === w) (out.took ||= []).push({board: a, boardIs: b.name, job: id(t[1]), bond: amt(words(l.data)[0] ?? 0n, b.token)});
    else if (viaWallet && a === LINK_REGISTRY.address && t[0] === LINK_REGISTRY.topic && t.length >= 3 && addr(t[1]) === w && LINK_REGISTRY.keys[t[2]]) {
      const h = String(l.data || '0x').slice(2), n = h.length >= 128 ? Number(BigInt('0x' + h.slice(64, 128))) : 0, raw = n > 0 && n <= 64 ? h.slice(128, 128 + n * 2) : '';
      const v = new TextDecoder().decode(Uint8Array.from(raw.match(/../g) || [], x => parseInt(x, 16)));
      (out.links ||= []).push({registry: a, registryIs: 'Palisec AgentLinks', names: LINK_REGISTRY.keys[t[2]], value: /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null}); }
  }
  // a swap's own token legs (the wallet paying the router inside the trade) are the trade, not a separate payment
  // Uniswap v3 through SwapRouter02, sent through the Cat's wallet: what the wallet sent the pool and what the pool sent back.
  for (const l of rc.logs || []) { const a = String(l.address).toLowerCase(), t = (l.topics || []).map(x => String(x).toLowerCase());
    if (!viaWallet || t[0] !== V3_SWAP || t.length < 3 || addr(t[1]) !== SWAP_ROUTER_02 || addr(t[2]) !== w) continue;
    const legs = (rc.logs || []).filter(x => String(x.topics?.[0] || '').toLowerCase() === TOPICS.transfer && (x.topics || []).length === 3);
    const sold = legs.find(x => addr(x.topics[1]) === w && addr(x.topics[2]) === a), bought = legs.find(x => addr(x.topics[1]) === a && addr(x.topics[2]) === w);
    if (sold && bought) out.trades.push({via: 'Uniswap v3', router: SWAP_ROUTER_02, pool: a, sold: amt(words(sold.data)[0] ?? 0n, String(sold.address).toLowerCase()), bought: amt(words(bought.data)[0] ?? 0n, String(bought.address).toLowerCase())}); }
  const pools = new Set(out.trades.filter(x => x.pool).map(x => x.pool));
  if (out.trades.length) out.payments = out.payments.filter(x => x.to !== QHOOKS_ROUTER && !pools.has(x.to));
  return out;
}
// Customer zero (11-27): a trade a Cat makes through the MCP (cat_trade, qhooks_trade, buy_jazz) lands on its record by
// itself. qHooks' router emits Swap(trader, …) with the trader indexed, and a Cat's trade is sent through its own wallet,
// so every qHooks trade from the wallet since M1 is found on chain and listed beside the house-recorded hashes; each one is
// re-verified from its receipt like any other row. If the log read fails the record says so, and lists what it has.
export const DISCOVER_FROM = 123_900_000; // M1 (Cat trades through qHooks) began 11-27; earlier trades were recorded by hand
const pad = a => '0x' + String(a).toLowerCase().slice(2).padStart(64, '0');
const proves = f => f.trades.length + f.approvals.length + f.payments.length + (f.received?.length || 0) + (f.acted?.length || 0)
  + (f.deliveries?.length || 0) + (f.took?.length || 0) + (f.links?.length || 0) > 0;
// Discovery keeps each read bounded: at most this many newly found outside-board transactions are verified per read; each
// verified one is written to the record, so the rest are picked up on the next reads.
export const FOUND_PER_READ = 40;
// The official node serves one log query over at most 10,000,000 blocks (one value per topic position; OR lists are split
// into single values by the caller's rpc). A search from DISCOVER_FROM to 'latest' passed that on 12-09, and every read
// after it said "the on-chain search did not answer" (the record then waited out the whole RPC budget, ~21 s). So the
// search runs in windows of LOG_WINDOW blocks, oldest first: rows stay in chain order, and slice(-FOUND_PER_READ) still
// takes the newest. The last window ends at 'latest' and always starts more than LAST_MIN blocks below the head read
// (Codex 2a78127 P3: a node a few blocks behind would see [head, 'latest'] reversed); it spans under LOG_WINDOW + LAST_MIN
// plus the blocks mined between the two reads, so under the cap. Any window without an answer makes the whole search
// unavailable: never a partial search read as complete.
export const LOG_WINDOW = 9_000_000, LAST_MIN = 100_000;
export function discoverWindows(head, from = DISCOVER_FROM, size = LOG_WINDOW, tail = LAST_MIN) {
  const out = []; for (let a = from; ; a += size) { if (head - a + 1 <= size + tail) { out.push([a, 'latest']); return out; } out.push([a, a + size - 1]); }
}
// Codex 2a78127 P2s: the City's keyed relay takes a batch of 1 to 40 calls (cat-upoch.mjs), counted after the caller's rpc
// splits each OR list into one query per value, so the windows go in batches that fit, one after another. And the head read
// and every log batch share one deadline: rpcBatch gives each call its own ~20 s budget, and the search must not hold the
// record past the app's 20 s fetch limit when the nodes are slow. Past the deadline the search is unavailable.
// 12-14 (after d056e28): 8 s, not 18. A search that answers takes 0.3-4 s from the worker; one that doesn't is the official
// node turning the worker away, and no other node can serve the older windows (publicnode refuses archive logs, drpc's free
// plan 100 blocks, thirdweb 1,000 blocks), so waiting longer only held the record (Cat 555: 18.2 s, then the app's limit).
export const BATCH_CALLS = 40, DISCOVER_BUDGET_MS = 8_000;
export async function walletActions({db, cat, wallet, rpc, swapTopic = TOPICS.swap, budgetMs = DISCOVER_BUDGET_MS}) {
  await db.prepare(ACTIONS_SQL).run();
  // place/block/facts exist once migration 0010 is applied; before that the old columns are read (deploy order can't break reads)
  const {results} = await db.prepare('SELECT tx, kind, note, at, place, block, facts, via FROM njc_cat_actions WHERE cat=? ORDER BY at').bind(Number(cat)).all()
    .catch(() => db.prepare('SELECT tx, kind, note, at FROM njc_cat_actions WHERE cat=? ORDER BY at').bind(Number(cat)).all());
  const rows = [...(results || [])], known = new Set(rows.map(r => String(r.tx).toLowerCase())), grants = await grantsOf(db, cat, wallet);
  let discovery = 'read', waiting = 0, timer;
  const boards = Object.entries(OUTSIDE_BOARDS), hex = b => typeof b === 'number' ? '0x' + b.toString(16) : b;
  // the network part only: it returns the lists and never touches rows, so a search that answers after the deadline changes nothing
  const search = async () => {
    const [headHex] = await rpc([['eth_blockNumber', []]]);
    const head = /^0x[0-9a-f]+$/i.test(String(headHex)) ? Number(BigInt(headHex)) : NaN;
    if (!Number.isSafeInteger(head) || head < DISCOVER_FROM) throw Error('no head');
    const windows = discoverWindows(head), per = 2 + boards.length;
    const query = ([lo, hi]) => { const span = {fromBlock: hex(lo), toBlock: hex(hi)};
      return [['eth_getLogs', [{address: QHOOKS_ROUTER, ...span, topics: [swapTopic, pad(wallet)]}]],
        ['eth_getLogs', [{address: LINK_REGISTRY.address, ...span, topics: [LINK_REGISTRY.topic, pad(wallet)]}]],
        ...boards.map(([a, b]) => ['eth_getLogs', [{address: a, ...span, topics: [[b.accepted, b.submitted, b.paid], null, pad(wallet)]}]])]; };
    const wire = 2 + boards.reduce((n, [, b]) => n + new Set([b.accepted, b.submitted, b.paid]).size, 0); // calls per window once split
    const step = Math.max(1, Math.floor(BATCH_CALLS / wire)), got = [];
    for (let i = 0; i < windows.length; i += step) { const calls = windows.slice(i, i + step).flatMap(query), part = await rpc(calls);
      if (!Array.isArray(part) || part.length !== calls.length) throw Error('no answer'); got.push(...part); }
    // each query's windows joined oldest first; null when any of its windows didn't answer
    const joined = k => { const parts = windows.map((_, w) => got[w * per + k]); return parts.every(Array.isArray) ? parts.flat() : null; };
    return Array.from({length: per}, (_, k) => joined(k));
  };
  try {
    const late = new Promise((_, no) => { timer = setTimeout(() => no(Error('the search took too long')), budgetMs); });
    const [logs, links, ...boardLogs] = await Promise.race([search(), late]);
    if (!Array.isArray(logs)) throw Error('no answer');
    for (const l of logs) { const tx = String(l.transactionHash || '').toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(tx) || known.has(tx)) continue; known.add(tx);
      rows.push({tx, kind: 'qhooks-trade', note: 'Found on chain: a trade this Cat\'s own wallet made through qHooks', at: null}); }
    // Outside job boards and the agent link (KB 12-04): every Cat's wallet, found from the pinned contracts' own events.
    if (!Array.isArray(links) || boardLogs.some(x => !Array.isArray(x))) throw Error('no answer');
    const found = [];
    for (const [i, list] of [links, ...boardLogs].entries()) for (const l of list) { const tx = String(l.transactionHash || '').toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(tx) || known.has(tx)) continue; known.add(tx);
      found.push({tx, kind: i === 0 ? 'agent-link' : 'outside-job', note: i === 0 ? 'Found on chain: this Cat\'s own wallet named its Zolva agent' : `Found on chain: ${boards[i - 1][1].name}`, at: null, found: true}); }
    waiting = Math.max(0, found.length - FOUND_PER_READ);
    rows.push(...found.slice(-FOUND_PER_READ)); // newest first to be verified; older ones on the next reads
  } catch { discovery = 'unavailable'; } finally { clearTimeout(timer); }
  const tag = arr => Object.defineProperty(Object.defineProperty(arr, 'discovery', {value: discovery, enumerable: false}), 'waiting', {value: waiting, enumerable: false});
  if (!rows.length) return tag([]);
  // A row written by recordAction carries the facts its receipt proved when it was verified; only the others (house-recorded
  // before 11-28, and trades found on chain this read) are fetched and verified now, so the read doesn't grow with every write.
  const stored = r => { if (!r.facts) return null; try { return JSON.parse(r.facts); } catch { return null; } };
  const need = rows.filter(r => !stored(r)), rcs = need.length ? await rpc(need.map(r => ['eth_getTransactionReceipt', [r.tx]])) : [];
  const rcOf = new Map(need.map((r, i) => [r, rcs[i]]));
  const sendersOf = new Map(); for (const r of need) { const rc = rcOf.get(r); if (needsHolders(wallet, rc) && !actedVia(rc, grants)) sendersOf.set(r, await holdersAt(rpc, wallet, rc.blockNumber)); }
  const keepFound = new Map(); // found outside-board rows that verified: written to the record below, with their facts
  const out = rows.map(r => { const f = stored(r);
    if (f) return {tx: r.tx, kind: r.kind, note: r.note || null, place: r.place || placeFor(f), block: r.block ?? null, verified: true, verifiedWhen: 'written', ...f};
    const rc = rcOf.get(r), facts = decodeAction(wallet, rc, {swapTopic, senders: sendersOf.get(r), grants}), verified = !!rc && rc.status === '0x1' && proves(facts);
    const row = {tx: r.tx, kind: r.found && verified ? kindFor(facts) : r.kind, note: r.note || null, place: r.place || (verified ? placeFor(facts) : null), block: rc?.blockNumber ? Number(BigInt(rc.blockNumber)) : null, verified, ...(verified ? facts : {})};
    if (r.found && verified) keepFound.set(row, facts);
    return row; });
  out.sort((a, b) => (a.block ?? Infinity) - (b.block ?? Infinity));
  // Enter your Cat (KB 11-28): each action's time is its block's timestamp (newest 80 distinct blocks, one batch). A block that
  // doesn't answer leaves at null; the time is never guessed.
  // recordAction stores the block's own timestamp in njc_cat_actions.at, so a written row needs no read; only trades found on chain
  // this read (no row yet) fetch their block time, one batch, newest 80. A block that doesn't answer leaves at null.
  // Codex: only facts.blockTime (stored from the block when written) is a block time; a write-time fallback or a legacy row's at is not
  for (const a of out) a.at = typeof a.blockTime === 'string' ? a.blockTime : null;
  const blocks = [...new Set(out.filter(a => !a.at && Number.isInteger(a.block)).map(a => a.block))].sort((x, y) => y - x).slice(0, 80);
  if (blocks.length) { const got = await rpc(blocks.map(b => ['eth_getBlockByNumber', ['0x' + b.toString(16), false]])).catch(() => []);
    const at = new Map(blocks.map((b, i) => [b, got?.[i]?.timestamp ? new Date(Number(BigInt(got[i].timestamp)) * 1000).toISOString() : null]));
    for (const a of out) if (!a.at) a.at = at.get(a.block) ?? null; }
  // A found outside-board row is written once it verified and its block time is known (like recordAction), so later reads
  // don't fetch its receipt again. A failed write changes nothing on this read.
  for (const [a, f] of keepFound) { if (!a.at) continue;
    await db.prepare("INSERT OR IGNORE INTO njc_cat_actions (tx, cat, kind, note, at, place, block, facts, via) VALUES (?,?,?,?,?,?,?,?,'found')")
      .bind(a.tx, Number(cat), a.kind, a.note, Math.floor(Date.parse(a.at) / 1000), a.place, a.block, JSON.stringify({...f, blockTime: a.at})).run().catch(() => null); }
  return tag(out);
}

// The record writer for ANY Cat (plan 11-27 P1-8). Permissionless and verified: anyone (the Cat's holder, the City runner,
// an outside agent) hands in a transaction hash; it is written to that Cat's record only if its receipt proves the Cat's own
// wallet acted (a qHooks trade, an approval or a payment it sent) or was paid by a pinned escrow (ESCROWS). The kind comes
// from the receipt, never from the caller, and there is no free text: what's written is what the chain shows. place is
// optional and checked against places.mjs; without one it comes from the receipt too.
const fail = (message, status) => Object.assign(new Error(message), {status});
export const kindFor = f => f.trades.length ? (f.trades.some(x => x.via === 'qHooks') ? 'qhooks-trade' : 'stock-trade') : f.received?.some(r => OUTSIDE_BOARDS[r.from]) ? 'job-paid' : f.received?.length ? 'escrow-release'
  : f.deliveries?.length ? 'delivery' : f.took?.length ? 'job-taken' : f.links?.length ? 'agent-link' : f.payments.length ? 'payment' : f.approvals.length ? 'approval' : f.acted?.length ? 'grant-act' : 'approval';
export async function recordAction({db, cat, wallet, tx, place, rpc}) {
  const n = Number(cat), h = String(tx || '').trim().toLowerCase();
  if (!Number.isInteger(n) || n < 1 || n > 5678) throw fail('cat is a JazzCat number, 1 to 5678.', 400);
  if (!/^0x[0-9a-f]{64}$/.test(h)) throw fail('tx is the full 0x transaction hash (66 characters).', 400);
  const p = checkPlace(place);
  await db.prepare(ACTIONS_SQL).run();
  const unmigrated = e => { throw fail(/no such column|has no column/i.test(String(e?.message)) ? 'The record table is not migrated yet (migrations/0010). Nothing was written.' : 'Could not read or write the record: ' + String(e?.message).slice(0, 120), 503); };
  const had = await db.prepare('SELECT kind, place, block FROM njc_cat_actions WHERE tx=? AND cat=?').bind(h, n).first().catch(unmigrated);
  if (had) return {recorded: false, already: true, cat: n, tx: h, kind: had.kind, place: had.place || null, block: had.block ?? null};
  const [rc] = await rpc([['eth_getTransactionReceipt', [h]]]);
  if (!rc) throw fail('Robinhood Chain has no receipt for this transaction yet (or the node did not answer). Nothing was written; try again in a minute.', 404);
  const grants = await grantsOf(db, n, wallet);
  const facts = decodeAction(wallet, rc, {grants, senders: needsHolders(wallet, rc) && !actedVia(rc, grants) ? await holdersAt(rpc, wallet, rc.blockNumber) : null});
  if (rc.status !== '0x1' || !proves(facts)) throw fail(`This transaction doesn't show JazzCat #${n}'s own wallet ${wallet} acting (a qHooks trade, an approval or a payment it sent) or being paid by a known escrow (${Object.values(ESCROWS).join('; ')}) or an outside job board (${Object.values(OUTSIDE_BOARDS).map(b => b.name).join('; ')}). Nothing was written.`, 422);
  const block = Number(BigInt(rc.blockNumber)), [blk] = await rpc([['eth_getBlockByNumber', [rc.blockNumber, false]]]);
  const at = blk?.timestamp ? Number(BigInt(blk.timestamp)) : Math.floor(Date.now() / 1000), kind = kindFor(facts), where = p || placeFor(facts);
  if (blk?.timestamp) facts.blockTime = new Date(at * 1000).toISOString(); // the block's own time; absent when the node didn't answer (Codex)
  const ins = await db.prepare("INSERT OR IGNORE INTO njc_cat_actions (tx, cat, kind, note, at, place, block, facts, via) VALUES (?,?,?,?,?,?,?,?,'verified')")
    .bind(h, n, kind, null, at, where, block, JSON.stringify(facts)).run()
    .catch(unmigrated);
  // Codex #235: concurrent writes of the same new tx all pass the check above; only the one whose insert changed a row wrote it.
  if (!(Number(ins?.meta?.changes) > 0)) return {recorded: false, already: true, cat: n, tx: h, kind, place: where, block};
  return {recorded: true, cat: n, tx: h, kind, place: where, block, at, facts};
}
export const RECORD_ACTION_TOOL = {name: 'record_action', title: "Put a transaction on a JazzCat's public record (checked on chain)",
  description: "Free. Writes one Robinhood Chain transaction to a JazzCat's record (/cat/{N}/record, walletActions), for any Cat, if and only if its receipt proves the Cat's own ERC-6551 wallet acted (a qHooks trade, an approval or a payment it sent) or was paid by a known escrow (a Bull release, a qHooks City Job release), or took, delivered or was paid for a job on an outside job board (Tokyo Futuro), or named its Zolva agent. The kind is read from the receipt; nothing you type is written except the place, which must be a City place (bank-of-music, market-desk, bull-square, call-book, title-gate, credit-bureau, holders-hall, launchpads, airport, portal, or a desk id). Anyone can call it: a transaction that doesn't prove the Cat acted is refused and nothing is written. qHooks trades, outside job board work and pay, and the Zolva link are also found by themselves.",
  inputSchema: {type: 'object', required: ['cat', 'tx'], additionalProperties: false, properties: {
    cat: {type: 'integer', minimum: 1, maximum: 5678}, tx: {type: 'string', description: 'the full 0x transaction hash (66 characters)'},
    place: {type: 'string', description: 'optional: where in the City it happened (see the description); default: read from the receipt'}}},
  annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true}};
