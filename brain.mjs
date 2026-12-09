// The Cat Brain (PLAN-CAT-BRAIN-CITY-API-20261201, Phase B1–B2): one setting per Cat for what it thinks with, and one place
// every turn goes through.
//   - Pools: city (the City model, metered in $JAZZ on the site), orbio (the holder's Orbio balance, orbio.mjs), moth (the
//     holder's capped Moth key, moth.mjs), own (the holder's own agent, through local Talk).
//   - The setting is the holder's signed choice of pool and model, bound to the Cat's control fingerprint, ownership epoch and
//     holder (Standard No. 1, Rule G): a sale or buy-back drops it, and the Cat goes back to the City pool.
//   - One budget: every pool's spend reserves against the holder's own signed daily cap for the Cat (spend-ledger.mjs). One
//     receipt log: njc_compute_ledger, a row per turn (pool, model, tokens, cost).
// Slice 1 (dark, behind env CAT_BRAIN=on): the setting, the status, and think() for the moth pool. The other pools keep their
// own callers until the next slice moves them here.
import {siweText, NEVER} from './siwe-text.mjs';
import {spendToday, spendView} from './spend-ledger.mjs';
import {LOG_SQL, LOG_INDEX_SQL, MODEL_ID as MOTH_MODEL, MIN_CALL_MS, connectMessage as mothConnectMessage, disconnectMessage as mothDisconnectMessage, mothChat, mothStatus, readMessage as mothReadMessage} from './moth.mjs';

export const POOLS = Object.freeze(['city', 'orbio', 'moth', 'own']);
export const LABEL = Object.freeze({city: 'the City model, on its free allowance and then my $JAZZ', orbio: 'my own Orbio balance', moth: 'my own Moth key', own: 'my own agent'});
export const SET_WINDOW_S = 900;
export const BRAIN_SQL = `CREATE TABLE IF NOT EXISTS njc_cat_brain(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, pool TEXT NOT NULL, model TEXT, at INTEGER NOT NULL)`;
// A model id as each pool writes it (review 3558216 P3-1): Moth's has no slash (claude-sonnet-5.5, moth.mjs MODEL_ID); Orbio's
// is provider/model (anthropic/claude-sonnet-5.5). The City pool and the holder's own agent take no model here.
const ORBIO_MODEL = /^[a-z0-9-]+\/[a-z0-9.:-]+$/i; // no '~' (review c1c8b84 P3-R4: it can't go in the signed text)
const modelOk = (pool, model) => (pool === 'moth' ? MOTH_MODEL.test(model) : pool === 'orbio' ? ORBIO_MODEL.test(model) && model.length <= 120 : model === null);
const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
// plain: a sentence the City wrote for the caller (shown as is); anything else is a code or D1 error, never shown (brainError).
const fail = (message, status, extra) => Object.assign(Error(message), {status, plain: true, ...extra});

export const brainMessage = ({cat, fingerprint, holder, at, pool, model}) => siweText({address: holder, at, ttl: SET_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} thinks on ${LABEL[pool]}${model ? ' (' + model.replace(/[^A-Za-z0-9 ._:/-]/g, '') + ')' : ''}, within its daily cap, until I change it or control of the Cat changes.${NEVER}`,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`, `urn:njc:pool:${pool}`, ...(model ? [`urn:njc:model:${model.replace(/\//g, ':')}`] : [])]});

