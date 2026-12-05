// Cat privacy mode (KB 12-05: "We need cats to have a privacy mode"). One switch per Cat, signed by its current holder.
// While it is on:
//  - the Cat thinks only on models Orbio lists as running in sealed hardware (a ":tee" listing). A model with a ":tee"
//    listing is used as asked; any other is swapped for PRIVATE_MODEL, and the answer says so ({asked, used}). Never silently.
//  - keys and recovery phrases in what the Cat would send are refused before anything leaves the City (secret-scan.mjs).
//  - emails, phone numbers and API-style tokens are replaced with placeholders ([EMAIL_1]) before the call. Only the answer
//    handed back to the caller gets the real values back; nothing restored is written to the record or a sealed deliverable.
//  - tool calls (web search, X reads, images) are redacted and refused the same way, but tools run with third parties and
//    are not sealed.
// Orbio publishes no hardware report for its TEE listings, and its router reads what is left after redaction: this is not
// encryption to the chip. The mode stays on when the Cat changes hands; only the Cat's current holder turns it off.
import {scanFiles} from './secret-scan.mjs';

export const PRIVACY_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_privacy(cat INTEGER PRIMARY KEY, on_ INTEGER NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, at INTEGER NOT NULL)';
export const PRIVATE_MODEL = 'deepseek/deepseek-v4.1-flash-1017:tee', SIGN_WINDOW_S = 900;
const REFUSE = new Set(['seed-phrase', 'evm-key', 'pem', 'xprv', 'wif', 'solana-key']);
// Values replaced with a placeholder and put back in the answer. API-style tokens follow secret-scan.mjs's list.
const PATTERNS = [
  ['API_KEY', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b|\bxox[abposr]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])|\b(?:sk|rk)_live_[0-9a-zA-Z]{24,}\b|\bnjcpk_[A-Za-z0-9_-]{20,}|\boff_sk_[A-Za-z0-9_-]{16,}|\bBearer\s+[A-Za-z0-9._~+\/-]{20,}=*/g],
  ['EMAIL', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g],
  ['PHONE', /(?<![\w+])\+\d[\d\s().-]{7,18}\d(?!\w)|(?<!\w)\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\w)/g]];
const fail = (message, status = 400) => Object.assign(new Error(message), {status});
const low = s => String(s ?? '').toLowerCase();

/// A placeholder vault for one call: the same value always gets the same placeholder.
export function vault() { return {byValue: new Map(), byLabel: new Map(), n: {}}; }

/// Redact one text into the vault; throws (400) when it holds a key or a recovery phrase, which never leaves the City.
export function redact(text, v, where = 'the message') {
  let out = String(text ?? '');
  for (const [kind, re] of PATTERNS) out = out.replace(re, m => {
    if (v.byValue.has(m)) return v.byValue.get(m);
    const label = `[${kind}_${(v.n[kind] = (v.n[kind] ?? 0) + 1)}]`;
    v.byValue.set(m, label); v.byLabel.set(label, m); return label;
  });
  const found = scanFiles([{path: 'prompt.txt', text: out}]).findings.filter(f => REFUSE.has(f.kind));
  if (found.length) throw fail(`Privacy mode: ${where} looks like it holds a private key or recovery phrase, so nothing was sent. Never send a key to a model or a tool.`);
  return out;
}
/// Put the real values back, in the answer handed to the caller only.
export function restore(text, v) {
  if (!v?.byLabel.size || typeof text !== 'string') return text;
  return text.replace(/\[(?:API_KEY|EMAIL|PHONE)_\d+\]/g, l => v.byLabel.get(l) ?? l);
}
export const redactedCount = v => v ? v.byLabel.size : 0;

/// Every string inside a tool's arguments, redacted (objects and arrays walked; keys left as they are).
export function redactArgs(args, v) {
  const walk = x => typeof x === 'string' ? redact(x, v, 'the tool\'s arguments') : Array.isArray(x) ? x.map(walk)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x;
  return walk(args);
}

/// The model a private call uses: the ":tee" listing of the asked model when Orbio has one, else PRIVATE_MODEL.
/// has(id) -> true when Orbio lists that model (a price-list read; it throws or returns false otherwise).
export async function privateModel(asked, has) {
  if (/:tee$/.test(asked) && await has(asked).catch(() => false)) return {asked, used: asked, swapped: false};
  const tee = asked + ':tee';
  if (!/:tee$/.test(asked) && await has(tee).catch(() => false)) return {asked, used: tee, swapped: true};
  return {asked, used: PRIVATE_MODEL, swapped: asked !== PRIVATE_MODEL};
}

