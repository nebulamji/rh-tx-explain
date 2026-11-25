// Sign in with Orbio for JazzCats. A Cat's current holder connects their own Orbio balance once, and the City's runtime
// runs that Cat's model and tool calls on it through New Jazz City's registered Orbio app (Orbio adds the app's fee on
// top and pays it to the City in USDG). The connection is bound to the Cat's control fingerprint (DoJ Standard No. 1,
// Rule G): when control of the Cat changes (a sale, a sale and buy-back, any change higher on its ownership path), the
// City revokes it at Orbio and deletes it, so a seller's balance never pays for a buyer's Cat. Tokens are kept sealed
// (AES-GCM); nothing here holds a key that moves funds.

export const ORBIO = Object.freeze({authorize: 'https://www.orbio.so/oauth/authorize', token: 'https://www.orbio.so/api/oauth/token',
  revoke: 'https://www.orbio.so/api/oauth/revoke', userinfo: 'https://www.orbio.so/api/oauth/userinfo', gateway: 'https://api.orbio.so/api/v1'});
export const SCOPE = 'openid wallet balance inference tools';
export const CONNECT_WINDOW_S = 900, STATE_TTL_S = 600, ASK_WINDOW_S = 600, LEASE_S = 30;
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-5.5', MAX_TOKENS = 4096, MAX_PROMPT_CHARS = 60000;
export const GRANTS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_grants(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, wallet TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`;
export const STATES_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_states(state TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
 fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, verifier TEXT NOT NULL, exp INTEGER NOT NULL)`;

const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64url = b => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const random = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const challengeOf = async verifier => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));

export const connectMessage = ({cat, fingerprint, holder, at}) => ['New Jazz City: run my JazzCat on my Orbio balance', `Cat: #${cat}`,
  `Control fingerprint: ${fingerprint}`, `Holder: ${lower(holder)}`, 'It ends when control of the Cat changes.', `At: ${at}`].join('\n');
