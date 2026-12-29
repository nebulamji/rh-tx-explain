// The fake USDG 0xc0c7a25d967aab3156ad2f7a029ce8170f63a5d6 (symbol and name "USDG" with invisible characters, 6 decimals;
// 2,425 Transfer logs from 1,398 wallets on 12-28 ET, chain read 12-29): flagged by its contract on every reader of the
// blocklist, in any letter case, in the fake-USDG wording (a poisoner's, the real USDG named). Global Dollar's USDG is
// never flagged. The eleven earlier entries are unchanged. Synthetic chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {BLOCKLIST, listed, teamFake, listName} from './blocklist.mjs';
import {fakeToken, flagHolding, warningLine} from './fake-tokens.mjs';
import {tradeRefusal} from './trade-guard.mjs';
import {blockedSendVerdict, sendCheck, poisonCheck} from './poison.mjs';
import {lookalike} from './charts-live.mjs';
import {anyCoin} from './token-pay.mjs';
import {searchMarkets} from './explorer-markets.mjs';
import worker, {explainWarnings} from './worker.mjs';

const FAKE = '0xc0c7a25d967aab3156ad2f7a029ce8170f63a5d6', MIXED = '0xC0c7A25D967aaB3156aD2f7A029Ce8170f63A5d6', UPPER = '0xC0C7A25D967AAB3156AD2F7A029CE8170F63A5D6';
const REAL = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', REAL_CHECKSUM = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const HIDDEN = String.fromCharCode(0x206f);   // the invisible character the contract puts between U, S and DG
const FAKE_SYMBOL = 'U' + HIDDEN + 'S' + HIDDEN + 'DG';
const SHOWN = 'USDG with hidden characters';
const NOTE = 'a token whose name is USDG with hidden characters, not Global Dollar\'s USDG (0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168); its fake transfers appeared in the histories of 1,398 wallets on 2026-12-28, each shown as the sender';
const ME = '0x' + '1'.repeat(40), A = '0x' + 'a1'.repeat(20), LOOK = '0x' + 'a1'.repeat(2) + '9'.repeat(32) + 'a1'.repeat(2), ATTACKER = '0x' + 'e'.repeat(40), PAYER = '0x' + '4'.repeat(40);
const EARLIER = [
  {address: '0x48309609749d73113a37fbd1da74805b84fe4e26', kind: 'look-alike', lookalikeOf: '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', realIs: 'the JazzCats contract owner', firstSeen: '2026-11-24'},
  {address: '0x14791c5aa6232334056f66ec273ee1e26fe6806e', kind: 'look-alike', lookalikeOf: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', realIs: 'JazzCat #1\'s own wallet', firstSeen: '2026-11-24'},
  {address: '0xff12bda7ac31e2ee44345e5822627617dbbd5bdb', kind: 'look-alike', lookalikeOf: '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', realIs: 'a Jazz.Bot house wallet', firstSeen: '2026-11-25'},
  {address: '0xfbb464318e8c283a2bf186b6bd6420143338e1c8', kind: 'poisoner', note: 'sends fake "USDG" tokens to wallets', firstSeen: '2026-11-24'},
  {address: '0xece7234c6120331fed4080f09b96ddfba2e6c53e', kind: 'fake-token', symbolShown: 'USDG with hidden characters', note: 'emits fake transfers so a look-alike shows up in a wallet history', firstSeen: '2026-11-25'},
  {address: '0x6d98229aff84765b96ef21fbee38e3e716080cc8', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
  {address: '0x0d850e5b6983cb457b7b440c7e621a8572c7b2bf', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
  {address: '0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars Gold"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
  {address: '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
  {address: '0xd0f19ce3fa482e26130127491a6815994f22c84c', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Global Dollar"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
  {address: '0x25cda400e005d0c0b5ffb7f7427e8582a2c8100d', kind: 'fake-token', symbolShown: 'NYLUM (not from Nylum)', note: 'the Nylum team confirmed on 2026-12-28 that it is not theirs', firstSeen: '2026-12-28'}];

// A synthetic Robinhood Chain: PAYER paid wallet A 5 real USDG; the fake USDG claims A sent 570 of it to LOOK, in a
// transaction ATTACKER sent (the 12-28 shape).
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', HEAD = 50_000_000n;
const pad = a => '0x' + a.slice(2).padStart(64, '0'), word = n => BigInt(n).toString(16).padStart(64, '0');
const log = (token, from, to, value, tx) => ({address: token, topics: [T, pad(from), pad(to)], data: '0x' + word(value), blockNumber: '0x' + (HEAD - 5n).toString(16), transactionHash: tx});
const WINDOW_LOGS = [log(REAL, PAYER, A, 5_000_000, '0x01'), log(FAKE, A, LOOK, 570_000_000, '0x02')];
const str = s => { const h = Buffer.from(s).toString('hex'); return '0x' + word(32) + word(Buffer.byteLength(s)) + h.padEnd(Math.ceil(h.length / 64) * 64 || 64, '0'); };
function chain(x) {
  const [p] = x.params || [];
  if (x.method === 'eth_blockNumber') return '0x' + HEAD.toString(16);
  if (x.method === 'eth_getBlockByNumber') { const n = p === 'latest' ? HEAD : BigInt(p); return {number: '0x' + n.toString(16), timestamp: '0x' + (BigInt(Math.floor(Date.now() / 1000)) - (HEAD - n) / 10n).toString(16)}; }
  if (x.method === 'eth_getLogs') {
    if (BigInt(p.toBlock) !== HEAD || p.address) return [];   // A paid nobody in USDG or $JAZZ
    return WINDOW_LOGS.filter(l => p.topics[1] ? l.topics[1] === p.topics[1] : l.topics[2] === p.topics[2]);
  }
  if (x.method === 'eth_getTransactionByHash') return {from: p === '0x02' ? ATTACKER : PAYER};
  if (x.method === 'eth_call') { const {to, data} = x.params[0], real = to.toLowerCase() === REAL;
    return data === '0x313ce567' ? '0x' + word(6) : str(data === '0x06fdde03' ? (real ? 'Global Dollar' : FAKE_SYMBOL) : (real ? 'USDG' : FAKE_SYMBOL)); }
  throw Error('unexpected read ' + x.method);
}
globalThis.fetch = async (url, init) => Response.json(JSON.parse(init.body).map(x => ({jsonrpc: '2.0', id: x.id, result: chain(x)})));

test('the new entry, in the fake-USDG kind; the eleven earlier entries unchanged; the by line says how fake USDG is listed', () => {
  assert.deepEqual(BLOCKLIST.entries.slice(0, 11), EARLIER);
  assert.deepEqual(BLOCKLIST.entries[11], {address: FAKE, kind: 'fake-token', symbolShown: SHOWN, note: NOTE, firstSeen: '2026-12-28'});
  assert.equal(BLOCKLIST.entries.length, 12); assert.equal(BLOCKLIST.updated, '2026-12-29'); assert.equal(BLOCKLIST.realUSDG, REAL);
  for (const a of [FAKE, MIXED, UPPER]) assert.equal(listed(a), BLOCKLIST.entries[11], a);
  assert.equal(teamFake(listed(FAKE)), false, 'a fake USDG, not a team-confirmed fake');
  assert.equal(listName(listed(FAKE)), 'Jazz.Bot\'s poisoner blocklist');
  assert.match(BLOCKLIST.by, /a fake USDG is a token with USDG's name at any address other than Global Dollar's USDG \(realUSDG\), listed from a chain read of its transfers/);
  assert.doesNotMatch(BLOCKLIST.by, /fake USDG come from its poison watcher/, 'no longer says every fake USDG landed in a City wallet');
  assert.doesNotMatch(BLOCKLIST.by + JSON.stringify(BLOCKLIST.entries[11]), /NJC|New Jazz City/);
});

test('the public list, llms.txt and openapi carry it', async () => {
  const list = await (await worker.fetch(new Request('https://fixture.example/guard/blocklist'), {}, {})).json();
  assert.deepEqual(list, JSON.parse(JSON.stringify(BLOCKLIST)));
  assert.equal(list.entries.filter(e => e.address === FAKE).length, 1); assert.equal(list.entries.some(e => e.address === REAL), false);
  const llms = await (await worker.fetch(new Request('https://fixture.example/llms.txt'), {}, {})).text();
  assert.match(llms, /guard\/blocklist: free JSON list of look-alikes and poisoners seen in Jazz\.Bot wallets, fake USDG \(tokens named USDG that are not Global Dollar's USDG, read from the chain\), and fake tokens a project's own team confirmed are not theirs\./);
  const api = await (await worker.fetch(new Request('https://fixture.example/openapi.json'), {}, {})).text();
  assert.match(api, /Blocklist on Robinhood Chain: look-alikes and poisoners seen in Jazz\.Bot wallets, fake USDG \(tokens named USDG that are not Global Dollar's USDG, read from the chain\)/);
});

test('every reader flags its contract, in any case, as a fake USDG and names the real one', async () => {
  const why = `Not USDG: Jazz.Bot's blocklist names this contract as a fake sent to wallets. The real USDG is ${REAL}.`;
  for (const t of [FAKE, MIXED, UPPER]) {
    assert.deepEqual(fakeToken(t, 'robinhood', null), {fake: true, why}, t);
    assert.deepEqual(fakeToken(t, 'robinhood', {symbol: FAKE_SYMBOL, name: FAKE_SYMBOL}), {fake: true, why});
    assert.equal(lookalike(FAKE_SYMBOL, t.toLowerCase(), FAKE_SYMBOL), true, 'charts: a fake');
    assert.equal(tradeRefusal({token: t, side: 'buy', amountIn: '1', trader: ME}), `No plan: ${t} is on Jazz.Bot's poisoner blocklist (fake-token, shows as ${SHOWN}). The real USDG on Robinhood Chain is ${REAL_CHECKSUM}.`);
    const v = blockedSendVerdict(ME, t);
    assert.equal(v.verdict, 'BLOCKED'); assert.equal(v.to, FAKE); assert.equal(v.why, 'On Jazz.Bot\'s poisoner blocklist (fake-token, seen 2026-12-28). Do not send.');
    assert.deepEqual(await searchMarkets({query: t}, () => { throw Error('no market read for a listed token'); }), {markets: [], warning: why});
  }
  const row = flagHolding({token: FAKE, symbol: 'USDG', balance: '570'});
  assert.equal(row.fake, true); assert.equal(row.symbol, undefined);
  assert.equal(warningLine(row), `Warning: ${FAKE} on robinhood is a fake "USDG" token. ${why} Never send it, swap it or approve it.`);
  await assert.rejects(anyCoin({chain: 'robinhood', address: FAKE}, 0.9, {listed, rpc: async () => { throw Error('no read before the blocklist'); }}), /^Error: That token is on Jazz\.Bot's poisoner blocklist\.$/);
  const warn = await explainWarnings({tokens: [FAKE]});
  assert.equal(warn.length, 1);
  assert.equal(warn[0], `WARNING: ${FAKE} is a fake token on Jazz.Bot's poisoner blocklist (it shows as ${SHOWN}): not the real USDG ${REAL}.`);
  assert.doesNotMatch(warn[0], /fake-token token|\(.*\(/, 'no stutter, no nested parentheses');
  // the earlier fake USDG rows read the same way (review of be6b619)
  for (const t of EARLIER.filter(e => e.kind === 'fake-token' && /^USDG/.test(e.symbolShown)).map(e => e.address))
    assert.match((await explainWarnings({tokens: [t]}))[0], new RegExp(`^WARNING: ${t} is a fake token on Jazz\\.Bot's poisoner blocklist \\(it shows as USDG`));
});

test('Global Dollar\'s USDG is never flagged, in any case', async () => {
  for (const t of [REAL, REAL_CHECKSUM, REAL.toUpperCase().replace('0X', '0x')]) {
    assert.equal(listed(t), null, t);
    assert.equal(fakeToken(t, 'robinhood', {symbol: 'USDG', name: 'Global Dollar'}), null);
    assert.equal(fakeToken(t, 'robinhood', null), null);
    assert.equal(tradeRefusal({token: t, side: 'buy', amountIn: '1', trader: ME}), null);
    assert.equal(blockedSendVerdict(ME, t), null);
  }
  const row = {token: REAL, symbol: 'USDG', balance: '5'};
  assert.deepEqual(flagHolding(row), row);
  assert.equal(lookalike('USDG', REAL, 'Global Dollar'), false);
  assert.deepEqual(await explainWarnings({tokens: [REAL]}), []);
});

test('poison_check and send_check over the 12-28 shape: the fake is a poisoner\'s, the real USDG is not', async () => {
  const p = await poisonCheck(A);
  assert.deepEqual(p.blocklisted, [listed(FAKE)], 'the real USDG in the same history is not listed');
  assert.ok(p.flags.includes('1 address(es) from Jazz.Bot\'s poisoner blocklist in this history'), JSON.stringify(p.flags));
  assert.equal(p.verdict, 'poisoned: check every payee against the full address');
  assert.deepEqual(p.poisoned.map(r => r.token), [FAKE]);
  const s = await sendCheck(A, MIXED);
  assert.equal(s.verdict, 'BLOCKED'); assert.equal(s.why, 'On Jazz.Bot\'s poisoner blocklist (fake-token, seen 2026-12-28). Do not send.');
  assert.notEqual((await sendCheck(A, REAL)).verdict, 'BLOCKED');
});
