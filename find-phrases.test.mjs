// Plain asks land on the right tools: "auto mode", "put my cat to work", "work for the next N days", "staking" (with the
// no-yield line), "research and trade", and the rest of the phrase table, through the real MCP find_tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {phraseFor, withPhrase, NO_YIELD, PHRASES} from './find-phrases.mjs';

const mcp = body => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), {}, {}).then(r => r.json());
const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent;

test('each plain ask picks its phrase', () => {
  const cases = {
    'auto mode': 'auto-mode', 'turn on auto-mode for cat 12': 'auto-mode', 'put my cat to work': 'auto-mode',
    'send my cats to work': 'auto-mode', 'let my cat work on its own': 'auto-mode', 'have it work for the next 3 days': 'auto-mode',
    'run the next seven days while I sleep': 'auto-mode', 'autopilot': 'auto-mode',
    'staking': 'staking', 'can I stake my cat': 'staking', 'passive income from my jazz': 'staking', 'yield': 'staking',
    'manual mode': 'manual-mode', "I'll drive my cat myself": 'manual-mode',
    'research and trade': 'research-trade', 'trade after some research': 'research-trade',
    'how does my cat get paid': 'get-paid', 'get paid': 'get-paid',
    'settle a deal': 'settle-deal', 'sign in with my cat': 'sign-in'};
  for (const [q, id] of Object.entries(cases)) assert.equal(phraseFor(q)?.id, id, q);
  // StakeKit keeps its own asks, and unrelated asks get no phrase.
  for (const q of ['staking status for a coin', 'stake kit setup', 'harvest staking fees', 'buy JAZZ', 'trade from my Cat', 'read a JazzCat'])
    assert.equal(phraseFor(q), null, q);
});

test('the no-yield line is the house wording, and no note promises a return', () => {
  assert.match(NO_YIELD, /not staking/); assert.match(NO_YIELD, /access, never a payout/);
  for (const p of PHRASES) assert.doesNotMatch(p.note, /\b(apy|apr|returns?|profit|guarantee|alpha|ape)\b/i, p.id);
});

test('phrase tools come first, unknown tools are skipped, the ranker fills the rest without repeats', () => {
  const {ids, phrase} = withPhrase('auto mode', [{id: 'jobs_board'}, {id: 'bull_deal'}, {id: 'cat_sets'}], new Set(['cat_sets', 'cat_orbio', 'jobs_board', 'take_job', 'bull_deal']));
  assert.deepEqual(ids, ['cat_sets', 'cat_orbio', 'jobs_board', 'take_job', 'bull_deal']);
  assert.equal(phrase.id, 'auto-mode');
  assert.deepEqual(withPhrase('buy JAZZ', [{id: 'buy_jazz'}], new Set(['buy_jazz'])), {ids: ['buy_jazz'], phrase: null});
});

test('through the MCP: auto mode, put my cat to work and next N days lead with the Cat\'s own tools and the note', async () => {
  for (const q of ['auto mode', 'put my cat to work', 'work for the next 5 days']) {
    const r = await find(q), names = r.tools.map(t => t.name);
    assert.equal(r.match, 'auto-mode', q);
    assert.deepEqual(names.slice(0, 3), ['cat_mode', 'cat_sets', 'cat_orbio'], q); // cat_mode leads once it is listed
    assert.ok(names.includes('jobs_board') && names.includes('take_job'), q);
    assert.match(r.note, /stops when the Cat sells/);
    assert.ok(names.length <= 8 && new Set(names).size === names.length);
  }
});

test('through the MCP: staking leads with auto mode and says it pays nothing; StakeKit asks still find StakeKit', async () => {
  const r = await find('staking');
  assert.equal(r.match, 'staking'); assert.ok(r.note.startsWith(NO_YIELD));
  assert.equal(r.tools[0].name, 'cat_mode'); assert.ok(r.tools.some(t => t.name === 'holder_pass'));
  const kit = await find('staking status for a coin');
  assert.equal(kit.match, undefined); assert.ok(kit.tools.some(t => t.name === 'stake_kit_status'));
});

test('through the MCP: research and trade, settle a deal, get paid', async () => {
  const rt = await find('research and trade');
  assert.deepEqual(rt.tools.slice(0, 2).map(t => t.name), ['cat_sets', 'cat_trade']); assert.match(rt.note, /nothing trades on its own/);
  assert.equal((await find('settle a deal')).tools[0].name, 'bull_deal');
  assert.equal((await find('how does my cat get paid')).tools[0].name, 'cat_self');
  const plain = await find('trade from my Cat');
  assert.equal(plain.match, undefined); assert.equal(plain.tools[0].name, 'cat_trade'); assert.equal(plain.note, undefined);
});
