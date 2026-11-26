import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv, randomBytes, generateKeyPairSync, diffieHellman, createPublicKey, hkdfSync} from 'node:crypto';
import {keygen, openSealed, verifyCallData, verifyOnChain, marketOf, wrapInfo, payloadInfo, BOOK} from './sealed-calls/decrypt.mjs';
import {SEALED_TOOL, sealedTool, sealedRoute} from './sealed-calls-mcp.mjs';

// The sealer side, written independently with Node built-ins (the runner's own encryptor lives in the jazzcats repo).
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const gcm = (k, n, pt, aad) => { const c = createCipheriv('aes-256-gcm', k, n); c.setAAD(Buffer.from(aad)); return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]); };
function seal(round, recipients, envelope) {
  const K = randomBytes(32), n = randomBytes(12);
  const payload = {alg: 'AES-256-GCM', nonce: n.toString('hex'), ct: gcm(K, n, Buffer.from(JSON.stringify(envelope)), payloadInfo(BOOK, round)).toString('base64')};
  const wraps = recipients.map(({wallet, pubkey, seat}) => {
    const {publicKey, privateKey} = generateKeyPairSync('x25519'), E = publicKey.export({format: 'der', type: 'spki'}).subarray(12), R = Buffer.from(pubkey, 'hex');
    const s = diffieHellman({privateKey, publicKey: createPublicKey({key: Buffer.concat([SPKI, R]), format: 'der', type: 'spki'})}), info = wrapInfo(BOOK, round, wallet);
    const wk = Buffer.from(hkdfSync('sha256', s, Buffer.concat([E, R]), Buffer.from(info), 32)), wn = randomBytes(12);
    return {wallet, seat, pubkey, epk: E.toString('hex'), nonce: wn.toString('hex'), wrapped: gcm(wk, wn, K, info).toString('base64')};
  });
  return {book: BOOK, round, payload, recipients: wraps};
}

test('a registered key opens its round (WebCrypto + noble); a wrong key, another wallet\'s wrap or another round cannot', async () => {
  const me = keygen(), other = keygen(), wallet = '0x' + 'ab'.repeat(20);
  const env = {schema: 'njc-sealed-call/v1', round: 7, root: '0x' + '11'.repeat(32), calls: [{index: 0, cat: 1, market: 'ETH', direction: 'up'}]};
  const view = seal(7, [{wallet, pubkey: me.publicKey, seat: 'headliner'}, {wallet: '0x' + 'cd'.repeat(20), pubkey: other.publicKey, seat: 'bandleader'}], env);
  assert.deepEqual(await openSealed(view, wallet, me.privateKey), env);
  await assert.rejects(openSealed(view, wallet, other.privateKey));
  await assert.rejects(openSealed({...view, round: 8}, wallet, me.privateKey));
  await assert.rejects(openSealed(view, '0x' + 'ef'.repeat(20), me.privateKey), /no wrap/);
  await assert.rejects(openSealed({...view, recipients: [], you: {status: 'held', opensAt: '2026-11-26T20:30:00.000Z'}}, wallet, me.privateKey), /opens at 2026-11-26T20:30/);
});

test('verifyCall calldata matches the ABI encoding (vector from round 3, verified true on mainnet 11-26)', () => {
  const c = {index: 1, cat: 2, call: {asset: '0x534f4c0000000000000000000000000000000000000000000000000000000000', up: false, size: 3,
    salt: '0x0390289d07d743dbd6478463c4217f7622739434d456153f9b9e57eeb78b6322', inputs: '0x4deb10e100a2e49858ac227381a0d56673a53be9768a411f98a418f6361c3fc3'},
    proof: ['0x4dc0253a81a6d76a5118106d8ac32a205a69719bd3d2d67aecb1cef7013c1f9e', '0x362dd09ed3d104bc3b3aa7729bee1c22ce13b85d2f5b6e4714d91ff3bfed5fa9']};
  assert.equal(verifyCallData(3, c), '0xf2898b56' + ['3', '1', '2'].map(x => x.padStart(64, '0')).join('') + c.call.asset.slice(2) + '0'.repeat(64) + '3'.padStart(64, '0') + c.call.salt.slice(2) + c.call.inputs.slice(2)
    + (32 * 9).toString(16).padStart(64, '0') + '2'.padStart(64, '0') + c.proof.map(p => p.slice(2)).join(''));
});

