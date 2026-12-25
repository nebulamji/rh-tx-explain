// The texts a JazzCat's holder signs for its Orbio connection, as Sign-In with Ethereum messages (EIP-4361) from
// jazz.bot, where holders use the app (review-2 + shell P2 12-09: a wallet flags a sign-in that names another site than the page
// asking it; until 12-09 these named newjazzcity.pages.dev) (security audit 11-27, laptop: option c). The brief promises only three kinds of signature: a SIWE
// that says "This signature cannot move funds", a plain New Jazz City text that names exactly what it allows and never
// moves tokens, and a transaction the person sees in full. These are the second kind, in SIWE form:
//   - the statement says in one line exactly what the signature allows, and that it never moves tokens;
//   - the fields it binds (the Cat, its control fingerprint, a post or arguments digest, a schedule) are Resources;
//   - Issued At is the call's `at`, and Expiration Time the end of the window the City accepts it in;
//   - the nonce comes from the fields, so the City rebuilds the exact message to check a signature, as before.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha2';

export const SIWE_DOMAIN = 'jazz.bot', SIWE_URI = 'https://jazz.bot', SIWE_CHAIN = 4663;
const enc = new TextEncoder(), hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const iso = s => new Date(Number(s) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
// EIP-4361's statement: reserved and unreserved URI characters and spaces only, one line.
const STATEMENT = /^[A-Za-z0-9 \-._~:/?#[\]@!$&'()*+,;=]+$/;
const RESOURCE = /^urn:njc:[a-z]+:[A-Za-z0-9._:-]+$/;

/** An address with its EIP-55 checksum, as EIP-4361 requires. */
export function checksum(address) {
  const a = String(address).toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(a)) throw new Error(`Not an address: ${address}`);
  const h = hex(keccak_256(enc.encode(a)));
  return '0x' + [...a].map((c, i) => parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c).join('');
}

/** One SIWE message. at is unix seconds; ttl the seconds it stays good for. */
export function siweText({address, statement, at, ttl, resources = []}) {
  if (typeof statement !== 'string' || !STATEMENT.test(statement)) throw new Error('A SIWE statement takes only URI characters on one line: ' + statement);
  if (!Number.isSafeInteger(Number(at)) || !(ttl > 0)) throw new Error('at and ttl are whole seconds.');
  for (const r of resources) if (!RESOURCE.test(r)) throw new Error('Not a resource: ' + r);
  const nonce = hex(sha256(enc.encode([statement, String(address).toLowerCase(), Number(at), ...resources].join('\n')))).slice(0, 16);
  return [`${SIWE_DOMAIN} wants you to sign in with your Ethereum account:`, checksum(address), '', statement, '',
    `URI: ${SIWE_URI}`, 'Version: 1', `Chain ID: ${SIWE_CHAIN}`, `Nonce: ${nonce}`, `Issued At: ${iso(at)}`, `Expiration Time: ${iso(Number(at) + ttl)}`,
    ...(resources.length ? ['Resources:', ...resources.map(r => `- ${r}`)] : [])].join('\n');
}
// Every statement ends the same way.
export const NEVER = ' It never moves tokens.';
