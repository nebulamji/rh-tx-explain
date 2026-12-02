import {proxyFetch} from './read-proxy.mjs';
import {readDeadline} from './read-deadline.mjs';
import {readCapped} from './agent-title.mjs';

// Title for AI agents (KB 11-24): keep the stored core title of every ERC-8004 agent on Robinhood Chain current.
// Each round re-reads the stalest agents, plus any new ones past the highest stored id, in Multicall3 batches:
// holder, agent wallet, controller (DoJ Standard No. 1), and the wallet's ETH, USDG and $JAZZ. Holds no key, signs nothing.
const MC = '0xca11bde05977b3631167028862be2a173976ca11', REG = '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432';
const RES = '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
// ERC-8217 adapter (Unruggable): it holds the identities it binds to a token; the agent's wallet is that token's own.
const BINDER = '0x000000009d62675362a58911e3f32fecf46f5e18', REG6551 = '0x000000006551c19487814612e58fe06813775758', ACCOUNT_V3 = '0x41c8f39463a868d3a88af00cd0fe7102f30e44ec';
export const PER_ROUND = 900, NEW_PER_ROUND = 200, BATCH = 150;
const word = v => BigInt(v).toString(16).padStart(64, '0'), addr = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

// aggregate3((address target, bool allowFailure, bytes callData)[]) with allowFailure on every call.
export function encodeAggregate3(calls) {
  const bodies = calls.map(([to, data]) => { const d = data.replace(/^0x/, ''), len = d.length / 2, pad = d.padEnd(Math.ceil(len / 32) * 64, '0');
    return addr(to) + word(1) + word(96) + word(len) + pad; });
  let off = calls.length * 32; const heads = bodies.map(b => { const h = word(off); off += b.length / 2; return h; });
  return '0x82ad56cb' + word(32) + word(calls.length) + heads.join('') + bodies.join('');
}
// (bool success, bytes returnData)[] -> [{ok, data}] with data as hex without 0x.
export function decodeAggregate3(hex) {
  const h = hex.replace(/^0x/, ''), at = i => BigInt('0x' + h.slice(i * 64, i * 64 + 64));
  const base = Number(at(0)) / 32, n = Number(at(base)), out = [];
  for (let i = 0; i < n; i++) {
    const p = base + 1 + Number(at(base + 1 + i)) / 32, ok = at(p) === 1n, dAt = p + Number(at(p + 1)) / 32, len = Number(at(dAt));
    out.push({ok, data: h.slice((dAt + 1) * 64, (dAt + 1) * 64 + len * 2)});
  }
  return out;
}
const wordAt = (d, i) => d.slice(i * 64, i * 64 + 64), asAddr = w => '0x' + w.slice(24), asInt = w => BigInt('0x' + (w || '0'));
const checksumless = a => a.toLowerCase();

