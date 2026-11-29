// agent_title freshness (slime's review, P0-2d): a stored title older than 6 h is read again live (?fresh=1); if the live
// read fails, the stored one comes back with stale: true and a warning, never passed off as current. The site is faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTitle, TITLE_MAX_AGE_MIN} from './agent-title.mjs';
const base = {schema: 'njc-agent-title/v1', chainId: 4663, agentId: 26026};
const fake = (stored, live) => { const seen = []; const fetcher = async url => { seen.push(String(url));
  const fresh = String(url).includes('fresh=1'); const body = fresh ? live : stored;
  if (!body) return new Response('busy', {status: 503, headers: {'content-type': 'text/plain'}});
  return new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}}); }; return {fetcher, seen}; };
test('a fresh stored title is served as is', async () => {
  const f = fake({...base, stored: {observedAt: 'x', ageMinutes: 30, refreshing: false}}, null);
  const t = await agentTitle({id: 26026}, f); assert.equal(f.seen.length, 1); assert.equal(t.stale, undefined); assert.equal(t.freshness.ageMinutes, 30);
});
test('an old stored title is read again live', async () => {
  const f = fake({...base, stored: {observedAt: '2026-11-26T15:01:32Z', ageMinutes: 1977, refreshing: true}}, {...base, observedAt: '2026-11-27T23:58:57Z'});
  const t = await agentTitle({id: 26026}, f);
  assert.equal(f.seen.length, 2); assert.match(f.seen[1], /fresh=1/); assert.equal(t.freshness.refreshed, true); assert.equal(t.observedAt, '2026-11-27T23:58:57Z'); assert.equal(t.stale, undefined);
});
test('an old title whose live read fails comes back marked stale, loudly', async () => {
  const f = fake({...base, stored: {observedAt: '2026-11-26T15:01:32Z', ageMinutes: 1977, refreshing: true}}, null);
  const t = await agentTitle({id: 26026}, f);
  assert.equal(t.stale, true); assert.match(t.warning, /33 hours old and the live refresh has not produced a complete title yet/); assert.equal(t.freshness.stale, true);
  assert.match(t.next.do, /Retry agent_title before relying/);
  assert.ok(Object.keys(t).indexOf('stale') < Object.keys(t).indexOf('schema'), 'the warning comes first');
});
test('the threshold is 6 hours', () => assert.equal(TITLE_MAX_AGE_MIN, 360));

test('market_entry: a title refreshed during the call is fresh, not stale (Codex #239)', async () => {
  const {titleView} = await import('./market-entry.mjs');
  const now = Date.parse('2026-11-28T00:10:00Z');
  const v = titleView({schema: 'njc-agent-title/v1', agentId: 26026, observedAt: '2026-11-28T00:10:16Z', freshness: {refreshed: true}}, now);
  assert.equal(v.ageMinutes, 0); assert.equal(v.fresh, true);
  const replay = titleView({schema: 'njc-agent-title/v1', agentId: 26026, observedAt: '2026-11-28T00:10:16Z'}, now);
  assert.equal(replay.ageMinutes, null, 'a future time without a live refresh is still not trusted');
  const far = titleView({schema: 'njc-agent-title/v1', agentId: 26026, observedAt: '2026-11-28T01:00:00Z', freshness: {refreshed: true}}, now);
  assert.equal(far.ageMinutes, null, 'more than 10 minutes ahead is not trusted');
});
