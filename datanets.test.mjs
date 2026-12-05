// Data Nets registry (S10, journey 12-02): the holder-signed publish and pull, list and info, feeds, and the dark worker routes.
// Real signatures (viem), the City's own signedBy (legs.mjs), sqlite standing in for D1; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {payeeOf} from './cat-intel.mjs';
import {parsePublish, publishMessage, pullMessage, publishNet, pullNet, netInfo, listNets, publishText, ensureTables, MAX_NETS_PER_CAT, DATANET_TOOLS, readFile, paidRead, readUrl, UNTRUSTED_NOTE, pushSnapshot} from './datanets.mjs';
import {createHash} from 'node:crypto';

globalThis.fetch = async u => { throw new TypeError('offline: ' + String(u)); };
const hex = b => '0x' + Buffer.from(b).toString('hex');
// A wallet: its address and a personal_sign, as the City's signedBy checks them (the same helper as callout-bands.test).
const wallet = byte => { const priv = Uint8Array.from(Buffer.alloc(32, byte)); return {address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)),
  signMessage: async ({message}) => { const s = secp256k1.sign(personalHash(message), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); }}; };
const holderA = wallet(0x11), holderB = wallet(0x22), house = wallet(0x33);
const FP1 = '0x' + 'a1'.repeat(32), FP2 = '0x' + 'b2'.repeat(32), SHA = 'c'.repeat(40), NOW = 1796200000;
const sig = (account, message, signature) => signedBy('rh', account, message, signature);
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const fresh = t => { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); return {raw, db: d1(raw)}; };
const base = {id: 'jazz-calls-data', cat: 586, repo: 'someone/jazz-data', commit: SHA, title: 'Jazz market notes', about: 'Daily notes.', price: '0.25', holderPrice: '0.10'};
async function signed(fields, acct, epoch, at) {
  const p = parsePublish(fields); assert.ok(p.net, JSON.stringify(p));
  return {...fields, at, signature: await acct.signMessage({message: publishMessage(p.net, {holder: acct.address, epoch, at})})};
}
const deps = (acct, epoch, now = NOW, houseSet = new Set([house.address.toLowerCase()])) => ({control: {root: acct.address, fingerprint: epoch}, signedBy: sig, house: houseSet, now});
const manifest = (raw, net, commit, {verdict = 'clean', claim = 1, why = null, files = [{path: 'notes/2026-12-01.md', size: 1200, sha256: 'd'.repeat(64)}]} = {}) =>
  raw.prepare('INSERT OR REPLACE INTO njc_datanet_manifests(net, commit_sha, files, verdict, claim, why, at) VALUES (?,?,?,?,?,?,?)').run(net, commit, JSON.stringify(files), verdict, claim, why, NOW);

test('parsePublish: ids, repos, commits, feeds, plain text, prices', () => {
  assert.ok(parsePublish(base).net);
  assert.equal(parsePublish({...base, repo: 'https://github.com/someone/jazz-data'}).net.source, 'someone/jazz-data');
  for (const [k, v, re] of [['id', 'AB', /id is/], ['id', '-bad-start', /id is/], ['id', 'publish', /reserved/], ['cat', 0, /cat must/], ['cat', 5679, /cat must/],
    ['repo', 'someone', /owner\/name/], ['repo', 'someone/../x', /owner\/name/], ['repo', 'someone/x.git', /owner\/name/], ['repo', 'a/b/c', /owner\/name/],
    ['commit', 'c'.repeat(39), /40-character/], ['commit', 'main', /40-character/], ['title', '<script>x</script>', /title/], ['title', 'two\nlines', /title/],
    ['about', 'x'.repeat(281), /about/], ['price', '0', /price/], ['price', '1001', /price/], ['holderPrice', '0.30', /holderPrice/]])
    assert.match(parsePublish({...base, [k]: v}).error ?? '', re, k + '=' + v);
  assert.match(parsePublish({...base, feed: 'calls-ledger'}).error, /either a repo or a feed/);
  assert.match(parsePublish({id: 'ledger', cat: 1, feed: 'nope', price: '1'}).error, /feed is one of/);
  const f = parsePublish({id: 'ledger', cat: 1, feed: 'calls-ledger', price: '1'}).net;
  assert.equal(f.kind, 'feed'); assert.equal(f.commit, null); assert.match(f.title, /call ledger/);
  assert.equal(parsePublish({...base, holderPrice: ''}).net.holderMicro, 250000, 'no holder price = the price');
});