const ready = new WeakSet(); // the tables, once per isolate and database (review 3558216 P3-10)
async function ensure(db) {
  if (!db?.prepare) throw fail('The Cat Brain is not available right now.', 503); // review 3558216 P3-3
  if (ready.has(db)) return;
  await db.prepare(BRAIN_SQL).run(); await db.prepare(LOG_SQL).run(); await db.prepare(LOG_INDEX_SQL).run();
  try { await db.prepare('ALTER TABLE njc_compute_ledger ADD COLUMN over INTEGER').run(); }
  catch (e) { if (!/duplicate column/i.test(String(e?.message || e))) throw e; } // already there
  ready.add(db);
}
async function loadBrain(db, cat) {
  try { return await db.prepare('SELECT cat,holder,fingerprint,epoch,pool,model,at FROM njc_cat_brain WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (/no such table/i.test(e?.message || '')) return null; throw e; }
}
async function controlNow(cat, deps) {
  let facts, control;
  try { [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat)]); } catch { facts = null; }
  if (!control?.fingerprint || facts?.epoch == null || !facts?.owner) throw fail(`Control of JazzCat #${cat} could not be read just now; nothing changed. Try again.`, 503);
  return {owner: lower(facts.owner), epoch: String(facts.epoch), fingerprint: lower(control.fingerprint), guarded: control.guarded};
}
const DEFAULT = Object.freeze({pool: 'city', model: null, set: false});

/** The Cat's brain now: its holder's signed setting while control is unchanged, else the City pool (and a stale row goes). */
export async function brainFor(cat, deps, {ctl = null} = {}) {
  const row = await loadBrain(deps.db, cat); if (!row) return {...DEFAULT};
  const now = ctl || await controlNow(cat, deps);
  if (now.fingerprint !== lower(row.fingerprint) || now.epoch !== String(row.epoch) || now.owner !== lower(row.holder)) {
    await deps.db.prepare('DELETE FROM njc_cat_brain WHERE cat=? AND at=?').bind(Number(cat), row.at).run();
    return {...DEFAULT, note: `Control of JazzCat #${cat} changed, so its brain setting was cleared and it thinks on the City pool.`};
  }
  return {pool: row.pool, model: row.model ?? null, set: true, at: row.at};
}

