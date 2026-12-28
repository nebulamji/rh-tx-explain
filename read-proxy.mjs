// The read proxy's one gate (quant 12-02; laptop's CITY READ LAYER PLAN, piece 1). njc-read-proxy serves reads for the
// whole worker, and every module that falls back to it shares this per-isolate budget and cool-off: rpcBatchRaw in
// worker.mjs, income.mjs, poison.mjs, tba.mjs and title-refresh.mjs. Before, each of those alternated official and proxy
// up to 9 times a read with no shared limit, and the proxy answered "upstream busy" every 20-40 minutes with holders on.
// - a read budget in JSON-RPC calls (a batch of n costs min(n, burst)): a read waits its turn, up to its own limit;
// - after a busy answer (429, 5xx, a timeout or a dropped connection) the proxy cools off, 10 s doubling to 60 s;
// - a read refused here goes to the caller's other node; nothing is guessed and nothing is charged on a failed read.
export const READ_PROXY = 'https://njc-read-proxy.vercel.app/api/rpc';
export const PROXY_BUDGET = {rate: 4, burst: 40, coolMs: 10_000, coolMaxMs: 60_000};
const state = {tokens: PROXY_BUDGET.burst, at: Date.now(), coolUntil: 0, cool: 0, sent: 0, skipped: 0, waitedMs: 0};
export const proxyStats = () => ({...state});
export function proxyStateReset() { Object.assign(state, {tokens: PROXY_BUDGET.burst, at: Date.now(), coolUntil: 0, cool: 0, sent: 0, skipped: 0, waitedMs: 0}); }
// Reserve n calls and wait until they're covered (at most maxWaitMs), or refuse. false = don't send to the proxy now.
export async function proxyTake(n, maxWaitMs) {
  let now = Date.now();
  const b = PROXY_BUDGET, cost = Math.min(Math.max(1, n), b.burst);
  // A rest with no more than the allowed wait left is waited out, not refused (review 08dc1ae P2-1: waits, not refusals).
  if (now < state.coolUntil) {
    if (state.coolUntil - now > maxWaitMs) { state.skipped++; return false; }
    const rest = state.coolUntil - now; maxWaitMs -= rest; state.waitedMs += rest;
    await new Promise(res => setTimeout(res, rest)); now = Date.now();
  }
  state.tokens = Math.min(b.burst, state.tokens + Math.max(0, now - state.at) / 1000 * b.rate); state.at = now;
  const wait = state.tokens >= cost ? 0 : ((cost - state.tokens) / b.rate) * 1000;
  if (wait > maxWaitMs) { state.skipped++; return false; }
  state.tokens -= cost;   // reserved now: later reads wait behind it
  if (wait) { state.waitedMs += Math.round(wait); await new Promise(res => setTimeout(res, wait)); }
  if (Date.now() < state.coolUntil) { state.skipped++; return false; }   // a cool-off that began while it waited
  state.sent += cost;
  return true;
}
export function proxyBusy() { state.cool = Math.min(PROXY_BUDGET.coolMaxMs, state.cool ? state.cool * 2 : PROXY_BUDGET.coolMs); state.coolUntil = Date.now() + state.cool; }
export function proxyOk() { state.cool = 0; }
// fetch() for any caller: anything but the proxy passes straight through. For the proxy it takes the budget first (a
// refusal throws, so the caller's own loop moves to its other node) and records a busy answer.
export async function proxyFetch(url, init = {}, {calls = 1, maxWaitMs = 2000, fetcher = fetch} = {}) {
  if (url !== READ_PROXY) return fetcher(url, init);
  // A refusal is tagged, so a caller never treats it as the proxy's own answer (e.g. never splits a batch over it).
  if (!(await proxyTake(calls, maxWaitMs))) throw Object.assign(new Error('the read proxy is resting (busy or over its budget)'), {proxyRest: true});
  let r;
  try { r = await fetcher(url, init); } catch (e) { proxyBusy(); throw e; }
  if (r.status === 429 || r.status >= 500) proxyBusy(); else if (r.ok) proxyOk();   // a 4xx neither rests nor resets
  return r;
}
// A fetcher with the gate in front of the proxy, for modules that take an injectable fetcher (pons, montra, jazz-buy).
// The calls in a batch body set its cost.
export const gated = fetcher => (url, init = {}) => {
  if (url !== READ_PROXY) return fetcher(url, init);
  let calls = 1; try { const b = JSON.parse(init.body); if (Array.isArray(b)) calls = b.length; } catch {}
  return proxyFetch(url, init, {calls, fetcher});
};

