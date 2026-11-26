import test from 'node:test';
import assert from 'node:assert/strict';
import {rank, tokens} from './search.mjs';
test('tokens: stopwords out, light stem', () => {
  assert.deepEqual(tokens('What does my JAZZ unlock?'), ['jazz', 'unlock']);
  assert.deepEqual(tokens('scraping the swaps'), ['scrap', 'swap']);
});
test('rank: rare words beat common ones; prefixes match; a name hit counts', () => {
  const docs = [{id: 'a', name: 'agent_title', text: 'read an agent: who holds it'}, {id: 'b', name: 'airport', text: 'what an agent arriving from Solana or Base can do here'},
    {id: 'c', name: 'holder_pass', text: 'what a wallet unlocks with JAZZ'}, {id: 'd', name: 'jazz_fees', text: 'JAZZ creator fees'}];
  assert.equal(rank('I am an agent on Solana, what can I do here', docs)[0].id, 'b');
  assert.equal(rank('what does my JAZZ unlock', docs)[0].id, 'c');
  assert.equal(rank('agent title', docs)[0].id, 'a');
  assert.deepEqual(rank('the of and', docs), []);
  assert.ok(!rank('jazzcat', docs).length, 'jazzcat does not match jazz');
  assert.equal(rank('natively', [{id: 'n', name: 'x', text: 'native swaps'}])[0]?.id, 'n');
});
