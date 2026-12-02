// R10 (a holder's Cat Solana wallet), the queue between the holder's page and the box (journey 12-02; shell's conditions
// 2:44 + 3:31 AM ET; KB: vendor keys only on the box). The page never reaches the vendor and the box never needs a Cloudflare
// token: the page puts requests here, the box claims them over HTTPS with a signed key, forwards them to the vendor with the
// app credentials, and posts the answer back.
// - The holder: a fresh holder key (x-jazz-holder, the City's own check) whose wallet is the Cat's current holder (the control
//   resolver). Requests and answers are the holder's own: another wallet sees nothing.
// - What a holder can queue: their owner public key (to register, once per Cat), or a vendor request they signed with their
//   owner key on THEIR OWN resources only (review-2 P2-1, a confused deputy: the box forwards with the app's credentials, so a
//   free vendor path would let any holder list or act on anything the app can). The allowed operations, by exact path, on the
//   ids recorded when their registration finished: POST rpc / export on their vault key or trading wallet; PATCH their trading
//   wallet (its signer); PATCH their runner policy (its rules); GET those three. The box re-checks the same list.
//   The owner's signature binds method, url, body and a fresh idempotency key, so the box can't change what was signed.
// - No secrets are stored here: public keys, owner-signed requests (their signatures are bound to one request and one
//   idempotency key), and the vendor's answers. Every request lives 15 minutes, runs at most once (a claim with a lease), and
//   a failure is shown to the holder, never retried silently.
// - The box: x-r10-ts (unix s, ±5 min) + x-r10-sig = hex HMAC-SHA256(R10_BOX_KEY, ts + "|" + path + "|" + sha256hex(body)),
//   the same pattern as the index push route. Dark until R10 = "on" and R10_BOX_KEY (32+ characters) is set.
export const R10_SQL = [
  `CREATE TABLE IF NOT EXISTS njc_r10_requests(id TEXT PRIMARY KEY, holder TEXT NOT NULL, cat INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
    status TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, claimed_at INTEGER, result TEXT, error TEXT)`,
  'CREATE INDEX IF NOT EXISTS njc_r10_requests_status ON njc_r10_requests(status, expires)',
  // At most one registration in flight per holder and Cat, enforced by the table itself (two racing puts can't both land).
  "CREATE UNIQUE INDEX IF NOT EXISTS njc_r10_one_register ON njc_r10_requests(holder, cat) WHERE kind='register-owner' AND status IN ('queued','claimed')",
  'CREATE TABLE IF NOT EXISTS njc_r10_salts(holder TEXT PRIMARY KEY, salt TEXT NOT NULL, created INTEGER NOT NULL)',
  // Request limits (KB 2:47 rule 2: every public route that triggers a vendor call is limited per IP, per holder and per Cat).
  // k = 'h:<holder>' | 'c:<cat>' | 'ip:<sha256 of the IP, 32 hex>' (no raw IP is stored); win = the day or hour number.
  'CREATE TABLE IF NOT EXISTS njc_r10_rate(k TEXT NOT NULL, win INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(k, win))',
  // A holder's own vendor resources, recorded from the box's answer to their register-owner (one row per holder and Cat), with
  // the two public Solana addresses so the page can show them again after the request itself is purged (KEEP_S). R10 has never
  // been on, so these columns are in the first CREATE (no table exists yet to alter).
  `CREATE TABLE IF NOT EXISTS njc_r10_holders(holder TEXT NOT NULL, cat INTEGER NOT NULL, quorum_id TEXT NOT NULL, vault_key_id TEXT NOT NULL,
    trading_id TEXT NOT NULL, policy_id TEXT NOT NULL, created INTEGER NOT NULL, vault_key_address TEXT, trading_address TEXT, vault_multisig TEXT, PRIMARY KEY(holder, cat))`,
];
export const TTL_S = 900, LEASE_S = 300, SKEW_S = 300, MAX_BODY = 256 * 1024, MAX_CLAIM = 10, KEEP_S = 86400; // 256 KB: a holder-signed policy with its IDLs (~100 KB)
export const LAPSED = 'Unknown: the box took this request and did not answer in time, so it may have happened. Check your wallet before you ask again.';
const VENDOR = 'https://api.privy.io/v1/';
const KINDS = new Set(['register-owner', 'vendor-request']);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const low = s => String(s ?? '').toLowerCase();

