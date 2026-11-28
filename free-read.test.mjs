// tg-4d deep review §10.4: over MCP a paid tool honours the holder key (x-jazz-holder on the MCP request), after the guard
// perk, as over HTTP. A check still running past its budget answers PENDING and gives back a read it takes later; a free
// read that throws or comes back incomplete is given back (§9.11).
import test from 'node:test';
import assert from 'node:assert/strict';
import {freeRead} from './free-read.mjs';
const later = (v, ms) => new Promise(r => setTimeout(() => r(v), ms));
const base = over => {
  const back = [];
  return {back, opts: {guard: async () => null, holder: async () => null, run: async () => ({ok: true}), incomplete: r => r.missing != null,
    guardPaid: g => ({paidWith: 'holder-guard', holder: g.wallet}), holderPaid: h => ({paidWith: 'holder', holder: h.address, tier: h.tier}),
    refundGuard: g => back.push('guard:' + g.wallet), refundHolder: h => back.push('holder:' + h.address), budgetMs: 50, ...over}};
};
test('no perk and no holder key: null, so the caller is asked to pay', async () => {
  const {opts} = base({}); assert.equal(await freeRead(opts), null);
});
test('the holder key reads free over MCP when there is no guard perk', async () => {
  const {opts, back} = base({holder: async () => ({address: '0xh', tier: 'Member', left: 19, day: 'd'})});
  assert.deepEqual(await freeRead(opts), {result: {ok: true, payment: {paidWith: 'holder', holder: '0xh', tier: 'Member'}}});
  assert.deepEqual(back, []);
});
test('the guard perk comes first; the holder key is not spent then', async () => {
  let holderCalls = 0;
  const {opts} = base({guard: async () => ({wallet: '0xg', day: 'd'}), holder: async () => { holderCalls++; return {address: '0xh'}; }});
  assert.equal((await freeRead(opts)).result.payment.paidWith, 'holder-guard'); assert.equal(holderCalls, 0);
});
test('a failed or incomplete free read is given back', async () => {
  const a = base({holder: async () => ({address: '0xh', day: 'd'}), run: async () => { throw new Error('node down'); }});
  assert.deepEqual(await freeRead(a.opts), {error: 'node down', freeReadReturned: true}); assert.deepEqual(a.back, ['holder:0xh']);
  const b = base({guard: async () => ({wallet: '0xg', day: 'd'}), run: async () => ({missing: ['history']})});
  assert.deepEqual(await freeRead(b.opts), {incomplete: {missing: ['history']}, freeReadReturned: true}); assert.deepEqual(b.back, ['guard:0xg']);
});
test('a slow check answers PENDING, and a read it takes after that is given back', async () => {
  const a = base({holder: () => later({address: '0xh', day: 'd'}, 120)});
  assert.deepEqual(await freeRead(a.opts), {pending: true});
  await later(null, 150); assert.deepEqual(a.back, ['holder:0xh'], 'the late read is returned, never spent without an answer');
  const b = base({guard: () => later(null, 120)});
  assert.deepEqual(await freeRead(b.opts), {pending: true});
  await later(null, 150); assert.deepEqual(b.back, [], 'nothing taken, nothing to give back');
});
test('Codex #268: the late check and its refund are registered with waitUntil (a Worker may stop after the response)', async () => {
  const kept = [];
  const a = base({holder: () => later({address: '0xh', day: 'd'}, 120), waitUntil: p => kept.push(p)});
  assert.deepEqual(await freeRead(a.opts), {pending: true});
  assert.equal(kept.length, 1, 'one promise registered'); assert.deepEqual(a.back, [], 'not yet given back when PENDING answers');
  await kept[0]; assert.deepEqual(a.back, ['holder:0xh'], 'the registered promise covers the refund itself');
});
test('a check that throws is treated as no perk', async () => {
  const {opts} = base({guard: async () => { throw new Error('rpc'); }, holder: async () => { throw new Error('rpc'); }});
  assert.equal(await freeRead(opts), null);
});

// End to end over the worker's MCP door: a paid tool called with no holder key and no perk still asks to pay (unchanged),
// and the holder-key path is reached only when the MCP request carries x-jazz-holder.
test('worker MCP: a paid tool without a key or perk still returns the payment terms', async () => {
  const {default: worker} = await import('./worker.mjs');
  const r = await worker.fetch(new Request('https://example.com/mcp', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'usdg_ledger', arguments: {address: '0x' + '1'.repeat(40)}}})}), {}, {waitUntil: () => {}});
  const j = await r.json(); const t = JSON.stringify(j);
  assert.ok(/paymentRequired|Cannot resolve the receiver/.test(t), t.slice(0, 300));
});
