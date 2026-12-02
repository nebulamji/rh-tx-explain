// Moth for JazzCats (PLAN-CAT-BRAIN-CITY-API-20261201, Phase B3): a Cat's current holder lets the Cat think on their own Moth
// credit (runmoth.ai) by handing the City ONE capped Moth API key they made in Moth Console. The key is bound to the Cat's
// control fingerprint, ownership epoch and holder (DoJ Standard No. 1, Rule G): when control changes (a sale, a sale and
// buy-back), the City deletes it, so a seller's credit never pays for a buyer's Cat. Moth keeps no way for the City to revoke
// a key, so the holder is told to revoke it in Moth Console when they disconnect.
// Custody (shell reviews this file):
//   - The key arrives only on POST /cat/N/brain/moth, with the holder's signature over a text that names the Cat, its control
//     fingerprint and the key's SHA-256 digest (a signature can't be replayed with another key, or after a newer connect).
//   - It is sealed (AES-GCM) under a versioned City key (MOTH_SEAL_KEYS {kid: base64 32 bytes}, MOTH_SEAL_KID the current
//     one), so a key rotation never strands a connection. Without those secrets nothing here runs ("not set up yet").
//   - It never leaves the worker: not in a response, an error, a receipt, a log or D1 in the clear. Only its last 4 characters
//     are kept, and they are shown only to the signer.
//   - Moth's account read is the whole account's: only balance_usd is kept, and only for the signer.
// Spending: every call is reserved first against the holder's own signed daily cap for the Cat (spend-ledger.mjs, kind
// "compute"; no signed cap, no Moth call at all), on a strict upper bound of its tokens: the prompt at one token per UTF-8
// byte plus 8 a message (review c1c8b84 P2-R1; a tokenizer that NFKC-expands rare characters could pass it, and the over-cap
// pause below covers that), and the output at the largest of
// max_tokens, the model's published min_output_tokens and 8,192, at Moth's listed price read within the last 5 minutes, plus 10%. It settles at what Moth
// says it charged (moth-charged-micros). Moth has no max_cost, so the reservation bounds each call as far as the price list
// holds: a charge above it is recorded as an over-cap event (njc_compute_ledger.over = 1), the price list is read again, and the
// Cat's next Moth turn is refused until the holder's day turns over. The holder's own cap on the key in Moth Console stays
// the last backstop.
import {siweText, NEVER} from './siwe-text.mjs';
import {reserveSpend, settleSpend} from './spend-ledger.mjs';

export const MOTH = Object.freeze({api: 'https://api.runmoth.ai/v1'});
export const CONNECT_WINDOW_S = 900, READ_WINDOW_S = 600, PRICE_TTL_S = 300, CALL_MS = 60_000, CHECK_MS = 10_000, MIN_CALL_MS = 15_000;
export const MAX_TOKENS = 4096, MIN_TOKENS = 16, BILL_FLOOR_TOKENS = 8192, MAX_PROMPT_CHARS = 60_000, MAX_MESSAGES = 64, SWEEP_LIMIT = 25;
export const MARGIN_BPS = 1000; // +10% on the reservation
// A Moth key as the holder copies it from Moth Console. Anything else is refused before it is read further.
export const KEY_SHAPE = /^moth_[A-Za-z0-9_-]{16,200}$/;
export const KEYS_SQL = `CREATE TABLE IF NOT EXISTS njc_moth_keys(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, kid TEXT NOT NULL, sealed TEXT NOT NULL, last4 TEXT NOT NULL, at INTEGER NOT NULL)`;
export const META_SQL = 'CREATE TABLE IF NOT EXISTS njc_moth_meta(k TEXT PRIMARY KEY, v TEXT NOT NULL)';
// One row per turn, every pool (brain.mjs writes the others): a receipt, never a budget (the budget is spend-ledger.mjs).
export const LOG_SQL = `CREATE TABLE IF NOT EXISTS njc_compute_ledger(seq INTEGER PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
 fingerprint TEXT NOT NULL, at INTEGER NOT NULL, pool TEXT NOT NULL, model TEXT NOT NULL, purpose TEXT NOT NULL, ref TEXT NOT NULL,
 prompt_tokens INTEGER, completion_tokens INTEGER, reserved INTEGER NOT NULL, cost INTEGER, spend_seq INTEGER, ok INTEGER, request TEXT, over INTEGER)`;
