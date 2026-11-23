import test from 'node:test';
import assert from 'node:assert/strict';
import {canonical, checkpointHash, cityCheckpoint, controlFingerprint, standards, checkpointCall, CHECKPOINT, CHECKPOINT_TOOLS, RESOLVER} from './checkpoint.mjs';

const G = '0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2', ROOT = '0xb7e507034618e122aef4a032d1678453b3c9f60b';
const FP = '0xb342dc1aa870e8619945cf3bd171c5ddabf6983348c71173a2934b825f2e4511';
// controlOf(Genesis, 1) as read from Robinhood Chain on 2026-11-23: (root, fingerprint, depth 0, guarded)
const CONTROL = '0x' + ROOT.slice(2).padStart(64, '0') + FP.slice(2) + '0'.repeat(64) + '0'.repeat(63) + '1';

test('canonical JSON sorts keys at every depth and drops whitespace', () => {
  assert.equal(canonical({b: [2, {d: 1, c: 'x'}], a: null, e: true}), '{"a":null,"b":[2,{"c":"x","d":1}],"e":true}');
  assert.equal(canonical({k: 'é "q"'}), '{"k":"é \\"q\\""}');
});

test('the manifest hash matches the one computed outside this worker', async () => {
  // python3: hashlib.sha256(json.dumps(m, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode())
  assert.equal(await checkpointHash(), 'a607fffec3a677fb2df2ed47c90302a6e09e6c2172e28ae91cffdf6087055896');
});

test('city_checkpoint returns the whole manifest or one section, with its hash and source', async () => {
  const all = await cityCheckpoint();
  assert.equal(all.manifest.chainId, 4663); assert.match(all.source, /new-jazz-city\/blob\/main\/checkpoint\/2026-11-23\.json$/);
  const c = await cityCheckpoint({section: 'contracts'});
  assert.equal(c.manifest, undefined); assert.equal(c.contracts.length, CHECKPOINT.contracts.length); assert.equal(c.sha256, all.sha256);
  await assert.rejects(cityCheckpoint({section: 'secrets'}), /section is one of/);
});

test('control_fingerprint decodes the resolver answer and asks the 0x8955 instance', async () => {
  let seen;
  const rpc = async calls => { seen = calls; return [CONTROL]; };
  const r = await controlFingerprint({collection: G, tokenId: '1'}, {rpc});
  assert.equal(seen[0][1][0].to, RESOLVER); assert.ok(seen[0][1][0].data.startsWith('0x8127a896'));
  assert.equal(r.root, ROOT); assert.equal(r.fingerprint, FP); assert.equal(r.depth, 0); assert.equal(r.guarded, true);
  assert.deepEqual(r.subject, {collection: G.toLowerCase(), tokenId: '1'});
});

test('control_fingerprint by agent id uses controlOfAgent; evaluator adds Rule R', async () => {
  let seen;
  const r = await controlFingerprint({agentId: '26063'}, {rpc: async calls => { seen = calls; return [CONTROL]; }});
  assert.ok(seen[0][1][0].data.startsWith('0x3cfd6383')); assert.equal(seen.length, 1); assert.deepEqual(r.subject, {agentId: '26063'});
  const e = await controlFingerprint({collection: G, tokenId: '1', evaluator: '0x' + 'c'.repeat(40)}, {rpc: async calls => { seen = calls; return [CONTROL, '0x' + '0'.repeat(63) + '1']; }});
  assert.ok(seen[1][1][0].data.startsWith('0x95e60ee0')); assert.equal(e.independent.independent, true);
});

test('control_fingerprint refuses bad input and says so when the chain does not answer', async () => {
  const rpc = async () => [null];
  await assert.rejects(controlFingerprint({}, {rpc}), /collection/);
  await assert.rejects(controlFingerprint({collection: '0x12', tokenId: '1'}, {rpc}), /collection/);
  await assert.rejects(controlFingerprint({agentId: '7', evaluator: '0x' + 'c'.repeat(40)}, {rpc}), /evaluator/);
  await assert.rejects(controlFingerprint({collection: G, tokenId: '1'}, {rpc}), /did not answer/);
});

test('standards and the tool list stay in step with the manifest', async () => {
  const s = standards().standards[0];
  assert.equal(s.no, 1); assert.equal(s.license, 'CC0'); assert.ok(s.onChain.includes(RESOLVER) || s.onChain.map(a => a.toLowerCase()).includes(RESOLVER));
  assert.deepEqual(CHECKPOINT_TOOLS.map(t => t.name), ['city_checkpoint', 'control_fingerprint', 'standards']);
  for (const t of CHECKPOINT_TOOLS) assert.equal(t.inputSchema.additionalProperties, false);
  assert.equal((await checkpointCall('standards', {}, {rpc: null})).standards.length, 1);
  await assert.rejects(checkpointCall('nope', {}, {rpc: null}), /Unknown tool/);
});
