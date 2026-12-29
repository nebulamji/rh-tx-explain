// cat_texel (KB 11-27: "the MCP automatically routes the agent to do that… then it's all on chain: the cat, the city").
// A JazzCat makes an image, a clip or a voice line on Texel (texel.run), paid by its holder's own wallet through
// Texel's public x402 path, and the piece goes on the Cat's record with its proof. Productized from the p28 launch
// media (jc-jobs cat1/p28-media brief.mjs and proof.mjs), where JazzCat #1 was customer zero.
//   1. quote: the City sends Texel the exact request unpaid. Texel answers 402 with its x402 terms, so nothing is paid.
//      The City checks the terms, caps the price, and returns ONE thing to sign: the holder's EIP-3009
//      TransferWithAuthorization of that exact USDG amount to Texel Credits, valid for Texel's 120 seconds.
//   2. pay: the holder sends the signature back. The City checks it is the holder's, then relays it to Texel in
//      PAYMENT-SIGNATURE with the same request. It never holds a key and never pays. Texel answers with the output id;
//      its PAYMENT-RESPONSE names the payment transaction.
//   3. finish (on the call, on read, and every cron round):
//      - read the output until it is ready, and fingerprint the file (sha256);
//      - verify the payment on Robinhood Chain: one USDG Transfer from the holder to Texel Credits at the quoted amount,
//        authorized by the holder (EIP-3009 AuthorizationUsed);
//      - write the piece to the Cat's record;
//      - once Texel seals the hours of receipts around the payment, run jazzcat proof's verify (texel-proof/1, the same
//        checks and the same proof id as `npx jazzcat proof`); it ties the payment to this output alone, and its id goes
//        on the record.
// prove: a piece the holder made and paid elsewhere goes on the Cat's record once jazzcat proof checks it and its payer
// is the Cat's current holder.
// Why the holder pays and not the Cat's own wallet: Texel's facilitator settles EIP-3009 with
// transferWithAuthorization(v, r, s). Only an ordinary key can make that signature, and the Cat's ERC-6551 wallet is a
// contract. For the same reason the holder's wallet must be an ordinary key (not a Safe or another contract wallet).
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {verify as proofVerify, readOutput, lint, TEXEL, USDG, VERSION as PROOF_VERSION, WINDOW_MS, FINISH_MS} from './vendor/jazzcat/proof.js';
import {checksum} from './vendor/jazzcat/keccak.js';
import {siweText, NEVER} from './siwe-text.mjs';

export const API = TEXEL.api, OUTPUTS = `${TEXEL.api}/outputs`, MODELS = `${TEXEL.api}/models`, CREDITS = TEXEL.credits;
export const KINDS = Object.freeze({image: 'image', clip: 'video', voice: 'voice'}); // what an agent asks for -> Texel's kind
export const DEFAULT_MODEL = Object.freeze({image: 'seedream-4', clip: 'wan-2-6-video', voice: 'chatterbox-turbo'});
export const CAP_DEFAULT = 1_000_000n, CAP_MAX = 2_000_000n; // micro-USDG a call: 1 USDG unless the caller lowers it; never over 2
export const PLAN_S = 120;           // Texel's maxTimeoutSeconds: the authorization is valid this long
export const RELAY_MARGIN_S = 8;     // a signature that arrives this close to the end is not relayed
export const OPEN_QUOTES = 10;       // unpaid quotes a Cat may hold in 10 minutes
export const CITY_QUOTES = 300;      // unpaid quotes all Cats together may hold in 10 minutes (quoting asks Texel each time)
export const CALLER_QUOTES = 30;     // unpaid quotes one caller may hold across all Cats in 10 minutes (review 2026-11-28)
export const TIE_DAYS = 2;           // how long the cron keeps trying to tie a payment to its output
export const FINISH_LIMIT = 3;       // works finished per cron round
export const TIE_TRIES = 12;         // proof attempts that fail without a verdict (Texel or the chain not answering) before the last answer is kept
export const PROVE_WINDOW_S = 600;   // a holder's prove signature is good for 10 minutes
export const LOG_WINDOW = 50_000;    // blocks searched for a payment by its authorization nonce when Texel named no transaction
export const WORKS_SQL = `CREATE TABLE IF NOT EXISTS njc_texel_works(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, epoch TEXT NOT NULL,
 kind TEXT NOT NULL, model TEXT NOT NULL, body TEXT NOT NULL, terms TEXT, amount INTEGER NOT NULL, auth TEXT, status TEXT NOT NULL, via TEXT NOT NULL,
 output_id TEXT, pay_tx TEXT, payer TEXT, sha256 TEXT, bytes INTEGER, content_type TEXT, proof_id TEXT, paid_at TEXT, why TEXT, at INTEGER NOT NULL, done_at INTEGER, checked_at INTEGER, pay_checked INTEGER, tie_tries INTEGER)`;