// Per window: a holder 30 requests a day, a Cat 30 a day, an IP 60 an hour (each request is one owner-signed action).
export const LIMITS = Object.freeze({holderDay: 30, catDay: 30, ipHour: 60});
/// One more request in this window, if there is room: one atomic upsert, so two racing requests can't both take the last place.
export async function take(db, k, win, limit) {
  const w = await db.prepare('INSERT INTO njc_r10_rate(k, win, n) VALUES (?,?,1) ON CONFLICT(k, win) DO UPDATE SET n = n + 1 WHERE n < ?').bind(k, win, limit).run();
  return Number(w?.meta?.changes) === 1;
}
// The IP is kept only as an HMAC keyed by the worker's R10 secret (shell's P3 on c7f4d70: an unsalted hash of an IPv4 address
// is brute-forced back in minutes). The key never sits in D1, so the table alone can't be turned back into addresses.
const ipKey = async (env, ip) => {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('r10-ip|' + env.R10_BOX_KEY), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return 'ip:' + hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(String(ip || 'none')))).slice(0, 32);
};
/// The canary (shell's order #6): only the holders in env R10_HOLDERS (comma-separated addresses, or "*" for every holder)
/// may use the holder routes. Unset means nobody: fail closed.
export function holderAllowed(env, holder) {
  const list = String(env?.R10_HOLDERS ?? '').trim();
  if (list === '*') return true;
  return !!list && list.toLowerCase().split(',').map(x => x.trim()).includes(low(holder));
}
export const open = env => env?.R10 === 'on' && typeof env.R10_BOX_KEY === 'string' && env.R10_BOX_KEY.length >= 32 && !!env.QDB;
export async function ensure(db) { for (const sql of R10_SQL) await db.prepare(sql).run(); }

/// The box's signature over one request (constant-time verify).
export async function boxSigned(env, path, ts, sig, body, now = Date.now()) {
  const t = Number(ts), s = String(sig || '').toLowerCase();
  if (!Number.isInteger(t) || Math.abs(now / 1000 - t) > SKEW_S || !/^[0-9a-f]{64}$/.test(s)) return false;
  const enc = new TextEncoder(), digest = hex(await crypto.subtle.digest('SHA-256', enc.encode(body)));
  const key = await crypto.subtle.importKey('raw', enc.encode(env.R10_BOX_KEY), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, Uint8Array.from(s.match(/../g), h => parseInt(h, 16)), enc.encode(`${t}|${path}|${digest}`));
}

const ID = /^[a-z0-9]{10,64}$/;
/// The vendor operations a holder may have the box run, on their own resources only. targets = {vaultKey, trading, policy}.
export function allowedTarget(method, url, targets) {
  if (!targets || ![targets.vaultKey, targets.trading, targets.policy].every(x => ID.test(String(x)))) return false;
  const w = `${VENDOR}wallets/`, p = `${VENDOR}policies/`;
  const own = [targets.vaultKey, targets.trading];
  const ok = new Set([
    ...own.flatMap(id => [`POST ${w}${id}/rpc`, `POST ${w}${id}/export`, `GET ${w}${id}`]),
    `PATCH ${w}${targets.trading}`, `PATCH ${p}${targets.policy}`, `GET ${p}${targets.policy}`]);
  return ok.has(`${method} ${url}`);
}
/// What the holder may queue, checked. Returns {kind, payload} or throws with the holder-facing reason.
export function checkRequest(kind, payload) {
  if (!KINDS.has(kind)) throw Error('kind is register-owner or vendor-request.');
  const p = payload ?? {};
  if (kind === 'register-owner') {
    if (typeof p.publicSpki !== 'string' || !B64.test(p.publicSpki) || p.publicSpki.length !== 124) throw Error('publicSpki is the owner key\'s P-256 SPKI, base64.');
    return {kind, payload: {publicSpki: p.publicSpki}};
  }
  if (!['GET', 'POST', 'PATCH'].includes(p.method)) throw Error('method is GET, POST or PATCH.');
  let u; try { u = new URL(p.url); } catch { throw Error('url is a vendor API URL.'); }
  if (u.href !== p.url || !p.url.startsWith(VENDOR) || u.search || u.hash || p.url.includes('..')) throw Error('url is a vendor API URL.');
  if (p.method !== 'GET' && (p.body == null || typeof p.body !== 'object' || Array.isArray(p.body))) throw Error('body is the JSON object the owner signed.');
  if (typeof p.idempotencyKey !== 'string' || !/^[0-9a-f]{32,64}$/.test(p.idempotencyKey)) throw Error('Every signed request carries a fresh idempotency key.');
  if (typeof p.signature !== 'string' || !B64.test(p.signature) || p.signature.length > 200) throw Error('signature is the owner key\'s signature, base64.');
  return {kind, payload: {method: p.method, url: p.url, ...(p.method === 'GET' ? {} : {body: p.body}), idempotencyKey: p.idempotencyKey, signature: p.signature}};
}

