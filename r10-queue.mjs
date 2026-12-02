// R10 (a holder's Cat Solana wallet), the queue between the holder's page and the box (journey 12-02; shell's conditions
// 2:44 + 3:31 AM ET; KB: vendor keys only on the box). The page never reaches the vendor and the box never needs a Cloudflare
// token: the page puts requests here, the box claims them over HTTPS with a signed key, forwards them to the vendor with the
// app credentials, and posts the answer back.
// - The holder: a fresh holder key (x-jazz-holder, the City's own check) whose wallet is the Cat's current holder (the control
//   resolver). Requests and answers are the holder's own: another wallet sees nothing.
// - What a holder can queue: their owner public key (to register), or a vendor request they signed with their owner key
//   (method, url on the vendor API, body, a fresh idempotency key, the signature). The box can't change what was signed.
// - No secrets are stored here: public keys, owner-signed requests (their signatures are bound to one request and one
//   idempotency key), and the vendor's answers. Every request lives 15 minutes, runs at most once (a claim with a lease), and
//   a failure is shown to the holder, never retried silently.
// - The box: x-r10-ts (unix s, ±5 min) + x-r10-sig = hex HMAC-SHA256(R10_BOX_KEY, ts + "|" + path + "|" + sha256hex(body)),
//   the same pattern as the index push route. Dark until R10 = "on" and R10_BOX_KEY (32+ characters) is set.
export const R10_SQL = [
  `CREATE TABLE IF NOT EXISTS njc_r10_requests(id TEXT PRIMARY KEY, holder TEXT NOT NULL, cat INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
    status TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, claimed_at INTEGER, result TEXT, error TEXT)`,
  'CREATE INDEX IF NOT EXISTS njc_r10_requests_status ON njc_r10_requests(status, expires)',
  'CREATE TABLE IF NOT EXISTS njc_r10_salts(holder TEXT PRIMARY KEY, salt TEXT NOT NULL, created INTEGER NOT NULL)',
];
export const TTL_S = 900, LEASE_S = 120, SKEW_S = 300, MAX_BODY = 64 * 1024, MAX_CLAIM = 10;
const VENDOR = 'https://api.privy.io/v1/';
const KINDS = new Set(['register-owner', 'vendor-request']);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const low = s => String(s ?? '').toLowerCase();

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

/// The holder's salt for the owner key: made once, public, never changed (a new salt would mean a new key).
export async function saltFor(db, holder, now = Math.floor(Date.now() / 1000)) {
  await ensure(db);
  const h = low(holder);
  const row = await db.prepare('SELECT salt FROM njc_r10_salts WHERE holder=?').bind(h).first();
  if (row) return row.salt;
  const salt = '0x' + hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare('INSERT INTO njc_r10_salts(holder, salt, created) VALUES (?,?,?) ON CONFLICT(holder) DO NOTHING').bind(h, salt, now).run();
  return (await db.prepare('SELECT salt FROM njc_r10_salts WHERE holder=?').bind(h).first()).salt; // a racing insert keeps the first
}

export async function putRequest(db, holder, cat, kind, payload, now = Math.floor(Date.now() / 1000)) {
  const r = checkRequest(kind, payload), id = crypto.randomUUID();
  if (JSON.stringify(r.payload).length > MAX_BODY) throw Error('The request is too large.');
  await ensure(db);
  await db.prepare('INSERT INTO njc_r10_requests(id, holder, cat, kind, payload, status, created, expires) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, low(holder), Number(cat), r.kind, JSON.stringify(r.payload), 'queued', now, now + TTL_S).run();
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
  await db.prepare("UPDATE njc_r10_requests SET status='failed', error='The box took this request but did not answer in time. Nothing is retried; ask again.' WHERE status='claimed' AND claimed_at < ?").bind(now - LEASE_S).run();
  const rows = (await db.prepare("SELECT id FROM njc_r10_requests WHERE status='queued' AND expires > ? ORDER BY created LIMIT ?").bind(now, Math.min(limit, MAX_CLAIM)).all()).results ?? [];
  const out = [];
  for (const {id} of rows) {
    const w = await db.prepare("UPDATE njc_r10_requests SET status='claimed', claimed_at=? WHERE id=? AND status='queued' AND expires > ?").bind(now, id, now).run();
    if (Number(w?.meta?.changes) !== 1) continue; // another claimer won it
    const r = await db.prepare('SELECT id, holder, cat, kind, payload FROM njc_r10_requests WHERE id=?').bind(id).first();
    out.push({id: r.id, holder: r.holder, cat: Number(r.cat), kind: r.kind, payload: JSON.parse(r.payload)});
  }
  return out;
}
/// The box's answer for a claimed request: done with the vendor's result, or failed with a reason. Once.
export async function finish(db, id, {ok, result, error}, now = Math.floor(Date.now() / 1000)) {
  await ensure(db);
  const w = await db.prepare("UPDATE njc_r10_requests SET status=?, result=?, error=? WHERE id=? AND status='claimed'")
    .bind(ok ? 'done' : 'failed', ok ? JSON.stringify(result ?? null).slice(0, MAX_BODY) : null, ok ? null : String(error || 'failed').slice(0, 300), String(id)).run();
  return Number(w?.meta?.changes) === 1;
}

const json = (b, status = 200) => new Response(JSON.stringify(b), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
/// The routes. holderOf(req) -> the verified holder address or null; controlOf(cat) -> {root} or null.
export async function r10Route(req, env, url, {holderOf, controlOf, now = () => Date.now()} = {}) {
  if (!open(env)) return json({error: 'Not open yet.'}, 404);
  const db = env.QDB, path = url.pathname, t = Math.floor(now() / 1000);
  if (path === '/r10/box/claim' || path === '/r10/box/result') {
    if (req.method !== 'POST') return json({error: 'POST only.'}, 405);
    const body = await req.text();
    if (body.length > MAX_BODY) return json({error: 'too large'}, 413);
    if (!await boxSigned(env, path, req.headers.get('x-r10-ts'), req.headers.get('x-r10-sig'), body, now())) return json({error: 'bad signature'}, 403);
    if (path === '/r10/box/claim') return json({requests: await claim(db, t)});
    let b; try { b = JSON.parse(body); } catch { return json({error: 'JSON body'}, 400); }
    return json({ok: await finish(db, b.id, b, t)});
  }
  const holder = await Promise.resolve().then(() => holderOf(req)).catch(() => null);
  if (!holder) return json({error: 'Sign in with your holder key.'}, 401);
  if (path === '/r10/salt' && req.method === 'GET') return json({holder: low(holder), salt: await saltFor(db, holder, t)});
  if (path === '/r10/request' && req.method === 'POST') {
    let b; try { b = await req.json(); } catch { return json({error: 'JSON body'}, 400); }
    const cat = Number(b?.cat);
    if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return json({error: 'cat must be a JazzCat number, 1-5678.'}, 400);
    const control = await Promise.resolve().then(() => controlOf(cat)).catch(() => null);
    if (!control?.root) return json({error: 'The Cat\'s holder could not be read. Try again in a moment.'}, 503);
    if (low(control.root) !== low(holder)) return json({error: 'Only the Cat\'s current holder can do this.'}, 403);
    try { return json(await putRequest(db, holder, cat, b.kind, b.payload, t)); } catch (e) { return json({error: e.message}, 400); }
  }
  const m = path.match(/^\/r10\/request\/([0-9a-f-]{36})$/);
  if (m && req.method === 'GET') { const r = await getRequest(db, holder, m[1], t); return r ? json(r) : json({error: 'No such request.'}, 404); }
  return json({error: 'Not found.'}, 404);
}
