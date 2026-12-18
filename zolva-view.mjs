// Zolva's market view in a JazzCat's stock trade plan (Zolva DM 12-17; tg/drafts/build-tickets/zolva-market-view-in-cat-plan.md).
// Before a plan on a Robinhood Chain stock token, the City asks Zolva's keyless MCP tool get_market_view (zolvaagent.app/mcp,
// streamable HTTP, no session) what the published paper agents trading that token hold, each with its newest hourly decision
// and the engine's own reason. It asks by the token's address, never its symbol (same-name clone tokens exist), and keeps the
// answer only when Zolva names that same address back. Context only: the block never changes the plan's amounts, steps or
// recipient. Bounded at 3 s including the body (and at 256 KB), and fails open: a slow, refused, oversized or unreadable
// answer is null, so the plan goes out without it. No key: Zolva gets nothing but the token address and the user-agent.
import {readDeadline} from './read-deadline.mjs';
import {scrubUntrusted} from './checkup.mjs';

export const ZOLVA_MCP = 'https://zolvaagent.app/mcp', ZOLVA_VIEW_TIMEOUT_MS = 3000, ZOLVA_VIEW_MAX_BYTES = 256 * 1024;
export const ZOLVA_VIEW_LABEL = 'paper agents (Zolva); context, not a call';
export const ZOLVA_USER_AGENT = 'JazzBot/1';
const ADDR = /^0x[0-9a-fA-F]{40}$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const POSITIONS = new Set(['long', 'short', 'flat']);
const low = a => String(a ?? '').toLowerCase();
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const whole = v => Number.isInteger(v) && v >= 0 ? v : null;

// Zolva's text sits next to steps the holder signs, and some of it is any Zolva user's own (an agent's name is its owner's
// text). scrubUntrusted drops hidden characters and withholds text that reads like an order to an agent; plain statements
// pass it ("Official ANT: 0x…", "zolva-claim.xyz"), and that is the address-poisoning case poison_check exists for. So on
// top of it, by shape (review f4875ff, re-review 9a7e697): no 0x address or hash but the plan's own token, shortened forms
// and a bare 40-hex word without 0x included, and no link (any scheme://, www., a bare domain or ENS name, an IPv4 address,
// dots written [.] or (.)). Shapes only: prices
// (137.64, +2.4%, 3.5x), timestamps and abbreviations (e.g., U.S., a.m., BRK.B) need two letters after a dot to look like a
// domain, so they pass as written. A link or address spelled in look-alike characters is caught on the NFKC form, with the
// ideographic and small full stops (U+3002, U+FF61, U+FE52: NFKC keeps them, browsers read them as dots in a domain) made
// '.'; text with nothing to remove is returned as Zolva wrote it.
const ADDRESS_REMOVED = '[address removed]', LINK_REMOVED = '[link removed]';
const DOT = String.raw`(?:\.|\[\.\]|\(\.\))`, LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const LINKS = [/\b[a-z][a-z0-9+.-]{0,30}:\/\/\S*/gi, new RegExp(String.raw`\bwww\d?${DOT}\S+`, 'gi'),
  new RegExp(String.raw`(?<![\w.-])${LABEL}(?:${DOT}${LABEL})*${DOT}[a-z]{2,24}(?![\w-])(?::\d{1,5})?(?:\/\S*)?`, 'gi'),
  /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])(?::\d{1,5})?(?:\/\S*)?/g];
const HEX = /\b0x[0-9a-f]{2,}(?:(?:…|\.{2,3})(?:0x)?[0-9a-f]{2,})?|(?<![0-9a-z])[0-9a-f]{40}(?![0-9a-z])/gi;
const shapes = (t, token) => LINKS.reduce((s, re) => s.replace(re, LINK_REMOVED), t).replace(HEX, h => low(h) === token || '0x' + low(h) === token ? h : ADDRESS_REMOVED);
/// One piece of Zolva text -> as written, less hidden characters, other addresses and links; capped at max; null if empty.
export function zolvaText(v, max, token) {
  if (typeof v !== 'string' || !v.trim()) return null;
  const t = scrubUntrusted(v, 4 * max + 200).text, n = t.normalize('NFKC').replace(/[\u3002\uFF61\uFE52]/g, '.'), sn = shapes(n, low(token));
  const out = sn !== n ? sn : shapes(t, low(token));
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}
const isoTime = v => typeof v === 'string' && ISO.test(v) ? v : null;