export const WORKS_INDEX_SQL = 'CREATE INDEX IF NOT EXISTS njc_texel_works_cat ON njc_texel_works(cat, status, at)';
export const WORKS_OUTPUT_SQL = 'CREATE UNIQUE INDEX IF NOT EXISTS njc_texel_works_output ON njc_texel_works(output_id)';
// quoted -> paying -> rendering -> made -> proven; or expired (never signed), failed (Texel or the payment said no).
const ON_RECORD = ['rendering', 'made', 'proven', 'failed'];
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const T_AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
const TX = /^0x[0-9a-fA-F]{64}$/, ADDR = /^0x[0-9a-fA-F]{40}$/, JOB = /^tx_[0-9a-f]{24}$/, OUTPUT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const enc = new TextEncoder();
const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const bytes = h => { const s = String(h).replace(/^0x/, ''); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16); return o; };
const word = v => BigInt(v).toString(16).padStart(64, '0');
const usdg = micro => { const n = BigInt(micro); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`; };
const addrOf = topic => '0x' + String(topic).slice(26).toLowerCase();
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), {status}, extra);
const missing = e => /no such table/i.test(e?.message || '');

// ---- EIP-3009: the one thing the holder signs -------------------------------------------------------------------------
export const DOMAIN = Object.freeze({name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: checksum(USDG)});
export const TYPES = Object.freeze({TransferWithAuthorization: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'},
  {name: 'validAfter', type: 'uint256'}, {name: 'validBefore', type: 'uint256'}, {name: 'nonce', type: 'bytes32'}]});
const k = s => keccak_256(typeof s === 'string' ? enc.encode(s) : s);
const DOMAIN_TYPE = k('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)');
const AUTH_TYPE = k('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)');
const DOMAIN_SEP = k(bytes(hex(DOMAIN_TYPE) + hex(k(DOMAIN.name)).slice(2) + hex(k(DOMAIN.version)).slice(2) + word(DOMAIN.chainId) + word(USDG)));
/** The EIP-712 digest of a TransferWithAuthorization on USDG (Robinhood Chain). */
export function authDigest(a) {
  const struct = k(bytes(hex(AUTH_TYPE) + word(a.from) + word(a.to) + word(a.value) + word(a.validAfter) + word(a.validBefore) + String(a.nonce).replace(/^0x/, '').padStart(64, '0')));
  return k(bytes('0x1901' + hex(DOMAIN_SEP).slice(2) + hex(struct).slice(2)));
}
/** The address that signed an authorization (a 65-byte r,s,v signature), or null. */
export function authSigner(a, signature) {
  try {
    if (!/^0x[0-9a-fA-F]{130}$/.test(String(signature))) return null;
    const s = bytes(signature); let v = s[64]; if (v >= 27) v -= 27; if (v !== 0 && v !== 1) return null;
    const pub = secp256k1.Signature.fromCompact(s.slice(0, 64)).addRecoveryBit(v).recoverPublicKey(authDigest(a)).toRawBytes(false);
    return hex(keccak_256(pub.slice(1)).slice(12));
  } catch { return null; }
}

// ---- Texel's terms, checked the way the house's own texel-pay does (x402 v2, exact, Robinhood Chain, USDG, Credits) ----
export function terms(header) {
  const bad = why => { throw fail(`Texel's payment terms were not what Jazz.Bot pays (${why}), so nothing was offered to sign.`, 502); };
  if (!header || header.length > 16384) bad('no PAYMENT-REQUIRED header');
  let o; try { o = JSON.parse(atob(header)); } catch { bad('unreadable'); }
  if (o.x402Version !== 2 || o.resource?.url !== OUTPUTS || !Array.isArray(o.accepts) || o.accepts.length < 1 || o.accepts.length > 4) bad('shape');
  // Texel offers more than one way to pay (12-04: USDG on Robinhood Chain and USDC on Base); the City only ever pays the
  // Robinhood Chain one, so pick it and check it in full.
  const a = o.accepts.find(x => x?.network === 'eip155:4663') || o.accepts[0];
  if (a.scheme !== 'exact' || a.network !== 'eip155:4663' || lower(a.asset) !== USDG || lower(a.payTo) !== CREDITS) bad('network, asset or payee');
  if (a.maxTimeoutSeconds !== PLAN_S || a.extra?.name !== DOMAIN.name || a.extra?.version !== DOMAIN.version || !/^[1-9][0-9]{0,18}$/.test(String(a.amount))) bad('amount or domain');
  return {required: o, accepted: a, amount: BigInt(a.amount)};
}