/** The holder sets the pool (and model). body: {pool, model?, at, signature}. */
export async function setBrain(cat, body, deps) {
  const now = sec(deps.clock()), t = Number(body?.at), pool = String(body?.pool || '');
  if (!POOLS.includes(pool)) throw fail(`pool is one of ${POOLS.join(', ')}.`, 400);
  const model = pool === 'moth' || pool === 'orbio' ? String(body?.model || '') : null;
  if (!modelOk(pool, model)) throw fail(`The ${pool} pool needs a model id (for example ${pool === 'moth' ? 'claude-sonnet-5.5' : 'anthropic/claude-sonnet-5.5'}).`, 400);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > SET_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 15 minutes.', 400);
  await ensure(deps.db);
  const prior = await loadBrain(deps.db, cat);
  if (prior && Number(prior.at) >= t) throw fail('A newer brain setting is already in place for this Cat. Sign a new text.', 409);
  const ctl = await controlNow(cat, deps);
  if (ctl.guarded === false) throw fail(`JazzCat #${cat}'s ownership path is not guarded, and Standard No. 1 (Rule G) refuses a setting on an unguarded path.`, 403);
  const message = brainMessage({cat, fingerprint: ctl.fingerprint, holder: ctl.owner, at: t, pool, model});
  if (typeof body?.signature !== 'string' || !(await deps.signedBy(ctl.owner, message, body.signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.owner}) signing the brain text from GET /cat/${cat}/brain?pool=${pool}${model ? '&model=' + encodeURIComponent(model) : ''}.`, 401);
  const r = await deps.db.prepare(`INSERT INTO njc_cat_brain(cat,holder,fingerprint,epoch,pool,model,at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder, fingerprint=excluded.fingerprint, epoch=excluded.epoch, pool=excluded.pool,
    model=excluded.model, at=excluded.at WHERE excluded.at > njc_cat_brain.at`)
    .bind(Number(cat), ctl.owner, ctl.fingerprint, ctl.epoch, pool, model, t).run();
  if (r?.meta?.changes !== 1) throw fail('A newer brain setting is already in place for this Cat. Sign a new text.', 409);
  return {schema: 'njc-cat-brain/v1', cat: Number(cat), pool, model, set: true,
    ...(pool === 'moth' ? {next: 'Connect a capped Moth key in the Brain panel if you haven\'t: the Cat thinks on Moth only with one.'} : {})};
}

/**
 * Public status: the pool and model, whether a Moth key is connected (never the key or the balance), today's spend against
 * the holder's signed daily cap, and the texts to sign. q: {pool?, model?, mothDigest?} asks for those texts at `now`.
 */
export async function brainStatus(cat, q, deps) {
  const now = sec(deps.clock());
  await ensure(deps.db);
  const ctl = await controlNow(cat, deps);
  const [brain, moth, today] = await Promise.all([brainFor(cat, deps, {ctl}), mothStatus(cat, deps).catch(() => ({connected: null})),
    spendToday(deps.db, cat, {holder: ctl.owner, fingerprint: ctl.fingerprint}, now).catch(() => null)]);
  const texts = {};
  if (q?.pool && POOLS.includes(q.pool)) {
    const model = q.pool === 'moth' || q.pool === 'orbio' ? String(q.model || '') : null;
    if (modelOk(q.pool, model)) texts.set = {at: now, text: brainMessage({cat, fingerprint: ctl.fingerprint, holder: ctl.owner, at: now, pool: q.pool, model})};
  }
  if (typeof q?.mothDigest === 'string' && /^[0-9a-f]{64}$/i.test(q.mothDigest))
    texts.mothConnect = {at: now, text: mothConnectMessage({cat, fingerprint: ctl.fingerprint, holder: ctl.owner, at: now, digest: q.mothDigest})};
  if (q?.mothRead) texts.mothRead = {at: now, text: mothReadMessage({cat, holder: ctl.owner, at: now})};
  if (q?.mothDisconnect) texts.mothDisconnect = {at: now, text: mothDisconnectMessage({cat, holder: ctl.owner, at: now})};
  return {schema: 'njc-cat-brain/v1', cat: Number(cat), holder: ctl.owner, ...brain, moth, ...(today ? {today: spendView(today)} : {}),
    pools: POOLS.map(p => ({pool: p, label: LABEL[p], live: p === 'moth'})), ...(Object.keys(texts).length ? {sign: texts} : {}),
    how: 'The holder signs a text from ?pool=…&model=… to set the brain (POST /cat/N/brain), and connects a Moth key only with its own signed request (POST /cat/N/brain/moth with ?mothDigest=<sha256 of the key>; ?mothDisconnect=1 for the disconnect text). Never paste a key in chat.'};
}

/**
 * One turn for a Cat on its brain. args: {messages, maxTokens?, purpose?, ref?}. The moth pool runs here; any other pool
 * returns {pool, handled: false} so the caller keeps its own path.
 */
export async function think(cat, args, deps) {
  const b = await brainFor(cat, deps);
  if (b.pool !== 'moth') return {pool: b.pool, model: b.model, handled: false};
  return {...(await mothChat(cat, {...args, model: b.model}, deps)), handled: true};
}

// POST /cat/N/brain/think: the City's own Talk asks for one turn on the Cat's brain (shell 12:19 AM ET, ruling (c), floor (b)).
//   - Auth, two parts: the City runtime bearer, and the holder's own live Talk sign-in when the worker can read the session
//     store (PAIR bound): the site forwards the holder's raw bearer server to server, the worker hashes it itself, and the
//     session must be a live wallet sign-in whose holder holds this Cat now. Without PAIR, the floor: only a narrow
//     BRAIN_RUNTIME_SECRET (never the Orbio runtime secret) opens it, and with neither the route is closed.
//   - Only for the holder and fingerprint the brain row was signed under (brainFor + Rule G), and only the moth pool.
//   - One Moth call per (holder, Talk id), ever: a repeat returns the stored answer, or 409 while the first still runs.
// No holder memory or profile reaches Moth (PROFILE_GUIDANCE): the caller sends the record facts only.
export const THINK_SQL = `CREATE TABLE IF NOT EXISTS njc_brain_think(holder TEXT NOT NULL, id TEXT NOT NULL, cat INTEGER NOT NULL, at INTEGER NOT NULL,
 state TEXT NOT NULL, body TEXT, PRIMARY KEY(holder, id))`;
export const THINK_KEEP_S = 2 * 86400;
const sha256hex = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x => x.toString(16).padStart(2, '0')).join('');
export async function liveSignIn(kv, bearer, cat, deps) {
  const m = /^Bearer\s+(jc_[0-9a-f]{64})\s*$/.exec(String(bearer || ''));
  if (!m || typeof kv?.get !== 'function') return null;
  let s = null; try { s = JSON.parse(await kv.get(`sess:${await sha256hex(m[1])}`) || 'null'); } catch { s = null; }
  if (!s || s.via !== 'sign-in' || !(Date.now() < Number(s.expiresAt)) || !s.cats?.[String(Number(cat))]) return null;
  const ctl = await controlNow(cat, deps);
  if (lower(s.holder) !== ctl.owner || lower(s.cats[String(Number(cat))]) !== ctl.fingerprint) return null;
  return {holder: ctl.owner, fingerprint: ctl.fingerprint};
}
// One turn's reads (review 48e0cca P3-1): control (facts + fingerprint) is read once per request and shared by the sign-in
// check, brainThink, brainFor and liveMoth, so a slow chain can't stack three reads before Moth is called.
export function turnDeps(deps) {
  const memo = f => { const seen = new Map(); return typeof f === 'function' ? cat => { const k = String(Number(cat)); if (!seen.has(k)) seen.set(k, Promise.resolve().then(() => f(cat))); return seen.get(k); } : f; };
  return {...deps, facts: memo(deps.facts), control: memo(deps.control)};
}
// The site's wait for a turn: budgetMs (5 s to 120 s) from when the worker took the request; mothChat refuses before the call
// when it can't finish inside it, and caps the call at what's left (review 48e0cca P3-1).
export const BUDGET_MIN_MS = 5_000, BUDGET_MAX_MS = 120_000;
/** What a /cat/N/brain route answers when it throws: the City's own sentence when it wrote one (plain), else one generic line
 * (a code or D1 error's text never leaves the worker; it goes to the log); for /think, whether the turn may have run. */
export function brainError(e, {think = false} = {}) {
  const plain = e?.plain === true && typeof e?.message === 'string';
  // A status counts only on the City's own sentence (review 5ad7d01 P3-3): a statused error that isn't plain is a 500.
  const status = plain && [400, 401, 402, 403, 404, 409, 429, 502, 503].includes(e?.status) ? e.status : plain ? 400 : 500;
  return {status, plain, body: {error: plain ? e.message : 'The City could not finish this just now. Try again.', custody: false, plain, ...(think ? {ran: e?.ran === 'no' ? 'no' : 'maybe'} : {})}};
}
export async function brainThink(cat, body, deps, opts = {}) {
  // ran: 'no' until a Moth call could have started; an error that may follow one says 'maybe' (the site's charge note).
  const stage = {ran: 'no'};
  try { return await thinkTurn(cat, body, deps, opts, stage); }
  catch (e) { if (e && typeof e === 'object' && e.ran == null) e.ran = stage.ran; throw e; }
}
async function thinkTurn(cat, body, deps, {runtime = false, session = undefined, started = null} = {}, stage) {
  // started: when the route took the request, before the sign-in's control read (review 5ad7d01 P3-1), so the site's budget
  // covers the whole turn.
  const t0 = Number.isFinite(started) ? started : deps.clock();
  const budget = Number(body?.budgetMs), deadline = Number.isFinite(budget) && budget > 0 ? t0 + Math.min(BUDGET_MAX_MS, Math.max(BUDGET_MIN_MS, budget)) : null;
  if (!runtime) throw fail('Not available.', 404);
  const id = String(body?.id ?? '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw fail('id is the Talk message id.', 400);
  await ensure(deps.db);
  // session: the holder's live sign-in ({holder, fingerprint}), or null when one was required and isn't live; undefined when the
  // route runs on the floor secret alone (no session store bound).
  if (session === null) throw fail('Sign in again with the wallet that holds this Cat.', 401);
  const row = await loadBrain(deps.db, cat), ctl = await controlNow(cat, deps);
  if (!row || row.pool !== 'moth' || lower(row.holder) !== ctl.owner || lower(row.fingerprint) !== ctl.fingerprint) return {handled: false, pool: row?.pool || 'city'};
  if (session && (session.holder !== ctl.owner || session.fingerprint !== ctl.fingerprint)) throw fail('Sign in again with the wallet that holds this Cat.', 401);
  // Too little time left: refused before the claim and the price read (review 5ad7d01 P3-4).
  if (deadline && deadline - deps.clock() < MIN_CALL_MS) throw fail('There wasn\'t time left for Moth to answer this turn; nothing was spent. Try again.', 503, {nothingRan: true});
  const holder = ctl.owner, now = sec(deps.clock());
  await deps.db.prepare(THINK_SQL).run();
  await deps.db.prepare('DELETE FROM njc_brain_think WHERE at<?').bind(now - THINK_KEEP_S).run();
  const claim = await deps.db.prepare("INSERT OR IGNORE INTO njc_brain_think(holder,id,cat,at,state) VALUES (?,?,?,?,'running')").bind(holder, id, Number(cat), now).run();
  if (claim?.meta?.changes !== 1) {
    const old = await deps.db.prepare('SELECT state, body, cat FROM njc_brain_think WHERE holder=? AND id=?').bind(holder, id).first();
    if (old?.state === 'done' && Number(old.cat) === Number(cat)) return {...JSON.parse(old.body), duplicate: true};
    throw fail('That message is already being answered.', 409);
  }
  let out;
  stage.ran = 'maybe';
  try { out = await think(cat, {messages: body?.messages, maxTokens: body?.maxTokens, purpose: 'talk', ref: `talk:${holder}:${id}`}, deadline ? {...deps, deadline} : deps); }
  catch (e) {
    // Nothing ran (a refusal before Moth, or one Moth said ran nothing): the id may be used again. Anything that may have run
    // keeps its claim, so a retry can never make a second Moth call.
    // Only the City's own refusals (plain) count by status (review 5ad7d01 P3-3).
    const none = e?.nothingRan || e?.plain === true && [400, 401, 402, 403, 409, 503].includes(e?.status) && !/If it ran/.test(String(e?.message));
    if (e && typeof e === 'object') e.ran = none ? 'no' : 'maybe';
    if (none) await deps.db.prepare("DELETE FROM njc_brain_think WHERE holder=? AND id=? AND state='running'").bind(holder, id).run();
    throw e;
  }
  const keep = {handled: out.handled, pool: out.pool, model: out.model ?? null, text: out.text ?? null, cost: out.cost ?? null, reserved: out.reserved ?? null, ...(out.overCap ? {overCap: true} : {})};
  await deps.db.prepare("UPDATE njc_brain_think SET state='done', body=? WHERE holder=? AND id=?").bind(JSON.stringify(keep), holder, id).run();
  return keep;
}

/** The Cat's compute receipts for today (UTC) under its current holder and control: one row per turn, every pool. A previous
 * holder's turns are never shown after a sale (review 3558216 P3-2). */
export async function computeLog(cat, deps, {limit = 50} = {}) {
  await ensure(deps.db);
  const ctl = await controlNow(cat, deps);
  const day = sec(deps.clock()); const since = day - (day % 86400);
  const {results} = await deps.db.prepare('SELECT at,pool,model,purpose,prompt_tokens,completion_tokens,reserved,cost,ok,over FROM njc_compute_ledger WHERE cat=? AND holder=? AND fingerprint=? AND at>=? ORDER BY seq DESC LIMIT ?')
    .bind(Number(cat), ctl.owner, ctl.fingerprint, since, Math.min(200, Math.max(1, limit))).all();
  return results || [];
}
