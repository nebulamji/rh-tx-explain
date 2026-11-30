import assert from 'node:assert/strict';
import test from 'node:test';
import {nomadRows} from './outside-work.mjs';
import {prepareNomadNodeEntry} from './scripts/nomad-node-sign.mjs';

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