export const privacyMessage = ({cat, on, holder, fingerprint, at}) => ['New Jazz City: privacy mode for my JazzCat', `Cat: #${cat}`,
  on ? 'Privacy mode: ON. My Cat thinks only on models Orbio lists as running in sealed hardware; keys and recovery phrases are refused, and emails, phone numbers and API keys are replaced before anything leaves the City.'
    : 'Privacy mode: OFF. My Cat uses any model I or the City choose.',
  'It stays as I set it if the Cat changes hands, until its next holder changes it.', `Control fingerprint: ${low(fingerprint)}`, `Holder: ${low(holder)}`, `At: ${at}`].join('\n');

/// Whether a Cat is in privacy mode. A read that fails throws: a private Cat never falls back to open.
export async function privacyOf(db, cat) {
  if (!db?.prepare) throw fail('The City could not read this Cat\'s privacy setting, so nothing was sent. Try again in a moment.', 503);
  await db.prepare(PRIVACY_SQL).run();
  const r = await db.prepare('SELECT on_, at FROM njc_cat_privacy WHERE cat=?').bind(Number(cat)).first();
  return {on: !!Number(r?.on_ ?? 0), since: r ? new Date(Number(r.at) * 1000).toISOString() : null};
}

/// The text the holder signs. ctl = {holder, fingerprint} of the Cat now.
export function privacyText(cat, on, {ctl, now}) {
  return {schema: 'njc-cat-privacy/v1', cat: Number(cat), on: !!on, sign: privacyMessage({cat, on: !!on, holder: ctl.holder, fingerprint: ctl.fingerprint, at: now}), at: now,
    how: `The Cat's holder (${low(ctl.holder)}) personal_signs this exact text, then POSTs {on, at, signature} to /cat/${cat}/orbio/privacy within 15 minutes.`};
}

/// Set the switch: only the Cat's current holder, only with a signature newer than the last one.
export async function setPrivacy(db, cat, {on, at, signature} = {}, {ctl, signedBy, now}) {
  const t = Number(at), want = on === true || on === 'true' || on === 1 || on === '1';
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > SIGN_WINDOW_S) throw fail('at must be the time in the privacy text you signed, within the last 15 minutes.', 401);
  if (typeof signature !== 'string' || !await signedBy(ctl.holder, privacyMessage({cat, on: want, holder: ctl.holder, fingerprint: ctl.fingerprint, at: t}), signature))
    throw fail(`That signature is not the Cat's current holder (${low(ctl.holder)}) signing the privacy text from GET /cat/${cat}/orbio/privacy.`, 401);
  await db.prepare(PRIVACY_SQL).run();
  const r = await db.prepare(`INSERT INTO njc_cat_privacy(cat, on_, holder, fingerprint, at) VALUES (?,?,?,?,?)
    ON CONFLICT(cat) DO UPDATE SET on_=excluded.on_, holder=excluded.holder, fingerprint=excluded.fingerprint, at=excluded.at WHERE njc_cat_privacy.at < excluded.at`)
    .bind(Number(cat), want ? 1 : 0, low(ctl.holder), low(ctl.fingerprint), t).run();
  if (!r?.meta?.changes) throw fail('A privacy setting signed at the same time or later is already in place; sign a fresh text.', 409);
  return {schema: 'njc-cat-privacy/v1', cat: Number(cat), on: want, set: true, ...privacyTerms(want)};
}

export const privacyTerms = on => ({terms: on
  ? 'Privacy mode is on: the Cat thinks only on models Orbio lists as running in sealed hardware (TEE). Keys and recovery phrases are refused; emails, phone numbers and API keys are replaced before anything leaves the City and put back only in the answer you get. Orbio publishes no hardware report for these listings and its router reads what is left after redaction, so this is not encryption to the chip. Tools (web search, X reads, images) are redacted the same way but run with third parties.'
  : 'Privacy mode is off: the Cat uses any model. The Cat\'s record never shows what it said either way, only what it did and what it cost.'});
