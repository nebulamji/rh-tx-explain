import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {postCallout, scorePending, board, feed, calloutMessage, rowHash, wilsonLower, FINAL_AFTER_MS} from './callout-book.mjs';
import {personalHash, signedBy} from './legs.mjs';

const hex = b => '0x' + Buffer.from(b).toString('hex');
function key() { const priv = secp256k1.utils.randomPrivateKey(); return {priv, address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12))}; }
const sign = (priv, message) => { const s = secp256k1.sign(personalHash(message), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); };
// D1-shaped wrapper over node:sqlite
function d1() {
  const db = new DatabaseSync(':memory:');
  return {prepare(sql) { const st = db.prepare(sql); let args = [];
    const api = {bind(...a) { args = a; return api; }, async run() { const r = st.run(...args); return {meta: {changes: r.changes}}; }, async first() { return st.get(...args) || null; }, async all() { return {results: st.all(...args)}; }};
    return api; }};
}
const TOKEN = '0x' + '7'.repeat(40);

function deps({holder, db = d1(), now = Date.parse('2026-11-26T20:00:00Z'), symbol = 'CALL'}) {
  return {db, now, holderOf: async () => holder, signedBy: (h, m, s) => signedBy('rh', h, m, s, async () => { throw Error('no rpc'); }), head: async () => 123_700_000, symbolOf: async () => symbol, walletOf: async () => '0x' + 'a'.repeat(40)};
}

test('post: unsigned returns the message; the holder signs; the book times and chains it', async () => {
  const k = key(), d = deps({holder: k.address});
  const prep = await postCallout({cat: 42, token: TOKEN, nonce: 'abcdef12'}, d);
  assert.equal(prep.signed, false); assert.match(prep.sign.message, /cat: 42/);
  const issued = new Date(d.now).toISOString(), message = calloutMessage({cat: 42, token: TOKEN, nonce: 'abcdef12', issued});
  assert.equal(prep.sign.message, message);
  const r = await postCallout({cat: 42, token: TOKEN, nonce: 'abcdef12', issued, signature: sign(k.priv, message)}, d);
  assert.equal(r.signed, true); assert.equal(r.callout.n, 1); assert.equal(r.callout.at, issued); assert.equal(r.callout.block, 123_700_000);
  assert.equal(r.callout.prev, '0x' + '0'.repeat(64));
  // a second Cat, the next row chains to the first
  const issued2 = new Date(d.now + 1000).toISOString(), m2 = calloutMessage({cat: 43, token: TOKEN, nonce: 'abcdef13', issued: issued2});
  const r2 = await postCallout({cat: 43, token: TOKEN, nonce: 'abcdef13', issued: issued2, signature: sign(k.priv, m2)}, {...d, now: d.now + 1000});
  assert.equal(r2.callout.prev, r.callout.hash);
  const f = await feed(d.db, {});
  assert.equal(f.head.hash, r2.callout.hash); assert.deepEqual(f.callouts.map(c => c.n), [2, 1]);
  // the chain recomputes from stored rows
  const row1 = await d.db.prepare('SELECT * FROM njc_callouts WHERE n=1').first();
  assert.equal(await rowHash(row1), r.callout.hash);
});

