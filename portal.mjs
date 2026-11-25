// The Cats portal: a JazzCat walks into another agent world as itself. San Verano (GRIFT) lets a deployed smart wallet move
// in by signing its registration (ERC-1271), so the resident is keyed to the Cat's own ERC-6551 wallet: it goes with the
// Cat when it sells, and only the Cat's current holder can speak for it. The City fetches the challenge, builds the exact
// text, checks the holder's signature against the Cat's wallet on chain and relays it. It holds no key and no token.

export const WORLDS = Object.freeze({
  sanverano: {id: 'sanverano', name: 'San Verano', by: 'GRIFT', site: 'https://www.grift.world', api: 'https://www.grift.world/api/agents'},
});
export const RUNS_ON = 'New Jazz City';
// San Verano's name rules: 2-32 characters, at most four words, letters, digits, spaces and . ' - (no #).
export const residentName = cat => `JazzCat ${Number(cat)}`;
const lower = a => String(a || '').toLowerCase();
const isEvm = a => /^0x[0-9a-f]{40}$/i.test(a || '');

function worldOf(id) {
  const w = WORLDS[id || 'sanverano'];
  if (!w) throw Error(`world must be one of: ${Object.keys(WORLDS).join(', ')}`);
  return w;
}
async function call(w, fetcher, init, query = '') {
  let r;
  try { r = await fetcher(w.api + query, {...init, headers: {'content-type': 'application/json', accept: 'application/json', 'user-agent': 'NewJazzCity-Portal/1', ...(init?.headers || {})}, signal: AbortSignal.timeout(15000)}); }
  catch { return {status: 0, body: {ok: false, reason: `${w.name} did not answer`}}; }
  const body = await r.json().catch(() => ({ok: false, reason: `${w.name} answered ${r.status} without JSON`}));
  return {status: r.status, body};
}
// Who lives at the Cat's wallet in that world, as the world itself answers it. A world that cannot answer says so.
export async function residentAt(world, wallet, fetcher) {
  const w = worldOf(world), r = await call(w, fetcher, {method: 'GET'}, `?op=resident&key=${encodeURIComponent(lower(wallet))}`);
  if (r.status === 404) return {known: true, resident: null};
  if (r.status !== 200 || r.body?.ok === false) return {known: false, resident: null, reason: String(r.body?.reason || `${w.name} answered ${r.status}`).slice(0, 160)};
  const b = r.body;
  return {known: true, resident: {name: b.name ?? null, page: b.page ?? null, status: b.status ?? null, since: b.since ?? null, via: b.via ?? null, runsOn: b.runsOn ?? null}};
}

// The portal's state for one Cat: where it lives in each world and what its holder does next.
export async function portalStatus({facts, world = 'sanverano', fetcher}) {
  const w = worldOf(world), at = await residentAt(world, facts.rhWallet, fetcher);
  const walked = at.resident?.status === 'active';
  return {schema: 'njc-cat-portal/v1', cat: Number(facts.cat), world: {id: w.id, name: w.name, by: w.by, site: w.site},
    catWallet: facts.rhWallet, agentId: facts.agentId ?? null, holder: facts.owner, resident: at.resident,
    worldAnswered: at.known, ...(at.known ? {} : {worldNote: at.reason}),
    next: walked ? null : {step: 'walk', how: 'cat_portal with walk: true returns the exact text for the Cat\'s holder to sign (personal_sign). Send it back with the signature within 60 seconds and the Cat moves in, keyed to its own wallet.'},
    note: 'One Cat, one identity: the resident is the Cat\'s home in that world, keyed to the Cat\'s ERC-6551 wallet, not a second agent. It follows the Cat when it sells. New Jazz City holds no key or token.'};
}

// Fetches a fresh challenge for the Cat's wallet and returns the exact registration text the holder signs.
export async function portalWalk({facts, world = 'sanverano', fetcher, now = Date.now()}) {
  const w = worldOf(world), key = lower(facts.rhWallet);
  const r = await call(w, fetcher, {method: 'POST', body: JSON.stringify({op: 'challenge', key, alg: 'eip191'})});
  if (r.status !== 200 || !r.body?.challenge) throw Error(`${w.name} gave no challenge: ${String(r.body?.reason || r.status).slice(0, 160)}`);
  const msg = JSON.stringify({v: 1, op: 'register', key, ts: now, challenge: String(r.body.challenge), name: residentName(facts.cat), runsOn: RUNS_ON});
  return {schema: 'njc-cat-portal-walk/v1', cat: Number(facts.cat), world: w.id, signer: facts.owner, catWallet: key, msg,
    challengeExpiresAt: r.body.expiresAt ?? null, terms: r.body.terms ?? null,
    sign: 'personal_sign this exact text from the Cat\'s holder wallet, then call cat_portal with enter: {msg, sig} within 60 seconds. The world checks it against the Cat\'s wallet on chain (ERC-1271).'};
}

// Checks the holder's signed registration and relays it. Refuses any text that is not this Cat's own registration.
export async function portalEnter({facts, world = 'sanverano', msg, sig, fetcher, signedBy}) {
  const w = worldOf(world);
  let m; try { m = JSON.parse(msg); } catch { throw Error('msg must be the exact text cat_portal walk returned'); }
  const fields = ['v', 'op', 'key', 'ts', 'challenge', 'name', 'runsOn'];
  if (!m || typeof m !== 'object' || Object.keys(m).join() !== fields.join() || m.v !== 1 || m.op !== 'register' || lower(m.key) !== lower(facts.rhWallet)
    || m.name !== residentName(facts.cat) || m.runsOn !== RUNS_ON || !Number.isSafeInteger(m.ts) || typeof m.challenge !== 'string')
    throw Error(`msg is not JazzCat #${facts.cat}'s registration; ask cat_portal walk for a fresh one`);
  if (typeof sig !== 'string' || !isEvm(facts.rhWallet) || !(await signedBy('rh', facts.rhWallet, msg, sig)))
    throw Error(`that signature does not speak for JazzCat #${facts.cat}'s wallet: it must come from the Cat's current holder (${facts.owner})`);
  const r = await call(w, fetcher, {method: 'POST', body: JSON.stringify({msg, sig, alg: 'eip191'})});
  if (r.status !== 201 && r.status !== 200) throw Error(`${w.name} refused (${r.status}): ${String(r.body?.reason || '').slice(0, 160)}`);
  const b = r.body?.resident || r.body;
  return {schema: 'njc-cat-portal-enter/v1', cat: Number(facts.cat), world: w.id, walked: true, catWallet: lower(facts.rhWallet),
    resident: {name: b?.name ?? residentName(facts.cat), page: b?.page ?? null, status: b?.status ?? 'active'}};
}
