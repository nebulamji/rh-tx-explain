import test from 'node:test';
import assert from 'node:assert/strict';
import {bindZolva, catZolva, zolvaCode, setLinkCall, onchainZolva, AGENT_LINKS} from './cat-zolva.mjs';

const HOLDER = '0xaac70494b8e0a5315176cef5bf996f63a38cde2c', ID = '79aefea8-9ae5-402b-bd5a-80972635eaaa';
const facts = {cat: 589, owner: HOLDER, epoch: '2'};
const agentNamed = name => async url => ({ok: true, status: 200, json: async () => ({agent: {id: ID, userText: {name}, strategyName: 'DCA', markets: ['SPY'], paper: true, returnPct: 3, holdingReturnPct: 2, vsHoldingPts: 1}})});

test('the code is stable for the same Cat, agent, holder and epoch, and changes with any of them', async () => {
  const c = await zolvaCode({cat: 589, agentId: ID, holder: HOLDER, epoch: '2'});
  assert.match(c, /^njc-[0-9a-f]{6}$/);
  assert.equal(c, await zolvaCode({cat: 589, agentId: ID, holder: HOLDER.toUpperCase(), epoch: '2'}));
  assert.notEqual(c, await zolvaCode({cat: 589, agentId: ID, holder: HOLDER, epoch: '3'}));
});

test('bind: code first; then only an agent renamed with the code and the holder\'s signature tie', async () => {
  const now = 1_800_000_000_000;
  const first = await bindZolva({agentId: ID}, facts, {now});
  assert.match(first.next, /rename your agent/);
  const code = first.code;
  await assert.rejects(bindZolva({agentId: ID, at: now, holderSignature: '0xs'}, facts, {now, fetcher: agentNamed('SPY QQQ DCA'), verify: async () => true}), /Rename the agent/);
  await assert.rejects(bindZolva({agentId: ID, at: now, holderSignature: '0xs'}, facts, {now, fetcher: agentNamed(`JazzCat #589 ${code}`), verify: async () => false}), /not from this Cat/);
  const ok = await bindZolva({agentId: ID, at: now, holderSignature: '0xs'}, facts, {now, fetcher: agentNamed(`My bot · JazzCat #589 ${code}`), verify: async (acct, msg) => acct === HOLDER && msg === first.sign});
  assert.equal(ok.row.agent_id, ID); assert.equal(ok.row.cat, 589);
});

test('read: the tied agent\'s live record; a sale voids the tie', async () => {
  const row = {agent_id: ID, epoch: '2', holder: HOLDER, at: 5};
  const r = await catZolva(facts, {row, fetcher: agentNamed('x')});
  assert.equal(r.autoportfolio.returnPct, 3); assert.equal(r.autoportfolio.paper, true);
  const sold = await catZolva({...facts, owner: '0x' + '11'.repeat(20), epoch: '3'}, {row, fetcher: agentNamed('x')});
  assert.equal(sold.autoportfolio, null); assert.match(sold.stale.reason, /changed hands/);
});

test('link: the Cat wallet call names the agent on AgentLinks, and the read decodes it back', async () => {
  const CATW = '0xc0b60dd250e1f8baaf1011b70e1ee298b8258e06';
  const tx = setLinkCall(CATW, ID);
  assert.equal(tx.to, CATW); assert.ok(tx.data.startsWith('0x51945447' + AGENT_LINKS.slice(2).padStart(64, '0')));
  assert.ok(tx.data.includes('d8d70a33'));
  const enc = s => { const h = [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join(''); return '0x' + (32).toString(16).padStart(64, '0') + (h.length / 2).toString(16).padStart(64, '0') + h.padEnd(Math.ceil(h.length / 64) * 64, '0'); };
  assert.equal(await onchainZolva(CATW, async () => enc(ID)), ID);
  const r = await catZolva({cat: 589, owner: HOLDER, epoch: '2', rhWallet: CATW}, {rpc: async () => enc(ID),
    fetcher: async () => ({ok: true, status: 200, json: async () => ({agent: {id: ID, userText: {name: 'JazzCat #589'}, palisecAccount: {chainId: 4663, address: '0xC0B60dd250E1f8BAaf1011b70e1ee298b8258E06'}, returnPct: 1}})})});
  assert.equal(r.autoportfolio.id, ID); assert.match(r.link, /on chain/);
});