test('the signed text names the Cat, the source, both prices, the payee and its split, the epoch, the holder and the time', () => {
  const n = parsePublish({...base, holdersOnly: true}).net, m = publishMessage(n, {holder: holderA.address, epoch: FP1, at: NOW});
  for (const s of ['Net: jazz-calls-data', 'Cat: #586', 'github.com/someone/jazz-data at commit ' + SHA, '$0.25 per read in USDG', '(holders: $0.10)', 'holders only',
    'Paid to: ' + payeeOf(586), '90% to the Cat\'s own wallet, 10% to JazzFeeFlow, which burns $JAZZ', 'stays with the Cat', 'Ownership epoch: ' + FP1, 'Holder: ' + holderA.address.toLowerCase(), 'At: ' + NOW])
    assert.ok(m.includes(s), s);
});

test('publish: pending until the mirror checks the commit; live with a clean, claimed manifest; blocked otherwise', async t => {
  const {raw, db} = fresh(t);
  const r = await publishNet(db, await signed(base, holderA, FP1, NOW), deps(holderA, FP1));
  assert.equal(r.status, 200); assert.equal(r.net.status, 'pending'); assert.equal(r.net.payee, payeeOf(586)); assert.equal(r.net.price, 0.25); assert.equal(r.net.holderPrice, 0.1);
  assert.equal((await listNets(db)).count, 0, 'a pending net is not listed');
  manifest(raw, 'jazz-calls-data', SHA, {verdict: 'clean', claim: 0});
  assert.match((await netInfo(db, 'jazz-calls-data')).why, /no claim file/);
  manifest(raw, 'jazz-calls-data', SHA, {verdict: 'blocked', claim: 1, why: 'A secret-shaped string in config/.env'});
  const b = await netInfo(db, 'jazz-calls-data');
  assert.equal(b.status, 'blocked'); assert.match(b.why, /secret-shaped/); assert.equal(b.files, undefined, 'a blocked manifest lists no files');
  manifest(raw, 'jazz-calls-data', SHA);
  const live = await netInfo(db, 'jazz-calls-data');
  assert.equal(live.status, 'live'); assert.deepEqual(live.files.map(f => f.path), ['notes/2026-12-01.md']); assert.equal(live.bytes, 1200);
  const l = await listNets(db);
  assert.equal(l.count, 1); assert.equal(l.nets[0].id, 'jazz-calls-data'); assert.equal(l.nets[0].files, undefined, 'the list leaves out file lists');
  // a manifest for another commit doesn't count: a new commit is pending again
  const next = 'e'.repeat(40);
  assert.equal((await publishNet(db, await signed({...base, commit: next}, holderA, FP1, NOW + 10), deps(holderA, FP1, NOW + 10))).net.status, 'pending');
  assert.equal((await listNets(db)).count, 0);
});

