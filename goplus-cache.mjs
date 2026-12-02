// goplus-cache.mjs: R1's GoPlus answers, read on the box and pushed here signed (group-lab 12-02).
// Why: the worker can't reach GoPlus reliably from Cloudflare's shared egress (demand 4:47 AM ET: every non-$JAZZ buy was
// refused as "GoPlus did not answer", while the same call answers from the box), and KB's 2:47 rule is that workers read OUR
// feeds and caches, never vendor APIs. So the box (jc-jobs goplus/feed.mjs) reads GoPlus, paced, and pushes the rows; the
// buy gate (goplus-gate.mjs) reads them here first.
//   POST /goplus/push    from the box, signed like index's snapshots: x-index-ts (unix s, ±5 min) and
//                        x-index-sig = hex HMAC-SHA256(INDEX_PUSH_KEY, ts + "|goplus-push|" + sha256hex(body));
//                        body {v: 1, kind: 'njc-goplus', at, rows: [{chainId, token, checkedAt, row}]} (at most 200 rows)
//   GET  /goplus/wanted  from the box, signed the same way over an empty body (name "goplus-wanted"): the tokens a buy
//                        asked for that had no fresh row, so the box checks them next
// KV (env.USAGE): goplus:<chain>:<token> = {checkedAt, row} (kept a day; fresh for FRESH_MS), goplus-want:<chain>:<token>
// (an hour, the want time as metadata), goplus-none:<chain>:<token> (15 minutes), and the want budgets' counters. Dark until INDEX_PUSH_KEY is set (index's open()): every path answers 404. Never serves a row to anyone.
import {verifyPush, open} from './index-snapshots.mjs';

export const FRESH_MS = 30 * 60e3;
export const MAX_ROWS = 200;
// review-2 5:28 P2: a public caller must not be able to keep another caller's token from being checked. So: a budget per
// caller (its client address, hashed; nothing raw is stored), a larger soft cap over all callers that only bounds KV writes,
// wants kept an hour, and the box serves them oldest first (goplus/feed.mjs), so a waiting want's wait is bounded by the
// wants ahead of it, never by how many arrive after.
// MAX_NEW_WANTS stays under what the box serves in a window (15 a run every 2 min, about 112 per 15 min: review-2 5:56 P3),
// so the queue can't outgrow service and a waiting want is read within about one window.
export const PER_CALLER_WANTS = 10, MAX_NEW_WANTS = 100, WANT_TTL = 3600;
const MAX_BODY = 1024 * 1024, SKEW = 300, CHAINS = new Set([4663, 8453, 1, 42161, 56, 5042]);
// Only what goplusVerdict and the round trip's donors read: a pushed row can't grow KV with anything else.
// Flags are normalized to "1"/"0" (review-2 P3-1: a boolean true must not be dropped and pass); values kept as given.
const FLAGS = ['is_honeypot', 'cannot_sell_all', 'cannot_buy', 'owner_change_balance', 'can_take_back_ownership', 'hidden_owner', 'selfdestruct',
  'is_airdrop_scam', 'is_blacklisted', 'is_whitelisted', 'transfer_pausable', 'slippage_modifiable', 'personal_slippage_modifiable', 'trading_cooldown',
  'is_mintable', 'is_proxy', 'external_call', 'anti_whale_modifiable', 'is_open_source'];
const VALUES = ['token_symbol', 'buy_tax', 'sell_tax', 'transfer_tax'];
const flag = v => v === '1' || v === 1 || v === true ? '1' : v === '0' || v === 0 || v === false ? '0' : undefined;
const out = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const keyOf = (id, t) => `goplus:${Number(id)}:${String(t).toLowerCase()}`;
const wantKey = (id, t) => `goplus-want:${Number(id)}:${String(t).toLowerCase()}`;
const noneKey = (id, t) => `goplus-none:${Number(id)}:${String(t).toLowerCase()}`;

