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

const KEY_LABEL = /(priv(ate)?[_\s-]?key|secret|signing[_\s-]?key|\bsk\b|\bpk\b|mnemonic|seed[_\s-]?phrase|recovery[_\s-]?phrase|wallet[_\s-]?key|deployer[_\s-]?key|\bkey\s*[:=])/i;
// A key-ish file: .env files, key/cert extensions, or a basename with a whole key-ish word (keys.txt, wallet-2.json,
// my_mnemonic.md) — word-bounded, so keynote.md, monkey.txt, accounts.csv and seed-round.md are data (review-2 P2-1).
const KEY_FILE = /(^|\/)(\.env(\.[\w.-]+)?|[^/]*\.(key|pem|p12|pfx|keystore|secret|secrets)|(?:[^/]*[._-])?(keys?|wallets?|mnemonics?|seed[_-]?phrases?|secrets?|private[_-]?keys?|privkeys?|keystores?)\d*(?:[._-][^/]*)?)$/i;
// "seed" and "private" alone name a key file only as the whole stem (seed.txt, my-seed.md, private_backup.txt, seed2.json),
// so seed-round.md stays data.
const SEED_VALUE = /\bseed(?:[_\s-]?(?:hex|key|bytes|value))?["'`]?\s*[:=]?\s*["'`]?(?:0x)?(?!0{24})[0-9a-fA-F]{64}(?![0-9a-fA-F])/i;
const ROLE_VALUE = /\b(?:wallet(?:[_\s-]?seed)?|owner|account|operator|admin|minter|relayer|keeper)["'`]?\s*[:=]\s*["'`]?(?:0x)?(?!0{24})[0-9a-fA-F]{64}(?![0-9a-fA-F])/i;
const STEM_KEY = /(^|\/)(my[_-])?(seeds?|private)\d*([_-](backup|bak|old|copy|\d+))*(\.[\w-]+)+$/i;
// Exact key-column headers only: not "key" (storage dumps: slot,key,value) or "*_key" (pool_key).
const KEY_COLUMN = /^\W*(private[_\s-]?key|privkey|secret|secret[_\s-]?key|pk|sk|mnemonic|seed|seed[_\s-]?phrase)\W*$/i;
// A header with a key-ish word part (key, private, secret, signing key, wallet_key, key_hex, api_key) is a key column unless
// it also names a data qualifier (pool_key, public_key, storage key, primary key, sort key); a header row with a slot column
// is a storage dump, where a bare "key" is a storage key.
const KEY_PART = new Set(['key', 'keys', 'private', 'priv', 'privkey', 'secret', 'secrets', 'mnemonic', 'seed']);
const DATA_PART = new Set(['pool', 'pools', 'public', 'pub', 'pubkey', 'storage', 'slot', 'map', 'mapping', 'sort', 'primary', 'foreign', 'index', 'cache', 'lookup', 'hash', 'id', 'partition', 'row']);
const SPACED_HEX = /(?<![0-9a-fA-F])((?:[0-9a-fA-F]{2}[ :]){31}[0-9a-fA-F]{2})(?![0-9a-fA-F])/g;
const B64_32 = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=?(?![A-Za-z0-9+/=])/;
const HEX64G = /(?<![0-9a-fA-F])(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/g, ADDR = /(?<![0-9a-fA-F])0x([0-9a-fA-F]{40})(?![0-9a-fA-F])/g;
// Code and config contexts where the 64-hex IS a private key (review-2 P2): the key is the argument or the value itself.
const H64 = `["'\`]?(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])`;
const CONTEXTS = [
  [new RegExp(`accounts\\s*:\\s*\\[[^\\]]{0,400}?${H64}`, 'g'), 'a hardhat/foundry accounts entry'],
  [new RegExp(`new\\s+(?:\\w+\\.)*Wallet\\s*\\(\\s*${H64}`, 'g'), 'a Wallet built from a key'],
  [new RegExp(`(?:from_key|fromPrivateKey|privateKeyToAccount|SigningKey|signingKey|from_private_key|PrivateKey)\\s*\\(\\s*${H64}`, 'g'), 'a key passed to a key constructor'],
  // key-holding roles only (signer, deployer): owner/operator/account are address roles that event data carries as topics
  [new RegExp(`\\b(?:signer|deployer|signer_?key|deployer_?key)\\b["']?\\s*[:=]\\s*["'\`]?(?:0x)?(?!0{24})[0-9a-fA-F]{64}(?![0-9a-fA-F])`, 'gi'), 'a signer set to a 64-hex value (an address is 40)'],
];
// Code and config files (review-2 P2-2, structural, not a name list): a 64-hex literal used as a call argument, an assigned
// value, an array element, a command-line value or the receiver of .parse is a key, unless its own statement names a hash
// context (tx, hash, receipt, block, topic, slot, salt, root, digest, typehash, bytes32, id, …) as a whole identifier part.
// The statement is the text before the literal back to the last ; { } or the previous 64-hex value, at most WINDOW
// characters, so a hash word elsewhere on the line (blockNumber in an earlier call, a trailing comment) changes nothing.
// In shell scripts any non-hash 64-hex counts. A value whose first 24 hex digits are zero (a padded address or number) never counts.
const CODE_FILE = /\.(go|rs|sol|vy|py|js|ts|mjs|cjs|jsx|tsx|sh|bash|zsh|yaml|yml|toml|rb|java|kt|swift|c|cc|cpp|h|php|ex|exs)$/i;
const SHELL_FILE = /\.(sh|bash|zsh)$/i;
const HASH_WORDS = new Set(['tx', 'txs', 'txn', 'txid', 'txhash', 'hash', 'hashes', 'receipt', 'receipts', 'block', 'blocks', 'blockhash', 'topic', 'topics', 'slot',
  'slots', 'salt', 'root', 'roots', 'digest', 'typehash', 'bytes32', 'id', 'ids', 'commit', 'sha', 'sha256', 'keccak', 'keccak256', 'selector', 'event', 'events', 'nonce', 'checksum']);
const partsOf = ln => ln.split(/[^A-Za-z0-9]+/).flatMap(w => w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ')).map(w => w.toLowerCase()).filter(Boolean);
const LIT = /(["'`]?)(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/g;
// Lookbacks are capped: a 1 MB minified line with thousands of values stays linear (no slice from the line start per value).
const WINDOW = 240;
const hashCtx = s => partsOf(s).some(w => HASH_WORDS.has(w));
function stmtBefore(ln, at) {
  const w = ln.slice(Math.max(0, at - WINDOW), at);
  let cut = Math.max(w.lastIndexOf(';'), w.lastIndexOf('{'), w.lastIndexOf('}'));
  let prev = null; for (const m of w.matchAll(/[0-9a-fA-F]{64}/g)) prev = m;
  if (prev) cut = Math.max(cut, prev.index + 63);
  return w.slice(cut + 1);
}
// A JSON file named as config (config.json, hardhat.config.json, settings.json, secrets.json) is config, not data:
// events.json and decoded-logs.json with an owner/operator topic stay data (review-2 DATA rows).
const CONFIG_JSON = /(^|[\/._-])(config|settings|secrets?|deploy|deployer|networks?)([._-][^/]*)?\.json$/i;
function codeKeys(path, lines, add) {
  if (!CODE_FILE.test(path) && !CONFIG_JSON.test(path)) return;
  const shell = SHELL_FILE.test(path);
  lines.forEach((ln, i) => {
    if (!/[0-9a-fA-F]{64}/.test(ln)) return;
    for (const m of ln.matchAll(LIT)) {
      if (/^0{24}/.test(m[2]) || hashCtx(stmtBefore(ln, m.index))) continue;
      const end = m.index + m[0].length;
      const before = ln.slice(Math.max(0, m.index - WINDOW), m.index).replace(/["'`\s]+$/, ''), after = ln.slice(end, end + 40).replace(/^["'`]/, '');
      if (shell || /[(,=:\[]$/.test(before) || /(^|\s)--?[\w-]*(pk|key|priv|secret)[\w-]*$/i.test(before) || /^\s*\.parse\b/.test(after)) {
        add(i + 1, 'evm-key', 'a 64-hex literal used as a value in code'); break;
      }
    }
  });
}
// A labelled array of exactly 32 integers 0–255 (a raw private key: privateKey: [12, 34, …]).
const INT32 = /\[\s*(?:\d{1,3}\s*,\s*){31}\d{1,3}\s*\]/g;
const N = secp256k1.CURVE.n;
// The EVM address a 64-hex private key controls (null for a value that isn't a valid key).
export const evmAddressOf = hex => { const k = BigInt('0x' + hex); if (k === 0n || k >= N) return null;
  return [...keccak_256(secp256k1.getPublicKey(hex.padStart(64, '0'), false).slice(1)).slice(12)].map(b => b.toString(16).padStart(2, '0')).join(''); };
const HEX64 = /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/;
const PEM = /-----BEGIN ((RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)\s+)?PRIVATE KEY( BLOCK)?-----/;
const TOKENS = [
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/, 'GitHub token'], [/\bgithub_pat_[A-Za-z0-9_]{60,}\b/, 'GitHub token'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, 'AWS access key id'], [/\bsk-(proj-|ant-)?[A-Za-z0-9_-]{32,}\b/, 'AI provider key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'Slack token'], [/\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/, 'Google API key'],
  [/\b(sk|rk)_live_[0-9a-zA-Z]{24,}\b/, 'Stripe key'], [/[Mm][Oo][Tt][Hh][_-][A-Za-z0-9_+\/=.-]{16,}/, 'Moth key'],
];
const B58RUN = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{50,120}(?![1-9A-HJ-NP-Za-km-z])/g;
const XPRV = /\b[a-zA-Z]prv[1-9A-HJ-NP-Za-km-z]{100,112}\b/g;
const JSON64 = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g;

// One file's findings: [{path, line, kind, what}] (what never contains the value).
export function scanFile(path, text) {
  const out = [], seen = new Set(), add = (line, kind, what) => { const k = line + kind; if (!seen.has(k)) { seen.add(k); out.push({path, line, kind, what}); } };
  const keyFile = KEY_FILE.test(path) || STEM_KEY.test(path);
  // shell's (c) named account files; review-2's accounts.csv (account,tx) is data. Both hold: in an account-named file a
  // line that is nothing but a 64-hex value (a key file's shape) blocks; a hash beside other columns or words doesn't.
  const accountFile = /(^|\/)(?:[^/]*[._-])?accounts?\d*(?:[._-][^/]*)?$/i.test(path);
  // Prose files (notes, READMEs, plain text): a role or seed label directly followed by a 64-hex value is a key. JSON and CSV
  // data files are left out (an event's {"operator": "0x…"} is data, review-2's DATA row); config JSON goes through codeKeys.
  const prose = /(^|\/)[^/.]+$|\.(md|markdown|txt|text|rst|org|adoc)$/i.test(path);
  const lines = String(text).normalize('NFKC').replace(/\p{Cf}/gu, '').split(/\r?\n/).map(l => l.replace(SPACED_HEX, m => m.replace(/[ :]/g, '')));
  // a CSV/TSV header column named like a key labels every value in that column
  const sep = /\.tsv$/i.test(path) ? '\t' : ',', head = lines[0]?.includes(sep) ? lines[0].split(sep) : [];
  // a bare "key" column counts only beside an address column (a wallet export); slot,key,value storage dumps stay data
  const storage = head.some(h => /^\W*slot\W*$/i.test(h));
  const keyCol = h => { const ps = partsOf(h); return KEY_COLUMN.test(h) || (!storage && ps.some(w => KEY_PART.has(w)) && !ps.some(w => DATA_PART.has(w))); };
  const keyCols = head.map((h, i) => keyCol(h) ? i : -1).filter(i => i >= 0);
  // seed phrases can wrap across lines: count runs over the whole text, then report the line where the run reaches 12
  let run = 0, runStart = 0;
  lines.forEach((ln, i) => {
    for (const w of ln.toLowerCase().match(/[a-z]+/g) || []) {
      if (WORDS.has(w)) { if (run === 0) runStart = i + 1; run++; if (run === 12) add(runStart, 'seed-phrase', '12 or more recovery-phrase words in a row'); }
      else run = 0;
    }
    if (HEX64.test(ln) && (keyFile || KEY_LABEL.test(ln))) add(i + 1, 'evm-key', 'a 64-hex value labelled as a key');
    else if (accountFile && /^\s*["'`]?(0x)?(?!0{24})[0-9a-fA-F]{64}["'`]?,?\s*$/.test(ln)) add(i + 1, 'evm-key', 'a 64-hex value alone in an account file');
    else if (SEED_VALUE.test(ln) || (prose && ROLE_VALUE.test(ln))) add(i + 1, 'evm-key', 'a seed or wallet role set to a 64-hex value');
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
  codeKeys(path, lines, add);
  for (const m of flat.matchAll(INT32)) {
    const nums = m[0].slice(1, -1).split(',').map(x => Number(x.trim())), line = flat.slice(0, m.index).split('\n').length;
    if (nums.every(n => n <= 255) && KEY_LABEL.test(lines[line - 1] ?? '')) add(line, 'evm-key', 'a labelled 32-byte array');
  }
  for (const m of flat.match(JSON64) || []) {
    const nums = m.slice(1, -1).split(',').map(x => Number(x.trim()));
    if (nums.length === 64 && nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && isSolanaKeypair(Uint8Array.from(nums)))
      add(flat.slice(0, flat.indexOf(m)).split('\n').length, 'solana-key', 'a Solana keypair array');
  }
  if (/"(crypto|Crypto)"\s*:/.test(flat) && /"ciphertext"\s*:/.test(flat) && /"kdf"\s*:/.test(flat)) add(1, 'keystore', 'an encrypted keystore file');
  return out;
}

// A value whose own label names a hash (its CSV column header, its JSON key, the word just before it: tx, hash, topics,
// blockHash, …) is not tried as a key: tx ledgers and log dumps cost nothing to check (review-2 P3, derive CPU).
function hashLabelled(ln, at) {
  const before = ln.slice(Math.max(0, at - WINDOW), at).replace(/(?:["'`\s,\[]|0x[0-9a-fA-F]+)+$/, '');
  const label = before.match(/([A-Za-z_][\w-]*)["'`]?\s*[:=]?\s*$/)?.[1];
  return !!label && hashCtx(label);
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
    const lines = t.split(/\r?\n/), table = /\.(csv|tsv)$/i.test(f.path), sep = /\.tsv$/i.test(f.path) ? '\t' : ',';
    const head = table ? (lines[0] ?? '').split(sep) : [];
    lines.forEach((ln, i) => {
      if (!/[0-9a-fA-F]{64}/.test(ln)) return;
      const cells = table && i > 0 ? ln.split(sep) : [ln];   // a CSV value's label is its column header
      cells.forEach((cell, col) => { for (const m of cell.matchAll(HEX64G)) {
        const h = m[1].toLowerCase();
        if (/^0{24}/.test(h) || cand.has(h) || (table && i > 0 ? hashCtx(head[col] ?? '') : hashLabelled(cell, m.index))) continue;
        cand.set(h, {path: f.path, line: i + 1});
      } });
    });
  }
  if (addresses.size && cand.size) {
    if (cand.size > maxDerive) findings.push({path: '(net)', line: 0, kind: 'evm-key', what: `${cand.size} 64-hex values next to addresses: more than the ${maxDerive} the scan checks, so it blocks`});
    else for (const [h, at] of cand) { const a = evmAddressOf(h); if (a && addresses.has(a)) findings.push({path: at.path, line: at.line, kind: 'evm-key', what: 'a private key in the same net as the address it controls'}); }
  }
  return {findings, blocked: findings.length > 0};
}
