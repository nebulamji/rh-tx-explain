// goplus-gate.mjs (R1): GoPlus as a hard gate before every Cat buy; RugCheck on Solana. Offline, on a saved live answer
// (fixtures/goplus-4663-jazz.json, read 12-02) and constructed answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {goplusGate, goplusVerdict, rugcheckGate, goplusRefusalText} from './goplus-gate.mjs';

const LIVE = JSON.parse(readFileSync(new URL('./fixtures/goplus-4663-jazz.json', import.meta.url), 'utf8'));
const JAZZ_ROW = Object.values(LIVE.result)[0];
const T = '0x' + 'ab'.repeat(20);
const answer = (row, code = 1) => async () => Response.json({code, message: 'OK', result: row ? {[T]: row} : {}});
const clean = {...JAZZ_ROW};

test('a clean token passes; the live $JAZZ answer reads clean (GoPlus sees no hook tax: the probe is the other half)', async () => {
  const v = goplusVerdict(JAZZ_ROW);
  assert.deepEqual(v.hard, []); assert.deepEqual([v.taxes.buy, v.taxes.sell], [0, 0]);
  const r = await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer(clean)});
  assert.equal(r.gate, 'pass'); assert.equal(r.goplus.symbol, 'JAZZ');
});

test('every hard flag refuses the buy; warnings only warn', async () => {
  for (const [k, re] of [['is_honeypot', /honeypot/], ['cannot_sell_all', /cannot sell all/], ['cannot_buy', /cannot be bought/], ['owner_change_balance', /change holders/],
    ['can_take_back_ownership', /take back ownership/], ['hidden_owner', /hidden owner/], ['selfdestruct', /self-destruct/], ['is_airdrop_scam', /airdrop scam/]]) {
    const r = await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer({...clean, [k]: '1'})});
    assert.equal(r.gate, 'refuse', k); assert.match(goplusRefusalText(r.goplus), re);
  }
  for (const [k, v] of [['buy_tax', '0.11'], ['sell_tax', '0.5'], ['transfer_tax', '1']]) assert.equal((await goplusGate({chainId: 8453, token: T, side: 'buy'}, {fetcher: answer({...clean, [k]: v})})).gate, 'refuse', k);
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer({...clean, buy_tax: '0.1', sell_tax: '0.1'})})).gate, 'pass', '10% exactly is allowed');
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer({...clean, fake_token: {true_token_address: '0x1', value: 1}})})).gate, 'refuse');
  const w = await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer({...clean, is_blacklisted: '1', transfer_pausable: '1', is_proxy: '1', is_open_source: '0'})});
  assert.equal(w.gate, 'pass'); assert.equal(w.goplus.warnings.length, 4);
});

test('fail closed: no answer, an unknown token, an uncovered chain; sells and the City\'s tokens are not gated', async () => {
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: async () => { throw new Error('down'); }})).gate, 'refuse');
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer(null)})).gate, 'refuse', 'GoPlus does not know the token');
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer(clean, 2020)})).gate, 'refuse', 'an error code');
  assert.equal((await goplusGate({chainId: 99901, token: T, side: 'buy'}, {fetcher: answer(clean)})).gate, 'refuse', 'Elysium is not covered');
  let asked = 0; const count = async () => { asked++; return Response.json({}); };
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'sell'}, {fetcher: count})).gate, 'pass');
  assert.equal((await goplusGate({chainId: 4663, token: '0x1f243c6638a6becd787f326b240227687a3835bc', side: 'buy'}, {fetcher: count})).gate, 'pass');
  assert.equal(asked, 0);
});

test('Solana through RugCheck: a danger risk refuses; warnings pass; no answer refuses', async () => {
  const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', rc = j => async () => Response.json(j);
  assert.equal((await rugcheckGate({mint: MINT, side: 'buy'}, {fetcher: rc({score: 1, risks: [{name: 'Freeze Authority still enabled', level: 'danger'}]})})).gate, 'refuse');
  const ok = await rugcheckGate({mint: MINT, side: 'buy'}, {fetcher: rc({score: 1, risks: [{name: 'Low liquidity', level: 'warn'}]})});
  assert.equal(ok.gate, 'pass'); assert.deepEqual(ok.rugcheck.warnings, ['Low liquidity']);
  assert.equal((await rugcheckGate({mint: MINT, side: 'buy'}, {fetcher: async () => { throw new Error('x'); }})).gate, 'refuse');
  assert.equal((await rugcheckGate({mint: 'not-a-mint', side: 'buy'}, {fetcher: rc({risks: []})})).gate, 'refuse');
});

test('shell 2:13 P2: a row GoPlus hasn\'t simulated is refused, not passed', async () => {
  for (const row of [{token_symbol: 'NEW'}, {is_honeypot: '', buy_tax: '', sell_tax: '', cannot_buy: ''}, {is_honeypot: '0', buy_tax: '', sell_tax: '0'}, {is_honeypot: '0', buy_tax: '0'}, {is_honeypot: '0', buy_tax: '0', sell_tax: 'x'}]) {
    const r = await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer(row)});
    assert.equal(r.gate, 'refuse', JSON.stringify(row)); assert.match(goplusRefusalText(r.goplus), /hasn't checked this token's buys and sells yet/);
  }
  assert.equal((await goplusGate({chainId: 4663, token: T, side: 'buy'}, {fetcher: answer({is_honeypot: '0', buy_tax: '0', sell_tax: '0.02'})})).gate, 'pass');
});
