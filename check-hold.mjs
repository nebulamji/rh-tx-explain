// P0 reliability, section 2 (laptop 12-27, tg/drafts/build-tickets/P0-reliability.md): the paid wallet-history checks
// that fail cold are held. While a check is held, every surface says "temporarily unavailable" BEFORE any payment request
// or signature: its /x402 route answers 503 with Retry-After and no 402 offer, its Raeto tool the same, its MCP tool's
// description says so and a call answers it without building a payment, and the discovery documents (/.well-known/x402,
// openapi.json, the agent card, the Cat #1 registration, /services, the buy page, A2A, llms.txt, the brief) leave it out
// of what is for sale. The City round does not deliver a held read for a job. halt-check is never held here.
//
// One switch per check, default held. A check comes back only when its own variable reads exactly "off":
//   HOLD_POISON_CHECK, HOLD_SEND_CHECK, HOLD_FULL_CHECK
// Release one through a reviewed PR that adds `HOLD_<CHECK> = "off"` to wrangler.toml [vars] (a variable set only in the
// dashboard is dropped by the next `wrangler deploy`, which puts the check back on hold). Set it only after the bar in
// docs/checks-hold.md: 20 of 20 cold signed runs in each of 3 separate clock hours, on a preview Worker.
//
// What a held route still does: a request that carries a payment made before the hold (an x402 authorization already
// claimed and queued with its prepared answer) can collect that answer (worker.mjs heldGate). Nothing else passes: no token
// transfer (X-PAYMENT-TX) is redeemed and no coin is quoted (X-PAY-TOKEN); transfers sent in the hour before the hold went
// live are listed for refunds by scripts/held-token-transfers.mjs. Nothing new is offered, verified, claimed or settled.
export const HOLD_VARS = Object.freeze({'poison-check': 'HOLD_POISON_CHECK', 'send-check': 'HOLD_SEND_CHECK', 'full-check': 'HOLD_FULL_CHECK'});
export const HOLD_RETRY_AFTER_S = 3600;
// What a failed read costs, worded so it is true for every rail (review 12-28 P3): an x402 authorization is settled only after
// a whole read; a set settles before it plays; a token payment is a transfer the buyer makes before the read.
export const FAILED_READ_TERMS = 'A read paid with an x402 authorization that cannot complete answers HTTP 503, and that payment is never settled. Two exceptions: a set bought at /x402/set settles before it plays (a set that fails leaves a one-time replay credit), and a token payment (X-PAYMENT-TX) is a transfer you send before the read.';
// Every check released: the preview Worker's vars for the re-enable runs (docs/checks-hold.md) and the paid-path tests.
export const RELEASE_ALL = Object.freeze(Object.fromEntries(Object.values(HOLD_VARS).map(v => [v, 'off'])));
const NAMES = Object.freeze({'poison-check': 'The poison check', 'send-check': 'The send check', 'full-check': 'The full check'});
const TOOLS = Object.freeze({poison_check: 'poison-check', send_check: 'send-check', full_check: 'full-check'});

let ENV = null; // set per request (worker.mjs setGlobals), so every builder stays synchronous
export function setHoldEnv(env) { ENV = env || null; }
export const holdable = route => Object.hasOwn(HOLD_VARS, route);
export const isHeld = (route, env = ENV) => holdable(route) && env?.[HOLD_VARS[route]] !== 'off';
export const heldRoutes = (env = ENV) => Object.keys(HOLD_VARS).filter(r => isHeld(r, env));
export const routeOfTool = name => TOOLS[name] || null;
export const toolHeld = (name, env = ENV) => !!routeOfTool(name) && isHeld(routeOfTool(name), env);

export const heldReason = route => `${NAMES[route] || 'This check'} is temporarily unavailable. Its wallet-history read cannot finish reliably right now, so it is not on sale: no payment is asked and nothing is charged. Ask again later.`;
export function heldBody(route, {signed = false} = {}) {
  return {check: route, available: false, held: true, error: 'temporarily unavailable', reason: heldReason(route), paid: false,
    retryAfterSeconds: HOLD_RETRY_AFTER_S, ...(signed ? {note: 'This request charged nothing: the payment it carried was not verified, claimed or settled.'} : {}),
    stillOnSale: 'halt-check'};
}
export function heldResponse(route, opts) {
  return new Response(JSON.stringify(heldBody(route, opts)), {status: 503, headers: {'content-type': 'application/json',
    'retry-after': String(HOLD_RETRY_AFTER_S), 'cache-control': 'no-store', 'access-control-allow-origin': '*'}});
}
// The MCP answer: a plain tool error, no x402 structure, so no client reads it as a price to sign.
export const heldMcpResult = (route, opts) => { const j = heldBody(route, opts); return {isError: true, structuredContent: j, content: [{type: 'text', text: JSON.stringify(j)}]}; };

// A held tool keeps its name and inputs in the MCP list; its description says it is not on sale.
export function heldTool(t, env = ENV) {
  const route = t?.route || routeOfTool(t?.name);
  if (!route || !isHeld(route, env)) return t;
  const extra = route === 'send-check' ? ' The free contract-evidence form (chain plus swapToken, no wallet history) still answers.' : '';
  return {...t, description: `Temporarily unavailable: ${heldReason(route)}${extra}`};
}
export const onSale = (tools, env = ENV) => tools.filter(t => !t.route || !isHeld(t.route, env));
export const heldList = (tools, origin, env = ENV) => tools.filter(t => t.route && isHeld(t.route, env))
  .map(t => ({route: t.route, tool: t.name, title: t.title, resource: `${origin}/x402/${t.route}`, status: 'temporarily unavailable', note: heldReason(t.route)}));
export const heldLine = (tools, env = ENV) => { const h = tools.filter(t => t.route && isHeld(t.route, env)); return h.length ?
  `Temporarily unavailable (not on sale, no payment asked): ${h.map(t => t.name).join(', ')}.` : null; };
// A registration card's x402 services, without the held routes.
export const servicesOnSale = (services, env = ENV) => services.filter(s => {
  const m = /\/x402\/([a-z-]+)/.exec(String(s?.endpoint || '')); return !m || !isHeld(m[1], env); });
