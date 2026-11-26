import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {bandAction, bandMessage, bandsRead, paperRead, datasetJsonl} from './callout-bands.mjs';
import {postCallout, calloutMessage, scorePending, FINAL_AFTER_MS} from './callout-book.mjs';
import {personalHash, signedBy} from './legs.mjs';

const hex = b => '0x' + Buffer.from(b).toString('hex');
function key() { const priv = secp256k1.utils.randomPrivateKey(); return {priv, address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12))}; }
const sign = (priv, m) => { const s = secp256k1.sign(personalHash(m), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); };
function d1() {
  const db = new DatabaseSync(':memory:');
  return {prepare(sql) { const st = db.prepare(sql); let args = [];
    const api = {bind(...a) { args = a; return api; }, async run() { const r = st.run(...args); return {meta: {changes: r.changes}}; }, async first() { return st.get(...args) || null; }, async all() { return {results: st.all(...args)}; }};
    return api; }};
}
const verify = (h, m, s) => signedBy('rh', h, m, s, async () => { throw Error('no rpc'); });

test('bands: found, join, cap, one band per Cat, reserved names, leave; a sale ends a Cat\'s part', async () => {
  const db = d1(), holders = new Map(), keys = new Map(); let now = Date.parse('2026-11-26T12:00:00Z');
  const holderOf = async cat => holders.get(cat);
  const as = (cat, k) => { holders.set(cat, k.address); keys.set(cat, k); };
  const act = async (o) => { const issued = new Date(now).toISOString(), m = bandMessage({...o, issued}); return bandAction({...o, issued, signature: sign(keys.get(o.cat).priv, m)}, {db, now, holderOf, signedBy: verify}); };
  for (let c = 1; c <= 10; c++) as(c, key());
  const unsigned = await bandAction({action: 'found', name: 'Blue Notes', cat: 1, nonce: 'band0001'}, {db, now, holderOf, signedBy: verify});
  assert.equal(unsigned.signed, false); assert.match(unsigned.sign.message, /found: Blue Notes/);
  await assert.rejects(act({action: 'found', name: 'Bandleader Club', cat: 1, nonce: 'band0002'}), /reserved/);
  const f = await act({action: 'found', name: 'Blue Notes', cat: 1, nonce: 'band0003'});
  await assert.rejects(act({action: 'found', name: 'blue notes', cat: 2, nonce: 'band0004'}), /taken/);
  for (let c = 2; c <= 8; c++) await act({action: 'join', name: 'Blue Notes', cat: c, nonce: 'join000' + c});
  await assert.rejects(act({action: 'join', name: 'Blue Notes', cat: 9, nonce: 'join0009'}), /at most 8/);
  await assert.rejects(act({action: 'found', name: 'Second Set', cat: 2, nonce: 'band0005'}), /already in a call group/);
  await act({action: 'leave', name: 'Blue Notes', cat: 8, nonce: 'leave008'});
  await act({action: 'join', name: 'Blue Notes', cat: 9, nonce: 'join0019'});
  // a stranger can't act for a Cat
  const stranger = key(), issued = new Date(now).toISOString(), m = bandMessage({action: 'join', name: 'Blue Notes', cat: 10, nonce: 'join0010', issued});
  await assert.rejects(bandAction({action: 'join', name: 'Blue Notes', cat: 10, nonce: 'join0010', issued, signature: sign(stranger.priv, m)}, {db, now, holderOf, signedBy: verify}), /current holder/);

  // members call; Cat 3 is sold afterwards, and the new holder's callouts don't count for the band
  const post = async (cat, token, n) => { const iss = new Date(now).toISOString(), msg = calloutMessage({cat, token, nonce: 'call' + n, issued: iss});
    return postCallout({cat, token, nonce: 'call' + n, issued: iss, signature: sign(keys.get(cat).priv, msg)}, {db, now, holderOf, signedBy: verify, head: async () => 1000 + n, symbolOf: async () => 'CALL'}); };
  now += 1000; await post(1, '0x' + 'a'.repeat(40), 1001); await post(3, '0x' + 'b'.repeat(40), 1002);
  as(3, key()); now += 1000; await post(3, '0x' + 'c'.repeat(40), 1003); await post(10, '0x' + 'd'.repeat(40), 1004);
  const s = [2, 0.5, 5, 9];
  let i = 0; await scorePending({db, now: now + FINAL_AFTER_MS + 1, limit: 10, walletOf: async () => null, score: async () => ({scored: true, methodVersion: 'callout-score-v2', flagged: false, horizons: {'24h': {status: 'final', scored: s[i], multiple: s[i++], rug: false, peak: {multiple: 1}}}})});
  const r = await bandsRead(db, {});
  const b = r.bands.find(x => x.name === 'Blue Notes');
  assert.equal(b.members, 8); assert.equal(b.final, 2, 'only the callouts made by the holders who joined'); assert.equal(b.hits, 1);
  assert.equal(r.baselineMedian24, 3.5);
  const one = await bandsRead(db, {band: 'blue notes'});
  assert.deepEqual(one.callouts.map(c => c.cat).sort(), [1, 3]);
  assert.equal(f.band.name, 'Blue Notes');
});