/// GoPlus' row cut to the fields the gate reads; holders kept as {address, is_contract, is_locked} for the first 10.
export function trimRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const r = {};
  for (const k of FLAGS) { const f = flag(row[k]); if (f !== undefined) r[k] = f; }
  for (const k of VALUES) { const v = row[k]; if (typeof v === 'string' || typeof v === 'number') r[k] = typeof v === 'string' ? v.slice(0, 64) : v; }
  if (row.fake_token && typeof row.fake_token === 'object') r.fake_token = {value: flag(row.fake_token.value) ?? '0'};
  if (Array.isArray(row.holders)) {
    r.holders = row.holders.slice(0, 10).filter(h => h && /^0x[0-9a-fA-F]{40}$/.test(h.address || ''))
      .map(h => ({address: h.address.toLowerCase(), is_contract: h.is_contract === 1 || h.is_contract === '1' ? 1 : 0, is_locked: h.is_locked === 1 || h.is_locked === '1' ? 1 : 0}));
  }
  return r;
}

/// The cache as the gate uses it: get() a fresh row (or null), unknown() = the box found no GoPlus row for it in the last
/// 15 minutes, want() a token for the box's next pass, put() a row the worker itself read (when its own call did answer).
// The caller's budget key: an HMAC under the worker's push secret, never a plain hash (an IPv4 hash is reversible by brute
// force; review-2's R10 lesson, 5:41 AM ET).
async function callerKey(secret, c) {
  const enc = new TextEncoder(), key = await crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('goplus-caller|' + String(c))))].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

/// secret: the worker's INDEX_PUSH_KEY. Without it (32+ characters) the box can't push, so no want is recorded at all.
export function goplusKv(kv, {now = Date.now, caller = null, secret = null} = {}) {
  if (!kv?.get) return null;
  return {
    async get(id, t) {
      const v = await kv.get(keyOf(id, t), {type: 'json'}).catch(() => null);
      if (!v?.row || isNaN(Date.parse(v.checkedAt))) return null;
      const age = now() - Date.parse(v.checkedAt);
      return age >= -SKEW * 1000 && age <= FRESH_MS ? {row: v.row, checkedAt: v.checkedAt} : null;
    },
    async unknown(id, t) { return !!(await kv.get(noneKey(id, t)).catch(() => null)); },
    // One write per token while it waits (shell P3-1), none for a token the box just found unknown, PER_CALLER_WANTS new
    // wants per caller per 15 minutes, MAX_NEW_WANTS in all. The want time rides as metadata: the box serves oldest first.
    async want(id, t) {
      if (typeof secret !== 'string' || secret.length < 32) return;
      if (await kv.get(wantKey(id, t)).catch(() => null) || await kv.get(noneKey(id, t)).catch(() => null)) return;
      const win = Math.floor(now() / 900e3);
      if (caller == null || caller === '') return; // no caller, no want (review-2 5:56 P2: fail closed, never unbudgeted)
      const ck = `goplus-want-c:${await callerKey(secret, caller)}:${win}`, c = Number(await kv.get(ck).catch(() => null)) || 0;
      if (c >= PER_CALLER_WANTS) return;
      await kv.put(ck, String(c + 1), {expirationTtl: 1800}).catch(() => {});
      const bucket = `goplus-want-n:${win}`, n = Number(await kv.get(bucket).catch(() => null)) || 0;
      if (n >= MAX_NEW_WANTS) return;
      await kv.put(bucket, String(n + 1), {expirationTtl: 1800}).catch(() => {});
      await kv.put(wantKey(id, t), '1', {expirationTtl: WANT_TTL, metadata: {at: now()}}).catch(() => {});
    },
    async put(id, t, row, checkedAt) {
      const r = trimRow(row);
      if (r) await kv.put(keyOf(id, t), JSON.stringify({checkedAt, row: r}), {expirationTtl: 86400}).catch(() => {});
    },
  };
}

async function signed(req, env, name, body, now) {
  const ts = req.headers.get('x-index-ts'), sig = req.headers.get('x-index-sig');
  if (!/^[0-9]{9,11}$/.test(ts || '') || !/^[0-9a-f]{64}$/i.test(sig || '') || Math.abs(now / 1000 - Number(ts)) > SKEW) return false;
  return verifyPush(env, name, ts, sig, body, now);
}