// Read core titles for ids. call(to, data) -> hex result of eth_call.
export async function readCore(ids, call) {
  const out = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const r1 = decodeAggregate3(await call(MC, encodeAggregate3(chunk.flatMap(id => [[REG, '0x6352211e' + word(id)], [REG, '0x00339509' + word(id)], [RES, '0x3cfd6383' + word(id)]]))));
    const rows = chunk.map((id, k) => {
      const [o, w, c] = r1.slice(k * 3, k * 3 + 3);
      if (!o?.ok || o.data.length < 64) return {id, missing: true};
      const owner = asAddr(wordAt(o.data, 0)), aw = w?.ok && w.data.length >= 64 ? asAddr(wordAt(w.data, 0)) : null;
      const wallet = aw && !/^0x0{40}$/.test(aw) ? aw : owner;
      const control = c?.ok && c.data.length >= 256 ? {root: asAddr(wordAt(c.data, 0)), depth: Number(asInt(wordAt(c.data, 2))), guarded: asInt(wordAt(c.data, 3)) === 1n} : null;
      return {id, owner, wallet, separate: wallet !== owner, control};
    });
    // Bound agents: the wallet is the bound token's own (walletOf on the collection, else its ERC-6551 AccountV3 account).
    const bound = rows.filter(r => !r.missing && r.owner === BINDER);
    if (bound.length) {
      const b = decodeAggregate3(await call(MC, encodeAggregate3(bound.map(r => [BINDER, '0x4d69ebc2' + word(r.id)]))));
      const tok = b.map(x => x?.ok && x.data.length >= 192 && asInt(wordAt(x.data, 0)) === 0n ? {coll: asAddr(wordAt(x.data, 1)), tokenId: asInt(wordAt(x.data, 2))} : null); // ERC-721 only
      const has = bound.map((r, k) => [r, tok[k]]).filter(([, t]) => t);
      const w = has.length ? decodeAggregate3(await call(MC, encodeAggregate3(has.flatMap(([, t]) => [[t.coll, '0xe0fa88e1' + word(t.tokenId)],
        [REG6551, '0x246a0021' + addr(ACCOUNT_V3) + word(0) + word(4663) + addr(t.coll) + word(t.tokenId)]])))) : [];
      has.forEach(([r, t], k) => { const [x, y] = w.slice(k * 2, k * 2 + 2), ok = v => v?.ok && v.data.length >= 64 && !/^0+$/.test(v.data.slice(0, 64));
        const wallet = ok(x) ? asAddr(wordAt(x.data, 0)) : ok(y) ? asAddr(wordAt(y.data, 0)) : null;
        if (wallet) { r.wallet = wallet; r.separate = true; r.bound = {collection: t.coll, tokenId: String(t.tokenId)}; } });
    }
    const live = rows.filter(r => !r.missing);
    if (live.length) {
      const r2 = decodeAggregate3(await call(MC, encodeAggregate3(live.flatMap(r => [[MC, '0x4d2301cc' + addr(r.wallet)], [USDG, '0x70a08231' + addr(r.wallet)], [JAZZ, '0x70a08231' + addr(r.wallet)]]))));
      live.forEach((r, k) => { const [e, u, j] = r2.slice(k * 3, k * 3 + 3); const v = x => x?.ok && x.data.length >= 64 ? String(asInt(wordAt(x.data, 0))) : null;
        r.eth = v(e); r.usdg = v(u); r.jazz = v(j); });
    }
    out.push(...rows);
  }
  return out;
}

