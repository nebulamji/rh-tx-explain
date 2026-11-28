// Free reads over MCP (tg-4d deep review §10.4), in the same order as over HTTP: the guard perk for the wallet being
// checked, then the holder key on the MCP request (x-jazz-holder), then pay. Each check has a time budget: one still
// running past it answers PENDING (nothing charged), and a free read it takes after that answer is given back, so a
// read is never spent without an answer. A free read that throws or comes back incomplete is given back (§9.11).
// Returns null (pay), {pending: true}, {result}, {error, freeReadReturned} or {incomplete, freeReadReturned}.
const SLOW = Symbol('slow');

function within(p, ms) {
  let t;
  return Promise.race([p, new Promise(r => { t = setTimeout(() => r(SLOW), ms); })]).finally(() => clearTimeout(t));
}

async function one(start, giveBack, paidAs, {run, incomplete, budgetMs, waitUntil}) {
  const p = Promise.resolve().then(start).catch(() => null);
  const got = await within(p, budgetMs);
  if (got === SLOW) {
    // In a Worker, work left running after the response can be cancelled: the late check and its refund are registered
    // with waitUntil so a read taken after PENDING is always given back.
    const lateChain = p.then(late => late ? giveBack(late) : null).catch(() => {});
    waitUntil?.(lateChain);
    return {pending: true};
  }
  if (!got) return null;
  let result;
  try { result = await run(); } catch (e) { await giveBack(got); return {error: e?.message || String(e), freeReadReturned: true}; }
  if (incomplete(result)) { await giveBack(got); return {incomplete: result, freeReadReturned: true}; }
  return {result: {...result, payment: paidAs(got)}};
}

export async function freeRead({guard, holder, cat = null, run, incomplete = () => false, guardPaid, holderPaid, catPaid, refundGuard, refundHolder, refundCat, budgetMs = 8000, waitUntil = null}) {
  const o = {run, incomplete, budgetMs, waitUntil};
  if (guard) { const g = await one(guard, refundGuard, guardPaid, o); if (g) return g; }
  if (holder) { const h = await one(holder, refundHolder, holderPaid, o); if (h) return h; }
  // agent_flow_full (laptop 11-28): a JazzCat holder's free full read, after the $JAZZ holder key.
  if (cat) { const c = await one(cat, refundCat, catPaid, o); if (c) return c; }
  return null;
}
