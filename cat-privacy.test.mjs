// Cat privacy mode (KB 12-05): the switch, redaction and restore, and the model a private call uses. sqlite stands in for D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {vault, redact, restore, redactArgs, redactedCount, privateModel, PRIVATE_MODEL, privacyMessage, privacyOf, privacyText, setPrivacy} from './cat-privacy.mjs';

const hex = b => '0x' + Buffer.from(b).toString('hex');
const wallet = byte => { const priv = Uint8Array.from(Buffer.alloc(32, byte)); return {address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)),
  sign: async m => { const s = secp256k1.sign(personalHash(m), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); }}; };
const A = wallet(0x31), B = wallet(0x32), FP = '0x' + 'c3'.repeat(32), NOW = 1796200000;
const sig = (account, message, signature) => signedBy('rh', account, message, signature);
function d1(raw) {
  return {prepare(sql) { const run = args => { const r = raw.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => raw.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: raw.prepare(sql).all(...args)})}),
      run: async () => { raw.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const fresh = t => { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); return d1(raw); };

test('redaction: emails, phones and API keys become placeholders and come back in the answer; keys and seed phrases are refused', () => {
  const v = vault();
  const out = redact('Email ana@studio.com, call +1 415 555 0134, my key sk-proj-abcdefghijklmnopqrstuvwxyz0123456789. Wallet 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e.', v);
  assert.equal(out, 'Email [EMAIL_1], call [PHONE_1], my key [API_KEY_1]. Wallet 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e.', 'addresses are public chain data and stay');
  assert.equal(redact('again ana@studio.com', v), 'again [EMAIL_1]', 'the same value keeps its placeholder');
  assert.equal(redactedCount(v), 3);
  assert.equal(restore('Sent to [EMAIL_1] and [PHONE_1]; [EMAIL_9] stays.', v), 'Sent to ana@studio.com and +1 415 555 0134; [EMAIL_9] stays.');
  assert.equal(redact('tx 0x' + 'ab'.repeat(32) + ' on 2026-12-05 for 1,250.75 USDG', vault()), 'tx 0x' + 'ab'.repeat(32) + ' on 2026-12-05 for 1,250.75 USDG', 'hashes, dates and amounts stay');
  assert.throws(() => redact('my private key is 0x' + '4c'.repeat(32), vault()), /private key or recovery phrase/);
  assert.throws(() => redact('abandon ability able about above absent absorb abstract absurd abuse access accident', vault()), /recovery phrase/);
  const args = redactArgs({query: 'who emails bob@x.io', opts: {list: ['+44 20 7946 0958']}, n: 3}, v);
  assert.deepEqual(args, {query: 'who emails [EMAIL_2]', opts: {list: ['[PHONE_2]']}, n: 3});
});

test('the private model: the asked model\'s :tee listing when Orbio has one, else the default, and the swap is named', async () => {
  const listed = new Set([PRIVATE_MODEL, 'z-ai/glm-5.3-flash:tee']), has = async id => listed.has(id);
  assert.deepEqual(await privateModel('z-ai/glm-5.3-flash', has), {asked: 'z-ai/glm-5.3-flash', used: 'z-ai/glm-5.3-flash:tee', swapped: true});
  assert.deepEqual(await privateModel('z-ai/glm-5.3-flash:tee', has), {asked: 'z-ai/glm-5.3-flash:tee', used: 'z-ai/glm-5.3-flash:tee', swapped: false});
  assert.deepEqual(await privateModel('anthropic/claude-sonnet-5.5', has), {asked: 'anthropic/claude-sonnet-5.5', used: PRIVATE_MODEL, swapped: true});
  assert.equal((await privateModel('anthropic/claude-sonnet-5.5', async () => { throw Error('price list down'); })).used, PRIVATE_MODEL, 'a failed lookup still lands on a sealed model');
});

test('the switch: the current holder signs it on and off, newer signatures only; it stays on after a sale; reads fail closed', async t => {
  const db = fresh(t), ctl = {holder: A.address, fingerprint: FP};
  assert.deepEqual(await privacyOf(db, 589), {on: false, since: null});
  const text = privacyText(589, true, {ctl, now: NOW});
  assert.match(text.sign, /Privacy mode: ON/); assert.equal(text.sign, privacyMessage({cat: 589, on: true, holder: A.address, fingerprint: FP, at: NOW}));
  await assert.rejects(async () => setPrivacy(db, 589, {on: true, at: NOW, signature: await B.sign(text.sign)}, {ctl, signedBy: sig, now: NOW}), /current holder/);
  const on = await setPrivacy(db, 589, {on: true, at: NOW, signature: await A.sign(text.sign)}, {ctl, signedBy: sig, now: NOW + 5});
  assert.equal(on.on, true); assert.equal((await privacyOf(db, 589)).on, true);
  await assert.rejects(async () => setPrivacy(db, 589, {on: true, at: NOW, signature: await A.sign(text.sign)}, {ctl, signedBy: sig, now: NOW + 6}), /already in place/, 'a replay changes nothing');
  await assert.rejects(async () => setPrivacy(db, 589, {on: true, at: NOW - 2000, signature: '0x'}, {ctl, signedBy: sig, now: NOW}), /within the last 15 minutes/);
  const ctlB = {holder: B.address, fingerprint: '0x' + 'd4'.repeat(32)};
  assert.equal((await privacyOf(db, 589)).on, true, 'the mode is the Cat\'s: a sale does not turn it off');
  const off = privacyMessage({cat: 589, on: false, holder: B.address, fingerprint: ctlB.fingerprint, at: NOW + 100});
  assert.equal((await setPrivacy(db, 589, {on: false, at: NOW + 100, signature: await B.sign(off)}, {ctl: ctlB, signedBy: sig, now: NOW + 101})).on, false, 'the new holder turns it off');
  await assert.rejects(() => privacyOf(null, 589), /could not read/);
});
