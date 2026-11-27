import test from 'node:test';
import assert from 'node:assert/strict';
import {payeeOf, offerMessage, saveOffer, intelPrice, catHistory, parseUsd, HOUSE_INTEL_MICRO, CAT_PAYEES, LOG_WINDOW} from './cat-intel.mjs';

// Read from the deployed CatPayees 0x5a493B2555fCeEa537d4674b27C050bBcFbD172F on 11-26 (payeeOf(1), payeeOf(2)).
test('payeeOf matches the deployed CatPayees', () => {
  assert.equal(payeeOf(1), '0x076198ab26f536f5b16e9caa2262e5b5e0aa82fb');
  assert.equal(payeeOf(2), '0x57956b00867238a853f2d80d1bb929251b2f9356');
  assert.equal(CAT_PAYEES, '0x5a493b2555fceea537d4674b27c050bbcfbd172f');
});

// A tiny D1 for the offers table.
const fakeDb = () => { const rows = new Map(); return {rows, prepare: sql => ({args: [], bind(...a) { this.args = a; return this; },
  async run() { if (/^INSERT OR REPLACE INTO cat_intel_offers/.test(sql)) { const [cat, epoch, holder, micro, signature, at] = this.args; rows.set(cat, {cat, epoch, holder, micro, signature, at}); } return {}; },
  async first() { return rows.get(this.args[0]) ?? null; }})}; };