test('publish refusals: wrong signer, a changed field, stale or replayed time, a taken id, too many nets', async t => {
  const {db} = fresh(t);
  const good = await signed(base, holderA, FP1, NOW);
  assert.equal((await publishNet(db, good, deps(holderB, FP1))).status, 401, 'not the Cat\'s holder');
  assert.equal((await publishNet(db, {...good, price: '0.20'}, deps(holderA, FP1))).status, 401, 'the price was changed after signing');
  assert.equal((await publishNet(db, {...good, cat: 587}, deps(holderA, FP1))).status, 401, 'another Cat');
  assert.equal((await publishNet(db, good, deps(holderA, FP2))).status, 401, 'signed for another ownership epoch');
  assert.equal((await publishNet(db, good, deps(holderA, FP1, NOW + 901))).status, 400, 'stale');
  assert.equal((await publishNet(db, good, {...deps(holderA, FP1), control: null})).status, 503);
  assert.equal((await publishNet(db, good, deps(holderA, FP1))).status, 200);
  assert.equal((await publishNet(db, good, deps(holderA, FP1))).status, 409, 'the same signature again');
  const other = await signed({...base, cat: 587}, holderB, FP2, NOW);
  assert.equal((await publishNet(db, other, deps(holderB, FP2))).status, 409, 'the id belongs to Cat #586');
  for (let i = 1; i < MAX_NETS_PER_CAT; i++) assert.equal((await publishNet(db, await signed({...base, id: 'net-' + i}, holderA, FP1, NOW), deps(holderA, FP1))).status, 200);
  const over = await publishNet(db, await signed({...base, id: 'one-too-many'}, holderA, FP1, NOW), deps(holderA, FP1));
  assert.equal(over.status, 409); assert.match(over.error, /up to 10 nets/);
});

test('the net stays with the Cat when it sells: still listed, still paid to the Cat; only the new holder can change or pull it', async t => {
  const {raw, db} = fresh(t);
  await publishNet(db, await signed(base, holderA, FP1, NOW), deps(holderA, FP1)); manifest(raw, 'jazz-calls-data', SHA);
  // the Cat sells: control moves to holder B under a new epoch
  assert.equal((await listNets(db)).nets[0].payee, payeeOf(586), 'still listed, still paid to the Cat\'s payee');
  assert.equal((await publishNet(db, await signed({...base, price: '5'}, holderA, FP1, NOW + 20), deps(holderB, FP2, NOW + 20))).status, 401, 'the old holder can no longer change it');
  const pullOld = await pullNet(db, 'jazz-calls-data', {at: NOW + 30, signature: await holderA.signMessage({message: pullMessage({id: 'jazz-calls-data', cat: 586}, {holder: holderA.address, epoch: FP1, at: NOW + 30})})}, deps(holderB, FP2, NOW + 30));
  assert.equal(pullOld.status, 401, 'nor pull it');
  const re = await publishNet(db, await signed({...base, price: '0.50', holderPrice: '0.20'}, holderB, FP2, NOW + 40), deps(holderB, FP2, NOW + 40));
  assert.equal(re.status, 200); assert.equal(re.net.price, 0.5); assert.equal(re.net.status, 'live');
  const pull = await pullNet(db, 'jazz-calls-data', {at: NOW + 50, signature: await holderB.signMessage({message: pullMessage({id: 'jazz-calls-data', cat: 586}, {holder: holderB.address, epoch: FP2, at: NOW + 50})})}, deps(holderB, FP2, NOW + 50));
  assert.equal(pull.status, 200); assert.equal((await listNets(db)).count, 0); assert.equal((await netInfo(db, 'jazz-calls-data')).status, 'pulled');
  const replay = await pullNet(db, 'jazz-calls-data', {at: NOW + 50, signature: 'x'}, deps(holderB, FP2, NOW + 50));
  assert.equal(replay.status, 400, 'a pull must be newer than the last change');
});

