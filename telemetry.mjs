// telemetry.mjs: privacy-preserving MCP usage counts (security audit 2026-11-27 step 5; spec in /srv/njc/tg/STATUS.md 15:0xZ).
// Answers "how many agents are connected" honestly, from daily aggregates only:
//   init    clientInfo name/version from initialize (sanitized)
//   method  initialize | tools/list | tools/call | ping | prompts/* | resources/* | completion/complete | logging/setLevel |
//           notifications/initialized | batch | other
//   tool    the tool called (only names we serve; run_tool unwrapped to its inner tool)
//   pay     paid (x402 settled in-band) | challenge (we asked for payment) | payment-failed (an in-band payment was sent and
//           refused or not settled: we asked again) | holder-free | free
//   error   rpc:<code> | tool:<name> (an isError result) | http:5xx
//   clients the number of distinct client hashes that day
// A client hash is SHA-256(daily salt ‖ IP ‖ User-Agent), cut to 16 bytes. The salt is random per UTC day and deleted after
// 2 days, as are the hashes, so nothing can be linked back to an IP or across days. No IP, User-Agent or wallet is stored.
// Recording runs in waitUntil after the answer is built: a telemetry failure never changes an answer.

export const KEY_CAP = 200; // distinct keys per metric per day; overflow is counted as "other"
export const KEEP_DAYS = 400, HASH_DAYS = 2;
const NAME_RE = /^[A-Za-z0-9 ._@\/()+-]{1,48}$/, VER_RE = /^[A-Za-z0-9.+_-]{1,24}$/;

export const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function clientKey(info) {
  const name = typeof info?.name === 'string' ? info.name.trim() : '', ver = typeof info?.version === 'string' ? info.version.trim() : '';
  if (!NAME_RE.test(name)) return 'other';
  return VER_RE.test(ver) ? `${name}/${ver}` : `${name}/?`;
}

// The tool a tools/call is really for: run_tool names its inner tool; old names map through aliases.
export function toolOf(params, {known, aliases = {}} = {}) {
  let name = String(params?.name || '');
  if (name === 'run_tool') name = String(params?.arguments?.name || '');
  name = aliases[name] || name;
  return known && !known.has(name) ? 'unknown' : (name || 'unknown');
}

