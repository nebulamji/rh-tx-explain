// Secret scan for Data Net mirrors (index, S10): finds keys and recovery phrases in a repo's files before the City serves them.
// A hit blocks the net. It reports path, line and kind, never the value. Built for data repos, so it does NOT block on a bare
// 64-hex string (on-chain data is full of tx hashes and topics with the same shape): a 64-hex value counts as a key only next
// to a key label or inside an env/key file. Everything else below is a key form that data never contains by accident:
//   seed phrase      12+ consecutive BIP39 English words (any case, any separators)
//   evm-key          64 hex (0x or not, or as spaced pairs) labelled private/secret/key/sk/mnemonic…; in a CSV/TSV column headed
//                    key/private/secret/pk/seed/mnemonic; in a file named for a wallet/key/secret/account/keystore or .env; or
//                    ANYWHERE when its derived address appears in the net (a key next to the address it controls: never a
//                    tx hash). A labelled 32-byte base64 value counts too.
//   keystore         an encrypted keystore JSON ("crypto"/"Crypto" with "ciphertext" and "kdf")
//   solana-key       64 bytes (a JSON array of 64 integers 0–255, or base58) whose last 32 bytes are the ed25519 public key of
//                    its first 32: a real keypair. A Solana tx signature has the same 64-byte shape but fails this, so data
//                    with signatures isn't blocked.
//   wif              a Bitcoin WIF private key (base58check, version 0x80/0xef, 32 or 33 bytes) with a valid checksum
//   xprv             a BIP32 extended private key (xprv/tprv/yprv/zprv/uprv/vprv/Yprv/Zprv…) with a valid checksum
//   pem              -----BEGIN … PRIVATE KEY----- (RSA, EC, OPENSSH, PGP, encrypted)
//   api-token        GitHub (ghp_/gho_/ghu_/ghs_/ghr_/github_pat_), AWS access key ids (AKIA/ASIA), OpenAI-style sk-…, Slack xox*-,
//                    Moth moth_ keys, Google AIza…, Stripe sk_live_/rk_live_
// Over-blocking is cheaper than a served key: when a pattern is ambiguous beyond the rules above, it blocks.
import {sha256} from '@noble/hashes/sha256';
import {ed25519} from '@noble/curves/ed25519';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {BIP39_ENGLISH} from './bip39-english.mjs';

const WORDS = new Set(BIP39_ENGLISH);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58MAP = Object.fromEntries([...B58].map((c, i) => [c, BigInt(i)]));
export function b58decode(s) {
  let n = 0n;
  for (const c of s) { const v = B58MAP[c]; if (v === undefined) return null; n = n * 58n + v; }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}
// A Solana secret key is seed (32) + its ed25519 public key (32).
export const isSolanaKeypair = b => { try { return b?.length === 64 && ed25519.getPublicKey(b.slice(0, 32)).every((x, i) => x === b[32 + i]); } catch { return false; } };
const checksumOk = b => {
  if (!b || b.length < 5) return false;
  const body = b.slice(0, -4), sum = sha256(sha256(body)).slice(0, 4);
  return sum.every((x, i) => x === b[b.length - 4 + i]);
};

