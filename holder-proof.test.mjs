// Holder proof (JWP 12-06): a self-send of the exact amount for a name proves control of a wallet without connecting or signing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {normName, proofAmount, holderProof, PROOF_BASE_WEI} from './holder-proof.mjs';

const W = '0x' + 'ab'.repeat(20), OTHER = '0x' + 'cd'.repeat(20), H = '0x' + '11'.repeat(32), NOW = 1796600000;
const hex = n => '0x' + BigInt(n).toString(16);
function chain({from = W, to = W, value, status = '0x1', input = '0x', ts = NOW - 60, cats = 5n, jazz = 1234n * 10n ** 18n, missing = false} = {}) {
  return async calls => calls.map(([m, p]) => {
    if (m === 'eth_getTransactionByHash') return missing ? null : {from, to, value: hex(value), input};
    if (m === 'eth_getTransactionReceipt') return missing ? null : {status, blockNumber: '0x10'};
    if (m === 'eth_getBlockByNumber') return {timestamp: hex(ts)};
    if (m === 'eth_call') return p[0].to.startsWith('0xb3d3') ? hex(cats) : hex(jazz);
    return null;
  });
}

test('names: Telegram or Discord usernames, @ optional, case-insensitive; amounts differ per name and stay tiny', async () => {
  assert.equal(normName('@GZ_lamb'), 'gz_lamb'); assert.throws(() => normName('a b'), /username/); assert.throws(() => normName(''), /username/);
  const a = await proofAmount('gz_lamb'), b = await proofAmount('tranquil_lamb_70777');
  assert.notEqual(a.wei, b.wei); assert.ok(a.wei >= PROOF_BASE_WEI && a.wei < 2n * 10n ** 15n);
  assert.equal((await proofAmount('GZ_LAMB'.toLowerCase())).wei, a.wei);
  assert.match(a.eth, /^0\.000\d+$/);
});

test('without a tx it gives the exact amount and plain steps; with one it checks it and reads the holdings live', async () => {
  const amt = await proofAmount('gz');
  const ask = await holderProof({name: '@gz'}, {rpc: chain({value: amt.wei}), now: NOW});
  assert.equal(ask.amount, amt.eth); assert.match(ask.how.note, /never leaves your wallet/);
  const ok = await holderProof({name: '@gz', tx: 'https://robinhoodchain.blockscout.com/tx/' + H}, {rpc: chain({value: amt.wei}), now: NOW});
  assert.equal(ok.ok, true); assert.equal(ok.wallet, W); assert.equal(ok.holds.jazzCats, 5); assert.equal(ok.holds.jazz, 1234);
  assert.match(ok.says, /@gz controls 0xabab.* holds 5 JazzCats and 1,234 \$JAZZ/);
});

test('refused: a send to someone else, the wrong amount (another name), a failed or data-carrying tx, or one older than 7 days', async () => {
  const amt = await proofAmount('gz'), other = await proofAmount('someoneelse');
  const check = o => holderProof({name: 'gz', tx: H}, {rpc: chain({value: amt.wei, ...o}), now: NOW});
  assert.match((await check({to: OTHER})).why, /not sent from a wallet to itself/);
  assert.match((await check({value: other.wei})).why, /amount for @gz/);
  assert.match((await check({status: '0x0'})).why, /failed/);
  assert.match((await check({input: '0xa9059cbb'})).why, /carries data/);
  assert.match((await check({ts: NOW - 8 * 86400})).why, /older than 7 days/);
  await assert.rejects(holderProof({name: 'gz', tx: H}, {rpc: chain({missing: true}), now: NOW}), /not on Robinhood Chain yet/);
  await assert.rejects(holderProof({name: 'gz', tx: 'nope'}, {rpc: chain({value: amt.wei}), now: NOW}), /transaction hash/);
});