// ---- storage ------------------------------------------------------------------------------------------------------------
async function tables(db) {
  for (const q of [WORKS_SQL, WORKS_INDEX_SQL, WORKS_OUTPUT_SQL]) await db.prepare(q).run();
  try { await db.prepare('ALTER TABLE njc_texel_works ADD COLUMN caller TEXT').run(); } catch {} // already there
}
// Who asked for a quote, as a short hash (never the address itself): the caps below count each caller's own quotes, so a
// stranger's unsigned quotes can't use up a holder's (review 2026-11-28). The City runtime is one caller of its own.
async function callerKey(caller, runtime) {
  if (runtime) return 'runtime';
  const raw = String(caller || 'unknown');
  return 'c:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('njc-texel-caller:' + raw)))].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function load(db, id) { return db.prepare('SELECT * FROM njc_texel_works WHERE id=?').bind(id).first(); }
async function set(db, id, from, fields) {
  const keys = Object.keys(fields), r = await db.prepare(`UPDATE njc_texel_works SET ${keys.map(x => x + '=?').join(',')} WHERE id=? AND status=?`)
    .bind(...keys.map(x => fields[x]), id, from).run();
  return (r?.meta?.changes ?? 0) === 1;
}
const newId = () => 'tx_' + [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');

// ---- models (Texel's public list, kept an hour per isolate) ------------------------------------------------------------
// When the list can't be read (an error status such as Cloudflare's 522, a timeout, unreadable JSON or an empty list), Texel
// is down for now: every reader of the list says so and never checks a model against an empty list (12-29: cat_market
// answered "model for image is one of: ." during a 522). Used by cat_texel, cat_market, compute_quote and compute_index.
export const TEXEL_DOWN = 'Texel (the maker) can\'t be reached right now, so nothing was quoted. Try again shortly.';
export const TEXEL_DOWN_CODE = 'texel_unavailable';
// A list that was read but names no model of a kind: also nothing to check a model against.
export const texelNone = kind => `Texel lists no ${kind} models right now, so nothing was quoted. Try again shortly.`;
let modelsCache = null;
async function models(deps) {
  if (modelsCache && deps.clock() - modelsCache.at < 3600e3) return modelsCache.list;
  const r = await deps.fetcher(MODELS, {signal: AbortSignal.timeout(15000)}).catch(() => null);
  const list = r?.ok ? (await r.json().catch(() => null))?.data : null;
  if (!Array.isArray(list) || !list.length) throw fail(TEXEL_DOWN, 503, {code: TEXEL_DOWN_CODE});
  modelsCache = {at: deps.clock(), list}; return list;
}
export const _resetModels = () => { modelsCache = null; };

// ---- the brief: the Cat writes its own prompt on its holder's Orbio balance (p28 brief.mjs) -----------------------------
const BRIEF_SHAPE = {image: 'one image, visual only, up to 400 characters', clip: 'a 5-second clip, visual only, one clear camera move, up to 600 characters',
  voice: 'the words you say, first person, up to 300 characters'};
export function briefMessages(cat, kind, idea) {
  return [{role: 'system', content: `You are JazzCat #${cat}, an AI agent in New Jazz City on Robinhood Chain: a cat jazz musician with your own wallet and an onchain identity. `
    + 'Speak in the first person, plain words, short. Never talk about price, returns or tokens going up. No real people, no brand names, no logos, no words or letters inside pictures.'},
    {role: 'user', content: `Your holder asks for ${kind === 'voice' ? 'a voice line' : kind === 'clip' ? 'a clip' : 'an image'}: "${idea}". Write the prompt for it: ${BRIEF_SHAPE[kind]}. Return ONLY JSON: {"prompt": "…"}`}];
}
async function briefed(cat, kind, idea, a, deps, runtime) {
  if (!deps.ask) throw fail('The Cat cannot write its own brief here; send prompt instead.', 400);
  const r = await deps.ask(cat, {messages: briefMessages(cat, kind, idea), max_tokens: 700, at: a.at, signature: a.signature}, runtime);
  const text = String(r?.answer ?? r?.text ?? r?.content ?? '');
  let p = null; try { p = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] || 'null')?.prompt; } catch {}
  if (typeof p !== 'string' || !p.trim()) throw fail('The Cat\'s brief came back without a usable prompt (what it cost is on its record). Send prompt yourself, or try again.', 502);
  return {prompt: p.trim().slice(0, kind === 'voice' ? 1000 : 2000), receipt: r?.spend?.receipt ?? r?.receipt ?? null, charged: r?.spend?.charged ?? null};
}

