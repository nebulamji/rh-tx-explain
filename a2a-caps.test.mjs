import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
// A D1-shaped fake: prepare(sql).bind(...).first() for the upsert, .run() for the sweep.
const d1 = () => { const m = new Map(); return {m, prepare: sql => ({bind: (...a) => ({first: async () => { if (/^INSERT INTO a2a_rate/.test(sql)) { const n = (m.get(a[0]) || 0) + 1; m.set(a[0], n); return {n}; } return null; }, run: async () => ({})})})}; };
const ctx = {waitUntil(p) { return p; }};
const msg = (text, id = 1) => JSON.stringify({jsonrpc: '2.0', id, method: 'message/send', params: {message: {role: 'user', kind: 'message', messageId: 'm' + id, parts: [{kind: 'text', text}]}}});
const post = (env, body, ip = '1.2.3.4') => worker.fetch(new Request('https://x.example/a2a', {method: 'POST', headers: {'content-type': 'application/json', 'cf-connecting-ip': ip}, body}), env, ctx).then(r => r.json());
test('A2A caps: 20 messages an hour per IP, then a -32029 with a retry time', async () => {
  const env = {QDB: d1()};
  for (let i = 0; i < 20; i++) { const r = await post(env, msg('hello', i)); assert.equal(r.result?.role, 'agent', 'message ' + i); }
  const over = await post(env, msg('hello', 21));
  assert.equal(over.error.code, -32029); assert.ok(over.error.data.retryAfterSeconds > 0);
  const other = await post(env, msg('hello', 22), '5.6.7.8');
  assert.equal(other.result?.role, 'agent', 'another sender is not limited');
});
test('A2A caps: an oversized body is refused; IPs are stored hashed', async () => {
  const env = {QDB: d1()};
  const r = await post(env, msg('x'.repeat(9000)));
  assert.equal(r.error.code, -32029); assert.match(r.error.message, /8 KB/);
  await post(env, msg('hello'));
  assert.ok([...env.QDB.m.keys()].every(k => !k.includes('1.2.3.4')), 'no raw IP in keys');
});
test('A2A caps: free samples are off without the counter store (fail closed) and the answer says so', async () => {
  const r = await post({}, msg('verdict for 0x00e25c310e9305cab0b75020bd8e9689e4586cbd'));
  assert.match(r.result.parts[0].text, /free samples are off|couldn't read/);
});
