// Poison check: before you pay an address you copied from a wallet's history, read that history for address
// poisoning on Robinhood Chain. Two tells, both from the chain: tokens whose name only looks like a real one (USDG
// with invisible characters, a USDC that is not USDC's contract), and counterparties that share the first and last
// characters of a real counterparty but differ in the middle (lookalike.mjs counts the matching ends). Reads the chain only.
// The official RPC refuses Cloudflare's servers, so the deployed worker reads it through the read-only proxy (same as worker.mjs OFFICIAL).
import {proxyFetch, withKeyed, keyed, keyedResting, keyedFailed, keyedOk, KEYED_LIMITS} from './read-proxy.mjs';
import {lookalike, skeleton} from './lookalike.mjs';
import {listed, teamFake, teamFakeWhy} from './blocklist.mjs';
import {checksStoreOn, storeSource, inRange, smallRelay} from './checks-store.mjs';
const RPC = globalThis.NJC_LOCAL ? 'https://rpc.mainnet.chain.robinhood.com' : 'https://robinhood-rpc.publicnode.com';
// The proxy answers 429 'upstream busy' under load (22:00Z+): retries alternate with the official node.
// Whale room 12-06: from Cloudflare both free nodes refused, so a send check stayed PENDING for good (its background read
// failed every time and cached nothing). The City's keyed nodes come first now, as in income.mjs; a keyed node that fails rests.
const RPC_ALT = 'https://rpc.mainnet.chain.robinhood.com';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const REAL = {'0x5fc5360d0400a0fd4f2af552add042d716f1d168': 'USDG'}; // canonical tokens on Robinhood Chain, by contract
const LOOKS = ['USDG', 'USDC', 'USDT', 'WETH', 'ETH', 'PRIORS', 'CREDIT'];
const WINDOW = 29000n, WINDOWS = 8; // the public RPC allows ~30k blocks per log query without an address filter
// Payees: USDG and $JAZZ are real contracts, so a nonzero Transfer out of a wallet needs that wallet's own say (or an
// allowance it gave). Dust sent *to* a wallet from a look-alike, and zero-value transferFrom rows, never make an address
// "known" (11-24 review: the old set counted anyone who sent the wallet real USDG, which a poisoner can do for a cent).
const PAYEE_TOKENS = ['0x5fc5360d0400a0fd4f2af552add042d716f1d168', '0x1f243c6638a6becd787f326b240227687a3835bc'];
const PAYEE_DAYS = 14, PAYEE_STEP = 100000n; // the read proxy allows 100k blocks per address-filtered log query
const BATCH = 20; // and refuses a JSON-RPC batch much past 20 calls
const PAYEE_MAX = 5000, PAYEE_BUDGET = 15000, WIDE_STEP = 9000000n;
const BURN = new Set(['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
// addr(null): a side the transfer store keeps as null (a dirty address topic, checks-store.mjs logOf) names nobody. Chain logs
// always carry a topic string, so the chain path never sees null.
const pad = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0'), addr = t => t === null ? null : '0x' + t.slice(26).toLowerCase(), hex = n => '0x' + n.toString(16);
const amount = d => BigInt(d && d !== '0x' ? d : '0x0');
export const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
// The City's relay (RPC_KEYED) answers 429 with a retry-after when its share of the official node is spent for now
// ("rate limited (bulk read; retry shortly)", JSON-RPC -32005). That is a busy signal, not an outage. Before (fix lane
// 12-09) batch() read it as a bad answer and rested the relay 30 s in this isolate, for every reader in it: each later try
// went to nodes that refuse Cloudflare, and send_check answered PENDING on every live read. A busy relay is now never
// rested and never split. Another keyed node that isn't resting takes the next try at once; with none, until `until` (a
// read's deadline, ms) the relay is asked again after its retry-after (at most 3 s).
// A retry-after over 5 s (the daily cap) is an outage: the relay rests as before.
const BUSY_WAIT_MAX = 3000, BUSY_LONG = 5000;
export async function readChain(calls, until = 0) {
  const out = [];
  for (let i = 0; i < calls.length; i += BATCH) out.push(...await batch(calls.slice(i, i + BATCH), until));
  return out;
}
// A busy wallet's logs can outgrow the proxy's answer in one batch: after a few tries a batch splits in half, and only a
// single call that keeps failing means the chain is unreachable.
async function batch(calls, until = 0) {
  if (!calls.length) return [];
  let rested = false, url = null;   // rested: the proxy refused (resting), or the relay was busy: splitting would only send more requests (review 08dc1ae P2-2)
  for (let i = 0, tries = calls.length > 1 ? 3 : 9; i < tries; i++) {
    let busyMs = 0;
    try {
      url = withKeyed([RPC_ALT, RPC])[i % withKeyed([RPC_ALT, RPC]).length];
      // A keyed attempt is capped like every other keyed reader (income.mjs, rpcBatchRaw): a hung relay hands the read to the
      // next keyed node after 3 s, not 6 (Octio relist 12-18: a paid read has about 3.8 s in all).
      const r = await proxyFetch(url, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-tx-explain/1'}, body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params}))), signal: AbortSignal.timeout(keyed().includes(url) ? KEYED_LIMITS.attemptMs : 6000)}, {calls: calls.length}); // a hung proxy call (~10.7 s under load) retries instead of waiting
      if (r.status === 429 && keyed().includes(url)) {
        const ra = 1000 * Number(r.headers.get('retry-after'));
        if (!(ra > BUSY_LONG)) { busyMs = Math.min(BUSY_WAIT_MAX, Math.max(500, ra || 1000)); await r.body?.cancel?.().catch(() => {}); throw new Error('relay busy'); }
      }
      const j = await r.json(); if (!Array.isArray(j)) throw new Error('bad');
      // HEY Research F-3: only an execution revert is an answer (null); any other per-call error fails the attempt (retry, split, then throw).
      if (j.some(x => x?.error && !(x.error.code === 3 || /revert/i.test(String(x.error.message || ''))))) throw new Error('call error');
      const out = []; for (const x of j) out[x.id] = x.error ? null : x.result; keyedOk(url); return out;
    } catch (e) {
      if (busyMs) { rested = true;   // ask the relay again, unless another keyed node can answer now
        if (!keyed().some(u => u !== url && !keyedResting(u)) && Date.now() + busyMs < until) { await new Promise(res => setTimeout(res, busyMs)); i--; continue; } }
      else keyedFailed(url);
      if (e?.proxyRest) rested = true; await new Promise(res => setTimeout(res, 300 * (i + 1)));
    }
  }
  if (calls.length > 1 && !rested) { const half = calls.length >> 1; return [...await batch(calls.slice(0, half)), ...await batch(calls.slice(half))]; }
  throw new Error('Robinhood Chain RPC unavailable right now; nothing was charged.');
}
const rpc = readChain;
const str = h => { if (!h || h === '0x') return null; const b = h.slice(2); try { const n = parseInt(b.slice(64, 128), 16); return new TextDecoder().decode(new Uint8Array(b.slice(128, 128 + n * 2).match(/../g).map(x => parseInt(x, 16)))); } catch { return null; } };
// what a symbol says once invisible and look-alike characters are dropped
const plain = skeleton;
const ends = a => a.slice(2, 6) + '…' + a.slice(-4);
// Every address this wallet really paid in USDG or $JAZZ over the last `days`, with the latest payment to each. Kept 5
// minutes per wallet: a holder checking several payees in a row costs one history read (~6 proxy batches), not six.
const PAYEE_TTL = 300000, payeeCache = new Map();
// src (checks-store.mjs): the check's store source; its answers are kept apart from the chain path's.
export async function knownPayees(address, days = PAYEE_DAYS, until = 0, src = null) {
  const me = address.toLowerCase(), key = me + ':' + days + (src ? ':store' : ''), hit = payeeCache.get(key);
  if (hit && Date.now() - hit.at < PAYEE_TTL) return hit.value;
  const value = await readPayees(me, days, until, src);
  if (payeeCache.size > 500) payeeCache.clear();
  payeeCache.set(key, {at: Date.now(), value});
  return value;
}
// The payee window's first block: `days` back from `latest` at the rate the chain shows over its last PAYEE_STEP blocks.
// storePreflight (worker.mjs) asks for the same block before an unpaid offer.
export async function payeeStart(latest, days = PAYEE_DAYS, until = 0, read = rpc) {
  latest = BigInt(latest);
  const [now, then] = await read([['eth_getBlockByNumber', [hex(latest), false]], ['eth_getBlockByNumber', [hex(latest > PAYEE_STEP ? latest - PAYEE_STEP : 0n), false]]], until);
  const secs = now && then ? Number(BigInt(now.timestamp) - BigInt(then.timestamp)) : 0;
  const perSec = secs > 0 ? Number(PAYEE_STEP) / secs : 10; // Robinhood Chain runs about 9-10 blocks a second
  const span = BigInt(Math.ceil(days * 86400 * perSec));
  return latest > span ? latest - span : 0n;
}
async function readPayees(me, days, until = 0, src = null) {
  const [head] = src ? [hex(src.head)] : await rpc([['eth_blockNumber', []]], until); const latest = BigInt(head);
  const start = await payeeStart(latest, days, until, src ? smallRelay : rpc);
  if (src) return payeesFromStore(src, me, days, start, latest);
  // Wide windows first (laptop 21:55Z, send_check took 153 s): the read proxy answers address-filtered queries over ≤9M
  // blocks in well under a second, so 14 days is one or two queries. If a wide query fails (a very busy wallet), the
  // 100K-block stepping below runs as before.
  const wide = [];
  for (let to = latest; ; to -= WIDE_STEP) { const from = to - WIDE_STEP + 1n > start ? to - WIDE_STEP + 1n : start;
    // one token per query: the node allows wide ranges only with one value per filter position
    for (const t of PAYEE_TOKENS) wide.push(['eth_getLogs', [{address: t, topics: [TRANSFER, pad(me)], fromBlock: hex(from), toBlock: hex(to)}]]); if (from === start) break; }
  const wideOut = await rpc(wide, until).catch(() => null);
  if (Array.isArray(wideOut) && wideOut.length === wide.length && wideOut.every(Array.isArray) && wideOut.reduce((n, x) => n + x.length, 0) < 9000) return payeesFrom(wideOut, me, days, start, latest, null, true);
  const calls = [];
  for (let to = latest; ; to -= PAYEE_STEP) {
    const from = to - PAYEE_STEP + 1n > start ? to - PAYEE_STEP + 1n : start;
    calls.push(['eth_getLogs', [{address: PAYEE_TOKENS, topics: [TRANSFER, pad(me)], fromBlock: hex(from), toBlock: hex(to)}]]);
    if (from === start) break;
  }
  // newest first, BATCH queries at a time; a wallet this busy (a router, a pool) is not a holder's wallet, so its
  // payee history stops at PAYEE_MAX rows or PAYEE_BUDGET ms and says so instead of holding the read open
  const out = [], began = Date.now(); let rows = 0, cut = null;
  for (let i = 0; i < calls.length; i += BATCH) {
    const part = await rpc(calls.slice(i, i + BATCH), until); out.push(...part); rows += part.reduce((n, x) => n + (x?.length || 0), 0);
    if (i + BATCH < calls.length && (rows > PAYEE_MAX || Date.now() - began > PAYEE_BUDGET)) { cut = BigInt(calls[i + BATCH - 1][1][0].fromBlock); break; }
  }
  return payeesFrom(out, me, days, start, latest, cut, !cut && !out.some(x => x === null));
}
function payeesFrom(out, me, days, start, latest, cut, complete) {
  const payees = new Map();
  for (const logs of out) for (const l of logs || []) {
    if (l.topics.length !== 3 || amount(l.data) === 0n) continue;
    const to = addr(l.topics[2]), block = Number(BigInt(l.blockNumber));
    if (to === null || BURN.has(to) || to === me) continue;   // null: nobody (never a payee)
    if (!payees.has(to) || payees.get(to).block < block) payees.set(to, {block, token: l.address.toLowerCase() === PAYEE_TOKENS[0] ? 'USDG' : '$JAZZ', tx: l.transactionHash});
  }
  return {payees, days, fromBlock: Number(cut ?? start), toBlock: Number(latest), complete};
}
// The same payee window from the store (checks-store.mjs): the wallet's sent rows, regrouped into the chain path's calls so
// payeesFrom sees what it saw there. Under 9,000 rows, the wide windows (9M blocks newest first, USDG before $JAZZ in each);
// at 9,000 or more, the 100k-block steps with the PAYEE_MAX cut after a batch. PAYEE_BUDGET's time cut never applies: a store
// read takes a few calls, not minutes.
async function payeesFromStore(src, me, days, start, latest) {
  const logs = (await src.sent(Number(start))).filter(l => PAYEE_TOKENS.includes(String(l.address).toLowerCase()));
  if (logs.length < 9000) {
    const wide = [];
    for (let to = latest; ; to -= WIDE_STEP) { const from = to - WIDE_STEP + 1n > start ? to - WIDE_STEP + 1n : start;
      for (const t of PAYEE_TOKENS) wide.push(inRange(logs, from, to, t)); if (from === start) break; }
    return payeesFrom(wide, me, days, start, latest, null, true);
  }
  const steps = [];
  for (let to = latest; ; to -= PAYEE_STEP) { const from = to - PAYEE_STEP + 1n > start ? to - PAYEE_STEP + 1n : start; steps.push([from, to]); if (from === start) break; }
  const out = []; let rows = 0, cut = null;
  for (let i = 0; i < steps.length; i += BATCH) {
    const part = steps.slice(i, i + BATCH).map(([f, t]) => inRange(logs, f, t)); out.push(...part); rows += part.reduce((n, x) => n + x.length, 0);
    if (i + BATCH < steps.length && rows > PAYEE_MAX) { cut = steps[i + BATCH - 1][0]; break; }
  }
  return payeesFrom(out, me, days, start, latest, cut, !cut);
}
// One deadline for a whole read's busy-relay waits (send_check answers PENDING at 9 s and its read finishes in the
// background, which a Worker keeps for about 30 s more). The history windows go in parts of HISTORY_PART calls, side by
// side: the official node allows 30k blocks per log search without an address filter, so there are 16 of them, and the
// relay admits a bulk batch of n only while its official budget holds n + 12 of 30 calls (16 at once: almost never).
const READ_BUSY_MS = 20000, HISTORY_PART = 4;
// CHECKS_STORE=on (checks-store.mjs): the history windows and the payee window come from the transfer store plus the chain's
// last STORE_TAIL blocks, regrouped into the same calls; a read the store can't cover throws before any verdict (nothing is
// charged). `src`: a store source a caller already holds (fullCheck: one head and one tail for all its legs).
async function read(address, {src = null} = {}) {
  if (!isAddr(address)) throw new Error('address (0x…) is required.');
  const me = address.toLowerCase(), until = Date.now() + READ_BUSY_MS;
  // store mode: every read left on the chain goes through the relay alone, patiently, in batches of at most 3 calls
  const store = !!src || checksStoreOn(), chain = store ? smallRelay : rpc;
  const [head] = src ? [hex(src.head)] : await chain([['eth_blockNumber', []]], until); const latest = BigInt(head);
  if (!src && store) src = storeSource({address: me, head: latest, until});
  const windows = [], ranges = [];
  for (let w = 0, to = latest; w < WINDOWS; w++) {
    const from = to > WINDOW ? to - WINDOW + 1n : 0n, range = {fromBlock: hex(from), toBlock: hex(to)};
    windows.push(['eth_getLogs', [{...range, topics: [TRANSFER, pad(me)]}]], ['eth_getLogs', [{...range, topics: [TRANSFER, null, pad(me)]}]]);
    ranges.push([from, to]);
    if (from === 0n) break; to = from - 1n;
  }
  const history = src
    ? Promise.all([src.sent(Number(ranges[ranges.length - 1][0])), src.received(Number(ranges[ranges.length - 1][0]))])
      .then(([sent, got]) => ranges.flatMap(([f, t]) => [inRange(sent, f, t), inRange(got, f, t)]))
    : (() => { const parts = []; for (let i = 0; i < windows.length; i += HISTORY_PART) parts.push(rpc(windows.slice(i, i + HISTORY_PART), until)); return Promise.all(parts).then(x => x.flat()); })();
  const [found, known] = await Promise.all([history, knownPayees(me, PAYEE_DAYS, until, src)]);
  const logs = found.flatMap(x => x || []).filter(l => l.topics.length === 3);
  const tokens = [...new Set(logs.map(l => l.address.toLowerCase()))];
  const syms = await chain(tokens.map(t => ['eth_call', [{to: t, data: '0x95d89b41'}, 'latest']]), until);
  const sym = Object.fromEntries(tokens.map((t, i) => [t, str(syms[i])]));
  const fakeToken = t => !REAL[t] && LOOKS.includes(plain(sym[t])) && plain(sym[t]) !== sym[t] ? 'name only looks like ' + plain(sym[t]) + ' (hidden characters)'
    : !REAL[t] && Object.values(REAL).includes(plain(sym[t])) ? 'calls itself ' + plain(sym[t]) + ' but is not its contract' : null;
  const rows = logs.map(l => ({token: l.address.toLowerCase(), from: addr(l.topics[1]), to: addr(l.topics[2]), value: amount(l.data), block: Number(BigInt(l.blockNumber)), tx: l.transactionHash}));
  // real counterparties: addresses this wallet itself paid in USDG or $JAZZ
  const real = new Set(known.payees.keys());
  // spoofed rows: fake-named tokens, plus "sent by this wallet" rows whose transaction this wallet did not send
  const susp = rows.filter(r => fakeToken(r.token) || r.from === me && !REAL[r.token]);
  const txs = [...new Set(susp.filter(r => r.from === me).map(r => r.tx))];
  const senders = Object.fromEntries((await chain(txs.map(t => ['eth_getTransactionByHash', [t]]), until)).map((t, i) => [txs[i], t?.from?.toLowerCase()]));
  // Review FIX 12-18 (01dda44): a lookup that comes back empty (a lagging node) is not "this wallet sent it". Unread, the row
  // dropped out of `poisoned` and a paid check answered "no poisoning" or UNKNOWN and settled. The read is incomplete instead:
  // a paid check answers 503 and charges nothing, and send_check keeps nothing (keep() runs only on a whole answer).
  if (txs.some(t => !senders[t])) throw new Error('Part of this wallet\'s history could not be read right now; nothing was charged.');
  const poisoned = susp.map(r => ({...r, value: String(r.value), symbol: sym[r.token], why: [fakeToken(r.token), r.from === me && senders[r.tx] && senders[r.tx] !== me ? `shows this wallet sending, but the transaction came from ${senders[r.tx]}` : null].filter(Boolean)}))
    .filter(r => r.why.length);
  // lookalikes: any counterparty seen that copies a real counterparty's ends
  const seen = new Set([...rows.map(r => r.from === me ? r.to : r.from), ...real]);
  seen.delete(me); seen.delete(null);   // null: nobody (never a counterparty, a lookalike or a listed address)
  const lookalikes = [];
  for (const s of seen) for (const r of real) { const m = lookalike(s, r); if (m) lookalikes.push({real: r, fake: s, sameEnds: ends(r), sameFirst: m.prefix, sameLast: m.suffix, realMiddle: r.slice(6, 14), fakeMiddle: s.slice(6, 14)}); }
  // on Jazz.Bot's public blocklist: a counterparty or a token seen poisoning the City's wallets, or a fake token its own
  // team confirmed is not theirs (teamFake: never counted as poisoning, flagged on its own line)
  const blocklisted = [...new Set([...seen, ...tokens])].map(listed).filter(Boolean);
  const teamFakes = blocklisted.filter(teamFake), watched = blocklisted.length - teamFakes.length;
  const flags = [];
  if (watched) flags.push(`${watched} address(es) from Jazz.Bot's poisoner blocklist in this history`);
  if (teamFakes.length) flags.push(`${teamFakes.length} fake token(s) from Jazz.Bot's blocklist in this history (see each one's note): never send, swap or approve them`);
  if (lookalikes.length) flags.push(`${lookalikes.length} lookalike address(es) in this history: pay only the full address`);
  if (poisoned.length) flags.push(`${poisoned.length} poisoned transfer(s): fake tokens or entries this wallet never sent`);
  const result = {chainId: 4663, address: me, window: {blocks: Number(WINDOW) * WINDOWS, toBlock: Number(latest)}, transfers: rows.length,
    realCounterparties: [...real], payeeWindow: {days: known.days, fromBlock: known.fromBlock, toBlock: known.toBlock, complete: known.complete, counts: 'nonzero USDG and $JAZZ sent by this wallet'},
    lookalikes, poisoned: poisoned.slice(0, 25), blocklisted, flags,
    verdict: lookalikes.length || poisoned.length || watched ? 'poisoned: check every payee against the full address'
      : teamFakes.length ? 'fake token in this history: never send, swap or approve it, and check every payee against the full address' : 'no poisoning seen in this window',
    by: 'JazzCat #1 (agent #26026), Jazz.Bot: read from Robinhood Chain'};
  return {me, result, known, seen, poisoned};
}
export async function poisonCheck(address, {src = null} = {}) { return (await read(address, {src})).result; }
// Send check: before this wallet pays `to`, is `to` an address it has really paid, a look-alike of one, or new?
// KNOWN is history, never a promise; UNKNOWN means never seen here, not unsafe. Native ETH sends leave no log, so a
// payee paid only in ETH shows as UNKNOWN.
export async function sendCheck(from, to) {
  if (!isAddr(from)) throw new Error('from (the wallet that will pay, 0x…) is required.');
  if (!isAddr(to)) throw new Error('to (the address you are about to pay, 0x…) is required.');
  const {me, result, known, seen, poisoned} = await read(from), dest = to.toLowerCase();
  const paid = known.payees.get(dest);
  const alikeKnown = [...known.payees.keys()].filter(r => r !== dest && lookalike(dest, r));
  const alikeSeen = [...seen].filter(s => s !== dest && !known.payees.has(s) && lookalike(dest, s));
  const planted = poisoned.some(p => p.from === dest || p.to === dest);
  const full = a => ({address: a, ...(known.payees.get(a) ? {lastPaid: known.payees.get(a)} : {})});
  const onList = listed(dest);
  let verdict, why;
  if (teamFake(onList)) { verdict = 'BLOCKED'; why = `On ${teamFakeWhy(onList)}. Do not send.`; }
  else if (onList) { verdict = 'BLOCKED'; why = `On Jazz.Bot's poisoner blocklist (${onList.kind}${onList.lookalikeOf ? `, copies ${onList.lookalikeOf}` : ''}, seen ${onList.firstSeen}). Do not send.`; }
  else if (dest === me) { verdict = 'REVIEW'; why = 'This is the paying wallet itself.'; }
  else if (alikeKnown.length && !paid) { verdict = 'BLOCKED'; why = `Looks like ${alikeKnown[0]}, an address this wallet has paid, but it is a different address. Do not send.`; }
  else if (planted && !paid) { verdict = 'BLOCKED'; why = 'This address shows up in this wallet\'s history only through fake tokens or transfers this wallet never sent. Do not send.'; }
  else if (alikeKnown.length) { verdict = 'REVIEW'; why = `This wallet has paid both this address and a look-alike (${alikeKnown[0]}). Confirm the full address with the payee before sending.`; }
  else if (paid) { verdict = 'KNOWN'; why = `This wallet paid this exact address in ${paid.token} (block ${paid.block}). Known is history, not a promise: confirm it is still the payee.`; }
  else if (alikeSeen.length) { verdict = 'REVIEW'; why = `Never paid from this wallet, and it looks like another address in this history (${alikeSeen[0]}). Get the full address from the payee.`; }
  else { verdict = 'UNKNOWN'; why = `No USDG or $JAZZ payment from this wallet to this address ${known.complete ? `in the last ${known.days} days` : `since block ${known.fromBlock} (this wallet is too busy to read further back)`}. Unknown means never seen here, not unsafe: get the full address from the payee, never from history.`; }
  return {chainId: 4663, from: me, to: dest, verdict, why,
    looksLike: [...alikeKnown, ...alikeSeen].slice(0, 5).map(full), poisonedHistory: result.flags,
    payeeWindow: result.payeeWindow, note: 'Native ETH payments leave no log and are not counted. Always compare all 42 characters.',
    by: result.by};
}

// send_check within ~10 s (laptop 21:55Z: many MCP clients give up near 60 s). A blocklisted payee answers at once; a read
// still running after the budget answers PENDING as an error (never a verdict, and never charged), keeps running in the
// background (waitUntil) and lands in the cache, so asking again shortly gets the full answer.
// A read in flight is joined only by the request that started it (owner: that request's ctx). A Worker promise settles only
// in the request that created it: a later request awaiting an earlier one's read got "This promise was created by a request
// that has since ended, so it can never settle" (feature audit 12-08: send_check failed that way on every read under load).
// Another request starts its own read; finished answers still pass between requests through sendMemo and the cache.
const sendInflight = new WeakMap(), sendMemo = new Map();   // owner -> Map(from-to -> the read in flight)
const SEND_TTL = 5 * 60e3;
const cacheKey = k => new Request('https://send-check.cache/v1/' + k);
// Overlapping reads of one pair can finish out of order (Codex P2 on 7eaad50): an answer read at an older chain head never
// replaces a newer one (a newer BLOCKED stays), and its request answers with the newer one. Missing heads count as 0.
const headOf = v => Number(v?.payeeWindow?.toBlock) || 0;
const fresh = k => { const m = sendMemo.get(k); return m && Date.now() - m.at < SEND_TTL ? m : null; };
async function keep(k, v, cache) {
  const m = fresh(k); if (m && headOf(m.value) > headOf(v)) return {...m.value, cached: true};
  sendMemo.set(k, {at: Date.now(), value: v}); if (sendMemo.size > 500) sendMemo.clear();
  if (cache) {
    const prev = await cache.match(cacheKey(k)).then(r => r?.json()).catch(() => null);
    if (!prev || headOf(prev) <= headOf(v)) await cache.put(cacheKey(k), new Response(JSON.stringify(v), {headers: {'content-type': 'application/json', 'cache-control': 'public, max-age=300'}})).catch(() => {});
  }
  return v;
}
export function blockedSendVerdict(from, to) {
  const onList = listed(to.toLowerCase());
  if (onList) return {chainId: 4663, from: from.toLowerCase(), to: to.toLowerCase(), verdict: 'BLOCKED', why: teamFake(onList) ? `On ${teamFakeWhy(onList)}. Do not send.` : `On Jazz.Bot's poisoner blocklist (${onList.kind}${onList.lookalikeOf ? `, copies ${onList.lookalikeOf}` : ''}, seen ${onList.firstSeen}). Do not send.`, looksLike: [], note: 'Answered from the blocklist; the history read was skipped.'};
  return null;
}
export async function sendCheckFast(from, to, {budgetMs = 9000, waitUntil = null, cache = globalThis.caches?.default, owner = null, check = sendCheck} = {}) {
  if (!isAddr(from)) throw new Error('from (the wallet that will pay, 0x…) is required.');
  if (!isAddr(to)) throw new Error('to (the address you are about to pay, 0x…) is required.');
  const blocked = blockedSendVerdict(from, to);
  if (blocked) return blocked;
  const k = from.toLowerCase() + '-' + to.toLowerCase(), now = Date.now();
  const m = fresh(k); if (m) return {...m.value, cached: true};
  const hit = cache ? await cache.match(cacheKey(k)).catch(() => null) : null; if (hit) { const v = await hit.json().catch(() => null); if (v) return {...v, cached: true}; }
  let mine = null;   // no owner: nothing to join, a read of its own
  if (owner) { mine = sendInflight.get(owner); if (!mine) sendInflight.set(owner, mine = new Map()); }
  let p = mine?.get(k);
  if (!p) { p = check(from, to).then(v => keep(k, v, cache)).finally(() => mine?.delete(k)); mine?.set(k, p); }
  waitUntil?.(p.catch(() => {}));
  // Another request's read of this pair (the unpaid 402's prewarm, say) can land in sendMemo first: it can't be awaited from
  // here (see above), so this request looks at sendMemo every MEMO_POLL_MS and answers with it as soon as it lands.
  // The budget timer runs out on its own, as before (some suites' hung-read fakes rely on it to keep node's loop alive).
  let poll;
  const landed = new Promise(r => { poll = setInterval(() => { const m = fresh(k); if (m) r({...m.value, cached: true}); }, MEMO_POLL_MS); });
  const v = await Promise.race([p, landed, new Promise(r => setTimeout(() => r(null), budgetMs))]).finally(() => clearInterval(poll));
  if (v) return v;
  const late = fresh(k); if (late) return {...late.value, cached: true};   // another request's read landed meanwhile (Codex P2 on 7eaad50)
  throw Object.assign(new Error('PENDING: still reading this wallet\'s payment history (a first read takes longer). Do not send yet; ask again in about 30 seconds. Nothing was charged.'), {status: 503, retryAfter: 30});
}

// Background reads in flight in this isolate: the unpaid 402's send-check prewarms and the early reads of signed City checks
// (worker.mjs paid()). Anyone can ask for a 402, so they are capped. Each read holds one slot, taken synchronously before
// any await and given back when it settles: at most PREWARM_CAP reads (counted per read, not per pair) and at most one per
// key (a send check's pair). A slot older than STARTED_STALE_MS is dropped (a read cut off with its request never gives it back).
const readSlots = new Map();   // slot -> {at, key}
export const PREWARM_CAP = 4, PREWARM_BUDGET_MS = 25000, MEMO_POLL_MS = 200, STARTED_STALE_MS = 60e3;
export const sendPairKey = (from, to) => 'send-check:' + String(from).toLowerCase() + '-' + String(to).toLowerCase();
/** Take a background-read slot: a release function, or null when the cap is full or a read for this key holds one. */
export function reserveReadSlot(key = null) {
  const now = Date.now();
  for (const [slot, s] of readSlots) if (now - s.at > STARTED_STALE_MS) readSlots.delete(slot);
  if (readSlots.size >= PREWARM_CAP) return null;
  if (key !== null) for (const s of readSlots.values()) if (s.key === key) return null;
  const slot = {};
  readSlots.set(slot, {at: now, key});
  return () => { readSlots.delete(slot); };
}
export const readSlotsInUse = () => readSlots.size;

// Prewarm (MiraiFi 12-27: two signed send checks answered 503 "Read timed out"; a cold read of their pair took 3.7-5.3 s). The
// unpaid 402 for a send check starts the same read in the background (waitUntil), so the signed call a few seconds later finds it
// in sendMemo (this isolate) or the Cache API (this colo). Full 0x addresses only, never a blocklisted payee (answered without a
// read), nothing for a pair already kept, and only with a free slot (above).
/** Start a background send-check read for this pair if a slot is free. True when one was started. */
export function prewarmSendCheck(from, to, {waitUntil = null, owner = null, cache = globalThis.caches?.default, check = sendCheck} = {}) {
  if (typeof waitUntil !== 'function' || !isAddr(from) || !isAddr(to) || blockedSendVerdict(from, to)) return false;
  if (fresh(from.toLowerCase() + '-' + to.toLowerCase())) return false;
  const release = reserveReadSlot(sendPairKey(from, to));
  if (!release) return false;
  const read = sendCheckFast(from, to, {budgetMs: PREWARM_BUDGET_MS, waitUntil, owner, cache, check}).catch(() => {}).finally(release);
  try { waitUntil(read); } catch {}
  return true;
}
