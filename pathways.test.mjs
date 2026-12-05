import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {pathways, checkLead, PER_CAT_PER_DAY} from './pathways.mjs';

function d1() {
  const s = new DatabaseSync(':memory:');
  return {prepare: q => { const st = s.prepare(q); let args = [];
    const self = {bind: (...a) => { args = a; return self; }, run: async () => st.run(...args), first: async () => st.get(...args) ?? null, all: async () => ({results: st.all(...args)})};
    return self; }};
}
const lead = (n = 0) => ({case_id: 'legacy', pathway: 'exposed-key coins first', summary: `Coins whose public key is already on chain are the first exposed set, case ${n}.`,
  body_md: 'Any address that has spent reveals its public key. The tradeoff: freezing them is contested; what argues against it is property rights.',
  evidence: [{kind: 'url', label: 'BIP-360 draft', value: 'https://github.com/bitcoin/bips/pull/1670'}, {kind: 'analysis', label: 'count', value: 'scan of spent outputs'}]});
const json = body => ({ok: true, json: async () => body});
const fetcher = async url => String(url).endsWith('/config') ? json({end: '2026-12-18T17:00:00Z', pool_usd: 5000}) : json({cases: [{id: 'legacy', title: 'Legacy addresses'}]});

test('brief: live cases, deadline, rules and the 80/20 split', async () => {
  const b = await pathways({action: 'brief'}, {fetcher});
  assert.equal(b.closes, '2026-12-18T17:00:00Z'); assert.deepEqual(b.cases, [{id: 'legacy', title: 'Legacy addresses'}]); assert.match(b.split, /80%.*Cat.*20%/);
});

test('a Lead needs a real case, a checkable source and an honest downside', () => {
  assert.throws(() => checkLead({...lead(), case_id: 'moon'}), /case_id/);
  assert.throws(() => checkLead({...lead(), body_md: 'Coins with public keys on chain are exposed and should move first, always and forever.'}), /argues against/);
  assert.throws(() => checkLead({...lead(), evidence: [{kind: 'analysis', label: 'x', value: 'trust me'}]}), /primary source/);
  assert.throws(() => checkLead({...lead(), evidence: [{kind: 'url', value: 'http://insecure'}]}), /https/);
  assert.equal(checkLead(lead()).evidence.length, 2);
});

test('submit queues one Lead per summary per Cat, up to the daily limit; status shows them', async () => {
  const db = d1(), clock = () => Date.parse('2026-12-05T18:00:00Z');
  const r = await pathways({action: 'submit', cat: 589, lead: lead(1)}, {db, clock});
  assert.equal(r.queued, true); assert.match(r.id, /^pl_[0-9a-f]{20}$/);
  await assert.rejects(() => pathways({action: 'submit', cat: 589, lead: lead(1)}, {db, clock}), /already submitted that Lead/);
  for (let i = 2; i <= PER_CAT_PER_DAY; i++) await pathways({action: 'submit', cat: 589, lead: lead(i)}, {db, clock});
  await assert.rejects(() => pathways({action: 'submit', cat: 589, lead: lead(9)}, {db, clock}), /last 24 hours/);
  const s = await pathways({action: 'status', cat: 589}, {db, clock});
  assert.equal(s.leads.length, PER_CAT_PER_DAY); assert.equal(s.leads[0].status, 'queued');
  await assert.rejects(() => pathways({action: 'submit', cat: 0, lead: lead(1)}, {db, clock}), /JazzCat number/);
});
