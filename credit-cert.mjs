// Certified credit file: New Jazz City (agent #26221) signs the canonical hash of an agent's or Cat's credit file
// (site-v2 /api/public/credit, schema njc-credit-file/v2) with EIP-712, so a lender, desk or another chain can check
// that the file it holds is the one the City issued, and when. The signature covers the hash, the time and the subject,
// never a lending decision. The key is the worker's CERT_KEY secret; it signs certificates only and holds no funds.
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha2';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';

export const CERT_PRICE_MICRO = 250000; // 0.25 USD (KB 11-23)
export const CREDIT_SOURCE = 'https://newjazzcity.pages.dev/api/public/credit';
export const CERT_DOMAIN = Object.freeze({name: 'New Jazz City Credit Certificate', version: '1', chainId: 4663});
export const CERT_TYPES = Object.freeze({CreditCertificate: [
  {name: 'fileHash', type: 'bytes32'}, {name: 'issuedAt', type: 'uint256'}, {name: 'subjectKind', type: 'string'}, {name: 'subject', type: 'uint256'}]});
const enc = new TextEncoder();
const hex = b => '0x' + bytesToHex(b);
const bytes = h => hexToBytes(h.replace(/^0x/, ''));
const word = n => BigInt(n).toString(16).padStart(64, '0');
const kec = s => keccak_256(typeof s === 'string' ? enc.encode(s) : s);

// Sorted keys at every depth, no whitespace: the bytes everyone hashes.
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
export const fileHash = file => hex(sha256(enc.encode(canonical(file))));

export function certDigest({fileHash: fh, issuedAt, subjectKind, subject}) {
  const domainType = kec('EIP712Domain(string name,string version,uint256 chainId)');
  const domain = kec(bytes(hex(domainType) + hex(kec(CERT_DOMAIN.name)).slice(2) + hex(kec(CERT_DOMAIN.version)).slice(2) + word(CERT_DOMAIN.chainId)));
  const type = kec('CreditCertificate(bytes32 fileHash,uint256 issuedAt,string subjectKind,uint256 subject)');
  const struct = kec(bytes(hex(type) + fh.slice(2).padStart(64, '0') + word(issuedAt) + hex(kec(subjectKind)).slice(2) + word(subject)));
  return keccak_256(bytes('0x1901' + hex(domain).slice(2) + hex(struct).slice(2)));
}
export const signerOf = key => hex(keccak_256(secp256k1.getPublicKey(bytes(key), false).slice(1)).slice(-20));
export function signCert(message, key) {
  const s = secp256k1.sign(certDigest(message), bytes(key), {lowS: true});
  return '0x' + s.r.toString(16).padStart(64, '0') + s.s.toString(16).padStart(64, '0') + (27 + s.recovery).toString(16);
}
export function recoverCert(message, signature) {
  const h = signature.replace(/^0x/, ''), v = parseInt(h.slice(128, 130), 16);
  const pub = secp256k1.Signature.fromCompact(h.slice(0, 128)).addRecoveryBit(v >= 27 ? v - 27 : v).recoverPublicKey(certDigest(message)).toRawBytes(false);
  return hex(keccak_256(pub.slice(1)).slice(-20));
}

// ?cat=n, ?wallet=0x… or ?agent=N (an ERC-8004 agent on Robinhood Chain, read through agentWallet). Returns the subject and
// the site query that serves its file.
export async function certSubject(q, {agentWallet} = {}) {
  const cat = q.get('cat'), wallet = q.get('wallet'), agent = q.get('agent');
  if ([cat, wallet, agent].filter(Boolean).length !== 1) throw Error('Pass one of ?cat=<n>, ?agent=<ERC-8004 id on Robinhood Chain> or ?wallet=0x….');
  if (cat) { if (!/^\d{1,4}$/.test(cat) || +cat < 1 || +cat > 5678) throw Error('cat must be 1–5678.'); return {kind: 'cat', id: BigInt(cat), query: 'cat=' + cat}; }
  if (wallet) { if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw Error('wallet must be a 0x address.'); return {kind: 'wallet', id: BigInt(wallet), query: 'wallet=' + wallet.toLowerCase()}; }
  if (!/^\d{1,12}$/.test(agent)) throw Error('agent must be an ERC-8004 agent id.');
  const w = await agentWallet(agent);
  if (!/^0x[0-9a-fA-F]{40}$/.test(w || '') || /^0x0{40}$/.test(w)) throw Error(`Agent #${agent} has no wallet on Robinhood Chain.`);
  return {kind: 'agent', id: BigInt(agent), query: 'wallet=' + w.toLowerCase(), wallet: w.toLowerCase()};
}