export const LOG_INDEX_SQL = 'CREATE INDEX IF NOT EXISTS njc_compute_ledger_cat ON njc_compute_ledger(cat, at)';
const ROLES = new Set(['system', 'user', 'assistant']);
// A Moth model id (claude-sonnet-5.5): no slash. brain.mjs validates the moth pool with this same pattern.
export const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{1,80}$/i;

const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64url = b => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const fail = (message, status, extra) => Object.assign(Error(message), {status, plain: true, ...extra}); // plain: the City's own sentence
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const keyDigest = async key => hex(await crypto.subtle.digest('SHA-256', enc.encode(String(key))));
const usd = m => (Math.round(Number(m)) / 1e6).toFixed(Math.round(Number(m)) % 10000 ? 6 : 2);

// The City's sealing keys: {kid: base64 of 32 bytes} and the kid new seals use. Missing or malformed: nothing runs.
export function configured(deps) {
  const c = deps?.config || {};
  let keys = c.sealKeys;
  if (typeof keys === 'string') { try { keys = JSON.parse(keys); } catch { keys = null; } }
  if (!keys || typeof keys !== 'object' || !c.sealKid || !Object.hasOwn(keys, c.sealKid)) throw fail('Moth for JazzCats is not set up yet on the City\'s side.', 503);
  // The current sealing key must be 32 bytes of base64 before anything (a key) is sent anywhere (review 3558216 P3-4).
  let raw = null; try { raw = unb64(keys[c.sealKid]); } catch { raw = null; }
  if (!raw || raw.length !== 32) throw fail('Moth for JazzCats is not set up correctly on the City\'s side.', 503);
  if (!deps.db?.prepare) throw fail('Moth key storage is unavailable.', 503);
  return {keys, kid: String(c.sealKid)};
}
async function aes(raw) {
  let k = null; try { k = unb64(raw); } catch { k = null; }
  if (!k || k.length !== 32) throw fail('Moth for JazzCats is not set up correctly on the City\'s side.', 503);
  return crypto.subtle.importKey('raw', k, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
// kid.iv.ct; the Cat and the fingerprint are the additional data, so a sealed key can't be moved to another row and opened.
export async function sealKey(key, {cat, fingerprint}, cfg) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), ad = enc.encode(`${Number(cat)}:${lower(fingerprint)}`);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: ad}, await aes(cfg.keys[cfg.kid]), enc.encode(key)));
  return `${cfg.kid}.${b64url(iv)}.${b64url(ct)}`;
}
async function openKey(sealed, {cat, fingerprint}, cfg) {
  const [kid, iv, ct] = String(sealed).split('.');
  if (!Object.hasOwn(cfg.keys, kid)) throw fail('This Cat\'s Moth key was sealed under a City key that is no longer set up; its holder connects it again.', 503);
  const ad = enc.encode(`${Number(cat)}:${lower(fingerprint)}`);
  return dec.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unb64(iv), additionalData: ad}, await aes(cfg.keys[kid]), unb64(ct)));
}