const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
async function publicCall(to, data) {
  for (const u of RPCS) {
    try { const j = await (await fetch(u, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to, data}, 'latest']})})).json();
      if (j.result) return j.result; } catch {}
  }
  throw Error('no RPC answered');
}
export async function refreshTitles(env, {call = publicCall, read = ids => readCore(ids, call), now = Date.now()} = {}) {
  const db = env.QDB; if (!db) return {error: 'no city database bound'};
  const stale = (await db.prepare(`SELECT id FROM agent_core ORDER BY observed LIMIT ${PER_ROUND}`).all()).results.map(r => r.id);
  const max = (await db.prepare('SELECT MAX(id) m FROM agent_core').first())?.m || 0;
  const fresh = Array.from({length: NEW_PER_ROUND}, (_, i) => max + 1 + i);
  const rows = await read([...stale, ...fresh]);
  const found = rows.filter(r => !r.missing && (stale.includes(r.id) || r.id <= max + NEW_PER_ROUND));
  // New ids count only up to the first missing one; registrations are sequential.
  const firstGap = rows.find(r => r.missing && r.id > max)?.id ?? Infinity;
  const keep = found.filter(r => r.id <= max || r.id < firstGap);
  const stmt = db.prepare('INSERT OR REPLACE INTO agent_core (id,owner,wallet,separate_wallet,control_root,control_depth,guarded,eth,usdg,jazz,observed) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const writes = keep.map(r => stmt.bind(r.id, r.owner, r.wallet, r.separate ? 1 : 0, r.control?.root ?? null, r.control?.depth ?? null, r.control?.guarded ? 1 : 0, r.eth, r.usdg, r.jazz, now));
  for (let i = 0; i < writes.length; i += 100) await db.batch(writes.slice(i, i + 100));
  return {refreshed: keep.filter(r => r.id <= max).length, added: keep.filter(r => r.id > max).length, highest: Math.max(max, ...keep.map(r => r.id))};
}

// Chain of title: append ERC-8004 identity transfers since the stored cursor. A transfer from a known registrar is the
// handoff of a new agent to its first holder; anything else is a change of hands.
export const REGISTRARS = new Set(["0x103040545ac5031a11e8c03dd11324c7333a13c7", "0x3c7d246e1a2eaaa6a6002cf503315152068f055e", "0x4e48859094f1b746682ceed90b1388e16933eb14", "0x62d304d1df6b102c43470a4b27f53bc4c009575c", "0x830a8b346acae3f16c396be3725267b075fc08b3", "0xafe3f3ad96710fdad753a6c8641011f8fcb904e6", "0xdc7a139c58701faac4b1c0b209989f1230ae5489", "0xe6942c8bf6cdb60dcc9d105265a0fd1297b61d38"]);
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', MAX_SPAN = 200000, HANDOFF_BLOCKS = 100;
const LOG_RPCS = ['https://njc-read-proxy.vercel.app/api/rpc', 'https://rpc.mainnet.chain.robinhood.com'];
async function rpcAny(method, params) {
  for (const u of LOG_RPCS) {
    try { const j = await (await proxyFetch(u, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}), signal: AbortSignal.timeout(25000)})).json();
      if (j.result !== undefined) return j.result; } catch {}
  }
  throw Error('no RPC answered ' + method);
}
export const classify = from => REGISTRARS.has(from) ? 'handoff' : 'transfer';
export async function appendTransfers(env, {rpc = rpcAny} = {}) {
  const db = env.QDB; if (!db) return {error: 'no city database bound'};
  const cur = Number((await db.prepare("SELECT v FROM title_meta WHERE k='transfers_cursor'").first().catch(() => null))?.v || 0);
  if (!cur) return {skipped: 'no cursor'};
  const head = parseInt(await rpc('eth_blockNumber', []), 16), to = Math.min(head, cur + MAX_SPAN);
  if (to <= cur) return {from: cur, to, added: 0};
  const logs = await rpc('eth_getLogs', [{address: REG, topics: [TRANSFER], fromBlock: '0x' + (cur + 1).toString(16), toBlock: '0x' + to.toString(16)}]);
  const all = logs.map(l => ({id: Number(BigInt(l.topics[3])), block: parseInt(l.blockNumber, 16), tx: l.transactionHash, from: '0x' + l.topics[1].slice(26), to: '0x' + l.topics[2].slice(26)}));
  // A new registrar shows up as mint-then-transfer: the mint's recipient hands the agent on within a few blocks.
  const minted = new Map(all.filter(r => /^0x0{40}$/.test(r.from)).map(r => [r.id, r]));
  const rows = all.filter(r => !/^0x0{40}$/.test(r.from)).map(r => { const m = minted.get(r.id);
    return {...r, handoff: REGISTRARS.has(r.from) || (!!m && m.to === r.from && r.block - m.block <= HANDOFF_BLOCKS)}; });
  const stmt = db.prepare('INSERT OR REPLACE INTO agent_transfers (id,block,tx,from_addr,to_addr,kind) VALUES (?,?,?,?,?,?)');
  const writes = rows.map(r => stmt.bind(r.id, r.block, r.tx, r.from, r.to, r.handoff ? 'handoff' : 'transfer'));
  writes.push(db.prepare("INSERT OR REPLACE INTO title_meta (k,v) VALUES ('transfers_cursor',?)").bind(String(to)));
  for (let i = 0; i < writes.length; i += 100) await db.batch(writes.slice(i, i + 100));
  return {from: cur + 1, to, added: rows.length, changesOfHands: rows.filter(r => !r.handoff).length};
}