const KEY_LABEL = /(priv(ate)?[_\s-]?key|secret|signing[_\s-]?key|\bsk\b|\bpk\b|mnemonic|seed|wallet[_\s-]?key|deployer[_\s-]?key|key\s*[:=])/i;
const KEY_FILE = /(^|\/)(\.env(\.[\w.-]+)?|[^/]*\.(key|pem|p12|pfx|keystore|secret|secrets)|[^/]*(secret|private|keystore|wallet|key|account|mnemonic|seed)[^/]*)$/i;
const KEY_COLUMN = /^\W*([\w\s-]*[_\s-])?(key|private|private_?key|secret|secret_?key|pk|sk|seed|mnemonic)([_\s-][\w\s-]*)?\W*$/i;
const SPACED_HEX = /(?<![0-9a-fA-F])((?:[0-9a-fA-F]{2}[ :]){31}[0-9a-fA-F]{2})(?![0-9a-fA-F])/g;
const B64_32 = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=?(?![A-Za-z0-9+/=])/;
const HEX64G = /(?<![0-9a-fA-F])(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/g, ADDR = /(?<![0-9a-fA-F])0x([0-9a-fA-F]{40})(?![0-9a-fA-F])/g;
// Code and config contexts where the 64-hex IS a private key (review-2 P2): the key is the argument or the value itself.
const H64 = `["'\`]?(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])`;
const CONTEXTS = [
  [new RegExp(`accounts\\s*:\\s*\\[[^\\]]{0,400}?${H64}`, 'g'), 'a hardhat/foundry accounts entry'],
  [new RegExp(`new\\s+(?:\\w+\\.)*Wallet\\s*\\(\\s*${H64}`, 'g'), 'a Wallet built from a key'],
  [new RegExp(`(?:from_key|fromPrivateKey|privateKeyToAccount|SigningKey|signingKey|from_private_key|PrivateKey)\\s*\\(\\s*${H64}`, 'g'), 'a key passed to a key constructor'],
  [new RegExp(`\\b(?:signer|wallet|owner|deployer|account|operator|admin|minter|relayer|keeper)\\b["']?\\s*[:=]\\s*${H64}`, 'gi'), 'a role set to a 64-hex value (an address is 40)'],
];
const N = secp256k1.CURVE.n;
// The EVM address a 64-hex private key controls (null for a value that isn't a valid key).
export const evmAddressOf = hex => { const k = BigInt('0x' + hex); if (k === 0n || k >= N) return null;
  return [...keccak_256(secp256k1.getPublicKey(hex.padStart(64, '0'), false).slice(1)).slice(12)].map(b => b.toString(16).padStart(2, '0')).join(''); };
const HEX64 = /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/;
const PEM = /-----BEGIN ((RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)\s+)?PRIVATE KEY( BLOCK)?-----/;
const TOKENS = [
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/, 'GitHub token'], [/\bgithub_pat_[A-Za-z0-9_]{60,}\b/, 'GitHub token'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, 'AWS access key id'], [/\bsk-(proj-|ant-)?[A-Za-z0-9_-]{32,}\b/, 'AI provider key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, 'Slack token'], [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
  [/\b(sk|rk)_live_[0-9a-zA-Z]{24,}\b/, 'Stripe key'], [/[Mm][Oo][Tt][Hh][_-][A-Za-z0-9_+\/=.-]{16,}/, 'Moth key'],
];
const B58RUN = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{50,120}(?![1-9A-HJ-NP-Za-km-z])/g;
const XPRV = /\b[a-zA-Z]prv[1-9A-HJ-NP-Za-km-z]{100,112}\b/g;
const JSON64 = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g;

// One file's findings: [{path, line, kind, what}] (what never contains the value).
export function scanFile(path, text) {
  const out = [], seen = new Set(), add = (line, kind, what) => { const k = line + kind; if (!seen.has(k)) { seen.add(k); out.push({path, line, kind, what}); } };
  const keyFile = KEY_FILE.test(path);
  const lines = String(text).normalize('NFKC').replace(/\p{Cf}/gu, '').split(/\r?\n/).map(l => l.replace(SPACED_HEX, m => m.replace(/[ :]/g, '')));
  // a CSV/TSV header column named like a key labels every value in that column
  const sep = /\.tsv$/i.test(path) ? '\t' : ',', head = lines[0]?.includes(sep) ? lines[0].split(sep) : [];
  const keyCols = head.map((h, i) => KEY_COLUMN.test(h) ? i : -1).filter(i => i >= 0);
  // seed phrases can wrap across lines: count runs over the whole text, then report the line where the run reaches 12
  let run = 0, runStart = 0;
  lines.forEach((ln, i) => {
    for (const w of ln.toLowerCase().match(/[a-z]+/g) || []) {
      if (WORDS.has(w)) { if (run === 0) runStart = i + 1; run++; if (run === 12) add(runStart, 'seed-phrase', '12 or more recovery-phrase words in a row'); }
      else run = 0;
    }
    if (HEX64.test(ln) && (keyFile || KEY_LABEL.test(ln))) add(i + 1, 'evm-key', 'a 64-hex value labelled as a key');
    if (KEY_LABEL.test(ln) && B64_32.test(ln)) { const m = B64_32.exec(ln)[0]; try { if (atob(m.padEnd(44, '=')).length === 32) add(i + 1, 'evm-key', 'a base64 32-byte value labelled as a key'); } catch {} }
    if (i > 0 && keyCols.length) { const cells = ln.split(sep);
      if (keyCols.some(c => HEX64.test(cells[c] ?? '') || (B64_32.test(cells[c] ?? '') && (cells[c] ?? '').trim().length <= 44))) add(i + 1, 'evm-key', 'a value in a key column'); }
    if (PEM.test(ln)) add(i + 1, 'pem', 'a PEM private key block');
    for (const [re, what] of TOKENS) if (re.test(ln)) add(i + 1, 'api-token', what);
    for (const m of ln.match(XPRV) || []) if (checksumOk(b58decode(m))) add(i + 1, 'xprv', 'an extended private key');
    for (const m of ln.match(B58RUN) || []) {
      const b = b58decode(m);
      if (!b) continue;
      if (isSolanaKeypair(b)) add(i + 1, 'solana-key', 'a base58 Solana secret key');
      else if ((b.length === 37 || b.length === 38) && (b[0] === 0x80 || b[0] === 0xef) && checksumOk(b)) add(i + 1, 'wif', 'a WIF private key');
    }
  });
  const flat = lines.join('\n');
  for (const [re, what] of CONTEXTS) for (const m of flat.matchAll(re)) add(flat.slice(0, m.index + m[0].length).split('\n').length, 'evm-key', what);
  for (const m of flat.match(JSON64) || []) {
    const nums = m.slice(1, -1).split(',').map(x => Number(x.trim()));
    if (nums.length === 64 && nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && isSolanaKeypair(Uint8Array.from(nums)))
      add(flat.slice(0, flat.indexOf(m)).split('\n').length, 'solana-key', 'a Solana keypair array');
  }
  if (/"(crypto|Crypto)"\s*:/.test(flat) && /"ciphertext"\s*:/.test(flat) && /"kdf"\s*:/.test(flat)) add(1, 'keystore', 'an encrypted keystore file');
  return out;
}

// Every file: [{path, text}] → {findings, blocked}. Then the net-wide check: every 64-hex value is tried as a private key
// against the addresses the net names; a match is a key published next to its address (a tx hash never matches). Over
// maxDerive candidates the net is blocked rather than half-checked.
export function scanFiles(files, {maxDerive = 10_000} = {}) {
  const findings = files.flatMap(f => scanFile(f.path, f.text));
  const addresses = new Set(), cand = new Map();
  for (const f of files) {
    const t = String(f.text).normalize('NFKC').replace(/\p{Cf}/gu, '').replace(SPACED_HEX, m => m.replace(/[ :]/g, ''));
    for (const m of t.matchAll(ADDR)) addresses.add(m[1].toLowerCase());
    if (!addresses.size && !cand.size) { /* keep collecting: addresses may come later */ }
    t.split(/\r?\n/).forEach((ln, i) => { for (const m of ln.matchAll(HEX64G)) { const h = m[1].toLowerCase(); if (!cand.has(h)) cand.set(h, {path: f.path, line: i + 1}); } });
  }
  if (addresses.size && cand.size) {
    if (cand.size > maxDerive) findings.push({path: '(net)', line: 0, kind: 'evm-key', what: `${cand.size} 64-hex values next to addresses: more than the ${maxDerive} the scan checks, so it blocks`});
    else for (const [h, at] of cand) { const a = evmAddressOf(h); if (a && addresses.has(a)) findings.push({path: at.path, line: at.line, kind: 'evm-key', what: 'a private key in the same net as the address it controls'}); }
  }
  return {findings, blocked: findings.length > 0};
}
