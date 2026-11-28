import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash} from './legs.mjs';
import {d1} from './test-d1.mjs';
import worker from './worker.mjs';
import {manifestRoute, manifestBurn} from './manifest.mjs';
import {BUY_TOPIC, JAZZ, ZERO, DEAD, FEE_FLOW, CITY, GENESIS} from './jazz-burns.mjs';

const ownerKey = secp256k1.utils.randomPrivateKey();
const wallet = '0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(ownerKey, false).slice(1)).slice(-20)).toString('hex');
const smart = '0x' + '12'.repeat(20);
const catWallet = '0x1479be07e26976fd712db34f7bc1b8ac523f806e';
const txHash = '0x' + '34'.repeat(32);
const otherTx = '0x' + '35'.repeat(32);
const blockHash = '0x' + '56'.repeat(32);
const root = 'https://worker.test';
const million = 1_000_000n * 10n ** 18n;
const topic = address => '0x' + address.slice(2).padStart(64, '0');
const log = ({amount = million, from = wallet, to = ZERO, index = 0, address = JAZZ, hash = txHash} = {}) => ({
  address, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(from), topic(to)],
  data: '0x' + amount.toString(16).padStart(64, '0'),
  logIndex: '0x' + index.toString(16), transactionHash: hash, blockHash,
});
const receipt = (logs, hash = txHash) => ({status: '0x1', transactionHash: hash, blockNumber: '0x65', blockHash, logs});
const sign = text => {
  const signature = secp256k1.sign(personalHash(text), ownerKey);
  return '0x' + signature.toCompactHex() + (signature.recovery + 27).toString(16);
};

function setup(t, {contract = false, account = contract ? smart : wallet,
  code = contract ? '0x6001' : '0x', logFor = hash => [log({hash, from: account})]} = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('./migrations/0014-manifest.sql', import.meta.url), 'utf8'));
  sqlite.exec('INSERT INTO manifest_gate VALUES (1, 100)');
  const QDB = d1(sqlite);
  let queue = Promise.resolve();
  const batch = async statements => {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  };
  QDB.batch = statements => {
    const next = queue.then(() => batch(statements));
    queue = next.catch(() => {});
    return next;
  };
  let time = 1000, reads = 0, finalized = '0x66', canonical = blockHash, chainId = '0x1237', contractReply = '0x1626ba7e', holder = wallet, available = true;
  const rpc = async calls => calls.map(([method, params]) => {
    switch (method) {
      case 'eth_blockNumber': return '0x70';
      case 'eth_getCode': return code;
      case 'eth_call':
        if (params[0].data === '0xfc0c546a') return '0x';
        if (params[0].data.startsWith('0x6352211e')) {
          assert.equal(params[0].to, GENESIS);
          return topic(holder);
        }
        assert.equal(params[0].to, account);
        assert.equal(params[1], '0x70');
        assert.match(params[0].data, /^0x1626ba7e[0-9a-f]{64}0{62}40(?:0{63}2)aabb0{60}$/);
        return contractReply;
      case 'eth_getTransactionReceipt': reads++; return receipt(logFor(params[0]), params[0]);
      case 'eth_chainId': return chainId;
      case 'eth_getBlockByNumber': return params[0] === 'finalized' ? {number: finalized} : {number: '0x65', hash: canonical};
      default: assert.fail(method);
    }
  });
  const env = {MANIFEST_GATE: 'on', QDB, MANIFEST_PDF: {
    head: async () => available ? {} : null, get: async () => available ? {body: '%PDF-test'} : null,
  }};
  const call = (path, data) => manifestRoute(new Request(new URL(path, root), data === undefined ? undefined : {
    method: 'POST', body: JSON.stringify(data),
  }), env, {now: () => time, rpc});
  const input = {wallet: account, txHash};
  const challenge = async (fields = input) => {
    const res = await call('/manifest/challenge', fields);
    assert.equal(res.status, 200);
    return res.json();
  };
  const claim = (proof, fields = input, signature = contract ? '0xaabb' : sign(proof.message)) =>
    call('/manifest/unlock', {...fields, nonce: proof.nonce, signature});
  return {sqlite, env, call, input, challenge, claim, reads: () => reads, tick: n => { time += n; },
    block: n => { finalized = n; }, canonical: h => { canonical = h; },
    chain: id => { chainId = id; }, holder: a => { holder = a; }, contractReply: reply => { contractReply = reply; }, removePDF: () => { available = false; }};
}

test('dark worker routes use the unpublished reply without checking bindings', async () => {
  const env = {MANIFEST_PDF: {head() { assert.fail('dark route read storage'); }}, QDB: {}};
  for (const [path, method] of [['/manifest', 'GET'], ['/manifest/challenge', 'POST'], ['/manifest/unlock', 'POST'], ['/manifest/download', 'GET']]) {
    const res = await worker.fetch(new Request(root + path, {method}), env, {});
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), {error: 'Manifest not published yet.'});
    assert.match(res.headers.get('cache-control'), /no-store/);
  }
});