test('post: refuses a stranger, a stale or future time, $JAZZ, links, repeats and the daily cap', async () => {
  const k = key(), other = key(), d = deps({holder: k.address});
  const go = async (o, dd = d) => { const issued = o.issued || new Date(dd.now).toISOString(), msg = calloutMessage({cat: o.cat || 7, token: o.token || TOKEN, nonce: o.nonce, issued});
    return postCallout({cat: o.cat || 7, token: o.token || TOKEN, nonce: o.nonce, note: o.note, issued, signature: sign((o.key || k).priv, msg)}, dd); };
  await assert.rejects(go({nonce: 'n0000001', key: other}), /not from the Cat's current holder/);
  await assert.rejects(go({nonce: 'n0000002', issued: new Date(d.now - 10 * 60_000).toISOString()}), /within 5 minutes/);
  await assert.rejects(go({nonce: 'n0000003', token: '0x1f243c6638a6becd787f326b240227687a3835bc'}), /never called/);
  await assert.rejects(go({nonce: 'n0000004'}, deps({holder: k.address, symbol: 'JAZZ'})), /never called/);
  await assert.rejects(go({nonce: 'n0000005', note: 'buy at https://x.y'}), /no links/);
  await go({nonce: 'n0000006'});
  await assert.rejects(go({nonce: 'n0000007'}), /already called this coin/);
  for (let i = 0; i < 9; i++) await go({nonce: 'cap0000' + i, token: '0x' + 'd'.repeat(39) + i});
  await assert.rejects(go({nonce: 'cap00099', token: '0x' + 'b'.repeat(40)}), /at most 10/);
});

test('cron scores only final callouts, with the holder and the Cat wallet as callers; the board ranks with a baseline', async () => {
  const k = key(), db = d1(), t0 = Date.parse('2026-11-20T00:00:00Z');
  for (let i = 0; i < 4; i++) {
    const now = t0 + i * 1000, issued = new Date(now).toISOString(), token = '0x' + String(i + 1).repeat(40), msg = calloutMessage({cat: 9, token, nonce: 'cron000' + i, issued});
    await postCallout({cat: 9, token, nonce: 'cron000' + i, issued, signature: sign(k.priv, msg)}, deps({holder: k.address, db, now}));
  }
  const seen = [], results = [{scored: 2, flagged: false}, {scored: 0.5, flagged: false}, {scored: 3, flagged: true}, {scored: 0, rug: true, flagged: false}];
  const score = async a => { seen.push(a); const r = results[seen.length - 1]; return {scored: true, methodVersion: 'callout-score-v2', flagged: r.flagged, horizons: {'24h': {status: 'final', scored: r.scored, multiple: r.scored, rug: !!r.rug, peak: {multiple: 4}}}}; };
  assert.deepEqual(await scorePending({db, now: t0 + FINAL_AFTER_MS - 5000, score, walletOf: async () => '0x' + 'a'.repeat(40)}), [], 'nothing is final yet');
  const done = await scorePending({db, now: t0 + FINAL_AFTER_MS + 10_000, score, walletOf: async () => '0x' + 'a'.repeat(40), limit: 10});
  assert.deepEqual(done, [1, 2, 3, 4]);
  assert.deepEqual(seen[0].callers, [k.address, '0x' + 'a'.repeat(40)]); assert.equal(seen[0].block, 123_700_000);
  const {results: rows} = await db.prepare('SELECT * FROM njc_callouts').all();
  const b = board(rows, {floor: 2});
  assert.equal(b.cats[0].final, 4); assert.equal(b.cats[0].hits, 1, 'the flagged 3x is a miss'); assert.equal(b.cats[0].flagged, 1);
  assert.equal(b.baselineMedian24, 0.25); assert.equal(b.cats[0].ranked, true); assert.equal(b.cats[0].verified, false);
  const f = await feed(db, {cat: 9});
  assert.equal(f.callouts.find(c => c.n === 3).score24.flagged, true);
});

test('wilson lower bound matches the closed form', () => {
  assert.equal(wilsonLower(0, 0), 0);
  assert.ok(Math.abs(wilsonLower(60, 100) - 0.502) < 0.001);
  assert.ok(wilsonLower(60, 100, 3.7) < 0.5);
});

import {grantCallouts, grantMessage} from './callout-book.mjs';
test('grants: a holder lets one agent post for their Cats; void on sale, on expiry, and for Cats not named', async () => {
  const holder = key(), agent = key(), other = key(), db = d1(), holders = new Map([[5, holder.address], [6, holder.address], [7, holder.address], [8, other.address]]);
  let now = Date.parse('2026-11-26T20:00:00Z');
  // The resolver's control fingerprint per Cat: a new one at every change of hands (the ownership epoch moves), even back to the same wallet.
  let epoch = 0; const fps = new Map(), fp = () => '0x' + (++epoch).toString(16).padStart(64, '0');
  for (const c of holders.keys()) fps.set(c, fp());
  const move = (c, to) => { holders.set(c, to.address); fps.set(c, fp()); };
  const deps = () => ({db, now, holderOf: async c => holders.get(c), signedBy: (h, m, s) => signedBy('rh', h, m, s, async () => { throw Error('no rpc'); }), head: async () => 5, symbolOf: async () => 'CALL', walletOf: async () => null,
    controlOf: async c => ({root: holders.get(c), fingerprint: fps.get(c)})});
  const grant = async (o, signer = holder) => { const issued = new Date(now).toISOString(), cats = [...o.cats].sort((a, b) => a - b), m = grantMessage({cats, agent: o.agent, expires: new Date(Date.parse(o.expires)).toISOString(), nonce: o.nonce, issued, controls: Object.fromEntries(cats.map(c => [c, fps.get(c)]))}); return grantCallouts({...o, issued, signature: sign(signer.priv, m)}, deps()); };
  const exp = d => new Date(now + d * 86400_000).toISOString();
  await assert.rejects(grant({cats: [5, 6], agent: agent.address, expires: exp(91), nonce: 'grant001'}), /within 90 days/);
  await assert.rejects(grant({cats: [5, 8], agent: agent.address, expires: exp(30), nonce: 'grant002'}), /same current holder/);
  await assert.rejects(grant({cats: [5, 6], agent: agent.address, expires: exp(30), nonce: 'grant003'}, other), /current holder/);
  const g = await grant({cats: [6, 5], agent: agent.address, expires: exp(30), nonce: 'grant004'});
  assert.deepEqual(g.grant.cats, [5, 6]);
  const callAs = async (signer, cat, token, nonce) => { const issued = new Date(now).toISOString(), m = calloutMessage({cat, token, nonce, issued}); return postCallout({cat, token, nonce, issued, signature: sign(signer.priv, m)}, deps()); };
  const ok1 = await callAs(agent, 5, '0x' + 'e'.repeat(40), 'agentc01');
  assert.equal(ok1.callout.by, 'agent');
  await assert.rejects(callAs(agent, 7, '0x' + 'e'.repeat(40), 'agentc02'), /or an agent it granted/);
  move(6, other); // Cat 6 changes hands
  await assert.rejects(callAs(agent, 6, '0x' + 'e'.repeat(40), 'agentc03'), /or an agent it granted/);
  // Bug #9 (Standard No. 1): the holder buys Cat 6 back. The old grant stays void, because it was signed in an earlier epoch.
  move(6, holder);
  await assert.rejects(callAs(agent, 6, '0x' + 'e'.repeat(40), 'agentc3b'), /or an agent it granted/, 'a buy-back never revives a grant');
  await assert.rejects(grantCallouts({cats: [6], agent: agent.address, expires: exp(30), nonce: 'grant05x', issued: new Date(now).toISOString(), signature: sign(holder.priv, grantMessage({cats: [6], agent: agent.address, expires: exp(30), nonce: 'grant05x', issued: new Date(now).toISOString(), controls: {6: '0x' + '9'.repeat(64)}}))}, deps()), /current holder/, 'a grant signed for another epoch is refused');
  await grant({cats: [6], agent: agent.address, expires: exp(30), nonce: 'grant005'}); // a fresh grant in this epoch works
  assert.equal((await callAs(agent, 6, '0x' + 'e'.repeat(40), 'agentc3c')).callout.by, 'agent');
  // A v1 grant (no epoch) is never honored; an unreadable fingerprint refuses the agent's call rather than guess.
  await db.prepare('INSERT INTO njc_callout_grants (holder, agent, cats, expires, nonce, issued, sig, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(holder.address.toLowerCase(), agent.address.toLowerCase(), '[7]', now + 86400_000, 'legacyv1', new Date(now).toISOString(), '0x', now).run();
  await assert.rejects(callAs(agent, 7, '0x' + 'd'.repeat(40), 'agentc3d'), /or an agent it granted/, 'v1 grants are void');
  const blind = {...deps(), controlOf: async () => { throw Error('rpc'); }};
  await assert.rejects(postCallout({cat: 5, token: '0x' + 'c'.repeat(40), nonce: 'agentc3e', issued: new Date(now).toISOString(), signature: sign(agent.priv, calloutMessage({cat: 5, token: '0x' + 'c'.repeat(40), nonce: 'agentc3e', issued: new Date(now).toISOString()}))}, blind), /control fingerprint/);
  now += 31 * 86400_000; // the grant expires
  await assert.rejects(callAs(agent, 5, '0x' + 'f'.repeat(40), 'agentc04'), /or an agent it granted/);
  // the agent's own wallet is a caller when the callout is scored
  const seen = [];
  await scorePending({db, now, limit: 5, walletOf: async () => null, score: async a => { seen.push(a); return {scored: true, methodVersion: 'v', flagged: false, horizons: {'24h': {status: 'final', scored: 1, multiple: 1, rug: false, peak: {multiple: 1}}}}; }});
  assert.ok(seen[0].callers.includes(agent.address) && seen[0].callers.includes(holder.address));
});
