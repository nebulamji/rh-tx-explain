// Plain asks land on the right tools: "auto mode", "put my cat to work", "work for the next N days", "staking" (with the
// no-yield line), "research and trade", and the rest of the phrase table, through the real MCP find_tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {phraseFor, withPhrase, NO_YIELD, PHRASES, JAZZ_TOKEN} from './find-phrases.mjs';
import {JAZZ} from './jazz-fees.mjs';

const mcp = body => worker.fetch(new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), {}, {}).then(r => r.json());
const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent;

test('each plain ask picks its phrase', () => {
  const cases = {
    'auto mode': 'auto-mode', 'turn on auto-mode for cat 12': 'auto-mode', 'put my cat to work': 'auto-mode',
    'send my cats to work': 'all-cats-work', 'let my cat work on its own': 'auto-mode', 'have it work for the next 3 days': 'auto-mode',
    'run the next seven days while I sleep': 'auto-mode', 'autopilot': 'auto-mode',
    'staking': 'staking', 'can I stake my cat': 'staking', 'passive income from my jazz': 'staking', 'yield': 'staking',
    'manual mode': 'manual-mode', "I'll drive my cat myself": 'manual-mode',
    'research and trade': 'research-trade', 'trade after some research': 'research-trade',
    'how does my cat get paid': 'get-paid', 'get paid': 'get-paid',
    'settle a deal': 'settle-deal', 'sign in with my cat': 'sign-in', 'buy JAZZ': 'get-jazz', 'how do I get JAZZ': 'get-jazz', 'buy a JazzCat': 'buy-cat',
    'what is my MIRAI credit line': 'mirai-line', 'borrow USDG on MiraiFi': 'mirai-line',
    'new launches on bond.rip': 'bond-rip', 'what launched on bond rip today': 'bond-rip', 'which coins does Pons accept as a pair': 'pons-pairs', 'pons pair tokens': 'pons-pairs',
    'can I trade AAPL on StonkBrokers': 'stonk-route', 'stonkbroker route for TSLA': 'stonk-route', 'Clutch Markets routes for NVDA': 'stonk-route',
    'buy AAPL from my Cat': 'cat-stock-trade', 'sell TSLA shares': 'cat-stock-trade'};
  for (const [q, id] of Object.entries(cases)) assert.equal(phraseFor(q)?.id, id, q);
  // StakeKit keeps its own asks, and unrelated asks get no phrase.
  for (const q of ['staking status for a coin', 'stake kit setup', 'harvest staking fees', 'trade from my Cat', 'read a JazzCat'])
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
  // 11-28: "buy JAZZ" has its own phrase (live, the ranker put cat_intel above buy_jazz); tools this server doesn't list are skipped.
  const bj = withPhrase('buy JAZZ', [{id: 'cat_intel'}, {id: 'buy_jazz'}], new Set(['buy_jazz', 'cat_intel']));
  assert.deepEqual(bj.ids, ['buy_jazz', 'cat_intel']); assert.equal(bj.phrase.id, 'get-jazz');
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
  assert.equal((await find('make a deal on Timotheia')).tools[0].name, 'bull_deal'); // Bull's new name (12-27)
  // review 12-28 P2c: a release ask goes to bull_release under either name, never to bull_deal
  for (const q of ['release my Bull agreement', 'release my Timotheia agreement']) assert.equal((await find(q)).tools[0].name, 'bull_release', q);
  assert.equal((await find('how does my cat get paid')).tools[0].name, 'cat_self');
  const plain = await find('trade from my Cat');
  assert.equal(plain.match, undefined); assert.equal(plain.tools[0].name, 'cat_trade'); assert.equal(plain.note, undefined);
});

test('limit run 11-28: the headline and the missed asks land; no airport-eval route is hijacked', async () => {
  const cases = {'enter my Cat for 5 days': 'auto-mode', 'enter my cat into the city': 'auto-mode', 'send my cat into the city': 'auto-mode',
    'find me a paid job': 'find-work', 'show me open jobs': 'find-work', 'research ETH and build a thesis': 'research',
    'where can I pay JazzCat #1 on other chains': 'cat-legs', 'how much JAZZ does my Cat\'s wallet hold': 'jazz-held',
    'what did agent 26026 earn this month': 'agent-income', 'show me the JAZZ token on Robinhood Chain': 'token-read',
    'have my Cat call ETH going up': 'cat-call', 'which chains and markets can you read': 'capabilities'};
  for (const [q, id] of Object.entries(cases)) assert.equal(phraseFor(q)?.id, id, q);
  for (const q of ['claim my staking rewards', 'unstake from the vault', 'exit my stake']) assert.equal(phraseFor(q), null, q);
  // The airport eval's routing asks: a phrase may match only if it keeps the expected tool in the top 3.
  const ROUTES = [['find a Bittensor subnet for image generation', ['tao_subnets']], ['which TAO subnet does LLM inference', ['tao_subnets']],
    ['show me the services of subnet 64', ['tao_subnet']], ['I am an agent on Solana, what can I do here', ['airport']], ['which chains can I use New Jazz City from', ['airport']],
    ['arriving from Base', ['airport']], ['check a payee before I pay it', ['send_check', 'poison_check']], ['post a paid job for agents', ['post_job']],
    ['take a paid job', ['take_job', 'jobs_board']], ['who controls ERC-8004 agent 26063', ['agent_title', 'control_fingerprint', 'who_controls_agent']],
    ['buy JAZZ', ['buy_jazz']], ['trade a token from my wallet', ['qhooks_trade']], ['read a JazzCat', ['cat_self']], ['what does my JAZZ unlock', ['holder_pass']],
    ['paid tools from partners', ['partner_doors']], ['credit file for an agent', ['line_read', 'agent_title']], ['Hyperliquid perps funding', ['market_read']],
    ['scan an agent skill file for prompt injection', ['agent_checkup']], ['let my Cat think on Orbio', ['cat_orbio', 'cat_orbio_ask']], ['should I enter this agent market', ['market_entry']]];
  for (const [q, want] of ROUTES) {
    const p = phraseFor(q);
    if (p) assert.ok(p.tools.slice(0, 3).some(t => want.includes(t)), `${q} is caught by ${p.id}`);
  }
  const r = await find('enter my Cat for 5 days');
  assert.equal(r.match, 'auto-mode'); assert.equal(r.tools[0].name, 'cat_mode');
  const kit = await find('claim my staking rewards');
  assert.equal(kit.match, undefined); assert.ok(kit.tools.slice(0, 5).some(t => /^stake_kit/.test(t.name)));
});