test('only wallet-originated official burns in one successful post-start receipt count', () => {
  const verify = (logs, changes) => manifestBurn({...receipt(logs), ...changes}, wallet, txHash, 100);
  const first = log({amount: million / 2n});
  const second = log({amount: million / 2n, index: 1, to: DEAD});
  assert.equal(verify([first, second]), million);
  const auction = {...log({index: 1}), address: FEE_FLOW, topics: [BUY_TOPIC, topic(wallet), topic(wallet)]};
  assert.equal(verify([log(), auction]), million);
  for (const logs of [[first, auction], [log({from: FEE_FLOW})], [log({address: smart})],
    [log({to: FEE_FLOW})], [log({hash: otherTx})], [first, first], [log({amount: million - 1n})]]) {
    assert.equal(verify(logs), null);
  }
  assert.equal(verify([log()], {status: '0x0'}), null);
  assert.equal(verify([log()], {blockNumber: '0x64'}), null);
  assert.equal(verify([log()], {transactionHash: otherTx}), null);
});

test('wallet signs the download URL, spends the nonce once, and can renew without a second burn', async t => {
  const h = setup(t);
  const proof = await h.challenge();
  const tentative = root + '/manifest/download?ticket=' + proof.nonce;
  assert.ok(proof.message.includes(tentative));
  assert.equal((await h.call(tentative)).status, 403);
  assert.equal((await h.claim(proof, h.input, sign(proof.message + 'changed'))).status, 403);
  const res = await h.claim(proof);
  assert.equal(res.status, 200);
  const link = await res.json();
  assert.equal(link.download, tentative);
  const pdf = await h.call(link.download);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(await pdf.text(), '%PDF-test');
  assert.equal((await h.call(link.download.replace('worker.test', 'other.test'))).status, 403);
  assert.equal((await h.claim(proof)).status, 403);
  h.tick(600);
  assert.equal((await h.call(link.download)).status, 403);
  assert.equal((await h.claim(await h.challenge())).status, 200);
  assert.equal(h.reads(), 1);
  assert.equal((await h.call('/manifest/challenge', {...h.input, txHash: otherTx})).status, 409);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM manifest_unlocks').get().n, 1);
  assert.throws(() => h.sqlite.prepare('INSERT INTO manifest_unlocks VALUES (?, ?, 101, ?, 1000)').run(smart, txHash, String(million)));
});

test('ERC-1271 accepts a short contract signature only when the contract returns the magic value', async t => {
  const h = setup(t, {contract: true});
  const proof = await h.challenge();
  h.contractReply('0xffffffff');
  assert.equal((await h.claim(proof)).status, 403);
  h.contractReply('0x1626ba7e' + '0'.repeat(56));
  assert.equal((await h.claim(proof)).status, 200);
});

test('wrong chain, unfinalized or replaced receipt, expired challenge and unpublished PDF fail closed', async t => {
  const h = setup(t);
  const proof = await h.challenge();
  h.chain('0x1');
  assert.equal((await h.claim(proof)).status, 503);
  h.chain('0x1237');
  h.block('0x64');
  assert.equal((await h.claim(proof)).status, 422);
  h.block('0x65');
  h.canonical('0x' + '78'.repeat(32));
  assert.equal((await h.claim(proof)).status, 422);
  h.tick(600);
  assert.equal((await h.claim(proof)).status, 403);
  assert.equal((await h.call('/manifest/challenge', {...h.input, wallet: CITY})).status, 403);
  h.removePDF();
  assert.equal((await h.call('/manifest/challenge', h.input)).status, 404);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM manifest_unlocks').get().n, 0);
});

test('competing proofs for one wallet activate only the winning burn', async t => {
  const h = setup(t);
  const second = {...h.input, txHash: otherTx};
  const [one, two] = await Promise.all([h.challenge(), h.challenge(second)]);
  const results = await Promise.all([h.claim(one), h.claim(two, second)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM manifest_unlocks').get().n, 1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM manifest_tickets WHERE download_until IS NOT NULL').get().n, 1);
});

test('delegated wallets can prove control through ERC-1271', async t => {
  const h = setup(t, {contract: true, code: '0xef0100' + '56'.repeat(20)});
  assert.equal((await h.claim(await h.challenge())).status, 200);
});

test('a previously listed Cat wallet can unlock under an outside holder, but not under the City', async t => {
  const h = setup(t, {contract: true, account: catWallet});
  const proof = await h.challenge();
  h.holder(CITY);
  assert.equal((await h.claim(proof)).status, 403);
  h.holder(wallet);
  assert.equal((await h.claim(proof)).status, 200);
});

test('browser preflight and invalid or rate-limited requests skip storage', async () => {
  const env = {MANIFEST_GATE: 'on', QDB: {}, MANIFEST_PDF: {head() { assert.fail('checked storage'); }}};
  const preflight = await worker.fetch(new Request(root + '/manifest/challenge', {method: 'OPTIONS'}), env, {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST');
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  for (const [path, status] of [['/manifest/missing', 404], ['/manifest/download?ticket=bad', 403]]) {
    assert.equal((await worker.fetch(new Request(root + path), env, {})).status, status);
  }
  env.MCP_LIMIT = {limit: async () => ({success: false})};
  const limited = await worker.fetch(new Request(root + '/manifest/challenge', {method: 'POST'}), env, {});
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('access-control-allow-origin'), '*');
});
