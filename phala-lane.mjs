// The verified text lane's supplier side (tg/briefs/phala-text-lane.md; plan-router step 2): model text from an attested
// model host, every answer checked against the host's signed receipt before the buyer's payment settles. The order side
// (prices, caps, the payment, the ledger) is in cat-market.mjs.
//   - Dark until the worker holds the City's key (secret PHALA_API_KEY) AND the box's attestation check
//     (jobs/phala/attest.mjs, every 10 minutes: the host's TDX quote to Intel's root, its keyset bound to a fresh nonce,
//     the measured compose) passed within the last 30 minutes (D1 njc_phala_keyset). Until then nothing lists, quotes or
//     charges for model text.
//   - The receipt check is ACI §9.3 as the host's own verifier implements it (@phala/aci-verifier 0.11.1, receipt.js and
//     transcript.js): Ed25519 over the sorted-key JSON of the receipt minus its signature, under a key the fresh keyset
//     lists; api_version aci/1; served before the keyset's not_after; the request and response body hashes equal the exact
//     bytes sent and received; and, because the host serves as an aggregator (its attestation's
//     service_capabilities.serving), a verified upstream event citing a session record that hashes to its id, covers the
//     serving time and carries evidence matching its digest.
//   - The host is never named to holders or buyers: its own model variants (ids under its name) are not listed, and the
//     words in quotes and answers say "attested model host".
import {ed25519} from '@noble/curves/ed25519';

export const PHALA_API = 'https://inference.phala.com/v1';
export const VERIFIED = 'verified/';
export const KEYSET_FRESH_S = 1800;            // the last attestation pass must be under 30 minutes old
export const SERVED_SKEW_S = 600;              // a receipt's served_at is within 10 minutes of now
export const MODELS_TTL_MS = 60_000, ASK_MS = 90_000, ARTIFACT_MS = 10_000, RECEIPT_TRIES = 4, RECEIPT_WAIT_MS = 500;
export const MAX_ANSWER_BYTES = 2_000_000;
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), {status}, extra);
const sec = ms => Math.floor(ms / 1000);
const microOf = (v, d) => { if (v == null || v === '') return d; const n = Number(v); return Number.isFinite(n) && n >= 0 ? BigInt(Math.round(n * 1e6)) : d; };

// ---- config ---------------------------------------------------------------------------------------------------------------
// The key is kept non-enumerable so no JSON of the config can carry it.
export function phalaConfig(env = {}) {
  const key = typeof env.PHALA_API_KEY === 'string' ? env.PHALA_API_KEY.trim() : '';
  const cfg = {on: key.length > 0, capMicro: microOf(env.PHALA_DAILY_CAP_USDC, 2_000_000n), catCapMicro: microOf(env.ROUTER_CAT_DAILY_USDG, 5_000_000n)};
  Object.defineProperty(cfg, 'key', {value: key, enumerable: false});
  return cfg;
}