test('feeds: only a house Cat publishes one; it is live once the City\'s first snapshot lands, and reads the newest', async t => {
  const {raw, db} = fresh(t);
  const f = {id: 'jazzcats-calls', cat: 1, feed: 'calls-ledger', price: '0.50'};
  assert.equal((await publishNet(db, await signed(f, holderA, FP1, NOW), deps(holderA, FP1))).status, 403);
  const r = await publishNet(db, await signed(f, house, FP1, NOW), deps(house, FP1));
  assert.equal(r.status, 200); assert.equal(r.net.status, 'pending'); assert.equal(r.net.feed, 'calls-ledger'); assert.equal(r.net.repo, undefined);
  manifest(raw, 'jazzcats-calls', 'block-127900000');
  raw.prepare("UPDATE njc_datanet_manifests SET at=? WHERE commit_sha='block-127900000'").run(NOW - 100);
  manifest(raw, 'jazzcats-calls', 'block-127950000');
  const live = await netInfo(db, 'jazzcats-calls');
  assert.equal(live.status, 'live'); assert.equal(live.snapshot, 'block-127950000', 'the newest clean snapshot');
  assert.equal((await listNets(db, {cat: 1})).count, 1); assert.equal((await listNets(db, {cat: 2})).count, 0);
});

test('publishText hands the holder the text, the claim file and where to post', async () => {
  const r = await publishText(base, {control: {root: holderA.address, fingerprint: FP1}, now: NOW});
  assert.equal(r.status, 200); assert.equal(r.signWith, holderA.address.toLowerCase());
  assert.equal(r.message, publishMessage(parsePublish(base).net, {holder: holderA.address, epoch: FP1, at: NOW}));
  assert.deepEqual(JSON.parse(r.claimFile.content), {net: 'jazz-calls-data', cat: 586}); assert.equal(r.claimFile.path, '.newjazzcity/datanet.json');
  assert.equal((await publishText({...base, cat: 'x'}, {control: null})).status, 400);
});

test('the worker: dark by default (404, the MCP tools refuse and are not listed); on, it lists from QDB', async t => {
  const {default: worker} = await import('./worker.mjs');
  const call = (env, name, args = {}) => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}), env, {waitUntil() {}});
  const off = await worker.fetch(new Request('https://fixture.example/v1/datanets'), {}, {waitUntil() {}});
  assert.equal(off.status, 404); assert.match((await off.json()).error, /not open yet/);
  for (const name of DATANET_TOOLS.map(x => x.name)) assert.match(JSON.stringify(await (await call({}, name, {net: 'x'})).json()), /not open yet/);
  const list = await (await worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list'})}), {}, {waitUntil() {}})).json();
  assert.ok(!list.result.tools.some(x => x.name.startsWith('datanet_')), 'unlisted while dark');
  const {raw, db} = fresh(t); await ensureTables(db);
  raw.prepare(`INSERT INTO njc_datanets(id, cat, kind, source, commit_sha, title, about, micro, holder_micro, holders_only, holder, fingerprint, signature, signed_at, pulled, updated)
    VALUES ('jazzcats-calls', 1, 'feed', 'calls-ledger', NULL, 'The JazzCats call ledger', '', 500000, 500000, 0, '0x', '0x', '0x', ${NOW}, 0, ${NOW})`).run();
  manifest(raw, 'jazzcats-calls', 'block-1');
  const env = {DATANETS: 'on', QDB: db};
  const on = await worker.fetch(new Request('https://fixture.example/v1/datanets'), env, {waitUntil() {}});
  assert.equal(on.status, 200); const body = await on.json(); assert.equal(body.count, 1); assert.equal(body.nets[0].payee, payeeOf(1));
  assert.equal((await worker.fetch(new Request('https://fixture.example/v1/datanets/jazzcats-calls'), env, {waitUntil() {}})).status, 200);
  assert.equal((await worker.fetch(new Request('https://fixture.example/v1/datanets/nope-net'), env, {waitUntil() {}})).status, 404);
  const mcp = await (await call(env, 'datanet_read', {net: 'jazzcats-calls'})).json();
  assert.equal(mcp.result.structuredContent.id, 'jazzcats-calls'); assert.match(mcp.result.structuredContent.read, /Name a file/);
  const withPath = (await (await call(env, 'datanet_read', {net: 'jazzcats-calls', path: 'notes/2026-12-01.md'})).json()).result.structuredContent;
  assert.equal(withPath.buy, 'https://fixture.example/x402/datanet/jazzcats-calls?path=notes%2F2026-12-01.md');
  const dark = await worker.fetch(new Request('https://fixture.example/x402/datanet/jazzcats-calls?path=x'), {}, {waitUntil() {}});
  assert.equal(dark.status, 404, 'the paid read is dark too');
  const nofile = await worker.fetch(new Request('https://fixture.example/x402/datanet/jazzcats-calls?path=nope.md'), env, {waitUntil() {}});
  assert.equal(nofile.status, 404, 'a path that is not in the manifest is refused before any payment');
  const bad = await worker.fetch(new Request('https://fixture.example/v1/datanets', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({id: 'x'})}), env, {waitUntil() {}});
  assert.equal(bad.status, 400, 'a bad publish is refused before any chain read');
  assert.equal((await worker.fetch(new Request('https://fixture.example/v1/datanets'), {DATANETS: 'on'}, {waitUntil() {}})).status, 503, 'no QDB, no answer');
});

