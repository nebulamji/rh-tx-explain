// "Does this agent pass?" for agents (KB's plan Phase 5 (1), box-catpage 12-09): the City's open grade of any ERC-8004 agent on
// Robinhood Chain, as an MCP tool (free, one agent) and a paid list (x402, up to 25 in one call). The grade itself is the site's
// (newjazzcity.pages.dev/grade/<id>.json; rules: /docs/grade/): read here, checked for its shape, never made up. A grade that
// couldn't be read is an error, and the error says it isn't a pass.
const SITE = 'https://newjazzcity.pages.dev', GRADES = new Set(['pass', 'check', 'fail']);   // read from here (stable, no redirect)
export const LINKS = 'https://jazz.bot';   // where people and agents are sent: jazz.bot is official (KB 12-09 7:29 PM ET)
export const GRADES_MAX = 25, GRADES_MICRO = 50_000;   // 0.05 USDG on Robinhood Chain (or USDC on Base or Solana) for up to 25 agents; one at a time is free
export const AGENT_GRADE_TOOL = {name: 'agent_grade', title: 'Does this agent pass? One grade before you pay',
  description: 'Free. One grade for any ERC-8004 agent on Robinhood Chain: pass, check or fail, with the reason and the four checks behind it (control, allowances, loans, default), reviews tied to a payment, and when it was read. Give id (an agent number) or cat (a JazzCat number). Go on only when grade is "pass" and stale is false. A snapshot, not a guarantee; who holds and controls it in full is agent_title.',
  inputSchema: {type: 'object', properties: {id: {type: 'integer', minimum: 1, maximum: 999999999, description: 'ERC-8004 agent number on Robinhood Chain, e.g. 26026'}, cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'or a JazzCat number, for that Cat\'s agent'}}, additionalProperties: false}};
const bad = m => Object.assign(Error(m), {status: 400}), whole = (v, max) => { const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v; return Number.isInteger(n) && n >= 1 && n <= max ? n : null; };

async function readGrade(path, {fetcher, timeoutMs}) {
  const r = await fetcher(`${SITE}/grade/${path}.json`, {redirect: 'manual', headers: {accept: 'application/json'}, signal: AbortSignal.timeout(timeoutMs)}), j = await r.json().catch(() => null);
  if (r.status === 404) throw Object.assign(Error(String(j?.error || 'There is no such agent on Robinhood Chain.').slice(0, 200)), {status: 404});
  if (!r.ok || j?.schema !== 'njc-grade/v1' || !Number.isInteger(j.agentId) || !GRADES.has(j.grade) || typeof j.stale !== 'boolean' || !Number.isFinite(Date.parse(j.readAt))) throw Error('The grade could not be read just now. That is not a pass. Try again in a minute.');
  return j;
}
/** One agent's grade. {id} or {cat}, exactly one. */
export async function agentGrade(args, {fetcher = (...a) => globalThis.fetch(...a), timeoutMs = 20_000} = {}) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {}, keys = Object.keys(a).filter(k => a[k] != null), need = 'agent_grade needs one of: id, an agent number on Robinhood Chain (for example {"id": 26026}), or cat, a JazzCat number (1 to 5678).';
  if (keys.length !== 1 || !['id', 'cat'].includes(keys[0])) throw bad(need);
  const n = whole(a[keys[0]], keys[0] === 'cat' ? 5678 : 999_999_999); if (!n) throw bad(need);
  const g = await readGrade(keys[0] === 'cat' ? `cat/${n}` : String(n), {fetcher, timeoutMs});
  if (keys[0] === 'id' ? g.agentId !== n : g.jazzCat !== n) throw Error('The grade could not be read just now. That is not a pass. Try again in a minute.');
  return g;
}
/** ?ids=1,2,3 → up to 25 different agent numbers, or null. */
export function idsOf(text) {
  const parts = String(text ?? '').split(',').map(s => s.trim()).filter(Boolean); if (!parts.length || parts.length > GRADES_MAX * 2) return null;
  const ids = [...new Set(parts.map(p => (/^\d{1,9}$/.test(p) ? Number(p) : 0)))]; return ids.every(n => n >= 1) && ids.length <= GRADES_MAX ? ids : null;
}
/** Many at once, five at a time. One that can't be read says so in its own row; when fewer than half can, it throws, so nothing is
 *  charged (shell P3). "No such agent" is an answer. */
export async function gradesOf(ids, {fetcher = (...a) => globalThis.fetch(...a), timeoutMs = 12_000} = {}) {
  const rows = new Array(ids.length); let next = 0;
  await Promise.all(Array.from({length: Math.min(5, ids.length)}, async () => { for (let i; (i = next++) < ids.length;) {
    try { const g = await agentGrade({id: ids[i]}, {fetcher, timeoutMs}); rows[i] = {agentId: g.agentId, grade: g.grade, word: g.word, why: g.why, checks: g.checks, stale: g.stale, readAt: g.readAt, page: g.links?.page ?? null}; }
    catch (e) { rows[i] = {agentId: ids[i], grade: null, error: e.status === 404 ? 'no such agent' : 'could not be read; that is not a pass', ...(e.status === 404 ? {} : {unread: true})}; } } }));
  const unread = rows.filter(r => r.unread).length; for (const r of rows) delete r.unread;
  if (!rows.some(r => r.grade) || unread * 2 > rows.length) throw Error('Too few of those agents could be read just now. Nothing was charged.');
  return {schema: 'njc-grades/v1', asks: 'Does this agent pass?', rules: LINKS + '/docs/grade/', counts: Object.fromEntries(['pass', 'check', 'fail'].map(k => [k, rows.filter(r => r.grade === k).length])), unread, unknown: rows.filter(r => !r.grade).length - unread, grades: rows, note: 'A snapshot, not a guarantee and not advice. Go on only where grade is "pass" and stale is false.'};
}
