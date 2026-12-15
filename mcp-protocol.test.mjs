// tg-4d deep review §10 nits: a JSON-RPC batch gets an answer (a clear refusal), never a silent 202; initialize answers
// with a protocol version the server supports, never whatever string the client sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {MCP_VERSIONS} from './worker.mjs';
const post = body => worker.fetch(new Request('https://example.com/mcp', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}), {}, {waitUntil: () => {}});
test('a JSON-RPC batch is refused with an answer, not dropped', async () => {
  const r = await post([{jsonrpc: '2.0', id: 1, method: 'tools/list'}, {jsonrpc: '2.0', id: 2, method: 'tools/list'}]);
  assert.notEqual(r.status, 202);
  const j = await r.json(); assert.equal(j.error?.code, -32600); assert.match(j.error.message, /one request per POST/);
});
test('initialize echoes only a supported protocol version', async () => {
  const ok = await (await post({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26'}})).json();
  assert.equal(ok.result.protocolVersion, '2025-03-26');
  const odd = await (await post({jsonrpc: '2.0', id: 2, method: 'initialize', params: {protocolVersion: '1999-01-01-made-up'}})).json();
  assert.ok(MCP_VERSIONS.includes(odd.result.protocolVersion), 'answers with its own version: ' + odd.result.protocolVersion);
});

test('the initial instructions, catalog, City brief and llms.txt lead with holder work and pairing', async () => {
  const rpc = async (method, params) => (await (await post({jsonrpc: '2.0', id: 1, method, params})).json()).result;
  const instructions = (await rpc('initialize', {protocolVersion: '2025-06-18'})).instructions;
  const tools = (await rpc('tools/list')).tools;
  assert.equal(tools[0].name, 'njc_self');
  const self = await rpc('tools/call', {name: 'njc_self', arguments: {}});
  const {brief, holder} = self.structuredContent;
  assert.equal(self.content[0].text, brief);
  assert.equal(instructions, brief);
  const llms = await (await worker.fetch(new Request('https://example.com/llms.txt'), {}, {})).text();
  const briefPage = await (await worker.fetch(new Request('https://example.com/njc.md'), {}, {})).text();
  assert.equal(briefPage, instructions);
  assert.match(instructions, /^# Jazz\.Bot/);
  assert.doesNotMatch([instructions, llms, JSON.stringify(tools)].join('\n'), /New Jazz City/i);
  assert.ok(llms.startsWith(brief));
  for (const text of [instructions, tools[0].description]) {
    assert.match(text, /^(?:# Jazz\.Bot\n\n)?Hold a JazzCat NFT/);
    assert.match(text, /activate it, set its limits, and enroll it in the City/i);
    assert.ok(text.indexOf(holder.pair) < text.indexOf('Anyone can'));
    for (const tool of holder.tools) {
      assert.ok(tool.needsPairing);
      assert.ok(!text.includes(tool.name));
      assert.ok(tools[0]._meta.holderTools.some(entry => entry.name === tool.name && entry.needsPairing));
      assert.ok(!tools.some(publicTool => publicTool.name === tool.name), 'paired tools belong to the holder server');
    }
  }
  assert.match(holder.setupForAgent, /--bearer-token-env-var JAZZCAT_HOLDER_TOKEN/);
  assert.match(brief, /fake USDG/);
  assert.equal(holder.server, 'https://newjazzcity.pages.dev/mcp');
  assert.match(briefPage, /Usage counts.*temporary caller hashes for the current UTC date and the previous two/);
  assert.match(briefPage, /For holder setup, send people to the public pairing page, including when they ask how their Cat can take a job/);
  for (const reply of [self, llms, instructions, tools[0]]) assert.doesNotMatch(JSON.stringify(reply), /npx jazzcat connect [^"\s]+ --holder/);
  for (const text of [instructions, tools[0].description, self.content[0].text]) {
    assert.doesNotMatch(text, /cat_self|enroll_cat|cat_mode|--holder|Authorization:|\/mcp/);
    assert.match(text, /What can my Cat do\?/);
    assert.match(text, /ask “Which Cat\?” or offer to look up/);
    assert.match(text, /Never search local files/);
    assert.match(text, /Leave trading, credit and staking out of the first answer/);
    assert.match(text, /endpoints, query strings/);
    assert.match(text, /Eastern Time.*12-hour/);
  }
  const answer = await rpc('tools/call', {name: 'find_tool', arguments: {query: 'What can I do with New Jazz City?'}});
  const found = answer.structuredContent ?? JSON.parse(answer.content[0].text);
  assert.equal(found.tools[0].name, 'njc_self');
  assert.match(found.note, /Never search local files.*Eastern Time/);
});