export const disconnectMessage = ({cat, holder, at}) => ['New Jazz City: stop running my JazzCat on my Orbio balance', `Cat: #${cat}`,
  `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');
export const askMessage = ({cat, holder, at}) => ['New Jazz City: my JazzCat may ask Orbio for the next 10 minutes', `Cat: #${cat}`,
  `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');

// deps: {db, fetcher, clock, config: {clientId, clientSecret, redirectUri, tokenKey}, facts(cat) -> {owner, epoch},
//        control(cat) -> {fingerprint}, signedBy(account, message, signature) -> bool}
function configured(deps) {
  const c = deps.config || {};
  if (!c.clientId || !c.clientSecret || !c.redirectUri || !c.tokenKey) throw Error('The City\'s Orbio app is not set up yet.');
  if (!deps.db?.prepare) throw Error('Orbio connection storage unavailable.');
  return c;
}
async function sealKey(tokenKey) {
  const raw = unb64(tokenKey); if (raw.length !== 32) throw Error('Orbio token key must be 32 bytes.');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(obj, tokenKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, await sealKey(tokenKey), enc.encode(JSON.stringify(obj))));
  return b64url(iv) + '.' + b64url(ct);
}
export async function unseal(s, tokenKey) {
  const [iv, ct] = String(s).split('.');
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unb64(iv)}, await sealKey(tokenKey), unb64(ct))));
}
async function tokenCall(params, deps) {
  const c = deps.config, r = await deps.fetcher(ORBIO.token, {method: 'POST', signal: AbortSignal.timeout(15000),
    headers: {'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + btoa(c.clientId + ':' + c.clientSecret)}, body: new URLSearchParams(params).toString()});
  const body = await r.json().catch(() => ({}));
  return {ok: r.ok && typeof body.access_token === 'string', status: r.status, ...body};
}
async function loadGrant(db, cat) {
  try { return await db.prepare('SELECT cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at FROM njc_orbio_grants WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (/no such table/i.test(e?.message || '')) return null; throw e; }
}
// Ends a connection: tells Orbio to disconnect the app from that account (best effort), then forgets it.
export async function endGrant(cat, deps, row) {
  row ??= await loadGrant(deps.db, cat); if (!row) return false;
  try {
    const t = await unseal(row.sealed, deps.config.tokenKey), c = deps.config;
    await deps.fetcher(ORBIO.revoke, {method: 'POST', signal: AbortSignal.timeout(10000), headers: {'content-type': 'application/x-www-form-urlencoded',
      authorization: 'Basic ' + btoa(c.clientId + ':' + c.clientSecret)}, body: new URLSearchParams({token: t.refresh, token_type_hint: 'refresh_token'}).toString()});
  } catch {}
  await deps.db.prepare('DELETE FROM njc_orbio_grants WHERE cat=? AND sealed=?').bind(Number(cat), row.sealed).run();
  return true;
}
// Rule G: the connection is honoured only while the Cat's control fingerprint and holder are the ones it was made under.
// A fingerprint that cannot be read refuses the call but keeps the connection (fail closed, not destructive).
async function liveGrant(cat, deps) {
  const row = await loadGrant(deps.db, cat); if (!row) return {row: null};
  // The fingerprint, and also the Cat's own ownership epoch and holder: Genesis's epoch rises on every transfer, so a sale
  // and buy-back stays dead even under a resolver that would hand the old fingerprint back.
  let now, facts; try { [now, facts] = await Promise.all([deps.control(cat), deps.facts(cat)]); } catch { throw Error('Control of JazzCat #' + cat + ' could not be read just now; nothing was spent. Try again.'); }
  if (!now?.fingerprint || facts?.epoch == null || !facts?.owner) throw Error('Control of JazzCat #' + cat + ' could not be read just now; nothing was spent. Try again.');
  if (lower(now.fingerprint) !== lower(row.fingerprint) || String(facts.epoch) !== String(row.epoch) || lower(facts.owner) !== lower(row.holder)) {
    await endGrant(cat, deps, row); return {row: null, ended: 'Control of the Cat changed since its holder connected Orbio, so the connection was revoked (Standard No. 1, Rule G).'}; }
  return {row};
}
// A fresh access token, refreshing under a lease: Orbio's refresh tokens are single use, and presenting one twice
// disconnects the person, so only the request that wins the lease refreshes, and it saves the new pair before using it.
async function accessFor(row, deps) {
  const c = deps.config, now = sec(deps.clock());
  if (row.expires - 60 > now) return (await unseal(row.sealed, c.tokenKey)).access;
  const won = await deps.db.prepare('UPDATE njc_orbio_grants SET lease=? WHERE cat=? AND lease<? AND sealed=?').bind(now + LEASE_S, row.cat, now, row.sealed).run();
  if (!won?.meta?.changes) {
    await new Promise(r => setTimeout(r, 1500));
    const again = await loadGrant(deps.db, row.cat);
    if (again && again.sealed !== row.sealed && again.expires - 60 > sec(deps.clock())) return (await unseal(again.sealed, c.tokenKey)).access;
    throw Error('The Cat\'s Orbio session is renewing; try again in a few seconds.');
  }
  const t = await unseal(row.sealed, c.tokenKey), r = await tokenCall({grant_type: 'refresh_token', refresh_token: t.refresh}, deps);
  if (!r.ok) {
    if (r.error === 'invalid_grant') { await deps.db.prepare('DELETE FROM njc_orbio_grants WHERE cat=? AND sealed=?').bind(row.cat, row.sealed).run(); throw Error('Orbio ended this connection; the holder can connect again.'); }
    await deps.db.prepare('UPDATE njc_orbio_grants SET lease=0 WHERE cat=?').bind(row.cat).run();
    throw Error('Orbio did not renew the session (' + r.status + '); try again.');
  }
  const sealed = await seal({access: r.access_token, refresh: r.refresh_token || t.refresh}, c.tokenKey);
  await deps.db.prepare('UPDATE njc_orbio_grants SET sealed=?,expires=?,lease=0 WHERE cat=?').bind(sealed, now + Number(r.expires_in || 3600), row.cat).run();
  return r.access_token;
}

export async function orbioStatus(cat, deps) {
  const facts = await deps.facts(cat), control = await deps.control(cat).catch(() => null);
  let live = {row: null}; try { if (deps.db?.prepare) live = await liveGrant(cat, deps); } catch (e) { live = {row: null, note: e.message}; }
  const at = sec(deps.clock()), fingerprint = control?.fingerprint ?? null;
  return {schema: 'njc-cat-orbio/v1', cat: Number(cat), holder: facts.owner, controlFingerprint: fingerprint,
    connected: !!live.row, ...(live.row ? {since: live.row.at, scope: live.row.scope} : {}),
    ...(live.ended ? {ended: live.ended} : {}), ...(live.note ? {note: live.note} : {}),
    ...(!live.row && fingerprint ? {connect: {sign: connectMessage({cat, fingerprint, holder: facts.owner, at}), at,
      how: `The Cat's holder (${facts.owner}) personal_signs this exact text, then POSTs {at, signature} to /cat/${cat}/orbio/connect within 15 minutes and opens the authorizeUrl it returns to sign in with Orbio.`}} : {}),
    terms: 'The Cat\'s model and tool calls run on the holder\'s own Orbio balance through New Jazz City\'s Orbio app; Orbio shows the app\'s fee on its sign-in screen. The connection ends when control of the Cat changes, or when the holder disconnects.'};
}