// ---- 1. quote ------------------------------------------------------------------------------------------------------------
function capOf(max) {
  if (max == null || max === '') return CAP_DEFAULT;
  if (!/^\d{1,2}(\.\d{1,6})?$/.test(String(max))) throw fail('max_usdg is a USDG amount such as 0.5 (at most six decimals).');
  const [w, f = ''] = String(max).split('.'), m = BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, '0'));
  if (m <= 0n) throw fail('max_usdg must be above zero.');
  if (m > CAP_MAX) throw fail(`max_usdg is at most ${usdg(CAP_MAX)} USDG a call.`);
  return m;
}
export async function quote(cat, a, deps, {runtime = false} = {}) {
  const kind = String(a.kind || '');
  if (!Object.hasOwn(KINDS, kind)) throw fail('kind is image, clip or voice.');
  const cap = capOf(a.max_usdg);
  const facts = await deps.facts(cat), holder = lower(facts.owner);
  if (!(await deps.isKey(holder))) throw fail(`JazzCat #${cat}'s holder (${holder}) is a contract wallet. Texel takes payment as an EIP-3009 authorization, which only an ordinary wallet's key can sign, so this Cat can't pay Texel from its holder's wallet. Nothing was quoted.`, 409);
  const list = await models(deps), model = String(a.model || DEFAULT_MODEL[kind]), m = list.find(x => x.id === model);
  const ofKind = list.filter(x => x.kind === KINDS[kind] && x.listed !== false).map(x => x.id);
  if (!ofKind.length) throw fail(texelNone(kind), 503, {code: TEXEL_DOWN_CODE});
  if (!m || m.kind !== KINDS[kind] || m.listed === false) throw fail(`model for a ${kind} is one of: ${ofKind.join(', ')}.`);
  let prompt = typeof a.prompt === 'string' ? a.prompt.trim() : '', brief = null;
  if (a.brief) {
    if (!prompt) throw fail('brief: send prompt with the idea in plain words; the Cat writes the final prompt from it.');
    brief = await briefed(cat, kind, prompt.slice(0, 400), a, deps, runtime); prompt = brief.prompt;
  }
  if (!prompt) throw fail(kind === 'voice' ? 'prompt is the words the Cat says.' : 'prompt says what to make, in plain words.');
  const body = {model, prompt, ...(a.seconds != null ? {seconds: Number(a.seconds)} : {}), ...(a.aspectRatio ? {aspectRatio: String(a.aspectRatio)} : {}),
    ...(a.width != null ? {width: Number(a.width)} : {}), ...(a.height != null ? {height: Number(a.height)} : {})};
  const checked = await lint(body, {models: list});
  if (!checked.ok) throw fail('Texel would not make this as asked: ' + checked.problems.join(' '), 400);
  await tables(deps.db);
  const now = sec(deps.clock());
  const who = await callerKey(deps.caller, runtime);
  const open = await deps.db.prepare("SELECT COUNT(*) n FROM njc_texel_works WHERE cat=? AND status='quoted' AND at>? AND COALESCE(caller,'')=?").bind(Number(cat), now - 600, who).first();
  if (Number(open?.n || 0) >= OPEN_QUOTES) throw fail(`JazzCat #${cat} already has ${OPEN_QUOTES} unpaid quotes from the last 10 minutes. Sign one of them or wait.`, 429);
  if (who !== 'runtime') {
    const mine = await deps.db.prepare("SELECT COUNT(*) n FROM njc_texel_works WHERE status='quoted' AND at>? AND caller=?").bind(now - 600, who).first();
    if (Number(mine?.n || 0) >= CALLER_QUOTES) throw fail(`You already have ${CALLER_QUOTES} unpaid quotes open from the last 10 minutes. Sign one of them or wait.`, 429);
  }
  const city = await deps.db.prepare("SELECT COUNT(*) n FROM njc_texel_works WHERE status='quoted' AND at>?").bind(now - 600).first();
  if (Number(city?.n || 0) >= CITY_QUOTES) throw fail('Jazz.Bot has too many unpaid Texel quotes open right now. Try again in a few minutes.', 429);
  const res = await deps.fetcher(OUTPUTS, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)}).catch(() => null);
  if (!res) throw fail('Texel did not answer; nothing was quoted. Try again.', 503);
  if (res.status !== 402) throw fail(`Texel answered ${res.status} instead of a price; nothing was quoted.`, 502);
  const t = terms(res.headers.get('payment-required'));
  if (t.amount > cap) throw fail(`Texel's price for this is ${usdg(t.amount)} USDG, over this call's cap of ${usdg(cap)} USDG. Nothing was quoted. Ask for less (a shorter clip, a smaller image) or raise max_usdg (at most ${usdg(CAP_MAX)}).`, 402, {price: usdg(t.amount)});
  const validAfter = now - 60, validBefore = now + PLAN_S, nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const authorization = {from: checksum(holder), to: checksum(CREDITS), value: String(t.amount), validAfter: String(validAfter), validBefore: String(validBefore), nonce};
  const id = newId();
  await deps.db.prepare('INSERT INTO njc_texel_works(id,cat,holder,epoch,kind,model,body,terms,amount,auth,status,via,at,caller) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, Number(cat), holder, String(facts.epoch), kind, model, JSON.stringify(body), JSON.stringify({required: t.required, accepted: t.accepted}),
      Number(t.amount), JSON.stringify(authorization), 'quoted', runtime ? (typeof runtime === 'string' ? runtime : 'runtime') : 'holder', now, who).run();
  return {schema: 'njc-cat-texel/v1', cat: Number(cat), job: id, status: 'quoted', kind, model, prompt, ...(brief ? {brief: {by: `JazzCat #${cat} on its holder's Orbio balance`, receipt: brief.receipt, charged: brief.charged}} : {}),
    price: {usdg: usdg(t.amount), cap: usdg(cap), basis: checked.price?.basis ?? null},
    payer: holder, payTo: CREDITS,
    whoPays: `The holder's wallet (${holder}) pays Texel directly. JazzCat #${cat}'s own wallet can't: Texel settles the payment with an EIP-3009 authorization (transferWithAuthorization with v, r, s), which only an ordinary wallet's key can sign, and a Cat's ERC-6551 wallet is a contract.`,
    sign: {what: `Authorize exactly ${usdg(t.amount)} USDG from ${holder} to Texel Credits for this one output. Nothing else can be taken with it, and it expires in ${PLAN_S} seconds.`,
      method: 'eth_signTypedData_v4', signer: holder,
      typedData: {domain: DOMAIN, types: {EIP712Domain: [{name: 'name', type: 'string'}, {name: 'version', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}], ...TYPES},
        primaryType: 'TransferWithAuthorization', message: authorization}},
    expiresAt: new Date(validBefore * 1000).toISOString(),
    next: `Sign it with the holder's wallet and call cat_texel({cat: ${Number(cat)}, job: "${id}", signature}) within ${PLAN_S - RELAY_MARGIN_S} seconds. Jazz.Bot passes the signature to Texel; it never holds a key or pays. If it expires, ask again: quoting is free.`};
}

