// telemetry.mjs: privacy-preserving MCP usage counts (security audit 2026-11-27 step 5; spec in /srv/njc/tg/STATUS.md 15:0xZ).
// Answers "how many agents are connected" honestly, from daily aggregates only:
//   init    clientInfo name/version from initialize (sanitized)
//   method  initialize | tools/list | tools/call | ping | prompts/* | resources/* | completion/complete | logging/setLevel |
//           notifications/initialized | batch | other
//   tool    the tool called (only names we serve; run_tool unwrapped to its inner tool)
//   pay     paid (x402 settled in-band) | challenge (we asked for payment) | payment-failed (an in-band payment was sent and
//           refused or not settled: we asked again) | holder-free | free
//   error   rpc:<code> | tool:<name> (an isError result) | http:5xx
//   clients    all: the number of distinct client hashes that day; returned: how many of them were also clients the day before
//   measured   clients: how many of the day's clients were checked for returned (the day is complete when it equals clients.all;
//              a day without this row predates the check: "not measured", never zero)
//   first_tool the first tool each client called that day (one count per client)
//   int:<m>    the same metrics for New Jazz City's own traffic (the box's IPs in TELEMETRY_INTERNAL_IPS, or our scripts' header),
//              counted apart so the plain metrics are outside traffic. Hosted connectors on shared IPs can't be told apart.
// A client hash is SHA-256(daily salt ‖ IP ‖ User-Agent), cut to 16 bytes. The salt is random per UTC day. For that day a
// hash also has one mark: whether the client has called a tool (a row "<hash>.tool"; the tool itself is only in the count).
// Returned (laptop 11-28, count only): when a hash is new for the day, the same IP and User-Agent are also hashed with the
// previous day's salt (read, never created) and looked up in the previous day's hashes; only the number of matches is kept.
// Hashes, marks and salts are deleted after 2 days. No IP, User-Agent or wallet is stored.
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

// A new client hash for the day bumps "clients" (or "int:clients"); true when the hash is new today.
export async function seen(db, day, hid, metric = 'clients') {
  const r = await db.prepare('INSERT OR IGNORE INTO mcp_clients (day, hid) VALUES (?1, ?2) RETURNING hid').bind(day, hid).first();
  if (r) await db.prepare(BUMP_ANY).bind(day, metric, 'all').run();
  return !!r;
}

export const prevDay = day => dayOf(Date.parse(day + 'T00:00:00Z') - 86400e3);
let SALT = null, PREV = null; // {db, day, salt}: one D1 read per isolate per day, for today's salt and for yesterday's
// Yesterday's salt, read only: a missing one stays missing (a new salt could match nothing) and is remembered as null.
export async function prevSalt(db, day) {
  if (PREV?.db !== db || PREV.day !== day) {
    const y = prevDay(day), row = await db.prepare('SELECT salt FROM mcp_salt WHERE day = ?1').bind(y).first();
    PREV = {db, day, y, salt: row?.salt ?? null};
  }
  return PREV;
}
// Our own traffic and outside traffic are tracked apart (Codex review): an internal client's hash is stored as "int:<hash>",
// so the same IP and User-Agent seen both ways counts once in each, and an internal client never counts as an outside return.
const cohort = (hid, internal) => internal ? 'int:' + hid : hid;
// A client new today: was the same IP and User-Agent a client yesterday (in the same cohort)? Only the count of matches is
// kept; "measured" counts the clients checked, so a day the check didn't cover reads "not measured", not zero. Both counts go
// in one statement (Codex review), so coverage never shows a check whose match was lost.
const MEASURED = 'INSERT INTO mcp_usage (day, metric, key, n) VALUES (?1, ?2, \'clients\', 1) ON CONFLICT(day, metric, key) DO UPDATE SET n = n + 1';
const MEASURED_RETURNED = 'INSERT INTO mcp_usage (day, metric, key, n) VALUES (?1, ?2, \'clients\', 1), (?1, ?3, \'returned\', 1) ON CONFLICT(day, metric, key) DO UPDATE SET n = n + 1';
export async function returning(db, day, ip, ua, {internal = false} = {}) {
  const M = m => internal ? 'int:' + m : m, {y, salt} = await prevSalt(db, day);
  const hit = salt ? await db.prepare('SELECT 1 AS hit FROM mcp_clients WHERE day = ?1 AND hid = ?2').bind(y, cohort(await clientHash(salt, ip, ua), internal)).first() : null;
  if (hit) await db.prepare(MEASURED_RETURNED).bind(day, M('measured'), M('clients')).run();
  else await db.prepare(MEASURED).bind(day, M('measured')).run();
}
// The first tool a client calls in a day: one mark row per client and day ("<hash>.tool", no tool name in it), the tool only in
// the count. claimTool runs when the request arrives, before the answer is built (Codex review: a slow first call must not lose
// the mark to a faster second one). The count and the mark are one D1 transaction (Codex review round 2): the count is bumped
// only while the mark is absent, then the mark is written, so a failed write never leaves a mark without its count.
// Limit: two calls from one client within milliseconds are ordered by which claim reaches D1 first.
const FIRST_TOOL = 'INSERT INTO mcp_usage (day, metric, key, n) SELECT ?1, ?2, ?3, 1 WHERE NOT EXISTS (SELECT 1 FROM mcp_clients WHERE day = ?1 AND hid = ?4) ON CONFLICT(day, metric, key) DO UPDATE SET n = n + 1';
export async function claimTool(db, {day = dayOf(), ip, ua, internal = false, tool}) {
  if (SALT?.db !== db || SALT.day !== day) SALT = {db, day, salt: await daySalt(db, day)};
  const mark = cohort(await clientHash(SALT.salt, ip, ua), internal) + '.tool';
  await db.batch([db.prepare(FIRST_TOOL).bind(day, internal ? 'int:first_tool' : 'first_tool', String(tool || 'unknown').slice(0, 80), mark),
    db.prepare('INSERT OR IGNORE INTO mcp_clients (day, hid) VALUES (?1, ?2)').bind(day, mark)]);
}

