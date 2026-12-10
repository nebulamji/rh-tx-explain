// Orbio app v2 through the real worker: the MCP lists and finds the new tools, the docs name them, and every route that
// spends a holder's balance refuses a caller who is neither the holder nor the City runtime. Synthetic chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';

const word = n => BigInt(n).toString(16).padStart(64, '0'), HOLDER = 'ff122dfec6029510aa36996ec6f5a67c84d75bdb';
// Every chain read answers: ownerOf and account() an address, the ownership epoch 3, and the control resolver a
// guarded path. Anything that is not a chain read is offline.
globalThis.fetch = async (input, init) => {
  if (!String(init?.body || '').includes('jsonrpc')) return new Response('offline', {status: 404});
  const body = JSON.parse(init.body), one = x => ({jsonrpc: '2.0', id: x.id, result:
    x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getBlockByNumber' ? {number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)}
    : x.method === 'eth_getCode' ? '0x' : x.method !== 'eth_call' ? null
    : /^0x(6352211e|246a0021)/.test(x.params[0].data) ? '0x' + word(0) .slice(0, 24) + HOLDER
    : x.params[0].data.startsWith('0x957b389a') ? '0x' + word(3)
    : '0x' + '0'.repeat(24) + HOLDER + '1'.repeat(64) + word(1) + word(1)});
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const {default: worker} = await import('./worker.mjs');
function d1(db) {
  return {prepare(sql) { const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const sqlite = new DatabaseSync(':memory:');
const env = {QDB: d1(sqlite), ORBIO_CLIENT_ID: 'orbio_app_test', ORBIO_CLIENT_SECRET: 'shh', ORBIO_TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'), ORBIO_RUNTIME_SECRET: 'runtime-secret'};
const origin = 'https://fixture.example';
const mcp = (body, q = '', headers = {}) => worker.fetch(new Request(origin + '/mcp' + q, {method: 'POST', headers, body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, {}).then(r => r.json());
const post = (path, body, headers = {}) => worker.fetch(new Request(origin + path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)}), env, {});

test('the MCP lists cat_orbio_ask and cat_orbio_tool, and find_tool finds them', async () => {
  const all = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result.tools, by = n => all.find(t => t.name === n);
  for (const n of ['cat_orbio', 'cat_orbio_ask', 'cat_orbio_tool']) assert.ok(by(n), n);
  assert.deepEqual(by('cat_orbio_tool').inputSchema.properties.name.enum, ['web.search', 'web.scrape', 'social.x.posts', 'social.x.profile', 'social.x.lookup', 'chain.read', 'text.decide', 'media.image', 'media.status', 'media.video',
    'social.accounts', 'social.post']); // the last two run only for house Cats (orbio.test.mjs)
  assert.ok(by('cat_orbio').inputSchema.properties.budget && by('cat_orbio').inputSchema.properties.credit);
  const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent.tools.map(t => t.name);
  assert.ok((await find('ask a model on orbio')).includes('cat_orbio_ask'));
  assert.ok((await find('orbio web search')).includes('cat_orbio_tool'));
  assert.ok((await find('buy CREDIT orbio budget')).includes('cat_orbio'));
  const slim = (await mcp({method: 'tools/list'})).result.tools;
  assert.ok(slim.length <= 15);
});

test('llms.txt and the OpenAPI document name the new routes', async () => {
  const llms = await (await worker.fetch(new Request(origin + '/llms.txt'), env, {})).text();
  for (const s of ['cat_orbio_ask', 'cat_orbio_tool', '/orbio/budget', '/orbio/credit?usd=', 'media.image']) assert.ok(llms.includes(s), s);
  const paths = (await (await worker.fetch(new Request(origin + '/openapi.json'), env, {})).json()).paths;
  for (const p of ['/cat/{N}/orbio/ask', '/cat/{N}/orbio/tool', '/cat/{N}/orbio/budget', '/cat/{N}/orbio/credit']) assert.ok(paths[p], p);
});

test('spend routes refuse anyone who is not the holder or the City runtime, before anything else', async () => {
  for (const [path, body] of [['/cat/7/orbio/ask', {messages: [{role: 'user', content: 'hi'}]}], ['/cat/7/orbio/tool', {name: 'web.search', arguments: {query: 'x'}}], ['/cat/7/orbio/budget', {daily: '100'}]]) {
    const r = await post(path, body), j = await r.json();
    assert.equal(r.status, 401, path); assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.ok(/Only the City's runtime or the Cat's current holder|within the last 15 minutes/.test(j.error), path + ': ' + j.error);
  }
  const wrong = await post('/cat/7/orbio/ask', {messages: [{role: 'user', content: 'hi'}]}, {authorization: 'Bearer not-the-secret'});
  assert.equal(wrong.status, 401);
  const viaMcp = (await mcp({method: 'tools/call', params: {name: 'cat_orbio_tool', arguments: {cat: 7, name: 'web.search', arguments: {query: 'x'}}}})).result;
  assert.equal(viaMcp.isError, true); assert.match(viaMcp.content[0].text, /Only the City's runtime/);
  // the runtime passes auth and is stopped only by the missing connection; nothing reached Orbio
  const rt = await post('/cat/7/orbio/tool', {name: 'web.search', arguments: {query: 'x'}}, {authorization: 'Bearer runtime-secret'});
  assert.equal(rt.status, 409); assert.match((await rt.json()).error, /no Orbio connection/);
});

test('GET /cat/N/orbio shows the budget, tools and call routes while disconnected', async () => {
  const r = await worker.fetch(new Request(origin + '/cat/7/orbio'), env, {}), s = await r.json();
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal(s.connected, false); assert.equal(s.budget.source, 'default'); assert.equal(s.budget.daily, '1.00');
  assert.ok(s.tools.includes('chain.read')); assert.match(s.calls.tool, /\/cat\/7\/orbio\/tool/); assert.ok(s.connect.sign);
  const b = await (await worker.fetch(new Request(origin + '/cat/7/orbio/budget?daily=2&monthly=20&perCall=0.5'), env, {})).json();
  assert.match(b.sign, /up to \$2\.00 a UTC day/); assert.match(b.sign, /^newjazzcity\.pages\.dev wants you to sign in with your Ethereum account:\n/);
});

test('Sets through the worker: listed and found, documented, public list hides content, plays refuse strangers', async () => {
  const all = (await mcp({method: 'tools/list'}, '?full=1&actions=on')).result.tools, sets = all.find(t => t.name === 'cat_sets');
  assert.deepEqual(sets.inputSchema.properties.set.enum, ['research', 'pulse', 'wallet', 'token', 'portrait']);
  const find = async q => (await mcp({method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}})).result.structuredContent.tools.map(t => t.name);
  assert.ok((await find('cat research a question with sources')).includes('cat_sets'));
  assert.ok((await find('autoplay a set on a schedule')).includes('cat_sets'));
  const llms = await (await worker.fetch(new Request(origin + '/llms.txt'), env, {})).text();
  for (const s of ['cat_sets', '/sets/autoplay', '/sets/read']) assert.ok(llms.includes(s), s);
  const paths = (await (await worker.fetch(new Request(origin + '/openapi.json'), env, {})).json()).paths;
  for (const p of ['/cat/{N}/sets', '/cat/{N}/sets/{set}', '/cat/{N}/sets/read', '/cat/{N}/sets/autoplay']) assert.ok(paths[p], p);
  const r = await worker.fetch(new Request(origin + '/cat/7/sets'), env, {}), s = await r.json();
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal(s.sets.length, 5); assert.deepEqual(s.played, []); assert.ok(s.sign);
  const play = await post('/cat/7/sets/research', {args: {question: 'q?'}});
  assert.equal(play.status, 401); assert.match((await play.json()).error, /Only the City's runtime or the Cat's current holder/);
  const rt = await post('/cat/7/sets/research', {args: {question: 'q?'}}, {authorization: 'Bearer runtime-secret'});
  assert.equal(rt.status, 409); assert.match((await rt.json()).error, /no Orbio connection/);
  const read = await post('/cat/7/sets/read', {id: 'x'});
  assert.equal(read.status, 401);
  const ap = await (await worker.fetch(new Request(origin + '/cat/7/sets/autoplay?set=pulse&every=daily&args=' + encodeURIComponent('{"query":"jazz"}')), env, {})).json();
  assert.match(ap.sign, /plays the pulse set on my own Orbio balance every daily/); assert.match(ap.sign, /\n- urn:njc:args:0x[0-9a-f]{64}/);
});

test('x402 set sales: no offer is a 404 before any payment; with one, the 402 asks the offer price and holder perks never apply', async () => {
  const none = await worker.fetch(new Request(origin + '/x402/set?cat=7&set=research&question=q'), env, {});
  assert.equal(none.status, 404);
  const text = await (await worker.fetch(new Request(origin + '/cat/7/sets/offer?set=research&price=0.50'), env, {})).json();
  const fp = /urn:njc:control:(0x[0-9a-f]{64})/.exec(text.sign)[1];
  const {OFFERS_SQL, CLAIMS_SQL} = await import('./orbio-sets.mjs'); sqlite.exec(OFFERS_SQL); sqlite.exec(CLAIMS_SQL);
  const {GRANTS_SQL} = await import('./orbio.mjs'); sqlite.exec(GRANTS_SQL);
  sqlite.prepare("INSERT INTO njc_orbio_offers(cat,name,holder,fingerprint,epoch,price,at) VALUES (7,'research',?,?,'3',500000,?)").run('0x' + HOLDER, fp, Math.floor(Date.now() / 1000));
  const bad = await worker.fetch(new Request(origin + '/x402/set?cat=7&set=research'), env, {});
  assert.equal(bad.status, 400);
  const off = await worker.fetch(new Request(origin + '/x402/set?cat=7&set=research&question=q'), env, {});
  assert.equal(off.status, 409, 'not connected to Orbio: refused before any 402');
  sqlite.prepare("INSERT INTO njc_orbio_grants(cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at) VALUES (7,?,?,'3',NULL,'x','sealed',?,0,?)").run('0x' + HOLDER, fp, Math.floor(Date.now() / 1000) + 3600, Math.floor(Date.now() / 1000));
  const r = await worker.fetch(new Request(origin + '/x402/set?cat=7&set=research&question=q', {headers: {'x-jazz-holder': '0x' + HOLDER + '.1795600000.0x' + 'ab'.repeat(65)}}), env, {});
  assert.equal(r.status, 402);
  const j = await r.json();
  assert.equal(j.accepts[0].maxAmountRequired, '500000');
  assert.equal(j.alternatives, undefined, 'no token-payment alternatives for a sold set');
  const list = await (await worker.fetch(new Request(origin + '/cat/7/sets'), env, {})).json();
  assert.deepEqual(list.forSale.map(o => o.price), ['0.50']);
  // a payer with a sale already running is refused before the payment is even verified
  const from = '0x' + 'e'.repeat(40);
  sqlite.prepare('INSERT INTO njc_orbio_sale_claims(cat,payer,at) VALUES (7,?,?)').run(from, Math.floor(Date.now() / 1000));
  const busy = await worker.fetch(new Request(origin + '/x402/set?cat=7&set=research&question=q', {headers: {'x-payment': btoa(JSON.stringify({x402Version: 1, payload: {authorization: {from}}}))}}), env, {});
  assert.equal(busy.status, 409); assert.match((await busy.json()).error, /already running/);
});

test('the brief lists every kind of signature and what each allows, including the EIP-712 grants (security audit F25/F26, 11-27)', async () => {
  const brief = await (await worker.fetch(new Request(origin + '/llms.txt'), env, {})).text();
  assert.ok(brief.includes('New Jazz City asks you to sign only these, and each one says what it allows:'));
  assert.ok(brief.includes('Sign-In with Ethereum (EIP-4361) from newjazzcity.pages.dev') && brief.includes('"This signature cannot move funds", and it can\'t.'));
  for (const kind of ['AgentGrant', 'CatWalletGuard', 'AgentWalletSet', 'EIP-3009 TransferWithAuthorization']) assert.ok(brief.includes(kind), kind);
  assert.ok(brief.includes('a token contract\'s transfer or approve on it can move that token'), 'the guard grant warns about token targets');
  assert.ok(brief.includes("New Jazz City never gives an agent open permission on a Cat's wallet."));
  assert.ok(brief.includes('Never a private key or seed phrase. Anything else in our name is not ours.'));
  assert.ok(!brief.includes('only three kinds of things'), 'the old, incomplete promise is gone');
  assert.ok(!brief.includes('never ask an agent or a person to sign anything except'));
});

// group-lab 12-09: the City runtime's backup brain answers a failed plain ask, never a private one (even a malformed flag).
test('the runtime backup brain never answers an ask that names private', async () => {
  let ran = 0; const ai = {run: async () => { ran++; return {response: 'backup answer'}; }};
  const ask = body => worker.fetch(new Request(origin + '/cat/9/orbio/ask', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer runtime-secret'},
    body: JSON.stringify(body)}), {...env, AI: ai}, {});
  const plain = await ask({messages: [{role: 'user', content: 'hi'}]});
  assert.equal(plain.status, 200); assert.equal((await plain.json()).via, 'city-brain'); assert.equal(ran, 1, 'a plain failed ask falls back (Cat #9 has no connection)');
  for (const p of [true, 'yes', false]) {
    const r = await ask({private: p, messages: [{role: 'user', content: 'hi'}]});
    assert.notEqual(r.status, 200, `private: ${JSON.stringify(p)} is not answered`); assert.notEqual((await r.json()).via, 'city-brain');
  }
  assert.equal(ran, 1, 'the backup model never saw a private prompt');
  // qvault 12-09: backup: false gets the Orbio refusal itself (here: no connection), so the caller can say what happened and
  // answer through its own meter; any other backup value keeps today's fallback
  const off = await ask({backup: false, messages: [{role: 'user', content: 'hi'}]}), j = await off.json();
  assert.notEqual(off.status, 200); assert.equal(typeof j.error, 'string'); assert.equal(j.answer, undefined); assert.notEqual(j.via, 'city-brain'); assert.equal(ran, 1, 'no backup call');
  for (const v of [true, 'false', 0, null]) assert.equal((await (await ask({backup: v, messages: [{role: 'user', content: 'hi'}]})).json()).via, 'city-brain', `backup: ${JSON.stringify(v)}`);
  assert.equal(ran, 5);
});

// KB 12-09, nothing built with Llama: the backup brain and the guard run on DeepSeek V4.1 Flash, which answers only in the
// OpenAI shape (choices[0].message.content). The backup answer is read from it, and the model is never a Llama.
test('the runtime backup brain runs on DeepSeek and reads its answer from the OpenAI shape', async () => {
  const seen = []; const ai = {run: async (model, input) => { seen.push([model, input.chat_template_kwargs?.thinking]); return {choices: [{message: {content: ' backup from choices '}}], usage: {prompt_tokens: 9, completion_tokens: 3}}; }};
  const r = await worker.fetch(new Request(origin + '/cat/9/orbio/ask', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer runtime-secret'},
    body: JSON.stringify({messages: [{role: 'user', content: 'hi'}]})}), {...env, AI: ai}, {});
  const j = await r.json(); assert.equal(r.status, 200); assert.equal(j.via, 'city-brain'); assert.equal(j.answer, 'backup from choices');
  assert.deepEqual(seen, [['@cf/deepseek-ai/deepseek-v4.1-flash-1017', false]]); assert.doesNotMatch(j.model, /llama/i);
  const {modelText} = await import('./worker.mjs');
  assert.equal(modelText({response: 'a'}), 'a'); assert.equal(modelText({choices: [{message: {content: 'b'}}]}), 'b'); assert.deepEqual(modelText({response: {reply: 'c'}}), {reply: 'c'}); assert.equal(modelText(null), null);
});
