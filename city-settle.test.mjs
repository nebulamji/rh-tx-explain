// The city round's escrow settlement: a job is marked refunded only when the chain says nothing is held AND the release-log
// read came back complete and empty. A log read that fails or answers with a revert-type error is "unknown": the job is
// left as it was and named in the round's errors. In-memory D1 and a stubbed RPC; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cityRound, settleStatus, logsSince} from './city.mjs';

const w = n => BigInt(n).toString(16).padStart(64, '0');
const agreementRaw = held => '0x' + [0, 0, 0, 0, 0, held].map(w).join('');

test('settleStatus: held, released, refunded, unknown; Bull status passes through', () => {
  assert.equal(settleStatus({qhooks: true, raw: agreementRaw(5), releaseLogs: undefined}), 1);
  assert.equal(settleStatus({qhooks: true, raw: agreementRaw(0), releaseLogs: [{transactionHash: '0x1'}]}), 2);
  assert.equal(settleStatus({qhooks: true, raw: agreementRaw(0), releaseLogs: []}), 3);
  assert.equal(settleStatus({qhooks: true, raw: agreementRaw(0), releaseLogs: null}), 0, 'a failed log read is unknown, not refunded');
  assert.equal(settleStatus({qhooks: true, raw: agreementRaw(0), releaseLogs: undefined}), 0);
  assert.equal(settleStatus({qhooks: true, raw: null, releaseLogs: []}), 0, 'no agreement read is unknown');
  assert.equal(settleStatus({qhooks: true, raw: '0x1234', releaseLogs: []}), 0);
  assert.equal(settleStatus({qhooks: false, raw: agreementRaw(2)}), 2);
  assert.equal(settleStatus({qhooks: false, raw: agreementRaw(3)}), 3);
  assert.equal(settleStatus({qhooks: false, raw: agreementRaw(1)}), 1);
  assert.equal(settleStatus({qhooks: false, raw: null}), 0);
});

test('logsSince: windows of 9M blocks to the head; one null window makes the read null', async () => {
  const asked = [];
  const rpc = async (env, method, params) => {
    if (method === 'eth_blockNumber') return '0x' + (20_000_000).toString(16);
    asked.push([Number(params[0].fromBlock), Number(params[0].toBlock)]);
    return [{n: asked.length}];
  };
  const logs = await logsSince({}, '0xabc', ['0xt'], 1_000_000, rpc);
  assert.deepEqual(asked, [[1_000_000, 9_999_999], [10_000_000, 18_999_999], [19_000_000, 20_000_000]]);
  assert.equal(logs.length, 3);
  let i = 0;
  const flaky = async (env, method) => method === 'eth_blockNumber' ? '0x' + (20_000_000).toString(16) : (++i === 2 ? null : []);
  assert.equal(await logsSince({}, '0xabc', ['0xt'], 1_000_000, flaky), null);
});

function fakeDb(job) {
  const updates = [], rounds = [];
  const db = {updates, rounds, prepare(sql) {
    const q = {args: [], bind(...a) { this.args = a; return this; },
      async all() { if (/status IN \('funded','delivered'\)/.test(sql)) return {results: [job]}; return {results: []}; },
      async run() { if (/^UPDATE city_jobs/.test(sql)) updates.push({sql, args: this.args}); if (/INSERT INTO city_rounds/.test(sql)) rounds.push(JSON.parse(this.args[1])); return {}; },
      async first() { return null; }};
    return q;
  }, async batch() { return []; }};
  return db;
}
const job = {id: 'j1', status: 'funded', escrow: 'qhooks', agreement: '7', agreement_contract: '0x9b6e579dd876c364bf232d2958d7cc45937809bf', funded_block: 100, taker_cat: 1, amount: '1'};
const deps = {run: {}, catWallet: async () => '0x' + 'c'.repeat(40), jazzOf: async () => '0x0', skillsOf: async () => new Set()};
async function roundWith(getLogsAnswer) {
  const db = fakeDb({...job}), real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const {method} = JSON.parse(init.body);
    const body = method === 'eth_call' ? {result: agreementRaw(0)} : method === 'eth_blockNumber' ? {result: '0x200'} : getLogsAnswer;
    return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, ...body}));
  };
  try { await cityRound({QDB: db, CITY_RPC: 'http://stub'}, deps); } finally { globalThis.fetch = real; }
  return db;
}

test('round: a release-log read answered with a revert-type error leaves the job funded (was: marked refunded)', async () => {
  const db = await roundWith({error: {code: -32000, message: 'execution reverted'}});
  assert.equal(db.updates.length, 0, 'no status change');
  assert.match(JSON.stringify(db.rounds[0].errors), /settlement unknown/);
  assert.deepEqual(db.rounds[0].refunded, []);
});

test('round: nothing held and a complete, empty release-log read marks the job refunded', async () => {
  const db = await roundWith({result: []});
  assert.equal(db.updates.length, 1);
  assert.match(db.updates[0].sql, /status='refunded'/);
});

test('round: nothing held and a release log on chain marks the job released with its tx', async () => {
  const db = await roundWith({result: [{transactionHash: '0xfeed'}]});
  assert.match(db.updates[0].sql, /status='released'/);
  assert.equal(db.updates[0].args[0], '0xfeed');
});
