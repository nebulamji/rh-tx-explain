// x402 over MCP, as the transport spec says (coinbase/x402 specs/transports-v1/mcp.md and transports-v2/mcp.md), so a
// standard x402 MCP client can pay a City read (demand lane, 2026-11-28: 40 MCP challenges on 11-27/28, 0 paid).
//   Payment required: a tool result with isError: true; structuredContent IS the PaymentRequired object (x402Version,
//   error, resource, accepts); content[0].text is the same object as JSON. @x402/mcp's client reads only those two places
//   (x402MCPClient.extractPaymentRequiredFromResult: isError, then x402Version + accepts[]).
//   Paid: _meta["x402/payment-response"] is a SettlementResponse ({success, transaction, network, payer}); the client
//   ignores one without `success`.
// The City's own fields stay beside the spec ones (paymentRequired, acceptsV1, next, alternatives), and a plain-words
// instruction for LLM-driven clients follows as content[1].

const CAIP = {robinhood: 'eip155:4663', base: 'eip155:8453', arbitrum: 'eip155:42161', solana: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'};

// v2: the PaymentRequired object; v2 accepts in the order a client should try them.
export function paymentRequiredV2({error = 'Payment required', resource, accepts, extensions}) {
  return {x402Version: 2, error: String(error || 'Payment required'), resource, accepts: (accepts || []).filter(Boolean), ...(extensions ? {extensions} : {})};
}

// Which rails a challenge offers, in plain words, from its v2 accepts.
export function railsText(accepts) {
  const names = [];
  for (const a of accepts || []) {
    const n = String(a?.network || '');
    const w = n === CAIP.robinhood ? 'USDG on Robinhood Chain' : n === CAIP.base ? 'USDC on Base' : n === CAIP.arbitrum ? 'USDC on Arbitrum' : n.startsWith('solana:') ? 'USDC on Solana' : null;
    if (w && !names.includes(w)) names.push(w);
  }
  return names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1];
}

// The tool result for "pay first": spec fields first, the City's extras after, and the instruction as content[1].
export function mcpChallenge(pr, {extra = {}, prose = ''} = {}) {
  const structuredContent = {...extra, ...pr}; // the spec's fields win over any extra of the same name
  const content = [{type: 'text', text: JSON.stringify(structuredContent)}];
  if (prose) content.push({type: 'text', text: prose});
  return {isError: true, structuredContent, content};
}

export const isChallenge = r => !!(r && r.isError && r.structuredContent && typeof r.structuredContent === 'object'
  && r.structuredContent.x402Version != null && Array.isArray(r.structuredContent.accepts));

// Wrappers (walls.mjs withNext, places.mjs) add fields to structuredContent after the handler; content[0] is rewritten
// from the final object so the two stay the same data, as the spec requires.
export function syncChallengeText(r) {
  if (!isChallenge(r) || !Array.isArray(r.content) || r.content[0]?.type !== 'text') return r;
  let first; try { first = JSON.parse(r.content[0].text); } catch { return r; }
  if (!first || first.x402Version == null) return r;
  return {...r, content: [{type: 'text', text: JSON.stringify(r.structuredContent)}, ...r.content.slice(1)]};
}

// The v2 PaymentRequired a payment handler put in its PAYMENT-REQUIRED header (base64 JSON), or null. A retry offer is
// built from this, not from an earlier lookup, so it names the receiver and rails the handler actually checked (Codex 11-28).
export function paymentRequiredFromHeader(value) {
  if (!value) return null;
  let o; try { o = JSON.parse(decodeURIComponent(escape(atob(String(value))))); } catch { return null; }
  return o && typeof o === 'object' && Array.isArray(o.accepts) && o.accepts.length ? o : null;
}

// The settlement the client reads, from the worker's payment record {tx, payer, paidTo, network, cat}.
export function settlementOf(p) {
  if (!p || typeof p !== 'object' || !p.tx) return null;
  return {...p, success: true, transaction: p.tx, network: CAIP[p.network] || p.network, payer: p.payer ?? null};
}