// firstTool: false when the caller (the wrapper) decides the first tool itself, at arrival; else the claim is made here.
export async function record(db, {day = dayOf(), ip, ua, events, internal = false, firstTool = true}) {
  if (SALT?.db !== db || SALT.day !== day) SALT = {db, day, salt: await daySalt(db, day)};
  const M = m => internal ? 'int:' + m : m, hid = cohort(await clientHash(SALT.salt, ip, ua), internal);
  const fresh = await seen(db, day, hid, M('clients'));
  for (const [metric, key] of events) await bump(db, day, M(metric), key);
  // The funnel counts come after the base counts, each on its own: a failure here never costs the counts above.
  if (fresh) await returning(db, day, ip, ua, {internal}).catch(() => {});
  const tool = events.find(([m]) => m === 'tool')?.[1];
  if (tool && firstTool) await claimTool(db, {day, ip, ua, internal, tool}).catch(() => {});
}

// New Jazz City's own traffic: the box's IPs (TELEMETRY_INTERNAL_IPS, set on the worker, not in the repo) or our scripts'
// header. A caller who sends the header only takes itself out of the outside counts.
export const INTERNAL_HEADER = 'x-njc-internal';
export function isInternal(req, env) {
  if (req.headers.get(INTERNAL_HEADER) === '1') return true;
  const ip = (req.headers.get('cf-connecting-ip') || '').trim().toLowerCase();
  return !!ip && String(env?.TELEMETRY_INTERNAL_IPS || '').toLowerCase().split(/[\s,]+/).filter(Boolean).includes(ip);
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
  'Counts are daily (UTC) aggregates. No IP address, User-Agent or wallet is stored. A client is a hash of the day\'s random salt, its IP and its User-Agent; for that day the hash also marks whether the client has called a tool, so the first tool each client calls is counted.',
  'Returned: when a client first appears in a day, its IP and User-Agent are also hashed with the previous day\'s salt and checked against the previous day\'s hashes; only the number of matches is kept. "measured" is how many clients were checked; a day without it was not measured.',
  'Cleanup keeps client hashes, marks and salts for the current UTC date and the previous two.',
  'New Jazz City\'s own traffic is counted apart (metrics starting "int:") where it can be told apart; traffic through shared hosts, such as hosted connectors, stays in the main counts.'];

export async function usageReport(db, days = 30, now = Date.now()) {
  const from = dayOf(now - (days - 1) * 86400e3);
  const rows = (await db.prepare('SELECT day, metric, key, n FROM mcp_usage WHERE day >= ?1 ORDER BY day DESC, metric, n DESC').bind(from).all())?.results || [];
  const byDay = {};
  for (const r of rows) ((byDay[r.day] ??= {})[r.metric] ??= {})[r.key] = r.n;
  // returned is a number only when every client of the day was checked (Codex review round 2); measured shows the coverage.
  return {from, to: dayOf(now), days: Object.entries(byDay).map(([day, m]) => ({day, clients: m.clients?.all ?? 0, measured: m.measured?.clients ?? 0,
    returned: m.measured && m.measured.clients >= (m.clients?.all ?? 0) ? m.clients?.returned ?? 0 : null,
    ...Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'clients' && k !== 'measured'))})), limits: LIMITS};
}

// Wraps the worker's fetch for POST /mcp. handler(req, env, ctx) builds the answer exactly as before.
export async function withMcpTelemetry(req, env, ctx, handler, opts = {}) {
  const url = new URL(req.url);
  if (url.pathname !== '/mcp' || req.method !== 'POST' || !env?.QDB) return handler(req, env, ctx);
  const raw = await req.clone().text().catch(() => '');
  const day = dayOf(), who = {day, ip: req.headers.get('cf-connecting-ip') || '', ua: (req.headers.get('user-agent') || '').slice(0, 200), internal: isInternal(req, env)};
  let msg = null;
  try { msg = JSON.parse(raw); } catch {}
  // A tool call the worker will answer (it has an id: a notification is dropped with 202) claims the client's first-tool mark
  // as it arrives, alongside the answer (never awaited by it).
  const claimed = !!(msg && !Array.isArray(msg) && msg.method === 'tools/call' && msg.id !== undefined);
  if (claimed) ctx?.waitUntil?.(claimTool(env.QDB, {...who, tool: toolOf(msg.params, opts)}).catch(() => {}));
  const res = await handler(req, env, ctx);
  const job = (async () => {
    let body = null;
    try { if ((res.headers.get('content-type') || '').includes('json')) body = await res.clone().json(); } catch {}
    const events = classify(msg, res.status, body, opts);
    await record(env.QDB, {...who, events, firstTool: false});
  })().catch(() => {});
  ctx?.waitUntil?.(job);
  return res;
}