export async function orbioConnect(cat, {at, signature} = {}, deps) {
  const c = configured(deps), now = sec(deps.clock()), t = Number(at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw Error('at must be the time in the text you signed, within the last 15 minutes.');
  const [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat)]);
  if (!control?.fingerprint) throw Error('Control of JazzCat #' + cat + ' could not be read just now. Try again.');
  if (control.guarded === false) throw Error('JazzCat #' + cat + '\'s ownership path is not guarded, and Standard No. 1 (Rule G) refuses a grant on an unguarded path.');
  const message = connectMessage({cat, fingerprint: control.fingerprint, holder: facts.owner, at: t});
  if (typeof signature !== 'string' || !(await deps.signedBy(facts.owner, message, signature)))
    throw Error(`That signature is not the Cat's current holder (${facts.owner}) signing the text from GET /cat/${cat}/orbio.`);
  const state = random(24), verifier = random(48);
  await deps.db.prepare(STATES_SQL).run();
  await deps.db.prepare('DELETE FROM njc_orbio_states WHERE exp<?').bind(now).run();
  await deps.db.prepare('INSERT INTO njc_orbio_states(state,cat,holder,fingerprint,epoch,verifier,exp) VALUES (?,?,?,?,?,?,?)')
    .bind(state, Number(cat), lower(facts.owner), lower(control.fingerprint), String(facts.epoch), verifier, now + STATE_TTL_S).run();
  const q = new URLSearchParams({response_type: 'code', client_id: c.clientId, redirect_uri: c.redirectUri, scope: SCOPE, state,
    code_challenge: await challengeOf(verifier), code_challenge_method: 'S256'});
  return {schema: 'njc-cat-orbio-connect/v1', cat: Number(cat), authorizeUrl: ORBIO.authorize + '?' + q, expiresIn: STATE_TTL_S,
    next: 'Open authorizeUrl and sign in with Orbio. Orbio sends you back to New Jazz City, and the Cat runs on your balance from then on.'};
}

export async function orbioCallback({code, state, error} = {}, deps) {
  const c = configured(deps), now = sec(deps.clock());
  if (typeof state !== 'string' || !state) throw Error('Missing state.');
  let s; try { s = await deps.db.prepare('SELECT state,cat,holder,fingerprint,epoch,verifier,exp FROM njc_orbio_states WHERE state=?').bind(state).first(); } catch { s = null; }
  if (!s) throw Error('That sign-in is unknown or already used. Start again from /cat/N/orbio.');
  await deps.db.prepare('DELETE FROM njc_orbio_states WHERE state=?').bind(state).run();
  if (error) throw Error('Orbio sign-in was not completed (' + String(error).slice(0, 60) + ').');
  if (s.exp < now) throw Error('That sign-in took longer than 10 minutes. Start again from /cat/' + s.cat + '/orbio.');
  if (typeof code !== 'string' || !code) throw Error('Missing code.');
  const [control, facts] = await Promise.all([deps.control(s.cat), deps.facts(s.cat)]);
  if (!control?.fingerprint || lower(control.fingerprint) !== s.fingerprint || String(facts?.epoch) !== s.epoch || lower(facts?.owner) !== s.holder) throw Error('Control of JazzCat #' + s.cat + ' changed during sign-in, so nothing was connected.');
  const r = await tokenCall({grant_type: 'authorization_code', code, redirect_uri: c.redirectUri, code_verifier: s.verifier}, deps);
  if (!r.ok || !r.refresh_token) throw Error('Orbio did not complete the connection (' + r.status + ').');
  let wallet = null;
  try { const u = await deps.fetcher(ORBIO.userinfo, {headers: {authorization: 'Bearer ' + r.access_token}, signal: AbortSignal.timeout(10000)}); const j = await u.json(); wallet = typeof j.wallet_address === 'string' ? lower(j.wallet_address) : typeof j.wallet === 'string' ? lower(j.wallet) : null; } catch {}
  const old = await loadGrant(deps.db, s.cat); if (old) await endGrant(s.cat, deps, old);
  const sealed = await seal({access: r.access_token, refresh: r.refresh_token}, c.tokenKey);
  await deps.db.prepare(GRANTS_SQL).run();
  await deps.db.prepare(`INSERT INTO njc_orbio_grants(cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at) VALUES (?,?,?,?,?,?,?,?,0,?)
   ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,epoch=excluded.epoch,wallet=excluded.wallet,scope=excluded.scope,sealed=excluded.sealed,expires=excluded.expires,lease=0,at=excluded.at`)
    .bind(s.cat, s.holder, s.fingerprint, s.epoch, wallet, String(r.scope || SCOPE), sealed, now + Number(r.expires_in || 3600), now).run();
  return {schema: 'njc-cat-orbio-connected/v1', cat: s.cat, connected: true, holder: s.holder, controlFingerprint: s.fingerprint, orbioWallet: wallet,
    note: 'JazzCat #' + s.cat + ' now runs on your Orbio balance. It ends when control of the Cat changes, or when you disconnect.'};
}

