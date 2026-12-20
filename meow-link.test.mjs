// POST /meows/link: a payout link needs the wallet's signature AND a public post from the handle naming that wallet in
// full, so nobody can point another account's share at their own wallet (review 2026-11-24, finding 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import worker from './worker.mjs';
import {personalHash} from './legs.mjs';
import {linkMessage, oldLinkMessage} from './meows.mjs';

const hex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
function evmKey() { const priv = secp256k1.utils.randomPrivateKey(); const pub = secp256k1.getPublicKey(priv, false); return {priv, address: hex(keccak_256(pub.slice(1)).slice(12))}; }
const sign = (priv, message) => { const s = secp256k1.sign(personalHash(message), priv); return hex(new Uint8Array([...s.toCompactRawBytes(), 27 + s.recovery])); };
const today = () => new Date().toISOString().slice(0, 10);

function kv(posts) {
  const store = {'yaps:posts': JSON.stringify({posts}), 'yaps:links': '{}'};
  return {store, USAGE: {get: async k => store[k] ?? null, put: async (k, v) => { store[k] = v; }}};
}
const link = (env, body) => worker.fetch(new Request('https://example.com/meows/link', {method: 'POST', body: JSON.stringify(body)}), env, {waitUntil() {}});

test('a wallet signature alone cannot link or move a handle; a post from the handle naming the wallet in full can', async () => {
  const owner = evmKey(), attacker = evmKey();
  const env = kv({1: {id: '1', handle: 'TopoSter', text: `gm. New Jazz City meow link ${owner.address}`}});
  const as = k => ({handle: 'toposter', address: k.address, signature: sign(k.priv, linkMessage('toposter', today()))});

  const r1 = await link(env, as(attacker));
  assert.equal(r1.status, 400); assert.match((await r1.json()).error, /Post this from @toposter/);
  assert.equal(JSON.parse(env.store['yaps:links']).toposter, undefined);

  const r2 = await link(env, as(owner));
  assert.equal(r2.status, 200); assert.equal(JSON.parse(env.store['yaps:links']).toposter.address, owner.address);

  // The attacker's re-link, the hijack in the review, is refused and the owner's link stands.
  const r3 = await link(env, as(attacker));
  assert.equal(r3.status, 400); assert.equal(JSON.parse(env.store['yaps:links']).toposter.address, owner.address);
});

test('a post naming only a prefix of the wallet proves nothing (a vanity address could match it)', async () => {
  const owner = evmKey();
  const env = kv({1: {id: '1', handle: 'toposter', text: `New Jazz City meow link ${owner.address.slice(0, 10)}`}});
  const r = await link(env, {handle: 'toposter', address: owner.address, signature: sign(owner.priv, linkMessage('toposter', today()))});
  assert.equal(r.status, 400);
});

test('another account posting the wallet does not prove the handle', async () => {
  const owner = evmKey();
  const env = kv({1: {id: '1', handle: 'someoneelse', text: `New Jazz City meow link ${owner.address}`}});
  const r = await link(env, {handle: 'toposter', address: owner.address, signature: sign(owner.priv, linkMessage('toposter', today()))});
  assert.equal(r.status, 400);
});

test('back-compat (12-20 rename): a signature over the old text still links, and so does one over the new text', async () => {
  assert.equal(oldLinkMessage('@Holder', '2026-11-25'), 'New Jazz City meow link @holder 2026-11-25');
  for (const msg of [oldLinkMessage, linkMessage]) {
    const owner = evmKey(), env = kv({1: {id: '1', handle: 'toposter', text: `New Jazz City meow link ${owner.address}`}});
    const r = await link(env, {handle: 'toposter', address: owner.address, signature: sign(owner.priv, msg('toposter', today()))});
    assert.equal(r.status, 200, msg('toposter', today())); assert.equal(JSON.parse(env.store['yaps:links']).toposter.address, owner.address);
  }
  const owner = evmKey(), env = kv({1: {id: '1', handle: 'toposter', text: `New Jazz City meow link ${owner.address}`}});
  const r = await link(env, {handle: 'toposter', address: owner.address, signature: sign(owner.priv, 'some other text')});
  assert.equal(r.status, 400); assert.match((await r.json()).error, /Jazz\.Bot meow link @toposter/, 'a bad signature is asked for the new text');
});