export async function fetchCreditFile(subject, fetcher = fetch) {
  const r = await fetcher(`${CREDIT_SOURCE}?${subject.query}`, {headers: {accept: 'application/json', 'user-agent': 'newjazzcity-cert/1'}, signal: AbortSignal.timeout(45000)});
  const file = r.ok ? await r.json().catch(() => null) : null;
  if (!file || file.error || file.schema !== 'njc-credit-file/v2') throw Error('The credit file could not be read right now; nothing was charged.');
  return file;
}

export function certify({file, subject, key, issuer, now = Date.now()}) {
  const message = {fileHash: fileHash(file), issuedAt: Math.floor(now / 1000), subjectKind: subject.kind, subject: subject.id.toString()};
  const signature = signCert(message, key), signer = signerOf(key);
  return {schema: 'njc-credit-certificate/v1', id: hex(keccak_256(bytes(signature))).slice(2, 18), file, fileHash: message.fileHash,
    issuedAt: new Date(message.issuedAt * 1000).toISOString(), subject: {kind: subject.kind, id: message.subject, ...(subject.wallet ? {wallet: subject.wallet} : {})},
    issuer, signer, signature, typedData: {domain: CERT_DOMAIN, types: CERT_TYPES, primaryType: 'CreditCertificate', message},
    verify: 'fileHash = sha256 of the file with keys sorted at every depth and no whitespace; then EIP-712 verifyTypedData({address: signer, ...typedData, signature}).',
    scope: 'Certifies that New Jazz City issued this credit file at this time. Not a loan, a limit commitment or a rating by the issuer beyond what the file says.'};
}

export const CERTS_SQL = `CREATE TABLE IF NOT EXISTS njc_certificates (id TEXT PRIMARY KEY, subject_kind TEXT NOT NULL, subject TEXT NOT NULL,
  file_hash TEXT NOT NULL, issued_at INTEGER NOT NULL, signer TEXT NOT NULL, signature TEXT NOT NULL, file TEXT NOT NULL,
  network TEXT, pay_tx TEXT, payer TEXT, price_micro INTEGER NOT NULL)`;
export async function saveCert(db, c, payment, priceMicro = CERT_PRICE_MICRO) {
  await db.prepare(CERTS_SQL).run();
  await db.prepare('INSERT OR IGNORE INTO njc_certificates (id, subject_kind, subject, file_hash, issued_at, signer, signature, file, network, pay_tx, payer, price_micro) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(c.id, c.subject.kind, c.subject.id, c.fileHash, c.typedData.message.issuedAt, c.signer, c.signature, canonical(c.file), payment?.network || null, payment?.tx || null, payment?.payer || null, priceMicro).run();
}
// A voided certificate stays on record with its reason; it is left out of the list and answered as void (410).
// The first voids (2026-11-27): one QA payment that was over-issued as several certificates (QA D1, fixed in x402-claim.mjs).
export const VOID_SQL = 'CREATE TABLE IF NOT EXISTS njc_certificates_void (id TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL)';
export async function listCerts(db, limit = 200) {
  try { await db.prepare(VOID_SQL).run();
    const r = await db.prepare('SELECT id, subject_kind, subject, file_hash, issued_at, signer, signature, network, pay_tx, payer, price_micro FROM njc_certificates WHERE id NOT IN (SELECT id FROM njc_certificates_void) ORDER BY issued_at DESC LIMIT ?').bind(limit).all(); return r.results || []; }
  catch (e) { if (/no such table/i.test(e.message)) return []; throw e; }
}
export async function listVoided(db) {
  try { await db.prepare(VOID_SQL).run(); const r = await db.prepare('SELECT id, reason, at FROM njc_certificates_void ORDER BY at').all(); return (r.results || []).map(v => ({id: v.id, reason: v.reason, voidedAt: new Date(v.at * 1000).toISOString()})); }
  catch (e) { if (/no such table/i.test(e.message)) return []; throw e; }
}
export async function getCert(db, id) {
  try { const row = await db.prepare('SELECT * FROM njc_certificates WHERE id=?').bind(id).first(); if (!row) return null;
    const v = await db.prepare('SELECT reason, at FROM njc_certificates_void WHERE id=?').bind(id).first().catch(() => null);
    return v ? {...row, void: {reason: v.reason, voidedAt: new Date(v.at * 1000).toISOString()}} : row; }
  catch (e) { if (/no such table/i.test(e.message)) return null; throw e; }
}
