import test from 'node:test';
import assert from 'node:assert/strict';

// The :52 warm runs in a cron invocation, often in an isolate that never served a request. The module globals used to be
// set only by fetch(), so CITY_WALLET was null there and the burns replay threw "Cannot read properties of null (reading
// 'toLowerCase')": top holders (which need fresh burns) never refreshed on the cron, all night on 11-26/27.
test('the warm in a fresh isolate: no null globals; each step recorded in lastgood:warm', async () => {
  const store = new Map();
  const USAGE = {get: async (k, o) => { const v = store.get(k); return v == null ? null : o?.type === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { store.set(k, v); }, delete: async k => { store.delete(k); }, list: async () => ({keys: [], list_complete: true})};
  const real = globalThis.fetch; globalThis.fetch = async () => { throw Error('offline in the test'); };
  try {
    const {default: worker, WARM_CRON} = await import('./worker.mjs');   // this file's own process: fetch() never ran
    const waits = [];
    await worker.scheduled({cron: WARM_CRON, scheduledTime: Date.now()}, {USAGE, CITY_WALLET: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'}, {waitUntil: p => waits.push(p)});
    await Promise.allSettled(waits);
    const w = JSON.parse(store.get('lastgood:warm'));
    assert.deepEqual(w.steps.map(s => s.warm), ['bandstand', 'holders']);
    for (const s of w.steps) assert.ok(!/toLowerCase|of null|of undefined/.test(s.error || ''), `no null-global crash: ${s.error}`);
  } finally { globalThis.fetch = real; }
});

// 12-19 (build-tickets/log-windows-10m.md): the fee history's own hourly cron. Offline, the read fails: the outcome is kept in
// lastgood:warm-fees and no fee copy is written; the cron is in wrangler.toml; the warm runs nothing else.
test('the fee cron in a fresh isolate: a failed read is recorded and never stored', async () => {
  const store = new Map();
  const USAGE = {get: async (k, o) => { const v = store.get(k); return v == null ? null : o?.type === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { store.set(k, v); }, delete: async k => { store.delete(k); }, list: async () => ({keys: [], list_complete: true})};
  const real = globalThis.fetch; globalThis.fetch = async () => { throw Error('offline in the test'); };
  try {
    const {default: worker, FEES_CRON, WARM_CRON} = await import('./worker.mjs');
    assert.equal(FEES_CRON, '25 * * * *'); assert.notEqual(FEES_CRON, WARM_CRON);
    const {readFileSync} = await import('node:fs');
    assert.match(readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8'), /crons = \[[^\]]*"25 \* \* \* \*"/);
    const waits = [];
    await worker.scheduled({cron: FEES_CRON, scheduledTime: Date.now()}, {USAGE, CITY_WALLET: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'}, {waitUntil: p => waits.push(p)});
    assert.equal(waits.length, 1, 'the fee cron runs only the fee read');
    await Promise.allSettled(waits);
    const w = JSON.parse(store.get('lastgood:warm-fees'));
    assert.equal(w.warm, 'fees'); assert.equal(w.ok, false); assert.ok(w.error);
    assert.ok(!/toLowerCase|of null|of undefined/.test(w.error), `no null-global crash: ${w.error}`);
    assert.equal(store.has('lastgood:fees'), false, 'a failed read writes no copy');
  } finally { globalThis.fetch = real; }
});