// ---- 2. pay: relay the holder's signature to Texel -----------------------------------------------------------------------
export async function pay(cat, {job, signature}, deps) {
  if (!JOB.test(String(job || ''))) throw fail('job is the id cat_texel returned with the quote (tx_…).');
  await tables(deps.db);
  const row = await load(deps.db, job);
  if (!row || String(row.cat) !== String(Number(cat))) throw fail(`No quote ${job} for JazzCat #${cat}.`, 404);
  if (row.status !== 'quoted') return read(cat, {job}, deps);
  const auth = JSON.parse(row.auth), now = sec(deps.clock());
  if (now > Number(auth.validBefore) - RELAY_MARGIN_S) { await set(deps.db, job, 'quoted', {status: 'expired', done_at: now}); throw fail('This quote expired before it was signed and sent back; nothing was paid. Ask again: quoting is free.', 410); }
  const signer = authSigner(auth, signature);
  if (!signer || signer !== lower(row.holder)) throw fail(`That signature is not ${row.holder}'s over this quote's authorization (sign the typedData exactly as returned, with eth_signTypedData_v4). Nothing was sent to Texel.`, 401);
  const facts = await deps.facts(cat);
  if (lower(facts.owner) !== lower(row.holder) || String(facts.epoch) !== String(row.epoch)) {
    await set(deps.db, job, 'quoted', {status: 'expired', why: 'the Cat changed hands', done_at: now});
    throw fail(`JazzCat #${cat} changed hands after this quote, so it was not sent. Nothing was paid.`, 409);
  }
  if (!(await set(deps.db, job, 'quoted', {status: 'paying'}))) return read(cat, {job}, deps); // a second call with the same signature never relays twice
  const t = JSON.parse(row.terms);
  const header = btoa(JSON.stringify({x402Version: 2, resource: t.required.resource, accepted: t.accepted, payload: {signature, authorization: auth}}));
  let res = null;
  try { res = await deps.fetcher(OUTPUTS, {method: 'POST', headers: {'content-type': 'application/json', 'PAYMENT-SIGNATURE': header}, body: row.body, signal: AbortSignal.timeout(60000)}); } catch {}
  let settle = null; try { const pr = res?.headers.get('payment-response'); settle = pr ? JSON.parse(atob(pr)) : null; } catch {}
  const answer = res ? await res.json().catch(() => ({})) : {};
  const outputId = [answer.id, answer.data?.id, answer.output?.id].find(x => OUTPUT_ID.test(String(x || ''))) || null;
  const payTx = TX.test(String(settle?.transaction || '')) ? lower(settle.transaction) : null;
  if (res?.status === 402) {
    // Texel refused the payment itself and asked again: nothing settled.
    await set(deps.db, job, 'paying', {status: 'refused', why: `Texel refused the payment${answer?.error?.message ? ': ' + String(answer.error.message).slice(0, 200) : ''}`, done_at: now});
    throw fail(`Texel refused the payment, so nothing was paid${answer?.error?.message ? ` (${String(answer.error.message).slice(0, 200)})` : ''}. Ask again for a new quote.`, 502);
  }
  if (!res || res.status >= 300 || !outputId) {
    // No output came back. The payment may still have settled: then it is on chain under this authorization's nonce, and
    // the cron finds it and shows it on this job (Texel keeps such USDG as credit for the paying wallet).
    const why = !res ? 'Texel did not answer the paid request' : `Texel answered ${res.status}${answer?.error?.message ? ': ' + String(answer.error.message).slice(0, 200) : ''} without an output`;
    await set(deps.db, job, 'paying', {status: 'failed', pay_tx: payTx, why, done_at: now});
    throw fail(`${why}. ${payTx ? `A payment did settle (${payTx}); Texel keeps it as credit for ${row.holder}.` : `If a payment settled, it shows on this job within 10 minutes: cat_texel({cat: ${Number(cat)}, read: "${job}"}).`} Ask again for a new quote.`, 502);
  }
  await set(deps.db, job, 'paying', {status: 'rendering', output_id: outputId, pay_tx: payTx, payer: lower(row.holder)});
  return finish(job, deps, {waitMs: deps.waitMs ?? 25000});
}

// ---- 3. finish: payment on chain, the file, the record, the proof --------------------------------------------------------
/** The payment as the City expects it: one USDG Transfer from the payer to Texel Credits at exactly `amount`, authorized
 *  by the payer itself (EIP-3009). null while the transaction is not on chain yet. */
export async function payment(tx, payer, amount, rpc) {
  const [rc] = await rpc([['eth_getTransactionReceipt', [tx]]]);
  if (!rc) return null;
  if (rc.status !== '0x1') return {ok: false, why: 'The payment transaction failed on chain.'};
  const logs = rc.logs || [], toCredits = logs.filter(l => lower(l.address) === USDG && l.topics?.[0] === T_TRANSFER && addrOf(l.topics[2]) === CREDITS);
  if (toCredits.length !== 1) return {ok: false, why: `The transaction has ${toCredits.length} USDG transfers to Texel Credits, not one.`};
  const tr = toCredits[0], from = addrOf(tr.topics[1]), value = BigInt(tr.data);
  if (from !== lower(payer)) return {ok: false, why: `The USDG came from ${from}, not ${lower(payer)}.`};
  if (value !== BigInt(amount)) return {ok: false, why: `The payment was ${usdg(value)} USDG, not the quoted ${usdg(amount)}.`};
  if (!logs.some(l => lower(l.address) === USDG && l.topics?.[0] === T_AUTH_USED && addrOf(l.topics[1]) === lower(payer))) return {ok: false, why: 'The payment was not authorized by the paying wallet itself (EIP-3009).'};
  return {ok: true, block: Number(BigInt(rc.blockNumber)), usdg: usdg(value)};
}
/** The transaction that used this authorization (EIP-3009 AuthorizationUsed(authorizer, nonce) on USDG), when Texel's
 *  answer named none. */