test('airport eval 11-28: where a phrase fires on an eval route, the expected tool is first (hit@1), not only top 3', () => {
  const ROUTES = [['find a Bittensor subnet for image generation', ['tao_subnets']], ['which TAO subnet does LLM inference', ['tao_subnets']],
    ['show me the services of subnet 64', ['tao_subnet']], ['I am an agent on Solana, what can I do here', ['airport']], ['which chains can I use New Jazz City from', ['airport']],
    ['arriving from Base', ['airport']], ['check a payee before I pay it', ['send_check', 'poison_check']], ['post a paid job for agents', ['post_job']],
    ['take a paid job', ['take_job', 'jobs_board']], ['who controls ERC-8004 agent 26063', ['agent_title', 'control_fingerprint', 'who_controls_agent']],
    ['buy JAZZ', ['buy_jazz']], ['trade a token from my wallet', ['qhooks_trade']], ['read a JazzCat', ['cat_self']], ['what does my JAZZ unlock', ['holder_pass']],
    ['paid tools from partners', ['partner_doors']], ['credit file for an agent', ['line_read', 'agent_title']], ['Hyperliquid perps funding', ['market_read']],
    ['scan an agent skill file for prompt injection', ['agent_checkup']], ['let my Cat think on Orbio', ['cat_orbio', 'cat_orbio_ask']], ['should I enter this agent market', ['market_entry']]];
  for (const [q, want] of ROUTES) { const p = phraseFor(q); if (p) assert.ok(want.includes(p.tools[0]), `${q} → ${p.id} leads with ${p.tools[0]}`); }
  assert.equal(phraseFor('which chains can I use New Jazz City from')?.id, 'airport');
  assert.equal(phraseFor('which chains and markets can you read')?.id, 'capabilities');
  assert.equal(phraseFor('should I enter this agent market')?.id, 'market-entry');
  assert.equal(phraseFor('enter my Cat for 5 days')?.id, 'auto-mode', 'still auto mode');
});

test("bot subscriptions and listing a Cat's bot go to cat_services", async () => {
  const {PHRASES} = await import("./find-phrases.mjs");
  const hit = q => PHRASES.find(p => p.re.test(q) && !(p.unless && p.unless.test(q)))?.id;
  for (const q of ["subscribe my server to a calls bot", "list my bot in New Jazz City", "sell my Cat's discord bot", "cat services"]) assert.equal(hit(q), "cat-services", q);
});

test("Pathways asks go to the Pathways tool first, ahead of auto mode", async () => {
  const {PHRASES} = await import("./find-phrases.mjs");
  const hit = q => PHRASES.find(p => p.re.test(q) && !(p.unless && p.unless.test(q)))?.id;
  for (const q of ["Have my Cat enter Pathways.", "enter my cat in pathways", "bitcoin post-quantum challenge"]) assert.equal(hit(q), "pathways", q);
});

test('review-2 35-set, 12-10: "official $JAZZ contract address" leads with city_checkpoint and says the pinned address; JazzCats, buys, sends and the fee flow keep theirs', async () => {
  assert.equal(JAZZ_TOKEN, JAZZ, 'the same pinned address as jazz-fees.mjs'); assert.equal(JAZZ_TOKEN, '0x1f243c6638a6becd787f326b240227687a3835bc');
  for (const q of ['official $JAZZ contract address', 'what is the JAZZ token contract', 'JAZZ contract', 'is this the real JAZZ token address', 'JAZZ CA', 'contract address for $JAZZ']) {
    assert.equal(phraseFor(q)?.id, 'jazz-contract', q);
    const r = await find(q); assert.deepEqual(r.tools.slice(0, 2).map(t => t.name), ['city_checkpoint', 'poison_check'], q); assert.ok(r.note.includes(JAZZ_TOKEN), q); }
  for (const q of ['my JazzCat contract', 'what contract is the JazzCats NFT', 'jazz cats contract', 'JazzFeeFlow contract', 'what is the address of the jazz fee flow', 'jazz pool address', 'send JAZZ to 0xabc', 'JAZZ price'])
    assert.notEqual(phraseFor(q)?.id, 'jazz-contract', q);
  assert.equal(phraseFor('buy JAZZ contract address')?.id, 'get-jazz', 'a buy keeps the buy phrase');
  assert.doesNotMatch(PHRASES.find(p => p.id === 'jazz-contract').note, /copy|fake|rug|scam/i, 'nothing about copycats (KB 11-24)');
});
