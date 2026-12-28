// HEY Research retest (11-27, at 04a94df): R-1 and the four hardening notes. Mocked chain and facilitators only.
//   R-1: income.mjs read any per-call node error as an empty answer (getAgentWallet fell back to the owner; an unread
//        transaction sender counted the agent's own withdrawal as outside pay). Now a node error fails the read and an
//        unread sender is named in partial, so neither is charged.
//   (1) an EVM payment whose nonce is not exactly 32 bytes is refused before verify;
//   (2) an unsettled claim is taken over only after its authorization's validBefore has passed;
//   (3) a split log query with a part that has no answer fails the read instead of merging to "no events";
//   (4) the unpaid offer reads the Cat holder once (paid-terms.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {d1} from './test-d1.mjs';
import worker, {transferRead} from './worker.mjs';
import {incompleteRead} from './paid-complete.mjs';
import {claimPayment, payloadShapeError, STALE_MS} from './x402-claim.mjs';
import {RELEASE_ALL} from './check-hold.mjs';

globalThis.NJC_RPC_BACKOFF_MS = 1; // income.mjs retries fast in tests
const A = '0x' + '1'.repeat(40), OWNER = '0x' + '0a'.repeat(20), WALLET = '0x' + '0b'.repeat(20), PAYER = '0x' + '0c'.repeat(20);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0'), TXH = '0x' + '3'.repeat(64);
let mode = 'ok', verified = 0, settled = 0, splitNull = false;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/verify')) { verified++; return Response.json({isValid: true}); }
  if (url.endsWith('/settle')) { settled++; return Response.json({success: true, transaction: TXH, payer: A}); }
  const body = JSON.parse(init.body), arr = Array.isArray(body) ? body : [body];
  let firstLogs = true;
  const out = arr.map(x => {
    const ok = result => ({jsonrpc: '2.0', id: x.id, result}), d = String(x.params?.[0]?.data || '');
    if (x.method === 'eth_blockNumber') return ok('0x1000000');
    if (x.method === 'eth_chainId') return ok('0x1237');
    if (x.method === 'eth_getCode') return ok(String(x.params[0]).toLowerCase() === A ? '0x6080' : '0x');
    if (x.method === 'eth_getBlockByNumber') return ok({number: '0x100', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)});
    if (x.method === 'eth_call' && d.startsWith('0x6352211e')) return ok(pad(OWNER));
    if (x.method === 'eth_call' && d.startsWith('0x00339509')) return mode === 'walletError' ? {jsonrpc: '2.0', id: x.id, error: {code: -32000, message: 'header not found'}} : ok(pad(WALLET));
    if (x.method === 'eth_getLogs') {
      const t = x.params[0].topics || [];
      if (splitNull && firstLogs) { firstLogs = false; return ok(null); } // a split part with no answer and no error
      if (String(x.params[0].address).toLowerCase() === USDG && t[0] === TRANSFER && t[2] === pad(WALLET))
        return ok([{address: USDG, topics: [TRANSFER, pad(PAYER), pad(WALLET)], data: '0x' + (6_000_000).toString(16).padStart(64, '0'), blockNumber: '0xff0000', transactionHash: TXH, logIndex: '0x0'}]);
      return ok([]);
    }
    if (x.method === 'eth_getTransactionByHash') return ok(mode === 'noSender' ? null : {hash: x.params[0], from: PAYER});
    if (x.method === 'eth_call') return {jsonrpc: '2.0', id: x.id, error: {code: 3, message: 'execution reverted'}};
    return ok('0x');
  });
  return Response.json(Array.isArray(body) ? out : out[0]);
};

test('R-1: a failed getAgentWallet fails the read (nothing charged); it no longer reads the owner\'s income', async () => {
  const {incomeRead} = await import('./income.mjs');
  mode = 'walletError'; await assert.rejects(incomeRead('7', 7), /nothing was charged/);
  mode = 'ok'; const r = await incomeRead('7', 7);
  assert.equal(r.wallet, WALLET); assert.equal(r.income.outsideUsdg, 6); assert.equal(r.partial, undefined); assert.equal(incompleteRead(r), false);
});

test('R-1: a transaction sender that can\'t be read goes in partial, so the answer is never charged', async () => {
  const {incomeRead} = await import('./income.mjs');
  mode = 'noSender'; const r = await incomeRead('7', 7);
  assert.deepEqual(r.partial, ['the senders of 1 incoming transaction']); assert.equal(incompleteRead(r), true);
  mode = 'ok';
});

test('(3) a split log query with a part that has no answer fails the read instead of reporting no events', async () => {
  mode = 'ok'; splitNull = true;
  await assert.rejects(transferRead(A), /split log query had no answer.*nothing was charged/);
  splitNull = false;
});

const ENV = {...RELEASE_ALL, CITY_WALLET: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', QDB: d1(new DatabaseSync(':memory:'))}; // released checks (check-hold.mjs)
const b64 = s => Buffer.from(s).toString('base64');
const pay = auth => b64(JSON.stringify({x402Version: 1, network: 'robinhood', payload: {signature: '0x' + 'ab'.repeat(65), authorization: {from: A, validBefore: '9999999999', nonce: '0x' + '4'.repeat(64), ...auth}}}));

test('(1) an EVM payment whose nonce is not exactly 32 bytes, or with no validBefore, is refused before verify', async () => {
  assert.match(payloadShapeError({network: 'robinhood', payload: {authorization: {from: A, nonce: '0x01', validBefore: '1'}}}), /exactly 32 bytes/);
  assert.match(payloadShapeError({network: 'robinhood', payload: {authorization: {from: A, nonce: '0x' + '4'.repeat(64)}}}), /validBefore/);
  assert.equal(payloadShapeError({network: 'solana', payload: {transaction: 'AA=='}}), null);
  mode = 'ok'; verified = settled = 0;
  for (const auth of [{nonce: '0x01'}, {nonce: '0x' + '4'.repeat(63)}, {nonce: '0x' + '4'.repeat(66)}, {validBefore: undefined}]) {
    const r = await worker.fetch(new Request('https://f.example/x402/poison-check?address=' + A, {headers: {'x-payment': pay(auth)}}), ENV, {waitUntil: () => {}});
    assert.equal(r.status, 402, JSON.stringify(auth)); assert.match((await r.json()).error, /Bad payment/);
  }
  assert.equal(verified, 0, 'no facilitator was asked'); assert.equal(settled, 0);
});

test('(2) an unsettled claim is taken over only after its authorization\'s validBefore has passed', async () => {
  const db = d1(new DatabaseSync(':memory:')), t0 = 1_800_000_000_000, vb = t0 / 1000 + 3600; // valid for one more hour
  assert.ok(await claimPayment(db, 'p', '/a', t0, vb));
  assert.equal(await claimPayment(db, 'p', '/b', t0 + STALE_MS + 1, vb), null, 'still valid after 10 minutes: not taken over');
  assert.equal(await claimPayment(db, 'p', '/b', vb * 1000 - 1, vb), null, 'not even a moment before validBefore');
  assert.ok(await claimPayment(db, 'p', '/c', vb * 1000 + 1, vb), 'taken over once the authorization can no longer settle');
  assert.ok(await claimPayment(db, 's', '/sol', t0, null)); assert.ok(await claimPayment(db, 's', '/sol2', t0 + STALE_MS + 1, null), 'Solana keeps the 10-minute rule');
});