export async function payTxByNonce(payer, nonce, rpc, range) {
  const strict = !!range;
  if (!range) {
    const [head] = await rpc([['eth_blockNumber', []]]); if (!head) return null;
    const from = Math.max(0, Number(BigInt(head)) - LOG_WINDOW);
    range = {fromBlock: '0x' + from.toString(16), toBlock: 'latest'};
  }
  const [logs] = await rpc([['eth_getLogs', [{address: USDG, ...range, topics: [T_AUTH_USED, '0x' + word(payer), String(nonce).toLowerCase()]}]]]);
  const exact = Array.isArray(logs) && logs.length === 1 && !logs[0]?.removed && TX.test(String(logs[0]?.transactionHash));
  if (strict && !exact && !(Array.isArray(logs) && logs.length === 0)) throw Error('USDG authorization logs could not be verified.');
  return exact ? lower(logs[0].transactionHash) : null;
}
// The nonce event and its corresponding transfer must be adjacent in the USDG log sequence.
// A second authorization in the same transaction must not borrow this authorization's transfer.
export async function exactAuthorizationPayment(tx, {payer, to, amount, nonce}, rpc) {
  const [rc] = await rpc([['eth_getTransactionReceipt', [tx]]]);
  if (rc?.status !== '0x1' || !Array.isArray(rc.logs)) return false;
  const logs = rc.logs.filter(l => lower(l.address) === USDG);
  const index = logs.findIndex(l => l.topics?.[0] === T_AUTH_USED &&
    addrOf(l.topics[1]) === lower(payer) && lower(l.topics[2]) === lower(nonce));
  const transfer = logs[index + 1];
  return index >= 0 && transfer?.topics?.[0] === T_TRANSFER && addrOf(transfer.topics[1]) === lower(payer) &&
    addrOf(transfer.topics[2]) === lower(to) && /^0x[0-9a-f]{64}$/i.test(transfer.data || '') && BigInt(transfer.data) === BigInt(amount);
}
// When every hour a payment could belong to has been sealed (Texel seals each a few minutes after it ends), jazzcat
// proof's tie can run; before that it would only answer "pending".
const tieReadyAt = paidAtMs => (Math.floor((paidAtMs + WINDOW_MS + FINISH_MS) / 3600e3) + 1) * 3600e3 + 10 * 60e3;

export async function finish(job, deps, {waitMs = 0} = {}) {
  const row = await load(deps.db, job); if (!row) throw fail(`No job ${job}.`, 404);
  const now = () => sec(deps.clock());
  // the payment: the tx comes from Texel's PAYMENT-RESPONSE, else from the chain by the authorization's nonce
  if (['rendering', 'made'].includes(row.status) && !row.pay_tx && row.auth) {
    const found = await payTxByNonce(row.payer || row.holder, JSON.parse(row.auth).nonce, deps.rpc).catch(() => null);
    if (found) { await set(deps.db, job, row.status, {pay_tx: found}); row.pay_tx = found; }
  }
  if (['rendering', 'made'].includes(row.status) && row.pay_tx && !row.paid_at) {
    const p = await payment(row.pay_tx, row.payer || row.holder, row.amount, deps.rpc).catch(() => null);
    if (p && !p.ok) { await set(deps.db, job, row.status, {status: 'failed', why: p.why, pay_checked: 1, done_at: now()}); return read(row.cat, {job}, deps, {fresh: false}); }
    if (p?.ok) { const blk = await deps.rpc([['eth_getBlockByNumber', ['0x' + p.block.toString(16), false]]]).then(([b]) => b).catch(() => null);
      if (blk?.timestamp) await set(deps.db, job, row.status, {paid_at: new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString(), pay_checked: 1}); }
  }
  // the output: ready -> fingerprint the file; failed -> say where the USDG went
  if (row.status === 'rendering') {
    const until = deps.clock() + waitMs;
    for (;;) {
      const o = await readOutput(row.output_id, {withFile: false});
      if (o.ok) {
        const f = await readOutput(row.output_id);
        if (f.ok) { await set(deps.db, job, 'rendering', {status: 'made', sha256: f.file.sha256, bytes: f.file.bytes, content_type: f.file.contentType, done_at: now()}); break; }
      } else if (o.output?.status === 'failed') {
        await set(deps.db, job, 'rendering', {status: 'failed', why: `Texel could not make it${o.output.failure ? ` (${o.output.failure})` : ''}; Texel keeps the USDG as credit for the paying wallet.`, done_at: now()}); break;
      }
      if (deps.clock() + 5000 > until) break;
      await new Promise(r => setTimeout(r, 5000));
    }
  }
  // the proof: once the hours are sealed, jazzcat proof's verify ties the payment to this output alone
  const cur = await load(deps.db, job);
  if (cur.status === 'made' && cur.paid_at && deps.clock() >= tieReadyAt(Date.parse(cur.paid_at))) {
    const p = await (deps.proofVerify ?? proofVerify)(cur.output_id, cur.pay_tx).catch(e => ({ok: false, why: String(e.message || e), pending: true}));
    if (p.ok && lower(p.paid?.wallet) === lower(cur.payer) && p.file?.sha256 === cur.sha256) await set(deps.db, job, 'made', {status: 'proven', proof_id: p.id, why: null});
    // A verdict stops the retries: a tie computed from the sealed hours (tie.hours read; or a free output), or a proof naming
    // another wallet or file. Anything else (Texel or the chain not answering, which jazzcat proof's verify turns into an
    // ordinary answer) is retried, and after TIE_TRIES such answers the last one is kept (Codex #230).
    else if (!p.pending) {
      const verdict = p.ok || (p.step === 'tie' && (Array.isArray(p.tie?.hours) || /made this output free/.test(p.why || '')));
      const tries = Number(cur.tie_tries || 0) + 1;
      await set(deps.db, job, 'made', verdict ? {why: p.ok ? 'The proof names another wallet or file.' : p.why}
        : {tie_tries: tries, ...(tries >= TIE_TRIES ? {why: `${p.why || 'The proof did not check'} (after ${tries} tries)`} : {})});
    }
  }
  return read(cur.cat, {job}, deps, {fresh: false});
}