export const connectMessage = ({cat, fingerprint, holder, at, digest}) => siweText({address: holder, at, ttl: CONNECT_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} may think on my own Moth key, within the Cat's daily cap, until control of the Cat changes.${NEVER}`,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`, `urn:njc:key:${lower(digest)}`]});
export const disconnectMessage = ({cat, holder, at}) => siweText({address: holder, at, ttl: CONNECT_WINDOW_S,
  statement: `New Jazz City: stop JazzCat #${cat} thinking on my Moth key and delete it.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});
export const readMessage = ({cat, holder, at}) => siweText({address: holder, at, ttl: READ_WINDOW_S,
  statement: `New Jazz City: show me the Moth balance behind JazzCat #${cat}.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});

const ready = new WeakSet(); // the tables, once per isolate and database (review 3558216 P3-10)
async function ensure(db) {
  if (ready.has(db)) return;
  await db.prepare(KEYS_SQL).run(); await db.prepare(META_SQL).run(); await db.prepare(LOG_SQL).run(); await db.prepare(LOG_INDEX_SQL).run();
  try { await db.prepare('ALTER TABLE njc_compute_ledger ADD COLUMN over INTEGER').run(); }
  catch (e) { if (!/duplicate column/i.test(String(e?.message || e))) throw e; } // already there; anything else retries next call
  ready.add(db);
}
// Newest signature wins across connect AND disconnect (review 3558216 P2-1): the last accepted signed time per Cat. Claimed
// in one statement, only if newer; a replayed or older text is refused.
async function claimAt(db, cat, t) {
  const r = await db.prepare(`INSERT INTO njc_moth_meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(excluded.v AS INTEGER) > CAST(njc_moth_meta.v AS INTEGER)`)
    .bind(`at:${Number(cat)}`, String(t)).run();
  return r?.meta?.changes === 1;
}
async function loadKey(db, cat) {
  try { return await db.prepare('SELECT cat,holder,fingerprint,epoch,kid,sealed,last4,at FROM njc_moth_keys WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (/no such table/i.test(e?.message || '')) return null; throw e; }
}
const dropKey = (db, row) => db.prepare('DELETE FROM njc_moth_keys WHERE cat=? AND sealed=?').bind(Number(row.cat), row.sealed).run();

// The Cat's control now: {owner, epoch, fingerprint}. Unreadable: refused, nothing changed (fail closed, not destructive).
async function controlNow(cat, deps) {
  let facts, control;
  try { [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat)]); } catch { facts = null; }
  if (!control?.fingerprint || facts?.epoch == null || !facts?.owner) throw fail(`Control of JazzCat #${cat} could not be read just now; nothing was spent. Try again.`, 503);
  return {owner: lower(facts.owner), epoch: String(facts.epoch), fingerprint: lower(control.fingerprint), guarded: control.guarded};
}
// Rule G: the key is honoured only while the Cat's fingerprint, epoch and holder are the ones it was connected under.
export async function liveMoth(cat, deps) {
  const row = await loadKey(deps.db, cat); if (!row) return {row: null};
  const now = await controlNow(cat, deps);
  if (now.fingerprint !== lower(row.fingerprint) || now.epoch !== String(row.epoch) || now.owner !== lower(row.holder)) {
    await dropKey(deps.db, row);
    return {row: null, ended: `Control of JazzCat #${cat} changed since its holder connected a Moth key, so the City deleted it (Standard No. 1, Rule G).`};
  }
  return {row};
}

// One request to Moth. Never throws: a timeout or a dropped connection is status 0. Never returns the provider's own text.
async function mothCall(deps, path, init, ms) {
  try { const r = await deps.fetcher(MOTH.api + path, {...init, signal: AbortSignal.timeout(ms)}), j = await r.json().catch(() => null); return {status: r.status, ok: r.ok, j, headers: r.headers}; }
  catch { return {status: 0, ok: false, j: null, headers: null}; }
}
const bearer = key => ({authorization: 'Bearer ' + key});
// The account's balance in micro-USD, from GET /v1/usage (any key may read it). Only the balance is kept.
async function balanceOf(key, deps) {
  const r = await mothCall(deps, '/usage', {headers: bearer(key)}, CHECK_MS);
  const b = r.j?.balance_usd;
  return {status: r.status, ok: r.ok, balance: typeof b === 'string' && /^\d{1,9}(\.\d{1,12})?$/.test(b) ? Math.floor(Number(b) * 1e6) : null};
}

/** Connect the holder's capped Moth key for one Cat. body: {key, at, signature}. Returns no key, only its last 4. */
export async function mothConnect(cat, body, deps) {
  const cfg = configured(deps), now = sec(deps.clock()), t = Number(body?.at), key = body?.key;
  if (typeof key !== 'string' || !KEY_SHAPE.test(key)) throw fail('That is not a Moth API key (it starts with moth_). Make one in Moth Console with a spend cap.', 400);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 15 minutes.', 400);
  await ensure(deps.db);
  const prior = await loadKey(deps.db, cat);
  if (prior && Number(prior.at) >= t) throw fail('A newer Moth connection is already in place for this Cat. Sign a new connect text.', 409);
  const mark = Number((await deps.db.prepare('SELECT v FROM njc_moth_meta WHERE k=?').bind(`at:${Number(cat)}`).first())?.v || 0);
  if (mark >= t) throw fail('A newer Moth connect or disconnect is already in place for this Cat. Sign a new connect text.', 409);
  const ctl = await controlNow(cat, deps);
  if (ctl.guarded === false) throw fail(`JazzCat #${cat}'s ownership path is not guarded, and Standard No. 1 (Rule G) refuses a key on an unguarded path.`, 403);
  const digest = await keyDigest(key), message = connectMessage({cat, fingerprint: ctl.fingerprint, holder: ctl.owner, at: t, digest});
  if (typeof body?.signature !== 'string' || !(await deps.signedBy(ctl.owner, message, body.signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.owner}) signing the Moth connect text for this key from GET /cat/${cat}/brain?mothDigest=<sha256 of the key>.`, 401);
  const check = await balanceOf(key, deps);
  if (check.status === 401) throw fail('Moth did not accept that key: it is revoked, expired or mistyped. Nothing was saved.', 400);
  if (!check.ok || check.balance == null) throw fail('Moth could not check the key just now. Nothing was saved; try again shortly.', 503);
  const sealed = await sealKey(key, {cat, fingerprint: ctl.fingerprint}, cfg);
  // The time claim and the save in one batch (review c1c8b84 P3-R2): the key is written only if this signature is the newest
  // connect or disconnect for the Cat, so a disconnect that lands between them can never leave this key in place. changes() = 1:
  // only if this connect's own claim moved the mark, so a connect and a disconnect signed at the same second never both win
  // (review fa731d9 P3-T1).
  let saved;
  try {
    [, saved] = await deps.db.batch([
      deps.db.prepare(`INSERT INTO njc_moth_meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(excluded.v AS INTEGER) > CAST(njc_moth_meta.v AS INTEGER)`)
        .bind(`at:${Number(cat)}`, String(t)),
      deps.db.prepare(`INSERT INTO njc_moth_keys(cat,holder,fingerprint,epoch,kid,sealed,last4,at)
        SELECT ?,?,?,?,?,?,?,? WHERE changes() = 1 AND (SELECT v FROM njc_moth_meta WHERE k=?) = ?
        ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder, fingerprint=excluded.fingerprint, epoch=excluded.epoch, kid=excluded.kid,
        sealed=excluded.sealed, last4=excluded.last4, at=excluded.at WHERE excluded.at > njc_moth_keys.at`)
        .bind(Number(cat), ctl.owner, ctl.fingerprint, ctl.epoch, cfg.kid, sealed, key.slice(-4), t, `at:${Number(cat)}`, String(t))]);
  } catch { throw fail('The key could not be saved just now. Nothing was kept; sign the connect text again.', 503); }
  if (saved?.meta?.changes !== 1) throw fail('A newer Moth connect or disconnect is already in place for this Cat. Sign a new connect text.', 409);
  return {schema: 'njc-cat-moth/v1', cat: Number(cat), connected: true, keyEndsWith: key.slice(-4), balanceUsd: usd(check.balance),
    note: 'The City keeps this key sealed and uses it only for this Cat, within its daily cap. It is deleted if control of the Cat changes. Keep a spend cap on the key in Moth Console.'};
}

/** The holder disconnects: the sealed key is deleted. The City can't revoke it at Moth, so the holder is told to. */
export async function mothDisconnect(cat, body, deps) {
  configured(deps);
  const now = sec(deps.clock()), t = Number(body?.at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 15 minutes.', 400);
  const ctl = await controlNow(cat, deps);
  if (typeof body?.signature !== 'string' || !(await deps.signedBy(ctl.owner, disconnectMessage({cat, holder: ctl.owner, at: t}), body.signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.owner}) signing the Moth disconnect text.`, 401);
  await ensure(deps.db);
  if (!(await claimAt(deps.db, cat, t))) throw fail('A newer Moth connect or disconnect is already in place for this Cat. Sign a new disconnect text.', 409);
  // Only a key connected before this signature goes (an older disconnect never removes a newer key).
  const row = await loadKey(deps.db, cat), gone = row && Number(row.at) < t ? (await dropKey(deps.db, row), true) : false;
  return {schema: 'njc-cat-moth/v1', cat: Number(cat), connected: false, deleted: gone,
    next: (gone ? 'The City deleted its sealed copy. ' : 'The City held no key for this Cat. ') + 'Revoke the key in Moth Console too (console.runmoth.ai/console/keys): the City cannot revoke it at Moth.'};
}

/** Public: whether a key is connected. Never the key, its last 4, or the account's balance. */
export async function mothStatus(cat, deps) {
  let live = {row: null};
  try { live = await liveMoth(cat, deps); } catch (e) { if (e?.status !== 503 || e?.plain !== true) throw e; return {connected: null, note: e.message}; } // only the City's own sentence (review 5ad7d01 P3-3)
  return {connected: Boolean(live.row), ...(live.ended ? {note: live.ended} : {})};
}

/** The signer's own read: the key's last 4 and the account balance. body: {at, signature} over readMessage. */
export async function mothRead(cat, body, deps) {
  const cfg = configured(deps), now = sec(deps.clock()), t = Number(body?.at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > READ_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 10 minutes.', 400);
  const live = await liveMoth(cat, deps);
  if (!live.row) throw fail(live.ended || `JazzCat #${cat} has no Moth key connected.`, 409);
  if (typeof body?.signature !== 'string' || !(await deps.signedBy(live.row.holder, readMessage({cat, holder: live.row.holder, at: t}), body.signature)))
    throw fail(`That signature is not the Cat's current holder signing the Moth read text.`, 401);
  const b = await balanceOf(await openKey(live.row.sealed, live.row, cfg), deps);
  if (b.status === 401) { await dropKey(deps.db, live.row); throw fail('Moth no longer accepts this key (revoked or expired), so the City deleted it. Connect a new key.', 401); }
  return {schema: 'njc-cat-moth/v1', cat: Number(cat), connected: true, keyEndsWith: live.row.last4, balanceUsd: b.balance == null ? null : usd(b.balance)};
}

// Moth's price list (public GET /v1/models), kept PRICE_TTL_S (5 minutes) per fetcher (in the worker: one per isolate). Only
// chat models that are available. drops: a list read before a drop is never put back into the cache (review 58bea1e P3-1c).
const prices = new WeakMap(), drops = new WeakMap();
export const dropPrices = fetcher => { prices.delete(fetcher); drops.set(fetcher, (drops.get(fetcher) || 0) + 1); };
export async function mothPrice(model, deps, {fresh = false} = {}) {
  if (typeof model !== 'string' || !MODEL_ID.test(model)) return null;
  const now = sec(deps.clock()), hit = prices.get(deps.fetcher), gen = drops.get(deps.fetcher) || 0;
  let list = hit && !fresh && now - hit.at < PRICE_TTL_S ? hit.list : null;
  if (!list) {
    const r = await mothCall(deps, '/models', {}, CHECK_MS);
    if (!r.ok || !Array.isArray(r.j?.data)) return null;
    list = new Map();
    for (const m of r.j.data) {
      const i = Number(m?.pricing?.input_usd_per_mtok), o = Number(m?.pricing?.output_usd_per_mtok);
      const minOut = Number.isSafeInteger(m?.min_output_tokens) && m.min_output_tokens > 0 ? m.min_output_tokens : null;
      if (m?.modality === 'chat' && m?.status === 'available' && typeof m.id === 'string' && Number.isFinite(i) && Number.isFinite(o) && i >= 0 && o >= 0) list.set(m.id, {inUsd: i, outUsd: o, minOut});
    }
    if ((drops.get(deps.fetcher) || 0) === gen) prices.set(deps.fetcher, {at: now, list}); // dropped meanwhile: used, not cached
  }
  return list.get(model) ?? null;
}

// What a call may cost at most, in micro-USD: the prompt at a strict upper bound of its tokens (one per UTF-8 byte, plus 8 a
// message) and the output at the largest of max_tokens, the model's min_output_tokens and BILL_FLOOR_TOKENS (8,192), at the
// listed price, plus the margin.
export function reserveFor(price, messages, maxTokens) {
  // max of the text's bytes and its NFKC form's bytes (shell 12:23 AM ET: U+FDFA is 3 bytes and 33 after NFKC)
  const bytes = messages.reduce((n, m) => n + Math.max(enc.encode(m.content).length, enc.encode(m.content.normalize('NFKC')).length), 0), inTok = bytes + 8 * messages.length;
  const outTok = Math.max(maxTokens, price.minOut ?? 0, BILL_FLOOR_TOKENS); // shell 11:37 PM ET: the largest of the three
  const micro = (inTok * price.inUsd + outTok * price.outUsd); // USD per million tokens × tokens = micro-USD
  return Math.max(1, Math.ceil(micro * (10000 + MARGIN_BPS) / 10000));
}

function messagesOf(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) throw fail(`messages is a list of 1 to ${MAX_MESSAGES} {role, content}.`, 400);
  const out = messages.map(m => ({role: m?.role, content: m?.content}));
  if (out.some(m => !ROLES.has(m.role) || typeof m.content !== 'string' || !m.content)) throw fail('Each message is {role: system|user|assistant, content: text}.', 400);
  if (out.reduce((n, m) => n + m.content.length, 0) > MAX_PROMPT_CHARS) throw fail(`The messages are longer than ${MAX_PROMPT_CHARS} characters.`, 400);
  return out;
}
// Moth's refusals, said plainly, never its own text. nothingRan: the reservation is released.
function refusal(cat, status) {
  if (status === 402) return fail('The Moth key\'s balance or its own cap cannot cover this call; nothing was charged. Top up in Moth, or raise the key\'s cap in Moth Console.', 402, {nothingRan: true});
  if (status === 403) return fail('This Moth key may not use that model; nothing was charged. Pick a model the key allows, or allow it in Moth Console.', 403, {nothingRan: true});
  if (status === 429) return fail('Moth is rate-limiting this key right now; nothing was charged. Try again in a minute.', 429, {nothingRan: true});
  if (status === 400 || status === 404) return fail('Moth refused the request as written; nothing was charged.', 400, {nothingRan: true});
  if (status === 529) return fail('That Moth model is busy or down right now; nothing was charged. Try again shortly.', 503, {nothingRan: true});
  // Anything Moth doesn't document (a 503 or 413 from an edge in front of it) may follow a run: kept at the reservation.
  return null;
}

/**
 * One chat turn for a Cat on its holder's Moth key. args: {model, messages, maxTokens, purpose, ref}. Returns {text, pool,
 * model, cost (micro-USD or null), usage}. Every call is reserved against the Cat's signed daily cap first; it settles at what
 * Moth charged (or stays at the reservation when Moth didn't say). The key never appears in what this returns or throws.
 */
// After an over-cap answer the cached price list is dropped first, then read again when the caller's deadline leaves room
// (review 0512a92 P3-1). So the next turn on this isolate reads Moth's prices fresh, even when that read fails or is skipped,
// instead of reserving against the old ones for up to 5 minutes (reviews 9cd83d2 P3-2, 58bea1e P3-1b). Other isolates keep
// their own lists until their 5 minutes run out (each Cat overshoots at most once a day, plus any of its turns already in flight: its over-cap pause). The over-cap
// pause is recorded either way.
const room = deps => !deps.deadline || deps.deadline - deps.clock() > CHECK_MS + 1_000;
const refreshPrice = async (model, deps) => { dropPrices(deps.fetcher); if (room(deps)) await mothPrice(model, deps, {fresh: true}).catch(() => null); };
export async function mothChat(cat, args, deps) {
  const cfg = configured(deps), now = sec(deps.clock());
  const messages = messagesOf(args?.messages), model = String(args?.model || '');
  const maxTokens = Math.min(MAX_TOKENS, Math.max(MIN_TOKENS, Math.floor(Number(args?.maxTokens ?? 1024)) || 1024));
  const purpose = String(args?.purpose || 'think').slice(0, 40), ref = String(args?.ref || `moth:${cat}:${now}:${Math.random().toString(36).slice(2, 10)}`).slice(0, 200);
  await ensure(deps.db);
  const live = await liveMoth(cat, deps);
  if (!live.row) throw fail(live.ended || `JazzCat #${cat} has no Moth key connected. Its holder connects one in Explorer's Brain panel.`, live.ended ? 401 : 409);
  const day = now - (now % 86400);
  const over = await deps.db.prepare('SELECT COUNT(*) AS n FROM njc_compute_ledger WHERE cat=? AND holder=? AND fingerprint=? AND at>=? AND over=1')
    .bind(Number(cat), lower(live.row.holder), lower(live.row.fingerprint), day).first();
  if (Number(over?.n) > 0) throw fail(`A Moth turn for JazzCat #${cat} cost more than the City reserved for it today, so its Moth turns pause until the City's day turns over at 7 PM ET (8 PM during daylight time); nothing was spent.`, 402);
  const price = await mothPrice(model, deps);
  if (!price) throw fail(`Moth's price for "${model}" could not be read, or it is not a chat model Moth lists as available; nothing was spent.`, 503);
  // The caller's deadline (brainThink budgetMs): refused before anything is reserved or called when Moth can't answer in time.
  const left = deps.deadline ? deps.deadline - deps.clock() : CALL_MS;
  if (left < MIN_CALL_MS) throw fail('There wasn\'t time left for Moth to answer this turn; nothing was spent. Try again.', 503, {nothingRan: true});
  const reserved = reserveFor(price, messages, maxTokens), ctl = {holder: live.row.holder, fingerprint: live.row.fingerprint};
  const hold = await reserveSpend(deps.db, {cat, ctl, kind: 'compute', ref, micro: reserved, now});
  if (hold.refused) throw fail(hold.refused + ' Nothing was spent.', 402);
  const log = await deps.db.prepare('INSERT INTO njc_compute_ledger(cat,holder,fingerprint,at,pool,model,purpose,ref,reserved,spend_seq) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(Number(cat), lower(live.row.holder), lower(live.row.fingerprint), now, 'moth', model, purpose, ref, reserved, hold.seq).run();
  const logSeq = Number(log?.meta?.last_row_id);
  const done = (ok, cost, extra = {}) => Promise.all([settleSpend(deps.db, hold.seq, {ok, micro: cost}),
    deps.db.prepare('UPDATE njc_compute_ledger SET ok=?, cost=?, prompt_tokens=?, completion_tokens=?, request=?, over=? WHERE seq=?')
      .bind(ok ? 1 : 0, ok ? (cost ?? reserved) : 0, extra.pt ?? null, extra.ct ?? null, extra.req ?? null, ok && cost != null && cost > reserved ? 1 : 0, logSeq).run()]);
  let key;
  try { key = await openKey(live.row.sealed, live.row, cfg); } catch (e) { await done(false, 0); throw e; }
  // The call's cap is what's left right before it, after the reserve and log writes (review 5ad7d01 P3-2); too little now is
  // still nothing spent (the reservation is released).
  const callLeft = deps.deadline ? deps.deadline - deps.clock() : CALL_MS;
  if (callLeft < MIN_CALL_MS) { key = null; await done(false, 0); throw fail('There wasn\'t time left for Moth to answer this turn; nothing was spent. Try again.', 503, {nothingRan: true}); }
  const res = await mothCall(deps, '/chat/completions', {method: 'POST', headers: {'content-type': 'application/json', ...bearer(key)},
    body: JSON.stringify({model, messages, max_tokens: maxTokens, stream: false})}, deps.deadline ? Math.max(1_000, Math.min(CALL_MS, callLeft - 1_000)) : CALL_MS);
  key = null;
  if (res.status === 401) {
    await done(false, 0); await dropKey(deps.db, live.row);
    throw fail('Moth no longer accepts this Cat\'s key (revoked or expired), so the City deleted it; nothing was charged. Its holder connects a new key.', 401);
  }
  const refused = res.ok ? null : refusal(cat, res.status);
  if (refused) { await done(false, 0); throw refused; }
  const text = res.j?.choices?.[0]?.message?.content;
  const h = res.headers?.get?.('moth-charged-micros'), charged = res.ok && typeof h === 'string' && /^\d{1,12}$/.test(h) ? Number(h) : null;
  if (!res.ok || typeof text !== 'string') {
    // It may have run: counted at what Moth said it charged, or at the reservation.
    await done(true, charged);
    if (charged != null && charged > reserved) await refreshPrice(model, deps);
    throw fail(`Moth answered without a reply. If it ran, it cost at most $${usd(Math.max(reserved, charged ?? 0))}, and it is counted at that.`, 503);
  }
  const pt = Number.isSafeInteger(res.j?.usage?.prompt_tokens) ? res.j.usage.prompt_tokens : null, ct = Number.isSafeInteger(res.j?.usage?.completion_tokens) ? res.j.usage.completion_tokens : null;
  const req = res.headers?.get?.('moth-request-id'), reqId = typeof req === 'string' && /^req_[A-Za-z0-9]{1,40}$/.test(req) ? req : null;
  await done(true, charged, {pt, ct, req: reqId}); // what Moth charged
  // Above the reservation: an over-cap event (the log's over = 1 pauses the Cat's Moth turns for the day) and a fresh price list.
  const overCap = charged != null && charged > reserved;
  if (overCap) await refreshPrice(model, deps); // the pause holds either way
  return {pool: 'moth', model, text, cost: charged, reserved, usage: {prompt: pt, completion: ct}, ref, request: reqId, ...(overCap ? {overCap: true} : {})};
}

/** Cron: walk every connected key a few at a time (a cursor), deleting any whose Cat changed hands. Moth keys don't expire
 * here, so the walk covers them all over successive runs. */
export async function mothSweep(deps, {limit = SWEEP_LIMIT} = {}) {
  configured(deps);
  await ensure(deps.db);
  const cur = Number((await deps.db.prepare("SELECT v FROM njc_moth_meta WHERE k='sweep'").first())?.v || 0);
  let rows = (await deps.db.prepare('SELECT cat FROM njc_moth_keys WHERE cat>? ORDER BY cat LIMIT ?').bind(cur, limit).all()).results || [];
  const wrapped = rows.length < limit;
  const out = {schema: 'njc-moth-sweep/v1', checked: 0, ended: 0, failed: 0};
  for (const r of rows) {
    out.checked++;
    try { const live = await liveMoth(r.cat, deps); if (!live.row) out.ended++; } catch { out.failed++; }
  }
  const next = wrapped ? 0 : Number(rows.at(-1)?.cat || 0);
  await deps.db.prepare("INSERT INTO njc_moth_meta(k,v) VALUES ('sweep',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(String(next)).run();
  return out;
}