test('paper: a holder follows bands and Cats; positions are multiples, PAPER, never dollars', async () => {
  const db = d1(), k1 = key(), k2 = key(), k3 = key(), holders = new Map([[1, k1.address], [2, k2.address], [3, k3.address]]), keys = new Map([[1, k1], [2, k2], [3, k3]]);
  let now = Date.parse('2026-11-26T12:00:00Z');
  const deps = () => ({db, now, holderOf: async c => holders.get(c), signedBy: verify});
  const act = async o => { const issued = new Date(now).toISOString(); return bandAction({...o, issued, signature: sign(keys.get(o.cat).priv, bandMessage({...o, issued}))}, deps()); };
  await act({action: 'found', name: 'Rhythm', cat: 2, nonce: 'band0001'});
  await assert.rejects(act({action: 'follow', cat: 1, nonce: 'follow01', bands: [], cats: [1]}), /not the Cat itself/);
  const set = await act({action: 'follow', cat: 1, nonce: 'follow02', bands: [1], cats: [3]});
  assert.deepEqual(set.paper, {cat: 1, bands: [1], cats: [3]});
  const post = async (cat, token, n) => { const iss = new Date(now).toISOString(); return postCallout({cat, token, nonce: 'callout' + n, issued: iss, signature: sign(keys.get(cat).priv, calloutMessage({cat, token, nonce: 'callout' + n, issued: iss}))}, {...deps(), head: async () => n, symbolOf: async () => 'CALL'}); };
  now += 1000; await post(2, '0x' + 'a'.repeat(40), 11); await post(3, '0x' + 'b'.repeat(40), 12); await post(1, '0x' + 'c'.repeat(40), 13);
  const s = [3, 0.2, 1];
  let i = 0; await scorePending({db, now: now + FINAL_AFTER_MS + 1, limit: 10, walletOf: async () => null, score: async () => ({scored: true, methodVersion: 'v', flagged: i === 1, horizons: {'24h': {status: 'final', scored: s[i], multiple: s[i++], rug: false, peak: {multiple: 1}}}})});
  const p = await paperRead(db, {cat: 1});
  assert.equal(p.mode, 'PAPER'); assert.equal(p.positions, 2, 'its own callout is not a follow'); assert.equal(p.final, 2);
  assert.equal(p.meanMultiple24, 1.5, 'the flagged follow counts 0'); assert.ok(!JSON.stringify(p).match(/usd|\$|dollar/i));
  assert.equal((await paperRead(db, {cat: 3})).follows, null);
  const ds = (await datasetJsonl(db)).trim().split('\n').map(JSON.parse);
  assert.equal(ds.length, 3); assert.equal(ds[0].n, 1); assert.equal(ds[1].score24.flagged, true); assert.ok(!('holder' in ds[0]) && !('sig' in ds[0]));
});