// ---- reads ---------------------------------------------------------------------------------------------------------------
const NOTE = {quoted: 'Waiting for the holder\'s signature.', paying: 'Sending the signature to Texel.', rendering: 'Paid; Texel is making it. Jazz.Bot checks every 10 minutes and puts it on the Cat\'s record when it is ready.',
  made: 'On the Cat\'s record: the file\'s sha256 and the payment, checked on Robinhood Chain. The full proof (jazzcat proof) follows once Texel seals the hour of receipts.',
  proven: 'On the Cat\'s record with its proof: the same check and proof id as npx jazzcat proof.', expired: 'Never paid.', failed: 'Not made.'};
export function view(r) {
  return {job: r.id, cat: Number(r.cat), status: r.status, note: NOTE[r.status] || '', kind: r.kind, model: r.model, usdg: usdg(r.amount),
    payer: r.payer || null, payTx: r.pay_tx || null, output: r.output_id ? {id: r.output_id, texel: `${OUTPUTS}/${r.output_id}`} : null,
    file: r.sha256 ? {sha256: r.sha256, bytes: r.bytes, contentType: r.content_type} : null, paidAt: r.paid_at || null, paymentChecked: !!r.paid_at,
    proof: r.proof_id ? {standard: PROOF_VERSION, id: r.proof_id, check: `npx jazzcat proof <file> ${r.output_id} ${r.pay_tx}`} : null,
    ...(r.why ? {why: r.why} : {}), at: new Date(r.at * 1000).toISOString()};
}
export async function read(cat, {job}, deps, {fresh = true} = {}) {
  if (!JOB.test(String(job || ''))) throw fail('read is a job id from cat_texel (tx_…).');
  await tables(deps.db);
  const row = await load(deps.db, job);
  if (!row || String(row.cat) !== String(Number(cat))) throw fail(`No job ${job} for JazzCat #${cat}.`, 404);
  if (fresh && row.status === 'rendering') return finish(job, deps); // a proof and late payments are the cron's (no file downloads on public reads)
  return {schema: 'njc-cat-texel/v1', ...view(row)};
}

