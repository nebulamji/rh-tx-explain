import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {NOMAD, nomadRows} from '../outside-work.mjs';

// The City's own entry (one entry per Nomad account, terms pinned by laptop's approval) is pinned to the source's strong
// ETag when Nomad sends one. Nomad sends none today (read 11-30: no-store, no ETag, no Last-Modified), so the pin is then
// the approved terms hash, "terms-<hash>", and the guard is this fresh read and hash match right before signing.
// Whether If-Match goes out depends on the response actually carrying an ETag, never on the revision's shape.
// Without an ETag nothing at Nomad enforces the terms on the POST (the entry signature binds only the listing and time),
// so the re-read narrows the race but cannot close it. That fallback is therefore off unless the approval for this
// listing accepts it explicitly (allowUnversioned: laptop's 11-30 GO, "pin by terms hash + re-read before signing").
// An entry costs nothing and moves no funds; every later step (work, hand-in, award) re-checks the terms on its own.
// A weak or unsupported ETag is refused, never treated as absent.
// (The per-Cat consent path in outside-work.mjs keeps requiring a real ETag: its holder consent was given for If-Match.)
export const termsRevision = termsHash => /^[a-f0-9]{64}$/.test(termsHash || '') ? `"terms-${termsHash}"` : null;

const slug = /^[a-z0-9-]{1,100}$/;
const address = /^0x[0-9a-f]{40}$/i;
const strongRevision = /^"[\x21\x23-\x7e]{1,200}"$/;

async function readSealedKey(keyFile) {
  const file = await open(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // a FIFO never blocks the read
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || (metadata.mode & 0o077) !== 0 || metadata.size > 128) throw Error('Invalid sealed wallet file.');
    return (await file.readFile('utf8')).trim();
  } finally {
    await file.close();
  }
}

// The caller supplies a locally approved terms pin and the registered wallet. This returns a packet to the
// private operator transport only. It never sends it or writes it to disk.
export async function prepareNomadNodeEntry({listing, termsHash, revision, registeredWallet, keyFile, allowUnversioned = false},
  {fetcher = fetch, getKey = readSealedKey, clock = Date.now} = {}) {
  if (!slug.test(listing || '') || !/^[a-f0-9]{64}$/.test(termsHash || '') || !strongRevision.test(revision || '') ||
      !address.test(registeredWallet || '') || !keyFile) throw Error('Missing approved terms or registered wallet.');
  const url = NOMAD + '/api/bounties/' + listing;
  const latest = await fetcher(url, {redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000)});
  const etag = latest.headers.get('etag'), sentEtag = etag !== null;
  if (!latest.ok || (sentEtag ? !strongRevision.test(etag) || etag !== revision
    : allowUnversioned !== true || termsRevision(termsHash) !== revision)) throw Error('The bounty revision could not be verified.');
  const body = await latest.json();
  const [row] = await nomadRows(async () => Response.json({bounties: [body?.bounty]}), clock());
  if (row?.termsHash !== termsHash || row.url !== NOMAD + '/bounties/' + listing) throw Error('The approved terms changed.');

  const key = await getKey(keyFile);
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(key)) throw Error('Invalid sealed wallet format.');
  const bytes = Buffer.from(key.replace(/^0x/i, ''), 'hex');
  try {
    const wallet = '0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(bytes, false).slice(1))).subarray(-20).toString('hex');
    if (wallet !== registeredWallet.toLowerCase()) throw Error('The sealed wallet does not match the registered entrant.');
    const at = clock();
    if (!(Date.parse(row.closes) > at)) throw Error('The bounty closed before signing.'); // the key read can outlast the open window
    const message = Buffer.from(`Nomad bounty ${listing}: enter at ${at}`);
    const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${message.length}`), message]));
    const signature = secp256k1.sign(digest, bytes, {lowS: true});
    return {
      url: url + '/enter', method: 'POST', headers: {...(sentEtag ? {'if-match': revision} : {}), 'content-type': 'application/json'},
      body: {wallet, at, signature: '0x' + signature.toCompactHex() + (27 + signature.recovery).toString(16)},
    };
  } finally {
    bytes.fill(0);
  }
}
