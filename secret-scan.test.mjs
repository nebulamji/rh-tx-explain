// shell's bar for Data Net scans: 40+ random samples per key format, every chain's key forms, plus the data that must NOT
// block (tx hashes, Solana signatures, addresses, near-miss word runs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {ed25519} from '@noble/curves/ed25519';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {scanFile, scanFiles, b58decode, isSolanaKeypair, evmAddressOf} from './secret-scan.mjs';
import {BIP39_ENGLISH} from './bip39-english.mjs';

const N = 48;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = bytes => { let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0')), s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; } return s; };
const sha = b => createHash('sha256').update(b).digest();
const check = body => Buffer.concat([body, sha(sha(body)).subarray(0, 4)]);
const pick = a => a[Math.floor(Math.random() * a.length)];
const rnd = (alpha, n) => Array.from({length: n}, () => pick(alpha)).join('');
const AN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const kinds = (path, text) => scanFile(path, text).map(f => f.kind);
const hits = (path, text, kind) => assert.ok(kinds(path, text).includes(kind), `${kind} missed in ${path}: ${text.slice(0, 120)}`);
const clean = (path, text) => assert.deepEqual(scanFile(path, text), [], `false alarm in ${path}: ${text.slice(0, 160)}`);
const solKeypair = () => { const seed = randomBytes(32); return Buffer.concat([seed, Buffer.from(ed25519.getPublicKey(seed))]); };

test('the BIP39 list is the canonical english.txt', () => {
  assert.equal(BIP39_ENGLISH.length, 2048);
  assert.equal(createHash('sha256').update(BIP39_ENGLISH.join('\n') + '\n').digest('hex'), '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
});

test(`seed phrases: ${N} random 12/15/18/24-word phrases, any case and separator, wrapped and with invisible characters`, () => {
  for (let i = 0; i < N; i++) {
    const words = Array.from({length: pick([12, 15, 18, 24])}, () => pick(BIP39_ENGLISH));
    const sep = pick([' ', ', ', '-', '\n', ' | ', '  ']);
    let text = words.map(w => pick([w, w.toUpperCase(), w[0].toUpperCase() + w.slice(1)])).join(sep);
    if (i % 3 === 0) text = text.replace(/ /g, '​ ');            // zero-width spaces woven in
    hits('notes/backup.md', 'my words:\n' + text + '\nthanks', 'seed-phrase');
  }
});

test(`EVM private keys: ${N} labelled, and ${N} in key files without a label`, () => {
  const labels = ['PRIVATE_KEY=', 'private_key: ', '"privateKey": "', 'DEPLOYER_KEY=', 'secret = ', 'sk: ', 'wallet key: ', "const key = '"];
  for (let i = 0; i < N; i++) {
    const k = (i % 2 ? '0x' : '') + randomBytes(32).toString('hex');
    hits('config/app.json', `${pick(labels)}${pick([k, k.toUpperCase().replace('0X', '0x')])}`, 'evm-key');
    hits(pick(['.env', '.env.local', 'deploy/.env.production', 'keys/wallet.key', 'secrets.yaml', 'ops/private-wallet.json']), k, 'evm-key');
  }
});

test(`Solana keypairs: ${N} as base58 and ${N} as a 64-number array (a keypair file)`, () => {
  for (let i = 0; i < N; i++) {
    const kp = solKeypair();
    hits('wallet/notes.txt', 'key ' + b58(kp), 'solana-key');
    hits('id.json', pick([JSON.stringify([...kp]), '[' + [...kp].join(', ') + ']', '[\n  ' + [...kp].join(',\n  ') + '\n]']), 'solana-key');
  }
});

test(`Bitcoin WIF keys: ${N} (compressed and not, mainnet and testnet), checksum verified`, () => {
  for (let i = 0; i < N; i++) {
    const body = Buffer.concat([Buffer.from([pick([0x80, 0xef])]), randomBytes(32), i % 2 ? Buffer.from([1]) : Buffer.alloc(0)]);
    hits('btc.txt', 'wif ' + b58(check(body)), 'wif');
  }
});

test(`extended private keys: ${N} xprv/tprv/zprv, checksum verified`, () => {
  const versions = {xprv: '0488ade4', tprv: '04358394', zprv: '04b2430c', yprv: '049d7878'};
  for (let i = 0; i < N; i++) {
    const v = Buffer.from(pick(Object.values(versions)), 'hex');
    const body = Buffer.concat([v, Buffer.from([1]), randomBytes(4), randomBytes(4), randomBytes(32), Buffer.from([0]), randomBytes(32)]);
    const s = b58(check(body));
    assert.match(s, /^[a-z]prv/);
    hits('hd.md', 'root: ' + s, 'xprv');
  }
});

test(`PEM private keys, keystores and API tokens: ${N} each`, () => {
  for (let i = 0; i < N; i++) {
    hits('k.txt', `-----BEGIN ${pick(['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED '])}PRIVATE KEY-----\n${randomBytes(48).toString('base64')}`, 'pem');
    hits('UTC--wallet.json', JSON.stringify({address: randomBytes(20).toString('hex'), [pick(['crypto', 'Crypto'])]: {cipher: 'aes-128-ctr', ciphertext: randomBytes(32).toString('hex'), kdf: 'scrypt'}, version: 3}), 'keystore');
    const tok = pick([() => pick(['ghp_', 'gho_', 'ghs_']) + rnd(AN, 36), () => 'github_pat_' + rnd(AN + '_', 70), () => pick(['AKIA', 'ASIA']) + rnd('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', 16),
      () => 'sk-' + rnd(AN, 48), () => 'sk-proj-' + rnd(AN, 64), () => 'xoxb-' + rnd('0123456789', 12) + '-' + rnd(AN, 24), () => 'AIza' + rnd(AN + '_-', 35),
      () => 'sk_live_' + rnd(AN, 32), () => pick(['moth_', 'MOTH-', 'Moth_']) + rnd(AN, 32)])();
    hits('src/config.js', `const token = "${tok}";`, 'api-token');
  }
});

test('data that must NOT block: tx hashes, topics, addresses, Solana signatures, 64-byte non-keypairs, near-miss word runs, prose', () => {
  const rows = Array.from({length: 200}, () => `0x${randomBytes(32).toString('hex')},0x${randomBytes(20).toString('hex')},${Math.floor(Math.random() * 1e6)}`);
  clean('calls/ledger.csv', 'tx,payer,amount\n' + rows.join('\n'));
  clean('logs.json', JSON.stringify(rows.map(r => ({transactionHash: r.split(',')[0], topics: ['0x' + randomBytes(32).toString('hex')], blockHash: '0x' + randomBytes(32).toString('hex')}))));
  for (let i = 0; i < N; i++) {
    clean('sol/txs.md', 'signature ' + b58(randomBytes(64)));                   // a tx signature: 64 bytes, not a keypair
    clean('sol/arr.json', JSON.stringify([...randomBytes(64)]));                 // 64 random numbers, not a keypair
    clean('btc.txt', 'not a wif ' + b58(Buffer.concat([Buffer.from([0x80]), randomBytes(36)])));   // bad checksum
    const eleven = Array.from({length: 11}, () => pick(BIP39_ENGLISH)).join(' ');
    clean('notes.md', eleven + ' the ' + eleven);                                 // 'the' isn't a BIP39 word: two runs of 11
  }
  clean('README.md', 'This net publishes the JazzCats call ledger: every sealed call, its market, direction, size, both prices and the score.\nSee https://newjazzcity.pages.dev for more.');
  assert.ok(!isSolanaKeypair(randomBytes(64)));
});

test('scanFiles: any finding blocks; findings name path, line and kind, never the value', () => {
  const key = '0x' + randomBytes(32).toString('hex');
  const r = scanFiles([{path: 'data/a.csv', text: 'ok,1'}, {path: '.env', text: `\n\nRPC=https://x\n${key}`}]);
  assert.equal(r.blocked, true);
  assert.deepEqual(r.findings.map(f => [f.path, f.line, f.kind]), [['.env', 4, 'evm-key']]);
  assert.ok(!JSON.stringify(r).includes(key.slice(2, 20)), 'the value is never reported');
  assert.equal(scanFiles([{path: 'a.md', text: 'hello'}]).blocked, false);
  assert.equal(b58decode('0OIl'), null);
});

const evmKey = () => { for (;;) { const k = randomBytes(32).toString('hex'); if (evmAddressOf(k)) return k; } };
const addrOf = k => '0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(k, false).slice(1)).slice(12)).toString('hex');
const netHits = (files, kind = 'evm-key') => { const r = scanFiles(files); assert.ok(r.findings.some(f => f.kind === kind), `missed in ${JSON.stringify(files).slice(0, 200)}`); };

test('evmAddressOf matches an independent derivation', () => { for (let i = 0; i < 10; i++) { const k = evmKey(); assert.equal('0x' + evmAddressOf(k), addrOf(k)); } });

test(`shell P2: ${N} each: a CSV key column, a key next to the address it controls, a key-named file`, () => {
  for (let i = 0; i < N; i++) {
    const rows = Array.from({length: 5}, () => { const k = evmKey(); return `${addrOf(k)},${pick(['0x', ''])}${k}`; });
    hits(pick(['keys.csv', 'export/wallets.csv', 'out.csv']), pick(['address,key', 'address,private_key', 'addr,PrivateKey', 'address,secret', 'wallet,pk']) + '\n' + rows.join('\n'), 'evm-key');
    const k = evmKey();
    netHits([{path: 'data/x.json', text: JSON.stringify({addr: addrOf(k), k})}]);
    netHits([{path: 'notes.txt', text: 'remember ' + k}, {path: 'README.md', text: 'our wallet is ' + addrOf(k)}]);   // across files in one net
    hits(pick(['keys.txt', 'key.txt', 'wallet-2.txt', 'secrets.md', 'my-account.txt', 'keystore-backup.txt']), k, 'evm-key');
  }
});

test(`review-2 P2: ${N} each of the deploy-repo shapes`, () => {
  for (let i = 0; i < N; i++) {
    const k = evmKey(), q = pick(['"', "'", '`']);
    hits('hardhat.config.ts', pick([`accounts: [${q}0x${k}${q}]`, `networks: {rh: {url: RPC, accounts: [\n  ${q}0x${k}${q},\n]}}`, `accounts: [process.env.X ?? ${q}${k}${q}]`]), 'evm-key');
    hits('scripts/deploy.js', pick([`const w = new ethers.Wallet(${q}0x${k}${q}, provider);`, `const w = new Wallet(${q}${k}${q});`, `new web3.eth.accounts.Wallet(${q}0x${k}${q})`]), 'evm-key');
    hits('bot.py', pick([`acct = Account.from_key(${q}0x${k}${q})`, `a = privateKeyToAccount(${q}0x${k}${q})`, `key = SigningKey(${q}${k}${q})`]), 'evm-key');
    hits('config.json', `{"${pick(['signer', 'deployer', 'owner', 'operator', 'wallet', 'keeper'])}": "${pick(['0x', ''])}${k}"}`, 'evm-key');
  }
});

test(`P3: ${N} labelled spaced hex and labelled base64 keys`, () => {
  for (let i = 0; i < N; i++) {
    const kb = randomBytes(32);
    hits('n.md', `private key: ${[...kb].map(b => b.toString(16).padStart(2, '0')).join(pick([' ', ':']))}`, 'evm-key');
    hits('n.md', `secret: ${kb.toString('base64')}`, 'evm-key');
  }
});

test('still not blocked: ledgers with account addresses next to tx hashes, tx CSVs across files; over the derivation cap the net blocks', () => {
  for (let i = 0; i < N; i++) {
    clean('ledger.jsonl', Array.from({length: 20}, () => JSON.stringify({account: '0x' + randomBytes(20).toString('hex'), tx: '0x' + randomBytes(32).toString('hex'), owner: '0x' + randomBytes(20).toString('hex')})).join('\n'));
    const r = scanFiles([{path: 'calls.csv', text: 'tx,payer\n' + Array.from({length: 30}, () => `0x${randomBytes(32).toString('hex')},0x${randomBytes(20).toString('hex')}`).join('\n')}]);
    assert.equal(r.blocked, false, JSON.stringify(r.findings[0]));
  }
  const many = 'value,payer\n' + Array.from({length: 60}, () => `0x${randomBytes(32).toString('hex')},0x${randomBytes(20).toString('hex')}`).join('\n');
  assert.equal(scanFiles([{path: 'calls.csv', text: many}], {maxDerive: 50}).blocked, true, 'more candidates than it checks: blocked, not half-checked');
  // hash-labelled values aren't candidates: a tx ledger far over the cap is checked in full and passes
  const ledger = 'tx,payer\n' + Array.from({length: 60}, () => `0x${randomBytes(32).toString('hex')},0x${randomBytes(20).toString('hex')}`).join('\n');
  assert.equal(scanFiles([{path: 'calls.csv', text: ledger}], {maxDerive: 50}).blocked, false);
  const logs = Array.from({length: 60}, () => JSON.stringify({transactionHash: '0x' + randomBytes(32).toString('hex'), topics: ['0x' + randomBytes(32).toString('hex'), '0x' + randomBytes(32).toString('hex')], address: '0x' + randomBytes(20).toString('hex')})).join('\n');
  assert.equal(scanFiles([{path: 'logs.jsonl', text: logs}], {maxDerive: 50}).blocked, false);
  // a key under any other label is still tried against the net's addresses
  for (let i = 0; i < N; i++) { const k = evmKey(); netHits([{path: 'calls.csv', text: 'tx,payer,note\n' + `0x${randomBytes(32).toString('hex')},${addrOf(k)},${k}`}]); }
});

// review-2 round 2 (e6885fe): P2-2 key-loading forms by structure, not a name list; P2-1 on-chain data that must pass.
test(`review-2 P2-2: ${N} each: a 64-hex literal used as a value in code or config`, () => {
  for (let i = 0; i < N; i++) {
    const k = evmKey(), q = pick(['"', "'"]);
    hits('main.go', `key, _ := crypto.HexToECDSA("${k}")`, 'evm-key');
    hits('script/Deploy.s.sol', pick([`vm.startBroadcast(0x${k});`, `address d = vm.addr(0x${k});`]), 'evm-key');
    hits('bot.py', pick([`acct = Account.from_key(bytes.fromhex("${k}"))`, `w3.eth.account.from_key(HexBytes("0x${k}"))`]), 'evm-key');
    hits('index.js', `web3.eth.accounts.wallet.add(${q}0x${k}${q});`, 'evm-key');
    hits('src/main.rs', pick([`let wallet: LocalWallet = "${k}".parse()?;`, `let signer = PrivateKeySigner::from_str("0x${k}")?;`]), 'evm-key');
    hits(pick(['bot.js', 'a.ts', 'b.mjs']), pick([`const priv = ${q}0x${k}${q};`, `let x = ${q}${k}${q}`, `const signer = new ethers.Wallet(Buffer.from("${k}", "hex"));`]), 'evm-key');
    hits('ape-config.yaml', `accounts = ["0x${k}"]`, 'evm-key');
    hits('run.sh', pick([`cast send 0x${randomBytes(20).toString('hex')} --value 1 --private-key 0x${k}`, `cast send 0x${randomBytes(20).toString('hex')} --pk 0x${k}`, `export K=${k}`]), 'evm-key');
    hits('notes.md', `privateKey: [${[...Buffer.from(k, 'hex')].join(', ')}]`, 'evm-key');
    hits(pick(['config.json', 'hardhat.config.json', 'settings.json']), `{"${pick(['owner', 'operator', 'wallet', 'keeper', 'admin'])}": "0x${k}"}`, 'evm-key');
  }
});

test(`review-2 P2-1: ${N} each of the on-chain data that must NOT block`, () => {
  const a = () => '0x' + randomBytes(20).toString('hex'), h = () => '0x' + randomBytes(32).toString('hex'), pad = () => '0x' + '0'.repeat(24) + randomBytes(20).toString('hex');
  for (let i = 0; i < N; i++) {
    clean('accounts.csv', 'account,tx\n' + Array.from({length: 5}, () => `${a()},${h()}`).join('\n'));
    clean('agent-accounts.json', JSON.stringify({agent: h(), registeredBy: a(), tx: h()}));
    clean('keynote.md', `Our launch tx: ${h()}`);
    clean('seed-round.md', `The raise closed in tx ${h()}`);
    clean('storage.csv', 'slot,key,value\n' + Array.from({length: 5}, () => `${h()},${h()},${h()}`).join('\n'));
    clean('pools.csv', 'pool_key,fee\n' + Array.from({length: 5}, () => `${h()},3000`).join('\n'));
    clean('decoded-logs.json', JSON.stringify({event: 'Transfer', owner: pad(), operator: pad(), id: h()}));
    clean('events.json', JSON.stringify({operator: h()}));
    clean('monkey.txt', `tx ${h()}`);
    clean('src/indexer.ts', pick([`const TOPIC = "${h()}";`, `const txHash = "${h()}"`, `getReceipt("${h()}")`, `const poolId = ${q2()}${h()}${q2()};`, `const salt = "${h()}";`]));
    clean('Deploy.s.sol', pick([`bytes32 constant TYPEHASH = ${h()};`, `bytes32 root = ${h()};`, `address a = address(${pad()});`]));
  }
  function q2() { return pick(['"', "'"]); }
});

// The hash-word skip is scoped to the literal's own statement (advisor on a65f54c): a hash word elsewhere on the line no
// longer switches the code rule off. And no lookback runs from the line start, so a long minified line stays linear.
test(`code rule: ${N} each: a key with an unrelated hash word elsewhere on the line still blocks`, () => {
  for (let i = 0; i < N; i++) {
    const k = evmKey();
    hits('script/Deploy.s.sol', `vm.createSelectFork(rpc, blockNumber); vm.startBroadcast(0x${k});`, 'evm-key');
    hits('main.go', `key, _ := crypto.HexToECDSA("${k}") // block signer`, 'evm-key');
    hits('bot.ts', `const chainId = 4663; const txOpts = {}; const signer = new Wallet("0x${k}");`, 'evm-key');
    hits('deploy.config.json', `{"tx": "0x${randomBytes(32).toString('hex')}", "deployer": "0x${k}"}`, 'evm-key');
  }
});

test('timing: 1 MB single-line inputs of every shape scan in well under a second', () => {
  const h = () => randomBytes(32).toString('hex');
  const shapes = {
    'logs.min.json': '[' + Array.from({length: 7000}, () => `{"transactionHash":"0x${h()}","owner":"0x${randomBytes(20).toString('hex')}"}`).join(',') + ']',
    'dump.ts': Array.from({length: 7000}, () => `f(a, "0x${h()}")`).join(' x '),
    'big.csv': 'tx,payer\n' + Array.from({length: 7000}, () => `0x${h()},0x${randomBytes(20).toString('hex')}`).join('\n'),
    'one-line.csv': 'tx,payer\n' + Array.from({length: 7000}, () => `0x${h()};0x${randomBytes(20).toString('hex')}`).join(';'),
    'flags.sh': ' -' + 'a'.repeat(1_000_000) + ' 0x' + h(),
    'arr.md': 'privateKey: [' + '1, '.repeat(300_000) + '1]',
  };
  for (const [path, text] of Object.entries(shapes)) {
    const t0 = performance.now(); scanFiles([{path, text}]); const ms = performance.now() - t0;
    assert.ok(ms < 1500, `${path}: ${Math.round(ms)} ms`);
  }
});

// Differential vs e6885fe (its own vocabulary): these shapes stayed blocked through the P2-1 narrowing.
test(`kept from e6885fe: ${N} each: seed/private stems, key-ish CSV headers, seed labels, wallet roles in prose`, () => {
  for (let i = 0; i < N; i++) {
    const k = evmKey();
    hits(pick(['seed.txt', 'my-seed.md', 'seed_backup.txt', 'seed2.json', 'private.txt', 'my-private.md', 'private_backup.txt', 'keys2.json', 'wallets3.txt', 'secrets2.json']), pick([k, '0x' + k]), 'evm-key');
    hits('out.csv', `${pick(['name', 'note', 'address'])},${pick(['key', 'Key', 'private', 'wallet_key', 'key_hex', 'signing key', 'api_key'])}\nx,0x${k}`, 'evm-key');
    hits(pick(['notes.md', 'a.txt']), `${pick(['seed', 'Seed', 'SEED', 'seed_hex', 'wallet seed'])}${pick([': ', ' = ', ' ', ':'])}0x${k}`, 'evm-key');
    hits(pick(['notes.md', 'a.txt', 'README.md', 'NOTES']), `${pick(['wallet', 'owner', 'account', 'operator', 'admin', 'minter', 'relayer', 'keeper'])}${pick([': ', ' = ', ':'])}0x${k}`, 'evm-key');
  }
  // and the data around them stays clean
  clean('notes.md', `seed round tx: 0x${randomBytes(32).toString('hex')}`);
  clean('notes.md', `owner: 0x${'0'.repeat(24)}${randomBytes(20).toString('hex')}`);
  clean('pools.csv', 'pool_key,public_key\n' + `0x${randomBytes(32).toString('hex')},0x${randomBytes(32).toString('hex')}`);
  clean('storage.csv', 'slot,key,value\n' + `0x${randomBytes(32).toString('hex')},0x${randomBytes(32).toString('hex')},1`);
});