test('shell P3: the order and the owner are enforced inside the write, so a stale read cannot let a race through', async t => {
  const {raw, db} = fresh(t);
  assert.equal((await publishNet(db, await signed(base, holderA, FP1, NOW + 100), deps(holderA, FP1, NOW + 100))).status, 200);
  // a reader that saw the table before that write (the race): no prior row, an old signed_at on pull
  const stale = {prepare(sql) { const real = db.prepare(sql);
    if (sql.startsWith('SELECT cat, signed_at FROM njc_datanets')) return {bind: () => ({first: async () => null})};
    if (sql.startsWith('SELECT id, cat, signed_at FROM njc_datanets')) return {bind: (...a) => ({first: async () => ({...(raw.prepare(sql).get(...a)), signed_at: 0})})};
    return real; }};
  const older = await publishNet(stale, await signed({...base, price: '9'}, holderA, FP1, NOW + 50), deps(holderA, FP1, NOW + 100));
  assert.equal(older.status, 409, 'an older signature never overwrites a newer one');
  const other = await publishNet(stale, await signed({...base, cat: 587}, holderB, FP2, NOW + 200), deps(holderB, FP2, NOW + 200));
  assert.equal(other.status, 409, 'another Cat never takes the id');
  const row = raw.prepare('SELECT cat, micro, signed_at FROM njc_datanets WHERE id=?').get('jazz-calls-data');
  assert.deepEqual([row.cat, row.micro, row.signed_at], [586, 250000, NOW + 100], 'the row is the newer, own-Cat write');
  const pullOld = await pullNet(stale, 'jazz-calls-data', {at: NOW + 60, signature: await holderA.signMessage({message: pullMessage({id: 'jazz-calls-data', cat: 586}, {holder: holderA.address, epoch: FP1, at: NOW + 60})})}, deps(holderA, FP1, NOW + 100));
  assert.equal(pullOld.status, 409, 'an older pull is refused by the write');
  assert.equal(raw.prepare('SELECT pulled FROM njc_datanets WHERE id=?').get('jazz-calls-data').pulled, 0);
});

// ---- head b: the paid read ----
const sha = b => createHash('sha256').update(b).digest('hex');
function liveNet(raw, {id = 'jazz-calls-data', cat = 586, holdersOnly = 0, files = {'notes/a.md': Buffer.from('# Notes\nBTC up\n'), 'data/b.bin': Buffer.from([0, 255, 1, 2])}} = {}) {
  raw.prepare(`INSERT INTO njc_datanets(id, cat, kind, source, commit_sha, title, about, micro, holder_micro, holders_only, holder, fingerprint, signature, signed_at, pulled, updated)
    VALUES (?, ?, 'repo', 'someone/jazz-data', ?, 'Jazz market notes', '', 250000, 100000, ?, '0x', '0x', '0x', ${NOW}, 0, ${NOW})`).run(id, cat, SHA, holdersOnly);
  manifest(raw, id, SHA, {files: Object.entries(files).map(([path, b]) => ({path, size: b.length, sha256: sha(b)}))});
  for (const [path, b] of Object.entries(files)) raw.prepare('INSERT INTO njc_datanet_files(net, commit_sha, path, size, sha256, bytes) VALUES (?,?,?,?,?,?)').run(id, SHA, path, b.length, sha(b), b);
}
const settled = {st: {payer: '0xAbC0000000000000000000000000000000000001', transaction: '0x' + 'e'.repeat(64)}, paidTo: payeeOf(586), network: 'robinhood'};