test('house Cats sell at $0.50; another Cat only at its holder\'s signed price, void after a sale', async () => {
  const db = fakeDb(), holder = '0x' + '11'.repeat(20), era = '0x' + 'aa'.repeat(32), control = {root: holder, fingerprint: era};
  assert.deepEqual(await intelPrice(db, 2, control), {micro: 500000, by: 'house'});
  assert.equal(HOUSE_INTEL_MICRO[4], undefined);
  assert.equal(await intelPrice(db, 7, control), null);
  const now = 1_800_000_000; let seen;
  const signedBy = async (account, message, signature) => { seen = message; return account === holder && signature === '0xgood'; };
  assert.equal((await saveOffer(db, 7, {price: 2, at: now, signature: '0xbad'}, {control, signedBy, now})).status, 401);
  assert.equal((await saveOffer(db, 7, {price: 0.001, at: now, signature: '0xgood'}, {control, signedBy, now})).status, 400);
  assert.equal((await saveOffer(db, 7, {price: 2, at: now - 3600, signature: '0xgood'}, {control, signedBy, now})).status, 400);
  const ok = await saveOffer(db, 7, {price: 2, at: now, signature: '0xgood'}, {control, signedBy, now});
  assert.equal(ok.status, 200); assert.equal(ok.payee, payeeOf(7));
  assert.equal(seen, offerMessage({cat: 7, micro: 2000000, epoch: era, holder, at: now}));
  assert.match(seen, /90% to the Cat's own wallet, 10% to JazzFeeFlow/);
  assert.deepEqual(await intelPrice(db, 7, control), {micro: 2000000, by: 'holder', holder});
  assert.equal(await intelPrice(db, 7, {root: '0x' + '22'.repeat(20), fingerprint: '0x' + 'bb'.repeat(32)}), null, 'sold: the offer is void');
  assert.equal(parseUsd('abc'), null); assert.equal(parseUsd(1000), 1e9);
});

test('history: v2 calls by id and v3 calls joined from Called + Scored, counted', async () => {
  const w = v => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0'), s32 = t => Buffer.from(t).toString('hex').padEnd(64, '0');
  const callOf = (by, size, up, score, state) => '0x' + w(by) + w(0xca75) + w(1) + 'cd'.repeat(32) + '00'.repeat(32) + w(100) + w(3700) + w(state) + s32(size ? 'ETH' : '') + w(up ? 1 : 0) + w(size) + w(score) + w(40) + w(1900) + w(3800) + w(170000000000) + w(170680000000) + 'ee'.repeat(32);
  // Driven by selectors: callCountOf -> 2, callIdsOf -> [1, 0], callOf -> one settled right call, one forfeit.
  const {keccak_256} = await import('@noble/hashes/sha3');
  const sel = x => Buffer.from(keccak_256(new TextEncoder().encode(x))).toString('hex').slice(0, 8);
  const S = {count: sel('callCountOf(address,uint256)'), ids: sel('callIdsOf(address,uint256,uint256,uint256)'), call: sel('callOf(uint256)')};
  // The head is 250,000 blocks past Call Book v3's first block: the v3 logs come in windows no wider than LOG_WINDOW.
  const HEAD = 123660387 + 250_000, ranges = [];
  const rpc2 = async calls => calls.map(([method, params]) => {
    if (method === 'eth_blockNumber') return '0x' + HEAD.toString(16);
    if (method === 'eth_getLogs') { const f = Number(BigInt(params[0].fromBlock)), t = Number(BigInt(params[0].toBlock)); ranges.push([f, t]); return []; }
    const d = params[0].data.slice(2);
    if (d.startsWith(S.count)) return '0x' + w(2);
    if (d.startsWith(S.ids)) return '0x' + w(32) + w(2) + w(1) + w(0);
    if (d.startsWith(S.call)) return BigInt('0x' + d.slice(8)) === 0n ? callOf(0xb0b, 3, true, 3, 3) : callOf(0xb0b, 0, false, -5, 3);
    return null;
  });
  const h = await catHistory(1, {rpc: rpc2});
  assert.equal(h.books.v2.calls.length, 2); assert.deepEqual(h.books.v2.calls.map(c => c.callId), [0, 1]);
  assert.equal(h.books.v2.calls[0].market, 'ETH'); assert.equal(h.books.v2.calls[0].score, 3); assert.equal(h.books.v2.calls[1].revealed, false);
  assert.deepEqual(h.summary, {calls: 2, settled: 2, right: 1, wrong: 0, flat: 0, forfeit: 1});
  assert.equal(h.payee, payeeOf(1)); assert.match(h.note, /not advice/);
  assert.ok(ranges.every(([f, t]) => t - f + 1 <= LOG_WINDOW), 'no log range past the window');
  assert.deepEqual([ranges[0][0], ranges.at(-1)[1], ranges.length], [123660387, HEAD, 3], 'the windows cover the first block to the head, no gaps');
  ranges.slice(1).forEach(([f], i) => assert.equal(f, ranges[i][1] + 1));
  // a window that does not answer fails the read (never a partial history sold)
  await assert.rejects(catHistory(1, {rpc: async calls => (await rpc2(calls)).map((x, i) => calls[i][0] === 'eth_getLogs' && i === 1 ? null : x)}), /did not answer/);
});

test('/x402/intel: the 402 names the Cat\'s payee on Robinhood Chain only (never Base), and a Cat not for sale is refused', async () => {
  const {keccak_256} = await import('@noble/hashes/sha3');
  const sel = x => Buffer.from(keccak_256(new TextEncoder().encode(x))).toString('hex').slice(0, 8);
  const w = v => BigInt(v).toString(16).padStart(64, '0');
  const real = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const body = JSON.parse(init?.body || '[]'), list = Array.isArray(body) ? body : [body];
    const answer = x => {
      if (x.method === 'eth_getCode') return '0x';
      const d = x.params?.[0]?.data?.slice(2) || '';
      if (d.startsWith(sel('controlOf(address,uint256)'))) return '0x' + w(0x1111) + 'cd'.repeat(32) + w(0) + w(1);
      return '0x';
    };
    const out = list.map(x => ({jsonrpc: '2.0', id: x.id, result: answer(x)}));
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]));
  };
  try {
    const {default: worker} = await import('./worker.mjs');
    const r = await worker.fetch(new Request('https://fixture.example/x402/intel?cat=1'), {}, {});
    assert.equal(r.status, 402);
    const b = await r.json();
    assert.ok(b.accepts.length >= 1);
    assert.ok(b.accepts.every(a => a.payTo.toLowerCase() === payeeOf(1)), 'every requirement pays the Cat\'s payee');
    assert.ok(b.accepts.every(a => !/base|8453/.test(a.network)), 'no Base requirement for a Robinhood-only payee');
    assert.equal(b.accepts[0].maxAmountRequired, '500000');
    const r9 = await worker.fetch(new Request('https://fixture.example/x402/intel?cat=9'), {}, {});
    assert.equal(r9.status, 404);
  } finally { globalThis.fetch = real; }
});