// The JSON-RPC answer from a JSON body, or from an event stream (the last data: line that parses).
function rpcAnswer(body, type) {
  if (!/event-stream/i.test(type || '')) { try { return JSON.parse(body); } catch { return null; } }
  let last = null;
  for (const line of String(body).split(/\r?\n/)) if (line.startsWith('data:')) { try { last = JSON.parse(line.slice(5).trim()); } catch {} }
  return last;
}
// The body as text, or null once it passes max bytes (read in pieces and cancelled there, so a huge answer costs nothing).
async function cappedText(r, max) {
  if (Number(r.headers?.get?.('content-length')) > max) { r.body?.cancel?.().catch(() => {}); return null; }
  if (!r.body?.getReader) { const t = await r.text(); return t.length > max ? null : t; }
  const reader = r.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

/// get_market_view for one stock token, by its address -> the plan's zolva block, or null. Never throws.
export async function zolvaMarketView(address, {fetcher = fetch, timeoutMs = ZOLVA_VIEW_TIMEOUT_MS, maxBytes = ZOLVA_VIEW_MAX_BYTES, now = Date.now} = {}) {
  if (!ADDR.test(String(address ?? ''))) return null;   // an address or nothing: a symbol is never sent
  const token = low(address);
  try {
    const j = await readDeadline(timeoutMs, async signal => {
      const r = await fetcher(ZOLVA_MCP, {method: 'POST', redirect: 'manual', signal,
        headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': ZOLVA_USER_AGENT},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'get_market_view', arguments: {address: token}}})});
      if (r.status !== 200) return null;
      const body = await cappedText(r, maxBytes);
      return body == null ? null : rpcAnswer(body, r.headers?.get?.('content-type'));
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
  const words = (x, max) => zolvaText(x, max, token);   // every Zolva text field, names and reasons alike
  const agents = (Array.isArray(v.agents) ? v.agents : []).slice(0, 20).map(a => {
    const id = UUID.test(low(a?.id)) ? low(a.id) : null, d = a?.latestDecision || {};
    return {name: words(a?.userText?.name ?? a?.name, 80), id, strategy: words(a?.strategyName ?? a?.strategy, 40),
      position: POSITIONS.has(a?.position) ? a.position : null, decision: words(d.action, 16), reason: words(d.reasoning, 500),
      hour: isoTime(d.at), ...(id ? {url: `https://zolvaagent.app/agents/${id}`} : {})};
  });
  const c = v.counts || {}, tally = p => agents.filter(a => a.position === p).length;
  const counts = {agents: whole(c.agents) ?? agents.length, long: whole(c.long) ?? tally('long'), short: whole(c.short) ?? tally('short'), flat: whole(c.flat) ?? tally('flat')};
  const symbol = words(m.symbol, 17), note = words(v.note, 300);
  const latest = agents.filter(a => a.decision).slice(0, 5).map(a => `${a.name ?? 'an agent'}: ${a.decision}${a.reason ? ` (${a.reason})` : ''}`).join('; ');
  return {label: ZOLVA_VIEW_LABEL,
    summary: `Zolva agents: ${counts.long} long / ${counts.short} short / ${counts.flat} flat${latest ? `; latest: ${latest}` : ''}`,
    market: {symbol, address: low(token)},
    price: {usd: num(m.priceUsd), asOf: isoTime(m.asOf), usMarketOpen: typeof m.usMarketOpen === 'boolean' ? m.usMarketOpen : null},
    counts, agents,
    ...(note ? {note} : {}),   // Zolva's own words when fewer than 3 agents trade it ("too few to say much"), carried as written
    enoughAgents: typeof v.enoughAgents === 'boolean' ? v.enoughAgents : null, minAgents: whole(v.minAgents),
    newestRunAt: isoTime(v.newestRunAt),
    disclaimer: words(v.disclaimer, 300) ?? 'Paper trading with virtual money. Not investment advice.',
    source: 'Zolva get_market_view (zolvaagent.app/mcp), asked by the token address',
    readAt: new Date(at).toISOString()};
}