test('paid read: the file is read and checked before the charge; the price, payee and register row are the City\'s', async t => {
  const {raw, db} = fresh(t); await ensureTables(db); liveNet(raw);
  const calls = [];
  const charge = async x => { calls.push(x); return settled; };
  const r = await paidRead({db, id: 'jazz-calls-data', path: 'notes/a.md', paying: true, holderOf: async () => null, charge, now: NOW});
  assert.equal(r.status, 200); assert.equal(r.body.content, '# Notes\nBTC up\n'); assert.equal(r.body.encoding, 'utf8'); assert.equal(r.body.commit, SHA);
  assert.deepEqual(r.body.untrusted, UNTRUSTED_NOTE); assert.equal(r.body.receipt.price, 0.25); assert.equal(r.body.receipt.holderPrice, false);
  assert.deepEqual(calls.map(c => [c.micro, c.payTo]), [[250000, payeeOf(586)]], 'the price and the Cat\'s payee, never from the caller');
  const row = raw.prepare('SELECT * FROM njc_datanet_reads').get();
  assert.deepEqual([row.net, row.commit_sha, row.path, row.payer, row.micro, row.score], ['jazz-calls-data', SHA, 'notes/a.md', settled.st.payer.toLowerCase(), 250000, null]);
  assert.ok(!Object.keys(row).some(k => /ip|agent|ua/i.test(k)), 'the register row stores the payer, never an IP');
  // binary files come back as base64; the holder price for a holder
  const b = await paidRead({db, id: 'jazz-calls-data', path: 'data/b.bin', paying: true, holderOf: async () => ({address: '0x1'}), charge, now: NOW});
  assert.equal(b.body.encoding, 'base64'); assert.equal(Buffer.from(b.body.content, 'base64').toString('hex'), '00ff0102'); assert.equal(calls[1].micro, 100000);
  assert.equal((await netInfo(db, 'jazz-calls-data')).reads, 2);
});