// Events for one request/response pair. msg: the parsed JSON-RPC request (or null); status: HTTP status; body: parsed response or null.
export function classify(msg, status, body, opts = {}) {
  const ev = [];
  if (Array.isArray(msg)) { ev.push(['method', 'batch']); return ev; }
  if (!msg || typeof msg !== 'object') { ev.push(['method', 'other']); if (status >= 400) ev.push(['error', status >= 500 ? 'http:5xx' : 'rpc:-32700']); return ev; }
  // The MCP methods are named (a fixed list, so the key count stays bounded); anything else is 'other'.
  const method = ['initialize', 'tools/list', 'tools/call', 'ping', 'prompts/list', 'prompts/get', 'resources/list', 'resources/read', 'resources/templates/list',
    'completion/complete', 'logging/setLevel', 'notifications/initialized'].includes(msg.method) ? msg.method : 'other';
  ev.push(['method', method]);
  if (method === 'initialize') ev.push(['init', clientKey(msg.params?.clientInfo)]);
  if (status >= 500) ev.push(['error', 'http:5xx']);
  if (body?.error?.code != null) ev.push(['error', `rpc:${Number(body.error.code) || 0}`]);
  if (method === 'tools/call') {
    const tool = toolOf(msg.params, opts);
    ev.push(['tool', tool]);
    const r = body?.result || {};
    const meta = r._meta || {}, sc = r.structuredContent || {};
    // A challenge is the x402 MCP transport's isError result (x402-mcp.mjs): it is a price, not a tool error.
    const challenge = !!(meta['x402/payment-required'] || sc.paymentRequired || (r.isError && sc.x402Version != null && Array.isArray(sc.accepts)));
    const tried = msg.params?._meta?.['x402/payment'] != null;
    if (meta['x402/payment-response']) ev.push(['pay', 'paid']);
    else if (challenge) ev.push(['pay', tried ? 'payment-failed' : 'challenge']);
    else if (sc.payment?.paidWith === 'holder-guard') ev.push(['pay', 'holder-free']);
    else if (!r.isError) ev.push(['pay', 'free']);
    if (r.isError && !challenge) ev.push(['error', `tool:${tool}`]);
  }
  return ev;
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function clientHash(salt, ip, ua) {
  const data = new TextEncoder().encode(`${salt}\u0000${ip || ''}\u0000${ua || ''}`);
  return hex(await crypto.subtle.digest('SHA-256', data)).slice(0, 32);
}

// The day's salt: the first writer wins (INSERT OR IGNORE), everyone reads the same row.
export async function daySalt(db, day) {
  const fresh = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare('INSERT OR IGNORE INTO mcp_salt (day, salt) VALUES (?1, ?2)').bind(day, fresh).run();
  const row = await db.prepare('SELECT salt FROM mcp_salt WHERE day = ?1').bind(day).first();
  return row?.salt || fresh;
}

// One counter, capped at KEY_CAP distinct keys per (day, metric); a key over the cap is counted under "other".
const BUMP = 'INSERT INTO mcp_usage (day, metric, key, n) SELECT ?1, ?2, ?3, 1 WHERE EXISTS (SELECT 1 FROM mcp_usage WHERE day = ?1 AND metric = ?2 AND key = ?3) OR (SELECT COUNT(*) FROM mcp_usage WHERE day = ?1 AND metric = ?2) < ?4 ON CONFLICT(day, metric, key) DO UPDATE SET n = n + 1 RETURNING n';
const BUMP_ANY = 'INSERT INTO mcp_usage (day, metric, key, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, metric, key) DO UPDATE SET n = n + 1';
export async function bump(db, day, metric, key) {
  const r = await db.prepare(BUMP).bind(day, metric, String(key).slice(0, 80), KEY_CAP).first();
  if (!r) await db.prepare(BUMP_ANY).bind(day, metric, 'other').run();
}

// A new client hash for the day bumps "clients".
export async function seen(db, day, hid) {
  const r = await db.prepare('INSERT OR IGNORE INTO mcp_clients (day, hid) VALUES (?1, ?2) RETURNING hid').bind(day, hid).first();
  if (r) await db.prepare(BUMP_ANY).bind(day, 'clients', 'all').run();
}

let SALT = null; // {db, day, salt}: one D1 read per isolate per day
export async function record(db, {day = dayOf(), ip, ua, events}) {
  if (SALT?.db !== db || SALT.day !== day) SALT = {db, day, salt: await daySalt(db, day)};
  const salt = SALT.salt;
  await seen(db, day, await clientHash(salt, ip, ua));
  for (const [metric, key] of events) await bump(db, day, metric, key);
}

export async function purge(db, now = Date.now()) {
  const hashCut = dayOf(now - HASH_DAYS * 86400e3), keepCut = dayOf(now - KEEP_DAYS * 86400e3);
  await db.prepare('DELETE FROM mcp_clients WHERE day < ?1').bind(hashCut).run();
  await db.prepare('DELETE FROM mcp_salt WHERE day < ?1').bind(hashCut).run();
  await db.prepare('DELETE FROM mcp_usage WHERE day < ?1').bind(keepCut).run();
}

export const LIMITS = [
  'Clients behind one IP with the same User-Agent count as one client; one agent that changes IP counts as more than one.',
  '"init" counts MCP connections (initialize calls), not distinct agents. Clients that send no clientInfo are counted as "other".',
  'Counts are daily (UTC) aggregates. No IP address, User-Agent or wallet is stored; client hashes and their salt are deleted after 2 days.'];

export async function usageReport(db, days = 30, now = Date.now()) {
  const from = dayOf(now - (days - 1) * 86400e3);
  const rows = (await db.prepare('SELECT day, metric, key, n FROM mcp_usage WHERE day >= ?1 ORDER BY day DESC, metric, n DESC').bind(from).all())?.results || [];
  const byDay = {};
  for (const r of rows) ((byDay[r.day] ??= {})[r.metric] ??= {})[r.key] = r.n;
  return {from, to: dayOf(now), days: Object.entries(byDay).map(([day, m]) => ({day, clients: m.clients?.all ?? 0, ...Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'clients'))})), limits: LIMITS};
}

// Wraps the worker's fetch for POST /mcp. handler(req, env, ctx) builds the answer exactly as before.
export async function withMcpTelemetry(req, env, ctx, handler, opts = {}) {
  const url = new URL(req.url);
  if (url.pathname !== '/mcp' || req.method !== 'POST' || !env?.QDB) return handler(req, env, ctx);
  const raw = await req.clone().text().catch(() => '');
  const res = await handler(req, env, ctx);
  const job = (async () => {
    let msg = null, body = null;
    try { msg = JSON.parse(raw); } catch {}
    try { if ((res.headers.get('content-type') || '').includes('json')) body = await res.clone().json(); } catch {}
    const events = classify(msg, res.status, body, opts);
    await record(env.QDB, {ip: req.headers.get('cf-connecting-ip') || '', ua: (req.headers.get('user-agent') || '').slice(0, 200), events});
  })().catch(() => {});
  ctx?.waitUntil?.(job);
  return res;
}
