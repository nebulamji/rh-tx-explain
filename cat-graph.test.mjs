// cat_graph / GET /cat/{N}/graph: read-only, one Cat's published row, every edge re-checked before it is served.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {catGraph, CAT_GRAPH_TOOL, GRAPH_SCHEMA} from './cat-graph.mjs';
import {phraseFor} from './find-phrases.mjs';

const PAY = '0x' + 'eb'.repeat(32), SEAL = '0x' + 'a1'.repeat(32), REL = '0x' + '46'.repeat(32), ACT = '0x' + '85'.repeat(32);
const PIECE = 'piece:' + '80'.repeat(32), HOUSE = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb';
const body = (o = {}) => JSON.stringify({schema: GRAPH_SCHEMA, cat: 1, head: 'ab'.repeat(32), holder: HOUSE, coverage: {surfaces: 6, countComplete: 4}, gaps: ['posts: no post URLs yet'], edges: [
  {type: 'made-by', from: PIECE, to: 'cat:1', tx: PAY, url: `https://robinhoodchain.blockscout.com/tx/${PAY}`, at: '2026-11-27T23:37:52Z', seq: 1, facts: {kind: 'image', model: 'seedream-4'}},
  {type: 'paid-by', from: PIECE, to: 'wallet:' + HOUSE, tx: PAY, url: `https://robinhoodchain.blockscout.com/tx/${PAY}`, seq: 2, facts: {usdg: '0.018900'}},
  {type: 'proven-by', from: PIECE, to: 'proof:' + '6b'.repeat(32), tx: PAY, url: 'https://njc-tx-explain.departmentofjazz.workers.dev/cat/1/texel', seq: 3, facts: {standard: 'texel-proof/1', check: 'npx jazzcat proof <file> img_1 ' + PAY}},
  {type: 'made-by', from: 'post:orbio:cat-1:421', to: 'cat:1', tx: null, url: 'https://njc-tx-explain.departmentofjazz.workers.dev/cat/1/record', seq: 4, facts: {seq: 421, receiptHash: '0x10'}},
  {type: 'delivered-by', from: 'job:56f7e3ad02f8', to: 'cat:1', tx: REL, url: `https://robinhoodchain.blockscout.com/tx/${REL}`, seq: 5, facts: {pay: '50000', asset: 'JAZZ', customerZero: true}},
  {type: 'acted-by', from: 'action:' + ACT, to: 'cat:1', tx: ACT, url: `https://robinhoodchain.blockscout.com/tx/${ACT}`, seq: 6, facts: {kind: 'payment', note: 'JazzCat #1 paid qHooks 6.1 USDG'}},
  // each of these is dropped when served
  {type: 'made-by', from: PIECE, to: 'cat:1', tx: null, url: null, facts: {}},                              // no proof
  {type: 'owns', from: PIECE, to: 'cat:1', tx: PAY, facts: {}},                                            // unknown edge type
  {type: 'made-by', from: '<script>', to: 'cat:1', tx: PAY, facts: {}},                                    // bad node id
  {type: 'made-by', from: PIECE, to: 'cat:1', tx: 'nope', url: 'https://evil.example/x', facts: {}},       // bad tx, url off the list
  {type: 'paid-by', from: PIECE, to: 'wallet:' + HOUSE, tx: PAY, facts: {nested: {a: 1}, ['bad key!']: 1, ok: 'x'.repeat(400)}}, // facts trimmed, kept
], ...o});
const dbWith = (row, {missing = false} = {}) => ({prepare: sql => ({bind: (...a) => ({first: async () => {
  assert.match(sql, /^SELECT body, updated_at FROM njc_cat_graph WHERE cat=\?$/, 'read-only: one SELECT');
  if (missing) throw new Error('D1_ERROR: no such table: njc_cat_graph');
  return row ? {...row, cat: a[0]} : null; }})})});

test('a published graph: every edge carries its tx or URL; bad edges and fields are dropped', async () => {
  const g = await catGraph(1, {db: dbWith({body: body(), updated_at: 1764300000})});
  assert.equal(g.published, true); assert.equal(g.schema, GRAPH_SCHEMA); assert.equal(g.cat, 1);
  assert.equal(g.edges.length, 7, 'six good edges plus the trimmed one; four dropped');
  assert.ok(g.edges.every(e => e.tx || e.url), 'every edge has its proof');
  assert.deepEqual(g.counts, {'made-by': 2, 'paid-by': 2, 'proven-by': 1, 'delivered-by': 1, 'acted-by': 1});
  const trimmed = g.edges.at(-1);
  assert.deepEqual(Object.keys(trimmed.facts), ['ok'], 'nested and odd keys dropped'); assert.equal(trimmed.facts.ok.length, 280, 'long text cut');
  assert.equal(g.edges[3].tx, null); assert.match(g.edges[3].url, /\/cat\/1\/record$/, 'a post points at the record receipt');
  assert.equal(g.holder, HOUSE); assert.deepEqual(g.coverage, {surfaces: 6, countComplete: 4});
  assert.ok(g.untrusted.includes('edges[].facts.note'), 'outside text is marked');
  assert.equal(g.updatedAt, new Date(1764300000 * 1000).toISOString());
});

test('nothing published, no table, no db: an empty graph, never an error', async () => {
  for (const g of [await catGraph(2, {db: dbWith(null)}), await catGraph(2, {db: dbWith(null, {missing: true})}), await catGraph(2, {})]) {
    assert.equal(g.published, false); assert.deepEqual(g.edges, []); assert.ok(g.note);
  }
});

test('a row for another Cat, or another schema, is refused; a bad Cat number is a 400', async () => {
  await assert.rejects(catGraph(1, {db: dbWith({body: body({cat: 2}), updated_at: 1})}), e => e.status === 503);
  await assert.rejects(catGraph(1, {db: dbWith({body: body({schema: 'other/v1'}), updated_at: 1})}), e => e.status === 503);
  await assert.rejects(catGraph(1, {db: dbWith({body: '{not json', updated_at: 1})}), e => e.status === 503);
  for (const bad of [0, 5679, 'x', -1, 1.5]) await assert.rejects(catGraph(bad, {}), e => e.status === 400, String(bad));
});

test('GET /cat/{N}/graph and the cat_graph MCP tool serve the same read; nothing else is allowed', async () => {
  const env = {QDB: dbWith({body: body(), updated_at: 1764300000})};
  const r = await worker.fetch(new Request('https://fixture.example/cat/1/graph'), env, {waitUntil() {}});
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
  const g = await r.json(); assert.equal(g.edges.length, 7);
  assert.equal((await worker.fetch(new Request('https://fixture.example/cat/1/graph', {method: 'POST', body: '{}'}), env, {waitUntil() {}})).status, 405);
  assert.equal((await worker.fetch(new Request('https://fixture.example/cat/0/graph'), env, {waitUntil() {}})).status, 400);
  const m = await (await worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'cat_graph', arguments: {cat: 1}}})}), env, {waitUntil() {}})).json();
  assert.equal(m.result.structuredContent.edges.length, 7);
  assert.equal(CAT_GRAPH_TOOL.annotations.readOnlyHint, true);
  assert.equal(phraseFor('what has my cat made')?.tools?.[0], 'cat_graph', 'find_tool sends the plain ask to cat_graph');
});
