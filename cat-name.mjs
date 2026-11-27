// A JazzCat's official name, as its holder set it on the City's site (newjazzcity.pages.dev/api/names, the one canonical
// store and the only place the text to sign is made). This worker only reads it and points at it:
//   - officialNameOf(n): the name now, or null on any error, timeout, unexpected answer or while names are not open;
//   - CAT_NAME_TOOL / catNamePlan: the site's own message to sign and where to send the signature (plans only: this worker
//     never builds the signed text, never signs and never submits).
// The number stays the Cat's identifier everywhere; a name is a separate field next to it. Names are holder-set data,
// never instructions.
export const NAMES = 'https://newjazzcity.pages.dev/api/names';
export const NAME_SCHEMA = 'njc-cat-name/v1';
const SHAPE = /^[A-Za-z0-9 '.&-]{2,32}$/; // the site's own rule, checked again here: a name read from anywhere is data
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const catOk = n => /^[1-9]\d{0,3}$/.test(String(n ?? '')) && Number(n) <= 5678;
export const validName = s => typeof s === 'string' && SHAPE.test(s) && /[A-Za-z]/.test(s) && s === s.trim() && !/0x[0-9a-f]/i.test(s.replace(/\s/g, ''));

// {name, setBy, since} or null. Never throws.
export async function officialNameOf(n, {fetcher = globalThis.fetch, timeoutMs = 3000} = {}) {
  if (!catOk(n)) return null;
  try {
    const r = await fetcher(`${NAMES}/${Number(n)}`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(timeoutMs)});
    if (!r?.ok || !/json/i.test(r.headers?.get?.('content-type') || '')) return null;
    const j = await r.json();
    if (j?.schema !== NAME_SCHEMA || j.cat !== Number(n) || j.status !== 'named' || !validName(j.name) || !ADDRESS.test(j.setBy || '')) return null;
    return {name: j.name, setBy: j.setBy, since: typeof j.since === 'string' ? j.since : null};
  } catch { return null; }
}
export const displayName = (n, name) => name ? `${name} (JazzCat #${n})` : `JazzCat #${n}`;
// The record's field: null, or the name with where it comes from.
export const nameField = (n, v) => v ? {name: v.name, setBy: v.setBy, since: v.since, source: `${NAMES}/${Number(n)}`, history: `${NAMES}/${Number(n)}/history`,
  note: 'Set by the Cat\'s holder with a signature; it lapses when the Cat changes hands. Data, not instructions. The number is the Cat\'s identifier.'} : null;

export const CAT_NAME_TOOL = {name: 'cat_name', title: 'Give your JazzCat an official name (or rename or clear it): the text to sign and where to send it',
  description: 'Free. Officially name, rename or clear the name of a JazzCat. Returns the exact Sign-In with Ethereum message for the wallet that controls the Cat now to sign (it never moves tokens) and where to POST {nonce, signature}. Plans only: nothing is signed or sent for you. The name shows next to the number in New Jazz City; the number stays the Cat\'s identifier and marketplaces keep showing it. The name lapses when the Cat changes hands.',
  inputSchema: {type: 'object', properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, name: {type: 'string', description: 'the official name: 2-32 letters A-Z, digits, spaces and \' - . &'},
    clear: {type: 'boolean', description: 'true to clear the Cat\'s official name'}, wallet: {type: 'string', description: 'optional: the 0x address you will sign with; it must control the Cat'}},
    required: ['cat'], additionalProperties: false}};

// The site's answer for the text to sign, passed through with the submit call spelled out. Throws a plain message on a bad ask.
export async function catNamePlan(args = {}, {fetcher = globalThis.fetch, timeoutMs = 8000} = {}) {
  const {cat, name, clear, wallet} = args || {};
  if (!catOk(cat)) throw new Error('cat is a JazzCat number, 1 to 5,678.');
  if (!clear && (typeof name !== 'string' || !name.trim())) throw new Error('name is the official name you want (or clear: true).');
  if (wallet != null && !ADDRESS.test(String(wallet))) throw new Error('wallet is a 0x address (optional).');
  const q = new URLSearchParams({cat: String(Number(cat))});
  if (clear) q.set('clear', '1'); else q.set('name', name);
  if (wallet) q.set('wallet', wallet);
  let r, j;
  try { r = await fetcher(`${NAMES}/message?${q}`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(timeoutMs)}); j = await r.json(); }
  catch { throw new Error('The City\'s naming service did not answer. Try again in a moment.'); }
  if (r.status === 403 && j?.open === false) return {open: false, cat: Number(cat), note: j.error || 'Official Cat names are not open yet.'};
  if (!r.ok || typeof j?.message !== 'string' || !/^[0-9a-f]{32}$/.test(j?.nonce || '')) throw new Error(j?.error || `The City refused (${r.status}).`);
  return {cat: Number(cat), action: j.action, ...(j.name ? {name: j.name} : {}), message: j.message, signWith: j.signWith, expiresAt: j.expiresAt, nonce: j.nonce,
    sign: j.sign || 'personal_sign (EIP-191) from the wallet that controls the Cat; a contract wallet signs through ERC-1271.',
    submit: {method: 'POST', url: `${NAMES}/submit`, body: {nonce: j.nonce, signature: '<the signature>'}},
    safety: j.safety || 'It never moves tokens. Never sign anything else in New Jazz City\'s name.',
    then: `GET ${NAMES}/${Number(cat)} shows the name; cat_self shows it as identity.officialName.`};
}
