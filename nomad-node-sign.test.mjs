import assert from 'node:assert/strict';
import test from 'node:test';
import {nomadRows} from './outside-work.mjs';
import {prepareNomadNodeEntry, termsRevision} from './scripts/nomad-node-sign.mjs';

test('the sealed signer refuses missing revisions before reading a key', async () => {
  const now = Date.now(), listing = 'check-one-proof', revision = '"fixture"';
  const bounty = {id: listing, title: 'Check one receipt', brief: 'Read a receipt', state: 'open',
    opens: new Date(now - 3000).toISOString(), closes: new Date(now + 300000).toISOString()};
  const [row] = await nomadRows(async () => Response.json({bounties: [bounty]}), now);
  const pin = {listing, revision, termsHash: row.termsHash, registeredWallet: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', keyFile: 'fixture'};
  const getKey = async () => { reads++; return '0'.repeat(63) + '1'; };
  let reads = 0;
  await assert.rejects(prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}), clock: () => now, getKey}), /revision/);
  assert.equal(reads, 0);
  const packet = await prepareNomadNodeEntry(pin, {
    fetcher: async () => Response.json({bounty}, {headers: {etag: revision}}), clock: () => now, getKey,
  });
  assert.equal(reads, 1);
  assert.equal(packet.body.wallet, pin.registeredWallet);
  assert.equal(packet.headers['if-match'], revision);
  assert.match(packet.body.signature, /^0x[0-9a-f]{130}$/);
});

// Nomad sends no ETag (11-30). Without one the revision is the approved terms hash, "terms-<hash>", re-checked against a
// fresh read just before signing, and no If-Match is sent. A real ETag, once Nomad sends one, is the only revision accepted.
test('without an ETag the entry pins the terms hash, re-reads it, and sends no If-Match', async () => {
  const now = Date.now(), listing = 'check-one-proof';
  const bounty = {id: listing, title: 'Check one receipt', brief: 'Read a receipt', state: 'open',
    opens: new Date(now - 3000).toISOString(), closes: new Date(now + 300000).toISOString()};
  const [row] = await nomadRows(async () => Response.json({bounties: [bounty]}), now);
  const revision = termsRevision(row.termsHash);
  assert.equal(revision, `"terms-${row.termsHash}"`);
  assert.equal(termsRevision('not-a-hash'), null);
  const pin = {listing, revision, termsHash: row.termsHash, registeredWallet: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', keyFile: 'fixture', allowUnversioned: true};
  let reads = 0;
  const getKey = async () => { reads++; return '0'.repeat(63) + '1'; };
  // Off by default: without an explicit approval for it, no ETag means no entry, before any key read.
  await assert.rejects(prepareNomadNodeEntry({...pin, allowUnversioned: undefined}, {fetcher: async () => Response.json({bounty}), clock: () => now, getKey}), /revision/);
  assert.equal(reads, 0);
  // A weak or unsupported ETag is refused, never taken as "no ETag".
  for (const etag of ['W/"abc"', 'abc', '"has space"']) {
    await assert.rejects(prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}, {headers: {etag}}), clock: () => now, getKey}), /revision/);
  }
  assert.equal(reads, 0);
  const packet = await prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}), clock: () => now, getKey});
  assert.equal(packet.headers['if-match'], undefined);
  assert.match(packet.body.signature, /^0x[0-9a-f]{130}$/);
  // A changed bounty is refused even with no ETag: the fresh read's hash no longer matches the pin.
  const changed = {...bounty, brief: 'Read two receipts'};
  await assert.rejects(prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty: changed}), clock: () => now, getKey}), /revision|terms/);
  // Once Nomad sends a real ETag, the synthetic pin no longer passes: the claim must re-read the real revision.
  await assert.rejects(prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}, {headers: {etag: '"v2"'}}), clock: () => now, getKey}), /revision/);
});

test('an entry is never signed once the bounty has closed, even if it closed during the key read', async () => {
  const now = Date.now(), listing = 'check-one-proof';
  const bounty = {id: listing, title: 'Check one receipt', brief: 'Read a receipt', state: 'open',
    opens: new Date(now - 3000).toISOString(), closes: new Date(now + 1000).toISOString()};
  const [row] = await nomadRows(async () => Response.json({bounties: [bounty]}), now);
  const pin = {listing, revision: termsRevision(row.termsHash), termsHash: row.termsHash, registeredWallet: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', keyFile: 'fixture', allowUnversioned: true};
  let t = now;
  const getKey = async () => { t = now + 5000; return '0'.repeat(63) + '1'; }; // the clock passes the close while the key is read
  await assert.rejects(prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}), clock: () => t, getKey}), /closed/);
});

test('a real ETag shaped like the terms pin is still a real ETag: If-Match goes out', async () => {
  const now = Date.now(), listing = 'check-one-proof';
  const bounty = {id: listing, title: 'Check one receipt', brief: 'Read a receipt', state: 'open',
    opens: new Date(now - 3000).toISOString(), closes: new Date(now + 300000).toISOString()};
  const [row] = await nomadRows(async () => Response.json({bounties: [bounty]}), now);
  const revision = termsRevision(row.termsHash);
  const pin = {listing, revision, termsHash: row.termsHash, registeredWallet: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf', keyFile: 'fixture'};
  const packet = await prepareNomadNodeEntry(pin, {fetcher: async () => Response.json({bounty}, {headers: {etag: revision}}), clock: () => now,
    getKey: async () => '0'.repeat(63) + '1'});
  assert.equal(packet.headers['if-match'], revision);
});