export async function orbioDisconnect(cat, {at, signature} = {}, deps) {
  configured(deps);
  const now = sec(deps.clock()), t = Number(at), facts = await deps.facts(cat);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw Error('at must be the time in the text you signed, within the last 15 minutes.');
  if (typeof signature !== 'string' || !(await deps.signedBy(facts.owner, disconnectMessage({cat, holder: facts.owner, at: t}), signature)))
    throw Error(`That signature is not the Cat's current holder (${facts.owner}) signing the disconnect text.`);
  return {schema: 'njc-cat-orbio/v1', cat: Number(cat), connected: false, ended: await endGrant(cat, deps)};
}

// The Cat asks a model on its holder's Orbio balance. Callers: the City's runtime (its own secret) or the Cat's holder
// (a signed askMessage under 10 minutes old). Never anyone else, since it spends the holder's balance.
export async function orbioAsk(cat, {model, messages, max_tokens, at, signature} = {}, deps, {runtime = false} = {}) {
  configured(deps);
  if (!runtime) {
    const now = sec(deps.clock()), t = Number(at), facts = await deps.facts(cat);
    if (!Number.isSafeInteger(t) || t > now + 60 || now - t > ASK_WINDOW_S || typeof signature !== 'string'
      || !(await deps.signedBy(facts.owner, askMessage({cat, holder: facts.owner, at: t}), signature)))
      throw Error(`Only the City's runtime or the Cat's current holder (${facts.owner}, signing the ask text under 10 minutes old) can spend this Cat's Orbio balance.`);
  }
  if (!Array.isArray(messages) || !messages.length || messages.length > 50 || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string'))
    throw Error('messages is 1-50 {role: system|user|assistant, content: string}.');
  if (messages.reduce((n, m) => n + m.content.length, 0) > MAX_PROMPT_CHARS) throw Error('messages are over ' + MAX_PROMPT_CHARS + ' characters.');
  const live = await liveGrant(cat, deps);
  if (!live.row) throw Error(live.ended || 'JazzCat #' + cat + ' has no Orbio connection. Its holder connects one from /cat/' + cat + '/orbio.');
  const token = await accessFor(live.row, deps), want = typeof model === 'string' && /^[a-z0-9-]+\/[a-z0-9.:-]+$/i.test(model) ? model : DEFAULT_MODEL;
  const r = await deps.fetcher(ORBIO.gateway + '/chat/completions', {method: 'POST', signal: AbortSignal.timeout(120000),
    headers: {'content-type': 'application/json', authorization: 'Bearer ' + token},
    body: JSON.stringify({model: want, messages, max_tokens: Math.min(Number(max_tokens) || 1024, MAX_TOKENS)})});
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.choices?.length) throw Error('Orbio answered ' + r.status + ': ' + String(j?.error?.message || j?.error || '').slice(0, 160));
  return {schema: 'njc-cat-orbio-ask/v1', cat: Number(cat), model: j.model || want, answer: j.choices[0].message?.content ?? '', usage: j.usage ?? null,
    paidBy: 'the holder\'s Orbio balance, through New Jazz City\'s Orbio app'};
}
