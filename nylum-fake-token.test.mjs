// The fake NYLUM token (the Nylum team confirmed on 2026-12-28 that it is not theirs): its one contract is flagged on every
// reader of the blocklist, in any letter case, worded as a team-confirmed fake (never the poison watcher's, never "sent to
// wallets", never "the real USDG"). The symbol is not reserved: another NYLUM contract is not flagged. The poison watcher's
// entries and their wording are unchanged. Synthetic chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {BLOCKLIST, listed, teamFake, listName} from './blocklist.mjs';
import {fakeToken, flagHolding, warningLine} from './fake-tokens.mjs';
import {tradeRefusal} from './trade-guard.mjs';
import {blockedSendVerdict, sendCheck, poisonCheck} from './poison.mjs';
import {lookalike} from './charts-live.mjs';
import {anyCoin} from './token-pay.mjs';
import worker, {explainWarnings} from './worker.mjs';

const NYLUM = '0x25cda400e005d0c0b5ffb7f7427e8582a2c8100d', MIXED = '0x25CdA400E005d0C0B5fFB7F7427E8582a2c8100D';
const UPPER = '0x25CDA400E005D0C0B5FFB7F7427E8582A2C8100D';
const OTHER_NYLUM = '0x' + '5a'.repeat(20);   // any other contract that calls itself NYLUM / Nylum
const NOTE = 'the Nylum team confirmed on 2026-12-28 that it is not theirs';
const LINE = `Jazz.Bot's blocklist (fake-token, shows as NYLUM (not from Nylum)): ${NOTE}`;
// Words that are true only of the poison watcher's entries (and of fake USDG): never said of this one.
const WATCHER_ONLY = /watcher|poisoner|poisoning|sent to (City )?wallets|real USDG|0x5fc5360d0400a0fd4f2af552add042d716f1d168/i;
const ME = '0x' + '1'.repeat(40), SENDER = '0x' + '3'.repeat(40), A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20);
const OLD_ENTRIES = [
  {address: '0x48309609749d73113a37fbd1da74805b84fe4e26', kind: 'look-alike', lookalikeOf: '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', realIs: 'the JazzCats contract owner', firstSeen: '2026-11-24'},
  {address: '0x14791c5aa6232334056f66ec273ee1e26fe6806e', kind: 'look-alike', lookalikeOf: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', realIs: 'JazzCat #1\'s own wallet', firstSeen: '2026-11-24'},
  {address: '0xff12bda7ac31e2ee44345e5822627617dbbd5bdb', kind: 'look-alike', lookalikeOf: '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', realIs: 'a Jazz.Bot house wallet', firstSeen: '2026-11-25'},
  {address: '0xfbb464318e8c283a2bf186b6bd6420143338e1c8', kind: 'poisoner', note: 'sends fake "USDG" tokens to wallets', firstSeen: '2026-11-24'},
  {address: '0xece7234c6120331fed4080f09b96ddfba2e6c53e', kind: 'fake-token', symbolShown: 'USDG with hidden characters', note: 'emits fake transfers so a look-alike shows up in a wallet history', firstSeen: '2026-11-25'},
  {address: '0x6d98229aff84765b96ef21fbee38e3e716080cc8', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
  {address: '0x0d850e5b6983cb457b7b440c7e621a8572c7b2bf', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
  {address: '0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars Gold"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
  {address: '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
  {address: '0xd0f19ce3fa482e26130127491a6815994f22c84c', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Global Dollar"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'}];

// A synthetic Robinhood Chain: wallet A was sent the fake NYLUM, wallet B was sent another NYLUM; neither paid anyone.
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', HEAD = 50_000_000n;
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const log = (token, from, to, tx) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + word(1000), blockNumber: '0x' + (HEAD - 5n).toString(16), transactionHash: tx});
const WINDOW_LOGS = [log(NYLUM, SENDER, A, '0x0a'), log(OTHER_NYLUM, SENDER, B, '0x0b')];
const str = s => '0x' + word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
function chain(x) {
  const [p] = x.params || [];
  if (x.method === 'eth_blockNumber') return '0x' + HEAD.toString(16);
  if (x.method === 'eth_getBlockByNumber') { const n = p === 'latest' ? HEAD : BigInt(p); return {number: '0x' + n.toString(16), timestamp: '0x' + (BigInt(Math.floor(Date.now() / 1000)) - (HEAD - n) / 10n).toString(16)}; }
  if (x.method === 'eth_getLogs') {
    if (BigInt(p.toBlock) !== HEAD || p.address) return [];   // no payments out of A or B
    return WINDOW_LOGS.filter(l => p.topics[1] ? l.topics[1] === p.topics[1] : l.topics[2] === p.topics[2]);
  }
  if (x.method === 'eth_getTransactionByHash') return {from: SENDER};
  if (x.method === 'eth_call') { const {data} = x.params[0];
    return data === '0x313ce567' ? '0x' + word(18) : str(data === '0x06fdde03' ? 'Nylum' : 'NYLUM'); }   // every token here reads NYLUM / Nylum
  throw Error('unexpected read ' + x.method);
}
globalThis.fetch = async (url, init) => Response.json(JSON.parse(init.body).map(x => ({jsonrpc: '2.0', id: x.id, result: chain(x)})));

test('the entry is the ticket\'s, the list is updated, and the poison watcher\'s ten entries are unchanged', () => {
  assert.deepEqual(BLOCKLIST.entries.slice(0, 10), OLD_ENTRIES);
  assert.deepEqual(BLOCKLIST.entries.at(-1), {address: NYLUM, kind: 'fake-token', symbolShown: 'NYLUM (not from Nylum)', note: NOTE, firstSeen: '2026-12-28'});
  assert.equal(BLOCKLIST.entries.length, 11); assert.equal(BLOCKLIST.updated, '2026-12-28'); assert.equal(BLOCKLIST.chainId, 4663);
  for (const a of [NYLUM, MIXED, UPPER]) assert.equal(listed(a), BLOCKLIST.entries.at(-1), a);
  assert.deepEqual(BLOCKLIST.entries.filter(teamFake).map(e => e.address), [NYLUM], 'only this one is a team-confirmed fake');
  for (const e of OLD_ENTRIES) assert.equal(listName(listed(e.address)), 'Jazz.Bot\'s poisoner blocklist', e.address);
  assert.match(BLOCKLIST.by, /team whose name it copies confirmed it is not theirs/);
  assert.doesNotMatch(BLOCKLIST.by, /every entry/i, 'no longer says every entry is a watcher transfer');
  assert.doesNotMatch(BLOCKLIST.by + JSON.stringify(BLOCKLIST.entries.at(-1)), /NJC|New Jazz City/);
});

test('the public list serves the new entry with the new by line; llms.txt says what the list holds', async () => {
  const res = await worker.fetch(new Request('https://fixture.example/guard/blocklist'), {}, {});
  assert.equal(res.status, 200); const list = await res.json();
  assert.deepEqual(list, JSON.parse(JSON.stringify(BLOCKLIST)));
  assert.equal(list.entries.filter(e => e.address === NYLUM).length, 1);
  assert.equal(list.by, BLOCKLIST.by);
  const llms = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  assert.match(llms, /guard\/blocklist: free JSON list of look-alikes and fake tokens seen poisoning Jazz\.Bot wallets, and fake tokens a project's own team confirmed are not theirs\./);
});

test('every token reader flags its one contract, in any case, as a team-confirmed fake', async () => {
  for (const t of [NYLUM, MIXED, UPPER]) {
    const f = fakeToken(t, 'robinhood', {symbol: 'NYLUM', name: 'Nylum'});
    assert.deepEqual(f, {fake: true, why: `On ${LINE}.`}, t); assert.doesNotMatch(f.why, WATCHER_ONLY);
    assert.ok(fakeToken(t, 'robinhood', null), 'flagged with no metadata too');
    assert.equal(lookalike('NYLUM', t, 'Nylum'), true, 'charts and markets: a fake');
    assert.equal(tradeRefusal({token: t, side: 'buy', amountIn: '1', trader: ME}), `No plan: ${t} is on ${LINE}.`);
    const v = blockedSendVerdict(ME, t);
    assert.equal(v.verdict, 'BLOCKED'); assert.equal(v.to, NYLUM); assert.equal(v.why, `On ${LINE}. Do not send.`);
  }
  const row = flagHolding({token: NYLUM, symbol: 'NYLUM', balance: '1000'});
  assert.equal(row.fake, true); assert.equal(row.symbolShown, 'NYLUM'); assert.equal(row.symbol, undefined);
  const w = warningLine(row);
  assert.equal(w, `Warning: ${NYLUM} on robinhood is a fake "NYLUM" token. On ${LINE}. Never send it, swap it or approve it.`);
  assert.doesNotMatch(w, WATCHER_ONLY);
  await assert.rejects(anyCoin({chain: 'robinhood', address: NYLUM}, 0.9, {listed, rpc: async () => { throw Error('no read before the blocklist'); }}), /^Error: That token is on Jazz\.Bot's blocklist\.$/);
  const warn = await explainWarnings({tokens: [NYLUM]});
  assert.deepEqual(warn, [`WARNING: ${NYLUM} is on ${LINE}. Never send, swap or approve it.`]);
  assert.doesNotMatch(warn[0], WATCHER_ONLY);
});

test('another NYLUM contract is not flagged anywhere: the symbol is not reserved', async () => {
  assert.equal(listed(OTHER_NYLUM), null);
  assert.equal(fakeToken(OTHER_NYLUM, 'robinhood', {symbol: 'NYLUM', name: 'Nylum'}), null);
  const row = {token: OTHER_NYLUM, symbol: 'NYLUM', balance: '5'};
  assert.deepEqual(flagHolding(row), row);
  assert.equal(lookalike('NYLUM', OTHER_NYLUM, 'Nylum'), false);
  assert.equal(tradeRefusal({token: OTHER_NYLUM, side: 'buy', amountIn: '1', trader: ME}), null);
  assert.equal(blockedSendVerdict(ME, OTHER_NYLUM), null);
  assert.deepEqual(await explainWarnings({tokens: [OTHER_NYLUM]}), []);
});

test('poison_check and send_check over a history: the fake NYLUM is a fake token, never poisoning; another NYLUM is clear', async () => {
  const a = await poisonCheck(A);
  assert.deepEqual(a.blocklisted, [listed(NYLUM)]);
  assert.deepEqual(a.flags, ['1 fake token(s) from Jazz.Bot\'s blocklist in this history (see each one\'s note): never send, swap or approve them']);
  assert.equal(a.verdict, 'fake token in this history: never send, swap or approve it, and check every payee against the full address');
  assert.doesNotMatch(JSON.stringify(a.flags) + a.verdict, /poison/i);
  const b = await poisonCheck(B);
  assert.deepEqual(b.blocklisted, []); assert.deepEqual(b.flags, []); assert.equal(b.verdict, 'no poisoning seen in this window');
  const s = await sendCheck(A, MIXED);
  assert.equal(s.verdict, 'BLOCKED'); assert.equal(s.why, `On ${LINE}. Do not send.`);
  assert.notEqual((await sendCheck(B, OTHER_NYLUM)).verdict, 'BLOCKED');
});

test('the poison watcher\'s entries keep their wording byte for byte', () => {
  const FAKE_USDG = '0x6d98229aff84765b96ef21fbee38e3e716080cc8', LOOK = '0x48309609749d73113a37fbd1da74805b84fe4e26', REAL = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
  assert.equal(fakeToken(FAKE_USDG, 'robinhood', {symbol: 'USDG'}).why, `Not USDG: Jazz.Bot's blocklist names this contract as a fake sent to wallets. The real USDG is ${REAL}.`);
  assert.equal(blockedSendVerdict(ME, FAKE_USDG).why, 'On Jazz.Bot\'s poisoner blocklist (fake-token, seen 2026-11-24). Do not send.');
  assert.equal(blockedSendVerdict(ME, LOOK).why, 'On Jazz.Bot\'s poisoner blocklist (look-alike, copies 0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26, seen 2026-11-24). Do not send.');
  assert.equal(tradeRefusal({token: FAKE_USDG, side: 'buy', amountIn: '1', trader: ME}), `No plan: ${FAKE_USDG} is on Jazz.Bot's poisoner blocklist (fake-token, shows as USDG (not the USDG contract)). The real USDG on Robinhood Chain is 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168.`);
});
