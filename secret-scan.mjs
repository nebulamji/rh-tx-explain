// Secret scan for Data Net mirrors (index, S10): finds keys and recovery phrases in a repo's files before the City serves them.
// A hit blocks the net. It reports path, line and kind, never the value. Built for data repos, so it does NOT block on a bare
// 64-hex string (on-chain data is full of tx hashes and topics with the same shape): a 64-hex value counts as a key only next
// to a key label or inside an env/key file. Everything else below is a key form that data never contains by accident:
//   seed phrase      12+ consecutive BIP39 English words (any case, any separators)
//   evm-key          64 hex (0x or not) labelled private/secret/key/sk/mnemonic…, or in .env / *.key / *.pem / secrets files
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
const KEY_FILE = /(^|\/)(\.env(\.[\w.-]+)?|[^/]*\.(key|pem|p12|pfx|keystore|secret|secrets)|[^/]*(secret|private|keystore|wallet)[^/]*\.(json|txt|ya?ml|toml))$/i;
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
  const lines = String(text).normalize('NFKC').replace(/\p{Cf}/gu, '').split(/\r?\n/);
  // seed phrases can wrap across lines: count runs over the whole text, then report the line where the run reaches 12
  let run = 0, runStart = 0;
  lines.forEach((ln, i) => {
    for (const w of ln.toLowerCase().match(/[a-z]+/g) || []) {
      if (WORDS.has(w)) { if (run === 0) runStart = i + 1; run++; if (run === 12) add(runStart, 'seed-phrase', '12 or more recovery-phrase words in a row'); }
      else run = 0;
    }
    if (HEX64.test(ln) && (keyFile || KEY_LABEL.test(ln))) add(i + 1, 'evm-key', 'a 64-hex value labelled as a key');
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
  for (const m of flat.match(JSON64) || []) {
    const nums = m.slice(1, -1).split(',').map(x => Number(x.trim()));
    if (nums.length === 64 && nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && isSolanaKeypair(Uint8Array.from(nums)))
      add(flat.slice(0, flat.indexOf(m)).split('\n').length, 'solana-key', 'a Solana keypair array');
  }
  if (/"(crypto|Crypto)"\s*:/.test(flat) && /"ciphertext"\s*:/.test(flat) && /"kdf"\s*:/.test(flat)) add(1, 'keystore', 'an encrypted keystore file');
  return out;
}

// Every file: [{path, text}] → {findings, blocked}.
export function scanFiles(files) {
  const findings = files.flatMap(f => scanFile(f.path, f.text));
  return {findings, blocked: findings.length > 0};
}