test('paid read refusals: never charged for a missing, mismatched or unlisted file; holders-only gate; unpaid asks get the offer', async t => {
  const {raw, db} = fresh(t); await ensureTables(db); liveNet(raw);
  let charges = 0; const charge = async () => { charges++; return settled; };
  const read = (extra = {}) => paidRead({db, id: 'jazz-calls-data', path: 'notes/a.md', paying: true, holderOf: async () => null, charge, now: NOW, ...extra});
  assert.equal((await read({path: '../../etc/passwd'})).status, 404); assert.equal((await read({path: null})).status, 404);
  assert.equal((await read({id: 'no-such-net'})).status, 404);
  raw.prepare("UPDATE njc_datanet_files SET bytes=? WHERE path='notes/a.md'").run(Buffer.from('# Notes\nBTC down\n'));
  assert.match((await read()).error, /checksum/, 'a changed file is refused');
  raw.prepare("DELETE FROM njc_datanet_files WHERE path='notes/a.md'").run();
  assert.match((await read()).error, /not in the City's mirror/);
  assert.equal(charges, 0, 'none of those was charged');
  // unpaid: the charge answers with its offer (a Response) and no file is read
  const offer = await paidRead({db, id: 'jazz-calls-data', path: 'data/b.bin', paying: false, holderOf: async () => null, charge: async x => new Response(JSON.stringify({x402Version: 1, accepts: [x]}), {status: 402}), now: NOW});
  assert.equal(offer.response.status, 402); assert.equal((await offer.response.json()).accepts[0].payTo, payeeOf(586));
  // a refused or failed payment is passed back as is, nothing written
  const refused = await paidRead({db, id: 'jazz-calls-data', path: 'data/b.bin', paying: true, holderOf: async () => null, charge: async () => new Response('{}', {status: 402}), now: NOW});
  assert.equal(refused.response.status, 402); assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM njc_datanet_reads').get().n, 0);
  // holders only
  const h = fresh(t); await ensureTables(h.db); liveNet(h.raw, {holdersOnly: 1});
  const gate = await paidRead({db: h.db, id: 'jazz-calls-data', path: 'data/b.bin', paying: true, holderOf: async () => null, charge, now: NOW});
  assert.equal(gate.status, 403); assert.match(gate.error, /holders/); assert.equal(charges, 0);
  assert.equal((await paidRead({db: h.db, id: 'jazz-calls-data', path: 'data/b.bin', paying: true, holderOf: async () => { throw Error('site down'); }, charge, now: NOW})).status, 403, 'a failed holder check is not a holder');
  // a pending or blocked net is not readable
  raw.prepare("UPDATE njc_datanet_manifests SET claim=0").run();
  assert.equal((await read({path: 'data/b.bin'})).status, 404, 'no claim file, no reads');
  assert.equal(readUrl('https://x.example', 'jazz-calls-data', 'a b/c.md'), 'https://x.example/x402/datanet/jazz-calls-data?path=a+b%2Fc.md');
});

// Upload nets (KB 12-05, whale room): data the holder uploads with a private key, sold per read; never a public repo.
const pushBase = {id: 'crowd-589', cat: 589, push: true, title: 'Crowd summary by JazzCat #589', about: 'Hourly summary of public agent trades.', price: '0.05'};
const body = s => new TextEncoder().encode(s);

test('upload net: the publish issues a key once (hash kept), pending until the first upload, then live with the newest snapshot', async t => {
  const {raw, db} = fresh(t);
  const control = {root: holderA.address, fingerprint: FP1};
  const r = await publishNet(db, await signed(pushBase, holderA, FP1, NOW), {control, signedBy: sig, now: NOW});
  assert.equal(r.status, 200, JSON.stringify(r)); assert.match(r.uploadKey, /^njcpk_[A-Za-z0-9_-]{43}$/);
  assert.equal(r.net.status, 'pending'); assert.equal(r.net.source, 'upload'); assert.equal(r.net.payee, payeeOf(589));
  const stored = raw.prepare('SELECT * FROM njc_datanet_push_keys').all();
  assert.equal(stored.length, 1); assert.notEqual(stored[0].key_hash, r.uploadKey, 'only the hash is kept');
  assert.equal(stored[0].key_hash, createHash('sha256').update(r.uploadKey).digest('hex'));
  const up = (key, text, at, extra = {}) => pushSnapshot(db, 'crowd-589', {key, bytes: body(text), name: 'crowd-summary.json', controlOf: async () => control, now: at, ...extra});
  assert.equal((await up('njcpk_' + 'x'.repeat(43), '{"a":1}', NOW + 10)).status, 401, 'a wrong key stores nothing');
  const first = await up(r.uploadKey, '{"markets":[{"m":"BTC","longs":3}]}', NOW + 10);
  assert.equal(first.status, 200, JSON.stringify(first));
  const info = await netInfo(db, 'crowd-589');
  assert.equal(info.status, 'live'); assert.equal(info.snapshot, first.snapshot); assert.equal(info.snapshotAt, new Date((NOW + 10) * 1000).toISOString());
  assert.deepEqual(info.files.map(f => f.path), ['crowd-summary.json']); assert.equal(info.files[0].sha256, first.sha256);
  assert.equal((await up(r.uploadKey, '{"a":2}', NOW + 100)).status, 429, 'one upload every 4 minutes');
  const leak = await up(r.uploadKey, 'note: abandon ability able about above absent absorb abstract absurd abuse access accident', NOW + 400);
  assert.equal(leak.status, 422, 'a recovery phrase is refused'); assert.equal((await netInfo(db, 'crowd-589')).snapshot, first.snapshot, 'and nothing changed');
  for (let i = 1; i <= 4; i++) assert.equal((await up(r.uploadKey, `{"n":${i}}`, NOW + 400 + i * 300)).status, 200);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM njc_datanet_manifests WHERE net='crowd-589'").get().n, 3, 'the newest three snapshots are kept');
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM njc_datanet_files WHERE net='crowd-589'").get().n, 3);
  const latest = await netInfo(db, 'crowd-589'), f = await readFile(db, latest, 'crowd-summary.json');
  assert.equal(f.status, 200); assert.equal(f.file.content, '{"n":4}', 'reads serve the newest upload');
  assert.equal((await listNets(db)).nets.some(n => n.id === 'crowd-589'), true);
});

test('upload net: the key stops when the Cat changes hands, a new signature rotates it, and the paid read serves the newest snapshot', async t => {
  const {db} = fresh(t);
  const r = await publishNet(db, await signed(pushBase, holderA, FP1, NOW), {control: {root: holderA.address, fingerprint: FP1}, signedBy: sig, now: NOW});
  const sold = await pushSnapshot(db, 'crowd-589', {key: r.uploadKey, bytes: body('{"a":1}'), controlOf: async () => ({root: holderB.address, fingerprint: FP2}), now: NOW + 10});
  assert.equal(sold.status, 403); assert.match(sold.error, /changed hands/);
  const again = await publishNet(db, await signed(pushBase, holderB, FP2, NOW + 20), {control: {root: holderB.address, fingerprint: FP2}, signedBy: sig, now: NOW + 20});
  assert.equal(again.status, 200); assert.notEqual(again.uploadKey, r.uploadKey);
  const ctl = async () => ({root: holderB.address, fingerprint: FP2});
  assert.equal((await pushSnapshot(db, 'crowd-589', {key: r.uploadKey, bytes: body('{"a":1}'), controlOf: ctl, now: NOW + 30})).status, 401, 'the old key is dead');
  const ok = await pushSnapshot(db, 'crowd-589', {key: again.uploadKey, bytes: body('{"crowd":true}'), controlOf: ctl, now: NOW + 30});
  assert.equal(ok.status, 200);
  const settled = {st: {payer: '0x' + 'ab'.repeat(20), transaction: '0x' + 'cd'.repeat(32)}, paidTo: payeeOf(589), network: 'robinhood'}, calls = [];
  const read = await paidRead({db, id: 'crowd-589', path: 'data.json', paying: true, holderOf: async () => null, charge: async x => { calls.push(x); return settled; }, now: NOW + 40});
  assert.equal(read.status, 200, JSON.stringify(read)); assert.equal(read.body.content, '{"crowd":true}'); assert.equal(read.body.snapshot, ok.snapshot);
  assert.equal(calls[0].payTo, payeeOf(589)); assert.equal(calls[0].micro, 50000);
  const repo = await publishNet(db, await signed({...pushBase, id: 'not-upload', push: undefined, repo: 'someone/x', commit: SHA}, holderB, FP2, NOW + 50), {control: {root: holderB.address, fingerprint: FP2}, signedBy: sig, now: NOW + 50});
  assert.equal(repo.uploadKey, undefined, 'a repo net has no upload key');
  assert.equal((await pushSnapshot(db, 'not-upload', {key: again.uploadKey, bytes: body('{}'), controlOf: ctl, now: NOW + 600})).status, 404);
  assert.equal(parsePublish({...pushBase, repo: 'someone/x'}).status, 400, 'an upload net is not also a repo');
});