// Keyed providers (CITY READ LAYER PLAN step 1: Alchemy, Dwellir...): the secret RPC_KEYED holds up to three https URLs,
// comma separated, key and all. They are tried before the free nodes by every reader that takes this list. A URL with its
// key is never logged or put in a message: scrub() removes it from any text that might leave this process.
let KEYED = [], KEYED_SRC = null;
export function setKeyed(env) {
  const src = String(env?.RPC_KEYED || '');
  if (src === KEYED_SRC) return KEYED;
  KEYED_SRC = src; REST.clear();
  KEYED = src.split(',').map(s => s.trim()).filter(u => /^https:\/\/[^\s,]+$/.test(u)).slice(0, 3);
  SECRETS = secretsOf(KEYED);
  return KEYED;
}
export const keyed = () => KEYED;
// what is redacted: each keyed URL whole, then any host label, path segment, query value or userinfo of 12+ characters in it
// (a provider's error can echo the key alone, and some put the key in the subdomain: shell's P3 on 05f3333)
let SECRETS = [];
const secretsOf = list => {
  const out = [];
  for (const u of list) { out.push(u); try { const x = new URL(u); out.push(...x.hostname.split('.'), ...x.pathname.split('/'), ...[...x.searchParams.values()], x.username, x.password); } catch {} }
  return [...new Set(out.filter(t => t && t.length >= 12))].sort((a, b) => b.length - a.length);
};
const esc = k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// case-insensitive: URL parsing lowercases the host, and a provider may echo a mixed-case key either way (review 8fe2d90 P3-1)
export const scrub = text => SECRETS.reduce((t, k) => t.replace(new RegExp(esc(k), 'gi'), '[keyed node]'), String(text ?? ''));
// A keyed node that fails (no answer in time, 429, 5xx, an answer that isn't JSON-RPC, e.g. a 401 for a bad key) rests in this
// isolate, 30 s doubling to 5 min, and each keyed attempt is capped, so a provider outage never eats the read budget before the
// free nodes get their turn (review 8fe2d90 P2-1). A good answer ends the rest.
// P0 12-28 (lab measurement, tg/drafts/build-tickets/P0-paid-checks-measurement-20261228.md): the rest was 30 s doubling to 5 min.
// The City relay answers 429 or holds a read whenever its official-node budget is spent, which is often, and each of those rested
// it for every reader in the isolate; the free nodes then refused Cloudflare (publicnode 403/429, the official node 429 on every
// log search), so every paid history check in that isolate failed for minutes. A rest is now 3 s doubling to 30 s.
export const KEYED_LIMITS = {attemptMs: 3000, restMs: 3_000, maxRestMs: 30_000, outageMs: 300_000};
// A keyed node's 429 that names a cap (Alchemy's "Monthly capacity limit exceeded", the relay's "daily request cap reached") is an
// outage, not a busy moment: never waited on as busy (P0 12-28 review of the lab runs).
export const capRefusal = async r => { try { return /capacity|monthly|daily|cap reached/i.test((await r.clone().text()).slice(0, 2000)); } catch { return false; } };
const REST = new Map();
export const keyedResting = (u, now = Date.now()) => (REST.get(u)?.until ?? 0) > now;
// for: a rest the node itself announced (a daily cap's retry-after), at most KEYED_LIMITS.outageMs, instead of the doubling one
export function keyedFailed(u, now = Date.now(), forMs = 0) {
  if (!KEYED.includes(u)) return;
  const r = REST.get(u), ms = forMs > 0 ? Math.min(KEYED_LIMITS.outageMs, forMs) : Math.min(KEYED_LIMITS.maxRestMs, r ? r.ms * 2 : KEYED_LIMITS.restMs);
  REST.set(u, {until: now + ms, ms});
}
export const keyedOk = u => { REST.delete(u); };
export const withKeyed = list => [...KEYED.filter(u => !keyedResting(u)), ...list.filter(u => !KEYED.includes(u))];