// ---- prove: a piece made and paid elsewhere -----------------------------------------------------------------------------
export const proveMessage = ({cat, holder, output, at}) => siweText({address: holder, at, ttl: PROVE_WINDOW_S,
  statement: `New Jazz City: put Texel output ${output} on JazzCat #${cat}'s record.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});
export async function prove(cat, {output, tx, at, signature}, deps, {runtime = false} = {}) {
  if (!OUTPUT_ID.test(String(output || '')) || !TX.test(String(tx || ''))) throw fail('prove takes {output: the Texel output id, tx: its payment transaction}.');
  await tables(deps.db);
  const dup = await deps.db.prepare('SELECT id,cat FROM njc_texel_works WHERE output_id=?').bind(output).first();
  if (dup) throw fail(`Texel output ${output} is already on JazzCat #${dup.cat}'s record (${dup.id}).`, 409);
  const facts = await deps.facts(cat), holder = lower(facts.owner), now0 = sec(deps.clock()), t = Number(at);
  // Only the Cat's current holder (or the City's runtime) puts a piece on its record, the same rule as cat_sets.
  if (!runtime && !(Number.isSafeInteger(t) && t <= now0 + 60 && now0 - t <= PROVE_WINDOW_S && typeof signature === 'string'
    && await deps.signedBy(holder, proveMessage({cat: Number(cat), holder, output, at: t}), signature))) {
    const sign = proveMessage({cat: Number(cat), holder, output, at: now0});
    throw fail(`Only JazzCat #${cat}'s current holder (${holder}) or the City's runtime puts a piece on its record. The holder personal_signs exactly the text below and sends the same call again with prove: {output, tx, at: ${now0}, signature} within 10 minutes. Nothing was recorded.\n\n${sign}`, 401, {sign, at: now0});
  }
  const p = await (deps.proofVerify ?? proofVerify)(output, tx);
  if (!p.ok && !p.pending) throw fail(`The proof did not check (${p.step || 'proof'}): ${p.why}`, 400);
  if (lower(p.paid?.wallet) !== holder) throw fail(`That piece was paid by ${p.paid?.wallet}, not JazzCat #${cat}'s holder (${holder}); only the holder's own pieces go on the Cat's record.`, 403);
  const id = newId(), now = sec(deps.clock());
  await deps.db.prepare('INSERT INTO njc_texel_works(id,cat,holder,epoch,kind,model,body,amount,status,via,output_id,pay_tx,payer,sha256,bytes,content_type,proof_id,paid_at,why,at,done_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, Number(cat), holder, String(facts.epoch), Object.keys(KINDS).find(x => KINDS[x] === p.output.kind) || p.output.kind, p.output.model, '{}', Number(p.paid.usdgMicros),
      p.ok ? 'proven' : 'made', runtime ? 'proved-runtime' : 'proved', output, lower(tx), holder, p.file.sha256, p.file.bytes, p.file.contentType, p.ok ? p.id : null, p.paid.paidAt,
      null, now, now).run(); // a pending tie keeps why empty, so the cron ties it once Texel seals the hours (Codex #230)
  return {schema: 'njc-cat-texel/v1', ...view(await load(deps.db, id)), ...(p.ok ? {says: p.says} : {})};
}

// ---- the Cat's record: every piece, in order, hashed into one head (like the compute receipts) --------------------------
const sha = async s => '0x' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
export async function worksLedger(db, cat, {limit = 50} = {}) {
  let rows = [];
  try { rows = (await db.prepare(`SELECT * FROM njc_texel_works WHERE cat=? AND status IN (${ON_RECORD.map(() => '?').join(',')}) ORDER BY at, id`).bind(Number(cat), ...ON_RECORD).all()).results || []; }
  catch (e) { if (!missing(e)) throw e; }
  let head = '0x' + '0'.repeat(64), n = 0, spent = 0n;
  const pieces = [], pending = [];
  for (const r of rows) {
    if (r.status === 'rendering') { pending.push(view(r)); continue; }
    if (r.status === 'failed' && !r.pay_tx) continue; // nothing was paid (or not yet found): not a piece
    if (r.pay_tx && r.paid_at) spent += BigInt(r.amount); // checked on chain at exactly this amount (payment(), or jazzcat proof for prove); a rejected or unchecked one never counts (Codex #230)
    head = await sha([head, ++n, r.cat, r.output_id ?? '', r.pay_tx ?? '', r.payer ?? '', r.amount, r.sha256 ?? '', r.kind, r.model].join('|'));
    pieces.push({n, ...view(r), hash: head});
  }
  return {made: pieces.filter(p => p.status !== 'failed').length, proven: pieces.filter(p => p.status === 'proven').length, paidUsdg: usdg(spent), paidUsdgRule: 'only payments checked on Robinhood Chain at the quoted amount', head,
    pieces: pieces.slice(-limit), pending,
    rule: 'Each piece was paid by the Cat\'s holder\'s wallet to Texel (USDG on Robinhood Chain, checked on chain) and fingerprinted (sha256 of the file Texel served). proven: jazzcat proof (texel-proof/1) tied the payment to this output alone. Each piece is hashed with the one before (sha256 over its fixed fields, in order).'};
}

// ---- the cron: finish what is rendering or waiting for its proof ---------------------------------------------------------
export async function finishRound(deps) {
  if (!deps.db?.prepare) return {finished: 0};
  const since = sec(deps.clock()) - TIE_DAYS * 86400;
  // least recently checked first, so jobs that stay unresolved never hold every slot (Codex #230)
  const t = sec(deps.clock()), pick = async where => (await deps.db.prepare(`SELECT id FROM njc_texel_works WHERE ${where} AND at>? ORDER BY COALESCE(checked_at, 0), at LIMIT ?`).bind(since, FINISH_LIMIT).all()).results || [];
  const stamp = id => deps.db.prepare('UPDATE njc_texel_works SET checked_at=? WHERE id=?').bind(t, id).run();
  let rendering, made, unsure;
  try {
    // a quote that was never signed is closed; a relay that never finished (the worker stopped mid-call) is failed, so the
    // payment check by nonce below can still find what it paid
    await deps.db.prepare("UPDATE njc_texel_works SET status='expired', done_at=? WHERE status='quoted' AND at<?").bind(t, t - PLAN_S - 60).run();
    await deps.db.prepare("UPDATE njc_texel_works SET status='failed', why='The relay to Texel did not finish', done_at=? WHERE status='paying' AND at<?").bind(t, t - PLAN_S - 300).run();
    rendering = await pick("status='rendering'");
    made = await pick("status='made' AND proof_id IS NULL AND why IS NULL");
    unsure = await pick("status='failed' AND auth IS NOT NULL AND paid_at IS NULL AND COALESCE(pay_checked, 0)=0"); // a lost relay, or a tx Texel named but not yet checked (Codex #230)
  } catch (e) { if (missing(e)) return {finished: 0}; throw e; }
  let finished = 0;
  for (const {id} of [...rendering, ...made]) { await stamp(id); await finish(id, deps).catch(() => {}); finished++; }
  for (const {id} of unsure) {
    await stamp(id);
    const r = await load(deps.db, id), found = r.pay_tx || await payTxByNonce(r.holder, JSON.parse(r.auth).nonce, deps.rpc).catch(() => null);
    if (!found) continue;
    const p = await payment(found, r.holder, r.amount, deps.rpc).catch(() => null);
    const blk = p?.ok ? await deps.rpc([['eth_getBlockByNumber', ['0x' + p.block.toString(16), false]]]).then(([b]) => b).catch(() => null) : null;
    if (!p || (p.ok && !blk?.timestamp)) { if (!r.pay_tx) await set(deps.db, id, 'failed', {pay_tx: found}); continue; } // not readable yet: next round
    await set(deps.db, id, 'failed', {pay_tx: found, pay_checked: 1, ...(p.ok ? {paid_at: new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString()} : {}),
      why: p.ok ? `${r.why}. The payment did settle (${p.usdg} USDG); Texel keeps it as credit for ${r.holder}.` : `${r.why}. A payment under this authorization is on chain (${found}), but ${p.why}`});
  }
  return {finished};
}

// ---- the tool ------------------------------------------------------------------------------------------------------------
export async function texelCall(cat, a, deps, {runtime = false} = {}) {
  if (!deps.db?.prepare) throw fail('cat_texel is not open here (no store).', 503);
  if (a.prove) return prove(cat, a.prove, deps, {runtime});
  if (a.read) return read(cat, {job: a.read}, deps);
  if (a.job) return pay(cat, {job: a.job, signature: a.signature}, deps);
  if (a.kind) return quote(cat, a, deps, {runtime});
  await tables(deps.db);
  return {schema: 'njc-cat-texel-works/v1', cat: Number(cat), ...(await worksLedger(deps.db, cat)),
    make: 'cat_texel({cat, kind: "image" | "clip" | "voice", prompt, model?, seconds?, aspectRatio?, width?, height?, max_usdg?, brief?}) for a quote and the one thing the holder signs.'};
}