// Price at transfer: for each change of hands not yet read, the ETH its transaction sent and the USDG paid in it by the
// transaction's sender or by the agent's new holder. 90% of changes of hands so far moved no money; this is the record
// of the ones that did. Reads 20 transactions per round, newest first, so the history fills in over a few hours.
const USDG_TOPIC = USDG, PRICE_PER_ROUND = 20;
export function moneyIn(tx, receipt, newHolder) {
  const payers = new Set([String(tx?.from || '').toLowerCase(), String(newHolder || '').toLowerCase()]);
  let usdg = 0n;
  for (const l of receipt?.logs || []) {
    if (String(l.address).toLowerCase() !== USDG_TOPIC || l.topics?.[0] !== TRANSFER || l.topics.length !== 3) continue;
    if (payers.has('0x' + l.topics[1].slice(26).toLowerCase())) usdg += BigInt(l.data === '0x' ? 0 : l.data);
  }
  return {ethWei: tx?.value ? BigInt(tx.value).toString() : '0', usdgPaid: usdg.toString()};
}
export async function priceTransfers(env, {rpc = rpcAny} = {}) {
  const db = env.QDB; if (!db) return {error: 'no city database bound'};
  const rows = (await db.prepare(`SELECT tx, MIN(to_addr) holder FROM agent_transfers WHERE kind='transfer' AND priced IS NULL GROUP BY tx ORDER BY MAX(block) DESC LIMIT ${PRICE_PER_ROUND}`).all()).results || [];
  let priced = 0;
  for (const r of rows) {
    const [tx, rc] = await Promise.all([rpc('eth_getTransactionByHash', [r.tx]), rpc('eth_getTransactionReceipt', [r.tx])]).catch(() => [null, null]);
    if (!tx || !rc) continue; // read again next round
    const m = moneyIn(tx, rc, r.holder);
    await db.prepare('UPDATE agent_transfers SET eth_wei=?, usdg_paid=?, priced=1 WHERE tx=?').bind(m.ethWei, m.usdgPaid, r.tx).run();
    priced++;
  }
  return {read: rows.length, priced};
}

// Full observations live in the Pages database. Track only the public ID and last demand time.
export const FULL_TITLE_MAX_AGE_MS = 60 * 60_000;
export const REQUESTED_TITLE_MAX_AGE_MS = 24 * FULL_TITLE_MAX_AGE_MS;
const TITLE_DEMAND_WINDOW_MS = 7 * REQUESTED_TITLE_MAX_AGE_MS;
const REQUEST_RETRY_MS = 2 * 60_000;
const CRON_RETRY_MS = 30 * 60_000;
export const FULL_TITLES_PER_RUN = 4; // Start at rollback load until a deployed round confirms writes.
const TITLE_SPACING_MS = 15_000;
const CRON_WALL_MS = 8 * 60_000;
const TITLE_FETCH_MS = 50_000;

export async function noteTitleRead(db, id, now = Date.now()) {
  await db.prepare(`INSERT INTO title_meta (k,v) VALUES (?,?)
    ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(excluded.v AS INTEGER)>CAST(title_meta.v AS INTEGER)`)
    .bind(`full_title_read:${id}`, String(now)).run();
}

export async function localStoredTitle(db, id, now = Date.now()) {
  const row = await db.prepare('SELECT body, observed FROM agent_titles WHERE id=?').bind(id).first();
  if (!Number.isSafeInteger(row?.observed) || row.observed <= 0 || row.observed > now) return null;
  const title = JSON.parse(row.body);
  if (title?.schema !== 'njc-agent-title/v1' || title.chainId !== 4663 || title.agentId !== id || title.complete === false) return null;
  return {...title, stored: {observedAt: new Date(row.observed).toISOString(), ageMinutes: (now - row.observed) / 60_000, refreshing: false}};
}

