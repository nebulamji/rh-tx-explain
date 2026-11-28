// P4-17 places as verbs, on the one place vocabulary (places.mjs, shared with the record writer): every tool has its place,
// every MCP answer says where it happened (_meta njc/place: {id, name, map}), city_map lists the places and their verbs,
// and find_tool knows the places' words.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MAP_PLACES, PLACES, TOOL_PLACE, placeOf, withPlace, cityMap, checkPlace} from './places.mjs';
import {phraseFor} from './find-phrases.mjs';

test('every listed tool has one place, and every place is one the record writer accepts', async () => {
  const {default: worker} = await import('./worker.mjs');
  const r = await worker.fetch(new Request('https://fixture.example/mcp?full=1', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), {}, {});
  const names = (await r.json()).result.tools.map(t => t.name);
  assert.deepEqual(names.filter(n => !['find_tool', 'run_tool', 'city_map'].includes(n) && !TOOL_PLACE.has(n)), [], 'tools without a place');
  for (const id of new Set(TOOL_PLACE.values())) assert.equal(checkPlace(id), id, `${id} is in the shared vocabulary`);
  assert.equal(new Set(MAP_PLACES.map(p => p.id)).size, MAP_PLACES.length);
  assert.ok(PLACES.has('city-jobs') && PLACES.has('bank-of-music'), 'claude-1\'s ids and the desks stay');
});

test('places carry the live map\'s landmark ids; places the map doesn\'t draw say so', () => {
  assert.deepEqual(placeOf('cat_legs'), {id: 'bank-of-music', name: 'Bank of Music', map: 'bank'});
  assert.deepEqual(placeOf('take_job'), {id: 'city-jobs', name: PLACES.get('city-jobs'), map: 'gig-board'});
  assert.equal(placeOf('qhooks_trade').map, 'market'); assert.equal(placeOf('holder_pass').map, 'holders'); assert.equal(placeOf('income_read').map, 'credit');
  assert.equal(placeOf('cat_portal').map, null); assert.equal(placeOf('find_tool'), null);
  const m = cityMap();
  assert.equal(m.places.find(p => p.id === 'portal').onMap, false); assert.equal(m.places.find(p => p.id === 'city-jobs').onMap, true);
  assert.ok(m.places.every(p => p.name && Array.isArray(p.tools)));
  assert.equal(cityMap({place: 'bank'}).place.id, 'bank-of-music'); assert.equal(cityMap({place: 'Title Gate'}).place.id, 'title-gate');
  assert.equal(cityMap({place: 'the airport'}).place.id, 'airport'); assert.throws(() => cityMap({place: 'moon base'}), /No place/);
});

test('withPlace puts the place in _meta, keeps structuredContent and a tool\'s own _meta, never overwrites', () => {
  const a = withPlace({content: [], structuredContent: {ok: true}}, 'bull_deal');
  assert.deepEqual(a._meta['njc/place'], {id: 'bull-square', name: 'Bull Square', map: 'bull-square'}); assert.deepEqual(a.structuredContent, {ok: true});
  const paid = withPlace({content: [], _meta: {'x402/payment-required': {x402Version: 1}}}, 'income_read');
  assert.deepEqual(Object.keys(paid._meta).sort(), ['njc/place', 'x402/payment-required']);
  const own = {content: [], _meta: {'njc/place': 'elsewhere'}};
  assert.equal(withPlace(own, 'cat_self'), own);
  assert.equal(withPlace({content: []}, 'find_tool')._meta, undefined);
});

test('find_tool knows the places\' words: map, explore, bank, gas', () => {
  for (const [q, id] of [['explore the city', 'map'], ['show me the map', 'map'], ['where can my cat go', 'map'], ['take me to the bank', 'bank'], ['is there a gas station', 'gas']])
    assert.equal(phraseFor(q)?.id, id, q);
  assert.equal(phraseFor('Bank of Me vault audit'), null, 'Bank of Me is a partner, not the Bank of Music');
});

test('through the MCP: answers carry their place, aliases get their canonical tool\'s place, a paid challenge carries place and next', async () => {
  globalThis.fetch = async (input, init) => {
    if (!String(init?.body || '').includes('jsonrpc')) throw new TypeError('offline: ' + String(input));
    const calls = JSON.parse(init.body);
    return Response.json((Array.isArray(calls) ? calls : [calls]).map(x => ({jsonrpc: '2.0', id: x.id, result:
      x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)} :
      x.method === 'eth_call' ? '0x' + '0'.repeat(24) + 'ff122dfec6029510aa36996ec6f5a67c84d75bdb' : x.method === 'eth_getCode' ? '0x' : null})));
  };
  const {default: worker} = await import('./worker.mjs');
  const mcp = params => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params})}),
    {CITY_WALLET: '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906'}, {}).then(r => r.json()).then(j => j.result);
  const paid = await mcp({name: 'income_read', arguments: {agent: '26063'}});
  assert.equal(paid._meta['njc/place'].id, 'credit-bureau'); assert.equal(paid.structuredContent.next.wall, 'paid');
  assert.equal((await mcp({name: 'run_tool', arguments: {name: 'income_read', arguments: {agent: '26063'}}}))._meta['njc/place'].id, 'credit-bureau');
  const alias = await mcp({name: 'run_tool', arguments: {name: 'callout_score', arguments: {}}});
  assert.equal(alias._meta?.['njc/place']?.id, 'call-book', 'a legacy alias acts at its canonical tool\'s place');
  const map = await mcp({name: 'city_map', arguments: {}});
  assert.ok(map.structuredContent.places.length >= 17); assert.equal(map._meta?.['njc/place'], undefined, 'the directory has no place');
  assert.equal((await mcp({name: 'find_tool', arguments: {query: 'explore the city'}})).structuredContent.tools[0].name, 'city_map');
  const bad = await mcp({name: 'cat_self', arguments: {cat: 9999}});
  assert.equal(bad.isError, true); assert.equal(bad._meta['njc/place'].id, 'stage-door');
});
