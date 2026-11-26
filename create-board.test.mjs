// Content bounty MCP tools: listed, proxied to the site, and create_submit forwards only {nonce, signature}. Run: node create-board.test.mjs
import assert from 'node:assert/strict';
const {CREATE_TOOLS, createTool, CREATE_SIGN_RULE} = await import('./create-board.mjs');
assert.deepEqual(CREATE_TOOLS.map(t => t.name), ['create_brief', 'create_message', 'create_submit', 'create_cancel']);
for (const t of CREATE_TOOLS) { assert.equal(t.inputSchema.additionalProperties, false); assert.doesNotMatch(t.description + t.title, /Relay|Standard No|City Jobs/, 'plain public words'); }
assert.match(CREATE_SIGN_RULE, /cannot move funds/);
let url, sent;
await createTool('create_message', {wallet: '0xabc', cat: 1, output: 'vid_1', tx: '0x1', post: 'https://x.com/a/status/1', shoutout: true, x_handle: 'a'}, async (u) => { url = new URL(u); return new Response('{"nonce":"n"}'); });
assert.equal(url.pathname, '/api/create/message'); assert.equal(url.searchParams.get('cat'), '1'); assert.equal(url.searchParams.get('output'), 'vid_1'); assert.equal(url.searchParams.get('shoutout'), '1');
await createTool('create_message', {wallet: '0xabc', scene: 'city-live', output: 'img_1', tx: '0x1'}, async (u) => { url = new URL(u); return new Response('{}'); });
assert.equal(url.searchParams.get('scene'), 'city-live'); assert.equal(url.searchParams.get('cat'), null);
await createTool('create_submit', {nonce: 'n', signature: '0x1', wallet: '0xevil', payTo: '0xevil'}, async (u, i) => { url = new URL(u); sent = JSON.parse(i.body); return new Response('{"ok":true}', {status: 201}); });
assert.equal(url.pathname, '/api/create/submit'); assert.deepEqual(sent, {nonce: 'n', signature: '0x1'});
const bad = await createTool('create_cancel', {id: '../x', nonce: 'n', signature: '0x1'}); assert.equal(bad.status, 400);
console.log('PASS (content bounty tools: listed, plain words, message query, scene, submit forwards only nonce + signature, cancel id checked)');