async function claimTitleRefresh(db, id, now, retryMs, maxAgeMs) {
  const r = await db.prepare(`INSERT INTO title_meta (k,v)
    SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM agent_titles WHERE id=? AND observed>=?)
    ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(title_meta.v AS INTEGER)<=?`)
    .bind(`full_title_attempt:${id}`, String(now), id, now - maxAgeMs, now - retryMs).run();
  return r?.meta?.changes === 1;
}

async function fetchFreshTitle(id, fetcher, budget, now, requireReceipt = false) {
  return readDeadline(budget, async signal => {
    const nonce = requireReceipt ? crypto.randomUUID() : null;
    const url = `https://newjazzcity.pages.dev/api/public/agent?id=${id}&fresh=1`;
    let response;
    try {
      response = await fetcher(nonce ? url + '&refresh_id=' + nonce : url, {
        cache: 'no-store', redirect: 'manual', signal, headers: {accept: 'application/json'},
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      const status = error?.name === 'TypeError'
        ? error.message?.startsWith('Invalid redirect value') ? 'invalid-redirect-option' : 'fetch-type-error'
        : 'fetch-error';
      return {status, error};
    }
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      return {status: 'redirected'};
    }
    if (!response.headers.get('content-type')?.includes('application/json')) return {status: 'non-json'};
    const data = await readCapped(response), receipt = data?.refreshReceipt;
    if (response.status === 404) return {status: 'not-found'};
    if (response.status === 503 && !receipt) return {status: 'source-unavailable'};
    const observed = Date.parse(data?.observedAt);
    const live = data?.schema === 'njc-agent-title/v1' && data.chainId === 4663 && data.agentId === id &&
      data.complete === true && !data.stored && observed >= now - 60_000;
    if (!requireReceipt) return response.ok && live ? {status: 'live', title: data} : {status: 'invalid-title'};
    if (receipt?.id !== nonce || receipt?.agentId !== id) return {status: 'receipt-missing-or-mismatched'};
    if (receipt.status === 'incomplete') return {status: 'incomplete', missing: (Array.isArray(data.unavailable) ? data.unavailable : []).flatMap(source => {
      if (typeof source === 'string' && source.startsWith('Priors credit for agent ')) return ['credit'];
      return ['allowances', 'balances', 'control'].includes(source) ? [source] : [];
    })};
    if (receipt.status === 'store-unconfirmed') return {status: 'pages-write-unconfirmed'};
    if (!response.ok || receipt.status !== 'stored' || !live ||
        !Number.isSafeInteger(receipt.observed) || receipt.observed < observed) return {status: 'invalid-title'};
    const {refreshReceipt, ...title} = data;
    return {status: 'stored', observed, title};
  });
}

export async function refreshRequestedTitle(db, id, maxAgeMs = REQUESTED_TITLE_MAX_AGE_MS, {now = Date.now(), fetcher = globalThis.fetch, allowWithoutClaim = false} = {}) {
  const claimed = await claimTitleRefresh(db, id, now, REQUEST_RETRY_MS, maxAgeMs).catch(error => {
    if (allowWithoutClaim) return true;
    throw error;
  });
  if (!claimed) return null;
  return (await fetchFreshTitle(id, fetcher, allowWithoutClaim ? 45_000 : 27_000, now)).title ?? null;
}

function refreshError(stage, error) {
  const knownNames = ['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'RangeError', 'ReferenceError'];
  const name = knownNames.includes(error?.name) ? error.name : 'Error';
  // Exception text can quote response bodies or URLs. Keep actionable runtime messages without logging that data.
  const raw = typeof error?.message === 'string' ? error.message : '';
  let message = 'Unexpected exception. Original message withheld.';
  if (raw.startsWith('Invalid redirect value')) message = 'Invalid redirect value. Workers accepts follow or manual.';
  else if (raw.startsWith('Too many subrequests')) message = 'Too many subrequests.';
  else if (name === 'TimeoutError') message = 'Read timed out.';
  else if (name === 'AbortError') message = 'Read aborted.';
  else if (stage === 'response' && name === 'SyntaxError') message = 'Title response was not valid JSON.';
  else if (stage === 'fetch' && raw === 'Failed to fetch') message = raw;
  else if (['selection', 'claim', 'read-back'].includes(stage) && raw.startsWith('D1_ERROR')) message = 'D1 operation failed.';
  return {stage, name, message};
}

export async function refreshFullTitles(env, {fetcher = globalThis.fetch, now = Date.now(), clock = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  const db = env.QDB;
  if (!db) return {attempted: 0, refreshed: 0};
  const deadline = clock() + CRON_WALL_MS;
  // An unsuccessful source read rotates within its demand tier instead of camping at the head of the backlog.
  const selection = await Promise.resolve().then(() => db.prepare(`SELECT t.id FROM agent_titles t
    LEFT JOIN title_meta demand ON demand.k = 'full_title_read:' || t.id
    LEFT JOIN title_meta attempt ON attempt.k = 'full_title_attempt:' || t.id
    WHERE t.observed < ? AND (attempt.v IS NULL OR CAST(attempt.v AS INTEGER) <= ?)
    ORDER BY CASE WHEN CAST(demand.v AS INTEGER) >= ? THEN 0 ELSE 1 END,
      MAX(t.observed, COALESCE(CAST(attempt.v AS INTEGER), 0)), t.observed, t.id
    LIMIT ?`).bind(now - FULL_TITLE_MAX_AGE_MS, now - CRON_RETRY_MS, now - TITLE_DEMAND_WINDOW_MS, FULL_TITLES_PER_RUN).all()).catch(error => ({selectionError: refreshError('selection', error)}));
  if (selection.selectionError) return {attempted: 0, refreshed: 0,
    failures: {'refresh-error': 1}, failureDetails: {'refresh-error': [selection.selectionError]}};
  const rows = selection.results || [];
  let attempted = 0, refreshed = 0, nextStart = 0;
  const failures = {}, exceptions = [];
  const count = reason => { failures[reason] = (failures[reason] ?? 0) + 1; };
  for (const {id} of rows) {
    if (!Number.isSafeInteger(id) || id < 1) continue;
    if (Math.max(nextStart, clock()) + TITLE_FETCH_MS > deadline) break;
    const delay = nextStart - clock();
    if (delay > 0) await pause(delay);
    let failureStage = 'claim';
    try {
      const started = Math.max(now, clock());
      if (!await claimTitleRefresh(db, id, started, CRON_RETRY_MS, FULL_TITLE_MAX_AGE_MS)) continue;
      attempted++;
      nextStart = clock() + TITLE_SPACING_MS;
      failureStage = 'response';
      const result = await fetchFreshTitle(id, fetcher, TITLE_FETCH_MS, started, true);
      if (result.status === 'stored') {
        failureStage = 'read-back';
        const primary = db.withSession?.('first-primary') ?? db;
        const saved = await primary.prepare('SELECT observed FROM agent_titles WHERE id=?').bind(id).first();
        if (saved?.observed >= result.observed) refreshed++;
        else count('worker-write-unconfirmed');
      } else {
        count(result.status);
        if ('error' in result) exceptions.push(refreshError('fetch', result.error));
        for (const source of new Set(result.missing)) count('missing-' + source);
      }
    } catch (error) {
      count(error?.name === 'TimeoutError' ? 'timeout' : failureStage + '-error');
      exceptions.push(refreshError(failureStage, error));
    }
  }
  if (exceptions.length) failures['refresh-error'] = exceptions.length;
  return {attempted, refreshed, ...(Object.keys(failures).length ? {failures} : {}),
    ...(exceptions.length ? {failureDetails: {'refresh-error': exceptions}} : {})};
}
