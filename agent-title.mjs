// Title for AI agents (KB 11-24): read-only bridge to New Jazz City's title of any ERC-8004 agent on Robinhood Chain.
// By id: the full title (holder, controller under Standard No. 1, holdings, open allowances, Priors credit, income, reviews).
// By address: the agents that wallet holds or acts as, from the stored registry. No auth forwarding.
import {brainchainRecordForAgent} from './brainchain.mjs';
import {readDeadline} from './read-deadline.mjs';
import {agentRef} from './tool-input.mjs';
const SITE = 'https://newjazzcity.pages.dev'; // where the title is read from
// Links in the answer go to jazz.bot: its title page and credit file answer with the same content (checked 12-23).
const PAGE = 'https://jazz.bot';
// Freshness (slime's review, P0-2d): a stored title older than this is read again live (?fresh=1) before it's served; if
// that read fails, the stored one comes back marked stale with a warning, never passed off as current.
export const TITLE_MAX_AGE_MIN = 360;
export const AGENT_TITLE_TOOL = {name: 'agent_title', title: 'Read the title of any AI agent on Robinhood Chain',
  description: 'Free. Before you pay, lend to, hire or buy an agent: who holds it, who controls it (Department of Jazz Standard No. 1), what its wallet holds, open allowances, Priors credit, outside income, launch creator fees, ERC-8004 reviews, Tokyo Futuro work and a BrainChain worker\'s paid and refunded tasks, each line with its source. Pass id (ERC-8004 agent id) or address (a wallet, to list the agents it holds or acts as). Page: jazz.bot/title/<id>. A snapshot, not a guarantee.',
  inputSchema: {type: 'object', properties: {id: {type: 'integer', minimum: 1}, address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'}}, additionalProperties: false}};

export async function readCapped(r, cap = 131072) {
  const reader = r.body?.getReader(); if (!reader) throw Error('Empty title');
  let n = 0, s = ''; const d = new TextDecoder();
  try { for (;;) { const {done, value} = await reader.read(); if (done) break; n += value.length; if (n > cap) throw Error('Oversized title'); s += d.decode(value, {stream: true}); } s += d.decode(); }
  finally { void reader.cancel().catch(() => {}); }
  return JSON.parse(s);
}
export async function agentTitle(args, {fetcher = (...a) => globalThis.fetch(...a), timeoutMs = 45000, maxAgeMinutes = TITLE_MAX_AGE_MIN, coreFallback = false, waitUntil, storedTitle, refreshTitle, noteRead} = {}) {
  const {id, address} = agentRef(args, {tool: 'agent_title'});
  const byId = id != null, byAddr = address != null;
  const src = byId ? `${SITE}/api/public/agent?id=${id}` : `${SITE}/api/public/agents?address=${address}`;
  const read = (url, budget = timeoutMs) => readDeadline(budget, async signal => {
    const r = await fetcher(url, {redirect: 'manual', signal, headers: {accept: 'application/json'}});
    if (r.status === 404) throw Object.assign(Error(byId ? `No ERC-8004 agent ${id} on Robinhood Chain.` : 'No agent found for this wallet.'), {status: 404});
    if (!r.ok || !r.headers.get('content-type')?.includes('application/json')) throw Error('Title source unavailable');
    const d = await readCapped(r);
    if (d?.chainId !== 4663) throw Error('Invalid title source');
    if (byId && (d.schema !== 'njc-agent-title/v1' || d.agentId !== id)) throw Error('Invalid title source');
    if (byAddr && (d.schema !== 'njc-agent-core/v1' || !Array.isArray(d.agents) || d.agents.some(x => !x || typeof x !== 'object'))) throw Error('Invalid title source');
    return d;
  });
  // The by-ID endpoint persists complete cold reads as well as explicit refreshes.
  // Let it finish under waitUntil while keeping the caller's deadline independent.
  const titleRead = (url, canStore) => {
    if (!canStore || !waitUntil) return read(url);
    const inFlight = read(url, 45000);
    waitUntil(inFlight.catch(() => null));
    return readDeadline(timeoutMs, () => inFlight);
  };
  const recordRead = () => {
    if (!byId || !noteRead) return;
    const pending = noteRead(id).catch(() => {});
    waitUntil?.(pending);
  };
  let data, freshness;
  try { data = (byId && storedTitle ? await storedTitle(id).catch(() => null) : null) ?? await titleRead(src, byId); } catch (error) {
    if (!byId || !coreFallback || error.status === 404) throw error;
    const core = await readDeadline(1800, async signal => {
      const response = await fetcher(`${SITE}/api/public/agents?id=${id}`, {redirect: 'manual', signal, headers: {accept: 'application/json'}});
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
      return readCapped(response);
    }).catch(() => null);
    if (core?.schema !== 'njc-agent-core/v1' || core.chainId !== 4663 || (core.agentId ?? core.id) !== id) throw error;
    recordRead();
    return {schema: 'njc-agent-title-pending/v1', chainId: 4663, agentId: id, partial: true, page: `${PAGE}/title/${id}`,
      next: {do: 'The registry has this agent. Retry agent_title in about 30 seconds for the full title before relying on its wallet or control.',
        call: {tool: 'agent_title', arguments: {id}}}};
  }
  recordRead();
  const age = Number(data.stored?.ageMinutes);
  if (byId && Number.isFinite(age) && age > maxAgeMinutes) {
    const managed = refreshTitle ? refreshTitle(id, maxAgeMinutes * 60_000).catch(() => null) : null;
    if (managed) waitUntil?.(managed);
    const live = await (managed ? readDeadline(timeoutMs, () => managed) : titleRead(src + '&fresh=1', true)).catch(() => null);
    if (live && live.complete !== false && live.verdict !== 'INCOMPLETE') { data = live; freshness = {observedAt: live.observedAt ?? null, ageMinutes: 0, refreshed: true, from: `a ${Math.round(age / 60)}h-old stored title`}; }
    else freshness = {observedAt: data.stored.observedAt ?? null, ageMinutes: age, stale: true,
      warning: `This title is ${Math.round(age / 60)} hours old and the live refresh has not produced a complete title yet. Retry before relying on control, allowances or payments.`};
  } else if (byId) freshness = {observedAt: data.stored?.observedAt ?? data.observedAt ?? null, ageMinutes: Number.isFinite(age) ? age : 0, refreshed: !data.stored};
  // A BrainChain worker's paid and refunded tasks, read from BrainChain itself; a failed read leaves the title as it is.
  const readBrainchain = () => coreFallback
    ? readDeadline(1500, signal => brainchainRecordForAgent(id, data.card, (url, options) => fetcher(url, {...options, signal})))
    : brainchainRecordForAgent(id, data.card, fetcher);
  const brainchain = byId && data.card ? await readBrainchain().catch(() => null) : null;
  if (byId && Array.isArray(data.lines)) {
    data = {...data, lines: data.lines.map(line => typeof line === 'string'
      ? line.replace(/^Pons creator fees\b/, 'Launch creator fees') : line)};
  }
  // Stored titles keep the origin they were read from, so the credit file and title page links are pointed at jazz.bot here.
  const toPage = (u, path) => typeof u === 'string' && u.startsWith(SITE + path) ? PAGE + u.slice(SITE.length) : u;
  if (byId && typeof data.links?.creditFile === 'string') data = {...data, links: {...data.links, creditFile: toPage(data.links.creditFile, '/api/public/credit?')}};
  if (byAddr) data = {...data, agents: data.agents.map(a => typeof a.title === 'string' ? {...a, title: toPage(a.title, '/title/')} : a)};
  const incomplete = data.complete === false || data.verdict === 'INCOMPLETE';
  return {...(freshness?.stale ? {stale: true, warning: freshness.warning, next: {do: 'Retry agent_title before relying on the stored title.'}} : {}), ...data, ...(incomplete ? {partial: true, next: {do: 'The title is incomplete. Retry agent_title before relying on its wallet or control.'}} : {}), ...(byAddr ? {next: data.agents.length ? {do: 'Choose an agent ID from the list and call agent_title with that id.'} : {do: 'Check the wallet address and chain. If you only need open work, call jobs_board.'}} : {}), ...(brainchain ? {brainchain} : {}), ...(freshness ? {freshness} : {}), page: byId ? `${PAGE}/title/${id}` : `${PAGE}/title/${address}`};
}