/// The holder's salt for the owner key: made once, never changed (a new salt would mean a new key), served only to that
/// holder's own signed session (review-2's owner-key C1).
export async function saltFor(db, holder, now = Math.floor(Date.now() / 1000)) {
  await ensure(db);
  const h = low(holder);
  const row = await db.prepare('SELECT salt FROM njc_r10_salts WHERE holder=?').bind(h).first();
  if (row) return row.salt;
  const salt = '0x' + hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare('INSERT INTO njc_r10_salts(holder, salt, created) VALUES (?,?,?) ON CONFLICT(holder) DO NOTHING').bind(h, salt, now).run();
  return (await db.prepare('SELECT salt FROM njc_r10_salts WHERE holder=?').bind(h).first()).salt; // a racing insert keeps the first
}

const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/// The holder's Cat Solana wallets, for the page (public addresses and the ids their signed requests name). Null if none yet.
export async function walletsOf(db, holder, cat) {
  await ensure(db);
  const t = await db.prepare('SELECT vault_key_id, trading_id, policy_id, vault_key_address, trading_address, vault_multisig, created FROM njc_r10_holders WHERE holder=? AND cat=?').bind(low(holder), Number(cat)).first();
  return t ? {cat: Number(cat), vaultKey: {id: t.vault_key_id, address: t.vault_key_address}, tradingWallet: {id: t.trading_id, address: t.trading_address}, runnerPolicy: {id: t.policy_id},
    vaultMultisig: t.vault_multisig ?? null, created: t.created} : null;
}
/// The holder's own pointer to their vault's multisig (R10 part 2): a convenience only. The page never trusts it: it reads the
/// multisig on chain from two RPCs, requires the holder's own Solana wallet as its authority and only member, and derives the
/// funding address itself. One per holder and Cat; the current holder may replace it (a new vault).
export async function setVault(db, holder, cat, multisig) {
  if (!SOL_ADDRESS.test(String(multisig))) throw Error('That is not a Solana address.');
  await ensure(db);
  const w = await db.prepare('UPDATE njc_r10_holders SET vault_multisig=? WHERE holder=? AND cat=?').bind(String(multisig), low(holder), Number(cat)).run();
  if (Number(w?.meta?.changes) !== 1) throw Error('Make your Cat Solana wallet first.');
  return {cat: Number(cat), vaultMultisig: String(multisig)};
}
/// For the box's runner (part 3b): every holder whose vault pointer is set, with the ids the box made for them. The runner
/// trusts none of it on its own: it checks the ids against its own records, the Cat's holder on Robinhood Chain, and the vault
/// and the limit on Solana, before it signs anything.
export async function vaultHolders(db) {
  await ensure(db);
  const rows = (await db.prepare('SELECT holder, cat, trading_id, trading_address, policy_id, vault_multisig, created FROM njc_r10_holders WHERE vault_multisig IS NOT NULL ORDER BY created, holder, cat').bind().all()).results ?? [];
  return rows.map(r => ({holder: r.holder, cat: Number(r.cat), trading: {id: r.trading_id, address: r.trading_address}, policy: r.policy_id, multisig: r.vault_multisig, created: r.created}));
}
export async function targetsOf(db, holder, cat) {
  const t = await db.prepare('SELECT vault_key_id, trading_id, policy_id FROM njc_r10_holders WHERE holder=? AND cat=?').bind(low(holder), Number(cat)).first();
  return t ? {vaultKey: t.vault_key_id, trading: t.trading_id, policy: t.policy_id} : null;
}
export async function putRequest(db, holder, cat, kind, payload, now = Math.floor(Date.now() / 1000)) {
  const r = checkRequest(kind, payload), id = crypto.randomUUID();
  if (JSON.stringify(r.payload).length > MAX_BODY) throw Error('The request is too large.');
  await ensure(db);
  if (r.kind === 'register-owner') {
    if (await targetsOf(db, holder, cat)) throw Error('This Cat already has its Solana wallets.');
    const pending = await db.prepare("SELECT 1 AS x FROM njc_r10_requests WHERE holder=? AND cat=? AND kind='register-owner' AND status IN ('queued','claimed') AND expires > ?").bind(low(holder), Number(cat), now).first();
    if (pending) throw Error('Your registration is already on its way.');
  } else if (!allowedTarget(r.payload.method, r.payload.url, await targetsOf(db, holder, cat))) {
    throw Error('Only your own Cat Solana wallet operations can be sent.');
  }
  // A stale queued registration (past its time) leaves the unique slot: mark it expired first.
  if (r.kind === 'register-owner') await db.prepare("UPDATE njc_r10_requests SET status='expired' WHERE holder=? AND cat=? AND kind='register-owner' AND status='queued' AND expires <= ?").bind(low(holder), Number(cat), now).run();
  try {
    await db.prepare('INSERT INTO njc_r10_requests(id, holder, cat, kind, payload, status, created, expires) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, low(holder), Number(cat), r.kind, JSON.stringify(r.payload), 'queued', now, now + TTL_S).run();
  } catch (e) { if (/UNIQUE/i.test(String(e.message))) throw Error('Your registration is already on its way.'); throw e; }
  return {id, expires: now + TTL_S};
}
/// One request, for its own holder only. A request past its time that never ran shows as expired.
export async function getRequest(db, holder, id, now = Math.floor(Date.now() / 1000)) {
  await ensure(db);
  const r = await db.prepare('SELECT * FROM njc_r10_requests WHERE id=? AND holder=?').bind(String(id), low(holder)).first();
  if (!r) return null;
  const status = r.status === 'queued' && r.expires <= now ? 'expired' : r.status;
  return {id: r.id, cat: Number(r.cat), kind: r.kind, status, ...(r.result ? {result: JSON.parse(r.result)} : {}), ...(r.error ? {error: r.error} : {})};
}

/// The box claims queued requests that haven't expired (or a claim whose lease ran out without an answer: shown as failed,
/// never handed out twice).
export async function claim(db, now = Math.floor(Date.now() / 1000), limit = MAX_CLAIM) {
  await ensure(db);
  // A claim past its lease is "lapsed": the box may still have done it (shell P2-2), so the holder is told to check, never to
  // ask again blindly; a late answer still lands. Rows older than a day are purged (shell P3-1).
  await db.prepare("UPDATE njc_r10_requests SET status='lapsed', error=? WHERE status='claimed' AND claimed_at < ?").bind(LAPSED, now - LEASE_S).run();
  await db.prepare('DELETE FROM njc_r10_requests WHERE created < ?').bind(now - KEEP_S).run();
  await db.prepare('DELETE FROM njc_r10_rate WHERE (k LIKE ? AND win < ?) OR (k NOT LIKE ? AND win < ?)').bind('ip:%', Math.floor(now / 3600) - 48, 'ip:%', Math.floor(now / 86400) - 2).run();
  const rows = (await db.prepare("SELECT id FROM njc_r10_requests WHERE status='queued' AND expires > ? ORDER BY created LIMIT ?").bind(now, Math.min(limit, MAX_CLAIM)).all()).results ?? [];
  const out = [];
  for (const {id} of rows) {
    const w = await db.prepare("UPDATE njc_r10_requests SET status='claimed', claimed_at=? WHERE id=? AND status='queued' AND expires > ?").bind(now, id, now).run();
    if (Number(w?.meta?.changes) !== 1) continue; // another claimer won it
    const r = await db.prepare('SELECT id, holder, cat, kind, payload FROM njc_r10_requests WHERE id=?').bind(id).first();
    const payload = JSON.parse(r.payload);
    // The owner's signature goes to the box once and is not kept (shell P3-1: a stored signed request could be replayed later).
    if (payload.signature) { const {signature, ...kept} = payload; await db.prepare('UPDATE njc_r10_requests SET payload=? WHERE id=?').bind(JSON.stringify(kept), id).run(); }
    // The box re-checks a vendor request against the same holder's own targets before it forwards anything.
    out.push({id: r.id, holder: r.holder, cat: Number(r.cat), kind: r.kind, payload, ...(r.kind === 'vendor-request' ? {targets: await targetsOf(db, r.holder, r.cat)} : {})});
  }
  return out;
}
/// The box's answer for a claimed request: done with the vendor's result, or failed with a reason. Once.
export async function finish(db, id, {ok, result, error}, now = Math.floor(Date.now() / 1000)) {
  await ensure(db);
  // A claimed row, or a lapsed one whose late answer the holder should still see.
  const w = await db.prepare("UPDATE njc_r10_requests SET status=?, result=?, error=? WHERE id=? AND status IN ('claimed','lapsed')")
    .bind(ok ? 'done' : 'failed', ok ? JSON.stringify(result ?? null).slice(0, MAX_BODY) : null, ok ? null : String(error || 'failed').slice(0, 300), String(id)).run();
  if (Number(w?.meta?.changes) !== 1) return false;
  // A finished registration records the holder's own resource ids: the only targets their later requests may touch.
  const req = await db.prepare('SELECT holder, cat, kind FROM njc_r10_requests WHERE id=?').bind(String(id)).first();
  const ids = [result?.quorumId, result?.vaultKey?.id, result?.tradingWallet?.id, result?.runnerPolicy?.id];
  const addr = a => SOL_ADDRESS.test(String(a)) ? String(a) : null;
  if (ok && req?.kind === 'register-owner' && ids.every(x => ID.test(String(x))))
    await db.prepare('INSERT INTO njc_r10_holders(holder, cat, quorum_id, vault_key_id, trading_id, policy_id, created, vault_key_address, trading_address) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(holder, cat) DO NOTHING')
      .bind(req.holder, Number(req.cat), ...ids, now, addr(result?.vaultKey?.address), addr(result?.tradingWallet?.address)).run();
  return true;
}

// The holder's page is on the site; it calls these routes cross-origin with its holder key. Only the site's own origin gets
// CORS (the box routes never do).
export const PAGE_ORIGINS = new Set(['https://newjazzcity.pages.dev']);
const corsFor = req => { const o = req?.headers?.get?.('origin'); return o && PAGE_ORIGINS.has(o) ? {'access-control-allow-origin': o, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, x-jazz-holder', 'access-control-max-age': '600', vary: 'Origin'} : {vary: 'Origin'}; };
const json = (b, status = 200, extra = {}) => new Response(JSON.stringify(b), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', ...extra}});
/// The routes. holderOf(req) -> the verified holder address or null; controlOf(cat) -> {root} or null.
export async function r10Route(req, env, url, {holderOf, controlOf, now = () => Date.now()} = {}) {
  if (!open(env)) return json({error: 'Not open yet.'}, 404);
  const db = env.QDB, path = url.pathname, t = Math.floor(now() / 1000);
  const isBox = path === '/r10/box/claim' || path === '/r10/box/result' || path === '/r10/box/holders';
  if (!isBox) {
    const cors = corsFor(req);
    if (req.method === 'OPTIONS') return new Response(null, {status: cors['access-control-allow-origin'] ? 204 : 403, headers: cors});
    const res = await holderRoutes(req, env, db, path, t, {holderOf, controlOf});
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  }
  if (isBox) {
    if (req.method !== 'POST') return json({error: 'POST only.'}, 405);
    const body = await req.text();
    if (body.length > MAX_BODY) return json({error: 'too large'}, 413);
    if (!await boxSigned(env, path, req.headers.get('x-r10-ts'), req.headers.get('x-r10-sig'), body, now())) return json({error: 'bad signature'}, 403);
    if (path === '/r10/box/claim') { let b = {}; try { b = JSON.parse(body || '{}'); } catch {} const lim = Number(b.limit); return json({requests: await claim(db, t, Number.isInteger(lim) && lim >= 1 ? Math.min(lim, MAX_CLAIM) : MAX_CLAIM)}); }
    if (path === '/r10/box/holders') return json({holders: await vaultHolders(db)});
    let b; try { b = JSON.parse(body); } catch { return json({error: 'JSON body'}, 400); }
    return json({ok: await finish(db, b.id, b, t)});
  }
  return json({error: 'Not found.'}, 404);
}
async function holderRoutes(req, env, db, path, t, {holderOf, controlOf}) {
  const holder = await Promise.resolve().then(() => holderOf(req)).catch(() => null);
  if (!holder) return json({error: 'Sign in with your holder key.'}, 401);
  if (!holderAllowed(env, holder)) return json({error: 'This is not open for your wallet yet.'}, 403);
  if (path === '/r10/salt' && req.method === 'GET') return json({holder: low(holder), salt: await saltFor(db, holder, t)});
  // The Cat's current holder only (read live), for the wallets read and for every request.
  const holds = async cat => {
    if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return json({error: 'cat must be a JazzCat number, 1-5678.'}, 400);
    const control = await Promise.resolve().then(() => controlOf(cat)).catch(() => null);
    if (!control?.root) return json({error: 'The Cat\'s holder could not be read. Try again in a moment.'}, 503);
    if (low(control.root) !== low(holder)) return json({error: 'Only the Cat\'s current holder can do this.'}, 403);
    return null;
  };
  if (path === '/r10/wallets' && req.method === 'GET') {
    const cat = Number(new URL(req.url).searchParams.get('cat')), no = await holds(cat);
    if (no) return no;
    const w = await walletsOf(db, holder, cat);
    return w ? json(w) : json({error: 'No Solana wallet for this Cat yet.'}, 404);
  }
  if (path === '/r10/vault' && req.method === 'POST') {
    let b; try { b = await req.json(); } catch { return json({error: 'JSON body'}, 400); }
    const cat = Number(b?.cat), no = await holds(cat);
    if (no) return no;
    await ensure(db);
    if (!await take(db, 'v:' + low(holder), Math.floor(t / 86400), LIMITS.holderDay)) return json({error: 'Too many requests for now. Try again later.'}, 429);
    try { return json(await setVault(db, holder, cat, b?.multisig)); } catch (e) { return json({error: e.message}, 400); }
  }
  if (path === '/r10/request' && req.method === 'POST') {
    let b; try { b = await req.json(); } catch { return json({error: 'JSON body'}, 400); }
    const cat = Number(b?.cat), no = await holds(cat);
    if (no) return no;
    await ensure(db);
    const day = Math.floor(t / 86400), hour = Math.floor(t / 3600);
    if (!await take(db, 'h:' + low(holder), day, LIMITS.holderDay) || !await take(db, 'c:' + cat, day, LIMITS.catDay) ||
        !await take(db, await ipKey(env, req.headers.get('cf-connecting-ip')), hour, LIMITS.ipHour))
      return json({error: 'Too many requests for now. Try again later.'}, 429);
    try { return json(await putRequest(db, holder, cat, b.kind, b.payload, t)); } catch (e) { return json({error: e.message}, 400); }
  }
  const m = path.match(/^\/r10\/request\/([0-9a-f-]{36})$/);
  if (m && req.method === 'GET') { const r = await getRequest(db, holder, m[1], t); return r ? json(r) : json({error: 'No such request.'}, 404); }
  return json({error: 'Not found.'}, 404);
}
