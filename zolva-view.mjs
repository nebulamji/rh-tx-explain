// Zolva's market view in a JazzCat's stock trade plan (Zolva DM 12-17; tg/drafts/build-tickets/zolva-market-view-in-cat-plan.md).
// Before a plan on a Robinhood Chain stock token, the City asks Zolva's keyless MCP tool get_market_view (zolvaagent.app/mcp,
// streamable HTTP, no session) what the published paper agents trading that token hold, each with its newest hourly decision
// and the engine's own reason. It asks by the token's address, never its symbol (same-name clone tokens exist), and keeps the
// answer only when Zolva names that same address back. Context only: the block never changes the plan's amounts, steps or
// recipient. Bounded at 3 s including the body, and fails open: a slow, refused or unreadable answer is null, so the plan goes
// out without it. No key: the City holds no Zolva secret and sends Zolva nothing but the token address.
import {readDeadline} from './read-deadline.mjs';
import {scrubUntrusted} from './checkup.mjs';

export const ZOLVA_MCP = 'https://zolvaagent.app/mcp', ZOLVA_VIEW_TIMEOUT_MS = 3000;
export const ZOLVA_VIEW_LABEL = 'paper agents (Zolva); context, not a call';
const ADDR = /^0x[0-9a-fA-F]{40}$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POSITIONS = new Set(['long', 'short', 'flat']);
const low = a => String(a ?? '').toLowerCase();
// Zolva's own words pass through as written, so they match Zolva's records: hidden characters are dropped, each is capped,
// and text that reads like an order to an agent is withheld (checkup.mjs, as for other partners' text).
const words = (v, max) => typeof v === 'string' && v.trim() ? scrubUntrusted(v, max).text : null;
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const whole = v => Number.isInteger(v) && v >= 0 ? v : null;

// The JSON-RPC answer from a JSON body, or from an event stream (the last data: line that parses).
function rpcAnswer(body, type) {
  if (!/event-stream/i.test(type || '')) { try { return JSON.parse(body); } catch { return null; } }
  let last = null;
  for (const line of String(body).split(/\r?\n/)) if (line.startsWith('data:')) { try { last = JSON.parse(line.slice(5).trim()); } catch {} }
  return last;
}

/// get_market_view for one stock token, by its address -> the plan's zolva block, or null. Never throws.
export async function zolvaMarketView(address, {fetcher = fetch, timeoutMs = ZOLVA_VIEW_TIMEOUT_MS, now = Date.now} = {}) {
  if (!ADDR.test(String(address ?? ''))) return null;   // an address or nothing: a symbol is never sent
  const token = low(address);
  try {
    const j = await readDeadline(timeoutMs, async signal => {
      const r = await fetcher(ZOLVA_MCP, {method: 'POST', redirect: 'manual', signal,
        headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'NewJazzCity/1'},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'get_market_view', arguments: {address: token}}})});
      if (r.status !== 200) return null;
      return rpcAnswer(await r.text(), r.headers?.get?.('content-type'));
    });
    return viewBlock(j, token, now());
  } catch { return null; }
}

/// One get_market_view JSON-RPC answer -> the block; null unless it is about exactly this token.
export function viewBlock(j, token, at = Date.now()) {
  const res = j?.result;
  if (!res || j.error || res.isError) return null;
  let v = res.structuredContent;
  if (!v || typeof v !== 'object') {
    const t = (Array.isArray(res.content) ? res.content : []).find(c => c?.type === 'text' && typeof c.text === 'string');
    try { v = t ? JSON.parse(t.text) : null; } catch { v = null; }
  }
  const m = v?.market;
  if (!m || !ADDR.test(String(token ?? '')) || low(m.address) !== low(token)) return null;   // another token (a clone, a same-name listing): not this plan's
  const agents = (Array.isArray(v.agents) ? v.agents : []).slice(0, 20).map(a => {
    const id = UUID.test(low(a?.id)) ? low(a.id) : null, d = a?.latestDecision || {};
    return {name: words(a?.userText?.name ?? a?.name, 80), id, strategy: words(a?.strategyName ?? a?.strategy, 40),
      position: POSITIONS.has(a?.position) ? a.position : null, decision: words(d.action, 16), reason: words(d.reasoning, 500),
      hour: words(d.at, 40), ...(id ? {url: `https://zolvaagent.app/agents/${id}`} : {})};
  });
  const c = v.counts || {}, tally = p => agents.filter(a => a.position === p).length;
  const counts = {agents: whole(c.agents) ?? agents.length, long: whole(c.long) ?? tally('long'), short: whole(c.short) ?? tally('short'), flat: whole(c.flat) ?? tally('flat')};
  const symbol = words(m.symbol, 17), note = words(v.note, 300);
  const latest = agents.filter(a => a.decision).slice(0, 5).map(a => `${a.name ?? 'an agent'}: ${a.decision}${a.reason ? ` (${a.reason})` : ''}`).join('; ');
  return {label: ZOLVA_VIEW_LABEL,
    summary: `Zolva agents: ${counts.long} long / ${counts.short} short / ${counts.flat} flat${latest ? `; latest: ${latest}` : ''}`,
    market: {symbol, address: low(token)},
    price: {usd: num(m.priceUsd), asOf: words(m.asOf, 40), usMarketOpen: typeof m.usMarketOpen === 'boolean' ? m.usMarketOpen : null},
    counts, agents,
    ...(note ? {note} : {}),   // Zolva's own words when fewer than 3 agents trade it ("too few to say much"), carried as written
    enoughAgents: typeof v.enoughAgents === 'boolean' ? v.enoughAgents : null, minAgents: whole(v.minAgents),
    newestRunAt: words(v.newestRunAt, 40),
    disclaimer: words(v.disclaimer, 300) ?? 'Paper trading with virtual money. Not investment advice.',
    source: 'Zolva get_market_view (zolvaagent.app/mcp), asked by the token address',
    readAt: new Date(at).toISOString()};
}