// ---- the host's text models and their live prices -------------------------------------------------------------------------
// A per-token price string ("0.0000003", in USD, which the City books 1:1 as USDG) in femto-units (1e-15) per token,
// exactly; null when it isn't a plain decimal.
export function femtoOf(s) {
  const m = /^(\d{1,6})(?:\.(\d{1,15}))?$/.exec(String(s ?? '').trim());
  return m ? BigInt(m[1]) * 10n ** 15n + BigInt((m[2] || '').padEnd(15, '0')) : null;
}
// The cost of inT tokens in and outT tokens out, rounded up to whole micro-USDG (at least 1).
export const costMicroOf = (m, inT, outT) => { const c = (m.inFemto * BigInt(inT) + m.outFemto * BigInt(outT) + 999_999_999n) / 1_000_000_000n; return c < 1n ? 1n : c; };
const ID = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._:-]{0,95}$/i;
// Text in, text only out, priced per token (no per-image or per-audio price), a paid completion, served in an enclave.
export function textModels(data) {
  const out = [];
  for (const m of Array.isArray(data) ? data : []) {
    const id = String(m?.id || ''), p = m?.pricing && typeof m.pricing === 'object' ? m.pricing : null;
    if (!ID.test(id) || /^phala\//i.test(id) || m.is_tee !== true || !p) continue;
    const ins = m.input_modalities, outs = m.output_modalities;
    if (!Array.isArray(ins) || !ins.includes('text') || !Array.isArray(outs) || outs.length !== 1 || outs[0] !== 'text') continue;
    if (Object.keys(p).some(k => !['prompt', 'completion', 'input_cache_read'].includes(k))) continue;
    const inFemto = femtoOf(p.prompt), outFemto = femtoOf(p.completion);
    if (inFemto == null || outFemto == null || !(outFemto > 0n)) continue;
    const ctx = Number(m.context_length), maxOut = Number(m.max_output_length);
    out.push({id, inFemto, outFemto, context: Number.isSafeInteger(ctx) && ctx > 0 ? ctx : 8_192, maxOut: Number.isSafeInteger(maxOut) && maxOut > 0 ? maxOut : 4_096});
  }
  return out;
}
let modelsCache = null;
export const _resetPhala = () => { modelsCache = null; SESSIONS.clear(); };
// The model list is public (no key). fresh: true skips the minute's cache (the paid fill re-reads the live rate).
export async function phalaModels(deps, {fresh = false} = {}) {
  const now = deps.clock();
  if (!fresh && modelsCache && now - modelsCache.at < MODELS_TTL_MS) return modelsCache.list;
  const r = await deps.fetcher(PHALA_API + '/models', {redirect: 'manual', signal: AbortSignal.timeout(ARTIFACT_MS)}).catch(() => null);
  const j = r?.status === 200 ? await r.json().catch(() => null) : null;
  if (!j || !Array.isArray(j.data)) throw fail('The verified model list could not be read just now. Nothing was charged; try again.', 503, {code: 'no_live_source'});
  const list = textModels(j.data);
  modelsCache = {at: now, list};
  return list;
}
// femto-units per token, as USDG per million tokens (femto x 1e6 tokens x 1e-15)
export const perMillion = femto => (Number(femto) / 1e9).toFixed(6);

// ---- the attested keyset (written by the box) ------------------------------------------------------------------------------
// A keyset counts only while it is both recently attested and still valid for a whole fill (Codex dfa9b47).
export const KEYSET_MARGIN_S = 600;
export async function keysetFresh(deps) {
  const now = sec(deps.clock());
  const r = await deps.db.prepare('SELECT MAX(last_at) t FROM njc_phala_keyset WHERE not_after > ?').bind(now + KEYSET_MARGIN_S).first().catch(() => null);
  const t = Number(r?.t);
  return Number.isSafeInteger(t) && t > 0 && t <= now + 60 && now - t < KEYSET_FRESH_S;
}
// Model text is offered only with the City's key and a fresh attestation pass.
export async function verifiedLive(deps) { return !!deps.phala?.on && !!deps.db && await keysetFresh(deps); }

// ---- the receipt check ------------------------------------------------------------------------------------------------------
const sorted = v => Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
export const jcsBytes = v => new TextEncoder().encode(JSON.stringify(sorted(v)));
const toHex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async bytes => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
const fromHex = (h, n) => {
  const s = typeof h === 'string' ? h.replace(/^0x/i, '') : '';
  return s.length === n * 2 && /^[0-9a-f]+$/i.test(s) ? Uint8Array.from(s.match(/../g), x => parseInt(x, 16)) : null;
};
async function evidenceOk(e) {
  if (!e || typeof e.digest !== 'string' || typeof e.data !== 'string' || !e.data.startsWith('data:')) return false;
  const comma = e.data.indexOf(',');
  if (comma < 0 || !e.data.slice(0, comma).endsWith(';base64')) return false;
  let bin; try { bin = atob(e.data.slice(comma + 1)); } catch { return false; }
  return 'sha256:' + await sha256Hex(Uint8Array.from(bin, c => c.charCodeAt(0))) === e.digest;
}
const events = (r, type) => (Array.isArray(r.event_log) ? r.event_log : []).filter(e => e && typeof e === 'object' && e.type === type);
// Every check must pass. keyset is the D1 row the receipt's digest names; session is the record its upstream event cites;
// sent and got are the exact request and response bytes; now is in seconds. No I/O.
export async function checkReceipt({receipt, keyset, session, sent, got, now, model}) {
  const no = why => ({ok: false, why});
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return no('no receipt');
  if (receipt.api_version !== 'aci/1') return no('api_version');
  if (!keyset || typeof receipt.workload_keyset_digest !== 'string' || keyset.digest !== receipt.workload_keyset_digest) return no('keyset digest');
  if (!(now - Number(keyset.last_at) < KEYSET_FRESH_S)) return no('keyset stale');
  let keys = null; try { keys = JSON.parse(keyset.keys); } catch { /* unreadable keyset */ }
  const k = Array.isArray(keys) ? keys.find(x => x && x.key_id === receipt.key_id) : null;
  const pub = fromHex(k?.public_key, 32), sig = fromHex(receipt.signature, 64);
  if (!pub || !sig) return no('receipt key');
  const {signature, ...unsigned} = receipt;
  let good = false; try { good = ed25519.verify(sig, jcsBytes(unsigned), pub, {zip215: false}); } catch { good = false; }
  if (!good) return no('signature');
  const served = receipt.served_at;
  if (!Number.isSafeInteger(served) || served < 0 || served >= Number(keyset.not_after) || Math.abs(now - served) > SERVED_SKEW_S) return no('served_at');
  if (receipt.method !== 'POST' || !/(^|\/)chat\/completions$/.test(String(receipt.endpoint || ''))) return no('endpoint');
  const [reqEv] = events(receipt, 'request.received'), [resEv] = events(receipt, 'response.returned');
  const reqHash = 'sha256:' + await sha256Hex(sent), resHash = 'sha256:' + await sha256Hex(got);
  if (reqEv?.body_hash !== reqHash) return no('request hash');
  if (resEv?.body_hash !== resHash) return no('response hash');
  // The host's signed model field must name the model asked for (Codex dfa9b47: the request hash alone doesn't say what served it).
  if (typeof model !== 'string' || receipt.model !== model) return no('model');
  const ups = events(receipt, 'upstream.verified');
  if (!ups.length || ups.some(e => e.result !== 'verified')) return no('upstream');
  const up = ups.find(e => e.required === true && typeof e.session_id === 'string' && /^[0-9a-f]{64}$/.test(e.session_id));
  if (!up) return no('upstream');
  if (!session || typeof session !== 'object' || await sha256Hex(jcsBytes(session)) !== up.session_id || session.api_version !== 'aci/1' ||
    !(served >= Number(session.established_at) && served < Number(session.expires_at)) || !(await evidenceOk(session.evidence))) return no('session');
  return {ok: true, facts: {receipt: typeof receipt.receipt_id === 'string' ? receipt.receipt_id : null, servedAt: served, keyset: keyset.digest, key: receipt.key_id,
    session: up.session_id, requestHash: reqHash, responseHash: resHash}};
}

// ---- one answer from the host, checked --------------------------------------------------------------------------------------
// A body read with a byte cap that holds without Content-Length (Codex dfa9b47); over the cap it stops reading and throws.
export async function readCapped(r, max) {
  const len = Number(r.headers?.get?.('content-length'));
  if (Number.isFinite(len) && len > max) { await r.body?.cancel?.().catch(() => {}); throw fail('too large', 413); }
  if (!r.body?.getReader) { const b = new Uint8Array(await r.arrayBuffer()); if (b.length > max) throw fail('too large', 413); return b; }
  const reader = r.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); throw fail('too large', 413); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
// A completion the buyer can use: every choice an assistant message with text, the first one not empty (Codex dfa9b47:
// a signature authenticates malformed output as well as good output).
export function usableAnswer(a) {
  if (!a || typeof a !== 'object' || !Array.isArray(a.choices) || !a.choices.length || a.choices.length > 8) return false;
  for (const c of a.choices) {
    if (!c || typeof c !== 'object' || !c.message || typeof c.message !== 'object' || typeof c.message.content !== 'string') return false;
    if (c.message.role != null && c.message.role !== 'assistant') return false;
  }
  return a.choices[0].message.content.trim().length > 0;
}
// Session records are public and fixed for their id; a checked one is kept for this isolate (bounded).
const SESSIONS = new Map();
const wait = (deps, ms) => (deps.sleep || (t => new Promise(r => setTimeout(r, t))))(ms);
async function artifact(deps, path, auth) {
  const r = await deps.fetcher(`${PHALA_API}/aci/${path}`, {headers: {accept: 'application/json', ...(auth ? {authorization: auth} : {})}, redirect: 'manual', signal: AbortSignal.timeout(ARTIFACT_MS)}).catch(() => null);
  if (!r) return {status: 0};
  const body = r.status === 200 ? await r.json().catch(() => null) : null;
  return {status: r.status, body: body && typeof body === 'object' && !Array.isArray(body) ? body : null};
}
// Every error thrown after the request left carries asked: true (the host may have billed it).
export async function askPhala(model, req, deps) {
  const key = deps.phala?.key;
  if (!key) throw fail('No live source sells model text through New Jazz City yet. Nothing was charged.', 503, {code: 'no_live_source', asked: false});
  const auth = 'Bearer ' + key;
  // provider.aci_verified asks the host for verified serving, the constraint its own SDK sends (Codex dfa9b47); it is in
  // the bytes sent and hashed, and the receipt must record it (upstream.verified, required: true).
  const sent = new TextEncoder().encode(JSON.stringify({model, messages: req.messages, max_tokens: req.max_tokens,
    ...(req.temperature != null ? {temperature: req.temperature} : {}), ...(req.top_p != null ? {top_p: req.top_p} : {}), ...(req.stop ? {stop: req.stop} : {}), stream: false,
    provider: {aci_verified: true}}));
  const asked = (message, status = 502, code = 'no_answer') => fail(message, status, {code, asked: true});
  let r;
  try {
    r = await deps.fetcher(PHALA_API + '/chat/completions', {method: 'POST', headers: {authorization: auth, 'content-type': 'application/json', accept: 'application/json'},
      body: sent, redirect: 'manual', signal: AbortSignal.timeout(deps.askMs ?? ASK_MS)});
  } catch { throw asked('The model did not answer in time. You were not charged; try again.', 504); }
  if (r.status !== 200) { await r.body?.cancel?.().catch(() => {}); throw asked(`The model could not answer this request (HTTP ${r.status}). You were not charged.`); }
  let got;
  try { got = await readCapped(r, MAX_ANSWER_BYTES); } catch { throw asked('The model\'s answer was too large or could not be read. You were not charged.'); }
  let answer = null; try { answer = JSON.parse(new TextDecoder().decode(got)); } catch { answer = null; }
  if (!usableAnswer(answer)) throw asked('The model\'s answer was empty or could not be read. You were not charged.');
  const rid = r.headers.get('x-receipt-id') || (typeof answer.id === 'string' ? answer.id : '');
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(rid)) throw asked('The answer came without a signed receipt. You were not charged.', 502, 'receipt_failed');
  let receipt = null;
  for (let i = 0; i < RECEIPT_TRIES && !receipt; i++) {
    if (i) await wait(deps, RECEIPT_WAIT_MS);
    const a = await artifact(deps, 'receipts/' + encodeURIComponent(rid), auth);
    if (a.status === 200) receipt = a.body;
    else if (a.status !== 404 && a.status !== 0) break;
  }
  const digest = typeof receipt?.workload_keyset_digest === 'string' ? receipt.workload_keyset_digest : '';
  const keyset = /^sha256:[0-9a-f]{64}$/.test(digest) ? await deps.db.prepare('SELECT * FROM njc_phala_keyset WHERE digest=?').bind(digest).first().catch(() => null) : null;
  const sid = events(receipt || {}, 'upstream.verified').map(e => e.session_id).find(s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s));
  let session = sid ? SESSIONS.get(sid) || null : null;
  if (sid && !session) { const a = await artifact(deps, 'sessions/' + sid); session = a.status === 200 ? a.body : null; }
  const check = await checkReceipt({receipt, keyset, session, sent, got, now: sec(deps.clock()), model});
  if (!check.ok) throw asked(`The answer's signed receipt did not check out (${check.why}). You were not charged.`, 502, 'receipt_failed');
  if (sid && !SESSIONS.has(sid)) { if (SESSIONS.size > 200) SESSIONS.clear(); SESSIONS.set(sid, session); }
  return {answer, facts: check.facts};
}