export async function goplusRoute(req, env, {now = Date.now} = {}) {
  if (!open(env)) return out({error: 'not found'}, 404);
  const path = new URL(req.url).pathname;
  if (path === '/goplus/wanted' && req.method === 'GET') {
    if (!await signed(req, env, 'goplus-wanted', '', now())) return out({error: 'bad signature'}, 403);
    // All of them (KV lists in byte order, so order by the want time, oldest first: review-2 P2)
    const keys = [];
    let cursor;
    do { const l = await env.USAGE.list({prefix: 'goplus-want:', limit: 1000, cursor}); keys.push(...l.keys); cursor = l.list_complete ? null : l.cursor; } while (cursor && keys.length < 2000);
    const wanted = keys.map(k => ({p: k.name.split(':'), at: Number(k.metadata?.at) || 0})).filter(x => x.p.length === 3)
      .map(({p: [, id, token], at}) => ({chainId: Number(id), token, at})).sort((a, b) => a.at - b.at);
    return out({v: 1, wanted});
  }
  if (path !== '/goplus/push') return out({error: 'not found'}, 404);
  if (req.method !== 'POST') return out({error: 'method not allowed'}, 405);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return out({error: 'too large'}, 413);
  // Headers first: no body is read for a push that can't be ours (index's shell P3-2).
  const ts = req.headers.get('x-index-ts'), sig = req.headers.get('x-index-sig');
  if (!/^[0-9]{9,11}$/.test(ts || '') || !/^[0-9a-f]{64}$/i.test(sig || '') || Math.abs(now() / 1000 - Number(ts)) > SKEW) return out({error: 'bad signature'}, 403);
  const body = await req.text();
  if (body.length > MAX_BODY) return out({error: 'too large'}, 413);
  if (!await signed(req, env, 'goplus-push', body, now())) return out({error: 'bad signature'}, 403);
  let p;
  try { p = JSON.parse(body); } catch { return out({error: 'not JSON'}, 400); }
  const none = p?.none ?? [];
  if (p?.v !== 1 || p.kind !== 'njc-goplus' || !Array.isArray(p.rows) || p.rows.length > MAX_ROWS || !Array.isArray(none) || none.length > MAX_ROWS) return out({error: 'not a njc-goplus v1 push'}, 400);
  // Tokens GoPlus had no row for (or with no contract code): the want is cleared and the gate answers "unknown" for 15
  // minutes instead of wanting it again (review-2 P2). Never a pass: the gate stays closed for them.
  let unknown = 0;
  for (const x of none) {
    const id = Number(x?.chainId), t = String(x?.token || '').toLowerCase();
    if (!CHAINS.has(id) || !/^0x[0-9a-f]{40}$/.test(t)) continue;
    await env.USAGE.put(noneKey(id, t), '1', {expirationTtl: 900});
    await env.USAGE.delete(wantKey(id, t)).catch(() => {});
    unknown++;
  }
  let stored = 0;
  const skipped = [];
  for (const x of p.rows) {
    const id = Number(x?.chainId), t = String(x?.token || '').toLowerCase(), at = Date.parse(x?.checkedAt);
    if (!CHAINS.has(id) || !/^0x[0-9a-f]{40}$/.test(t) || isNaN(at) || at > now() + SKEW * 1000 || now() - at > FRESH_MS) { skipped.push(t || null); continue; }
    const row = trimRow(x.row);
    if (!row) { skipped.push(t); continue; }
    const prev = await env.USAGE.get(keyOf(id, t), {type: 'json'}).catch(() => null);
    if (prev && Date.parse(prev.checkedAt) >= at) { skipped.push(t); continue; } // never older over newer (no replay)
    await env.USAGE.put(keyOf(id, t), JSON.stringify({checkedAt: new Date(at).toISOString(), row}), {expirationTtl: 86400});
    await env.USAGE.delete(wantKey(id, t)).catch(() => {});
    stored++;
  }
  return out({ok: true, stored, skipped, unknown});
}