test('sealed_calls proxies to the site: read (latest / one round / one wallet), message, register; never asks for more than a SIWE signature', async () => {
  const seen = [], fetcher = async (url, init) => { seen.push([String(url), init?.method || 'GET', init?.body || null]); return new Response(JSON.stringify({ok: true})); };
  await sealedTool({}, fetcher); await sealedTool({round: 4}, fetcher); await sealedTool({round: 4, wallet: '0x' + '1'.repeat(40)}, fetcher);
  await sealedTool({action: 'message', wallet: '0x' + '1'.repeat(40), key: '0x' + 'a'.repeat(64)}, fetcher);
  await sealedTool({action: 'register', nonce: 'n', signature: '0xs'}, fetcher);
  assert.deepEqual(seen.map(s => s[0].replace('https://newjazzcity.pages.dev', '')), ['/api/calls/sealed', '/calls/sealed?round=4', `/calls/sealed?round=4&wallet=0x${'1'.repeat(40)}`,
    `/api/calls/sealed/message?wallet=0x${'1'.repeat(40)}&key=${'a'.repeat(64)}`, '/api/calls/sealed/register']);
  assert.equal(seen[4][1], 'POST'); assert.deepEqual(JSON.parse(seen[4][2]), {nonce: 'n', signature: '0xs'});
  assert.equal((await sealedTool({action: 'trade'}, fetcher)).status, 400);
  assert.match(SEALED_TOOL.description, /cannot move funds/); assert.match(SEALED_TOOL.description, /PAPER calls only/); assert.match(SEALED_TOOL.description, /never a payout or return/);
  const r = await sealedRoute(new URL('https://w/calls/sealed?round=4&wallet=0xabc&evil=1'), fetcher);
  assert.equal(r.status, 200); assert.equal(seen.at(-1)[0], 'https://newjazzcity.pages.dev/calls/sealed?round=4&wallet=0xabc');
});

test('verification is pinned to Call Book v3 and reports the verified tuple, not the envelope\'s labels', async () => {
  const me = keygen(), wallet = '0x' + 'ab'.repeat(20);
  await assert.rejects(openSealed({...seal(7, [{wallet, pubkey: me.publicKey, seat: 'headliner'}], {}), book: '0x' + '99'.repeat(20)}, wallet, me.privateKey), /not Call Book v3/);
  const call = {asset: '0x534f4c' + '0'.repeat(58), up: true, size: 2, salt: '0x' + '1'.repeat(64), inputs: '0x' + '2'.repeat(64)};
  const seen = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push(JSON.parse(init.body).params[0].to); return new Response(JSON.stringify({result: '0x' + '1'.padStart(64, '0')})); };
  try {
    await assert.rejects(verifyOnChain({book: '0x' + '99'.repeat(20), round: 1, calls: []}), /not Call Book v3/);
    const [ok] = await verifyOnChain({book: BOOK, round: 1, calls: [{index: 0, cat: 1, market: 'SOL', direction: 'up', call, proof: []}]});
    assert.deepEqual([ok.market, ok.direction, ok.verified], ['SOL', 'up', true]); assert.equal(seen[0], BOOK);
    const [bad] = await verifyOnChain({book: BOOK, round: 1, calls: [{index: 0, cat: 1, market: 'SOL', direction: 'down', call, proof: []}]});
    assert.deepEqual([bad.direction, bad.verified], ['up', false], 'a lying label is reported from the tuple and marked unverified');
  } finally { globalThis.fetch = real; }
  assert.equal(marketOf('0x455448' + '0'.repeat(58)), 'ETH');
});
